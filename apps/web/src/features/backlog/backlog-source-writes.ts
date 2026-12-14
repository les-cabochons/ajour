import { showErrorToast } from "@/components/ui/toast";
import {
  isCapabilityActive,
  type BacklogSettleWriteResult,
} from "@ajour/shared";
import type { LocalWorkItem } from "@/domain/local-state";
import {
  hasSameSourceWriteRequest,
  writesBlockers,
} from "@/domain/backlog/backlog-item-lifecycle";
import { isCommentSourceOf } from "@/domain/backlog/comments";
import {
  getPriorityLevelName,
  sourcePriorityFromLevel,
} from "@/domain/backlog/priority";
import { announcePostedComment } from "@/features/backlog/comment-threads";
import {
  getCachedPluginsOverview,
  isAccessOffError,
  postItemComment,
  writeBacklogSettle,
} from "@/lib/app-api";
import { isSourceWriteHeld } from "@/domain/backlog/held-edits";
import { announceHeldEdit } from "@/lib/held-edit-notice";
import {
  dropHeldCommentEdit,
  findHeldReply,
  heldCommentEdits,
  holdCommentEdit,
  holdRefusedComment,
} from "@/lib/held-edits";
import {
  agentAccessAllows,
  readAgentCommentAccess,
} from "@/lib/agent-comment-access";
import {
  getCommentDraft,
  keepCommentAsDraft,
  setCommentDraft,
} from "@/lib/comment-drafts";
import { localStore } from "@/lib/local-store";
import type { AjourCatalog } from "@ajour/wide-events/catalog.ts";
import type { Unit } from "@ajour/wide-events";
import { wideEvents } from "@/lib/wide-events";
import {
  type PendingSettleComment,
  findSettleComment,
  markSettleCommentReady,
  markSettleCommentsReady,
  queueSettleComment,
  settleCommentItemIds,
  settleCommentsOf,
  takeSettleComment,
} from "@/lib/settle-comments";

/** Items whose write is on its way, so a second flush doesn't send it twice. */
const sending = new Set<string>();
/** The send on its way for each item, for a caller that waits for it. */
const inFlight = new Map<string, Promise<SourceWriteResult>>();
/** Replies being posted now, off the queue but not yet landed (#1083). */
const postingReplies = new Set<string>();

/**
 * Whether the reply a write waits on may still land (#1083): it is queued,
 * held for Sync review, or being posted. One that is none of these was
 * lost, as when Ajour quit while it was posted: its write doesn't go.
 */
function replyMayLand(replyId: string) {
  return (
    postingReplies.has(replyId) ||
    findSettleComment(replyId) !== undefined ||
    findHeldReply(replyId) !== undefined
  );
}

/**
 * Whether the item is synced and its active plugin can write to the source.
 * Settle then opens the settle dialog, and moves and priority changes write
 * the new source state and level. Other items settle, move and change
 * priority locally.
 */
export function canWriteToSource(workItem: LocalWorkItem) {
  if (
    workItem.source === "manual" ||
    !workItem.sourceId ||
    !workItem.sourceConnectionId
  ) {
    return false;
  }

  const group = getCachedPluginsOverview()?.connectionGroups.find(
    (candidate) => candidate.plugin.id === workItem.source,
  );
  return Boolean(
    group &&
    isCapabilityActive(group, "connector") &&
    group.plugin.capabilities.connector?.settle,
  );
}

/** Whether Settle on this item opens the settle dialog. */
export const settleOpensDialog = canWriteToSource;

/**
 * Sends the settle, move and priority writes waiting in local state. After an Undo toast closes,
 * `workItemIds` limits this to the action's items. At launch, it sends every
 * write left from a session that quit during its Undo window.
 *
 * A failed write restores the item's previous source values and lifecycle,
 * and shows an error toast that stays until dismissed.
 *
 * An action's item with no write left, such as one whose write Undo took
 * back, may still hold settle comments that waited on that write: they go
 * now.
 */
