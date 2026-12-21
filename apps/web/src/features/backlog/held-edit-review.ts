import { connectionAccessAllows } from "@ajour/shared/connection-access";
import type { PluginsOverview } from "@ajour/shared";
import { showErrorToast } from "@/components/ui/toast";
import { hasSameSourceWriteRequest } from "@/domain/backlog/backlog-item-lifecycle";
import { heldBlockerNames } from "@/domain/backlog/held-edits";
import { getPriorityLevelName } from "@/domain/backlog/priority";
import type { LocalWorkItem } from "@/domain/local-state";
import {
  announcePostedComment,
  commentThreadKey,
  forgetFirstCommentPage,
} from "@/features/backlog/comment-threads";
import {
  commentActionStands,
  sendSourceWritesNow,
} from "@/features/backlog/backlog-source-writes";
import {
  deleteItemComment,
  editItemComment,
  isAccessOffError,
  postItemComment,
  syncBacklogConnection,
} from "@/lib/app-api";
import { announceCommentDeleted } from "@/lib/comment-deletes";
import { keepCommentAsDraft } from "@/lib/comment-drafts";
import { saveSyncedDescription } from "@/lib/description-save";
import { announceHeldEdit } from "@/lib/held-edit-notice";
import {
  dropHeldCommentEdit,
  findHeldCommentEdit,
  findHeldReply,
  heldEditCount,
  listHeldEdits,
  type HeldCommentEdit,
  type HeldEdit,
} from "@/lib/held-edits";
import { localStore } from "@/lib/local-store";

/*
 * Sending and discarding held edits from Sync review (#395). Sending is the
 * user's approval: the change then goes as it would have, through the same
 * path and its conflict checks, so a source that changed meanwhile still
 * answers with a conflict. A connection that still can't edit holds it
 * again. Discarding drops the change and puts the source's side back.
 */

/** The plugin operation that sends the held change. */
export function heldEditOperation(edit: HeldEdit) {
  switch (edit.kind) {
    case "settle":
      return "writeSettle";
    case "estimate":
      return "pushEstimates";
    case "description":
      return "writeDescription";
    case "comment":
      return "postItemComment";
    case "commentEdit":
      return "editItemComment";
    case "commentDelete":
      return "deleteItemComment";
  }
}

/** What Sync review calls each estimate field's held change. */
export const HELD_ESTIMATE_LABELS = {
  originalEstimateHours: "Original estimate",
  remainingEstimateHours: "Remaining estimate",
  completedEstimateHours: "Completed",
} as const;

/**
 * The held change's own key: a comment change's id, or its kind, item and
 * field for a change the item keeps. An agent's send_held_change names it
 * by this key (#1171).
 */
export function heldEditKey(edit: HeldEdit) {
  return "id" in edit
    ? edit.id
    : `${edit.kind}:${edit.itemId}:${edit.kind === "estimate" ? edit.field : ""}`;
}

/** What the change is, in a few words. */
export function heldEditLabel(edit: HeldEdit) {
  switch (edit.kind) {
    case "settle":
      return "Settle or move";
    case "estimate":
      return HELD_ESTIMATE_LABELS[edit.field];
    case "description":
      return "Description";
    case "comment":
      return edit.agentClient ? `Comment by ${edit.agentClient}` : "Comment";
    case "commentEdit":
      return "Comment edit";
    case "commentDelete":
      return "Comment deleted";
  }
}

/** The blockers a held write names, each in quotes. */
function blockerNames(
  item: LocalWorkItem | undefined,
  sourceIds: readonly string[],
  workItems: readonly LocalWorkItem[],
) {
  return heldBlockerNames(item, sourceIds, workItems)
    .map((name) => `"${name}"`)
    .join(", ");
}

/**
 * What a held settle or move would send, such as `State "Closed" ·
 * Priority High`.
 */
