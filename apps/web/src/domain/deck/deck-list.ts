import { normalizeSearchText } from "@/domain/backlog/work-item-search";
import {
  isPullRequestSnoozed,
  type LocalPullRequest,
  type PullRequestReason,
} from "@/domain/pull-requests/pull-request-lifecycle";

/*
 * Deck's list: its sections, like GitHub's and Graphite's, and
 * the search and filters that narrow it, like Backlog's. Each pull request
 * shows in exactly one section, the first that fits:
 *
 * 1. Needs your review: someone else's, on the user's plate because a review
 *    was requested, new commits came after their change request, or they
 *    unsettled it.
 * 2. Mentions and replies: someone else's, on the plate for anything else.
 * 3. Your pull requests: the user's own, open and not snoozed. The ones on
 *    the plate come first.
 * 4. Snoozed, 5. Settled (someone else's), 6. Recently closed.
 */

export type DeckSectionId =
  "review" | "mentions" | "yours" | "snoozed" | "settled" | "closed";

export const DECK_SECTION_TITLES: Record<DeckSectionId, string> = {
  review: "Needs your review",
  mentions: "Mentions and replies",
  yours: "Your pull requests",
  snoozed: "Snoozed",
  settled: "Settled",
  closed: "Recently closed",
};

const SECTION_ORDER = Object.keys(DECK_SECTION_TITLES) as DeckSectionId[];

const REVIEW_REASONS: ReadonlySet<PullRequestReason> = new Set([
  "review-requested",
  "changes-requested",
  "manual",
]);

export function deckSectionOf(
  item: LocalPullRequest,
  now: number,
): DeckSectionId {
  if (item.facts.state !== "open") return "closed";
  if (isPullRequestSnoozed(item, now)) return "snoozed";
  if (item.facts.viewerIsAuthor) return "yours";
  if (item.status === "settled") return "settled";
  return REVIEW_REASONS.has(item.reason ?? "manual") ? "review" : "mentions";
}

/**
 * Ties break on the repository and number, which every sync names the same
 * way, then the local id: pull requests from one sync share their times.
 */
const byId = (a: LocalPullRequest, b: LocalPullRequest) =>
  a.facts.repository.localeCompare(b.facts.repository) ||
  a.facts.number - b.facts.number ||
  a._id.localeCompare(b._id);
const longestWaitingFirst = (a: LocalPullRequest, b: LocalPullRequest) =>
  a.activeAt - b.activeAt || byId(a, b);
const latestUpdateFirst = (a: LocalPullRequest, b: LocalPullRequest) =>
  b.facts.updatedAt - a.facts.updatedAt || byId(a, b);

const SECTION_SORT: Record<
  DeckSectionId,
  (a: LocalPullRequest, b: LocalPullRequest) => number
> = {
  review: longestWaitingFirst,
  mentions: longestWaitingFirst,
  // On the plate first, longest waiting first, then the settled ones by
  // their latest update.
  yours: (a, b) =>
    a.status !== b.status
      ? a.status === "active"
        ? -1
        : 1
      : a.status === "active"
        ? longestWaitingFirst(a, b)
        : latestUpdateFirst(a, b),
  snoozed: (a, b) =>
    (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0) || byId(a, b),
  settled: latestUpdateFirst,
  closed: (a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0) || byId(a, b),
};

export interface DeckSection {
  id: DeckSectionId;
  title: string;
  items: LocalPullRequest[];
}

/** The sections that hold at least one pull request, in their order. */
export function deckSections(
  items: readonly LocalPullRequest[],
  now: number,
): DeckSection[] {
  const groups = new Map<DeckSectionId, LocalPullRequest[]>();
  for (const item of items) {
    const id = deckSectionOf(item, now);
    const group = groups.get(id);
    if (group) group.push(item);
    else groups.set(id, [item]);
  }
  return SECTION_ORDER.flatMap((id) => {
    const group = groups.get(id);
    return group
      ? [
          {
            id,
            title: DECK_SECTION_TITLES[id],
            items: group.sort(SECTION_SORT[id]),
          },
        ]
      : [];
  });
}

