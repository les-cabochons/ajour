import {
  isCapabilitySwitchedOn,
  TIME_SYNC_MAX_CHANGES,
  TIME_SYNC_MAX_NOTE_LENGTH,
  type PluginsOverview,
  type TimeSyncChange,
  type TimeSyncChangeResult,
  type TimeSyncEntryValues,
  type TimeSyncRemoteEntry,
  type TimeSyncRequest,
  type TimeSyncResult,
  timeSyncEntryValuesSchema,
} from "@ajour/shared";
import type {
  LocalAppState,
  LocalProject,
  LocalProjectSourceLink,
  LocalProjectTask,
  LocalSyncedCopy,
  LocalTimer,
  LocalTimeSync,
  LocalTimeSyncHold,
  LocalTimeSyncRefusal,
  LocalTimeSyncTarget,
  LocalTimesheetEntry,
  TimeSyncHoldReason,
} from "@/domain/local-state";
import { getCommitTarget } from "@/domain/projects/commit-target";
import { recordsEqual } from "@/domain/records-equal";
import type { PropertyPlugins } from "@/domain/projects/plugin-properties";
import {
  createProjectTask,
  getEntryTimeSyncTarget,
  getTaskTimeSyncOverride,
  getTimeSyncTarget,
} from "@/domain/projects/project-transitions";
import {
  formatTaskImportName,
  normalizeTaskImportName,
} from "@/domain/projects/task-import";
import {
  addLocalDays,
  getWeekOf,
  isValidLocalDate,
} from "@/domain/time/local-date";
import { isDateLocked } from "@/domain/time/locked-weeks";
import {
  editRunningEntry,
  saveTimer,
  startTimer,
} from "@/domain/time/timer-transitions";
import {
  deleteTimesheetEntry,
  entrySyncKey,
  moveTimesheetEntry,
  saveManualTimesheetEntry,
  updateTimesheetEntry,
  type TimesheetEntryFactories,
  type TimesheetEntryState,
} from "@/domain/time/timesheet-entry";
import {
  resolveCommitTaskName,
  resolveLineNameSource,
} from "@/domain/time/timesheet-submission";

/*
 * The time sync rules (#692 to #696, ADR 0018). A time sync keeps
 * a live copy of the user's time entries in another system. This module
 * decides which saved entries and which running entry take part, builds a
 * round's changes from the synced copies, and applies the round's answer:
 * to the copies, and to the entries, with what changed in the other
 * system's window, a running entry started there included. It changes
 * entries only through the entry and running entry transitions. A round is
 * not a commit, and it is not part of Undo.
 *
 * A round never writes to a submitted week. It puts back an edit or a
 * delete made there, and holds an entry logged there, or a running entry
 * started there, until the week is reopened.
 */

export type TimeSyncState = TimesheetEntryState &
  Pick<LocalAppState, "lockedWeeks"> & {
    timeSyncs: Record<string, LocalTimeSync>;
  };

/** The part of the local state the time sync rules read and write. */
export function timeSyncStateOf(
  state: TimesheetEntryState & Pick<LocalAppState, "lockedWeeks" | "timeSyncs">,
): TimeSyncState {
  return {
    projects: state.projects,
    timesheetEntries: state.timesheetEntries,
    timesheetTombstones: state.timesheetTombstones,
    timers: state.timers,
    workItems: state.workItems,
    lockedWeeks: state.lockedWeeks,
    timeSyncs: state.timeSyncs ?? {},
    // Entries the round saves round by the user's rule.
    ...(state.userPreferences
      ? { userPreferences: state.userPreferences }
      : {}),
  };
}

/** The connection a round runs for. */
export interface TimeSyncConnectionRef {
  pluginId: string;
  connectionId: string;
}

/** What a round reads besides the state. */
export interface TimeSyncContext {
  /** Today, `YYYY-MM-DD`, in the user's time zone. */
  today: string;
  /** The user's IANA time zone, sent with the round. */
  timeZone: string;
  /** The active plugins that name tasks, as the Commit page reads them. */
  plugins: PropertyPlugins;
  /** The Commit page's saved Names choice (`commitLinesNameSource`). */
  namesSource: string | undefined;
  /**
   * Whether the connection sends notes: its plugin syncs notes and its Send
   * notes switch is on (#1101). Notes then sync both ways as the other
   * system's description, under the same rules as the other values.
   */
  sendsNotes?: boolean;
}

/**
 * A saved entry shorter than this stays local, so a mis-click never leaves
 * Ajour, and one already sent is deleted there. A running entry goes at
 * once, whatever it has run (#840).
 */
export const TIME_SYNC_MIN_DURATION_MS = 30_000;

/** The window lists the current week and this many weeks before it. */
const WINDOW_WEEKS_BEFORE = 4;

const MINUTE_MS = 60_000;
/** The longest task name the contract takes. */
const TASK_NAME_MAX_LENGTH = 240;

function recordOf(
  timeSyncs: Record<string, LocalTimeSync>,
  connection: TimeSyncConnectionRef,
) {
  const record = Object.hasOwn(timeSyncs, connection.connectionId)
    ? timeSyncs[connection.connectionId]
    : undefined;
  return record?.pluginId === connection.pluginId ? record : undefined;
}

/**
 * Starts the time sync of a connection whose Time entries just went on: the
 * start week is this week, and no copy exists yet. A connection that has one
 * keeps it.
 */
export function startTimeSync(
  timeSyncs: Record<string, LocalTimeSync>,
  connection: TimeSyncConnectionRef,
  today: string,
  now: number,
): Record<string, LocalTimeSync> {
  if (recordOf(timeSyncs, connection)) return timeSyncs;
  return {
    ...timeSyncs,
    [connection.connectionId]: {
      pluginId: connection.pluginId,
      startWeek: getWeekOf(today),
      startedAt: now,
      copies: {},
      refusals: {},
      held: [],
      puttingBack: [],
    },
  };
}

/**
 * Drops a connection's time sync: its copies, refusals, held entries and
 * status. The other system keeps its entries.
 */
export function stopTimeSync(
  timeSyncs: Record<string, LocalTimeSync>,
  connectionId: string,
): Record<string, LocalTimeSync> {
  if (!Object.hasOwn(timeSyncs, connectionId)) return timeSyncs;
  const { [connectionId]: _stopped, ...rest } = timeSyncs;
  return rest;
}

/**
 * Starts and stops time syncs to match the plugins overview. A connection
 * with Time entries switched on starts one; its plugin being off pauses the
 * rounds and keeps it. One whose plugin the overview lists without the
 * connection, or with Time entries switched off, stops. A plugin the
 * overview doesn't list keeps its time syncs, since a plugin that is still
 * loading looks the same.
 */
export function reconcileTimeSyncs(
  timeSyncs: Record<string, LocalTimeSync>,
  overview: Pick<PluginsOverview, "connectionGroups">,
  today: string,
  now: number,
): Record<string, LocalTimeSync> {
  let next = timeSyncs;
  for (const group of overview.connectionGroups) {
    const switchedOn = isCapabilitySwitchedOn(group, "timeSync");
    for (const connection of group.connections) {
      if (switchedOn) {
        next = startTimeSync(
          next,
          { pluginId: group.plugin.id, connectionId: connection.id },
          today,
          now,
        );
      }
    }
    for (const [connectionId, record] of Object.entries(next)) {
      if (
        record.pluginId === group.plugin.id &&
        (!switchedOn ||
          !group.connections.some((entry) => entry.id === connectionId))
      ) {
        next = stopTimeSync(next, connectionId);
      }
    }
  }
  return next;
}

/**
 * Whether two counting-since instants agree. Both sides compare in whole
 * minutes, so a count corrected by a few seconds, or stored without its
 * seconds, is no change.
 */
function sameCountingSince(
  left: string | undefined,
  right: string | undefined,
) {
  if (left === undefined || right === undefined) return left === right;
  return Math.abs(Date.parse(left) - Date.parse(right)) < MINUTE_MS;
}

/**
 * Whether two sets of entry values agree, field by field. Two running
 * entries compare when their count started, not their minutes, which grow
 * as time passes; so a running entry is not sent again every round. A note
 * one side doesn't carry reads as none, so values without notes compare as
 * before (#1101).
 */
export function sameEntryValues(
  left: TimeSyncEntryValues,
  right: TimeSyncEntryValues,
) {
  return (
    left.localDate === right.localDate &&
    left.running === right.running &&
    (left.running || left.minutes === right.minutes) &&
    sameCountingSince(left.countingSince, right.countingSince) &&
    left.projectRemoteId === right.projectRemoteId &&
    left.taskName === right.taskName &&
    left.taskRemoteId === right.taskRemoteId &&
    (left.note ?? "") === (right.note ?? "")
  );
}

/**
 * What a saved or running entry is, for the rules: its day, work and
 * counted time, and when its count would have started from zero when it
 * runs.
 */
interface SyncSource {
  localDate: string;
  projectId?: string;
  taskId?: string;
  durationMs: number;
  /** Only for the running entry, in epoch milliseconds. */
  countingSince?: number;
  /** Only for a saved entry a time sync took from there. */
  timeSyncRemoteId?: string;
  note?: string;
}

/**
 * A running entry as the rules read it at `now`. One taken from there, or
 * one that continues an entry taken from there, keeps its remote id, so
 * Ajour's values go to it.
 */
function runningSourceOf(
  timer: LocalTimer,
  now: number,
  resumed: LocalTimesheetEntry | undefined,
): SyncSource {
  const timeSyncRemoteId = timer.timeSyncRemoteId ?? resumed?.timeSyncRemoteId;
  return {
    ...(timeSyncRemoteId ? { timeSyncRemoteId } : {}),
    localDate: timer.localDate,
    projectId: timer.projectId,
    taskId: timer.taskId,
    note: timer.note,
    durationMs:
      timer.accumulatedDurationMs + Math.max(0, now - timer.startedAt),
    countingSince: timer.startedAt - timer.accumulatedDurationMs,
  };
}

