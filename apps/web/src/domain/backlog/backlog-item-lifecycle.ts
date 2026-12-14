import {
  BACKLOG_WRITE_LIST_MAX,
  normalizeSourceStatusKey,
  type BacklogLabel,
  type BacklogPerson,
} from "@ajour/shared";
import type {
  LocalAppState,
  LocalPendingSourceWrite,
  LocalWorkItem,
  LocalWorkItemMoveSnapshot,
} from "@/domain/local-state";
import { getPendingSourceWriteItemIds } from "@/domain/local-state";
import {
  getDirectChildWorkItems,
  getWorkItemHierarchy,
  isSubitem,
} from "@/domain/backlog/work-item-hierarchy";
import {
  reorderWorkItems,
  updateWorkItem,
  type WorkItemFactories,
  type WorkItemPatch,
} from "@/domain/backlog/work-item-transitions";
import {
  findMappedWorkflowStateId,
  getFirstDoneWorkflowState,
  isDoneWorkflowState,
  syncImportedWorkflowState,
} from "@/domain/backlog/workflow-states";
import {
  normalizePriorityLevel,
  PRIORITY_LEVELS,
  type PriorityLevel,
} from "@/domain/backlog/priority";
import { orderBacklogItems } from "@/domain/backlog/backlog-view";
import { assignedAfterWrite } from "@/domain/backlog/assignees";
import { saveTimer } from "@/domain/time/timer-transitions";

/**
 * Settle, snooze and their counterparts, from "Backlog sidebar" in
 * docs/agents/ux-spec.md. Terms follow GLOSSARY.md.
 */

/** How long the Undo toast lets the user take back a write to the source. */
const UNDO_WINDOW_MS = 8000;

/** Whether a settle or close also takes the parent's open subitems. */
export interface CloseSubitemsOptions {
  includeSubitems?: boolean;
}

export interface SettleOptions extends CloseSubitemsOptions {
  /**
   * Lets an item already settled be settled again, as Reply and hand back
   * does (#1083): it takes a new settle, so its comment and Undo are its
   * own. Its subitems stay as they are, and a subitem leaves the settle
   * that carried it. An active item settles as usual.
   */
  again?: boolean;
  /**
   * The reply that goes before the settle's write (#1083): the write
   * waits for it (`afterReply`).
   */
  replyId?: string;
}

export interface MoveBacklogItemOptions extends CloseSubitemsOptions {
  orderedIds?: string[];
  /**
   * The source state to write for each moved item, by item id. The item shows
   * it at once, and the write is sent after the Undo window (ADR 0001).
   */
  sourceWrites?: Readonly<Record<string, string>>;
}

function moveSnapshot(item: LocalWorkItem): LocalWorkItemMoveSnapshot {
  return {
    status: item.status,
    workflowStateId: item.workflowStateId,
    workflowStateIdBeforeClose: item.workflowStateIdBeforeClose,
    archivedAt: item.archivedAt,
    archivedByMissingSync: item.archivedByMissingSync,
    archivedSourceStatusKey: item.archivedSourceStatusKey,
    settledAt: item.settledAt,
    settleId: item.settleId,
    settledWithParentId: item.settledWithParentId,
    settledSourceStatusKey: item.settledSourceStatusKey,
    settledImportedPriority: item.settledImportedPriority,
    settledAssigneeId: item.settledAssigneeId,
    returnedAt: item.returnedAt,
    snoozedUntil: item.snoozedUntil,
  };
}

function moveLifecycleSnapshot(item: LocalWorkItem) {
  const { workflowStateId: _workflowStateId, ...lifecycle } =
    moveSnapshot(item);
  return lifecycle;
}

/**
 * What a write keeps of the pending one a new change joins, besides its
 * values and first `previous`. A request on its way still counts. A hold
 * stays while the write carries a held value the change didn't set, since
 * only Sync review approves one. A change that sets them all replaces the
 * held write, which then goes as usual.
 */
function keptMarks(
  pending: LocalPendingSourceWrite | undefined,
  sets: {
    state?: boolean;
    priority?: boolean;
    assignee?: boolean;
    title?: boolean;
    labels?: boolean;
    blockers?: boolean;
  },
): Pick<
  LocalPendingSourceWrite,
  "heldAt" | "priorityInFlight" | "titleInFlight" | "afterReply" | "handBackOf"
> {
  if (!pending) return {};
  const carriesHeldValue =
    (pending.state !== undefined && !sets.state) ||
    (pending.priority !== undefined && !sets.priority) ||
    (pending.assignee !== undefined && !sets.assignee) ||
    (pending.title !== undefined && !sets.title) ||
    (writesLabels(pending) && !sets.labels) ||
    (writesBlockers(pending) && !sets.blockers);
  return {
    ...(pending.heldAt !== undefined && carriesHeldValue
      ? { heldAt: pending.heldAt }
      : {}),
    ...(pending.priorityInFlight !== undefined
      ? { priorityInFlight: pending.priorityInFlight }
      : {}),
    ...(pending.titleInFlight !== undefined
      ? { titleInFlight: pending.titleInFlight }
      : {}),
    // A reply still on its way goes first, whatever joins its write.
    ...(pending.afterReply !== undefined
      ? { afterReply: pending.afterReply }
      : {}),
    // So does the settle a held hand-back belongs to.
    ...(pending.handBackOf !== undefined
      ? { handBackOf: pending.handBackOf }
      : {}),
  };
}

/**
 * Records a source state write on a moved item: the item shows the new source
 * state and its mapping at once, and keeps what it had before, so a failed
 * write puts it back. A write still waiting keeps its first `previous` and
 * its priority, and stays held when that priority is held.
 */
function withMoveSourceWrite(
  state: LocalAppState,
  workItem: LocalWorkItem,
  sourceStatusLabel: string | undefined,
  now?: number,
): LocalWorkItem {
  const sourceStatusKey = sourceStatusLabel
    ? normalizeSourceStatusKey(sourceStatusLabel)
    : undefined;
  if (
    !sourceStatusLabel ||
    workItem.source === "manual" ||
    sourceStatusKey === workItem.sourceStatusKey
  ) {
    return workItem;
  }

  return {
    ...workItem,
    sourceStatusKey,
    sourceStatusLabel,
    importedWorkflowStateId: findMappedWorkflowStateId(
      state.workflowStateMappings,
      workItem.source,
      workItem.sourceConnectionId,
      sourceStatusKey,
      workItem.sourceProjectName,
    ),
    pendingSourceWrite: {
      readyAt: now === undefined ? undefined : now + UNDO_WINDOW_MS,
      state: sourceStatusLabel,
      priority: workItem.pendingSourceWrite?.priority,
      ...withWrittenAssignee(workItem.pendingSourceWrite?.assignee),
      ...withWrittenTitle(workItem.pendingSourceWrite?.title),
      ...waitingLabels(workItem.pendingSourceWrite),
      ...waitingBlockers(workItem.pendingSourceWrite),
      ...keptMarks(workItem.pendingSourceWrite, { state: true }),
      previous: workItem.pendingSourceWrite?.previous ?? {
        sourceStatusKey: workItem.sourceStatusKey,
        sourceStatusLabel: workItem.sourceStatusLabel,
        importedPriority: workItem.importedPriority,
        priority: workItem.priority,
        workflowStateId: workItem.workflowStateId,
        importedWorkflowStateId: workItem.importedWorkflowStateId,
        lifecycle: moveLifecycleSnapshot(workItem),
      },
    },
  };
}

/** How a priority change reaches the source. */
export interface ChangePriorityOptions {
  /**
   * Whether the item's plugin can write to its source. An item it refuses
   * keeps the change in Ajour only, as a move does.
   */
  writesToSource: boolean;
  /**
   * Whether a title in the patch goes to the source too: an agent's title
   * edit, on an item whose plugin writes titles (#1094). Otherwise a title
   * stays in Ajour.
   */
  writesTitleToSource?: boolean;
  now: number;
  /**
   * False for a save with no Undo, such as the editor's: the write may go at
   * once. An earlier action's write still waits for its own Undo window.
   */
  undoWindow?: boolean;
}

/**
 * The priority the source has now. A pending write shows its level on the
 * item at once, but the source keeps the one before until the write lands.
 */
function getSourcePriority(workItem: LocalWorkItem) {
  return workItem.pendingSourceWrite
    ? workItem.pendingSourceWrite.previous.importedPriority
    : workItem.importedPriority;
}

/**
 * The level a write sends so the source ends at `level`. None when the
 * source has it already and no request on its way may still change it:
 * a level that may have landed needs the source's level written after it.
 */
function getWrittenPriority(
  workItem: LocalWorkItem,
  level: PriorityLevel | undefined,
) {
  return level === getSourcePriority(workItem) &&
    workItem.pendingSourceWrite?.priorityInFlight === undefined
    ? undefined
    : level;
}

/**
 * Why the item can't take this priority, or undefined when it can. Plugin
 * levels have no "none", so a synced item whose source has a priority, or
 * may have one from a request on its way, can't go back to No priority.
 */
export function getPriorityRefusal(
  workItem: LocalWorkItem,
  priority: PriorityLevel | undefined,
): string | undefined {
  return priority === undefined &&
    workItem.source !== "manual" &&
    (getSourcePriority(workItem) ??
      workItem.pendingSourceWrite?.priorityInFlight) !== undefined
    ? "Ajour can't clear the priority in its source."
    : undefined;
}

/**
 * Sets a backlog item's priority level, from any surface. A synced item
 * whose plugin can write gets a pending write of the new level, sent after
 * the Undo window like a move (ADR 0001, ADR 0015). The item shows the level
 * at once, as its source's, so a sync after the write keeps following it.
 *
 * The write keeps a pending state and its first `previous`, as a move keeps
 * a pending priority. A level equal to the source's drops the priority from
 * the write, and the whole write when nothing else waits, unless a request
 * on its way may still set another level: the source's level is then
 * written after it. No priority is refused while the source has a priority
 * (`getPriorityRefusal`).
 */
export function changeBacklogItemPriority(
  state: LocalAppState,
  workItemId: string,
  priority: PriorityLevel | undefined,
  options: ChangePriorityOptions,
): LocalAppState {
  return updateOne(state, workItemId, (workItem) => {
    if (
      workItem.priority === priority ||
      getPriorityRefusal(workItem, priority) !== undefined
    ) {
      return workItem;
    }
    return workItem.source === "manual" || !options.writesToSource
      ? { ...workItem, priority }
      : withPriorityWrite(workItem, priority, options);
  });
}

