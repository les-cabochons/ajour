/**
 * How often a connection's backlog syncs (#1073, from #1059): about every
 * minute while the user watches the backlog, every 5 minutes while an agent
 * handoff is Working, and otherwise at the connection's own interval.
 *
 * The fast tiers run changed-since checks, which list only the items changed
 * since the last full sync. Full syncs stay at the interval, since only a
 * full sync sees items that left the source's query. A plugin that can't
 * list changes gets full syncs at the 5-minute tier instead, and has no
 * 1-minute tier. A rate-limit answer drops the connection back to its
 * interval, counted from the rate limit, until a full sync clears it.
 * After a sync that failed, such as a check the plugin couldn't complete,
 * the next one due is a full sync, and it waits from the failed attempt:
 * 1, 2, 4, then 8 minutes after syncs that fail in a row, never more than
 * the connection's interval. A success resets the wait. Nothing runs before
 * the time a rate limit's `Retry-After` named.
 */

/** About a minute: the scheduler polls every 30 seconds. */
export const WATCHING_CHECK_MS = 60_000;
export const AGENT_WORKING_CHECK_MS = 5 * 60_000;
/** The wait after one failed sync; it doubles with each failure in a row. */
export const FIRST_RETRY_MS = 60_000;

/**
 * How long a connection waits after its last failed sync: 1 minute after
 * one failure, doubling with each failure in a row, capped at its interval.
 */
export function backlogRetryDelayMs(
  failureCount: number | undefined,
  intervalMs: number,
) {
  const failures = Math.max(1, failureCount ?? 1);
  return Math.min(FIRST_RETRY_MS * 2 ** (failures - 1), intervalMs);
}

/** The sync a connection is due: a full sync, a changed-since check, or none. */
export type BacklogSyncPlan = "full" | "changedSince" | undefined;

export interface BacklogSyncTiersInput {
  now: number;
  /** The connection's own interval. */
  intervalMs: number;
  /** The last full sync that succeeded. */
  lastFullSyncAt: number | undefined;
  /** The last full sync or check that succeeded. */
  lastSyncAt: number | undefined;
  /** The last rate-limit answer since the last full sync, if any. */
  rateLimitedAt: number | undefined;
  /**
   * When a rate limit's `Retry-After` (or GitHub's reset time) says the
   * service takes requests again, if one said so.
   */
  retryAfterAt: number | undefined;
  /** The last backlog sync or check that failed, if any. */
  lastErrorAt: number | undefined;
  /** The backlog syncs and checks that failed in a row since one succeeded. */
  failureCount: number | undefined;
  /**
   * The plugin declares `connector.changedSince`, and the last full sync
   * learned the tracker's time, from which a check asks.
   */
  changedSince: boolean;
  /** The user has the backlog, a spec page or a Needs you row on screen. */
  watching: boolean;
  /** An agent handoff is Working. */
  agentWorking: boolean;
}

export function planBacklogSync(input: BacklogSyncTiersInput): BacklogSyncPlan {
  const { now, intervalMs, lastFullSyncAt, rateLimitedAt, lastErrorAt } = input;
  if (input.retryAfterAt !== undefined && now < input.retryAfterAt)
    return undefined;
  const lastSuccessAt = Math.max(input.lastSyncAt ?? 0, lastFullSyncAt ?? 0);
  const failing = lastErrorAt !== undefined && lastErrorAt > lastSuccessAt;
  // A failed attempt doesn't move the last success, so without the wait
  // every poll would start another sync.
  if (
    failing &&
    now - lastErrorAt < backlogRetryDelayMs(input.failureCount, intervalMs)
  )
    return undefined;
  if (rateLimitedAt !== undefined)
    return now - Math.max(rateLimitedAt, lastFullSyncAt ?? 0) >= intervalMs
      ? "full"
      : undefined;
  if (lastFullSyncAt === undefined || now - lastFullSyncAt >= intervalMs)
    return "full";
  const cadence = input.changedSince
    ? input.watching
      ? WATCHING_CHECK_MS
      : input.agentWorking
        ? AGENT_WORKING_CHECK_MS
        : undefined
    : input.agentWorking
      ? AGENT_WORKING_CHECK_MS
      : undefined;
  if (cadence === undefined) return undefined;
  if (now - lastSuccessAt < cadence) return undefined;
  return input.changedSince && !failing ? "changedSince" : "full";
}
