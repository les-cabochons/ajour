import { BACKLOG_REFRESH_SOURCE_IDS_MAX } from "@ajour/shared";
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
): ItemRefreshPlan {
  const hierarchy = getWorkItemHierarchy(workItems);
  const byConnection = new Map<
    string,
    { pluginId: string; connectionId: string; sourceIds: Set<string> }
  >();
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
    const key = `${item.source}\n${item.sourceConnectionId}`;
    const group = byConnection.get(key) ?? {
      pluginId: item.source,
      connectionId: item.sourceConnectionId,
      sourceIds: new Set<string>(),
    };
    for (const sourceId of sourceIds) group.sourceIds.add(sourceId);
    byConnection.set(key, group);
  }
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