/**
 * Renames a synced item in its source: the item shows the title at once, and
 * its write sends it, joining any write still waiting. A title back at the
 * one the source has leaves the write without one, unless a request on its
 * way may still set another (`titleInFlight`): the source's title is then
 * written after it, as a level is. A failed write puts the source's title
 * back.
 */
export function renameBacklogItemInSource(
  state: LocalAppState,
  workItemId: string,
  title: string,
  { now, undoWindow = true }: Pick<ChangePriorityOptions, "now" | "undoWindow">,
): LocalAppState {
  return updateOne(state, workItemId, (workItem) => {
    const pending = workItem.pendingSourceWrite;
    const sourceTitle =
      pending?.title !== undefined ? pending.previous.title : workItem.title;
    if (workItem.source === "manual" || workItem.title === title) {
      return workItem;
    }
    if (
      title === sourceTitle &&
      pending &&
      pending.titleInFlight === undefined
    ) {
      const { title: _dropped, ...rest } = pending;
      const { title: _previous, ...previous } = rest.previous;
      return {
        ...workItem,
        title,
        pendingSourceWrite: writesAnything(rest)
          ? { ...rest, previous }
          : undefined,
      };
    }
    return {
      ...workItem,
      title,
      pendingSourceWrite: {
        readyAt: undoWindow
          ? now + UNDO_WINDOW_MS
          : Math.max(now, pending?.readyAt ?? now),
        state: pending?.state,
        priority: pending?.priority,
        ...withWrittenAssignee(pending?.assignee),
        title,
        ...waitingLabels(pending),
        ...waitingBlockers(pending),
        // A held write stays held while it carries another held value.
        ...keptMarks(pending, { title: true }),
        previous: {
          ...(pending?.previous ?? {
            sourceStatusKey: workItem.sourceStatusKey,
            sourceStatusLabel: workItem.sourceStatusLabel,
            importedPriority: workItem.importedPriority,
            priority: workItem.priority,
            // As a priority write's: a failure leaves the item settled,
            // snoozed or archived as it is, with what it carried.
            lifecycle: {
              status: workItem.status,
              settledImportedPriority: workItem.settledImportedPriority,
            },
          }),
          title: sourceTitle,
        },
      },
    };
  });
}

/**
 * Updates a backlog item from an edit surface. A priority in the patch goes
 * through `changeBacklogItemPriority`, so every surface writes it to the
 * source the same way. A refused priority refuses the whole patch. A title
 * goes to the source only with `writesTitleToSource`.
 */
export function patchBacklogItem(
  state: LocalAppState,
  workItemId: string,
  patch: WorkItemPatch,
  options: ChangePriorityOptions,
): LocalAppState {
  const target = state.workItems.find(
    (workItem) => workItem._id === workItemId,
  );
  if (!target) return state;
  const priority =
    "priority" in patch ? normalizePriorityLevel(patch.priority) : undefined;
  if (
    "priority" in patch &&
    getPriorityRefusal(target, priority) !== undefined
  ) {
    return state;
  }
  const { priority: _priority, title, ...fields } = patch;
  const renamed =
    title !== undefined && options.writesTitleToSource
      ? renameBacklogItemInSource(state, workItemId, title, options)
      : state;
  const local =
    title !== undefined && !options.writesTitleToSource
      ? { ...fields, title }
      : fields;
  const updated =
    Object.keys(local).length > 0
      ? updateWorkItem(renamed, workItemId, local)
      : renamed;
  return "priority" in patch
    ? changeBacklogItemPriority(updated, workItemId, priority, options)
    : updated;
}

function withPriorityWrite(
  workItem: LocalWorkItem,
  priority: PriorityLevel | undefined,
  { now, undoWindow = true }: ChangePriorityOptions,
): LocalWorkItem {
  const pending = workItem.pendingSourceWrite;
  const writtenPriority = getWrittenPriority(workItem, priority);
  const shown: LocalWorkItem = {
    ...workItem,
    priority,
    importedPriority: priority,
    // A settled item remembers its source priority to notice changes made
    // there. Its own write is not one.
    ...(workItem.status === "settled"
      ? { settledImportedPriority: priority }
      : {}),
  };
  if (
    !writesAnything({
      state: pending?.state,
      priority: writtenPriority,
      assignee: pending?.assignee,
      title: pending?.title,
      ...waitingLabels(pending),
      ...waitingBlockers(pending),
    })
  ) {
    return { ...shown, pendingSourceWrite: undefined };
  }

  const readyAt = undoWindow
    ? now + UNDO_WINDOW_MS
    : Math.max(now, pending?.readyAt ?? now);
  return {
    ...shown,
    pendingSourceWrite: {
      readyAt,
      state: pending?.state,
      priority: writtenPriority,
      ...withWrittenAssignee(pending?.assignee),
      ...withWrittenTitle(pending?.title),
      ...waitingLabels(pending),
      ...waitingBlockers(pending),
      // A held state stays held: the user approves it in Sync review.
      ...keptMarks(pending, { priority: true }),
      previous: pending?.previous ?? {
        sourceStatusKey: workItem.sourceStatusKey,
        sourceStatusLabel: workItem.sourceStatusLabel,
        importedPriority: workItem.importedPriority,
        priority: workItem.priority,
        // Only what this write changed: a failure leaves the item settled,
        // snoozed or archived as it is, and active when a settle came after.
        lifecycle: {
          status: workItem.status,
          settledImportedPriority: workItem.settledImportedPriority,
        },
      },
    },
  };
}

/**
 * Change source state: writes another source state that maps to the same
 * workflow state. The item stays where it is.
 */
export function changeBacklogItemSourceState(
  state: LocalAppState,
  workItemId: string,
  sourceStatusLabel: string,
  now?: number,
): LocalAppState {
  return updateOne(state, workItemId, (workItem) => {
    const next = withMoveSourceWrite(state, workItem, sourceStatusLabel, now);
    return next === workItem
      ? workItem
      : { ...next, workflowStateId: workItem.workflowStateId };
  });
}

/**
 * The subitems a settle or close could take along: direct subitems that are
 * still active. Independently settled and archived subitems keep their state.
 */
export function getOpenSubitems(
  state: LocalAppState,
  workItemId: string,
  _for: "settle" | "close",
): LocalWorkItem[] {
  const target = state.workItems.find(
    (workItem) => workItem._id === workItemId,
  );
  if (!target) return [];
  return getDirectChildWorkItems(target, state.workItems).filter(
    (child) => child.status === "active",
  );
}

/**
 * The done state an item closes into: the one its source state maps to, the
 * done state it is already in, or the workflow's first done state. Callers
 * that honor a mapping to a state that isn't done check that first.
 */
function getClosingWorkflowStateId(
  state: LocalAppState,
  workItem: LocalWorkItem,
) {
  const mapped = findMappedWorkflowStateId(
    state.workflowStateMappings,
    workItem.source,
    workItem.sourceConnectionId,
    workItem.sourceStatusKey,
    workItem.sourceProjectName,
  );
  if (isDoneWorkflowState(state.workflowStates, mapped)) return mapped;
  if (isDoneWorkflowState(state.workflowStates, workItem.workflowStateId)) {
    return workItem.workflowStateId;
  }
  return getFirstDoneWorkflowState(state.workflowStates)?._id;
}

/**
 * Archives an item into a done state. It remembers the state it left, so a
 * reopen puts it back, and its source state, so a sync can tell when someone
 * reopened it in the source.
 */
function closeWorkItem(
  workItem: LocalWorkItem,
  doneStateId: string | undefined,
  states: LocalAppState["workflowStates"],
  now: number,
): LocalWorkItem {
  return {
    ...workItem,
    status: "archived",
    archivedAt: now,
    archivedByMissingSync: false,
    archivedSourceStatusKey: workItem.sourceStatusKey,
    workflowStateId: doneStateId ?? workItem.workflowStateId,
    workflowStateIdBeforeClose: isDoneWorkflowState(
      states,
      workItem.workflowStateId,
    )
      ? workItem.workflowStateIdBeforeClose
      : workItem.workflowStateId,
    settledAt: undefined,
    settledSourceStatusKey: undefined,
    settledImportedPriority: undefined,
    settledAssigneeId: undefined,
    snoozedUntil: undefined,
    returnedAt: undefined,
  };
}

/** Stops and saves the running entries on these items. */
function saveRunningEntries(
  state: LocalAppState,
  workItemIds: ReadonlySet<string>,
  factories: WorkItemFactories,
) {
  return state.timers
    .filter((timer) => timer.workItemId && workItemIds.has(timer.workItemId))
    .reduce(
      (current, timer) => saveTimer(current, timer._id, factories),
      state,
    );
}

/**
 * Applies the done rules after settings, mapping or source changes. Every
 * open item in a done state closes, including items reactivated without a
 * workflow change, with its running entry saved.
 * Archived items keep their done state: a mapping edit never reopens history.
 */
export function applyWorkflowStateLifecycle(
  previous: LocalAppState,
  next: LocalAppState,
  factories: WorkItemFactories,
): LocalAppState {
  if (previous === next) return next;

  const previousById = new Map(
    previous.workItems.map((workItem) => [workItem._id, workItem]),
  );
  const closingIds = new Set(
    next.workItems
      .filter(
        (workItem) =>
          workItem.status !== "archived" &&
          isDoneWorkflowState(next.workflowStates, workItem.workflowStateId),
      )
      .map((workItem) => workItem._id),
  );
  if (closingIds.size === 0) return next;

  const now = factories.now();
  const saved = saveRunningEntries(next, closingIds, factories);
  return {
    ...saved,
    workItems: saved.workItems.map((workItem) => {
      if (!closingIds.has(workItem._id)) return workItem;
      const before = previousById.get(workItem._id);
      const previousStateId =
        before?.status === "archived"
          ? (before.workflowStateIdBeforeClose ??
            (before.archivedByMissingSync ? before.workflowStateId : undefined))
          : before?.workflowStateId;
      return {
        ...closeWorkItem(
          workItem,
          workItem.workflowStateId,
          next.workflowStates,
          now,
        ),
        workflowStateIdBeforeClose:
          isDoneWorkflowState(previous.workflowStates, previousStateId) ||
          isDoneWorkflowState(next.workflowStates, previousStateId)
            ? undefined
            : previousStateId,
      };
    }),
  };
}

