import { workItemReferenceShape } from "@ajour/shared/agent-tools";
import { z } from "zod";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import {
  resolveItemReference,
  type ItemReferenceInput,
} from "@/domain/agents/item-references";
import type { LocalWorkItem } from "@/domain/local-state";
import { syncBacklogConnection } from "@/lib/app-api";
import { localStore } from "@/lib/local-store";

/** The tools whose `item` names one backlog item. */
export const ITEM_REFERENCE_TOOLS: ReadonlySet<string> = new Set([
  "get_work_item",
  "list_work_item_comments",
  "edit_work_item",
  "move_work_item",
  "settle_work_item",
  "post_work_item_comment",
  "unsettle_work_item",
  "snooze_work_item",
  "unsnooze_work_item",
  "archive_work_item",
  "restore_work_item",
]);

const referenceInputSchema = z.object(workItemReferenceShape).passthrough();

const errorText = (error: unknown) =>
  error instanceof Error && error.message ? error.message : "Unknown error";

/**
 * The backlog item `input` names. A reference no stored item matches
 * refreshes once, as a one-item sync of the connection it points to, and
 * refuses with the reason when the item still isn't there.
 */
export async function resolveAgentItem(
  input: ItemReferenceInput,
): Promise<LocalWorkItem> {
  const first = resolveItemReference(localStore.snapshot().workItems, input);
  if (first.kind === "found") return first.item;
  if (first.kind === "refused") throw new AgentToolRefusal(first.reason);
  const { refresh } = first;
  try {
    await syncBacklogConnection(refresh.pluginId, refresh.connectionId, {
      refresh: true,
      sourceId: refresh.sourceId,
      ...(refresh.externalId ? { externalId: refresh.externalId } : {}),
    });
  } catch (error) {
    throw new AgentToolRefusal(
      `Ajour found no backlog item ${input.item}, and refreshing it from ${refresh.label} failed: ${errorText(error)}`,
    );
  }
  const second = resolveItemReference(localStore.snapshot().workItems, input);
  if (second.kind === "found") return second.item;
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
