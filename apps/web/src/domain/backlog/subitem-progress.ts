import type { LocalWorkItem } from "@/domain/local-state";

/**
 * How far a parent's subitems are: the one count behind the list's "1/4",
 * the Subitems card's "1 of 4 done", its folded segments and hours left, the
 * peek and the hover card. It reads entries rather than backlog items, so a
 * subitem that is not in the backlog can count too.
 */

/** One subitem, as progress counts it. */
export interface SubitemProgressEntry {
  closed: boolean;
  /** Its remaining estimate, in hours, if it has one. */
  remainingHours?: number;
}

export interface SubitemProgress {
  closed: number;
  total: number;
  /**
   * The remaining estimate on the open subitems, in hours. Closed ones count
   * for nothing; undefined when no open subitem has an estimate.
   */
  hoursLeft: number | undefined;
}

/** The progress of the entries, or null when there are none. */
export function getSubitemProgress(
  entries: readonly SubitemProgressEntry[],
): SubitemProgress | null {
  if (entries.length === 0) return null;
  let closed = 0;
  let hoursLeft: number | undefined;
  for (const entry of entries) {
    if (entry.closed) closed += 1;
    else if (entry.remainingHours !== undefined)
      hoursLeft = (hoursLeft ?? 0) + entry.remainingHours;
  }
  return { closed, total: entries.length, hoursLeft };
}

/** A backlog subitem is closed once archived; a settled one is still open. */
export function isClosedSubitem(workItem: Pick<LocalWorkItem, "status">) {
  return workItem.status === "archived";
}

/** A backlog item as a progress entry. */
export function toSubitemProgressEntry(
  workItem: Pick<LocalWorkItem, "status" | "remainingEstimateHours">,
): SubitemProgressEntry {
  return {
    closed: isClosedSubitem(workItem),
    ...(workItem.remainingEstimateHours !== undefined
      ? { remainingHours: workItem.remainingEstimateHours }
      : {}),
  };
}

/** The progress of backlog subitems. */
export function getWorkItemSubitemProgress(
  subitems: readonly Pick<LocalWorkItem, "status" | "remainingEstimateHours">[],
) {
  return getSubitemProgress(subitems.map(toSubitemProgressEntry));
}