/**
 * Moves a backlog item to a workflow state. Only done states change its
 * lifecycle: moving into one closes the item, archiving it with its running
 * entry stopped and saved, and moving out of one reopens it with the subitems
 * that closed with it. Moving between other states leaves an active or settled
 * item as it is.
 *
 * `includeSubitems` closes the parent's open subitems along with it.
 */
export function moveBacklogItemToState(
  state: LocalAppState,
  workItemId: string,
  workflowStateId: string | undefined,
  factories: WorkItemFactories,
  options: MoveBacklogItemOptions = {},
): LocalAppState {
  const target = state.workItems.find(
    (workItem) => workItem._id === workItemId,
  );
  const destination = state.workflowStates.find(
    (candidate) => candidate._id === workflowStateId,
  );
  if (
    !target ||
    (workflowStateId !== undefined && !destination) ||
    target.workflowStateId === workflowStateId
  ) {
    return state;
  }

  const moved = moveWithoutWrites(
    state,
    workItemId,
    workflowStateId,
    factories,
    options,
  );
  const writes = options.sourceWrites ?? {};
  if (Object.keys(writes).length === 0)
    return options.orderedIds
      ? reorderWorkItems(moved, options.orderedIds)
      : moved;

  const writtenState = {
    ...moved,
    workItems: moved.workItems.map((workItem) => {
      const label = writes[workItem._id];
      if (!label) return workItem;
      const before = state.workItems.find(
        (candidate) => candidate._id === workItem._id,
      );
      const written = withMoveSourceWrite(
        state,
        workItem,
        label,
        factories.now(),
      );
      if (written === workItem || !written.pendingSourceWrite || !before) {
        return written;
      }
      const hasWorkflowRecovery =
        workItem.pendingSourceWrite &&
        (workItem.pendingSourceWrite.state !== undefined ||
          "workflowStateId" in workItem.pendingSourceWrite.previous);
      // A failed write goes back to where the item was before this move.
      return {
        ...written,
        archivedSourceStatusKey:
          written.status === "archived"
            ? written.sourceStatusKey
            : written.archivedSourceStatusKey,
        pendingSourceWrite: {
          ...written.pendingSourceWrite,
          previous: {
            ...written.pendingSourceWrite.previous,
            workflowStateId: hasWorkflowRecovery
              ? workItem.pendingSourceWrite!.previous.workflowStateId
              : before.workflowStateId,
            importedWorkflowStateId: hasWorkflowRecovery
              ? workItem.pendingSourceWrite!.previous.importedWorkflowStateId
              : before.importedWorkflowStateId,
            lifecycle: joinedLifecycle(
              workItem.pendingSourceWrite?.previous.lifecycle,
              before,
            ),
            carriedChildren: state.workItems.flatMap((child) => {
              const item = moved.workItems.find(
                (item) => item._id === child._id,
              );
              const previous =
                before.pendingSourceWrite?.previous.carriedChildren?.find(
                  (record) => record.id === child._id,
                );
              if (
                !item ||
                (!previous &&
                  child.settledWithParentId !== workItem._id &&
                  item.settledWithParentId !== workItem._id)
              )
                return [];
              return [
                {
                  id: child._id,
                  before: previous?.before ?? moveSnapshot(child),
                  after: moveSnapshot(item),
                },
              ];
            }),
          },
        },
      };
    }),
  };
  // Children receive their own source writes in this same pass. Record their
  // final optimistic lifecycle, including the written archive source state.
  const recoveryState = {
    ...writtenState,
    workItems: writtenState.workItems.map((item) => {
      const write = item.pendingSourceWrite;
      if (!write?.previous.carriedChildren?.length) return item;
      return {
        ...item,
        pendingSourceWrite: {
          ...write,
          previous: {
            ...write.previous,
            carriedChildren: write.previous.carriedChildren.map((child) => {
              const current = writtenState.workItems.find(
                (item) => item._id === child.id,
              );
              return current
                ? { ...child, after: moveSnapshot(current) }
                : child;
            }),
          },
        },
      };
    }),
  };
  if (!options.orderedIds) return recoveryState;
  const reordered = reorderWorkItems(recoveryState, options.orderedIds);
  const pending = reordered.workItems.find(
    (item) => item._id === workItemId,
  )?.pendingSourceWrite;
  if (!pending) return reordered;
  // Coalesced moves keep the original order while retaining unrelated edits.
  const baseline = restoreSourceWriteOrder(
    state,
    target.pendingSourceWrite?.previous.workItemOrder,
  );
  const before = baseline.workItems.map((item) => item._id);
  const after = reordered.workItems.map((item) => item._id);
  const changedIds = new Set(before.filter((id, index) => after[index] !== id));
  return updateOne(reordered, workItemId, (item) => ({
    ...item,
    pendingSourceWrite: {
      ...pending,
      previous: {
        ...pending.previous,
        workItemOrder: changedIds.size
          ? {
              before: before.filter((id) => changedIds.has(id)),
              after: after.filter((id) => changedIds.has(id)),
            }
          : undefined,
      },
    },
  }));
}

/**
 * The lifecycle a move's failed write puts back: what a write it joined
 * recorded first, completed with the item before the move. A priority
 * write records only the status and settle priority, so a move that closes
 * a settled item still gets its settle back. When the item left that
 * status since, its fields belong to another lifecycle and stay out.
 */
function joinedLifecycle(
  recorded: LocalPendingSourceWrite["previous"]["lifecycle"],
  before: LocalWorkItem,
): LocalPendingSourceWrite["previous"]["lifecycle"] {
  return recorded && recorded.status !== before.status
    ? recorded
    : { ...moveLifecycleSnapshot(before), ...recorded };
}

/** Restores only the drag's changed slots, preserving new items and later edits. */
function restoreSourceWriteOrder(
  state: LocalAppState,
  order: LocalPendingSourceWrite["previous"]["workItemOrder"],
): LocalAppState {
  if (!order) return state;
  const affectedIds = new Set(order.after);
  const current = state.workItems
    .filter((item) => affectedIds.has(item._id))
    .map((item) => item._id);
  const existingIds = new Set(current);
  const expected = order.after.filter((id) => existingIds.has(id));
  if (current.some((id, index) => id !== expected[index])) return state;
  return reorderWorkItems(
    state,
    order.before.filter((id) => existingIds.has(id)),
  );
}

function moveWithoutWrites(
  state: LocalAppState,
  workItemId: string,
  workflowStateId: string | undefined,
  factories: WorkItemFactories,
  options: CloseSubitemsOptions,
): LocalAppState {
  const target = state.workItems.find(
    (workItem) => workItem._id === workItemId,
  )!;
  const destination = state.workflowStates.find(
    (candidate) => candidate._id === workflowStateId,
  )!;

  if (destination?.done) {
    if (target.status === "archived") {
      return updateOne(state, workItemId, (workItem) => ({
        ...workItem,
        workflowStateId,
      }));
    }

    const carriedIds = new Set(
      options.includeSubitems
        ? getOpenSubitems(state, workItemId, "close").map((child) => child._id)
        : [],
    );
    const now = factories.now();
    const saved = saveRunningEntries(
      state,
      new Set([workItemId, ...carriedIds]),
      factories,
    );
    return {
      ...saved,
      workItems: saved.workItems.map((workItem) => {
        if (workItem._id === workItemId) {
          return closeWorkItem(
            workItem,
            workflowStateId,
            state.workflowStates,
            now,
          );
        }
        return carriedIds.has(workItem._id)
          ? {
              ...closeWorkItem(
                workItem,
                workflowStateId,
                state.workflowStates,
                now,
              ),
              settledWithParentId: workItemId,
            }
          : workItem;
      }),
    };
  }

  if (target.status === "archived") {
    const reopened = reactivate(state, workItemId, "archived");
    return updateOne(reopened, workItemId, (workItem) => ({
      ...workItem,
      workflowStateId,
      workflowStateIdBeforeClose: undefined,
    }));
  }

  return updateOne(state, workItemId, (workItem) => ({
    ...workItem,
    workflowStateId,
  }));
}

/** What the settle dialog or a settle rule asks to change in the source. */
export interface BacklogSettleChange {
  state?: { name: string; done: boolean };
  priority?: PriorityLevel;
  /** The person to assign the item to, or null to unassign it. */
  assignee?: BacklogPerson | null;
  /** Labels to add and remove by name, as a hand-back does (#1082). */
  addLabels?: readonly string[];
  removeLabels?: readonly string[];
  /** Blockers to link and unlink by source id, as an agent does (#1093). */
  addBlockedBy?: readonly string[];
  removeBlockedBy?: readonly string[];
}

/** A write's assignee, when it has one: null unassigns. */
function withWrittenAssignee(
  assignee: BacklogPerson | null | undefined,
): Pick<LocalPendingSourceWrite, "assignee"> {
  return assignee === undefined ? {} : { assignee };
}

/** Whether a write still has a value to send. */
function writesAnything(
  write: Pick<
    LocalPendingSourceWrite,
    | "state"
    | "priority"
    | "assignee"
    | "title"
    | "addLabels"
    | "removeLabels"
    | "addBlockedBy"
    | "removeBlockedBy"
  >,
) {
  return (
    write.state !== undefined ||
    write.priority !== undefined ||
    write.assignee !== undefined ||
    write.title !== undefined ||
    writesLabels(write) ||
    writesBlockers(write)
  );
}

type BlockerWrite = Pick<
  LocalPendingSourceWrite,
  "addBlockedBy" | "removeBlockedBy"
>;
type LabelWrite = Pick<LocalPendingSourceWrite, "addLabels" | "removeLabels">;

/** Whether a write links or unlinks any blocker. */
export function writesBlockers(write: BlockerWrite) {
  return Boolean(write.addBlockedBy?.length || write.removeBlockedBy?.length);
}

/** A write's blocker changes, when it has any. */
function withWrittenBlockers(write: BlockerWrite | undefined): BlockerWrite {
  return {
    ...(write?.addBlockedBy?.length
      ? { addBlockedBy: write.addBlockedBy }
      : {}),
    ...(write?.removeBlockedBy?.length
      ? { removeBlockedBy: write.removeBlockedBy }
      : {}),
  };
}

/**
 * The blockers a change links and unlinks, and the links the item shows
 * once they are written. Every id given is written, even one the item
 * already shows or lacks: Ajour's copy can lag the tracker, after a write
 * the tracker took in part or a change made there, and the plugin reads the
 * links afresh and skips those already as asked. An item whose links aren't
 * known shows none.
 */
