import type { PluginsOverview } from "@ajour/shared";
import type { AgentProcess } from "@/domain/agents/agent-spec-reads";
import {
  processConnectionsOf,
  readProcess,
} from "@/domain/backlog/process-profiles";
import type { LocalAppState } from "@/domain/local-state";
import { getCachedPluginsOverview, getPluginsOverview } from "@/lib/app-api";
import { readHandoffMarks } from "@/lib/handoffs";
import { localStore } from "@/lib/local-store";
import { getSourceItems } from "@/lib/source-items";

/**
 * How long a spec read waits for the plugins overview when the window has
 * none cached yet: well inside the bridge's 10-second timeout.
 */
export const PROCESS_OVERVIEW_DEADLINE_MS = 2_000;

/**
 * The plugins overview the window holds; when it holds none and the user
 * keeps process settings, the local API's, within the deadline. Undefined
 * past it or on a failure: copies still read from the settings.
 */
async function overviewFor(
  state: Pick<LocalAppState, "processProfiles">,
): Promise<PluginsOverview | undefined> {
  const cached = getCachedPluginsOverview();
  if (cached) return cached;
  if (Object.keys(state.processProfiles ?? {}).length === 0) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), PROCESS_OVERVIEW_DEADLINE_MS);
  });
  try {
    return await Promise.race([
      getPluginsOverview().catch(() => undefined),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The process reading an agent's spec reads answer from: the same inputs
 * as the Backlog page's (`useProcessReading`), the stored items, the
 * plugins' shipped profiles, the user's process settings, the live handoff
 * marks and the source items, read once per call. `state` is the store
 * the reading read, taken after the overview arrives, for the tool to shape.
 */
export async function readAgentProcess(): Promise<{
  state: LocalAppState;
  process: AgentProcess;
}> {
  const overview = await overviewFor(localStore.snapshot());
  const state = localStore.snapshot();
  const { connections, offers } = processConnectionsOf(
    overview,
    state.processProfiles,
  );
  const reading = readProcess({
    connections,
    items: state.workItems,
    workflowStates: state.workflowStates,
    handoffs: readHandoffMarks(),
    sourceItems: getSourceItems(),
  });
  return {
    state,
    process: {
      reading,
      offers,
      anyOn: connections.some((connection) =>
        reading.isOn(connection.connectionId),
      ),
    },
  };
}
