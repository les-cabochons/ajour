import {
  agentAccessAllows,
  connectionAgentAccess,
  type BacklogSettleWriteResult,
} from "@ajour/shared";
import type { TrackerWrite } from "@ajour/shared/agent-tools";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import {
  hasSourceWriteInUndoWindow,
  writesBlockers,
} from "@/domain/backlog/backlog-item-lifecycle";
import type { CommentSource } from "@/domain/backlog/comments";
import type { LocalWorkItem } from "@/domain/local-state";
import { announcePostedComment } from "@/features/backlog/comment-threads";
import {
  sendSourceWritesNow,
  type SourceWriteResult,
} from "@/features/backlog/backlog-source-writes";
import {
  appApiErrorStatus,
  fetchPluginsOverview,
  getCachedPluginsOverview,
  postItemComment,
} from "@/lib/app-api";
import { holdCommentEdit, holdRefusedComment } from "@/lib/held-edits";
import { localStore } from "@/lib/local-store";
import {
  recordMcpWrite,
  type McpWrite,
  type McpWriteChange,
} from "@/lib/mcp-writes";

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

/**
 * Says that the write is held for Sync review, so the tracker is unchanged:
 * for the items `titled`, when only some of a write's items are held. A
 * write that joined an earlier held change (`behindHeld`) waits with it
 * for the user's approval, whether or not editing is still off.
 */
export function heldMessage(
  item: TrackerItem | undefined,
  {
    withComment = false,
    titled,
    behindHeld = false,
  }: { withComment?: boolean; titled?: string; behindHeld?: boolean } = {},
) {
  const connection = item?.sourceConnectionLabel
    ? `the "${item.sourceConnectionLabel}" connection`
    : "its connection";
  const why = behindHeld
    ? "an earlier change to the item waits there for the user's approval"
    : `editing work items is off on ${connection}`;
  return `Held for Sync review${withComment ? ", with the comment" : ""}: ${why}, so ${item ? trackerNameOf(item) : "its tracker"} is unchanged${titled ? ` for ${titled}` : ""}.`;
}

/** The items' titles in quotes, for a sentence: "A", "B". */
const titlesOf = (items: readonly Pick<LocalWorkItem, "title">[]) =>
  items.map((item) => `"${item.title}"`).join(", ");

/** The items grouped by `keyOf`, in their order. */
function groupBy<Item>(items: readonly Item[], keyOf: (item: Item) => string) {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const key = keyOf(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.values()];
}

/**
 * Reads Agent access from the local API now, never a cached overview (ADR
 * 0004), and gives the check an agent's tracker write makes on each item it
 * writes: "Read and write" on the item's connection (spec #1067). The check
 * runs before anything changes, so a refusal changes nothing. On a
 * connection that allows it, Edit work items then decides whether the write
 * goes now or waits in Sync review.
 */
export async function readAgentTrackerWriteAccess(): Promise<
  (item: TrackerItem) => void
> {
  let overview: Awaited<ReturnType<typeof fetchPluginsOverview>>;
  try {
    overview = await fetchPluginsOverview();
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    return () => {
      throw new AgentToolRefusal(
        `Ajour couldn't read its plugin settings: ${message}`,
      );
    };
  }
  return (item) => {
    const connection = overview.connectionGroups
      .find((group) => group.plugin.id === item.source)
      ?.connections.find(
        (candidate) => candidate.id === item.sourceConnectionId,
      );
    if (
      connection &&
      agentAccessAllows(connectionAgentAccess(connection), "readWrite")
    ) {
      return;
    }
    const name = connection?.label ?? item.sourceConnectionLabel ?? "item's";
    throw new AgentToolRefusal(
      `The user hasn't allowed agents to write to ${trackerNameOf(item)} on the "${name}" connection. They can set "Agent access" to "Read and write" on it in Ajour's Settings, under Plugins.`,
    );
  };
}

/** Refuses an agent's tracker write on `item` without "Read and write". */
export async function requireAgentTrackerWriteAccess(item: TrackerItem) {
  (await readAgentTrackerWriteAccess())(item);
}

/**
 * Refuses an agent's tracker write while one of the items, or a subitem it
 * would carry, holds a write still in its Undo window: going at once would
 * send the user's change before their Undo window closes (ADR 0001). The
 * first item names the tracker.
 */
export function refuseWhileUserWriteWaits(
  workItemId: string,
  ...carriedIds: readonly string[]
) {
  const state = localStore.snapshot();
  const now = Date.now();
  if (
    ![workItemId, ...carriedIds].some((id) =>
      hasSourceWriteInUndoWindow(state, id, now),
    )
  ) {
    return;
  }
  const item = state.workItems.find(
    (candidate) => candidate._id === workItemId,
  );
  throw new AgentToolRefusal(
    `The user's last change to this item is still in its Undo window, so Ajour can't write to ${item ? trackerNameOf(item) : "its tracker"} yet. Try again in a few seconds.`,
  );
}

