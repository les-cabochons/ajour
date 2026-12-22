import { applyLoggedTimeToWorkItems } from "@/domain/backlog/work-item-estimates";
import {
  completeSourceWrite,
  landReply,
} from "@/domain/backlog/backlog-item-lifecycle";
import { holdSourceWrite } from "@/domain/backlog/held-edits";
import type { DeckSectionDefinition } from "@/domain/deck/deck-sections";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import type {
  LocalAppState,
  LocalTimesheetEntry,
  LocalWorkItem,
  UserPreferences,
} from "@/domain/local-state";
import { breaksReferences } from "@/domain/local-state-references";
import { recordsEqual } from "@/domain/records-equal";
import { getSubmitWeekRefusal } from "@/domain/time/locked-weeks";

/**
 * The local state lists that undoable actions change. A project's tasks live
 * inside the project record, so archiving a task changes its project. Deleting
 * a committed entry adds a tombstone, so Undo takes it back with the entry.
 * Submitting or reopening a week changes `lockedWeeks`. An agent's Deck
 * write (#1172) changes a pull request's place in Deck's list, or a draft
 * review, whole.
 */
const UNDO_COLLECTIONS = [
  "projects",
  "timesheetEntries",
  "timesheetTombstones",
  "lockedWeeks",
  "timers",
  "timesheetImportDrafts",
  "workItems",
  "workflowStates",
  "workflowStateMappings",
  "workflowStateWriteRules",
  "calendarDecisions",
  "calendarEventRules",
  "pullRequests",
  "deckDraftReviews",
] as const satisfies readonly (keyof LocalAppState)[];

type UndoCollection = (typeof UNDO_COLLECTIONS)[number];
type UndoRecord<K extends UndoCollection> = NonNullable<
  LocalAppState[K]
>[number];

/** A list older state may lack, such as the calendar lists, reads as empty. */
function recordsOf<K extends UndoCollection>(
  state: LocalAppState,
  collection: K,
): UndoRecord<K>[] {
  return (state[collection] ?? []) as UndoRecord<K>[];
}

/** How each list identifies its records. Status mappings have no `_id`. */
const recordKeys: {
  [K in UndoCollection]: (record: UndoRecord<K>) => string;
} = {
  projects: (project) => project._id,
  timesheetEntries: (entry) => entry._id,
  timesheetTombstones: (tombstone) => tombstone.entryId,
  lockedWeeks: (week) => week.weekOf,
  timers: (timer) => timer._id,
  timesheetImportDrafts: (draft) => draft._id,
  workItems: (workItem) => workItem._id,
  workflowStates: (status) => status._id,
  workflowStateMappings: (mapping) =>
    `${mapping.source}:${mapping.connectionId}:${mapping.sourceProjectName ?? ""}:${mapping.sourceStatusKey}`,
  workflowStateWriteRules: (rule) =>
    `${rule.source}:${rule.connectionId}:${rule.sourceProjectName ?? ""}:${rule.workflowStateId}`,
  calendarDecisions: (decision) => decision._id,
  calendarEventRules: (rule) => rule._id,
  pullRequests: (pullRequest) => pullRequest._id,
  // A draft review is the pull request's: the same ref, the repository by any case.
  deckDraftReviews: (review) =>
    JSON.stringify([
      review.pluginId,
      review.connectionId,
      review.repository.toLowerCase(),
      review.number,
    ]),
};

/**
 * One record an action changed. `before` is missing for a record the action
 * created and `after` is missing for one it removed. `index` is the record's
 * position before the action, so Undo puts a removed record back in place.
 */
export interface UndoRecordChange<T> {
  key: string;
  index: number;
  before?: T;
  after?: T;
}

/**
 * What Undo needs after an action: each record the action changed, as the
 * action found it and left it, grouped by local state list. Lists the action
 * did not touch are empty.
 */
export type LocalStateUndo = {
  [K in UndoCollection]: UndoRecordChange<UndoRecord<K>>[];
} & {
  workItemOrder?: { before: string[]; after: string[] };
  /** The board order of the workflow states, when the action only reordered them (#1170). */
  workflowStateOrder?: { before: string[]; after: string[] };
  /** The projects' ids before and after a reorder that kept the same projects. */
  projectOrder?: { before: string[]; after: string[] };
  /** Deck's sections, whole, when the action changed them; undefined is the defaults. */
  deckSections?: {
    before: DeckSectionDefinition[] | undefined;
    after: DeckSectionDefinition[] | undefined;
  };
  /**
   * The preferences the action changed, each as it found it and left it
   * (#1170). A preference it added is missing from `before`. Undo puts back
   * only these, so a later change to another preference stays.
   */
  userPreferences?: {
    before: Partial<UserPreferences>;
    after: Partial<UserPreferences>;
  };
};

