import { SPEC_TREES_CREATED_MAX } from "@ajour/shared";

/**
 * The tree tops agents created in a tracker through Ajour's MCP server,
 * kept per backlog connection (#1091, spec #1067: "Ajour keeps the source
 * ids it created"). A spec just created has no item yet, so a tree-top rule
 * wouldn't find it, and nobody has it: every full sync sends these with the
 * spec trees (ADR 0036), so the plugin brings each with its tree whatever
 * the rules say. Only tree tops are kept: an item created under a parent
 * comes with its parent's tree when the parent is in one, and otherwise
 * follows the usual rules. Each remembers the profile that created it,
 * and goes only while that profile applies to its source project, so
 * turning a profile off takes its created trees out too. Archiving an item
 * keeps it, so a reopened one comes back; removing the connection drops
 * them all. Each connection keeps `SPEC_TREES_CREATED_MAX`: past that, those
 * done in Ajour go first, then those whose profile no longer applies, then
 * the oldest.
 */
export interface AgentCreatedTop {
  sourceId: string;
  /**
   * The profile that created it: a copy's plugin profile (`from`), so a
   * copy and the profile it copies keep each other's trees.
   */
  profileId: string;
  /** Its source project, as the connection's per-project profiles name it. */
  sourceProject: string;
}

/** The kept tree tops by connection id, oldest first. */
export type AgentCreatedSourceIds = Record<string, AgentCreatedTop[]>;

/** A record whose keys, connection ids, never meet an object's members. */
const emptyRecord = (): AgentCreatedSourceIds =>
  Object.create(null) as AgentCreatedSourceIds;

/** The connection's kept tree tops, oldest first. */
export function agentCreatedOf(
  record: AgentCreatedSourceIds | undefined,
  connectionId: string,
): readonly AgentCreatedTop[] {
  return record && Object.hasOwn(record, connectionId)
    ? record[connectionId]!
    : [];
}

/**
 * The record with `top` kept on the connection, as its newest. Past the
 * limit, the oldest of those `isDone` names leave first, then the oldest of
 * those `applies` refuses, then the oldest. The newest always stays.
 */
export function withAgentCreated(
  record: AgentCreatedSourceIds | undefined,
  connectionId: string,
  top: AgentCreatedTop,
  {
    isDone,
    applies,
  }: {
    isDone: (sourceId: string) => boolean;
    applies: (entry: AgentCreatedTop) => boolean;
  },
): AgentCreatedSourceIds {
  const kept = [
    ...agentCreatedOf(record, connectionId).filter(
      (entry) => entry.sourceId !== top.sourceId,
    ),
    { ...top },
  ];
  let over = kept.length - SPEC_TREES_CREATED_MAX;
  const leaving = new Set<AgentCreatedTop>();
  const goesFirst: ((entry: AgentCreatedTop) => boolean)[] = [
    (entry) => isDone(entry.sourceId),
    (entry) => !applies(entry),
    () => true,
  ];
  for (const goes of goesFirst) {
    for (const entry of kept.slice(0, -1)) {
      if (over <= 0) break;
      if (leaving.has(entry) || !goes(entry)) continue;
      leaving.add(entry);
      over -= 1;
    }
  }
  return Object.assign(emptyRecord(), record, {
    [connectionId]: kept.filter((entry) => !leaving.has(entry)),
  });
}

/** The record without the connection's tree tops, or undefined once it's empty. */
export function withoutAgentCreated(
  record: AgentCreatedSourceIds | undefined,
  connectionId: string,
): AgentCreatedSourceIds | undefined {
  if (!record || !Object.hasOwn(record, connectionId)) return record;
  const rest = Object.assign(emptyRecord(), record);
  delete rest[connectionId];
  return Object.keys(rest).length > 0 ? rest : undefined;
}

const text = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

/** The record as stored, keeping only whole entries, each source id once. */
export function normalizeAgentCreatedSourceIds(
  value: unknown,
): AgentCreatedSourceIds | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = emptyRecord();
  for (const [connectionId, entries] of Object.entries(value)) {
    if (!Array.isArray(entries)) continue;
    const bySourceId = new Map<string, AgentCreatedTop>();
    for (const entry of entries as unknown[]) {
      if (!entry || typeof entry !== "object") continue;
      const { sourceId, profileId, sourceProject } = entry as Record<
        string,
        unknown
      >;
      if (!text(sourceId) || !text(profileId) || !text(sourceProject)) {
        continue;
      }
      bySourceId.delete(sourceId);
      bySourceId.set(sourceId, { sourceId, profileId, sourceProject });
    }
    const kept = [...bySourceId.values()].slice(-SPEC_TREES_CREATED_MAX);
    if (kept.length > 0) record[connectionId] = kept;
  }
  return Object.keys(record).length > 0 ? record : undefined;
}
