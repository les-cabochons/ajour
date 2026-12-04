import { useId, useState } from "react";
import {
  RiArrowRightSLine,
  RiPlayFill,
  RiQuestionLine,
} from "@remixicon/react";
import type {
  AgentActivity,
  AgentError,
  AgentQuestion,
  AgentSession,
  AgentsSnapshot,
} from "@ajour/shared/agent-tools";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Value } from "@/components/ui/value";
import { describeSessionTimeLeft } from "@/domain/agents/agent-sessions";
import { chatAgentName, isChatClient } from "@/domain/agents/chat-client";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

/*
 * The agent panel's cards for what agents do on their own: a plugin task's
 * run as a progress card with Stop, an external agent's session as a card
 * whose messages open under it, a question as an amber card with its
 * choices and an answer field, and each write, refusal or error as a quiet
 * line with its time. The home lists them by day; an open chat shows the
 * open questions and the running run above its messages.
 */

/** What the cards do, wired by the panel's host to the local API. */
export interface SessionActions {
  /** Sends the answer. A rejection shows its message under the question. */
  onAnswer(questionId: string, text: string): Promise<void>;
  /** Ends a session the agent left behind. A rejection shows its message. */
  onDismiss(sessionId: string): Promise<void>;
  /** Stops a run Ajour started. A rejection shows its message. */
  onStop(runId: string): Promise<void>;
  /**
   * The run the API still reports as going. A runner session keeps Stop
   * while its run is current, even after the session ended, because the
   * agent CLI can outlive its session.
   */
  currentRunId?: string | null;
}

const errorMessage = (cause: unknown) =>
  cause instanceof Error ? cause.message : "Unknown error";

/** "10:42", as a quiet line and a card name the time. */
export function ClockTime({ at }: { at: number }) {
  const date = new Date(at);
  return (
    <Value tone="muted" className="agent-line-time">
      <time dateTime={date.toISOString()}>
        {date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
      </time>
    </Value>
  );
}

export function QuestionCard({
  question,
  onAnswer,
}: {
  question: AgentQuestion;
  onAnswer: SessionActions["onAnswer"];
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const fieldId = useId();
  const send = async (answer: string) => {
    setError(null);
    setSending(true);
    try {
      await onAnswer(question.id, answer);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSending(false);
    }
  };
  return (
    <section
      className="agent-card agent-question"
      aria-label={`${chatAgentName(question.client)} asks`}
    >
      <p className="agent-question-who">
        <RiQuestionLine aria-hidden="true" />
        {chatAgentName(question.client)} asks
      </p>
      <p className="agent-card-text">{question.text}</p>
      {question.choices?.length ? (
        <div className="agent-card-actions">
          {question.choices.map((choice) => (
            <Button
              key={choice}
              variant="outline"
              size="sm"
              disabled={sending}
              onClick={() => void send(choice)}
            >
              {choice}
            </Button>
          ))}
        </div>
      ) : null}
      <form
        className="agent-question-answer"
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim()) void send(text.trim());
        }}
      >
        <label htmlFor={fieldId} className="sr-only">
          Your answer
        </label>
        <Textarea
          id={fieldId}
          rows={1}
          className="agent-question-field min-h-[var(--control-height)] py-1"
          placeholder="Your answer…"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              if (text.trim()) void send(text.trim());
            }
          }}
        />
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={!text.trim() || sending}
        >
          Send
        </Button>
      </form>
      {error ? (
        <p role="alert" className="agent-card-error">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/** Stop or Dismiss on a card, with the refusal under it. */
function EndButton({
  label,
  onEnd,
}: {
  label: "Dismiss" | "Stop";
  onEnd: () => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setError(null);
          onEnd().catch((cause: unknown) => setError(errorMessage(cause)));
        }}
      >
        {label}
      </Button>
      {error ? (
        <p role="alert" className="agent-card-error agent-card-wide">
          {error}
        </p>
      ) : null}
    </>
  );
}

function messageText(message: AgentSession["messages"][number]) {
  switch (message.kind) {
    case "update":
      return message.text;
    case "question":
      return `Asked: ${message.text}`;
    case "answer":
      return `You answered: ${message.text}`;
    case "end":
      return `Ended ${message.outcome}: ${message.summary}`;
  }
}