/**
 * `stale` means a record changed again after the action, or restoring would
 * leave two running timers. The state is then left as it is.
 */
export type LocalStateUndoResult = "restored" | "stale";

/**
 * Why a restore is stale: a record changed again since, it would leave two
 * running timers, it would lock again a week that could not be submitted
 * now, or it would remove a record that something made since still points
 * at, such as a subitem, a time entry or a task.
 */
export type LocalStateUndoStaleReason =
  | "changed_since"
  | "two_running_entries"
  | "would_lock_week"
  | "has_dependents";

/**
 * Updates a replacement action's snapshots without hiding independent edits.
 * `generation` is the `sourceWriteGeneration` the write brought, which both
 * snapshots keep.
 */
export function completeSourceWriteInUndo(
  undo: LocalStateUndo,
  current: LocalAppState,
  workItemId: string,
  sentItems: readonly LocalWorkItem[],
  generation?: number,
): LocalStateUndo {
  const acknowledge = (record: LocalWorkItem | undefined) => {
    if (!record) return record;
    return completeSourceWrite(
      {
        ...current,
        workItems: [
          record,
          ...current.workItems.filter((item) => item._id !== record._id),
        ],
      },
      workItemId,
      sentItems,
      generation,
    ).workItems.find((item) => item._id === record._id);
  };
  return {
    ...undo,
    workItems: undo.workItems.map((change) =>
      change.key === workItemId && change.before?.pendingSourceWrite
        ? {
            ...change,
            before: acknowledge(change.before),
            after: acknowledge(change.after),
          }
        : change,
    ),
  };
}

/**
 * The item's write was held after the action, as when a late answer says
 * editing is off: each snapshot that carries a write holds it too, so Undo
 * still finds the item as the action left it, and a write it puts back
 * stays held for Sync review.
 */
export function holdSourceWriteInUndo(
  undo: LocalStateUndo,
  workItemId: string,
  heldAt: number,
): LocalStateUndo {
  const hold = (record: LocalWorkItem | undefined) =>
    record?.pendingSourceWrite && record.pendingSourceWrite.heldAt === undefined
      ? holdSourceWrite(
          { workItems: [record] } as LocalAppState,
          workItemId,
          heldAt,
        ).workItems[0]
      : record;
  return {
    ...undo,
    workItems: undo.workItems.map((change) =>
      change.key === workItemId
        ? { ...change, before: hold(change.before), after: hold(change.after) }
        : change,
    ),
  };
}

/**
 * The reply the item's write waited on landed after the action (#1083):
 * each snapshot whose write waited on it no longer does, so Undo still
 * finds the item as the action left it, and a write it puts back goes, or,
 * held, keeps the settle it belongs to.
 */
export function releaseReplyWriteInUndo(
  undo: LocalStateUndo,
  workItemId: string,
  replyId: string,
): LocalStateUndo {
  const land = landReply(replyId);
  const release = (record: LocalWorkItem | undefined) => record && land(record);
  return {
    ...undo,
    workItems: undo.workItems.map((change) =>
      change.key === workItemId
        ? {
            ...change,
            before: release(change.before),
            after: release(change.after),
          }
        : change,
    ),
  };
}

function diffRecords<T>(
  before: T[],
  after: T[],
  keyOf: (record: T) => string,
): UndoRecordChange<T>[] {
  const afterByKey = new Map(after.map((record) => [keyOf(record), record]));
  const beforeKeys = new Set(before.map(keyOf));
  const changes: UndoRecordChange<T>[] = [];

  before.forEach((record, index) => {
    const key = keyOf(record);
    const next = afterByKey.get(key);
    if (!recordsEqual(record, next)) {
      changes.push({ key, index, before: record, after: next });
    }
  });
  for (const record of after) {
    const key = keyOf(record);
    if (!beforeKeys.has(key)) {
      changes.push({ key, index: -1, after: record });
    }
  }

  return changes;
}

