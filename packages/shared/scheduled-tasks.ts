import { z } from "zod";
import { AGENT_TURN_MESSAGE_MAX } from "./agent-runs.ts";

/*
 * Scheduled tasks (#1020): a prompt Ajour runs at a time of day, on chosen
 * days, in a time zone. The local API keeps them in its state file and
 * records each occurrence once; the window decides when one is due, with
 * `scheduledTaskDecision`, and runs it as a timesheet chat. A time that
 * passed while Ajour was closed is recorded as skipped, never run. See
 * ADR 0030.
 */

/** The longest name, as Settings shows it on the row and the chat's title. */
export const SCHEDULED_TASK_NAME_MAX = 80;
/** The longest prompt: one agent turn's message. */
export const SCHEDULED_TASK_PROMPT_MAX = AGENT_TURN_MESSAGE_MAX;
/** The most scheduled tasks the local API keeps. */
export const SCHEDULED_TASKS_MAX = 50;
/**
 * How late a time can still run: the window checks every 30 seconds, and
 * a time it sees later than this, as after a launch or a wake from sleep,
 * is skipped.
 */
export const SCHEDULED_RUN_GRACE_MS = 5 * 60_000;
/** How long a due run waits for the agent before it fails as "Busy". */
export const SCHEDULED_RUN_BUSY_MS = 30 * 60_000;
/** The longest summary or reason a run records, such as "6 entries". */
export const SCHEDULED_RUN_NOTE_MAX = 200;

const isTimeZone = (value: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

/** "HH:mm", on the 24-hour clock. */
export const scheduledTaskTimeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "A time is HH:mm, from 00:00 to 23:59.");

/** Days of the week, 0 for Sunday to 6 for Saturday, as `Date.getDay`. */
export const scheduledTaskDaysSchema = z
  .array(z.number().int().min(0).max(6))
  .min(1, "Pick at least one day.")
  .max(7)
  .transform((days) => [...new Set(days)].sort((a, b) => a - b));

/** An IANA time zone, such as "America/Montreal". */
export const scheduledTaskTimeZoneSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isTimeZone, "Unknown time zone.");

/** A chat id, as the window makes it up (`timesheetChatRequestSchema`). */
const chatIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const noteSchema = z.string().trim().min(1).max(SCHEDULED_RUN_NOTE_MAX);

/** How a run of a scheduled task went. `running` is a claim not yet ended. */
export const scheduledRunOutcomeSchema = z.enum([
  "running",
  "done",
  "failed",
  "skipped",
  "stopped",
]);
export type ScheduledRunOutcome = z.infer<typeof scheduledRunOutcomeSchema>;

/** A scheduled task's last run: the occurrence it claimed, and how it went. */
export const scheduledRunSchema = z.object({
  /** The instant the run was for, as ISO 8601: the time it was due, or Run now's. */
  occurrence: z.string().datetime(),
  /** When the local API recorded its claim or its end. */
  at: z.number(),
  outcome: scheduledRunOutcomeSchema,
  /** The timesheet chat it runs in. */
  chat: chatIdSchema.optional(),
  /** What it did, such as "6 entries". */
  summary: noteSchema.optional(),
  /** Why it failed or was skipped, such as "Ajour was closed". */
  reason: noteSchema.optional(),
});
export type ScheduledRun = z.infer<typeof scheduledRunSchema>;

export const scheduledTaskSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(SCHEDULED_TASK_NAME_MAX),
  prompt: z.string().trim().min(1).max(SCHEDULED_TASK_PROMPT_MAX),
  time: scheduledTaskTimeSchema,
  days: scheduledTaskDaysSchema,
  timeZone: scheduledTaskTimeZoneSchema,
  enabled: z.boolean(),
  /** Reserved for "Use the browser" (#1025): always false for now. */
  browser: z.boolean(),
  /** "settings", or the name of the agent client that added it (#1023). */
  createdBy: z.string().trim().min(1).max(SCHEDULED_TASK_NAME_MAX),
  createdAt: z.number(),
  /**
   * The instant its times count from: when it was added, turned on, or its
   * time, days or time zone changed. A time before it is neither run nor
   * skipped, so turning a task on never records a skip for the day before.
   */
  activeFrom: z.number(),
  lastRun: scheduledRunSchema.optional(),
});
export type ScheduledTask = z.infer<typeof scheduledTaskSchema>;

