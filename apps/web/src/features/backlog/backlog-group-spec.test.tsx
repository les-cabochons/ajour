// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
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

/** Group: Spec on the Backlog page (#1075). */

const skills: ProcessProfile = {
  id: "matt-pocock-skills",
  name: "Matt Pocock skills",
  spec: { treeTop: true },
  with: [],
};
const wayfinder: ProcessProfile = {
  id: "wayfinder",
  name: "Wayfinder",
  spec: { labels: ["wayfinder:map"], showAs: "Map" },
  with: [],
};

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
    depth: 0,
    selectable: true,
    selected: true,
    childCount: 0,
    pushedAt: 1,
    ...extra,
  };
}

const plugin = {
  id: "github",
  displayName: "GitHub",
  capabilities: { connector: { processProfiles: [skills, wayfinder] } },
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
      issue("1", "Invoice export to PDF"),
      issue("2", "Export one invoice", { parentSourceId: "1" }),
      issue("3", "Pick the paper size", { parentSourceId: "2" }),
      issue("10", "Agent work in Backlog", {
        labels: [{ name: "wayfinder:map" }],
      }),
      issue("11", "Which surfaces show specs", { parentSourceId: "10" }),
      issue("12", "Who has each item", { parentSourceId: "10" }),
      issue("20", "Fix the login typo"),
    ]);
  }
  cachePluginsOverview(overview);
  updateBacklogView({ grouping: "spec", layout: "list" });
});
afterEach(() => {
  cleanup();
  localStore.setProcessSettings("github-1", undefined);
  updateBacklogView({ grouping: "state", layout: "list", filters: [] });
  localStore.setBacklogSortMode("custom");
  vi.unstubAllGlobals();
});

async function renderBacklog({ waitForRows = true } = {}) {
  await renderRoutes({
    shell: ({ children }) => <ShortcutProvider>{children}</ShortcutProvider>,
    routes: { "/backlog": BacklogPage },
    path: "/backlog",
  });
  if (waitForRows) await screen.findByText("Fix the login typo");
}

const rowTitles = (region: HTMLElement) =>
  within(region)
    .getAllByRole("listitem")
    .map((row) => row.querySelector(".backlog-item-title")?.textContent);

const group = (name: string) => screen.getByRole("region", { name });

it("groups items under collapsible spec headers, with the Map label and No spec last", async () => {
  localStore.setProcessSettings("github-1", {
    profileIds: ["wayfinder", "matt-pocock-skills"],
  });
  await renderBacklog();

  const spec = group("Invoice export to PDF");
  expect(
    within(spec)
      .getAllByRole("listitem")
      .map((row) => row.querySelector(".backlog-item-title")?.textContent),
  ).toEqual(["Export one invoice", "Pick the paper size"]);
  // The spec heads its group; it is not one of the rows.
  expect(within(spec).getByRole("heading").textContent).toBe(
    "Invoice export to PDF",
  );
  expect(within(spec).getByText("Open in GitHub")).toBeTruthy();
  expect(within(group("Agent work in Backlog")).getByText("Map")).toBeTruthy();
  const regions = screen
    .getAllByRole("region")
    .map((region) => region.getAttribute("aria-label"));
  expect(regions.at(-1)).toBe("No spec");
  expect(within(group("No spec")).getByText("Fix the login typo")).toBeTruthy();

  const toggle = within(spec).getByRole("button", {
    name: "Collapse Invoice export to PDF",
  });
  act(() => {
    fireEvent.click(toggle);
  });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(within(spec).queryAllByRole("listitem")).toEqual([]);
  expect(screen.getByText("Fix the login typo")).toBeTruthy();
});

it("asks to turn on a process for the connection, linking to its Process section", async () => {
  await renderBacklog();

  expect(
    screen.getByText("Turn on a process for this connection"),
  ).toBeTruthy();
  const link = screen.getByRole("link", { name: "Process for Work GitHub" });
  expect(link.getAttribute("href")).toContain("plugins/github");
  expect(link.getAttribute("href")).toContain("connection=github-1");
  expect(link.getAttribute("href")).toContain("section=process");
  // Nothing disappears: every item shows under No spec.
  expect(within(group("No spec")).getAllByRole("listitem").length).toBe(7);
});

it("collapses a workflow state's group from its header", async () => {
  updateBacklogView({ grouping: "state" });
  await renderBacklog();

  const toggle = screen.getByRole("button", { name: "Collapse No state" });
  act(() => {
    fireEvent.click(toggle);
  });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("Fix the login typo")).toBeNull();
});

it("keeps the Process notice when the filters match nothing", async () => {
  updateBacklogView({ filters: [{ field: "type", value: "Epic" }] });
  await renderBacklog({ waitForRows: false });

  expect(await screen.findByText("No matching items")).toBeTruthy();
  expect(
    screen.getByText("Turn on a process for this connection"),
  ).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Process for Work GitHub" }),
  ).toBeTruthy();
});

it("selects a range across the board's rows that a list fold hid", async () => {
  updateBacklogView({ grouping: "state" });
  await renderBacklog();
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Collapse No state" }));
  });
  act(() => {
    updateBacklogView({ layout: "board" });
  });

  const cards = await screen.findAllByRole("listitem");
  expect(cards.length).toBe(7);
  const title = (card: HTMLElement) =>
    card.querySelector<HTMLElement>(".backlog-item-title")!;
  act(() => {
    fireEvent.click(title(cards[0]!));
  });
  act(() => {
    fireEvent.click(title(cards.at(-1)!), { shiftKey: true });
  });
  expect(document.querySelectorAll(".is-selected").length).toBe(7);
});

it("moves a spec's own items in the custom order", async () => {
  localStore.setProcessSettings("github-1", { profileIds: ["wayfinder"] });
  localStore.setBacklogSortMode("custom");
  await renderBacklog();

  const map = group("Agent work in Backlog");
  const before = rowTitles(map);
  expect(before).toHaveLength(2);
  const first = within(map).getAllByRole("listitem")[0]!;
  act(() => {
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown", altKey: true });
  });
  expect(rowTitles(group("Agent work in Backlog"))).toEqual(
    [...before].reverse(),
  );
});
