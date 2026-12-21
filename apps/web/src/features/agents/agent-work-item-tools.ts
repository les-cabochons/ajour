import {
  CREATE_WORK_ITEM_PLACEMENT_REFUSAL,
  writeToolInputSchemas,
  type AgentClientRef,
  type TrackerWrite,
  type WriteToolInput,
  type WriteToolName,
} from "@ajour/shared/agent-tools";
import { chatAgentName } from "@/domain/agents/chat-client";
import {
  getBacklogItemActions,
  type BacklogItemActionId,
} from "@/domain/actions/object-actions";
import {
  findWorkItemOrRefuse,
  toAgentWorkItem,
} from "@/domain/agents/agent-read-model";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import {
  getOpenSubitems,
  getPriorityRefusal,
  type BacklogSettleChange,
} from "@/domain/backlog/backlog-item-lifecycle";
import { assigneeSourceOf } from "@/domain/backlog/assignees";
import { isBacklogReorderPeer } from "@/domain/backlog/backlog-view";
import {
  getDescendantWorkItems,
  isSubitem,
} from "@/domain/backlog/work-item-hierarchy";
import type { WorkItemPatch } from "@/domain/backlog/work-item-transitions";
import type { LocalAppState, LocalWorkItem } from "@/domain/local-state";
import {
  getOtherSourceStates,
  loadChangeableSourceStates,
  moveBacklogItem,
  resolveIncludeSubitems,
  SourceStatesLoadError,
  type SourceStateRequest,
} from "@/features/backlog/backlog-item-moves";
import type { CloseSubitemsVerb } from "@/features/backlog/close-subitems-dialog";
import { canWriteToSource } from "@/features/backlog/backlog-source-writes";
import {
  getSettleBehavior,
  withSettleHandBack,
  type SettleBehavior,
} from "@/features/backlog/settle-dialog";
import { findSettleState } from "@/features/backlog/settle-draft";
import {
  assertCommentFits,
  requireAgentCommentAccess,
} from "@/features/agents/agent-comment-tools";
import { resolveAgentItem } from "@/features/agents/agent-item-references";
import { findPerson } from "@/features/agents/agent-with-tools";
import {
  assertAllowed,
  backlogActionOptions,
  nextTaskId,
  requireProjectTask,
  type AgentWriteOutcome,
} from "@/features/agents/agent-write-tools";
import {
  heldMessage,
  postSettleCommentAtOnce,
  readAgentTrackerWriteAccess,
  recordTrackerWrite,
  refuseWhileUserWriteWaits,
  requireAgentTrackerWriteAccess,
  trackerNameOf,
  writeToTrackerAtOnce,
} from "@/features/agents/agent-tracker-writes";
import {
  fetchPluginsOverview,
  getCachedPluginsOverview,
  listBacklogSettleStates,
} from "@/lib/app-api";
import {
  agentAccessAllows,
  connectionAgentAccess,
  connectionAllowsLossyConversion,
  normalizeSourceStatusKey,
  type BacklogSettleState,
} from "@ajour/shared";
import {
  titleFollowsSource,
  titleWriteLimitOf,
} from "@/domain/backlog/title-write";
import {
  descriptionAccess,
  descriptionCapabilityOf,
  descriptionLimit,
  descriptionLosses,
  hasUnwrittenDescription,
  lostFormatting,
  normalizeDescriptionText,
} from "@/domain/backlog/description-sync";
import { saveSyncedDescription } from "@/lib/description-save";
import { localStore } from "@/lib/local-store";
import { reentry, withEventAttribution } from "@/lib/wide-events";

/**
 * Backlog item tools. Like the UI, they check the item's action set, and
 * moves and settles go through the UI's own move and settle rules. Where the
 * UI opens a dialog, the agent's input answers it, or the tool refuses with
 * the options so the agent can call again.
 */

export const WORK_ITEM_WRITE_TOOLS = [
  "create_work_item",
  "edit_work_item",
  "move_work_item",
  "settle_work_item",
  "unsettle_work_item",
  "snooze_work_item",
  "unsnooze_work_item",
  "archive_work_item",
  "restore_work_item",
  "delete_work_item",
  "pin_work_item",
  "unpin_work_item",
  "reorder_work_items",
  "set_source_state",
] as const satisfies readonly WriteToolName[];
export type WorkItemWriteTool = (typeof WORK_ITEM_WRITE_TOOLS)[number];

function requireWorkflowState(state: LocalAppState, workflowStateId: string) {
  const workflowState = state.workflowStates.find(
    (candidate) => candidate._id === workflowStateId,
  );
  if (!workflowState) {
    throw new AgentToolRefusal(
      `No workflow state has the id ${workflowStateId}.`,
    );
  }
  return workflowState;
}

/**
 * Whether a close or settle takes the item's open subitems along: the
 * agent's answer, else the user's setting. Refuses when the setting says Ask.
 */
