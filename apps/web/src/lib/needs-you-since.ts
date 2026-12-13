import { useSyncExternalStore } from "react";
import { nextWaitingSince } from "@/domain/backlog/needs-you";

/**
 * When each item with the user started waiting (#1081), by work item id:
 * the moment this device first saw it With You. Kept under its own key,
 * outside the local app state, so Undo never moves it and it is never
 * exported. Every window keeps a copy; storage is the record they share,
 * so each change starts from it.
 */
export const NEEDS_YOU_SINCE_STORAGE_KEY = "ajour.needs-you-since";

type WaitingSince = Readonly<Record<string, number>>;

const EMPTY: WaitingSince = Object.freeze({});
let since: WaitingSince | undefined;
const listeners = new Set<() => void>();
let otherWindowsHeard = false;

/** The stored waits, or `unreadable` when storage can't be read. */
function readStored(unreadable: WaitingSince = EMPTY): WaitingSince {
  try {
    const parsed: unknown = JSON.parse(
      window.localStorage.getItem(NEEDS_YOU_SINCE_STORAGE_KEY) ?? "{}",
    );
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return EMPTY;
    const kept: Record<string, number> = {};
    for (const [id, time] of Object.entries(parsed)) {
      if (typeof time === "number" && Number.isFinite(time)) kept[id] = time;
    }
    return kept;
  } catch {
    // Storage is unavailable under restrictive privacy settings: at launch
    // the waits start again; a later change keeps the ones this window has.
    return unreadable;
  }
}

function hearOtherWindows() {
  if (otherWindowsHeard) return;
  otherWindowsHeard = true;
  window.addEventListener("storage", (event: StorageEvent) => {
    if (event.key !== NEEDS_YOU_SINCE_STORAGE_KEY && event.key !== null) return;
    since = readStored();
    listeners.forEach((listener) => listener());
  });
}

/** When each item with the user started waiting, outside React. */
export function getWaitingSince(): WaitingSince {
  hearOtherWindows();
  since ??= readStored();
  return since;
}

/** Calls `listener` whenever the waits change, here or in another window. */
export function subscribeWaitingSince(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** When each item with the user started waiting, by work item id. */
export function useWaitingSince(): WaitingSince {
  return useSyncExternalStore(
    subscribeWaitingSince,
    getWaitingSince,
    getWaitingSince,
  );
}

/**
 * Records the items with the user now: a new one starts waiting at `now`,
 * one that left is forgotten. Writes nothing while the same items wait.
 */
export function recordNeedsYou(ids: readonly string[], now = Date.now()) {
  const current = getWaitingSince();
  if (
    ids.length === Object.keys(current).length &&
    ids.every((id) => Object.hasOwn(current, id))
  )
    return;
  const next = nextWaitingSince(readStored(current), ids, now);
  since = next;
  try {
    window.localStorage.setItem(
      NEEDS_YOU_SINCE_STORAGE_KEY,
      JSON.stringify(next),
    );
  } catch {
    // The waits then only last for this session.
  }
  listeners.forEach((listener) => listener());
}
