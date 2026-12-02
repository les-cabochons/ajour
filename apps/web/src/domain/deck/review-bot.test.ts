import { describe, expect, it } from "vitest";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import {
  botDraftUnchanged,
  botSignature,
  signBotReview,
  normalizeReviewBots,
  reviewBotRuns,
  reviewBotSendPlan,
  reviewBotSends,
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
    // A run Ajour can't read now may still run, as the local API counts it
    // (#997 review): it holds its repository too.
    expect(
      reviewBotRuns({
        bots: [bot],
        pullRequests,
        records: [ran(9, "head-9", "unknown")],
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

describe("what the review bot sends once its thread ends (#988)", () => {
  const allowed = (approve: boolean, requestChanges = true, send = true) => ({
    matched: [],
    allowed: { approve, requestChanges, send },
    reasons: approve ? [] : ["Touches Migrations"],
  });
  const plan = (patch: Partial<Parameters<typeof reviewBotSendPlan>[0]> = {}) =>
    reviewBotSendPlan({
      then: "verdict",
      reviewedHead: "head-1",
      currentHead: "head-1",
      proposal: { verdict: "approve", summary: "Fine.", at: 1 },
      policy: allowed(true),
      foreignDrafts: false,
      botComments: 1,
      ...patch,
    });

  it("approves when the bot proposes it and the policy allows it", () => {
    expect(plan()).toEqual({
      kind: "send",
      verdict: "approve",
      body: "Fine.",
      reasons: [],
    });
  });

  it("sends a refused approval as a comment, with why", () => {
    expect(plan({ policy: allowed(false) })).toEqual({
      kind: "send",
      verdict: "comment",
      body: "Fine.",
      reasons: ["Touches Migrations"],
    });
  });

  it("sends a refused request for changes as a comment too", () => {
    expect(
      plan({
        proposal: { verdict: "request_changes", at: 1 },
        policy: allowed(false, false),
      }),
    ).toMatchObject({
      kind: "send",
      verdict: "comment",
      reasons: ["The review policy doesn't allow requesting changes."],
    });
  });

  it("sends a comment under 'Send as Comment', whatever the bot proposed", () => {
    expect(plan({ then: "comment" })).toMatchObject({
      kind: "send",
      verdict: "comment",
    });
    expect(plan({ then: "verdict", proposal: undefined })).toMatchObject({
      kind: "send",
      verdict: "comment",
      body: "The review bot found nothing more to say.",
    });
  });

  it("keeps the drafts when Then says so, when MUST NOT send matches, when the user drafted too, or when the head moved", () => {
    expect(plan({ then: "draft" })).toEqual({
      kind: "keep",
      outcome: "kept",
      reasons: [],
    });
    expect(plan({ policy: allowed(true, true, false) })).toMatchObject({
      kind: "keep",
      outcome: "kept",
    });
    expect(plan({ foreignDrafts: true })).toMatchObject({
      kind: "keep",
      outcome: "kept",
    });
    expect(plan({ currentHead: "head-2" })).toMatchObject({
      kind: "keep",
      outcome: "head_moved",
    });
  });
});

describe("the review bot's runs to send (#988)", () => {
  const run = (
    state: "done" | "ready" | "working",
    patch: Record<string, unknown> = {},
  ) => ({
    id: `h-${state}`,
    state,
    pullRequest: {
      key: JSON.stringify(["deck", "github", "work", "acme/api", 1]),
      head: "head-1",
      bot: true as const,
      ...patch,
    },
  });

  it("sends a bot run once its thread is done or ready, and none with a result, the user's own or another repository's", () => {
    const sends = reviewBotSends({
      bots: [bot],
      pullRequests: [pullRequest(1)],
      records: [
        run("done"),
        run("ready"),
        run("working"),
        run("done", { result: { outcome: "kept", at: 1 } }),
        run("done", { bot: undefined }),
        {
          ...run("done"),
          pullRequest: {
            ...run("done").pullRequest,
            key: JSON.stringify(["deck", "github", "work", "acme/web", 1]),
          },
        },
      ],
    });
    expect(sends.map((send) => send.record.state)).toEqual(["done", "ready"]);
    expect(sends[0]!.pullRequest.facts.number).toBe(1);
  });
});

describe("what the bot sends, once more (#997 review)", () => {
  const base = {
    then: "verdict" as const,
    reviewedHead: "head-1",
    currentHead: "head-1",
    proposal: { verdict: "approve" as const, summary: "Fine." },
    policy: {
      allowed: { approve: true, requestChanges: true, send: true },
      reasons: [],
    },
    foreignDrafts: false,
    botComments: 0,
  };

  it("sends nothing onto a draft review at another head", () => {
    expect(reviewBotSendPlan({ ...base, draftHead: "head-0" })).toMatchObject({
      kind: "keep",
      outcome: "head_moved",
    });
  });

  it("posts nothing when the bot proposed nothing and left no comment", () => {
    expect(reviewBotSendPlan({ ...base, proposal: undefined })).toEqual({
      kind: "keep",
      outcome: "kept",
      reasons: ["The bot proposed no verdict and left no comment."],
    });
  });

  it("signs the summary and each comment, and sees a comment added or edited", () => {
    expect(
      signBotReview(
        { body: "Fine.", comments: [{ id: "c1", body: "Cap it." }] },
        "|s",
      ),
    ).toEqual({ body: "Fine.|s", comments: [{ id: "c1", body: "Cap it.|s" }] });
    const read = [{ id: "c1", body: "Cap it." }];
    expect(botDraftUnchanged(read, [{ id: "c1", body: "Cap it." }])).toBe(true);
    expect(botDraftUnchanged(read, [{ id: "c1", body: "Cap it!" }])).toBe(
      false,
    );
    expect(
      botDraftUnchanged(read, [...read, { id: "c2", body: "Mine." }]),
    ).toBe(false);
    expect(botDraftUnchanged([], undefined)).toBe(true);
  });

  it("signs what it sends with the agent and the harness", () => {
    expect(
      botSignature({ agent: "Claude Opus 5.5", harness: "Claude Code" }),
    ).toBe("\n\n---\nagent: Claude Opus 5.5\nharness: Claude Code");
  });
});
