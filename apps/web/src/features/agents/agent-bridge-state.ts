import { useSyncExternalStore } from "react";
import type { AgentsSnapshot } from "@ajour/shared/agent-tools";
import type { AgentBridgeStatus } from "@/domain/agents/agent-indicator";
import { rememberTaskSessions } from "@/lib/timesheet-chats";

interface AgentBridgeState {
  status: AgentBridgeStatus;
  /** Null until the API sends the first snapshot. */
  snapshot: AgentsSnapshot | null;
  panelOpen: boolean;
}

let state: AgentBridgeState = {
  status: "off",
  snapshot: null,
  panelOpen: false,
};
const listeners = new Set<() => void>();

function update(patch: Partial<AgentBridgeState>) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

/**
 * The window bridge's status. The panel stays as it is: with MCP off it
 * still holds the chat.
 */
export function setAgentBridgeStatus(status: AgentBridgeStatus) {
  if (state.status === status) return;
  update({ status });
}

export function setAgentsSnapshot(snapshot: AgentsSnapshot) {
  update({ snapshot });
  // A task chat keeps its run's last state for after a restart.
  rememberTaskSessions(snapshot.sessions);
}

export function openAgentPanel() {
  update({ panelOpen: true });
}

export function closeAgentPanel() {
  update({ panelOpen: false });
}

/** The agent panel's shortcut: opens it, or closes it while open. */
export function toggleAgentPanel() {
  update({ panelOpen: !state.panelOpen });
}

export function useAgentBridgeState(): AgentBridgeState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}
