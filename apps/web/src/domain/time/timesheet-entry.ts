import type {
  LocalAppState,
  LocalProject,
  LocalTimer,
  LocalTimesheetEntry,
} from "@/domain/local-state";
import {
  getChangedCommitFields,
  getTimesheetEntryChange,
  isTimesheetEntryCommitted,
  normalizeTimesheetEntryCommit,
  toCommittedCopy,
} from "@/domain/time/timesheet-commit";
import {
  getExactDuration,
  roundEntryTime,
  withEntryTime,
  type EntryDurationFields,
  type TimeRoundingState,
} from "@/domain/time/time-rounding";
import { applyLoggedTimeToWorkItems } from "@/domain/backlog/work-item-estimates";
import { findCommitTarget } from "@/domain/projects/commit-target";

export interface TimesheetEntryFactories {
  createId: (prefix: string) => string;
  now: () => number;
}

export interface CreateTimesheetEntryValues {
  localDate: string;
  workItemId?: string;
  projectId?: string;
  taskId?: string;
  note?: string;
  durationMs: number;
  sourceBlockIds: string[];
  entryId?: string;
  /**
   * The time sync key the entry keeps, such as the running entry's it was
   * saved from. Stored only when it is not the entry's id.
   */
  syncKey?: string;
}

export interface UpdateTimesheetEntryValues {
  projectId?: string;
  taskId?: string;
  note?: string;
  durationMs: number;
}

export interface RelocateTimesheetEntryValues extends UpdateTimesheetEntryValues {
  localDate: string;
}

/**
 * The part of the state the entry transitions below read and write, so a
 * domain module that holds only these, such as the time sync, can call them.
 */
export type TimesheetEntryState = Pick<
  LocalAppState,
  | "projects"
  | "timesheetEntries"
  | "timesheetTombstones"
  | "timers"
  | "workItems"
> &
  TimeRoundingState;

/**
 * The time sync key of a saved or running entry: the one rule. The other
 * system keeps it as its client reference, so it lives in the entry itself
 * and outlives Time entries going off and on. It is the stored key, else
 * the id. A running entry and the entry it saves as share one: Stop hands
 * the running entry's key to a new entry, and a Continue on today's entry
 * keeps that entry's key (domain/time/timer-transitions.ts). The time sync
 * rules read it (domain/projects/time-sync.ts).
 */
export function entrySyncKey(
  entry: Pick<LocalTimesheetEntry | LocalTimer, "_id" | "syncKey">,
) {
  return entry.syncKey ?? entry._id;
}

/**
 * The duration fields for a time written to an entry of `projectId`. The
 * time of `from`, unchanged, keeps its exact time, re-rounded by the new
 * project's rule after a move; any other is typed, or came from outside
 * Ajour's timer, and rounds while Round typed hours too is on.
 */
export function writtenEntryTime(
  state: TimeRoundingState,
  durationMs: number,
  projectId: string | undefined,
  from?: Pick<
    LocalTimesheetEntry,
    "durationMs" | "exactDurationMs" | "durationTyped" | "projectId"
  >,
): EntryDurationFields {
  if (from && durationMs === from.durationMs) {
    if (from.projectId !== projectId) {
      return roundEntryTime(state, getExactDuration(from), {
        typed: from.durationTyped === true,
        projectId,
      });
    }
    return {
      durationMs,
      ...(from.exactDurationMs !== undefined
        ? { exactDurationMs: from.exactDurationMs }
        : {}),
      ...(from.durationTyped ? { durationTyped: true as const } : {}),
    };
  }
  return roundEntryTime(state, durationMs, { typed: true, projectId });
}

function hasOwn<T extends object>(value: T, key: PropertyKey) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function resolveTaskLabel(
  projects: LocalProject[],
  projectId?: string,
  taskId?: string,
) {
  const project = projects.find((item) => item._id === projectId);
  const task = project?.tasks.find((item) => item._id === taskId);

  return task?.name ?? "";
}

