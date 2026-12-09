import { describe, expect, it } from "vitest";
import {
  latestOccurrence,
  nextOccurrence,
  scheduledTaskDecision,
  scheduledTaskInputSchema,
  scheduledRunClaimSchema,
  SCHEDULED_RUN_GRACE_MS,
  type ScheduledTask,
} from "../scheduled-tasks.ts";

const WEEKDAYS = [1, 2, 3, 4, 5];
const MINUTE = 60_000;

/** A weekday task at 18:00 in Montreal, added long ago. */
function task(overrides: Partial<ScheduledTask> = {}): ScheduledTask {
  return {
    id: "task",
    name: "Daily commits",
    prompt: "Turn today's commits into entries.",
    time: "18:00",
    days: WEEKDAYS,
    timeZone: "America/Montreal",
    enabled: true,
    browser: false,
    createdBy: "settings",
    createdAt: Date.parse("2026-11-01T00:00:00Z"),
    activeFrom: Date.parse("2026-11-01T00:00:00Z"),
    ...overrides,
  };
}

// Friday December 4, 2026, 18:00 in Montreal is 23:00 UTC (EST, UTC-5).
const FRIDAY_SIX = Date.parse("2026-12-04T23:00:00Z");

describe("latestOccurrence", () => {
  it("is today's time once it passed, on one of the task's days", () => {
    expect(latestOccurrence(task(), FRIDAY_SIX + MINUTE)).toBe(FRIDAY_SIX);
    expect(latestOccurrence(task(), FRIDAY_SIX)).toBe(FRIDAY_SIX);
  });

  it("is the day before's time while today's hasn't come", () => {
    expect(latestOccurrence(task(), FRIDAY_SIX - MINUTE)).toBe(
      Date.parse("2026-12-03T23:00:00Z"),
    );
  });

  it("skips the days the task doesn't run on", () => {
    // Monday morning: the last weekday time was Friday's.
    expect(latestOccurrence(task(), Date.parse("2026-12-07T14:00:00Z"))).toBe(
      FRIDAY_SIX,
    );
    // A Saturday-only task, read on Friday evening: last Saturday's.
    expect(latestOccurrence(task({ days: [6] }), FRIDAY_SIX + MINUTE)).toBe(
      Date.parse("2026-11-28T23:00:00Z"),
    );
  });

  it("reads the time in the task's time zone, not the computer's", () => {
    // 18:00 in Paris on that Friday is 17:00 UTC.
    expect(
      latestOccurrence(
        task({ timeZone: "Europe/Paris" }),
        Date.parse("2026-12-04T17:30:00Z"),
      ),
    ).toBe(Date.parse("2026-12-04T17:00:00Z"));
  });

  it("follows the wall clock across daylight saving time", () => {
    // Montreal moves to EDT (UTC-4) on Sunday March 8, 2026.
    const daily = task({ time: "09:00", days: [0, 1, 2, 3, 4, 5, 6] });
    expect(latestOccurrence(daily, Date.parse("2026-03-07T15:00:00Z"))).toBe(
      Date.parse("2026-03-07T14:00:00Z"),
    );
    expect(latestOccurrence(daily, Date.parse("2026-03-08T15:00:00Z"))).toBe(
      Date.parse("2026-03-08T13:00:00Z"),
    );
    // And back to EST on Sunday November 1, 2026.
    expect(latestOccurrence(daily, Date.parse("2026-11-01T15:00:00Z"))).toBe(
      Date.parse("2026-11-01T14:00:00Z"),
    );
    expect(latestOccurrence(daily, Date.parse("2026-10-31T15:00:00Z"))).toBe(
      Date.parse("2026-10-31T13:00:00Z"),
    );
  });

  it("runs once on a day whose time the clock skips or repeats", () => {
    // 02:30 doesn't exist on March 8 in Montreal: it runs once that day.
    const early = task({ time: "02:30", days: [0] });
    const skipped = latestOccurrence(early, Date.parse("2026-03-08T12:00:00Z"));
    expect(skipped).toBeGreaterThan(Date.parse("2026-03-08T05:00:00Z"));
    expect(skipped).toBeLessThan(Date.parse("2026-03-08T08:00:00Z"));
    // 01:30 comes twice on November 1: one occurrence.
    const repeated = task({ time: "01:30", days: [0] });
    const once = latestOccurrence(
      repeated,
      Date.parse("2026-11-01T12:00:00Z"),
    )!;
    expect([
      Date.parse("2026-11-01T05:30:00Z"),
      Date.parse("2026-11-01T06:30:00Z"),
    ]).toContain(once);
  });
});

describe("nextOccurrence", () => {
  it("is the first time after now on one of the task's days", () => {
    expect(nextOccurrence(task(), FRIDAY_SIX - MINUTE)).toBe(FRIDAY_SIX);
    // Friday's passed: Monday's.
    expect(nextOccurrence(task(), FRIDAY_SIX)).toBe(
      Date.parse("2026-12-07T23:00:00Z"),
    );
  });
});

