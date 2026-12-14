// @vitest-environment jsdom
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type {
  BacklogImportCandidate,
  PluginsOverview,
  ProcessProfile,
} from "@ajour/shared";
import { Toaster } from "@/components/ui/toast";
import * as api from "@/lib/app-api";
import { cachePluginsOverview } from "@/lib/app-api";
import { setHandoffs } from "@/lib/handoffs";
import { localStore } from "@/lib/local-store";
import { installDomShims, renderRoutes } from "@/test-support/dom";
import { HandoffHost } from "./handoff-workflow";
import { requestHandoff } from "./handoff-request";
import {
  handoffOverview,
  handoffRecord,
} from "../../../tests/fixtures/handoffs";

/*
 * Handing off a spec (#1088), through the one hand-off host: a spec's start
 * sends its profile's spec prompt and its open items, an item's start its
 * item prompt, and an item under a spec whose thread works says so quietly.
 */

vi.mock("@/lib/app-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-api")>()),
  getProjectStartIn: vi.fn(),
  listHandoffs: vi.fn(),
  listRepositoryFolders: vi.fn(),
  startHandoff: vi.fn(),
}));

beforeAll(installDomShims);

const skills: ProcessProfile = {
  id: "matt-pocock-skills",
  name: "Matt Pocock skills",
  spec: { treeTop: true },
  with: [],
  stateBuckets: { Closed: "done" },
  handoffPrompts: {
    spec: "/implement-spec {{item.url}}",
    item: "/implement {{item.url}}",
  },
};

function issue(
  number: string,
  title: string,
  extra: Partial<BacklogImportCandidate> = {},
): BacklogImportCandidate {
  return {
    id: `candidate-${number}`,
    source: "github",
    connectionId: "github-spec",
    connectionLabel: "Work GitHub",
    tenantLabel: "GitHub",
    sourceId: number,
    externalId: `#${number}`,
    sourceUrl: `https://github.com/acme/site/issues/${number}`,
    title,
    workItemType: "Issue",
    state: "Open",
    selected: true,
    pushedAt: 1,
    ...extra,
  };
}

const github = {
  id: "github",
  displayName: "GitHub",
  capabilities: { connector: { processProfiles: [skills] } },
};

function overview(): PluginsOverview {
  const handoff = handoffOverview();
  return {
    ...handoff,
    plugins: [...handoff.plugins, github],
    connectionGroups: [
      ...handoff.connectionGroups,
      {
        plugin: github,
        enabled: true,
        connections: [{ id: "github-spec", label: "Work GitHub" }],
      },
    ],
  } as unknown as PluginsOverview;
}

let projectId = "";
const idOf = (sourceId: string) =>
  localStore
    .snapshot()
    .workItems.find(
      (item) =>
        item.sourceConnectionId === "github-spec" && item.sourceId === sourceId,
    )!._id;

beforeEach(() => {
  // A first hand off per tool asks first; this device already answered.
  window.localStorage.setItem(
    "ajour.handoff-notices",
    JSON.stringify(["agent-handoff:t3"]),
  );
  window.ajourDesktop = { chooseFolder: vi.fn() };
  cachePluginsOverview(overview());
  setHandoffs([]);
  act(() => {
    localStore.addProject({ name: "Site", color: "#336699" });
    localStore.importSyncedWorkItems([
      issue("1", "Week grid"),
      issue("2", "Lay out the grid", { parentSourceId: "1" }),
      issue("3", "Drag entries", { parentSourceId: "1" }),
      issue("4", "Pick the colours", { parentSourceId: "1", state: "Closed" }),
    ]);
    localStore.setProcessSettings("github-spec", {
      profileIds: ["matt-pocock-skills"],
    });
  });
  projectId = localStore
    .snapshot()
    .projects.find((project) => project.name === "Site")!._id;
  act(() => {
    for (const sourceId of ["1", "2", "3", "4"])
      localStore.updateWorkItem(idOf(sourceId), { projectId });
  });
  vi.mocked(api.listHandoffs).mockResolvedValue([]);
  vi.mocked(api.getProjectStartIn).mockResolvedValue({ settings: "main" });
  vi.mocked(api.listRepositoryFolders).mockResolvedValue([
    { id: "folder-1", projectId, name: "site", path: "C:\\work\\site" },
  ]);
  vi.mocked(api.startHandoff).mockImplementation(async (input) =>
    handoffRecord({
      id: `started-${input.workItemId}`,
      workItemId: input.workItemId,
      projectId: input.projectId,
    }),
  );
});

afterEach(() => {
  cleanup();
  localStore.setProcessSettings("github-spec", undefined);
  delete window.ajourDesktop;
  vi.resetAllMocks();
});

async function renderHost() {
  await renderRoutes({
    routes: {
      "/": () => (
        <>
          <HandoffHost />
          <Toaster />
        </>
      ),
    },
  });
}

it("hands off a spec with its profile's spec prompt and its open items in order", async () => {
  await renderHost();
  act(() => requestHandoff({ itemId: idOf("1"), toolKey: "agent-handoff:t3" }));
  await screen.findByText("Handed off to T3 Code");
  expect(api.startHandoff).toHaveBeenCalledWith(
    expect.objectContaining({
      workItemId: idOf("1"),
      profilePrompt: "/implement-spec {{item.url}}",
      spec: {
        items: [
          {
            key: "#2",
            title: "Lay out the grid",
            url: "https://github.com/acme/site/issues/2",
          },
          {
            key: "#3",
            title: "Drag entries",
            url: "https://github.com/acme/site/issues/3",
          },
        ],
      },
    }),
  );
});

it("hands off an item under a working spec with a quiet line, never a block", async () => {
  setHandoffs([
    handoffRecord({ id: "spec-thread", workItemId: idOf("1"), projectId }),
  ]);
  await renderHost();
  act(() => requestHandoff({ itemId: idOf("2"), toolKey: "agent-handoff:t3" }));
  await screen.findByText("Handed off to T3 Code");
  expect(
    await screen.findByText("Its spec, Week grid, has a thread working too."),
  ).toBeTruthy();
  expect(api.startHandoff).toHaveBeenCalledWith(
    expect.objectContaining({
      workItemId: idOf("2"),
      profilePrompt: "/implement {{item.url}}",
    }),
  );
  expect(api.startHandoff).not.toHaveBeenCalledWith(
    expect.objectContaining({ spec: expect.anything() }),
  );
  // Nothing asked first: no confirmation stood in the way.
  expect(screen.queryByRole("alertdialog")).toBeNull();
});