function blockerChangeOf(
  workItem: LocalWorkItem,
  change: Pick<BacklogSettleChange, "addBlockedBy" | "removeBlockedBy">,
) {
  const known = workItem.blockedBy;
  const add = [...new Set(change.addBlockedBy ?? [])];
  const remove = [...new Set(change.removeBlockedBy ?? [])].filter(
    (id) => !add.includes(id),
  );
  if (add.length === 0 && remove.length === 0) return undefined;
  const shown = known && [
    ...known.filter((id) => !remove.includes(id) && !add.includes(id)),
    ...add,
  ];
  return { add, remove, shown };
}

/** What a write adds to and removes from one list: labels or blockers. */
interface ListIntents {
  add: readonly string[];
  remove: readonly string[];
}

/**
 * The key a list compares its values by: blocker ids as they are, label
 * names without case, as both trackers compare them (#1093).
 */
type ValueKey = (value: string) => string;
const blockerKey: ValueKey = (id) => id;
const labelKey: ValueKey = (name) => name.toLowerCase();

/** Whether `values` has `value`, by `key`. */
function hasValue(values: readonly string[], value: string, key: ValueKey) {
  const wanted = key(value);
  return values.some((candidate) => key(candidate) === wanted);
}

/** Each value once, by `key`: the first spelling stays. */
function uniqueValues(values: readonly string[], key: ValueKey) {
  return values.filter(
    (value, index) =>
      values.findIndex((other) => key(other) === key(value)) === index,
  );
}

const blockerIntents = (write: BlockerWrite | undefined): ListIntents => ({
  add: write?.addBlockedBy ?? [],
  remove: write?.removeBlockedBy ?? [],
});

const labelIntents = (write: LabelWrite | undefined): ListIntents => ({
  add: write?.addLabels ?? [],
  remove: write?.removeLabels ?? [],
});

/**
 * A waiting write's blocker changes, when it has any: every one still to
 * reach the source, those on their way included. The saved write keeps a
 * sent value until the source takes it, so a write on its way when Ajour
 * quit goes again at the next launch, and the plugin skips links already
 * as asked (#1093). The queue sends one write at a time, so a change made
 * while one is on its way goes in the next.
 */
function waitingBlockers(
  pending: LocalPendingSourceWrite | undefined,
): BlockerWrite {
  return withWrittenBlockers(pending);
}

/** A waiting write's label changes, when it has any, as `waitingBlockers`. */
function waitingLabels(
  pending: LocalPendingSourceWrite | undefined,
): LabelWrite {
  return withWrittenLabels(pending);
}

/**
 * Joins a change's adds and removes to a waiting write's by the last intent
 * for each value: the change's add or remove replaces the write's for that
 * value, and nothing drops (#1093). The plugin reads the item afresh and
 * skips what is already as asked, so the unlink of a link never made
 * changes nothing, and the unlink of one the item had still reaches it.
 */
function joinIntents(
  pending: ListIntents,
  change: ListIntents,
  key: ValueKey,
): ListIntents {
  return {
    add: [
      ...pending.add.filter((value) => !hasValue(change.remove, value, key)),
      ...change.add.filter((value) => !hasValue(pending.add, value, key)),
    ],
    remove: [
      ...pending.remove.filter((value) => !hasValue(change.add, value, key)),
      ...change.remove.filter((value) => !hasValue(pending.remove, value, key)),
    ],
  };
}

/**
 * Whether a held write keeps a value the change doesn't reverse. The user
 * approves a held value only in Sync review, so while one stays, the write
 * stays held, with the change in it. A change that reverses every held
 * value lifts the hold: what goes is then only the agent's last intent.
 */
function keepsHeldIntents(
  pending: LocalPendingSourceWrite | undefined,
  waiting: ListIntents,
  change: ListIntents,
  key: ValueKey,
) {
  if (pending?.heldAt === undefined) return false;
  return (
    waiting.add.some((value) => !hasValue(change.remove, value, key)) ||
    waiting.remove.some((value) => !hasValue(change.add, value, key))
  );
}

/** Joins a change's blockers to a waiting write's, by the last intent. */
function joinBlockerWrites(
  waiting: BlockerWrite,
  change: ListIntents,
): BlockerWrite {
  const joined = joinIntents(blockerIntents(waiting), change, blockerKey);
  return withWrittenBlockers({
    addBlockedBy: [...joined.add],
    removeBlockedBy: [...joined.remove],
  });
}

/**
 * What a newer write still has to send of a list once the source took a
 * sent one: each value the sent write asked the same way is now as asked.
 */
function withoutLanded(
  current: ListIntents,
  landed: ListIntents,
  key: ValueKey,
): ListIntents {
  return {
    add: current.add.filter((value) => !hasValue(landed.add, value, key)),
    remove: current.remove.filter(
      (value) => !hasValue(landed.remove, value, key),
    ),
  };
}

/**
 * A newer write's lists once the source took the sent write: the labels
 * and links the sent write had stay in the newer write until then, so
 * none is lost if Ajour quits, and only the newer ones go next.
 */
function withoutLandedLists(
  current: LocalPendingSourceWrite,
  sent: LocalPendingSourceWrite,
): LocalPendingSourceWrite {
  const labels = withoutLanded(
    labelIntents(current),
    labelIntents(sent),
    labelKey,
  );
  const blockers = withoutLanded(
    blockerIntents(current),
    blockerIntents(sent),
    blockerKey,
  );
  const {
    addLabels: _addLabels,
    removeLabels: _removeLabels,
    addBlockedBy: _addBlockedBy,
    removeBlockedBy: _removeBlockedBy,
    ...rest
  } = current;
  return {
    ...rest,
    ...withWrittenLabels({
      addLabels: [...labels.add],
      removeLabels: [...labels.remove],
    }),
    ...withWrittenBlockers({
      addBlockedBy: [...blockers.add],
      removeBlockedBy: [...blockers.remove],
    }),
  };
}

/** Whether a write adds or removes any label. */
export function writesLabels(
  write: Pick<LocalPendingSourceWrite, "addLabels" | "removeLabels">,
) {
  return Boolean(write.addLabels?.length || write.removeLabels?.length);
}

/** A write's label changes, when it has any. */
function withWrittenLabels(
  write:
    Pick<LocalPendingSourceWrite, "addLabels" | "removeLabels"> | undefined,
): Pick<LocalPendingSourceWrite, "addLabels" | "removeLabels"> {
  return {
    ...(write?.addLabels?.length ? { addLabels: write.addLabels } : {}),
    ...(write?.removeLabels?.length
      ? { removeLabels: write.removeLabels }
      : {}),
  };
}

/**
 * The labels a change adds and removes that differ from the item's, and
 * the labels the item shows once they are written. An item whose labels
 * aren't known writes every name given and shows none.
 */
function labelChangeOf(
  workItem: LocalWorkItem,
  change: Pick<BacklogSettleChange, "addLabels" | "removeLabels">,
) {
  const known = workItem.labels?.map((label) => label.name);
  const add = uniqueValues(change.addLabels ?? [], labelKey).filter(
    (name) => !known || !hasValue(known, name, labelKey),
  );
  const remove = uniqueValues(change.removeLabels ?? [], labelKey).filter(
    (name) =>
      (known === undefined || hasValue(known, name, labelKey)) &&
      !hasValue(add, name, labelKey),
  );
  if (add.length === 0 && remove.length === 0) return undefined;
  const shown: BacklogLabel[] | undefined = workItem.labels && [
    ...workItem.labels.filter(
      (label) => !hasValue(remove, label.name, labelKey),
    ),
    ...add.map((name) => ({ name })),
  ];
  return { add, remove, shown };
}

/** Joins a change's labels to a waiting write's, by the last intent. */
function joinLabelWrites(waiting: LabelWrite, change: ListIntents): LabelWrite {
  const joined = joinIntents(labelIntents(waiting), change, labelKey);
  return withWrittenLabels({
    addLabels: [...joined.add],
    removeLabels: [...joined.remove],
  });
}

/** Two label lists name the same labels in the same order. */
function sameNames(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
) {
  return (left ?? []).join("\n") === (right ?? []).join("\n");
}

/** A write's title, when it renames the item. */
function withWrittenTitle(
  title: string | undefined,
): Pick<LocalPendingSourceWrite, "title"> {
  return title === undefined ? {} : { title };
}

/** The id a write sends for its assignee, or undefined when it has none. */
function writtenAssigneeId(write: LocalPendingSourceWrite | undefined) {
  return write?.assignee === undefined
    ? undefined
    : (write.assignee?.id ?? null);
}

/** Only source state or imported priority changes can end a snooze early. */
export function sourceChangeSnooze(
  previous: LocalWorkItem,
  incoming: LocalWorkItem,
  enabled: boolean,
  now: number,
): Partial<Pick<LocalWorkItem, "snoozedUntil" | "returnedAt">> {
  if (
    !enabled ||
    previous.source === "manual" ||
    previous.status !== "active" ||
    previous.pendingSourceWrite ||
    (previous.snoozedUntil ?? 0) <= now ||
    (previous.sourceStatusKey === incoming.sourceStatusKey &&
      previous.importedPriority === incoming.importedPriority)
  )
    return {};
  return { snoozedUntil: undefined, returnedAt: now };
}

/**
 * What a settle changes in the source: the state and level that differ from
 * the item's, which the item shows at once, and the write left to send.
 */
interface SettleSourceChange {
  state?: string;
  priority?: PriorityLevel;
  assignee?: BacklogPerson | null;
  /** The labels the item shows once its label changes are written. */
  labels?: BacklogLabel[];
  /** The blockers the item shows once its blocker changes are written. */
  blockedBy?: string[];
  /** Undefined when the source already has every value. */
  write?: Omit<LocalPendingSourceWrite, "readyAt">;
}

/** The item's assignees, which a failed write that assigns puts back. */
function assigneesOf(workItem: LocalWorkItem) {
  return {
    assignee: workItem.assignee,
    ...(workItem.otherAssignees
      ? { otherAssignees: workItem.otherAssignees }
      : {}),
  };
}

/**
 * Keeps only the fields that differ from the item's values, or returns
 * undefined when none do. A level is written only when it differs from the
 * source's, so the source's own level takes a pending priority back, as any
 * priority change does. A write still waiting, such as a priority change's,
 * keeps what it has to send and its first `previous`, so the settle never
 * drops it.
 */
