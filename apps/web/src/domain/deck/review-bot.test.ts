import { describe, expect, it } from "vitest";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import {
  normalizeReviewBots,
  reviewBotRuns,
  type ReviewBotRecord,
  type ReviewBotRepository,
} from "./review-bot";

const NOW = 10_000;

function pullRequest(
  number: number,
  patch: Partial<LocalPullRequest["facts"]> = {},
  local: Partial<LocalPullRequest> = {},
): LocalPullRequest {
  return {
    _id: `local-${number}`,
    pluginId: "github",
    pluginName: "GitHub",
    connectionId: "work",
    connectionLabel: "Work",
    viewerLogin: "alex",
    facts: {
      id: `pr${number}`,
      repository: "acme/api",
      number,
      url: `https://github.com/acme/api/pull/${number}`,
      title: `Pull request ${number}`,
      author: { login: "bob", isBot: false },
      viewerIsAuthor: false,
      state: "open",
      draft: false,
      headSha: `head-${number}`,
      lastPushedAt: 100,
      createdAt: 50,
      updatedAt: 100,
      reviewRequests: [{ kind: "user", name: "alex", includesViewer: true }],
      reviewRequestEvents: [],
      reviews: [],
      comments: [],
      checks: "success",
      mergeability: "mergeable",
      ...patch,
    },
    status: "active",
    activeAt: number,
    reason: "review-requested",
    missingFromSync: false,
    ...local,
  };
}

const bot: ReviewBotRepository = {
  pluginId: "github",
  connectionId: "work",
  repository: "acme/api",
  tool: { pluginId: "tools", toolId: "claude" },
  when: "requests",
  then: "draft",
};

const ran = (
  number: number,
  head: string,
  state: ReviewBotRecord["state"] = "done",
): ReviewBotRecord => ({
  pullRequest: {
    pluginId: "github",
    connectionId: "work",
    repository: "acme/api",
    number,
  },
  head,
  state,
});

const numbers = (runs: ReturnType<typeof reviewBotRuns>) =>
  runs.map((run) => run.pullRequest.facts.number);

describe("the review bot's runs (#987)", () => {
  it("reviews a pull request that asks for the user's review, once, in a repository with the bot on", () => {
    const asked = pullRequest(1);
    expect(
      numbers(
        reviewBotRuns({
          bots: [bot],
          pullRequests: [asked],
          records: [],
          userDrafts: [],
        }),
      ),
    ).toEqual([1]);
    expect(
      reviewBotRuns({
        bots: [bot],
        pullRequests: [asked],
        records: [ran(1, "head-1")],
        userDrafts: [],
      }),
    ).toEqual([]);
    // Another repository's bot is off.
    expect(
      reviewBotRuns({
        bots: [bot],
        pullRequests: [pullRequest(2, { repository: "acme/web" })],
        records: [],
        userDrafts: [],
      }),
    ).toEqual([]);
  });

  it("reviews a new head only under 'Requests and new commits'", () => {
    const pushed = pullRequest(1, { headSha: "head-2" });
    const records = [ran(1, "head-1")];
    expect(
      reviewBotRuns({
        bots: [bot],
        pullRequests: [pushed],
        records,
        userDrafts: [],
      }),
    ).toEqual([]);
    expect(
      numbers(
        reviewBotRuns({
          bots: [{ ...bot, when: "requests-and-commits" }],
          pullRequests: [pushed],
          records,
          userDrafts: [],
        }),
      ),
    ).toEqual([1]);
  });

  it("skips the user's own pull requests, closed ones, ones not asking for their review, and ones holding the user's draft", () => {
    const runs = reviewBotRuns({
      bots: [bot],
      pullRequests: [
        pullRequest(1, { viewerIsAuthor: true }),
        pullRequest(2, { state: "merged" }),
        pullRequest(3, { reviewRequests: [] }),
        pullRequest(4),
      ],
      records: [],
      userDrafts: [
        {
          pluginId: "github",
          connectionId: "work",
          repository: "acme/api",
          number: 4,
        },
      ],
    });
    expect(runs).toEqual([]);
  });

  it("runs one review per repository at a time, the longest waiting first", () => {
    const pullRequests = [
      pullRequest(7, {}, { activeAt: 70 }),
      pullRequest(5, {}, { activeAt: 50 }),
    ];
    expect(
      numbers(
        reviewBotRuns({
          bots: [bot],
          pullRequests,
          records: [],
          userDrafts: [],
        }),
      ),
    ).toEqual([5]);
    expect(
      reviewBotRuns({
        bots: [bot],
        pullRequests,
        records: [ran(9, "head-9", "working")],
        userDrafts: [],
      }),
    ).toEqual([]);
  });

  it("reads back the repositories it can", () => {
    expect(normalizeReviewBots([bot, { repository: "x" }, null])).toEqual([
      bot,
    ]);
  });
});
