import { deckPullRequestKey, type DeckCloneSource } from "@ajour/shared/deck";
import type { Handoff } from "@ajour/shared/handoffs";
import {
  evaluateReviewPolicy,
  reviewPolicyFactsOf,
  reviewPolicyInstructions,
  type ReviewPolicyRule,
} from "@/domain/deck/review-policy";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import { readDeckReviewFacts, startReviewHandoff } from "@/lib/app-api";
import { upsertHandoff } from "@/lib/handoffs";

/*
 * Starting a review handoff (#984, #985, #987): what the window sends the
 * local API, from the sync's facts and the review policy, which the window
 * keeps. The Review view and the review bot start reviews the same way.
 */

/** Deck's key of a pull request, which the review tools take. */
export function reviewKeyOf(pullRequest: LocalPullRequest) {
  return deckPullRequestKey({
    pluginId: pullRequest.pluginId,
    connectionId: pullRequest.connectionId,
    repository: pullRequest.facts.repository,
    number: pullRequest.facts.number,
  });
}

/** Where the sync says the repository is cloned from, or undefined. */
export function cloneSourceOf(
  pullRequest: LocalPullRequest,
): DeckCloneSource | undefined {
  const { repositoryIdentity, headRef } = pullRequest.facts;
  return repositoryIdentity
    ? { repositoryIdentity, ...(headRef ? { headRef } : {}) }
    : undefined;
}

/** What the Review prompt's pull request slots say, from the sync. */
export function reviewFactsOf(pullRequest: LocalPullRequest) {
  const { facts } = pullRequest;
  return {
    title: facts.title,
    url: facts.url,
    author: facts.author.displayName ?? facts.author.login,
    ...(facts.headRef ? { branch: facts.headRef } : {}),
    ...(facts.baseRef ? { base: facts.baseRef } : {}),
  };
}

/**
 * The review policy's instructions for the pull request at `head`, from
 * Ajour's own facts, or undefined when no rule gives any.
 */
export async function reviewPolicyFor(
  pullRequest: LocalPullRequest,
  head: string,
  policy: readonly ReviewPolicyRule[] | undefined,
) {
  if (!policy?.length) return undefined;
  const code = await readDeckReviewFacts({
    pullRequest: reviewKeyOf(pullRequest),
    head,
  }).catch(() => undefined);
  return (
    reviewPolicyInstructions(
      evaluateReviewPolicy(policy, reviewPolicyFactsOf(pullRequest, code)),
    ) || undefined
  );
}

/** Starts a review and keeps its record in the window's list. */
export async function startPullRequestReview({
  pullRequest,
  head,
  clone,
  tool,
  policy,
  promptOverride,
  bot,
}: {
  pullRequest: LocalPullRequest;
  head: string;
  clone: DeckCloneSource;
  tool: { pluginId: string; toolId: string };
  policy: readonly ReviewPolicyRule[] | undefined;
  promptOverride?: string;
  bot?: true;
}): Promise<Handoff> {
  const reviewPolicy = await reviewPolicyFor(pullRequest, head, policy);
  const record = await startReviewHandoff({
    pluginId: tool.pluginId,
    toolId: tool.toolId,
    pullRequest: reviewKeyOf(pullRequest),
    head,
    facts: reviewFactsOf(pullRequest),
    clone,
    ...(promptOverride ? { promptOverride } : {}),
    ...(reviewPolicy ? { reviewPolicy } : {}),
    ...(bot ? { bot } : {}),
  });
  upsertHandoff(record);
  return record;
}
