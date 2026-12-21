import { randomUUID } from "node:crypto";
import {
  AGENT_TURN_ACTION_TEXT_MAX,
  type AgentTurnEvent,
} from "../../../packages/shared/agent-runs.ts";
import {
  dayNamesOf,
  dayNumbersOf,
  type AgentScheduledTask,
  type ApiToolInput,
  type ApiToolOutput,
} from "../../../packages/shared/api-agent-tools.ts";
import {
  describeSchedule,
  scheduledTaskInputSchema,
  scheduledTaskUpdateSchema,
  type ScheduledTask,
} from "../../../packages/shared/scheduled-tasks.ts";
import { listCommits, type ListCommitsOptions } from "./commit-log.ts";
import type { BridgeCallTurn } from "./mcp-bridge.ts";
import { ScheduledTaskRefused } from "./scheduled-tasks.ts";
import type { AppApiStorage } from "./storage.ts";

/*
 * The agent tools the local API answers itself (#1023, #1024): scheduled
 * tasks, whose records live here (ADR 0030), and the user's git commits
 * (ADR 0022). A timesheet chat's scheduled task write shows in its chat as
 * a receipt, an `action` of its turn that the window draws as it draws an
 * entry write's, and its Undo comes back here by token: Undo of a create
 * removes the task, Undo of an edit puts back what it changed, and Undo of
 * a delete puts it back with the same id and last run, its times counting
 * from then. Every change sends the list to the window, so Settings shows
 * a task an agent added at once.
 */

/** A refusal the agent reads, such as an unknown task. */
export class ApiToolRefused extends Error {}

/** How many receipts' Undos the API keeps, newest first. */
const UNDOS_KEPT = 50;

export interface ApiAgentToolsOptions {
  storage: AppApiStorage;
  /** Sends a turn's event on the window's stream. */
  publishTurnEvent: (event: AgentTurnEvent) => void;
  /** Sends the scheduled tasks on the window's stream. */
  publishScheduledTasks: (tasks: ScheduledTask[]) => void;
  /** The computer's time zone, for a task created without one. */
  timeZone?: () => string;
  commits?: ListCommitsOptions;
}

type Undo =
  | { change: "created"; task: ScheduledTask }
  | { change: "edited"; before: ScheduledTask; after: ScheduledTask }
  | { change: "deleted"; task: ScheduledTask };

const NO_SUCH_TASK =
  "Ajour has no scheduled task with that id. Call list_scheduled_tasks for the ids.";

export function scheduledTaskForAgent(task: ScheduledTask): AgentScheduledTask {
  return {
    id: task.id,
    name: task.name,
    prompt: task.prompt,
    time: task.time,
    days: dayNamesOf(task.days),
    timeZone: task.timeZone,
    schedule: describeSchedule(task),
    enabled: task.enabled,
    browser: task.browser,
    ...(task.capture
      ? {
          capture: {
            window: task.capture.window,
            ...(task.capture.app ? { app: task.capture.app } : {}),
            // That it presses keys, before or after, never which (#1046).
            ...(task.capture.keys?.length || task.capture.keysAfter?.length
              ? { pressesKeys: true as const }
              : {}),
          },
        }
      : {}),
    createdBy: task.createdBy,
    ...(task.lastRun
      ? {
          lastRun: {
            occurrence: task.lastRun.occurrence,
            outcome: task.lastRun.outcome,
            ...(task.lastRun.summary ? { summary: task.lastRun.summary } : {}),
            ...(task.lastRun.reason ? { reason: task.lastRun.reason } : {}),
          },
        }
      : {}),
  };
}

const localTimeZone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/**
 * An edit's receipt: "Turned off Daily commits" for the switch alone, else
 * "Edited Daily commits · Weekdays at 18:00".
 */
function editReceipt(
  input: ApiToolInput<"edit_scheduled_task">,
  task: ScheduledTask,
) {
  const named = Object.keys(input).filter(
    (key) => key !== "id" && input[key as keyof typeof input] !== undefined,
  );
  if (named.length === 1 && input.enabled !== undefined) {
    return task.enabled
      ? `Turned on ${task.name} · ${describeSchedule(task)}`
      : `Turned off ${task.name}`;
  }
  return `Edited ${task.name} · ${describeSchedule(task)}${task.enabled ? "" : " · Off"}`;
}

const shorten = (text: string) =>
  text.length > AGENT_TURN_ACTION_TEXT_MAX
    ? `${text.slice(0, AGENT_TURN_ACTION_TEXT_MAX - 1).trimEnd()}…`
    : text;

