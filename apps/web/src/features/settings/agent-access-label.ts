import {
  connectionAgentAccess,
  isCapabilitySwitchedOn,
  pluginOffersAgentAccess,
  type PluginConnectionSummary,
  type PluginOverviewGroup,
} from "@ajour/shared";

/**
 * What agents may do with the connection's items, for its row in Settings,
 * when the user allowed any: Read covers comments, and Read and write also
 * covers descriptions and the items' state, priority and title (spec #1067).
 */
export function agentAccessLabel(
  group: PluginOverviewGroup,
  connection: Pick<PluginConnectionSummary, "agentAccess">,
): string | null {
  const connector = group.plugin.capabilities.connector;
  if (
    !pluginOffersAgentAccess(group.plugin) ||
    !isCapabilitySwitchedOn(group, "connector")
  ) {
    return null;
  }
  const comments = Boolean(connector?.comments);
  const descriptions = Boolean(connector?.description?.write);
  const items = Boolean(connector?.settle || connector?.title?.write);
  switch (connectionAgentAccess(connection)) {
    case "read":
      return comments ? "Agents read comments" : null;
    case "readWrite": {
      if (!comments) {
        const changed = [
          ...(descriptions ? ["descriptions"] : []),
          ...(items ? ["items"] : []),
        ];
        return `Agents change ${changed.join(" and ")}`;
      }
      const written = descriptions
        ? "read and write comments and descriptions"
        : "read and write comments";
      return `Agents ${written}${items ? ", and change items" : ""}`;
    }
    default:
      return null;
  }
}
