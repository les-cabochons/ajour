import { webcrypto } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BacklogImportCandidate } from "@ajour/shared";
import type { SourceItem } from "./source-items";
import { resolveParentReference } from "./work-item-references";

/*
 * The reference rule (#362, ADR 0037): a parent opens as its backlog item
 * when one exists for its identity, unless that item was archived as
 * missing from sync. Otherwise it is a source item that opens in its tool.
 * Items come from real sync imports into the store.
 */

function installWindow() {
  const storage = new Map<string, string>();
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    },
  });
}

function candidate(
  sourceId: string,
  extra: Partial<BacklogImportCandidate> = {},
): BacklogImportCandidate {
  return {
    id: `candidate-${sourceId}`,
    source: "jira",
    connectionId: "c1",
    connectionLabel: "Work",
    tenantLabel: "Acme",
    sourceId,
    externalId: sourceId,
    title: `Title ${sourceId}`,
    workItemType: "Task",
    depth: 0,
    selectable: true,
    selected: true,
    childCount: 0,
    pushedAt: 1,
    ...extra,
  };
}

const storySourceItem: SourceItem = {
  source: "jira",
  connectionId: "c1",
  sourceId: "STORY-1",
  externalId: "#1",
  sourceUrl: "https://acme.test/STORY-1",
  title: "Undo a cell edit",
  workItemType: "Story",
  state: "Active",
  stateDone: false,
  assignedTo: "Maya Chen",
};

async function store() {
  const { localStore } = await import("@/lib/local-store");
  const find = (sourceId: string) =>
    localStore.snapshot().workItems.find((item) => item.sourceId === sourceId)!;
  return { localStore, find };
}

// The first test loads the whole store, which is slow on a loaded machine.
describe("where a parent opens", { timeout: 30_000 }, () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("crypto", {
      getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
      randomUUID: () => `uuid-${Math.random().toString(16).slice(2)}`,
    });
    installWindow();
  });

  it("opens a parent in the backlog as its backlog item", async () => {
    const { localStore, find } = await store();
    localStore.importSyncedWorkItems([
      candidate("STORY-1"),
      candidate("TASK-1", { parentSourceId: "STORY-1", depth: 1 }),
    ]);

    expect(
      resolveParentReference(find("TASK-1"), localStore.snapshot().workItems, [
        storySourceItem,
      ]),
    ).toEqual({ kind: "backlog", item: find("STORY-1") });
  });

  it("opens a parent outside the backlog as its source item", async () => {
    const { localStore, find } = await store();
    localStore.importSyncedWorkItems([
      candidate("TASK-1", { parentSourceId: "STORY-1", depth: 1 }),
    ]);

    expect(
      resolveParentReference(find("TASK-1"), localStore.snapshot().workItems, [
        storySourceItem,
      ]),
    ).toEqual({ kind: "source", item: storySourceItem });
  });

  it("opens a parent archived as missing from sync in its tool", async () => {
    const { localStore, find } = await store();
    localStore.importSyncedWorkItems([
      candidate("STORY-1", { sourceUrl: "https://acme.test/STORY-1" }),
      candidate("TASK-1", { parentSourceId: "STORY-1", depth: 1 }),
    ]);
    localStore.importSyncedWorkItems(
      [candidate("TASK-1", { parentSourceId: "STORY-1", depth: 1 })],
      { archiveMissingFromConnectionId: "c1" },
    );
    expect(find("STORY-1")).toMatchObject({
      status: "archived",
      archivedByMissingSync: true,
    });
    const workItems = localStore.snapshot().workItems;

    expect(
      resolveParentReference(find("TASK-1"), workItems, [storySourceItem]),
    ).toEqual({ kind: "source", item: storySourceItem });
    // Before a sync reports it as a source item, the archived item's own
    // source details stand in.
    expect(resolveParentReference(find("TASK-1"), workItems, [])).toEqual({
      kind: "source",
      item: {
        source: "jira",
        connectionId: "c1",
        sourceId: "STORY-1",
        externalId: "STORY-1",
        sourceUrl: "https://acme.test/STORY-1",
        title: "Title STORY-1",
        workItemType: "Task",
      },
    });
  });

  it("opens a manual subitem's parent archived as missing from sync in its tool", async () => {
    const { localStore, find } = await store();
    localStore.importSyncedWorkItems([candidate("STORY-1")]);
    const story = find("STORY-1");
    localStore.importSyncedWorkItems([], {
      archiveMissingFromConnectionId: "c1",
    });
    const subitem = {
      _id: "manual-1",
      title: "My part",
      status: "active" as const,
      source: "manual" as const,
      createdAt: 0,
      parentWorkItemId: story._id,
    };

    expect(
      resolveParentReference(
        subitem,
        [...localStore.snapshot().workItems, subitem],
        [storySourceItem],
      ),
    ).toEqual({ kind: "source", item: storySourceItem });
  });

  it("opens a parent the user archived as its backlog item", async () => {
    const { localStore, find } = await store();
    localStore.importSyncedWorkItems([
      candidate("STORY-1"),
      candidate("TASK-1", { parentSourceId: "STORY-1", depth: 1 }),
    ]);
    localStore.archiveWorkItem(find("STORY-1")._id);

    expect(
      resolveParentReference(find("TASK-1"), localStore.snapshot().workItems, [
        storySourceItem,
      ]),
    ).toEqual({ kind: "backlog", item: find("STORY-1") });
  });

  it("has no parent when the item names none, or neither list holds it", async () => {
    const { localStore, find } = await store();
    localStore.importSyncedWorkItems([
      candidate("TASK-1", { parentSourceId: "STORY-1", depth: 1 }),
      candidate("TASK-2"),
    ]);
    const workItems = localStore.snapshot().workItems;

    expect(resolveParentReference(find("TASK-1"), workItems, [])).toBe(
      undefined,
    );
    expect(
      resolveParentReference(find("TASK-2"), workItems, [storySourceItem]),
    ).toBe(undefined);
  });

  it("never matches a source item of another connection", async () => {
    const { localStore, find } = await store();
    localStore.importSyncedWorkItems([
      candidate("TASK-1", { parentSourceId: "STORY-1", depth: 1 }),
    ]);

    expect(
      resolveParentReference(find("TASK-1"), localStore.snapshot().workItems, [
        { ...storySourceItem, connectionId: "c2" },
      ]),
    ).toBe(undefined);
  });
});
