import {
  PULL_REQUEST_REASON_LABELS,
  type LocalPullRequest,
} from "@/domain/pull-requests/pull-request-lifecycle";
import { deckFilterOptions } from "./deck-list";
import {
  DECK_CONDITION_FIELDS,
  DEFAULT_DECK_SECTIONS,
  type DeckCondition,
  type DeckConditionField,
  type DeckSectionDefinition,
  type DeckSectionSort,
  type DeckSortField,
} from "./deck-sections";

/*
 * Editing Deck's sections (#1033): reading stored sections back, the values
 * each condition field offers, the sentence a condition reads as, and the
 * edits the section editor and a section's "…" menu make. The sections are
 * local data (`LocalAppState.deckSections`, absent meaning the defaults).
 */

/** The values of the fields whose values are known, as the editor says them. */
export const DECK_CONDITION_VALUES: Partial<
  Record<DeckConditionField, Record<string, string>>
> = {
  // A merging pull request is also open.
  "pr-status": {
    open: "Open",
    draft: "Draft",
    merging: "Merging",
    merged: "Merged",
    closed: "Closed",
  },
  "review-status": {
    "review-requested": "Review requested from you",
    "you-reviewed": "You reviewed",
    "changes-requested": "Changes requested",
    "has-approvals": "Has approvals",
    "fully-approved": "Fully approved",
    "no-reviews": "No reviews",
  },
  "pushed-since-review": { yes: "Yes", no: "No" },
  "activity-since-push": { yes: "Yes", no: "No" },
  ci: {
    success: "Passed",
    failure: "Failed",
    pending: "Pending",
    none: "None",
  },
  "merge-status": {
    "can-merge": "Can merge",
    conflicts: "Conflicts",
    merging: "Merging",
    unknown: "Unknown",
  },
  triage: {
    "on-your-plate": "On your plate",
    snoozed: "Snoozed",
    settled: "Settled",
  },
  reason: PULL_REQUEST_REASON_LABELS,
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The sorts the header's sort menu and the editor offer, in their order,
 * with each direction's name, as in "Waited, longest first" (a menu shows
 * it with a capital), and the direction a field starts with when the user
 * picks it.
 */
export const DECK_SORT_FIELDS: Record<
  DeckSortField,
  { label: string; asc: string; desc: string; first: "asc" | "desc" }
> = {
  waited: {
    label: "Waited",
    asc: "shortest first",
    desc: "longest first",
    first: "desc",
  },
  updated: {
    label: "Updated",
    asc: "oldest first",
    desc: "newest first",
    first: "desc",
  },
  created: {
    label: "Created",
    asc: "oldest first",
    desc: "newest first",
    first: "desc",
  },
  size: {
    label: "Size",
    asc: "smallest first",
    desc: "largest first",
    first: "asc",
  },
  title: { label: "Title", asc: "A to Z", desc: "Z to A", first: "asc" },
  returns: {
    label: "Snooze ends",
    asc: "soonest first",
    desc: "latest first",
    first: "asc",
  },
  closed: {
    label: "Closed",
    asc: "oldest first",
    desc: "newest first",
    first: "desc",
  },
};

/** Another sort field, in the direction it starts with. */
export const deckSortBy = (field: DeckSortField): DeckSectionSort => ({
  field,
  direction: DECK_SORT_FIELDS[field].first,
});

/** "Waited, longest first". */
export const deckSortSentence = ({ field, direction }: DeckSectionSort) =>
  `${DECK_SORT_FIELDS[field].label}, ${DECK_SORT_FIELDS[field][direction]}`;

/** A direction's name in a menu: "Longest first". */
export const deckSortDirectionLabel = (
  field: DeckSortField,
  direction: DeckSectionSort["direction"],
) => {
  const name = DECK_SORT_FIELDS[field][direction];
  return name[0]!.toUpperCase() + name.slice(1);
};

const LATEST_UPDATE: DeckSectionSort = { field: "updated", direction: "desc" };

