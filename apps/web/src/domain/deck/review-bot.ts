import { z } from "zod";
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
  state: string;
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

const running = (record: ReviewBotRecord) =>
  record.state === "working" ||
  record.state === "needs-you" ||
  record.state === "started";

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
