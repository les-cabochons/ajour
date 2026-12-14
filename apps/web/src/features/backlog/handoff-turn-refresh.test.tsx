// @vitest-environment jsdom
import type { Handoff } from "@ajour/shared/handoffs";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { installDomShims } from "@/test-support/dom";
import { handoffRecord } from "../../../tests/fixtures/handoffs";

const { syncBacklogConnection, getCachedPluginsOverview } = vi.hoisted(() => ({
  syncBacklogConnection: vi.fn(),
  getCachedPluginsOverview: vi.fn(),
}));
vi.mock("@/lib/app-api", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  syncBacklogConnection,
  getCachedPluginsOverview,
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
            autoSync: false,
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

beforeAll(installDomShims);

beforeEach(() => {
  vi.resetModules();
  syncBacklogConnection.mockReset();
  syncBacklogConnection.mockResolvedValue({ items: [], doneItems: [] });
  getCachedPluginsOverview.mockReturnValue(overview());
});

afterEach(() => {
  cleanup();
});

/**
 * A Feature "Invoice export" with a PBI "Export CSV" and its Task "Write
 * parser"; a PBI "Loose end" in no spec; the refresh mounted.
 */
async function setup() {
  const { localStore } = await import("@/lib/local-store");
  const { setHandoffs } = await import("@/lib/handoffs");
  const { RefreshesSpecsAfterTurns } =
    await import("@/features/backlog/handoff-turn-refresh");
  localStore.importSyncedWorkItems([
    adoItem("100", "Invoice export", "Feature"),
    adoItem("101", "Export CSV", "Product Backlog Item", {
      parentSourceId: "100",
    }),
    adoItem("103", "Write parser", "Task", { parentSourceId: "101" }),
    adoItem("300", "Loose end", "Product Backlog Item"),
  ]);
  localStore.setProcessSettings("ado-1", { profileIds: ["feature-pbi-task"] });
  const idOf = (title: string) =>
    localStore.snapshot().workItems.find((item) => item.title === title)!._id;
  render(<RefreshesSpecsAfterTurns />);
  const handoffs = (records: Handoff[]) => act(() => setHandoffs(records));
  return { idOf, handoffs };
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
