// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BacklogImportCandidate,
  PluginsOverview,
  ProcessProfile,
} from "@ajour/shared";
import { BacklogPage } from "./backlog-page";
import { WITH_YOU_FILTER } from "@/domain/backlog/backlog-view";
import { createSidebarMatcher } from "@/domain/backlog/sidebar-filter";
import { SidebarNeedsYou } from "@/features/layout/sidebar-needs-you";
import { cachePluginsOverview } from "@/lib/app-api";
import { isBacklogWatched } from "@/lib/backlog-watch";
import { updateSidebarLayout } from "@/lib/sidebar-layout";
import { readBacklogSearch, updateBacklogSearch } from "@/lib/backlog-search";
import {
  readBacklogView,
  updateBacklogView,
} from "@/lib/backlog-view-settings";
import { localStore } from "@/lib/local-store";
import { recordNeedsYou } from "@/lib/needs-you-since";
import { ShortcutProvider } from "@/lib/shortcut-handlers";
import { installDomShims, renderRoutes } from "@/test-support/dom";

/** The With column, and "n need you" on parents and spec headers (#1079). */

const skills: ProcessProfile = {
  id: "matt-pocock-skills",
  name: "Matt Pocock skills",
  spec: { treeTop: true },
  with: [
    { when: { labels: ["ready-for-human"] }, with: "you" },
    { when: { labels: ["needs-info"] }, with: "someoneElse" },
    { when: { labels: ["ready-for-agent"] }, with: "agent" },
    { when: { assignee: "agent" }, with: "agent" },
  ],
};

const sam = { id: "sam", displayName: "Sam" };
const bot = { id: "ajour-bot", displayName: "Ajour bot" };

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
    labels: [],
    assignee: null,
    ...extra,
  };
}

const plugin = {
  id: "github",
  displayName: "GitHub",
  capabilities: { connector: { assign: true, processProfiles: [skills] } },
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
          id: "github-1",
          label: "Work GitHub",
          backlogViewerAssignee: { id: "alex", displayName: "Alex" },
        },
      ],
    },
  ],
} as unknown as PluginsOverview;

let seeded = false;
beforeEach(() => {
  installDomShims();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new Error("offline"))),
  );
  if (!seeded) {
    seeded = true;
    localStore.importSyncedWorkItems([
      issue("1", "Invoice export to PDF", {
        labels: [{ name: "ready-for-agent" }],
      }),
      issue("2", "Export one invoice", { parentSourceId: "1" }),
      issue("3", "Pick the paper size", {
        parentSourceId: "2",
        labels: [{ name: "ready-for-human" }],
      }),
      issue("4", "Write the footer", {
        parentSourceId: "1",
        labels: [{ name: "ready-for-human" }],
      }),
      issue("5", "Check the fonts", {
        parentSourceId: "1",
        assignee: bot,
      }),
      issue("6", "Ask about margins", {
        parentSourceId: "1",
        labels: [{ name: "needs-info" }],
        assignee: sam,
      }),
      issue("20", "Fix the login typo", {
        labels: [{ name: "ready-for-human" }],
      }),
    ]);
  }
  cachePluginsOverview(overview);
  updateBacklogView({ grouping: "spec", layout: "list" });
});
afterEach(() => {
  cleanup();
  localStore.setProcessSettings("github-1", undefined);
  updateBacklogView({
    grouping: "state",
    filters: [],
    showSettled: true,
    showSubitems: true,
    properties: {
      id: true,
      priority: true,
      project: true,
      estimate: true,
      sourceState: false,
      with: true,
    },
  });
  vi.unstubAllGlobals();
});

async function renderBacklog(waitFor = "Fix the login typo") {
  await renderRoutes({
    shell: ({ children }) => <ShortcutProvider>{children}</ShortcutProvider>,
    routes: { "/backlog": BacklogPage },
    path: "/backlog",
  });
  await screen.findByText(waitFor);
}

function row(title: string) {
  return screen
    .getAllByRole("listitem")
    .find(
      (item) =>
        item.querySelector(".backlog-item-title")?.textContent === title,
    )!;
}

const itemTitled = (title: string) =>
  localStore.snapshot().workItems.find((item) => item.title === title)!;

/** The list's row titles in order, the Needs you section's left out. */
const listedTitles = () =>
  screen
    .getAllByRole("listitem")
    .map((item) => item.querySelector(".backlog-item-title")?.textContent)
    .filter(Boolean);

const withOf = (title: string) =>
  row(title).querySelector(".backlog-item-with")?.textContent;

