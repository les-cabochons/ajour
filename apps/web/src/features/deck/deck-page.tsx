import { useEffect, useMemo, useState } from "react";
import { RiRefreshLine as Refresh } from "@remixicon/react";
import { MessagePanel } from "@/components/app-surface";
import { PageHeader } from "@/components/page-header";
import { SectionHeading } from "@/components/section-heading";
import { Button } from "@/components/ui/button";
import {
  deckStackIndex,
  deckStackOf,
  groupByStack,
} from "@/domain/deck/stacks";
import {
  isPullRequestSnoozed,
  selectSidebarPullRequests,
  selectVisiblePullRequests,
} from "@/domain/pull-requests/pull-request-lifecycle";
import { useCodeHostConnections } from "@/lib/code-host-connections";
import { useLocalState } from "@/lib/local-hooks";
import { syncCodeHostConnection } from "@/lib/app-api";
import { localStore } from "@/lib/local-store";
import { useNow } from "@/lib/use-now";
import { PullRequestRow } from "./pull-request-row";
import { reviewKeyOf } from "./review-start";
import { useHandoffs } from "@/lib/handoffs";
import { PullRequestReview } from "./pull-request-review";

/**
 * Deck: the pull requests the user authored or was asked to review, and one
 * pull request's review page at `/deck/$itemId` (`PullRequestReview`). The view is called Deck; what it lists are pull requests.
 */
export function DeckPage({ itemId }: { itemId?: string }) {
  const state = useLocalState();
  const { overview, groups } = useCodeHostConnections();
  // The pull requests the review bot reviewed (#987), read once for the list.
  const handoffs = useHandoffs();
  const botReviewed = useMemo(
    () =>
      new Set(
        handoffs.flatMap((record) =>
          record.pullRequest?.bot ? [record.pullRequest.key] : [],
        ),
      ),
    [handoffs],
  );
  const now = useNow();
  const pullRequests = state.pullRequests;
  const items = useMemo(
    () => selectVisiblePullRequests(pullRequests ?? [], overview, now),
    [pullRequests, overview, now],
  );
  const item = itemId ? items.find((entry) => entry._id === itemId) : undefined;
  // Stacks are found once per change of the list, never per render (#788).
  const stack = useMemo(
    () => (item ? deckStackOf(item, items) : undefined),
    [item, items],
  );
  const stackRows = useMemo(
    () => (itemId ? undefined : deckStackIndex(items)),
    [itemId, items],
  );
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const visibleItemId = item?._id;
  useEffect(() => {
    if (visibleItemId)
      localStore.changePullRequest(visibleItemId, { type: "open" });
  }, [visibleItemId]);
  async function refresh() {
    if (syncing) return;
    setSyncing(true);
    setError(null);
    const results = await Promise.allSettled(
      groups.flatMap((group) =>
        group.connections.map((connection) =>
          syncCodeHostConnection(group.plugin.id, connection.id),
        ),
      ),
    );
    const failures = results.filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failures.length)
      setError(
        failures
          .map((failure) =>
            failure.reason instanceof Error
              ? failure.reason.message
              : "Unable to sync pull requests.",
          )
          .join(" "),
      );
    setSyncing(false);
  }
  if (!groups.length)
    return (
      <div className="p-4 desktop:p-6">
        <MessagePanel>
          Activate a code host plugin in Settings to use Deck.
        </MessagePanel>
      </div>
    );
  if (itemId)
    return !item ? (
      <div className="backlog-item-page">
        <PageHeader backLink={{ label: "Deck", to: "/deck" }} />
        <MessagePanel>
          This pull request is no longer in the local list.
        </MessagePanel>
      </div>
    ) : (
      // Another pull request starts with its drawer closed, its own viewed
      // marks, no ask, no composer open and an empty chat. The review page
      // lays itself out, beside its chat panel.
      <PullRequestReview
        key={item._id}
        pullRequest={item}
        now={now}
        stack={stack}
      />
    );
  const sections = [
    {
      title: "Active",
      items: [
        ...selectSidebarPullRequests(items, now),
        ...items.filter(
          (entry) =>
            entry.facts.state === "open" && isPullRequestSnoozed(entry, now),
        ),
      ],
    },
    {
      title: "Settled",
      items: items.filter(
        (entry) => entry.facts.state === "open" && entry.status === "settled",
      ),
    },
    {
      title: "Recently closed",
      items: items
        .filter((entry) => entry.facts.state !== "open")
        .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0)),
    },
  ];
  return (
    <div className="backlog-item-page">
      <PageHeader
        title="Deck"
        meta={items.length}
        actions={
          <Button
            variant="outline"
            disabled={
              syncing || !groups.some((group) => group.connections.length)
            }
            onClick={() => void refresh()}
          >
            <Refresh
              data-icon="inline-start"
              className={syncing ? "animate-spin" : ""}
            />
            {syncing ? "Syncing…" : "Sync"}
          </Button>
        }
      />
      {error ? <MessagePanel role="alert">{error}</MessagePanel> : null}
      {!groups.some((group) => group.connections.length) ? (
        <MessagePanel>
          Add a code host connection in Plugins settings to sync pull requests.
        </MessagePanel>
      ) : null}
      {sections.map((section) => (
        <section
          key={section.title}
          data-focus-scope
          aria-label={section.title}
        >
          <SectionHeading trailing={section.items.length}>
            {section.title}
          </SectionHeading>
          {section.items.length ? (
            groupByStack(section.items, stackRows ?? new Map()).map((entry) => (
              <PullRequestRow
                key={entry._id}
                item={entry}
                now={now}
                stack={stackRows?.get(entry._id)}
                botReviewed={botReviewed.has(reviewKeyOf(entry))}
                showConnection={
                  groups.reduce(
                    (count, group) => count + group.connections.length,
                    0,
                  ) > 1
                }
              />
            ))
          ) : (
            <p className="py-1 text-sm text-muted-foreground">
              {section.title === "Active"
                ? "No pull requests need your attention."
                : section.title === "Settled"
                  ? "No settled pull requests."
                  : "No pull requests closed in the last seven days."}
            </p>
          )}
        </section>
      ))}
    </div>
  );
}
