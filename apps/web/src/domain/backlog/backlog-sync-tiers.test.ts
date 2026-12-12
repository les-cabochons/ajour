import { describe, expect, it } from "vitest";
import { planBacklogSync } from "./backlog-sync-tiers";

const MINUTE = 60_000;
const NOW = 1_800_000_000_000;

/** A connection on a 15-minute interval, fully synced 3 minutes ago and checked 2 minutes ago. */
const base = {
  now: NOW,
  intervalMs: 15 * MINUTE,
  lastFullSyncAt: NOW - 3 * MINUTE,
  lastSyncAt: NOW - 2 * MINUTE,
  rateLimitedAt: undefined,
  retryAfterAt: undefined,
  lastErrorAt: undefined,
  failureCount: undefined,
  changedSince: true,
  watching: false,
  agentWorking: false,
};

describe("which backlog sync a connection is due", () => {
  it("runs a full sync when the connection was never fully synced", () => {
    expect(
      planBacklogSync({
        ...base,
        lastFullSyncAt: undefined,
        lastSyncAt: undefined,
      }),
    ).toBe("full");
  });

  it("runs a full sync once its interval has passed, even while a check would do", () => {
    expect(
      planBacklogSync({
        ...base,
        lastFullSyncAt: NOW - 15 * MINUTE,
        lastSyncAt: NOW - 30_000,
        watching: true,
      }),
    ).toBe("full");
  });

  it("checks for changes about every minute while the user watches the backlog", () => {
    expect(planBacklogSync({ ...base, watching: true })).toBe("changedSince");
    expect(
      planBacklogSync({ ...base, watching: true, lastSyncAt: NOW - 30_000 }),
    ).toBeUndefined();
  });

  it("checks every 5 minutes while an agent handoff is Working", () => {
    expect(planBacklogSync({ ...base, agentWorking: true })).toBeUndefined();
    expect(
      planBacklogSync({
        ...base,
        agentWorking: true,
        lastFullSyncAt: NOW - 6 * MINUTE,
        lastSyncAt: NOW - 5 * MINUTE,
      }),
    ).toBe("changedSince");
  });

  it("runs a full sync in place of a check after a sync that failed, such as a check the plugin couldn't complete", () => {
    expect(
      planBacklogSync({ ...base, watching: true, lastErrorAt: NOW - MINUTE }),
    ).toBe("full");
    // An error before the last sync that succeeded is over.
    expect(
      planBacklogSync({
        ...base,
        watching: true,
        lastErrorAt: NOW - 2.5 * MINUTE,
      }),
    ).toBe("changedSince");
  });

  it("backs off after syncs that fail in a row, from the last attempt: 1, 2, 4, then 8 minutes", () => {
    // A full sync long overdue, failing on each attempt, such as with a 503.
    const failing = {
      ...base,
      watching: true,
      lastFullSyncAt: NOW - 60 * MINUTE,
      lastSyncAt: NOW - 60 * MINUTE,
      intervalMs: 60 * MINUTE,
    };
    for (const [failureCount, delay] of [
      [1, 1],
      [2, 2],
      [3, 4],
      [4, 8],
    ] as const) {
      const after = (minutes: number) =>
        planBacklogSync({
          ...failing,
          failureCount,
          lastErrorAt: NOW - minutes * MINUTE,
        });
      expect(after(delay - 0.5)).toBeUndefined();
      expect(after(delay)).toBe("full");
    }
  });

  it("caps the back-off at the connection's interval, and counts an unknown number of failures as one", () => {
    const failing = {
      ...base,
      lastFullSyncAt: NOW - 30 * MINUTE,
      lastSyncAt: NOW - 30 * MINUTE,
    };
    expect(
      planBacklogSync({
        ...failing,
        failureCount: 12,
        lastErrorAt: NOW - 14 * MINUTE,
      }),
    ).toBeUndefined();
    expect(
      planBacklogSync({
        ...failing,
        failureCount: 12,
        lastErrorAt: NOW - 15 * MINUTE,
      }),
    ).toBe("full");
    expect(
      planBacklogSync({ ...failing, lastErrorAt: NOW - 0.5 * MINUTE }),
    ).toBeUndefined();
    expect(planBacklogSync({ ...failing, lastErrorAt: NOW - MINUTE })).toBe(
      "full",
    );
  });

  it("waits until the time a rate limit's Retry-After named", () => {
    const due = {
      ...base,
      lastFullSyncAt: NOW - 30 * MINUTE,
      lastSyncAt: NOW - 30 * MINUTE,
      failureCount: 1,
      lastErrorAt: NOW - 5 * MINUTE,
    };
    expect(
      planBacklogSync({ ...due, retryAfterAt: NOW + MINUTE }),
    ).toBeUndefined();
    expect(planBacklogSync({ ...due, retryAfterAt: NOW })).toBe("full");
    expect(
      planBacklogSync({
        ...due,
        rateLimitedAt: NOW - 20 * MINUTE,
        retryAfterAt: NOW + MINUTE,
      }),
    ).toBeUndefined();
  });

  it("waits for the interval when nobody watches and no agent works", () => {
    expect(
      planBacklogSync({
        ...base,
        lastFullSyncAt: NOW - 14 * MINUTE,
        lastSyncAt: NOW - 14 * MINUTE,
      }),
    ).toBeUndefined();
  });

  it("falls back to full syncs every 5 minutes while an agent works, and has no 1-minute tier, when the plugin can't list changes", () => {
    const fallback = { ...base, changedSince: false };
    expect(planBacklogSync({ ...fallback, watching: true })).toBeUndefined();
    expect(
      planBacklogSync({
        ...fallback,
        watching: true,
        lastFullSyncAt: NOW - 5 * MINUTE,
        lastSyncAt: NOW - 5 * MINUTE,
      }),
    ).toBeUndefined();
    expect(
      planBacklogSync({
        ...fallback,
        agentWorking: true,
        lastFullSyncAt: NOW - 5 * MINUTE,
        lastSyncAt: NOW - 5 * MINUTE,
      }),
    ).toBe("full");
  });

  it("drops a rate-limited connection back to its interval, counted from the rate limit", () => {
    const limited = {
      ...base,
      watching: true,
      agentWorking: true,
      lastFullSyncAt: NOW - 20 * MINUTE,
      lastSyncAt: NOW - 10 * MINUTE,
    };
    expect(
      planBacklogSync({ ...limited, rateLimitedAt: NOW - 10 * MINUTE }),
    ).toBeUndefined();
    expect(
      planBacklogSync({ ...limited, rateLimitedAt: NOW - 15 * MINUTE }),
    ).toBe("full");
  });

  it("uses no fast tier at all when the interval is shorter", () => {
    expect(
      planBacklogSync({
        ...base,
        intervalMs: 2 * MINUTE,
        agentWorking: true,
        lastFullSyncAt: NOW - 2 * MINUTE,
      }),
    ).toBe("full");
  });
});
