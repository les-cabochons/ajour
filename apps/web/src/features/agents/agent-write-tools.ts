import {
  writeToolInputSchemas,
  type AppControlToolResult,
  type AppControlWriteToolName,
  type WriteToolName,
  type WriteToolResult,
} from "@ajour/shared/agent-tools";
import type {
  DeckClientWriteToolName,
  DeckClientWriteToolResult,
} from "@ajour/shared/deck";
import {
  formatEntryCount,
  getBacklogItemActions,
  getProjectActions,
  getTaskActions,
  getTimeEntryActions,
  getTimeEntryActionState,
  getTimeEntrySelectionActions,
  type BacklogItemActionOptions,
  type ObjectAction,
} from "@/domain/actions/object-actions";
import {
  checkChangeVersionsOrRefuse,
  checkWeekStatusVersionOrRefuse,
  findWorkItemOrRefuse,
  readRunningTimer,
  toAgentEntry,
} from "@/domain/agents/agent-read-model";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import { getBacklogItemActionOptions } from "@/domain/backlog/backlog-item-action-options";
import {
  NO_PROPERTY_PLUGINS,
  type PropertyPlugins,
} from "@/domain/projects/plugin-properties";
import {
  formatShortLocalDate,
  getWeekDates,
  getWeekOf,
  isValidLocalDate,
} from "@/domain/time/local-date";
import { getDateLockReason, getLockedWeek } from "@/domain/time/locked-weeks";
import { isTimesheetEntryCommitted } from "@/domain/time/timesheet-commit";
import { findWorkItemTimer } from "@/domain/time/running-entry";
import {
  selectSortableDayEntryIds,
  type RelocateTimesheetEntryValues,
} from "@/domain/time/timesheet-entry";
import {
  getLocalProjectDisplayName,
  type LocalAppState,
  type LocalTimesheetEntry,
  type LocalWorkItem,
} from "@/domain/local-state";
import { localStore } from "@/lib/local-store";

/**
 * Timer and entry tools. Each one checks the object's action set from
 * domain/actions/object-actions.ts, so an agent can do exactly what the UI
 * allows and gets the UI's disabled reason when it can't. Each write runs
 * as one undoable action.
 */

const MINUTE = 60_000;

/** The running entry's reason in the menus, which list no Mark as not committed. */
const STOP_RUNNING_FIRST = "Stop the running entry first";

export interface AgentWriteOutcome {
  /**
   * The API checks it against the tool's output schema, once the runner
   * adds `undoToken`. Deck's writes (#1172) answer with their own.
   */
  output:
    | WriteToolResult<WriteToolName>
    | AppControlToolResult<AppControlWriteToolName>
    | DeckClientWriteToolResult<DeckClientWriteToolName>;
  undoToken: string | null;
  /** Past tense, shown in the Undo toast and the activity list. */
  action: string;
  objectId: string;
  objectTitle: string;
  /** For "Can't undo. The <subject> changed after that action." */
  undoSubject: string;
  /**
   * The chat the write started, such as a scheduled task's run (#1163),
   * which a timesheet chat's receipt opens.
   */
  chat?: string;
}

/** Throws the action's disabled reason, or a refusal when the set lacks it. */
export function assertAllowed<Id extends string>(
  actions: ObjectAction<Id>[],
  id: Id,
) {
  const action = actions.find((candidate) => candidate.id === id);
  if (!action) {
    throw new AgentToolRefusal(`Ajour does not offer ${id} for this object.`);
  }
  if (action.disabledReason) throw new AgentToolRefusal(action.disabledReason);
}

/** Finds a project by its id, active or archived. */
export function requireProject(state: LocalAppState, projectId: string) {
  const project = state.projects.find(
    (candidate) => candidate._id === projectId,
  );
  if (!project) {
    throw new AgentToolRefusal(
      `No project has the id ${projectId}. Call list_projects.`,
    );
  }
  return project;
}