export function createApiAgentTools(options: ApiAgentToolsOptions) {
  const { storage } = options;
  /** Each receipt's Undo, by its token, oldest first. */
  const undos = new Map<string, Undo>();

  const remember = (undo: Undo) => {
    const token = randomUUID();
    undos.set(token, undo);
    while (undos.size > UNDOS_KEPT) {
      undos.delete(undos.keys().next().value!);
    }
    return token;
  };

  const changed = async () => {
    options.publishScheduledTasks(await storage.listScheduledTasks());
  };

  /** The receipt of a chat's write, in its turn, with its Undo. */
  const receipt = (turn: BridgeCallTurn, text: string, undo: Undo) => {
    options.publishTurnEvent({
      type: "action",
      turnId: turn.turnId,
      conversationId: turn.conversationId,
      action: {
        id: randomUUID(),
        kind: "scheduled_task",
        text: shorten(text),
        undoToken: remember(undo),
      },
    });
  };

  return {
    async listScheduledTasks(): Promise<ApiToolOutput<"list_scheduled_tasks">> {
      const tasks = await storage.listScheduledTasks();
      return { tasks: tasks.map(scheduledTaskForAgent) };
    },

    /**
     * Adds a task, on from now, named by `createdBy`. In a chat's turn the
     * chat shows it with Undo.
     */
    async createScheduledTask(
      input: ApiToolInput<"create_scheduled_task">,
      createdBy: string,
      turn?: BridgeCallTurn,
    ): Promise<ApiToolOutput<"create_scheduled_task">> {
      const parsed = scheduledTaskInputSchema.safeParse({
        name: input.name,
        prompt: input.prompt,
        time: input.time,
        days: dayNumbersOf(input.days),
        timeZone: input.timeZone ?? (options.timeZone ?? localTimeZone)(),
        // Never `capture`: only Settings picks a window, the app to start and
        // the keys to press there, before and after.
        ...(input.browser ? { browser: true } : {}),
      });
      if (!parsed.success) {
        throw new ApiToolRefused(
          parsed.error.issues[0]?.message ?? "Ajour refused the task.",
        );
      }
      let task: ScheduledTask;
      try {
        task = await storage.addScheduledTask(parsed.data, createdBy);
      } catch (error) {
        if (error instanceof ScheduledTaskRefused) {
          throw new ApiToolRefused(error.message);
        }
        throw error;
      }
      if (turn) {
        receipt(turn, `Scheduled ${task.name} · ${describeSchedule(task)}`, {
          change: "created",
          task,
        });
      }
      await changed();
      return { task: scheduledTaskForAgent(task) };
    },

    /**
     * Changes what the input names, as Settings' Edit and switch do
     * (`updateScheduledTask`): never the window a run reads (ADR 0031). In
     * a chat's turn the chat shows it with Undo.
     */
    async editScheduledTask(
      input: ApiToolInput<"edit_scheduled_task">,
      turn?: BridgeCallTurn,
    ): Promise<ApiToolOutput<"edit_scheduled_task">> {
      const { id, days, ...fields } = input;
      const parsed = scheduledTaskUpdateSchema.safeParse({
        ...fields,
        ...(days ? { days: dayNumbersOf(days) } : {}),
      });
      if (!parsed.success) {
        throw new ApiToolRefused(
          parsed.error.issues[0]?.message === "Nothing to change."
            ? "Name what to change: name, prompt, time, days, timeZone, browser or enabled."
            : (parsed.error.issues[0]?.message ?? "Ajour refused the change."),
        );
      }
      const before = (await storage.listScheduledTasks()).find(
        (task) => task.id === id,
      );
      if (!before) throw new ApiToolRefused(NO_SUCH_TASK);
      let task: ScheduledTask;
      try {
        task = await storage.updateScheduledTask(id, parsed.data);
      } catch (error) {
        if (error instanceof ScheduledTaskRefused) {
          throw new ApiToolRefused(NO_SUCH_TASK);
        }
        throw error;
      }
      if (turn) {
        receipt(turn, editReceipt(input, task), {
          change: "edited",
          before,
          after: task,
        });
      }
      await changed();
      return { task: scheduledTaskForAgent(task) };
    },

    /** Removes a task. In a chat's turn the chat shows it with Undo. */
    async deleteScheduledTask(
      input: ApiToolInput<"delete_scheduled_task">,
      turn?: BridgeCallTurn,
    ): Promise<ApiToolOutput<"delete_scheduled_task">> {
      let removed: ScheduledTask;
      try {
        removed = await storage.removeScheduledTask(input.id);
      } catch (error) {
        if (error instanceof ScheduledTaskRefused) {
          throw new ApiToolRefused(NO_SUCH_TASK);
        }
        throw error;
      }
      if (turn) {
        receipt(turn, `Removed the scheduled task ${removed.name}`, {
          change: "deleted",
          task: removed,
        });
      }
      await changed();
      return { deleted: { id: removed.id, name: removed.name } };
    },

    listCommits: async (input: ApiToolInput<"list_commits">) =>
      listCommits(
        await storage.listRepositoryFolders(),
        input,
        options.commits,
      ),

    /**
     * Undo on a receipt: removes the task a create added, or puts back
     * what an edit changed, unless the user changed it since, or puts back
     * the one a delete removed, its times counting from now. Each token
     * works once. Answers the tasks after it.
     */
    async undo(token: string): Promise<ScheduledTask[]> {
      const undo = undos.get(token);
      if (!undo) {
        throw new ScheduledTaskRefused(
          "That change can't be undone any more.",
          409,
          "undo_expired",
        );
      }
      if (undo.change === "created") {
        await storage.removeScheduledTask(undo.task.id, undo.task);
      } else if (undo.change === "edited") {
        const { before } = undo;
        await storage.updateScheduledTask(
          before.id,
          {
            name: before.name,
            prompt: before.prompt,
            time: before.time,
            days: before.days,
            timeZone: before.timeZone,
            browser: before.browser,
            enabled: before.enabled,
          },
          undo.after,
        );
      } else {
        await storage.restoreScheduledTask(undo.task);
      }
      undos.delete(token);
      await changed();
      return storage.listScheduledTasks();
    },
  };
}

export type ApiAgentTools = ReturnType<typeof createApiAgentTools>;