/** A stored entry, which may still carry the submission fields Ajour used before committed copies. */
export type PersistedTimesheetEntry = Omit<LocalTimesheetEntry, "commit"> & {
  commit?: unknown;
  submittedAt?: unknown;
  submittedFingerprint?: unknown;
  previousSubmittedAt?: unknown;
};

/**
 * Reads a stored entry. An entry stored as submitted gets a committed copy of
 * its current values: an edit used to clear `submittedAt`, so they are the
 * submitted values. One submitted only before an edit (`previousSubmittedAt`)
 * gets none and shows as added; its external entry has an old ID that Reset
 * sync matches later.
 */
export function normalizeTimesheetEntry(
  stored: PersistedTimesheetEntry,
): LocalTimesheetEntry {
  const {
    commit: storedCommit,
    submittedAt,
    submittedFingerprint: _submittedFingerprint,
    previousSubmittedAt: _previousSubmittedAt,
    syncKey,
    timeSyncRemoteId,
    exactDurationMs,
    durationTyped,
    ...entry
  } = stored;
  const normalized: LocalTimesheetEntry = {
    ...entry,
    sourceBlockIds: Array.isArray(entry.sourceBlockIds)
      ? entry.sourceBlockIds
      : [],
    // A broken key would fail every time sync round, so it reads as none.
    ...(typeof syncKey === "string" && syncKey ? { syncKey } : {}),
    ...(typeof timeSyncRemoteId === "string" && timeSyncRemoteId.trim()
      ? { timeSyncRemoteId }
      : {}),
    // A broken exact time reads as none: the rounded time is then exact.
    // A negative entry, a correction, keeps a negative exact time.
    ...(typeof exactDurationMs === "number" && Number.isFinite(exactDurationMs)
      ? { exactDurationMs }
      : {}),
    ...(durationTyped === true ? { durationTyped } : {}),
  };
  const commit =
    normalizeTimesheetEntryCommit(storedCommit) ??
    (typeof submittedAt === "number" && Number.isFinite(submittedAt)
      ? toCommittedCopy(normalized, submittedAt)
      : undefined);

  return commit ? { ...normalized, commit } : normalized;
}

export function createTimesheetEntry(
  projects: LocalProject[],
  values: CreateTimesheetEntryValues,
  factories: TimesheetEntryFactories,
): LocalTimesheetEntry {
  const _id = values.entryId ?? factories.createId("timesheet");
  return {
    _id,
    localDate: values.localDate,
    workItemId: values.workItemId,
    projectId: values.projectId,
    taskId: values.taskId,
    label: resolveTaskLabel(projects, values.projectId, values.taskId),
    note: values.note,
    durationMs: values.durationMs,
    sourceBlockIds: values.sourceBlockIds,
    committedAt: factories.now(),
    ...(values.syncKey && values.syncKey !== _id
      ? { syncKey: values.syncKey }
      : {}),
  };
}

export function saveManualTimesheetEntry<State extends TimesheetEntryState>(
  state: State,
  values: Omit<CreateTimesheetEntryValues, "sourceBlockIds" | "entryId">,
  factories: TimesheetEntryFactories,
): State {
  const entry = withEntryTime(
    createTimesheetEntry(
      state.projects,
      { ...values, sourceBlockIds: [] },
      factories,
    ),
    writtenEntryTime(state, values.durationMs, values.projectId),
  );
  return {
    ...state,
    timesheetEntries: [...state.timesheetEntries, entry],
    workItems: applyLoggedTimeToWorkItems(state.workItems, {
      workItemId: values.workItemId,
      projectId: values.projectId,
      taskId: values.taskId,
      durationMsDelta: entry.durationMs,
    }),
  };
}