function getSourceWrite(
  workItem: LocalWorkItem,
  change: BacklogSettleChange | undefined,
): SettleSourceChange | undefined {
  if (!change || workItem.source === "manual") return undefined;

  const state =
    change.state &&
    normalizeSourceStatusKey(change.state.name) !== workItem.sourceStatusKey
      ? change.state.name
      : undefined;
  const priority =
    change.priority !== undefined &&
    change.priority !== workItem.importedPriority
      ? change.priority
      : undefined;
  // An item whose assignee isn't known yet writes whoever the user picked.
  const assignee =
    change.assignee !== undefined &&
    (workItem.assignee === undefined ||
      (workItem.assignee?.id ?? null) !== (change.assignee?.id ?? null))
      ? change.assignee
      : undefined;
  const labelChange = labelChangeOf(workItem, change);
  const blockerChange = blockerChangeOf(workItem, change);
  if (
    state === undefined &&
    priority === undefined &&
    assignee === undefined &&
    labelChange === undefined &&
    blockerChange === undefined
  )
    return undefined;
  const labels = labelChange?.shown;
  const blockedBy = blockerChange?.shown;

  const pending = workItem.pendingSourceWrite;
  const waitingLabelWrite = waitingLabels(pending);
  const waitingBlockerWrite = waitingBlockers(pending);
  const writtenLabels = labelChange
    ? joinLabelWrites(waitingLabelWrite, labelChange)
    : waitingLabelWrite;
  const writtenBlockers = blockerChange
    ? joinBlockerWrites(waitingBlockerWrite, blockerChange)
    : waitingBlockerWrite;
  const writtenState = state ?? pending?.state;
  const writtenPriority =
    priority === undefined
      ? pending?.priority
      : getWrittenPriority(workItem, priority);
  const writtenAssignee = assignee !== undefined ? assignee : pending?.assignee;
  if (
    !writesAnything({
      state: writtenState,
      priority: writtenPriority,
      assignee: writtenAssignee,
      title: pending?.title,
      ...writtenLabels,
      ...writtenBlockers,
    })
  ) {
    return { state, priority, labels, blockedBy };
  }

  if (pending) {
    // A failed write puts back the assignee and labels the item had before.
    const firstAssignee = {
      ...(assignee !== undefined && pending.assignee === undefined
        ? assigneesOf(workItem)
        : {}),
      ...(labelChange && !writesLabels(pending)
        ? { labels: workItem.labels }
        : {}),
      ...(blockerChange && !writesBlockers(pending)
        ? { blockedBy: workItem.blockedBy }
        : {}),
    };
    return {
      state,
      priority,
      assignee,
      labels,
      blockedBy,
      write: {
        state: writtenState,
        priority: writtenPriority,
        ...withWrittenAssignee(writtenAssignee),
        ...withWrittenTitle(pending.title),
        ...writtenLabels,
        ...writtenBlockers,
        ...keptMarks(pending, {
          state: state !== undefined,
          priority: priority !== undefined,
          assignee: assignee !== undefined,
          labels:
            labelChange !== undefined &&
            !keepsHeldIntents(
              pending,
              labelIntents(waitingLabelWrite),
              labelChange,
              labelKey,
            ),
          blockers:
            blockerChange !== undefined &&
            !keepsHeldIntents(
              pending,
              blockerIntents(waitingBlockerWrite),
              blockerChange,
              blockerKey,
            ),
        }),
        // A failed state write puts the item back in the state it left.
        previous:
          state !== undefined && !("workflowStateId" in pending.previous)
            ? {
                ...pending.previous,
                ...firstAssignee,
                workflowStateId: workItem.workflowStateId,
                importedWorkflowStateId: workItem.importedWorkflowStateId,
              }
            : { ...pending.previous, ...firstAssignee },
      },
    };
  }

  return {
    state,
    priority,
    assignee,
    labels,
    blockedBy,
    write: {
      state,
      priority: writtenPriority,
      ...withWrittenAssignee(assignee),
      ...writtenLabels,
      ...writtenBlockers,
      previous: {
        sourceStatusKey: workItem.sourceStatusKey,
        sourceStatusLabel: workItem.sourceStatusLabel,
        importedPriority: workItem.importedPriority,
        priority: workItem.priority,
        ...(assignee !== undefined ? assigneesOf(workItem) : {}),
        ...(labelChange ? { labels: workItem.labels } : {}),
        ...(blockerChange ? { blockedBy: workItem.blockedBy } : {}),
        ...(state !== undefined
          ? {
              workflowStateId: workItem.workflowStateId,
              importedWorkflowStateId: workItem.importedWorkflowStateId,
            }
          : {}),
      },
    },
  };
}

function getSettleWorkflowStateId(
  state: LocalAppState,
  workItem: LocalWorkItem,
  change?: BacklogSettleChange,
) {
  return change?.state
    ? findMappedWorkflowStateId(
        state.workflowStateMappings,
        workItem.source,
        workItem.sourceConnectionId,
        normalizeSourceStatusKey(change.state.name),
        workItem.sourceProjectName,
      )
    : undefined;
}

/** The dialog's archive warning follows the same mapping as the transition. */
export function settleArchivesWorkItem(
  state: LocalAppState,
  workItem: LocalWorkItem,
  change?: BacklogSettleChange,
) {
  return (
    workItem.source === "manual" ||
    isDoneWorkflowState(
      state.workflowStates,
      getSettleWorkflowStateId(state, workItem, change),
    )
  );
}

/**
 * Settles a backlog item. A manual item becomes archived. A synced item becomes
 * settled and remembers its source state and priority, so a later sync can tell
 * when someone changed it in the source.
 *
 * `change` sets a new state, priority or both in the source. Only the fields
 * that differ are kept, as a pending write that is sent after the Undo window.
 * The item shows the new values at once. A source state mapped to Done archives
 * the item instead.
 *
 * `includeSubitems` settles the parent's active subitems along with it, and
 * Undo or a reopen brings them back together. A running entry on a settled
 * item is stopped and saved first. An archived item moves into a done state.
 * `again` settles a settled item anew, with a new settle id.
 */
export function settleBacklogItem(
  state: LocalAppState,
  workItemId: string,
  factories: WorkItemFactories,
  change?: BacklogSettleChange,
  options: SettleOptions = {},
): LocalAppState {
  const target = state.workItems.find(
    (workItem) => workItem._id === workItemId,
  );
  const settles =
    target?.status === "active" ||
    (options.again === true && target?.status === "settled");
  if (!target || !settles) {
    return state;
  }

  const sourceChange = getSourceWrite(target, change);
  const again = target.status === "settled";
  const sourceWrite: LocalPendingSourceWrite | undefined = sourceChange?.write
    ? {
        ...sourceChange.write,
        readyAt: factories.now() + UNDO_WINDOW_MS,
        ...(options.replyId !== undefined
          ? { afterReply: options.replyId }
          : {}),
        // Settled again, a failed write puts back the settle the item had,
        // not the item to active (ADR 0001). A write still waiting, such
        // as a priority change's, recorded only part of it: the rest comes
        // from the item now.
        ...(again
          ? {
              previous: {
                ...sourceChange.write.previous,
                lifecycle: joinedLifecycle(
                  target.pendingSourceWrite?.previous.lifecycle,
                  target,
                ),
              },
            }
          : {}),
      }
    : undefined;
  const selectedWorkflowStateId = getSettleWorkflowStateId(
    state,
    target,
    change,
  );
  const archives = settleArchivesWorkItem(state, target, change);

  const now = factories.now();
  const carriedIds = new Set(
    options.includeSubitems && target.status === "active"
      ? getOpenSubitems(state, workItemId, "settle").map((child) => child._id)
      : [],
  );
  const saved = saveRunningEntries(
    state,
    new Set([workItemId, ...carriedIds]),
    factories,
  );
  // A snooze ends with the settle, so the item never comes back as returned.
  // Each settle has its own id; a later archive keeps it.
  const settle = (workItem: LocalWorkItem): LocalWorkItem =>
    archives
      ? {
          ...closeWorkItem(
            workItem,
            selectedWorkflowStateId ??
              getClosingWorkflowStateId(state, workItem),
            state.workflowStates,
            now,
          ),
          settleId: factories.createId("settle"),
        }
      : {
          ...workItem,
          status: "settled",
          settledAt: now,
          settleId: factories.createId("settle"),
          settledSourceStatusKey: workItem.sourceStatusKey,
          settledImportedPriority: workItem.importedPriority,
          settledAssigneeId:
            workItem.assignee === undefined
              ? undefined
              : (workItem.assignee?.id ?? null),
          snoozedUntil: undefined,
          returnedAt: undefined,
        };

  return {
    ...saved,
    workItems: saved.workItems.map((workItem) => {
      if (workItem._id === workItemId) {
        const written = sourceChange
          ? withSourceWrite(workItem, sourceChange, sourceWrite)
          : workItem;
        // Only a state the settle writes moves the item: a pending move's
        // state keeps the workflow state it already set. A subitem settled
        // on its own leaves its parent's settle, so unsettling the parent
        // leaves it in its own.
        return {
          ...settle(
            sourceChange?.state !== undefined
              ? {
                  ...written,
                  importedWorkflowStateId: selectedWorkflowStateId,
                  workflowStateId: archives
                    ? written.workflowStateId
                    : selectedWorkflowStateId,
                }
              : written,
          ),
          settledWithParentId: undefined,
        };
      }

      return carriedIds.has(workItem._id)
        ? { ...settle(workItem), settledWithParentId: workItemId }
        : workItem;
    }),
  };
}

/**
 * Writes labels, an assignee or a source state to a synced item's source
 * without settling it, as an agent's change of who has the item does
 * (#1085). The item shows the new values at once, and keeps a pending
 * write of what differs, ready after the Undo window like any other write
 * (an agent's goes at once: `readySourceWritesNow`). A new source state
 * takes its mapping as the imported workflow state; the item stays in its
 * workflow state until a sync or the user moves it. Nothing changes for a
 * manual or archived item, or when the source already has every value.
 */
export function writeBacklogItemToSource(
  state: LocalAppState,
  workItemId: string,
  change: Pick<
    BacklogSettleChange,
    | "state"
    | "assignee"
    | "addLabels"
    | "removeLabels"
    | "addBlockedBy"
    | "removeBlockedBy"
  >,
  now: number,
): LocalAppState {
  return updateOne(state, workItemId, (workItem) => {
    if (workItem.status === "archived") return workItem;
    const sourceChange = getSourceWrite(workItem, change);
    // A write past the plugin's limit would fail whole: the change is
    // refused, and a held write stays as it was.
    if (!sourceChange?.write || listOverLimit(sourceChange.write)) {
      return workItem;
    }
    const written = withSourceWrite(workItem, sourceChange, {
      ...sourceChange.write,
      readyAt: now + UNDO_WINDOW_MS,
    });
    return sourceChange.state === undefined
      ? written
      : {
          ...written,
          importedWorkflowStateId: findMappedWorkflowStateId(
            state.workflowStateMappings,
            workItem.source,
            workItem.sourceConnectionId,
            normalizeSourceStatusKey(sourceChange.state),
            workItem.sourceProjectName,
          ),
        };
  });
}

