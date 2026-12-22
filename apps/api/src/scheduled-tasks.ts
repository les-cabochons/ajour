import type {
  ScheduledStart,
  ScheduledStartAdmission,
  ScheduledStartRefusal,
} from "../../../packages/shared/agent-runs.ts";
import {
  SCHEDULED_TASKS_MAX,
  sameScheduledCapture,
  sameScheduledCatchUp,
  scheduledTaskSchema,
  type ScheduledRunClaim,
  type ScheduledRunEnd,
  type ScheduledTask,
  type ScheduledTaskChange,
  type ScheduledTaskCreate,
} from "../../../packages/shared/scheduled-tasks.ts";

/*
 * The local API's rules for scheduled tasks (#1021, #1022, ADR 0030), on
 * the list the state file keeps. The window decides when a task is due;
 * these rules make each occurrence run once: a claim is recorded only when
 * no run of the task goes and the occurrence is later than the one last
 * recorded, and an end is recorded only on the run it claimed. A claim of
 * a time the window found due is recorded only while the task is on and
 * its times are the ones that window read. Whether a missed time runs late
 * (#1158) is the window's call too: a claim records when it came
 * (`claimedAt`), so the window tells a late run from one claimed on time.
 */

/** Why a change was refused, with the status and event reason it answers. */
export class ScheduledTaskRefused extends Error {
  readonly status: 404 | 409 | 400;
  readonly reason:
    | "not_found"
    | "already_claimed"
    | "not_running"
    | "not_due"
    | "disabled"
    | "changed"
    | "full"
    | "undo_expired";

