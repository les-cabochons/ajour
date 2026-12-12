import { setHandoffVisibility } from "@/lib/app-api";
import { useEffect } from "react";
import type { AgentsSnapshot } from "@ajour/shared/agent-tools";
import { showActionToast } from "@/components/ui/toast";
import { receiveAgentTurnEvent } from "@/lib/agent-turns";
import { connectMcpBridge } from "@/lib/mcp-bridge";
import { setScheduledTasks } from "@/lib/scheduled-tasks";
import { adoptTaskChat } from "@/lib/timesheet-chats";
import { useMcpSettings } from "@/lib/mcp-settings";
import {
  openAgentPanel,
  setAgentBridgeStatus,
  setAgentsSnapshot,
  useAgentBridgeState,
} from "@/features/agents/agent-bridge-state";
import { runAgentToolCall } from "@/features/agents/agent-tool-runner";

const QUESTION_PREVIEW_LENGTH = 80;

/** Closes the toast of each question that has one, by question id. */
const questionToasts = new Map<string, () => void>();

/**
 * Shows a toast for each open question that has none yet, and closes the toast
 * of a question that is no longer open, such as one answered in the panel.
 */
function syncQuestionToasts(snapshot: AgentsSnapshot) {
  const open = new Set(snapshot.openQuestions.map((question) => question.id));
  for (const [id, close] of questionToasts) {
    if (open.has(id)) continue;
    close();
    questionToasts.delete(id);
  }
  for (const question of snapshot.openQuestions) {
    if (questionToasts.has(question.id)) continue;
    const text =
      question.text.length > QUESTION_PREVIEW_LENGTH
        ? `${question.text.slice(0, QUESTION_PREVIEW_LENGTH - 1)}…`
        : question.text;
    questionToasts.set(
      question.id,
      showActionToast({
        title: `${question.client.name} asks: ${text}`,
        actionLabel: "Answer",
        onAction: openAgentPanel,
      }),
    );
  }
}

/**
 * Keeps the window bridge open for agents, handoffs and the agent panel's
 * chats. With MCP off it subscribes to the handoff route, which still
 * carries the chat's turn events and its client's tool calls, and runs them.
 * Mount once in the app shell.
 */
export function AgentBridgeHost() {
  const settings = useMcpSettings();
  const { snapshot, panelOpen } = useAgentBridgeState();
  const enabled = settings.kind === "ready" && settings.settings.enabled;

  useEffect(() => {
    if (settings.kind !== "ready") {
      setAgentBridgeStatus("off");
      return;
    }
    return connectMcpBridge(
      {
        runToolCall: runAgentToolCall,
        // The status is the stream's either way: with MCP off it still
        // carries the agent panel chat's tool calls and replies.
        onStatus: (status) => {
          setAgentBridgeStatus(status);
          if (status === "connected")
            void setHandoffVisibility(
              document.visibilityState !== "hidden",
            ).catch(() => undefined);
        },
        onAgents: setAgentsSnapshot,
        onAgentTurn: receiveAgentTurnEvent,
        onScheduledTasks: setScheduledTasks,
        onTaskChatStarted: adoptTaskChat,
      },
      // Keep the MCP tool route while enabled. The handoff route also accepts
      // subscriptions while MCP is off; both carry handoff snapshots.
      enabled ? "/api/mcp/bridge" : "/api/handoffs/bridge",
    );
  }, [enabled, settings.kind]);

  useEffect(() => {
    if (settings.kind !== "ready") return;
    const update = () => {
      void setHandoffVisibility(document.visibilityState !== "hidden").catch(
        () => undefined,
      );
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, [settings.kind]);

  // Snapshots come from the stream and from the panel's answers.
  useEffect(() => {
    if (snapshot) syncQuestionToasts(snapshot);
  }, [snapshot]);

  // The panel shows every open question, so its toasts have done their job.
  useEffect(() => {
    if (panelOpen) questionToasts.forEach((close) => close());
  }, [panelOpen]);

  return null;
}
