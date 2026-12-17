import { memo, useEffect, useMemo, useSyncExternalStore } from "react";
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
 * The reading a page holds now, when it read the plugins' profiles: what a
 * hand off falls back to when its own read fails (#1088). Undefined while
 * no page reads the process, or reads it without the plugins overview.
 */
export function pageProcessReading():
  { reading: ProcessReading; items: readonly LocalWorkItem[] } | undefined {
  if (!lastConnections?.input[0] || !lastReading) return undefined;
  return lastReading.input[0] === lastConnections.value.connections
    ? { reading: lastReading.value, items: lastReading.input[1] }
    : undefined;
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
 * The reading Needs you reads (#1081). It reads only the work items, the
 * process settings, the workflow and the handoffs, so a store write that
 * changes none of them renders nothing, and it shares the reading Backlog
 * and the spec page build from the same fields.
 */
function useNeedsYouProcess(): ProcessReading {
  const workItems = useLocalStateField("workItems");
  const processProfiles = useLocalStateField("processProfiles");
  const workflowStates = useLocalStateField("workflowStates");
  const handoffs = useHandoffMarks();
  return useProcessReading(
    { workItems, processProfiles, workflowStates },
    handoffs,
  ).process;
}

/**
 * Whether an item is the user's own work (#1154), for the sidebar's list,
 * which keeps to it as Backlog's everyday groupings do. Always true while
 * no profile is on.
 */
export function useIsUsersWork(): (item: LocalWorkItem) => boolean {
  return useNeedsYouProcess().isUsers;
}

/**
 * Needs you (#1081): the items with the user, and when each started
 * waiting, for the sidebar's section and the peek's reply, with the reading
 * they come from, for their reasons. `RecordsNeedsYou` records the waits.
 */
export function useNeedsYou(): {
  items: readonly LocalWorkItem[];
  since: Readonly<Record<string, number>>;
  process: ProcessReading;
} {
  const process = useNeedsYouProcess();
  const items = process.needsYou();
  const since = useWaitingSince();
  return { items, since, process };
}

/**
 * Records when each item with the user started waiting, on every page and
 * whether or not the sidebar shows, so the spec page's card and With: You
 * read the same waits in the narrow view and with the sidebar hidden. The
 * app shell mounts it once.
 */
export const RecordsNeedsYou = memo(function RecordsNeedsYou() {
  useRecordNeedsYou(useNeedsYouProcess());
  return null;
});

/** Records when each item with the user started waiting. */
export function useRecordNeedsYou(process: ProcessReading) {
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
  const items = overviewKnown && handoffsKnown ? process.needsYou() : undefined;
  useEffect(() => {
    if (items) recordNeedsYou(items.map((item) => item._id));
  }, [items]);
}