function diffCollection<K extends UndoCollection>(
  collection: K,
  before: LocalAppState,
  after: LocalAppState,
): UndoRecordChange<UndoRecord<K>>[] {
  return diffRecords<UndoRecord<K>>(
    recordsOf(before, collection),
    recordsOf(after, collection),
    recordKeys[collection],
  );
}

/**
 * The projects an undo would restore. A team sync does not push them while
 * their Undo window is open, so Undo never has to reach the team.
 */
export function getUndoProjectIds(
  undo: LocalStateUndo | undefined,
): Set<string> {
  return new Set(undo?.projects.map((change) => change.key) ?? []);
}

/**
 * An undo that changes nothing in the local state, for an action whose
 * changes are all outside it, such as the desktop app's own settings
 * (#1170): its token still lets Undo put those back.
 */
export function emptyUndo(): LocalStateUndo {
  return Object.fromEntries(
    UNDO_COLLECTIONS.map((collection) => [collection, []]),
  ) as unknown as LocalStateUndo;
}

/**
 * The records' ids before and after an action that only reordered them,
 * the same records in another order. Undefined for any other change.
 */
function diffOrder(
  before: readonly { _id: string }[],
  after: readonly { _id: string }[],
) {
  const beforeOrder = before.map((record) => record._id);
  const afterOrder = after.map((record) => record._id);
  return beforeOrder.length === afterOrder.length &&
    beforeOrder.every((id) => afterOrder.includes(id)) &&
    !recordsEqual(beforeOrder, afterOrder)
    ? { before: beforeOrder, after: afterOrder }
    : undefined;
}

/** The records sorted into `order`, the ids `diffOrder` kept. */
function inOrder<T extends { _id: string }>(records: T[], order: string[]) {
  const indexes = new Map(order.map((id, index) => [id, index]));
  return [...records].sort(
    (left, right) => indexes.get(left._id)! - indexes.get(right._id)!,
  );
}

/** The preferences that differ, each as `before` and `after` hold it. */
function diffPreferences(
  before: Partial<UserPreferences> | undefined,
  after: Partial<UserPreferences> | undefined,
): LocalStateUndo["userPreferences"] {
  const keys = new Set([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ] as (keyof UserPreferences)[]);
  const changed = [...keys].filter(
    (key) => !recordsEqual(before?.[key], after?.[key]),
  );
  if (changed.length === 0) return undefined;
  const pick = (from: Partial<UserPreferences> | undefined) =>
    Object.fromEntries(
      changed.flatMap((key) =>
        from?.[key] === undefined ? [] : [[key, from[key]]],
      ),
    ) as Partial<UserPreferences>;
  return { before: pick(before), after: pick(after) };
}

/**
 * Records what an action changed by comparing the local state before and after
 * it. Returns null when the action changed no record.
 */
export function captureUndo(
  before: LocalAppState,
  after: LocalAppState,
): LocalStateUndo | null {
  const undo: LocalStateUndo = {
    projects: diffCollection("projects", before, after),
    workItems: diffCollection("workItems", before, after),
    timers: diffCollection("timers", before, after),
    timesheetEntries: diffCollection("timesheetEntries", before, after),
    timesheetTombstones: diffCollection("timesheetTombstones", before, after),
    lockedWeeks: diffCollection("lockedWeeks", before, after),
    timesheetImportDrafts: diffCollection(
      "timesheetImportDrafts",
      before,
      after,
    ),
    workflowStates: diffCollection("workflowStates", before, after),
    workflowStateMappings: diffCollection(
      "workflowStateMappings",
      before,
      after,
    ),
    workflowStateWriteRules: diffCollection(
      "workflowStateWriteRules",
      before,
      after,
    ),
    calendarDecisions: diffCollection("calendarDecisions", before, after),
    calendarEventRules: diffCollection("calendarEventRules", before, after),
    pullRequests: diffCollection("pullRequests", before, after),
    deckDraftReviews: diffCollection("deckDraftReviews", before, after),
  };

  const workItemOrder = diffOrder(before.workItems, after.workItems);
  if (workItemOrder) undo.workItemOrder = workItemOrder;
  // The Projects page's drag, which an agent's reorder_projects runs (#1164).
  const projectOrder = diffOrder(before.projects, after.projects);
  if (projectOrder) undo.projectOrder = projectOrder;
  // Settings › Workflow's Move up and down, which move_workflow_state runs (#1170).
  const workflowStateOrder = diffOrder(
    before.workflowStates,
    after.workflowStates,
  );
  if (workflowStateOrder) undo.workflowStateOrder = workflowStateOrder;
  if (!recordsEqual(before.deckSections, after.deckSections)) {
    undo.deckSections = {
      before: before.deckSections,
      after: after.deckSections,
    };
  }
  const userPreferences = diffPreferences(
    before.userPreferences,
    after.userPreferences,
  );
  if (userPreferences) undo.userPreferences = userPreferences;

  return undo.workItemOrder ||
    undo.projectOrder ||
    undo.workflowStateOrder ||
    undo.deckSections ||
    undo.userPreferences ||
    UNDO_COLLECTIONS.some((collection) => undo[collection].length > 0)
    ? undo
    : null;
}