export async function sendPendingSourceWrites(workItemIds?: readonly string[]) {
  const snapshot = localStore.snapshot();
  // A held write waits for the user's approval in Sync review (#395).
  const pending = snapshot.workItems.filter(
    (workItem) =>
      workItem.pendingSourceWrite &&
      !isSourceWriteHeld(workItem) &&
      !sending.has(workItem._id) &&
      (!workItemIds || workItemIds.includes(workItem._id)),
  );
  const writeless = (workItemIds ?? []).filter(
    (id) =>
      !snapshot.workItems.find((workItem) => workItem._id === id)
        ?.pendingSourceWrite,
  );
  await Promise.all([
    ...pending.map((item) => sendSourceWrite(item, snapshot.workItems)),
    ...writeless.map(sendSettleComments),
  ]);
}

/**
 * What came of sending an item's write: it reached the source, was held for
 * Sync review because editing work items is off, or failed and the item went
 * back, as `recovered` says. A write whose Undo window is still open is
 * `deferred`; one a newer change replaced while it was sent is `superseded`.
 */
export type SourceWriteResult =
  /** `written`: the source's answer, such as its state and revision after. */
  | { kind: "sent"; written?: BacklogSettleWriteResult }
  | { kind: "held" }
  | { kind: "failed"; message: string; recovered: string }
  | { kind: "deferred" }
  | { kind: "superseded" }
  | { kind: "none" };

/**
 * Sends the pending writes of `workItemIds` now and says what came of each,
 * for an agent's tracker write that goes at once (ADR 0034). The caller has
 * made them ready with `localStore.writeSourceAtOnce`.
 */
export async function sendSourceWritesNow(
  workItemIds: readonly string[],
): Promise<Map<string, SourceWriteResult>> {
  const results = new Map<string, SourceWriteResult>();
  await Promise.all(
    workItemIds.map(async (id) => {
      results.set(id, await sendSourceWriteNow(id));
    }),
  );
  return results;
}

/**
 * Sends the item's write now, after any send already on its way, and again
 * when a newer change replaced it while it was sent, so the answer is about
 * the write as it is now.
 */
async function sendSourceWriteNow(id: string): Promise<SourceWriteResult> {
  let result: SourceWriteResult = { kind: "none" };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const earlier = inFlight.get(id);
    if (earlier) result = await earlier;
    const snapshot = localStore.snapshot();
    const workItem = snapshot.workItems.find((item) => item._id === id);
    if (!workItem?.pendingSourceWrite) return result;
    if (isSourceWriteHeld(workItem)) return { kind: "held" };
    if (sending.has(id)) continue;
    result = await sendSourceWrite(workItem, snapshot.workItems);
    if (result.kind !== "superseded") return result;
  }
  return result;
}

/**
 * Sends one item's pending write, as one `backlog.write_source` job. It
 * starts its own trace and joins the settle that caused it by the settle ID.
 * A write whose Undo window is still open is `deferred`, and goes later as
 * a job of its own; one replaced while it was sent is `superseded`.
 */
