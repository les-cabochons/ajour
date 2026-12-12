import { randomUUID } from "node:crypto";
import {
  AGENT_TURN_ACTION_TEXT_MAX,
  type AgentRun,
  type AgentRunStarted,
  type AgentTaskStatus,
  type AgentTurnAction,
  type AgentTurnEvent,
  type ChatPermission,
  type PluginTaskRunRequest,
  type TaskChatStarted,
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
  type ScheduledTask,
} from "../../../packages/shared/scheduled-tasks.ts";
import { AgentRunError } from "./agent-runner/launch.ts";
import { listCommits, type ListCommitsOptions } from "./commit-log.ts";
import type { BridgeCallTurn, ChatCallTurn } from "./mcp-bridge.ts";
import { ScheduledTaskRefused } from "./scheduled-tasks.ts";
import type { AppApiStorage } from "./storage.ts";

/*
 * The agent tools the local API answers itself (#1023, #1024): scheduled
 * tasks, whose records live here (ADR 0030), and the user's git commits
 * (ADR 0022). A timesheet chat's scheduled task write shows in its chat as
 * a receipt, an `action` of its turn that the window draws as it draws an
 * entry write's, and its Undo comes back here by token: Undo of a create
 * removes the task, Undo of a delete puts it back with the same id and
 * last run, its times counting from then. Every change sends the list to the window, so Settings shows
 * a task an agent added at once. An agent starts a plugin's agent task as
 * its button does (#1038): the run is a new task chat, which the window
 * adds to Recent without opening it, and a chat's start shows in it as a
 * receipt that opens that task chat.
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
  /** The runner's plugin agent tasks, which start_agent_task starts. */
  agentTasks?: AgentTaskStarter;
  /** Tells the window about a task chat an agent started. */
  publishTaskChatStarted?: (event: TaskChatStarted) => void;
  /** The time now, for the current week. */
  now?: () => Date;
}

/** What start_agent_task needs of the runner. */
export interface AgentTaskStarter {
  list(): Promise<AgentTaskStatus[]>;
  current(): AgentRun | null;
  start(
    request: PluginTaskRunRequest,
    startedBy?: AgentRun["startedBy"],
    permission?: ChatPermission,
  ): Promise<AgentRunStarted>;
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

/** The Monday of the week `date` falls in: weeks run Monday to Sunday. */
export function mondayOf(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  const monday = new Date(Date.UTC(year!, month! - 1, day!));
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
}

/** "Oct 12", or "Oct 12, 2025" outside `currentYear`, as the window says it. */
function shortDate(date: string, currentYear: number) {
  const [year, month, day] = date.split("-").map(Number);
  const monthDay = `${SHORT_MONTHS[month! - 1]} ${day}`;
  return year === currentYear ? monthDay : `${monthDay}, ${year}`;
}

type Undo =
  | { change: "created"; task: ScheduledTask }
  | { change: "deleted"; task: ScheduledTask };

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

  /** A receipt in the chat's turn. */
  const publishAction = (
    turn: BridgeCallTurn,
    action: Omit<AgentTurnAction, "id">,
  ) => {
    options.publishTurnEvent({
      type: "action",
      turnId: turn.turnId,
      conversationId: turn.conversationId,
      action: { id: randomUUID(), ...action, text: shorten(action.text) },
    });
  };

  /** The receipt of a chat's scheduled task write, with its Undo. */
  const receipt = (turn: BridgeCallTurn, text: string, undo: Undo) =>
    publishAction(turn, {
      kind: "scheduled_task",
      text,
      undoToken: remember(undo),
    });

  const now = () => options.now?.() ?? new Date();