/** A project a project source manages. */
type ManagedProject = LocalProject & { source: LocalProjectSourceLink };

/** Whether the connection's project source manages the project. */
export function isManagedBy(
  project: LocalProject,
  connection: TimeSyncConnectionRef,
): project is ManagedProject {
  return (
    project.source?.pluginId === connection.pluginId &&
    project.source.connectionId === connection.connectionId
  );
}

/** Where a time sync target sends, or why it sends nothing. */
export type ResolvedTimeSyncTarget =
  | { kind: "sent"; project: ManagedProject; task: LocalProjectTask }
  | { kind: "unavailable"; reason: "gone" }
  | {
      kind: "unavailable";
      reason: "localOnly" | "notKnownYet";
      project: ManagedProject;
      task: LocalProjectTask;
    };

/**
 * Reads a time sync target against the projects (#1099): the project the
 * connection manages with its remote id, and its task with the task's.
 * Either one missing makes it gone. A Local only or Not known yet task, or a
 * Local only project, sends nothing.
 */
export function resolveTimeSyncTarget(
  projects: readonly LocalProject[],
  target: LocalTimeSyncTarget,
  connection: TimeSyncConnectionRef,
): ResolvedTimeSyncTarget {
  const project = projects.find(
    (candidate): candidate is ManagedProject =>
      isManagedBy(candidate, connection) &&
      candidate.source.remoteId === target.projectRemoteId,
  );
  const task = project?.tasks.find(
    (candidate) => candidate.source?.remoteId === target.taskRemoteId,
  );
  if (!project || !task) return { kind: "unavailable", reason: "gone" };
  switch (getCommitTarget(project, task)) {
    case "sent":
      return { kind: "sent", project, task };
    case "local":
      return { kind: "unavailable", reason: "localOnly", project, task };
    case "waiting":
      return { kind: "unavailable", reason: "notKnownYet", project, task };
  }
}

/** A project and task a time sync target can point to. */
export interface TimeSyncTargetChoice {
  project: ManagedProject;
  task: LocalProjectTask;
  target: LocalTimeSyncTarget;
}

/**
 * What a project's time sync target can pick for the connection (#1099):
 * the active tasks its source knows on the active projects it manages,
 * except Local only and Not known yet ones, which would send nothing.
 */
export function listTimeSyncTargetChoices(
  projects: readonly LocalProject[],
  connection: TimeSyncConnectionRef,
): TimeSyncTargetChoice[] {
  return projects.flatMap((project) =>
    isManagedBy(project, connection) && project.status === "active"
      ? project.tasks.flatMap((task) =>
          task.status === "active" &&
          task.source &&
          getCommitTarget(project, task) === "sent"
            ? [
                {
                  project,
                  task,
                  target: {
                    projectRemoteId: project.source.remoteId,
                    taskRemoteId: task.source.remoteId,
                  },
                },
              ]
            : [],
        )
      : [],
  );
}

/**
 * Reads what entries send for one connection's time sync, against the
 * projects. Built again once a round adds a task.
 */
function createValuesReader(
  projectList: readonly LocalProject[],
  connection: TimeSyncConnectionRef,
  record: Pick<LocalTimeSync, "startWeek">,
  context: TimeSyncContext,
) {
  const projects = new Map(
    projectList.map((project) => [project._id, project]),
  );
  const namesPluginId = resolveLineNameSource(
    context.namesSource,
    context.plugins,
  );

  /** Whether the project is managed by this connection's project source. */
  const isManagedHere = (project: LocalProject) =>
    isManagedBy(project, connection);

  /**
   * The name the task goes under: the commit name the Commit page uses, or
   * a Not known yet task's own name. Empty for a blank name.
   */
  const sentTaskName = (project: LocalProject, task: LocalProjectTask) =>
    (getCommitTarget(project, task) === "waiting"
      ? task.name
      : resolveCommitTaskName({
          task,
          plugins: context.plugins,
          namesPluginId,
        })
    )
      .trim()
      .slice(0, TASK_NAME_MAX_LENGTH);

  /**
   * The project and task this connection manages that an entry on `project`
   * · `task` goes as, or undefined when it goes nowhere: itself on a project
   * the connection manages, else the task's override for this connection
   * (#1100), else the project's time sync target (#1099). A target whose
   * project or task is gone, or whose task is Local only or Not known yet,
   * sends nothing.
   */
  const sentAs = (
    project: LocalProject,
    task: LocalProjectTask,
  ): { project: ManagedProject; task: LocalProjectTask } | undefined => {
    if (isManagedHere(project)) return { project, task };
    const target = getEntryTimeSyncTarget(project, task, connection);
    if (!target) return undefined;
    const resolved = resolveTimeSyncTarget(projectList, target, connection);
    return resolved.kind === "sent" ? resolved : undefined;
  };

  /**
   * What the entry sends, or undefined when it doesn't take part: its
   * project is managed by this connection, or its task or project has a
   * time sync target for it that can be sent (#1099, #1100), neither the project nor the task is Local
   * only, its day is from the start week and not after today, and a saved
   * entry lasts at least 30 seconds. A running entry takes part from its
   * Start, so the other system shows it in the next round (#840). An entry
   * on a project with a target goes as an entry on the target task would.
   * The note goes only while the connection sends notes, empty when the
   * entry has none.
   */
  const valuesOf = (entry: SyncSource): TimeSyncEntryValues | undefined => {
    const own = entry.projectId ? projects.get(entry.projectId) : undefined;
    const ownTask = entry.taskId
      ? own?.tasks.find((candidate) => candidate._id === entry.taskId)
      : undefined;
    if (!own || !ownTask) return undefined;
    if (getCommitTarget(own, ownTask) === "local") return undefined;
    const sent = sentAs(own, ownTask);
    if (!sent) return undefined;
    const { project, task } = sent;
    if (entry.localDate < record.startWeek || entry.localDate > context.today) {
      return undefined;
    }
    const running = entry.countingSince !== undefined;
    if (!running && entry.durationMs < TIME_SYNC_MIN_DURATION_MS) {
      return undefined;
    }
    const taskName = sentTaskName(project, task);
    if (!taskName) return undefined;
    return {
      localDate: entry.localDate,
      minutes: wholeMinutes(entry.durationMs),
      running,
      ...(running
        ? { countingSince: new Date(entry.countingSince!).toISOString() }
        : {}),
      projectRemoteId: project.source.remoteId,
      taskName,
      ...(task.source ? { taskRemoteId: task.source.remoteId } : {}),
      ...(context.sendsNotes ? { note: sentNote(entry.note) } : {}),
    };
  };

  return { isManagedHere, sentTaskName, valuesOf };
}

/** An entry's note as a time sync sends it: trimmed, and cut to the bound. */
function sentNote(note: string | undefined) {
  return (note ?? "").trim().slice(0, TIME_SYNC_MAX_NOTE_LENGTH);
}

/** Values without their note, as a connection that doesn't send notes keeps them. */
function withoutNote(values: TimeSyncEntryValues): TimeSyncEntryValues {
  const { note: _note, ...rest } = values;
  return rest;
}

/** Values without the project and task they go to. */
function withoutPlace(values: TimeSyncEntryValues) {
  const {
    projectRemoteId: _project,
    taskName: _name,
    taskRemoteId: _task,
    ...rest
  } = values;
  return rest;
}

/** The project and task values go to. */
function placeOf(values: TimeSyncEntryValues) {
  return {
    projectRemoteId: values.projectRemoteId,
    taskName: values.taskName,
    ...(values.taskRemoteId !== undefined
      ? { taskRemoteId: values.taskRemoteId }
      : {}),
  };
}

/**
 * The values both sides agreed on, as the round compares them: without a
 * note while the connection doesn't send notes, so turning Send notes off
 * sends nothing (#1101).
 */
function agreedOf(copy: LocalSyncedCopy, context: TimeSyncContext) {
  return context.sendsNotes || copy.agreed.note === undefined
    ? copy.agreed
    : withoutNote(copy.agreed);
}

/**
 * To the nearest whole minute, and never 0: a time sync takes 1 to 1,440
 * minutes, and the 30 second floor rounds to 1.
 */
function wholeMinutes(durationMs: number) {
  return Math.max(1, Math.round(durationMs / MINUTE_MS));
}

/**
 * Reads the saved and running entries of one connection's time sync against
 * the state, with the running entries counted up to `now`.
 */
