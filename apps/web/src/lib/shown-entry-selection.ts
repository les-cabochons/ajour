import { useSyncExternalStore } from "react";

/*
 * The entries selected on the page the window shows, for the agent panel's
 * composer, whose chip sends them with the next message. The Day list and
 * the Week cards publish their selection here as it changes; leaving the
 * page clears it. Only the chip subscribes, so a selection change re-renders
 * nothing else.
 */

const EMPTY: readonly string[] = [];

let selected: readonly string[] = EMPTY;
const listeners = new Set<() => void>();

/** The page's selection changed: `ids` in reading order, saved entries only. */
export function publishShownEntrySelection(ids: readonly string[]) {
  const next = ids.length === 0 ? EMPTY : ids;
  if (
    next.length === selected.length &&
    next.every((id, index) => id === selected[index])
  ) {
    return;
  }
  selected = next;
  listeners.forEach((listener) => listener());
}

export function getShownEntrySelection() {
  return selected;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The selected entries' ids, the same array until the selection changes. */
export function useShownEntrySelection() {
  return useSyncExternalStore(subscribe, getShownEntrySelection, () => EMPTY);
}
