import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { PluginsOverview } from "@ajour/shared";
import {
  anyProcessOn,
  processConnectionsOf,
  readProcess,
  type ProcessConnection,
  type ProcessOffer,
  type ProcessReading,
} from "@/domain/backlog/process-profiles";
import type { HandoffMark } from "@/domain/handoffs/handoffs";
import type { LocalAppState, LocalWorkItem } from "@/domain/local-state";
import {
  getCachedPluginsOverview,
  subscribePluginsOverview,
} from "@/lib/app-api";
import { useHandoffListKnown, useHandoffMarks } from "@/lib/handoffs";
import { useLocalStateField } from "@/lib/local-hooks";
import { recordNeedsYou, useWaitingSince } from "@/lib/needs-you-since";
import { useSourceItems } from "@/lib/source-items";
import type { SourceItem } from "@/domain/backlog/source-items";

type ConnectionsInput = [
  PluginsOverview | null | undefined,
  LocalAppState["processProfiles"],
];
type ReadingInput = [
  readonly ProcessConnection[],
  readonly LocalWorkItem[],
  LocalAppState["workflowStates"],
  ReadonlyMap<string, HandoffMark>,
  readonly SourceItem[],
];

/**
 * The last connections and reading, shared by every caller with the same
 * inputs: the page and the sidebar's Needs you section read one reading
 * per store write, and each item's With is worked out once for both.
 */
let lastConnections:
  | { input: ConnectionsInput; value: ReturnType<typeof processConnectionsOf> }
  | undefined;
let lastReading: { input: ReadingInput; value: ProcessReading } | undefined;

function sameInput(left: readonly unknown[], right: readonly unknown[]) {
  return left.every((value, index) => value === right[index]);
}

function sharedConnections(...input: ConnectionsInput) {
  if (!lastConnections || !sameInput(lastConnections.input, input)) {
    lastConnections = { input, value: processConnectionsOf(...input) };
  }
  return lastConnections.value;
}

function sharedReading(...input: ReadingInput) {
  if (!lastReading || !sameInput(lastReading.input, input)) {
    const [connections, items, workflowStates, handoffs, sourceItems] = input;
    lastReading = {
      input,
      value: readProcess({
        connections,
        items,
        workflowStates,
        handoffs,
        sourceItems,
      }),
    };
  }
  return lastReading.value;
}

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
  const { connections, offers } = sharedConnections(
    overview,
    state.processProfiles,
  );
  const process = sharedReading(
    connections,
    state.workItems,
    state.workflowStates,
    handoffs,
    sourceItems,
  );
  const anyOn = useMemo(
    () => anyProcessOn(connections, process),
    [connections, process],
  );
  return { process, offers, anyOn };
}

/**
 * Needs you (#1081): the items with the user, and when each started
 * waiting, for the sidebar's section, which records the waits. It reads
 * only the work items, the process settings, the workflow and the
 * handoffs, so a store write that changes none of them renders nothing,
 * and shares the reading Backlog and the spec page build from the same
 * fields.
 */
export function useNeedsYou(): {
  items: readonly LocalWorkItem[];
  since: Readonly<Record<string, number>>;
} {
  const workItems = useLocalStateField("workItems");
  const processProfiles = useLocalStateField("processProfiles");
  const workflowStates = useLocalStateField("workflowStates");
  const handoffs = useHandoffMarks();
  const { process } = useProcessReading(
    { workItems, processProfiles, workflowStates },
    handoffs,
  );
  const items = process.needsYou();
  const since = useWaitingSince();
  useRecordNeedsYou(process);
  return { items, since };
}

/**
 * Records when each item with the user started waiting while `enabled`:
 * the sidebar's section does it, and Backlog's With: You view too, for the
 * narrow view and a hidden sidebar, which have no section.
 */
export function useRecordNeedsYou(process: ProcessReading, enabled = true) {
  // Until the plugins say which profiles they ship, nothing reads as with
  // the user, and until the bridge's first handoff snapshot, no spec a
  // handoff waits on does: recording then would forget those waits at each
  // start.
  const overviewKnown =
    useSyncExternalStore(
      subscribePluginsOverview,
      getCachedPluginsOverview,
      getCachedPluginsOverview,
    ) != null;
  const handoffsKnown = useHandoffListKnown();
  const items =
    enabled && overviewKnown && handoffsKnown ? process.needsYou() : undefined;
  useEffect(() => {
    if (items) recordNeedsYou(items.map((item) => item._id));
  }, [items]);
}
