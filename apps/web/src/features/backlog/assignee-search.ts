import { itemPeopleMatching } from "@/domain/backlog/comments";
import type { AssigneeSource } from "@/domain/backlog/assignees";
import { searchBacklogAssignees } from "@/lib/app-api";

/**
 * The people a synced item can be assigned to, for the settle dialog and a
 * connection's agent accounts. With people search off, a typed name filters
 * the likely assignees instead of searching the organisation, as the @
 * suggestions do.
 */
export function assigneeSearch(source: AssigneeSource) {
  const search = async (query: string) =>
    (
      await searchBacklogAssignees(source.pluginId, source.connectionId, {
        sourceId: source.sourceId,
        query,
        limit: 20,
      })
    ).people;
  return source.peopleSearchOff
    ? async (query: string) => itemPeopleMatching(await search(""), query)
    : search;
}
