import {
  appControlWriteToolInputSchemas,
  type AppControlToolResult,
} from "@ajour/shared/agent-tools";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import {
  countWorkItemsInWorkflowState,
  getWorkflowStateMoveTargets,
  NEW_WORKFLOW_STATE_COLOR,
} from "@/domain/backlog/workflow-states";
import type { LocalAppState, LocalWorkflowState } from "@/domain/local-state";
import type { AgentWriteOutcome } from "@/features/agents/agent-write-tools";
import { localStore } from "@/lib/local-store";

/*
 * The workflow state tools (#1170), app control tools (ADR 0042): Settings ›
 * Workflow's Add state, a row's name, color and Done switch, Move up and
 * Move down, and Remove with its dialog's choice of where the items go.
 * Each runs the store action the page runs, with its refusals, and has an
 * Undo, also where the page offers none.
 */

type AgentWorkflowState = AppControlToolResult<"add_workflow_state">;

/** A workflow state as the tools answer it, at its board position, 1 first. */
export function toAgentWorkflowState(
  state: Pick<LocalAppState, "workItems">,
  status: LocalWorkflowState,
  index: number,
): AgentWorkflowState {
  return {
    id: status._id,
    name: status.name,
    color: status.color,
    done: status.done === true,
    position: index + 1,
    itemCount: countWorkItemsInWorkflowState(state, status._id),
  };
}

/** The workflow state a call names, by id or by name, case aside. */
function findWorkflowState(state: LocalAppState, reference: string) {
  const wanted = reference.trim();
  const status =
    state.workflowStates.find((candidate) => candidate._id === wanted) ??
    state.workflowStates.find(
      (candidate) =>
        candidate.name.trim().toLocaleLowerCase() ===
        wanted.toLocaleLowerCase(),
    );
  if (!status) {
    throw new AgentToolRefusal(
      `Ajour has no workflow state ${wanted}. get_preferences lists them under workflow.states.`,
    );
  }
  return status;
}

/** The state as the store left it, for the answer. */
function answerFor(statusId: string): AgentWorkflowState {
  const state = localStore.snapshot();
  const index = state.workflowStates.findIndex(
    (candidate) => candidate._id === statusId,
  );
  return toAgentWorkflowState(state, state.workflowStates[index]!, index);
}

/**
 * Runs a store action the page runs, and turns its refusal into the
 * agent's: the page shows the same message, such as "Workflow state
 * already exists.".
 */
function asPageRefusal<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    // The workflow transitions refuse with a plain Error and its reason.
    if (error instanceof Error && error.constructor === Error) {
      throw new AgentToolRefusal(error.message);
    }
    throw error;
  }
}

function addWorkflowState(rawInput: unknown): AgentWriteOutcome {
  const { name, color } =
    appControlWriteToolInputSchemas.add_workflow_state.parse(rawInput);
  const { result: statusId, undoToken } = asPageRefusal(() =>
    localStore.runWithUndo(() =>
      localStore.addWorkflowState(name, color ?? NEW_WORKFLOW_STATE_COLOR),
    ),
  );
  const output = answerFor(statusId);
  return {
    output,
    undoToken,
    action: "Added the workflow state",
    objectId: output.id,
    objectTitle: output.name,
    undoSubject: "workflow state",
  };
}

function renameWorkflowState(rawInput: unknown): AgentWriteOutcome {
  const input =
    appControlWriteToolInputSchemas.rename_workflow_state.parse(rawInput);
  if (
    input.name === undefined &&
    input.color === undefined &&
    input.done === undefined
  ) {
    throw new AgentToolRefusal(
      "Give the state a new name, color or done, so Ajour has something to change.",
    );
  }
  const status = findWorkflowState(localStore.snapshot(), input.state);
  const { undoToken } = asPageRefusal(() =>
    localStore.runWithUndo(() =>
      localStore.updateWorkflowState(status._id, {
        name: input.name ?? status.name,
        color: input.color ?? status.color,
        ...(input.done === undefined ? {} : { done: input.done }),
      }),
    ),
  );
  const output = answerFor(status._id);
  return {
    output,
    undoToken,
    action:
      output.name === status.name
        ? "Changed the workflow state"
        : `Renamed ${status.name} to ${output.name}`,
    objectId: output.id,
    objectTitle: output.name,
    undoSubject: "workflow state",
  };
}

function moveWorkflowState(rawInput: unknown): AgentWriteOutcome {
  const input =
    appControlWriteToolInputSchemas.move_workflow_state.parse(rawInput);
  const state = localStore.snapshot();
  const status = findWorkflowState(state, input.state);
  const count = state.workflowStates.length;
  if (input.position > count) {
    throw new AgentToolRefusal(
      `The workflow has ${count} states: give a position from 1 to ${count}.`,
    );
  }
  const from = state.workflowStates.indexOf(status);
  const to = input.position - 1;
  const step = to < from ? -1 : 1;
  // Move up and Move down, once per place, as one action with one Undo.
  const { undoToken } = localStore.runWithUndo(() => {
    for (let index = from; index !== to; index += step) {
      localStore.moveWorkflowState(status._id, step);
    }
  });
  const output = answerFor(status._id);
  return {
    output,
    undoToken,
    action: `Moved the workflow state to position ${output.position}`,
    objectId: output.id,
    objectTitle: output.name,
    undoSubject: "workflow state",
  };
}

function deleteWorkflowState(rawInput: unknown): AgentWriteOutcome {
  const input =
    appControlWriteToolInputSchemas.delete_workflow_state.parse(rawInput);
  const state = localStore.snapshot();
  const status = findWorkflowState(state, input.state);
  const itemCount = countWorkItemsInWorkflowState(state, status._id);
  const targets = getWorkflowStateMoveTargets(state, status._id);
  const moveTo =
    input.moveItemsTo === undefined
      ? undefined
      : findWorkflowState(state, input.moveItemsTo);
  // The page asks where the items go when another state of their kind can
  // take them: an agent says so with moveItemsTo.
  if (itemCount > 0 && !moveTo && targets.length > 0) {
    const items = itemCount === 1 ? "1 item is" : `${itemCount} items are`;
    throw new AgentToolRefusal(
      `${items} in ${status.name}. Call again with moveItemsTo, one of: ${targets.map((target) => target.name).join(", ")}.`,
    );
  }
  const undoToken = asPageRefusal(() =>
    localStore.deleteWorkflowState(status._id, moveTo?._id),
  );
  return {
    output: {
      id: status._id,
      name: status.name,
      itemCount,
      ...(moveTo && itemCount > 0
        ? { movedTo: { id: moveTo._id, name: moveTo.name } }
        : {}),
    },
    undoToken,
    action: `Removed the workflow state ${status.name}`,
    objectId: status._id,
    objectTitle: status.name,
    undoSubject: "workflow state",
  };
}

export const WORKFLOW_STATE_TOOLS = {
  add_workflow_state: addWorkflowState,
  rename_workflow_state: renameWorkflowState,
  move_workflow_state: moveWorkflowState,
  delete_workflow_state: deleteWorkflowState,
} as const;
