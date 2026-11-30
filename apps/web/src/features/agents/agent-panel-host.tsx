import { lazy, Suspense, useEffect, useState } from "react";
import {
  answerAgentQuestion,
  asPoll,
  dismissAgentSession,
  markAgentsSeen,
  stopAgentRun,
} from "@/lib/app-api";
import {
  closeAgentPanel,
  openAgentPanel,
  setAgentsSnapshot,
  toggleAgentPanel,
  useAgentBridgeState,
} from "@/features/agents/agent-bridge-state";
import { useAgentPanelAvailable } from "@/features/agents/agent-indicator";
import type { SessionActions } from "@/features/agents/agent-session-cards";
import { refreshAgentRunner, useAgentRunner } from "@/lib/agent-runner";
import { useShortcut } from "@/lib/shortcut-handlers";

/**
 * The panel and its chat load the first time the panel opens, so the shell
 * never loads them for a window that doesn't open it.
 */
const AgentPanel = lazy(() =>
  import("@/features/agents/agent-panel").then((module) => ({
    default: module.AgentPanel,
  })),
);

/** How often the host asks the API whether the run is still going. */
const RUN_POLL_MS = 5000;

async function answer(questionId: string, text: string) {
  setAgentsSnapshot(await answerAgentQuestion(questionId, text));
}

async function dismiss(sessionId: string) {
  setAgentsSnapshot(await dismissAgentSession(sessionId));
}

async function stop(runId: string) {
  setAgentsSnapshot(await stopAgentRun(runId));
  await refreshAgentRunner();
}

function markSeen() {
  void markAgentsSeen()
    .then(setAgentsSnapshot)
    .catch(() => undefined);
}

/** Cmd/Ctrl+J, registered only while the panel has something to offer. */
function AgentPanelShortcut() {
  useShortcut("app.agent-panel", toggleAgentPanel, "app");
  return null;
}

/**
 * Wires the agent panel to the MCP bridge's snapshot and the local API's
 * answer, dismiss, stop and seen routes. Mount once in the app shell, beside
 * the page, where the wide window docks the panel. `shownDate` is the day
 * the page shows, whose week the chat's composer names.
 */
export function AgentPanelHost({ shownDate }: { shownDate: string }) {
  const { snapshot, panelOpen } = useAgentBridgeState();
  const runner = useAgentRunner();
  const available = useAgentPanelAvailable();
  const currentRunId =
    runner.kind === "ready" ? (runner.overview.currentRun?.id ?? null) : null;

  // The API owns the run. Refresh when a runner session changes state, and
  // poll while a run is going: the CLI can outlive its session, and Stop
  // must go away once the run does.
  const runnerSessionKey = (snapshot?.sessions ?? [])
    .filter((session) => session.runId)
    .map((session) => `${session.runId}:${session.state}`)
    .join(",");
  useEffect(() => {
    if (!runnerSessionKey && !currentRunId) return;
    // Status reads that follow the run: polls, which record nothing.
    void asPoll(() => refreshAgentRunner());
    if (!currentRunId) return;
    const timer = setInterval(
      () => void asPoll(() => refreshAgentRunner()),
      RUN_POLL_MS,
    );
    return () => clearInterval(timer);
  }, [runnerSessionKey, currentRunId]);

  // Once opened, the panel stays mounted, so the narrow sheet can close.
  const [opened, setOpened] = useState(panelOpen);
  if (panelOpen && !opened) setOpened(true);

  const actions: SessionActions = {
    onAnswer: answer,
    onDismiss: dismiss,
    onStop: stop,
    currentRunId,
  };

  return (
    <>
      {available ? <AgentPanelShortcut /> : null}
      {opened ? (
        <Suspense fallback={null}>
          <AgentPanel
            snapshot={snapshot}
            open={panelOpen}
            onOpenChange={(open) =>
              open ? openAgentPanel() : closeAgentPanel()
            }
            actions={actions}
            onSeen={markSeen}
            shownDate={shownDate}
          />
        </Suspense>
      ) : null}
    </>
  );
}
