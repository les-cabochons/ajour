import {
  writeToolInputSchemas,
  type WriteToolResult,
} from "@ajour/shared/agent-tools";
import { sourceReferenceOf } from "@/domain/agents/agent-read-model";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import type { AgentProcess } from "@/domain/agents/agent-spec-reads";
import type { ReferenceRefresh } from "@/domain/agents/item-references";
import {
  isRefreshable,
  type ItemRefreshOutcome,
  type ItemRefreshTarget,
} from "@/domain/backlog/item-refresh";
import type { LocalWorkItem } from "@/domain/local-state";
import {
  findStoredItem,
  resolveAgentItemRefreshing,
} from "@/features/agents/agent-item-references";
import { readAgentProcess } from "@/features/agents/agent-process";
import type { AgentWriteOutcome } from "@/features/agents/agent-write-tools";
import { refreshItems, type ItemRefreshResult } from "@/lib/item-refresh";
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

/**
 * The most one-item refreshes a call runs at once, for references whose
 * guessed address the shared read missed: enough to finish well inside the
 * bridge's wait, few enough not to crowd the tracker.
 */
const FALLBACK_READS_AT_ONCE = 4;

/** Runs `run` on each of `values`, at most `limit` at a time. */
async function eachAtMost<Value>(
  limit: number,
  values: readonly Value[],
  run: (value: Value) => Promise<void>,
) {
  let next = 0;
  const worker = async () => {
    while (next < values.length) await run(values[next++]!);
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, values.length) }, worker),
  );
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
 * a call costs one sync per connection however many it names, and one
 * more per reference whose guessed address that sync missed.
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

  const isSpecIn =
    ({ reading }: AgentProcess) =>
    (item: LocalWorkItem) =>
      reading.specOf(item)?.spec._id === item._id;
  const isSpec = isSpecIn((await readAgentProcess("withSettings")).process);
  const targetsOf = (
    items: readonly LocalWorkItem[],
    spec: (item: LocalWorkItem) => boolean,
  ) => {
    const targets = new Map<string, ItemRefreshTarget>();
    for (const item of items)
      if (!targets.has(item._id))
        targets.set(item._id, { item, tree: spec(item) });
    return [...targets.values()];
  };
  const lookups = asked.flatMap((entry) =>
    "lookup" in entry ? [entry.lookup] : [],
  );
  const firstTargets = targetsOf(
    asked.flatMap((entry) => ("item" in entry ? [entry.item] : [])),
    isSpec,
  );
  const { outcomes, readOf } = await refreshItems(firstTargets, {
    byAgent: true,
    lookups,
  });

  // The references the read brought in, now items, or why not. A guessed
  // address the read didn't return takes a one-item refresh, which also
  // matches the reference; one the read returned, such as done, or asked
  // for exactly, isn't read again.
  const resolved: Asked[] = asked.map((entry) => {
    if (!("lookup" in entry)) return entry;
    const { lookup } = entry;
    const found = findStoredItem(referenceOf(entry.asked));
    if (found.kind === "found") return { asked: entry.asked, item: found.item };
    const read = readOf(lookup);
    if (read.kind === "failed")
      return {
        asked: entry.asked,
        refusal: `Ajour found no backlog item ${entry.asked}, and refreshing it from ${lookup.label} failed: ${read.error}`,
      };
    return lookup.guessed && read.kind === "notReturned"
      ? entry
      : {
          asked: entry.asked,
          refusal: `Ajour refreshed ${entry.asked} from ${lookup.label} and still found no open item: it may be closed, or out of that connection's reach.`,
        };
  });
  await eachAtMost(
    FALLBACK_READS_AT_ONCE,
    resolved.flatMap((entry, index) => ("lookup" in entry ? [index] : [])),
    async (index) => {
      const { asked: reference } = resolved[index]!;
      try {
        const { item } = await resolveAgentItemRefreshing(
          referenceOf(reference),
        );
        resolved[index] = { asked: reference, item };
      } catch (error) {
        if (!(error instanceof AgentToolRefusal)) throw error;
        resolved[index] = { asked: reference, refusal: error.message };
      }
    },
  );

  // A spec it brought in, or an item the read made one, such as with a
  // label added in the tracker, brings the tree Ajour already has of it,
  // which the first read left out: rare, so a second read.
  const isSpecNow = isSpecIn((await readAgentProcess("withSettings")).process);
  const readWithTree = new Set(
    firstTargets.flatMap(({ item, tree }) => (tree ? [item._id] : [])),
  );
  const current = () =>
    new Map(localStore.snapshot().workItems.map((item) => [item._id, item]));
  const afterFirst = current();
  const newSpecs = targetsOf(
    resolved.flatMap((entry) => {
      if (!("item" in entry) || readWithTree.has(entry.item._id)) return [];
      const item = afterFirst.get(entry.item._id) ?? entry.item;
      return isSpecNow(item) ? [item] : [];
    }),
    () => true,
  );
  const second: ItemRefreshResult | undefined =
    newSpecs.length > 0
      ? await refreshItems(newSpecs, { byAgent: true })
      : undefined;
  for (const { item } of newSpecs) readWithTree.add(item._id);
  // A named item the first read missed, which the second returned with its
  // spec's tree, refreshed after all.
  const outcomeOf = (item: LocalWorkItem): ItemRefreshOutcome | undefined => {
    const own = second?.outcomes.get(item._id);
    if (own) return own;
    const first = outcomes.get(item._id);
    const missed = first?.kind === "notReturned" || first?.kind === "failed";
    return missed &&
      isRefreshable(item) &&
      second?.readOf({
        pluginId: item.source,
        connectionId: item.sourceConnectionId,
        sourceId: item.sourceId,
      }).kind === "returned"
      ? { kind: "refreshed" }
      : first;
  };

  // Titles as the refresh left them, and the scope it read.
  const latest = current();
  const items: RefreshedItem[] = resolved.map((entry) => {
    if (!("item" in entry))
      return {
        item: entry.asked,
        outcome: "failed",
        message: "refusal" in entry ? entry.refusal : "",
      };
    const item = latest.get(entry.item._id) ?? entry.item;
    return {
      item: entry.asked,
      workItemId: item._id,
      title: item.title,
      ...sourceReferenceOf(item),
      scope: readWithTree.has(item._id) ? "spec" : "item",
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