function createReader(
  state: Pick<TimeSyncState, "projects" | "timers" | "timesheetEntries">,
  connection: TimeSyncConnectionRef,
  record: Pick<LocalTimeSync, "startWeek" | "copies" | "unconfirmed">,
  context: TimeSyncContext,
  now: number,
) {
  const { valuesOf, isManagedHere } = createValuesReader(
    state.projects,
    connection,
    record,
    context,
  );
  const projectsById = new Map(
    state.projects.map((project) => [project._id, project] as const),
  );

  const savedById = new Map(
    state.timesheetEntries.map((entry) => [entry._id, entry]),
  );
  /**
   * The entry under each sync key. A running entry that resumed today's
   * entry shares its key, and counts for it until it stops.
   */
  const entries = new Map<string, SyncSource>([
    ...state.timesheetEntries.map(
      (entry) => [entrySyncKey(entry), entry] as const,
    ),
    ...state.timers.map(
      (timer) =>
        [
          entrySyncKey(timer),
          runningSourceOf(
            timer,
            now,
            timer.entryId ? savedById.get(timer.entryId) : undefined,
          ),
        ] as const,
    ),
  ]);

  /**
   * The change one sync key needs against its synced copy, refused or not:
   * an upsert when the entry takes part and differs from the copy, a delete
   * when a copy exists, or a create whose answer never came, and the entry
   * is gone or no longer takes part.
   */
  /**
   * Whether an entry's remote id can be this connection's: its project is
   * managed here or by no connection. Another connection's project holds
   * that connection's ids.
   */
  const remoteIdIsHere = (projectId: string | undefined) => {
    const project = projectId ? projectsById.get(projectId) : undefined;
    return !project?.source || isManagedHere(project);
  };

  const changeFor = (syncKey: string): TimeSyncChange | undefined => {
    const entry = entries.get(syncKey);
    const copy = Object.hasOwn(record.copies, syncKey)
      ? record.copies[syncKey]
      : undefined;
    const own = entry ? valuesOf(entry) : undefined;
    const agreed = copy ? agreedOf(copy, context) : undefined;
    // An empty note clears the description there, so it goes only to clear
    // a note both sides agreed on. Otherwise the plugin keeps the
    // description, which the listing then takes as the note (#1101).
    const values =
      own?.note === "" && agreed?.note === undefined ? withoutNote(own) : own;
    const known = copy ? { remoteId: copy.remoteId, agreed: agreed! } : {};
    if (values) {
      // An entry taken from there, whose copy went with Time entries off,
      // still names its remote entry, so Ajour's values go to it. It takes
      // part, so its project is this connection's or has a target for it
      // (#1099). On a project another connection manages, the id is that
      // connection's, and may name an unrelated entry here, so the entry
      // goes as a create, found again by its client reference.
      const remote =
        !copy && entry?.timeSyncRemoteId && remoteIdIsHere(entry.projectId)
          ? { remoteId: entry.timeSyncRemoteId }
          : {};
      return copy && !copy.droppedThere && sameEntryValues(agreed!, values)
        ? undefined
        : { kind: "upsert", syncKey, ...known, ...remote, values };
    }
    if (copy) return { kind: "delete", syncKey, ...known };
    // A create the other system may have made: deleted there by the client
    // reference it was sent with (#838).
    return record.unconfirmed && Object.hasOwn(record.unconfirmed, syncKey)
      ? { kind: "delete", syncKey }
      : undefined;
  };

  /**
   * Every sync key a change may be for: the entries, the copies of entries
   * now gone, and the creates whose answer never came.
   */
  const syncKeys = () =>
    new Set([
      ...entries.keys(),
      ...Object.keys(record.copies),
      ...Object.keys(record.unconfirmed ?? {}),
    ]);

  return { changeFor, syncKeys };
}

/**
 * Whether this change is the one Ajour holds back, having lost to a later
 * change there that Ajour holds (#835).
 */
function isHeldBack(copy: LocalSyncedCopy | undefined, change: TimeSyncChange) {
  return (
    copy?.heldBack !== undefined &&
    change.kind === "upsert" &&
    sameEntryValues(copy.heldBack, change.values)
  );
}

/**
 * Whether Ajour's entry changed since Ajour held its change back (#835): the
 * copy holds values back, and the entry's change now, if any, is another.
 */
function changedSinceHeldBack(
  copy: LocalSyncedCopy,
  change: TimeSyncChange | undefined,
) {
  return copy.heldBack !== undefined && !(change && isHeldBack(copy, change));
}

/** Whether the other system already refused this very change. */
function isRefused(
  refusal: LocalTimeSyncRefusal | undefined,
  change: TimeSyncChange,
) {
  if (!refusal) return false;
  if (refusal.change === "delete") return change.kind === "delete";
  return (
    change.kind === "upsert" && sameEntryValues(refusal.change, change.values)
  );
}

/** The day a change is about, to send changes in day order. */
function dayOf(change: TimeSyncChange) {
  return change.kind === "upsert"
    ? change.values.localDate
    : (change.agreed?.localDate ?? "");
}

/**
 * Sends a running entry after the other changes of its day, so a switch
 * stops the first entry before the second starts.
 */
function runsLast(change: TimeSyncChange) {
  return change.kind === "upsert" && change.values.running ? 1 : 0;
}

/** One round to send: its request, and what waits for the next one. */
export interface TimeSyncPlan {
  connection: TimeSyncConnectionRef;
  /** The time sync it was planned for: an answer for another applies nothing. */
  startedAt: number;
  /** When the round was planned: the first time Ajour saw a local change. */
  plannedAt: number;
  request: TimeSyncRequest;
  /** Changes beyond this round's limit, for the next round. */
  waiting: number;
  /**
   * The agreed values of each copied entry that differed from its copy at
   * planning, sent or not, by sync key. While the copy still agrees on these
   * values, that difference is no newer than `plannedAt`, which a conflict
   * reads when the copy has no `changedAt` yet. Once they change, such as
   * when the change synced, a difference left is newer than the plan.
   */
  changedAtPlanning: Record<string, TimeSyncEntryValues>;
  /**
   * Entries a listing earlier in the same round took, as `listingRoundOf`
   * plans it, so the round's counts cover both calls.
   */
  receivedBefore?: number;
}

/**
 * The next round of a connection at `now`, or undefined when it has no time
 * sync. It sends what differs from the synced copies, at most 20 changes in
 * day order with the running entry last, skipping a change the other system
 * already refused and one Ajour holds back. The window is the current week
 * and the 4 before it, never before the start week.
 */
export function planTimeSyncRound(
  state: TimeSyncState,
  connection: TimeSyncConnectionRef,
  context: TimeSyncContext,
  now: number,
): TimeSyncPlan | undefined {
  const record = recordOf(state.timeSyncs, connection);
  if (!record) return undefined;
  const reader = createReader(state, connection, record, context, now);
  const pending = [...reader.syncKeys()].flatMap((syncKey) => {
    const change = reader.changeFor(syncKey);
    return change ? [change] : [];
  });
  const changes = pending
    .filter(
      (change) =>
        !isRefused(
          Object.hasOwn(record.refusals, change.syncKey)
            ? record.refusals[change.syncKey]
            : undefined,
          change,
        ) &&
        !isHeldBack(
          Object.hasOwn(record.copies, change.syncKey)
            ? record.copies[change.syncKey]
            : undefined,
          change,
        ),
    )
    .sort(
      (left, right) =>
        dayOf(left).localeCompare(dayOf(right)) ||
        runsLast(left) - runsLast(right) ||
        left.syncKey.localeCompare(right.syncKey),
    );
  const currentWeek = getWeekOf(context.today);
  const earliest = addLocalDays(currentWeek, -7 * WINDOW_WEEKS_BEFORE);
  const to = addLocalDays(currentWeek, 6);
  const from = record.startWeek > earliest ? record.startWeek : earliest;
  return {
    connection,
    startedAt: record.startedAt,
    plannedAt: now,
    request: {
      // A start week after this week only follows a clock set back.
      from: from <= to ? from : currentWeek,
      to,
      timeZone: context.timeZone,
      changes: changes.slice(0, TIME_SYNC_MAX_CHANGES),
    },
    waiting: Math.max(0, changes.length - TIME_SYNC_MAX_CHANGES),
    changedAtPlanning: Object.fromEntries(
      pending.flatMap((change) =>
        Object.hasOwn(record.copies, change.syncKey)
          ? [[change.syncKey, record.copies[change.syncKey]!.agreed]]
          : [],
      ),
    ),
  };
}

/**
 * The round to send before this plan when the plan would change an entry
 * the other system already has: the same plan with no changes, so its
 * listing goes through the conflict check first. The plugin applies changes
 * before it lists, so a change sent at once would overwrite a later edit
 * there, or create again an entry deleted there, that it should lose to.
 * Then the runner plans again from what the listing left. Undefined when the
 * plan only creates entries.
 */
export function listingRoundOf(plan: TimeSyncPlan): TimeSyncPlan | undefined {
  const overwrites = plan.request.changes.some(
    (change) => change.remoteId !== undefined || change.agreed !== undefined,
  );
  if (!overwrites) return undefined;
  return { ...plan, request: { ...plan.request, changes: [] }, waiting: 0 };
}

/**
 * When Ajour first saw a copied entry differ from its copy, as a round knows
 * it: at planning while the copy still agrees on the values the plan saw it
 * differ from, else now, since the difference is against values agreed
 * after the plan.
 */
function firstSeenAt(
  plan: Pick<TimeSyncPlan, "plannedAt" | "changedAtPlanning">,
  syncKey: string,
  agreed: TimeSyncEntryValues,
  now: number,
) {
  const plannedAgainst = Object.hasOwn(plan.changedAtPlanning, syncKey)
    ? plan.changedAtPlanning[syncKey]
    : undefined;
  return plannedAgainst && sameEntryValues(plannedAgainst, agreed)
    ? plan.plannedAt
    : now;
}

/**
 * Notes when Ajour first saw each copied entry differ from its copy, as
 * `firstSeenAt` says, and clears that time once they agree. Drops the
 * values held back of an entry that changed since, and dates its new change
 * from the round that first sees it. Drops a refusal whose entry changed
 * since, so the next round sends the new values, and a put-back that has no
 * upsert left to send, such as one the other system already refused.
 */