async function resolveAgentIncludeSubitems(
  item: LocalWorkItem,
  verb: CloseSubitemsVerb,
  requested: boolean | undefined,
) {
  if (requested !== undefined) return requested;
  const include = await resolveIncludeSubitems(
    item,
    verb,
    async (_, subitems) => {
      const count = subitems.length;
      throw new AgentToolRefusal(
        `This item has ${count} open ${count === 1 ? "subitem" : "subitems"}. Call again with includeSubitems true or false.`,
      );
    },
  );
  // Only a cancelled dialog answers null, and this ask has no dialog.
  return include === true;
}

function refuseWithSourceStates(why: string, options: string[]): never {
  throw new AgentToolRefusal(
    `${why} Call again with sourceState, one of: ${options.join(", ")}.`,
  );
}

/** Answers a move's source state question with the agent's sourceState. */
const chooseMoveSourceState =
  (requested: string | undefined) =>
  async ({ workflowStateName, sourceStatusLabels }: SourceStateRequest) => {
    const key = requested?.trim().toLowerCase();
    return (
      sourceStatusLabels.find((label) => label.trim().toLowerCase() === key) ??
      refuseWithSourceStates(
        `${workflowStateName} stands for more than one state in the item's source.`,
        sourceStatusLabels,
      )
    );
  };

/** A settle's change, what chose it, and the source states read for it. */
interface AgentSettle {
  change: BacklogSettleChange | undefined;
  behavior: Exclude<SettleBehavior, "reply">;
  /** Loaded when the agent's sourceState chose the state. */
  states?: readonly BacklogSettleState[];
}

/**
 * The settle's change to the source, as Settle in the UI decides it: none
 * for an item that settles locally, the source project's settle rule, or the
 * agent's sourceState where the UI would open the settle dialog. A
 * sourceState also replaces the rule's state.
 */
async function resolveSettleChange(
  item: LocalWorkItem,
  requested: string | undefined,
): Promise<AgentSettle> {
  const behavior = getSettleBehavior(item);
  if (behavior.kind === "local") {
    return { change: undefined, behavior: "local" };
  }
  if (behavior.kind === "apply" && requested === undefined) {
    return { change: behavior.change, behavior: "rule" };
  }
  let states;
  try {
    ({ states } = await listBacklogSettleStates(
      item.source,
      item.sourceConnectionId!,
      item.sourceId!,
    ));
  } catch (error) {
    throw new AgentToolRefusal(
      `Ajour couldn't load the item's source states: ${error instanceof Error ? error.message : "Unknown error"}`,
    );
  }
  const found = findSettleState(states, requested);
  if (!found) {
    refuseWithSourceStates(
      requested === undefined
        ? "This item's source asks which state it settles in."
        : `${requested} is not a state of this item's source.`,
      states.map((state) => state.name),
    );
  }
  return {
    change: {
      ...(behavior.kind === "apply" ? behavior.change : {}),
      state: { name: found.name, done: found.done },
    },
    behavior: "ask",
    states,
  };
}

/** Why a settle that stays in Ajour takes no priority or assignee. */
const LOCAL_SETTLE_CHOICES =
  "This item settles in Ajour only, so no priority or assignee goes with it. Change its priority with edit_work_item.";

/**
 * The settle's change with the agent's priority and assignee, as the Settle
 * dialog's chips add them (`buildSettleChange`): a level the source already
 * has, or the person the item already has, writes nothing. A settle that
 * stays in Ajour writes neither, so it refuses them.
 */
async function withSettleChoices(
  item: LocalWorkItem,
  change: BacklogSettleChange | undefined,
  {
    priority,
    assigneeId,
  }: Pick<WriteToolInput<"settle_work_item">, "priority" | "assigneeId">,
): Promise<BacklogSettleChange | undefined> {
  if (priority === undefined && assigneeId === undefined) return change;
  if (!change) throw new AgentToolRefusal(LOCAL_SETTLE_CHOICES);
  const chosen: BacklogSettleChange = { ...change };
  if (priority !== undefined) {
    if (priority !== item.importedPriority) chosen.priority = priority;
    else delete chosen.priority;
  }
  if (assigneeId !== undefined) {
    let overview;
    try {
      overview = await fetchPluginsOverview();
    } catch (error) {
      throw new AgentToolRefusal(
        `Ajour couldn't read its plugin settings: ${error instanceof Error ? error.message : "unknown error"}`,
      );
    }
    if (!assigneeSourceOf(item, overview)) {
      throw new AgentToolRefusal(
        `${trackerNameOf(item)} can't write assignees.`,
      );
    }
    const person =
      assigneeId === null ? null : await findPerson(item, assigneeId, overview);
    const reassigned =
      item.assignee === undefined ||
      (item.assignee?.id ?? null) !== (person?.id ?? null);
    if (reassigned) chosen.assignee = person;
  }
  return chosen;
}

