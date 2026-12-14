// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  BacklogImportCandidate,
  PluginsOverview,
  ProcessProfile,
} from "@ajour/shared";
import { BacklogPage } from "@/features/backlog/backlog-page";
import { createSidebarMatcher } from "@/domain/backlog/sidebar-filter";
import { SidebarNeedsYou } from "@/features/layout/sidebar-needs-you";
import { cachePluginsOverview } from "@/lib/app-api";
import { setHandoffs } from "@/lib/handoffs";
import { localStore } from "@/lib/local-store";
import { ShortcutProvider } from "@/lib/shortcut-handlers";
import { installDomShims, renderRoutes } from "@/test-support/dom";

/**
 * The sidebar's Needs you rows reply (#1083): only the row under the
 * pointer or the focus mounts Reply, which opens Backlog's peek on the
 * item with its reply focused. A row a live handoff waits on has none.
 */

const skills: ProcessProfile = {
  id: "matt-pocock-skills",
  name: "Matt Pocock skills",
  spec: { treeTop: true },
  with: [
    { when: { labels: ["ready-for-human"] }, with: "you" },
    { when: { labels: ["ready-for-agent"] }, with: "agent" },
  ],
  withChanges: {
    you: { addLabels: ["ready-for-human"], assignee: "unchanged" },
    agent: {
      addLabels: ["ready-for-agent"],
      removeLabels: ["ready-for-human"],
      assignee: "unchanged",
    },
    nobody: { removeLabels: ["ready-for-human"], assignee: "unchanged" },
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
    ...extra,
  };
}

const plugin = {
  id: "github",
  displayName: "GitHub",
  capabilities: {
    connector: {
      settle: true,
      labels: { write: true },
      comments: {},
      processProfiles: [skills],
    },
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
      issue("2", "Pick the paper size", {
        parentSourceId: "1",
        labels: [{ name: "ready-for-human" }],
      }),
      issue("3", "Write the footer", {
        parentSourceId: "1",
        labels: [{ name: "ready-for-agent" }],
      }),
    ]);
  }
  cachePluginsOverview(overview);
  localStore.setProcessSettings("github-1", { profileIds: [skills.id] });
});
afterEach(() => {
  cleanup();
  setHandoffs([]);
  localStore.setProcessSettings("github-1", undefined);
  vi.unstubAllGlobals();
});

const itemTitled = (title: string) =>
  localStore.snapshot().workItems.find((item) => item.title === title)!;

async function renderSidebar() {
  const matcher = createSidebarMatcher({ query: "" }, []);
  const Shell = ({ children }: { children: ReactNode }) => (
    <ShortcutProvider>
      <SidebarNeedsYou pathname="/" matcher={matcher} />
      {children}
    </ShortcutProvider>
  );
  await renderRoutes({
    shell: Shell,
    routes: { "/": () => null, "/backlog": BacklogPage },
    path: "/",
  });
  const paper = itemTitled("Pick the paper size");
  return (await waitFor(() => {
    const row = document.querySelector(`[data-needs-you-row="${paper._id}"]`);
    expect(row).not.toBeNull();
    return row;
  })) as HTMLElement;
}

it("mounts Reply only on the row under the pointer or the focus", async () => {
  const row = await renderSidebar();
  const reply = { name: "Reply to Pick the paper size" };
  expect(screen.queryByRole("button", reply)).toBeNull();

  fireEvent.pointerOver(row.querySelector("[data-row-title]")!);
  expect(await screen.findByRole("button", reply)).toBeTruthy();
  fireEvent.pointerLeave(row.closest("section")!);
  await waitFor(() => expect(screen.queryByRole("button", reply)).toBeNull());

  fireEvent.focus(row.querySelector('[role="link"]')!);
  expect(await screen.findByRole("button", reply)).toBeTruthy();
});

it("opens Backlog's peek on the item with its reply focused", async () => {
  const row = await renderSidebar();
  fireEvent.pointerOver(row);
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Reply to Pick the paper size",
    }),
  );

  const section = await screen.findByRole("region", { name: "Needs you" });
  expect(section.textContent).toContain("Reply and hand back");
  expect(section.textContent).toContain(
    "Adds ready-for-agent and removes ready-for-human",
  );
  await waitFor(() =>
    expect(section.contains(document.activeElement)).toBe(true),
  );
});

it("offers no Reply on a row a live handoff waits on: its thread answers", async () => {
  const paper = itemTitled("Pick the paper size");
  setHandoffs([
    {
      id: "handoff-1",
      workItemId: paper._id,
      state: "needs-you",
      paused: false,
    } as never,
  ]);
  const row = await renderSidebar();
  fireEvent.pointerOver(row);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(
    screen.queryByRole("button", { name: "Reply to Pick the paper size" }),
  ).toBeNull();
});