/**
 * Shows the settle's state and level on the item at once, with the write
 * left to send, or none when the source already has them.
 */
function withSourceWrite(
  workItem: LocalWorkItem,
  { state, priority, assignee, labels, blockedBy }: SettleSourceChange,
  sourceWrite: LocalPendingSourceWrite | undefined,
): LocalWorkItem {
  const followsImportedPriority =
    workItem.priority === workItem.importedPriority;
  return {
    ...workItem,
    pendingSourceWrite: sourceWrite,
    ...(state !== undefined
      ? {
          sourceStatusKey: normalizeSourceStatusKey(state),
          sourceStatusLabel: state,
        }
      : {}),
    ...(priority !== undefined
      ? {
          importedPriority: priority,
          priority: followsImportedPriority ? priority : workItem.priority,
        }
      : {}),
    ...(assignee !== undefined ? assignedAfterWrite(workItem, assignee) : {}),
    ...(labels !== undefined ? { labels } : {}),
    ...(blockedBy !== undefined ? { blockedBy } : {}),
  };
}

/** The list a write would send past the plugin's limit, if any. */
function listOverLimit(
  write: LabelWrite & BlockerWrite,
): "labels" | "blockers" | undefined {
  const over = (values: readonly string[] | undefined) =>
    (values?.length ?? 0) > BACKLOG_WRITE_LIST_MAX;
  if (over(write.addBlockedBy) || over(write.removeBlockedBy)) {
    return "blockers";
  }
  if (over(write.addLabels) || over(write.removeLabels)) return "labels";
  return undefined;
}

/**
 * The list, labels or blockers, that the change would take past the 100 a
 * write sends once it joins the item's waiting write, if any. Such a change
 * is refused before anything changes (#1093).
 */
export function sourceWriteListOverLimit(
  workItem: LocalWorkItem,
  change: Pick<
    BacklogSettleChange,
    "addLabels" | "removeLabels" | "addBlockedBy" | "removeBlockedBy"
  >,
): "labels" | "blockers" | undefined {
  const write = getSourceWrite(workItem, change)?.write;
  return write ? listOverLimit(write) : undefined;
}

/**
 * Recovery can advance while the state, priority, assignee, title and Undo
 * deadline stay fixed.
 */
export function hasSameSourceWriteRequest(
  left: LocalPendingSourceWrite | undefined,
  right: LocalPendingSourceWrite | undefined,
) {
  return (
    Boolean(left) === Boolean(right) &&
    left?.state === right?.state &&
    left?.priority === right?.priority &&
    writtenAssigneeId(left) === writtenAssigneeId(right) &&
    left?.title === right?.title &&
    sameNames(left?.addLabels, right?.addLabels) &&
    sameNames(left?.removeLabels, right?.removeLabels) &&
    sameNames(left?.addBlockedBy, right?.addBlockedBy) &&
    sameNames(left?.removeBlockedBy, right?.removeBlockedBy) &&
    left?.readyAt === right?.readyAt
  );
}

/**
 * Whether the item, or an open subitem a move or settle would carry, holds a
 * source write still inside its Undo window: the user's change (ADR 0001),
 * which an agent's write at once would send early, or the agent's write
 * would join (ADR 0034). A held write waits for review, not for the window.
 */
export function hasSourceWriteInUndoWindow(
  state: LocalAppState,
  workItemId: string,
  now: number,
): boolean {
  const item = state.workItems.find((workItem) => workItem._id === workItemId);
  if (!item) return false;
  return [item, ...getOpenSubitems(state, workItemId, "close")].some(
    (workItem) =>
      workItem.pendingSourceWrite !== undefined &&
      workItem.pendingSourceWrite.heldAt === undefined &&
      (workItem.pendingSourceWrite.readyAt ?? 0) > now,
  );
}

/**
 * Makes the pending source writes of `workItemIds` go now instead of after
 * the Undo window: an agent's tracker write goes at once (ADR 0034). A held
 * write stays held for Sync review.
 */
export function readySourceWritesNow(
  state: LocalAppState,
  workItemIds: readonly string[],
  now: number,
): LocalAppState {
  const ids = new Set(workItemIds);
  const waits = (workItem: LocalWorkItem) =>
    ids.has(workItem._id) &&
    workItem.pendingSourceWrite !== undefined &&
    workItem.pendingSourceWrite.heldAt === undefined &&
    (workItem.pendingSourceWrite.readyAt ?? 0) > now;
  if (!state.workItems.some(waits)) return state;
  return {
    ...state,
    workItems: state.workItems.map((workItem) =>
      waits(workItem)
        ? {
            ...workItem,
            pendingSourceWrite: {
              ...workItem.pendingSourceWrite!,
              readyAt: now,
            },
          }
        : workItem,
    ),
  };
}

/**
 * The queue sends the item's write. Until the source answers, its level and
 * title may land even when a newer change replaces the write, so the write
 * records them (`priorityInFlight`, `titleInFlight`). A write with neither
 * changes nothing. Labels and links need no mark: a newer write keeps the
 * sent ones until the source takes them (`completeSourceWrite`).
 */
export function markSourceWriteSent(
  state: LocalAppState,
  workItemId: string,
): LocalAppState {
  const write = state.workItems.find(
    (workItem) => workItem._id === workItemId,
  )?.pendingSourceWrite;
  if (!write) return state;
  const marks: Pick<
    LocalPendingSourceWrite,
    "priorityInFlight" | "titleInFlight"
  > = {
    ...(write.priority !== undefined
      ? { priorityInFlight: write.priority }
      : {}),
    ...(write.title !== undefined ? { titleInFlight: write.title } : {}),
  };
  if (
    (marks.priorityInFlight ?? write.priorityInFlight) ===
      write.priorityInFlight &&
    (marks.titleInFlight ?? write.titleInFlight) === write.titleInFlight
  )
    return state;
  return updateOne(state, workItemId, (workItem) => ({
    ...workItem,
    pendingSourceWrite: { ...write, ...marks },
  }));
}

/**
 * Acknowledges the sent snapshot. A newer pending write keeps its displayed
 * values and deadline, but recovers to this successful snapshot if it fails,
 * and no longer waits on the request that landed. `generation` is the
 * `sourceWriteGeneration` the landing brought: the item keeps it
 * (`landedSourceWriteGeneration`), so a sync that started at a lower one
 * can't bring back the values the write replaced.
 */
export function completeSourceWrite(
  state: LocalAppState,
  workItemId: string,
  sentItems?: readonly LocalWorkItem[],
  generation?: number,
): LocalAppState {
  const target = state.workItems.find(
    (workItem) => workItem._id === workItemId,
  );
  const currentWrite = target?.pendingSourceWrite;
  if (!target || !currentWrite) {
    return state;
  }

  const sent = sentItems
    ? sentItems.find((item) => item._id === workItemId)
    : target;
  if (!sent?.pendingSourceWrite) return state;
  if (generation !== undefined) {
    state = {
      ...state,
      sourceWriteGeneration: Math.max(
        state.sourceWriteGeneration ?? 0,
        generation,
      ),
    };
  }
  if (sent.pendingSourceWrite.state !== undefined) {
    // A child's accepted source state is now its recovery baseline, even if
    // the parent's independently dispatched write later fails.
    state = {
      ...state,
      workItems: state.workItems.map((parent) => {
        const write = parent.pendingSourceWrite;
        if (
          !write?.previous.carriedChildren?.some(
            (child) => child.id === workItemId,
          )
        )
          return parent;
        return {
          ...parent,
          pendingSourceWrite: {
            ...write,
            previous: {
              ...write.previous,
              carriedChildren: write.previous.carriedChildren.map((child) =>
                child.id === workItemId
                  ? {
                      ...child,
                      before: {
                        ...moveSnapshot(sent),
                        settledWithParentId: undefined,
                      },
                    }
                  : child,
              ),
            },
          },
        };
      }),
    };
  }
  const newer = withoutLandedLists(currentWrite, sent.pendingSourceWrite);
  if (
    !hasSameSourceWriteRequest(sent.pendingSourceWrite, currentWrite) &&
    writesAnything(newer)
  ) {
    const { workflowStateId, ...lifecycle } = moveSnapshot(sent);
    const carriedIds = new Set([
      ...(sent.pendingSourceWrite.previous.carriedChildren ?? []).map(
        (child) => child.id,
      ),
      ...(currentWrite.previous.carriedChildren ?? []).map((child) => child.id),
      ...(sentItems ?? [])
        .filter((child) => child.settledWithParentId === workItemId)
        .map((child) => child._id),
    ]);
    const {
      priorityInFlight: _landed,
      titleInFlight: _landedTitle,
      ...newerWrite
    } = newer;
    return updateOne(state, workItemId, (item) => ({
      ...item,
      ...landedAt(generation),
      pendingSourceWrite: {
        ...newerWrite,
        previous: {
          sourceStatusKey: sent.sourceStatusKey,
          sourceStatusLabel: sent.sourceStatusLabel,
          importedPriority: sent.importedPriority,
          priority: sent.priority,
          assignee: sent.assignee,
          title: sent.title,
          labels: sent.labels,
          blockedBy: sent.blockedBy,
          workflowStateId,
          importedWorkflowStateId: sent.importedWorkflowStateId,
          lifecycle,
          workItemOrder: currentWrite.previous.workItemOrder
            ? {
                before: (sentItems ?? []).flatMap((item) =>
                  currentWrite.previous.workItemOrder!.after.includes(item._id)
                    ? [item._id]
                    : [],
                ),
                after: currentWrite.previous.workItemOrder.after,
              }
            : undefined,
          carriedChildren: [...carriedIds].flatMap((id) => {
            const before = sentItems?.find((child) => child._id === id);
            const current = state.workItems.find((child) => child._id === id);
            if (!before || !current) return [];
            const after =
              currentWrite.previous.carriedChildren?.find(
                (child) => child.id === id,
              )?.after ?? moveSnapshot(current);
            return [{ id, before: moveSnapshot(before), after }];
          }),
        },
      },
    }));
  }

  return updateOne(state, workItemId, (workItem) => ({
    ...workItem,
    ...landedAt(generation),
    pendingSourceWrite: undefined,
  }));
}