/**
 * Checks an agent's change to a synced description as the user's save is
 * checked: Read and write on the connection, the read-only rule, and the
 * source's length limit. Lossy text needs the connection to allow lossy
 * conversion, which stands for the user's confirmation. Returns the text to
 * save and the losses it may write.
 *
 * The checks run on the item as it is after reading the settings. A sync or
 * an edit of the description meanwhile refuses the change: the agent's text
 * was written against the text it saw, and saving it over newer text would
 * erase that text without a merge.
 */
export async function prepareAgentDescription(
  seen: LocalWorkItem,
  text: string,
): Promise<{
  description: string | undefined;
  allowedLoss: readonly string[];
}> {
  let overview;
  try {
    overview = await fetchPluginsOverview();
  } catch (error) {
    throw new AgentToolRefusal(
      `Ajour couldn't read its plugin settings: ${error instanceof Error ? error.message : "unknown error"}`,
    );
  }
  const state = localStore.snapshot();
  const item = findWorkItemOrRefuse(state, seen._id);
  assertAllowed(
    getBacklogItemActions(item, backlogActionOptions(state, item, Date.now())),
    "edit",
  );
  if (
    item.description !== seen.description ||
    JSON.stringify(item.descriptionSync) !==
      JSON.stringify(seen.descriptionSync)
  ) {
    throw new AgentToolRefusal(
      "The description changed while Ajour checked the edit. Read the item again, then retry.",
    );
  }
  const connection = overview.connectionGroups
    .find((group) => group.plugin.id === item.source)
    ?.connections.find((candidate) => candidate.id === item.sourceConnectionId);
  const connectionName =
    connection?.label ?? item.sourceConnectionLabel ?? "item's";
  if (
    !connection ||
    !agentAccessAllows(connectionAgentAccess(connection), "readWrite")
  ) {
    throw new AgentToolRefusal(
      `The user hasn't allowed agents to change descriptions on the "${connectionName}" connection. They can set "Agent access" to "Read and write" on it in Ajour's Settings, under Plugins.`,
    );
  }
  const capability = descriptionCapabilityOf(item, overview);
  const allowLossy = connectionAllowsLossyConversion(connection);
  const access = descriptionAccess(item, capability, allowLossy);
  if (!access.editable) {
    throw new AgentToolRefusal(
      {
        archived: "The item is archived. Restore it first.",
        notWritable:
          "This description follows its source, which Ajour can't write to. Change it in the source.",
        cut: "This description is longer than Ajour keeps, so Ajour can't write it back. Change it in the source.",
        lossy: `Changing it here would lose its ${lostFormatting(descriptionLosses(item))} in the source, and the "${connectionName}" connection doesn't allow lossy conversion. Change it in the source, or ask the user to turn on "Allow lossy conversion".`,
      }[access.reason],
    );
  }
  const description = normalizeDescriptionText(text) || undefined;
  const limit = descriptionLimit(capability);
  if ((description?.length ?? 0) > limit) {
    throw new AgentToolRefusal(
      `The item's source takes descriptions of at most ${limit.toLocaleString("en-US")} characters. This one has ${description!.length.toLocaleString("en-US")}.`,
    );
  }
  return {
    description,
    allowedLoss: allowLossy ? descriptionLosses(item) : [],
  };
}

/**
 * Whether an agent's new title for a synced item can go to its tracker, which
 * it does at once (ADR 0034), or refuses: the plugin must write titles, and
 * the title fit its limit. A title kept in Ajour alone would be replaced by
 * the source's at the next sync.
 */
async function assertAgentTitleWrites(item: LocalWorkItem, title: string) {
  let overview = getCachedPluginsOverview();
  try {
    // Right after launch the overview may not be cached yet.
    overview ??= await fetchPluginsOverview();
  } catch (error) {
    throw new AgentToolRefusal(
      `Ajour couldn't read its plugin settings: ${error instanceof Error ? error.message : "unknown error"}`,
    );
  }
  const tracker = trackerNameOf(item);
  const limit = titleWriteLimitOf(item, overview);
  if (limit === undefined) {
    throw new AgentToolRefusal(
      `${tracker} doesn't take title changes from Ajour, so this item's title follows ${tracker}. Change it there.`,
    );
  }
  if (title.length > limit) {
    throw new AgentToolRefusal(
      `${tracker} takes titles of at most ${limit} characters. This one has ${title.length}.`,
    );
  }
}

/**
 * Writes the agent's description, saved in Ajour, to the source as the user's
 * save does, and says what came of it. An unchanged text is written only when
 * the source lacks it. A text the tracker took is kept in the record of MCP
 * writes.
 */