/**
 * A stored sort read back. One Ajour doesn't know, from a newer version,
 * becomes the default section's with that id, or the latest update first.
 */
function normalizeSort(value: unknown, id: string): DeckSectionSort {
  if (
    isRecord(value) &&
    typeof value.field === "string" &&
    Object.hasOwn(DECK_SORT_FIELDS, value.field) &&
    (value.direction === "asc" || value.direction === "desc")
  )
    return { field: value.field as DeckSortField, direction: value.direction };
  const fallback = DEFAULT_DECK_SECTIONS.find((section) => section.id === id);
  return { ...(fallback?.sort ?? LATEST_UPDATE) };
}

function normalizeCondition(value: unknown): DeckCondition | undefined {
  if (!isRecord(value)) return undefined;
  const field = value.field as DeckConditionField;
  if (typeof field !== "string" || !Object.hasOwn(DECK_CONDITION_FIELDS, field))
    return undefined;
  const known = DECK_CONDITION_VALUES[field];
  const values = Array.isArray(value.values)
    ? value.values.filter(
        (entry): entry is string =>
          typeof entry === "string" &&
          entry !== "" &&
          (!known || Object.hasOwn(known, entry)),
      )
    : [];
  return { field, negate: value.negate === true, values: [...new Set(values)] };
}

function normalizeSection(value: unknown): DeckSectionDefinition | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id)
    return undefined;
  const groups = Array.isArray(value.groups)
    ? value.groups.flatMap((group) =>
        Array.isArray(group)
          ? [group.flatMap((entry) => normalizeCondition(entry) ?? [])]
          : [],
      )
    : [];
  return {
    id: value.id,
    name: typeof value.name === "string" ? value.name : "",
    groups,
    sort: normalizeSort(value.sort, value.id),
    badge: value.badge === true,
  };
}

/**
 * Stored sections read back: unknown fields and values drop, so an older
 * Ajour reading a newer Ajour's sections keeps the rest; a section without
 * an id, or with one already taken, drops. Undefined, meaning the defaults,
 * when there is no list.
 */
export function normalizeDeckSections(
  value: unknown,
): DeckSectionDefinition[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  return value.flatMap((entry) => {
    const section = normalizeSection(entry);
    if (!section || seen.has(section.id)) return [];
    seen.add(section.id);
    return [section];
  });
}

/** One value the editor offers for a condition field. */
export interface DeckConditionOption {
  value: string;
  label: string;
  /** How many listed pull requests have it, for the values read from them. */
  count?: number;
  /** A label's hex color, without "#". */
  color?: string;
}

const YOU: DeckConditionOption = { value: "you", label: "you" };

/** The reviewers named on the pull requests, most common first. */
function reviewerOptions(
  items: readonly LocalPullRequest[],
): DeckConditionOption[] {
  const options = new Map<string, DeckConditionOption>();
  for (const { facts } of items) {
    const names = new Map<string, string>();
    for (const request of facts.reviewRequests)
      names.set(request.name.toLowerCase(), request.name);
    for (const approval of facts.approvals ?? [])
      names.set(
        approval.reviewer.login.toLowerCase(),
        approval.reviewer.displayName || approval.reviewer.login,
      );
    for (const review of facts.reviews)
      if (
        review.author.login.toLowerCase() !== facts.author.login.toLowerCase()
      )
        names.set(
          review.author.login.toLowerCase(),
          review.author.displayName || review.author.login,
        );
    for (const [value, label] of names) {
      const known = options.get(value);
      if (known) known.count = (known.count ?? 0) + 1;
      else options.set(value, { value, label, count: 1 });
    }
  }
  return [...options.values()].sort(
    (a, b) => b.count! - a.count! || a.label.localeCompare(b.label),
  );
}

/**
 * The values a condition field offers in the editor: a fixed field's in
 * their order; for the others, those the listed pull requests have, most
 * common first, with "you" first for Author and Reviewer.
 */