/** The session's latest update, or how it ended. */
function latestLine(session: AgentSession) {
  for (let index = session.messages.length - 1; index >= 0; index -= 1) {
    const message = session.messages[index]!;
    if (message.kind === "update") return message.text;
    if (message.kind === "end") return message.summary;
  }
  return undefined;
}

const STATE_LABEL: Record<AgentSession["state"], string> = {
  active: "Working",
  stalled: "Stalled",
  done: "Done",
  failed: "Failed",
  cancelled: "Stopped",
};

/** Time left on a session that is still going, read each half minute. */
function TimeLeft({ session }: { session: AgentSession }) {
  const now = useNow();
  const left = describeSessionTimeLeft(session, now);
  return left ? <> · {left}</> : null;
}

/**
 * One agent session as a card: a plugin task's run (it has a `runId`) with
 * Stop while it goes, or an external agent's session. Its title, its
 * client, its latest update and its time left; its messages open under it.
 * A run that ended shows its link.
 */
export function SessionCard({
  session,
  questions,
  actions,
}: {
  session: AgentSession;
  /** The session's open questions, which show as their own cards. */
  questions: readonly AgentQuestion[];
  actions: SessionActions;
}) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const going = session.state === "active" || session.state === "stalled";
  const { runId } = session;
  const stoppable = Boolean(runId && (going || runId === actions.currentRunId));
  const dismissable =
    !runId && (session.state === "stalled" || questions.length > 0);
  const latest = latestLine(session);
  const openIds = new Set(questions.map((question) => question.id));
  const messages = session.messages.filter(
    (message) =>
      message.kind !== "question" || !openIds.has(message.questionId),
  );
  return (
    <section
      className="agent-card agent-session"
      data-state={session.state}
      aria-label={session.title}
    >
      <div className="agent-session-top">
        <span
          aria-hidden="true"
          className={cn(
            "agent-session-dot",
            `agent-session-dot-${session.state}`,
          )}
        />
        <h3 className="agent-session-title">{session.title}</h3>
        {stoppable ? (
          <EndButton label="Stop" onEnd={() => actions.onStop(runId!)} />
        ) : dismissable ? (
          <EndButton
            label="Dismiss"
            onEnd={() => actions.onDismiss(session.id)}
          />
        ) : null}
      </div>
      {latest ? <p className="agent-card-text">{latest}</p> : null}
      <p className="agent-session-meta">
        {chatAgentName(session.client)} · {STATE_LABEL[session.state]}
        {going ? <TimeLeft session={session} /> : null}
      </p>
      {!going && session.link ? (
        <a
          href={session.link.url}
          target="_blank"
          rel="noreferrer"
          className="agent-link"
        >
          {session.link.label}
        </a>
      ) : null}
      {messages.length > 0 ? (
        <>
          <button
            type="button"
            className="agent-session-toggle"
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={() => setExpanded((shown) => !shown)}
          >
            <RiArrowRightSLine aria-hidden="true" />
            {expanded
              ? "Hide messages"
              : messages.length === 1
                ? "1 message"
                : `${messages.length} messages`}
          </button>
          {expanded ? (
            <ol id={listId} className="agent-session-messages">
              {messages.map((message, index) => (
                <li key={index} className="agent-line">
                  <ClockTime at={message.at} />
                  <span>{messageText(message)}</span>
                </li>
              ))}
            </ol>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

/**
 * The mark of a task chat in a list of chats, with its run's state; `dot`
 * draws the state's dot, where the row has none of its own.
 */
export function TaskChatMark({
  state,
  dot = false,
}: {
  state?: AgentSession["state"];
  dot?: boolean;
}) {
  return (
    <>
      {dot && state ? (
        <span
          aria-hidden="true"
          className={cn("agent-session-dot", `agent-session-dot-${state}`)}
        />
      ) : null}
      <RiPlayFill aria-hidden="true" className="agent-task-mark" />
      <span className="sr-only">
        Agent task{state ? `, ${STATE_LABEL[state].toLowerCase()}` : ""}:{" "}
      </span>
    </>
  );
}

/** Whether a session belongs at the top: a run or session still going. */
export const sessionGoing = (session: AgentSession) =>
  session.state === "active" || session.state === "stalled";

/**
 * The questions and sessions that need the user now, for the top of the
 * home and of an open chat: every open question, then each going session.
 * A task chat's session and its questions show at the top of its chat
 * instead, so the sessions in `shownInChats` are left out.
 */
export function NowCards({
  snapshot,
  actions,
  shownInChats,
}: {
  snapshot: AgentsSnapshot | null;
  actions: SessionActions;
  shownInChats?: ReadonlySet<string>;
}) {
  const sessions = (snapshot?.sessions ?? []).filter(
    (session) =>
      !shownInChats?.has(session.id) &&
      (sessionGoing(session) ||
        (session.runId !== undefined &&
          session.runId === actions.currentRunId)),
  );
  // A task chat's questions show in its chat.
  const questions = (snapshot?.openQuestions ?? []).filter(
    (question) =>
      question.sessionId === undefined ||
      !shownInChats?.has(question.sessionId),
  );
  if (sessions.length === 0 && questions.length === 0) return null;
  return (
    <div className="agent-now">
      {questions.map((question) => (
        <QuestionCard
          key={question.id}
          question={question}
          onAnswer={actions.onAnswer}
        />
      ))}
      {sessions.map((session) => (
        <SessionCard
          key={session.id}
          session={session}
          questions={questions.filter(
            (question) => question.sessionId === session.id,
          )}
          actions={actions}
        />
      ))}
    </div>
  );
}

type TimelineItem =
  | { kind: "session"; at: number; session: AgentSession }
  | { kind: "write"; at: number; activity: AgentActivity }
  | { kind: "error"; at: number; error: AgentError };

/** "Today", "Yesterday", or the day as "Nov 26". */
function dayLabel(at: number, now: number) {
  const day = new Date(at);
  const today = new Date(now);
  const startOf = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((startOf(today) - startOf(day)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return day.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    ...(day.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
}

/**
 * What agents did, newest first, by day: the sessions that ended (the
 * going ones show at the top), each write or refusal, and each error. A
 * task chat's session is in its chat, so `shownInChats` stays out.
 */
export function AgentTimeline({
  snapshot,
  actions,
  shownInChats,
}: {
  snapshot: AgentsSnapshot | null;
  actions: SessionActions;
  shownInChats?: ReadonlySet<string>;
}) {
  const now = useNow(60_000);
  if (!snapshot) return null;
  const items: TimelineItem[] = [
    ...snapshot.sessions
      .filter(
        (session) =>
          !shownInChats?.has(session.id) &&
          !sessionGoing(session) &&
          !(session.runId && session.runId === actions.currentRunId),
      )
      .map((session) => ({
        kind: "session" as const,
        at: session.endedAt ?? session.startedAt,
        session,
      })),
    // A chat's writes show once, as its receipts in the chat.
    ...snapshot.activity
      .filter((activity) => !isChatClient(activity.client))
      .map((activity) => ({
        kind: "write" as const,
        at: activity.at,
        activity,
      })),
    ...snapshot.errors.map((error) => ({
      kind: "error" as const,
      at: error.at,
      error,
    })),
  ].sort((left, right) => right.at - left.at);
  if (items.length === 0) return null;
  let lastDay = "";
  return (
    <ol className="agent-timeline" aria-label="What agents did">
      {items.map((item, index) => {
        const day = dayLabel(item.at, now);
        const separator = day !== lastDay;
        lastDay = day;
        return (
          <li key={`${item.kind}:${item.at}:${index}`} className="contents">
            {separator ? (
              <p className="agent-day" role="presentation">
                {day}
              </p>
            ) : null}
            {item.kind === "session" ? (
              <SessionCard
                session={item.session}
                questions={[]}
                actions={actions}
              />
            ) : item.kind === "write" ? (
              <p
                className={cn(
                  "agent-line",
                  item.activity.outcome === "refused" && "agent-line-quiet",
                )}
              >
                <ClockTime at={item.at} />
                <span>
                  {item.activity.client.name}:{" "}
                  {item.activity.outcome === "ok"
                    ? `${item.activity.action} · ${item.activity.objectTitle}`
                    : `Ajour refused ${item.activity.tool} · ${item.activity.reason}`}
                </span>
              </p>
            ) : (
              <p className="agent-line agent-line-error">
                <ClockTime at={item.at} />
                <span>
                  {item.error.client ? `${item.error.client.name}: ` : ""}
                  {item.error.message}
                </span>
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}
