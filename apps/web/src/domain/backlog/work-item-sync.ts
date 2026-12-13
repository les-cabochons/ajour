import {
  normalizeSourceStatusKey,
  type BacklogItemCommentFacts,
  type BacklogPerson,
  type BacklogDoneWorkItem,
  type BacklogImportCandidate,
  type BacklogSyncFieldUpdate,
  type BacklogSyncRequestWorkItem,
  type BacklogSyncWorkItemUpdate,
} from "@ajour/shared";
import { sourceIdentityKey } from "@ajour/shared/source-identity";
import type {
  LocalAppState,
  LocalWorkItem,
  LocalWorkItemEstimateFieldKey,
  LocalWorkItemEstimateFieldState,
  LocalWorkItemEstimateSyncState,
} from "@/domain/local-state";
import {
  getPendingSourceWriteItemIds,
  landedSince,
} from "@/domain/local-state";
import {
  applyWorkflowStateLifecycle,
  archiveBacklogItem,
  restoreBacklogItem,
  sourceChangeSnooze,
  unsettleBacklogItem,
} from "@/domain/backlog/backlog-item-lifecycle";
import {
  findMappedWorkflowStateId,
  isDoneWorkflowState,
} from "@/domain/backlog/workflow-states";
import {
  createImportedEstimateSyncState,
  normalizeWorkItemEstimateValue,
} from "@/domain/backlog/work-item-estimates";
import { priorityLevelFromSource } from "@/domain/backlog/priority";
import {
  importedDescription,
  reconcileDescription,
} from "@/domain/backlog/description-sync";

export interface SyncedWorkItemFactories {
  createId: (prefix: string) => string;
  now: () => number;
}

export interface SyncedWorkItemImportResult {
  importedCount: number;
  updatedCount: number;
  archivedCount: number;
}

/** A synced item's or a sync result's source identity key. */
function getWorkItemSourceKey(workItem: {
  source: LocalWorkItem["source"];
  sourceId: string;
  sourceConnectionId?: string;
  connectionId?: string;
}) {
  return sourceIdentityKey({
    source: workItem.source,
    connectionId: workItem.sourceConnectionId ?? workItem.connectionId,
    sourceId: workItem.sourceId,
  });
}

function createSyncedWorkItem(
  workItem: BacklogImportCandidate,
  mappedWorkflowStateId: string | undefined,
  createId: (prefix: string) => string,
  existingId?: string,
): LocalWorkItem {
  const importedPriority = priorityLevelFromSource(workItem.priority);
  const sourceStatusLabel = workItem.state?.trim() || undefined;
  const sourceStatusKey = sourceStatusLabel
    ? normalizeSourceStatusKey(sourceStatusLabel)
    : undefined;

  return {
    _id: existingId ?? createId("work_item"),
    title: workItem.title.trim(),
    status: "active",
    source: workItem.source,
    sourceId: workItem.sourceId,
    sourceSyncedAt: workItem.pushedAt,
    sourceUrl: workItem.sourceUrl,
    sourceExternalId: workItem.externalId,
    sourceConnectionId: workItem.connectionId,
    sourceConnectionLabel: workItem.connectionLabel,
    sourceProjectName: workItem.projectName,
    sourceWorkItemType: workItem.workItemType,
    parentSourceId: workItem.parentSourceId,
    priority: importedPriority,
    importedPriority,
    workflowStateId: mappedWorkflowStateId,
    importedWorkflowStateId: mappedWorkflowStateId,
    sourceStatusKey,
    sourceStatusLabel,
    projectId: undefined,
    taskId: undefined,
    ...(workItem.description
      ? importedDescription(workItem.description)
      : { description: workItem.note?.trim() || undefined }),
    originalEstimateHours: normalizeWorkItemEstimateValue(
      workItem.originalEstimateHours,
    ),
    remainingEstimateHours: normalizeWorkItemEstimateValue(
      workItem.remainingEstimateHours,
    ),
    completedEstimateHours: normalizeWorkItemEstimateValue(
      workItem.completedEstimateHours,
    ),
    estimateSync: createImportedEstimateSyncState(workItem),
    ...(workItem.assignee !== undefined ? { assignee: workItem.assignee } : {}),
    ...(workItem.otherAssignees?.length
      ? { otherAssignees: workItem.otherAssignees }
      : {}),
    ...(workItem.labels !== undefined ? { labels: workItem.labels } : {}),
    ...(workItem.blockedBy !== undefined
      ? { blockedBy: workItem.blockedBy }
      : {}),
    keepWhenMissingFromSync: false,
    archivedByMissingSync: false,
    createdAt: workItem.pushedAt,
    archivedAt: undefined,
  };
}

