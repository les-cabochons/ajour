import type {
  AgentTurnBlocker,
  AgentTurnEvent,
} from "@ajour/shared/agent-runs";

/*
 * One reply to a message, as its agent turn streams it in: sent, or
 * waiting behind another turn or an agent run, then streaming, and it ends
 * done, stopped or failed with what came so far. It knows nothing of where
 * the message came from, so any chat of the agent panel can use it. Deck's
 * asks follow the same steps in `domain/deck/ask.ts`, with their own
 * carried question and clone.
 */

export type TurnReply =
  /** Sent, or running before its first text. */
  | { kind: "asking" }
  /** Another turn, or an agent run, holds the agent. */
  | { kind: "waiting"; waitingFor: AgentTurnBlocker }
  | { kind: "streaming"; pieces: string[] }
  | { kind: "done"; text: string; historyLost?: true }
  | { kind: "stopped"; text: string }
  | { kind: "failed"; text: string; message: string };

export const startReply = (): TurnReply => ({ kind: "asking" });

/** The text so far. */
export function replyText(reply: TurnReply): string {
  switch (reply.kind) {
    case "streaming":
      return reply.pieces.join("");
    case "done":
    case "stopped":
    case "failed":
      return reply.text;
    default:
      return "";
  }
}

/** Whether the turn is still going, so Stop shows and nothing else is sent. */
export function replyGoing(reply: TurnReply): boolean {
  return (
    reply.kind === "asking" ||
    reply.kind === "waiting" ||
    reply.kind === "streaming"
  );
}

/** The reply couldn't start, or its turn failed, keeping what came. */
export function failReply(reply: TurnReply, message: string): TurnReply {
  return { kind: "failed", text: replyText(reply), message };
}

/** The reply stopped before its turn ended, keeping what came. */
export function stopReply(reply: TurnReply): TurnReply {
  return { kind: "stopped", text: replyText(reply) };
}

/**
 * Moves the reply on with one event of its turn. A reply that ended takes
 * nothing more, and the turn's writes are the chat's, not the reply's.
 */
export function applyReplyEvent(
  reply: TurnReply,
  event: AgentTurnEvent,
): TurnReply {
  if (!replyGoing(reply)) return reply;
  switch (event.type) {
    case "waiting":
      return reply.kind === "streaming"
        ? reply
        : { kind: "waiting", waitingFor: event.waitingFor };
    case "started":
      return reply.kind === "waiting" ? { kind: "asking" } : reply;
    case "text": {
      const pieces = reply.kind === "streaming" ? [...reply.pieces] : [];
      pieces[event.index] = event.text;
      return { kind: "streaming", pieces };
    }
    case "ended":
      if (event.outcome === "done") {
        return {
          kind: "done",
          text: replyText(reply),
          ...(event.historyLost ? { historyLost: true as const } : {}),
        };
      }
      if (event.outcome === "cancelled") return stopReply(reply);
      return failReply(reply, event.error ?? "The reply couldn't be finished.");
    // A write's card is the chat's, not the reply's (#1040).
    case "action":
    case "approval":
    case "approval-settled":
    case "conversation-closed":
      return reply;
  }
}