export function updateTimesheetEntry<State extends TimesheetEntryState>(
  state: State,
  entryId: string,
  values: UpdateTimesheetEntryValues,
  factories: TimesheetEntryFactories,
): State {
  const entry = state.timesheetEntries.find((item) => item._id === entryId);
  if (!entry) {
    return state;
  }

  const nextEntry = createTimesheetEntry(
    state.projects,
    {
      localDate: entry.localDate,
      workItemId: entry.workItemId,
      projectId: hasOwn(values, "projectId")
        ? values.projectId
        : entry.projectId,
      taskId: hasOwn(values, "taskId") ? values.taskId : entry.taskId,
      note: hasOwn(values, "note") ? values.note : entry.note,
      durationMs: values.durationMs,
      sourceBlockIds: entry.sourceBlockIds,
      entryId: entry._id,
      syncKey: entry.syncKey,
    },
    factories,
  );
  nextEntry.committedAt = entry.committedAt;
  nextEntry.usedAt = factories.now();
  const timedEntry = withEntryTime(
    nextEntry,
    writtenEntryTime(state, values.durationMs, nextEntry.projectId, entry),
  );
  const persistedEntry = keepTimesheetEntryCommit(
    entry,
    timedEntry.taskId
      ? timedEntry
      : {
          ...timedEntry,
          label: entry.taskId ? "" : entry.label,
        },
  );
  const revertedWorkItems = applyLoggedTimeToWorkItems(state.workItems, {
    workItemId: entry.workItemId,
    projectId: entry.projectId,
    taskId: entry.taskId,
    durationMsDelta: -entry.durationMs,
  });
  const timers = state.timers.map((timer) =>
    timer.entryId === entryId
      ? {
          ...timer,
          projectId: persistedEntry.projectId,
          taskId: persistedEntry.taskId,
          note: persistedEntry.note,
          // The running entry counts on from the exact time, so rounding
          // never adds up twice.
          accumulatedDurationMs: getExactDuration(persistedEntry),
          startedAt: factories.now(),
        }
      : timer,
  );

  return {
    ...state,
    timesheetEntries: state.timesheetEntries.map((item) =>
      item._id === entryId ? persistedEntry : item,
    ),
    timers,
    workItems: applyLoggedTimeToWorkItems(revertedWorkItems, {
      workItemId: entry.workItemId,
      projectId: persistedEntry.projectId,
      taskId: persistedEntry.taskId,
      durationMsDelta: persistedEntry.durationMs,
    }),
  };
}

export function deleteTimesheetEntry<State extends TimesheetEntryState>(
  state: State,
  entryId: string,
): State {
  const entry = state.timesheetEntries.find((item) => item._id === entryId);
  if (!entry || state.timers.some((timer) => timer.entryId === entryId)) {
    return state;
  }

  return {
    ...state,
    timesheetEntries: state.timesheetEntries.filter(
      (item) => item._id !== entryId,
    ),
    // A committed entry leaves a tombstone, so its deletion can be committed.
    timesheetTombstones: entry.commit
      ? [
          ...state.timesheetTombstones,
          { entryId: entry._id, commit: entry.commit },
        ]
      : state.timesheetTombstones,
    workItems: applyLoggedTimeToWorkItems(state.workItems, {
      workItemId: entry.workItemId,
      projectId: entry.projectId,
      taskId: entry.taskId,
      durationMsDelta: -entry.durationMs,
    }),
  };
}

/**
 * Deletes several entries in one change, such as a Week Grid row. An entry linked
 * to a running timer stays, as in `deleteTimesheetEntry`.
 */
export function deleteTimesheetEntries(
  state: LocalAppState,
  entryIds: readonly string[],
): LocalAppState {
  return entryIds.reduce(deleteTimesheetEntry, state);
}