function mergeSyncedWorkItem(
  existingWorkItem: LocalWorkItem,
  importedWorkItem: BacklogImportCandidate,
  mappedWorkflowStateId: string | undefined,
  factories: SyncedWorkItemFactories,
  changesEndSnoozeEarly: boolean,
  preserveSource: boolean,
  sinceGeneration: number | undefined,
): LocalWorkItem {
  const nextImportedState = createSyncedWorkItem(
    importedWorkItem,
    mappedWorkflowStateId,
    factories.createId,
    existingWorkItem._id,
  );
  // A field follows the source until the user changes it. A field with no
  // sync state was empty in the source, so a local value is an edit that the
  // next sync uploads, as `estimateFieldsToPush` reads it.
  const followsImportedEstimate = (fieldKey: LocalWorkItemEstimateFieldKey) => {
    const syncState = existingWorkItem.estimateSync?.[fieldKey];
    return (
      existingWorkItem[fieldKey] ===
      (syncState?.baselineValue ?? syncState?.remoteValue)
    );
  };
  const followsImportedPriority =
    existingWorkItem.priority === existingWorkItem.importedPriority;
  // A local move stays until the source shows a different state; then the
  // mapping wins again.
  const followsImportedWorkflowState =
    existingWorkItem.workflowStateId ===
      existingWorkItem.importedWorkflowStateId ||
    nextImportedState.sourceStatusKey !== existingWorkItem.sourceStatusKey;
  const reopened =
    !preserveSource &&
    reopenedInSource(existingWorkItem, importedWorkItem, nextImportedState);
  const followsImportedOriginalEstimate = followsImportedEstimate(
    "originalEstimateHours",
  );
  const followsImportedRemainingEstimate = followsImportedEstimate(
    "remainingEstimateHours",
  );
  const followsImportedCompletedEstimate = followsImportedEstimate(
    "completedEstimateHours",
  );
  const mergeEstimateField = (
    fieldKey: LocalWorkItemEstimateFieldKey,
    followsImported: boolean,
  ): LocalWorkItemEstimateFieldState | undefined => {
    const current = existingWorkItem.estimateSync?.[fieldKey];
    const imported = nextImportedState.estimateSync?.[fieldKey];
    if (!imported) {
      return followsImported
        ? current
          ? {
              ...current,
              baselineValue: undefined,
              remoteValue: undefined,
              resolution: undefined,
              conflict: undefined,
              error: undefined,
            }
          : undefined
        : current;
    }

    return {
      ...current,
      remoteValue: imported.remoteValue,
      baselineValue: followsImported
        ? imported.baselineValue
        : current?.baselineValue,
      resolution: followsImported ? undefined : current?.resolution,
      conflict: followsImported ? undefined : current?.conflict,
      error: followsImported ? undefined : current?.error,
    };
  };
  const mergedEstimateSync: LocalWorkItemEstimateSyncState = {
    originalEstimateHours: mergeEstimateField(
      "originalEstimateHours",
      followsImportedOriginalEstimate,
    ),
    remainingEstimateHours: mergeEstimateField(
      "remainingEstimateHours",
      followsImportedRemainingEstimate,
    ),
    completedEstimateHours: mergeEstimateField(
      "completedEstimateHours",
      followsImportedCompletedEstimate,
    ),
  };
  const estimateSync = Object.values(mergedEstimateSync).some(Boolean)
    ? mergedEstimateSync
    : undefined;

  return {
    ...existingWorkItem,
    ...sourceChangeSnooze(
      existingWorkItem,
      nextImportedState,
      changesEndSnoozeEarly,
      factories.now(),
    ),
    title: nextImportedState.title,
    // A plugin that sends the full description syncs it both ways; one that
    // sends only a note leaves the local copy alone.
    ...(importedWorkItem.description
      ? reconcileDescription(
          existingWorkItem,
          importedWorkItem.description,
          factories.now(),
        )
      : {
          description: existingWorkItem.description,
          descriptionSync: existingWorkItem.descriptionSync,
        }),
    sourceId: nextImportedState.sourceId,
    sourceSyncedAt: nextImportedState.sourceSyncedAt,
    sourceUrl: nextImportedState.sourceUrl,
    sourceExternalId: nextImportedState.sourceExternalId,
    sourceConnectionId: nextImportedState.sourceConnectionId,
    sourceConnectionLabel: nextImportedState.sourceConnectionLabel,
    sourceProjectName: nextImportedState.sourceProjectName,
    sourceWorkItemType: nextImportedState.sourceWorkItemType,
    parentSourceId: nextImportedState.parentSourceId,
    priority: followsImportedPriority
      ? nextImportedState.priority
      : existingWorkItem.priority,
    importedPriority: nextImportedState.importedPriority,
    // An archived item stays in its done state unless the source reopened it.
    workflowStateId:
      existingWorkItem.status === "archived" &&
      !existingWorkItem.archivedByMissingSync &&
      !reopened
        ? existingWorkItem.workflowStateId
        : followsImportedWorkflowState
          ? nextImportedState.importedWorkflowStateId
          : existingWorkItem.workflowStateId,
    importedWorkflowStateId: nextImportedState.importedWorkflowStateId,
    sourceStatusKey: nextImportedState.sourceStatusKey,
    sourceStatusLabel: nextImportedState.sourceStatusLabel,
    originalEstimateHours: followsImportedOriginalEstimate
      ? nextImportedState.originalEstimateHours
      : existingWorkItem.originalEstimateHours,
    remainingEstimateHours: followsImportedRemainingEstimate
      ? nextImportedState.remainingEstimateHours
      : existingWorkItem.remainingEstimateHours,
    completedEstimateHours: followsImportedCompletedEstimate
      ? nextImportedState.completedEstimateHours
      : existingWorkItem.completedEstimateHours,
    estimateSync,
    assignee: nextImportedState.assignee,
    otherAssignees: nextImportedState.otherAssignees,
    ...(nextImportedState.assignee === undefined
      ? { settledAssigneeId: undefined }
      : {}),
    // Labels follow the source, except those a write still has to change
    // (a settle's hand-back, #1082) or one the source took after this sync
    // started.
    labels:
      existingWorkItem.pendingSourceWrite?.addLabels?.length ||
      existingWorkItem.pendingSourceWrite?.removeLabels?.length ||
      landedSince(existingWorkItem, sinceGeneration)
        ? existingWorkItem.labels
        : nextImportedState.labels,
    // Blocking links follow the source too, but a sync that didn't read
    // them (a check) leaves them out, and the item keeps the ones it has,
    // as it does while an agent's blocker write (#1093) still has to land,
    // or landed after this sync started.
    blockedBy:
      existingWorkItem.pendingSourceWrite?.addBlockedBy?.length ||
      existingWorkItem.pendingSourceWrite?.removeBlockedBy?.length ||
      landedSince(existingWorkItem, sinceGeneration)
        ? existingWorkItem.blockedBy
        : (nextImportedState.blockedBy ?? existingWorkItem.blockedBy),
    keepWhenMissingFromSync: existingWorkItem.keepWhenMissingFromSync ?? false,
    status: existingWorkItem.archivedByMissingSync
      ? "active"
      : existingWorkItem.status,
    archivedAt: existingWorkItem.archivedByMissingSync
      ? undefined
      : existingWorkItem.archivedAt,
    archivedByMissingSync: false,
    // A pending move or settle keeps its source values until the write is sent.
    ...(preserveSource
      ? {
          priority: existingWorkItem.priority,
          importedPriority: existingWorkItem.importedPriority,
          sourceStatusKey: existingWorkItem.sourceStatusKey,
          sourceStatusLabel: existingWorkItem.sourceStatusLabel,
          workflowStateId: existingWorkItem.workflowStateId,
          importedWorkflowStateId: existingWorkItem.importedWorkflowStateId,
          assignee: existingWorkItem.assignee,
          otherAssignees: existingWorkItem.otherAssignees,
          settledAssigneeId: existingWorkItem.settledAssigneeId,
        }
      : {}),
    // A title waiting to be written stays until the source has it, and one
    // the source took after this sync started stays too.
    ...(existingWorkItem.pendingSourceWrite?.title !== undefined ||
    landedSince(existingWorkItem, sinceGeneration)
      ? { title: existingWorkItem.title }
      : {}),
    ...(reopened
      ? {
          status: "active" as const,
          returnedAt: factories.now(),
          archivedAt: undefined,
          settleId: undefined,
          archivedSourceStatusKey: undefined,
          settledWithParentId: undefined,
          workflowStateIdBeforeClose: undefined,
          workflowStateId:
            nextImportedState.importedWorkflowStateId ??
            existingWorkItem.workflowStateIdBeforeClose,
        }
      : {}),
    ...(!preserveSource &&
    changedSinceSettled(existingWorkItem, nextImportedState)
      ? {
          status: "active" as const,
          returnedAt: factories.now(),
          settledAt: undefined,
          settleId: undefined,
          settledWithParentId: undefined,
          settledSourceStatusKey: undefined,
          settledImportedPriority: undefined,
          settledAssigneeId: undefined,
        }
      : {}),
  };
}

