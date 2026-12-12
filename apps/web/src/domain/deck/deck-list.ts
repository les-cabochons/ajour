import { normalizeSearchText } from "@/domain/backlog/work-item-search";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";

/*
 * The search and filters that narrow Deck's list, like Backlog's. The
 * sections they narrow are `deck-sections.ts`.
 */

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