function isUnchangedSinceAction<K extends UndoCollection>(
  collection: K,
  state: LocalAppState,
  changes: LocalStateUndo[K],
) {
  const keyOf = recordKeys[collection];
  const records = recordsOf(state, collection);
  return changes.every((change) =>
    recordsEqual(
      records.find((record) => keyOf(record) === change.key),
      change.after,
    ),
  );
}

/**
 * Puts each changed record back as it was before the action: updated records in
 * place, created records removed, removed records reinserted at their old index.
 */
function restoreRecords<T>(
  records: T[],
  changes: UndoRecordChange<T>[],
  keyOf: (record: T) => string,
): T[] {
  const beforeByKey = new Map(
    changes.flatMap((change) =>
      change.before && change.after
        ? [[change.key, change.before] as const]
        : [],
    ),
  );
  const createdKeys = new Set(
    changes.filter((change) => !change.before).map((change) => change.key),
  );
  const restored = records
    .filter((record) => !createdKeys.has(keyOf(record)))
    .map((record) => beforeByKey.get(keyOf(record)) ?? record);

  const removed = changes
    .filter((change) => change.before && !change.after)
    .sort((left, right) => left.index - right.index);
  for (const change of removed) {
    restored.splice(Math.min(change.index, restored.length), 0, change.before!);
  }

  return restored;
}

function restoreCollection<K extends UndoCollection>(
  collection: K,
  state: LocalAppState,
  undo: LocalStateUndo,
): LocalAppState[K] {
  return restoreRecords<UndoRecord<K>>(
    recordsOf(state, collection),
    undo[collection],
    recordKeys[collection],
  ) as LocalAppState[K];
}

function loggedTime(entry: LocalTimesheetEntry, sign: 1 | -1) {
  return {
    workItemId: entry.workItemId,
    projectId: entry.projectId,
    taskId: entry.taskId,
    durationMsDelta: sign * entry.durationMs,
  };
}

/**
 * Takes back a time entry action's effect on work item estimates. A work item
 * still as the action left it returns to its exact old values. One edited
 * since, for example by a backlog sync, gets the inverse logged time instead,
 * so the later edit is kept. Work items the action did not change stay as they
 * are.
 */
function restoreLoggedTime(
  state: LocalAppState,
  undo: LocalStateUndo,
): LocalWorkItem[] {
  let replayed = state.workItems;
  for (const change of undo.timesheetEntries) {
    if (change.after) {
      replayed = applyLoggedTimeToWorkItems(
        replayed,
        loggedTime(change.after, -1),
      );
    }
    if (change.before) {
      replayed = applyLoggedTimeToWorkItems(
        replayed,
        loggedTime(change.before, 1),
      );
    }
  }

  const changesByKey = new Map(
    undo.workItems.map((change) => [change.key, change]),
  );
  const replayedById = new Map(
    replayed.map((workItem) => [workItem._id, workItem]),
  );
  return state.workItems.map((workItem) => {
    const change = changesByKey.get(workItem._id);
    if (!change?.before) return workItem;
    if (recordsEqual(workItem, change.after)) return change.before;

    return replayedById.get(workItem._id) ?? workItem;
  });
}

/**
 * Undoes one action. Every record it changed returns to its `before` value, and
 * records it created are removed. If any of those records changed again since
 * the action, nothing is restored. Nothing is restored either when Undo would
 * lock again a week that could not be submitted now, or when removing a
 * record it created would leave a record made since pointing at nothing.
 *
 * Time entry actions are the exception for work items: their work item changes
 * are logged time, so a work item edited since gets the inverse logged time
 * instead of blocking the Undo (see `restoreLoggedTime`).
 */
