import { useMemo, useSyncExternalStore } from "react";
import {
  processConnectionsOf,
  readProcess,
  type ProcessOffer,
  type ProcessReading,
} from "@/domain/backlog/process-profiles";
import type { HandoffMark } from "@/domain/handoffs/handoffs";
import type { LocalAppState } from "@/domain/local-state";
import {
  getCachedPluginsOverview,
  subscribePluginsOverview,
} from "@/lib/app-api";
import { useSourceItems } from "@/lib/source-items";

/**
 * The process reading of the stored items (`readProcess`), kept current with
 * the plugins' shipped profiles, the user's process settings and the live
 * handoffs, and the connections whose plugin ships any profile, and whether
 * any is on. One reading per render of the items, so each row asks it
 * instead of applying a profile's rules. `handoffs` is the page's one map
 * of handoff marks (`useHandoffMarks`), which With reads first. Blocking
 * order reads a blocker that isn't a backlog item from the source items.
 */
export function useProcessReading(
  state: Pick<
    LocalAppState,
    "workItems" | "processProfiles" | "workflowStates"
  >,
  handoffs: ReadonlyMap<string, HandoffMark>,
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
  const sourceItems = useSourceItems();
  const { connections, offers } = useMemo(
    () => processConnectionsOf(overview, state.processProfiles),
    [overview, state.processProfiles],
  );
  const process = useMemo(
    () =>
      readProcess({
        connections,
        items: state.workItems,
        workflowStates: state.workflowStates,
        handoffs,
        sourceItems,
      }),
    [connections, state.workItems, state.workflowStates, handoffs, sourceItems],
  );
  const anyOn = useMemo(
    () =>
      connections.some((connection) => process.isOn(connection.connectionId)),
    [connections, process],
  );
  return { process, offers, anyOn };
}