// ---------- filters ----------

export type DeckFilterField = "label" | "repository" | "provider" | "author";

export interface DeckFilter {
  field: DeckFilterField;
  value: string;
}

export const DECK_FILTER_FIELDS: Record<DeckFilterField, string> = {
  label: "Label",
  repository: "Repository",
  provider: "Provider",
  author: "Author",
};

export interface DeckFilterOption {
  value: string;
  label: string;
  /** How many of the listed pull requests have it. */
  count: number;
  /** A label's hex color, without "#". */
  color?: string;
}

/**
 * Labels and repositories compare without case: GitHub and Azure DevOps
 * both treat "Bug" and "bug" as one label, and one repository.
 */
const key = (value: string) => value.toLowerCase();

function optionsOf(
  item: LocalPullRequest,
  field: DeckFilterField,
): { value: string; label: string; color?: string }[] {
  switch (field) {
    case "label":
      return (item.facts.labels ?? []).map((label) => ({
        value: key(label.name),
        label: label.name,
        ...(label.color ? { color: label.color } : {}),
      }));
    case "repository":
      return [
        { value: key(item.facts.repository), label: item.facts.repository },
      ];
    case "provider":
      return [{ value: item.pluginId, label: item.pluginName }];
    case "author":
      return [
        {
          value: key(item.facts.author.login),
          label: item.facts.author.displayName || item.facts.author.login,
        },
      ];
  }
}

/** Filters of different fields must all match; filters of one field match any. */
export function matchesDeckFilters(
  item: LocalPullRequest,
  filters: readonly DeckFilter[],
) {
  if (!filters.length) return true;
  const fields = new Set(filters.map((filter) => filter.field));
  return [...fields].every((field) => {
    const values = new Set(optionsOf(item, field).map((o) => o.value));
    return filters.some(
      (filter) => filter.field === field && values.has(filter.value),
    );
  });
}

/** One field's values among `items`, most common first, then by name. */
export function deckFilterOptions(
  items: readonly LocalPullRequest[],
  field: DeckFilterField,
): DeckFilterOption[] {
  const options = new Map<string, DeckFilterOption>();
  for (const item of items) {
    // A label listed twice on one pull request counts once.
    const seen = new Set<string>();
    for (const option of optionsOf(item, field)) {
      if (seen.has(option.value)) continue;
      seen.add(option.value);
      const known = options.get(option.value);
      if (known) known.count += 1;
      else options.set(option.value, { ...option, count: 1 });
    }
  }
  return [...options.values()].sort(
    (a, b) => b.count - a.count || a.label.localeCompare(b.label),
  );
}

// ---------- search ----------

export interface DeckSearch {
  /** True while the query has at least one word. */
  active: boolean;
  matches: (item: LocalPullRequest) => boolean;
}

/**
 * Every typed word must appear in the pull request's title, repository,
 * labels, author, provider or connection, ignoring case and accents, or
 * start its number: "48" and "#48" find #482. A blank query matches
 * everything.
 */
export function createDeckSearch(query: string): DeckSearch {
  const terms = normalizeSearchText(query).split(/\s+/u).filter(Boolean);
  return {
    active: terms.length > 0,
    matches: (item) => {
      if (!terms.length) return true;
      const { facts } = item;
      const text = normalizeSearchText(
        [
          facts.title,
          facts.repository,
          ...(facts.labels ?? []).map((label) => label.name),
          facts.author.login,
          facts.author.displayName ?? "",
          item.pluginName,
          item.connectionLabel,
        ].join(" "),
      );
      const number = String(facts.number);
      return terms.every((term) => {
        if (text.includes(term)) return true;
        const digits = term.replace(/^#/u, "");
        return digits !== "" && number.startsWith(digits);
      });
    },
  };
}
