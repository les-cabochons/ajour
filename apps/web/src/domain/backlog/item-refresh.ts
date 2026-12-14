import {
  BACKLOG_REFRESH_SOURCE_IDS_MAX,
  isCapabilityActive,
  type PluginsOverview,
} from "@ajour/shared";
import type { LocalWorkItem } from "@/domain/local-state";
import { getWorkItemHierarchy } from "@/domain/backlog/work-item-hierarchy";

/**
 * Which syncs bring items up to date from their trackers now (#1087): an
 * agent's `refresh_work_items`, or the end of a handoff's turn. An item
 * refreshes alone; a spec with every open item of its tree, as one read of
 * named items rather than a changed-since check, since a check lists only
 * the connection's own query, which leaves out most of a tree. The items of
 * one connection go in one sync, in batches of the most one sync names.
 */

/** An item to refresh, and whether it is a spec that brings its tree. */
export interface ItemRefreshTarget {
  item: LocalWorkItem;
  tree: boolean;
}

/** One sync of named items on a connection. */
export interface NamedItemsRefresh {
  pluginId: string;
  connectionId: string;
  sourceIds: string[];
}

/** A source item to read by its id, such as a reference Ajour hasn't synced. */
export interface SourceItemLookup {
  pluginId: string;
  connectionId: string;
  sourceId: string;
}

export interface ItemRefreshPlan {
  syncs: NamedItemsRefresh[];
  /** For each target, by item id: the source ids its refresh covers. */
  covers: ReadonlyMap<string, readonly string[]>;
  /** For a spec, by item id: the open items of its tree it brings. */
  treeItemCounts: ReadonlyMap<string, number>;
}

type SyncedItem = LocalWorkItem & {
  sourceConnectionId: string;
  sourceId: string;
};

/** Whether the item came from a tracker, so it can be refreshed. */
export function isRefreshable(item: LocalWorkItem): item is SyncedItem {
  return (
    item.source !== "manual" &&
    typeof item.sourceConnectionId === "string" &&
    typeof item.sourceId === "string"
  );
}

export function planItemRefresh(
  workItems: readonly LocalWorkItem[],
  targets: readonly ItemRefreshTarget[],
  lookups: readonly SourceItemLookup[] = [],
): ItemRefreshPlan {
  const hierarchy = getWorkItemHierarchy(workItems);
  const byConnection = new Map<
    string,
    { pluginId: string; connectionId: string; sourceIds: Set<string> }
  >();
  const add = (
    pluginId: string,
    connectionId: string,
    sourceIds: readonly string[],
  ) => {
    const key = `${pluginId}\n${connectionId}`;
    const group = byConnection.get(key) ?? {
      pluginId,
      connectionId,
      sourceIds: new Set<string>(),
    };
    for (const sourceId of sourceIds) group.sourceIds.add(sourceId);
    byConnection.set(key, group);
  };
  const covers = new Map<string, readonly string[]>();
  const treeItemCounts = new Map<string, number>();
  for (const { item, tree } of targets) {
    if (!isRefreshable(item)) continue;
    // Its tree's open items on the same connection: an archived one has
    // left the backlog, and only its own connection can read an item.
    const treeItems = tree
      ? hierarchy
          .descendantsOf(item)
          .filter(
            (descendant): descendant is SyncedItem =>
              isRefreshable(descendant) &&
              descendant.source === item.source &&
              descendant.sourceConnectionId === item.sourceConnectionId &&
              descendant.status !== "archived",
          )
      : [];
    const sourceIds = [
      item.sourceId,
      ...treeItems.map((entry) => entry.sourceId),
    ];
    covers.set(item._id, sourceIds);
    if (tree) treeItemCounts.set(item._id, treeItems.length);
    add(item.source, item.sourceConnectionId, sourceIds);
  }
  // A reference Ajour hasn't synced goes in its connection's same read.
  for (const lookup of lookups)
    add(lookup.pluginId, lookup.connectionId, [lookup.sourceId]);
  const syncs = [...byConnection.values()].flatMap(
    ({ pluginId, connectionId, sourceIds }) => {
      const all = [...sourceIds];
      const batches: NamedItemsRefresh[] = [];
      for (let at = 0; at < all.length; at += BACKLOG_REFRESH_SOURCE_IDS_MAX)
        batches.push({
          pluginId,
          connectionId,
          sourceIds: all.slice(at, at + BACKLOG_REFRESH_SOURCE_IDS_MAX),
        });
      return batches;
    },
  );
  return { syncs, covers, treeItemCounts };
}

