import { randomUUID } from "node:crypto";
import type {
  AgentTurnEvent,
  ToolApprovalAnswer,
  ToolApprovalOutcome,
} from "../../../packages/shared/agent-runs.ts";
import type { BridgeCallTurn } from "./mcp-bridge.ts";

/*
 * A chat's calls in Ask (#1040, ADR 0041): each write and task start waits
 * here, before the window or the runner sees it, until the user answers
 * the card in the chat. The card is an `approval` event of the call's turn,
 * and `approval-settled` says how it ended: Allow, Deny, the wait running
 * out, or Stop, which withdraws every card of its turn. A call waits at
 * most as long as `wait_for_answer` does, under the agents' tool timeouts.
 */

interface Held {
  turn: BridgeCallTurn;
  finish: (outcome: ToolApprovalOutcome) => void;
}

export interface ToolApprovalsOptions {
  /** Sends a turn's event on the window's stream. */
  publish: (event: AgentTurnEvent) => void;
  /** How long a call waits for the user. */
  waitMs: number;
  now?: () => number;
}

export class ToolApprovals {
  private readonly held = new Map<string, Held>();
  private readonly options: ToolApprovalsOptions;

  constructor(options: ToolApprovalsOptions) {
    this.options = options;
  }

  /** Holds the call until the user answers its card, or it can't wait. */
  ask(
    turn: BridgeCallTurn,
    tool: string,
    input: Record<string, unknown>,
  ): Promise<ToolApprovalOutcome> {
    const id = randomUUID();
    const now = this.options.now?.() ?? Date.now();
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => held.finish("expired"),
        this.options.waitMs,
      );
      timer.unref?.();
      const held: Held = {
        turn,
        finish: (outcome) => {
          if (!this.held.delete(id)) return;
          clearTimeout(timer);
          this.options.publish({
            type: "approval-settled",
            turnId: turn.turnId,
            conversationId: turn.conversationId,
            id,
            outcome,
          });
          resolve(outcome);
        },
      };
      this.held.set(id, held);
      this.options.publish({
        type: "approval",
        turnId: turn.turnId,
        conversationId: turn.conversationId,
        approval: { id, tool, input, expiresAt: now + this.options.waitMs },
      });
    });
  }

  /** The card's answer. False when that call no longer waits. */
  answer(turnId: string, id: string, answer: ToolApprovalAnswer): boolean {
    const held = this.held.get(id);
    if (!held || held.turn.turnId !== turnId) return false;
    held.finish(answer === "allow" ? "allowed" : "denied");
    return true;
  }

  /** Stop, or the turn's end: its cards go, and their calls are refused. */
  withdrawTurn(turnId: string) {
    for (const held of [...this.held.values()]) {
      if (held.turn.turnId === turnId) held.finish("withdrawn");
    }
  }

  /** Ajour quits: nothing waits any more. */
  withdrawAll() {
    for (const held of [...this.held.values()]) held.finish("withdrawn");
  }
}