/** A new scheduled task, as Settings sends it. */
export const scheduledTaskInputSchema = z
  .object({
    name: scheduledTaskSchema.shape.name,
    prompt: scheduledTaskSchema.shape.prompt,
    time: scheduledTaskTimeSchema,
    days: scheduledTaskDaysSchema,
    timeZone: scheduledTaskTimeZoneSchema,
    enabled: z.boolean().optional(),
  })
  .strict();
export type ScheduledTaskInput = z.input<typeof scheduledTaskInputSchema>;

/** A change to a scheduled task: only what it names. */
export const scheduledTaskUpdateSchema = scheduledTaskInputSchema
  .partial()
  .strict()
  .refine((update) => Object.keys(update).length > 0, "Nothing to change.");
export type ScheduledTaskUpdate = z.input<typeof scheduledTaskUpdateSchema>;

/**
 * A window claims an occurrence before it runs it, or records it as
 * skipped. The local API records it only once: a second claim of the same
 * or an earlier occurrence, or any claim while a run still goes, is refused.
 */
export const scheduledRunClaimSchema = z
  .object({
    occurrence: z.string().datetime(),
    outcome: z.enum(["running", "skipped"]),
    chat: chatIdSchema.optional(),
    reason: noteSchema.optional(),
  })
  .strict();
export type ScheduledRunClaim = z.infer<typeof scheduledRunClaimSchema>;

/** How a claimed run ended, recorded only on the run it claimed. */
export const scheduledRunEndSchema = z
  .object({
    occurrence: z.string().datetime(),
    outcome: z.enum(["done", "failed", "stopped"]),
    chat: chatIdSchema.optional(),
    summary: noteSchema.optional(),
    reason: noteSchema.optional(),
  })
  .strict();
export type ScheduledRunEnd = z.infer<typeof scheduledRunEndSchema>;

type ScheduleOf = Pick<ScheduledTask, "time" | "days" | "timeZone">;

const DAY_MS = 86_400_000;

/** The wall clock of `instant` in `timeZone`, as UTC fields. */
function wallClock(instant: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(instant);
  const field = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  return Date.UTC(
    field("year"),
    field("month") - 1,
    field("day"),
    field("hour") % 24,
    field("minute"),
    field("second"),
  );
}

/** How far `timeZone`'s wall clock is ahead of UTC at `instant`. */
const offsetAt = (instant: number, timeZone: string) =>
  wallClock(instant, timeZone) - Math.floor(instant / 1000) * 1000;

/**
 * The instant the wall clock of `timeZone` reads `wall` (UTC fields). A
 * time the clock skips, as 02:30 when daylight saving time starts, comes
 * out an hour off, and a time it repeats comes out once.
 */
function instantOf(wall: number, timeZone: string): number {
  const first = wall - offsetAt(wall, timeZone);
  const second = wall - offsetAt(first, timeZone);
  return second;
}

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
 * What the window does with the task at `now`: run its latest time when it
 * came at most `SCHEDULED_RUN_GRACE_MS` ago, record it as skipped when it
 * came earlier, or nothing. Nothing for an off task, a time before
 * `activeFrom`, a time no later than the last recorded run's, or while a
 * run of the task still goes. So a task runs at most once per time, and a
 * Run now after the day's time stands for that day's run.
 */
export function scheduledTaskDecision(
  task: Pick<
    ScheduledTask,
    "time" | "days" | "timeZone" | "enabled" | "activeFrom" | "lastRun"
  >,
  now: number,
): ScheduledTaskDecision {
  if (!task.enabled || task.lastRun?.outcome === "running") {
    return { kind: "none" };
  }
  const occurrence = latestOccurrence(task, now);
  if (occurrence === undefined || occurrence < task.activeFrom) {
    return { kind: "none" };
  }
  if (task.lastRun && Date.parse(task.lastRun.occurrence) >= occurrence) {
    return { kind: "none" };
  }
  return now - occurrence <= SCHEDULED_RUN_GRACE_MS
    ? { kind: "fire", occurrence }
    : { kind: "skip", occurrence };
}
