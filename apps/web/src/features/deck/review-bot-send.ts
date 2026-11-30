import { parseDeckPullRequestKey } from "@ajour/shared/deck";
import type { Handoff, ReviewBotResult } from "@ajour/shared/handoffs";
import { draftReviewOf, type DeckReviewRef } from "@/domain/deck/draft-review";
import {
  botSignature,
  reviewBotSendPlan,
  type ReviewBotRepository,
} from "@/domain/deck/review-bot";
import {
  evaluateReviewPolicy,
  reviewPolicyFactsOf,
} from "@/domain/deck/review-policy";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import {
  guardBotReview,
  readDeckReviewFacts,
  readDeckReviewHead,
  reportReviewBotResult,
  submitPullRequestReview,
} from "@/lib/app-api";
import { getHandoffTools } from "@/lib/handoff-tools";
import { upsertHandoff } from "@/lib/handoffs";
import { localStore } from "@/lib/local-store";
import { mayAlreadyBeThere, writeFailure } from "./finish-review";

/*
 * The review bot's send (#988, ADR 0026): once its thread ended, Ajour
 * reads the pull request's facts and its head from the code host, checks the
 * draft review, has the guard read exactly what would go, then checks the
 * draft is unchanged and names the submission in one synchronous step:
 * nothing the user or another tool adds meanwhile can ride along. Only the
 * run's own comments go, each signed with the agent and the tool that ran
 * it, through Finish review's path, so a retry posts once. The local API
 * keeps what went with the run, which Diagnostics records as
 * `review_bot.send`.
 */

const OUTCOME: Record<
  "approve" | "comment" | "request_changes",
  ReviewBotResult["outcome"]
> = {
  approve: "approved",
  comment: "commented",
  request_changes: "changes_requested",
};

/**
 * Results of reviews the code host took but the local API didn't record,
 * by handoff id: the next pass reports them again instead of sending again.
 */
const unreported = new Map<string, Omit<ReviewBotResult, "at">>();

async function report(
  record: Handoff,
  result: Omit<ReviewBotResult, "at">,
): Promise<void> {
  const updated = await reportReviewBotResult(record.id, result);
  upsertHandoff(updated);
}

/** The pull request's own origin, which the bot's links may name. */
function originOf(pullRequest: LocalPullRequest) {
  try {
    return new URL(pullRequest.facts.url).origin;
  } catch {
    return undefined;
  }
}

/** The tool that ran the review, as its plugin names it. */
function harnessOf(record: Handoff) {
  return (
    getHandoffTools().find(
      (tool) =>
        tool.pluginId === record.pluginId && tool.toolId === record.toolId,
    )?.label ?? record.toolId
  );
}

/** Sends, or keeps, the bot's review of `record`'s pull request. */
export async function sendBotReview(
  record: Handoff,
  pullRequest: LocalPullRequest,
  bot: ReviewBotRepository,
): Promise<void> {
  const run = record.pullRequest;
  const target = run ? parseDeckPullRequestKey(run.key) : undefined;
  if (!run || !target) return;
  const earlier = unreported.get(record.id);
  if (earlier) {
    await report(record, earlier);
    unreported.delete(record.id);
    return;
  }
  const ref: DeckReviewRef = target;
  const code = await readDeckReviewFacts({
    pullRequest: run.key,
    head: run.head,
  }).catch(() => undefined);
  const head = await readDeckReviewHead(run.key)
    .then((answer) => answer.head)
    .catch(() => undefined);
  if (!head) {
    await report(record, {
      outcome: "failed",
      error:
        "Ajour couldn't read the pull request's head from the code host, so it sent nothing.",
    });
    return;
  }

  // From here to the submission's name, nothing waits: the draft checked
  // is the draft sent.
  const state = localStore.snapshot();
  const policy = evaluateReviewPolicy(
    state.deckReviewPolicy ?? [],
    reviewPolicyFactsOf(pullRequest, code),
  );
  const draft = draftReviewOf(state.deckDraftReviews ?? [], ref);
  const ours = (draft?.comments ?? []).filter(
    (comment) => comment.source?.review === record.id,
  );
  const plan = reviewBotSendPlan({
    then: bot.then,
    reviewedHead: run.head,
    currentHead: head,
    ...(draft ? { draftHead: draft.headSha } : {}),
    proposal: run.proposal,
    policy,
    foreignDrafts: (draft?.comments.length ?? 0) > ours.length,
    botComments: ours.length,
  });
  if (plan.kind === "keep") {
    await report(record, {
      outcome: plan.outcome,
      ...(plan.reasons.length ? { reasons: plan.reasons } : {}),
    });
    return;
  }
  // The guard reads exactly what would go, then the draft must be as it
  // read it: a comment added or edited meanwhile keeps it a draft.
  const texts = [plan.body, ...ours.map((comment) => comment.body)];
  const guard = await guardBotReview({
    pullRequest: run.key,
    head: run.head,
    texts,
    ...(originOf(pullRequest) ? { origin: originOf(pullRequest)! } : {}),
  }).catch(() => ({
    ok: false,
    reasons: ["The guard didn't answer, so Ajour kept it."],
  }));
  if (!guard.ok) {
    await report(record, { outcome: "kept", reasons: guard.reasons });
    return;
  }
  const now = draftReviewOf(localStore.snapshot().deckDraftReviews ?? [], ref);
  const same =
    (now?.comments.length ?? 0) === ours.length &&
    ours.every((comment) =>
      now?.comments.some(
        (other) => other.id === comment.id && other.body === comment.body,
      ),
    );
  if (!same) {
    await report(record, {
      outcome: "kept",
      reasons: ["The draft review changed while the guard read it."],
    });
    return;
  }
  const deciding =
    plan.verdict === "approve" ? policy.decidedBy?.approve : undefined;
  const rule = deciding
    ? policy.matched.find((match) => match.rule.id === deciding)?.position
    : undefined;
  const { request, sent } = localStore.prepareReviewSubmission(ref, {
    headSha: run.head,
    verdict: plan.verdict,
    body: plan.body,
    again: false,
  });
  const signature = botSignature({
    agent: run.proposal?.agent ?? "unknown model",
    harness: harnessOf(record),
  });
  const signed = {
    ...request,
    body: `${request.body ?? plan.body}${signature}`,
    comments: request.comments.map((comment) => ({
      ...comment,
      body: `${comment.body}${signature}`,
    })),
  };

  let result;
  try {
    result = await submitPullRequestReview(
      pullRequest.pluginId,
      pullRequest.connectionId,
      signed,
    );
  } catch (error) {
    await report(record, {
      outcome: "failed",
      error: writeFailure(error, pullRequest),
    }).catch(() => undefined);
    return;
  }
  if ("uncertain" in result) {
    await report(record, {
      outcome: "failed",
      error: mayAlreadyBeThere("review", pullRequest),
    }).catch(() => undefined);
    return;
  }
  localStore.completeReviewSubmission(ref, sent);
  const done = {
    outcome: OUTCOME[plan.verdict],
    ...(plan.reasons.length ? { reasons: plan.reasons } : {}),
    ...(rule ? { rule } : {}),
  };
  // The code host has it: a failed report is reported again, never sent again.
  await report(record, done).catch(() => unreported.set(record.id, done));
}