function sendSourceWrite(
  workItem: LocalWorkItem,
  sentItems: readonly LocalWorkItem[],
): Promise<SourceWriteResult> {
  const write = workItem.pendingSourceWrite;
  if (!write) return Promise.resolve({ kind: "none" });
  // A reply goes first (#1083): its write waits until it lands, which
  // sends it, and goes without it never.
  if (write.afterReply !== undefined) {
    if (replyMayLand(write.afterReply)) {
      return Promise.resolve({ kind: "deferred" });
    }
    localStore.dropReplyWrite(workItem._id, write.afterReply);
    return Promise.resolve({ kind: "none" });
  }
  const sent = wideEvents.run(
    "backlog.write_source",
    { kind: "job", trigger: "system", detached: true },
    async (job): Promise<SourceWriteResult> => {
      job.set({
        backlog_item: { id: workItem._id, settle_id: workItem.settleId },
        plugin: { id: workItem.source },
        connection: { id: workItem.sourceConnectionId },
        source_write: {
          state_sent: write.state !== undefined,
          priority_sent: write.priority !== undefined,
          assignee_sent: write.assignee !== undefined,
          title_sent: write.title !== undefined,
          labels_sent: Boolean(
            write.addLabels?.length || write.removeLabels?.length,
          ),
          blockers_sent: writesBlockers(write),
        },
      });
      const delay = (write.readyAt ?? 0) - Date.now();
      if (delay > 0) {
        window.setTimeout(
          () => void sendPendingSourceWrites([workItem._id]),
          delay,
        );
        job.set({ source_write: { result: "deferred" } }).end("noop");
        return { kind: "deferred" };
      }
      if (write.readyAt !== undefined) {
        job.set({ source_write: { delay_ms: -delay } });
      }
      const stillCurrent = () =>
        hasSameSourceWriteRequest(
          localStore
            .snapshot()
            .workItems.find((item) => item._id === workItem._id)
            ?.pendingSourceWrite,
          write,
        );

      sending.add(workItem._id);
      // From here its level and title may land, even if a newer change
      // replaces it. A newer write keeps its labels and links until the
      // source takes them, so those need no mark.
      if (write.priority !== undefined || write.title !== undefined) {
        job.enter(() => localStore.markSourceWriteSent(workItem._id));
      }
      try {
        if (!workItem.sourceId || !workItem.sourceConnectionId) {
          throw new Error("The item is no longer linked to its source.");
        }
        const written = await writeBacklogSettle(
          workItem.source,
          workItem.sourceConnectionId,
          {
            sourceId: workItem.sourceId,
            state: write.state,
            priority: sourcePriorityFromLevel(write.priority),
            // Only the id goes: the plugin's own, from its sync or search.
            ...(write.assignee !== undefined
              ? { assignee: write.assignee?.id ?? null }
              : {}),
            ...(write.title !== undefined ? { title: write.title } : {}),
            // By name: the item's other labels stay as the source has them.
            ...(write.addLabels?.length ? { addLabels: write.addLabels } : {}),
            ...(write.removeLabels?.length
              ? { removeLabels: write.removeLabels }
              : {}),
            // By source id: the item's other links stay as the source has them.
            ...(write.addBlockedBy?.length
              ? { addBlockedBy: write.addBlockedBy }
              : {}),
            ...(write.removeBlockedBy?.length
              ? { removeBlockedBy: write.removeBlockedBy }
              : {}),
          },
        );
        job.set({ source_write: { result: "sent" } });
        // Its settle comments go next, as child jobs in its trace.
        job.enter(() => {
          localStore.completeSourceWrite(workItem._id, sentItems);
          void sendSettleComments(workItem._id);
        });
        return { kind: "sent", written };
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Unknown error";
        if (!stillCurrent()) {
          job.set({ source_write: { result: "superseded" } });
          job.cancel("superseded");
          // A newer change replaced it, and the newer write already carries
          // the last intent for each label and link this one had: it goes
          // next. Refused because editing is off, the newer write is held
          // too, so nothing this one had goes without the user's approval.
          if (isAccessOffError(error)) {
            job.enter(() => localStore.holdSourceWrite(workItem._id));
            announceHeldEdit(workItem);
          }
          return { kind: "superseded" };
        }
        // Editing work items is off on the connection: the write is held,
        // with the item as the user left it, until they approve it.
        if (isAccessOffError(error)) {
          job.set({ source_write: { result: "held" } }).refuse("access_off");
          job.enter(() => localStore.holdSourceWrite(workItem._id));
          announceHeldEdit(workItem);
          return { kind: "held" };
        }
        job.set({ source_write: { result: "failed" } }).fail(error);
        // The comments of the settle whose write failed, taken before recovery:
        // the settle-end watcher may draft them itself, and a newer settle's
        // comments queued meanwhile, in another window, keep waiting.
        const ofThisSettle = settleCommentsOf(workItem._id).filter((entry) =>
          isOfSettle(entry, workItem.settleId),
        );
        const kept = ofThisSettle.length;
        job.enter(() => {
          localStore.failSourceWrite(workItem._id);
          // The settle didn't stand, whatever state the item went back to.
          keepAsDrafts(workItem._id, ofThisSettle);
        });
        // A priority change's write puts back only the priority.
        const recovered =
          write.state === undefined &&
          workItem.status === write.previous.lifecycle?.status
            ? `Its priority went back to ${getPriorityLevelName(write.previous.priority)}.`
            : "The item returned to its previous state.";
        showErrorToast({
          title: `Couldn't update "${workItem.title}" in its source`,
          description: `${message} ${recovered}${kept ? " Your comment is kept as a draft on it." : ""}`,
        });
        return { kind: "failed", message, recovered };
      } finally {
        sending.delete(workItem._id);
        if (!stillCurrent()) void sendPendingSourceWrites([workItem._id]);
      }
    },
  );
  // Only a send that started: a deferred write ends before it sends.
  if (sending.has(workItem._id)) {
    inFlight.set(workItem._id, sent);
    void sent.finally(() => {
      if (inFlight.get(workItem._id) === sent) inFlight.delete(workItem._id);
    });
  }
  return sent;
}

