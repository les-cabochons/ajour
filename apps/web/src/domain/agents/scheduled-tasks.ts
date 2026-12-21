import {
  SCHEDULED_CAPTURE_MATCH_MAX,
  SCHEDULED_RUN_NOTE_MAX,
  sameScheduledCapture,
  scheduledTaskTimeSchema,
  type ScheduledRun,
  type ScheduledRunEnding,
  type ScheduledTask,
  type ScheduledTaskCapture,
} from "@ajour/shared/scheduled-tasks";
import { chatGoing, type TimesheetChat } from "./timesheet-chat";

// How a schedule reads, which the local API's tools say too.
export {
  DEFAULT_SCHEDULED_DAYS,
  describeSchedule,
  describeScheduledDays,
  describeScheduledTime,
  WEEK_DAYS,
} from "@ajour/shared/scheduled-tasks";

/*
 * Scheduled tasks in the window (#1021, #1022, ADR 0030): when a task is
 * due, how Settings › Scheduled tasks says a task's schedule and runs, and
 * how a run's chat ends as the run's outcome. Plain words, and never "rule".
 * How a schedule reads is shared: the local API's tools say it too.
 */

/**
 * How late a time can still run on time: the window checks every 30
 * seconds, and a time it sees later than this, as after a launch or a wake
 * from sleep, is skipped, unless the task runs missed times (#1158).
 */
export const SCHEDULED_RUN_GRACE_MS = 5 * 60_000;
/** How long a due run waits for the agent before it fails as "Busy". */
export const SCHEDULED_RUN_BUSY_MS = 30 * 60_000;
/**
 * How long ago a run the API still records as going, which no window
 * holds, was claimed before it counts as stopped: the longest it could
 * wait for the agent, and a margin.
 */
export const SCHEDULED_RUN_LEFT_LIMIT_MS = SCHEDULED_RUN_BUSY_MS + 5 * 60_000;

/** Whether a run claimed at `claimedAt` waited long enough to fail as Busy. */
export const busyWaitOver = (claimedAt: number, now: number) =>
  now - claimedAt >= SCHEDULED_RUN_BUSY_MS;

/** How long a run goes before the window asks the API whether its turn does. */
export const SCHEDULED_RUN_RECHECK_MS = 60_000;

/** Whether a run claimed at `claimedAt` is old enough to ask the API about. */
export const runRecheckDue = (claimedAt: number, now: number) =>
  now - claimedAt > SCHEDULED_RUN_RECHECK_MS;

/** Why a run ends when the API has no turn left for its chat. */
export const LOST_REPLY_REASON = "Lost the agent's reply";

/** Whether a left run, last recorded at `at`, can no longer be going. */
export const leftRunExpired = (at: number, now: number) =>
  now - at > SCHEDULED_RUN_LEFT_LIMIT_MS;

/**
 * The starter Settings › Scheduled tasks offers while it has no task (#1024):
 * every weekday at 18:00, turn the day's git commits into entries. The
 * prompt reads the commits with `list_commits`, leaves out time already
 * entered with `list_time_entries`, and adds the rest with one
 * `create_entries`, so the run is one receipt with one Undo.
 */
export const DAILY_COMMITS_STARTER = {
  name: "Daily commits",
  time: "18:00",
  days: [1, 2, 3, 4, 5],
  prompt: [
    "Turn today's git commits into time entries.",
    "1. Read today's commits with list_commits, from today to today, and the projects with list_projects. Each commit names its project by projectId. If list_commits reports a folder in errors, say which one and why at the end.",
    "2. Read today's entries with list_time_entries, so you never add time that is already entered: leave out work an entry already covers, by its project and note.",
    "3. Group the commits by project. Estimate each group's time from the gaps between its commits: count a gap of up to 2 hours as work, count 30 minutes before a group's first commit, and round to 15 minutes. Don't count the same time twice when two projects' commits overlap.",
    "4. Add one entry per project with one create_entries call, dated today, with a short note that sums up its commit subjects. If no commit is left once today's entries are counted, add nothing.",
    "5. End with a short summary: what you added, per project with its time, and anything you left out and why.",
  ].join("\n"),
} as const;

/** Why a missed time was skipped, as its row says it. */
export const SKIPPED_CLOSED_REASON = "Ajour was closed";
/** Why a run that waited 30 minutes for the agent failed. */
export const BUSY_REASON = "Busy";
/**
 * Why a waiting run stopped when what it reads changed since its claim, as
 * the local API says it of a changed prompt.
 */
export const CHANGED_REASON = "Changed before it started";

const DAY_MS = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