function noteLocalChanges(
  state: TimeSyncState,
  connection: TimeSyncConnectionRef,
  record: LocalTimeSync,
  context: TimeSyncContext,
  plan: Pick<TimeSyncPlan, "plannedAt" | "changedAtPlanning">,
  now: number,
): LocalTimeSync {
  const reader = createReader(
    state,
    connection,
    record,
    context,
    plan.plannedAt,
  );
  let copies = record.copies;
  for (const [syncKey, copy] of Object.entries(record.copies)) {
    const change = reader.changeFor(syncKey);
    const changed = change !== undefined;
    if (changedSinceHeldBack(copy, change)) {
      // The new change is first seen by this round, so it is later than the
      // change there that won over the one held back (#835).
      const { heldBack: _lost, changedAt: _old, ...rest } = copy;
      copies = {
        ...copies,
        [syncKey]: changed
          ? {
              ...rest,
              changedAt: firstSeenAt(plan, syncKey, copy.agreed, now),
            }
          : rest,
      };
    } else if (changed && copy.changedAt === undefined) {
      copies = {
        ...copies,
        [syncKey]: {
          ...copy,
          changedAt: firstSeenAt(plan, syncKey, copy.agreed, now),
        },
      };
    } else if (!changed && copy.changedAt !== undefined) {
      const { changedAt: _agreed, ...rest } = copy;
      copies = { ...copies, [syncKey]: rest };
    }
  }
  let refusals = record.refusals;
  for (const [syncKey, refusal] of Object.entries(record.refusals)) {
    const change = reader.changeFor(syncKey);
    if (!change || !isRefused(refusal, change)) {
      const { [syncKey]: _moot, ...rest } = refusals;
      refusals = rest;
    }
  }
  const puttingBack = record.puttingBack.filter((syncKey) => {
    const change = reader.changeFor(syncKey);
    return (
      change?.kind === "upsert" &&
      !isRefused(
        Object.hasOwn(refusals, syncKey) ? refusals[syncKey] : undefined,
        change,
      )
    );
  });
  const samePutBacks = puttingBack.length === record.puttingBack.length;
  return copies === record.copies &&
    refusals === record.refusals &&
    samePutBacks
    ? record
    : {
        ...record,
        copies,
        refusals,
        puttingBack: samePutBacks ? record.puttingBack : puttingBack,
      };
}

/** What applying a round's answer did, for its event and the status line. */
export type TimeSyncRoundResult =
  | {
      kind: "applied";
      /** Changes the other system took, besides the put-backs. */
      synced: number;
      /**
       * Upserts that sent Ajour's values back over an edit or a delete
       * there in a submitted week.
       */
      putBack: number;
      refused: number;
      failed: number;
      /** Changes left for the next round. */
      waiting: number;
      /** Entries Ajour took from the other system: added, edited or deleted. */
      received: number;
      /** Entries of the other system Ajour holds after the round. */
      held: number;
    }
  /** Time entries went off, or off and on, while the round ran. */
  | { kind: "discarded" };

/**
 * The values of a remote entry, as Ajour compares and sends them: with its
 * note only while the connection sends notes.
 */
function remoteValuesOf(
  remote: TimeSyncRemoteEntry,
  context: Pick<TimeSyncContext, "sendsNotes">,
): TimeSyncEntryValues {
  const { remoteId: _id, clientRef: _ref, updatedAt: _at, ...values } = remote;
  return context.sendsNotes ? values : withoutNote(values);
}

/**
 * Whether the other system's entry holds what both sides agreed on, for
 * what Ajour takes from it: the day, the whole minutes, the project, the
 * task's name as task names compare, and, while the connection sends notes,
 * the note it lists. A task id it doesn't keep, a name in another case, or
 * a note it doesn't list, is not a change.
 */
function sameAsAgreed(
  agreed: TimeSyncEntryValues,
  remote: TimeSyncRemoteEntry,
  context: Pick<TimeSyncContext, "sendsNotes">,
) {
  return (
    agreed.localDate === remote.localDate &&
    agreed.minutes === remote.minutes &&
    agreed.projectRemoteId === remote.projectRemoteId &&
    normalizeTaskImportName(agreed.taskName) ===
      normalizeTaskImportName(remote.taskName) &&
    (!context.sendsNotes ||
      remote.note === undefined ||
      (agreed.note ?? "") === remote.note)
  );
}

/**
 * Whether the copy, made before the connection sent notes, holds no note
 * while the other system lists a description: Ajour reads it once, even
 * when the entry there didn't change since, so an entry without a note
 * takes it (#1101).
 */
function descriptionToRead(
  copy: LocalSyncedCopy,
  remote: TimeSyncRemoteEntry,
  context: Pick<TimeSyncContext, "sendsNotes">,
) {
  return (
    context.sendsNotes === true &&
    copy.agreed.note === undefined &&
    Boolean(remote.note)
  );
}

/** The task of a list that wins a match: an active one first. */
function firstActive(tasks: readonly LocalProjectTask[]) {
  return tasks.find((task) => task.status === "active") ?? tasks[0];
}

/** Where a remote entry lands in Ajour, or why Ajour holds it. */
type Placement =
  | {
      kind: "placed";
      /** The projects, with the task Ajour added for it, if any. */
      projects: LocalProject[];
      projectId: string;
      taskId: string;
    }
  | { kind: "held"; reason: TimeSyncHoldReason };

/**
 * Places a remote entry: its project by its remote id among the projects
 * this connection manages, its task by the name it commits as, then by its
 * own name, compared as the project source compares task names, an active
 * task first. With no match, a new task of that name, Not known yet, so its
 * time waits for the user to pick what it commits as. A project this
 * connection doesn't manage, or a Local only project or task, holds it.
 */
function placeRemoteEntry(
  projects: LocalProject[],
  remote: TimeSyncRemoteEntry,
  reader: ReturnType<typeof createValuesReader>,
  factories: TimesheetEntryFactories,
): Placement {
  const project = projects.find(
    (candidate) =>
      reader.isManagedHere(candidate) &&
      candidate.source?.remoteId === remote.projectRemoteId,
  );
  if (!project) return { kind: "held", reason: "unmanagedProject" };
  if (project.localOnly) return { kind: "held", reason: "localOnlyProject" };
  const key = normalizeTaskImportName(remote.taskName);
  const task =
    firstActive(
      project.tasks.filter(
        (candidate) =>
          normalizeTaskImportName(reader.sentTaskName(project, candidate)) ===
          key,
      ),
    ) ??
    firstActive(
      project.tasks.filter(
        (candidate) => normalizeTaskImportName(candidate.name) === key,
      ),
    );
  if (task) {
    return getCommitTarget(project, task) === "local"
      ? { kind: "held", reason: "localOnlyTask" }
      : { kind: "placed", projects, projectId: project._id, taskId: task._id };
  }
  const created = createProjectTask(
    { name: formatTaskImportName(remote.taskName), commitAs: "waiting" },
    factories,
  );
  return {
    kind: "placed",
    projects: projects.map((candidate) =>
      candidate === project
        ? { ...candidate, tasks: [...candidate.tasks, created] }
        : candidate,
    ),
    projectId: project._id,
    taskId: created._id,
  };
}

function holdOf(
  remote: TimeSyncRemoteEntry,
  reason: TimeSyncHoldReason,
): LocalTimeSyncHold {
  return {
    remoteId: remote.remoteId,
    localDate: remote.localDate,
    minutes: remote.minutes,
    projectRemoteId: remote.projectRemoteId,
    taskName: remote.taskName,
    reason,
  };
}

/** What a round took from the listing. */
interface TakenListing {
  state: TimeSyncState;
  copies: Record<string, LocalSyncedCopy>;
  held: LocalTimeSyncHold[];
  /** The record's put-backs, with those this listing calls for. */
  puttingBack: string[];
  received: number;
}

/**
 * Takes what changed in the other system's window into Ajour, through the
 * entry and running entry transitions, and keeps the synced copies in line:
 *
 * - A copy whose remote entry is missing, while its day is in the window,
 *   was deleted there: the entry is deleted, even when Ajour changed it, so
 *   a delete wins over an edit. Gone on both sides, the copy just goes.
 * - A copy whose remote entry changed since the last round, and holds other
 *   values than agreed, was edited there. When Ajour changed it too, the
 *   later of `changedAt` and the remote `updatedAt` wins, and a delete in
 *   Ajour wins over the edit. When the edit there wins but lands where
 *   Ajour holds it, the entry stays as it is, and Ajour holds back its own
 *   change, so it never goes over the edit there (#835).
 * - The copy of Ajour's running entry, agreed running, whose remote entry
 *   shows stopped, was stopped there: Ajour stops it with the minutes there,
 *   under the same rules when Ajour changed it too (#695).
 * - A listed entry with neither a copy nor one of this Ajour's sync keys as
 *   its client reference was logged elsewhere, in another tool or by
 *   another Ajour, such as one on the user's other machine (#853): Ajour
 *   adds it. One with such a key is Ajour's own, such as one a send whose
 *   answer was lost made, and the next send adopts it, or deletes it once
 *   its entry is gone (#838).
 * - Such an entry still running there was started in another tool or
 *   another Ajour: it becomes the running entry, as `takeRunning` says
 *   (#695).
 *
 * A submitted week stays as the user committed it (#696). An edit there
 * to one of its entries, or one that moves an entry into it, is put back:
 * the copy takes the values the other system holds now, so the next round
 * sends Ajour's over them. A delete there drops the copy, so the next
 * round creates the entry again. A new entry there, running or not, is
 * held until the week is reopened, when the round that lists it next
 * takes it.
 *
 * A copy whose change this round failed or was refused is left as it is,
 * since the change is sent again. When this listing misses its remote
 * entry, the plugin dropped it on the way, such as Continue's restart: the
 * copy is marked dropped there, so the entry goes again, and is never read
 * as deleted there. The copy of the running entry while it runs on
 * both sides, but for a note edited there while the connection sends notes
 * (`takeRunningNote`, #1101), or while a Continue shares today's entry's
 * copy (#693), a saved entry that runs again there, and a remote entry that can't take
 * part yet, such as one dated after today, are left for a later round. A
 * taken entry's copy agrees on Ajour's values for it, so nothing is sent
 * back.
 */
