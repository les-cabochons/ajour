import {
  processConnectionsOf,
  readProcess,
  type ProcessHandBack,
  type ProcessSettleChoice,
} from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";
import { getCachedPluginsOverview } from "@/lib/app-api";
import { readHandoffMarks } from "@/lib/handoffs";
import { localStore } from "@/lib/local-store";

/**
 * What Settle would hand back on the item now (#1082), from the stored
 * items, the user's process settings, the plugins' flags and the live
 * handoffs. Undefined while no profile is on, so Settle stays as it was.
 * The rules live in `readProcess(...).handBackOf`; this only gathers what
 * it reads.
 */
export function readSettleHandBack(
  workItem: LocalWorkItem,
  settle: ProcessSettleChoice = {},
): ProcessHandBack | undefined {
  const state = localStore.snapshot();
  if (!state.processProfiles?.[workItem.sourceConnectionId ?? ""]) {
    return undefined;
  }
  const { connections } = processConnectionsOf(
    getCachedPluginsOverview(),
    state.processProfiles,
  );
  const item =
    state.workItems.find((candidate) => candidate._id === workItem._id) ??
    workItem;
  return readProcess({
    connections,
    items: state.workItems,
    workflowStates: state.workflowStates,
    handoffs: readHandoffMarks(),
  }).handBackOf(item, settle);
}
