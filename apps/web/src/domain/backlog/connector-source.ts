import { isCapabilityActive, type PluginsOverview } from "@ajour/shared";
import type { LocalWorkItem } from "@/domain/local-state";

type ConnectionGroup = PluginsOverview["connectionGroups"][number];

/** A synced item's plugin connection, for reads Ajour makes when a view opens. */
export interface ConnectorSource {
  pluginId: string;
  connectionId: string;
  sourceId: string;
  group: ConnectionGroup;
  connection: ConnectionGroup["connections"][number];
}

/**
 * The connection a synced item came from, or undefined when the item is
 * manual, its plugin is gone, its backlog capability is off, or its
 * connection is gone. Each read then checks its own capability flag.
 */
export function connectorSourceOf(
  item: Pick<LocalWorkItem, "source" | "sourceId" | "sourceConnectionId">,
  overview: PluginsOverview | null | undefined,
): ConnectorSource | undefined {
  if (
    item.source === "manual" ||
    !item.sourceId ||
    !item.sourceConnectionId ||
    !overview
  ) {
    return undefined;
  }
  const group = overview.connectionGroups.find(
    (candidate) => candidate.plugin.id === item.source,
  );
  const connection = group?.connections.find(
    (candidate) => candidate.id === item.sourceConnectionId,
  );
  if (!group || !connection || !isCapabilityActive(group, "connector")) {
    return undefined;
  }
  return {
    pluginId: item.source,
    connectionId: item.sourceConnectionId,
    sourceId: item.sourceId,
    group,
    connection,
  };
}