/**
 * Whether a queued comment came with that settle. An older entry, queued
 * before settles had ids, matches only an item settled before then too. A
 * snooze's comment is never a settle's.
 */
function isOfSettle(
  entry: Pick<PendingSettleComment, "settleId" | "snoozedUntil">,
  settleId: string | undefined,
) {
  return entry.snoozedUntil === undefined && entry.settleId === settleId;
}

/** Whether a queued comment came with the snooze that set `snoozedUntil`. */
function isOfSnooze(
  entry: Pick<PendingSettleComment, "snoozedUntil">,
  snoozedUntil: number | undefined,
) {
  return (
    entry.snoozedUntil !== undefined && entry.snoozedUntil === snoozedUntil
  );
}

/**
 * Keeps these queued comments as the item's draft, each at most once, and
 * returns those it took. A reply's write then doesn't go (#1083).
 */
function keepAsDrafts(
  workItemId: string,
  entries: readonly Pick<PendingSettleComment, "id">[],
) {
  const taken: PendingSettleComment[] = [];
  for (const { id } of entries) {
    const entry = takeSettleComment(id);
    if (!entry) continue;
    taken.push(entry);
    keepAsDraft(workItemId, entry);
  }
  return taken;
}

/**
 * Keeps a comment that didn't go as the item's draft. A reply's write,
 * which waited for it, doesn't go either (#1083).
 */
function keepAsDraft(workItemId: string, entry: PendingSettleComment) {
  keepCommentAsDraft(workItemId, entry.body);
  if (entry.reply) {
    localStore.dropReplyWrite(workItemId, entry.id, entry.settleId);
  }
}

/**
 * Posts the item's settle and snooze comments that are ready: their
 * action's Undo window closed, and the item's pending write landed. An
 * agent's comment also needs the agent to be still allowed to post. A
 * settle or snooze that was undone, failed or replaced keeps its comment as
 * the item's draft instead, as does a refused post (ADR 0008). Each ready comment is one
 * `settle_comment.send` job; while the item's write waits, none runs.
 */
