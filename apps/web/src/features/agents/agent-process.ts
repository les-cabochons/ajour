import type { PluginsOverview } from "@ajour/shared";
import type { AgentProcess } from "@/domain/agents/agent-spec-reads";
import {
  anyProcessOn,
  processConnectionsOf,
  readProcess,
  settingsNameShippedProfile,
} from "@/domain/backlog/process-profiles";
import type { LocalAppState } from "@/domain/local-state";
import { getCachedPluginsOverview, getPluginsOverview } from "@/lib/app-api";
import { readHandoffMarks } from "@/lib/handoffs";
import { localStore } from "@/lib/local-store";
import { getSourceItems } from "@/lib/source-items";
import { withinDeadline } from "@/lib/within-deadline";

/**
 * How long a spec read waits for the plugins overview when the window has
 * none cached yet: well inside the bridge's 10-second timeout.
 */
export const PROCESS_OVERVIEW_DEADLINE_MS = 2_000;

/**
 * The plugins overview the window holds, else the local API's within the
 * deadline when `ask`. Undefined past it or on a failure: copies still read
 * from the settings, the offers are unknown, and a plugin's profile the
 * settings turn on can't be read (`pluginsUnread`).
 */
async function overviewFor(ask: boolean): Promise<PluginsOverview | undefined> {
  const cached = getCachedPluginsOverview();
  if (cached || !ask) return cached ?? undefined;
  return withinDeadline(getPluginsOverview(), PROCESS_OVERVIEW_DEADLINE_MS);
}

/**
 * The process reading an agent's spec reads answer from: the same inputs
 * as the Backlog page's (`useProcessReading`), the stored items, the
 * plugins' shipped profiles, the user's process settings, the live handoff
 * marks and the source items, read once per call. `state` is the store
 * the reading read, taken after the overview arrives, for the tool to shape.
 *
 * Without a cached overview, `list_specs` and `get_spec` wait for one
 * (`always`); `get_work_item` waits only when the user keeps process
 * settings, so a plain item read never waits on the plugins.
 */
export async function readAgentProcess(
  waitForOverview: "always" | "withSettings",
): Promise<{ state: LocalAppState; process: AgentProcess }> {
  const hasSettings =
    Object.keys(localStore.snapshot().processProfiles ?? {}).length > 0;
  const overview = await overviewFor(
    waitForOverview === "always" || hasSettings,
  );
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
      // Without the overview, Ajour can't tell which connections ship one.
      offers: overview ? offers : undefined,
      anyOn: anyProcessOn(connections, reading),
      pluginsUnread:
        !overview && settingsNameShippedProfile(state.processProfiles),
    },
  };
}
