import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SourceItem } from "@/domain/backlog/source-items";

/*
 * The source item store (#362) across windows: every window of the app
 * keeps its own copy of the list, and storage is the one they share. C1 and
 * C2 are two connections of the same tool.
 */

const KEY = "ajour.source-items";

const item = (connectionId: string, sourceId: string): SourceItem => ({
  source: "tracker",
  connectionId,
  sourceId,
  externalId: `#${sourceId}`,
  title: `Title ${sourceId}`,
  workItemType: "Story",
  state: "Active",
  stateDone: false,
});

const C1 = [item("C1", "STORY-1"), item("C1", "TASK-1")];
const C2 = [item("C2", "STORY-2"), item("C2", "TASK-2")];

let storage: Map<string, string>;
let storageListeners: ((event: StorageEvent) => void)[];
let setItem: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  storage = new Map();
  storageListeners = [];
  setItem = vi.fn((key: string, value: string) => void storage.set(key, value));
  vi.stubGlobal("window", {
    addEventListener: (type: string, listener: (event: StorageEvent) => void) =>
      type === "storage" && storageListeners.push(listener),
    removeEventListener: vi.fn(),
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem,
      removeItem: (key: string) => void storage.delete(key),
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Another window of the app writes the list, as its own store would. */
function writeFromAnotherWindow(items: readonly SourceItem[], announce = true) {
  const newValue = JSON.stringify(items);
  storage.set(KEY, newValue);
  if (!announce) return;
  for (const listener of storageListeners) {
    listener({ key: KEY, newValue } as StorageEvent);
  }
}

const ids = (items: readonly SourceItem[]) =>
  items.map((entry) => `${entry.connectionId}/${entry.sourceId}`);

describe("source items across windows", () => {
  it("hears another window's change and tells its subscribers", async () => {
    storage.set(KEY, JSON.stringify([...C1, ...C2]));
    const store = await import("@/lib/source-items");
    const listener = vi.fn();
    store.subscribeSourceItems(listener);
    expect(ids(store.getSourceItems())).toHaveLength(4);

    // Window A removes C1.
    writeFromAnotherWindow(C2);

    expect(listener).toHaveBeenCalled();
    expect(ids(store.getSourceItems())).toEqual(["C2/STORY-2", "C2/TASK-2"]);
  });

  it("never writes back another window's removed connection with a stale copy", async () => {
    storage.set(KEY, JSON.stringify([...C1, ...C2]));
    const store = await import("@/lib/source-items");
    store.getSourceItems();

    // Window A removes C1, and its storage event has not reached B yet.
    writeFromAnotherWindow(C2, false);
    store.recordSyncedSourceItems(
      { source: "tracker", connectionId: "C2", scoped: false },
      [...C2, item("C2", "SUB-2")],
    );

    expect(ids(JSON.parse(storage.get(KEY)!))).toEqual([
      "C2/STORY-2",
      "C2/TASK-2",
      "C2/SUB-2",
    ]);
    expect(ids(store.getSourceItems())).toEqual([
      "C2/STORY-2",
      "C2/TASK-2",
      "C2/SUB-2",
    ]);
  });

  it("keeps another window's newer items of a connection it does not sync", async () => {
    storage.set(KEY, JSON.stringify(C2));
    const store = await import("@/lib/source-items");
    store.getSourceItems();

    // Window A syncs C1 for the first time.
    writeFromAnotherWindow([...C2, ...C1], false);
    store.removeConnectionSourceItems("tracker", "C2");

    expect(ids(JSON.parse(storage.get(KEY)!))).toEqual([
      "C1/STORY-1",
      "C1/TASK-1",
    ]);
  });

  it("writes nothing when syncs of each connection change nothing, whatever their order", async () => {
    storage.set(KEY, JSON.stringify([...C1, ...C2]));
    const store = await import("@/lib/source-items");
    const listener = vi.fn();
    store.subscribeSourceItems(listener);

    for (let round = 0; round < 3; round += 1) {
      store.recordSyncedSourceItems(
        { source: "tracker", connectionId: "C1", scoped: false },
        C1,
      );
      store.recordSyncedSourceItems(
        { source: "tracker", connectionId: "C2", scoped: false },
        C2,
      );
    }

    expect(setItem).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("source items when storage is full", () => {
  it("keeps a connection whose write failed when another connection's sync writes", async () => {
    const store = await import("@/lib/source-items");
    setItem.mockImplementationOnce(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });

    store.recordSyncedSourceItems(
      { source: "tracker", connectionId: "C1", scoped: false },
      C1,
    );
    expect(storage.has(KEY)).toBe(false);
    store.recordSyncedSourceItems(
      { source: "tracker", connectionId: "C2", scoped: false },
      C2,
    );

    const all = ["C1/STORY-1", "C1/TASK-1", "C2/STORY-2", "C2/TASK-2"];
    expect(ids(store.getSourceItems())).toEqual(all);
    expect(ids(JSON.parse(storage.get(KEY)!))).toEqual(all);
  });

  it("keeps a removal whose write failed when another window writes", async () => {
    storage.set(KEY, JSON.stringify([...C1, ...C2]));
    const store = await import("@/lib/source-items");
    store.getSourceItems();
    setItem.mockImplementationOnce(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });

    store.removeConnectionSourceItems("tracker", "C1");
    writeFromAnotherWindow([...C1, ...C2, item("C2", "SUB-2")]);

    expect(ids(store.getSourceItems())).toEqual([
      "C2/STORY-2",
      "C2/TASK-2",
      "C2/SUB-2",
    ]);
  });
});
