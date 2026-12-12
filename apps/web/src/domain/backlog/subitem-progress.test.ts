import { describe, expect, it } from "vitest";
import type { LocalWorkItem } from "@/domain/local-state";
import {
  getSubitemProgress,
  getWorkItemSubitemProgress,
  toSubitemProgressEntry,
} from "./subitem-progress";

const item = (
  _id: string,
  patch: Partial<LocalWorkItem> = {},
): LocalWorkItem => ({
  _id,
  title: _id,
  status: "active",
  source: "manual",
  createdAt: 1,
  ...patch,
});

describe("subitem progress", () => {
  it("has none without subitems", () => {
    expect(getSubitemProgress([])).toBeNull();
  });

  it("counts closed entries over all of them and sums the open ones' hours", () => {
    expect(
      getSubitemProgress([
        { closed: true, remainingHours: 4 },
        { closed: false, remainingHours: 2 },
        { closed: false, remainingHours: 1.5 },
        { closed: false },
      ]),
    ).toEqual({ closed: 1, total: 4, hoursLeft: 3.5 });
  });

  it("has no hours left when no open entry has an estimate", () => {
    expect(
      getSubitemProgress([
        { closed: false },
        { closed: true, remainingHours: 3 },
      ]),
    ).toEqual({ closed: 1, total: 2, hoursLeft: undefined });
  });

  it("closes only archived backlog items: a settled one is still open", () => {
    expect(
      getWorkItemSubitemProgress([
        item("a", { remainingEstimateHours: 2.5 }),
        item("b", { status: "settled", remainingEstimateHours: 0 }),
        item("c"),
        item("d", { status: "archived", remainingEstimateHours: 4 }),
      ]),
    ).toEqual({ closed: 1, total: 4, hoursLeft: 2.5 });
  });

  it("reads a backlog item as an entry", () => {
    expect(
      toSubitemProgressEntry(
        item("a", { status: "archived", remainingEstimateHours: 1 }),
      ),
    ).toEqual({ closed: true, remainingHours: 1 });
    expect(toSubitemProgressEntry(item("b"))).toEqual({ closed: false });
  });
});
