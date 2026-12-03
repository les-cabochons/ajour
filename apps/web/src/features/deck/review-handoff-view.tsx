import { useEffect, useMemo, useState } from "react";
import { repositoryName, type DeckCloneSource } from "@ajour/shared/deck";
import { fillReviewPrompt } from "@ajour/shared/handoff-templates";
import type { Handoff, ReviewBotResult } from "@ajour/shared/handoffs";
import { showActionToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { DeckDraftComment } from "@/domain/deck/draft-review";
import { getHandoffChip, type HandoffTool } from "@/domain/handoffs/handoffs";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import { openHandoffThread } from "@/features/backlog/handoff-workflow";
import { HandoffToolIcon } from "@/features/backlog/handoff-button";
import { AppApiError, getHandoffTemplates } from "@/lib/app-api";
import {
  hasSeenHandoffNotice,
  markHandoffNoticeSeen,
  setLastHandoffTool,
  useHandoffTools,
  useLastHandoffTool,
} from "@/lib/handoff-tools";
import { useHandoffs } from "@/lib/handoffs";
import { useLocalState } from "@/lib/local-hooks";
import { sendBotReview } from "./review-bot-send";
import {
  reviewFactsOf,
  reviewKeyOf,
  reviewPolicyFor,
  startPullRequestReview,
} from "./review-start";

/*
 * The dock's Review view (#985): hands the pull request to a handoff tool
 * that reviews it in Deck's worktree at the head and adds its findings to
 * the draft review, then follows its threads. See "Hand off a review" in
 * docs/agents/ux-spec.md.
 */

/** The pull request's review threads, newest first. */
/** After this long, the start note says Ajour may be cloning (#1005). */
const SLOW_START_MS = 3_000;

export function useReviewHandoffs(pullRequest: LocalPullRequest) {
  const all = useHandoffs();
  const key = reviewKeyOf(pullRequest);
  return useMemo(
    () =>
      all
        .filter((record) => record.pullRequest?.key === key)
        .sort((a, b) => b.startedAt - a.startedAt),
    [all, key],
  );
}

/** The dock launcher's mark: a review that works, or one that needs the user. */
export function reviewMark(
  records: readonly Handoff[],
): "working" | "needs-you" | undefined {
  if (records.some((record) => record.state === "needs-you"))
    return "needs-you";
  return records.some((record) => record.state === "working")
    ? "working"
    : undefined;
}

const shortHead = (head: string) => head.slice(0, 7);

/** What the review bot did once its thread ended (#988), in a line. */
export function resultLine(result: ReviewBotResult): string {
  const why = result.reasons?.length ? ` ${result.reasons.join(" ")}` : "";
  switch (result.outcome) {
    case "approved":
      return `Approved by the review bot${result.rule ? ` · rule ${result.rule}` : ""}.`;
    case "commented":
      return `Sent as Comment.${why}`;
    case "changes_requested":
      return "Requested changes.";
    case "kept":
      return `Kept as draft.${why}`;
    case "head_moved":
      return `Nothing sent.${why}`;
    case "failed":
      return `Couldn't send the review: ${result.error ?? "the code host refused it."}`;
  }
}

function draftPlace(comment: DeckDraftComment) {
  return `${comment.path}:${comment.startLine ? `${comment.startLine}-` : ""}${comment.line}`;
}

export function ReviewHandoffView({
  pullRequest,
  head,
  clone,
  records,
  drafts,
  onShowDraft,
  onChooseClone,
}: {
  pullRequest: LocalPullRequest;
  /** The head the page shows. */
  head: string | undefined;
  clone: DeckCloneSource | undefined;
  records: readonly Handoff[];
  /** The draft comments the user's tools added. */
  drafts: readonly DeckDraftComment[];
  onShowDraft: (comment: DeckDraftComment) => void;
  onChooseClone: () => void;
}) {
  const tools = useHandoffTools();
  const last = useLastHandoffTool();
  const { deckReviewPolicy: policy, deckReviewBots: bots } = useLocalState();
  const [starting, setStarting] = useState<string>();
  /** The start runs long: Ajour may be cloning the repository (#1005). */
  const [slowStart, setSlowStart] = useState(false);
  useEffect(() => {
    if (!starting) {
      setSlowStart(false);
      return;
    }
    const timer = window.setTimeout(() => setSlowStart(true), SLOW_START_MS);
    return () => window.clearTimeout(timer);
  }, [starting]);
  const [error, setError] = useState<string>();
  const [needsClone, setNeedsClone] = useState(false);
  const [notice, setNotice] = useState<HandoffTool>();
  const [prompt, setPrompt] = useState<{ tool: HandoffTool; text: string }>();
  const ordered = useMemo(
    () =>
      [...tools].sort(
        (a, b) => Number(b.key === last) - Number(a.key === last),
      ),
    [tools, last],
  );
  const { facts } = pullRequest;
  const name = repositoryName(facts.repository);
  const ref = `${name}#${facts.number}`;
  const key = reviewKeyOf(pullRequest);

  const policyFor = (at: string) => reviewPolicyFor(pullRequest, at, policy);

  const start = async (tool: HandoffTool, promptOverride?: string) => {
    if (!head || !clone) return;
    setStarting(tool.key);
    setError(undefined);
    setNeedsClone(false);
    try {
      const record = await startPullRequestReview({
        pullRequest,
        head,
        clone,
        tool,
        policy,
        ...(promptOverride ? { promptOverride } : {}),
      });
      setLastHandoffTool(tool.key);
      setPrompt(undefined);
      showActionToast({
        title: `${tool.label} is reviewing #${facts.number}`,
        actionLabel: "Open",
        onAction: () => void openHandoffThread(record.id),
        timeout: 8_000,
      });
    } catch (cause) {
      if (cause instanceof AppApiError && cause.payload?.cloneNotChosen)
        setNeedsClone(true);
      setError(
        cause instanceof Error ? cause.message : "The tool refused the review.",
      );
    } finally {
      setStarting(undefined);
    }
  };

  /** The first review per tool on this device says what the tool receives. */
  const ask = (tool: HandoffTool) => {
    if (hasSeenHandoffNotice(`review:${tool.key}`)) void start(tool);
    else setNotice(tool);
  };

  const openPrompt = async (tool: HandoffTool) => {
    if (!head) return;
    setError(undefined);
    try {
      const templates = await getHandoffTemplates(tool.pluginId);
      setPrompt({
        tool,
        text: fillReviewPrompt(templates.review ?? "", {
          pullRequest: {
            id: key,
            ref,
            number: facts.number,
            ...reviewFactsOf(pullRequest),
            head,
            // The API reads the description and fills it as the review starts.
            description: "{{pr.description}}",
          },
          repoName: name,
          ...(await policyFor(head).then((reviewPolicy) =>
            reviewPolicy ? { reviewPolicy } : {},
          )),
        }),
      });
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Couldn't read the prompt.",
      );
    }
  };

  const botFor = (record: Handoff) =>
    bots?.find(
      (bot) =>
        bot.pluginId === pullRequest.pluginId &&
        bot.connectionId === pullRequest.connectionId &&
        bot.repository.toLowerCase() ===
          pullRequest.facts.repository.toLowerCase() &&
        record.pullRequest?.bot,
    );

  const toolLabel = (record: Handoff) =>
    tools.find(
      (tool) =>
        tool.pluginId === record.pluginId && tool.toolId === record.toolId,
    )?.label ?? record.toolId;

  return (
    <div className="deck-review-handoff">
      {records.length ? (
        <section className="deck-view-group" aria-label="Reviews">
          <ul className="deck-view-list">
            {records.map((record) => {
              const chip = getHandoffChip(record, {
                toolLabel: toolLabel(record),
              });
              const result = record.pullRequest?.result;
              const bot = record.pullRequest?.bot ? botFor(record) : undefined;
              return (
                <li key={record.id} className="flex flex-col">
                  <span className="deck-view-row">
                    <span className="deck-view-row-name">
                      {toolLabel(record)}
                      {record.pullRequest?.bot ? " · review bot" : ""}
                    </span>
                    <span className="deck-view-row-detail">
                      {chip.label}
                      {record.pullRequest
                        ? ` · at ${shortHead(record.pullRequest.head)}`
                        : ""}
                    </span>
                    <Button
                      variant="ghost"
                      size="xs"
                      aria-label={`Open the review in ${toolLabel(record)}`}
                      onClick={() => void openHandoffThread(record.id)}
                    >
                      Open
                    </Button>
                  </span>
                  {result ? (
                    <span className="deck-view-note">
                      {resultLine(result)}
                      {result.outcome === "failed" && bot ? (
                        <>
                          {" "}
                          <Button
                            variant="link"
                            size="xs"
                            onClick={() =>
                              void sendBotReview(record, pullRequest, bot)
                            }
                          >
                            Retry
                          </Button>
                        </>
                      ) : null}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      {drafts.length ? (
        <section
          className="deck-view-group"
          aria-label="Draft comments from your tools"
        >
          <h3 className="deck-view-group-title">
            <span>Their drafts</span>
            <span className="deck-view-group-trailing">{drafts.length}</span>
          </h3>
          <ul className="deck-view-list">
            {drafts.map((comment) => (
              <li key={comment.id}>
                <button
                  type="button"
                  className="deck-thread-entry"
                  onClick={() => onShowDraft(comment)}
                >
                  <span className="deck-thread-entry-text">
                    <span className="deck-thread-entry-location">
                      {draftPlace(comment)}
                    </span>
                    <span className="deck-thread-entry-body">
                      {comment.body}
                    </span>
                    <span className="deck-thread-entry-meta">
                      {comment.source?.client}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section
        className="deck-view-group"
        aria-label={records.length ? "Review again with" : "Review with"}
      >
        <h3 className="deck-view-group-title">
          <span>{records.length ? "Review again with" : "Review with"}</span>
        </h3>
        {!clone ? (
          <p className="deck-view-note">
            The code host doesn't say where this repository is cloned from, so
            Ajour can't check it out for a review.
          </p>
        ) : !head ? (
          <p className="deck-view-note">
            A review waits until the changes show.
          </p>
        ) : (
          <p className="deck-view-note">
            Starts in a worktree at the head, pr-{facts.number} at{" "}
            {shortHead(head)}, in your clone of {name}. The tool's comments go
            to your draft review.
          </p>
        )}
        {ordered.length === 0 ? (
          <p className="deck-view-note">
            Turn on a handoff tool in its plugin's Handoff tools to review with
            it.
          </p>
        ) : (
          <ul className="deck-view-list">
            {ordered.map((tool) => (
              <li key={tool.key} className="deck-view-row">
                <Button
                  variant="ghost"
                  size="sm"
                  className="deck-view-row-name justify-start"
                  disabled={!head || !clone || starting !== undefined}
                  onClick={() => ask(tool)}
                  aria-label={`Review with ${tool.label}`}
                >
                  <HandoffToolIcon tool={tool} />
                  {tool.label}
                  {tool.key === last ? (
                    <span className="deck-view-row-detail">last used</span>
                  ) : null}
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={!head || !clone || starting !== undefined}
                  aria-label={`Review prompt for ${tool.label}`}
                  onClick={() => void openPrompt(tool)}
                >
                  Review prompt…
                </Button>
              </li>
            ))}
          </ul>
        )}
        {starting ? (
          <p className="deck-view-note" role="status">
            {slowStart
              ? `Still starting. Without your clone of ${name}, Ajour clones it the first time, which can take a few minutes.`
              : "Starting the review…"}
          </p>
        ) : null}
      </section>
      {notice ? (
        <section
          className="deck-view-group"
          role="alertdialog"
          aria-label={`Review with ${notice.label}`}
        >
          <p className="deck-view-note">
            {notice.label} receives this pull request's code at its head, its
            description and its threads, and sends them to its model provider.
            Ajour itself sends them nowhere else.
          </p>
          <div className="deck-view-footer">
            <Button
              size="sm"
              onClick={() => {
                markHandoffNoticeSeen(`review:${notice.key}`);
                setNotice(undefined);
                void start(notice);
              }}
            >
              Review
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setNotice(undefined)}
            >
              Cancel
            </Button>
          </div>
        </section>
      ) : null}
      {prompt ? (
        <section
          className="deck-view-group"
          aria-label={`Review prompt for ${prompt.tool.label}`}
        >
          {hasSeenHandoffNotice(`review:${prompt.tool.key}`) ? null : (
            <p className="deck-view-note">
              {prompt.tool.label} receives this pull request's code at its head,
              its description and its threads, and sends them to its model
              provider. Ajour itself sends them nowhere else.
            </p>
          )}
          <Textarea
            rows={8}
            aria-label="Review prompt"
            value={prompt.text}
            onChange={(event) =>
              setPrompt({ ...prompt, text: event.target.value })
            }
          />
          <div className="deck-view-footer">
            <Button
              size="sm"
              disabled={!prompt.text.trim() || starting !== undefined}
              onClick={() => {
                markHandoffNoticeSeen(`review:${prompt.tool.key}`);
                void start(prompt.tool, prompt.text);
              }}
            >
              Start review
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setPrompt(undefined)}
            >
              Cancel
            </Button>
          </div>
        </section>
      ) : null}
      {error ? (
        <p role="alert" className="deck-view-note text-destructive">
          {error}
          {needsClone ? (
            <>
              {" "}
              <Button variant="link" size="xs" onClick={onChooseClone}>
                Choose your clone…
              </Button>
            </>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
