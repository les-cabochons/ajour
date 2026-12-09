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