/** What a pending write changes in the tracker, for the record. */
function changesOf(item: LocalWorkItem): McpWriteChange[] {
  const write = item.pendingSourceWrite;
  if (!write) return [];
  return [
    ...(write.state !== undefined ? (["state"] as const) : []),
    ...(write.priority !== undefined ? (["priority"] as const) : []),
    ...(write.assignee !== undefined ? (["assignee"] as const) : []),
    ...(write.title !== undefined ? (["title"] as const) : []),
    ...(write.addLabels?.length || write.removeLabels?.length
      ? (["labels"] as const)
      : []),
    ...(writesBlockers(write) ? (["blockers"] as const) : []),
  ];
}

/**
 * What a pending write set the fields Activity shows to, as the tracker
 * names them: the state by the tracker's answer when it gave one, and the
 * assignee by display name. Activity matches a change by these, at the
 * revision the tracker answered for the write.
 */
function valuesOf(
  item: LocalWorkItem,
  written: BacklogSettleWriteResult | undefined,
): McpWrite["values"] {
  const write = item.pendingSourceWrite;
  if (!write) return undefined;
  const { previous } = write;
  const state = written?.state || write.state;
  return {
    ...(write.state !== undefined && state
      ? {
          state: {
            to: state,
            ...(previous.sourceStatusLabel
              ? { from: previous.sourceStatusLabel }
              : {}),
          },
        }
      : {}),
    ...(write.assignee !== undefined
      ? {
          assignee: {
            to: write.assignee?.displayName ?? null,
            ...(previous.assignee !== undefined
              ? { from: previous.assignee?.displayName ?? null }
              : {}),
          },
        }
      : {}),
  };
}

/** Keeps a write the tracker took in the record of MCP writes. */
export function recordTrackerWrite(
  item: Pick<LocalWorkItem, "_id"> & TrackerItem,
  changes: McpWriteChange[],
  client: string,
  { values, revision }: Pick<McpWrite, "values" | "revision"> = {},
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
    ...(values && Object.keys(values).length > 0 ? { values } : {}),
    ...(revision ? { revision } : {}),
    client,
    at: Date.now(),
  });
}

const ANOTHER_CHANGE_CAME_FIRST =
  "another change to the item came first. Read the item again with get_work_item.";

/**
 * Sends the source writes an agent's action left on `workItemIds` now, and
 * drops the action's undo, so neither its token, a toast nor Cmd+Z takes it
 * back. Says where they went: written when the tracker took every one, held
 * or failed when it took none, and partial when it took some, naming the
 * items written, held and not written. Nothing when no write was left.
 */
