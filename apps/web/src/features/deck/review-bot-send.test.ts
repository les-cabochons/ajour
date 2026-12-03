import { beforeEach, expect, it, vi } from "vitest";
import { deckPullRequestKey } from "@ajour/shared/deck";
import type { Handoff } from "@ajour/shared/handoffs";
import type { DeckDraftReview } from "@/domain/deck/draft-review";
import type { ReviewBotRepository } from "@/domain/deck/review-bot";
import type { ReviewPolicyRule } from "@/domain/deck/review-policy";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import {
  guardBotReview,
  readDeckReviewHead,
  reportReviewBotResult,
  submitPullRequestReview,
} from "@/lib/app-api";
import { localStore } from "@/lib/local-store";
import { sendBotReview } from "./review-bot-send";

let policy: ReviewPolicyRule[] = [];
let drafts: DeckDraftReview[] = [];
vi.mock("@/lib/app-api", () => ({
  readDeckReviewFacts: vi.fn(async () => ({
    kinds: ["dependencies"],
    risks: [],
    paths: ["package.json"],
    changedLines: 4,
  })),
  readDeckReviewHead: vi.fn(async () => ({ head: "abc" })),
  guardBotReview: vi.fn(async () => ({ ok: true, reasons: [] })),
  submitPullRequestReview: vi.fn(async () => ({ reviewId: "r1" })),
  reportReviewBotResult: vi.fn(async (id: string) => ({ id })),
}));
vi.mock("@/lib/handoffs", () => ({ upsertHandoff: vi.fn() }));
vi.mock("@/lib/handoff-tools", () => ({
  getHandoffTools: () => [
    { pluginId: "tools", toolId: "claude", label: "Claude Code" },
  ],
}));
vi.mock("@/lib/local-store", () => ({
  localStore: {
    snapshot: () => ({ deckReviewPolicy: policy, deckDraftReviews: drafts }),
    prepareReviewSubmission: vi.fn(
      (_ref, input: { verdict: string; body: string }) => ({
        request: {
          submissionId: "s1",
          verdict: input.verdict,
          body: input.body,
          comments: [{ path: "a.ts", side: "head", line: 2, body: "Cap it." }],
        },
        sent: [],
      }),
    ),
    completeReviewSubmission: vi.fn(),
  },
}));

const target = {
  pluginId: "github",
  connectionId: "work",
  repository: "acme/web",
  number: 219,
};
const pullRequest = {
  pluginId: "github",
  connectionId: "work",
  pluginName: "GitHub",
  connectionLabel: "Work",
  facts: {
    repository: "acme/web",
    number: 219,
    headSha: "abc",
    checks: "success",
    author: { login: "dependabot", isBot: true },
  },
} as unknown as LocalPullRequest;
const bot: ReviewBotRepository = {
  ...target,
  tool: { pluginId: "tools", toolId: "claude" },
  when: "requests",
  then: "verdict",
};
const record = (head = "abc") =>
  ({
    id: "h1",
    pluginId: "tools",
    toolId: "claude",
    pullRequest: {
      key: deckPullRequestKey(target),
      head,
      root: "/x",
      bot: true,
      proposal: {
        verdict: "approve",
        summary: "Fine.",
        agent: "Claude Opus 5.5",
        at: 1,
      },
    },
  }) as unknown as Handoff;
const comment = (id: string, source?: { client: string; review?: string }) => ({
  id,
  path: "a.ts",
  side: "head" as const,
  line: 2,
  body: "Cap it.",
  lineText: "x",
  createdAt: 1,
  updatedAt: 1,
  ...(source ? { source } : {}),
});
const draftWith = (...comments: ReturnType<typeof comment>[]) => [
  { ...target, headSha: "abc", comments, updatedAt: 1 },
];

beforeEach(() => {
  drafts = [];
  vi.mocked(submitPullRequestReview).mockClear();
  vi.mocked(reportReviewBotResult).mockClear();
  vi.mocked(localStore.prepareReviewSubmission).mockClear();
  vi.mocked(localStore.completeReviewSubmission).mockClear();
});

