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

/**
 * A field's value as an MCP write set it: a state's name, an assignee's
 * display name. Null is none, as an unassign leaves. `from` is the value
 * before the write, undefined when Ajour didn't know it.
 */
export interface ActivityMcpWriteValue {
  to: string | null;
  from?: string | null;
}

/** A write in Ajour's record of its MCP writes (`lib/mcp-writes.ts`). */
export interface ActivityMcpWrite {
  /**
   * The fields it changed, such as "state" or "assignee", among others, or
   * "created" for the create that made the item (#1091).
   */
  changes: readonly string[];
  /**
   * What it set the fields Activity shows to. A field without one marks
   * nothing, as in a write recorded before Ajour kept them.
   */
  values?: Partial<Record<McpMarkableKind, ActivityMcpWriteValue>>;
  /** The tracker's id for the change, when its write answer gave one. */
  revision?: string;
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
 * write may be, when no revision names the change: Ajour records the write
 * once the tracker answered, by its own clock.
 */
export const MCP_WRITE_MATCH_MS = 2 * 60_000;

/** Whether two changes' revisions are known and differ. */
const otherRevision = (revision?: string, than?: string) =>
  revision !== undefined && than !== undefined && revision !== than;

/** Whether the change's values are the ones the write set. */
function hasWriteValues(
  change: BacklogActivityChange,
  value: ActivityMcpWriteValue,
) {
  if ((change.to ?? null) !== value.to) return false;
  // A change that names no previous value can't disagree with one: GitHub
  // records a reassignment as an Assigned event with no previous assignee.
  return (
    value.from === undefined ||
    change.from === undefined ||
    change.from === value.from
  );
}

/**
 * The plugin's changes, in its order, each marked when an MCP write made it.
 * Marking is conservative: a wrong mark is worse than a missing one. A write
 * matches a change of a field it set, to the value it set, by the tracker's
 * revision when the write's answer gave one and the changes carry them, else
 * by the user's changes near the write in time. A change is marked only when
 * it is the one change a write's field could have made, and that write's
 * field is the only one that could have made it. Changes the tracker
 * recorded for the same write at the same moment are marked with it, such as
 * GitHub's Unassigned beside its Assigned, when only one could be.
 */
export function readItemActivity(
  result: BacklogItemActivityResult,
  writes: readonly ActivityMcpWrite[],
): ItemActivityRow[] {
  const { viewer, changes } = result;
  const byRevision = changes.some((change) => change.revision !== undefined);
  const isTheUsers = (change: BacklogActivityChange) =>
    !viewer || !change.actor || change.actor.id === viewer.id;
  /** For each write's field, the changes it could have made. */
  const candidates = new Map<string, number[]>();
  /** For each change, the writes' fields that could have made it. */
  const claims = new Map<number, string[]>();
  writes.forEach((write, writeIndex) => {
    for (const kind of ["state", "assignee"] as const) {
      const value = write.values?.[kind];
      if (!value || !write.changes.includes(kind)) continue;
      const field = `${writeIndex}:${kind}`;
      const matching: number[] = [];
      changes.forEach((change, changeIndex) => {
        if (change.kind !== kind || !isTheUsers(change)) return;
        if (!hasWriteValues(change, value)) return;
        if (byRevision && write.revision !== undefined) {
          if (change.revision !== write.revision) return;
        } else {
          const changedAt = Date.parse(change.at);
          if (Number.isNaN(changedAt)) return;
          if (Math.abs(changedAt - write.at) > MCP_WRITE_MATCH_MS) return;
        }
        matching.push(changeIndex);
      });
      candidates.set(field, matching);
      for (const changeIndex of matching) {
        claims.set(changeIndex, [...(claims.get(changeIndex) ?? []), field]);
      }
    }
  });
  const marked = new Map<number, string>();
  /** For each Unassigned beside a marked assignment, the writes it could pair. */
  const companions = new Map<number, string[]>();
  for (const [field, matching] of candidates) {
    if (matching.length !== 1) continue;
    const changeIndex = matching[0]!;
    if (claims.get(changeIndex)?.length !== 1) continue;
    const write = writes[Number(field.split(":")[0])]!;
    marked.set(changeIndex, write.client);
    // GitHub records a reassignment as Unassigned and Assigned at once: the
    // Unassigned names the person the write took off. It pairs only when it
    // is the one such change, at no other revision than the write's.
    const change = changes[changeIndex]!;
    const from = write.values?.assignee?.from;
    if (change.kind !== "assignee" || change.to === undefined || !from) {
      continue;
    }
    const pairs = changes.flatMap((other, otherIndex) =>
      otherIndex !== changeIndex &&
      !claims.has(otherIndex) &&
      other.kind === "assignee" &&
      other.at === change.at &&
      other.actor?.id === change.actor?.id &&
      other.to === undefined &&
      other.from === from &&
      !otherRevision(other.revision, write.revision) &&
      !otherRevision(other.revision, change.revision)
        ? [otherIndex]
        : [],
    );
    if (pairs.length !== 1) continue;
    companions.set(pairs[0]!, [
      ...(companions.get(pairs[0]!) ?? []),
      write.client,
    ]);
  }
  for (const [otherIndex, clients] of companions) {
    if (clients.length === 1 && !marked.has(otherIndex)) {
      marked.set(otherIndex, clients[0]!);
    }
  }
  // An item is created once: its creation is the agent's when one MCP
  // write created it, the tracker names the user, and the times agree.
  const creations = writes.filter((write) => write.changes.includes("created"));
  const createdAt = changes.flatMap((change, index) =>
    change.kind === "created" ? [index] : [],
  );
  if (creations.length === 1 && createdAt.length === 1) {
    const change = changes[createdAt[0]!]!;
    const changedAt = Date.parse(change.at);
    if (
      isTheUsers(change) &&
      !Number.isNaN(changedAt) &&
      Math.abs(changedAt - creations[0]!.at) <= MCP_WRITE_MATCH_MS
    ) {
      marked.set(createdAt[0]!, creations[0]!.client);
    }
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
