import { useMemo } from "react";
import {
  deckBadgeItems,
  type DeckSectionDefinition,
} from "@/domain/deck/deck-sections";
import {
  isPullRequestReturned,
  selectVisiblePullRequests,
  type LocalPullRequest,
} from "@/domain/pull-requests/pull-request-lifecycle";
import type { SidebarMatcher } from "@/domain/backlog/sidebar-filter";
import { SidebarSectionHeader } from "@/features/layout/sidebar-backlog-list";
import { PullRequestRow } from "@/features/deck/pull-request-row";
import { useCodeHostConnections } from "@/lib/code-host-connections";
import { useDeckSections, useLocalState } from "@/lib/local-hooks";
import { updateSidebarLayout, useSidebarLayout } from "@/lib/sidebar-layout";
import { useNow } from "@/lib/use-now";

export interface SidebarPullRequestList {
  enabled: boolean;
  /** The pull requests in the Deck sections that add to its badge. */
  items: LocalPullRequest[];
  /** Some of `items` carry the Returned mark, so the badge is filled. */
  returned: boolean;
  connectionCount: number;
  now: number;
}

/**
 * The pull requests that need the user: those in the Deck sections that add
 * to its badge, for the nav's count and the sidebar's list: the user's
 * sections (`useDeckSections`) unless `sections` are given. The sections
 * are evaluated once per change of the list or the clock, not per render.
 */
export function useSidebarPullRequests(
  sections?: readonly DeckSectionDefinition[],
): SidebarPullRequestList {
  const stored = useDeckSections();
  const definitions = sections ?? stored;
  const { pullRequests } = useLocalState();
  const { overview, groups, enabled } = useCodeHostConnections();
  const now = useNow();
  const items = useMemo(
    () =>
      enabled
        ? deckBadgeItems(
            selectVisiblePullRequests(pullRequests ?? [], overview, now),
            definitions,
            { now },
          )
        : [],
    [enabled, pullRequests, overview, now, definitions],
  );
  const returned = useMemo(
    () => items.some((item) => isPullRequestReturned(item, now)),
    [items, now],
  );
  return {
    enabled,
    items,
    returned,
    connectionCount: groups.reduce(
      (count, group) => count + group.connections.length,
      0,
    ),
    now,
  };
}

/**
 * The collapsible Pull requests section of the sidebar work list: the pull
 * requests the nav counts for Deck, shown while `matcher` accepts some. The
 * nav lists Deck as soon as a code host plugin is enabled.
 */
export function SidebarPullRequests({
  pathname,
  matcher,
  pullRequests,
}: {
  pathname: string;
  matcher: SidebarMatcher;
  pullRequests: SidebarPullRequestList;
}) {
  const layout = useSidebarLayout();
  const { enabled, connectionCount, now } = pullRequests;
  const items = pullRequests.items.filter(matcher.pullRequest);
  if (!enabled || items.length === 0) return null;

  return (
    <section
      aria-label="Pull requests that need you"
      className="flex shrink-0 flex-col"
    >
      <SidebarSectionHeader
        label="Pull requests"
        count={items.length}
        open={layout.pullRequestsOpen}
        onToggle={() =>
          updateSidebarLayout({ pullRequestsOpen: !layout.pullRequestsOpen })
        }
      />
      {layout.pullRequestsOpen
        ? items.map((item) => (
            <PullRequestRow
              key={item._id}
              item={item}
              now={now}
              compact
              selected={pathname === `/deck/${item._id}`}
              showConnection={connectionCount > 1}
            />
          ))
        : null}
    </section>
  );
}