it("shows who has each item in a spec: You, Agent, a name or —", async () => {
  localStore.setProcessSettings("github-1", {
    profileIds: ["matt-pocock-skills"],
    agentAccounts: [bot],
  });
  await renderBacklog();

  expect(withOf("Pick the paper size")).toBe("With youYou");
  expect(withOf("Check the fonts")).toBe("With an agentAgent");
  expect(withOf("Ask about margins")).toBe("With SamSam");
  expect(withOf("Export one invoice")).toBe("With no one—");
  // An item outside every spec has no With: its cell stays empty.
  expect(withOf("Fix the login typo")).toBe("");
});

it("counts a parent's and a spec's items that need the user", async () => {
  localStore.setProcessSettings("github-1", {
    profileIds: ["matt-pocock-skills"],
  });
  await renderBacklog();

  const needYou = (scope: Element) =>
    scope.querySelector(".is-need-you")?.textContent;
  expect(needYou(row("Export one invoice"))).toBe("1 needs you");
  const spec = screen.getByRole("region", { name: "Invoice export to PDF" });
  const header = spec.querySelector(".backlog-group-header") as HTMLElement;
  expect(needYou(header)).toBe("2 need you");
  expect(header.querySelector(".is-need-you")?.getAttribute("title")).toBe(
    "2 need you",
  );
  expect(within(header).getByText("With an agent")).toBeTruthy();
  // A spec's item that needs no one counts nothing.
  expect(within(row("Check the fonts")).queryByText(/need/)).toBeNull();
});

it("hides the column, the headers' With and the counts while no process is on, or Display hides it", async () => {
  await renderBacklog();
  expect(document.querySelector(".backlog-item-with")).toBeNull();
  cleanup();

  localStore.setProcessSettings("github-1", {
    profileIds: ["matt-pocock-skills"],
  });
  updateBacklogView({
    properties: {
      id: true,
      priority: true,
      project: true,
      estimate: true,
      sourceState: false,
      with: false,
    },
  });
  await renderBacklog();
  expect(document.querySelector(".backlog-item-with")).toBeNull();
  // "n need you" and the spec's With belong to With: they go with it.
  expect(document.querySelector(".is-need-you")).toBeNull();
  expect(document.querySelector(".backlog-spec-with")).toBeNull();
});

it("leaves the With out of board cards", async () => {
  localStore.setProcessSettings("github-1", {
    profileIds: ["matt-pocock-skills"],
  });
  updateBacklogView({ layout: "board" });
  await renderBacklog();
  expect(screen.getByText("Pick the paper size")).toBeTruthy();
  expect(document.querySelector(".backlog-item-with")).toBeNull();
});

describe("With: You's reasons", () => {
  /** The same plugin, with comments to read reasons from and a marker. */
  function cacheOverviewWithComments() {
    const commenting = {
      ...plugin,
      capabilities: {
        connector: {
          ...plugin.capabilities.connector,
          processProfiles: [{ ...skills, reasonMarker: "Needs you:" }],
          comments: {},
        },
      },
    };
    cachePluginsOverview({
      ...overview,
      plugins: [commenting],
      connectionGroups: [
        { ...overview.connectionGroups[0], plugin: commenting },
      ],
    } as unknown as PluginsOverview);
  }
  const commentReads = () =>
    vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).includes("listItemComments"));

  beforeEach(() => {
    localStore.setProcessSettings("github-1", {
      profileIds: ["matt-pocock-skills"],
    });
    cacheOverviewWithComments();
  });

  // First: a failed read waits minutes before the next try.
  it("reads no comments on the board, whose cards show no reason", async () => {
    updateBacklogView({ filters: [WITH_YOU_FILTER], layout: "board" });
    await renderBacklog("Pick the paper size");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(commentReads()).toEqual([]);
  });

  it("lists a settled item still with the user among the others by its wait, with its reason", async () => {
    const footer = itemTitled("Write the footer");
    const paper = itemTitled("Pick the paper size");
    localStore.settleWorkItem(footer._id);
    // The settled item has waited longer.
    recordNeedsYou([], 0);
    recordNeedsYou([footer._id], 1_000);
    recordNeedsYou([footer._id, paper._id], 2_000);
    updateBacklogView({ filters: [WITH_YOU_FILTER], settledShelfOpen: false });
    try {
      await renderBacklog("Write the footer");
      expect(listedTitles()).toEqual([
        "Write the footer",
        "Pick the paper size",
      ]);
      expect(screen.queryByRole("button", { name: /^Settled/ })).toBeNull();
      await waitFor(() =>
        expect(
          commentReads().some(([, init]) =>
            String(init?.body).includes('"sourceId":"4"'),
          ),
        ).toBe(true),
      );
    } finally {
      localStore.unsettleWorkItem(footer._id);
      recordNeedsYou([], 0);
    }
  });

  it("opens from the sidebar's heading on every item the section lists, oldest first, whatever the search and Display hid", async () => {
    const footer = itemTitled("Write the footer");
    const paper = itemTitled("Pick the paper size");
    localStore.settleWorkItem(footer._id);
    recordNeedsYou([], 0);
    recordNeedsYou([footer._id], 1_000);
    recordNeedsYou([footer._id, paper._id], 2_000);
    // A board with settled items hidden, and a search left from earlier
    // that matches neither item.
    updateBacklogView({
      layout: "board",
      showSettled: false,
      showSubitems: false,
    });
    updateBacklogSearch({ open: true, query: "typo" });
    const matcher = createSidebarMatcher({ query: "" }, []);
    const Shell = ({ children }: { children: ReactNode }) => (
      <ShortcutProvider>
        <SidebarNeedsYou pathname="/" matcher={matcher} />
        {children}
      </ShortcutProvider>
    );
    try {
      await renderRoutes({
        shell: Shell,
        routes: { "/": () => null, "/backlog": BacklogPage },
        path: "/",
      });
      fireEvent.click(
        await screen.findByRole("button", { name: /^Needs you/ }),
      );
      await waitFor(() =>
        expect(listedTitles()).toEqual([
          "Write the footer",
          "Pick the paper size",
        ]),
      );
      expect(readBacklogSearch().query).toBe("");
      expect(readBacklogView()).toMatchObject({
        layout: "list",
        showSettled: true,
        showSubitems: true,
      });
    } finally {
      localStore.unsettleWorkItem(footer._id);
      recordNeedsYou([], 0);
      updateBacklogSearch({ open: false, query: "" });
    }
  });

  it("reads the newest comments of the rows with the user", async () => {
    updateBacklogView({ filters: [WITH_YOU_FILTER] });
    await renderBacklog("Pick the paper size");
    await waitFor(() => expect(commentReads().length).toBeGreaterThan(0));
  });
});

