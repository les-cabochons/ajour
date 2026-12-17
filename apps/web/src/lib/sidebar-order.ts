import { selectSidebarBacklogItems } from "@/domain/backlog/backlog-item-lifecycle";
import { createSidebarMatcher } from "@/domain/backlog/sidebar-filter";
import type { LocalAppState, LocalWorkItem } from "@/domain/local-state";
import { getSidebarLayout } from "@/lib/sidebar-layout";
import { getSidebarSearch } from "@/lib/sidebar-search";

/**
 * The ids of the sidebar's work list as it shows now: pinned rows first, in
 * the list's ordering, narrowed by the search and the project or client
 * filter, as `AppNavigationSidebar` builds it, and kept to the user's own
 * work (`isUsers`, #1154). The item page reads it to open the next row after
 * a settle or a snooze (#488).
 */
export function getSidebarBacklogItemIds(
  state: LocalAppState,
  now: number,
  isUsers: (workItem: LocalWorkItem) => boolean,
) {
  const { projectId, client } = getSidebarLayout();
  const matcher = createSidebarMatcher(
    { query: getSidebarSearch().query, projectId, client },
    state.projects,
  );
  return selectSidebarBacklogItems(state, now)
    .filter((workItem) => isUsers(workItem) && matcher.workItem(workItem))
    .map((workItem) => workItem._id);
}