function takeListing(
  state: TimeSyncState,
  connection: TimeSyncConnectionRef,
  record: LocalTimeSync,
  plan: TimeSyncPlan,
  answer: TimeSyncResult,
  outcomes: ReadonlyMap<string, TimeSyncChangeResult>,
  context: TimeSyncContext,
  factories: TimesheetEntryFactories,
): TakenListing {
  const { from, to } = plan.request;
  const now = factories.now();
  const inWindow = (localDate: string) => localDate >= from && localDate <= to;
  /**
   * Whether an entry on the day could take part in Ajour: from the start
   * week, and not after today. `locked` checks its week apart.
   */
  const takesPart = (localDate: string) =>
    localDate >= record.startWeek && localDate <= context.today;
  /** Whether the remote entry could take part in Ajour as a saved entry. */
  const canTake = (remote: TimeSyncRemoteEntry) =>
    !remote.running && remote.minutes >= 1 && takesPart(remote.localDate);
  /** Whether the day is in a submitted week, which a round never writes. */
  const locked = (localDate: string) => isDateLocked(state, localDate);
  const reader = createReader(state, connection, record, context, now);
  /** The saved entries by sync key. */
  const saved = new Map(
    state.timesheetEntries.map((entry) => [entrySyncKey(entry), entry]),
  );
  /** The running entries by sync key. */
  const timers = new Map(
    state.timers.map((timer) => [entrySyncKey(timer), timer]),
  );
  const listed = new Map(
    answer.entries.map((entry) => [entry.remoteId, entry]),
  );
  let current = state;
  let values = createValuesReader(state.projects, connection, record, context);
  const copies = { ...record.copies };
  const held: LocalTimeSyncHold[] = [];
  const puttingBack = new Set(record.puttingBack);
  let received = 0;

  /**
   * The note an entry takes from the other system: the description there
   * while the connection sends notes, none for an empty one, else `kept`.
   * A description that is `kept` as Ajour sends it, trimmed and cut to the
   * bound, is no change, so the note stays exactly as typed.
   */
  const takenNote = (remote: TimeSyncRemoteEntry, kept?: string) =>
    context.sendsNotes &&
    remote.note !== undefined &&
    remote.note !== sentNote(kept)
      ? remote.note || undefined
      : kept;

  /**
   * The copy of a taken entry: Ajour's values for it, so nothing goes back,
   * except minutes rounding changed, which the copy keeps as the other
   * system's so the rounded time goes back once, and, for an entry that kept
   * its place over Ajour's move, the place `kept` both sides agreed on, so
   * the move goes there next round.
   */
  const copyOf = (
    entryId: string,
    remote: TimeSyncRemoteEntry,
    kept?: TimeSyncEntryValues,
  ): LocalSyncedCopy => {
    const entry = current.timesheetEntries.find((item) => item._id === entryId);
    const own = entry && values.valuesOf(entry);
    const rounded =
      own && entry.exactDurationMs !== undefined
        ? { ...own, minutes: remote.minutes }
        : own;
    return {
      remoteId: remote.remoteId,
      agreed: rounded
        ? kept
          ? { ...withoutPlace(rounded), ...placeOf(kept) }
          : rounded
        : remoteValuesOf(remote, context),
      remoteUpdatedAt: remote.updatedAt,
    };
  };

  /** Moves to a placement's projects, and reads values against them. */
  const placeIn = (placement: Extract<Placement, { kind: "placed" }>) => {
    if (placement.projects !== current.projects) {
      current = { ...current, projects: placement.projects };
      values = createValuesReader(
        current.projects,
        connection,
        record,
        context,
      );
    }
  };

  /**
   * Whether a copied entry keeps its own project and task: the remote entry
   * still names the project and task both sides agreed on, and Ajour didn't
   * change it, or the entry goes there through a time sync target or a
   * task's override (#1099, #1100). A move there of an entry on a project
   * this connection manages, after a change in Ajour, puts it where the
   * remote entry names; an entry with a target never lands there unless it
   * moved there.
   */
  const keepsPlace = (
    copy: LocalSyncedCopy,
    place: { projectId?: string },
    remote: TimeSyncRemoteEntry,
    local: TimeSyncChange | undefined,
  ) => {
    if (
      remote.projectRemoteId !== copy.agreed.projectRemoteId ||
      normalizeTaskImportName(remote.taskName) !==
        normalizeTaskImportName(copy.agreed.taskName)
    ) {
      return false;
    }
    if (!local) return true;
    const project = current.projects.find(
      (candidate) => candidate._id === place.projectId,
    );
    return project !== undefined && !values.isManagedHere(project);
  };

  /**
   * Where the values there put a copied entry: its own project and task when
   * `keepsPlace` says so, else the ones the remote entry names.
   */
  const placementOf = (
    copy: LocalSyncedCopy,
    place: { projectId?: string; taskId?: string },
    remote: TimeSyncRemoteEntry,
    local: TimeSyncChange | undefined,
  ): Placement => {
    return keepsPlace(copy, place, remote, local)
      ? {
          kind: "placed",
          projects: current.projects,
          projectId: place.projectId!,
          taskId: place.taskId!,
        }
      : placeRemoteEntry(current.projects, remote, values, factories);
  };

  /**
   * When Ajour first saw its change of a copied entry. A change other than
   * the one it holds back came after the hold, so this round first sees it
   * (#835).
   */
  const localChangedAt = (
    syncKey: string,
    copy: LocalSyncedCopy,
    local: TimeSyncChange | undefined,
  ) =>
    copy.changedAt !== undefined && !changedSinceHeldBack(copy, local)
      ? copy.changedAt
      : firstSeenAt(plan, syncKey, copy.agreed, now);

  /**
   * Holds a change there that Ajour can't take. Ajour's own change, which
   * lost to it, is held back, so it never goes over the change there (#835).
   */
  const hold = (
    syncKey: string,
    copy: LocalSyncedCopy,
    remote: TimeSyncRemoteEntry,
    reason: TimeSyncHoldReason,
    local: TimeSyncChange | undefined,
  ) => {
    held.push(holdOf(remote, reason));
    if (local?.kind === "upsert") {
      copies[syncKey] = { ...copy, heldBack: local.values };
    }
  };

  /**
   * Takes the values there into a copied saved entry: its project and task,
   * kept as `keepsPlace` says, its day and its whole minutes, which keep the
   * entry's seconds when they agree. A project or task Ajour holds leaves
   * the entry as it is. Returns whether the entry changed.
   */
  const takeValues = (
    syncKey: string,
    copy: LocalSyncedCopy,
    entry: LocalTimesheetEntry,
    remote: TimeSyncRemoteEntry,
    local: TimeSyncChange | undefined,
  ) => {
    // An entry that kept its place over Ajour's change, such as a move to a
    // task with another override, sends that move next round.
    const kept =
      local && keepsPlace(copy, entry, remote, local) ? copy.agreed : undefined;
    const placement = placementOf(copy, entry, remote, local);
    if (placement.kind === "held") {
      hold(syncKey, copy, remote, placement.reason, local);
      return false;
    }
    placeIn(placement);
    const note = takenNote(remote, entry.note);
    const edit = {
      projectId: placement.projectId,
      taskId: placement.taskId,
      durationMs:
        wholeMinutes(entry.durationMs) === remote.minutes
          ? entry.durationMs
          : remote.minutes * MINUTE_MS,
      note,
    };
    const changed =
      edit.projectId !== entry.projectId ||
      edit.taskId !== entry.taskId ||
      edit.durationMs !== entry.durationMs ||
      (note ?? "") !== (entry.note ?? "") ||
      remote.localDate !== entry.localDate;
    if (changed) {
      current =
        remote.localDate === entry.localDate
          ? updateTimesheetEntry(current, entry._id, edit, factories)
          : moveTimesheetEntry(
              current,
              entry._id,
              { ...edit, localDate: remote.localDate },
              factories,
            );
    }
    copies[syncKey] = copyOf(entry._id, remote, kept);
    return changed;
  };

  /**
   * Takes a stop there of Ajour's running entry (#695): Ajour stops it once
   * its count reached the minutes there, then takes the values there as for
   * an edit. When Ajour changed it too, the later change wins, and a delete
   * in Ajour, such as a move to a Local only task, wins over the stop. A
   * stop that also moved it to a project or task Ajour holds is held.
   */
  const takeStop = (
    syncKey: string,
    copy: LocalSyncedCopy,
    timer: LocalTimer,
    remote: TimeSyncRemoteEntry,
  ) => {
    const local = reader.changeFor(syncKey);
    if (local?.kind === "delete") return;
    const localAt = localChangedAt(syncKey, copy, local);
    if (local && localAt >= Date.parse(remote.updatedAt)) {
      copies[syncKey] = { ...copy, remoteUpdatedAt: remote.updatedAt };
      return;
    }
    // A submitted week never changes: the stop waits for Ajour's own.
    if (
      !takesPart(remote.localDate) ||
      locked(remote.localDate) ||
      locked(timer.localDate)
    ) {
      return;
    }
    // A project or task Ajour holds leaves it running, as it leaves a saved
    // entry as it is, so its stop never goes back over the move there.
    const placement = placementOf(copy, timer, remote, local);
    if (placement.kind === "held") {
      hold(syncKey, copy, remote, placement.reason, local);
      return;
    }
    // Never before it started, nor after now.
    const countingSince = timer.startedAt - timer.accumulatedDurationMs;
    const stoppedAt = Math.min(
      now,
      Math.max(timer.startedAt, countingSince + remote.minutes * MINUTE_MS),
    );
    current = saveTimer(current, timer._id, {
      ...factories,
      now: () => stoppedAt,
    });
    const entry = current.timesheetEntries.find(
      (item) => entrySyncKey(item) === syncKey,
    );
    if (entry) takeValues(syncKey, copy, entry, remote, local);
    received += 1;
  };

  /**
   * Takes a note edited there into Ajour's running entry while both still
   * run (#1101): the description there when only it changed since both
   * sides agreed, or when both changed and the change there is the later
   * one. When Ajour's note change is the later one, it goes over the one
   * there next round. A running entry without a note in Ajour takes the
   * description there, as a saved one does when Send notes turns on.
   */
  const takeRunningNote = (
    syncKey: string,
    copy: LocalSyncedCopy,
    timer: LocalTimer,
    remote: TimeSyncRemoteEntry,
  ) => {
    if (!context.sendsNotes || remote.note === undefined) return;
    if (remote.note === (copy.agreed.note ?? "")) return;
    if (locked(timer.localDate)) return;
    const local = reader.changeFor(syncKey);
    if (local?.kind === "delete") return;
    const ownNote = local?.values.note ?? copy.agreed.note;
    const changedHere = ownNote !== copy.agreed.note;
    if (
      changedHere &&
      localChangedAt(syncKey, copy, local) >= Date.parse(remote.updatedAt)
    ) {
      copies[syncKey] = { ...copy, remoteUpdatedAt: remote.updatedAt };
      return;
    }
    const note = takenNote(remote, timer.note);
    current = editRunningEntry(
      current,
      timer._id,
      { projectId: timer.projectId, taskId: timer.taskId, note },
      factories,
    );
    copies[syncKey] = {
      ...copy,
      agreed: { ...copy.agreed, note: sentNote(note) },
      remoteUpdatedAt: remote.updatedAt,
    };
    received += 1;
  };

  for (const [syncKey, kept] of Object.entries(record.copies)) {
    // Listed there, it wasn't dropped on the way after all, as a failed
    // round may only have feared.
    let copy = kept;
    if (copy.droppedThere && listed.has(copy.remoteId)) {
      const { droppedThere: _listed, ...rest } = copy;
      copy = copies[syncKey] = rest;
    }
    const outcome = outcomes.get(syncKey);
    if (outcome?.status === "failed" || outcome?.status === "refused") {
      // Missing from this round's listing, the plugin dropped it on the way,
      // such as Continue's restart before a start that failed: it goes again.
      if (!listed.has(copy.remoteId) && inWindow(copy.agreed.localDate)) {
        copies[syncKey] = { ...copy, droppedThere: true };
      }
      continue;
    }
    const remote = listed.get(copy.remoteId);
    const timer = timers.get(syncKey);
    if (timer) {
      // The running entry, as #693 sends it: a stop there is taken, and,
      // while both still run, a note edited there (#1101).
      if (remote && copy.agreed.running) {
        const changedThere = remote.updatedAt !== copy.remoteUpdatedAt;
        if (!remote.running) {
          if (changedThere) takeStop(syncKey, copy, timer, remote);
        } else if (changedThere || descriptionToRead(copy, remote, context)) {
          takeRunningNote(syncKey, copy, timer, remote);
        }
      }
      continue;
    }
    const entry = saved.get(syncKey);
    const local = reader.changeFor(syncKey);
    const deletedHere = !entry || local?.kind === "delete";
    if (!remote) {
      // Outside the window, a missing entry is only not listed.
      if (!inWindow(copy.agreed.localDate)) continue;
      if (deletedHere) {
        delete copies[syncKey];
        continue;
      }
      // Dropped on the way, it isn't deleted there: it goes again. An entry
      // still listed after its refusal, then missing, was deleted there,
      // and that delete wins over the refused change as over any edit.
      if (copy.droppedThere) continue;
      if (locked(entry.localDate)) {
        // The next round creates it again. Not when this round just sent
        // it: an entry the other system took but doesn't list yet is not a
        // delete there, or every round would create it again.
        if (outcome?.status !== "synced") {
          delete copies[syncKey];
          puttingBack.add(syncKey);
        }
        continue;
      }
      current = deleteTimesheetEntry(current, entry._id);
      delete copies[syncKey];
      received += 1;
      continue;
    }
    if (
      remote.running ||
      (remote.updatedAt === copy.remoteUpdatedAt &&
        !descriptionToRead(copy, remote, context))
    ) {
      continue;
    }
    if (sameAsAgreed(copy.agreed, remote, context)) {
      copies[syncKey] = { ...copy, remoteUpdatedAt: remote.updatedAt };
      continue;
    }
    // Ajour deleted it, or it stopped taking part: the delete wins.
    if (deletedHere) continue;
    if (locked(entry.localDate) || locked(remote.localDate)) {
      // A description read for the first time is no edit there: a submitted
      // week keeps it until the week is reopened.
      if (
        descriptionToRead(copy, remote, context) &&
        sameAsAgreed(copy.agreed, remote, {})
      ) {
        continue;
      }
      // Put back. When this round just sent the entry, a listing with the
      // values the plugin answered it stored is how it stores Ajour's, not
      // an edit there: they count as agreed, or every round would send them
      // again. Other values are an edit made there since, put back as well.
      const answered = outcome?.status === "synced" ? outcome.entry : undefined;
      if (
        answered &&
        sameAsAgreed(remoteValuesOf(answered, context), remote, context)
      ) {
        copies[syncKey] = { ...copy, remoteUpdatedAt: remote.updatedAt };
      } else {
        // A copy made before the connection sent notes records no note, so
        // the put-back leaves the description there alone: an entry without
        // a note in Ajour never clears it (#1101).
        const there = remoteValuesOf(remote, context);
        copies[syncKey] = {
          remoteId: copy.remoteId,
          agreed: copy.agreed.note === undefined ? withoutNote(there) : there,
          remoteUpdatedAt: remote.updatedAt,
        };
        puttingBack.add(syncKey);
      }
      continue;
    }
    // Both changed: Ajour's change wins when it is the later one.
    const localAt = localChangedAt(syncKey, copy, local);
    if (local && localAt >= Date.parse(remote.updatedAt)) {
      // Ajour's entry wins as a whole, so the copy agrees on the values
      // there now: the next round sends every value that differs there, a
      // note edited there included, not only the ones Ajour changed (#1101).
      // A copy made before the connection sent notes keeps none, so an
      // entry without a note never clears the description there.
      const there = remoteValuesOf(remote, context);
      copies[syncKey] = {
        ...copy,
        agreed: copy.agreed.note === undefined ? withoutNote(there) : there,
        remoteUpdatedAt: remote.updatedAt,
        changedAt: localAt,
      };
      continue;
    }
    if (!canTake(remote)) continue;
    if (takeValues(syncKey, copy, entry, remote, local)) received += 1;
  }

  // A change held back goes again once the entry there is listed and no
  // longer held, such as one moved back to the values agreed (#835).
  const stillHeld = new Set(held.map((hold) => hold.remoteId));
  for (const [syncKey, copy] of Object.entries(copies)) {
    if (
      copy.heldBack &&
      listed.has(copy.remoteId) &&
      !stillHeld.has(copy.remoteId)
    ) {
      const { heldBack: _free, ...rest } = copy;
      copies[syncKey] = rest;
    }
  }

  // Remote ids are this connection's: another system may use the same. An
  // entry on a project with a target for this connection, or with a task
  // that overrides it, went there as one of its projects' entries would
  // (#1099, #1100).
  // A project another connection manages holds that connection's ids.
  const sendsHere = new Set(
    current.projects
      .filter(
        (project) =>
          values.isManagedHere(project) ||
          (!project.source &&
            (getTimeSyncTarget(project, connection) !== undefined ||
              project.tasks.some(
                (task) =>
                  getTaskTimeSyncOverride(task, connection) !== undefined,
              ))),
      )
      .map((project) => project._id),
  );
  const known = new Set([
    ...Object.values(copies).map((copy) => copy.remoteId),
    // Taken before, by a time sync since turned off and on.
    ...[...current.timesheetEntries, ...current.timers].flatMap((item) =>
      item.timeSyncRemoteId && item.projectId && sendsHere.has(item.projectId)
        ? [item.timeSyncRemoteId]
        : [],
    ),
  ]);
  // A delete synced this round, should the listing still show it.
  for (const change of plan.request.changes) {
    if (change.kind === "delete" && change.remoteId) known.add(change.remoteId);
  }

  /**
   * The sync keys this Ajour sends as client references: of its entries and
   * running entries, of its copies, of the creates whose answer never came
   * (#838), and of this round's changes, such as a create whose entry the
   * user deleted while it was on the way. An entry there with one of them is
   * Ajour's own, never a new one. Any other client reference is another
   * Ajour's, such as one on the user's other machine, so its entry was
   * logged elsewhere (#853).
   */
  const ownKeys = new Set([
    ...saved.keys(),
    ...timers.keys(),
    ...Object.keys(record.copies),
    ...Object.keys(record.unconfirmed ?? {}),
    ...plan.request.changes.map((change) => change.syncKey),
  ]);
  const sentHere = (remote: TimeSyncRemoteEntry) =>
    remote.clientRef !== undefined && ownKeys.has(remote.clientRef);

  /**
   * The running entry started in another tool or another Ajour that Ajour
   * may take. The other system keeps one running entry per person: should
   * it list more, the one that started last.
   */
  const startedElsewhere = answer.entries
    .filter(
      (remote) =>
        remote.running && !known.has(remote.remoteId) && !sentHere(remote),
    )
    .reduce<TimeSyncRemoteEntry | undefined>(
      (latest, remote) =>
        latest &&
        Date.parse(latest.countingSince!) >= Date.parse(remote.countingSince!)
          ? latest
          : remote,
      undefined,
    );

  /**
   * Takes a running entry started in another tool (#695). Its project and
   * task are found as for an entry logged there, and held the same way, and
   * so is one in a submitted week (#696). One that started before today is
   * held too, since Ajour's running entry is always on today: once it stops
   * there, Ajour takes it as a saved entry. Otherwise it becomes the
   * running entry through Start, counting from its start, and Ajour's
   * running entry is saved at that instant, as in a switch. Ajour's running
   * entry stays when it started later: it is the newer one, and the other
   * system stops this one once it shows Ajour's.
   */
  const takeRunning = (remote: TimeSyncRemoteEntry) => {
    if (!takesPart(remote.localDate)) return;
    const placement = placeRemoteEntry(
      current.projects,
      remote,
      values,
      factories,
    );
    if (placement.kind === "held") {
      held.push(holdOf(remote, placement.reason));
      return;
    }
    if (locked(remote.localDate)) {
      held.push(holdOf(remote, "submittedWeek"));
      return;
    }
    if (remote.localDate < context.today) {
      held.push(holdOf(remote, "startedBeforeToday"));
      return;
    }
    const startedAt = Math.min(now, Date.parse(remote.countingSince!));
    if (
      remote !== startedElsewhere ||
      current.timers.some((timer) => timer.startedAt > startedAt)
    ) {
      return;
    }
    placeIn(placement);
    current = startTimer(
      current,
      {
        projectId: placement.projectId,
        taskId: placement.taskId,
        note: takenNote(remote),
        timeSyncRemoteId: remote.remoteId,
      },
      context.today,
      { ...factories, now: () => startedAt },
    );
    const [timer] = current.timers;
    if (timer?.timeSyncRemoteId !== remote.remoteId) return;
    copies[entrySyncKey(timer)] = {
      remoteId: remote.remoteId,
      agreed:
        values.valuesOf(runningSourceOf(timer, now, undefined)) ??
        remoteValuesOf(remote, context),
      remoteUpdatedAt: remote.updatedAt,
    };
    received += 1;
  };

  for (const remote of answer.entries) {
    if (
      known.has(remote.remoteId) ||
      sentHere(remote) ||
      !inWindow(remote.localDate)
    ) {
      continue;
    }
    known.add(remote.remoteId);
    if (remote.running) {
      takeRunning(remote);
      continue;
    }
    if (!canTake(remote)) continue;
    const placement = placeRemoteEntry(
      current.projects,
      remote,
      values,
      factories,
    );
    if (placement.kind === "held") {
      held.push(holdOf(remote, placement.reason));
      continue;
    }
    // Its project and task would take it, so the week is why it waits.
    // Ajour adds no task for it until then.
    if (locked(remote.localDate)) {
      held.push(holdOf(remote, "submittedWeek"));
      continue;
    }
    placeIn(placement);
    current = saveManualTimesheetEntry(
      current,
      {
        localDate: remote.localDate,
        projectId: placement.projectId,
        taskId: placement.taskId,
        note: takenNote(remote),
        durationMs: remote.minutes * MINUTE_MS,
      },
      factories,
    );
    // It keeps the remote id beyond its copy.
    const created = {
      ...current.timesheetEntries.at(-1)!,
      timeSyncRemoteId: remote.remoteId,
    };
    current = {
      ...current,
      timesheetEntries: [...current.timesheetEntries.slice(0, -1), created],
    };
    copies[entrySyncKey(created)] = copyOf(created._id, remote);
    received += 1;
  }

  held.sort(
    (left, right) =>
      left.localDate.localeCompare(right.localDate) ||
      left.remoteId.localeCompare(right.remoteId),
  );
  return {
    state: current,
    copies,
    held,
    puttingBack: [...puttingBack].sort(),
    received,
  };
}