export function duplicateTimesheetEntry(
  state: LocalAppState,
  entryId: string,
  values: RelocateTimesheetEntryValues,
  factories: TimesheetEntryFactories,
): LocalAppState {
  const entry = state.timesheetEntries.find((item) => item._id === entryId);
  if (!entry || state.timers.some((timer) => timer.entryId === entryId)) {
    return state;
  }

  const createdDuplicate = createTimesheetEntry(
    state.projects,
    {
      localDate: values.localDate,
      workItemId: entry.workItemId,
      projectId: values.projectId,
      taskId: values.taskId,
      note: values.note,
      durationMs: values.durationMs,
      sourceBlockIds: [],
    },
    factories,
  );
  const timedDuplicate = withEntryTime(
    createdDuplicate,
    writtenEntryTime(
      state,
      values.durationMs,
      createdDuplicate.projectId,
      entry,
    ),
  );
  const duplicate = timedDuplicate.taskId
    ? timedDuplicate
    : {
        ...timedDuplicate,
        label: entry.taskId ? "" : entry.label,
      };

  return {
    ...state,
    timesheetEntries: [...state.timesheetEntries, duplicate],
    workItems: applyLoggedTimeToWorkItems(state.workItems, {
      workItemId: duplicate.workItemId,
      projectId: duplicate.projectId,
      taskId: duplicate.taskId,
      durationMsDelta: duplicate.durationMs,
    }),
  };
}

export function moveTimesheetEntry<State extends TimesheetEntryState>(
  state: State,
  entryId: string,
  values: RelocateTimesheetEntryValues,
  factories: TimesheetEntryFactories,
): State {
  const entry = state.timesheetEntries.find((item) => item._id === entryId);
  if (!entry || state.timers.some((timer) => timer.entryId === entryId)) {
    return state;
  }

  const updated = updateTimesheetEntry(state, entryId, values, factories);
  const updatedEntry = updated.timesheetEntries.find(
    (item) => item._id === entryId,
  );
  if (!updatedEntry) {
    return state;
  }

  const movedEntry = {
    ...updatedEntry,
    localDate: values.localDate,
    committedAt: factories.now(),
  };
  // Moving an entry to its own day without other changes keeps its place.
  if (
    movedEntry.localDate === entry.localDate &&
    getChangedCommitFields(entry, movedEntry).length === 0
  ) {
    return updated;
  }

  return {
    ...updated,
    timesheetEntries: updated.timesheetEntries.map((item) =>
      item._id === entryId ? movedEntry : item,
    ),
  };
}

/** One entry of a paste: the copied or cut entry and the day it lands on. */
export interface PastedTimesheetEntry {
  entryId: string;
  localDate: string;
}

/**
 * Pastes copied or cut entries in one change. `copy` duplicates each entry with its
 * saved values, as Duplicate to… does; `cut` moves it, as Move to… does. Entries
 * linked to a running timer, or gone since the copy, are skipped.
 *
 * Pasted entries get the newest committed times, one millisecond apart, so the Day
 * list and Week cards show them at the end of their day in the order of `entries`.
 */
export function pasteTimesheetEntries(
  state: LocalAppState,
  entries: readonly PastedTimesheetEntry[],
  mode: "copy" | "cut",
  factories: TimesheetEntryFactories,
): LocalAppState {
  return relocateTimesheetEntries(state, entries, mode, factories).state;
}

/**
 * `pasteTimesheetEntries`, which also reports the entries that landed, in the
 * order of `entries`: the copies for `copy`, the moved entries for `cut`.
 * Skipped entries are left out. Duplicate, Duplicate to…, Move to… and a paste
 * of a selection use it, so the entries that landed become the selection.
 *
 * Every entry lands at the end of its day in the order of `entries`, a cut
 * entry already on that day too, so a selection moved to a day it partly sits
 * on still ends up together, in reading order.
 */
