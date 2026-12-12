import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchAsTheApp,
  startLocalApi,
  type TestPlugin,
} from "@/test-support/local-api";

/*
 * Source items (#362) through a real sync: a fake backlog plugin, the local
 * API's sync route, and what the web keeps of the items around a backlog
 * item. TASK-1 is the candidate; STORY-1, its parent, and SUB-1, its child,
 * are someone else's. The second sync retitles the parent and drops the
 * child.
 */

// The runtime loads the plugin afresh for each call, so the rounds are
// counted per connection on the global object.
const pluginSource = `
export async function validateConnection({ config }) {
  return { normalizedConfig: config, connectionSummary: {} };
}
export async function syncConnection(connection, workItems, options) {
  // A check (#1073) reports only what changed: here, the parent's title.
  // It asks from the tracker's time, which a full sync reads from the Date
  // of the tracker's answers.
  if (!options?.changedSince)
    await ajour.http({ connectionId: connection.id, method: 'GET', path: '/' });
  if (options?.changedSince)
    return {
      items: [],
      contextItems: [
        { sourceId: 'STORY-1', externalId: '#1', title: 'Undo every cell edit',
          workItemType: 'Story', state: 'Active', stateDone: false },
      ],
      workItemUpdates: [],
    };
  const rounds = (globalThis.__trackerRounds ??= {});
  const round = (rounds[connection.id] = (rounds[connection.id] ?? 0) + 1);
  // A test sets __subInScope when SUB-1, open again, becomes a candidate.
  const sub = { sourceId: 'SUB-1', externalId: '#3', title: 'Write the test', workItemType: 'Task',
    state: 'Done', stateDone: true, parentSourceId: 'TASK-1' };
  const subInScope = globalThis.__subInScope === true;
  return {
    items: [{
      source: 'tracker', connectionId: connection.id,
      connectionLabel: connection.label, tenantLabel: connection.tenantLabel,
      sourceId: 'TASK-1', externalId: '#2', title: 'Fix the paste',
      workItemType: 'Task', state: 'Active', stateDone: false,
      parentSourceId: 'STORY-1', depth: 1, selectable: true, childCount: 1,
    }, ...(subInScope
      ? [{ ...sub, source: 'tracker', connectionId: connection.id,
           connectionLabel: connection.label, tenantLabel: connection.tenantLabel,
           state: 'Active', stateDone: false }]
      : [])],
    contextItems: [
      { sourceId: 'STORY-1', externalId: '#1', sourceUrl: 'https://tracker.test/1',
        title: round === 1 ? 'Undo a cell edit' : 'Undo any cell edit',
        workItemType: 'Story', state: 'Active', stateDone: false, assignedTo: 'Maya Chen' },
      ...(round === 1 && !subInScope ? [sub] : []),
    ],
    workItemUpdates: [],
  };
}
`;

const TRACKER: TestPlugin = {
  id: "tracker",
  displayName: "Tracker",
  capabilities: { connector: { changedSince: {} } },
  connectionFields: [
    { id: "label", label: "Label", type: "text", required: true },
    { id: "tenantLabel", label: "Site", type: "text", required: true },
    { id: "siteUrl", label: "Site URL", type: "url", required: true },
    {
      id: "token",
      label: "Token",
      type: "password",
      required: true,
      secret: true,
    },
  ],
  network: {
    auth: { scheme: "bearer", secretField: "token" },
    baseAddress: { field: "siteUrl" },
    endpoints: [{ method: "GET", path: "/" }],
  },
  source: pluginSource,
};

let api: Awaited<ReturnType<typeof startLocalApi>>;
let storage: Map<string, string>;

function installWindow() {
  storage = new Map();
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    },
  });
}

beforeEach(async () => {
  api = await startLocalApi({ plugin: TRACKER });
  vi.resetModules();
  vi.stubEnv("VITE_APP_API_BASE_URL", api.baseUrl);
  vi.stubGlobal("fetch", fetchAsTheApp);
  installWindow();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await api.stop();
});

async function load() {
  const appApi = await import("@/lib/app-api");
  const { localStore } = await import("@/lib/local-store");
  const sourceItems = await import("@/lib/source-items");
  const { connection } = await appApi.savePluginConnection("tracker", {
    label: "Work",
    tenantLabel: "Acme",
    siteUrl: "https://tracker.test",
    token: "tracker-token",
    autoSync: false,
    autoSyncIntervalMinutes: 15,
  });
  return {
    appApi,
    localStore,
    sourceItems,
    connectionId: connection.id,
    sync: (input?: { refresh?: boolean; changedSince?: boolean }) =>
      appApi.syncBacklogConnection("tracker", connection.id, input),
  };
}

const titles = (items: readonly { sourceId: string; title: string }[]) =>
  items
    .map((item) => [item.sourceId, item.title] as const)
    .sort(([left], [right]) => left.localeCompare(right));

