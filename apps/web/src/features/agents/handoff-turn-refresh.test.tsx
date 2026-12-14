// @vitest-environment jsdom
import type { Handoff } from "@ajour/shared/handoffs";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { installDomShims } from "@/test-support/dom";
import { handoffRecord } from "../../../tests/fixtures/handoffs";

const {
  syncBacklogConnection,
  getCachedPluginsOverview,
  getPluginsOverview,
  fetchPluginsOverview,
} = vi.hoisted(() => ({
  syncBacklogConnection: vi.fn(),
  getCachedPluginsOverview: vi.fn(),
  getPluginsOverview: vi.fn(),
  fetchPluginsOverview: vi.fn(),
}));
vi.mock("@/lib/app-api", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  syncBacklogConnection,
  getCachedPluginsOverview,
  getPluginsOverview,
  fetchPluginsOverview,
  listHandoffs: vi.fn(async () => []),
}));

const featurePbiTask = {
  id: "feature-pbi-task",
  name: "Feature → PBI → Task",
  spec: { itemTypes: ["Feature"], showAs: "Feature" },
  levels: { subitemTypes: ["Task"] },
  with: [],
};

function overview() {
  const plugin = {
    id: "azure_devops",
    version: "1.0.0",
    apiVersion: 3,
    displayName: "Azure DevOps",
    iconSvg: "<svg />",
    entrypoint: "plugin.js",
    capabilities: { connector: { processProfiles: [featurePbiTask] } },
    connectionFields: [],
  };
  return {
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
}

const adoItem = (
  sourceId: string,
  title: string,
  workItemType: string,
  extra: Record<string, unknown> = {},
) => ({
  id: `connector-${sourceId}`,
  source: "azure_devops",
  connectionId: "ado-1",
  connectionLabel: "Contoso boards",
  tenantLabel: "Contoso",
  sourceId,
  externalId: sourceId,
  title,
  projectName: "Billing",
  workItemType,
  state: "Active",
  selected: true,
  pushedAt: 1,
  ...extra,
});

beforeAll(async () => {
  installDomShims();
  // Transforms the modules once, outside the first test's time limit.
  await import("@/features/agents/handoff-turn-refresh");
  await import("@/lib/local-store");
}, 30_000);

beforeEach(() => {
  vi.resetModules();
  // The store keeps its items between tests otherwise.
  window.localStorage.clear();
  syncBacklogConnection.mockReset();
  syncBacklogConnection.mockResolvedValue({ items: [], doneItems: [] });
  current = overview();
  // The cached overview stays as the window first read it; the API answers
  // with the connection as it is now. Two overlapping cached reads may both
  // answer with the cache, as `getPluginsOverview` does.
  getCachedPluginsOverview.mockReturnValue(overview());
  getPluginsOverview.mockReset();
  getPluginsOverview.mockImplementation(async () => overview());
  fetchPluginsOverview.mockReset();
  fetchPluginsOverview.mockImplementation(async () => current);
});

let current = overview();

/** Changes the connection as the API now has it. */
const connectionNow = (changes: Record<string, unknown>) => {
  current = overview();
  Object.assign(current.connectionGroups[0]!.connections[0]!, changes);
};

afterEach(() => {
  cleanup();
});

/**
 * A Feature "Invoice export" with a PBI "Export CSV" and its Task "Write
 * parser"; a PBI "Loose end" in no spec; the refresh mounted.
 */
async function setup(extraItems: ReturnType<typeof adoItem>[] = []) {
  const { localStore } = await import("@/lib/local-store");
  const { setHandoffs } = await import("@/lib/handoffs");
  const { RefreshesSpecsAfterTurns } =
    await import("@/features/agents/handoff-turn-refresh");
  localStore.importSyncedWorkItems([
    adoItem("100", "Invoice export", "Feature"),
    adoItem("101", "Export CSV", "Product Backlog Item", {
      parentSourceId: "100",
    }),
    adoItem("103", "Write parser", "Task", { parentSourceId: "101" }),
    adoItem("300", "Loose end", "Product Backlog Item"),
    ...extraItems,
  ]);
  localStore.setProcessSettings("ado-1", { profileIds: ["feature-pbi-task"] });
  const idOf = (title: string) =>
    localStore.snapshot().workItems.find((item) => item.title === title)!._id;
  render(<RefreshesSpecsAfterTurns />);
  const handoffs = (records: Handoff[]) => act(() => setHandoffs(records));
  /** A handoff on `title` whose turn ends now. */
  const turnEnds = (title: string, id = "a") => {
    const working = handoffRecord({
      id,
      workItemId: idOf(title),
      state: "working",
    });
    handoffs([working]);
    handoffs([{ ...working, state: "ready" }]);
  };
  return { idOf, handoffs, turnEnds };
}

it("refreshes the handed-off item's spec with its tree when a turn ends", async () => {
  const { idOf, handoffs } = await setup();
  const working = handoffRecord({
    workItemId: idOf("Write parser"),
    state: "working",
  });

  handoffs([working]);
  expect(syncBacklogConnection).not.toHaveBeenCalled();
  handoffs([{ ...working, state: "ready", changedAt: 3_000 }]);

  await waitFor(() =>
    expect(syncBacklogConnection).toHaveBeenCalledWith(
      "azure_devops",
      "ado-1",
      { trigger: "auto", refresh: true, sourceIds: ["100", "101", "103"] },
    ),
  );
  expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
});

it.each(["needs-you", "done", "failed"] as const)(
  "refreshes when a turn ends in %s",
  async (state) => {
    const { idOf, handoffs } = await setup();
    const working = handoffRecord({
      workItemId: idOf("Invoice export"),
      state: "working",
    });

    handoffs([working]);
    handoffs([{ ...working, state }]);

    await waitFor(() => expect(syncBacklogConnection).toHaveBeenCalledTimes(1));
  },
);

it("refreshes only the item when it is in no spec", async () => {
  const { idOf, handoffs } = await setup();
  const working = handoffRecord({
    workItemId: idOf("Loose end"),
    state: "working",
  });

  handoffs([working]);
  handoffs([{ ...working, state: "needs-you" }]);

  await waitFor(() =>
    expect(syncBacklogConnection).toHaveBeenCalledWith(
      "azure_devops",
      "ado-1",
      { trigger: "auto", refresh: true, sourceIds: ["300"] },
    ),
  );
});

it("refreshes nothing for a handoff first seen stopped, one that keeps working, or a lost thread", async () => {
  const { idOf, handoffs } = await setup();
  const record = handoffRecord({ workItemId: idOf("Export CSV") });

  handoffs([{ ...record, id: "a", state: "ready" }]);
  handoffs([
    { ...record, id: "a", state: "ready", checkedAt: 9_000 },
    { ...record, id: "b", state: "working" },
  ]);
  handoffs([
    { ...record, id: "a", state: "ready" },
    { ...record, id: "b", state: "working", checkedAt: 9_000 },
  ]);
  handoffs([
    { ...record, id: "a", state: "ready" },
    { ...record, id: "b", state: "gone" },
  ]);

  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(syncBacklogConnection).not.toHaveBeenCalled();
});

it("refreshes nothing for a review handoff, whose item is a pull request", async () => {
  const { handoffs } = await setup();
  const review = handoffRecord({
    workItemId: "deck-review-1",
    state: "working",
    pullRequest: { key: "github:gh-1:acme/api#7", head: "abc", root: "/tmp/r" },
  });

  handoffs([review]);
  handoffs([{ ...review, state: "ready" }]);

  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(syncBacklogConnection).not.toHaveBeenCalled();
});

it("keeps one refresh of a spec on its way and one waiting, however many turns end meanwhile", async () => {
  const { idOf, handoffs } = await setup();
  const answers: (() => void)[] = [];
  syncBacklogConnection.mockImplementation(
    () =>
      new Promise((resolve) =>
        answers.push(() => resolve({ items: [], doneItems: [] })),
      ),
  );
  const working = (id: string, item: string) =>
    handoffRecord({ id, workItemId: idOf(item), state: "working" });
  const a = working("a", "Write parser");
  const b = working("b", "Export CSV");

  // Two threads in one spec stop, start, and stop again, three times over.
  for (let round = 0; round < 3; round += 1) {
    handoffs([a, b]);
    handoffs([
      { ...a, state: "needs-you" },
      { ...b, state: "ready" },
    ]);
  }
  await waitFor(() => expect(syncBacklogConnection).toHaveBeenCalledTimes(1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
  await act(async () => answers.shift()!());

  await waitFor(() => expect(syncBacklogConnection).toHaveBeenCalledTimes(2));
  await act(async () => answers.shift()!());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(syncBacklogConnection).toHaveBeenCalledTimes(2);
});

it.each([
  ["paused", { paused: { reason: "secret_rejected", message: "Update it" } }],
  ["set to sync by hand", { autoSync: false }],
  ["rate-limited", { backlogRateLimitedAt: 1 }],
  ["before its retry time", { backlogRetryAfterAt: Date.now() + 60_000 }],
])(
  "refreshes nothing on a connection %s",
  async (_name, connection: Record<string, unknown>) => {
    connectionNow(connection);
    const { idOf, handoffs } = await setup();
    const working = handoffRecord({
      workItemId: idOf("Write parser"),
      state: "working",
    });

    handoffs([working]);
    handoffs([{ ...working, state: "ready" }]);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(syncBacklogConnection).not.toHaveBeenCalled();
  },
);

const pause = () => new Promise((resolve) => setTimeout(resolve, 20));

it("reads nothing when the connection is paused while its refresh waits for another sync", async () => {
  const { turnEnds } = await setup();
  const { startBacklogSync } = await import("@/lib/backlog-sync-status");
  const whole = startBacklogSync({
    pluginId: "azure_devops",
    connectionId: "ado-1",
    trigger: "auto",
  });

  turnEnds("Write parser");
  await pause();
  connectionNow({
    paused: { reason: "secret_rejected", message: "Update it" },
  });
  await act(async () => whole());

  await pause();
  expect(syncBacklogConnection).not.toHaveBeenCalled();
});

it("checks the connection again before the refresh that waited for the one on its way", async () => {
  const { turnEnds } = await setup();
  const answers: (() => void)[] = [];
  syncBacklogConnection.mockImplementation(
    () =>
      new Promise((resolve) =>
        answers.push(() => resolve({ items: [], doneItems: [] })),
      ),
  );

  turnEnds("Write parser", "a");
  await waitFor(() => expect(syncBacklogConnection).toHaveBeenCalledTimes(1));
  turnEnds("Export CSV", "b");
  await pause();
  connectionNow({ autoSync: false });
  await act(async () => answers.shift()!());

  await pause();
  expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
});

it("stops reading a spec's tree when a batch is rate-limited", async () => {
  // A tree past the most one read names, so it takes two batches.
  const tasks = Array.from({ length: 500 }, (_, index) =>
    adoItem(`t${index}`, `Task ${index}`, "Task", { parentSourceId: "101" }),
  );
  const { turnEnds } = await setup(tasks);
  syncBacklogConnection.mockImplementationOnce(async () => {
    connectionNow({ backlogRateLimitedAt: Date.now() });
    throw new Error("Azure DevOps is rate-limiting requests.");
  });

  turnEnds("Write parser");

  await waitFor(() => expect(syncBacklogConnection).toHaveBeenCalledTimes(1));
  await pause();
  expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
});

it("still runs the waiting refresh when the one on its way fails", async () => {
  const { turnEnds } = await setup();
  let fail!: (error: Error) => void;
  syncBacklogConnection.mockImplementationOnce(
    () => new Promise((_resolve, reject) => (fail = reject)),
  );

  turnEnds("Write parser", "a");
  await waitFor(() => expect(syncBacklogConnection).toHaveBeenCalledTimes(1));
  turnEnds("Export CSV", "b");
  await pause();
  expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
  await act(async () => fail(new Error("The service is down.")));

  await waitFor(() => expect(syncBacklogConnection).toHaveBeenCalledTimes(2));
});

it("reads nothing when two checks overlap on a connection rate-limited after the window cached it", async () => {
  const { turnEnds } = await setup();
  connectionNow({ backlogRateLimitedAt: Date.now() });
  const answers: (() => void)[] = [];
  fetchPluginsOverview.mockImplementation(
    () => new Promise((resolve) => answers.push(() => resolve(current))),
  );

  turnEnds("Write parser", "a");
  turnEnds("Loose end", "b");
  await waitFor(() => expect(answers).toHaveLength(2));
  await act(async () => {
    answers.shift()!();
    answers.shift()!();
  });

  await pause();
  expect(fetchPluginsOverview).toHaveBeenCalledTimes(2);
  expect(syncBacklogConnection).not.toHaveBeenCalled();
});