export async function sendSettleComments(workItemId: string) {
  const itemNow = () =>
    localStore
      .snapshot()
      .workItems.find((workItem) => workItem._id === workItemId);
  // The item's write goes first and sends the comments once it lands, but
  // a reply goes before the write that waits for it (#1083).
  const write = itemNow()?.pendingSourceWrite;
  const ready = settleCommentsOf(workItemId).filter(
    (entry) => entry.ready && (!write || write.afterReply === entry.id),
  );
  if (ready.length === 0) return;
  await Promise.all(
    ready.map((queued) =>
      wideEvents.run(
        "settle_comment.send",
        { kind: "job", trigger: "system", detached: true },
        (job) => sendSettleComment(job, workItemId, queued, itemNow),
      ),
    ),
  );
}

async function sendSettleComment(
  job: Unit<AjourCatalog, "settle_comment.send">,
  workItemId: string,
  queued: PendingSettleComment,
  itemNow: () => LocalWorkItem | undefined,
) {
  job.set({
    backlog_item: { id: workItemId, settle_id: queued.settleId },
    plugin: { id: queued.pluginId },
    connection: { id: queued.connectionId },
    comment: {
      body_length: queued.body.length,
      for_agent: queued.agentClient !== undefined,
    },
  });
  // An agent's comment: read its access before taking the comment, so
  // what the item does meanwhile is checked below.
  let agentCheck: { allowed: boolean } | { error: unknown } | undefined;
  if (queued.agentClient) {
    try {
      const { access } = await readAgentCommentAccess({
        source: queued.pluginId,
        sourceConnectionId: queued.connectionId,
        sourceId: queued.sourceId,
      });
      agentCheck = { allowed: agentAccessAllows(access, "readWrite") };
    } catch (error) {
      agentCheck = { error };
    }
  }
  // A write that started meanwhile goes first and sends it after, unless
  // it waits for this reply.
  const waiting = itemNow()?.pendingSourceWrite;
  if (waiting && waiting.afterReply !== queued.id) {
    job.set({ comment: { result: "deferred" } }).end("noop");
    return;
  }
  // Marked before it leaves the queue, so its write never finds it lost.
  if (queued.reply) postingReplies.add(queued.id);
  try {
    await postSettleComment(job, workItemId, queued, itemNow, agentCheck);
  } finally {
    postingReplies.delete(queued.id);
  }
}

