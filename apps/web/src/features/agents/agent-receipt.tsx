import { memo, useId, useState, useSyncExternalStore } from "react";
import { RiCheckLine } from "@remixicon/react";
import type {
  AgentTurnAction,
  TimesheetChatEntryChange,
} from "@ajour/shared/agent-runs";
import { Value } from "@/components/ui/value";
import { changedParts, receiptMinutes } from "@/domain/agents/entry-receipt";
import type { ReceiptUndo } from "@/domain/agents/timesheet-chat";
import { formatClockDuration } from "@/domain/time/duration";
import type { LocalProject } from "@/domain/local-state";
import { useLocalState } from "@/lib/local-hooks";
import {
  getTimesheetChats,
  openTimesheetChat,
  subscribeTimesheetChats,
} from "@/lib/timesheet-chats";
import { ProjectIcon } from "@/lib/project-icons";
import { cn } from "@/lib/utils";

/*
 * A timesheet chat's write, in the chat (the agent panel). An entry write
 * is a receipt: "✓ Edited 5 entries · 2:05" with Undo, then the entries as
 * the Day view draws them, the changed parts tinted with the accent and
 * the old value read out to assistive technology and in a tooltip. The
 * first three show; the rest open under "N more". Any other write is a
 * quiet line, with Open when it started a chat, such as a scheduled task's
 * run (#1163).
 */

/** How many of a receipt's entries show before "N more". */
export const RECEIPT_ROWS_SHOWN = 3;

const MINUTE = 60_000;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function weekday(localDate: string) {
  const [year, month, day] = localDate.split("-").map(Number);
  return WEEKDAYS[new Date(Date.UTC(year!, month! - 1, day!)).getUTCDay()]!;
}

/**
 * A changed part: lit, with what it was for a screen reader and a tooltip.
 * A new entry has no part lit: its receipt says it was added.
 */
function Changed({
  lit,
  was,
  children,
}: {
  lit: boolean;
  was: string | undefined;
  children: string;
}) {
  if (!lit) return <>{children}</>;
  return (
    <mark
      className="agent-receipt-changed"
      {...(was === undefined ? {} : { title: `Was: ${was}` })}
    >
      {children}
      {was === undefined ? null : <span className="sr-only"> (was {was})</span>}
    </mark>
  );
}

function ReceiptRow({
  change,
  project,
}: {
  change: TimesheetChatEntryChange;
  /** The entry's project as it is now, for its mark. */
  project: LocalProject | undefined;
}) {
  const shown = change.after ?? change.before!;
  const parts = changedParts(change);
  const before = change.before;
  const state = !change.before ? "added" : !change.after ? "deleted" : "edited";
  return (
    <li className="agent-receipt-row" data-state={state}>
      <ProjectIcon
        icon={project?.icon}
        color={project?.color ?? "var(--text-tertiary)"}
        className="agent-receipt-dot"
        fallback="dot"
      />
      <span className="agent-receipt-main">
        {state === "added" ? <span className="sr-only">Added: </span> : null}
        {state === "deleted" ? (
          <span className="sr-only">Deleted: </span>
        ) : null}
        <span
          className={cn(
            "agent-receipt-note",
            !shown.note && "agent-receipt-empty",
          )}
        >
          <Changed
            lit={parts.note}
            was={before ? before.note || "No note" : undefined}
          >
            {shown.note || "No note"}
          </Changed>
        </span>
        {shown.label ? (
          <span className="agent-receipt-label">
            {" · "}
            <Changed
              lit={parts.label}
              was={before ? before.label || "No project" : undefined}
            >
              {shown.label}
            </Changed>
          </span>
        ) : null}
      </span>
      <Value tone="muted" className="agent-receipt-value">
        <Changed
          lit={parts.minutes}
          was={
            before ? formatClockDuration(before.minutes * MINUTE) : undefined
          }
        >
          {formatClockDuration(shown.minutes * MINUTE)}
        </Changed>
      </Value>
      <Value tone="muted" className="agent-receipt-day">
        <Changed
          lit={parts.date}
          was={before ? weekday(before.date) : undefined}
        >
          {weekday(shown.date)}
        </Changed>
      </Value>
    </li>
  );
}

/**
 * Open on a write that started a chat, once Recent has it: a scheduled
 * task's run waits while the agent is busy, so its chat starts only once
 * the reply that asked for it ended. Subscribed to that alone, so a reply
 * that streams in draws no line again.
 */