/**
 * The creates whose answer never came, after a round (#838). A create the
 * round sent joins them when its change failed, or when the round failed
 * as a whole and `outcomes` is undefined, since the other system may have
 * made it first. A change the round synced leaves them, and so does a
 * create whose day left the window, where the plugin no longer finds it.
 */
function unconfirmedAfter(
  record: LocalTimeSync,
  plan: TimeSyncPlan,
  outcomes: ReadonlyMap<string, TimeSyncChangeResult> | undefined,
): Pick<LocalTimeSync, "unconfirmed"> {
  const unconfirmed: Record<string, string> = { ...record.unconfirmed };
  for (const change of plan.request.changes) {
    const status = outcomes
      ? outcomes.get(change.syncKey)?.status
      : ("failed" as const);
    if (status === "synced") {
      delete unconfirmed[change.syncKey];
    } else if (
      status === "failed" &&
      change.kind === "upsert" &&
      !Object.hasOwn(record.copies, change.syncKey)
    ) {
      // The latest day sent, so an earlier try still in the window counts.
      const sent = change.values.localDate;
      const before = unconfirmed[change.syncKey];
      unconfirmed[change.syncKey] = before && before > sent ? before : sent;
    }
  }
  for (const [syncKey, localDate] of Object.entries(unconfirmed)) {
    if (localDate < plan.request.from) delete unconfirmed[syncKey];
  }
  return Object.keys(unconfirmed).length > 0 ? { unconfirmed } : {};
}

