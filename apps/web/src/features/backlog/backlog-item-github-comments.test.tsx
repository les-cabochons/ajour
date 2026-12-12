// @vitest-environment jsdom
import {
  pluginManifestSchema,
  type BacklogListItemCommentsResult,
  type PluginsOverview,
} from "@ajour/shared";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commentSourceOf } from "@/domain/backlog/comments";
import { BacklogItemComments } from "@/features/backlog/backlog-item-comments";
import { installDomShims } from "@/test-support/dom";
import gitHubManifest from "../../../../desktop/fixtures/ajour-plugins-github-comments-plugin.json";

/*
 * A GitHub issue's comments on its item page (#1070), with the plugin.json
 * of the ajour-plugins commit the GitHub 0.20.0 entry was built from: its
 * `connector.comments` turns the thread on, and declares no reactions, edit
 * or delete, so those show without their controls.
 */

const gitHub = pluginManifestSchema.parse(gitHubManifest);

const overview = {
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

const issue = {
  source: "github",
  sourceId: "https://github.com/acme/api/issues/7",
  sourceConnectionId: "github-1",
};

/** A page as the GitHub plugin answers it: logins as ids, Markdown as written. */
const page: BacklogListItemCommentsResult = {
  viewer: { id: "octocat", displayName: "The Octocat" },
  total: 2,
  comments: [
    {
      id: "IC_1",
      author: { id: "hubot-dev", displayName: "hubot-dev" },
      body: "Needs you: which limit should a free plan get?",
      createdAt: "2026-12-01T14:03:11Z",
      reactions: [{ reaction: "like", count: 2, viewerReacted: true }],
    },
    {
      id: "IC_2",
      author: { id: "octocat", displayName: "The Octocat" },
      body: "100 a minute. @hubot-dev go ahead.",
      createdAt: "2026-12-02T09:00:00Z",
    },
  ],
};

beforeEach(() => {
  installDomShims();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(page)),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a GitHub issue's comments", () => {
  it("show on its page, with reactions to read and no actions GitHub's plugin doesn't declare", async () => {
    const source = commentSourceOf(issue, overview);
    expect(source).toMatchObject({
      pluginId: "github",
      connectionId: "github-1",
      sourceId: issue.sourceId,
      capability: { maxLength: 65536 },
    });

    render(<BacklogItemComments itemId="issue-7" source={source!} />);

    const theirs = await screen.findByRole("article", {
      name: "hubot-dev's comment",
    });
    expect(theirs.textContent).toContain(
      "Needs you: which limit should a free plan get?",
    );
    expect(
      within(theirs).getByLabelText("Like: 2, including you").tagName,
    ).toBe("SPAN");
    const mine = screen.getByRole("article", { name: "Your comment" });
    expect(mine.textContent).toContain("100 a minute. @hubot-dev go ahead.");
    expect(screen.queryByRole("button", { name: "Add a reaction" })).toBe(null);
    expect(screen.queryByRole("button", { name: "Comment actions" })).toBe(
      null,
    );
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining(
        "/api/backlog-comments/github/connections/github-1/listItemComments",
      ),
      expect.anything(),
    );
  });
});
