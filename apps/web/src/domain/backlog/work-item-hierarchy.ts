import {
  parentSourceIdentityKey,
  sourceIdentityKey,
} from "@ajour/shared/source-identity";
import type { LocalWorkItem } from "@/domain/local-state";

/**
 * The structure of the backlog: which item an item is nested under, and what
 * is nested under it. Every parent lookup and child index goes through here.
 *
 * A manual subitem names its parent by the parent's id. A synced subitem
 * names it by source id, within its own source and connection: the one
 * source identity (`@ajour/shared/source-identity`).
 */

type SourceLinks = Pick<
  LocalWorkItem,
  "source" | "sourceId" | "sourceConnectionId"
>;

/** What names an item's parent: a manual parent's id, or a parent source id. */
export type ParentLinks = Pick<
  LocalWorkItem,
  "source" | "sourceConnectionId" | "parentWorkItemId" | "parentSourceId"
>;

/** The item's source identity key, or nothing for an item without a source id. */
export function getWorkItemSourceKey(workItem: SourceLinks) {
  return workItem.sourceId
    ? sourceIdentityKey({
        source: workItem.source,
        connectionId: workItem.sourceConnectionId,
        sourceId: workItem.sourceId,
      })
    : undefined;
}

function getParentSourceKey(workItem: ParentLinks) {
  return parentSourceIdentityKey({
    source: workItem.source,
    connectionId: workItem.sourceConnectionId,
    parentSourceId: workItem.parentSourceId,
  });
}

/** An item with a parent link counts as a subitem, wherever the parent is. */
export function isSubitem(
  workItem: Pick<LocalWorkItem, "parentWorkItemId" | "parentSourceId">,
) {
  return Boolean(workItem.parentWorkItemId || workItem.parentSourceId);
}

export interface WorkItemHierarchy {
  /**
   * The direct parent among the items, if it is one of them. It also answers
   * for a draft or a patch: anything that names a parent.
   */
  parentOf(workItem: ParentLinks): LocalWorkItem | undefined;
  /**
   * The parents above the item among the items, nearest first. A cycle in
   * the parent links ends the walk instead of looping.
   */
  ancestorsOf(workItem: LocalWorkItem): LocalWorkItem[];
  /** Direct subitems, newest first; those created together keep list order. */
  subitemsOf(workItem: LocalWorkItem): LocalWorkItem[];
  /**
   * Subitems at every depth, nearest first. The walk goes on below a subitem
   * only when `through` accepts it, and a refused subitem is left out. A
   * cycle in the parent links ends the walk instead of looping.
   */
  descendantsOf(
    workItem: LocalWorkItem,
    through?: (subitem: LocalWorkItem, parent: LocalWorkItem) => boolean,
  ): LocalWorkItem[];
  /**
   * How many subitems the item has at every depth, as `descendantsOf` would
   * list them. The first call counts every item in one pass, so a list that
   * shows a count per row costs one walk, not one per row.
   */
  descendantCountOf(workItem: LocalWorkItem): number;
}

function buildHierarchy(
  workItems: readonly LocalWorkItem[],
): WorkItemHierarchy {
  const byId = new Map<string, LocalWorkItem>();
  const bySourceKey = new Map<string, LocalWorkItem>();
  const positionById = new Map<string, number>();
  const childrenByParentId = new Map<string, LocalWorkItem[]>();
  const childrenByParentSourceKey = new Map<string, LocalWorkItem[]>();
  const addChild = (
    index: Map<string, LocalWorkItem[]>,
    key: string,
    child: LocalWorkItem,
  ) => {
    const siblings = index.get(key);
    if (siblings) siblings.push(child);
    else index.set(key, [child]);
  };

  workItems.forEach((workItem, position) => {
    // The first of two items with one id or identity wins, as a find would.
    if (!byId.has(workItem._id)) byId.set(workItem._id, workItem);
    positionById.set(workItem._id, position);
    const sourceKey = getWorkItemSourceKey(workItem);
    if (sourceKey && !bySourceKey.has(sourceKey)) {
      bySourceKey.set(sourceKey, workItem);
    }
    if (workItem.parentWorkItemId) {
      addChild(childrenByParentId, workItem.parentWorkItemId, workItem);
      return;
    }
    const parentSourceKey = getParentSourceKey(workItem);
    if (parentSourceKey) {
      addChild(childrenByParentSourceKey, parentSourceKey, workItem);
    }
  });

  /** Direct subitems in no particular order. */
  const childrenOf = (workItem: LocalWorkItem) => {
    const byParentId = childrenByParentId.get(workItem._id);
    const sourceKey = getWorkItemSourceKey(workItem);
    const bySourceKey = sourceKey
      ? childrenByParentSourceKey.get(sourceKey)
      : undefined;
    if (!bySourceKey) return byParentId ?? [];
    return byParentId ? [...byParentId, ...bySourceKey] : bySourceKey;
  };

  const subitemsOf = (workItem: LocalWorkItem) =>
    [...childrenOf(workItem)].sort(
      (left, right) =>
        right.createdAt - left.createdAt ||
        positionById.get(left._id)! - positionById.get(right._id)!,
    );

  const parentOf = (workItem: ParentLinks) => {
    if (workItem.parentWorkItemId) {
      return byId.get(workItem.parentWorkItemId);
    }
    const parentSourceKey = getParentSourceKey(workItem);
    return parentSourceKey ? bySourceKey.get(parentSourceKey) : undefined;
  };

  const descendantsOf: WorkItemHierarchy["descendantsOf"] = (
    workItem,
    through = () => true,
  ) => {
    const seen = new Set([workItem._id]);
    const descendants: LocalWorkItem[] = [];
    const queue = [workItem];
    for (let parent = queue.shift(); parent; parent = queue.shift()) {
      for (const subitem of subitemsOf(parent)) {
        if (seen.has(subitem._id) || !through(subitem, parent)) continue;
        seen.add(subitem._id);
        descendants.push(subitem);
        queue.push(subitem);
      }
    }
    return descendants;
  };

  let descendantCounts: Map<LocalWorkItem, number> | undefined;
  const countDescendants = () => {
    // Children before parents, from the top-level items down: each count is
    // its subitems' counts plus the subitems. An item a parent cycle holds is
    // never reached from the top and keeps the walk of its own, which a
    // cycle cannot loop.
    const counts = new Map<LocalWorkItem, number>();
    const stack: { workItem: LocalWorkItem; subitems?: LocalWorkItem[] }[] = [];
    for (const workItem of workItems) {
      if (!parentOf(workItem)) stack.push({ workItem });
    }
    for (let next = stack.pop(); next; next = stack.pop()) {
      if (!next.subitems) {
        const subitems = childrenOf(next.workItem);
        if (subitems.length === 0) {
          counts.set(next.workItem, 0);
          continue;
        }
        stack.push({ workItem: next.workItem, subitems });
        for (const subitem of subitems) {
          if (!counts.has(subitem)) stack.push({ workItem: subitem });
        }
        continue;
      }
      let total = 0;
      for (const subitem of next.subitems) {
        total += 1 + (counts.get(subitem) ?? 0);
      }
      counts.set(next.workItem, total);
    }
    return counts;
  };

  return {
    parentOf,
    descendantsOf,
    descendantCountOf(workItem) {
      descendantCounts ??= countDescendants();
      return descendantCounts.get(workItem) ?? descendantsOf(workItem).length;
    },
    ancestorsOf(workItem) {
      const seen = new Set([workItem._id]);
      const ancestors: LocalWorkItem[] = [];
      for (
        let parent = parentOf(workItem);
        parent && !seen.has(parent._id);
        parent = parentOf(parent)
      ) {
        seen.add(parent._id);
        ancestors.push(parent);
      }
      return ancestors;
    },
    subitemsOf,
  };
}

