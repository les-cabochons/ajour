import { commentSourceOf, type CommentSource } from "@/domain/backlog/comments";
import type {
  ProcessHandBackChange,
  ProcessReading,
} from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";
import { canWriteSettle } from "@/features/backlog/backlog-source-writes";
import {
  settleWithUndo,
  type SettleResult,
} from "@/features/backlog/settle-dialog";
import {
  CANT_WRITE_SOURCE,
  readProcessNow,
  readSettleHandBack,
} from "@/features/backlog/settle-hand-back";
import { getCachedPluginsOverview } from "@/lib/app-api";
import {
  draftAfterSend,
  getCommentDraft,
  keepCommentAsDraft,
  setCommentDraft,
} from "@/lib/comment-drafts";
import { localStore } from "@/lib/local-store";

/**
 * Whether Reply and hand back (#1083) can answer the item now: what the
 * hand-back writes and what the reply's comments take, or why it can't.
 * `thread` while a live handoff waits on the user: they answer in its
 * thread, not in the tracker. Undefined while the item isn't with the
 * user, so nothing offers it.
 */
export type ReplyHandBack =
  | {
      kind: "ready";
      change: ProcessHandBackChange;
      /** Where the reply goes, with what its comments take. */
      comments: CommentSource;
    }
  | { kind: "refused"; reason: string }
  | { kind: "thread" };

/**
 * Reads Reply and hand back on the item. `process` is a reading the caller
 * already has of the same items, such as the shared one the page renders
 * from (`useNeedsYou`), with the item from it; without one, it reads the
 * stored items now.
 */
export function readReplyHandBack(
  workItem: LocalWorkItem,
  process?: ProcessReading,
): ReplyHandBack | undefined {
  const reading = process ?? readProcessNow();
  const item = process
    ? workItem
    : (localStore
        .snapshot()
        .workItems.find((candidate) => candidate._id === workItem._id) ??
      workItem);
  const withReading = reading.withOf(item);
  if (withReading?.with !== "you") return undefined;
  if (withReading.by === "handoff") return { kind: "thread" };
  const plan = readSettleHandBack(item, {}, reading);
  if (!plan) {
    const name = reading.specOf(item)?.profile.name ?? "Its process";
    return {
      kind: "refused",
      reason: `${name} doesn't say how to put an item with an agent.`,
    };
  }
  if (plan.kind === "refused") return plan;
  if (!canWriteSettle(item)) {
    return { kind: "refused", reason: CANT_WRITE_SOURCE };
  }
  const comments = commentSourceOf(item, getCachedPluginsOverview());
  if (!comments) {
    return {
      kind: "refused",
      reason: "Its plugin doesn't post comments from Ajour.",
    };
  }
  return { kind: "ready", change: plan.change, comments };
}

/**
 * Whether a row, a menu or the sidebar offers Reply on the item: it is
 * with the user by its profile's rules, not by a live handoff, and the
 * profile says how to put an item with an agent. Cheap enough for every
 * row: the reading caches each item's With.
 */
export function offersReply(process: ProcessReading, item: LocalWorkItem) {
  const withReading = process.withOf(item);
  return (
    withReading?.with === "you" &&
    withReading.by === "rules" &&
    process.specOf(item)?.profile.withChanges?.agent !== undefined
  );
}

/**
 * Reply and hand back (#1083): settles the item with the reply as its
 * comment and the profile's hand-back, as Settle with a comment does, so
 * the item leaves Needs you at once. Both are the user's writes: they go
 * when the Undo toast closes, the reply first and the hand-back once it
 * lands, and Undo cancels both, keeping the reply as the item's draft. A
 * reply that can't be posted stays the draft, and nothing is handed back
 * (ADR 0008). The hand-back says what to write: no settle rule joins it
 * and no dialog asks, so a rule's state can't keep the item with the user.
 * Only the item is settled: its subitems keep their own With. An item
 * already settled is settled again.
 *
 * The reply is typed in the item's comment draft, and leaves it before the
 * settle: an earlier settle's comment this one displaces is then all it
 * adds to the draft, which Undo can queue again. A reply that isn't queued
 * stays the draft.
 */
export function replyAndHandBack(
  workItem: LocalWorkItem,
  reply: string,
): SettleResult {
  if (readReplyHandBack(workItem)?.kind !== "ready" || !reply.trim()) {
    return { settled: false };
  }
  const draft = getCommentDraft(workItem._id) ?? "";
  const without = draftAfterSend(draft, reply);
  setCommentDraft(workItem._id, without);
  let result: SettleResult;
  try {
    result = settleWithUndo(workItem, {
      comment: reply,
      behavior: "reply",
      includeSubitems: false,
    });
  } catch (error) {
    // Refused, as when another window wrote first: the reply goes back,
    // after any text the draft gained meanwhile.
    if ((getCommentDraft(workItem._id) ?? "") === without) {
      setCommentDraft(workItem._id, draft);
    } else {
      keepCommentAsDraft(workItem._id, reply);
    }
    throw error;
  }
  // Nothing changed: the draft is as it was.
  if (!result.settled) setCommentDraft(workItem._id, draft);
  else if (!result.commentQueued) keepCommentAsDraft(workItem._id, reply);
  return result;
}