async function postSettleComment(
  job: Unit<AjourCatalog, "settle_comment.send">,
  workItemId: string,
  queued: PendingSettleComment,
  itemNow: () => LocalWorkItem | undefined,
  agentCheck: { allowed: boolean } | { error: unknown } | undefined,
) {
  const keptAsDraft = (
    reason:
      "settle_ended" | "access_check_failed" | "agent_access" | "post_failed",
  ) => job.set({ comment: { result: "kept_as_draft", draft_reason: reason } });
  const entry = takeSettleComment(queued.id);
  const item = itemNow();
  if (!entry || !item) {
    job.set({ comment: { result: "gone" } }).end("noop");
    return;
  }
  if (!commentActionStands(item, entry)) {
    keptAsDraft("settle_ended").cancel("settle_ended");
    keepAsDraft(workItemId, entry);
    return;
  }
  const held = {
    kind: "comment" as const,
    itemId: workItemId,
    pluginId: entry.pluginId,
    connectionId: entry.connectionId,
    sourceId: entry.sourceId,
    body: entry.body,
    ...(entry.agentClient ? { agentClient: entry.agentClient } : {}),
    ...(entry.reply
      ? {
          replyId: entry.id,
          ...(entry.settleId !== undefined ? { settleId: entry.settleId } : {}),
        }
      : {}),
  };
  // A reply whose hand-back is held is held with it: neither goes until
  // the user approves them in Sync review, the reply first (#1083).
  const replyWrite =
    entry.reply && item.pendingSourceWrite?.afterReply === entry.id
      ? item.pendingSourceWrite
      : undefined;
  if (replyWrite?.heldAt !== undefined) {
    holdCommentEdit(held);
    announceHeldEdit(item);
    job.set({ comment: { result: "held" } }).refuse("access_off");
    return;
  }
  const author = entry.agentClient ? `${entry.agentClient}'s` : "your";
  if (agentCheck && "error" in agentCheck) {
    keptAsDraft("access_check_failed").fail(agentCheck.error);
    keepCommentAsDraft(workItemId, entry.body);
    showErrorToast({
      title: `Couldn't post ${author} comment on "${item.title}"`,
      description: `${agentCheck.error instanceof Error ? agentCheck.error.message : "Unknown error"} It's kept as a draft on the item.`,
    });
    return;
  }
  if (agentCheck && !agentCheck.allowed) {
    keptAsDraft("agent_access").refuse("agent_access");
    keepCommentAsDraft(workItemId, entry.body);
    showErrorToast({
      title: `${entry.agentClient}'s comment on "${item.title}" wasn't posted`,
      description:
        "Agents can no longer post comments on its connection. It's kept as a draft on the item.",
    });
    return;
  }
  try {
    const { comment } = await job.enter(() =>
      postItemComment(
        entry.pluginId,
        entry.connectionId,
        { sourceId: entry.sourceId, body: entry.body },
        // An agent's comment: the API checks its access at the post.
        entry.agentClient ? { agent: true } : undefined,
      ),
    );
    job.set({ comment: { result: "posted" } });
    announcePostedComment(entry, comment);
    // The reply landed: its hand-back goes now, unless its settle ended
    // while it was posted, as when the user unsettled the item.
    if (entry.reply) {
      const landedOn = itemNow();
      if (landedOn && commentActionStands(landedOn, entry)) {
        job.enter(() => localStore.releaseReplyWrite(workItemId, entry.id));
        void sendPendingSourceWrites([workItemId]);
      } else {
        job.enter(() =>
          localStore.dropReplyWrite(workItemId, entry.id, entry.settleId),
        );
      }
    }
  } catch (error) {
    // A reply whose settle ended while it was posted stays the draft, even
    // refused because editing is off: held, it could go later on its own.
    const landedOn = itemNow();
    if (
      entry.reply &&
      isAccessOffError(error) &&
      !(landedOn && commentActionStands(landedOn, entry))
    ) {
      keptAsDraft("settle_ended").cancel("settle_ended");
      job.enter(() => keepAsDraft(workItemId, entry));
      return;
    }
    // Editing work items is off: the comment is held for review, and a
    // reply's hand-back with it.
    if (holdRefusedComment(error, held)) {
      job.set({ comment: { result: "held" } }).refuse("access_off");
      if (
        entry.reply &&
        itemNow()?.pendingSourceWrite?.afterReply === entry.id
      ) {
        job.enter(() => localStore.holdSourceWrite(workItemId));
      }
      return;
    }
    keptAsDraft("post_failed").fail(error);
    job.enter(() => keepAsDraft(workItemId, entry));
    showErrorToast({
      title: entry.reply
        ? `Couldn't post your reply on "${item.title}"`
        : `Couldn't post ${author} comment on "${item.title}"`,
      description: `${error instanceof Error ? error.message : "Unknown error"} It's kept as a draft on the item${entry.reply ? ", which wasn't handed back" : ""}.`,
    });
  }
}

/**
 * Whether the settle or snooze a comment was typed with still stands, and
 * the item comes from the comment's thread. A settle stands while the item
 * is still in it, settled or archived since. A snooze stands while the item
 * is active with that snooze, even once its time has passed. A held reply
 * lands by the same check, sent from Sync review (#1083).
 */
export function commentActionStands(
  item: LocalWorkItem,
  entry: Pick<
    PendingSettleComment,
    "pluginId" | "connectionId" | "sourceId" | "settleId" | "snoozedUntil"
  >,
) {
  if (!isCommentSourceOf(item, entry)) return false;
  return entry.snoozedUntil === undefined
    ? item.status !== "active" && isOfSettle(entry, item.settleId)
    : item.status === "active" && isOfSnooze(entry, item.snoozedUntil);
}