/**
 * A settled item comes back when someone else commented after it was settled
 * (ADR 0008). The latest such comment names who brought it back.
 *
 * `sync` holds each item's settle time as the sync asked about it, and the
 * items this sync's own answer already returned for a source change, which
 * still name who commented. An item settled again since keeps its settle:
 * the comment predates it. An item whose settle write still waits, itself
 * or as a subitem its parent's settle carried, is left alone, so the settle's
 * Undo keeps working; the next sync reports the comment again.
 */
export function returnItemsWithNewComments(
  state: LocalAppState,
  facts: readonly BacklogItemCommentFacts[],
  viewer: BacklogPerson,
  sync: {
    settledSince: ReadonlyMap<string, number>;
    returnedBySync: ReadonlySet<string>;
  },
  now: () => number,
): LocalAppState {
  let next = state;
  for (const entry of facts) {
    const since = sync.settledSince.get(entry.localWorkItemId);
    const item = next.workItems.find(
      (candidate) => candidate._id === entry.localWorkItemId,
    );
    if (since === undefined || !item || waitsOnSettleWrite(next, item)) {
      continue;
    }
    const latest = entry.comments
      .filter(
        (comment) =>
          comment.author.id !== viewer.id &&
          Date.parse(comment.createdAt) > since,
      )
      .sort(
        (left, right) =>
          Date.parse(left.createdAt) - Date.parse(right.createdAt),
      )
      .at(-1);
    if (!latest) continue;
    const author = latest.author.displayName || "Someone";
    if (item.status === "settled") {
      if (item.settledAt !== since) continue;
      const at = now();
      next = unsettleBacklogItem(next, item._id);
      next = withReturnedByComment(next, item._id, { author, at }, at);
    } else if (
      item.status === "active" &&
      item.returnedAt !== undefined &&
      sync.returnedBySync.has(item._id)
    ) {
      // This answer brought it back from the settle it asked about.
      next = withReturnedByComment(
        next,
        item._id,
        { author, at: item.returnedAt },
        item.returnedAt,
      );
    }
  }
  return next;
}

