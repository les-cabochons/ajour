import { useEffect } from "react";

/**
 * Whether the user watches backlog items, for the backlog sync's 1-minute
 * tier (#1073): a page or row that shows them calls `useWatchBacklog` while
 * it is mounted. A hidden window watches nothing.
 */
let watchers = 0;

/** Marks the backlog watched while the calling component is mounted. */
export function useWatchBacklog() {
  useEffect(() => {
    watchers += 1;
    return () => {
      watchers -= 1;
    };
  }, []);
}

export function isBacklogWatched() {
  return (
    watchers > 0 &&
    (typeof document === "undefined" || document.visibilityState !== "hidden")
  );
}
