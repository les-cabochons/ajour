import { describe, expect, it } from "vitest";
import {
  scheduledRunClaimSchema,
  scheduledTaskInputSchema,
} from "../scheduled-tasks.ts";

const FRIDAY_SIX = Date.parse("2026-12-04T23:00:00Z");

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

  it("says whether a claim is for a due time or Run now", () => {
    const occurrence = new Date(FRIDAY_SIX).toISOString();
    expect(
      scheduledRunClaimSchema.safeParse({
        kind: "scheduled",
        activeFrom: 1,
        occurrence,
        outcome: "running",
      }).success,
    ).toBe(true);
    expect(
      scheduledRunClaimSchema.safeParse({ occurrence, outcome: "running" })
        .success,
    ).toBe(false);
  });

  it("claims an occurrence only as running or skipped", () => {
    const occurrence = new Date(FRIDAY_SIX).toISOString();
    expect(
      scheduledRunClaimSchema.safeParse({
        kind: "now",
        occurrence,
        outcome: "running",
      }).success,
    ).toBe(true);
    expect(
      scheduledRunClaimSchema.safeParse({
        kind: "now",
        occurrence,
        outcome: "done",
      }).success,
    ).toBe(false);
    expect(
      scheduledRunClaimSchema.safeParse({
        kind: "now",
        occurrence: "Friday",
        outcome: "skipped",
      }).success,
    ).toBe(false);
  });
});
