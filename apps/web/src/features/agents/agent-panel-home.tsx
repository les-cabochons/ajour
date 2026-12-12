import { useMemo } from "react";
import {
  RiArrowRightSLine,
  RiBrushLine,
  RiCalendarLine,
  RiCalendarScheduleLine,
  RiPencilLine,
  RiPieChartLine,
  RiPlayFill,
} from "@remixicon/react";
import type { AgentTaskStatus } from "@ajour/shared/agent-runs";
import type { AgentsSnapshot } from "@ajour/shared/agent-tools";
import { SectionHeading } from "@/components/section-heading";
import { Value } from "@/components/ui/value";
import {
  briefWeek,
  type ChatSuggestion,
} from "@/domain/agents/chat-suggestions";
import {
  taskChatState,
  type TimesheetChat,
} from "@/domain/agents/timesheet-chat";
import { formatClockDuration } from "@/domain/time/duration";
import { isDateLocked } from "@/domain/time/locked-weeks";
import { useLocalState } from "@/lib/local-hooks";
import { todayIsoDate } from "@/lib/utils";
import {
  AgentTimeline,
  NowCards,
  TaskChatMark,
  type SessionActions,
} from "./agent-session-cards";

/*
 * The agent panel's home, with no chat open or after New chat: the shown
 * week's saved total as the lead figure, a line of what it still needs,
 * the requests that would fix it, the recent chats, then what agents did.
 */

const ICONS = {
  calendar: RiCalendarLine,
  notes: RiPencilLine,
  tidy: RiBrushLine,
  fill: RiPieChartLine,
} as const;

/** "Yesterday", "10:42" today, or "Nov 26". */
function chatDate(at: number) {
  const date = new Date(at);
  const today = new Date();
  const sameDay = (left: Date, right: Date) =>
    left.toDateString() === right.toDateString();
  if (sameDay(date, today)) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (sameDay(date, yesterday)) return "Yesterday";
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function SuggestionRow({
  suggestion,
  onPrompt,
  onStartTask,
}: {
  suggestion: ChatSuggestion;
  onPrompt(prompt: string): void;
  onStartTask(task: AgentTaskStatus): void;
}) {
  const Icon = suggestion.kind === "task" ? RiPlayFill : ICONS[suggestion.id];
  const disabled =
    suggestion.kind === "task" ? suggestion.disabledReason : undefined;
  return (
    <li>
      <button
        type="button"
        className="agent-suggestion"
        data-kind={suggestion.kind}
        aria-disabled={disabled ? true : undefined}
        onClick={() => {
          if (suggestion.kind === "prompt") onPrompt(suggestion.prompt);
          else if (!disabled) onStartTask(suggestion.task);
        }}
      >
        <span className="agent-suggestion-icon" aria-hidden="true">
          <Icon />
        </span>
        <span className="agent-suggestion-text">
          <span className="agent-suggestion-title">{suggestion.title}</span>
          {suggestion.detail ? (
            <span className="agent-suggestion-detail">{suggestion.detail}</span>
          ) : null}
        </span>
        <RiArrowRightSLine aria-hidden="true" className="agent-suggestion-go" />
      </button>
    </li>
  );
}

export function AgentPanelHome({
  weekOf,
  snapshot,
  actions,
  shownInChats,
  chats,
  tasks,
  tasksBlocked,
  onPrompt,
  onStartTask,
  onOpenChat,
}: {
  weekOf: string;
  snapshot: AgentsSnapshot | null;
  actions: SessionActions;
  /** The task chats' sessions, which show in their own chat only. */
  shownInChats?: ReadonlySet<string>;
  chats: readonly TimesheetChat[];
  tasks: readonly AgentTaskStatus[];
  tasksBlocked?: string;
  onPrompt(prompt: string): void;
  onStartTask(task: AgentTaskStatus): void;
  onOpenChat(id: string): void;
}) {
  const state = useLocalState();
  const today = todayIsoDate();
  const brief = useMemo(
    () =>
      briefWeek({
        weekOf,
        today,
        entries: state.timesheetEntries,
        projects: state.projects,
        capacityTargets: state.userPreferences.weeklyCapacityTargets,
        submitted: isDateLocked(state, weekOf),
        tasks,
        ...(tasksBlocked ? { tasksBlocked } : {}),
      }),
    [state, weekOf, today, tasks, tasksBlocked],
  );
  const share =
    brief.targetMs > 0 ? Math.min(1, brief.totalMs / brief.targetMs) : 0;
  const recent = chats.filter((chat) => chat.entries.length > 0).slice(0, 5);

  return (
    <div className="agent-home">
      <section className="agent-week" aria-label="This week">
        <p className="agent-week-lead">
          <Value size="figure">{formatClockDuration(brief.totalMs)}</Value>
          <span className="agent-week-of">
            {brief.targetMs > 0
              ? `of ${formatClockDuration(brief.targetMs)} this week`
              : "this week"}
          </span>
        </p>
        {brief.targetMs > 0 ? (
          <div
            className="agent-week-bar"
            role="progressbar"
            aria-label="Logged of the week's target"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(share * 100)}
          >
            <span style={{ width: `${share * 100}%` }} />
          </div>
        ) : null}
        {brief.findings.length > 0 ? (
          <p className="agent-week-findings">{brief.findings.join(" · ")}</p>
        ) : null}
      </section>
      <NowCards
        snapshot={snapshot}
        actions={actions}
        {...(shownInChats ? { shownInChats } : {})}
      />
      {brief.suggestions.length > 0 ? (
        <section aria-labelledby="agent-suggested">
          <SectionHeading id="agent-suggested">Suggested</SectionHeading>
          <ul className="agent-suggestions">
            {brief.suggestions.map((suggestion) => (
              <SuggestionRow
                key={suggestion.id}
                suggestion={suggestion}
                onPrompt={onPrompt}
                onStartTask={onStartTask}
              />
            ))}
          </ul>
        </section>
      ) : null}
      {recent.length > 0 ? (
        <section aria-labelledby="agent-recent">
          <SectionHeading id="agent-recent">Recent</SectionHeading>
          <ul className="agent-recent">
            {recent.map((chat) => {
              const state = taskChatState(chat, snapshot);
              return (
                <li key={chat.id}>
                  <button
                    type="button"
                    className="agent-recent-row"
                    data-state={state}
                    onClick={() => onOpenChat(chat.id)}
                  >
                    {chat.task ? <TaskChatMark state={state} /> : null}
                    <span className="agent-recent-title">
                      {chat.title || "Untitled chat"}
                    </span>
                    {chat.origin ? (
                      <span className="agent-recent-origin">
                        <RiCalendarScheduleLine aria-hidden="true" />
                        <span className="sr-only">Started by Ajour</span>
                      </span>
                    ) : null}
                    <span className="agent-recent-date">
                      {chatDate(chat.updatedAt)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      <AgentTimeline
        snapshot={snapshot}
        actions={actions}
        {...(shownInChats ? { shownInChats } : {})}
      />
    </div>
  );
}