it("approves as the bot proposed when a MAY approve rule matches, signed with the agent and the harness (#988)", async () => {
  policy = [
    {
      id: "deps",
      when: [{ kind: "author", values: ["dependabot"] }],
      outcome: "may_approve",
      instructions: "",
    },
  ];
  drafts = draftWith(comment("c1", { client: "Claude Code", review: "h1" }));
  await sendBotReview(record(), pullRequest, bot);
  const signature = "\n\n---\nagent: Claude Opus 5.5\nharness: Claude Code";
  expect(submitPullRequestReview).toHaveBeenCalledWith("github", "work", {
    submissionId: "s1",
    verdict: "approve",
    body: `Fine.${signature}`,
    comments: [
      { path: "a.ts", side: "head", line: 2, body: `Cap it.${signature}` },
    ],
  });
  expect(reportReviewBotResult).toHaveBeenCalledWith("h1", {
    outcome: "approved",
    rule: 1,
  });
});

it("sends a comment when no rule allows the approval", async () => {
  policy = [];
  await sendBotReview(record(), pullRequest, bot);
  expect(localStore.prepareReviewSubmission).toHaveBeenCalledWith(
    target,
    expect.objectContaining({ verdict: "comment" }),
  );
  expect(reportReviewBotResult).toHaveBeenCalledWith("h1", {
    outcome: "commented",
    reasons: ["No rule allows the bot to approve this pull request."],
  });
});

it("keeps the review a draft when it holds a comment another tool or the user wrote", async () => {
  drafts = draftWith(
    comment("c1", { client: "Claude Code", review: "h1" }),
    comment("c2", { client: "Codex" }),
  );
  await sendBotReview(record(), pullRequest, bot);
  expect(submitPullRequestReview).not.toHaveBeenCalled();
  expect(reportReviewBotResult).toHaveBeenCalledWith(
    "h1",
    expect.objectContaining({ outcome: "kept" }),
  );
});

it("sends nothing when the code host's head isn't the one the bot reviewed", async () => {
  vi.mocked(readDeckReviewHead).mockResolvedValueOnce({ head: "newer" });
  await sendBotReview(record(), pullRequest, bot);
  expect(submitPullRequestReview).not.toHaveBeenCalled();
  expect(reportReviewBotResult).toHaveBeenCalledWith(
    "h1",
    expect.objectContaining({ outcome: "head_moved" }),
  );
});

it("keeps the submission's name until the result is recorded, so a pass after a failed report or a restart posts once (#997 review)", async () => {
  policy = [];
  vi.mocked(reportReviewBotResult).mockRejectedValueOnce(new Error("down"));
  await expect(sendBotReview(record(), pullRequest, bot)).rejects.toThrow();
  // The draft keeps the name: nothing in memory carries the send.
  expect(localStore.completeReviewSubmission).not.toHaveBeenCalled();
  await sendBotReview(record(), pullRequest, bot);
  const names = vi
    .mocked(submitPullRequestReview)
    .mock.calls.map(([, , request]) => request.submissionId);
  expect(names).toEqual(["s1", "s1"]);
  expect(localStore.completeReviewSubmission).toHaveBeenCalledTimes(1);
  expect(reportReviewBotResult).toHaveBeenLastCalledWith(
    "h1",
    expect.objectContaining({ outcome: "commented" }),
  );
});

it("keeps the review a draft when the guard flags what the bot wrote", async () => {
  policy = [];
  vi.mocked(guardBotReview).mockResolvedValueOnce({
    ok: false,
    reasons: ["It holds what looks like a GitHub token."],
  });
  await sendBotReview(record(), pullRequest, bot);
  // The guard reads what would go, signature included.
  expect(guardBotReview).toHaveBeenLastCalledWith(
    expect.objectContaining({
      texts: ["Fine.\n\n---\nagent: Claude Opus 5.5\nharness: Claude Code"],
    }),
  );
  expect(submitPullRequestReview).not.toHaveBeenCalled();
  expect(reportReviewBotResult).toHaveBeenCalledWith("h1", {
    outcome: "kept",
    reasons: ["It holds what looks like a GitHub token."],
  });
});
