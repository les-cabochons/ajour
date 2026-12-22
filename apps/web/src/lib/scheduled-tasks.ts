import { useSyncExternalStore } from "react";
import type { TimesheetChatImage } from "@ajour/shared/agent-runs";
import type {
  ScheduledRunEnding,
  ScheduledTask,
} from "@ajour/shared/scheduled-tasks";
import {
  BUSY_REASON,
  busyWaitOver,
  CHANGED_REASON,
  captureLabel,
  lateRunOf,
  leftRunExpired,
  LOST_REPLY_REASON,
  note,
  runRecheckDue,
  scheduledChatTitle,
  scheduledRunEnding,
  scheduledTaskDecision,
  SKIPPED_CLOSED_REASON,
  waitingRunVerdict,
} from "@/domain/agents/scheduled-tasks";
import { chatGoing } from "@/domain/agents/timesheet-chat";
import {
  agentFreeForScheduledRun,
  AppApiError,
  appApiErrorStatus,
  asPoll,
  chatTurnGoing,
  claimScheduledRun,
  endScheduledRun,
  listScheduledTasks,
  undoScheduledTaskWrite,
} from "@/lib/app-api";
import {
  failTimesheetChatReply,
  getTimesheetChats,
  markTimesheetReceiptUndo,
  startScheduledChat,
  subscribeTimesheetChats,
} from "@/lib/timesheet-chats";
import { noticeScheduledRun } from "@/lib/scheduled-run-notice";
import { todayIsoDate } from "@/lib/utils";
import { captureTaskWindow } from "@/lib/window-capture";

/*
 * Scheduled tasks in the window (#1021, #1022, ADR 0030): the list Settings
 * shows, and the runs. The local API keeps the tasks and records each time
 * once; this window decides when one is due (`scheduledTaskDecision`, from
 * `ScheduledTaskScheduler`'s tick or Run now), claims it, and runs it as a
 * timesheet chat Ajour starts. A time Ajour missed while it was closed runs
 * late when its task runs missed times, and its chat names the day it was
 * due (#1158). A run waits while the agent is busy and
 * fails as "Busy" after 30 minutes. When its chat's reply ends, the run's
 * outcome goes back to the API as the task's last run, and a notice says
 * how it went (#1026). A task that reads a desktop app captures its window
 * first, and a capture that fails ends the run with its reason (#1025).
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
export function putScheduledTask(task: ScheduledTask) {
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

/**
 * Undo on a chat's receipt of a scheduled task write (#1023): the local API
 * removes the task the chat added, or puts back the one it removed, and the
 * list shows what it answers. A refusal shows under the receipt.
 */
