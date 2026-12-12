import { useEffect } from "react";

/**
 * Whether the user watches backlog items, for the backlog sync's 1-minute
 * tier (#1073): a page or row that shows them, such as the Backlog page, a
 * spec's page or a Needs you row, calls `useWatchBacklog` while it is
 * mounted. A hidden window watches nothing.
 */
let watchers = 0;

/** Marks the backlog watched while the calling component is mounted. */
export function useWatchBacklog(watching = true) {
  useEffect(() => {
    if (!watching) return;
    watchers += 1;
    return () => {
      watchers -= 1;
    };
  }, [watching]);
}

export function isBacklogWatched() {
  return (
    watchers > 0 &&
    (typeof document === "undefined" || document.visibilityState !== "hidden")
  );
}