export function deckConditionOptions(
  items: readonly LocalPullRequest[],
  field: DeckConditionField,
): DeckConditionOption[] {
  const known = DECK_CONDITION_VALUES[field];
  if (known)
    return Object.entries(known).map(([value, label]) => ({ value, label }));
  switch (field) {
    case "author":
      return [YOU, ...deckFilterOptions(items, "author")];
    case "reviewer":
      return [YOU, ...reviewerOptions(items)];
    case "repository":
    case "label":
    case "provider":
      return deckFilterOptions(items, field);
    default:
      return [];
  }
}

/**
 * The condition as a sentence, "Author is: you" or "Review status is not:
 * Fully approved", naming its values from `options` when they are there.
 */
export function deckConditionSentence(
  condition: DeckCondition,
  options: readonly Pick<DeckConditionOption, "value" | "label">[] = [],
): string {
  const known = DECK_CONDITION_VALUES[condition.field];
  const names = condition.values.map(
    (value) =>
      known?.[value] ??
      options.find((option) => option.value === value)?.label ??
      value,
  );
  return `${DECK_CONDITION_FIELDS[condition.field]} ${
    condition.negate ? "is not" : "is"
  }: ${names.length ? names.join(", ") : "anything"}`;
}

// ---------- edits ----------

type Sections = readonly DeckSectionDefinition[];
type Groups = DeckSectionDefinition["groups"];

/** A new section after the last one. With no filters it takes what is left. */
export function addDeckSection(
  sections: Sections,
  id: string,
): DeckSectionDefinition[] {
  return [
    ...sections,
    {
      id,
      name: "New section",
      groups: [],
      sort: { ...LATEST_UPDATE },
      badge: false,
    },
  ];
}

/** Moves a section one place up (-1) or down (1); at either end, the same list. */
export function moveDeckSection(
  sections: Sections,
  id: string,
  by: -1 | 1,
): Sections {
  const from = sections.findIndex((section) => section.id === id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= sections.length) return sections;
  const moved = [...sections];
  [moved[from], moved[to]] = [moved[to]!, moved[from]!];
  return moved;
}

export function deleteDeckSection(
  sections: Sections,
  id: string,
): DeckSectionDefinition[] {
  return sections.filter((section) => section.id !== id);
}

/** Changes one section's name, filters, sort or badge. */
export function changeDeckSection(
  sections: Sections,
  id: string,
  patch: Partial<Omit<DeckSectionDefinition, "id">>,
): DeckSectionDefinition[] {
  return sections.map((section) =>
    section.id === id ? { ...section, ...patch } : section,
  );
}

/**
 * A condition without values, "Author is: anything", at the end of group
 * `group`, or as a new group when `group` is past the last one.
 */
export function addDeckCondition(groups: Groups, group: number): Groups {
  const condition: DeckCondition = {
    field: "author",
    negate: false,
    values: [],
  };
  return group >= groups.length
    ? [...groups, [condition]]
    : groups.map((conditions, index) =>
        index === group ? [...conditions, condition] : conditions,
      );
}

/** Removes a condition; a group left without one goes too. */
export function removeDeckCondition(
  groups: Groups,
  group: number,
  condition: number,
): Groups {
  return groups
    .map((conditions, index) =>
      index === group
        ? conditions.filter((_, at) => at !== condition)
        : conditions,
    )
    .filter((conditions) => conditions.length > 0);
}

/** Changes a condition. Another field starts without values. */
export function changeDeckCondition(
  groups: Groups,
  group: number,
  condition: number,
  patch: Partial<DeckCondition>,
): Groups {
  return groups.map((conditions, index) =>
    index === group
      ? conditions.map((current, at) =>
          at !== condition
            ? current
            : patch.field && patch.field !== current.field
              ? { ...current, ...patch, values: patch.values ?? [] }
              : { ...current, ...patch },
        )
      : conditions,
  );
}
