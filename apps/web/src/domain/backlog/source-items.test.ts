import { describe, expect, it } from "vitest";
import {
  applySyncedSourceItems,
  sameSourceItems,
  type SourceItem,
} from "./source-items";

const item = (
  connectionId: string,
  sourceId: string,
  extra: Partial<SourceItem> = {},
): SourceItem => ({
  source: "tracker",
  connectionId,
  sourceId,
  externalId: `#${sourceId}`,
  title: `Title ${sourceId}`,
  workItemType: "Story",
  ...extra,
});

const C1 = { source: "tracker", connectionId: "C1", scoped: false };
const C2 = { source: "tracker", connectionId: "C2", scoped: false };
const ids = (items: readonly SourceItem[]) =>
  items.map((entry) => `${entry.connectionId}/${entry.sourceId}`);

describe("applySyncedSourceItems", () => {
  const current = [
    item("C1", "A"),
    item("C2", "X"),
    item("C1", "B"),
    item("C2", "Y"),
  ];

  it("keeps each item's place when a connection's sync reports it again", () => {
    const next = applySyncedSourceItems(current, C1, [
      item("C1", "B"),
      item("C1", "A"),
    ]);

    expect(sameSourceItems(next, current)).toBe(true);
    expect(
      sameSourceItems(applySyncedSourceItems(next, C2, current), next),
    ).toBe(true);
  });

  it("replaces an item in place, drops what a full sync left out and adds new ones last", () => {
    const next = applySyncedSourceItems(current, C1, [
      item("C1", "C"),
      item("C1", "B", { title: "Retitled" }),
    ]);

    expect(ids(next)).toEqual(["C2/X", "C1/B", "C2/Y", "C1/C"]);
    expect(next[1]!.title).toBe("Retitled");
  });

  it("keeps the connection's other items with a scoped sync", () => {
    const next = applySyncedSourceItems(current, { ...C1, scoped: true }, [
      item("C1", "B", { title: "Retitled" }),
      item("C1", "C"),
    ]);

    expect(ids(next)).toEqual(["C1/A", "C2/X", "C1/B", "C2/Y", "C1/C"]);
  });
});

describe("sameSourceItems", () => {
  it("compares fields whatever order they were written in", () => {
    const written = item("C1", "A", { state: "Active" });
    const reordered = Object.fromEntries(
      Object.entries(written).reverse(),
    ) as SourceItem;

    expect(sameSourceItems([written], [reordered])).toBe(true);
    expect(
      sameSourceItems([written], [{ ...written, assignedTo: undefined }]),
    ).toBe(true);
    expect(sameSourceItems([written], [{ ...written, state: "Done" }])).toBe(
      false,
    );
    expect(
      sameSourceItems([written], [{ ...written, assignedTo: "Maya Chen" }]),
    ).toBe(false);
  });
});