export function relocateTimesheetEntries(
  state: LocalAppState,
  entries: readonly PastedTimesheetEntry[],
  mode: "copy" | "cut",
  factories: TimesheetEntryFactories,
): { state: LocalAppState; entryIds: string[] } {
  const pastedAt = factories.now();
  const entryIds: string[] = [];

  const next = entries.reduce((current, { entryId, localDate }, index) => {
    const entry = current.timesheetEntries.find((item) => item._id === entryId);
    if (!entry || current.timers.some((timer) => timer.entryId === entryId)) {
      return current;
    }

    const values = {
      localDate,
      projectId: entry.projectId,
      taskId: entry.taskId,
      note: entry.note,
      durationMs: entry.durationMs,
    };
    // Lists show older entries first, so the first entry gets the earliest time.
    const stamped = { ...factories, now: () => pastedAt + index };
    if (mode === "cut") {
      entryIds.push(entryId);
      const moved = moveTimesheetEntry(current, entryId, values, stamped);
      if (entry.localDate !== localDate) return moved;
      // Moving to its own day keeps an entry's place; here it joins the others
      // at the end. The order is not part of the committed copy.
      return {
        ...moved,
        timesheetEntries: moved.timesheetEntries.map((item) =>
          item._id === entryId ? { ...item, committedAt: stamped.now() } : item,
        ),
      };
    }

    const copied = duplicateTimesheetEntry(current, entryId, values, stamped);
    // A copy is appended to the entries.
    const copy = copied.timesheetEntries.at(-1);
    if (copied !== current && copy) entryIds.push(copy._id);
    return copied;
  }, state);

  return { state: next, entryIds };
}

/**
 * Drops entries as one block on `localDate`, as a drag of a selection does:
 * entries from other days move there, then the block takes its place in front
 * of the day's entry at `targetIndex` among the entries that stay, in the order
 * of `entryIds`. An index past the last entry puts the block at the end.
 * `movedIds` lists the entries that changed day. Entries linked to a running
 * timer keep their day, as Move to… does; on their own day they still take
 * their place in the block.
 *
 * The new order lives in the day's `committedAt` values alone, made distinct,
 * and no record changes place in `timesheetEntries`. Undo restores records
 * where they are, so a day whose entries shared a time, and were ordered by
 * their place, reads as before after an Undo.
 */
export function dropTimesheetEntries(
  state: LocalAppState,
  {
    entryIds,
    localDate,
    targetIndex,
  }: { entryIds: readonly string[]; localDate: string; targetIndex: number },
  factories: TimesheetEntryFactories,
): { state: LocalAppState; movedIds: string[] } {
  const fromOtherDays = entryIds.flatMap((entryId) => {
    const entry = state.timesheetEntries.find((item) => item._id === entryId);
    return entry && entry.localDate !== localDate
      ? [{ entryId, localDate }]
      : [];
  });
  const moved = relocateTimesheetEntries(
    state,
    fromOtherDays,
    "cut",
    factories,
  );

  const dayIds = selectSortableDayEntryIds(
    moved.state.timesheetEntries,
    localDate,
  );
  const onDay = new Set(dayIds);
  const block = entryIds.filter((entryId) => onDay.has(entryId));
  const inBlock = new Set(block);
  const staying = dayIds.filter((entryId) => !inBlock.has(entryId));
  const index = Math.max(0, Math.min(targetIndex, staying.length));
  const order = [...staying.slice(0, index), ...block, ...staying.slice(index)];

  return {
    state: orderDayByCommittedAt(moved.state, order),
    movedIds: moved.entryIds,
  };
}

/**
 * Gives the entries of `order`, one day's entries, the day's `committedAt`
 * values in that order, nudged up by a millisecond where two would be equal,
 * without moving any record in `timesheetEntries`. Returns `state` itself when
 * nothing changes.
 */
function orderDayByCommittedAt(
  state: LocalAppState,
  order: readonly string[],
): LocalAppState {
  const inOrder = new Set(order);
  const slots = state.timesheetEntries
    .filter((entry) => inOrder.has(entry._id))
    .map((entry) => entry.committedAt)
    .sort((left, right) => left - right);
  for (let index = 1; index < slots.length; index += 1) {
    if (slots[index]! <= slots[index - 1]!) {
      slots[index] = slots[index - 1]! + 1;
    }
  }

  const committedAtById = new Map(
    order.map((entryId, index) => [entryId, slots[index]!]),
  );
  let changed = false;
  const timesheetEntries = state.timesheetEntries.map((entry) => {
    const committedAt = committedAtById.get(entry._id);
    if (committedAt === undefined || committedAt === entry.committedAt) {
      return entry;
    }

    changed = true;
    return { ...entry, committedAt };
  });

  return changed ? { ...state, timesheetEntries } : state;
}

