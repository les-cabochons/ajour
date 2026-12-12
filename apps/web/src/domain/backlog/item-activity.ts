import type {
  BacklogActivityChange,
  BacklogActivityKind,
  BacklogItemActivityResult,
  PluginsOverview,
} from "@ajour/shared";
import { connectorSourceOf } from "@/domain/backlog/connector-source";
import type { LocalWorkItem } from "@/domain/local-state";

/**
 * The backlog peek's Activity (#1086): an item's creation and its state and
 * assignee changes, read from its plugin when the peek opens and never
 * stored (ADR 0008). The tracker names the user for a change Ajour's MCP
 * server made, since agents write with the user's credentials (ADR 0034),
 * so Ajour marks those from its own record of the writes it made.
 */

/** Where a synced item's activity comes from. */
export interface ActivitySource {
  pluginId: string;
  connectionId: string;
  sourceId: string;
}

/**
 * The plugin connection that reads the item's activity, or undefined when
 * the item is manual, its plugin doesn't read activity, its backlog
 * capability is off, or its connection is gone.
 */
export function activitySourceOf(
  item: Pick<LocalWorkItem, "source" | "sourceId" | "sourceConnectionId">,
  overview: PluginsOverview | null | undefined,
): ActivitySource | undefined {
  const source = connectorSourceOf(item, overview);
  if (!source?.group.plugin.capabilities.connector?.activity) return undefined;
  return {
    pluginId: source.pluginId,
    connectionId: source.connectionId,
    sourceId: source.sourceId,
  };
}

/**
 * The activity kinds an MCP write can make. Ajour's record of its writes
 * names its fields by these (`lib/mcp-writes.ts`), so the two can't drift.
 */
export type McpMarkableKind = Exclude<BacklogActivityKind, "created">;

/** A write in Ajour's record of its MCP writes (`lib/mcp-writes.ts`). */
export interface ActivityMcpWrite {
  /** The fields it changed, such as "state" or "assignee", among others. */
  changes: readonly string[];
  /** When the tracker took it, in Unix milliseconds. */
  at: number;
  /** The agent client's name, such as "Claude Code". */
  client: string;
}

export interface ItemActivityRow {
  change: BacklogActivityChange;
  /** Set when Ajour's MCP server made the change, for that agent. */
  viaMcp?: { client: string };
}

/**
 * How far apart the tracker's time for a change and Ajour's time for its
 * write may be: Ajour records the write once the tracker answered, by its
 * own clock.
 */
export const MCP_WRITE_MATCH_MS = 2 * 60_000;

/**
 * The plugin's changes, in its order, each marked when an MCP write of the
 * same field made it. A write marks one change per field, the nearest in
 * time, with the changes of that field the tracker recorded at the same
 * moment by the same person, and only changes the user made when the
 * tracker says who made it and who the user is.
 */
export function readItemActivity(
  result: BacklogItemActivityResult,
  writes: readonly ActivityMcpWrite[],
): ItemActivityRow[] {
  const { viewer, changes } = result;
  const candidates: {
    change: number;
    write: number;
    kind: McpMarkableKind;
    distance: number;
  }[] = [];
  changes.forEach((change, changeIndex) => {
    const kind = change.kind;
    if (kind === "created") return;
    if (viewer && change.actor && change.actor.id !== viewer.id) return;
    const changedAt = Date.parse(change.at);
    if (Number.isNaN(changedAt)) return;
    writes.forEach((write, writeIndex) => {
      const distance = Math.abs(changedAt - write.at);
      if (write.changes.includes(kind) && distance <= MCP_WRITE_MATCH_MS) {
        candidates.push({
          change: changeIndex,
          write: writeIndex,
          kind,
          distance,
        });
      }
    });
  });
  candidates.sort((left, right) => left.distance - right.distance);
  const marked = new Map<number, string>();
  const used = new Set<string>();
  for (const candidate of candidates) {
    const writeField = `${candidate.write}:${candidate.kind}`;
    if (marked.has(candidate.change) || used.has(writeField)) continue;
    used.add(writeField);
    // A tracker can record one write as several events at the same moment,
    // such as GitHub's Unassigned and Assigned for one reassignment.
    const nearest = changes[candidate.change]!;
    changes.forEach((change, index) => {
      if (
        !marked.has(index) &&
        change.kind === nearest.kind &&
        change.at === nearest.at &&
        change.actor?.id === nearest.actor?.id
      ) {
        marked.set(index, writes[candidate.write]!.client);
      }
    });
  }
  return changes.map((change, index) => {
    const client = marked.get(index);
    return client === undefined ? { change } : { change, viaMcp: { client } };
  });
}

/** "Moved from Active to Resolved", "Assigned to Ana", "Created". */
export function describeActivityChange(change: BacklogActivityChange) {
  const { from, to } = change;
  switch (change.kind) {
    case "created":
      return "Created";
    case "state":
      return from
        ? `Moved from ${from} to ${to ?? "no state"}`
        : `Moved to ${to ?? "no state"}`;
    case "assignee":
      if (from && to) return `Reassigned from ${from} to ${to}`;
      if (to) return `Assigned to ${to}`;
      return from ? `Unassigned ${from}` : "Unassigned";
  }
}

/** Who made the change: the agent through Ajour's MCP server, else the tracker's author. */
export function activityAuthor(row: ItemActivityRow) {
  return row.viaMcp
    ? `${row.viaMcp.client} via Ajour MCP`
    : row.change.actor?.displayName;
}