async function saveAgentDescription(
  itemId: string,
  allowedLoss: readonly string[],
  unchanged: boolean,
  client: string,
) {
  const saved = findWorkItemOrRefuse(localStore.snapshot(), itemId);
  const tracker = trackerNameOf(saved);
  if (unchanged && saved.descriptionSync?.conflict) {
    return {
      outcome: "conflict" as const,
      message: `The description already conflicts with a change in ${tracker}, so nothing was written there. The user resolves the conflict in Sync review.`,
    };
  }
  if (unchanged && !hasUnwrittenDescription(saved)) {
    return { outcome: "unchanged" as const };
  }
  const result = await withEventAttribution({ trigger: "agent" }, () =>
    saveSyncedDescription(itemId, "save", allowedLoss, true, {
      trigger: "agent",
    }),
  );
  switch (result.kind) {
    case "written":
      recordTrackerWrite(saved, ["description"], client);
      return result.merged
        ? {
            outcome: "merged" as const,
            message: `Merged with a change in ${tracker} and written there; read the item again for the text now.`,
          }
        : { outcome: "written" as const, message: `Written to ${tracker}.` };
    case "agreed":
      return { outcome: "unchanged" as const };
    case "conflict":
      return {
        outcome: "conflict" as const,
        message: `Saved in Ajour, but a change in ${tracker} touches the same lines, so nothing was written there. The user resolves the conflict in Sync review.`,
      };
    case "held":
      return {
        outcome: "held" as const,
        message: `Saved in Ajour. ${heldMessage(saved)}`,
      };
    case "failed":
      return {
        outcome: "failed" as const,
        message: `Saved in Ajour, but not in ${tracker}: ${result.message}`,
      };
  }
}

/**
 * Refuses items a drag couldn't order together, in the backlog's sort, with
 * the reason (`isBacklogReorderPeer`): the custom order moves top-level
 * items, priority order moves an item among the items of its level, and the
 * other sorts follow a field.
 */
function refuseReorder(
  ordering: LocalAppState["backlogSortMode"],
  items: readonly LocalWorkItem[],
) {
  const [first] = items;
  for (const item of items) {
    if (first && isBacklogReorderPeer(ordering, first, item)) continue;
    switch (ordering) {
      case "custom": {
        const subitem = isSubitem(item) ? item : first;
        throw new AgentToolRefusal(
          `The custom order moves top-level items only: "${subitem?.title}" is a subitem, which sits below its parent.`,
        );
      }
      case "priority_asc":
      case "priority_desc":
        throw new AgentToolRefusal(
          `Priority order moves an item among the items of its level only: "${first?.title}" and "${item.title}" have different priorities. Change a priority with edit_work_item.`,
        );
      default:
        throw new AgentToolRefusal(
          "The backlog is sorted by a field, so no order can be set by hand. The user picks Custom or Priority in the Backlog page's sort to order items.",
        );
    }
  }
}

/**
 * Reads the item back after the write, so the agent sees its new state, and
 * where its tracker write went when it made one.
 */
function outcome(
  workItemId: string,
  undoToken: string | null,
  action: string,
  trackerWrite?: TrackerWrite,
): AgentWriteOutcome {
  const after = localStore.snapshot();
  const item = findWorkItemOrRefuse(after, workItemId);
  return {
    output: {
      ...toAgentWorkItem(after, item, Date.now()),
      ...(trackerWrite ? { trackerWrite } : {}),
    },
    undoToken,
    action,
    objectId: item._id,
    objectTitle: item.title,
    undoSubject: "backlog item",
  };
}