/**
 * Carries the committed copy across a rebuild of the entry, such as an edit
 * or a running entry saved again. Edits never change the copy: the change
 * shows on the Commit page until it is committed. The entry's time sync key
 * and the remote id of an entry a time sync took come along too.
 */
export function keepTimesheetEntryCommit(
  existing: LocalTimesheetEntry | undefined,
  next: LocalTimesheetEntry,
): LocalTimesheetEntry {
  if (!existing?.commit && !existing?.syncKey && !existing?.timeSyncRemoteId) {
    return next;
  }
  return {
    ...next,
    ...(existing?.commit ? { commit: existing.commit } : {}),
    ...(existing?.syncKey ? { syncKey: existing.syncKey } : {}),
    ...(existing?.timeSyncRemoteId
      ? { timeSyncRemoteId: existing.timeSyncRemoteId }
      : {}),
  };
}

/**
 * Commits the changes of `entryIds`: an added or updated entry gets a copy of
 * its current values, and a deleted entry's tombstone goes. Ids without a
 * change are left alone, so a partial commit leaves every other change as it
 * is. Returns the same state when nothing changed.
 */
export function markTimesheetEntriesCommitted(
  state: LocalAppState,
  entryIds: readonly string[],
  now: () => number,
): LocalAppState {
  const selectedIds = new Set(entryIds);
  const at = now();
  let changed = false;
  const timesheetEntries = state.timesheetEntries.map((entry) => {
    if (!selectedIds.has(entry._id) || !getTimesheetEntryChange(entry)) {
      return entry;
    }

    changed = true;
    const local =
      findCommitTarget(state.projects, entry.projectId, entry.taskId) ===
      "local";
    return { ...entry, commit: toCommittedCopy(entry, at, local) };
  });
  const timesheetTombstones = state.timesheetTombstones.filter(
    (tombstone) => !selectedIds.has(tombstone.entryId),
  );
  if (
    !changed &&
    timesheetTombstones.length === state.timesheetTombstones.length
  ) {
    return state;
  }

  return { ...state, timesheetEntries, timesheetTombstones };
}

/**
 * Marks the committed copy of a committed entry as stale, so the Commit page
 * lists the entry as updated again. For when the external timesheet changed
 * since the commit. The copy stays, so a later move or delete still finds the
 * external entry on the committed day, and a delete still leaves a tombstone.
 * The next commit saves a fresh copy without the flag. An entry with a change
 * to commit is already on the Commit page and is left alone. Returns the same
 * state when nothing changed.
 */
export function markTimesheetEntryNotCommitted(
  state: LocalAppState,
  entryId: string,
): LocalAppState {
  const entry = state.timesheetEntries.find((item) => item._id === entryId);
  if (!entry?.commit || !isTimesheetEntryCommitted(entry)) return state;

  const stale = { ...entry, commit: { ...entry.commit, stale: true as const } };
  return {
    ...state,
    timesheetEntries: state.timesheetEntries.map((item) =>
      item === entry ? stale : item,
    ),
  };
}

/**
 * Marks several entries as not committed in one change, such as a selection.
 * Entries without a committed copy, or with a change to commit, are left alone,
 * as in `markTimesheetEntryNotCommitted`.
 */
export function markTimesheetEntriesNotCommitted(
  state: LocalAppState,
  entryIds: readonly string[],
): LocalAppState {
  return entryIds.reduce(markTimesheetEntryNotCommitted, state);
}

/**
 * A day's saved entries in the order the Day list, the Week's Days cards and
 * the tray panel show them, top first: the lowest `committedAt` first, so a
 * day reads in the order the work happened and a new entry lands at the end.
 * The entry the running entry resumed keeps its place and sorts like the
 * others. Move up and Move down step through this order.
 */
export function selectSortableDayEntries<
  Entry extends Pick<LocalTimesheetEntry, "localDate" | "committedAt">,