  constructor(
    message: string,
    status: 404 | 409 | 400,
    reason: ScheduledTaskRefused["reason"],
  ) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

/** How far ahead of the API's clock a window's claim may be, for clock skew. */
const CLAIM_SKEW_MS = 60_000;

const notFound = () =>
  new ScheduledTaskRefused(
    "That scheduled task no longer exists.",
    404,
    "not_found",
  );

/** The tasks a state file holds that Ajour can read; any other is dropped. */
export function normalizeScheduledTasks(raw: unknown): ScheduledTask[] {
  return (Array.isArray(raw) ? raw : [])
    .flatMap((value) => {
      const parsed = scheduledTaskSchema.safeParse(value);
      return parsed.success ? [parsed.data] : [];
    })
    .slice(0, SCHEDULED_TASKS_MAX);
}

function replace(
  tasks: readonly ScheduledTask[],
  id: string,
  change: (task: ScheduledTask) => ScheduledTask,
): { tasks: ScheduledTask[]; task: ScheduledTask } {
  const found = tasks.find((task) => task.id === id);
  if (!found) throw notFound();
  const task = change(found);
  return {
    tasks: tasks.map((candidate) => (candidate === found ? task : candidate)),
    task,
  };
}

/** Adds a task, on from now unless the input says off. */
export function addScheduledTask(
  tasks: readonly ScheduledTask[],
  parsed: ScheduledTaskCreate,
  options: { id: string; now: number; createdBy: string },
): { tasks: ScheduledTask[]; task: ScheduledTask } {
  if (tasks.length >= SCHEDULED_TASKS_MAX) {
    throw new ScheduledTaskRefused(
      `Ajour keeps at most ${SCHEDULED_TASKS_MAX} scheduled tasks.`,
      400,
      "full",
    );
  }
  const task: ScheduledTask = {
    id: options.id,
    name: parsed.name,
    prompt: parsed.prompt,
    time: parsed.time,
    days: parsed.days,
    timeZone: parsed.timeZone,
    enabled: parsed.enabled ?? true,
    browser: parsed.browser ?? false,
    ...(parsed.capture ? { capture: parsed.capture } : {}),
    ...(parsed.catchUp ? { catchUp: parsed.catchUp } : {}),
    createdBy: options.createdBy,
    createdAt: options.now,
    activeFrom: options.now,
  };
  return { tasks: [...tasks, task], task };
}

/**
 * Changes what `update` names. Turning the task on, or changing when it
 * runs or which missed times it runs (#1158), starts its times again from
 * now: a time it passed meanwhile is neither run nor skipped, and a window
 * that read the task before can't claim one. With `unchangedSince`, as a
 * receipt's Undo of an agent's edit (#1163), a task the user changed since
 * is left as it is.
 */
export function updateScheduledTask(
  tasks: readonly ScheduledTask[],
  id: string,
  update: ScheduledTaskChange,
  now: number,
  unchangedSince?: ScheduledTask,
): { tasks: ScheduledTask[]; task: ScheduledTask } {
  return replace(tasks, id, (task) => {
    if (unchangedSince && scheduledTaskEdited(unchangedSince, task)) {
      throw new ScheduledTaskRefused(
        "That scheduled task changed since, so Undo leaves it.",
        409,
        "undo_expired",
      );
    }
    const { capture, catchUp, ...rest } = update;
    const next: ScheduledTask = { ...task, ...rest };
    // Null takes the desktop app or the missed times away; absent leaves it.
    if (capture === null) delete next.capture;
    else if (capture) next.capture = capture;
    if (catchUp === null) delete next.catchUp;
    else if (catchUp) next.catchUp = catchUp;
    const rescheduled =
      (next.enabled && !task.enabled) ||
      next.time !== task.time ||
      next.timeZone !== task.timeZone ||
      next.days.join() !== task.days.join() ||
      !sameScheduledCatchUp(next.catchUp, task.catchUp);
    return rescheduled ? { ...next, activeFrom: now } : next;
  });
}

/** Removes a task, and answers the tasks left and the one removed. */
export function removeScheduledTask(
  tasks: readonly ScheduledTask[],
  id: string,
  unchangedSince?: ScheduledTask,
): { tasks: ScheduledTask[]; task: ScheduledTask } {
  const task = tasks.find((candidate) => candidate.id === id);
  if (!task) throw notFound();
  if (unchangedSince && scheduledTaskEdited(unchangedSince, task)) {
    throw new ScheduledTaskRefused(
      "That scheduled task changed since, so Undo leaves it.",
      409,
      "undo_expired",
    );
  }
  return { tasks: tasks.filter((candidate) => candidate !== task), task };
}

/**
 * Whether the user changed what a task is or when it runs since `before`
 * (#1023): a receipt's Undo of its creation then leaves it. Its runs don't
 * count as a change.
 */
export function scheduledTaskEdited(
  before: ScheduledTask,
  after: ScheduledTask,
): boolean {
  return (
    before.name !== after.name ||
    before.prompt !== after.prompt ||
    before.time !== after.time ||
    before.days.join() !== after.days.join() ||
    before.timeZone !== after.timeZone ||
    before.enabled !== after.enabled ||
    before.browser !== after.browser ||
    !sameScheduledCapture(before.capture, after.capture) ||
    !sameScheduledCatchUp(before.catchUp, after.catchUp)
  );
}

/**
 * Puts back a task a chat's delete removed (#1023): same id, same last run,
 * in its place by when it was added. Its times count from `now`, as a task
 * that was just turned on: a time that passed while it was gone is neither
 * run nor recorded as skipped.
 */
export function restoreScheduledTask(
  tasks: readonly ScheduledTask[],
  removed: ScheduledTask,
  now: number,
): { tasks: ScheduledTask[]; task: ScheduledTask } {
  if (tasks.some((candidate) => candidate.id === removed.id)) {
    throw new ScheduledTaskRefused(
      "That scheduled task is back already.",
      409,
      "undo_expired",
    );
  }
  if (tasks.length >= SCHEDULED_TASKS_MAX) {
    throw new ScheduledTaskRefused(
      `Ajour keeps at most ${SCHEDULED_TASKS_MAX} scheduled tasks.`,
      400,
      "full",
    );
  }
  const task = { ...removed, activeFrom: now };
  const at = tasks.findIndex(
    (candidate) => candidate.createdAt > task.createdAt,
  );
  const next = [...tasks];
  next.splice(at < 0 ? next.length : at, 0, task);
  return { tasks: next, task };
}

/**
 * Records a window's claim of an occurrence, to run or as skipped. Refused
 * while a run of the task goes, for an occurrence no later than the last
 * recorded one, so two windows or a restart never run it twice, and for an
 * occurrence still to come. A `scheduled` claim is also refused when the
 * task is off, or its `activeFrom` is not the one the window read: it was
 * turned on again, or its time, days or zone changed. Run now (`now`) is
 * exempt from both.
 */
export function claimScheduledRun(
  tasks: readonly ScheduledTask[],
  id: string,
  claim: ScheduledRunClaim,
  now: number,
): { tasks: ScheduledTask[]; task: ScheduledTask } {
  const occurrence = Date.parse(claim.occurrence);
  return replace(tasks, id, (task) => {
    if (claim.kind === "scheduled") {
      if (!task.enabled) {
        throw new ScheduledTaskRefused(
          "That scheduled task is off.",
          409,
          "disabled",
        );
      }
      if (claim.activeFrom !== task.activeFrom) {
        throw new ScheduledTaskRefused(
          "That scheduled task changed since its time was read.",
          409,
          "changed",
        );
      }
    }
    if (task.lastRun?.outcome === "running") {
      throw new ScheduledTaskRefused(
        "A run of this task is still going.",
        409,
        "already_claimed",
      );
    }
    if (task.lastRun && Date.parse(task.lastRun.occurrence) >= occurrence) {
      throw new ScheduledTaskRefused(
        "That time of the task already has a run.",
        409,
        "already_claimed",
      );
    }
    if (occurrence > now + CLAIM_SKEW_MS) {
      throw new ScheduledTaskRefused(
        "That time hasn't come yet.",
        400,
        "not_due",
      );
    }
    return {
      ...task,
      lastRun: {
        occurrence: new Date(occurrence).toISOString(),
        at: now,
        claimedAt: now,
        outcome: claim.outcome,
        ...(claim.chat ? { chat: claim.chat } : {}),
        ...(claim.reason ? { reason: claim.reason } : {}),
      },
    };
  });
}

/** Records how the run of `end.occurrence` ended, if it is the one going. */
export function endScheduledRun(
  tasks: readonly ScheduledTask[],
  id: string,
  end: ScheduledRunEnd,
  now: number,
): { tasks: ScheduledTask[]; task: ScheduledTask } {
  return replace(tasks, id, (task) => {
    const run = task.lastRun;
    if (
      run?.outcome !== "running" ||
      Date.parse(run.occurrence) !== Date.parse(end.occurrence)
    ) {
      throw new ScheduledTaskRefused(
        "That run of the task isn't going.",
        409,
        "not_running",
      );
    }
    const chat = end.chat ?? run.chat;
    return {
      ...task,
      lastRun: {
        occurrence: run.occurrence,
        at: now,
        ...(run.claimedAt !== undefined ? { claimedAt: run.claimedAt } : {}),
        outcome: end.outcome,
        ...(chat ? { chat } : {}),
        ...(end.summary ? { summary: end.summary } : {}),
        ...(end.reason ? { reason: end.reason } : {}),
      },
    };
  });
}

const STOP_NOTES: Record<Exclude<ScheduledStartRefusal, "gone">, string> = {
  disabled: "Turned off before it started",
  changed: "Changed before it started",
};

/**
 * Whether the run a window claimed may start its chat's turn: the task
 * still exists, is on (unless Run now), still has the `activeFrom` the claim
 * read (unless Run now), its prompt is still the message the window sends
 * (Run now too), it still reads the desktop app the window captured (Run
 * now too), and the claimed occurrence is still the one its last run
 * records as going. A refusal is final: it also ends that run as
 * stopped, so the task never stays "Running". The window asks on every try,
 * in one step with the admission, so an edit made while its claim was on
 * the way is never overtaken by the old prompt. An admitted start says what
 * the record allows the run: the browser only when the task has it on.
 */
export function checkScheduledStart(
  tasks: readonly ScheduledTask[],
  start: ScheduledStart,
  message: string,
):
  | Extract<ScheduledStartAdmission, { refusal?: undefined }>
  | { refusal: ScheduledStartRefusal; tasks: ScheduledTask[] } {
  const task = tasks.find((candidate) => candidate.id === start.taskId);
  if (!task) return { refusal: "gone", tasks: [...tasks] };
  const run = task.lastRun;
  const goes =
    run?.outcome === "running" &&
    Date.parse(run.occurrence) === Date.parse(start.occurrence);
  let refusal: ScheduledStartRefusal | undefined;
  if (!goes) refusal = "changed";
  else if (task.prompt.trim() !== message.trim()) refusal = "changed";
  else if (!sameScheduledCapture(task.capture, start.capture)) {
    refusal = "changed";
  } else if (start.kind === "scheduled") {
    if (!task.enabled) refusal = "disabled";
    else if (start.activeFrom !== task.activeFrom) refusal = "changed";
  }
  if (!refusal) return { browser: task.browser };
  // Another run's record is never overwritten.
  if (!goes || refusal === "gone") return { refusal, tasks: [...tasks] };
  return {
    refusal,
    tasks: tasks.map((candidate) =>
      candidate === task
        ? {
            ...task,
            lastRun: {
              ...run,
              at: Date.now(),
              outcome: "stopped" as const,
              reason: STOP_NOTES[refusal as "disabled" | "changed"],
            },
          }
        : candidate,
    ),
  };
}
