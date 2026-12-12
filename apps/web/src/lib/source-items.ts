import { useSyncExternalStore } from "react";
import {
  applySyncedSourceItems,
  parseSourceItems,
  withoutConnectionSourceItems,
  type SourceItem,
  type SourceItemsSync,
} from "@/domain/backlog/source-items";

/**
 * The source items each sync reported (#362), under their own key: outside
 * the local app state, so Undo never brings back an older set, and never
 * exported. Each sync of a connection replaces its set, and removing the
 * connection removes it.
 */
export const SOURCE_ITEMS_STORAGE_KEY = "ajour.source-items";

const EMPTY: readonly SourceItem[] = [];
let items: readonly SourceItem[] | undefined;
const listeners = new Set<() => void>();

function read(): readonly SourceItem[] {
  try {
    return parseSourceItems(
      window.localStorage.getItem(SOURCE_ITEMS_STORAGE_KEY),
    );
  } catch {
    // Storage can be unavailable under restrictive privacy settings.
    return EMPTY;
  }
}

/** The source items, as one list until the next change. */
export function getSourceItems(): readonly SourceItem[] {
  items ??= read();
  return items;
}

function write(next: readonly SourceItem[]) {
  // A sync that changed nothing writes nothing and wakes no one.
  const serialized = JSON.stringify(next);
  if (serialized === JSON.stringify(getSourceItems())) return;
  items = next;
  try {
    window.localStorage.setItem(SOURCE_ITEMS_STORAGE_KEY, serialized);
  } catch {
    // They then last until the app reloads, and the next sync brings them back.
  }
  listeners.forEach((listener) => listener());
}

/** Keeps what a sync's answer reported: see `applySyncedSourceItems`. */
export function recordSyncedSourceItems(
  sync: SourceItemsSync,
  synced: readonly SourceItem[],
) {
  write(applySyncedSourceItems(getSourceItems(), sync, synced));
}

/** Forgets a removed connection's source items. */
export function removeConnectionSourceItems(
  source: string,
  connectionId: string,
) {
  const current = getSourceItems();
  const next = withoutConnectionSourceItems(current, source, connectionId);
  if (next.length !== current.length) write(next);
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