export function heldSettleSummary(
  item: LocalWorkItem | undefined,
  workItems: readonly LocalWorkItem[],
) {
  const write = item?.pendingSourceWrite;
  const parts = [
    write?.state ? `State "${write.state}"` : undefined,
    write?.priority !== undefined
      ? `Priority ${getPriorityLevelName(write.priority)}`
      : undefined,
    write?.assignee !== undefined
      ? `Assignee → ${write.assignee?.displayName ?? "Unassigned"}`
      : undefined,
    write?.title !== undefined ? `Title "${write.title}"` : undefined,
    write?.addLabels?.length ? `Adds ${write.addLabels.join(", ")}` : undefined,
    write?.removeLabels?.length
      ? `Removes ${write.removeLabels.join(", ")}`
      : undefined,
    write?.addBlockedBy?.length
      ? `Blocked by ${blockerNames(item, write.addBlockedBy, workItems)}`
      : undefined,
    write?.removeBlockedBy?.length
      ? `No longer blocked by ${blockerNames(item, write.removeBlockedBy, workItems)}`
      : undefined,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : "Its state in the source";
}

/**
 * Why the held change can't go now, or undefined when it can: its
 * connection is gone (removed, or its plugin is), paused, or its access
 * leaves editing off. Unknown while the overview hasn't loaded.
 */
export function heldEditBlocker(
  edit: HeldEdit,
  overview: PluginsOverview | null | undefined,
): "unknown" | "removed" | "paused" | "editingOff" | undefined {
  if (!overview) return "unknown";
  const group = overview.connectionGroups.find(
    (candidate) => candidate.plugin.id === edit.pluginId,
  );
  const connection = group?.connections.find(
    (candidate) => candidate.id === edit.connectionId,
  );
  if (!group || !connection) return "removed";
  if (connection.paused) return "paused";
  return connectionAccessAllows(group, connection, heldEditOperation(edit))
    ? undefined
    : "editingOff";
}

/** Whether the connection's access lets the held change go now. */
export function canSendHeldEdit(
  edit: HeldEdit,
  overview: PluginsOverview | null | undefined,
) {
  return heldEditBlocker(edit, overview) === undefined;
}

function itemOf(itemId: string) {
  return localStore.snapshot().workItems.find((item) => item._id === itemId);
}

const errorText = (error: unknown) =>
  error instanceof Error && error.message ? error.message : "Unknown error";

/**
 * Sends one held change, as the user approved it. Answers why it failed
 * when the tracker refused it or didn't answer, which the user sees as a
 * toast, so an agent's Send can say so too (#1171). A change held again
 * answers nothing: it is still in Sync review.
 */
export async function sendHeldEdit(
  edit: HeldEdit,
): Promise<{ failed: string } | undefined> {
  switch (edit.kind) {
    case "settle": {
      // A hand-back waits for its reply (#1083): sending it sends the held
      // reply first, and the hand-back only once the reply landed.
      const approved = itemOf(edit.itemId)?.pendingSourceWrite;
      const replyId = approved?.afterReply;
      const reply = replyId ? findHeldReply(replyId) : undefined;
      if (reply) {
        // Kept as a draft: the hand-back is gone with it.
        const failed = await sendHeldComment(reply);
        if (failed) return failed;
        // Still held: the hand-back waits.
        if (findHeldCommentEdit(reply.id)) return;
        // A change made while the reply was posted joined the write: the
        // user approved the write without it, so it waits for review again.
        const now = itemOf(edit.itemId)?.pendingSourceWrite;
        if (!hasSameSourceWriteRequest(now, approved)) return;
      }
      localStore.releaseHeldSourceWrite(edit.itemId);
      const sent = (await sendSourceWritesNow([edit.itemId])).get(edit.itemId);
      return sent?.kind === "failed"
        ? { failed: `${sent.message} ${sent.recovered}` }
        : undefined;
    }
    case "estimate": {
      localStore.releaseHeldEstimate(edit.itemId, edit.field);
      const sourceId = itemOf(edit.itemId)?.sourceId;
      try {
        // A sync of the item alone uploads it, or finds a conflict with the
        // source. It shows as the item's running sync, so the estimate
        // watcher, which the release also wakes, waits for its answer
        // instead of sending the change a second time.
        await syncBacklogConnection(edit.pluginId, edit.connectionId, {
          trigger: "source_write",
          ...(sourceId ? { refresh: true, sourceId } : {}),
        });
      } catch (error) {
        showErrorToast({
          title: `The estimate of "${itemOf(edit.itemId)?.title ?? "an item"}" wasn't sent`,
          description: errorText(error),
        });
        return { failed: errorText(error) };
      }
      return;
    }
    case "description":
      localStore.releaseHeldDescription(edit.itemId);
      await saveSyncedDescription(edit.itemId, "save");
      return;
    default:
      return sendHeldComment(edit);
  }
}

/** The held comment changes being sent, so a second Send waits for the first. */
const sendingComments = new Set<string>();

/** Sends a held comment change; answers why when the tracker refused it. */
async function sendHeldComment(
  edit: HeldCommentEdit,
): Promise<{ failed: string } | undefined> {
  // It stays held until the source took it, so a quit meanwhile keeps it.
  const entry = findHeldCommentEdit(edit.id);
  if (!entry || sendingComments.has(entry.id)) return;
  sendingComments.add(entry.id);
  const title = itemOf(entry.itemId)?.title ?? "an item";
  let posted:
    Awaited<ReturnType<typeof postItemComment>>["comment"] | undefined;
  try {
    if (entry.kind === "comment") {
      const { comment } = await postItemComment(
        entry.pluginId,
        entry.connectionId,
        { sourceId: entry.sourceId, body: entry.body },
        // An agent's comment still needs agents to be allowed to post.
        entry.agentClient
          ? { agent: true, itemId: entry.itemId }
          : { itemId: entry.itemId },
      );
      posted = comment;
    } else if (entry.kind === "commentEdit") {
      await editItemComment(
        entry.pluginId,
        entry.connectionId,
        {
          sourceId: entry.sourceId,
          commentId: entry.commentId,
          body: entry.body,
        },
        { itemId: entry.itemId },
      );
    } else {
      await deleteItemComment(entry.pluginId, entry.connectionId, {
        sourceId: entry.sourceId,
        commentId: entry.commentId,
      });
    }
  } catch (error) {
    // Still held: editing was turned off again meanwhile.
    if (isAccessOffError(error)) {
      announceHeldEdit(itemOf(entry.itemId));
      return;
    }
    if (entry.kind === "comment") {
      // The draft keeps it now, where the user can fix and post it. A
      // reply's hand-back doesn't go without it (#1083).
      keepCommentAsDraft(entry.itemId, entry.body);
      dropHeldCommentEdit(entry.id);
      if (entry.replyId) {
        localStore.dropReplyWrite(entry.itemId, entry.replyId, entry.settleId);
      }
      showErrorToast({
        title: `Couldn't post the comment on "${title}"`,
        description: `${errorText(error)} It's kept as a draft on the item${entry.replyId ? ", which wasn't handed back" : ""}.`,
      });
    } else {
      // Never lost: it waits here.
      showErrorToast({
        title:
          entry.kind === "commentEdit"
            ? `Couldn't save the comment edit on "${title}"`
            : `The comment on "${title}" wasn't deleted`,
        description: `${errorText(error)} It's still held in Sync review.`,
      });
    }
    return { failed: errorText(error) };
  } finally {
    sendingComments.delete(entry.id);
  }
  // The source took it: nothing after this may keep a draft, which would
  // post the comment a second time.
  dropHeldCommentEdit(entry.id);
  // A reply landed: its hand-back may go, once the user approves it too,
  // unless its settle ended while it was posted.
  if (entry.kind === "comment" && entry.replyId) {
    const item = itemOf(entry.itemId);
    if (item && commentActionStands(item, entry)) {
      localStore.releaseReplyWrite(entry.itemId, entry.replyId);
    } else {
      localStore.dropReplyWrite(entry.itemId, entry.replyId, entry.settleId);
    }
  }
  if (posted) announcePostedComment(entry, posted);
  // A deleted one leaves the threads, and its cached page goes with it.
  else if (entry.kind === "commentDelete") announceCommentDeleted(entry);
  // An edited comment leaves the cached page stale.
  else forgetFirstCommentPage(commentThreadKey(entry));
}

/** Drops one held change: nothing is sent, and the source's side comes back. */
export function discardHeldEdit(edit: HeldEdit) {
  switch (edit.kind) {
    case "settle":
      // As a write that failed: the item goes back to where it was.
      localStore.discardHeldSourceWrite(edit.itemId);
      return;
    case "estimate":
      localStore.discardHeldEstimate(edit.itemId, edit.field);
      return;
    case "description":
      localStore.discardHeldDescription(edit.itemId);
      return;
    default:
      dropHeldCommentEdit(edit.id);
      // A discarded reply takes its hand-back with it (#1083).
      if (edit.kind === "comment" && edit.replyId) {
        localStore.dropReplyWrite(edit.itemId, edit.replyId, edit.settleId);
      }
  }
}

/** Discards every change the connection holds, as when it is removed. */
export function discardConnectionHeldEdits(connection: {
  pluginId: string;
  connectionId: string;
}) {
  for (const edit of listHeldEdits(localStore.snapshot().workItems)) {
    if (
      edit.pluginId === connection.pluginId &&
      edit.connectionId === connection.connectionId
    ) {
      discardHeldEdit(edit);
    }
  }
}

/** How many changes the connection holds now. */
export function connectionHeldEditCount(connection: {
  pluginId: string;
  connectionId: string;
}) {
  return heldEditCount(
    listHeldEdits(localStore.snapshot().workItems),
    connection.pluginId,
    connection.connectionId,
  );
}