// The real local API takes a while to start and answer on a loaded machine.
describe("source items from a backlog sync", { timeout: 30_000 }, () => {
  it("keeps one for every candidate and context item, and the next sync of the connection replaces them", async () => {
    const { sourceItems, connectionId, sync } = await load();

    await sync();

    expect(titles(sourceItems.getSourceItems())).toEqual([
      ["STORY-1", "Undo a cell edit"],
      ["SUB-1", "Write the test"],
      ["TASK-1", "Fix the paste"],
    ]);
    expect(
      sourceItems.getSourceItems().find((item) => item.sourceId === "STORY-1"),
    ).toEqual({
      source: "tracker",
      connectionId,
      sourceId: "STORY-1",
      externalId: "#1",
      sourceUrl: "https://tracker.test/1",
      title: "Undo a cell edit",
      workItemType: "Story",
      state: "Active",
      stateDone: false,
      assignedTo: "Maya Chen",
    });

    await sync();

    expect(titles(sourceItems.getSourceItems())).toEqual([
      ["STORY-1", "Undo any cell edit"],
      ["TASK-1", "Fix the paste"],
    ]);
  });

  it("adds and updates what a check reports, and removes nothing", async () => {
    const { sourceItems, sync } = await load();
    await sync();

    await sync({ changedSince: true });

    expect(titles(sourceItems.getSourceItems())).toEqual([
      ["STORY-1", "Undo every cell edit"],
      ["SUB-1", "Write the test"],
      ["TASK-1", "Fix the paste"],
    ]);
  });

  it("keeps them out of Undo and through a reload", async () => {
    const { localStore, sourceItems, sync } = await load();
    await sync({ refresh: true });
    const task = localStore
      .snapshot()
      .workItems.find((item) => item.sourceId === "TASK-1")!;
    const undoToken = localStore.archiveWorkItem(task._id)!;
    await sync({ refresh: true });

    expect(localStore.undo(undoToken)).toBe("restored");

    const afterUndo = sourceItems.getSourceItems();
    expect(titles(afterUndo)).toEqual([
      ["STORY-1", "Undo any cell edit"],
      ["TASK-1", "Fix the paste"],
    ]);
    vi.resetModules();
    const reloaded = await import("@/lib/source-items");
    expect(reloaded.getSourceItems()).toEqual(afterUndo);
  });

  /** SUB-1 in the backlog, as an earlier sync brought it in. */
  function importSub(
    localStore: Awaited<ReturnType<typeof load>>["localStore"],
    connectionId: string,
  ) {
    localStore.importSyncedWorkItems([
      {
        id: "candidate-sub",
        source: "tracker",
        connectionId,
        connectionLabel: "Work",
        tenantLabel: "Acme",
        sourceId: "SUB-1",
        externalId: "#3",
        title: "Write the test",
        workItemType: "Task",
        state: "Active",
        remainingEstimateHours: 4,
        selected: true,
        pushedAt: 1,
      },
    ]);
    const find = () =>
      localStore.snapshot().workItems.find((item) => item.sourceId === "SUB-1");
    return find;
  }

  // The sync reports SUB-1, done with nothing left, only as TASK-1's child.
  it("archives a backlog item a manual sync reports as a context item as missing from sync, without taking its values (#369)", async () => {
    const { localStore, connectionId, sync } = await load();
    const sub = importSub(localStore, connectionId);

    await sync();

    expect(sub()).toMatchObject({
      status: "archived",
      archivedByMissingSync: true,
      remainingEstimateHours: 4,
    });
  });

  it("keeps a backlog item reported as a context item when Keep when missing from sync is on", async () => {
    const { localStore, connectionId, sync } = await load();
    const sub = importSub(localStore, connectionId);
    localStore.updateWorkItem(sub()!._id, { keepWhenMissingFromSync: true });

    await sync();

    expect(sub()).toMatchObject({ status: "active" });
  });

  it("archives nothing with a one-item refresh, which can't tell a context item", async () => {
    const { appApi, localStore, connectionId } = await load();
    const sub = importSub(localStore, connectionId);

    await appApi.syncBacklogConnection("tracker", connectionId, {
      refresh: true,
      sourceId: "TASK-1",
    });

    expect(sub()).toMatchObject({ status: "active" });
  });

  it("brings the item back once a sync reports it as a candidate again", async () => {
    const { localStore, connectionId, sync } = await load();
    const sub = importSub(localStore, connectionId);
    await sync();

    (globalThis as { __subInScope?: boolean }).__subInScope = true;
    try {
      await sync({ refresh: true });
    } finally {
      delete (globalThis as { __subInScope?: boolean }).__subInScope;
    }

    expect(sub()).toMatchObject({
      status: "active",
      archivedByMissingSync: false,
    });
  });

  it("go away with their connection", async () => {
    const { appApi, sourceItems, connectionId, sync } = await load();
    await sync();

    await appApi.deletePluginConnection("tracker", connectionId);

    expect(sourceItems.getSourceItems()).toEqual([]);
  });
});
