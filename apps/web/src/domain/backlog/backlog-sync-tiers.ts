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
 * the next one due is a full sync.
 */

/** About a minute: the scheduler polls every 30 seconds. */
export const WATCHING_CHECK_MS = 60_000;
export const AGENT_WORKING_CHECK_MS = 5 * 60_000;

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
  /** The last backlog sync or check that failed, if any. */
  lastErrorAt: number | undefined;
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
  const { now, intervalMs, lastFullSyncAt, rateLimitedAt } = input;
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
  const lastCheckAt = Math.max(input.lastSyncAt ?? 0, lastFullSyncAt);
  if (now - lastCheckAt < cadence) return undefined;
  const failedSince = (input.lastErrorAt ?? 0) > lastCheckAt;
  return input.changedSince && !failedSince ? "changedSince" : "full";
}