/** Finds an active project and task an entry can go to. */
export function requireProjectTask(
  state: LocalAppState,
  projectId: string,
  taskId?: string,
) {
  const project = requireProject(state, projectId);
  if (taskId === undefined) {
    assertAllowed(getProjectActions(project), "edit");
    return {
      project,
      task: undefined,
      title: getLocalProjectDisplayName(project),
    };
  }
  const task = project.tasks.find((candidate) => candidate._id === taskId);
  if (!task) {
    throw new AgentToolRefusal(
      `Project ${getLocalProjectDisplayName(project)} has no task with the id ${taskId}. Call list_projects.`,
    );
  }
  assertAllowed(getTaskActions(project, task), "start-entry");
  return {
    project,
    task,
    title: `${getLocalProjectDisplayName(project)} · ${task.name}`,
  };
}

/**
 * The task after an edit: the one the agent passed, else the current one.
 * A different project drops the current task, which belongs to the old one.
 */
export function nextTaskId(
  current: { projectId?: string; taskId?: string },
  projectId: string | undefined,
  requestedTaskId: string | undefined,
) {
  if (requestedTaskId !== undefined) return requestedTaskId;
  return projectId === current.projectId ? current.taskId : undefined;
}

export function backlogActionOptions(
  state: LocalAppState,
  item: LocalWorkItem,
  now: number,
): BacklogItemActionOptions {
  return getBacklogItemActionOptions(item, {
    workItems: state.workItems,
    timers: state.timers,
    now,
  });
}

export function isEntryRunning(
  state: LocalAppState,
  entry: LocalTimesheetEntry,
) {
  return state.timers.some((timer) => timer.entryId === entry._id);
}

export function requireEntry(state: LocalAppState, entryId: string) {
  const entry = state.timesheetEntries.find(
    (candidate) => candidate._id === entryId,
  );
  if (!entry) {
    throw new AgentToolRefusal(
      `No entry has the id ${entryId}. Call list_time_entries.`,
    );
  }
  return entry;
}

function entryActions(state: LocalAppState, entry: LocalTimesheetEntry) {
  return getTimeEntryActions(
    getTimeEntryActionState({ isRunning: isEntryRunning(state, entry) }),
    { lockedReason: getDateLockReason(state, entry.localDate) },
  );
}

function entryTitle(state: LocalAppState, entry: LocalTimesheetEntry) {
  return projectTaskTitle(toAgentEntry(state, entry)) || entry.label;
}

/** "Acme · Build", as the Undo toast and the activity list name an entry. */
function projectTaskTitle(value: { projectName?: string; taskName?: string }) {
  return [value.projectName, value.taskName].filter(Boolean).join(" · ");
}

/** One change of edit_entry or edit_entries, as the agent passed it. */
interface EntryEdit {
  entryId: string;
  date?: string;
  projectId?: string;
  taskId?: string;
  note?: string;
  minutes?: number;
}

/** An entry edit, checked and ready to write. */
interface PlannedEntryEdit {
  entry: LocalTimesheetEntry;
  values: RelocateTimesheetEntryValues;
}

/**
 * Checks one entry edit before any write, so a refusal changes nothing: the
 * running entry, a submitted week on the entry's day or on its new day, and
 * an unknown project or task are refused. A field left out keeps its value.
 */
function planEntryEdit(
  state: LocalAppState,
  change: EntryEdit,
): PlannedEntryEdit {
  const entry = requireEntry(state, change.entryId);
  if (isEntryRunning(state, entry)) {
    throw new AgentToolRefusal("Use edit_running_entry for the running entry.");
  }
  const actions = entryActions(state, entry);
  assertAllowed(actions, "edit");
  // Edit opens an entry of a submitted week read-only: it can't be saved.
  const lockReason = getDateLockReason(state, entry.localDate);
  if (lockReason) throw new AgentToolRefusal(lockReason);
  const localDate = change.date ?? entry.localDate;
  if (localDate !== entry.localDate) {
    assertAllowed(actions, "move-to");
    const targetLockReason = getDateLockReason(state, localDate);
    if (targetLockReason) throw new AgentToolRefusal(targetLockReason);
  }
  const projectId = change.projectId ?? entry.projectId;
  const taskId = nextTaskId(entry, projectId, change.taskId);
  if (projectId) requireProjectTask(state, projectId, taskId);
  return {
    entry,
    values: {
      localDate,
      projectId,
      taskId,
      note: change.note ?? entry.note,
      durationMs:
        change.minutes !== undefined
          ? change.minutes * MINUTE
          : entry.durationMs,
    },
  };
}

/**
 * Writes a planned entry edit as the side panel saves it: a new day moves
 * the entry there with its other changes, else the entry is updated.
 */