export async function undoScheduledTaskReceipt(
  chatId: string,
  actionId: string,
  token: string,
) {
  markTimesheetReceiptUndo(chatId, actionId, "undoing");
  try {
    setScheduledTasks(await undoScheduledTaskWrite(token));
    markTimesheetReceiptUndo(chatId, actionId, "undone");
  } catch (error) {
    markTimesheetReceiptUndo(chatId, actionId, {
      refused:
        error instanceof Error
          ? error.message
          : "That change can't be undone any more.",
    });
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
  /** Whether it is Run now, which an off or changed task doesn't refuse. */
  kind: "scheduled" | "now";
  /** The task's `activeFrom` the claim read. */
  activeFrom: number;
  /**
   * What the user can fix about the keys after its capture (#1046), said
   * by its notice once it ends.
   */
  warning?: string;
  /** How it ended, once it did. */
  ended?: ScheduledRunEnding;
  /** Stops following its chat. */
  unfollow?: () => void;
}

/**
 * A run `runScheduledTask` started: its chat, and whether that chat runs
 * now, waits for a busy agent, or the run already ended, such as when its
 * app's window couldn't be read, with why.
 */
export interface ScheduledRunStart {
  chatId: string;
  run: "started" | "waiting" | "ended";
  reason?: string;
}

/** The runs of this window, by task id. One per task at a time. */
const held = new Map<string, HeldRun>();
/** Tasks with a claim on its way, so a tick never claims one twice. */
const claiming = new Set<string>();

/** Whether this window runs, or is about to run, the task now. */
export function holdsScheduledRun(taskId: string): boolean {
  return held.has(taskId) || claiming.has(taskId);
}

async function finish(run: HeldRun, ending: ScheduledRunEnding) {
  run.unfollow?.();
  run.ended = ending;
  held.delete(run.task.id);
  // A run stopped before its chat started, as one turned off while it
  // waited, has nothing to tell; a failure always says why.
  if (run.going || ending.outcome !== "stopped") {
    if (run.warning) {
      noticeScheduledRun(run.task.name, ending, { warning: run.warning });
    } else noticeScheduledRun(run.task.name, ending);
  }
  try {
    putScheduledTask(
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

/** Whether the local API refused the start for good, not as busy. */
function refusedForGood(error: unknown) {
  const reason =
    error instanceof AppApiError ? error.payload?.reason : undefined;
  return reason === "disabled" || reason === "changed" || reason === "gone";
}

/**
 * Whether the agent is free for the run's start. A question that fails
 * counts as no: the next tick asks again, and the busy wait still ends it.
 */
async function agentFree(chat: string): Promise<boolean> {
  try {
    return await asPoll(() => agentFreeForScheduledRun(chat));
  } catch {
    return false;
  }
}

/**
 * What the run's chat tells the agent of a time Ajour missed while it was
 * closed (#1158): the day and time it was due, so it does the task for that
 * day. A run of a time claimed on time, and Run now, tell nothing.
 */
function lateRunContext(run: HeldRun) {
  if (run.kind !== "scheduled") return {};
  const lateRun = lateRunOf(
    Date.parse(run.occurrence),
    run.claimedAt,
    run.task.timeZone,
  );
  return lateRun ? { lateRun } : {};
}

/**
 * Starts the run's chat, or leaves it waiting while the agent is busy. A
 * run that waited 30 minutes fails as "Busy", checked before each try, so
 * one woken from sleep never starts that late.
 */
async function attemptStart(run: HeldRun, now: number) {
  if (busyWaitOver(run.claimedAt, now)) {
    await finish(run, { outcome: "failed", reason: BUSY_REASON });
    return;
  }
  // The desktop app the claim read is captured right before the try the
  // local API would admit, so the agent reads the window as it is when its
  // turn starts. Capturing brings the app's window up, so while the agent
  // is busy a try captures nothing and waits for the next tick. The API
  // refuses the start when the task reads another app since, and a start
  // that finds the agent busy again after all captures again next time.
  const { capture } = run.task;
  let image: TimesheetChatImage | undefined;
  if (capture) {
    if (!(await agentFree(run.chatId))) return;
    const captured: Awaited<ReturnType<typeof captureTaskWindow>> =
      await captureTaskWindow(capture).catch(() => ({
        failed: `Couldn't read ${captureLabel(capture)}'s window`,
      }));
    // The latest capture's: a try that captures again replaces it.
    if (captured.warning) run.warning = captured.warning;
    else delete run.warning;
    if ("failed" in captured) {
      // No chat starts: the row and the notice say why.
      await finish(run, { outcome: "failed", reason: note(captured.failed) });
      return;
    }
    image = captured.image;
  }
  try {
    await startScheduledChat({
      chatId: run.chatId,
      title: scheduledChatTitle(
        run.task.name,
        Date.parse(run.occurrence),
        run.task.timeZone,
      ),
      origin: {
        kind: "scheduled",
        taskId: run.task.id,
        taskName: run.task.name,
      },
      text: run.task.prompt,
      context: { today: todayIsoDate(), ...lateRunContext(run) },
      scheduled: {
        taskId: run.task.id,
        occurrence: run.occurrence,
        kind: run.kind,
        ...(run.kind === "scheduled" ? { activeFrom: run.activeFrom } : {}),
        ...(capture ? { capture } : {}),
      },
      ...(image ? { images: [image] } : {}),
    });
    run.going = true;
    follow(run);
  } catch (error) {
    if (appApiErrorStatus(error) === 409) {
      if (!refusedForGood(error)) return;
      // The task was turned off, changed or removed after the claim: the
      // local API already recorded the run as stopped, and starts nothing.
      run.unfollow?.();
      held.delete(run.task.id);
      void refreshScheduledTasks({ poll: true }).catch(() => undefined);
      return;
    }
    await finish(run, {
      outcome: "failed",
      chat: run.chatId,
      ...(error instanceof Error && error.message.trim()
        ? { reason: note(error.message.trim()) }
        : {}),
    });
  }
}

/**
 * Claims the task's time `occurrence` and runs it: the scheduler's fire, or
 * Run now with the moment it was pressed, from Settings or an agent's
 * run_scheduled_task (#1163). Answers the run once its chat started, or
 * once it waits for a busy agent, or undefined when the local API refused
 * the claim, as when another window already ran that time or the task
 * already runs.
 */
export async function runScheduledTask(
  task: ScheduledTask,
  occurrence: number,
  options: { runNow?: boolean } = {},
): Promise<ScheduledRunStart | undefined> {
  if (holdsScheduledRun(task.id)) return undefined;
  claiming.add(task.id);
  const chatId = crypto.randomUUID();
  const iso = new Date(occurrence).toISOString();
  let claimed: ScheduledTask;
  try {
    claimed = await claimScheduledRun(task.id, {
      kind: options.runNow ? "now" : "scheduled",
      activeFrom: task.activeFrom,
      occurrence: iso,
      outcome: "running",
      chat: chatId,
    });
  } catch (error) {
    if (appApiErrorStatus(error) === 409) return undefined;
    throw error;
  } finally {
    claiming.delete(task.id);
  }
  putScheduledTask(claimed);
  // The API refuses a due time of an off task; this is the same rule for an
  // answer that says otherwise. Run now runs an off task.
  if (!options.runNow && !claimed.enabled) {
    await finish(
      {
        task: claimed,
        occurrence: iso,
        chatId,
        claimedAt: 0,
        going: false,
        kind: "scheduled",
        activeFrom: task.activeFrom,
      },
      { outcome: "stopped", chat: chatId },
    );
    return undefined;
  }
  const run: HeldRun = {
    task: claimed,
    occurrence: iso,
    chatId,
    claimedAt: Date.now(),
    going: false,
    kind: options.runNow ? "now" : "scheduled",
    activeFrom: task.activeFrom,
  };
  held.set(task.id, run);
  await attemptStart(run, run.claimedAt);
  return {
    chatId,
    run:
      held.get(task.id) !== run ? "ended" : run.going ? "started" : "waiting",
    ...(run.ended?.reason ? { reason: run.ended.reason } : {}),
  };
}

/** Records the task's missed time as skipped, as Ajour was closed then. */
export async function skipScheduledTask(
  task: ScheduledTask,
  occurrence: number,
) {
  if (holdsScheduledRun(task.id)) return;
  claiming.add(task.id);
  try {
    putScheduledTask(
      await claimScheduledRun(task.id, {
        kind: "scheduled",
        activeFrom: task.activeFrom,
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
 * Whether the local API still has a turn for the chat. A question that
 * fails counts as yes: nothing is ended on a guess.
 */
async function turnStillGoing(chat: string): Promise<boolean> {
  try {
    return await asPoll(() => chatTurnGoing(chat));
  } catch {
    return true;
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
  let ending: ScheduledRunEnding | undefined;
  if (chat) {
    ending = chatGoing(chat) ? undefined : scheduledRunEnding(chat);
  } else if (leftRunExpired(run.at, now)) {
    ending = { outcome: "stopped" };
  }
  if (!ending) return;
  // Another window's live reply is stored as stopped, so the chat can't say
  // this run is over: only the local API's turn can.
  if (run.chat && (await turnStillGoing(run.chat))) return;
  try {
    putScheduledTask(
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
    if (run.going) {
      // A crash of the API or a broken stream can lose the turn's end: the
      // API's turn state decides, so the task never stays "Running".
      if (
        runRecheckDue(run.claimedAt, now) &&
        !(await turnStillGoing(run.chatId)) &&
        held.get(run.task.id) === run
      ) {
        // The chat shows a running reply of a turn that no longer exists:
        // end it, so the chat takes new messages and Stop has no ghost.
        run.unfollow?.();
        run.unfollow = undefined;
        failTimesheetChatReply(run.chatId, LOST_REPLY_REASON);
        await finish(run, {
          outcome: "failed",
          chat: run.chatId,
          reason: LOST_REPLY_REASON,
        });
      }
      continue;
    }
    // A task removed while its run waited, or whose run another window
    // ended, starts nothing; one turned off ends the run as stopped.
    const current = tasks.find((task) => task.id === run.task.id);
    const verdict = waitingRunVerdict(
      { ...run, capture: run.task.capture },
      current,
    );
    if (verdict === "drop") {
      held.delete(run.task.id);
    } else if (verdict === "stop") {
      await finish(run, { outcome: "stopped" });
    } else if (verdict === "changed") {
      // Not captured with the settings the user replaced.
      await finish(run, { outcome: "stopped", reason: CHANGED_REASON });
    } else {
      await attemptStart(run, now);
    }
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
