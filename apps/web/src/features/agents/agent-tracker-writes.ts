import type { TrackerWrite } from "@ajour/shared/agent-tools";
import type { CommentSource } from "@/domain/backlog/comments";
import type { LocalWorkItem } from "@/domain/local-state";
import { announcePostedComment } from "@/features/backlog/comment-threads";
import {
  sendSourceWritesNow,
  type SourceWriteResult,
} from "@/features/backlog/backlog-source-writes";
import { getCachedPluginsOverview, postItemComment } from "@/lib/app-api";
import { holdRefusedComment } from "@/lib/held-edits";
import { localStore } from "@/lib/local-store";
import { recordMcpWrite, type McpWriteChange } from "@/lib/mcp-writes";

/**
 * An agent's tracker writes go at once, with no Undo window and no undo
 * token (ADR 0034): the next agent reading the tracker sees them. The user's
 * own writes keep ADR 0001's window. Each write the tracker takes is kept in
 * Ajour's small local record of MCP writes, for Activity. On a connection
 * whose edits are held for Sync review, the write is held like the user's,
 * and the result says the tracker is unchanged.
 */

type TrackerItem = Pick<
  LocalWorkItem,
  "source" | "sourceConnectionLabel" | "sourceConnectionId" | "sourceId"
>;

/** What the user calls the item's tracker, such as "Azure DevOps". */
export function trackerNameOf(item: TrackerItem): string {
  return (
    getCachedPluginsOverview()?.connectionGroups.find(
      (group) => group.plugin.id === item.source,
    )?.plugin.displayName ??
    item.sourceConnectionLabel ??
    "its tracker"
  );
}

/** Says that the write is held for Sync review, so the tracker is unchanged. */
export function heldMessage(item: TrackerItem | undefined) {
  const connection = item?.sourceConnectionLabel
    ? `the "${item.sourceConnectionLabel}" connection`
    : "its connection";
  return `Held for Sync review: editing work items is off on ${connection}, so ${item ? trackerNameOf(item) : "its tracker"} is unchanged.`;
}

/** What a pending write changes in the tracker, for the record. */
function changesOf(item: LocalWorkItem): McpWriteChange[] {
  const write = item.pendingSourceWrite;
  if (!write) return [];
  return [
    ...(write.state !== undefined ? (["state"] as const) : []),
    ...(write.priority !== undefined ? (["priority"] as const) : []),
    ...(write.assignee !== undefined ? (["assignee"] as const) : []),
  ];
}

/** Keeps a write the tracker took in the record of MCP writes. */
export function recordTrackerWrite(
  item: Pick<LocalWorkItem, "_id"> & TrackerItem,
  changes: McpWriteChange[],
  client: string,
) {
  if (!item.sourceConnectionId || !item.sourceId || changes.length === 0) {
    return;
  }
  recordMcpWrite({
    itemId: item._id,
    pluginId: item.source,
    connectionId: item.sourceConnectionId,
    sourceId: item.sourceId,
    changes,
    client,
    at: Date.now(),
  });
}

/**
 * Sends the source writes an agent's action left on `workItemIds` now, and
 * drops the action's undo, so neither its token, a toast nor Cmd+Z takes it
 * back. Says where they went, by the first item's tracker: failed when one
 * failed, held when one was held, written otherwise; nothing when no write
 * was left to send.
 */
export async function writeToTrackerAtOnce(
  undoToken: string | null,
  workItemIds: readonly string[],
  client: string,
): Promise<TrackerWrite | undefined> {
  localStore.writeSourceAtOnce(undoToken, workItemIds);
  const before = localStore.snapshot().workItems;
  const results = await sendSourceWritesNow(workItemIds);
  const first = before.find((item) => item._id === workItemIds[0]);
  const tracker = first ? trackerNameOf(first) : "its tracker";
  for (const [id, result] of results) {
    const item = before.find((candidate) => candidate._id === id);
    if (item && (result.kind === "sent" || result.kind === "sending")) {
      recordTrackerWrite(item, changesOf(item), client);
    }
  }
  const all = [...results.values()].filter((result) => result.kind !== "none");
  if (all.length === 0) return undefined;
  const failed = all.find(
    (result): result is Extract<SourceWriteResult, { kind: "failed" }> =>
      result.kind === "failed",
  );
  if (failed) {
    return {
      outcome: "failed",
      message: `Not written to ${tracker}: ${failed.message} ${failed.recovered}`,
    };
  }
  if (all.some((result) => result.kind === "held")) {
    return { outcome: "held", message: heldMessage(first) };
  }
  return { outcome: "written", message: `Written to ${tracker}.` };
}

/**
 * Posts an agent's comment on the item's tracker at once. A connection
 * whose edits are held keeps it for Sync review, as it keeps the user's.
 * Throws on any other failure, keeping nothing: the agent can post again.
 */
export async function postCommentAtOnce(
  item: LocalWorkItem,
  source: CommentSource,
  body: string,
  client: string,
): Promise<TrackerWrite> {
  try {
    const { comment } = await postItemComment(
      source.pluginId,
      source.connectionId,
      { sourceId: source.sourceId, body },
      // The API checks the agent's access again at the post.
      { agent: true },
    );
    announcePostedComment(source, comment);
    recordTrackerWrite(item, ["comment"], client);
    return { outcome: "written", message: `Posted to ${trackerNameOf(item)}.` };
  } catch (error) {
    if (
      holdRefusedComment(error, {
        kind: "comment",
        itemId: item._id,
        pluginId: source.pluginId,
        connectionId: source.connectionId,
        sourceId: source.sourceId,
        body,
        agentClient: client,
      })
    ) {
      return { outcome: "held", message: heldMessage(item) };
    }
    throw error;
  }
}
