import { parentSourceIdentityKey } from "@ajour/shared/source-identity";
import type { LocalWorkItem } from "@/domain/local-state";
import { findSourceItem, type SourceItem } from "./source-items";
import {
  getWorkItemHierarchy,
  getWorkItemSourceKey,
  type ParentLinks,
} from "./work-item-hierarchy";

/**
 * A parent or subitem as a surface shows it: one of the user's backlog
 * items, which opens in Ajour, or a source item, which opens in its tool.
 */
export type WorkItemReference =
  | { kind: "backlog"; item: LocalWorkItem }
  | { kind: "source"; item: SourceItem };

/**
 * The reference rule (ADR 0037): an item opens as its backlog item when one
 * exists for its identity, unless that item was archived as missing from
 * sync: the source no longer reports it as the user's. Every other item is
 * a source item.
 */
function opensInAjour(item: LocalWorkItem) {
  return !(item.status === "archived" && item.archivedByMissingSync);
}

/**
 * A backlog item archived as missing from sync, as a source item, until a
 * sync reports it among the source items.
 */
function asSourceItem(
  item: LocalWorkItem & { sourceId: string },
): SourceItem | undefined {
  if (item.source === "manual") return undefined;
  return {
    source: item.source,
    connectionId: item.sourceConnectionId ?? "",
    sourceId: item.sourceId,
    externalId: item.sourceExternalId ?? item.sourceId,
    ...(item.sourceUrl ? { sourceUrl: item.sourceUrl } : {}),
    title: item.title,
    workItemType: item.sourceWorkItemType ?? "Item",
    ...(item.assignee ? { assignedTo: item.assignee.displayName } : {}),
  };
}

/** The item's direct parent, as the reference rule resolves it. */
export function resolveParentReference(
  item: ParentLinks,
  workItems: readonly LocalWorkItem[],
  sourceItems: readonly SourceItem[],
): WorkItemReference | undefined {
  const backlogParent = getWorkItemHierarchy(workItems).parentOf(item);
  if (backlogParent && opensInAjour(backlogParent))
    return { kind: "backlog", item: backlogParent };
  // A synced item names its parent by source id; a manual subitem of a
  // synced parent archived as missing finds it by the parent's own identity.
  const key = backlogParent
    ? getWorkItemSourceKey(backlogParent)
    : parentSourceIdentityKey({
        source: item.source,
        connectionId: item.sourceConnectionId,
        parentSourceId: item.parentSourceId,
      });
  const sourceParent = key ? findSourceItem(sourceItems, key) : undefined;
  if (sourceParent) return { kind: "source", item: sourceParent };
  const fallback = backlogParent?.sourceId
    ? asSourceItem({ ...backlogParent, sourceId: backlogParent.sourceId })
    : undefined;
  return fallback ? { kind: "source", item: fallback } : undefined;
}