/** One formatter per time zone: building one is the costly part. */
function formatterOf(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      weekday: "short",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** The wall clock of `instant` in `timeZone`. */
function wallParts(instant: number, timeZone: string) {
  const parts = formatterOf(timeZone).formatToParts(instant);
  const field = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const number = (type: Intl.DateTimeFormatPartTypes) => Number(field(type));
  return {
    year: number("year"),
    month: number("month"),
    day: number("day"),
    hour: number("hour") % 24,
    minute: number("minute"),
    second: number("second"),
    weekday: field("weekday"),
  };
}

/** The wall clock of `instant` in `timeZone`, as UTC milliseconds. */
function wallClock(instant: number, timeZone: string): number {
  const wall = wallParts(instant, timeZone);
  return Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
    wall.second,
  );
}

/** How far `timeZone`'s wall clock is ahead of UTC at `instant`. */
const offsetAt = (instant: number, timeZone: string) =>
  wallClock(instant, timeZone) - Math.floor(instant / 1000) * 1000;

/**
 * The instant the wall clock of `timeZone` reads `wall` (UTC fields), as
 * Temporal's "compatible" choice. A time the clock skips, as 02:30 when
 * daylight saving time starts, runs after the gap, shifted by its length
 * (03:30). A time the clock repeats, as 01:30 when it ends, runs at the
 * first of its two instants.
 */
function instantOf(wall: number, timeZone: string): number {
  // The offsets a day before and after hold either side of a change.
  const before = offsetAt(wall - DAY_MS, timeZone);
  const after = offsetAt(wall + DAY_MS, timeZone);
  const fits = [...new Set([before, after])]
    .map((offset) => wall - offset)
    .filter((instant) => wall - offsetAt(instant, timeZone) === instant);
  // No instant reads it: the gap, where the offset before it shifts it on.
  return fits.length > 0 ? Math.min(...fits) : wall - before;
}

type ScheduleOf = Pick<ScheduledTask, "time" | "days" | "timeZone">;

/** The task's time on its days, from the calendar day of `from`, forward or back. */
function* occurrences(task: ScheduleOf, from: number, step: 1 | -1) {
  const [hours, minutes] = task.time.split(":").map(Number) as [number, number];
  const today = wallClock(from, task.timeZone);
  const midnight = today - (today % DAY_MS);
  // Eight days reach every weekday once, and the same one again.
  for (let index = 0; index <= 8; index += 1) {
    const day = midnight + step * index * DAY_MS;
    if (!task.days.includes(new Date(day).getUTCDay())) continue;
    yield instantOf(day + (hours * 60 + minutes) * 60_000, task.timeZone);
  }
}

/**
 * The task's times from `from` to `to`, both included, oldest first. It
 * walks the calendar days between them, and the day on either side, which
 * a time the clock shifts can reach.
 */
function occurrencesBetween(task: ScheduleOf, from: number, to: number) {
  const [hours, minutes] = task.time.split(":").map(Number) as [number, number];
  const first = wallClock(from, task.timeZone);
  const last = wallClock(to, task.timeZone);
  const found: number[] = [];
  for (
    let day = first - (first % DAY_MS) - DAY_MS;
    day <= last - (last % DAY_MS) + DAY_MS;
    day += DAY_MS
  ) {
    if (!task.days.includes(new Date(day).getUTCDay())) continue;
    const instant = instantOf(
      day + (hours * 60 + minutes) * 60_000,
      task.timeZone,
    );
    if (instant >= from && instant <= to) found.push(instant);
  }
  return found;
}

/** The task's latest time at or before `now`, or undefined when it has no day. */
export function latestOccurrence(
  task: ScheduleOf,
  now: number,
): number | undefined {
  for (const instant of occurrences(task, now, -1)) {
    if (instant <= now) return instant;
  }
  return undefined;
}

/** The task's first time after `now`, for its row's "Next". */
export function nextOccurrence(
  task: ScheduleOf,
  now: number,
): number | undefined {
  for (const instant of occurrences(task, now, 1)) {
    if (instant > now) return instant;
  }
  return undefined;
}

export type ScheduledTaskDecision =
  | { kind: "fire"; occurrence: number }
  | { kind: "skip"; occurrence: number }
  | { kind: "none" };

/**
 * Whether the task's last run stands for its time `instant`: the run was
 * for that time or a later one, or it was claimed on time and still going
 * at that time, until `at` (its end, or its claim while it goes). A Run now
 * at 17:58 that lasts past 18:05 was going at 18:00, so it stands for
 * 18:00. A late run, a missed time run after Ajour opened (#1158), does
 * that day's work only: Monday's 18:00 still runs when Friday's late run
 * goes across it. A record without `claimedAt` was claimed on time.
 */
