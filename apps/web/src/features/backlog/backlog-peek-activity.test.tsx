// @vitest-environment jsdom
import { pluginManifestSchema, type PluginsOverview } from "@ajour/shared";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalWorkItem } from "@/domain/local-state";
import { BacklogPeek } from "@/features/backlog/backlog-peek";
import { localStore } from "@/lib/local-store";
import { installDomShims } from "@/test-support/dom";
import gitHubManifest from "../../../../desktop/fixtures/ajour-plugins-github-activity-plugin.json";

/*
 * The peek shows Activity for an item whose plugin reads it (#1086), with
 * the plugin.json of the ajour-plugins commit the GitHub 0.22.0 entry was
 * built from, and nothing for a manual item.
 */

const overview = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/use-plugins-overview", () => ({
  usePluginsOverview: () => overview.current,
}));

const gitHub = pluginManifestSchema.parse(gitHubManifest);
overview.current = {
  pluginsEnabled: true,
  plugins: [gitHub],
  connectionGroups: [
    {
      plugin: gitHub,
      enabled: true,
      connections: [{ id: "github-1", access: [] }],
    },
  ],
} as unknown as PluginsOverview;

const issue: LocalWorkItem = {
  _id: "issue-7",
  title: "Rate limits for free plans",
  status: "active",
  source: "github",
  sourceId: "https://github.com/acme/api/issues/7",
  sourceConnectionId: "github-1",
  createdAt: 1,
};

const fetchMock = vi.fn(async () =>
  Response.json({
    viewer: { id: "octocat", displayName: "The Octocat" },
    changes: [
      {
        id: "CE_1",
        kind: "state",
        at: "2026-12-03T10:00:00Z",
        actor: { id: "hubot-dev", displayName: "hubot-dev" },
        from: "Open",
        to: "Closed",
      },
    ],
  }),
);

beforeEach(() => {
  installDomShims();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPeek(item: LocalWorkItem) {
  const noop = () => {};
  render(
    <BacklogPeek
      item={item}
      state={{ ...localStore.snapshot(), workItems: [item] }}
      now={Date.parse("2026-12-12T12:00:00Z")}
      onClose={noop}
      onOpen={noop}
      onAction={noop}
      onSelect={noop}
    />,
  );
}

describe("the peek's Activity section", () => {
  it("shows a GitHub issue's activity, fetched as the peek opens", async () => {
    renderPeek(issue);

    const list = await screen.findByRole("list", { name: "Activity" });
    expect(within(list).getByRole("listitem").textContent).toContain(
      "Moved from Open to Closed",
    );
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(
        "/api/plugins/github/connections/github-1/activity",
      ),
      expect.anything(),
    );
  });

  it("is absent for a manual item", () => {
    renderPeek({
      ...issue,
      source: "manual",
      sourceId: undefined,
      sourceConnectionId: undefined,
    });

    expect(screen.queryByRole("heading", { name: "Activity" })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining("/activity"),
      expect.anything(),
    );
  });
});
