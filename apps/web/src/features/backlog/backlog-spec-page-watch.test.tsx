// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type {
  BacklogImportCandidate,
  PluginsOverview,
  ProcessProfile,
} from "@ajour/shared";
import { BacklogItemPage } from "./backlog-item-page";
import { cachePluginsOverview } from "@/lib/app-api";
import { isBacklogWatched } from "@/lib/backlog-watch";
import { localStore } from "@/lib/local-store";
import { ShortcutProvider } from "@/lib/shortcut-handlers";
import { installDomShims } from "@/test-support/dom";

/*
 * A spec's page keeps the backlog at the 1-minute tier (#1073, #1087): the
 * scheduler checks for changes about every minute while it is open. Another
 * item's page doesn't.
 */

const skills: ProcessProfile = {
  id: "matt-pocock-skills",
  name: "Matt Pocock skills",
  spec: { treeTop: true },
  with: [{ when: { labels: ["ready-for-human"] }, with: "you" }],
};

const plugin = {
  id: "github",
  displayName: "GitHub",
  capabilities: { connector: { processProfiles: [skills] } },
};
const overview = {
  pluginsEnabled: true,
  plugins: [plugin],
  connectionGroups: [
    { plugin, enabled: true, connections: [{ id: "github-1", label: "Work" }] },
  ],
} as unknown as PluginsOverview;

function issue(
  number: string,
  title: string,
  extra: Partial<BacklogImportCandidate> = {},
): BacklogImportCandidate {
  return {
    id: `candidate-${number}`,
    source: "github",
    connectionId: "github-1",
    connectionLabel: "Work",
    tenantLabel: "GitHub",
    sourceId: number,
    externalId: number,
    title,
    workItemType: "Issue",
    state: "Open",
    selected: true,
    pushedAt: 1,
    labels: [],
    ...extra,
  };
}

function ItemRoute() {
  const { itemId } = useParams({ strict: false }) as { itemId: string };
  return <BacklogItemPage itemId={itemId} />;
}

beforeAll(installDomShims);
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new Error("offline"))),
  );
  cachePluginsOverview(overview);
  localStore.importSyncedWorkItems([
    issue("1", "Invoice export to PDF"),
    issue("2", "Export one invoice", { parentSourceId: "1" }),
  ]);
  localStore.setProcessSettings("github-1", {
    profileIds: ["matt-pocock-skills"],
  });
});
afterEach(() => {
  cleanup();
  localStore.setProcessSettings("github-1", undefined);
  vi.unstubAllGlobals();
});

const idOf = (title: string) =>
  localStore.snapshot().workItems.find((item) => item.title === title)!._id;

/** The item page at its place in the app's routes, under the `app` layout. */
async function openPage(title: string) {
  const root = createRootRoute({
    component: () => (
      <ShortcutProvider>
        <Outlet />
      </ShortcutProvider>
    ),
  });
  const app = createRoute({ getParentRoute: () => root, id: "app" });
  const item = createRoute({
    getParentRoute: () => app,
    path: "backlog/$itemId",
    component: ItemRoute,
  });
  const router = createRouter({
    routeTree: root.addChildren([app.addChildren([item])]),
    history: createMemoryHistory({
      initialEntries: [`/backlog/${idOf(title)}`],
    }),
  });
  await router.load();
  await act(async () => render(<RouterProvider router={router} />));
  await screen.findAllByText(title);
}

it("keeps the backlog at the 1-minute tier while a spec's page is open", async () => {
  await openPage("Invoice export to PDF");

  expect(isBacklogWatched()).toBe(true);

  cleanup();
  expect(isBacklogWatched()).toBe(false);
});

it("leaves the backlog at its own tier on a backlog item's page", async () => {
  await openPage("Export one invoice");

  expect(isBacklogWatched()).toBe(false);
});
