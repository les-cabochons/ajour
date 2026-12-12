import {
  BACKLOG_TITLE_MAX_LENGTH,
  isCapabilityActive,
  type PluginsOverview,
} from "@ajour/shared";
import type { LocalWorkItem } from "@/domain/local-state";

/**
 * Title writes (#1094). A synced item's title follows its source: every
 * sync brings the source's back. A plugin with `connector.settle` and
 * `connector.title.write` takes a new one on its settle write.
 */

type TitleItem = Pick<
  LocalWorkItem,
  "source" | "sourceId" | "sourceConnectionId"
>;

/** Whether the item's title follows a source, which a sync brings back. */
export function titleFollowsSource(item: TitleItem): boolean {
  return (
    item.source !== "manual" &&
    Boolean(item.sourceId) &&
    Boolean(item.sourceConnectionId)
  );
}

/**
 * The longest title the item's plugin writes: the smaller of its
 * `maxLength` and the 240 characters a sync sends. Undefined when it writes
 * none: the item is manual, its plugin can't write titles, its plugin or
 * connection is gone, its backlog capability is off, or the overview is not
 * known yet.
 */
export function titleWriteLimitOf(
  item: TitleItem,
  overview: PluginsOverview | null | undefined,
): number | undefined {
  if (!titleFollowsSource(item) || !overview) return undefined;
  const group = overview.connectionGroups.find(
    (candidate) => candidate.plugin.id === item.source,
  );
  const connector = group?.plugin.capabilities.connector;
  if (
    !group ||
    !isCapabilityActive(group, "connector") ||
    !group.connections.some(
      (connection) => connection.id === item.sourceConnectionId,
    ) ||
    !connector?.settle ||
    !connector.title?.write
  ) {
    return undefined;
  }
  return Math.min(
    BACKLOG_TITLE_MAX_LENGTH,
    connector.title.maxLength ?? BACKLOG_TITLE_MAX_LENGTH,
  );
}