  /** The task `input` names and what starts it, or why it can't start now. */
  const startableTask = async (input: ApiToolInput<"start_agent_task">) => {
    const starter = options.agentTasks;
    const tasks = (await starter?.list()) ?? [];
    const task = tasks.find(
      (candidate) =>
        candidate.pluginId === input.pluginId &&
        candidate.taskId === input.taskId,
    );
    if (!starter || !task) {
      throw new ApiToolRefused(
        "Ajour has no agent task with that pluginId and taskId. Call list_agent_tasks for them.",
      );
    }
    const current = starter.current();
    if (current) {
      const running = tasks.find(
        (candidate) =>
          candidate.pluginId === current.pluginId &&
          candidate.taskId === current.taskId,
      );
      throw new ApiToolRefused(
        `${running?.label ?? "An agent task"} is already running. Stop it first.`,
      );
    }
    if (task.blockers.length > 0) {
      throw new ApiToolRefused(`${task.blockers[0]}.`);
    }
    return { task, starter };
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
          throw new ApiToolRefused(
            "Ajour has no scheduled task with that id. Call list_scheduled_tasks for the ids.",
          );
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

    /** The plugin agent tasks the user can start, each with its blockers. */
    async listAgentTasks(): Promise<ApiToolOutput<"list_agent_tasks">> {
      const tasks = (await options.agentTasks?.list()) ?? [];
      return {
        tasks: tasks.map((task) => ({
          pluginId: task.pluginId,
          pluginName: task.pluginName,
          taskId: task.taskId,
          label: task.label,
          estimateMinutes: task.estimateMinutes,
          blockers: task.blockers,
        })),
      };
    },

    /**
     * Starts a plugin's agent task for the week `weekOf` falls in, the
     * current one by default, as a new task chat: the window adds it to
     * Recent without opening it. `startedBy` is the client the user added
     * that asked, which the run and its chat name. In a chat's turn, the chat
     * shows a receipt that opens the task chat, which keeps the chat's
     * permission mode.
     */
    /**
     * Refuses a start that can't happen, with its reason: an unknown task,
     * one already running, or what blocks it. An Ask chat checks it before
     * its card, so the user isn't asked for a start that would fail (#1040).
     */
    checkAgentTaskStart: async (input: ApiToolInput<"start_agent_task">) => {
      await startableTask(input);
    },

    async startAgentTask(
      input: ApiToolInput<"start_agent_task">,
      startedBy: AgentRun["startedBy"],
      turn?: ChatCallTurn,
    ): Promise<ApiToolOutput<"start_agent_task">> {
      const { task, starter } = await startableTask(input);
      // The computer's today, in its time zone: "en-CA" writes YYYY-MM-DD.
      const localToday = new Intl.DateTimeFormat("en-CA", {
        timeZone: (options.timeZone ?? localTimeZone)(),
      }).format(now());
      const weekOf = mondayOf(input.weekOf ?? localToday);
      let started: AgentRunStarted;
      try {
        started = await starter.start(
          { pluginId: task.pluginId, taskId: task.taskId, weekOf },
          startedBy,
          turn?.permission,
        );
      } catch (error) {
        if (error instanceof AgentRunError) {
          throw new ApiToolRefused(error.message);
        }
        throw error;
      }
      const { mcpTurnedOn, ...run } = started;
      options.publishTaskChatStarted?.({
        run,
        label: task.label,
        ...(startedBy ? { startedBy: startedBy.name } : {}),
        ...(mcpTurnedOn ? { mcpTurnedOn } : {}),
      });
      if (turn) {
        publishAction(turn, {
          kind: "task_started",
          text: `Started ${task.label} · Week of ${shortDate(weekOf, Number(localToday.slice(0, 4)))}`,
          taskChat: { chat: run.chat, label: task.label, weekOf },
        });
      }
      return { chat: run.chat, label: task.label, weekOf };
    },

    listCommits: async (input: ApiToolInput<"list_commits">) =>
      listCommits(
        await storage.listRepositoryFolders(),
        input,
        options.commits,
      ),

    /**
     * Undo on a receipt: removes the task a create added, unless the user
     * edited it since, or puts back the one a delete removed, its times
     * counting from now. Each token works once. Answers the
     * tasks after it.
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
