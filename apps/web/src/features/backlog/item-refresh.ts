import {
  isRefreshable,
  planItemRefresh,
  type ItemRefreshTarget,
} from "@/domain/backlog/item-refresh";
import { syncBacklogConnection } from "@/lib/app-api";
import { localStore } from "@/lib/local-store";

/** What became of one item's refresh. */
export type ItemRefreshOutcome =
  | { kind: "refreshed"; treeItemCount?: number }
  /** Only in Ajour: there is no tracker to read it from. */
  | { kind: "local" }
  /** Its connection's sync answered without it. */
  | { kind: "notReturned" }
  | { kind: "failed"; error: string };

const errorText = (error: unknown) =>
  error instanceof Error && error.message ? error.message : "Unknown error";

/**
 * Brings items up to date from their trackers now (#1087): one refresh of
 * named items per connection (`domain/backlog/item-refresh.ts`), one after
 * the other, as the scheduler admits syncs. Returns each target's outcome,
 * by item id. `byAgent` records the syncs as an agent's tool call's; the
 * end of a handoff's turn runs them as `auto`, as the scheduler does.
 */
export async function refreshItems(
  targets: readonly ItemRefreshTarget[],
  options: { byAgent?: boolean; trigger?: "manual" | "auto" } = {},
): Promise<Map<string, ItemRefreshOutcome>> {
  const plan = planItemRefresh(localStore.snapshot().workItems, targets);
  const returned = new Map<string, Set<string>>();
  const failed = new Map<string, string>();
  const keyOf = (pluginId: string, connectionId: string) =>
    `${pluginId}\n${connectionId}`;
  for (const sync of plan.syncs) {
    const key = keyOf(sync.pluginId, sync.connectionId);
    if (failed.has(key)) continue;
    try {
      const result = await syncBacklogConnection(
        sync.pluginId,
        sync.connectionId,
        {
          ...(options.trigger === "auto" ? { trigger: "auto" as const } : {}),
          refresh: true,
          sourceIds: sync.sourceIds,
        },
        ...(options.byAgent ? [{ byAgent: true }] : []),
      );
      const ids = returned.get(key) ?? new Set<string>();
      for (const item of [...result.items, ...result.doneItems])
        ids.add(item.sourceId);
      returned.set(key, ids);
    } catch (error) {
      failed.set(key, errorText(error));
    }
  }
  const outcomes = new Map<string, ItemRefreshOutcome>();
  for (const { item } of targets) {
    if (!isRefreshable(item)) {
      outcomes.set(item._id, { kind: "local" });
      continue;
    }
    const key = keyOf(item.source, item.sourceConnectionId);
    const error = failed.get(key);
    const treeItemCount = plan.treeItemCounts.get(item._id);
    outcomes.set(
      item._id,
      error !== undefined
        ? { kind: "failed", error }
        : !returned.get(key)?.has(item.sourceId)
          ? { kind: "notReturned" }
          : {
              kind: "refreshed",
              ...(treeItemCount !== undefined ? { treeItemCount } : {}),
            },
    );
  }
  return outcomes;
}
