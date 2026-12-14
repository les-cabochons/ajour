import {
  itemRefreshOutcome,
  planItemRefresh,
  type ItemRefreshOutcome,
  type ItemRefreshTarget,
  type NamedItemsRefresh,
  type SourceItemLookup,
  type SourceItemRead,
} from "@/domain/backlog/item-refresh";
import { syncBacklogConnection } from "@/lib/app-api";
import {
  getBacklogSyncSnapshot,
  isConnectionSync,
  nextBacklogSyncChange,
  type BacklogSyncStatus,
} from "@/lib/backlog-sync-status";
import { localStore } from "@/lib/local-store";

export type { ItemRefreshOutcome };

export interface ItemRefreshResult {
  /** Each target's outcome, by item id. */
  outcomes: Map<string, ItemRefreshOutcome>;
  /** What became of a source item, such as a lookup's. */
  readOf: (lookup: SourceItemLookup) => SourceItemRead;
}

const errorText = (error: unknown) =>
  error instanceof Error && error.message ? error.message : "Unknown error";

const keyOf = (pluginId: string, connectionId: string) =>
  `${pluginId}\n${connectionId}`;

/**
 * Whether a running sync of the connection sends one of the batch's items:
 * a sync of the whole connection, an item's own refresh or upload, or
 * another refresh of named items.
 */
function overlaps(status: BacklogSyncStatus, sourceIds: ReadonlySet<string>) {
  return (
    isConnectionSync(status) ||
    (status.sourceId !== undefined && sourceIds.has(status.sourceId)) ||
    (status.sourceIds?.some((sourceId) => sourceIds.has(sourceId)) ?? false)
  );
}

/**
 * Waits while a running sync of the connection sends one of the batch's
 * items, as an item's refresh does: its answer comes first, so it never
 * puts older values over this read's, and an upload on its way is never
 * sent again. A refresh of the whole connection waits for this one in turn.
 */
async function waitForOverlappingSyncs(batch: NamedItemsRefresh) {
  const sourceIds = new Set(batch.sourceIds);
  const busy = () =>
    getBacklogSyncSnapshot().some(
      (status) =>
        status.pluginId === batch.pluginId &&
        status.connectionId === batch.connectionId &&
        status.running > 0 &&
        overlaps(status, sourceIds),
    );
  while (busy()) await nextBacklogSyncChange();
}

/**
 * Brings items up to date from their trackers now (#1087): one refresh of
 * named items per connection (`domain/backlog/item-refresh.ts`), one after
 * the other, as the scheduler admits syncs. `lookups` read source items
 * Ajour hasn't synced in the same syncs, such as an agent's references.
 * `byAgent` records the syncs as an agent's tool call's; the end of a
 * handoff's turn runs them as `auto`, as the scheduler does.
 */
export async function refreshItems(
  targets: readonly ItemRefreshTarget[],
  options: {
    byAgent?: boolean;
    trigger?: "manual" | "auto";
    lookups?: readonly SourceItemLookup[];
  } = {},
): Promise<ItemRefreshResult> {
  const plan = planItemRefresh(
    localStore.snapshot().workItems,
    targets,
    options.lookups,
  );
  // By connection, then by source id: a failed batch fails only its own ids.
  const returned = new Map<string, Set<string>>();
  const failed = new Map<string, Map<string, string>>();
  for (const sync of plan.syncs) {
    const key = keyOf(sync.pluginId, sync.connectionId);
    try {
      await waitForOverlappingSyncs(sync);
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
      const errors = failed.get(key) ?? new Map<string, string>();
      for (const sourceId of sync.sourceIds)
        errors.set(sourceId, errorText(error));
      failed.set(key, errors);
    }
  }
  const readOf = ({
    pluginId,
    connectionId,
    sourceId,
  }: SourceItemLookup): SourceItemRead => {
    const key = keyOf(pluginId, connectionId);
    if (returned.get(key)?.has(sourceId)) return { kind: "returned" };
    const error = failed.get(key)?.get(sourceId);
    return error !== undefined
      ? { kind: "failed", error }
      : { kind: "notReturned" };
  };
  const outcomes = new Map<string, ItemRefreshOutcome>();
  for (const { item } of targets)
    outcomes.set(
      item._id,
      itemRefreshOutcome(item, plan, (sourceId) =>
        readOf({
          pluginId: item.source,
          connectionId: item.sourceConnectionId ?? "",
          sourceId,
        }),
      ),
    );
  return { outcomes, readOf };
}