export async function writeToTrackerAtOnce(
  undoToken: string | null,
  workItemIds: readonly string[],
  client: string,
): Promise<TrackerWrite | undefined> {
  localStore.writeSourceAtOnce(undoToken, workItemIds);
  const before = localStore.snapshot().workItems;
  // A write that joined a change already held stays held with it.
  const behindHeld = new Set(
    before
      .filter((item) => item.pendingSourceWrite?.heldAt !== undefined)
      .map((item) => item._id),
  );
  const results = await sendSourceWritesNow(workItemIds);
  const first = before.find((item) => item._id === workItemIds[0]);
  const tracker = first ? trackerNameOf(first) : "its tracker";
  const all = [...results].flatMap(([id, result]) => {
    const item = before.find((candidate) => candidate._id === id);
    return item && result.kind !== "none" ? [{ item, result }] : [];
  });
  for (const { item, result } of all) {
    if (result.kind === "sent") {
      // An answer without a revision doesn't say the tracker changed
      // anything: GitHub answers Closed for an issue already closed, maybe
      // by the user while Ajour still showed it Open. Its values would give
      // the agent the user's change, so the write keeps none and marks none.
      const revision = result.written?.revision;
      recordTrackerWrite(item, changesOf(item), client, {
        values: revision ? valuesOf(item, result.written) : undefined,
        revision,
      });
    }
  }
  if (all.length === 0) return undefined;
  const written = all.filter(({ result }) => result.kind === "sent");
  const held = all.filter(({ result }) => result.kind === "held");
  const failed = all.flatMap(({ item, result }) =>
    result.kind === "failed" ? [{ item, result }] : [],
  );
  const waiting = all.filter(
    ({ result }) => result.kind === "deferred" || result.kind === "superseded",
  );
  const listed = (entries: readonly { item: LocalWorkItem }[]) =>
    entries.map(({ item }) => ({
      workItemId: item._id,
      tracker: trackerNameOf(item),
    }));
  const lists =
    all.length > 1
      ? {
          ...(written.length > 0 ? { written: listed(written) } : {}),
          ...(held.length > 0 ? { held: listed(held) } : {}),
          ...(failed.length + waiting.length > 0
            ? { notWritten: listed([...failed, ...waiting]) }
            : {}),
        }
      : {};
  if (written.length === all.length) {
    return { outcome: "written", message: `Written to ${tracker}.`, ...lists };
  }
  if (written.length === 0 && held.length === all.length) {
    return {
      outcome: "held",
      message: heldMessage(first, {
        behindHeld: held.every(({ item }) => behindHeld.has(item._id)),
      }),
      ...lists,
    };
  }
  if (written.length === 0 && failed.length === all.length) {
    const { result } = failed[0]!;
    return {
      outcome: "failed",
      message: `Not written to ${tracker}: ${result.message} ${result.recovered}`,
      ...lists,
    };
  }
  if (written.length === 0 && waiting.length === all.length) {
    return {
      outcome: "failed",
      message: `Not written to ${tracker} yet: ${ANOTHER_CHANGE_CAME_FIRST}`,
      ...lists,
    };
  }
  // Some items went one way and some another: each part says which.
  const trackerOf = ({ item }: { item: LocalWorkItem }) => trackerNameOf(item);
  const items = (entries: readonly { item: LocalWorkItem }[]) =>
    titlesOf(entries.map(({ item }) => item));
  const message = [
    ...groupBy(written, trackerOf).map(
      (group) => `Written to ${trackerOf(group[0]!)}: ${items(group)}.`,
    ),
    ...groupBy(
      held,
      ({ item }) =>
        `${item.source} ${item.sourceConnectionId ?? ""} ${behindHeld.has(item._id)}`,
    ).map((group) =>
      heldMessage(group[0]!.item, {
        titled: items(group),
        behindHeld: behindHeld.has(group[0]!.item._id),
      }),
    ),
    ...failed.map(
      ({ item, result }) =>
        `Not written to ${trackerNameOf(item)} for "${item.title}": ${result.message} ${result.recovered}`,
    ),
    ...groupBy(waiting, trackerOf).map(
      (group) =>
        `Not written to ${trackerOf(group[0]!)} yet for ${items(group)}: ${ANOTHER_CHANGE_CAME_FIRST}`,
    ),
  ].join(" ");
  return {
    outcome:
      written.length > 0
        ? "partial"
        : failed.length > 0 || waiting.length > 0
          ? "failed"
          : "held",
    message,
    ...lists,
  };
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

/**
 * Whether a comment post that failed surely posted nothing: Ajour's API
 * refused it, with a status under 500, before the tracker saw it. A lost
 * answer or the tracker's own failure may follow a comment it posted, as a
 * create's does (#1091), so the agent checks before it posts again.
 */
function commentNotPosted(error: unknown) {
  const status = appApiErrorStatus(error);
  return status !== undefined && status < 500;
}

/**
 * A settle's comment, after its write (`settleWrite`, none for a settle that
 * stays in Ajour), and where both went. A held write holds the comment with
 * it, and a failed one posts nothing, since the settle didn't stand. A
 * snooze's comment comes here too, with no write: a snooze stays in Ajour.
 */
export async function postSettleCommentAtOnce(
  item: LocalWorkItem,
  source: CommentSource,
  body: string,
  client: string,
  settleWrite: TrackerWrite | undefined,
): Promise<TrackerWrite> {
  const tracker = trackerNameOf(item);
  if (settleWrite?.outcome === "failed") {
    return {
      outcome: "failed",
      message: `${settleWrite.message} The comment wasn't posted.`,
    };
  }
  if (settleWrite?.outcome === "held") {
    holdCommentEdit({
      kind: "comment",
      itemId: item._id,
      pluginId: source.pluginId,
      connectionId: source.connectionId,
      sourceId: source.sourceId,
      body,
      agentClient: client,
    });
    return {
      outcome: "held",
      message: heldMessage(item, { withComment: true }),
    };
  }
  let posted: TrackerWrite;
  try {
    posted = await postCommentAtOnce(item, source, body, client);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Unknown error";
    if (commentNotPosted(error)) {
      return {
        outcome: "failed",
        message: `${settleWrite ? `Written to ${tracker}, but the comment wasn't posted` : `The comment wasn't posted to ${tracker}`}: ${reason}`,
      };
    }
    const check = /before you post it again/i.test(reason)
      ? ""
      : ` Check the item in ${tracker} before you post it again.`;
    return {
      outcome: "failed",
      message: `${settleWrite ? `Written to ${tracker}, but Ajour couldn't confirm the comment, so it may have been posted` : `Ajour couldn't confirm the comment, so ${tracker} may have posted it`}: ${reason.replace(/[.\s]*$/, ".")}${check}`,
    };
  }
  if (!settleWrite) return posted;
  return posted.outcome === "written"
    ? {
        outcome: "written",
        message: `Written to ${tracker}, with the comment.`,
      }
    : {
        outcome: "held",
        message: `Written to ${tracker}. The comment: ${posted.message}`,
      };
}
