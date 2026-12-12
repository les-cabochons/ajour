/**
 * The one identity of a synced item: its source, its connection and its
 * source id. A source id alone is not unique: two connections of one plugin
 * can hold items with the same id, and so can two plugins. Everything that
 * keys, matches or groups synced items by identity, the web app and the
 * local API alike, goes through this key.
 */
export interface SourceIdentity {
  source: string;
  /** Empty for an item saved before items kept their connection. */
  connectionId: string | undefined;
  sourceId: string;
}

export function sourceIdentityKey(identity: SourceIdentity): string {
  return `${identity.source}:${identity.connectionId ?? ""}:${identity.sourceId}`;
}

/**
 * The identity of an item's parent: a parent link names an item of the same
 * source and connection.
 */
export function parentSourceIdentityKey(item: {
  source: string;
  connectionId: string | undefined;
  parentSourceId?: string | undefined;
}): string | undefined {
  return item.parentSourceId
    ? sourceIdentityKey({
        source: item.source,
        connectionId: item.connectionId,
        sourceId: item.parentSourceId,
      })
    : undefined;
}