const landedAt = (
  generation: number | undefined,
): Pick<LocalWorkItem, "landedSourceWriteGeneration"> =>
  generation === undefined ? {} : { landedSourceWriteGeneration: generation };

/**
 * Applies mapping changes deferred while a source write protected an item or
 * its carried children, after success or failure. Newer writes stay protected.
 */
export function reconcileSourceWriteMappings(
  previous: LocalAppState,
  next: LocalAppState,
  factories: WorkItemFactories,
): LocalAppState {
  if (previous === next) return next;
  const protectedIds = getPendingSourceWriteItemIds(next);
  const releasedIds = new Set(
    [...getPendingSourceWriteItemIds(previous)].filter(
      (id) => !protectedIds.has(id),
    ),
  );
  if (releasedIds.size === 0) return next;

  const replacementDoneId = getFirstDoneWorkflowState(next.workflowStates)?._id;
  const workItems = next.workItems.map((item) => {
    if (!releasedIds.has(item._id)) return item;
    const mapped = syncImportedWorkflowState(item, next.workflowStateMappings);
    // Missing-sync archives keep their open state. Explicit closes need a Done
    // state even if their recovery snapshot predates a workflow settings edit.
    return mapped.status === "archived" &&
      !mapped.archivedByMissingSync &&
      !isDoneWorkflowState(next.workflowStates, mapped.workflowStateId)
      ? { ...mapped, workflowStateId: replacementDoneId }
      : mapped;
  });
  const archivedIds = new Set(
    workItems
      .filter((item) => releasedIds.has(item._id) && item.status === "archived")
      .map((item) => item._id),
  );
  const saved = saveRunningEntries(
    { ...next, workItems },
    archivedIds,
    factories,
  );
  // A state's Done flag can change while the mapped IDs stay the same.
  return applyWorkflowStateLifecycle(next, saved, factories);
}

/** Restores the write's source values and saved lifecycle after failure. */
export function failSourceWrite(
  state: LocalAppState,
  workItemId: string,
  {
    keepLifecycle = false,
  }: {
    /**
     * Puts back only the source values: the item's settle already ended
     * some other way, as when the user unsettled it.
     */
    keepLifecycle?: boolean;
  } = {},
): LocalAppState {
  const target = state.workItems.find(
    (workItem) => workItem._id === workItemId,
  );
  const sourceWrite = target?.pendingSourceWrite;
  if (!target || !sourceWrite) {
    return state;
  }

  const restored = updateOne(state, workItemId, (workItem) => ({
    ...workItem,
    pendingSourceWrite: undefined,
    sourceStatusKey: sourceWrite.previous.sourceStatusKey,
    sourceStatusLabel: sourceWrite.previous.sourceStatusLabel,
    importedPriority: sourceWrite.previous.importedPriority,
    priority: sourceWrite.previous.priority,
    ...(sourceWrite.assignee !== undefined
      ? {
          assignee: sourceWrite.previous.assignee,
          otherAssignees: sourceWrite.previous.otherAssignees,
        }
      : {}),
    ...(sourceWrite.title !== undefined &&
    sourceWrite.previous.title !== undefined
      ? { title: sourceWrite.previous.title }
      : {}),
    ...(writesLabels(sourceWrite)
      ? { labels: sourceWrite.previous.labels }
      : {}),
    ...(writesBlockers(sourceWrite)
      ? { blockedBy: sourceWrite.previous.blockedBy }
      : {}),
  }));
  if (keepLifecycle) {
    return sourceWrite.state !== undefined ||
      "workflowStateId" in sourceWrite.previous
      ? updateOne(restored, workItemId, (workItem) => ({
          ...workItem,
          workflowStateId: sourceWrite.previous.workflowStateId,
          importedWorkflowStateId: sourceWrite.previous.importedWorkflowStateId,
        }))
      : restored;
  }
  const returned =
    sourceWrite.previous.lifecycle &&
    sourceWrite.previous.lifecycle.status !== target.status
      ? reactivate(restored, workItemId, target.status)
      : restored;
  const reopened = sourceWrite.previous.lifecycle
    ? updateOne(returned, workItemId, (workItem) => ({
        ...workItem,
        ...sourceWrite.previous.lifecycle,
      }))
    : target.status === "active"
      ? restored
      : reactivate(restored, workItemId, target.status);
  // A move's write also puts the item back in the state it left.
  const recoveredFields =
    sourceWrite.state !== undefined || "workflowStateId" in sourceWrite.previous
      ? updateOne(reopened, workItemId, (workItem) => ({
          ...workItem,
          workflowStateId: sourceWrite.previous.workflowStateId,
          importedWorkflowStateId: sourceWrite.previous.importedWorkflowStateId,
          workflowStateIdBeforeClose:
            sourceWrite.previous.lifecycle?.workflowStateIdBeforeClose,
        }))
      : reopened;
  const recovered = restoreSourceWriteOrder(
    recoveredFields,
    sourceWrite.previous.workItemOrder,
  );
  const carried = sourceWrite.previous.carriedChildren ?? [];
  if (!carried.length) return recovered;
  return {
    ...recovered,
    workItems: recovered.workItems.map((item) => {
      const child = carried.find((child) => child.id === item._id);
      if (!child) return item;
      const current = state.workItems.find(
        (current) => current._id === item._id,
      )!;
      if (current.pendingSourceWrite?.state !== undefined) {
        return current.settledWithParentId === workItemId
          ? { ...current, settledWithParentId: undefined }
          : current;
      }
      if (
        !Object.entries(moveSnapshot(current)).every(
          ([key, value]) =>
            child.after[key as keyof LocalWorkItemMoveSnapshot] === value,
        )
      )
        return current;
      return { ...item, ...child.before };
    }),
  };
}

/**
 * The reply a write waited on landed (#1083): the write goes as any other,
 * unless it is held. A held one keeps the settle it belongs to, so it is
 * dropped if that settle ends first. A write that waits on another reply
 * stays as it is.
 */
export function releaseReplyWrite(
  state: LocalAppState,
  workItemId: string,
  replyId: string,
): LocalAppState {
  const write = state.workItems.find(
    (item) => item._id === workItemId,
  )?.pendingSourceWrite;
  if (write?.afterReply !== replyId) return state;
  return updateOne(state, workItemId, landReply(replyId));
}

/** The item as it is once the reply its write waited on landed. */
export function landReply(replyId: string) {
  return (workItem: LocalWorkItem): LocalWorkItem => {
    const write = workItem.pendingSourceWrite;
    if (write?.afterReply !== replyId) return workItem;
    const { afterReply: _landed, ...rest } = write;
    return {
      ...workItem,
      pendingSourceWrite:
        rest.heldAt !== undefined && workItem.settleId !== undefined
          ? { ...rest, handBackOf: workItem.settleId }
          : rest,
    };
  };
}

/**
 * The settle a held hand-back belongs to ended before the user sent it
 * (#1083): the write is dropped, and only the source values go back.
 */
export function dropHandBack(
  state: LocalAppState,
  workItemId: string,
  settleId: string | undefined,
): LocalAppState {
  const item = state.workItems.find(
    (candidate) => candidate._id === workItemId,
  );
  if (
    settleId === undefined ||
    item?.pendingSourceWrite?.handBackOf !== settleId
  ) {
    return state;
  }
  return failSourceWrite(state, workItemId, { keepLifecycle: true });
}

/**
 * The reply a write waited on didn't go (#1083): it failed, the user undid
 * or discarded it, or its settle ended. Nothing of the write goes, as after
 * a write that failed: while the reply's settle stands, the item goes back
 * to where it was; once it ended, only the source values go back. A write
 * that waits on another reply stays as it is.
 */
export function dropReplyWrite(
  state: LocalAppState,
  workItemId: string,
  replyId: string,
  replySettleId?: string,
): LocalAppState {
  const item = state.workItems.find(
    (candidate) => candidate._id === workItemId,
  );
  if (item?.pendingSourceWrite?.afterReply !== replyId) return state;
  const settleStands =
    item.status !== "active" &&
    (replySettleId === undefined || item.settleId === replySettleId);
  return failSourceWrite(state, workItemId, { keepLifecycle: !settleStands });
}

/**
 * Archives an item in Ajour without touching its source. A settled item takes
 * the subitems its settle carried, so Restore brings them back together.
 */
export function archiveBacklogItem(
  state: LocalAppState,
  workItemId: string,
  factories: WorkItemFactories,
): LocalAppState {
  const target = state.workItems.find(
    (workItem) => workItem._id === workItemId,
  );
  if (!target || target.status === "archived") {
    return state;
  }

  const now = factories.now();
  return {
    ...state,
    workItems: state.workItems.map((workItem) =>
      workItem._id === workItemId ||
      (workItem.settledWithParentId === workItemId &&
        workItem.status === "settled")
        ? closeWorkItem(
            workItem,
            getClosingWorkflowStateId(state, workItem),
            state.workflowStates,
            now,
          )
        : workItem,
    ),
  };
}

/**
 * Puts the item and the subitems its settle or close carried back on the
 * user's plate. An item leaving a done state goes back to the state it had
 * before.
 */
function reactivate(
  state: LocalAppState,
  workItemId: string,
  from: LocalWorkItem["status"],
): LocalAppState {
  const target = state.workItems.find(
    (workItem) => workItem._id === workItemId,
  );
  if (!target || target.status !== from) {
    return state;
  }

  return {
    ...state,
    workItems: state.workItems.map((workItem) =>
      workItem._id === workItemId ||
      (workItem.settledWithParentId === workItemId && workItem.status === from)
        ? {
            ...workItem,
            status: "active",
            settledAt: undefined,
            settleId: undefined,
            settledWithParentId: undefined,
            settledSourceStatusKey: undefined,
            settledImportedPriority: undefined,
            settledAssigneeId: undefined,
            archivedAt: undefined,
            archivedByMissingSync: false,
            archivedSourceStatusKey: undefined,
            ...(isDoneWorkflowState(
              state.workflowStates,
              workItem.workflowStateId,
            )
              ? {
                  workflowStateId: isDoneWorkflowState(
                    state.workflowStates,
                    workItem.workflowStateIdBeforeClose,
                  )
                    ? undefined
                    : workItem.workflowStateIdBeforeClose,
                  workflowStateIdBeforeClose: undefined,
                }
              : {}),
          }
        : workItem,
    ),
  };
}

