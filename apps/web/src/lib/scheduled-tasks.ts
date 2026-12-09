import { useSyncExternalStore } from "react";
import {
  SCHEDULED_RUN_BUSY_MS,
  scheduledTaskDecision,
  type ScheduledRunEnd,
  type ScheduledTask,
} from "@ajour/shared/scheduled-tasks";
import {
  BUSY_REASON,
  scheduledChatTitle,
  scheduledRunEnding,
  SKIPPED_CLOSED_REASON,
} from "@/domain/agents/scheduled-tasks";
import { chatGoing } from "@/domain/agents/timesheet-chat";
import {
  appApiErrorStatus,
  asPoll,
  claimScheduledRun,
  endScheduledRun,
  listScheduledTasks,
} from "@/lib/app-api";
import {
  getTimesheetChats,
  startScheduledChat,
  subscribeTimesheetChats,
} from "@/lib/timesheet-chats";
import { todayIsoDate } from "@/lib/utils";

/*
 * Scheduled tasks in the window (#1021, #1022, ADR 0030): the list Settings
 * shows, and the runs. The local API keeps the tasks and records each time
 * once; this window decides when one is due (`scheduledTaskDecision`, from
 * `ScheduledTaskScheduler`'s tick or Run now), claims it, and runs it as a
 * timesheet chat Ajour starts. A run waits while the agent is busy and
 * fails as "Busy" after 30 minutes. When its chat's reply ends, the run's
 * outcome goes back to the API as the task's last run.
 */

/** Scheduled tasks run only in the desktop app, where the local API lives. */
export function hasScheduledTasks(): boolean {
  return typeof window !== "undefined" && Boolean(window.ajourDesktop);
}

export type ScheduledTasksState =
  | { kind: "loading" }
  | { kind: "ready"; tasks: readonly ScheduledTask[] }
  | { kind: "error" };

let state: ScheduledTasksState = { kind: "loading" };
const listeners = new Set<() => void>();

function publish(next: ScheduledTasksState) {
  state = next;
  listeners.forEach((listener) => listener());
}

/** Puts the task as the local API answered it in the list. */
function publishTask(task: ScheduledTask) {
  if (state.kind !== "ready") return;
  const found = state.tasks.some((candidate) => candidate.id === task.id);
  publish({
    kind: "ready",
    tasks: found
      ? state.tasks.map((candidate) =>
          candidate.id === task.id ? task : candidate,
        )
      : [...state.tasks, task],
  });
}

/** Shows `tasks` as the list, as an answer of the local API gave it. */
export function setScheduledTasks(tasks: readonly ScheduledTask[]) {
  publish({ kind: "ready", tasks });
}

/** Puts one task the local API answered in the list. */
export function putScheduledTask(task: ScheduledTask) {
  publishTask(task);
}

/**
 * Reads the list again. A poll, such as the scheduler's tick, records no
 * event of its own. A failure keeps the list shown, or says it couldn't
 * be read when none was.
 */
export async function refreshScheduledTasks({ poll = false } = {}) {
  try {
    const tasks = await (poll
      ? asPoll(() => listScheduledTasks())
      : listScheduledTasks());
    setScheduledTasks(tasks);
    return tasks;
  } catch (error) {
    if (state.kind !== "ready") publish({ kind: "error" });
    throw error;
  }
}

export function useScheduledTasks(): ScheduledTasksState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );
}

/** A run this window claimed: waiting for the agent, or going in its chat. */
interface HeldRun {
  task: ScheduledTask;
  /** The claimed time, as ISO 8601. */
  occurrence: string;
  chatId: string;
  claimedAt: number;
  going: boolean;
  /** Stops following its chat. */
  unfollow?: () => void;
}

/** The runs of this window, by task id. One per task at a time. */
const held = new Map<string, HeldRun>();
/** Tasks with a claim on its way, so a tick never claims one twice. */
const claiming = new Set<string>();

/** Whether this window runs, or is about to run, the task now. */
export function holdsScheduledRun(taskId: string): boolean {
  return held.has(taskId) || claiming.has(taskId);
}

async function finish(
  run: HeldRun,
  ending: Omit<ScheduledRunEnd, "occurrence">,
) {
  run.unfollow?.();
  held.delete(run.task.id);
  try {
    publishTask(
      await endScheduledRun(run.task.id, {
        ...ending,
        occurrence: run.occurrence,
      }),
    );
  } catch {
    // The call's own event records it. The next tick reads the list again.
  }
}

/** Ends the run once its chat's reply ends. */
function follow(run: HeldRun) {
  const check = () => {
    const chat = getTimesheetChats().chats.find(
      (candidate) => candidate.id === run.chatId,
    );
    // A chat Recent no longer keeps ended long ago.
    const ending = chat
      ? scheduledRunEnding(chat)
      : ({ outcome: "stopped" } as const);
    if (ending) void finish(run, ending);
  };
  run.unfollow = subscribeTimesheetChats(check);
  check();
}

/**
 * Starts the run's chat, or leaves it waiting while the agent is busy. A
 * run that waited 30 minutes fails as "Busy".
 */
