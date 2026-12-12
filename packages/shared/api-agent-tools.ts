import { z } from "zod";
import { isoDateSchema } from "./agent-tools.ts";
import {
  scheduledRunOutcomeSchema,
  scheduledTaskSchema,
  scheduledTaskTimeSchema,
  scheduledTaskTimeZoneSchema,
} from "./scheduled-tasks.ts";

/*
 * Ajour's agent tools that the local API answers itself, not the window
 * (#1023, #1024): scheduled tasks, whose records the API keeps (ADR 0030),
 * the day's git commits, which only the API can read (ADR 0022), and the
 * user's plugin agent tasks, which the API's runner starts (#1038). They
 * sit beside `agent-tools.ts` rather than in it because the scheduled task
 * schemas already depend on that file. A client gets them as it gets the
 * window's: a client the user created and a timesheet chat's have every
 * one, and an agent task's only those its task declares.
 */

/** A day of the week, as the scheduled task tools name it. */
export const scheduleDayNames = [
  "sun",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
] as const;
export const scheduleDaySchema = z.enum(scheduleDayNames);
export type ScheduleDay = z.infer<typeof scheduleDaySchema>;

/** Days by name, as `Date.getDay` numbers them (0 is Sunday). */
export const dayNumbersOf = (days: readonly ScheduleDay[]) =>
  [...new Set(days.map((day) => scheduleDayNames.indexOf(day)))].sort(
    (a, b) => a - b,
  );
export const dayNamesOf = (days: readonly number[]): ScheduleDay[] =>
  days.map((day) => scheduleDayNames[day]!);

/** The most commits one list_commits call returns, newest first. */
export const LIST_COMMITS_MAX = 500;
/** The longest range list_commits reads, as list_time_entries does. */
export const LIST_COMMITS_RANGE_DAYS = 62;

export const apiReadToolInputSchemas = {
  list_scheduled_tasks: z.object({}),
  list_commits: z.object({ from: isoDateSchema, to: isoDateSchema }),
  list_agent_tasks: z.object({}),
} as const;
export type ApiReadToolName = keyof typeof apiReadToolInputSchemas;

export const apiWriteToolInputSchemas = {
  create_scheduled_task: z.object({
    name: scheduledTaskSchema.shape.name,
    prompt: scheduledTaskSchema.shape.prompt,
    time: scheduledTaskTimeSchema,
    days: z
      .array(scheduleDaySchema)
      .min(1)
      .max(7)
      .default(["mon", "tue", "wed", "thu", "fri"]),
    /** An IANA time zone; the computer's own when left out. */
    timeZone: scheduledTaskTimeZoneSchema.optional(),
    /**
     * Use the browser (#1025): its runs may open web pages in Chrome. An
     * agent can't make a task read a desktop app: only Settings sets the
     * window a run captures, the app it may start and the keys it presses
     * there (ADR 0031).
     */
    browser: z.boolean().optional(),
  }),
  delete_scheduled_task: z.object({ id: z.string().min(1).max(64) }),
  /**
   * Starts a plugin's agent task as a new task chat (#1038), as its button
   * does. `weekOf` is any day of the week; the current week when left out.
   */
  start_agent_task: z.object({
    pluginId: z.string().min(1).max(200),
    taskId: z.string().min(1).max(200),
    weekOf: isoDateSchema.optional(),
  }),
} as const;
export type ApiWriteToolName = keyof typeof apiWriteToolInputSchemas;

export type ApiToolName = ApiReadToolName | ApiWriteToolName;
export type ApiToolInput<Name extends ApiToolName> = z.infer<
  (typeof apiReadToolInputSchemas & typeof apiWriteToolInputSchemas)[Name]
>;

/** A scheduled task as the tools answer it. */
export const agentScheduledTaskSchema = z.object({
  id: z.string(),
  name: z.string(),
  prompt: z.string(),
  time: z.string(),
  days: z.array(scheduleDaySchema),
  timeZone: z.string(),
  /** "Weekdays at 18:00", to say back to the user. */
  schedule: z.string(),
  enabled: z.boolean(),
  /** Whether its runs may open web pages in Chrome (#1025). */
  browser: z.boolean(),
  /**
   * The desktop app window its runs read (#1025), as Settings set it. The
   * app it may start stays on the computer, and so do the keys it presses
   * before and after the capture (#1046): `pressesKeys` only says that it
   * does.
   */
  capture: z
    .object({
      window: z.string(),
      app: z.string().optional(),
      pressesKeys: z.literal(true).optional(),
    })
    .optional(),
  /** "settings", "chat", or the agent client that added it. */
  createdBy: z.string(),
  lastRun: z
    .object({
      /** The time it was for, as ISO 8601. */
      occurrence: z.string(),
      outcome: scheduledRunOutcomeSchema,
      summary: z.string().optional(),
      reason: z.string().optional(),
    })
    .optional(),
});
export type AgentScheduledTask = z.infer<typeof agentScheduledTaskSchema>;

export const agentCommitSchema = z.object({
  hash: z.string(),
  /** When it was authored, ISO 8601 with its offset. */
  authoredAt: z.string(),
  subject: z.string(),
  /** The local branch git reached it from, when git says. */
  branch: z.string().optional(),
  /** The repository folder's name. */
  folder: z.string(),
  /** The project the repository folder belongs to. */
  projectId: z.string(),
});
export type AgentCommit = z.infer<typeof agentCommitSchema>;

export const agentCommitFolderErrorSchema = z.object({
  folder: z.string(),
  projectId: z.string(),
  reason: z.string(),
});

/** A plugin's agent task as list_agent_tasks answers it (#1038). */
export const agentStartableTaskSchema = z.object({
  pluginId: z.string(),
  pluginName: z.string(),
  taskId: z.string(),
  label: z.string(),
  estimateMinutes: z.number().int(),
  /** Why it can't start now, each as the user fixes it. Empty when ready. */
  blockers: z.array(z.string()),
});
export type AgentStartableTask = z.infer<typeof agentStartableTaskSchema>;

export const apiToolOutputSchemas = {
  list_scheduled_tasks: z.object({ tasks: z.array(agentScheduledTaskSchema) }),
  list_commits: z.object({
    commits: z.array(agentCommitSchema),
    /** True when more commits matched than the LIST_COMMITS_MAX returned. */
    truncated: z.boolean(),
    /** The repository folders Ajour couldn't read, each with why. */
    errors: z.array(agentCommitFolderErrorSchema),
  }),
  create_scheduled_task: z.object({ task: agentScheduledTaskSchema }),
  delete_scheduled_task: z.object({
    deleted: z.object({ id: z.string(), name: z.string() }),
  }),
  list_agent_tasks: z.object({ tasks: z.array(agentStartableTaskSchema) }),
  start_agent_task: z.object({
    /** The task chat's id. */
    chat: z.string(),
    label: z.string(),
    /** The Monday of the week it runs for. */
    weekOf: z.string(),
  }),
} as const satisfies Record<ApiToolName, z.AnyZodObject>;
export type ApiToolOutput<Name extends ApiToolName> = z.infer<
  (typeof apiToolOutputSchemas)[Name]
>;

/** Whether `name` is one of the tools the local API answers itself. */
export function isApiTool(name: string): name is ApiToolName {
  return (
    Object.hasOwn(apiReadToolInputSchemas, name) ||
    Object.hasOwn(apiWriteToolInputSchemas, name)
  );
}
