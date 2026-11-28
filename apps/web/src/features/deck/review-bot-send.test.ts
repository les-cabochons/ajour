import { beforeEach, expect, it, vi } from "vitest";
import { deckPullRequestKey } from "@ajour/shared/deck";
import type { Handoff } from "@ajour/shared/handoffs";
import type { ReviewBotRepository } from "@/domain/deck/review-bot";
import type { ReviewPolicyRule } from "@/domain/deck/review-policy";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import { reportReviewBotResult, submitPullRequestReview } from "@/lib/app-api";
import { localStore } from "@/lib/local-store";
import { sendBotReview } from "./review-bot-send";

let policy: ReviewPolicyRule[] = [];
vi.mock("@/lib/app-api", () => ({
  readDeckReviewFacts: vi.fn(async () => ({
    kinds: ["dependencies"],
    risks: [],
    paths: ["package.json"],
    changedLines: 4,
  })),
  submitPullRequestReview: vi.fn(async () => ({ reviewId: "r1" })),
  reportReviewBotResult: vi.fn(async (id: string) => ({ id })),
}));
vi.mock("@/lib/handoffs", () => ({ upsertHandoff: vi.fn() }));
vi.mock("@/lib/local-store", () => ({
  localStore: {
    snapshot: () => ({ deckReviewPolicy: policy, deckDraftReviews: [] }),
    prepareReviewSubmission: vi.fn((_ref, input: { verdict: string }) => ({
      request: { verdict: input.verdict },
      sent: [],
    })),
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
    pullRequest: {
      key: deckPullRequestKey(target),
      head,
      root: "/x",
      bot: true,
      proposal: { verdict: "approve", summary: "Fine.", at: 1 },
    },
  }) as unknown as Handoff;

beforeEach(() => {
  vi.mocked(submitPullRequestReview).mockClear();
  vi.mocked(reportReviewBotResult).mockClear();
  vi.mocked(localStore.prepareReviewSubmission).mockClear();
});

it("approves as the bot proposed when a MAY approve rule matches, and names the rule (#988)", async () => {
  policy = [
    {
      id: "deps",
      when: [{ kind: "author", values: ["dependabot"] }],
      outcome: "may_approve",
      instructions: "",
    },
  ];
  await sendBotReview(record(), pullRequest, bot);
  expect(localStore.prepareReviewSubmission).toHaveBeenCalledWith(target, {
    headSha: "abc",
    verdict: "approve",
    body: "Fine.",
    again: false,
  });
  expect(submitPullRequestReview).toHaveBeenCalledWith("github", "work", {
    verdict: "approve",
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

it("sends nothing when the head moved since the bot reviewed it", async () => {
  await sendBotReview(record("old"), pullRequest, bot);
  expect(submitPullRequestReview).not.toHaveBeenCalled();
  expect(reportReviewBotResult).toHaveBeenCalledWith(
    "h1",
    expect.objectContaining({ outcome: "head_moved" }),
  );
});