/** Whether a settle write waits on the item or on the parent that carried it. */
function waitsOnSettleWrite(state: LocalAppState, item: LocalWorkItem) {
  if (item.pendingSourceWrite) return true;
  const parentId = item.settledWithParentId;
  return Boolean(
    parentId &&
    state.workItems.find((candidate) => candidate._id === parentId)
      ?.pendingSourceWrite,
  );
}

function withReturnedByComment(
  state: LocalAppState,
  workItemId: string,
  returnedByComment: { author: string; at: number },
  returnedAt: number,
): LocalAppState {
  return {
    ...state,
    workItems: state.workItems.map((workItem) =>
      workItem._id === workItemId
        ? { ...workItem, returnedAt, returnedByComment }
        : workItem,
    ),
  };
}

/**
 * An archived item comes back when the source shows it open in a state other
 * than the one it had when it was archived, such as a reopened bug. Items
 * archived by a local Archive keep that state in the source, so they stay.
 */
function reopenedInSource(
  existingWorkItem: LocalWorkItem,
  importedWorkItem: BacklogImportCandidate,
  importedState: LocalWorkItem,
) {
  return (
    existingWorkItem.status === "archived" &&
    !existingWorkItem.archivedByMissingSync &&
    !existingWorkItem.pendingSourceWrite &&
    importedWorkItem.stateDone !== true &&
    existingWorkItem.archivedSourceStatusKey !== undefined &&
    importedState.sourceStatusKey !== undefined &&
    importedState.sourceStatusKey !== existingWorkItem.archivedSourceStatusKey
  );
}

/**
 * Whether the source took the item from the person it had when it was
 * settled: none of its assignees is that person any more. A tracker that
 * assigns several people may show another of them first, which is no
 * reassignment (#1082).
 */
function reassignedSince(
  settledAssigneeId: string | null | undefined,
  source: Pick<LocalWorkItem, "assignee" | "otherAssignees">,
) {
  if (settledAssigneeId === undefined || source.assignee === undefined) {
    return false;
  }
  if (settledAssigneeId === null) return source.assignee !== null;
  return ![source.assignee, ...(source.otherAssignees ?? [])].some(
    (person) => person?.id === settledAssigneeId,
  );
}

/**
 * A settled item comes back when the source shows a state, priority or
 * assignee other than the ones it had when the user settled it. A settle
 * that didn't know the assignee, or a plugin that doesn't send one, never
 * returns the item for it.
 */
function changedSinceSettled(
  existingWorkItem: LocalWorkItem,
  importedState: LocalWorkItem,
) {
  const reassigned = reassignedSince(
    existingWorkItem.settledAssigneeId,
    importedState,
  );
  return (
    existingWorkItem.status === "settled" &&
    (importedState.sourceStatusKey !==
      existingWorkItem.settledSourceStatusKey ||
      importedState.importedPriority !==
        existingWorkItem.settledImportedPriority ||
      reassigned)
  );
}

