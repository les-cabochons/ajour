import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import type { LocalWorkItem } from "@/domain/local-state";
import {
  findStoredItem,
  resolveAgentItem,
} from "@/features/agents/agent-item-references";

/**
 * The items an agent names as blockers (#1093), for `set_blockers` and
 * `create_work_item`'s `blocked_by`. A blocker is named as any work item
 * tool's `item` is, and must be in the same connection as the item it
 * blocks: blocking links never cross connections (spec #1067).
 */

/** The connection the blocked item is on, as the refusals name it. */
export interface BlockerPlace {
  pluginId: string;
  connectionId: string;
  connectionLabel: string;
  tracker: string;
}

/** A blocker, by its source id in the connection and as the agent reads it. */
export interface ResolvedBlocker {
  sourceId: string;
  name: string;
}

/**
 * The backlog item a reference names, looked for on the blocked item's
 * connection first, so a number alone, such as `AB#12` or `#12`, means an
 * item there. Any connection's stored item comes next, so the refusal can
 * name where it is. A reference no stored item matches refreshes once
 * (spec #1067), on the blocked item's connection when it can name an item
 * there.
 */
async function findNamed(place: BlockerPlace, reference: string) {
  const here = { item: reference, connection: place.connectionId };
  const onConnection = findStoredItem(here);
  if (onConnection.kind === "found") return onConnection.item;
  const anywhere = findStoredItem({ item: reference });
  if (anywhere.kind === "found") return anywhere.item;
  return resolveAgentItem(
    onConnection.kind === "refresh" ? here : { item: reference },
  );
}

/**
 * The blockers `references` name, each once, in order. `known` lists the
 * blocked item's links by source id: one named exactly by its source id
 * needs no backlog item, so an unlink reaches a blocker Ajour doesn't hold.
 * Refuses an item only in Ajour, one on another connection, and the
 * blocked item itself (`self`).
 */
export async function resolveBlockers(
  place: BlockerPlace,
  references: readonly string[],
  { known = [], self }: { known?: readonly string[]; self?: string } = {},
): Promise<ResolvedBlocker[]> {
  const resolved: ResolvedBlocker[] = [];
  for (const reference of references) {
    const text = reference.trim();
    const blocker = known.includes(text)
      ? { sourceId: text, name: text }
      : nameOf(place, await findNamed(place, text));
    if (blocker.sourceId === self) {
      throw new AgentToolRefusal("An item can't block itself.");
    }
    if (!resolved.some((entry) => entry.sourceId === blocker.sourceId)) {
      resolved.push(blocker);
    }
  }
  return resolved;
}

function nameOf(place: BlockerPlace, item: LocalWorkItem): ResolvedBlocker {
  if (item.source === "manual" || !item.sourceId) {
    throw new AgentToolRefusal(
      `"${item.title}" is only in Ajour, so it can't block an item in ${place.tracker}.`,
    );
  }
  if (
    item.source !== place.pluginId ||
    item.sourceConnectionId !== place.connectionId
  ) {
    throw new AgentToolRefusal(
      `Blocking links stay within one connection: "${item.title}" is on "${item.sourceConnectionLabel ?? item.sourceConnectionId}", and the item is on "${place.connectionLabel}".`,
    );
  }
  return { sourceId: item.sourceId, name: item.title };
}

/** Refuses a blocker both added and removed, naming each. */
export function refuseBothWays(
  add: readonly ResolvedBlocker[],
  remove: readonly ResolvedBlocker[],
) {
  const both = add.filter((blocker) =>
    remove.some((entry) => entry.sourceId === blocker.sourceId),
  );
  if (both.length > 0) {
    throw new AgentToolRefusal(
      `A blocker can't be both added and removed: ${both.map((blocker) => `"${blocker.name}"`).join(", ")}.`,
    );
  }
}
