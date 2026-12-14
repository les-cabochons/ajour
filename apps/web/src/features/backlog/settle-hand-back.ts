import { BACKLOG_WRITE_LIST_MAX } from "@ajour/shared";
import { sourceWriteListOverLimit } from "@/domain/backlog/backlog-item-lifecycle";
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

/** Why a settle that stays local hands nothing back. */
export const CANT_WRITE_SOURCE = "Its plugin can't write to the source now.";

/**
 * What Settle would hand back on the item now (#1082), from the stored
 * items, the user's process settings, the plugins' flags and the live
 * handoffs. Undefined while no profile is on, so Settle stays as it was.
 * The rules live in `readProcess(...).handBackOf`; this only gathers what
 * it reads. A hand-back whose labels would take the item's waiting write,
 * such as one held for Sync review, past what one write sends is refused:
 * the plugin would refuse the write whole (#1093).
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
  const plan = readProcess({
    connections,
    items: state.workItems,
    workflowStates: state.workflowStates,
    handoffs: readHandoffMarks(),
  }).handBackOf(item, settle);
  if (plan?.kind !== "handBack") return plan;
  const over = sourceWriteListOverLimit(item, plan.change);
  if (!over) return plan;
  const tool =
    connections.find(
      (connection) => connection.connectionId === item.sourceConnectionId,
    )?.toolName ?? "its tracker";
  return {
    kind: "refused",
    reason: `One write to ${tool} sends at most ${BACKLOG_WRITE_LIST_MAX} ${over === "labels" ? "labels" : "blocking links"} each way, and the item's waiting change would pass that.`,
  };
}
