import { backlogSourceItemSchema, type BacklogSourceItem } from "@ajour/shared";
import { sourceIdentityKey } from "@ajour/shared/source-identity";

/**
 * Source items: the items of a connection as its last sync saw them, the
 * candidates and the items around them (ADR 0037). A parent or subitem that
 * is not one of the user's backlog items shows as one and opens in its tool.
 * Ajour never writes to a source item.
 */
export type SourceItem = BacklogSourceItem;

/** Which items a sync's answer covers. */
export interface SourceItemsSync {
  source: string;
  connectionId: string;
  /**
   * A one-item refresh reports that item and the items around it, and a
   * check (#1073) the items that changed: they replace the ones with the
   * same identity, and the rest stay.
   */
  scoped: boolean;
}

/**
 * The source items after a sync: a full sync's items replace all of its
 * connection's, a scoped one's replace those it names. One item per
 * identity, the first winning. An item the sync reports again keeps its
 * place, and new ones come last, so a sync that changed nothing gives the
 * same list.
 */
export function applySyncedSourceItems(
  current: readonly SourceItem[],
  sync: SourceItemsSync,
  items: readonly SourceItem[],
): SourceItem[] {
  const incoming = new Map<string, SourceItem>();
  for (const item of items) {
    if (item.source !== sync.source || item.connectionId !== sync.connectionId)
      continue;
    const key = sourceIdentityKey(item);
    if (!incoming.has(key)) incoming.set(key, item);
  }
  const next: SourceItem[] = [];
  for (const item of current) {
    const key = sourceIdentityKey(item);
    const replacement = incoming.get(key);
    if (replacement) {
      next.push(replacement);
      incoming.delete(key);
    } else if (
      sync.scoped ||
      item.source !== sync.source ||
      item.connectionId !== sync.connectionId
    ) {
      next.push(item);
    }
  }
  return [...next, ...incoming.values()];
}

/** Whether two lists hold the same source items in the same order. */
export function sameSourceItems(
  left: readonly SourceItem[],
  right: readonly SourceItem[],
): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => sameFields(item, right[index]!))
  );
}

function sameFields(left: SourceItem, right: SourceItem) {
  const fields = (item: SourceItem) =>
    Object.entries(item).filter(([, value]) => value !== undefined);
  const leftFields = fields(left);
  return (
    leftFields.length === fields(right).length &&
    leftFields.every(
      ([field, value]) => right[field as keyof SourceItem] === value,
    )
  );
}

/** The source items without those of a removed connection. */
export function withoutConnectionSourceItems(
  current: readonly SourceItem[],
  source: string,
  connectionId: string,
): SourceItem[] {
  return current.filter(
    (item) => item.source !== source || item.connectionId !== connectionId,
  );
}

/** Saved source items; broken entries and values are dropped. */
export function parseSourceItems(value: string | null): SourceItem[] {
  try {
    const parsed: unknown = value ? JSON.parse(value) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry) => {
      const item = backlogSourceItemSchema.safeParse(entry);
      return item.success ? [item.data] : [];
    });
  } catch {
    return [];
  }
}

const indexes = new WeakMap<readonly SourceItem[], Map<string, SourceItem>>();

/** The source item with this identity key, indexed once per list. */
export function findSourceItem(
  sourceItems: readonly SourceItem[],
  key: string,
): SourceItem | undefined {
  let index = indexes.get(sourceItems);
  if (!index) {
    index = new Map();
    for (const item of sourceItems) {
      const itemKey = sourceIdentityKey(item);
      if (!index.has(itemKey)) index.set(itemKey, item);
    }
    indexes.set(sourceItems, index);
  }
  return index.get(key);
}
