import { commentSourceOf, type CommentSource } from "@/domain/backlog/comments";
import type { ProcessHandBackChange } from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";
import { canWriteSettle } from "@/features/backlog/backlog-source-writes";
import {
  getSettleBehavior,
  settleWithUndo,
  type SettleResult,
} from "@/features/backlog/settle-dialog";
import { readSettleHandBack } from "@/features/backlog/settle-hand-back";
import { getCachedPluginsOverview } from "@/lib/app-api";

/**
 * Whether Reply and hand back (#1083) can answer the item now: what the
 * hand-back writes and what the reply's comments take, or why it can't.
 * Undefined while the item isn't with the user under a profile that hands
 * back, so nothing offers it.
 */
export type ReplyHandBack =
  | {
      kind: "ready";
      change: ProcessHandBackChange;
      /** Where the reply goes, with what its comments take. */
      comments: CommentSource;
    }
  | { kind: "refused"; reason: string };

export function readReplyHandBack(
  workItem: LocalWorkItem,
): ReplyHandBack | undefined {
  const plan = readSettleHandBack(workItem);
  if (!plan) return undefined;
  if (plan.kind === "refused") return plan;
  if (!canWriteSettle(workItem)) {
    return {
      kind: "refused",
      reason: "Its plugin can't write to the source now.",
    };
  }
  const comments = commentSourceOf(workItem, getCachedPluginsOverview());
  if (!comments) {
    return {
      kind: "refused",
      reason: "Its plugin doesn't post comments from Ajour.",
    };
  }
  return { kind: "ready", change: plan.change, comments };
}

/**
 * Reply and hand back (#1083): settles the item with the reply as its
 * comment and the profile's hand-back, as Settle with a comment does, so
 * the item leaves Needs you at once. Both are the user's writes: they go
 * when the Undo toast closes, the hand-back first, and Undo cancels both,
 * keeping the reply as the item's draft. A settle rule that applies a
 * change joins it; one that asks opens no dialog, since the hand-back says
 * what to write. Only the item is settled: its subitems keep their own
 * With. An item already settled is settled again.
 */
export function replyAndHandBack(
  workItem: LocalWorkItem,
  reply: string,
): SettleResult {
  if (readReplyHandBack(workItem)?.kind !== "ready" || !reply.trim()) {
    return { settled: false };
  }
  const rule = getSettleBehavior(workItem);
  return settleWithUndo(workItem, {
    change: rule.kind === "apply" ? rule.change : undefined,
    comment: reply,
    behavior: "reply",
    includeSubitems: false,
  });
}
