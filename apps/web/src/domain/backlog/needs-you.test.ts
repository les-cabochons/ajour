import { describe, expect, it } from "vitest";
import { formatWaitingAge } from "@/domain/time/duration";
import {
  needYouReasonLine,
  needYouRowLine,
  nextWaitingSince,
  orderByWait,
} from "@/domain/backlog/needs-you";

/**
 * How Needs you reads (#1081): how long each item has waited, longest
 * first, and the line that says why.
 */

const HOUR = 3_600_000;

describe("how long an item has waited", () => {
  it("reads in whole hours, then whole days", () => {
    const now = 100 * HOUR;
    expect(formatWaitingAge(now - 10 * 60_000, now)).toBe("Just now");
    expect(formatWaitingAge(now - 3 * HOUR - 59 * 60_000, now)).toBe("3h");
    expect(formatWaitingAge(now - 49 * HOUR, now)).toBe("2d");
  });

  it("starts when Ajour first sees the item with the user, and ends when it leaves", () => {
    const first = nextWaitingSince({}, ["a", "b"], 10);
    expect(first).toEqual({ a: 10, b: 10 });
    const later = nextWaitingSince(first, ["b", "c"], 20);
    expect(later).toEqual({ b: 10, c: 20 });
  });

  it("keeps the same record while nothing comes or goes", () => {
    const since = { a: 10 };
    expect(nextWaitingSince(since, ["a"], 99)).toBe(since);
  });
});

describe("longest waiting first", () => {
  it("orders by wait, unknown waits last, ties in the list's order", () => {
    const items = ["new", "old", "unknown", "older", "alsoOld"].map((id) => ({
      _id: id,
    }));
    const since: Record<string, number> = {
      new: 50,
      old: 20,
      older: 10,
      alsoOld: 20,
    };
    expect(
      orderByWait(items, (id) => since[id]).map((item) => item._id),
    ).toEqual(["older", "old", "alsoOld", "new", "unknown"]);
  });
});

describe("the line that says why", () => {
  it("is the agent's reason as it asked it", () => {
    expect(
      needYouReasonLine({ kind: "asked", text: "Which paper size?", at: "" }),
    ).toBe("Which paper size?");
  });

  it("is Review, with the item's pull request as its tracker writes it, when it has a reference", () => {
    expect(needYouReasonLine({ kind: "review" })).toBe("Review");
    expect(
      needYouReasonLine(
        { kind: "review" },
        "https://dev.azure.com/acme/web/_git/site/pullrequest/211",
      ),
    ).toBe("Review · PR !211");
    expect(
      needYouReasonLine(
        { kind: "review" },
        "https://github.com/acme/site/pull/42",
      ),
    ).toBe("Review · PR #42");
    expect(
      needYouReasonLine({ kind: "review" }, "https://example.com/changes/7"),
    ).toBe("Review");
  });

  it("is nothing while the reason isn't known", () => {
    expect(needYouReasonLine(undefined)).toBeUndefined();
  });
});

describe("a With: You row's second line", () => {
  const now = Date.parse("2026-12-12T12:00:00Z");

  it("says why, then how long the item has waited", () => {
    expect(needYouRowLine("A4 or Letter?", now - 2 * 24 * HOUR, now)).toBe(
      "A4 or Letter? · 2d",
    );
  });

  it("says how long it has waited while the reason loads, so the row keeps its height", () => {
    expect(needYouRowLine(undefined, now - 3 * HOUR, now)).toBe("3h");
  });

  it("is the reason alone for a wait this device never saw start", () => {
    expect(needYouRowLine("Review", undefined, now)).toBe("Review");
    expect(needYouRowLine(undefined, undefined, now)).toBeUndefined();
  });
});
