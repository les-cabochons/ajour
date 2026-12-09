import type {
  ScheduledRun,
  ScheduledRunEnd,
} from "@ajour/shared/scheduled-tasks";
import { SCHEDULED_RUN_NOTE_MAX } from "@ajour/shared/scheduled-tasks";
import { chatGoing, type TimesheetChat } from "./timesheet-chat";

/*
 * How Settings › Scheduled tasks says a task's schedule and runs, and how a
 * run's chat ends as the run's outcome (#1021, #1022). Plain words, and
 * never "rule".
 */

/** The days of the week, Monday first, by their number (0 is Sunday). */
export const WEEK_DAYS: readonly {
  day: number;
  short: string;
  name: string;
}[] = [
  { day: 1, short: "Mon", name: "Monday" },
  { day: 2, short: "Tue", name: "Tuesday" },
  { day: 3, short: "Wed", name: "Wednesday" },
  { day: 4, short: "Thu", name: "Thursday" },
  { day: 5, short: "Fri", name: "Friday" },
  { day: 6, short: "Sat", name: "Saturday" },
  { day: 0, short: "Sun", name: "Sunday" },
];

/** A new task runs on weekdays. */
export const DEFAULT_SCHEDULED_DAYS: readonly number[] = [1, 2, 3, 4, 5];

/** Why a missed time was skipped, as its row says it. */
export const SKIPPED_CLOSED_REASON = "Ajour was closed";
/** Why a run that waited 30 minutes for the agent failed. */
export const BUSY_REASON = "Busy";

/** "18:00" as "18:00", and "09:05" as "9:05". */
export function describeScheduledTime(time: string): string {
  return time.replace(/^0(\d)/, "$1");
}

/** "Every day", "Weekdays", "Weekends", or the days: "Mon, Wed". */
export function describeScheduledDays(days: readonly number[]): string {
  const set = new Set(days);
  if (set.size === 7) return "Every day";
  const same = (list: readonly number[]) =>
    list.length === set.size && list.every((day) => set.has(day));
  if (same(DEFAULT_SCHEDULED_DAYS)) return "Weekdays";
  if (same([0, 6])) return "Weekends";
  return WEEK_DAYS.filter(({ day }) => set.has(day))
    .map(({ short }) => short)
    .join(", ");
}

/** "Weekdays at 18:00", "Every day at 9:00", "Mon, Wed at 9:00". */
export function describeSchedule(task: {
  time: string;
  days: readonly number[];
}): string {
  return `${describeScheduledDays(task.days)} at ${describeScheduledTime(task.time)}`;
}

/** The wall clock of `instant` in `timeZone`: its day, as a key, and time. */
function wallClockOf(instant: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "numeric",
    minute: "2-digit",
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((one) => one.type === type)?.value ?? "";
  return {
    day: `${part("year")}-${part("month")}-${part("day")}`,
    weekday: part("weekday"),
    time: `${Number(part("hour")) % 24}:${part("minute")}`,
  };
}

/**
 * When the task runs next, in its time zone: "Today 18:00", "Tomorrow
 * 9:00", or its weekday, "Fri 18:00".
 */
export function describeNextRun(
  instant: number,
  now: number,
  timeZone: string,
): string {
  const next = wallClockOf(instant, timeZone);
  const today = wallClockOf(now, timeZone);
  // A day from now: the day after today, but for a night the clock changes.
  const tomorrow = wallClockOf(now + 86_400_000, timeZone);
  if (next.day === today.day) return `Today ${next.time}`;
  if (next.day === tomorrow.day) return `Tomorrow ${next.time}`;
  return `${next.weekday} ${next.time}`;
}

/**
 * The last run as the row says it: "Done · 6 entries", "Failed · Busy",
 * "Stopped", "Skipped, Ajour was closed" or "Running…".
 */
export function describeLastRun(run: ScheduledRun): string {
  switch (run.outcome) {
    case "running":
      return "Running…";
    case "done":
      return run.summary ? `Done · ${run.summary}` : "Done";
    case "failed":
      return run.reason ? `Failed · ${run.reason}` : "Failed";
    case "stopped":
      return "Stopped";
    case "skipped":
      return `Skipped, ${run.reason ?? SKIPPED_CLOSED_REASON}`;
  }
}

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** A run's chat title: the task's name and the day, "Daily commits · Dec 5". */
export function scheduledChatTitle(name: string, at: number): string {
  const date = new Date(at);
  return `${name} · ${SHORT_MONTHS[date.getMonth()]} ${date.getDate()}`;
}

/** How many entries the chat's writes changed, by their receipts. */
export function entriesWritten(chat: TimesheetChat): number {
  return chat.entries.reduce(
    (count, entry) =>
      entry.kind === "action" && entry.action.kind === "timesheet"
        ? count + (entry.action.entryCount ?? entry.action.entries?.length ?? 0)
        : count,
    0,
  );
}

const note = (text: string) =>
  text.length > SCHEDULED_RUN_NOTE_MAX
    ? `${text.slice(0, SCHEDULED_RUN_NOTE_MAX - 1).trimEnd()}…`
    : text;

/**
 * How a run's chat ended, as the local API records it, or undefined while
 * its reply still comes. Done says how many entries it wrote, when any.
 */
export function scheduledRunEnding(
  chat: TimesheetChat,
): Omit<ScheduledRunEnd, "occurrence"> | undefined {
  if (chatGoing(chat)) return undefined;
  const reply = [...chat.entries]
    .reverse()
    .find((entry) => entry.kind === "reply");
  if (reply?.kind !== "reply") return { outcome: "stopped", chat: chat.id };
  if (reply.reply.kind === "failed") {
    const reason = reply.reply.message.trim();
    return {
      outcome: "failed",
      chat: chat.id,
      ...(reason ? { reason: note(reason) } : {}),
    };
  }
  if (reply.reply.kind === "stopped") {
    return { outcome: "stopped", chat: chat.id };
  }
  const written = entriesWritten(chat);
  return {
    outcome: "done",
    chat: chat.id,
    ...(written > 0
      ? { summary: written === 1 ? "1 entry" : `${written} entries` }
      : {}),
  };
}