it("keeps the backlog at the 1-minute tier while Needs you rows are on screen, and not while the section is folded (#1087)", async () => {
  localStore.setProcessSettings("github-1", {
    profileIds: ["matt-pocock-skills"],
  });
  updateSidebarLayout({ needsYouOpen: true });
  const matcher = createSidebarMatcher({ query: "" }, []);
  const Shell = ({ children }: { children: ReactNode }) => (
    <ShortcutProvider>
      <SidebarNeedsYou pathname="/" matcher={matcher} />
      {children}
    </ShortcutProvider>
  );
  try {
    await renderRoutes({
      shell: Shell,
      routes: { "/": () => null },
      path: "/",
    });
    await waitFor(() =>
      expect(
        document.querySelectorAll("[data-needs-you-item-id]").length,
      ).toBeGreaterThan(0),
    );
    expect(isBacklogWatched()).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Collapse Needs you" }));
    await waitFor(() =>
      expect(
        document.querySelectorAll("[data-needs-you-item-id]"),
      ).toHaveLength(0),
    );
    expect(isBacklogWatched()).toBe(false);
  } finally {
    updateSidebarLayout({ needsYouOpen: true });
  }
});

it("lists equal waits in the sidebar's section in the order Backlog lists them", async () => {
  localStore.setProcessSettings("github-1", {
    profileIds: ["matt-pocock-skills"],
  });
  const footer = itemTitled("Write the footer");
  const paper = itemTitled("Pick the paper size");
  // One pass saw both, so they waited as long: the ordering decides.
  localStore.reorderWorkItems([footer._id, paper._id]);
  localStore.setBacklogSortMode("title");
  recordNeedsYou([], 0);
  recordNeedsYou([footer._id, paper._id], 1_000);
  updateBacklogView({ filters: [WITH_YOU_FILTER] });
  const matcher = createSidebarMatcher({ query: "" }, []);
  const Shell = ({ children }: { children: ReactNode }) => (
    <ShortcutProvider>
      <SidebarNeedsYou pathname="/backlog" matcher={matcher} />
      {children}
    </ShortcutProvider>
  );
  try {
    await renderRoutes({
      shell: Shell,
      routes: { "/backlog": BacklogPage },
      path: "/backlog",
    });
    await waitFor(() =>
      expect(listedTitles()).toEqual([
        "Pick the paper size",
        "Write the footer",
      ]),
    );
    const sectionTitles = [
      ...document.querySelectorAll("[data-needs-you-item-id] [data-row-title]"),
    ].map((title) => title.textContent);
    expect(sectionTitles).toEqual(listedTitles());
  } finally {
    localStore.reorderWorkItems([paper._id, footer._id]);
    localStore.setBacklogSortMode("custom");
    recordNeedsYou([], 0);
  }
});
