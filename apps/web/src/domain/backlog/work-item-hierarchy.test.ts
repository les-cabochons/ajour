import { webcrypto } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertValidParentWorkItem,
  getDescendantWorkItems,
  getDirectChildWorkItems,
  getParentWorkItem,
  getWorkItemHierarchy,
  inferInheritedParentMapping,
  isSubitem,
} from "./work-item-hierarchy";
import type { LocalWorkItem } from "@/domain/local-state";

function workItem(overrides: Partial<LocalWorkItem> & { _id: string }) {
  return {
    title: overrides._id,
    status: "active",
    source: "manual",
    createdAt: 0,
    ...overrides,
  } as LocalWorkItem;
}

function installMockWindow() {
  const storage = new Map<string, string>();

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      localStorage: {
        getItem: vi.fn((key: string) => storage.get(key) ?? null),
        setItem: vi.fn((key: string, value: string) => {
          storage.set(key, value);
        }),
        removeItem: vi.fn((key: string) => {
          storage.delete(key);
        }),
        clear: vi.fn(() => {
          storage.clear();
        }),
      },
    },
  });
}

describe("work item hierarchy", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("crypto", {
      // The renderer's wide events draw their IDs from it.
      getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
      randomUUID: vi.fn(() => `uuid-${Math.random().toString(16).slice(2)}`),
    });
    installMockWindow();
  });

  it("treats a manual subtask as a child of an imported parent", async () => {
    const { localStore } = await import("../../lib/local-store");

    localStore.importSyncedWorkItems([
      {
        id: "connector-parent",
        source: "azure_devops",
        connectionId: "ado-1",
        connectionLabel: "Main connection",
        tenantLabel: "Contoso",
        sourceId: "https://dev.azure.com/contoso/project/_workitems/edit/123",
        externalId: "123",
        sourceUrl: "https://dev.azure.com/contoso/project/_workitems/edit/123",
        title: "Imported parent",
        projectName: "Project Mercury",
        workItemType: "Task",
        state: "Active",
        assignedTo: "Ada Lovelace",
        priority: "medium",
        depth: 0,
        selectable: true,
        selected: true,
        childCount: 0,
        pushedAt: 1,
      },
    ]);

    const importedParent = localStore.snapshot().workItems[0];
    expect(importedParent).toBeTruthy();

    const subtaskId = localStore.addSubtask(importedParent!._id, {
      title: "Manual child",
    });
    const snapshot = localStore.snapshot().workItems;

    expect(getDirectChildWorkItems(importedParent!, snapshot)).toEqual([
      expect.objectContaining({
        _id: subtaskId,
        title: "Manual child",
        parentWorkItemId: importedParent!._id,
      }),
    ]);
  });

  it("nests at any depth and refuses only a cycle", () => {
    const root = {
      _id: "root",
      title: "Root",
      status: "active" as const,
      source: "manual" as const,
      createdAt: 1,
    };
    const child = {
      ...root,
      _id: "child",
      title: "Child",
      parentWorkItemId: "root",
    };
    const otherRoot = {
      ...root,
      _id: "other-root",
      title: "Other root",
    };

    const grandchild = {
      ...root,
      _id: "grandchild",
      title: "Grandchild",
      parentWorkItemId: "child",
    };
    const items = [root, child, grandchild, otherRoot];

    // An item with subitems moves under another, and a subitem takes one.
    expect(() =>
      assertValidParentWorkItem(items, "root", "other-root"),
    ).not.toThrow();
    expect(() =>
      assertValidParentWorkItem(items, "other-root", "grandchild"),
    ).not.toThrow();
    expect(() =>
      assertValidParentWorkItem(items, "root", "grandchild"),
    ).toThrow("An item cannot be nested under one of its own subitems.");
  });

  it("infers inherited mapping only when a subtask follows its parent", () => {
    expect(
      inferInheritedParentMapping(
        {
          parentWorkItemId: "parent",
          projectId: "project-1",
          taskId: "task-1",
        },
        {
          projectId: "project-1",
          taskId: "task-1",
        },
      ),
    ).toBe(true);
    expect(
      inferInheritedParentMapping(
        {
          parentWorkItemId: "parent",
          projectId: "project-2",
          taskId: "task-2",
        },
        {
          projectId: "project-1",
          taskId: "task-1",
        },
      ),
    ).toBe(false);
  });

  it("lists children by local and source parent, newest first, ties in list order", () => {
    const parent = workItem({ _id: "parent", sourceId: "ado/7" });
    const list = [
      workItem({ _id: "later-b", parentWorkItemId: "parent", createdAt: 2 }),
      workItem({ _id: "older", parentSourceId: "ado/7", createdAt: 1 }),
      parent,
      workItem({ _id: "later-a", parentWorkItemId: "parent", createdAt: 2 }),
      workItem({
        _id: "other",
        parentWorkItemId: "someone-else",
        createdAt: 3,
      }),
    ];

    expect(
      getDirectChildWorkItems(parent, list).map((item) => item._id),
    ).toEqual(["later-b", "later-a", "older"]);
  });

  it("keeps parents and subitems apart across two connections with the same source id", () => {
    const synced = (
      _id: string,
      connection: string,
      overrides: Partial<LocalWorkItem> = {},
    ) =>
      workItem({
        _id,
        source: "azure_devops",
        sourceConnectionId: connection,
        ...overrides,
      });
    const parentA = synced("parent-a", "ado-a", { sourceId: "7" });
    const parentB = synced("parent-b", "ado-b", { sourceId: "7" });
    const childA = synced("child-a", "ado-a", {
      sourceId: "8",
      parentSourceId: "7",
    });
    const childB = synced("child-b", "ado-b", {
      sourceId: "8",
      parentSourceId: "7",
    });
    const list = [parentA, childB, parentB, childA];

    expect(getDirectChildWorkItems(parentA, list)).toEqual([childA]);
    expect(getDirectChildWorkItems(parentB, list)).toEqual([childB]);
    expect(getParentWorkItem(childA, list)).toBe(parentA);
    expect(getParentWorkItem(childB, list)).toBe(parentB);
  });

  it("does not take an item of another source as the parent", () => {
    const parent = workItem({
      _id: "jira-7",
      source: "jira",
      sourceConnectionId: "shared",
      sourceId: "7",
    });
    const child = workItem({
      _id: "ado-8",
      source: "azure_devops",
      sourceConnectionId: "shared",
      sourceId: "8",
      parentSourceId: "7",
    });

    expect(getParentWorkItem(child, [parent, child])).toBeUndefined();
    expect(getDirectChildWorkItems(parent, [parent, child])).toEqual([]);
  });

  it("finds a manual subitem's parent by its id", () => {
    const parent = workItem({ _id: "parent", source: "jira", sourceId: "7" });
    const child = workItem({ _id: "child", parentWorkItemId: "parent" });

    expect(getParentWorkItem(child, [child, parent])).toBe(parent);
    expect(getParentWorkItem(parent, [child, parent])).toBeUndefined();
  });

  it("lists descendants at every depth and stops at a cycle", () => {
    const top = workItem({ _id: "top" });
    const middle = workItem({ _id: "middle", parentWorkItemId: "top" });
    const bottom = workItem({ _id: "bottom", parentWorkItemId: "middle" });
    const unrelated = workItem({ _id: "unrelated" });
    const loopA = workItem({ _id: "loop-a", parentWorkItemId: "loop-b" });
    const loopB = workItem({ _id: "loop-b", parentWorkItemId: "loop-a" });
    const list = [bottom, top, unrelated, middle, loopA, loopB];

    expect(getDescendantWorkItems(top, list).map((item) => item._id)).toEqual([
      "middle",
      "bottom",
    ]);
    expect(getDescendantWorkItems(loopA, list).map((item) => item._id)).toEqual(
      ["loop-b"],
    );
  });

  it("lists ancestors nearest first and stops at a cycle", () => {
    const top = workItem({ _id: "top" });
    const middle = workItem({ _id: "middle", parentWorkItemId: "top" });
    const bottom = workItem({ _id: "bottom", parentWorkItemId: "middle" });
    const loopA = workItem({ _id: "loop-a", parentWorkItemId: "loop-b" });
    const loopB = workItem({ _id: "loop-b", parentWorkItemId: "loop-a" });
    const hierarchy = getWorkItemHierarchy([bottom, top, middle, loopA, loopB]);

    expect(hierarchy.ancestorsOf(bottom).map((item) => item._id)).toEqual([
      "middle",
      "top",
    ]);
    expect(hierarchy.ancestorsOf(top)).toEqual([]);
    expect(hierarchy.ancestorsOf(loopA).map((item) => item._id)).toEqual([
      "loop-b",
    ]);
  });

  it("counts subitems at every depth as the descendant walk does, cycles included", () => {
    const top = workItem({ _id: "top" });
    const middle = workItem({ _id: "middle", parentWorkItemId: "top" });
    const bottom = workItem({ _id: "bottom", parentWorkItemId: "middle" });
    const sibling = workItem({ _id: "sibling", parentWorkItemId: "top" });
    const syncedParent = workItem({
      _id: "synced-parent",
      source: "github",
      sourceId: "1",
      parentWorkItemId: "bottom",
    });
    const syncedChild = workItem({
      _id: "synced-child",
      source: "github",
      parentSourceId: "1",
    });
    const loopA = workItem({ _id: "loop-a", parentWorkItemId: "loop-b" });
    const loopB = workItem({ _id: "loop-b", parentWorkItemId: "loop-a" });
    const belowLoop = workItem({
      _id: "below-loop",
      parentWorkItemId: "loop-b",
    });
    const list = [
      bottom,
      syncedChild,
      top,
      sibling,
      middle,
      syncedParent,
      loopA,
      loopB,
      belowLoop,
    ];
    const hierarchy = getWorkItemHierarchy(list);

    for (const item of list) {
      expect(hierarchy.descendantCountOf(item), item._id).toBe(
        hierarchy.descendantsOf(item).length,
      );
    }
    expect(hierarchy.descendantCountOf(top)).toBe(5);
  });

  it("counts the subitems of every item in a 3,000-item chain in one pass", () => {
    const chain = Array.from({ length: 3_000 }, (_, index) =>
      workItem({
        _id: `item-${index}`,
        parentWorkItemId: index ? `item-${index - 1}` : undefined,
      }),
    );
    const hierarchy = getWorkItemHierarchy(chain);

    const started = performance.now();
    const counts = chain.map((item) => hierarchy.descendantCountOf(item));
    const elapsed = performance.now() - started;

    expect(counts[0]).toBe(2_999);
    expect(counts[1_500]).toBe(1_499);
    expect(counts[2_999]).toBe(0);
    // A walk per item takes seconds here; one pass takes a few milliseconds.
    expect(elapsed).toBeLessThan(250);
  });

  it("counts an item with a parent link as a subitem, whatever its stored level", () => {
    expect(isSubitem(workItem({ _id: "a", parentWorkItemId: "p" }))).toBe(true);
    expect(isSubitem(workItem({ _id: "b", parentSourceId: "7" }))).toBe(true);
    expect(isSubitem(workItem({ _id: "c" }))).toBe(false);
    expect(
      isSubitem({
        ...workItem({ _id: "d" }),
        hierarchyLevel: 1,
      } as LocalWorkItem),
    ).toBe(false);
  });

  it("reads a replaced list instead of the index of the one before", () => {
    const parent = workItem({ _id: "parent" });
    const child = workItem({ _id: "child", parentWorkItemId: "parent" });

    expect(getDirectChildWorkItems(parent, [parent, child])).toEqual([child]);
    expect(getDirectChildWorkItems(parent, [parent])).toEqual([]);
    expect(getDirectChildWorkItems(parent, [child, parent])).toEqual([child]);
  });
});
