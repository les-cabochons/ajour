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
beforeEach(() => {
  installDomShims();
  undos.length = 0;
  settleStates.mockReset();
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (String(url).includes("/settle-states")) {
        settleStates(String(url));
        return Promise.resolve(
          new Response(
            JSON.stringify({
              states: [
                { name: "Open", category: "Open", done: false },
                { name: "Closed", category: "Closed", done: true },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.reject(new Error("offline"));
    }),
  );
  localStore.importSyncedWorkItems([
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
  ]);
  cachePluginsOverview(overview);
  localStore.setProcessSettings("github-1", {
    profileIds: ["matt-pocock-skills"],
  });
  updateBacklogView({ grouping: "spec", layout: "list" });
});
afterEach(() => {
  cleanup();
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
  // Nothing is written until the Undo window closes.
  expect(spec("Agent work in Backlog")).toMatchObject({
    sourceStatusLabel: "Closed",
    pendingSourceWrite: { state: "Closed" },
  });
  expect(undos[0]!.closed).toBeTypeOf("function");

  act(() => {
    localStore.undo(undos[0]!.token!);
  });
  expect(spec("Agent work in Backlog").pendingSourceWrite).toBeUndefined();
  expect(spec("Agent work in Backlog").sourceStatusLabel).toBe("Open");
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
