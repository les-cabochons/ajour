import type { CodeHostApproval, CodeHostUser } from "@ajour/shared";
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
 * The author pushed after the latest review someone else gave, a bot's
 * aside, so a change request may be answered. False before any review.
 */
export function pushedSinceLastReview(item: LocalPullRequest) {
  const times = othersReviews(item)
    .filter((review) => review.verdict !== "dismissed" && !review.author.isBot)
    .map((review) => review.submittedAt);
  return times.length > 0 && item.facts.lastPushedAt > Math.max(...times);
}

/**
 * Someone other than the author, and not a bot, reviewed or commented after
 * the author's last push: activity the push can't have answered.
 */
export function activitySinceLastPush(item: LocalPullRequest) {
  const { facts } = item;
  const others = (user: CodeHostUser) =>
    !user.isBot && !sameLogin(user.login, facts.author.login);
  return (
    facts.comments.some(
      (comment) =>
        others(comment.author) && comment.createdAt > facts.lastPushedAt,
    ) ||
    facts.reviews.some(
      (review) =>
        others(review.author) &&
        review.verdict !== "dismissed" &&
        review.submittedAt > facts.lastPushedAt,
    )
  );
}

export type MergeStatus = "can-merge" | "conflicts" | "merging" | "unknown";

const MERGE_STATUS = {
  mergeable: "can-merge",
  conflicting: "conflicts",
  unknown: "unknown",
} as const satisfies Record<string, MergeStatus>;

/**
 * Merging when the pull request is set to merge on its own (the `merging`
 * fact), unless it has conflicts, which stop the merge and need the author.
 * No pull request is merging until its plugin sends the fact.
 */
export function mergeStatusOf(item: LocalPullRequest): MergeStatus {
  const status = MERGE_STATUS[item.facts.mergeability];
  return item.facts.merging && status !== "conflicts" ? "merging" : status;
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

/** A reviewer on a row: a person or a team asked to review, and their vote. */
export interface Reviewer {
  reviewer: CodeHostUser;
  vote: CodeHostApproval["vote"];
  /** A team or group, which a team review request names. */
  team: boolean;
}

/**
 * Each reviewer and their vote, in the plugin's order. Only the votes the
 * plugin sends count: from a plugin too old to send them there are none, as
 * the reviews alone can't name the teams asked.
 */
export function reviewersOf(item: LocalPullRequest): Reviewer[] {
  const teams = new Set(
    item.facts.reviewRequests
      .filter((request) => request.kind === "team")
      .map((request) => request.name.toLowerCase()),
  );
  return (item.facts.approvals ?? []).map(({ reviewer, vote }) => ({
    reviewer,
    vote,
    team: teams.has(reviewer.login.toLowerCase()),
  }));
}

/** The one review status a row shows. */
export type RowReview = "approved" | "changes-requested" | "review-requested";

/**
 * A row's review: changes requested before anything else, then fully
 * approved, then waiting while anyone asked has yet to vote. Nothing when
 * no one was asked.
 */
export function rowReviewOf(item: LocalPullRequest): RowReview | undefined {
  const statuses = reviewStatusesOf(item);
  if (statuses.has("changes-requested")) return "changes-requested";
  if (statuses.has("fully-approved")) return "approved";
  if (
    item.facts.reviewRequests.length > 0 ||
    approvalsOf(item.facts).some((approval) => approval.vote === "none")
  )
    return "review-requested";
  return undefined;
}

/** The author of the latest of `events`, if any. */
function latestAuthor(
  events: readonly { author: CodeHostUser; at: number }[],
): CodeHostUser | undefined {
  let latest: { author: CodeHostUser; at: number } | undefined;
  for (const event of events)
    if (!latest || event.at > latest.at) latest = event;
  return latest?.author;
}

/**
 * Who put the pull request on the user's plate, for its reason: who asked
 * for their review, mentioned them, replied, reviewed, commented or pushed
 * after their change request. The latest such person, as the reason is the
 * latest such event. No one for a pull request the user unsettled.
 */
export function plateActorOf(item: LocalPullRequest): CodeHostUser | undefined {
  const { facts } = item;
  const others = (user: CodeHostUser) =>
    !sameLogin(user.login, item.viewerLogin);
  const comments = facts.comments
    .filter((comment) => others(comment.author) && !comment.author.isBot)
    .map((comment) => ({ ...comment, at: comment.createdAt }));
  const reviews = facts.reviews
    .filter((review) => others(review.author))
    .map((review) => ({ ...review, at: review.submittedAt }));
  switch (item.reason) {
    case "review-requested":
      return whoAskedOf(item);
    case "mentioned":
      return latestAuthor([
        ...comments.filter((comment) => comment.mentionsViewer),
        ...reviews.filter(
          (review) => review.mentionsViewer && !review.author.isBot,
        ),
      ]);
    case "new-reply":
      return latestAuthor(
        comments.filter((comment) =>
          sameLogin(comment.author.login, facts.author.login),
        ),
      );
    case "new-comment":
      return latestAuthor(comments);
    case "new-review":
      return latestAuthor(reviews);
    case "changes-requested":
      return facts.lastPushActor;
    default:
      return undefined;
  }
}