/**
 * The copies after a round that failed as a whole (#834). A Continue it sent
 * may have gone halfway: a plugin may run a saved entry again by deleting
 * it there, then starting a new one. Its copy is marked dropped there, so
 * the entry goes again and is never read as deleted.
 */
function copiesAfterFailedRound(
  copies: Record<string, LocalSyncedCopy>,
  plan: TimeSyncPlan,
): Record<string, LocalSyncedCopy> {
  let next = copies;
  for (const change of plan.request.changes) {
    const copy = Object.hasOwn(copies, change.syncKey)
      ? copies[change.syncKey]
      : undefined;
    if (
      copy &&
      change.kind === "upsert" &&
      change.values.running &&
      !copy.agreed.running
    ) {
      next = { ...next, [change.syncKey]: { ...copy, droppedThere: true } };
    }
  }
  return next;
}

/**
 * Applies a round's answer. A synced change updates its copy, or drops it
 * for a delete, and an upsert that puts an entry back counts as put back,
 * not sent. A refused one keeps its message and is not sent again until
 * the entry changes. A failed one is sent again next round, and a failed
 * create counts as unconfirmed, since the other system may have made it
 * (#838). Then Ajour takes what changed in the listing, as `takeListing`
 * says, and holds what it can't take. It returns the state the round leaves.
 */
export function applyTimeSyncRound(
  state: TimeSyncState,
  plan: TimeSyncPlan,
  answer: TimeSyncResult,
  context: TimeSyncContext,
  factories: TimesheetEntryFactories,
): { state: TimeSyncState; result: TimeSyncRoundResult } {
  const record = recordOf(state.timeSyncs, plan.connection);
  if (!record || record.startedAt !== plan.startedAt) {
    return { state, result: { kind: "discarded" } };
  }
  const now = factories.now();
  const sent = new Map(
    plan.request.changes.map((change) => [change.syncKey, change]),
  );
  // Send notes off: the copies drop the notes they agreed on, so turning it
  // on again reads the descriptions there as at first (#1101).
  const copies: Record<string, LocalSyncedCopy> = context.sendsNotes
    ? { ...record.copies }
    : Object.fromEntries(
        Object.entries(record.copies).map(([syncKey, copy]) => [
          syncKey,
          copy.agreed.note === undefined
            ? copy
            : { ...copy, agreed: withoutNote(copy.agreed) },
        ]),
      );
  const refusals: Record<string, LocalTimeSyncRefusal> = {
    ...record.refusals,
  };
  const outcomes = new Map<string, TimeSyncChangeResult>();
  const counts = { synced: 0, putBack: 0, refused: 0, failed: 0 };
  /** The put-backs still to send: a failed one goes again. */
  const puttingBack = new Set(record.puttingBack);
  let failedMessage: string | undefined;
  for (const outcome of answer.results) {
    const change = sent.get(outcome.syncKey);
    if (!change) continue;
    const { syncKey } = outcome;
    outcomes.set(syncKey, outcome);
    if (outcome.status === "failed") {
      counts.failed += 1;
      failedMessage ??= outcome.message;
      continue;
    }
    // Sent, or refused for good: either way it is no longer to put back.
    const putBack = puttingBack.delete(syncKey) && change.kind === "upsert";
    if (outcome.status === "refused") {
      counts.refused += 1;
      refusals[syncKey] = {
        message: outcome.message,
        change: change.kind === "delete" ? "delete" : change.values,
        at: now,
      };
      continue;
    }
    if (putBack) {
      counts.putBack += 1;
    } else {
      counts.synced += 1;
    }
    delete refusals[syncKey];
    if (change.kind === "delete") {
      delete copies[syncKey];
    } else if (outcome.entry) {
      // The values sent are what both sides agreed on. Should the other
      // system store them otherwise, its listing shows it with the same
      // `updatedAt`, which is no change to take.
      copies[syncKey] = {
        remoteId: outcome.entry.remoteId,
        agreed: change.values,
        remoteUpdatedAt: outcome.entry.updatedAt,
      };
    }
  }
  const taken = takeListing(
    state,
    plan.connection,
    { ...record, copies, refusals, puttingBack: [...puttingBack] },
    plan,
    answer,
    outcomes,
    context,
    factories,
  );
  const { error: _cleared, unconfirmed: _before, ...rest } = record;
  const next = noteLocalChanges(
    taken.state,
    plan.connection,
    {
      ...rest,
      ...unconfirmedAfter(record, plan, outcomes),
      copies: taken.copies,
      refusals,
      held: taken.held,
      puttingBack: taken.puttingBack,
      lastRound: {
        at: now,
        ...counts,
        received: (plan.receivedBefore ?? 0) + taken.received,
        ...(failedMessage ? { failedMessage } : {}),
      },
    },
    context,
    plan,
    now,
  );
  const result = {
    kind: "applied" as const,
    ...counts,
    waiting: plan.waiting,
    received: (plan.receivedBefore ?? 0) + taken.received,
    held: taken.held.length,
  };
  // A round that brought nothing new keeps the record, so the poll writes
  // nothing: the status line doesn't show when the round ran.
  const withoutRoundTime = (candidate: LocalTimeSync) => ({
    ...candidate,
    lastRound: candidate.lastRound && { ...candidate.lastRound, at: 0 },
  });
  if (
    taken.state === state &&
    recordsEqual(withoutRoundTime(record), withoutRoundTime(next))
  ) {
    return { state, result };
  }
  return {
    state: {
      ...taken.state,
      timeSyncs: { ...state.timeSyncs, [plan.connection.connectionId]: next },
    },
    result,
  };
}