describe("scheduledTaskDecision", () => {
  it("fires a time that came less than 5 minutes ago", () => {
    expect(scheduledTaskDecision(task(), FRIDAY_SIX + 2 * MINUTE)).toEqual({
      kind: "fire",
      occurrence: FRIDAY_SIX,
    });
    expect(
      scheduledTaskDecision(task(), FRIDAY_SIX + SCHEDULED_RUN_GRACE_MS),
    ).toEqual({ kind: "fire", occurrence: FRIDAY_SIX });
  });

  it("skips a time older than 5 minutes, as after a launch or a wake", () => {
    expect(scheduledTaskDecision(task(), FRIDAY_SIX + 10 * MINUTE)).toEqual({
      kind: "skip",
      occurrence: FRIDAY_SIX,
    });
  });

  it("does nothing for an off task", () => {
    expect(
      scheduledTaskDecision(task({ enabled: false }), FRIDAY_SIX + MINUTE),
    ).toEqual({ kind: "none" });
  });

  it("fires once a day: a recorded time is neither fired nor skipped again", () => {
    const ran = task({
      lastRun: {
        occurrence: new Date(FRIDAY_SIX).toISOString(),
        at: FRIDAY_SIX,
        outcome: "done",
      },
    });
    expect(scheduledTaskDecision(ran, FRIDAY_SIX + MINUTE)).toEqual({
      kind: "none",
    });
    expect(scheduledTaskDecision(ran, FRIDAY_SIX + 60 * MINUTE)).toEqual({
      kind: "none",
    });
    // Monday's time fires again.
    const monday = Date.parse("2026-12-07T23:00:00Z");
    expect(scheduledTaskDecision(ran, monday + MINUTE)).toEqual({
      kind: "fire",
      occurrence: monday,
    });
  });

  it("does nothing for a time before a Run now that already ran that day", () => {
    const ranNow = task({
      lastRun: {
        occurrence: new Date(FRIDAY_SIX + 3 * MINUTE).toISOString(),
        at: FRIDAY_SIX + 3 * MINUTE,
        outcome: "done",
      },
    });
    expect(scheduledTaskDecision(ranNow, FRIDAY_SIX + 4 * MINUTE)).toEqual({
      kind: "none",
    });
  });

  it("waits while a run of the task still goes", () => {
    const going = task({
      lastRun: {
        occurrence: new Date(FRIDAY_SIX - 60 * MINUTE).toISOString(),
        at: FRIDAY_SIX - 60 * MINUTE,
        outcome: "running",
      },
    });
    expect(scheduledTaskDecision(going, FRIDAY_SIX + MINUTE)).toEqual({
      kind: "none",
    });
  });

  it("neither fires nor skips today's time when the task was added after it", () => {
    const added = FRIDAY_SIX + 3 * MINUTE;
    const late = task({ createdAt: added, activeFrom: added });
    expect(scheduledTaskDecision(late, FRIDAY_SIX + 4 * MINUTE)).toEqual({
      kind: "none",
    });
    expect(scheduledTaskDecision(late, FRIDAY_SIX + 60 * MINUTE)).toEqual({
      kind: "none",
    });
  });
});

describe("the schemas", () => {
  const input = {
    name: "Daily commits",
    prompt: "Turn today's commits into entries.",
    time: "18:00",
    days: [5, 1, 1, 3],
    timeZone: "America/Montreal",
  };

  it("keeps a task's days once each, in order", () => {
    expect(scheduledTaskInputSchema.parse(input).days).toEqual([1, 3, 5]);
  });

  it("refuses a time, a day, a time zone or a length outside the rules", () => {
    for (const bad of [
      { time: "24:00" },
      { time: "9:00" },
      { time: "18:60" },
      { days: [] },
      { days: [7] },
      { days: [1.5] },
      { timeZone: "Mars/Olympus" },
      { name: "" },
      { name: "x".repeat(81) },
      { prompt: " " },
      { prompt: "x".repeat(8001) },
      { extra: true },
    ]) {
      expect(
        scheduledTaskInputSchema.safeParse({ ...input, ...bad }).success,
        JSON.stringify(bad),
      ).toBe(false);
    }
  });

  it("claims an occurrence only as running or skipped", () => {
    const occurrence = new Date(FRIDAY_SIX).toISOString();
    expect(
      scheduledRunClaimSchema.safeParse({ occurrence, outcome: "running" })
        .success,
    ).toBe(true);
    expect(
      scheduledRunClaimSchema.safeParse({ occurrence, outcome: "done" })
        .success,
    ).toBe(false);
    expect(
      scheduledRunClaimSchema.safeParse({
        occurrence: "Friday",
        outcome: "skipped",
      }).success,
    ).toBe(false);
  });
});