/** What became of one source item in a refresh's reads. */
export type SourceItemRead =
  | { kind: "returned" }
  /** Its connection's sync answered without it. */
  | { kind: "notReturned" }
  | { kind: "failed"; error: string };

/** What became of one item's refresh. */
export type ItemRefreshOutcome =
  | { kind: "refreshed"; treeItemCount?: number }
  /**
   * A spec that came back while some items of its tree didn't: their batch
   * failed (`failedCount`, with the first `error`), or their tracker didn't
   * return them (`notReturnedCount`).
   */
  | {
      kind: "partial";
      treeItemCount: number;
      failedCount: number;
      notReturnedCount: number;
      error?: string;
    }
  /** Only in Ajour: there is no tracker to read it from. */
  | { kind: "local" }
  /** Its connection's sync answered without it. */
  | { kind: "notReturned" }
  | { kind: "failed"; error: string };

/**
 * An item's outcome from the reads of the source ids its refresh covers:
 * a spec counts its whole tree, so it is `refreshed` only when every item
 * of the tree came back.
 */
export function itemRefreshOutcome(
  item: LocalWorkItem,
  plan: ItemRefreshPlan,
  readOf: (sourceId: string) => SourceItemRead,
): ItemRefreshOutcome {
  if (!isRefreshable(item)) return { kind: "local" };
  const own = readOf(item.sourceId);
  if (own.kind !== "returned") return own;
  const treeItemCount = plan.treeItemCounts.get(item._id);
  if (treeItemCount === undefined) return { kind: "refreshed" };
  let failedCount = 0;
  let notReturnedCount = 0;
  let error: string | undefined;
  for (const sourceId of (plan.covers.get(item._id) ?? []).slice(1)) {
    const read = readOf(sourceId);
    if (read.kind === "failed") {
      failedCount += 1;
      error ??= read.error;
    } else if (read.kind === "notReturned") notReturnedCount += 1;
  }
  return failedCount + notReturnedCount === 0
    ? { kind: "refreshed", treeItemCount }
    : {
        kind: "partial",
        treeItemCount,
        failedCount,
        notReturnedCount,
        ...(error !== undefined ? { error } : {}),
      };
}

/**
 * Whether an automatic refresh, such as at the end of a handoff's turn, may
 * read from the connection now (#1087): plugins and its backlog are on, it
 * syncs automatically, isn't paused, and no rate limit holds it. A rate
 * limit keeps the connection to its interval until a full sync clears it,
 * and no sync starts before the time the service named.
 */
export function mayRefreshAutomatically(
  overview: PluginsOverview | undefined,
  pluginId: string,
  connectionId: string,
  now: number,
): boolean {
  if (!overview || overview.pluginsEnabled === false) return false;
  const group = overview.connectionGroups.find(
    (entry) => entry.plugin.id === pluginId,
  );
  if (!group || !isCapabilityActive(group, "connector")) return false;
  const connection = group.connections.find(
    (entry) => entry.id === connectionId,
  );
  return (
    connection !== undefined &&
    connection.autoSync &&
    !connection.paused &&
    connection.backlogRateLimitedAt === undefined &&
    !((connection.backlogRetryAfterAt ?? 0) > now)
  );
}
