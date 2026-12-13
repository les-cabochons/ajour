import { describe, expect, it } from "vitest";
import type { BacklogSourceItem, ProcessProfile } from "@ajour/shared";
import {
  readProcess,
  type ProcessConnection,
} from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";

/**
 * Blocking order (#1080): a spec's backlog items as Start / Then / Last, from
 * the tracker's blocking links. Start is what can start now, Last the items
 * at the end of the longest wait, Then the rest that wait. Done and dropped
 * items block nothing and list apart.
 */

const featurePbiTask: ProcessProfile = {
  id: "feature-pbi-task",
  name: "Feature → PBI → Task",
  spec: { itemTypes: ["Feature"] },
  levels: { subitemTypes: ["Task"] },
  with: [],
  stateBuckets: {
    New: "notStarted",
    Active: "inProgress",
    Done: "done",
    Removed: "dropped",
  },
};

const connections: ProcessConnection[] = [
  {
    connectionId: "ado-1",
    available: [featurePbiTask],
    settings: { profileIds: ["feature-pbi-task"] },
  },
];

function synced(
  sourceId: string,
  extra: Partial<LocalWorkItem> = {},
): LocalWorkItem {
  return {
    _id: `ado-1-${sourceId}`,
    title: `Item ${sourceId}`,
    status: "active",
    source: "azure_devops",
    sourceConnectionId: "ado-1",
    sourceId,
    sourceProjectName: "Billing",
    sourceWorkItemType: "Product Backlog Item",
    sourceStatusLabel: "New",
    parentSourceId: "100",
    createdAt: 0,
    ...extra,
  } as LocalWorkItem;
}

const spec = synced("100", {
  title: "Invoice export",
  sourceWorkItemType: "Feature",
  parentSourceId: undefined,
});

function read(items: LocalWorkItem[], sourceItems: BacklogSourceItem[] = []) {
  return readProcess({ connections, items: [spec, ...items], sourceItems });
}

const ids = (items: readonly LocalWorkItem[] | undefined) =>
  items?.map((item) => item.sourceId);

function orderOf(items: LocalWorkItem[], sourceItems?: BacklogSourceItem[]) {
  const order = read(items, sourceItems).blockingOrderOf(spec);
  return (
    order && {
      start: ids(order.start),
      then: ids(order.then),
      last: ids(order.last),
      done: ids(order.done),
    }
  );
}

