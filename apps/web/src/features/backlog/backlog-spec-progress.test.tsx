// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  BacklogImportCandidate,
  PluginsOverview,
  ProcessProfile,
} from "@ajour/shared";
import { BacklogPage } from "./backlog-page";
import { cachePluginsOverview } from "@/lib/app-api";
import { updateBacklogView } from "@/lib/backlog-view-settings";
import { localStore } from "@/lib/local-store";
import { ShortcutProvider } from "@/lib/shortcut-handlers";
import { installDomShims, renderRoutes } from "@/test-support/dom";

/** Spec progress on Group: Spec's headers (#1078). */

const undos = vi.hoisted(
  () => [] as { token: string | null; title: string; closed?: () => void }[],
);
vi.mock("@/features/feedback/undo-toast", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  offerUndo: (
    token: string | null,
    options: { title: string; onWindowClosed?: () => void },
  ) => {
    undos.push({
      token,
      title: options.title,
      closed: options.onWindowClosed,
    });
  },
}));

const skills: ProcessProfile = {
  id: "matt-pocock-skills",
  name: "Matt Pocock skills",
  spec: { treeTop: true },
  with: [],
  stateBuckets: { Open: "notStarted", Closed: "done" },
};

/** A bucket lookup from one profile, on the connection's list. */
function bucketsOf(profile: ProcessProfile) {
  return (_ref: unknown, state: string) => {
    const bucket = profile.stateBuckets?.[state];
    return bucket ? { bucket, projectOwn: false } : undefined;
  };
}

function issue(
  number: string,
  title: string,
  extra: Partial<BacklogImportCandidate> = {},
): BacklogImportCandidate {
  return {
    id: `candidate-${number}`,
    source: "github",
    connectionId: "github-1",
    connectionLabel: "Work GitHub",
    tenantLabel: "GitHub",
    sourceId: number,
    externalId: number,
    title,
    workItemType: "Issue",
    state: "Open",
    selected: true,
    pushedAt: 1,
    // GitHub reports Closed in its done category.
    ...(extra.state === "Closed" ? { stateDone: true } : {}),
    ...extra,
  };
}

const plugin = {
  id: "github",
  displayName: "GitHub",
  capabilities: {
    connector: { processProfiles: [skills], settle: true },
  },
};
const overview = {
  pluginsEnabled: true,
  plugins: [plugin],
  connectionGroups: [
    {
      plugin,
      enabled: true,
      connections: [{ id: "github-1", label: "Work GitHub" }],
    },
  ],
} as unknown as PluginsOverview;

const settleStates = vi.fn();
/** The settle writes the source took. */
const written: unknown[] = [];
/** The states each plugin lists for a settle. */
const sourceStates: Record<string, string[]> = {
  github: ["Open", "Closed"],
  azure_devops: ["New", "Active", "Resolved", "Closed"],
};
beforeEach(() => {
  installDomShims();
  undos.length = 0;
  written.length = 0;
  settleStates.mockReset();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const route = String(url);
      if (route.includes("/settle-states")) {
        settleStates(route);
        const pluginId = route.split("/plugins/")[1]!.split("/")[0]!;
        return Response.json({
          states: sourceStates[pluginId]!.map((name) => ({
            name,
            category: name,
            done: name === "Closed",
          })),
        });
      }
      if (route.endsWith("/settle")) {
        written.push(JSON.parse(String(init?.body)));
        return Response.json({});
      }
      throw new Error("offline");
    }),
  );
  localStore.importSyncedWorkItems(
    [
      issue("1", "Invoice export to PDF"),
      issue("2", "Export one invoice", { parentSourceId: "1" }),
      issue("3", "Pick the paper size", { parentSourceId: "1" }),
      issue("10", "Agent work in Backlog"),
      issue("11", "Which surfaces show specs", {
        parentSourceId: "10",
        state: "Closed",
      }),
      issue("12", "Who has each item", {
        parentSourceId: "10",
        state: "Closed",
      }),
    ],
    { stateBucketOf: bucketsOf(skills) },
  );
  cachePluginsOverview(overview);
  localStore.setProcessSettings("github-1", {
    profileIds: ["matt-pocock-skills"],
  });
  updateBacklogView({ grouping: "spec", layout: "list" });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStore.setProcessSettings("github-1", undefined);
  updateBacklogView({ grouping: "state" });
  vi.unstubAllGlobals();
});