/**
 * The synced item archived as missing from sync, or the item itself when it
 * stays: Keep when missing from sync is on, it is archived already, or a
 * write to its source is pending, since a pending move may still be absent
 * from the source's open set.
 */
function archiveAsMissingFromSync(
  workItem: LocalWorkItem,
  pendingWriteItemIds: ReadonlySet<string>,
  now: () => number,
): LocalWorkItem {
  if (
    workItem.source === "manual" ||
    workItem.keepWhenMissingFromSync ||
    workItem.status === "archived" ||
    pendingWriteItemIds.has(workItem._id)
  ) {
    return workItem;
  }
  return {
    ...workItem,
    status: "archived",
    archivedAt: workItem.archivedAt ?? now(),
    archivedByMissingSync: true,
  };
}

/**
 * Archives as missing from sync the backlog items a full sync of the
 * connection reported as context items rather than candidates, in every
 * sync mode (ADR 0037): the source no longer counts them as the user's,
 * such as a parent that only came in with its subitem. Keep when missing
 * from sync protects one. Restore brings one back until the next sync, and
 * a sync that reports it as a candidate brings it back as any missing item.
 */
export function archiveSyncedContextItems(
  state: LocalAppState,
  context: { source: string; connectionId: string; sourceIds: string[] },
  factories: Pick<SyncedWorkItemFactories, "now">,
): { state: LocalAppState; archivedCount: number } {
  if (context.sourceIds.length === 0) return { state, archivedCount: 0 };
  const contextKeys = new Set(
    context.sourceIds.map((sourceId) =>
      getWorkItemSourceKey({
        source: context.source,
        sourceConnectionId: context.connectionId,
        sourceId,
      }),
    ),
  );
  const pendingWriteItemIds = getPendingSourceWriteItemIds(state);
  let archivedCount = 0;
  const workItems = state.workItems.map((workItem) => {
    if (
      !workItem.sourceId ||
      !contextKeys.has(
        getWorkItemSourceKey({ ...workItem, sourceId: workItem.sourceId }),
      )
    )
      return workItem;
    const archived = archiveAsMissingFromSync(
      workItem,
      pendingWriteItemIds,
      factories.now,
    );
    if (archived !== workItem) archivedCount += 1;
    return archived;
  });
  return archivedCount === 0
    ? { state, archivedCount }
    : { state: { ...state, workItems }, archivedCount };
}

