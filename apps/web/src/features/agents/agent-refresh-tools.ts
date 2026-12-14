import {
  writeToolInputSchemas,
  type WriteToolResult,
} from "@ajour/shared/agent-tools";
import { sourceReferenceOf } from "@/domain/agents/agent-read-model";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import type { ReferenceRefresh } from "@/domain/agents/item-references";
import type {
  ItemRefreshOutcome,
  ItemRefreshTarget,
} from "@/domain/backlog/item-refresh";
import type { LocalWorkItem } from "@/domain/local-state";
import {
  findStoredItem,
  resolveAgentItemRefreshing,
} from "@/features/agents/agent-item-references";
import { readAgentProcess } from "@/features/agents/agent-process";
import type { AgentWriteOutcome } from "@/features/agents/agent-write-tools";
import { refreshItems } from "@/lib/item-refresh";
import { localStore } from "@/lib/local-store";

type RefreshedItem = WriteToolResult<"refresh_work_items">["items"][number];

const labelOf = (item: LocalWorkItem) =>
  item.sourceConnectionLabel ?? item.sourceConnectionId ?? item.source;

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/** What the agent reads of an item's outcome. */
function outcomeFields(
  item: LocalWorkItem,
  outcome: ItemRefreshOutcome | undefined,
): Pick<
  RefreshedItem,
  "outcome" | "message" | "treeItemCount" | "notRefreshedCount"