/**
 * The comments of settles another settle replaced (#1083), as Reply and
 * hand back's settle again does, by item and settle: Undo of the newer
 * settle puts them back in the queue. With them, the item's draft before
 * and after they joined it.
 */
interface DisplacedComments {
  entries: PendingSettleComment[];
  draftBefore: string;
  draftAfter: string;
}
const displaced = new Map<string, DisplacedComments>();
const displacedKey = (itemId: string, settleId: string | undefined) =>
  `${itemId}\n${settleId ?? ""}`;

/**
 * Turns an item's waiting settle comments into drafts as soon as its settle
 * ends: the item is active again, whether unsettled, restored, returned by a
 * sync, undone or put back by a failed write. A settle that goes on into an
 * archive keeps them. So a later settle, of the item or of a parent carrying
 * it, never finds an earlier settle's comment. A snooze's comments turn into
 * drafts the same way when its snooze ends early: undone, unsnoozed, replaced
 * by another snooze, or ended by a settle.
 *
 * A settle that ends because the item took another, as Reply and hand
 * back's settle again does (#1083), keeps its comments in memory too: when
 * Undo puts that settle back, they wait in the queue again and leave the
 * draft, unless the draft changed meanwhile. Returns the unsubscribe.
 */
export function watchSettleEnds() {
  const lifecyclesOf = () =>
    new Map(
      localStore.snapshot().workItems.map((workItem) => [
        workItem._id,
        {
          status: workItem.status,
          settleId: workItem.settleId,
          snoozedUntil: workItem.snoozedUntil,
        },
      ]),
    );
  let before = lifecyclesOf();
  const unsubscribe = localStore.subscribe(() => {
    const now = lifecyclesOf();
    const ended: {
      id: string;
      settle?: { id: string | undefined; replaced: boolean };
      snoozedUntil?: number;
    }[] = [];
    const returned: { id: string; settleId: string | undefined }[] = [];
    for (const [id, current] of now) {
      const previous = before.get(id);
      if (!previous) continue;
      if (
        displaced.size > 0 &&
        current.status !== "active" &&
        current.settleId !== previous.settleId &&
        displaced.has(displacedKey(id, current.settleId))
      ) {
        returned.push({ id, settleId: current.settleId });
      }
      // The settle ended: the item was settled or archived, now active, or
      // it took another settle, as Reply and hand back's settle again does
      // and its Undo puts back. An earlier settle's comment still waiting
      // then turns into a draft, as it would at its send, since a comment
      // goes only with the settle it was typed with.
      const settleEnded =
        previous.status !== "active" &&
        (current.status === "active" || current.settleId !== previous.settleId);
      // The snooze ended: another snooze, none, or a settle.
      const snoozeEnded =
        previous.snoozedUntil !== undefined &&
        previous.status === "active" &&
        (current.snoozedUntil !== previous.snoozedUntil ||
          current.status !== "active");
      if (settleEnded || snoozeEnded) {
        ended.push({
          id,
          settle: settleEnded
            ? {
                id: previous.settleId,
                replaced: current.status !== "active",
              }
            : undefined,
          snoozedUntil: snoozeEnded ? previous.snoozedUntil : undefined,
        });
      }
      // Back on the user's plate: no replaced settle comes back.
      if (current.status === "active" && previous.status !== "active") {
        for (const key of displaced.keys()) {
          if (key.startsWith(`${id}\n`)) displaced.delete(key);
        }
      }
    }
    before = now;
    // A replaced settle came back first, so its comments leave the draft
    // before the newer settle's go into it.
    for (const { id, settleId } of returned) {
      const key = displacedKey(id, settleId);
      const kept = displaced.get(key);
      displaced.delete(key);
      if (kept) requeue(id, kept);
    }
    if (ended.length === 0) return;
    const queued = new Set(settleCommentItemIds());
    for (const { id, settle, snoozedUntil } of ended) {
      if (settle) draftHeldReplies(id, settle.id);
      // A held hand-back whose reply already landed goes with its settle.
      if (
        settle?.id !== undefined &&
        localStore.snapshot().workItems.find((item) => item._id === id)
          ?.pendingSourceWrite?.handBackOf === settle.id
      ) {
        localStore.dropHandBack(id, settle.id);
      }
      if (!queued.has(id)) continue;
      const draftBefore = settle?.replaced ? (getCommentDraft(id) ?? "") : "";
      // Only that action's: a newer one's comments, queued meanwhile in
      // another window, keep waiting.
      const drafted = keepAsDrafts(
        id,
        settleCommentsOf(id).filter(
          (entry) =>
            (settle !== undefined && isOfSettle(entry, settle.id)) ||
            isOfSnooze(entry, snoozedUntil),
        ),
      );
      const ofSettle = drafted.filter(
        (entry) => entry.snoozedUntil === undefined,
      );
      if (settle?.replaced && ofSettle.length > 0) {
        displaced.set(displacedKey(id, settle.id), {
          entries: ofSettle,
          draftBefore,
          draftAfter: getCommentDraft(id) ?? "",
        });
      }
    }
  });
  return () => {
    unsubscribe();
    displaced.clear();
  };
}