async function renderBacklog() {
  await renderRoutes({
    shell: ({ children }) => <ShortcutProvider>{children}</ShortcutProvider>,
    routes: { "/backlog": BacklogPage },
    path: "/backlog",
  });
  await screen.findByText("Export one invoice");
}

const group = (name: string) => screen.getByRole("region", { name });
/** A spec header's Spec progress, as it reads. */
const progressIn = (region: HTMLElement) =>
  region.querySelector(".backlog-spec-progress")?.textContent;
const spec = (title: string) =>
  localStore.snapshot().workItems.find((item) => item.title === title)!;

it("shows the spec's source state beside its Spec progress", async () => {
  await renderBacklog();

  const invoice = group("Invoice export to PDF");
  expect(within(invoice).getByText("Open in GitHub")).toBeTruthy();
  expect(progressIn(invoice)).toBe("Not started 0 of 2");
  // They agree: no hint.
  expect(
    within(invoice).queryByRole("button", { name: /^Move to/ }),
  ).toBeNull();
  expect(progressIn(group("Agent work in Backlog"))).toBe("Done 2 of 2");
});

it("moves a spec whose state disagrees in one click, with the Undo window", async () => {
  await renderBacklog();

  const agentWork = group("Agent work in Backlog");
  const hint = within(agentWork).getByRole("button", {
    name: "Move to Closed",
  });
  act(() => {
    fireEvent.click(hint);
  });

  await waitFor(() => expect(undos).toHaveLength(1));
  expect(settleStates).toHaveBeenCalledWith(
    expect.stringContaining("/plugins/github/connections/github-1/"),
  );
  expect(undos[0]!.title).toBe("Moved to Closed in GitHub");
  // The spec moves with its source state, like any move: Closed maps to
  // Done, so it closes. Nothing is written until the Undo window closes.
  expect(spec("Agent work in Backlog")).toMatchObject({
    sourceStatusLabel: "Closed",
    workflowStateId: "workflow_state_done",
    status: "archived",
    pendingSourceWrite: { state: "Closed" },
  });
  expect(written).toEqual([]);
  expect(undos[0]!.closed).toBeTypeOf("function");

  act(() => {
    localStore.undo(undos[0]!.token!);
  });
  expect(spec("Agent work in Backlog")).toMatchObject({
    sourceStatusLabel: "Open",
    workflowStateId: "workflow_state_todo",
    status: "active",
  });
  expect(spec("Agent work in Backlog").pendingSourceWrite).toBeUndefined();
});

it("writes the mapping's own label when the plugin lists the state in another case", async () => {
  sourceStates.github = ["Open", "CLOSED"];
  try {
    await renderBacklog();

    act(() => {
      fireEvent.click(
        within(group("Agent work in Backlog")).getByRole("button", {
          name: "Move to Closed",
        }),
      );
    });

    await waitFor(() => expect(undos).toHaveLength(1));
    expect(spec("Agent work in Backlog")).toMatchObject({
      sourceStatusLabel: "Closed",
      status: "archived",
      pendingSourceWrite: { state: "Closed" },
    });
    act(() => {
      localStore.undo(undos[0]!.token!);
    });
  } finally {
    sourceStates.github = ["Open", "Closed"];
  }
});

it("keeps the spec closed after the write and the next sync", async () => {
  await renderBacklog();

  act(() => {
    fireEvent.click(
      within(group("Agent work in Backlog")).getByRole("button", {
        name: "Move to Closed",
      }),
    );
  });
  await waitFor(() => expect(undos).toHaveLength(1));
  // The Undo window closes once its time is up.
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 60_000);
  await act(async () => {
    undos[0]!.closed!();
  });
  await waitFor(() =>
    expect(spec("Agent work in Backlog").pendingSourceWrite).toBeUndefined(),
  );
  expect(written).toEqual([expect.objectContaining({ state: "Closed" })]);

  act(() => {
    localStore.importSyncedWorkItems(
      [issue("10", "Agent work in Backlog", { state: "Closed" })],
      { stateBucketOf: bucketsOf(skills) },
    );
  });
  expect(spec("Agent work in Backlog")).toMatchObject({
    sourceStatusLabel: "Closed",
    workflowStateId: "workflow_state_done",
    status: "archived",
  });
});