export function restoreUndo(
  state: LocalAppState,
  undo: LocalStateUndo,
):
  | { state: LocalAppState; result: "restored" }
  | {
      state: LocalAppState;
      result: "stale";
      staleReason: LocalStateUndoStaleReason;
    } {
  // A fetch timestamp is sync evidence, not an independent edit. Keep it on
  // both snapshots so it neither blocks Undo nor gets rolled back by Undo.
  // So are the estimates' sync state an upload or a sync left since, unless
  // the action changed it itself, as Keep local does: Undo then puts the old
  // value back over what the source agreed on, and it uploads again.
  // Labels follow the source the same way: a sync that changed them since
  // neither blocks Undo nor gets rolled back, unless the action changed them.
  const currentItems = new Map(state.workItems.map((item) => [item._id, item]));
  const keepSyncEvidence = (
    item: LocalWorkItem | undefined,
    keepEstimateSync: boolean,
    keepLabels: boolean,
    keepBlockers: boolean,
  ) => {
    const current = item && currentItems.get(item._id);
    if (!item || !current) return item;
    const kept: LocalWorkItem = {
      ...item,
      sourceSyncedAt: current.sourceSyncedAt,
      ...(keepEstimateSync ? { estimateSync: current.estimateSync } : {}),
    };
    if (keepLabels) {
      if (current.labels === undefined) delete kept.labels;
      else kept.labels = current.labels;
    }
    if (keepBlockers) {
      if (current.blockedBy === undefined) delete kept.blockedBy;
      else kept.blockedBy = current.blockedBy;
    }
    return kept;
  };
  undo = {
    ...undo,
    workItems: undo.workItems.map((change) => {
      const keepEstimateSync = recordsEqual(
        change.before?.estimateSync,
        change.after?.estimateSync,
      );
      const keepLabels = recordsEqual(
        change.before?.labels,
        change.after?.labels,
      );
      // Blocking links follow the source the same way (#1080).
      const keepBlockers = recordsEqual(
        change.before?.blockedBy,
        change.after?.blockedBy,
      );
      return {
        ...change,
        before: keepSyncEvidence(
          change.before,
          keepEstimateSync,
          keepLabels,
          keepBlockers,
        ),
        after: keepSyncEvidence(
          change.after,
          keepEstimateSync,
          keepLabels,
          keepBlockers,
        ),
      };
    }),
  };
  // A pull request's facts are the code host's, which a Deck sync brings:
  // a sync since neither blocks Undo nor gets rolled back by it, unless the
  // action changed them itself.
  const currentPullRequests = new Map(
    (state.pullRequests ?? []).map((item) => [item._id, item]),
  );
  undo = {
    ...undo,
    pullRequests: undo.pullRequests.map((change) => {
      const current = currentPullRequests.get(change.key);
      if (!current || !recordsEqual(change.before?.facts, change.after?.facts))
        return change;
      const synced = <T extends LocalPullRequest>(record: T | undefined) =>
        record && {
          ...record,
          facts: current.facts,
          missingFromSync: current.missingFromSync,
        };
      return {
        ...change,
        before: synced(change.before),
        after: synced(change.after),
      };
    }),
  };
  const changedTimeEntries = undo.timesheetEntries.length > 0;
  const strictCollections = UNDO_COLLECTIONS.filter(
    (collection) => !(changedTimeEntries && collection === "workItems"),
  );
  if (
    (undo.workItemOrder &&
      !recordsEqual(
        state.workItems.map((item) => item._id),
        undo.workItemOrder.after,
      )) ||
    (undo.projectOrder &&
      !recordsEqual(
        state.projects.map((project) => project._id),
        undo.projectOrder.after,
      )) ||
    (undo.workflowStateOrder &&
      !recordsEqual(
        state.workflowStates.map((status) => status._id),
        undo.workflowStateOrder.after,
      )) ||
    (undo.deckSections &&
      !recordsEqual(state.deckSections, undo.deckSections.after)) ||
    (undo.userPreferences &&
      !preferencesUnchangedSince(state, undo.userPreferences)) ||
    !strictCollections.every((collection) =>
      isUnchangedSinceAction(collection, state, undo[collection]),
    )
  ) {
    return { state, result: "stale", staleReason: "changed_since" };
  }

  const timers = restoreCollection("timers", state, undo);
  if (timers.length > 1) {
    return { state, result: "stale", staleReason: "two_running_entries" };
  }

  let workItems = changedTimeEntries
    ? restoreLoggedTime(state, undo)
    : restoreCollection("workItems", state, undo);
  if (undo.workItemOrder) {
    workItems = inOrder(workItems, undo.workItemOrder.before);
  }
  let projects = restoreCollection("projects", state, undo);
  if (undo.projectOrder) {
    projects = inOrder(projects, undo.projectOrder.before);
  }
  let workflowStates = restoreCollection("workflowStates", state, undo);
  if (undo.workflowStateOrder) {
    workflowStates = inOrder(workflowStates, undo.workflowStateOrder.before);
  }
  const restored: LocalAppState = {
    ...state,
    projects,
    timesheetEntries: restoreCollection("timesheetEntries", state, undo),
    timesheetTombstones: restoreCollection("timesheetTombstones", state, undo),
    lockedWeeks: restoreCollection("lockedWeeks", state, undo),
    timers,
    timesheetImportDrafts: restoreCollection(
      "timesheetImportDrafts",
      state,
      undo,
    ),
    workItems,
    workflowStates,
    workflowStateMappings: restoreCollection(
      "workflowStateMappings",
      state,
      undo,
    ),
    workflowStateWriteRules: restoreCollection(
      "workflowStateWriteRules",
      state,
      undo,
    ),
    calendarDecisions: restoreCollection("calendarDecisions", state, undo),
    calendarEventRules: restoreCollection("calendarEventRules", state, undo),
    // Deck's lists stay as they were, even when missing, unless Undo changes them.
    ...(undo.pullRequests.length > 0
      ? { pullRequests: restoreCollection("pullRequests", state, undo) }
      : {}),
    ...(undo.deckDraftReviews.length > 0
      ? { deckDraftReviews: restoreCollection("deckDraftReviews", state, undo) }
      : {}),
    ...(undo.deckSections ? { deckSections: undo.deckSections.before } : {}),
    ...(undo.userPreferences
      ? {
          userPreferences: restorePreferences(
            state.userPreferences,
            undo.userPreferences,
          ),
        }
      : {}),
  };
  if (relocksWeekThatCannotSubmit(state, restored)) {
    return { state, result: "stale", staleReason: "would_lock_week" };
  }
  // Undo never breaks a reference: removing a record that a later action
  // made a link to would leave that link pointing nowhere.
  if (breaksReferences(state, restored)) {
    return { state, result: "stale", staleReason: "has_dependents" };
  }
  return { state: restored, result: "restored" };
}

