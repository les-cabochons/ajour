import {
  writeToolInputSchemas,
  type WriteToolResult,
} from "@ajour/shared/agent-tools";
import { sourceReferenceOf } from "@/domain/agents/agent-read-model";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import type { ItemRefreshTarget } from "@/domain/backlog/item-refresh";
import type { LocalWorkItem } from "@/domain/local-state";
import { resolveAgentItemRefreshing } from "@/features/agents/agent-item-references";
import { readAgentProcess } from "@/features/agents/agent-process";
import type { AgentWriteOutcome } from "@/features/agents/agent-write-tools";
import {
  refreshItems,
  type ItemRefreshOutcome,
} from "@/features/backlog/item-refresh";

type RefreshedItem = WriteToolResult<"refresh_work_items">["items"][number];

const labelOf = (item: LocalWorkItem) =>
  item.sourceConnectionLabel ?? item.sourceConnectionId ?? item.source;

/** What the agent reads of an item's outcome. */
function outcomeFields(
  item: LocalWorkItem,
  outcome: ItemRefreshOutcome | undefined,
): Pick<RefreshedItem, "outcome" | "message" | "treeItemCount"> {
  switch (outcome?.kind) {
    case undefined:
    case "refreshed":
      return {
        outcome: "refreshed",
        ...(outcome?.treeItemCount !== undefined
          ? { treeItemCount: outcome.treeItemCount }
          : {}),
      };
    case "local":
      return {
        outcome: "failed",
        message:
          "It is only in Ajour, so there is no tracker to refresh it from.",
      };
    case "notReturned":
      return {
        outcome: "failed",
        message: `${labelOf(item)} didn't return it: it may be deleted, or out of that connection's reach.`,
      };
    case "failed":
      return {
        outcome: "failed",
        message: `Refreshing it from ${labelOf(item)} failed: ${outcome.error}`,
      };
  }
}

/**
 * `refresh_work_items` (#1087): brings the named items up to date from
 * their trackers now, a spec with its whole tree, after an agent edited
 * the tracker directly. It changes nothing in a tracker and has no Undo.
 * Each item answers for itself: a reference that names no item, or an item
 * that couldn't refresh, says why, and the others still refresh. A
 * reference Ajour hadn't synced is refreshed once to find it, and not again.
 */
export async function runRefreshTool(
  rawInput: unknown,
): Promise<AgentWriteOutcome> {
  const input = writeToolInputSchemas.refresh_work_items.parse(rawInput);
  const resolved: (
    | { asked: string; item: LocalWorkItem; refreshed: boolean }
    | { asked: string; refusal: string }
  )[] = [];
  for (const asked of input.items) {
    try {
      const found = await resolveAgentItemRefreshing({
        item: asked,
        ...(input.connection ? { connection: input.connection } : {}),
      });
      resolved.push({ asked, ...found });
    } catch (error) {
      if (!(error instanceof AgentToolRefusal)) throw error;
      resolved.push({ asked, refusal: error.message });
    }
  }

  const { process } = await readAgentProcess("withSettings");
  const isSpec = (item: LocalWorkItem) =>
    process.reading.specOf(item)?.spec._id === item._id;
  const targets = new Map<string, ItemRefreshTarget>();
  for (const entry of resolved) {
    if (!("item" in entry) || targets.has(entry.item._id)) continue;
    const tree = isSpec(entry.item);
    // Finding it already read the item; a spec still brings its tree.
    if (entry.refreshed && !tree) continue;
    targets.set(entry.item._id, { item: entry.item, tree });
  }
  const outcomes = await refreshItems([...targets.values()], {
    byAgent: true,
  });

  const items: RefreshedItem[] = resolved.map((entry) =>
    "refusal" in entry
      ? { item: entry.asked, outcome: "failed", message: entry.refusal }
      : {
          item: entry.asked,
          workItemId: entry.item._id,
          title: entry.item.title,
          ...sourceReferenceOf(entry.item),
          scope: isSpec(entry.item) ? "spec" : "item",
          ...outcomeFields(entry.item, outcomes.get(entry.item._id)),
        },
  );
  const first = resolved.find((entry) => "item" in entry);
  const title =
    input.items.length === 1 && first && "item" in first
      ? first.item.title
      : `${input.items.length} items`;
  return {
    output: { items },
    undoToken: null,
    action: `Refreshed ${title}`,
    objectId: first && "item" in first ? first.item._id : input.items[0]!,
    objectTitle: title,
    undoSubject: "item",
  };
}
