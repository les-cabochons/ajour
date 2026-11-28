import { describe, expect, it } from "vitest";
import { deckPullRequestKey } from "@ajour/shared/deck";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import { listPullRequestsForAgent } from "./agent-pull-requests";

const NOW = 10_000;
const facts: LocalPullRequest["facts"] = {
  id: "pr1",
  repository: "acme/api",
  number: 1,
  url: "https://github.com/acme/api/pull/1",
  title: "Fix request handling",
  author: { login: "author", isBot: false },
  viewerIsAuthor: false,
  state: "open",
  draft: false,
  headSha: "one",
  lastPushedAt: 100,
  createdAt: 50,
  updatedAt: 100,
  reviewRequests: [],
  reviewRequestEvents: [],
  reviews: [],
  comments: [],
  checks: "success",
  mergeability: "mergeable",
};

function pullRequest(
  number: number,
  patch: Partial<LocalPullRequest> = {},
  factsPatch: Partial<LocalPullRequest["facts"]> = {},
): LocalPullRequest {
  return {
    _id: `local-${number}`,
    pluginId: "github",
    pluginName: "GitHub",
    connectionId: "work",
    connectionLabel: "Work",
    viewerLogin: "alex",
    facts: {
      ...facts,
      id: `pr${number}`,
      number,
      url: `https://github.com/acme/api/pull/${number}`,
      title: `Pull request ${number}`,
      headSha: `head-${number}`,
      baseRef: "main",
      headRef: `feature/${number}`,
      ...factsPatch,
    },
    status: "active",
    activeAt: number,
    reason: "review-requested",
    missingFromSync: false,
    ...patch,
  };
}

describe("the pull requests an agent lists (#981)", () => {
  it("names each one by the id its reads take, with its head and Deck's group, on the plate first", () => {
    const settled = pullRequest(3, { status: "settled" });
    const snoozed = pullRequest(2, { snoozedUntil: NOW + 1 });
    const waiting = pullRequest(1);
    const merged = pullRequest(4, { closedAt: NOW - 1 }, { state: "merged" });

    const listed = listPullRequestsForAgent(
      [settled, merged, snoozed, waiting],
      NOW,
      {},
    );

    expect(listed.map((item) => [item.number, item.group])).toEqual([
      [1, "active"],
      [2, "snoozed"],
      [3, "settled"],
      [4, "closed"],
    ]);
    expect(listed[0]).toEqual({
      id: deckPullRequestKey({
        pluginId: "github",
        connectionId: "work",
        repository: "acme/api",
        number: 1,
      }),
      repository: "acme/api",
      number: 1,
      title: "Pull request 1",
      url: "https://github.com/acme/api/pull/1",
      author: "author",
      authoredByYou: false,
      state: "open",
      isDraft: false,
      head: "head-1",
      baseBranch: "main",
      headBranch: "feature/1",
      group: "active",
      reason: "Review requested",
    });
  });

  it("keeps only the open, unsnoozed ones on the plate with needsMe, and one repository's when asked", () => {
    const items = [
      pullRequest(1),
      pullRequest(2, { snoozedUntil: NOW + 1 }),
      pullRequest(3, { status: "settled" }),
      pullRequest(5, {}, { repository: "acme/web" }),
    ];

    expect(
      listPullRequestsForAgent(items, NOW, { needsMe: true }).map(
        (item) => item.number,
      ),
    ).toEqual([1, 5]);
    expect(
      listPullRequestsForAgent(items, NOW, { repository: "ACME/Web" }).map(
        (item) => item.number,
      ),
    ).toEqual([5]);
    expect(
      listPullRequestsForAgent(
        [...items, pullRequest(6, { connectionLabel: "Home" })],
        NOW,
        { connection: "home" },
      ).map((item) => item.number),
    ).toEqual([6]);
  });
});
