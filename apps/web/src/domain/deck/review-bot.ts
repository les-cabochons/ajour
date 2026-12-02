import { z } from "zod";
import { parseDeckPullRequestKey } from "@ajour/shared/deck";
import { handoffMayRun, type Handoff } from "@ajour/shared/handoffs";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";

/*
 * The review bot (#987): per repository, Ajour hands a pull request to a
 * handoff tool by itself when it asks for the user's review, and, under
 * "Requests and new commits", again at each new head. Once per head, one
 * review per repository at a time, never the user's own pull request, and
 * never one holding the user's own draft review. The window runs it while
 * Ajour runs.
 */

export const reviewBotRepositorySchema = z.object({
  pluginId: z.string().min(1),
  connectionId: z.string().min(1),
  repository: z.string().min(1).max(240),
  /** The handoff tool that reviews. */
  tool: z.object({
    pluginId: z.string().min(1),
    toolId: z.string().min(1),
  }),
  when: z.enum(["requests", "requests-and-commits"]),
  /**
   * What Ajour does with the result: keep the drafts, send a comment
   * review, or send with the verdict the review policy allows (#988).
   */
  then: z.enum(["draft", "comment", "verdict"]),
});
export type ReviewBotRepository = z.infer<typeof reviewBotRepositorySchema>;

/** A pull request's identity, as Deck names it. */
export interface ReviewBotTarget {
  pluginId: string;
  connectionId: string;
  repository: string;
  number: number;
}

/** A review the bot ran, as its handoff record says. */
export interface ReviewBotRecord {
  pullRequest: ReviewBotTarget;
  head: string;
  state: Handoff["state"];
}

export interface ReviewBotRun {
  bot: ReviewBotRepository;
  pullRequest: LocalPullRequest;
}

const sameRepository = (
  left: { pluginId: string; connectionId: string; repository: string },
  right: { pluginId: string; connectionId: string; repository: string },
) =>
  left.pluginId === right.pluginId &&
  left.connectionId === right.connectionId &&
  left.repository.toLowerCase() === right.repository.toLowerCase();

const samePullRequest = (left: ReviewBotTarget, right: ReviewBotTarget) =>
  sameRepository(left, right) && left.number === right.number;

const targetOf = (item: LocalPullRequest): ReviewBotTarget => ({
  pluginId: item.pluginId,
  connectionId: item.connectionId,
  repository: item.facts.repository,
  number: item.facts.number,
});

const running = (record: ReviewBotRecord) => handoffMayRun(record.state);

/**
 * The reviews to start now: at most one per repository, the one that has
 * waited longest, and none in a repository where one still runs.
 */
export function reviewBotRuns({
  bots,
  pullRequests,
  records,
  userDrafts,
}: {
  bots: readonly ReviewBotRepository[];
  /** The pull requests Deck shows. */
  pullRequests: readonly LocalPullRequest[];
  /** The reviews the bot ran, on any pull request. */
  records: readonly ReviewBotRecord[];
  /** The pull requests whose draft review holds a comment the user wrote. */
  userDrafts: readonly ReviewBotTarget[];
}): ReviewBotRun[] {
  return bots.flatMap((bot): ReviewBotRun[] => {
    if (
      records.some(
        (record) => running(record) && sameRepository(record.pullRequest, bot),
      )
    )
      return [];
    const candidates = pullRequests.filter((item) => {
      const target = targetOf(item);
      if (!sameRepository(target, bot)) return false;
      if (item.facts.state !== "open" || item.facts.viewerIsAuthor)
        return false;
      if (userDrafts.some((draft) => samePullRequest(draft, target)))
        return false;
      const ranHere = records.filter((record) =>
        samePullRequest(record.pullRequest, target),
      );
      if (ranHere.some((record) => record.head === item.facts.headSha))
        return false;
      const asked = item.facts.reviewRequests.some(
        (request) => request.includesViewer,
      );
      if (bot.when === "requests") return asked && ranHere.length === 0;
      return asked || ranHere.length > 0;
    });
    const first = [...candidates].sort(
      (a, b) => a.activeAt - b.activeAt || a._id.localeCompare(b._id),
    )[0];
    return first ? [{ bot, pullRequest: first }] : [];
  });
}

/** The stored repositories it can read: one it can't read drops alone. */
export function normalizeReviewBots(value: unknown): ReviewBotRepository[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    const parsed = reviewBotRepositorySchema.safeParse(raw);
    return parsed.success ? [parsed.data] : [];
  });
}

export type ReviewBotVerdict = "approve" | "comment" | "request_changes";

export type ReviewBotSendPlan =
  | {
      kind: "send";
      verdict: ReviewBotVerdict;
      body: string;
      /** Why the proposed verdict went as a comment. */
      reasons: string[];
    }
  | { kind: "keep"; outcome: "kept" | "head_moved"; reasons: string[] };

/**
 * What the review bot sends once its thread ended (#988, ADR 0026): the
 * verdict the bot proposed, as far as the review policy allows it, else a
 * comment; nothing when Then keeps the drafts, a MUST NOT send rule
 * matches, the user wrote in the draft review too, or the head moved
 * since the bot reviewed it.
 */
