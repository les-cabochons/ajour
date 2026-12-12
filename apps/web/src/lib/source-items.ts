import { useSyncExternalStore } from "react";
import {
  applySyncedSourceItems,
  parseSourceItems,
  sameSourceItems,
  withoutConnectionSourceItems,
  type SourceItem,
  type SourceItemsSync,
} from "@/domain/backlog/source-items";

/**
 * The source items each sync reported (#362), under their own key: outside
 * the local app state, so Undo never brings back an older set, and never
 * exported. Each sync of a connection replaces its set, and removing the
 * connection removes it. Every window keeps a copy; storage is the list
 * they share, so each change starts from it.
 */
export const SOURCE_ITEMS_STORAGE_KEY = "ajour.source-items";

const EMPTY: readonly SourceItem[] = [];
let items: readonly SourceItem[] | undefined;
/**
 * The items of each connection whose last write failed, such as when
 * storage is full, by `source` and `connectionId`. They stay over what
 * storage holds until a write succeeds, so a later change, here or in
 * another window, never drops them.
 */
const unsaved = new Map<
  string,
  { source: string; connectionId: string; items: readonly SourceItem[] }
>();
const listeners = new Set<() => void>();
let otherWindowsHeard = false;

function notify() {
  listeners.forEach((listener) => listener());
}

/** What storage holds now, or `undefined` when it can't be read. */
function readStored(): readonly SourceItem[] | undefined {
  try {
    return parseSourceItems(
      window.localStorage.getItem(SOURCE_ITEMS_STORAGE_KEY),
    );
  } catch {
    // Storage can be unavailable under restrictive privacy settings.
    return undefined;
  }
}

/** `list` with each unsaved connection's items in place of its own. */
function withUnsaved(list: readonly SourceItem[]): readonly SourceItem[] {
  let next = list;
  for (const { source, connectionId, items: kept } of unsaved.values())
    next = applySyncedSourceItems(
      next,
      { source, connectionId, scoped: false },
      kept,
    );
  return next;
}

/**
 * Another window's write, or its clearing of storage, replaces this
 * window's copy and wakes its subscribers.
 */
function hearOtherWindows() {
  if (otherWindowsHeard) return;
  otherWindowsHeard = true;
  window.addEventListener("storage", (event: StorageEvent) => {
    if (event.key !== SOURCE_ITEMS_STORAGE_KEY && event.key !== null) return;
    const stored = withUnsaved(readStored() ?? EMPTY);
    if (items && sameSourceItems(stored, items)) return;
    items = stored;
    notify();
  });
}

/** The source items, as one list until the next change. */
export function getSourceItems(): readonly SourceItem[] {
  if (!items) {
    hearOtherWindows();
    items = readStored() ?? EMPTY;
  }
  return items;
}

/**
 * Applies `change` to one connection's items in what storage holds now, not
 * in this window's copy, which may not have heard another window's write
 * yet: that write stays. A change that changes nothing writes nothing and
 * wakes no one.
 */
function update(
  source: string,
  connectionId: string,
  change: (current: readonly SourceItem[]) => readonly SourceItem[],
) {
  const cached = getSourceItems();
  const stored = readStored();
  const current = stored ? withUnsaved(stored) : cached;
  const next = change(current);
  if (!sameSourceItems(next, stored ?? cached)) {
    try {
      window.localStorage.setItem(
        SOURCE_ITEMS_STORAGE_KEY,
        JSON.stringify(next),
      );
      unsaved.clear();
    } catch {
      // The connection's items then live here until a write succeeds or the
      // app reloads, when its next sync brings them back.
      unsaved.set(JSON.stringify([source, connectionId]), {
        source,
        connectionId,
        items: next.filter(
          (item) =>
            item.source === source && item.connectionId === connectionId,
        ),
      });
    }
  }
  if (sameSourceItems(next, cached)) return;
  items = next;
  notify();
}

/** Keeps what a sync's answer reported: see `applySyncedSourceItems`. */
export function recordSyncedSourceItems(
  sync: SourceItemsSync,
  synced: readonly SourceItem[],
) {
  update(sync.source, sync.connectionId, (current) =>
    applySyncedSourceItems(current, sync, synced),
  );
}

/** Forgets a removed connection's source items. */
export function removeConnectionSourceItems(
  source: string,
  connectionId: string,
) {
  update(source, connectionId, (current) =>
    withoutConnectionSourceItems(current, source, connectionId),
  );
}

export function subscribeSourceItems(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The source items, kept current. */
export function useSourceItems(): readonly SourceItem[] {
  return useSyncExternalStore(
    subscribeSourceItems,
    getSourceItems,
    () => EMPTY,
  );
}
