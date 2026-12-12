import { memo, useEffect, useId, useRef } from "react";
import { RiShieldUserLine } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import {
  approvalOpen,
  type ApprovalCardState,
} from "@/domain/agents/timesheet-chat";

/*
 * An Ask chat's card (#1040): a write the agent asked for waits here until
 * the user allows or denies it, the wait runs out, or the reply stops.
 * Once settled it stays in the chat as a quiet line saying how it ended.
 */

const SETTLED: Readonly<Record<ApprovalCardState, string>> = {
  waiting: "",
  answering: "",
  allowed: "Allowed.",
  denied: "Denied. Ajour didn't run it.",
  expired: "Not answered in time, so Ajour didn't run it.",
  withdrawn: "Withdrawn: the reply stopped before you answered.",
};

/** Whether typing has focus, so a new card doesn't take it away. */
function typing() {
  const active = document.activeElement;
  return (
    active instanceof HTMLElement &&
    (active.isContentEditable ||
      active.tagName === "TEXTAREA" ||
      active.tagName === "INPUT")
  );
}

export const ApprovalCard = memo(function ApprovalCard({
  id,
  question,
  state,
  onAnswer,
}: {
  id: string;
  question: string;
  state: ApprovalCardState;
  /** Stable across renders. */
  onAnswer(id: string, answer: "allow" | "deny"): void;
}) {
  const titleId = useId();
  const allow = useRef<HTMLButtonElement>(null);
  const open = approvalOpen(state);
  useEffect(() => {
    if (!typing()) allow.current?.focus();
    // Only when the card first shows.
  }, []);
  return (
    <li
      role="group"
      aria-labelledby={titleId}
      className="agent-card agent-approval"
      data-state={state}
    >
      <p className="agent-approval-head">
        <RiShieldUserLine aria-hidden="true" />
        <span id={titleId} className="agent-card-text">
          {question}
        </span>
      </p>
      {open ? (
        <div className="agent-card-actions">
          <Button
            ref={allow}
            size="sm"
            disabled={state === "answering"}
            onClick={() => onAnswer(id, "allow")}
          >
            Allow
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={state === "answering"}
            onClick={() => onAnswer(id, "deny")}
          >
            Deny
          </Button>
        </div>
      ) : (
        <p className="agent-chat-status" role="status">
          {SETTLED[state]}
        </p>
      )}
    </li>
  );
});
