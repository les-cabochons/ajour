import { z } from "zod";
import { AGENT_TURN_MESSAGE_MAX, chatIdSchema } from "./agent-runs.ts";

/*
 * Scheduled tasks (#1020): a prompt Ajour runs at a time of day, on chosen
 * days, in a time zone. The local API keeps them in its state file and
 * records each occurrence once; the window decides when one is due
 * (`apps/web/src/domain/agents/scheduled-tasks.ts`) and runs it as a
 * timesheet chat. A time that passed while Ajour was closed is recorded as
 * skipped, never run. See ADR 0030. This file holds what the API and the
 * window both read: the schemas and their limits.
 */

/** The longest name, as Settings shows it on the row and the chat's title. */
export const SCHEDULED_TASK_NAME_MAX = 80;
/** The longest prompt: one agent turn's message. */
export const SCHEDULED_TASK_PROMPT_MAX = AGENT_TURN_MESSAGE_MAX;
/** The most scheduled tasks the local API keeps. */
export const SCHEDULED_TASKS_MAX = 50;
/** The longest summary or reason a run records, such as "6 entries". */
export const SCHEDULED_RUN_NOTE_MAX = 200;
/** The longest window or app match a desktop app capture keeps. */
export const SCHEDULED_CAPTURE_MATCH_MAX = 120;
/** The longest path of the app a capture starts. */
export const SCHEDULED_CAPTURE_LAUNCH_MAX = 1024;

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

/**
 * The desktop app a run reads (#1025): at run time Ajour brings up the
 * window whose title holds `window` (and whose app is `app`, when set),
 * captures that window only, and sends the capture as the first message's
 * image. The agent reads the capture; it never clicks or types in the app.
 */
export const scheduledTaskCaptureSchema = z
  .object({
    /** Words the window's title holds, such as "Calendar". */
    window: z
      .string()
      .trim()
      .min(1, "Say which window to read.")
      .max(SCHEDULED_CAPTURE_MATCH_MAX),
    /**
     * The app that shows it, such as "Outlook": its program's name, or
     * words its title holds.
     */
    app: z.string().trim().min(1).max(SCHEDULED_CAPTURE_MATCH_MAX).optional(),
    /**
     * The app to start when no window matches, as the user picked it in
     * the system's file dialog: a Windows .exe or .lnk, a macOS .app.
     */
    launch: z.string().min(1).max(SCHEDULED_CAPTURE_LAUNCH_MAX).optional(),
  })
  .strict();
export type ScheduledTaskCapture = z.infer<typeof scheduledTaskCaptureSchema>;

/**
 * Whether two captures read the same window: an edit of the window's words,
 * the app or the app to start makes a run's claim stale, as a prompt's does.
 */
export function sameScheduledCapture(
  left: Partial<ScheduledTaskCapture> | undefined,
  right: Partial<ScheduledTaskCapture> | undefined,
): boolean {
  if (!left || !right) return !left && !right;
  return (
    left.window === right.window &&
    left.app === right.app &&
    left.launch === right.launch
  );
}

export const scheduledTaskSchema = z.object({
  id: z.string().min(1).max(64),
  name: z
    .string()
    .trim()
    .min(1, "Give the task a name.")
    .max(SCHEDULED_TASK_NAME_MAX),
  prompt: z
    .string()
    .trim()
    .min(1, "Write the prompt Ajour sends.")
    .max(SCHEDULED_TASK_PROMPT_MAX),
  time: scheduledTaskTimeSchema,
  days: scheduledTaskDaysSchema,
  timeZone: scheduledTaskTimeZoneSchema,
  enabled: z.boolean(),
  /**
   * "Use the browser" (#1025): its runs get the Playwright MCP server, as a
   * plugin's agent task does, so the agent can open the user's web pages.
   */
  browser: z.boolean(),
  /** "Read a desktop app" (#1025): the window each run captures. */
  capture: scheduledTaskCaptureSchema.optional(),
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
    browser: z.boolean().optional(),
    /** The window to read; null reads none, as a change that removes it. */
    capture: scheduledTaskCaptureSchema.nullable().optional(),
  })
  .strict();
export type ScheduledTaskInput = z.input<typeof scheduledTaskInputSchema>;
/** A new scheduled task as the API parsed it. */
export type ScheduledTaskCreate = z.output<typeof scheduledTaskInputSchema>;

/** A change to a scheduled task: only what it names. */
export const scheduledTaskUpdateSchema = scheduledTaskInputSchema
  .partial()
  .strict()
  .refine((update) => Object.keys(update).length > 0, "Nothing to change.");
export type ScheduledTaskUpdate = z.input<typeof scheduledTaskUpdateSchema>;
/** A change to a scheduled task as the API parsed it. */
export type ScheduledTaskChange = z.output<typeof scheduledTaskUpdateSchema>;

/**
 * A window claims an occurrence before it runs it, or records it as
 * skipped. The local API records it only once: a second claim of the same
 * or an earlier occurrence, or any claim while a run still goes, is refused.
 */
export const scheduledRunClaimSchema = z
  .object({
    /**
     * `scheduled` for a time the window found due, or a missed one it
     * records as skipped; `now` for Run now. A scheduled claim names the
     * task's `activeFrom` the window read, and the local API refuses it
     * once the task is off or its times changed since.
     */
    kind: z.enum(["scheduled", "now"]),
    activeFrom: z.number().optional(),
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
/** How a run ended, before the occurrence it ended names. */
export type ScheduledRunEnding = Omit<ScheduledRunEnd, "occurrence">;

/** `createdBy` of a task added in Settings › Scheduled tasks. */
export const CREATED_IN_SETTINGS = "settings";
/** `createdBy` of a task Ajour's own timesheet chat added (#1023). */
export const CREATED_IN_CHAT = "chat";

/**
 * The agent client a task's row names, "Added by Claude Code", or
 * undefined for a task added in Settings or by Ajour's own chat.
 */
export function scheduledTaskAddedBy(
  task: Pick<ScheduledTask, "createdBy">,
): string | undefined {
  return task.createdBy === CREATED_IN_SETTINGS ||
    task.createdBy === CREATED_IN_CHAT
    ? undefined
    : task.createdBy;
}

/*
 * How a schedule reads, the same in Settings and in the agent tools'
 * answers and receipts: "Weekdays at 18:00". Plain words, never "rule".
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
