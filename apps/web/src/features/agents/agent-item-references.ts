import {
  appControlToolInputSchemas,
  readToolInputSchemas,
  workItemReferenceShape,
  writeToolInputSchemas,
} from "@ajour/shared/agent-tools";
import { pluginHasBacklog } from "@ajour/shared";
import { z } from "zod";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import {
  resolveItemReference,
  type ItemReferenceInput,
  type KnownConnection,
} from "@/domain/agents/item-references";
import type { LocalWorkItem } from "@/domain/local-state";
import { getCachedPluginsOverview, syncBacklogConnection } from "@/lib/app-api";
import { localStore } from "@/lib/local-store";

/**
 * The tools whose input names one backlog item with `item`, app control
 * tools such as resolve_description_conflict (#1171) included.
 */
export const ITEM_REFERENCE_TOOLS: ReadonlySet<string> = new Set(
  Object.entries({
    ...readToolInputSchemas,
    ...writeToolInputSchemas,
    ...appControlToolInputSchemas,
  })
    .filter(([, schema]) => Object.hasOwn(schema.shape, "item"))
    .map(([tool]) => tool),
);

const referenceInputSchema = z.object(workItemReferenceShape).passthrough();

const errorText = (error: unknown) =>
  error instanceof Error && error.message ? error.message : "Unknown error";

/** The backlog connections the window knows, so one with no synced item can be named. */
function knownConnections(): KnownConnection[] {
  return (getCachedPluginsOverview()?.connectionGroups ?? []).flatMap((group) =>
    (pluginHasBacklog(group.plugin) ? group.connections : []).map(
      (connection) => ({
        pluginId: group.plugin.id,
        connectionId: connection.id,
        label: connection.label,
      }),
    ),
  );
}

/**
 * What `input` names among the stored items, without refreshing: the item,
 * the one-item refresh that may find it, or why not.
 */
export function findStoredItem(input: ItemReferenceInput) {
  return resolveItemReference(
    localStore.snapshot().workItems,
    input,
    knownConnections(),
  );
}

/**
 * The backlog item `input` names. A reference no stored item matches
 * refreshes once, as a one-item sync of the connection it points to, and
 * refuses with the reason when the item still isn't there.
 */
export async function resolveAgentItem(
  input: ItemReferenceInput,
): Promise<LocalWorkItem> {
  return (await resolveAgentItemRefreshing(input)).item;
}

/**
 * As `resolveAgentItem`, and whether finding the item took its refresh, so
 * a caller that refreshes items anyway needn't refresh it twice.
 */
export async function resolveAgentItemRefreshing(
  input: ItemReferenceInput,
): Promise<{ item: LocalWorkItem; refreshed: boolean }> {
  const known = knownConnections();
  const stored = resolveItemReference(
    localStore.snapshot().workItems,
    input,
    known,
  );
  if (stored.kind === "found") return { item: stored.item, refreshed: false };
  if (stored.kind === "refused") throw new AgentToolRefusal(stored.reason);
  const { refresh } = stored;
  try {
    await syncBacklogConnection(
      refresh.pluginId,
      refresh.connectionId,
      {
        refresh: true,
        sourceId: refresh.sourceId,
        ...(refresh.externalId ? { externalId: refresh.externalId } : {}),
      },
      { byAgent: true },
    );
  } catch (error) {
    throw new AgentToolRefusal(
      `Ajour found no backlog item ${input.item}, and refreshing it from ${refresh.label} failed: ${errorText(error)}`,
    );
  }
  const refreshed = resolveItemReference(
    localStore.snapshot().workItems,
    input,
    known,
  );
  if (refreshed.kind === "found")
    return { item: refreshed.item, refreshed: true };
  throw new AgentToolRefusal(
    `Ajour refreshed ${input.item} from ${refresh.label} and still found no open item: it may be closed, or out of that connection's reach.`,
  );
}

/**
 * A work item tool's input with its `item` replaced by Ajour's id of the
 * item it names. An input the tool's schema will refuse is returned as it is.
 */
export async function withResolvedItem(rawInput: unknown): Promise<unknown> {
  const parsed = referenceInputSchema.safeParse(rawInput);
  if (!parsed.success) return rawInput;
  const item = await resolveAgentItem(parsed.data);
  return { ...(rawInput as object), item: item._id };
}

/**
 * A local `create_work_item`'s input with its `parentWorkItemId`, which may
 * be its tracker's reference, replaced by Ajour's id of the item it names.
 */
export async function withResolvedParent(rawInput: unknown): Promise<unknown> {
  const parent = (rawInput as { parentWorkItemId?: unknown } | null)
    ?.parentWorkItemId;
  if (typeof parent !== "string" || parent.trim() === "") return rawInput;
  const stored = localStore
    .snapshot()
    .workItems.some((item) => item._id === parent);
  if (stored) return rawInput;
  const item = await resolveAgentItem({ item: parent });
  return { ...(rawInput as object), parentWorkItemId: item._id };
}