export function importSyncedWorkItems(
  state: LocalAppState,
  workItems: BacklogImportCandidate[],
  options:
    | {
        archiveMissingFromConnectionId?: string;
        /**
         * The source ids the sync sent. Only those can be missing from its
         * answer: an item that came in after it asked, such as one an agent
         * just created and refreshed (#1091), stays.
         */
        askedSourceIds?: ReadonlySet<string>;
        /**
         * The `sourceWriteGeneration` when the sync asked the source. Its
         * answer keeps the values of a write the source took since, as it
         * keeps a pending write's.
         */
        sinceGeneration?: number;
      }
    | undefined,
  factories: SyncedWorkItemFactories,
) {
  const uniqueWorkItems = Array.from(
    new Map(
      workItems.map(
        (workItem) => [getWorkItemSourceKey(workItem), workItem] as const,
      ),
    ).values(),
  );
  const result: SyncedWorkItemImportResult = {
    importedCount: 0,
    updatedCount: 0,
    archivedCount: 0,
  };
  const existingItemsByKey = new Map<string, LocalWorkItem>(
    state.workItems
      .filter((workItem): workItem is LocalWorkItem & { sourceId: string } =>
        Boolean(workItem.sourceId),
      )
      .map((workItem) => [getWorkItemSourceKey(workItem), workItem] as const),
  );
  const pendingMoveItemIds = getPendingSourceWriteItemIds(
    state,
    options?.sinceGeneration,
  );
  const importedKeysForConnection = new Set<string>();
  const importedItems: LocalWorkItem[] = [];
  /** Settled items this sync brought back, whose carried subitems return with them. */
  const returnedIds = new Set<string>();
  let nextWorkItems = state.workItems;
  let changedExistingItems = false;

  for (const workItem of uniqueWorkItems) {
    const key = getWorkItemSourceKey(workItem);
    const mappedWorkflowStateId = workItem.state?.trim()
      ? findMappedWorkflowStateId(
          state.workflowStateMappings,
          workItem.source,
          workItem.connectionId,
          normalizeSourceStatusKey(workItem.state),
          workItem.projectName,
        )
      : undefined;
    const existingWorkItem = existingItemsByKey.get(key);
    if (options?.archiveMissingFromConnectionId === workItem.connectionId) {
      importedKeysForConnection.add(key);
    }

    if (existingWorkItem) {
      const mergedWorkItem = mergeSyncedWorkItem(
        existingWorkItem,
        workItem,
        mappedWorkflowStateId,
        factories,
        state.userPreferences.changesEndSnoozeEarly === true,
        pendingMoveItemIds.has(existingWorkItem._id),
        options?.sinceGeneration,
      );
      if (JSON.stringify(mergedWorkItem) === JSON.stringify(existingWorkItem)) {
        continue;
      }
      if (!changedExistingItems) {
        nextWorkItems = [...state.workItems];
        changedExistingItems = true;
      }

      const existingIndex = nextWorkItems.findIndex(
        (candidate) => candidate._id === existingWorkItem._id,
      );
      if (existingIndex >= 0) {
        nextWorkItems[existingIndex] = mergedWorkItem;
        existingItemsByKey.set(key, mergedWorkItem);
      }
      if (
        existingWorkItem.status !== "active" &&
        mergedWorkItem.status === "active" &&
        !isDoneWorkflowState(
          state.workflowStates,
          mergedWorkItem.workflowStateId,
        )
      ) {
        returnedIds.add(mergedWorkItem._id);
      }

      result.updatedCount += 1;
      continue;
    }

    const importedItem = createSyncedWorkItem(
      workItem,
      mappedWorkflowStateId,
      factories.createId,
    );
    existingItemsByKey.set(key, importedItem);
    importedItems.push(importedItem);
    result.importedCount += 1;
  }

  if (returnedIds.size > 0) {
    nextWorkItems = nextWorkItems.map((workItem) =>
      workItem.status !== "active" &&
      workItem.settledWithParentId &&
      returnedIds.has(workItem.settledWithParentId)
        ? {
            ...workItem,
            status: "active" as const,
            settledAt: undefined,
            settleId: undefined,
            settledWithParentId: undefined,
            settledSourceStatusKey: undefined,
            settledImportedPriority: undefined,
            settledAssigneeId: undefined,
            archivedAt: undefined,
            archivedSourceStatusKey: undefined,
            workflowStateId:
              workItem.status === "archived"
                ? workItem.workflowStateIdBeforeClose
                : workItem.workflowStateId,
            workflowStateIdBeforeClose: undefined,
          }
        : workItem,
    );
  }

  if (options?.archiveMissingFromConnectionId) {
    const archiveConnectionId = options.archiveMissingFromConnectionId;
    nextWorkItems = (
      changedExistingItems ? nextWorkItems : [...state.workItems]
    ).map((workItem) => {
      if (
        workItem.sourceConnectionId !== archiveConnectionId ||
        !workItem.sourceId ||
        (options.askedSourceIds &&
          !options.askedSourceIds.has(workItem.sourceId)) ||
        importedKeysForConnection.has(
          getWorkItemSourceKey({
            source: workItem.source,
            sourceId: workItem.sourceId,
            sourceConnectionId: workItem.sourceConnectionId,
          }),
        )
      ) {
        return workItem;
      }
      const archived = archiveAsMissingFromSync(
        workItem,
        pendingMoveItemIds,
        factories.now,
      );
      if (archived !== workItem) {
        result.archivedCount += 1;
        changedExistingItems = true;
      }
      return archived;
    });
  }

  if (importedItems.length === 0 && !changedExistingItems) {
    return { state, result };
  }

  // Items whose source state now maps to a done state close.
  return {
    state: applyWorkflowStateLifecycle(
      state,
      { ...state, workItems: [...importedItems, ...nextWorkItems] },
      factories,
    ),
    result,
  };
}

/**
 * Archives the synced items a sync reports in a done category, such as Azure
 * DevOps Completed or Removed, or Jira Done. This covers active, snoozed and
 * settled items alike, and the subitems a settle carried go with their parent.
 * Done items Ajour has not imported are ignored. Archived items return only
 * when their changed source state maps to an open workflow state. An item
 * whose write the source took after the sync started (`sinceGeneration`)
 * keeps its state, as one with a write waiting does, and so does a parent
 * whose archive would close such a subitem its settle carried.
 */
