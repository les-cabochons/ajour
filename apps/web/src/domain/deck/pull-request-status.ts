import type { CodeHostUser } from "@ajour/shared";
import {
  isPullRequestSnoozed,
  type LocalPullRequest,
} from "@/domain/pull-requests/pull-request-lifecycle";
import { approvalsOf } from "./review-status";

/*
 * What Deck derives from a pull request's synced facts and its local state:
 * its review status, whether the author pushed since the last review, its
 * merge status, its triage and who asked for the user's review. Deck's
 * section filters (`deck-sections.ts`) and its rows read them, so a row and
 * its section never disagree.
 */

const sameLogin = (left: string, right: string) =>
  left.toLowerCase() === right.toLowerCase();

/** The reviews of anyone but the pull request's author. */
const othersReviews = (item: LocalPullRequest) =>
  item.facts.reviews.filter(
    (review) => !sameLogin(review.author.login, item.facts.author.login),
  );

/**
 * Review status. A pull request can have several at once, such as a review
 * requested from the user while it already has approvals.
 */
export type ReviewStatus =
  | "review-requested"
  | "you-reviewed"
  | "changes-requested"
  | "has-approvals"
  | "fully-approved"
  | "no-reviews";

/**
 * Fully approved: at least one approval, no change request or Azure DevOps
 * rejection, and every reviewer the code host requires approved.
 */
export function reviewStatusesOf(item: LocalPullRequest): Set<ReviewStatus> {
  const { facts } = item;
  const statuses = new Set<ReviewStatus>();
  if (facts.reviewRequests.some((request) => request.includesViewer))
    statuses.add("review-requested");
  if (
    facts.reviews.some((review) =>
      sameLogin(review.author.login, item.viewerLogin),
    )
  )
    statuses.add("you-reviewed");
  const approvals = approvalsOf(facts);
  const approved = approvals.some((approval) => approval.vote === "approved");
  const changesRequested = approvals.some(
    (approval) =>
      approval.vote === "changes_requested" || approval.vote === "rejected",
  );
  if (changesRequested) statuses.add("changes-requested");
  if (approved) statuses.add("has-approvals");
  if (
    approvals.every((approval) => approval.vote === "none") &&
    othersReviews(item).length === 0
  )
    statuses.add("no-reviews");
  if (
    approved &&
    !changesRequested &&
    approvals.every(
      (approval) => !approval.required || approval.vote === "approved",
    )
  )
    statuses.add("fully-approved");
  return statuses;
}

/**
 * The author pushed after the latest review someone else gave, so a change
 * request may be answered. False before any review.
 */
export function pushedSinceLastReview(item: LocalPullRequest) {
  const times = othersReviews(item)
    .filter((review) => review.verdict !== "dismissed")
    .map((review) => review.submittedAt);
  return times.length > 0 && item.facts.lastPushedAt > Math.max(...times);
}

export type MergeStatus = "can-merge" | "conflicts" | "unknown";

const MERGE_STATUS = {
  mergeable: "can-merge",
  conflicting: "conflicts",
  unknown: "unknown",
} as const satisfies Record<string, MergeStatus>;

export function mergeStatusOf(item: LocalPullRequest): MergeStatus {
  return MERGE_STATUS[item.facts.mergeability];
}

/** Where the pull request is in the user's triage. */
export type Triage = "on-your-plate" | "snoozed" | "settled";

export function triageOf(item: LocalPullRequest, now: number): Triage {
  if (item.status === "settled") return "settled";
  return isPullRequestSnoozed(item, now) ? "snoozed" : "on-your-plate";
}

/**
 * Who asked for the user's review: the author of the latest review request
 * that includes them. Unknown from a plugin that sends no request events.
 */
export function whoAskedOf(item: LocalPullRequest): CodeHostUser | undefined {
  let latest: { author: CodeHostUser; createdAt: number } | undefined;
  for (const event of item.facts.reviewRequestEvents ?? [])
    if (event.includesViewer && (!latest || event.createdAt > latest.createdAt))
      latest = event;
  return latest?.author;
}
