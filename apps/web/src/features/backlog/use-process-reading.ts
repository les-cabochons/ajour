import { useMemo, useSyncExternalStore } from "react";
import {
  processConnectionsOf,
  readProcess,
  type ProcessOffer,
  type ProcessReading,
} from "@/domain/backlog/process-profiles";
import type { LocalAppState } from "@/domain/local-state";
import {
  getCachedPluginsOverview,
  subscribePluginsOverview,
} from "@/lib/app-api";
import { useHandoffMarks } from "@/lib/handoffs";

/**
 * The process reading of the stored items (`readProcess`), kept current with
 * the plugins' shipped profiles, the user's process settings and the live
 * handoffs, and the connections whose plugin ships any profile, and whether
 * any is on. One reading per render of the items, so each row asks it
 * instead of applying a profile's rules.
 */
export function useProcessReading(
  state: Pick<
    LocalAppState,
    "workItems" | "processProfiles" | "workflowStates"
  >,
): {
  process: ProcessReading;
  offers: readonly ProcessOffer[];
  /** Whether any connection turns any profile on. */
  anyOn: boolean;
} {
  const overview = useSyncExternalStore(
    subscribePluginsOverview,
    getCachedPluginsOverview,
    getCachedPluginsOverview,
  );
  const { connections, offers } = useMemo(
    () => processConnectionsOf(overview, state.processProfiles),
    [overview, state.processProfiles],
  );
  // The one map every row's handoff mark comes from: With reads it first.
  const handoffs = useHandoffMarks();
  const process = useMemo(
    () =>
      readProcess({
        connections,
        items: state.workItems,
        workflowStates: state.workflowStates,
        handoffs,
      }),
    [connections, state.workItems, state.workflowStates, handoffs],
  );
  const anyOn = useMemo(
    () =>
      connections.some((connection) => process.isOn(connection.connectionId)),
    [connections, process],
  );
  return { process, offers, anyOn };
}