function OpenChat({ chatId }: { chatId: string }) {
  const kept = useSyncExternalStore(subscribeTimesheetChats, () =>
    getTimesheetChats().chats.some((chat) => chat.id === chatId),
  );
  if (!kept) return null;
  return (
    <button
      type="button"
      className="agent-link-button"
      onClick={() => openTimesheetChat(chatId)}
    >
      Open
    </button>
  );
}

/** Undo on a write, then what it did. */
function UndoControl({
  undo,
  onUndo,
}: {
  undo: ReceiptUndo | undefined;
  onUndo: () => void;
}) {
  if (undo === "undone")
    return <span className="agent-receipt-note-quiet">Undone</span>;
  return (
    <button
      type="button"
      className="agent-link-button"
      disabled={undo === "undoing"}
      onClick={onUndo}
    >
      Undo
    </button>
  );
}

/**
 * Memoized: an action and its Undo state keep their identity while a reply
 * streams in beside them, so a streamed piece draws no receipt again.
 */
export const ChatAction = memo(function ChatAction({
  action,
  undo,
  onUndo,
}: {
  action: AgentTurnAction;
  undo: ReceiptUndo | undefined;
  /** Stable across renders. */
  onUndo(
    actionId: string,
    undoToken: string,
    kind: AgentTurnAction["kind"],
  ): void;
}) {
  const [expanded, setExpanded] = useState(false);
  const moreId = useId();
  const state = useLocalState();
  const entries = action.entries ?? [];
  const refused = typeof undo === "object" ? undo.refused : undefined;
  const undoControl = action.undoToken ? (
    <UndoControl
      undo={undo}
      onUndo={() =>
        action.undoToken && onUndo(action.id, action.undoToken, action.kind)
      }
    />
  ) : null;

  if (entries.length === 0) {
    return (
      <li className="agent-chat-line">
        <RiCheckLine aria-hidden="true" className="agent-receipt-check" />
        <span className={cn(undo === "undone" && "line-through")}>
          {action.text}
        </span>
        {action.chat ? <OpenChat chatId={action.chat} /> : null}
        {undoControl}
        {refused ? (
          <span role="alert" className="agent-card-error">
            {refused}
          </span>
        ) : null}
      </li>
    );
  }

  const count = action.entryCount ?? entries.length;
  const minutes = receiptMinutes(entries, count);
  const shown = expanded ? entries : entries.slice(0, RECEIPT_ROWS_SHOWN);
  const projectOf = (entryId: string) => {
    const entry = state.timesheetEntries.find(
      (candidate) => candidate._id === entryId,
    );
    return state.projects.find(
      (candidate) => candidate._id === entry?.projectId,
    );
  };
  const hidden = count - shown.length;
  const hiddenDays = [
    ...new Set(
      entries
        .slice(RECEIPT_ROWS_SHOWN)
        .map((change) => weekday((change.after ?? change.before!).date)),
    ),
  ];
  return (
    <li className="agent-receipt" data-undone={undo === "undone" || undefined}>
      <div className="agent-receipt-head">
        <RiCheckLine aria-hidden="true" className="agent-receipt-check" />
        <span className="agent-receipt-title">{action.text}</span>
        {minutes !== undefined && minutes > 0 ? (
          <Value tone="muted">· {formatClockDuration(minutes * MINUTE)}</Value>
        ) : null}
        <span className="flex-1" />
        {undoControl}
      </div>
      <ul id={moreId} className="agent-receipt-rows">
        {shown.map((change) => (
          <ReceiptRow
            key={change.entryId}
            change={change}
            project={projectOf(change.entryId)}
          />
        ))}
      </ul>
      {hidden > 0 && !expanded ? (
        <button
          type="button"
          className="agent-receipt-more"
          aria-expanded={false}
          aria-controls={moreId}
          onClick={() => setExpanded(true)}
        >
          {hidden} more
          {hiddenDays.length > 0 && entries.length === count
            ? ` · ${hiddenDays.join(", ")}`
            : ""}
        </button>
      ) : null}
      {expanded && count > entries.length ? (
        <p className="agent-receipt-more">
          And {count - entries.length} more not listed
        </p>
      ) : null}
      {refused ? (
        <p role="alert" className="agent-card-error agent-receipt-refusal">
          {refused}
        </p>
      ) : null}
    </li>
  );
});