/**
 * The store replaces a list instead of editing it, so the list itself is the
 * cache key, and a list no longer held lets its hierarchy go.
 */
const hierarchies = new WeakMap<readonly LocalWorkItem[], WorkItemHierarchy>();

/** The hierarchy of a work item list, built once per list. */
export function getWorkItemHierarchy(
  workItems: readonly LocalWorkItem[],
): WorkItemHierarchy {
  let hierarchy = hierarchies.get(workItems);
  if (!hierarchy) {
    hierarchy = buildHierarchy(workItems);
    hierarchies.set(workItems, hierarchy);
  }
  return hierarchy;
}

export function getParentWorkItem(
  workItem: ParentLinks,
  workItems: readonly LocalWorkItem[],
) {
  return getWorkItemHierarchy(workItems).parentOf(workItem);
}

/** Newest first; children created at the same time keep their list order. */
export function getDirectChildWorkItems(
  workItem: LocalWorkItem,
  workItems: readonly LocalWorkItem[],
) {
  return getWorkItemHierarchy(workItems).subitemsOf(workItem);
}

/** Subitems at every depth, nearest first. */
export function getDescendantWorkItems(
  workItem: LocalWorkItem,
  workItems: readonly LocalWorkItem[],
) {
  return getWorkItemHierarchy(workItems).descendantsOf(workItem);
}

export function assertValidParentWorkItem(
  workItems: readonly LocalWorkItem[],
  workItemId: string,
  parentWorkItemId: string,
) {
  const target = workItems.find((workItem) => workItem._id === workItemId);
  if (!target) {
    throw new Error("Work item not found.");
  }

  const parent = workItems.find(
    (workItem) => workItem._id === parentWorkItemId,
  );
  if (!parent) {
    throw new Error("Parent work item not found.");
  }

  if (parent._id === workItemId) {
    throw new Error("A work item cannot be its own parent.");
  }

  // Items nest at any depth (ADR 0037); only a cycle is refused.
  const above = getWorkItemHierarchy(workItems).ancestorsOf(parent);
  if (above.some((ancestor) => ancestor._id === workItemId)) {
    throw new Error("An item cannot be nested under one of its own subitems.");
  }
}

function doesWorkItemMappingMatch(
  left: Pick<LocalWorkItem, "projectId" | "taskId">,
  right: Pick<LocalWorkItem, "projectId" | "taskId">,
) {
  return left.projectId === right.projectId && left.taskId === right.taskId;
}

export function inferInheritedParentMapping(
  workItem: Pick<
    LocalWorkItem,
    | "parentWorkItemId"
    | "parentSourceId"
    | "projectId"
    | "taskId"
    | "inheritsParentMapping"
  >,
  parent: Pick<LocalWorkItem, "projectId" | "taskId"> | undefined,
) {
  if ((!workItem.parentWorkItemId && !workItem.parentSourceId) || !parent) {
    return undefined;
  }

  if (typeof workItem.inheritsParentMapping === "boolean") {
    return workItem.inheritsParentMapping;
  }

  return (
    (!workItem.projectId && !workItem.taskId) ||
    doesWorkItemMappingMatch(workItem, parent)
  );
}
