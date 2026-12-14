// @vitest-environment jsdom
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { installDomShims } from "@/test-support/dom";

/*
 * A refresh of named items (#1087) never overlaps another sync of the same
 * items: it waits for one that runs, and a refresh of the whole connection
 * waits for it in turn, so an older answer never lands over a newer one.
 */

const { syncBacklogConnection, getPluginsOverview } = vi.hoisted(() => ({
  syncBacklogConnection: vi.fn(),
  getPluginsOverview: vi.fn(),
}));
vi.mock("@/lib/app-api", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  syncBacklogConnection,
  getPluginsOverview,
}));

const plugin = {
  id: "azure_devops",
  version: "1.0.0",
  apiVersion: 3,
  displayName: "Azure DevOps",
  iconSvg: "<svg />",
  entrypoint: "plugin.js",
  capabilities: { connector: {} },
  connectionFields: [],
};
const overview = {
  pluginsEnabled: true,
  plugins: [plugin],
  connectionGroups: [
    {
      plugin,
      enabled: true,
      connections: [
        {
          id: "ado-1",
          pluginId: "azure_devops",
          label: "Contoso boards",
          tenantLabel: "Contoso",
          autoSync: true,
          autoSyncIntervalMinutes: 15,
          connectedAt: 1,
          pendingImportCount: 0,
          selectedImportCount: 0,
          configSummary: {},
          editableValues: {},
        },
      ],
    },
  ],
  totalPendingImportCount: 0,
  totalSelectedImportCount: 0,
};

beforeAll(async () => {
  installDomShims();
  // Transforms the modules once, outside the first test's time limit.
  await import("@/features/backlog/backlog-refresh-workflow");
  await import("@/lib/item-refresh");
}, 30_000);

beforeEach(() => {
  vi.resetModules();
  syncBacklogConnection.mockReset();
  syncBacklogConnection.mockResolvedValue({ items: [], doneItems: [] });
  getPluginsOverview.mockReset();
  getPluginsOverview.mockResolvedValue(overview);
});

async function setup() {
  const { localStore } = await import("@/lib/local-store");
  const { refreshItems } = await import("@/lib/item-refresh");
  const { startBacklogSync } = await import("@/lib/backlog-sync-status");
  const { refreshBacklog } =
    await import("@/features/backlog/backlog-refresh-workflow");
  localStore.importSyncedWorkItems(
    ["42", "43"].map((sourceId) => ({
      id: `connector-${sourceId}`,
      source: "azure_devops",
      connectionId: "ado-1",
      connectionLabel: "Contoso boards",
      tenantLabel: "Contoso",
      sourceId,
      externalId: sourceId,
      title: `Item ${sourceId}`,
      workItemType: "Task",
      state: "Active",
      selected: true,
      pushedAt: 1,
    })),
  );
  const item = (sourceId: string) =>
    localStore
      .snapshot()
      .workItems.find((entry) => entry.sourceId === sourceId)!;
  const running = (status: { sourceId?: string; sourceIds?: string[] }) =>
    startBacklogSync({
      pluginId: "azure_devops",
      connectionId: "ado-1",
      trigger: "auto",
      ...status,
    });
  return { refreshItems, refreshBacklog, item, running, startBacklogSync };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

it("waits for a sync of the whole connection that started first, then reads", async () => {
  const { refreshItems, item, running } = await setup();
  const finish = running({});

  const refresh = refreshItems([{ item: item("42"), tree: false }]);
  await settle();
  expect(syncBacklogConnection).not.toHaveBeenCalled();
  finish();
  await refresh;

  expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
});

it("waits for an upload of one of its items on its way, and not for another item's", async () => {
  const { refreshItems, item, running } = await setup();
  const otherUpload = running({ sourceId: "43" });
  const upload = running({ sourceId: "42" });

  const refresh = refreshItems([{ item: item("42"), tree: false }]);
  await settle();
  expect(syncBacklogConnection).not.toHaveBeenCalled();
  upload();
  await refresh;

  expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
  otherUpload();
});

it("makes a refresh of the whole connection that starts after it wait for its answer", async () => {
  const { refreshItems, refreshBacklog, item } = await setup();
  let answer!: () => void;
  syncBacklogConnection.mockImplementationOnce(async () => {
    const { startBacklogSync } = await import("@/lib/backlog-sync-status");
    const finish = startBacklogSync({
      pluginId: "azure_devops",
      connectionId: "ado-1",
      sourceIds: ["42"],
      trigger: "manual",
    });
    await new Promise<void>((resolve) => (answer = resolve));
    finish();
    return { items: [], doneItems: [] };
  });

  const named = refreshItems([{ item: item("42"), tree: false }]);
  await settle();
  const whole = refreshBacklog();
  await settle();
  expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
  answer();
  await Promise.all([named, whole]);

  expect(syncBacklogConnection).toHaveBeenCalledTimes(2);
  expect(syncBacklogConnection.mock.calls[1]![2]).toEqual({
    refresh: true,
    trigger: "manual",
  });
});

it("makes a second refresh of the same items wait for the first", async () => {
  const { refreshItems, item, running } = await setup();
  const first = running({ sourceIds: ["43", "42"] });

  const second = refreshItems([{ item: item("42"), tree: false }]);
  await settle();
  expect(syncBacklogConnection).not.toHaveBeenCalled();
  first();
  await second;

  expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
});

it("starts one read at a time when two refreshes waiting on the same sync wake together", async () => {
  const { refreshItems, item, running, startBacklogSync } = await setup();
  // As the real call: the read shows as running the moment it is asked for.
  const answers: (() => void)[] = [];
  syncBacklogConnection.mockImplementation(
    (
      pluginId: string,
      connectionId: string,
      input: { sourceIds: string[] },
    ) => {
      const finish = startBacklogSync({
        pluginId,
        connectionId,
        sourceIds: input.sourceIds,
        trigger: "manual",
      });
      return new Promise((resolve) =>
        answers.push(() => {
          finish();
          resolve({ items: [], doneItems: [] });
        }),
      );
    },
  );
  const whole = running({});

  const first = refreshItems([{ item: item("42"), tree: false }]);
  const second = refreshItems([{ item: item("42"), tree: false }]);
  await settle();
  whole();
  await settle();
  expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
  answers.shift()!();
  await settle();
  expect(syncBacklogConnection).toHaveBeenCalledTimes(2);
  answers.shift()!();
  await Promise.all([first, second]);
});