> {
  switch (outcome?.kind) {
    case undefined:
    case "refreshed":
      return {
        outcome: "refreshed",
        ...(outcome?.treeItemCount !== undefined
          ? { treeItemCount: outcome.treeItemCount }
          : {}),
      };
    case "partial": {
      const missing = outcome.failedCount + outcome.notReturnedCount;
      const reasons = [
        ...(outcome.failedCount > 0
          ? [
              `${outcome.failedCount} because refreshing them failed: ${outcome.error ?? "Unknown error"}`,
            ]
          : []),
        ...(outcome.notReturnedCount > 0
          ? [
              `${outcome.notReturnedCount} because ${labelOf(item)} didn't return them: they may be deleted, or out of that connection's reach`,
            ]
          : []),
      ];
      return {
        outcome: "partial",
        treeItemCount: outcome.treeItemCount,
        notRefreshedCount: missing,
        message: `The spec refreshed, but ${missing} of the ${plural(outcome.treeItemCount, "open item", "open items")} of its tree didn't: ${reasons.join("; ")}.`,
      };
    }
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

type Asked =
  | { asked: string; item: LocalWorkItem }
  | { asked: string; lookup: ReferenceRefresh }
  | { asked: string; refusal: string };

/**
 * `refresh_work_items` (#1087): brings the named items up to date from
 * their trackers now, a spec with its whole tree, after an agent edited
 * the tracker directly. It changes nothing in a tracker and has no Undo.
 * Each item answers for itself: a reference that names no item, or an item
 * that couldn't refresh, says why, and the others still refresh. A
 * reference Ajour hadn't synced is read in its connection's same sync, so
 * a call costs one sync per connection however many it names.
 */
export async function runRefreshTool(
  rawInput: unknown,
): Promise<AgentWriteOutcome> {
  const input = writeToolInputSchemas.refresh_work_items.parse(rawInput);
  const referenceOf = (asked: string) => ({
    item: asked,
    ...(input.connection ? { connection: input.connection } : {}),
  });
  const asked: Asked[] = input.items.map((entry) => {
    const stored = findStoredItem(referenceOf(entry));
    return stored.kind === "found"
      ? { asked: entry, item: stored.item }
      : stored.kind === "refresh"
        ? { asked: entry, lookup: stored.refresh }
        : { asked: entry, refusal: stored.reason };
  });

  const { process } = await readAgentProcess("withSettings");
  const isSpec = (item: LocalWorkItem) =>
    process.reading.specOf(item)?.spec._id === item._id;
  const targetsOf = (items: readonly LocalWorkItem[]) => {
    const targets = new Map<string, ItemRefreshTarget>();
    for (const item of items)
      if (!targets.has(item._id))
        targets.set(item._id, { item, tree: isSpec(item) });
    return [...targets.values()];
  };
  const lookups = asked.flatMap((entry) =>
    "lookup" in entry ? [entry.lookup] : [],
  );
  const { outcomes, readOf } = await refreshItems(
    targetsOf(asked.flatMap((entry) => ("item" in entry ? [entry.item] : []))),
    { byAgent: true, lookups },
  );

  // The references the read brought in, now items, or why not.
  const brought: LocalWorkItem[] = [];
  const resolved: Asked[] = [];
  for (const entry of asked) {
    if (!("lookup" in entry)) {
      resolved.push(entry);
      continue;
    }
    const { lookup } = entry;
    const read = readOf(lookup);
    const found = findStoredItem(referenceOf(entry.asked));
    if (found.kind === "found") {
      brought.push(found.item);
      resolved.push({ asked: entry.asked, item: found.item });
    } else if (read.kind === "failed")
      resolved.push({
        asked: entry.asked,
        refusal: `Ajour found no backlog item ${entry.asked}, and refreshing it from ${lookup.label} failed: ${read.error}`,
      });
    else if (
      lookup.externalId === undefined ||
      lookup.externalId !== lookup.sourceId
    )
      resolved.push({
        asked: entry.asked,
        refusal: `Ajour refreshed ${entry.asked} from ${lookup.label} and still found no open item: it may be closed, or out of that connection's reach.`,
      });
    else {
      // Its source id was a guess at the tracker's reference: a one-item
      // refresh also matches the reference, as any tool's does.
      try {
        const { item } = await resolveAgentItemRefreshing(
          referenceOf(entry.asked),
        );
        brought.push(item);
        resolved.push({ asked: entry.asked, item });
      } catch (error) {
        if (!(error instanceof AgentToolRefusal)) throw error;
        resolved.push({ asked: entry.asked, refusal: error.message });
      }
    }
  }
  // A spec it brought in brings the tree Ajour already has of it, which
  // wasn't in the first read: rare, so a second read.
  const broughtSpecs = targetsOf(brought).filter(({ tree }) => tree);
  const specOutcomes =
    broughtSpecs.length > 0
      ? (await refreshItems(broughtSpecs, { byAgent: true })).outcomes
      : new Map<string, ItemRefreshOutcome>();
  const broughtIds = new Set(brought.map((item) => item._id));
  const outcomeOf = (item: LocalWorkItem): ItemRefreshOutcome | undefined =>
    specOutcomes.get(item._id) ??
    outcomes.get(item._id) ??
    (broughtIds.has(item._id) ? { kind: "refreshed" } : undefined);

  // Titles as the refresh left them.
  const current = new Map(
    localStore.snapshot().workItems.map((item) => [item._id, item]),
  );
  const items: RefreshedItem[] = resolved.map((entry) => {
    if (!("item" in entry))
      return {
        item: entry.asked,
        outcome: "failed",
        message: "refusal" in entry ? entry.refusal : "",
      };
    const item = current.get(entry.item._id) ?? entry.item;
    return {
      item: entry.asked,
      workItemId: item._id,
      title: item.title,
      ...sourceReferenceOf(item),
      scope: isSpec(item) ? "spec" : "item",
      ...outcomeFields(item, outcomeOf(item)),
    };
  });
  const refreshedCount = items.filter(
    (entry) => entry.outcome === "refreshed",
  ).length;
  const first = items.find((entry) => entry.workItemId !== undefined);
  const subject =
    items.length === 1 && first?.title
      ? first.title
      : plural(items.length, "item", "items");
  return {
    output: { items },
    undoToken: null,
    action:
      refreshedCount === items.length
        ? `Refreshed ${subject}`
        : refreshedCount === 0
          ? `Couldn't refresh ${subject}`
          : `Refreshed ${refreshedCount} of ${subject}`,
    objectId: first?.workItemId ?? input.items[0]!,
    objectTitle: subject,
    undoSubject: "item",
  };
}