export function archiveDoneSyncedWorkItems(
  state: LocalAppState,
  doneItems: BacklogDoneWorkItem[],
  factories: SyncedWorkItemFactories,
  options: { sinceGeneration?: number } = {},
): { state: LocalAppState; archivedCount: number } {
  let nextState = state;
  let archivedCount = 0;
  const pendingMoveItemIds = getPendingSourceWriteItemIds(
    state,
    options.sinceGeneration,
  );

  for (const doneItem of doneItems) {
    const key = getWorkItemSourceKey(doneItem);
    const target = nextState.workItems.find(
      (workItem) =>
        workItem.sourceId !== undefined &&
        getWorkItemSourceKey({ ...workItem, sourceId: workItem.sourceId }) ===
          key,
    );
    if (!target) continue;
    // A returned snapshot refreshes the item's persisted age and description,
    // even when it was archived earlier or has a source write pending.
    const doneDescription = doneItem.description;
    const syncedAt = factories.now();
    nextState = {
      ...nextState,
      workItems: nextState.workItems.map((workItem) =>
        workItem._id === target._id
          ? {
              ...workItem,
              sourceSyncedAt: syncedAt,
              labels: pendingMoveItemIds.has(target._id)
                ? workItem.labels
                : doneItem.labels,
              ...(!pendingMoveItemIds.has(target._id)
                ? {
                    assignee: doneItem.assignee,
                    otherAssignees: doneItem.otherAssignees?.length
                      ? doneItem.otherAssignees
                      : undefined,
                    ...(doneItem.assignee === undefined
                      ? { settledAssigneeId: undefined }
                      : {}),
                  }
                : {}),
              ...(doneDescription
                ? reconcileDescription(workItem, doneDescription, syncedAt)
                : {}),
            }
          : workItem,
      ),
    };
    // A parent whose settle carried a protected subitem is protected too:
    // the archive would close that subitem with it.
    if (pendingMoveItemIds.has(target._id)) continue;

    const stateLabel = doneItem.state?.trim();
    const sourceStatusKey = stateLabel
      ? normalizeSourceStatusKey(stateLabel)
      : undefined;
    const mappedWorkflowStateId = findMappedWorkflowStateId(
      nextState.workflowStateMappings,
      target.source,
      target.sourceConnectionId,
      sourceStatusKey,
      target.sourceProjectName,
    );
    // A user who mapped this source state to a state that isn't done keeps
    // the item open there.
    const keepsOpen =
      mappedWorkflowStateId !== undefined &&
      !isDoneWorkflowState(nextState.workflowStates, mappedWorkflowStateId);
    const reopens =
      target.status === "archived" &&
      keepsOpen &&
      (target.archivedByMissingSync ||
        (target.archivedSourceStatusKey !== undefined &&
          sourceStatusKey !== undefined &&
          sourceStatusKey !== target.archivedSourceStatusKey));
    if (target.status === "archived" && !reopens) continue;
    const restored = reopens
      ? restoreBacklogItem(nextState, target._id)
      : nextState;
    const withSourceState = stateLabel
      ? {
          ...restored,
          workItems: restored.workItems.map((workItem) =>
            workItem._id === target._id
              ? {
                  ...workItem,
                  sourceStatusKey,
                  sourceStatusLabel: stateLabel,
                  importedWorkflowStateId: mappedWorkflowStateId,
                  ...(keepsOpen
                    ? {
                        workflowStateId:
                          workItem.workflowStateId ===
                            workItem.importedWorkflowStateId ||
                          workItem.sourceStatusKey !== sourceStatusKey
                            ? mappedWorkflowStateId
                            : workItem.workflowStateId,
                      }
                    : {}),
                }
              : workItem,
          ),
        }
      : restored;
    if (keepsOpen) {
      nextState =
        target.status === "settled" &&
        (sourceStatusKey !== target.settledSourceStatusKey ||
          reassignedSince(target.settledAssigneeId, doneItem))
          ? unsettleBacklogItem(withSourceState, target._id)
          : withSourceState;
      if (reopens || nextState !== withSourceState) {
        nextState = {
          ...nextState,
          workItems: nextState.workItems.map((item) =>
            item._id === target._id
              ? { ...item, returnedAt: factories.now() }
              : item,
          ),
        };
      }
      continue;
    }
    nextState = archiveBacklogItem(withSourceState, target._id, factories);
    archivedCount += 1;
  }

  return { state: nextState, archivedCount };
}

/** The estimates a sync request sent for one item; blank ones absent. */
type SentEstimates = Pick<
  BacklogSyncRequestWorkItem,
  LocalWorkItemEstimateFieldKey
>;