function writeEntryEdit({ entry, values }: PlannedEntryEdit) {
  if (values.localDate === entry.localDate) {
    const { localDate: _sameDay, ...fields } = values;
    localStore.updateTimesheetEntry(entry._id, fields);
  } else {
    localStore.moveTimesheetEntry(entry._id, values);
  }
}

/** The running entry after a write that leaves one running. */
function requireRunningTimer() {
  const running = readRunningTimer(localStore.snapshot(), Date.now());
  if (!running) throw new Error("No entry runs after the write.");
  return running;
}

/** The entry `after` has and `before` lacks, for tools that create one. */
function addedEntry(before: LocalAppState, after: LocalAppState) {
  const known = new Set(before.timesheetEntries.map((entry) => entry._id));
  return after.timesheetEntries.find((entry) => !known.has(entry._id));
}

/**
 * The entry that saving `before`'s running entry wrote: the saved entry it
 * continued, else the new one. Undefined when nothing was running.
 */
function savedEntry(before: LocalAppState, after: LocalAppState) {
  const timer = before.timers[0];
  if (!timer) return undefined;
  const entry = timer.entryId
    ? after.timesheetEntries.find(
        (candidate) => candidate._id === timer.entryId,
      )
    : addedEntry(before, after);
  return entry && toAgentEntry(after, entry);
}

/** `{ saved }` when a Switch saved an entry, else nothing. */
function switchedFrom(before: LocalAppState, after: LocalAppState) {
  const saved = savedEntry(before, after);
  return saved ? { saved } : {};
}

export const ENTRY_WRITE_TOOLS = [
  "start_timer",
  "stop_timer",
  "edit_running_entry",
  "create_entry",
  "create_entries",
  "edit_entry",
  "edit_entries",
  "move_entry",
  "duplicate_entry",
  "relocate_entries",
  "reorder_entries",
  "mark_entries_committed",
  "mark_entries_not_committed",
  "submit_week",
  "reopen_week",
  "delete_entries",
  "discard_timer",
  "continue_entry",
] as const satisfies readonly WriteToolName[];
export type EntryWriteTool = (typeof ENTRY_WRITE_TOOLS)[number];

/** What a write tool needs beyond the store. The runner loads it first. */
export interface EntryWriteContext {
  /**
   * Active plugins that add project or task properties. The versions that
   * mark_entries_committed and submit_week check read them.
   */
  propertyPlugins: PropertyPlugins;
}

