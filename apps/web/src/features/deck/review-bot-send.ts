import { parseDeckPullRequestKey } from "@ajour/shared/deck";
import type { Handoff, ReviewBotResult } from "@ajour/shared/handoffs";
import { draftReviewOf, type DeckReviewRef } from "@/domain/deck/draft-review";
import {
  reviewBotSendPlan,
  type ReviewBotRepository,
} from "@/domain/deck/review-bot";
import {
  evaluateReviewPolicy,
  reviewPolicyFactsOf,
} from "@/domain/deck/review-policy";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import {
  readDeckReviewFacts,
  reportReviewBotResult,
  submitPullRequestReview,
} from "@/lib/app-api";
import { upsertHandoff } from "@/lib/handoffs";
import { localStore } from "@/lib/local-store";
import { mayAlreadyBeThere, writeFailure } from "./finish-review";

/*
 * The review bot's send (#988, ADR 0026): once its thread ended, Ajour
 * checks the review policy at the head the bot reviewed, from Ajour's own
 * facts, and sends the review through Finish review's path, named before
 * it's sent so a retry posts once. The local API keeps what went with the
 * run, which Diagnostics records as `review_bot.send`.
 */

const OUTCOME: Record<
  "approve" | "comment" | "request_changes",
  ReviewBotResult["outcome"]
> = {
  approve: "approved",
  comment: "commented",
  request_changes: "changes_requested",
};

async function report(
  record: Handoff,
  result: Omit<ReviewBotResult, "at">,
): Promise<void> {
  const updated = await reportReviewBotResult(record.id, result);
  upsertHandoff(updated);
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
  const state = localStore.snapshot();
  const ref: DeckReviewRef = target;
  const code = await readDeckReviewFacts({
    pullRequest: run.key,
    head: run.head,
  }).catch(() => undefined);
  const policy = evaluateReviewPolicy(
    state.deckReviewPolicy ?? [],
    reviewPolicyFactsOf(pullRequest, code),
  );
  const draft = draftReviewOf(state.deckDraftReviews ?? [], ref);
  const plan = reviewBotSendPlan({
    then: bot.then,
    reviewedHead: run.head,
    currentHead: pullRequest.facts.headSha,
    proposal: run.proposal,
    policy,
    // Only what this run's thread added is the bot's: anything the user
    // wrote, or a tool added before the run started, keeps it a draft.
    ownDrafts:
      draft?.comments.some(
        (comment) => !comment.source || comment.createdAt < record.startedAt,
      ) ?? false,
  });
  if (plan.kind === "keep") {
    await report(record, {
      outcome: plan.outcome,
      ...(plan.reasons.length ? { reasons: plan.reasons } : {}),
    });
    return;
  }
  const deciding =
    plan.verdict === "approve" ? policy.decidedBy?.approve : undefined;
  const rule = deciding
    ? policy.matched.find((match) => match.rule.id === deciding)?.position
    : undefined;
  const { request, sent } = localStore.prepareReviewSubmission(ref, {
    headSha: draft?.headSha ?? run.head,
    verdict: plan.verdict,
    body: plan.body,
    again: false,
  });
  try {
    const result = await submitPullRequestReview(
      pullRequest.pluginId,
      pullRequest.connectionId,
      request,
    );
    if ("uncertain" in result) {
      await report(record, {
        outcome: "failed",
        error: mayAlreadyBeThere("review", pullRequest),
      });
      return;
    }
    localStore.completeReviewSubmission(ref, sent);
    await report(record, {
      outcome: OUTCOME[plan.verdict],
      ...(plan.reasons.length ? { reasons: plan.reasons } : {}),
      ...(rule ? { rule } : {}),
    });
  } catch (error) {
    await report(record, {
      outcome: "failed",
      error: writeFailure(error, pullRequest),
    }).catch(() => undefined);
  }
}