/** Whether each preference the action changed still holds what it left. */
function preferencesUnchangedSince(
  state: LocalAppState,
  changed: NonNullable<LocalStateUndo["userPreferences"]>,
) {
  const keys = new Set([
    ...Object.keys(changed.before),
    ...Object.keys(changed.after),
  ] as (keyof UserPreferences)[]);
  return [...keys].every((key) =>
    recordsEqual(state.userPreferences?.[key], changed.after[key]),
  );
}

/** The preferences with those the action changed as it found them. */
function restorePreferences(
  current: UserPreferences,
  changed: NonNullable<LocalStateUndo["userPreferences"]>,
): UserPreferences {
  const restored: Partial<UserPreferences> = { ...current };
  for (const key of Object.keys(changed.after) as (keyof UserPreferences)[]) {
    delete restored[key];
  }
  return { ...restored, ...changed.before } as UserPreferences;
}

/**
 * True when Undo would lock a week again (the Undo of Reopen) that could not
 * be submitted now: a running entry or a change that is not committed is in
 * it since. Locking it would freeze that change, so the Undo is stale.
 */
function relocksWeekThatCannotSubmit(
  state: LocalAppState,
  restored: LocalAppState,
) {
  const lockedBefore = new Set(state.lockedWeeks.map((week) => week.weekOf));
  return restored.lockedWeeks.some(
    (week) =>
      !lockedBefore.has(week.weekOf) &&
      getSubmitWeekRefusal(
        { ...restored, lockedWeeks: state.lockedWeeks },
        week.weekOf,
      ) !== undefined,
  );
}
