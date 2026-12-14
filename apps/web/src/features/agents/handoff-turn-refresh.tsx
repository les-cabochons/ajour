import { useEffect } from "react";
import type { Handoff } from "@ajour/shared/handoffs";
import {
  isRefreshable,
  mayRefreshAutomatically,
  type ItemRefreshTarget,
  type NamedItemsRefresh,
} from "@/domain/backlog/item-refresh";
import { readAgentProcess } from "@/features/agents/agent-process";
import { asPoll, fetchPluginsOverview } from "@/lib/app-api";
import { refreshItems } from "@/lib/item-refresh";
import { subscribeEndedTurns } from "@/lib/handoffs";
import { localStore } from "@/lib/local-store";

/**
 * What each ended turn refreshes, by item id: its spec with the spec's
 * tree, which the thread may have changed anywhere, else the item alone.
 * Read when the turn ends, so the process settings are current.
 */
async function targetsOf(
  records: readonly Handoff[],
): Promise<Map<string, boolean>> {
  const { state, process } = await readAgentProcess("withSettings");
  const trees = new Map<string, boolean>();
  for (const record of records) {
    const item = state.workItems.find(
      (entry) => entry._id === record.workItemId,
    );
    if (!item) continue;
    const spec = process.reading.specOf(item)?.spec;
    trees.set(spec?._id ?? item._id, spec !== undefined);
  }
  return trees;
}

/**
 * Whether an automatic refresh may read the batch's connection now, from
 * the connection as the API answers this check, never a cached overview,
 * which two overlapping reads may hand back: a sync it waited for, or the
 * batch before, may have paused it or hit a rate limit. A failed read
 * reads nothing.
 */
async function mayReadNow(batch: NamedItemsRefresh) {
  try {
    const overview = await asPoll(() => fetchPluginsOverview());
    return mayRefreshAutomatically(
      overview,
      batch.pluginId,
      batch.connectionId,
      Date.now(),
    );
  } catch {
    return false;
  }
}

/**
 * Refreshes the items as the store has them now, each batch only while its
 * connection may refresh automatically: not paused, off, or held by a rate
 * limit, checked again after each wait and before each batch.
 */
async function refreshNow(trees: ReadonlyMap<string, boolean>) {
  const targets: ItemRefreshTarget[] = localStore
    .snapshot()
    .workItems.filter((item) => trees.has(item._id) && isRefreshable(item))
    .map((item) => ({ item, tree: trees.get(item._id)! }));
  if (targets.length > 0)
    await refreshItems(targets, { trigger: "auto", mayRead: mayReadNow });
}

/**
 * When a handoff's turn ends (#1087), Ajour refreshes the handed-off
 * item's spec, so the spec is current when the user looks: the thread may
 * have edited the tracker directly. The tool's hook (ADR 0020) makes Ajour
 * read the handoff at once, and the poll catches a tool without one. A
 * handoff's state can't tell a turn that ended from a permission prompt in
 * the middle of one, both Needs you, so each spec keeps at most one refresh
 * on its way and one waiting: turns that end meanwhile join the waiting
 * one. It runs as an automatic sync and shows nothing: a failure is in its
 * sync's event, and the backlog's next sync reads the items again. Mounted
 * once, in the app shell.
 */
export function RefreshesSpecsAfterTurns() {
  useEffect(() => {
    let stopped = false;
    const running = new Set<string>();
    const waiting = new Map<string, boolean>();
    const run = (trees: ReadonlyMap<string, boolean>) => {
      for (const id of trees.keys()) running.add(id);
      void refreshNow(trees)
        .catch(() => {
          // Its sync's event records the failure; nothing else waits on it.
        })
        .finally(() => {
          const again = new Map<string, boolean>();
          for (const id of trees.keys()) {
            running.delete(id);
            const tree = waiting.get(id);
            if (tree === undefined) continue;
            waiting.delete(id);
            again.set(id, tree);
          }
          if (!stopped && again.size > 0) run(again);
        });
    };
    const unsubscribe = subscribeEndedTurns((records) => {
      void targetsOf(records)
        .then((trees) => {
          if (stopped) return;
          const start = new Map<string, boolean>();
          for (const [id, tree] of trees)
            if (running.has(id)) waiting.set(id, tree);
            else start.set(id, tree);
          if (start.size > 0) run(start);
        })
        .catch(() => {
          // Reading the process failed: the next sync reads the items.
        });
    });
    return () => {
      stopped = true;
      unsubscribe();
    };
  }, []);
  return null;
}