export function reviewBotSendPlan({
  then,
  reviewedHead,
  currentHead,
  proposal,
  policy,
  foreignDrafts,
  botComments,
  draftHead,
}: {
  then: ReviewBotRepository["then"];
  reviewedHead: string;
  /** The head as the code host has it right before the send. */
  currentHead: string;
  /** The draft review's head, when there is one. */
  draftHead?: string;
  proposal:
    { verdict: ReviewBotVerdict; summary?: string; at?: number } | undefined;
  /** The review policy at the reviewed head. */
  policy: {
    allowed: { approve: boolean; requestChanges: boolean; send: boolean };
    reasons: string[];
  };
  /**
   * The draft review holds a comment this run didn't add: the user's, or
   * another tool's. Only a run's own comments go out with its review.
   */
  foreignDrafts: boolean;
  /** The comments this run added to the draft review. */
  botComments: number;
}): ReviewBotSendPlan {
  if (
    currentHead !== reviewedHead ||
    (draftHead !== undefined && draftHead !== reviewedHead)
  )
    return {
      kind: "keep",
      outcome: "head_moved",
      reasons: ["New commits came in after the bot's review."],
    };
  if (then === "draft") return { kind: "keep", outcome: "kept", reasons: [] };
  if (foreignDrafts)
    return {
      kind: "keep",
      outcome: "kept",
      reasons: [
        "The draft review holds comments the bot didn't write: it's yours to send.",
      ],
    };
  if (!proposal && botComments === 0)
    return {
      kind: "keep",
      outcome: "kept",
      reasons: ["The bot proposed no verdict and left no comment."],
    };
  if (!policy.allowed.send)
    return {
      kind: "keep",
      outcome: "kept",
      reasons: ["The review policy says the bot must not send."],
    };
  const body =
    proposal?.summary?.trim() || "The review bot found nothing more to say.";
  const proposed =
    then === "verdict" ? (proposal?.verdict ?? "comment") : "comment";
  if (proposed === "approve" && !policy.allowed.approve)
    return { kind: "send", verdict: "comment", body, reasons: policy.reasons };
  if (proposed === "request_changes" && !policy.allowed.requestChanges)
    return {
      kind: "send",
      verdict: "comment",
      body,
      reasons: ["The review policy doesn't allow requesting changes."],
    };
  return { kind: "send", verdict: proposed, body, reasons: [] };
}

/** A review handoff record, as far as the bot reads it. */
export interface ReviewBotRunRecord {
  id: string;
  state: Handoff["state"];
  pullRequest?: {
    key: string;
    head: string;
    bot?: true;
    result?: unknown;
  };
}

/**
 * The bot's runs whose review Ajour sends now (#988): their thread is Done
 * or Ready, nothing was sent for them yet, and the bot is still on for the
 * repository of a pull request Deck lists. A failed send waits for Retry.
 */
export function reviewBotSends<Run extends ReviewBotRunRecord>({
  records,
  bots,
  pullRequests,
}: {
  records: readonly Run[];
  bots: readonly ReviewBotRepository[];
  pullRequests: readonly LocalPullRequest[];
}): { record: Run; bot: ReviewBotRepository; pullRequest: LocalPullRequest }[] {
  return records.flatMap((record) => {
    const run = record.pullRequest;
    if (!run?.bot || run.result) return [];
    if (record.state !== "done" && record.state !== "ready") return [];
    const target = parseDeckPullRequestKey(run.key);
    if (!target) return [];
    const bot = bots.find((candidate) => sameRepository(candidate, target));
    const pullRequest = pullRequests.find((item) =>
      samePullRequest(targetOf(item), target),
    );
    return bot && pullRequest ? [{ record, bot, pullRequest }] : [];
  });
}

/**
 * What Ajour adds to everything the review bot sends, its summary and each
 * comment, so readers know an agent wrote it: the model the bot said it
 * runs, and the tool that ran it. The bot can't leave it out.
 */
export function botSignature({
  agent,
  harness,
}: {
  agent: string;
  harness: string;
}): string {
  return `\n\n---\nagent: ${agent}\nharness: ${harness}`;
}

/** A review as it goes to the code host, each text signed. */
export function signBotReview<Comment extends { body: string }>(
  review: { body: string; comments: readonly Comment[] },
  signature: string,
): { body: string; comments: Comment[] } {
  return {
    body: `${review.body}${signature}`,
    comments: review.comments.map((comment) => ({
      ...comment,
      body: `${comment.body}${signature}`,
    })),
  };
}

/**
 * Whether the draft review still holds exactly the run's comments the send
 * read, unedited: a comment added or edited meanwhile keeps it a draft.
 */
export function botDraftUnchanged(
  read: readonly { id: string; body: string }[],
  now: readonly { id: string; body: string }[] | undefined,
): boolean {
  return (
    (now?.length ?? 0) === read.length &&
    read.every((comment) =>
      now?.some(
        (other) => other.id === comment.id && other.body === comment.body,
      ),
    )
  );
}
