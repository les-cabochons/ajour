import {
  MAX_SPEC_ITEMS_IN_PROMPT,
  type Handoff,
  type HandoffStartRoute,
} from "@ajour/shared/handoffs";
import type {
  ProcessHandoff,
  ProcessReading,
} from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";

/** A thread the spec page's Agents card lists, with its item. */
export interface SpecAgentThread {
  handoff: Handoff;
  item: LocalWorkItem;
}

/**
 * The spec page's Agents card (#1088): the threads that work or wait on
 * the user, unpaused, for the spec itself and every item of the spec at
 * any depth. Those waiting on the user come first, then the latest change.
 */
export function specAgentThreads(
  spec: LocalWorkItem,
  process: Pick<ProcessReading, "specOf">,
  handoffs: readonly Handoff[],
  workItems: readonly LocalWorkItem[],
): SpecAgentThread[] {
  const live = handoffs.filter(
    (handoff) =>
      !handoff.paused &&
      (handoff.state === "working" || handoff.state === "needs-you"),
  );
  if (live.length === 0) return [];
  const byId = new Map(workItems.map((item) => [item._id, item]));
  const threads: SpecAgentThread[] = [];
  for (const handoff of live) {
    const item = byId.get(handoff.workItemId);
    if (item && process.specOf(item)?.spec._id === spec._id)
      threads.push({ handoff, item });
  }
  const rank = (thread: SpecAgentThread) =>
    thread.handoff.state === "needs-you" ? 0 : 1;
  return threads.sort(
    (left, right) =>
      rank(left) - rank(right) ||
      right.handoff.changedAt - left.handoff.changedAt,
  );
}

/**
 * What a hand off takes from its item's process (#1088): the profile's
 * prompt for the item's level, and, for a spec, its open items, which
 * `{{spec.items}}` lists. Nothing outside every spec.
 */
export function handoffStartProcess(
  handoff: ProcessHandoff | undefined,
): Pick<HandoffStartRoute, "profilePrompt" | "spec"> {
  if (!handoff) return {};
  const profilePrompt = handoff.prompt ? { profilePrompt: handoff.prompt } : {};
  if (handoff.level !== "spec") return profilePrompt;
  const open = handoff.openItems ?? [];
  const more = open.length - MAX_SPEC_ITEMS_IN_PROMPT;
  return {
    ...profilePrompt,
    spec: {
      items: open.slice(0, MAX_SPEC_ITEMS_IN_PROMPT).map((item) => ({
        key: item.sourceExternalId ?? "",
        title: item.title,
        url: item.sourceUrl ?? "",
      })),
      ...(more > 0 ? { more } : {}),
    },
  };
}

/**
 * The quiet line a hand off of an item says while its spec's thread is
 * live (#1088): never a block, the two run side by side.
 */
export function specThreadLine(
  handoff: ProcessHandoff | undefined,
): string | undefined {
  const thread = handoff?.specThread;
  if (!thread) return undefined;
  return thread.mark === "working"
    ? `Its spec, ${thread.spec.title}, has a thread working too.`
    : `Its spec, ${thread.spec.title}, has a thread waiting on you.`;
}
