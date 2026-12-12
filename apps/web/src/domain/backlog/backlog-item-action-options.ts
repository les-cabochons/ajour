import type { BacklogItemActionOptions } from "@/domain/actions/object-actions";
import type { LocalTimer, LocalWorkItem } from "@/domain/local-state";
import { findWorkItemTimer } from "@/domain/time/running-entry";
import { isBacklogItemSnoozed } from "./backlog-item-lifecycle";
import { getSourceToolName, type SourceToolPlugin } from "./source-tool-name";
import { getWorkItemHierarchy, isSubitem } from "./work-item-hierarchy";

/** What the item's action options are read from. */
export interface BacklogItemActionFacts {
  workItems: readonly LocalWorkItem[];
  timers: readonly LocalTimer[];
  now: number;
  /** The plugins, for the tool Open in names. Unknown, it says "source". */
  plugins?: readonly SourceToolPlugin[];
}

/** The options a surface adds: what only it knows, such as the editor's mode. */
export type BacklogItemActionContext = Omit<
  BacklogItemActionOptions,
  "subitemCount" | "isSubitem" | "isRunning" | "isSnoozed" | "sourceName"
>;

/**
 * A backlog item's action options, the same on every surface that lists its
 * actions: its direct subitems for the Delete label, whether it is a
 * subitem, whether its entry runs, whether a snooze hides it, and the tool
 * Open in names.
 */
export function getBacklogItemActionOptions(
  item: LocalWorkItem,
  facts: BacklogItemActionFacts,
  context: BacklogItemActionContext = {},
): BacklogItemActionOptions {
  return {
    ...context,
    subitemCount: getWorkItemHierarchy(facts.workItems).subitemsOf(item).length,
    isSubitem: isSubitem(item),
    isRunning: Boolean(findWorkItemTimer(facts.timers, item._id)),
    isSnoozed: isBacklogItemSnoozed(item, facts.now),
    sourceName: getSourceToolName(item, facts.plugins),
  };
}
