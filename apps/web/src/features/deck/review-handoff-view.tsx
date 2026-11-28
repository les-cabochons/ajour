import { useMemo, useState } from "react";
import {
  deckPullRequestKey,
  repositoryName,
  type DeckCloneSource,
} from "@ajour/shared/deck";
import { fillReviewPrompt } from "@ajour/shared/handoff-templates";
import type { Handoff } from "@ajour/shared/handoffs";
import { showActionToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { DeckDraftComment } from "@/domain/deck/draft-review";
import {
  evaluateReviewPolicy,
  reviewPolicyFactsOf,
  reviewPolicyInstructions,
} from "@/domain/deck/review-policy";
import { getHandoffChip, type HandoffTool } from "@/domain/handoffs/handoffs";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import { openHandoffThread } from "@/features/backlog/handoff-workflow";
import { HandoffToolIcon } from "@/features/backlog/handoff-button";
import {
  AppApiError,
  getHandoffTemplates,
  readDeckReviewFacts,
  startReviewHandoff,
} from "@/lib/app-api";
import {
  hasSeenHandoffNotice,
  markHandoffNoticeSeen,
  setLastHandoffTool,
  useHandoffTools,
  useLastHandoffTool,
} from "@/lib/handoff-tools";
import { upsertHandoff, useHandoffs } from "@/lib/handoffs";
import { useLocalState } from "@/lib/local-hooks";

/*
 * The dock's Review view (#985): hands the pull request to a handoff tool
 * that reviews it in Deck's worktree at the head and adds its findings to
 * the draft review, then follows its threads. See "Hand off a review" in
 * docs/agents/ux-spec.md.
 */

/** The pull request's review threads, newest first. */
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

export function reviewKeyOf(pullRequest: LocalPullRequest) {
  return deckPullRequestKey({
    pluginId: pullRequest.pluginId,
    connectionId: pullRequest.connectionId,
    repository: pullRequest.facts.repository,
    number: pullRequest.facts.number,
  });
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
  const policy = useLocalState().deckReviewPolicy;
  const [starting, setStarting] = useState<string>();
  const [error, setError] = useState<string>();
  const [needsClone, setNeedsClone] = useState(false);
  const [notice, setNotice] = useState<HandoffTool>();
  const [prompt, setPrompt] = useState<{ tool: HandoffTool; text: string }>();
  const ordered = useMemo(
    () =>
      [...tools.filter((tool) => !tool.ownWorktree)].sort(
        (a, b) => Number(b.key === last) - Number(a.key === last),
      ),
    [tools, last],
  );
  const { facts } = pullRequest;
  const name = repositoryName(facts.repository);
  const ref = `${name}#${facts.number}`;
  const key = reviewKeyOf(pullRequest);

  const reviewFacts = {
    title: facts.title,
    url: facts.url,
    author: facts.author.displayName ?? facts.author.login,
    ...(facts.headRef ? { branch: facts.headRef } : {}),
    ...(facts.baseRef ? { base: facts.baseRef } : {}),
  };

  /** The policy's instructions for this pull request, from Ajour's facts. */
  const policyFor = async (at: string) => {
    if (!policy?.length) return undefined;
    const code = await readDeckReviewFacts({
      pullRequest: key,
      head: at,
    }).catch(() => undefined);
    return (
      reviewPolicyInstructions(
        evaluateReviewPolicy(policy, reviewPolicyFactsOf(pullRequest, code)),
      ) || undefined
    );
  };

  const start = async (tool: HandoffTool, promptOverride?: string) => {
    if (!head || !clone) return;
    setStarting(tool.key);
    setError(undefined);
    setNeedsClone(false);
    try {
      const reviewPolicy = await policyFor(head);
      const record = await startReviewHandoff({
        pluginId: tool.pluginId,
        toolId: tool.toolId,
        pullRequest: key,
        head,
        facts: reviewFacts,
        clone,
        ...(promptOverride ? { promptOverride } : {}),
        ...(reviewPolicy ? { reviewPolicy } : {}),
      });
      upsertHandoff(record);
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
            ...reviewFacts,
            head,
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
              return (
                <li key={record.id} className="deck-view-row">
                  <span className="deck-view-row-name">
                    {toolLabel(record)}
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
          <p className="deck-view-note">Starting the review…</p>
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
