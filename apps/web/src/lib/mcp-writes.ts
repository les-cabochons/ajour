import type {
  ActivityMcpWrite,
  ActivityMcpWriteValue,
  McpMarkableKind,
} from "@/domain/backlog/item-activity";
import { createDeviceQueue } from "@/lib/device-queue";

/**
 * The writes Ajour made to a tracker for an agent, through its MCP server
 * (ADR 0034). The peek's Activity reads them to mark a tracker change "via
 * Ajour MCP" (#1086); the tracker itself only knows the user made it, since
 * the agent writes with the user's credentials. Kept per device, outside the
 * local state, and small: the newest few per item, for a few months.
 */
export const MCP_WRITES_STORAGE_KEY = "ajour.mcp-writes";

/**
 * What a write changed in the tracker. The peek's Activity marks the kinds it
 * shares with the activity read ("state", "assignee"), and the item's
 * creation ("created", #1091).
 */
export type McpWriteChange =
  | McpMarkableKind
  | "created"
  | "priority"
  | "comment"
  | "description"
  | "title"
  | "labels"
  | "blockers";

const CHANGES: readonly McpWriteChange[] = [
  "state",
  "priority",
  "assignee",
  "comment",
  "description",
  "title",
  "labels",
  "blockers",
  "created",
];

export interface McpWrite {
  /**
   * The backlog item in Ajour. Absent for an item an agent created that
   * isn't in the backlog yet (#1091): its tracker id finds it once a sync
   * brings it in.
   */
  itemId?: string;
  pluginId: string;
  connectionId: string;
  /** The item's id in its tracker. */
  sourceId: string;
  changes: McpWriteChange[];
  /**
   * What the write set the fields Activity shows to, which Activity matches
   * a tracker change by. Absent in writes recorded before Ajour kept them.
   */
  values?: ActivityMcpWrite["values"];
  /** The tracker's id for the change, when its answer gave one. */
  revision?: string;
  /** The agent client's name, such as "Claude Code". */
  client: string;
  /** When the tracker took the write. */
  at: number;
}

/** The newest writes kept per item. */
export const MCP_WRITES_PER_ITEM = 20;
/** How long a write is kept: 90 days. */
export const MCP_WRITE_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

const isValueOrNone = (value: unknown) =>
  value === null || typeof value === "string";

const isWriteValue = (value: unknown): value is ActivityMcpWriteValue => {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    isValueOrNone(entry.to) &&
    (entry.from === undefined || isValueOrNone(entry.from))
  );
};

const hasWriteValues = (value: unknown) => {
  if (value === undefined) return true;
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (["state", "assignee"] as const).every(
    (kind) => entry[kind] === undefined || isWriteValue(entry[kind]),
  );
};

const isMcpWrite = (value: unknown): value is McpWrite => {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    ["pluginId", "connectionId", "sourceId", "client"].every(
      (key) => typeof entry[key] === "string",
    ) &&
    (entry.itemId === undefined || typeof entry.itemId === "string") &&
    typeof entry.at === "number" &&
    Array.isArray(entry.changes) &&
    entry.changes.length > 0 &&
    entry.changes.every((change) =>
      CHANGES.includes(change as McpWriteChange),
    ) &&
    hasWriteValues(entry.values) &&
    (entry.revision === undefined || typeof entry.revision === "string")
  );
};

const queue = createDeviceQueue(MCP_WRITES_STORAGE_KEY, (value) =>
  isMcpWrite(value) ? value : undefined,
);

/**
 * The kept writes, without those past their age by the clock or by the
 * newest write, which go from storage too: the record holds no write longer
 * than its age, whether or not another write came since.
 */
function load(newest = Date.now()): McpWrite[] {
  const oldest = Math.max(newest, Date.now()) - MCP_WRITE_MAX_AGE_MS;
  const stored = queue.read();
  const kept = stored.filter((entry) => entry.at >= oldest);
  if (kept.length < stored.length) queue.write(kept);
  return kept;
}

/** The item a write counts against: Ajour's, else its tracker's. */
const itemKeyOf = (entry: McpWrite) =>
  entry.itemId ??
  `${entry.pluginId}\u0000${entry.connectionId}\u0000${entry.sourceId}`;

/** Keeps the write, and drops writes past their age or their item's count. */
export function recordMcpWrite(write: McpWrite) {
  const kept = [...load(write.at), write].sort(
    (left, right) => right.at - left.at,
  );
  const perItem = new Map<string, number>();
  queue.write(
    kept
      .filter((entry) => {
        const key = itemKeyOf(entry);
        const count = (perItem.get(key) ?? 0) + 1;
        perItem.set(key, count);
        return count <= MCP_WRITES_PER_ITEM;
      })
      .reverse(),
  );
}

/** Where an item is in its tracker. */
export interface McpWriteSource {
  pluginId: string;
  connectionId: string;
  sourceId: string;
}

/**
 * The item's writes through Ajour's MCP server, newest first: those kept
 * for it, and, by `source`, those kept before a sync brought it in, such as
 * its creation (#1091).
 */
export function mcpWritesOf(
  itemId: string,
  source?: McpWriteSource,
): McpWrite[] {
  return load()
    .filter((entry) =>
      entry.itemId !== undefined
        ? entry.itemId === itemId
        : source !== undefined &&
          entry.pluginId === source.pluginId &&
          entry.connectionId === source.connectionId &&
          entry.sourceId === source.sourceId,
    )
    .sort((left, right) => right.at - left.at);
}