describe("blocking order", () => {
  it("puts what can start now first, the end of the longest wait last, and the rest between", () => {
    expect(
      orderOf([
        synced("1"),
        synced("2", { blockedBy: ["1"] }),
        synced("3", { blockedBy: ["2"] }),
        synced("4", { blockedBy: [] }),
      ]),
    ).toEqual({ start: ["1", "4"], then: ["2"], last: ["3"], done: [] });
  });

  it("puts every waiting item last when no wait is longer than one step", () => {
    expect(
      orderOf([
        synced("1"),
        synced("2", { blockedBy: ["1"] }),
        synced("3", { blockedBy: ["1"] }),
      ]),
    ).toEqual({ start: ["1"], then: [], last: ["2", "3"], done: [] });
  });

  it("lists all as Start while nothing has blocking links", () => {
    expect(orderOf([synced("1"), synced("2")])).toEqual({
      start: ["1", "2"],
      then: [],
      last: [],
      done: [],
    });
  });

  it("lets a closed blocker hold nothing, and lists done and dropped items apart", () => {
    const process = read([
      synced("1", { sourceStatusLabel: "Done", status: "archived" }),
      synced("2", { blockedBy: ["1"] }),
      synced("3", { sourceStatusLabel: "Removed", blockedBy: ["2"] }),
    ]);
    const order = process.blockingOrderOf(spec);
    expect(ids(order?.start)).toEqual(["2"]);
    expect(ids(order?.done)).toEqual(["1", "3"]);
    const reading = process.blockingOf(order!.start[0]!);
    expect(reading).toMatchObject({ tier: "start", level: 0 });
    expect(reading?.blockers).toEqual([
      expect.objectContaining({ sourceId: "1", done: true }),
    ]);
  });

  it("makes an item wait on an open blocker outside the spec, and not on a done one", () => {
    const elsewhere = synced("900", { parentSourceId: undefined });
    const finished = synced("901", {
      parentSourceId: undefined,
      status: "archived",
      sourceStatusLabel: "Done",
    });
    const items = [
      elsewhere,
      finished,
      synced("1", { blockedBy: ["900"] }),
      synced("2", { blockedBy: ["901"] }),
    ];
    expect(orderOf(items)).toEqual({
      start: ["2"],
      then: [],
      last: ["1"],
      done: [],
    });
    const process = read(items);
    const waiting = process.blockingOrderOf(spec)!.last[0]!;
    expect(process.blockingOf(waiting)).toMatchObject({
      tier: "last",
      blockers: [
        expect.objectContaining({
          sourceId: "900",
          item: elsewhere,
          done: false,
        }),
      ],
    });
  });

  it("reads a blocker that isn't a backlog item from what the last sync saw of it", () => {
    const source = (
      sourceId: string,
      stateDone: boolean,
    ): BacklogSourceItem => ({
      source: "azure_devops",
      connectionId: "ado-1",
      sourceId,
      externalId: sourceId,
      title: `Source ${sourceId}`,
      workItemType: "Product Backlog Item",
      stateDone,
    });
    const items = [
      synced("1", { blockedBy: ["800"] }),
      synced("2", { blockedBy: ["801"] }),
    ];
    const sourceItems = [source("800", true), source("801", false)];
    expect(orderOf(items, sourceItems)).toEqual({
      start: ["1"],
      then: [],
      last: ["2"],
      done: [],
    });
    const process = read(items, sourceItems);
    const waiting = process.blockingOrderOf(spec)!.last[0]!;
    expect(process.blockingOf(waiting)?.blockers).toEqual([
      expect.objectContaining({
        sourceId: "801",
        sourceItem: sourceItems[1],
        done: false,
      }),
    ]);
  });

  it("makes an item wait on a blocker no sync returned, which it can't tell is done", () => {
    const items = [synced("1", { blockedBy: ["404"] }), synced("2")];
    expect(orderOf(items)).toEqual({
      start: ["2"],
      then: [],
      last: ["1"],
      done: [],
    });
    const process = read(items);
    const waiting = process.blockingOrderOf(spec)!.last[0]!;
    expect(process.blockingOf(waiting)).toMatchObject({
      blockers: [{ sourceId: "404", done: undefined }],
    });
  });

  it("matches a blocker within the same connection only", () => {
    const otherConnection = synced("1", {
      _id: "ado-2-1",
      sourceConnectionId: "ado-2",
      parentSourceId: undefined,
    });
    const items = [otherConnection, synced("2", { blockedBy: ["1"] })];
    const process = read(items);
    const blocked = items[1]!;
    const [blocker] = process.blockingOf(blocked)?.blockers ?? [];
    expect(blocker?.sourceId).toBe("1");
    expect(blocker?.item).toBeUndefined();
  });

  it("keeps items that block each other waiting, after their own blockers, and marks the cycle", () => {
    const items = [
      synced("0"),
      synced("1", { blockedBy: ["2", "0"] }),
      synced("2", { blockedBy: ["1"] }),
      synced("3", { blockedBy: ["1"] }),
    ];
    expect(orderOf(items)).toEqual({
      start: ["0"],
      then: ["1", "2"],
      last: ["3"],
      done: [],
    });
    const process = read(items);
    expect(process.blockingOf(items[1]!)).toMatchObject({
      cycle: true,
      cycleWith: items[2],
    });
    expect(process.blockingOf(items[2]!)).toMatchObject({
      cycle: true,
      cycleWith: items[1],
    });
    expect(process.blockingOf(items[3]!)).toMatchObject({ cycle: false });
    expect(process.blockingOf(items[3]!)?.cycleWith).toBeUndefined();
  });

  it("puts a spec whose items all block each other in Last, with nothing to start", () => {
    expect(
      orderOf([
        synced("1", { blockedBy: ["2"] }),
        synced("2", { blockedBy: ["1"] }),
        synced("3", { blockedBy: ["3"] }),
      ]),
    ).toEqual({ start: [], then: [], last: ["1", "2", "3"], done: [] });
  });

  it("lists the spec's items only, and orders each item's subitems among themselves", () => {
    const items = [
      synced("1"),
      synced("2", { blockedBy: ["1"] }),
      synced("10", { parentSourceId: "1", blockedBy: ["11"] }),
      synced("11", { parentSourceId: "1" }),
      // Blocked by another item's subitem: it waits, outside its siblings.
      synced("20", { parentSourceId: "2", blockedBy: ["10"] }),
    ];
    expect(orderOf(items)).toEqual({
      start: ["1"],
      then: [],
      last: ["2"],
      done: [],
    });
    const process = read(items);
    expect(process.blockingOf(items[2]!)).toMatchObject({
      tier: "last",
      level: 1,
    });
    expect(process.blockingOf(items[3]!)).toMatchObject({
      tier: "start",
      level: 0,
    });
    expect(process.blockingOf(items[4]!)).toMatchObject({
      tier: "last",
      blockers: [expect.objectContaining({ sourceId: "10", done: false })],
    });
    // The Items tab lists them under their item in that order.
    expect(ids(process.subitemsInOrderOf(items[0]!))).toEqual(["11", "10"]);
    expect(ids(process.subitemsInOrderOf(items[1]!))).toEqual(["20"]);
    expect(process.subitemsInOrderOf(spec)).toEqual([]);
  });

  it("reads no order outside a spec, nor while no profile is on", () => {
    const loose = synced("1", { parentSourceId: undefined, blockedBy: ["2"] });
    const process = read([loose]);
    expect(process.blockingOf(loose)).toBeUndefined();
    expect(process.blockingOrderOf(loose)).toBeUndefined();
    const off = readProcess({
      connections: [{ connectionId: "ado-1", available: [featurePbiTask] }],
      items: [spec, synced("2", { blockedBy: ["1"] })],
    });
    expect(off.blockingOrderOf(spec)).toBeUndefined();
  });

  it("leaves out the items a sync no longer returns", () => {
    expect(
      orderOf([
        synced("1"),
        synced("2", { archivedByMissingSync: true, status: "archived" }),
      ]),
    ).toEqual({ start: ["1"], then: [], last: [], done: [] });
  });

  it("reads a blocker that left the sync from what the last sync saw of it, not the state it was archived with", () => {
    const left = synced("900", {
      parentSourceId: undefined,
      sourceStatusLabel: "Active",
      status: "archived",
      archivedByMissingSync: true,
    });
    const closed: BacklogSourceItem = {
      source: "azure_devops",
      connectionId: "ado-1",
      sourceId: "900",
      externalId: "900",
      title: "Source 900",
      workItemType: "Product Backlog Item",
      stateDone: true,
    };
    const items = [left, synced("1", { blockedBy: ["900"] })];
    expect(orderOf(items, [closed])).toEqual({
      start: ["1"],
      then: [],
      last: [],
      done: [],
    });
    const process = read(items, [closed]);
    expect(
      process.blockingOf(process.blockingOrderOf(spec)!.start[0]!)?.blockers,
    ).toEqual([
      expect.objectContaining({
        sourceId: "900",
        sourceItem: closed,
        done: true,
      }),
    ]);
    // With no fresh copy, the archived item is all there is to go by.
    expect(orderOf(items)).toEqual({
      start: [],
      then: [],
      last: ["1"],
      done: [],
    });
  });
});