function applySourceFieldUpdateToWorkItem(
  workItem: LocalWorkItem,
  fieldKey: LocalWorkItemEstimateFieldKey,
  update: BacklogSyncFieldUpdate,
  now: () => number,
  sent: SentEstimates | undefined,
): LocalWorkItem {
  const estimateSync: LocalWorkItemEstimateSyncState = {
    ...workItem.estimateSync,
  };
  const currentFieldState = estimateSync[fieldKey];
  const fieldState: LocalWorkItemEstimateFieldState = {
    ...currentFieldState,
  };

  switch (update.status) {
    case "pulled":
      // The user changed the field while the sync ran: both sides changed,
      // so the local value stays for the next upload to find the conflict.
      // The value sent is the request's own when known, a blank one
      // included; else the plugin's echo, which it may leave out.
      if (
        sent
          ? workItem[fieldKey] !== sent[fieldKey]
          : update.localValue !== undefined &&
            workItem[fieldKey] !== update.localValue
      ) {
        fieldState.remoteValue = update.remoteValue;
        return {
          ...workItem,
          estimateSync: { ...estimateSync, [fieldKey]: fieldState },
        };
      }
      fieldState.baselineValue = update.nextBaselineValue ?? update.remoteValue;
      fieldState.remoteValue = update.remoteValue;
      fieldState.resolution = undefined;
      fieldState.conflict = undefined;
      fieldState.error = undefined;
      return {
        ...workItem,
        [fieldKey]: update.remoteValue,
        estimateSync: {
          ...estimateSync,
          [fieldKey]: fieldState,
        },
      };
    case "pushed":
      fieldState.baselineValue = update.nextBaselineValue ?? update.localValue;
      fieldState.remoteValue = update.localValue;
      fieldState.resolution = undefined;
      fieldState.conflict = undefined;
      fieldState.error = undefined;
      return {
        ...workItem,
        estimateSync: {
          ...estimateSync,
          [fieldKey]: fieldState,
        },
      };
    case "noop":
      fieldState.baselineValue = update.nextBaselineValue ?? update.localValue;
      fieldState.remoteValue = update.remoteValue;
      fieldState.resolution = undefined;
      fieldState.conflict = undefined;
      fieldState.error = undefined;
      return {
        ...workItem,
        estimateSync: {
          ...estimateSync,
          [fieldKey]: fieldState,
        },
      };
    case "conflict":
      fieldState.remoteValue = update.remoteValue;
      fieldState.conflict = {
        detectedAt: now(),
        localValue: update.localValue ?? workItem[fieldKey],
        remoteValue: update.remoteValue,
        baselineValue: update.baselineValue ?? currentFieldState?.baselineValue,
      };
      fieldState.error = undefined;
      return {
        ...workItem,
        estimateSync: {
          ...estimateSync,
          [fieldKey]: fieldState,
        },
      };
    case "error":
      fieldState.error = {
        detectedAt: now(),
        message: update.message ?? "Sync failed.",
      };
      return {
        ...workItem,
        estimateSync: {
          ...estimateSync,
          [fieldKey]: fieldState,
        },
      };
  }
}

/**
 * Applies a sync answer's estimate updates. `sent` is the request's items,
 * so a field the user changed while the sync ran keeps their value.
 */
export function applyBacklogSyncWorkItemUpdates(
  state: LocalAppState,
  updates: BacklogSyncWorkItemUpdate[],
  now: () => number,
  sent: readonly BacklogSyncRequestWorkItem[] = [],
): LocalAppState {
  if (updates.length === 0) {
    return state;
  }
  const sentById = new Map(sent.map((item) => [item.localWorkItemId, item]));

  const updatesByWorkItemId = new Map<string, BacklogSyncWorkItemUpdate[]>();
  for (const update of updates) {
    const current = updatesByWorkItemId.get(update.localWorkItemId) ?? [];
    current.push(update);
    updatesByWorkItemId.set(update.localWorkItemId, current);
  }

  return {
    ...state,
    workItems: state.workItems.map((workItem) => {
      const workItemUpdates = updatesByWorkItemId.get(workItem._id);
      if (!workItemUpdates) {
        return workItem;
      }

      let nextWorkItem = workItem;
      for (const update of workItemUpdates) {
        if (update.sourceId !== workItem.sourceId) {
          continue;
        }
        if (update.fields.originalEstimateHours) {
          nextWorkItem = applySourceFieldUpdateToWorkItem(
            nextWorkItem,
            "originalEstimateHours",
            update.fields.originalEstimateHours,
            now,
            sentById.get(workItem._id),
          );
        }
        if (update.fields.remainingEstimateHours) {
          nextWorkItem = applySourceFieldUpdateToWorkItem(
            nextWorkItem,
            "remainingEstimateHours",
            update.fields.remainingEstimateHours,
            now,
            sentById.get(workItem._id),
          );
        }
        if (update.fields.completedEstimateHours) {
          nextWorkItem = applySourceFieldUpdateToWorkItem(
            nextWorkItem,
            "completedEstimateHours",
            update.fields.completedEstimateHours,
            now,
            sentById.get(workItem._id),
          );
        }
      }

      return nextWorkItem;
    }),
  };
}