it("moves a spec to an open state its profile's bucket maps, without closing it", async () => {
  const featurePbi: ProcessProfile = {
    id: "feature-pbi-task",
    name: "Feature → PBI → Task",
    spec: { itemTypes: ["Feature"] },
    with: [],
    stateBuckets: {
      New: "notStarted",
      Active: "inProgress",
      Resolved: "inReview",
      Closed: "done",
    },
  };
  const ado = {
    id: "azure_devops",
    displayName: "Azure DevOps",
    capabilities: {
      connector: { processProfiles: [featurePbi], settle: true },
    },
  };
  cachePluginsOverview({
    ...overview,
    plugins: [plugin, ado],
    connectionGroups: [
      ...overview.connectionGroups,
      {
        plugin: ado,
        enabled: true,
        connections: [{ id: "ado-1", label: "Work Azure DevOps" }],
      },
    ],
  } as unknown as PluginsOverview);
  localStore.setProcessSettings("ado-1", { profileIds: ["feature-pbi-task"] });
  const workItem = (
    number: string,
    title: string,
    extra: Partial<BacklogImportCandidate>,
  ) =>
    issue(number, title, {
      id: `ado-candidate-${number}`,
      source: "azure_devops",
      connectionId: "ado-1",
      connectionLabel: "Work Azure DevOps",
      tenantLabel: "Azure DevOps",
      ...extra,
    });
  localStore.importSyncedWorkItems(
    [
      workItem("100", "Invoice archive", {
        workItemType: "Feature",
        state: "New",
      }),
      workItem("101", "Archive one invoice", {
        workItemType: "Product Backlog Item",
        state: "Active",
        parentSourceId: "100",
      }),
      workItem("102", "Restore an invoice", {
        workItemType: "Product Backlog Item",
        state: "New",
        parentSourceId: "100",
      }),
    ],
    // Active fills In progress through the profile's bucket.
    { stateBucketOf: bucketsOf(featurePbi) },
  );
  await renderBacklog();

  const archive = group("Invoice archive");
  expect(progressIn(archive)).toBe("In progress 0 of 2");
  act(() => {
    fireEvent.click(
      within(archive).getByRole("button", { name: "Move to Active" }),
    );
  });

  await waitFor(() => expect(undos).toHaveLength(1));
  expect(undos[0]!.title).toBe("Moved to Active in Azure DevOps");
  expect(spec("Invoice archive")).toMatchObject({
    sourceStatusLabel: "Active",
    workflowStateId: "workflow_state_in_progress",
    status: "active",
    pendingSourceWrite: { state: "Active" },
  });
  localStore.setProcessSettings("ado-1", undefined);
});

it("offers no move to a state that maps to no workflow state", async () => {
  // Shipped comes first among the done states, and no sync has reported it,
  // so nothing maps it.
  const shipping = {
    ...plugin,
    capabilities: {
      connector: {
        processProfiles: [
          {
            ...skills,
            stateBuckets: {
              Open: "notStarted",
              Shipped: "done",
              Closed: "done",
            },
          },
        ],
        settle: true,
      },
    },
  };
  cachePluginsOverview({
    ...overview,
    plugins: [shipping],
    connectionGroups: [{ ...overview.connectionGroups[0]!, plugin: shipping }],
  } as unknown as PluginsOverview);
  await renderBacklog();

  const agentWork = group("Agent work in Backlog");
  expect(progressIn(agentWork)).toBe("Done 2 of 2");
  expect(
    within(agentWork).queryByRole("button", { name: /^Move to/ }),
  ).toBeNull();
});

it("offers no move on a connection that can't write to its source", async () => {
  const readOnly = {
    ...plugin,
    capabilities: { connector: { processProfiles: [skills] } },
  };
  cachePluginsOverview({
    ...overview,
    plugins: [readOnly],
    connectionGroups: [{ ...overview.connectionGroups[0]!, plugin: readOnly }],
  } as unknown as PluginsOverview);
  await renderBacklog();

  const agentWork = group("Agent work in Backlog");
  expect(progressIn(agentWork)).toBe("Done 2 of 2");
  expect(
    within(agentWork).queryByRole("button", { name: /^Move to/ }),
  ).toBeNull();
});
