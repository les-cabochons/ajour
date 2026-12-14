import { showErrorToast } from "@/components/ui/toast";
import { deleteItemComment } from "@/lib/app-api";
import { createDeviceQueue } from "@/lib/device-queue";
import { heldCommentEdits, holdRefusedComment } from "@/lib/held-edits";
import { wideEvents } from "@/lib/wide-events";

/**
 * Deleted comments waiting for their Undo window (ADR 0008, through ADR
 * 0001's mechanism): the comment hides at once, and the delete goes to the
 * source tool when the Undo toast closes, or at the next launch if Ajour
 * quit first. Kept per device, outside the local state.
 */
export const PENDING_COMMENT_DELETES_STORAGE_KEY =
  "ajour.pending-comment-deletes";

export interface PendingCommentDelete {
  itemId: string;
  pluginId: string;
  connectionId: string;
  sourceId: string;
  commentId: string;
  at: number;
}

const isPendingDelete = (value: unknown): value is PendingCommentDelete => {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    ["itemId", "pluginId", "connectionId", "sourceId", "commentId"].every(
      (key) => typeof entry[key] === "string",
    ) && typeof entry.at === "number"
  );
};

const queue = createDeviceQueue(PENDING_COMMENT_DELETES_STORAGE_KEY, (value) =>
  isPendingDelete(value) ? value : undefined,
);
const read = queue.read;
const write = queue.write;

/** Broken entries are dropped. */
export const parsePendingCommentDeletes = queue.parse;

/** A comment in one item's thread. Comment ids repeat across sources. */
export type CommentRef = Pick<
  PendingCommentDelete,
  "pluginId" | "connectionId" | "sourceId" | "commentId"
>;

const sameComment = (left: CommentRef, right: CommentRef) =>
  left.pluginId === right.pluginId &&
  left.connectionId === right.connectionId &&
  left.sourceId === right.sourceId &&
  left.commentId === right.commentId;

/** The deletes on their way to the source tool, out of the queue already. */
const sending: CommentRef[] = [];

type DeleteListener = (deleted: CommentRef | undefined) => void;
const listeners = new Set<DeleteListener>();

/**
 * Tells the listeners which comments wait now, and with `deleted`, that the
 * source tool deleted that comment, so a page read before holds it still.
 */
function changed(deleted?: CommentRef) {
  for (const listener of listeners) listener(deleted);
}

/**
 * Calls `listener` when the comments waiting to be deleted change, and with
 * the comment, once the source tool deleted it.
 */
export function subscribeCommentDeletes(listener: DeleteListener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The source tool deleted a held comment that Sync review sent. */
export function announceCommentDeleted(comment: CommentRef) {
  changed(comment);
}

/**
 * Every comment that waits to be deleted, so no one shows it: those in their
 * Undo window, those on their way, and those whose delete is held for
 * review.
 */
export function waitingCommentDeletes(): CommentRef[] {
  return [
    ...read(),
    ...sending,
    ...heldCommentEdits().flatMap((entry) =>
      entry.kind === "commentDelete" ? [entry] : [],
    ),
  ];
}

/** The thread's comments that wait to be deleted, so it keeps them hidden. */
export function pendingCommentDeleteIds(
  thread: Pick<CommentRef, "pluginId" | "connectionId" | "sourceId">,
) {
  return new Set(
    waitingCommentDeletes()
      .filter(
        (entry) =>
          entry.pluginId === thread.pluginId &&
          entry.connectionId === thread.connectionId &&
          entry.sourceId === thread.sourceId,
      )
      .map((entry) => entry.commentId),
  );
}

export function queueCommentDelete(entry: PendingCommentDelete) {
  write([...read().filter((pending) => !sameComment(pending, entry)), entry]);
  changed();
}

/** Undo: the comment stays and nothing is sent. */
export function cancelCommentDelete(comment: CommentRef) {
  write(read().filter((entry) => !sameComment(entry, comment)));
  changed();
}

/** The deletes waiting now, which the launch flush sends. */
export function pendingCommentDeleteCount() {
  return read().length;
}

/**
 * Sends a queued delete, as one `comment.delete` job. It leaves the queue
 * first, so a second call never sends it twice, and ends `noop`. Throws when
 * the source tool refuses it. A connection that can't edit work items holds
 * it instead, and the comment stays hidden: it answers `held`. The job
 * starts its own trace: it names Ajour's backlog item, never the comment's
 * ID in its source (ADR 0011).
 */
export function sendCommentDelete(
  comment: CommentRef,
): Promise<"sent" | "held" | "gone"> {
  return wideEvents.run(
    "comment.delete",
    { kind: "job", trigger: "system", detached: true },
    async (job) => {
      const entries = read();
      const entry = entries.find((pending) => sameComment(pending, comment));
      if (!entry) {
        job.end("noop");
        return "gone";
      }
      job.set({
        backlog_item: { id: entry.itemId },
        plugin: { id: entry.pluginId },
        connection: { id: entry.connectionId },
        comment: { queued_ms: Math.max(0, Date.now() - entry.at) },
      });
      // It stays hidden while it goes, as it was in the queue.
      const ref: CommentRef = {
        pluginId: entry.pluginId,
        connectionId: entry.connectionId,
        sourceId: entry.sourceId,
        commentId: entry.commentId,
      };
      sending.push(ref);
      write(entries.filter((pending) => !sameComment(pending, comment)));
      try {
        try {
          await deleteItemComment(entry.pluginId, entry.connectionId, {
            sourceId: entry.sourceId,
            commentId: entry.commentId,
          });
        } finally {
          // Once, whatever the answer, so it never takes another's place.
          sending.splice(sending.indexOf(ref), 1);
        }
      } catch (error) {
        // A held delete keeps it hidden from here; a refused one shows it.
        const held = holdRefusedComment(error, {
          kind: "commentDelete",
          itemId: entry.itemId,
          pluginId: entry.pluginId,
          connectionId: entry.connectionId,
          sourceId: entry.sourceId,
          commentId: entry.commentId,
        });
        changed();
        if (!held) throw error;
        job.refuse("access_off");
        return "held";
      }
      changed(ref);
      return "sent";
    },
  );
}

/** At launch, sends the deletes left from a session that quit during Undo. */
export async function flushPendingCommentDeletes() {
  await Promise.all(
    read().map(async (entry) => {
      try {
        await sendCommentDelete(entry);
      } catch (error) {
        showErrorToast({
          title: "A comment wasn't deleted",
          description: error instanceof Error ? error.message : undefined,
        });
      }
    }),
  );
}