function coveredBy(last: ScheduledRun | undefined, instant: number): boolean {
  if (!last) return false;
  const occurrence = Date.parse(last.occurrence);
  if (instant <= occurrence) return true;
  const late =
    last.claimedAt !== undefined &&
    last.claimedAt - occurrence > SCHEDULED_RUN_GRACE_MS;
  return !late && instant <= last.at;
}

/**
 * What the window does with the task at `now`. Nothing for an off task, a
 * time before `activeFrom`, a time the last run stands for (`coveredBy`),
 * or while a run of the task still goes. So a task runs at most once per
 * time.
 *
 * Without Run missed times, the latest time runs when it came at most
 * `SCHEDULED_RUN_GRACE_MS` ago, and is recorded as skipped when it came
 * earlier, as after a launch or a wake from sleep.
 *
 * With Run missed times (#1158), the times of the last `catchUp.days` days
 * that are still due run, the latest `catchUp.runs` of them, oldest first:
 * this answers the first, and once its run ends the next decision answers
 * the one after. The older ones are left. When every missed time is older
 * than those days, the latest is recorded as skipped.
 */
export function scheduledTaskDecision(
  task: Pick<
    ScheduledTask,
    | "time"
    | "days"
    | "timeZone"
    | "enabled"
    | "activeFrom"
    | "lastRun"
    | "catchUp"
  >,
  now: number,
): ScheduledTaskDecision {
  if (!task.enabled || task.lastRun?.outcome === "running") {
    return { kind: "none" };
  }
  const latest = latestOccurrence(task, now);
  const latestDue =
    latest !== undefined &&
    latest >= task.activeFrom &&
    !coveredBy(task.lastRun, latest);
  if (task.catchUp) {
    const due = occurrencesBetween(
      task,
      Math.max(task.activeFrom, now - task.catchUp.days * DAY_MS),
      now,
    ).filter((instant) => !coveredBy(task.lastRun, instant));
    const first = due.at(-Math.min(task.catchUp.runs, due.length));
    if (first !== undefined) return { kind: "fire", occurrence: first };
  }
  if (!latestDue) return { kind: "none" };
  return now - latest <= SCHEDULED_RUN_GRACE_MS
    ? { kind: "fire", occurrence: latest }
    : { kind: "skip", occurrence: latest };
}

/**
 * The day and time, in `timeZone`, a scheduled run claimed at `claimedAt`
 * was due at `occurrence`, when it runs late: a time Ajour missed while it
 * was closed (#1158). Undefined for a run claimed on time.
 */
export function lateRunOf(
  occurrence: number,
  claimedAt: number,
  timeZone: string,
): { date: string; time: string } | undefined {
  if (claimedAt - occurrence <= SCHEDULED_RUN_GRACE_MS) return undefined;
  const due = wallParts(occurrence, timeZone);
  const two = (value: number) => String(value).padStart(2, "0");
  return {
    date: `${due.year}-${two(due.month)}-${two(due.day)}`,
    time: `${two(due.hour)}:${two(due.minute)}`,
  };
}

/**
 * What a window does with a run it holds that still waits for the agent,
 * given the task as the local API lists it now: `drop` it when the task is
 * gone or another window ended or replaced the run (nothing to record),
 * `stop` it when the task was turned off meanwhile, `changed` when the
 * desktop app it reads changed since the claim (#1025), so nothing is
 * captured with settings the user replaced, else `start` it.
 */
export function waitingRunVerdict(
  run: {
    occurrence: string;
    kind?: "scheduled" | "now";
    capture?: ScheduledTaskCapture;
  },
  current: Pick<ScheduledTask, "enabled" | "lastRun" | "capture"> | undefined,
): "start" | "stop" | "changed" | "drop" {
  const last = current?.lastRun;
  if (
    !current ||
    last?.outcome !== "running" ||
    Date.parse(last.occurrence) !== Date.parse(run.occurrence)
  ) {
    return "drop";
  }
  // Run now runs a task that is off.
  if (!current.enabled && run.kind !== "now") return "stop";
  return sameScheduledCapture(run.capture, current.capture)
    ? "start"
    : "changed";
}

/**
 * A time typed as "9:00" or "09:00", as "09:00", or undefined while it isn't
 * one the schemas take. Like Snooze's custom time, a typed HH:MM.
 */
export function parseTypedTime(text: string): string | undefined {
  const match = text.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return undefined;
  const parsed = scheduledTaskTimeSchema.safeParse(
    `${match[1]!.padStart(2, "0")}:${match[2]}`,
  );
  return parsed.success ? parsed.data : undefined;
}