export function runEntryWriteTool(
  tool: EntryWriteTool,
  rawInput: unknown,
  context: EntryWriteContext = { propertyPlugins: NO_PROPERTY_PLUGINS },
): AgentWriteOutcome {
  const state = localStore.snapshot();
  const now = Date.now();

  switch (tool) {
    case "start_timer": {
      const input = writeToolInputSchemas.start_timer.parse(rawInput);
      let draft: Parameters<typeof localStore.startTimer>[0];
      let title: string;
      if (input.workItemId) {
        const item = state.workItems.find(
          (candidate) => candidate._id === input.workItemId,
        );
        if (!item) {
          throw new AgentToolRefusal(
            `No backlog item has the id ${input.workItemId}. Call list_work_items.`,
          );
        }
        // Stop takes Start entry's slot on the running item.
        if (findWorkItemTimer(state.timers, item._id)) {
          throw new AgentToolRefusal("Already running");
        }
        assertAllowed(
          getBacklogItemActions(item, backlogActionOptions(state, item, now)),
          "start-entry",
        );
        const projectId = input.projectId ?? item.projectId;
        const taskId = input.projectId
          ? input.taskId
          : (input.taskId ?? item.taskId);
        if (projectId) requireProjectTask(state, projectId, taskId);
        draft = { workItemId: item._id, projectId, taskId, note: input.note };
        title = item.title;
      } else if (input.projectId) {
        const target = requireProjectTask(state, input.projectId, input.taskId);
        draft = {
          projectId: input.projectId,
          taskId: input.taskId,
          note: input.note,
        };
        title = target.title;
      } else if (input.taskId) {
        throw new AgentToolRefusal("Pass the task's projectId too.");
      } else {
        // An empty entry, as S starts one in the window.
        draft = { note: input.note };
        title = "Untitled entry";
      }
      if (input.countedMinutes !== undefined) {
        draft = {
          ...draft,
          accumulatedDurationMs: input.countedMinutes * MINUTE,
        };
      }
      const { undoToken } = localStore.runWithUndo(() =>
        localStore.startTimer(draft),
      );
      const running = requireRunningTimer();
      return {
        output: { running, ...switchedFrom(state, localStore.snapshot()) },
        undoToken,
        action: "Started an entry",
        objectId: running.timerId,
        objectTitle: title,
        undoSubject: "entry",
      };
    }

    case "stop_timer": {
      writeToolInputSchemas.stop_timer.parse(rawInput);
      const timer = state.timers[0];
      if (!timer) throw new AgentToolRefusal("No entry is running.");
      const running = readRunningTimer(state, now)!;
      const { undoToken } = localStore.runWithUndo(() =>
        localStore.saveTimer(timer._id),
      );
      const entry = savedEntry(state, localStore.snapshot());
      return {
        output: {
          stopped: true,
          countedMinutes: running.countedMinutes,
          ...(entry ? { entry } : {}),
        },
        undoToken,
        action: "Stopped the entry",
        objectId: timer._id,
        objectTitle: projectTaskTitle(running) || "Running entry",
        undoSubject: "entry",
      };
    }

    case "edit_running_entry": {
      const input = writeToolInputSchemas.edit_running_entry.parse(rawInput);
      const timer = state.timers[0];
      if (!timer) throw new AgentToolRefusal("No entry is running.");
      const projectId = input.projectId ?? timer.projectId;
      const taskId = nextTaskId(timer, projectId, input.taskId);
      if (projectId) requireProjectTask(state, projectId, taskId);
      const { undoToken } = localStore.runWithUndo(() =>
        localStore.editRunningEntry(timer._id, {
          projectId,
          taskId,
          note: input.note ?? timer.note,
          ...(input.countedMinutes !== undefined
            ? { countedDurationMs: input.countedMinutes * MINUTE }
            : {}),
        }),
      );
      const running = requireRunningTimer();
      return {
        output: { running },
        undoToken,
        action: "Edited the running entry",
        objectId: timer._id,
        objectTitle: projectTaskTitle(running) || "Running entry",
        undoSubject: "entry",
      };
    }

    case "create_entry": {
      const input = writeToolInputSchemas.create_entry.parse(rawInput);
      const target = requireProjectTask(state, input.projectId, input.taskId);
      if (input.workItemId) {
        const item = findWorkItemOrRefuse(state, input.workItemId);
        assertAllowed(
          getBacklogItemActions(item, backlogActionOptions(state, item, now)),
          "new-entry",
        );
      }
      const { undoToken } = localStore.runWithUndo(() =>
        localStore.saveManualTimeEntry({
          localDate: input.date,
          projectId: input.projectId,
          taskId: input.taskId,
          workItemId: input.workItemId,
          note: input.note,
          durationMs: input.minutes * MINUTE,
        }),
      );
      const after = localStore.snapshot();
      const entry = addedEntry(state, after);
      if (!entry) throw new AgentToolRefusal("Ajour did not add the entry.");
      return {
        output: toAgentEntry(after, entry),
        undoToken,
        action: "Added an entry",
        objectId: entry._id,
        objectTitle: target.title,
        undoSubject: "entry",
      };
    }

    case "edit_entry": {
      const input = writeToolInputSchemas.edit_entry.parse(rawInput);
      const planned = planEntryEdit(state, input);
      const { entry } = planned;
      const { undoToken } = localStore.runWithUndo(() =>
        writeEntryEdit(planned),
      );
      const after = localStore.snapshot();
      const updated = requireEntry(after, entry._id);
      return {
        output: toAgentEntry(after, updated),
        undoToken,
        action: "Edited an entry",
        objectId: entry._id,
        objectTitle: entryTitle(after, updated),
        undoSubject: "entry",
      };
    }

    case "create_entries": {
      const input = writeToolInputSchemas.create_entries.parse(rawInput);
      // Every entry is checked before any write, as create_entry checks
      // one, so a refusal names its entry and adds nothing.
      input.entries.forEach((wanted, index) => {
        try {
          if (!isValidLocalDate(wanted.date)) {
            throw new AgentToolRefusal(`${wanted.date} is not a date.`);
          }
          const lockReason = getDateLockReason(state, wanted.date);
          if (lockReason) throw new AgentToolRefusal(lockReason);
          requireProjectTask(state, wanted.projectId, wanted.taskId);
          if (wanted.workItemId) {
            const item = findWorkItemOrRefuse(state, wanted.workItemId);
            assertAllowed(
              getBacklogItemActions(
                item,
                backlogActionOptions(state, item, now),
              ),
              "new-entry",
            );
          }
        } catch (error) {
          if (!(error instanceof AgentToolRefusal)) throw error;
          throw new AgentToolRefusal(
            `Ajour added nothing: entry ${index + 1} (${wanted.date}) can't be added. ${error.message}`,
          );
        }
      });
      // Each save adds one entry: its id, in the order asked.
      const addedIds: string[] = [];
      const { undoToken } = localStore.runWithUndo(() => {
        for (const wanted of input.entries) {
          const before = localStore.snapshot();
          localStore.saveManualTimeEntry({
            localDate: wanted.date,
            projectId: wanted.projectId,
            taskId: wanted.taskId,
            workItemId: wanted.workItemId,
            note: wanted.note,
            durationMs: wanted.minutes * MINUTE,
          });
          const entry = addedEntry(before, localStore.snapshot());
          if (!entry) throw new Error("Ajour did not add an entry.");
          addedIds.push(entry._id);
        }
      });
      const after = localStore.snapshot();
      const entries = addedIds.map((entryId) =>
        toAgentEntry(after, requireEntry(after, entryId)),
      );
      const count = formatEntryCount(entries.length);
      return {
        output: { entries },
        undoToken,
        action: `Added ${count}`,
        objectId: entries[0]!.entryId,
        objectTitle: count,
        undoSubject: "entry",
      };
    }

    case "edit_entries": {
      const input = writeToolInputSchemas.edit_entries.parse(rawInput);
      // Every change is checked before any write, as edit_entry checks
      // one, so a refusal names its entry and changes nothing.
      const planned = input.changes.map((change) => {
        try {
          return planEntryEdit(state, change);
        } catch (error) {
          if (!(error instanceof AgentToolRefusal)) throw error;
          throw new AgentToolRefusal(
            `Ajour changed nothing: entry ${change.entryId} can't change. ${error.message}`,
          );
        }
      });
      const entryIds = planned.map(({ entry }) => entry._id);
      if (new Set(entryIds).size !== entryIds.length) {
        throw new AgentToolRefusal(
          "Ajour changed nothing: list each entry once.",
        );
      }
      const { undoToken } = localStore.runWithUndo(() => {
        for (const edit of planned) writeEntryEdit(edit);
      });
      const after = localStore.snapshot();
      const entries = entryIds.map((entryId) =>
        toAgentEntry(after, requireEntry(after, entryId)),
      );
      const count = formatEntryCount(entries.length);
      return {
        output: { entries },
        undoToken,
        action: `Edited ${count}`,
        objectId: entryIds[0]!,
        objectTitle:
          entries.length === 1
            ? entryTitle(after, requireEntry(after, entryIds[0]!))
            : count,
        undoSubject: "entry",
      };
    }

    case "move_entry":
    case "duplicate_entry": {
      const input =
        tool === "move_entry"
          ? writeToolInputSchemas.move_entry.parse(rawInput)
          : writeToolInputSchemas.duplicate_entry.parse(rawInput);
      const action =
        tool === "move_entry"
          ? "move-to"
          : input.date
            ? "duplicate-to"
            : "duplicate";
      // A new running entry has only its timer's id: it refuses as the
      // running entry does in the window.
      if (state.timers.some((timer) => timer._id === input.entryId)) {
        assertAllowed(
          getTimeEntryActions(getTimeEntryActionState({ isRunning: true })),
          action,
        );
      }
      const entry = requireEntry(state, input.entryId);
      assertAllowed(entryActions(state, entry), action);
      const values = {
        localDate: input.date ?? entry.localDate,
        projectId: entry.projectId,
        taskId: entry.taskId,
        note: entry.note,
        durationMs: entry.durationMs,
      };
      const { undoToken } = localStore.runWithUndo(() =>
        tool === "move_entry"
          ? localStore.moveTimesheetEntry(entry._id, values)
          : localStore.duplicateTimesheetEntry(entry._id, values),
      );
      const after = localStore.snapshot();
      const result =
        tool === "move_entry"
          ? after.timesheetEntries.find(
              (candidate) => candidate._id === entry._id,
            )
          : addedEntry(state, after);
      if (!result) throw new Error("The entry is missing after the write.");
      return {
        output: toAgentEntry(after, result),
        undoToken,
        action:
          tool === "move_entry" ? "Moved an entry" : "Duplicated an entry",
        objectId: result._id,
        objectTitle: entryTitle(state, entry),
        undoSubject: "entry",
      };
    }

    case "relocate_entries": {
      const input = writeToolInputSchemas.relocate_entries.parse(rawInput);
      const { entryIds, date } = input;
      // Every entry is checked before any write, so a refusal changes
      // nothing. A copy may leave a submitted week, as Duplicate to… does.
      const action = input.mode === "move" ? "move-to" : "duplicate-to";
      for (const entryId of entryIds) {
        // A new running entry has only its timer's id.
        if (state.timers.some((timer) => timer._id === entryId)) {
          throw new AgentToolRefusal(STOP_RUNNING_FIRST);
        }
        assertAllowed(
          entryActions(state, requireEntry(state, entryId)),
          action,
        );
      }
      if (new Set(entryIds).size !== entryIds.length) {
        throw new AgentToolRefusal(
          "Ajour changed nothing: list each entry once.",
        );
      }
      // Paste is disabled where it would land in a submitted week.
      const lockReason = getDateLockReason(state, date);
      if (lockReason) throw new AgentToolRefusal(lockReason);
      if (input.beforeEntryId) {
        const before = requireEntry(state, input.beforeEntryId);
        if (before.localDate !== date) {
          throw new AgentToolRefusal(
            `The entry ${before._id} is on ${before.localDate}, not on ${date}. Pass an entry of ${date} as beforeEntryId.`,
          );
        }
        if (input.mode === "move" && entryIds.includes(before._id)) {
          throw new AgentToolRefusal(
            "beforeEntryId can't be one of the entries you move.",
          );
        }
      }
      // The store action of Move N entries to…, Duplicate N entries to…,
      // cut and paste, which land them at the end of the day. A drop line
      // in front of an entry then orders the day, in the same Undo.
      const { result: landedIds, undoToken } = localStore.runWithUndo(() => {
        const landed = localStore.relocateTimesheetEntries(
          entryIds.map((entryId) => ({ entryId, localDate: date })),
          input.mode === "move" ? "cut" : "copy",
        ).entryIds;
        if (input.beforeEntryId) {
          const block = new Set(landed);
          const staying = selectSortableDayEntryIds(
            localStore.snapshot().timesheetEntries,
            date,
          ).filter((entryId) => !block.has(entryId));
          const at = staying.indexOf(input.beforeEntryId);
          localStore.reorderTimesheetEntries(date, [
            ...staying.slice(0, at),
            ...landed,
            ...staying.slice(at),
          ]);
        }
        return landed;
      });
      const after = localStore.snapshot();
      const entries = landedIds.map((entryId) =>
        toAgentEntry(after, requireEntry(after, entryId)),
      );
      const count = formatEntryCount(entries.length);
      const day = formatShortLocalDate(date, new Date(now).getFullYear());
      return {
        output: { entries },
        undoToken,
        action: `${input.mode === "move" ? "Moved" : "Duplicated"} ${count} to ${day}`,
        objectId: landedIds[0]!,
        objectTitle:
          entries.length === 1
            ? entryTitle(after, requireEntry(after, landedIds[0]!))
            : count,
        undoSubject: "entry",
      };
    }

    case "reorder_entries": {
      const input = writeToolInputSchemas.reorder_entries.parse(rawInput);
      const { date, entryIds } = input;
      for (const entryId of entryIds) {
        const entry = requireEntry(state, entryId);
        if (entry.localDate !== date) {
          throw new AgentToolRefusal(
            `The entry ${entryId} is on ${entry.localDate}, not on ${date}.`,
          );
        }
      }
      if (new Set(entryIds).size !== entryIds.length) {
        throw new AgentToolRefusal(
          "Ajour changed nothing: list each entry once.",
        );
      }
      // The store orders only the entries it gets, within their own slots of
      // the day. A list without every entry could leave the day in an order
      // the agent didn't mean, so it takes the whole day.
      const missing = selectSortableDayEntryIds(
        state.timesheetEntries,
        date,
      ).filter((entryId) => !entryIds.includes(entryId));
      if (missing.length > 0) {
        throw new AgentToolRefusal(
          `Ajour changed nothing: list every entry of ${date} once, in the new order. Missing: ${missing.join(", ")}.`,
        );
      }
      const lockReason = getDateLockReason(state, date);
      if (lockReason) throw new AgentToolRefusal(lockReason);
      // A drag and Move up or down have no Undo in the window; an agent's
      // write always has one (ADR 0042).
      const { undoToken } = localStore.runWithUndo(() =>
        localStore.reorderTimesheetEntries(date, entryIds),
      );
      return {
        output: { date, entryIds },
        undoToken,
        action: `Reordered the entries of ${formatShortLocalDate(date, new Date(now).getFullYear())}`,
        objectId: entryIds[0]!,
        objectTitle: formatEntryCount(entryIds.length),
        undoSubject: "entry",
      };
    }

    case "mark_entries_committed": {
      const input =
        writeToolInputSchemas.mark_entries_committed.parse(rawInput);
      // A change on a submitted week is refused first, before its version.
      // A deleted entry counts on its committed day.
      const tombstones = new Map(
        state.timesheetTombstones.map((tombstone) => [
          tombstone.entryId,
          tombstone,
        ]),
      );
      for (const change of input.changes) {
        const day =
          tombstones.get(change.entryId)?.commit.localDate ??
          state.timesheetEntries.find(
            (candidate) => candidate._id === change.entryId,
          )?.localDate;
        const lockReason = day ? getDateLockReason(state, day) : undefined;
        if (lockReason) throw new AgentToolRefusal(lockReason);
      }
      // Refuses before any write when a change differs from its version.
      // Every listed pair is checked, so an entry listed twice with an old
      // and a current version is refused too.
      checkChangeVersionsOrRefuse(
        state,
        input.changes,
        context.propertyPlugins,
      );
      const entryIds = [
        ...new Set(input.changes.map((change) => change.entryId)),
      ];
      const count = entryIds.length;
      const undoToken = localStore.markTimesheetEntriesCommitted(entryIds);
      const noun = count === 1 ? "change" : "changes";
      return {
        output: { committed: count },
        undoToken,
        action: `Marked ${count} ${noun} as committed`,
        objectId: entryIds[0]!,
        objectTitle: `${count} ${noun}`,
        undoSubject: "entry",
      };
    }
    case "mark_entries_not_committed": {
      const input =
        writeToolInputSchemas.mark_entries_not_committed.parse(rawInput);
      const entryIds = [...new Set(input.entryIds)];
      // Every id is checked before any write, so a refusal marks nothing.
      for (const entryId of entryIds) {
        const entry = requireEntry(state, entryId);
        const actions = getTimeEntryActions(
          getTimeEntryActionState({
            isRunning: isEntryRunning(state, entry),
            isCommitted: isTimesheetEntryCommitted(entry),
          }),
          { lockedReason: getDateLockReason(state, entry.localDate) },
        );
        // The menu lists it only on a committed entry, never the running one.
        if (!actions.some((action) => action.id === "mark-not-committed")) {
          throw new AgentToolRefusal(
            isEntryRunning(state, entry)
              ? STOP_RUNNING_FIRST
              : `The entry ${entryId} isn't committed, so there is nothing to mark. Only an entry the external timesheet holds as it is can be marked as not committed.`,
          );
        }
        assertAllowed(actions, "mark-not-committed");
      }
      const undoToken = localStore.markTimesheetEntriesNotCommitted(entryIds);
      const marked = entryIds.length;
      const entries = formatEntryCount(marked);
      return {
        output: { marked },
        undoToken,
        action: `Marked ${entries} as not committed`,
        objectId: entryIds[0]!,
        objectTitle:
          marked === 1
            ? entryTitle(state, requireEntry(state, entryIds[0]!))
            : entries,
        undoSubject: "entry",
      };
    }

    case "delete_entries": {
      const input = writeToolInputSchemas.delete_entries.parse(rawInput);
      const entryIds = [...new Set(input.entryIds)];
      // Every id is checked before any write, so a refusal deletes nothing.
      for (const entryId of entryIds) {
        const isTimer = state.timers.some((timer) => timer._id === entryId);
        const entry = isTimer ? undefined : requireEntry(state, entryId);
        const isRunning = isTimer || (entry && isEntryRunning(state, entry));
        assertAllowed(
          getTimeEntrySelectionActions({
            saved: isRunning ? 0 : 1,
            committed: 0,
            lockedReason: entry
              ? getDateLockReason(state, entry.localDate)
              : undefined,
          }),
          "delete",
        );
      }
      const undoToken = localStore.deleteTimesheetEntries(entryIds);
      const deleted = entryIds.length;
      const entries = formatEntryCount(deleted);
      return {
        output: { deleted },
        undoToken,
        action: `Deleted ${entries}`,
        objectId: entryIds[0]!,
        objectTitle:
          deleted === 1
            ? entryTitle(state, requireEntry(state, entryIds[0]!))
            : entries,
        undoSubject: "entry",
      };
    }

    case "discard_timer": {
      writeToolInputSchemas.discard_timer.parse(rawInput);
      const timer = state.timers[0];
      if (!timer) throw new AgentToolRefusal("Nothing is running");
      assertAllowed(
        getTimeEntryActions(getTimeEntryActionState({ isRunning: true })),
        "discard",
      );
      const running = readRunningTimer(state, now)!;
      const undoToken = localStore.cancelTimer(timer._id);
      // A continued entry keeps its saved time: only the rest is dropped.
      const kept = localStore
        .snapshot()
        .timesheetEntries.find((entry) => entry._id === timer.entryId);
      const keptMinutes = kept ? Math.floor(kept.durationMs / MINUTE) : 0;
      return {
        output: {
          discardedMinutes: Math.max(0, running.countedMinutes - keptMinutes),
        },
        undoToken,
        action: "Discarded the running entry",
        objectId: timer._id,
        objectTitle: projectTaskTitle(running) || "Running entry",
        undoSubject: "entry",
      };
    }

    case "continue_entry": {
      const input = writeToolInputSchemas.continue_entry.parse(rawInput);
      // Stop takes Continue's slot on the running entry, by its entry or
      // its timer.
      if (
        state.timers.some(
          (timer) =>
            timer._id === input.entryId || timer.entryId === input.entryId,
        )
      ) {
        throw new AgentToolRefusal("Already running");
      }
      const entry = requireEntry(state, input.entryId);
      assertAllowed(entryActions(state, entry), "continue");
      const { undoToken } = localStore.runWithUndo(() =>
        localStore.continueTimesheetEntry(entry._id),
      );
      const running = requireRunningTimer();
      return {
        output: { running, ...switchedFrom(state, localStore.snapshot()) },
        undoToken,
        action: "Continued an entry",
        objectId: running.timerId,
        objectTitle: entryTitle(state, entry),
        undoSubject: "entry",
      };
    }

    case "submit_week": {
      const input = writeToolInputSchemas.submit_week.parse(rawInput);
      checkWeekStatusVersionOrRefuse(state, {
        weekDates: getWeekDates(input.weekOf),
        version: input.version,
        propertyPlugins: context.propertyPlugins,
      });
      const { undoToken, result } = localStore.submitWeek(input.weekOf);
      if (!result.ok) throw new AgentToolRefusal(result.message);
      return {
        output: { weekOf: result.weekOf, locked: true },
        undoToken,
        action: "Submitted the week",
        objectId: result.weekOf,
        objectTitle: `Week of ${result.weekOf}`,
        undoSubject: "week",
      };
    }

    case "reopen_week": {
      const input = writeToolInputSchemas.reopen_week.parse(rawInput);
      const weekOf = getWeekOf(input.weekOf);
      if (!getLockedWeek(state, weekOf)) {
        throw new AgentToolRefusal(
          `The week of ${weekOf} isn't submitted, so there is nothing to reopen.`,
        );
      }
      const undoToken = localStore.reopenWeek(weekOf);
      return {
        output: { weekOf, locked: false },
        undoToken,
        action: "Reopened the week",
        objectId: weekOf,
        objectTitle: `Week of ${weekOf}`,
        undoSubject: "week",
      };
    }
  }
}