/** A round planned before it failed, so Ajour notes what it saw. */
export interface PlannedTimeSyncRound {
  plan: TimeSyncPlan;
  context: TimeSyncContext;
}

/**
 * A round that failed as a whole leaves the entries as they are: its changes
 * wait for the next one, and the creates it sent count as unconfirmed, since
 * the other system may have made them first (#838), and a Continue it sent
 * marks its entry dropped there (#834). The connection keeps
 * the error until a round goes through. A round that got as far as its plan
 * notes the local changes it saw, unless Time entries went off and on since,
 * and then it keeps nothing.
 */
export function failTimeSyncRound(
  state: TimeSyncState,
  connection: TimeSyncConnectionRef,
  message: string,
  now: number,
  planned?: PlannedTimeSyncRound,
): Record<string, LocalTimeSync> {
  const record = recordOf(state.timeSyncs, connection);
  // A round planned for a time sync since stopped fails into nothing.
  if (!record || (planned && planned.plan.startedAt !== record.startedAt)) {
    return state.timeSyncs;
  }
  const { unconfirmed: _before, ...rest } = record;
  const failed = {
    ...(planned ? rest : record),
    ...(planned
      ? {
          ...unconfirmedAfter(record, planned.plan, undefined),
          copies: copiesAfterFailedRound(record.copies, planned.plan),
        }
      : {}),
    error: { at: now, message },
  };
  return {
    ...state.timeSyncs,
    [connection.connectionId]: planned
      ? noteLocalChanges(
          state,
          connection,
          failed,
          planned.context,
          planned.plan,
          now,
        )
      : failed,
  };
}

/** What a connection's row says about its time sync. */
export interface TimeSyncStatus {
  /** Such as "Time entries · 2 sent · 1 put back · 1 received · 1 held" or "Time entries · up to date". */
  summary: string;
  /** Why the last round failed, until a round goes through. */
  error?: string;
  /** The messages of the refusals that stand, each once, then the last round's failure. */
  notes: string[];
}

/**
 * The status line of a connection's time sync: what the last round sent,
 * put back and received, the entries held and the refusals that stand, and
 * the last round's failure. Nothing before the first round.
 */
export function describeTimeSyncStatus(
  record: LocalTimeSync | undefined,
): TimeSyncStatus | undefined {
  if (!record) return undefined;
  const refusals = Object.values(record.refusals);
  const messages = new Set(refusals.map((refusal) => refusal.message));
  if (record.error) {
    return {
      summary: "Time entries · Last sync failed",
      error: record.error.message,
      notes: [...messages],
    };
  }
  const round = record.lastRound;
  if (!round) return undefined;
  if (round.failedMessage) messages.add(round.failedMessage);
  const parts = [
    round.synced ? `${round.synced} sent` : undefined,
    round.putBack ? `${round.putBack} put back` : undefined,
    round.received ? `${round.received} received` : undefined,
    record.held.length ? `${record.held.length} held` : undefined,
    refusals.length ? `${refusals.length} refused` : undefined,
    round.failed ? `${round.failed} failed` : undefined,
  ].filter((part) => part !== undefined);
  return {
    summary: ["Time entries", ...(parts.length ? parts : ["up to date"])].join(
      " · ",
    ),
    notes: [...messages],
  };
}

/** Why Ajour holds an entry, as Sync review says it. */
export function describeTimeSyncHoldReason(reason: TimeSyncHoldReason) {
  switch (reason) {
    case "unmanagedProject":
      return "The connection doesn't manage this project.";
    case "localOnlyProject":
      return "The project is Local only here.";
    case "localOnlyTask":
      return "The task is Local only here.";
    case "submittedWeek":
      return "The week is submitted. Reopen it to take this entry.";
    case "startedBeforeToday":
      return "It has run there since before today. Ajour takes it once it stops.";
  }
}

const HOLD_REASONS: readonly TimeSyncHoldReason[] = [
  "unmanagedProject",
  "localOnlyProject",
  "localOnlyTask",
  "submittedWeek",
  "startedBeforeToday",
];

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function normalizeValues(value: unknown): TimeSyncEntryValues | undefined {
  return timeSyncEntryValuesSchema.safeParse(value).data;
}

function normalizeCopy(value: unknown): LocalSyncedCopy | undefined {
  const copy = asRecord(value);
  const agreed = normalizeValues(copy?.agreed);
  const heldBack = normalizeValues(copy?.heldBack);
  if (
    !copy ||
    !agreed ||
    !nonEmptyString(copy.remoteId) ||
    !nonEmptyString(copy.remoteUpdatedAt)
  ) {
    return undefined;
  }
  return {
    remoteId: copy.remoteId,
    agreed,
    remoteUpdatedAt: copy.remoteUpdatedAt,
    ...(finiteNumber(copy.changedAt) ? { changedAt: copy.changedAt } : {}),
    ...(heldBack ? { heldBack } : {}),
    ...(copy.droppedThere === true ? { droppedThere: true as const } : {}),
  };
}

function normalizeHold(value: unknown): LocalTimeSyncHold | undefined {
  const hold = asRecord(value);
  if (
    !hold ||
    !nonEmptyString(hold.remoteId) ||
    typeof hold.localDate !== "string" ||
    !isValidLocalDate(hold.localDate) ||
    !finiteNumber(hold.minutes) ||
    !nonEmptyString(hold.projectRemoteId) ||
    !nonEmptyString(hold.taskName) ||
    !HOLD_REASONS.includes(hold.reason as TimeSyncHoldReason)
  ) {
    return undefined;
  }
  return {
    remoteId: hold.remoteId,
    localDate: hold.localDate,
    minutes: hold.minutes,
    projectRemoteId: hold.projectRemoteId,
    taskName: hold.taskName,
    reason: hold.reason as TimeSyncHoldReason,
  };
}

function normalizeRefusal(value: unknown): LocalTimeSyncRefusal | undefined {
  const refusal = asRecord(value);
  const change =
    refusal?.change === "delete" ? "delete" : normalizeValues(refusal?.change);
  if (
    !refusal ||
    !change ||
    !nonEmptyString(refusal.message) ||
    !finiteNumber(refusal.at)
  ) {
    return undefined;
  }
  return { message: refusal.message, change, at: refusal.at };
}

/** The creates whose answer never came, as stored: a day each (#838). */
function normalizeUnconfirmed(
  value: unknown,
): Pick<LocalTimeSync, "unconfirmed"> {
  const unconfirmed = normalizeRecords(value, (day) =>
    typeof day === "string" && isValidLocalDate(day) ? day : undefined,
  );
  return Object.keys(unconfirmed).length > 0 ? { unconfirmed } : {};
}

/** The records of `value` that `normalize` keeps, by key. */
function normalizeRecords<T>(
  value: unknown,
  normalize: (candidate: unknown) => T | undefined,
): Record<string, T> {
  const records: Record<string, T> = {};
  for (const [key, candidate] of Object.entries(asRecord(value) ?? {})) {
    const record = normalize(candidate);
    if (nonEmptyString(key) && record) records[key] = record;
  }
  return records;
}

/**
 * Reads stored time syncs back. A record whose shape is wrong is dropped,
 * and the next round starts it again this week; a copy or refusal whose
 * shape is wrong is dropped alone, and its entry is sent again. A state
 * saved before time syncs reads as none.
 */
export function normalizeTimeSyncs(
  value: unknown,
): Record<string, LocalTimeSync> {
  return normalizeRecords(value, (candidate): LocalTimeSync | undefined => {
    const record = asRecord(candidate);
    if (
      !record ||
      !nonEmptyString(record.pluginId) ||
      typeof record.startWeek !== "string" ||
      !isValidLocalDate(record.startWeek) ||
      !finiteNumber(record.startedAt)
    ) {
      return undefined;
    }
    const lastRound = asRecord(record.lastRound);
    const error = asRecord(record.error);
    return {
      pluginId: record.pluginId,
      startWeek: getWeekOf(record.startWeek),
      startedAt: record.startedAt,
      copies: normalizeRecords(record.copies, normalizeCopy),
      refusals: normalizeRecords(record.refusals, normalizeRefusal),
      held: Array.isArray(record.held)
        ? record.held.flatMap((hold) => normalizeHold(hold) ?? [])
        : [],
      // A record stored before #696 puts nothing back.
      puttingBack: Array.isArray(record.puttingBack)
        ? [...new Set(record.puttingBack.filter(nonEmptyString))].sort()
        : [],
      ...normalizeUnconfirmed(record.unconfirmed),
      ...(lastRound &&
      finiteNumber(lastRound.at) &&
      finiteNumber(lastRound.synced) &&
      finiteNumber(lastRound.refused) &&
      finiteNumber(lastRound.failed)
        ? {
            lastRound: {
              at: lastRound.at,
              synced: lastRound.synced,
              // A round stored before #696 put nothing back.
              putBack: finiteNumber(lastRound.putBack) ? lastRound.putBack : 0,
              // A round stored before #694 received nothing.
              received: finiteNumber(lastRound.received)
                ? lastRound.received
                : 0,
              refused: lastRound.refused,
              failed: lastRound.failed,
              ...(nonEmptyString(lastRound.failedMessage)
                ? { failedMessage: lastRound.failedMessage }
                : {}),
            },
          }
        : {}),
      ...(error && finiteNumber(error.at) && nonEmptyString(error.message)
        ? { error: { at: error.at, message: error.message } }
        : {}),
    };
  });
}
