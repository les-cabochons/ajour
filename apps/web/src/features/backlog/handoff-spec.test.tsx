// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type {
  BacklogImportCandidate,
  PluginsOverview,
  ProcessProfile,
} from "@ajour/shared";
import { handoffTemplateDefaults } from "@ajour/shared/handoff-templates";
import { Toaster } from "@/components/ui/toast";
import * as agentProcess from "@/features/agents/agent-process";
import { useProcessReading } from "@/features/backlog/use-process-reading";
import { useLocalState } from "@/lib/local-hooks";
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
  getHandoffTemplates: vi.fn(),
  getProjectStartIn: vi.fn(),
  listHandoffs: vi.fn(),
  listItemWorktrees: vi.fn(),
  listRepositoryBranches: vi.fn(),
  listRepositoryFolders: vi.fn(),
  startHandoff: vi.fn(),
}));

vi.mock("@/features/agents/agent-process", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/features/agents/agent-process")>();
  return { ...actual, readAgentProcess: vi.fn() };
});
let actualReadAgentProcess: typeof agentProcess.readAgentProcess;

beforeAll(async () => {
  installDomShims();
  actualReadAgentProcess = (
    await vi.importActual<typeof import("@/features/agents/agent-process")>(
      "@/features/agents/agent-process",
    )
  ).readAgentProcess;
});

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
  vi.mocked(agentProcess.readAgentProcess).mockImplementation(
    actualReadAgentProcess,
  );
  vi.mocked(api.getHandoffTemplates).mockResolvedValue(
    handoffTemplateDefaults(),
  );
  vi.mocked(api.listItemWorktrees).mockResolvedValue([]);
  vi.mocked(api.listRepositoryBranches).mockResolvedValue({
    current: "main",
    source: "origin/main",
    branches: [{ name: "origin/main", remote: true, default: true }],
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

/** A page that reads the process, as Backlog and the item page do. */
function ReadsProcess() {
  const state = useLocalState();
  useProcessReading(state, new Map());
  return null;
}

async function renderHost({ page = false } = {}) {
  await renderRoutes({
    routes: {
      "/": () => (
        <>
          {page ? <ReadsProcess /> : null}
          <HandoffHost />
          <Toaster />
        </>
      ),
    },
  });
}

/** The Spec set's prompt lists the spec's open items. */
function listSpecItems(extra: Record<string, string> = {}) {
  vi.mocked(api.getHandoffTemplates).mockResolvedValue({
    ...handoffTemplateDefaults(),
    spec: { prompt: "Plan {{item.key}}\n{{spec.items}}", ...extra },
  });
}

const SPEC_ITEMS =
  "Plan #1\n1. #2 Lay out the grid https://github.com/acme/site/issues/2\n2. #3 Drag entries https://github.com/acme/site/issues/3";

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

it("asks again before a spec's open items first go to a tool, once", async () => {
  listSpecItems();
  await renderHost();
  act(() => requestHandoff({ itemId: idOf("1"), toolKey: "agent-handoff:t3" }));
  const notice = await screen.findByRole("alertdialog");
  expect(notice.textContent).toContain(
    "T3 Code receives this spec's title, description and link, and the keys, titles and links of its open items, as its templates list them",
  );
  expect(api.startHandoff).not.toHaveBeenCalled();
  fireEvent.click(within(notice).getByRole("button", { name: "Hand off" }));
  await screen.findByText("Handed off to T3 Code");
  // The next spec hand off asks nothing.
  act(() => requestHandoff({ itemId: idOf("1"), toolKey: "agent-handoff:t3" }));
  await act(async () => {});
  await vi.waitFor(() => expect(api.startHandoff).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("asks before a spec's open items go out in its title, not only its prompt", async () => {
  vi.mocked(api.getHandoffTemplates).mockResolvedValue({
    ...handoffTemplateDefaults(),
    spec: { title: "{{item.key}} {{spec.items}}" },
  });
  await renderHost();
  act(() => requestHandoff({ itemId: idOf("1"), toolKey: "agent-handoff:t3" }));
  const notice = await screen.findByRole("alertdialog");
  expect(notice.textContent).toContain(
    "the keys, titles and links of its open items",
  );
  expect(api.startHandoff).not.toHaveBeenCalled();
});

/**
 * The local API refuses a start that sends a spec's open items without the
 * user's consent, as `Handoffs.start` does.
 */
function refuseSpecItemsWithoutConsent() {
  vi.mocked(api.startHandoff).mockImplementation(async (input) => {
    if (input.spec?.items.length && !input.specItemsConsent)
      throw new api.AppApiError(
        "Hand off sends this spec's open items to T3 Code. Agree to send them first.",
        409,
        undefined,
        {
          error:
            "Hand off sends this spec's open items to T3 Code. Agree to send them first.",
          specItemsConsent: true,
        },
      );
    return handoffRecord({
      id: `started-${input.workItemId}`,
      workItemId: input.workItemId,
      projectId: input.projectId,
    });
  });
}

it("asks at the start when the spec gained an open item while Start in was asked", async () => {
  listSpecItems();
  refuseSpecItemsWithoutConsent();
  vi.mocked(api.getProjectStartIn).mockResolvedValue({ settings: "ask" });
  // No open item when the hand off is asked: nothing to agree to yet.
  act(() =>
    localStore.importSyncedWorkItems([
      issue("2", "Lay out the grid", { parentSourceId: "1", state: "Closed" }),
      issue("3", "Drag entries", { parentSourceId: "1", state: "Closed" }),
    ]),
  );
  await renderHost();
  act(() => requestHandoff({ itemId: idOf("1"), toolKey: "agent-handoff:t3" }));
  const dialog = await screen.findByRole("dialog", {
    name: "Hand off to T3 Code",
  });
  await within(dialog).findByRole("option", { name: /origin\/main/ });
  // The spec gains an open item while the dialog waits.
  act(() =>
    localStore.importSyncedWorkItems([
      issue("2", "Lay out the grid", { parentSourceId: "1" }),
    ]),
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Hand off" }));
  const notice = await screen.findByRole("alertdialog");
  expect(notice.textContent).toContain(
    "the keys, titles and links of its open items",
  );
  expect(api.startHandoff).toHaveBeenCalledTimes(1);
  expect(api.startHandoff).not.toHaveBeenCalledWith(
    expect.objectContaining({ specItemsConsent: true }),
  );
  fireEvent.click(within(notice).getByRole("button", { name: "Hand off" }));
  await screen.findByText("Handed off to T3 Code");
  // The same start again, its place kept, now with the user's consent.
  expect(api.startHandoff).toHaveBeenLastCalledWith(
    expect.objectContaining({
      specItemsConsent: true,
      startIn: expect.objectContaining({ kind: expect.any(String) }),
      spec: { items: [expect.objectContaining({ key: "#2" })] },
    }),
  );
});

it("asks at the start when the first read of the spec's process failed and the next one worked", async () => {
  listSpecItems();
  refuseSpecItemsWithoutConsent();
  vi.mocked(agentProcess.readAgentProcess).mockRejectedValueOnce(
    new Error("offline"),
  );
  await renderHost();
  act(() => requestHandoff({ itemId: idOf("1"), toolKey: "agent-handoff:t3" }));
  const notice = await screen.findByRole("alertdialog");
  expect(notice.textContent).toContain(
    "the keys, titles and links of its open items",
  );
  fireEvent.click(within(notice).getByRole("button", { name: "Hand off" }));
  await screen.findByText("Handed off to T3 Code");
  expect(api.startHandoff).toHaveBeenLastCalledWith(
    expect.objectContaining({ specItemsConsent: true }),
  );
  // Agreed once, the next spec hand off says so from the start.
  act(() => requestHandoff({ itemId: idOf("1"), toolKey: "agent-handoff:t3" }));
  await vi.waitFor(() => expect(api.startHandoff).toHaveBeenCalledTimes(3));
  expect(api.startHandoff).toHaveBeenLastCalledWith(
    expect.objectContaining({ specItemsConsent: true }),
  );
});

/** Storage that saves nothing, as a full or blocked one. */
function failStorage() {
  return vi
    .spyOn(window.localStorage, "setItem")
    .mockImplementation((key: string) => {
      if (key === "ajour.handoff-notices")
        throw new DOMException("Full", "QuotaExceededError");
    });
}

it("carries the user's consent on the start when storage can't save it", async () => {
  listSpecItems();
  refuseSpecItemsWithoutConsent();
  const storage = failStorage();
  try {
    await renderHost();
    act(() =>
      requestHandoff({ itemId: idOf("1"), toolKey: "agent-handoff:t3" }),
    );
    const notice = await screen.findByRole("alertdialog");
    fireEvent.click(within(notice).getByRole("button", { name: "Hand off" }));
    await screen.findByText("Handed off to T3 Code");
    expect(api.startHandoff).toHaveBeenCalledTimes(1);
    expect(api.startHandoff).toHaveBeenCalledWith(
      expect.objectContaining({ specItemsConsent: true }),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
  } finally {
    storage.mockRestore();
  }
});

it("carries the consent the refused start asked for on its rerun when storage can't save it", async () => {
  listSpecItems();
  refuseSpecItemsWithoutConsent();
  const storage = failStorage();
  // The first read fails, so the notice comes from the refused start.
  vi.mocked(agentProcess.readAgentProcess).mockRejectedValueOnce(
    new Error("offline"),
  );
  try {
    await renderHost();
    act(() =>
      requestHandoff({ itemId: idOf("1"), toolKey: "agent-handoff:t3" }),
    );
    const notice = await screen.findByRole("alertdialog");
    fireEvent.click(within(notice).getByRole("button", { name: "Hand off" }));
    await screen.findByText("Handed off to T3 Code");
    expect(api.startHandoff).toHaveBeenLastCalledWith(
      expect.objectContaining({ specItemsConsent: true }),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
  } finally {
    storage.mockRestore();
  }
});

it("doesn't ask again for a spec whose prompt lists none of its items", async () => {
  await renderHost();
  act(() => requestHandoff({ itemId: idOf("1"), toolKey: "agent-handoff:t3" }));
  await screen.findByText("Handed off to T3 Code");
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("shows a first notice that names a spec's items only when they go", async () => {
  window.localStorage.removeItem("ajour.handoff-notices");
  await renderHost();
  act(() => requestHandoff({ itemId: idOf("2"), toolKey: "agent-handoff:t3" }));
  const notice = await screen.findByRole("alertdialog");
  expect(notice.textContent).toContain(
    "T3 Code receives this item's title, description and link, and sends them to its model provider.",
  );
  expect(notice.textContent).not.toContain("open items");
});

// Before any test mounts a page: the page's reading outlives it.
it("refuses a spec's hand off when its process can't be read and no page has it", async () => {
  vi.mocked(agentProcess.readAgentProcess).mockRejectedValue(
    new Error("offline"),
  );
  await renderHost();
  act(() => requestHandoff({ itemId: idOf("1"), toolKey: "agent-handoff:t3" }));
  expect(
    await screen.findAllByText("Couldn't read this spec's process. Try again."),
  ).not.toHaveLength(0);
  expect(api.startHandoff).not.toHaveBeenCalled();
});

it("hands off a spec with the page's reading when its own read fails", async () => {
  vi.mocked(agentProcess.readAgentProcess).mockRejectedValue(
    new Error("offline"),
  );
  await renderHost({ page: true });
  act(() => requestHandoff({ itemId: idOf("1"), toolKey: "agent-handoff:t3" }));
  await screen.findByText("Handed off to T3 Code");
  expect(api.startHandoff).toHaveBeenCalledWith(
    expect.objectContaining({
      profilePrompt: "/implement-spec {{item.url}}",
      spec: { items: [expect.anything(), expect.anything()] },
    }),
  );
});

it("previews a spec's Spec set in Review prompt", async () => {
  window.localStorage.setItem(
    "ajour.handoff-notices",
    JSON.stringify(["agent-handoff:t3", "spec-items-v1:agent-handoff:t3"]),
  );
  listSpecItems();
  await renderHost();
  act(() =>
    requestHandoff({
      itemId: idOf("1"),
      toolKey: "agent-handoff:t3",
      review: true,
    }),
  );
  const dialog = await screen.findByRole("dialog");
  await vi.waitFor(() =>
    expect(
      (within(dialog).getByRole("textbox") as HTMLTextAreaElement).value,
    ).toBe(SPEC_ITEMS),
  );
});

it("keeps the need to agree with Review prompt's edited text that began listing the spec's items", async () => {
  window.localStorage.setItem(
    "ajour.handoff-notices",
    JSON.stringify(["agent-handoff:t3", "spec-items-v1:agent-handoff:t3"]),
  );
  listSpecItems();
  await renderHost();
  act(() =>
    requestHandoff({
      itemId: idOf("1"),
      toolKey: "agent-handoff:t3",
      review: true,
    }),
  );
  const dialog = await screen.findByRole("dialog");
  const prompt = within(dialog).getByRole("textbox") as HTMLTextAreaElement;
  await vi.waitFor(() => expect(prompt.value).toBe(SPEC_ITEMS));
  fireEvent.change(prompt, { target: { value: `${SPEC_ITEMS}\nGo.` } });
  // The spec's items close while the dialog is open: the text still lists
  // them.
  act(() =>
    localStore.importSyncedWorkItems([
      issue("2", "Lay out the grid", { parentSourceId: "1", state: "Closed" }),
      issue("3", "Drag entries", { parentSourceId: "1", state: "Closed" }),
    ]),
  );
  const start = within(dialog).getByRole("button", { name: "Start" });
  await vi.waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));
  fireEvent.click(start);
  await screen.findByText("Handed off to T3 Code");
  expect(api.startHandoff).toHaveBeenCalledWith(
    expect.objectContaining({
      promptOverride: `${SPEC_ITEMS}\nGo.`,
      promptOverrideSendsSpecItems: true,
      specItemsConsent: true,
    }),
  );
});

it("names a spec's Spec branch in the Ask each time dialog", async () => {
  window.localStorage.setItem(
    "ajour.handoff-notices",
    JSON.stringify(["agent-handoff:t3", "spec-items-v1:agent-handoff:t3"]),
  );
  listSpecItems({ branch: "spec/{{item.title|slug}}" });
  vi.mocked(api.getProjectStartIn).mockResolvedValue({ settings: "ask" });
  await renderHost();
  act(() => requestHandoff({ itemId: idOf("1"), toolKey: "agent-handoff:t3" }));
  const dialog = await screen.findByRole("dialog", {
    name: "Hand off to T3 Code",
  });
  await within(dialog).findByRole("option", { name: /origin\/main/ });
  const summary = () =>
    document.getElementById(
      within(dialog)
        .getByRole("button", { name: "Hand off" })
        .getAttribute("aria-describedby")!,
    )!.textContent;
  await vi.waitFor(() =>
    expect(summary()).toBe("New branch spec/week-grid from origin/main"),
  );
});