export async function runWorkItemWriteTool(
  tool: WorkItemWriteTool,
  rawInput: unknown,
  client: AgentClientRef,
): Promise<AgentWriteOutcome> {
  // The tool call's unit: work after an `await` runs in it again, as the agent's.
  const asAgent = reentry({ trigger: "agent" });
  // A chat's write is named by its agent alone, as in its Undo toast.
  const clientName = chatAgentName(client);
  const state = localStore.snapshot();
  const now = Date.now();
  const actionsFor = (item: LocalWorkItem) =>
    getBacklogItemActions(item, backlogActionOptions(state, item, now));

  switch (tool) {
    case "create_work_item": {
      const input = writeToolInputSchemas.create_work_item.parse(rawInput);
      if (input.area !== undefined || input.iteration !== undefined) {
        throw new AgentToolRefusal(CREATE_WORK_ITEM_PLACEMENT_REFUSAL);
      }
      if (input.blocked_by !== undefined) {
        throw new AgentToolRefusal(
          "blocked_by links items in a tracker: give source to create it there, or leave out blocked_by.",
        );
      }
      const trackerOnly = (["with", "type", "connection"] as const).find(
        (field) => input[field] !== undefined,
      );
      if (trackerOnly) {
        throw new AgentToolRefusal(
          `${trackerOnly} applies to an item created in a tracker: give source too, or leave out ${trackerOnly} for an item only in Ajour.`,
        );
      }
      if (input.parentWorkItemId) {
        assertAllowed(
          actionsFor(findWorkItemOrRefuse(state, input.parentWorkItemId)),
          "add-subitem",
        );
      }
      if (input.workflowStateId) {
        const workflowState = requireWorkflowState(
          state,
          input.workflowStateId,
        );
        // An active item in a done state would contradict the lifecycle.
        if (workflowState.done) {
          throw new AgentToolRefusal(
            `${workflowState.name} is a done state. Create the item in another state, then move it.`,
          );
        }
      }
      if (input.taskId && !input.projectId) {
        throw new AgentToolRefusal("Pass a projectId with the taskId.");
      }
      if (input.projectId) {
        requireProjectTask(state, input.projectId, input.taskId);
      }
      const { result: workItemId, undoToken } = localStore.runWithUndo(() =>
        localStore.addWorkItem({
          title: input.title,
          description: input.description,
          projectId: input.projectId,
          taskId: input.taskId,
          priority: input.priority ?? undefined,
          workflowStateId: input.workflowStateId,
          parentWorkItemId: input.parentWorkItemId,
          remainingEstimateHours: input.remainingEstimateHours,
          originalEstimateHours: input.remainingEstimateHours,
        }),
      );
      return outcome(workItemId, undoToken, "Added a backlog item");
    }

    case "edit_work_item": {
      const input = writeToolInputSchemas.edit_work_item.parse(rawInput);
      const item = findWorkItemOrRefuse(state, input.item);
      assertAllowed(actionsFor(item), "edit");
      // A synced item's new title and level go to its tracker, checked
      // first so a refusal changes nothing.
      const newTitle =
        input.title !== undefined && input.title !== item.title
          ? input.title
          : undefined;
      const writesTitle = newTitle !== undefined && titleFollowsSource(item);
      const writesPriority =
        input.priority !== undefined &&
        (input.priority ?? undefined) !== item.priority &&
        canWriteToSource(item);
      if (writesTitle || writesPriority) {
        await requireAgentTrackerWriteAccess(item);
      }
      if (writesTitle) await assertAgentTitleWrites(item, newTitle);

      const patch: WorkItemPatch = {};
      if (input.title !== undefined) patch.title = input.title;
      // A synced description goes to its source through the user's own save,
      // checked first so a refusal changes nothing.
      const syncedDescription =
        input.description !== undefined && item.descriptionSync
          ? await prepareAgentDescription(item, input.description)
          : undefined;
      if (input.description !== undefined && !syncedDescription) {
        patch.description = input.description;
      }
      if (input.priority !== undefined) {
        const refusal = getPriorityRefusal(item, input.priority ?? undefined);
        if (refusal) {
          throw new AgentToolRefusal(`${refusal} Pass a level from 1 to 4.`);
        }
        patch.priority = input.priority ?? undefined;
      }
      // The estimates the editor shows: null clears one, as an empty field.
      for (const field of [
        "remainingEstimateHours",
        "originalEstimateHours",
        "completedEstimateHours",
      ] as const) {
        if (input[field] !== undefined)
          patch[field] = input[field] ?? undefined;
      }
      if (input.projectId !== undefined || input.taskId !== undefined) {
        const projectId =
          input.projectId === undefined
            ? item.projectId
            : (input.projectId ?? undefined);
        // Null clears the task.
        const taskId =
          input.taskId === null
            ? undefined
            : nextTaskId(item, projectId, input.taskId);
        if (taskId && !projectId) {
          throw new AgentToolRefusal("Pass a projectId with the taskId.");
        }
        if (projectId) requireProjectTask(state, projectId, taskId);
        patch.projectId = projectId;
        patch.taskId = taskId;
      }
      if (Object.keys(patch).length === 0 && !syncedDescription) {
        throw new AgentToolRefusal("Pass at least one field to change.");
      }
      // A new level and a synced item's title go to the tracker at once,
      // with no Undo (ADR 0034), before the other fields, whose Undo then
      // never brings back a value the tracker no longer has.
      const writesToSource = "priority" in patch && canWriteToSource(item);
      let trackerWrite: TrackerWrite | undefined;
      const keptPatch: WorkItemPatch = { ...patch };
      const trackerPatch: WorkItemPatch = {};
      if (writesToSource) {
        trackerPatch.priority = patch.priority;
        delete keptPatch.priority;
      }
      if (writesTitle) {
        trackerPatch.title = patch.title;
        delete keptPatch.title;
      }
      if (Object.keys(trackerPatch).length > 0) {
        refuseWhileUserWriteWaits(item._id);
        asAgent(() =>
          localStore.saveWorkItemEdits(item._id, trackerPatch, {
            writesToSource,
            writesTitleToSource: writesTitle,
          }),
        );
        trackerWrite = await asAgent(() =>
          writeToTrackerAtOnce(null, [item._id], clientName),
        );
      }
      if (!syncedDescription) {
        const undoToken =
          Object.keys(keptPatch).length > 0
            ? asAgent(() =>
                localStore.updateWorkItemWithUndo(item._id, keptPatch),
              )
            : null;
        return outcome(
          item._id,
          undoToken,
          "Edited a backlog item",
          trackerWrite,
        );
      }
      // The text has no Undo: like the user's, it is written at once. The
      // other fields, and what its timelog sets, share one Undo, taken after
      // the write, which would leave an earlier one stale.
      const unchanged = syncedDescription.description === item.description;
      const before = unchanged
        ? localStore.snapshot()
        : asAgent(() =>
            localStore.saveWorkItemDescriptionText(
              item._id,
              syncedDescription.description,
            ),
          );
      const descriptionSave = await asAgent(() =>
        saveAgentDescription(
          item._id,
          syncedDescription.allowedLoss,
          unchanged,
          clientName,
        ),
      );
      const undoToken = asAgent(() =>
        localStore.applyWorkItemEditsSince(item._id, keptPatch, before),
      );
      const edited = outcome(
        item._id,
        undoToken,
        "Edited a backlog item",
        trackerWrite,
      );
      return { ...edited, output: { ...edited.output, descriptionSave } };
    }

    case "move_work_item": {
      const input = writeToolInputSchemas.move_work_item.parse(rawInput);
      const item = findWorkItemOrRefuse(state, input.item);
      const destination = requireWorkflowState(state, input.workflowStateId);
      refuseWhileUserWriteWaits(item._id);
      // Agent access is read before the move asks anything, and checked on
      // each item the move writes to its source, right before it saves.
      const writable = [
        item,
        ...getOpenSubitems(state, item._id, "close"),
      ].some(canWriteToSource);
      const checkAccess = writable
        ? await readAgentTrackerWriteAccess()
        : undefined;
      let result;
      try {
        result = await asAgent(() =>
          moveBacklogItem(item, destination._id, {
            includeSubitems: (target) =>
              resolveAgentIncludeSubitems(
                target,
                "close",
                input.includeSubitems,
              ),
            chooseSourceState: chooseMoveSourceState(input.sourceState),
            // Checked again once the states loaded: the user may have
            // changed the item, or a subitem it carries, meanwhile.
            beforeCommit: (workItemIds, sourceWriteIds) => {
              refuseWhileUserWriteWaits(item._id, ...workItemIds);
              const current = localStore.snapshot();
              for (const id of sourceWriteIds) {
                const written = findWorkItemOrRefuse(current, id);
                if (!checkAccess) {
                  throw new AgentToolRefusal(
                    "The item changed while Ajour prepared the move. Read it again with get_work_item.",
                  );
                }
                checkAccess(written);
              }
            },
          }),
        );
      } catch (error) {
        if (!(error instanceof SourceStatesLoadError)) throw error;
        throw new AgentToolRefusal(
          `Ajour couldn't load the item's source states: ${error.message}`,
        );
      }
      switch (result.kind) {
        case "unchanged":
          throw new AgentToolRefusal(
            `The item is already in ${destination.name}.`,
          );
        case "cancelled":
          throw new AgentToolRefusal(
            "The item changed while Ajour prepared the move. Read it again with get_work_item.",
          );
        case "moved": {
          // A move that writes to the tracker goes at once (ADR 0034).
          if (result.sourceWriteIds.length === 0) {
            return outcome(item._id, result.undoToken, result.title);
          }
          const trackerWrite = await asAgent(() =>
            writeToTrackerAtOnce(
              result.undoToken,
              result.sourceWriteIds,
              clientName,
            ),
          );
          return outcome(item._id, null, result.title, trackerWrite);
        }
      }
    }

    case "settle_work_item": {
      const input = writeToolInputSchemas.settle_work_item.parse(rawInput);
      const item = findWorkItemOrRefuse(state, input.item);
      assertAllowed(actionsFor(item), "settle");
      // Checked first, so a refused comment leaves the item as it was.
      const commentSource = input.comment
        ? await requireAgentCommentAccess(item, "readWrite")
        : undefined;
      if (commentSource && input.comment) {
        assertCommentFits(commentSource, input.comment);
      }
      const settle = await asAgent(() =>
        resolveSettleChange(item, input.sourceState),
      );
      if (settle.change) await requireAgentTrackerWriteAccess(item);
      const chosen = await asAgent(() =>
        withSettleChoices(item, settle.change, input),
      );
      const includeSubitems = await asAgent(() =>
        resolveAgentIncludeSubitems(item, "settle", input.includeSubitems),
      );
      refuseWhileUserWriteWaits(item._id);
      // The item's process hands it back with the settle, as the Settle
      // dialog does, read on the item as it is now (#1082).
      const { plan, settleChange: change } = withSettleHandBack(
        findWorkItemOrRefuse(localStore.snapshot(), item._id),
        {
          change: chosen,
          behavior: settle.behavior,
          handBack: input.handBack,
          settleStates: settle.states,
        },
      );
      const handBack =
        plan?.kind === "handBack"
          ? { outcome: "handedBack" as const }
          : plan?.kind === "refused"
            ? { outcome: "refused" as const, reason: plan.reason }
            : undefined;
      const undoToken = asAgent(() =>
        localStore.settleWorkItem(item._id, change, { includeSubitems }),
      );
      if (!undoToken) {
        throw new AgentToolRefusal(
          "The item changed while Ajour prepared the settle. Read it again with get_work_item.",
        );
      }
      const settled = findWorkItemOrRefuse(localStore.snapshot(), item._id);
      const action = `${settled.status === "archived" ? "Archived" : "Settled"}${handBack?.outcome === "handedBack" ? " and handed back" : ""} a backlog item`;
      const withHandBack = (result: AgentWriteOutcome): AgentWriteOutcome =>
        handBack
          ? { ...result, output: { ...result.output, handBack } }
          : result;
      // A settle that writes to the tracker goes at once (ADR 0034). One
      // that stays in Ajour keeps its Undo; its comment still goes at once.
      const settleWrite = settled.pendingSourceWrite
        ? await asAgent(() =>
            writeToTrackerAtOnce(undoToken, [item._id], clientName),
          )
        : undefined;
      const kept = settled.pendingSourceWrite ? null : undoToken;
      if (!commentSource || !input.comment) {
        return withHandBack(outcome(item._id, kept, action, settleWrite));
      }
      const { comment } = input;
      const trackerWrite = await asAgent(() =>
        postSettleCommentAtOnce(
          findWorkItemOrRefuse(localStore.snapshot(), item._id),
          commentSource,
          comment,
          clientName,
          settleWrite,
        ),
      );
      return withHandBack(outcome(item._id, kept, action, trackerWrite));
    }

    case "snooze_work_item": {
      const input = writeToolInputSchemas.snooze_work_item.parse(rawInput);
      const item = findWorkItemOrRefuse(state, input.item);
      assertAllowed(actionsFor(item), "snooze");
      const until = Date.parse(input.until);
      if (until <= now) {
        throw new AgentToolRefusal("Pick a time in the future.");
      }
      // Checked first, so a refused comment leaves the item awake.
      const { comment } = input;
      const commentSource = comment
        ? await requireAgentCommentAccess(item, "readWrite")
        : undefined;
      if (commentSource && comment) assertCommentFits(commentSource, comment);
      const undoToken = asAgent(() =>
        localStore.snoozeWorkItem(item._id, until),
      );
      if (!commentSource || !comment) {
        return outcome(item._id, undoToken, "Snoozed a backlog item");
      }
      // Comment and snooze (#1169): the snooze stays in Ajour and keeps its
      // Undo. The comment goes to the tracker at once, as a settle's does
      // when the settle stays in Ajour, where the comment editor's waits
      // for the Undo toast to close.
      const trackerWrite = await asAgent(() =>
        postSettleCommentAtOnce(
          findWorkItemOrRefuse(localStore.snapshot(), item._id),
          commentSource,
          comment,
          clientName,
          undefined,
        ),
      );
      return outcome(
        item._id,
        undoToken,
        "Snoozed a backlog item",
        trackerWrite,
      );
    }

    case "archive_work_item": {
      const input = writeToolInputSchemas.archive_work_item.parse(rawInput);
      const item = findWorkItemOrRefuse(state, input.item);
      assertAllowed(actionsFor(item), "archive");
      const undoToken = asAgent(() => localStore.archiveWorkItem(item._id));
      return outcome(item._id, undoToken, "Archived a backlog item");
    }

    case "delete_work_item": {
      const input = writeToolInputSchemas.delete_work_item.parse(rawInput);
      const item = findWorkItemOrRefuse(state, input.item);
      assertAllowed(actionsFor(item), "delete");
      // Delete takes the subitems at every depth, as its label says, and
      // leaves the tracker as it is.
      const subitemCount = getDescendantWorkItems(item, state.workItems).length;
      const undoToken = asAgent(() => localStore.deleteWorkItem(item._id));
      const subitems =
        subitemCount === 0
          ? ""
          : ` and ${subitemCount} ${subitemCount === 1 ? "subitem" : "subitems"}`;
      return {
        output: { workItemId: item._id, deleted: subitemCount + 1 },
        undoToken,
        action: `Deleted a backlog item${subitems}`,
        objectId: item._id,
        objectTitle: item.title,
        undoSubject: "backlog item",
      };
    }

    case "reorder_work_items": {
      const input = writeToolInputSchemas.reorder_work_items.parse(rawInput);
      const ids: string[] = [];
      for (const reference of input.items) {
        const { _id, title } = await resolveAgentItem({
          item: reference,
          connection: input.connection,
        });
        if (ids.includes(_id)) {
          throw new AgentToolRefusal(
            `"${title}" is listed twice. Name each item once.`,
          );
        }
        ids.push(_id);
      }
      // Naming an item may have refreshed it: check the items as they are.
      const current = localStore.snapshot();
      const items = ids.map((id) => findWorkItemOrRefuse(current, id));
      refuseReorder(current.backlogSortMode, items);
      const undoToken = asAgent(() => localStore.reorderWorkItemsWithUndo(ids));
      if (!undoToken) {
        throw new AgentToolRefusal("The items are already in this order.");
      }
      return {
        output: { reordered: ids.length },
        undoToken,
        action: `Reordered ${ids.length} backlog items`,
        objectId: ids[0]!,
        objectTitle: `${ids.length} backlog items`,
        undoSubject: "backlog item",
      };
    }

    case "set_source_state": {
      const input = writeToolInputSchemas.set_source_state.parse(rawInput);
      const item = findWorkItemOrRefuse(state, input.item);
      if (!canWriteToSource(item)) {
        throw new AgentToolRefusal(
          "This item is only in Ajour, or its plugin can't write to its source, so it has no source state to change.",
        );
      }
      const workflowStateName =
        state.workflowStates.find(
          (candidate) => candidate._id === item.workflowStateId,
        )?.name ?? "Its workflow state";
      const others = getOtherSourceStates(item);
      if (others.length === 0) {
        throw new AgentToolRefusal(
          `${workflowStateName} stands for no other state in the item's source. Use move_work_item to move the item to another workflow state.`,
        );
      }
      assertAllowed(
        getBacklogItemActions(item, {
          ...backlogActionOptions(state, item, now),
          otherSourceStateCount: others.length,
        }),
        "change-source-state",
      );
      await requireAgentTrackerWriteAccess(item);
      let options: string[];
      try {
        options = await loadChangeableSourceStates(item);
      } catch (error) {
        if (!(error instanceof SourceStatesLoadError)) throw error;
        throw new AgentToolRefusal(
          `Ajour couldn't load the item's source states: ${error.message}`,
        );
      }
      if (options.length === 0) {
        throw new AgentToolRefusal(
          "The item changed while Ajour read its source states, or its source lists none of them now. Read it again with get_work_item.",
        );
      }
      const key = normalizeSourceStatusKey(input.sourceState);
      const label = options.find(
        (candidate) => normalizeSourceStatusKey(candidate) === key,
      );
      if (!label) {
        throw new AgentToolRefusal(
          `${input.sourceState} is not another state that ${workflowStateName} stands for in the item's source. Call again with sourceState, one of: ${options.join(", ")}. To change the workflow state too, use move_work_item.`,
        );
      }
      refuseWhileUserWriteWaits(item._id);
      const undoToken = asAgent(() =>
        localStore.changeWorkItemSourceState(item._id, label),
      );
      // The new state goes to the tracker at once (ADR 0034).
      const trackerWrite = await asAgent(() =>
        writeToTrackerAtOnce(undoToken, [item._id], clientName),
      );
      return outcome(
        item._id,
        null,
        `Set the source state to ${label}`,
        trackerWrite,
      );
    }

    case "unsettle_work_item":
    case "unsnooze_work_item":
    case "restore_work_item":
    case "pin_work_item":
    case "unpin_work_item": {
      const input = writeToolInputSchemas[tool].parse(rawInput);
      const item = findWorkItemOrRefuse(state, input.item);
      // A menu lists Pin or Unpin, whichever the item takes.
      if (tool === "pin_work_item" && item.pinnedAt !== undefined) {
        throw new AgentToolRefusal("The item is already pinned.");
      }
      if (tool === "unpin_work_item" && item.pinnedAt === undefined) {
        throw new AgentToolRefusal("The item isn't pinned.");
      }
      // These store commands keep no undo of their own: Ajour gives the
      // agent one (ADR 0042).
      const reverse = {
        unsettle_work_item: {
          actionId: "unsettle",
          label: "Unsettled a backlog item",
          run: () => localStore.unsettleWorkItem(item._id),
        },
        unsnooze_work_item: {
          actionId: "unsnooze",
          label: "Ended a snooze",
          run: () => localStore.unsnoozeWorkItem(item._id),
        },
        restore_work_item: {
          actionId: "restore",
          label: "Restored a backlog item",
          run: () => localStore.restoreWorkItem(item._id),
        },
        pin_work_item: {
          actionId: "pin",
          label: "Pinned a backlog item",
          run: () => localStore.pinWorkItem(item._id),
        },
        unpin_work_item: {
          actionId: "unpin",
          label: "Unpinned a backlog item",
          run: () => localStore.unpinWorkItem(item._id),
        },
      } satisfies Record<
        typeof tool,
        { actionId: BacklogItemActionId; label: string; run: () => void }
      >;
      const { actionId, label, run } = reverse[tool];
      assertAllowed(actionsFor(item), actionId);
      const { undoToken } = localStore.runWithUndo(run);
      return outcome(item._id, undoToken, label);
    }
  }
}
