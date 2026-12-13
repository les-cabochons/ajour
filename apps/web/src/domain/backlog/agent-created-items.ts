import { SPEC_TREES_CREATED_MAX } from "@ajour/shared";

/**
 * The items agents created in a tracker through Ajour's MCP server, kept by
 * source id per backlog connection (#1091, spec #1067: "Ajour keeps the
 * source ids it created"). While a process profile is on, every full sync
 * sends them with the spec trees (ADR 0036), so the plugin brings each with
 * its tree whatever the rules say: a spec just created has no item yet, so
 * a tree-top rule wouldn't find it, and nobody has it. Archiving an item
 * keeps its id, so a reopened one comes back; only removing the connection
 * drops them. Each connection keeps its newest `SPEC_TREES_CREATED_MAX`.
 */
export type AgentCreatedSourceIds = Record<string, string[]>;

/** A record whose keys, connection ids, never meet an object's members. */
const emptyRecord = (): AgentCreatedSourceIds =>
  Object.create(null) as AgentCreatedSourceIds;

/** The connection's kept ids, oldest first. */
export function agentCreatedOf(
  record: AgentCreatedSourceIds | undefined,
  connectionId: string,
): readonly string[] {
  return record && Object.hasOwn(record, connectionId)
    ? record[connectionId]!
    : [];
}

/** The record with `sourceId` kept on the connection, as its newest. */
export function withAgentCreated(
  record: AgentCreatedSourceIds | undefined,
  connectionId: string,
  sourceId: string,
): AgentCreatedSourceIds {
  const kept = agentCreatedOf(record, connectionId).filter(
    (id) => id !== sourceId,
  );
  return Object.assign(emptyRecord(), record, {
    [connectionId]: [...kept, sourceId].slice(-SPEC_TREES_CREATED_MAX),
  });
}

/** The record without the connection's ids, or undefined once it's empty. */
export function withoutAgentCreated(
  record: AgentCreatedSourceIds | undefined,
  connectionId: string,
): AgentCreatedSourceIds | undefined {
  if (!record || !Object.hasOwn(record, connectionId)) return record;
  const rest = Object.assign(emptyRecord(), record);
  delete rest[connectionId];
  return Object.keys(rest).length > 0 ? rest : undefined;
}

/** The record as stored, keeping only connections with string ids. */
export function normalizeAgentCreatedSourceIds(
  value: unknown,
): AgentCreatedSourceIds | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = emptyRecord();
  for (const [connectionId, ids] of Object.entries(value)) {
    if (!Array.isArray(ids)) continue;
    const kept = [
      ...new Set(
        ids.filter(
          (id): id is string => typeof id === "string" && id.trim() !== "",
        ),
      ),
    ].slice(-SPEC_TREES_CREATED_MAX);
    if (kept.length > 0) record[connectionId] = kept;
  }
  return Object.keys(record).length > 0 ? record : undefined;
}