async function attemptStart(run: HeldRun, now: number) {
  try {
    await startScheduledChat({
      chatId: run.chatId,
      title: scheduledChatTitle(run.task.name, Date.parse(run.occurrence)),
      origin: {
        kind: "scheduled",
        taskId: run.task.id,
        taskName: run.task.name,
      },
      text: run.task.prompt,
      context: { today: todayIsoDate() },
    });
    run.going = true;
    follow(run);
  } catch (error) {
    if (appApiErrorStatus(error) === 409) {
      if (now - run.claimedAt >= SCHEDULED_RUN_BUSY_MS) {
        await finish(run, { outcome: "failed", reason: BUSY_REASON });
      }
      return;
    }
    await finish(run, {
      outcome: "failed",
      chat: run.chatId,
      ...(error instanceof Error && error.message.trim()
        ? { reason: error.message.trim().slice(0, 200) }
        : {}),
    });
  }
}

/**
 * Claims the task's time `occurrence` and runs it: the scheduler's fire, or
 * Run now with the moment it was pressed. Answers false when the local API
 * refused the claim, as when another window already ran that time.
 */
export async function runScheduledTask(
  task: ScheduledTask,
  occurrence: number,
  options: { runNow?: boolean } = {},
): Promise<boolean> {
  if (holdsScheduledRun(task.id)) return false;
  claiming.add(task.id);
  const chatId = crypto.randomUUID();
  const iso = new Date(occurrence).toISOString();
  let claimed: ScheduledTask;
  try {
    claimed = await claimScheduledRun(
      task.id,
      { occurrence: iso, outcome: "running", chat: chatId },
      options,
    );
  } catch (error) {
    if (appApiErrorStatus(error) === 409) return false;
    throw error;
  } finally {
    claiming.delete(task.id);
  }
  publishTask(claimed);
  const run: HeldRun = {
    task: claimed,
    occurrence: iso,
    chatId,
    claimedAt: Date.now(),
    going: false,
  };
  held.set(task.id, run);
  await attemptStart(run, run.claimedAt);
  return true;
}

/** Records the task's missed time as skipped, as Ajour was closed then. */
export async function skipScheduledTask(
  task: ScheduledTask,
  occurrence: number,
) {
  if (holdsScheduledRun(task.id)) return;
  claiming.add(task.id);
  try {
    publishTask(
      await claimScheduledRun(task.id, {
        occurrence: new Date(occurrence).toISOString(),
        outcome: "skipped",
        reason: SKIPPED_CLOSED_REASON,
      }),
    );
  } catch {
    // Refused when another window recorded it first; its event says so.
  } finally {
    claiming.delete(task.id);
  }
}

/**
 * A run the local API still records as going that no run of this window
 * holds: a window that closed or reloaded during it. Its chat, when this
 * window keeps it, says how it ended; without one, a run claimed longer
 * ago than the busy wait could last counts as stopped.
 */
async function settleLeftRun(task: ScheduledTask, now: number) {
  const run = task.lastRun;
  if (run?.outcome !== "running" || holdsScheduledRun(task.id)) return;
  const chat = run.chat
    ? getTimesheetChats().chats.find((candidate) => candidate.id === run.chat)
    : undefined;
  let ending: Omit<ScheduledRunEnd, "occurrence"> | undefined;
  if (chat) {
    ending = chatGoing(chat) ? undefined : scheduledRunEnding(chat);
  } else if (now - run.at > SCHEDULED_RUN_BUSY_MS + 5 * 60_000) {
    ending = { outcome: "stopped" };
  }
  if (!ending) return;
  try {
    publishTask(
      await endScheduledRun(task.id, {
        ...ending,
        occurrence: run.occurrence,
      }),
    );
  } catch {
    // Its event records it; the next tick looks again.
  }
}

/**
 * One tick of the scheduler: reads the tasks, starts the runs waiting for
 * the agent, settles runs a closed window left, and fires or skips each
 * task `scheduledTaskDecision` finds due. The tick itself is a poll.
 */
export async function tickScheduledTasks(now = Date.now()) {
  const tasks = await refreshScheduledTasks({ poll: true });
  for (const run of [...held.values()]) {
    if (run.going) continue;
    // A task removed while its run waited, or whose run another window
    // ended, starts nothing.
    const current = tasks.find((task) => task.id === run.task.id)?.lastRun;
    if (
      current?.outcome !== "running" ||
      Date.parse(current.occurrence) !== Date.parse(run.occurrence)
    ) {
      held.delete(run.task.id);
      continue;
    }
    await attemptStart(run, now);
  }
  for (const task of tasks) {
    if (holdsScheduledRun(task.id)) continue;
    if (task.lastRun?.outcome === "running") {
      await settleLeftRun(task, now);
      continue;
    }
    const decision = scheduledTaskDecision(task, now);
    if (decision.kind === "fire") {
      await runScheduledTask(task, decision.occurrence).catch(() => false);
    } else if (decision.kind === "skip") {
      await skipScheduledTask(task, decision.occurrence);
    }
  }
}

/** Forgets the list and the runs, so a test starts again. */
export function resetScheduledTasksForTests() {
  for (const run of held.values()) run.unfollow?.();
  held.clear();
  claiming.clear();
  state = { kind: "loading" };
}