/** Unsettle: a settled item goes back to active. It is local, with no write. */
export function unsettleBacklogItem(
  state: LocalAppState,
  workItemId: string,
): LocalAppState {
  return reactivate(state, workItemId, "settled");
}

/** Restore: an archived item goes back to active. */
export function restoreBacklogItem(
  state: LocalAppState,
  workItemId: string,
): LocalAppState {
  return reactivate(state, workItemId, "archived");
}

function updateOne(
  state: LocalAppState,
  workItemId: string,
  update: (workItem: LocalWorkItem) => LocalWorkItem,
): LocalAppState {
  return {
    ...state,
    workItems: state.workItems.map((workItem) =>
      workItem._id === workItemId ? update(workItem) : workItem,
    ),
  };
}

/** Hides an active item from the sidebar until `until`. It stays active. */
export function snoozeBacklogItem(
  state: LocalAppState,
  workItemId: string,
  until: number,
): LocalAppState {
  return updateOne(state, workItemId, (workItem) =>
    workItem.status === "active"
      ? { ...workItem, snoozedUntil: until, returnedAt: undefined }
      : workItem,
  );
}

/** Pins an active item to the top of the sidebar list. */
export function pinBacklogItem(
  state: LocalAppState,
  workItemId: string,
  now: number,
): LocalAppState {
  const target = state.workItems.find(
    (workItem) => workItem._id === workItemId,
  );
  if (target?.status !== "active" || target.pinnedAt !== undefined) {
    return state;
  }
  return updateOne(state, workItemId, (workItem) => ({
    ...workItem,
    pinnedAt: now,
  }));
}

export function unpinBacklogItem(
  state: LocalAppState,
  workItemId: string,
): LocalAppState {
  const target = state.workItems.find(
    (workItem) => workItem._id === workItemId,
  );
  if (target?.pinnedAt === undefined) {
    return state;
  }
  return updateOne(state, workItemId, (workItem) => ({
    ...workItem,
    pinnedAt: undefined,
  }));
}

/** Ends a snooze early. The item goes back to the list without the Returned dot. */
export function unsnoozeBacklogItem(
  state: LocalAppState,
  workItemId: string,
): LocalAppState {
  return updateOne(state, workItemId, (workItem) =>
    workItem.snoozedUntil === undefined
      ? workItem
      : { ...workItem, snoozedUntil: undefined },
  );
}

/**
 * Clears the Returned mark once the user opens the item. A snooze that has not
 * ended yet stays.
 */
export function markBacklogItemOpened(
  state: LocalAppState,
  workItemId: string,
  now: number,
): LocalAppState {
  const target = state.workItems.find(
    (workItem) => workItem._id === workItemId,
  );
  if (!target || !isBacklogItemReturned(target, now)) {
    return state;
  }

  return updateOne(state, workItemId, (workItem) => ({
    ...workItem,
    returnedAt: undefined,
    returnedByComment: undefined,
    snoozedUntil: undefined,
  }));
}

/** Whether an active item is hidden by a snooze that has not ended at `now`. */
export function isBacklogItemSnoozed(workItem: LocalWorkItem, now: number) {
  return (
    workItem.status === "active" &&
    workItem.snoozedUntil !== undefined &&
    workItem.snoozedUntil > now
  );
}

/**
 * Whether an active item came back on its own and the user has not opened it
 * since: its snooze ended, or a sync brought it back after it was settled.
 */
export function isBacklogItemReturned(workItem: LocalWorkItem, now: number) {
  return (
    workItem.status === "active" &&
    (workItem.returnedAt !== undefined ||
      (workItem.snoozedUntil !== undefined && workItem.snoozedUntil <= now))
  );
}

/**
 * The active backlog items the sidebar lists, in the Backlog page's order.
 *
 * Top-level items show unless snoozed. A subitem shows only when it has its own
 * priority. In custom order it sits right below its parent, at any depth, or
 * in its parent's place when the parent is not listed. In priority order it
 * mixes with top-level items by priority. A missing priority sorts as the
 * largest value, as on the Backlog page. Pinned items come first, in that same
 * order.
 */
export function selectSidebarBacklogItems(
  state: LocalAppState,
  now: number,
): LocalWorkItem[] {
  const { pinned, others } = splitSidebarBacklogItems(
    orderSidebarBacklogItems(state, now),
  );
  return [...pinned, ...others];
}

/**
 * The sidebar's list as a reorder that gives `orderedIds` their new custom
 * order would leave it, so a drag can show where its drop puts every row. A
 * subitem lands at its parent's new place, or keeps the place of a parent
 * the reorder doesn't move, such as a pinned or filtered-out one.
 */
export function selectSidebarBacklogItemsAfterReorder(
  state: LocalAppState,
  now: number,
  orderedIds: string[],
): LocalWorkItem[] {
  return selectSidebarBacklogItems(reorderWorkItems(state, orderedIds), now);
}

/**
 * The sidebar list's two blocks: pinned items and the rest, each keeping the
 * list's order. Pinned items show first, and a reorder stays in its block, so
 * moving a row never pins or unpins it.
 */
export function splitSidebarBacklogItems(listed: readonly LocalWorkItem[]): {
  pinned: LocalWorkItem[];
  others: LocalWorkItem[];
} {
  return {
    pinned: listed.filter((workItem) => workItem.pinnedAt !== undefined),
    others: listed.filter((workItem) => workItem.pinnedAt === undefined),
  };
}

/**
 * The sidebar's rows under Priority ordering, one block per level in the
 * list's order, empty levels included, each keeping the list's order. A drag
 * shows the levels as labeled drop targets, so an item can take a level
 * nothing has yet.
 */
export function groupSidebarBacklogItemsByLevel(
  listed: readonly LocalWorkItem[],
  sortMode: "priority_asc" | "priority_desc",
): { priority: PriorityLevel | undefined; items: LocalWorkItem[] }[] {
  const levels = [...PRIORITY_LEVELS.map(({ level }) => level), undefined];
  if (sortMode === "priority_desc") levels.reverse();
  return levels.map((priority) => ({
    priority,
    items: listed.filter((workItem) => workItem.priority === priority),
  }));
}

/** One project's rows when the sidebar groups by project. */
export interface SidebarProjectGroup {
  /** Missing for the items without a project, or whose project is gone. */
  projectId: string | undefined;
  pinned: LocalWorkItem[];
  others: LocalWorkItem[];
}

/**
 * The sidebar's rows grouped by project, for the By project grouping. The
 * projects come in the order of their first item in the list, so the one
 * with the most urgent work, or a pinned item, leads. The items without a
 * project come last. Each group keeps the list's order and keeps its pinned
 * items apart from the rest, as the list does.
 */
export function groupSidebarBacklogItemsByProject(
  listed: readonly LocalWorkItem[],
  hasProject: (projectId: string) => boolean,
): SidebarProjectGroup[] {
  const groups = new Map<string | undefined, SidebarProjectGroup>();
  for (const workItem of listed) {
    const projectId =
      workItem.projectId && hasProject(workItem.projectId)
        ? workItem.projectId
        : undefined;
    let group = groups.get(projectId);
    if (!group) {
      group = { projectId, pinned: [], others: [] };
      groups.set(projectId, group);
    }
    (workItem.pinnedAt === undefined ? group.others : group.pinned).push(
      workItem,
    );
  }
  const ordered = [...groups.values()];
  return [
    ...ordered.filter((group) => group.projectId !== undefined),
    ...ordered.filter((group) => group.projectId === undefined),
  ];
}

/**
 * The item the sidebar and the timer dock offer as Up next: the first listed
 * item that is not pinned. Pinning keeps an item in view without making it
 * the next thing to start.
 */
export function selectUpNextBacklogItem(
  listed: readonly LocalWorkItem[],
): LocalWorkItem | undefined {
  return listed.find((workItem) => workItem.pinnedAt === undefined);
}

/**
 * Each item's place in one depth-first walk from the top-level items, in list
 * order, every item's subitems in list order below it. An item in a parent
 * cycle, which no top-level item reaches, starts a walk of its own in its list
 * place, and the walk never visits an item twice.
 */
function rankWorkItemsDownTheHierarchy(
  workItems: readonly LocalWorkItem[],
): Map<LocalWorkItem, number> {
  const hierarchy = getWorkItemHierarchy(workItems);
  const childrenOf = new Map<LocalWorkItem, LocalWorkItem[]>();
  const tops: LocalWorkItem[] = [];
  for (const workItem of workItems) {
    const parent = hierarchy.parentOf(workItem);
    if (!parent) {
      tops.push(workItem);
      continue;
    }
    const siblings = childrenOf.get(parent);
    if (siblings) siblings.push(workItem);
    else childrenOf.set(parent, [workItem]);
  }

  const rank = new Map<LocalWorkItem, number>();
  const walkFrom = (start: LocalWorkItem) => {
    if (rank.has(start)) return;
    const stack = [start];
    for (let next = stack.pop(); next; next = stack.pop()) {
      if (rank.has(next)) continue;
      rank.set(next, rank.size);
      const children = childrenOf.get(next) ?? [];
      for (let index = children.length - 1; index >= 0; index--) {
        if (!rank.has(children[index]!)) stack.push(children[index]!);
      }
    }
  };
  tops.forEach(walkFrom);
  workItems.forEach(walkFrom);
  return rank;
}

function orderSidebarBacklogItems(
  state: LocalAppState,
  now: number,
): LocalWorkItem[] {
  // An archived project's items leave the sidebar with it, as its tasks
  // leave the task menu.
  const archivedProjectIds = new Set(
    state.projects
      .filter((project) => project.status === "archived")
      .map((project) => project._id),
  );
  const listed = state.workItems.filter(
    (workItem) =>
      workItem.status === "active" &&
      !isBacklogItemSnoozed(workItem, now) &&
      (!isSubitem(workItem) || workItem.priority !== undefined) &&
      !(workItem.projectId && archivedProjectIds.has(workItem.projectId)),
  );
  if (state.backlogSortMode === "custom") {
    // A subitem sits right after its parent, at any depth, and in the place
    // of a parent that is not listed: the order of one walk down the
    // hierarchy, each item's subitems in their own places.
    const rank = rankWorkItemsDownTheHierarchy(state.workItems);
    return [...listed].sort(
      (left, right) => rank.get(left)! - rank.get(right)!,
    );
  }

  // Every other ordering sorts like the Backlog page.
  return orderBacklogItems(listed, state.workItems, state.backlogSortMode);
}
