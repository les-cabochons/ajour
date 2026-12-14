import type { NeedYouReason } from "@/domain/backlog/process-profiles";
import { formatWaitingAge } from "@/domain/time/duration";

/**
 * How Needs you reads (#1081): how long each item has waited, longest
 * first, and the line that says why. The process reading decides which
 * items need the user (`ProcessReading.needsYou`) and their reasons; these
 * only time and word them.
 */

/**
 * When each item started waiting, by work item id: the time Ajour first saw
 * it with the user, kept while it stays and dropped as it leaves, so an
 * item that comes back starts again. `previous` itself while nothing came
 * or went, so a store write that changes no With writes nothing.
 */
export function nextWaitingSince(
  previous: Readonly<Record<string, number>>,
  ids: readonly string[],
  now: number,
): Readonly<Record<string, number>> {
  const shown = new Set(ids);
  const kept = Object.keys(previous).filter((id) => shown.has(id));
  if (
    kept.length === ids.length &&
    kept.length === Object.keys(previous).length
  )
    return previous;
  const next: Record<string, number> = {};
  for (const id of ids) next[id] = previous[id] ?? now;
  return next;
}

/** Longest waiting first; unknown waits last; ties keep the list's order. */
export function orderByWait<T extends { _id: string }>(
  items: readonly T[],
  sinceOf: (id: string) => number | undefined,
): T[] {
  const last = Number.MAX_SAFE_INTEGER;
  return items
    .map((item, index) => ({ item, index, since: sinceOf(item._id) ?? last }))
    .sort((left, right) => left.since - right.since || left.index - right.index)
    .map(({ item }) => item);
}

/**
 * A pull request as its tracker writes it: "!211" in Azure DevOps and
 * GitLab, "#42" on GitHub. Undefined for a link of another kind.
 */
function pullRequestReference(url: string) {
  const azure = /\/pullrequest\/(\d+)(?:[/?#]|$)/i.exec(url)?.[1];
  if (azure) return `!${azure}`;
  const gitLab = /\/merge_requests\/(\d+)(?:[/?#]|$)/i.exec(url)?.[1];
  if (gitLab) return `!${gitLab}`;
  const gitHub = /\/pull\/(\d+)(?:[/?#]|$)/i.exec(url)?.[1];
  return gitHub ? `#${gitHub}` : undefined;
}

/**
 * The second line of a row with the user: the agent's reason as written,
 * or its thread's question (#1088), or "Review · PR !211" for an item in a review state, with the pull
 * request its handoff opened when it has a reference. Undefined while the reason
 * isn't known.
 */
export function needYouReasonLine(
  reason: NeedYouReason | undefined,
  pullRequestUrl?: string,
): string | undefined {
  if (!reason) return undefined;
  if (reason.kind !== "review") return reason.text;
  const reference =
    pullRequestUrl === undefined
      ? undefined
      : pullRequestReference(pullRequestUrl);
  return reference ? `Review · PR ${reference}` : "Review";
}

/** How long an item has waited, "2d", or nothing for a wait never seen. */
export function waitLabel(
  since: number | undefined,
  now: number,
): string | undefined {
  return since === undefined ? undefined : formatWaitingAge(since, now);
}

/**
 * A With: You row's second line: why the item waits on the user, then how
 * long, "A4 or Letter? · 2d". The wait shows alone while the reason loads,
 * so the row keeps its height when it comes.
 */
export function needYouRowLine(
  reason: string | undefined,
  since: number | undefined,
  now: number,
): string | undefined {
  const parts = [reason, waitLabel(since, now)].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}