/**
 * When the task runs next, in its time zone: "Today 18:00", "Tomorrow
 * 9:00", or its weekday, "Fri 18:00". Tomorrow is the next calendar day of
 * the zone, which a night the clock changes makes 23 or 25 hours away.
 */
export function describeNextRun(
  instant: number,
  now: number,
  timeZone: string,
): string {
  const next = wallParts(instant, timeZone);
  const today = wallParts(now, timeZone);
  const dayOf = (wall: typeof next) =>
    Date.UTC(wall.year, wall.month - 1, wall.day);
  const time = `${next.hour}:${String(next.minute).padStart(2, "0")}`;
  if (dayOf(next) === dayOf(today)) return `Today ${time}`;
  if (dayOf(next) === dayOf(today) + DAY_MS) return `Tomorrow ${time}`;
  return `${next.weekday} ${time}`;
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

/**
 * A run's chat title: the task's name and the day it was for, in the task's
 * time zone, "Daily commits · Dec 5".
 */
export function scheduledChatTitle(
  name: string,
  at: number,
  timeZone: string,
): string {
  const { month, day } = wallParts(at, timeZone);
  return `${name} · ${SHORT_MONTHS[month - 1]} ${day}`;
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

/** `text` cut to what a run's summary or reason can hold. */
export const note = (text: string) =>
  text.length > SCHEDULED_RUN_NOTE_MAX
    ? `${text.slice(0, SCHEDULED_RUN_NOTE_MAX - 1).trimEnd()}…`
    : text;

/**
 * How a run's chat ended, as the local API records it, or undefined while
 * its reply still comes. Done says how many entries it wrote, when any.
 */
export function scheduledRunEnding(
  chat: TimesheetChat,
): ScheduledRunEnding | undefined {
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

/**
 * How a scheduled run ended, as the window shows it and asks the desktop
 * app to show it as a system notification while hidden (#1026). Main's
 * `parseNoticeRequest` (`apps/desktop/electron/system-notices.cjs`) checks
 * the same fields.
 */
export interface SystemNotice {
  title: string;
  /** A line under the title, such as a failure's reason. */
  body?: string;
  /** The run's chat, which a click opens. */
  chatId?: string;
  outcome: ScheduledRunEnding["outcome"];
}

/** The longest body a system notification takes (main's `BODY_MAX`). */
const NOTICE_BODY_MAX = 300;

/**
 * The notice of how a run ended (#1026): "Daily commits added 6 entries",
 * "Daily commits failed" with its reason under it, "Daily commits stopped".
 * A skipped time has none. `warning` is what the user can fix that went
 * wrong without failing the run, such as keys after the capture that
 * couldn't be pressed (#1046): it goes in the body, after a failure's
 * reason.
 */
export function scheduledRunNotice(
  name: string,
  ending: ScheduledRunEnding,
  warning?: string,
): SystemNotice {
  const chat = ending.chat ? { chatId: ending.chat } : {};
  const text = [
    ending.outcome === "failed" ? ending.reason : undefined,
    warning,
  ]
    .filter(Boolean)
    .join(". ");
  const body = text
    ? {
        body:
          text.length > NOTICE_BODY_MAX
            ? `${text.slice(0, NOTICE_BODY_MAX - 1).trimEnd()}…`
            : text,
      }
    : {};
  switch (ending.outcome) {
    case "done":
      return {
        title: ending.summary
          ? `${name} added ${ending.summary}`
          : `${name} is done`,
        ...body,
        ...chat,
        outcome: "done",
      };
    case "failed":
      return { title: `${name} failed`, ...body, ...chat, outcome: "failed" };
    case "stopped":
      return { title: `${name} stopped`, ...body, ...chat, outcome: "stopped" };
  }
}

/** What a run that reads a desktop app names it by: its app, else its window. */
export function captureLabel(capture: ScheduledTaskCapture): string {
  return capture.app ?? capture.window;
}

/**
 * The match a window picked in the dialog suggests: its title's first part
 * as the window's words, and its last as the app, when the title has
 * several, such as "Calendar - alex@acme.com - Outlook". The user can edit
 * both.
 */
export function captureMatchOf(
  title: string,
): Pick<ScheduledTaskCapture, "window" | "app"> {
  const parts = title
    .split(/\s+[-–—|]\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
  const first = (parts[0] ?? title.trim()).slice(
    0,
    SCHEDULED_CAPTURE_MATCH_MAX,
  );
  const last = parts.length > 1 ? parts.at(-1) : undefined;
  return {
    window: first,
    ...(last && last !== first
      ? { app: last.slice(0, SCHEDULED_CAPTURE_MATCH_MAX) }
      : {}),
  };
}
