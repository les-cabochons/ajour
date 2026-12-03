import { useEffect, useMemo, useRef } from "react";
import { parseDeckPullRequestKey, repositoryName } from "@ajour/shared/deck";
import { showErrorToast } from "@/components/ui/toast";
import {
  reviewBotRuns,
  reviewBotSends,
  type ReviewBotRecord,
  type ReviewBotTarget,
} from "@/domain/deck/review-bot";
import { selectVisiblePullRequests } from "@/domain/pull-requests/pull-request-lifecycle";
import { useCodeHostConnections } from "@/lib/code-host-connections";
import { useHandoffs, useHandoffsReady } from "@/lib/handoffs";
import { useReviewBotState } from "@/lib/local-hooks";
import { sendBotReview } from "./review-bot-send";
import { cloneSourceOf, startPullRequestReview } from "./review-start";

/*
 * The review bot's runner (#987), mounted in the app shell: whenever the
 * synced pull requests, the review threads or the bot's repositories
 * change, it starts the reviews `reviewBotRuns` asks for, as the user's
 * Review view would, marked as the bot's. It waits for the API's list of
 * handoffs, so a launch never reviews again what the bot already reviewed.
 * Only the desktop app hands off.
 */

const isDesktop = () =>
  typeof window !== "undefined" && Boolean(window.ajourDesktop);

export function ReviewBotRunner() {
  // Only the four fields it reads: the shell re-renders it on nothing else.
  const state = useReviewBotState();
  const records = useHandoffs();
  const ready = useHandoffsReady();
  const { overview } = useCodeHostConnections();
  const bots = state.deckReviewBots;
  const policy = state.deckReviewPolicy;
  /** Repositories with a start on its way, by plugin, connection and name. */
  const starting = useRef(new Set<string>());
  /** Pull requests at a head whose start failed: tried once per head. */
  const failed = useRef(new Set<string>());

  const botRecords = useMemo(
    () =>
      records.flatMap((record): ReviewBotRecord[] => {
        if (!record.pullRequest?.bot) return [];
        const target = parseDeckPullRequestKey(record.pullRequest.key);
        return target
          ? [
              {
                pullRequest: target,
                head: record.pullRequest.head,
                state: record.state,
              },
            ]
          : [];
      }),
    [records],
  );
  const userDrafts = useMemo(
    () =>
      // Any draft review keeps the bot out: the user's comments, another
      // tool's, or an earlier run's kept for the user to read (#988).
      (state.deckDraftReviews ?? []).flatMap((review): ReviewBotTarget[] =>
        review.comments.length > 0 || review.submission
          ? [
              {
                pluginId: review.pluginId,
                connectionId: review.connectionId,
                repository: review.repository,
                number: review.number,
              },
            ]
          : [],
      ),
    [state.deckDraftReviews],
  );

  useEffect(() => {
    if (!isDesktop() || !ready || !bots?.length) return;
    const visible = selectVisiblePullRequests(
      state.pullRequests ?? [],
      overview,
      Date.now(),
    );
    const runs = reviewBotRuns({
      bots,
      pullRequests: visible,
      records: botRecords,
      userDrafts,
    });
    for (const { bot, pullRequest } of runs) {
      const repository = JSON.stringify([
        bot.pluginId,
        bot.connectionId,
        bot.repository.toLowerCase(),
      ]);
      const attempt = JSON.stringify([
        pullRequest._id,
        pullRequest.facts.headSha,
      ]);
      const clone = cloneSourceOf(pullRequest);
      if (starting.current.has(repository) || failed.current.has(attempt))
        continue;
      if (!clone) {
        failed.current.add(attempt);
        continue;
      }
      starting.current.add(repository);
      void startPullRequestReview({
        pullRequest,
        head: pullRequest.facts.headSha,
        clone,
        tool: bot.tool,
        policy,
        bot: true,
      })
        .catch((error: unknown) => {
          failed.current.add(attempt);
          showErrorToast({
            title: `The review bot couldn't review ${repositoryName(pullRequest.facts.repository)}#${pullRequest.facts.number}`,
            description:
              error instanceof Error ? error.message : "The tool refused it.",
          });
        })
        .finally(() => starting.current.delete(repository));
    }
  }, [
    ready,
    bots,
    policy,
    state.pullRequests,
    overview,
    botRecords,
    userDrafts,
  ]);

  /** Bot runs whose review is being sent, by handoff id. */
  const sending = useRef(new Set<string>());
  // Once a bot's thread ended, Ajour sends its review as Then and the
  // review policy say (#988). A failure waits for the user's Retry.
  useEffect(() => {
    if (!isDesktop() || !ready || !bots?.length) return;
    const sends = reviewBotSends({
      records,
      bots,
      pullRequests: state.pullRequests ?? [],
    });
    for (const { record, bot, pullRequest } of sends) {
      if (sending.current.has(record.id)) continue;
      sending.current.add(record.id);
      // sendBotReview reports its own failure on the run, which the
      // Review view shows with Retry.
      void sendBotReview(record, pullRequest, bot)
        .catch(() => undefined)
        .finally(() => sending.current.delete(record.id));
    }
  }, [ready, bots, records, state.pullRequests]);

  return null;
}