/**
 * A held reply goes only with the settle it came with (#1083): once that
 * settle ends, it is the item's draft, and its hand-back doesn't go.
 */
function draftHeldReplies(itemId: string, settleId: string | undefined) {
  for (const edit of heldCommentEdits()) {
    if (
      edit.kind !== "comment" ||
      edit.itemId !== itemId ||
      edit.replyId === undefined ||
      edit.settleId !== settleId
    ) {
      continue;
    }
    dropHeldCommentEdit(edit.id);
    keepCommentAsDraft(itemId, edit.body);
    localStore.dropReplyWrite(itemId, edit.replyId, edit.settleId);
  }
}

/**
 * Queues again the comments of a settle Undo put back (#1083), and sends
 * those already ready. Only while the item's draft is exactly as they left
 * it: once the user edited it, or anything else joined it, they stay there.
 */
function requeue(itemId: string, kept: DisplacedComments) {
  if ((getCommentDraft(itemId) ?? "") !== kept.draftAfter) return;
  setCommentDraft(itemId, kept.draftBefore);
  for (const entry of kept.entries) queueSettleComment(entry);
  if (kept.entries.some((entry) => entry.ready)) {
    void sendSettleComments(itemId);
  }
}

/**
 * A settle's or snooze's Undo window closed: its comment goes once the
 * item's write lands, or now if nothing waits. One another settle
 * displaced keeps that it is ready, for when Undo puts its settle back.
 */
export function releaseSettleComment(commentId: string, workItemId: string) {
  markSettleCommentReady(commentId);
  for (const [key, kept] of displaced) {
    if (kept.entries.some((entry) => entry.id === commentId)) {
      displaced.set(key, {
        ...kept,
        entries: kept.entries.map((entry) =>
          entry.id === commentId ? { ...entry, ready: true } : entry,
        ),
      });
    }
  }
  return sendSettleComments(workItemId);
}

/** The source writes waiting now, which the launch flush sends. Held ones wait for review. */
export function pendingSourceWriteCount() {
  return localStore
    .snapshot()
    .workItems.filter(
      (workItem) => workItem.pendingSourceWrite && !isSourceWriteHeld(workItem),
    ).length;
}

/** At launch, sends the settle comments left from a session that quit during Undo. */
export async function flushSettleComments() {
  markSettleCommentsReady();
  await Promise.all(settleCommentItemIds().map(sendSettleComments));
}

/** Compatibility for the explicit settle rule workflow. */
export const canWriteSettle = canWriteToSource;