>(entries: readonly Entry[], localDate: string): Entry[] {
  return entries
    .filter((entry) => entry.localDate === localDate)
    .sort((left, right) => left.committedAt - right.committedAt);
}

/** The ids of `selectSortableDayEntries`, in its order. */
export function selectSortableDayEntryIds(
  entries: readonly LocalTimesheetEntry[],
  localDate: string,
): string[] {
  return selectSortableDayEntries(entries, localDate).map((entry) => entry._id);
}

/**
 * Places the running entry's row among a list of entries, top first. A running
 * entry that resumed a listed entry takes that entry's place, so continuing an
 * entry never moves it. A running entry with no listed entry, such as a new
 * one, comes last.
 */
export function placeRunningRow<Entry extends { _id: string }, Running>(
  entries: readonly Entry[],
  running: { row: Running; resumedEntryId?: string } | null,
): (Entry | Running)[] {
  if (!running) {
    return [...entries];
  }

  const slot = entries.findIndex(
    (entry) => entry._id === running.resumedEntryId,
  );
  return slot === -1
    ? [...entries, running.row]
    : entries.map((entry, index) => (index === slot ? running.row : entry));
}

export function reorderTimesheetEntries(
  state: LocalAppState,
  localDate: string,
  orderedIds: string[],
): LocalAppState {
  if (orderedIds.length < 2) {
    return state;
  }

  const orderedIdSet = new Set(orderedIds);
  const selectedEntries = state.timesheetEntries
    .filter(
      (entry) => entry.localDate === localDate && orderedIdSet.has(entry._id),
    )
    .sort(
      (left, right) =>
        left.committedAt - right.committedAt ||
        state.timesheetEntries.indexOf(left) -
          state.timesheetEntries.indexOf(right),
    );

  if (selectedEntries.length !== orderedIds.length) {
    return state;
  }

  const committedAtSlots = selectedEntries.map((entry) => entry.committedAt);
  const nextCommittedAtById = new Map(
    orderedIds.map((entryId, index) => [entryId, committedAtSlots[index]!]),
  );
  const currentIds = selectedEntries.map((entry) => entry._id);
  const orderChanged = currentIds.some(
    (entryId, index) => entryId !== orderedIds[index],
  );
  let timestampsChanged = false;
  const updatedEntries = state.timesheetEntries.map((entry) => {
    const committedAt = nextCommittedAtById.get(entry._id);
    if (committedAt === undefined || entry.committedAt === committedAt) {
      return entry;
    }

    timestampsChanged = true;
    return { ...entry, committedAt };
  });
  if (!timestampsChanged && !orderChanged) {
    return state;
  }

  let orderedCursor = 0;
  const updatedById = new Map(
    updatedEntries.map((entry) => [entry._id, entry] as const),
  );
  const timesheetEntries = updatedEntries.map((entry) =>
    entry.localDate === localDate && orderedIdSet.has(entry._id)
      ? updatedById.get(orderedIds[orderedCursor++]!)!
      : entry,
  );

  return { ...state, timesheetEntries };
}

/**
 * The entry C continues when no entry has focus: the last entry of the latest
 * day up to `today`. Within a day the last entry has the highest `committedAt`,
 * the bottom row of the Day view. `excludeEntryId` skips the entry that is
 * already running.
 */
export function selectMostRecentTimesheetEntry(
  entries: readonly LocalTimesheetEntry[],
  today: string,
  excludeEntryId?: string,
): LocalTimesheetEntry | undefined {
  let mostRecent: LocalTimesheetEntry | undefined;
  for (const entry of entries) {
    if (entry.localDate > today || entry._id === excludeEntryId) {
      continue;
    }

    if (
      !mostRecent ||
      entry.localDate > mostRecent.localDate ||
      // On a tie the later stored entry wins: the Day view's stable sort
      // shows it last.
      (entry.localDate === mostRecent.localDate &&
        entry.committedAt >= mostRecent.committedAt)
    ) {
      mostRecent = entry;
    }
  }

  return mostRecent;
}
