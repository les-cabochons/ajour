import {
  PULL_REQUEST_REASON_LABELS,
  type LocalPullRequest,
} from "@/domain/pull-requests/pull-request-lifecycle";
import {
  activitySinceLastPush,
  mergeStatusOf,
  pushedSinceLastReview,
  reviewerNamesOf,
  reviewStatusesOf,
  triageOf,
} from "./pull-request-status";
import { groupByStack, type DeckStackRow } from "./stacks";

/*
 * Deck's sections, like Graphite's: each is a name, filters, a sort and
 * whether it adds to Deck's badge. A section's filters are groups of
 * conditions: a pull request matches when every condition of any one group
 * matches. A pull request shows once, in the first section from the top
 * whose filters match, so a section's place is its priority and a last
 * section can take what is left. "Deck section" in GLOSSARY.md.
 */

export type DeckConditionField =
  | "author"
  | "reviewer"
  | "pr-status"
  | "review-status"
  | "pushed-since-review"
  | "activity-since-push"
  | "ci"
  | "merge-status"
  | "triage"
  | "reason"
  | "repository"
  | "label"
  | "provider";

/** Each condition field's name, as the section editor says it. */
export const DECK_CONDITION_FIELDS: Record<DeckConditionField, string> = {
  author: "Author",
  reviewer: "Reviewer",
  "pr-status": "PR status",
  "review-status": "Review status",
  "pushed-since-review": "Pushed since the last review",
  "activity-since-push": "Activity since the last push",
  ci: "CI",
  "merge-status": "Merge status",
  triage: "Triage",
  reason: "Why on your plate",
  repository: "Repository",
  label: "Label",
  provider: "Provider",
};

/**
 * "Author is: you", or with `negate`, "Review status is not: Fully
 * approved". It matches when any of `values` is one of the pull request's,
 * negated when none is; without values it matches every pull request, as
 * the editor adds one. "you" is a value of Author and Reviewer;
 * repositories, labels and logins compare without case.
 */
export interface DeckCondition {
  field: DeckConditionField;
  negate: boolean;
  values: string[];
}

/**
 * A condition as stored. One this Ajour can't read, such as a newer
 * Ajour's field or shape, stays as it was stored, so the newer Ajour gets it
 * back, and it never matches: a filter it can't read must not widen a
 * section into a catch-all.
 */
export type DeckSectionCondition = DeckCondition | UnreadableDeckCondition;

/** A stored condition this Ajour can't read: anything JSON holds. */
export type UnreadableDeckCondition =
  | { readonly [key: string]: unknown }
  | readonly unknown[]
  | string
  | number
  | boolean
  | null;

/** The condition, when this Ajour can read it. */
export function isReadableDeckCondition(
  condition: DeckSectionCondition,
): condition is DeckCondition {
  if (typeof condition !== "object" || !condition || Array.isArray(condition))
    return false;
  const { field, negate, values } = condition as Record<string, unknown>;
  return (
    typeof field === "string" &&
    Object.hasOwn(DECK_CONDITION_FIELDS, field) &&
    typeof negate === "boolean" &&
    Array.isArray(values) &&
    values.every((value) => typeof value === "string")
  );
}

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

export type DeckSortField =
  /** How long it has been on the user's plate. */
  | "waited"
  | "updated"
  | "created"
  /** Lines added and removed. */
  | "size"
  | "title"
  /** When its snooze ends. */
  | "returns"
  | "closed";

export interface DeckSectionSort {
  field: DeckSortField;
  direction: "asc" | "desc";
}

export interface DeckSectionDefinition {
  id: string;
  name: string;
  /** Joined by Or; each group's conditions are joined by And. No group matches everything. */
  groups: DeckSectionCondition[][];
  sort: DeckSectionSort;
  /** Its pull requests add to Deck's badge. */
  badge: boolean;
}

const is = (field: DeckConditionField, ...values: string[]): DeckCondition => ({
  field,
  negate: false,
  values,
});
const isNot = (
  field: DeckConditionField,
  ...values: string[]
): DeckCondition => ({ field, negate: true, values });

const notClosed = isNot("pr-status", "merged", "closed");
const notSnoozed = isNot("triage", "snoozed");
/** Merging (GitHub's auto-merge or merge queue, Azure DevOps' auto-complete). */
const notMerging = isNot("pr-status", "merging");
const latestUpdate: DeckSectionSort = { field: "updated", direction: "desc" };
const longestWait: DeckSectionSort = { field: "waited", direction: "desc" };

/** Spec #1028's defaults, top to bottom. */
export const DEFAULT_DECK_SECTIONS: readonly DeckSectionDefinition[] = [
  {
    id: "review",
    name: "Needs your review",
    groups: [
      [isNot("author", "you"), notClosed, is("triage", "on-your-plate")],
    ],
    sort: longestWait,
    badge: true,
  },
  {
    id: "returned",
    name: "Returned to you",
    // On the plate for a review, reply, comment or mention, or sent back
    // with changes requested and no push since. A push answers a change
    // request even while the review keeps it on the plate; a review,
    // comment or mention after the push returns it.
    groups: [
      [
        is("author", "you"),
        is("pr-status", "open"),
        isNot("review-status", "fully-approved", "changes-requested"),
        is("triage", "on-your-plate"),
      ],
      [
        is("author", "you"),
        is("pr-status", "open"),
        is("review-status", "changes-requested"),
        isNot("pushed-since-review", "yes"),
        notSnoozed,
      ],
      [
        is("author", "you"),
        is("pr-status", "open"),
        is("review-status", "changes-requested"),
        is("activity-since-push", "yes"),
        is("triage", "on-your-plate"),
      ],
    ],
    sort: longestWait,
    badge: true,
  },
  {
    id: "approved",
    name: "Approved",
    groups: [
      [
        is("author", "you"),
        is("pr-status", "open"),
        is("review-status", "fully-approved"),
        notMerging,
        notSnoozed,
      ],
    ],
    sort: latestUpdate,
    badge: true,
  },
  {
    id: "waiting",
    name: "Waiting for reviewers",
    groups: [
      [is("author", "you"), is("pr-status", "open"), notMerging, notSnoozed],
    ],
    sort: latestUpdate,
    badge: false,
  },
  {
    id: "drafts",
    name: "Drafts",
    groups: [[is("author", "you"), is("pr-status", "draft"), notSnoozed]],
    sort: latestUpdate,
    badge: false,
  },
  {
    id: "snoozed",
    name: "Snoozed",
    groups: [[is("triage", "snoozed"), notClosed]],
    sort: { field: "returns", direction: "asc" },
    badge: false,
  },
  {
    id: "settled",
    name: "Settled",
    groups: [[notClosed]],
    sort: latestUpdate,
    badge: false,
  },
  {
    id: "closed",
    name: "Recently closed",
    groups: [[is("pr-status", "merged", "closed")]],
    sort: { field: "closed", direction: "desc" },
    badge: false,
  },
];

export interface DeckSectionContext {
  now: number;
  /** Deck's stacks, so a stack's layers in one section follow each other. */
  stacks?: ReadonlyMap<string, DeckStackRow>;
}

export interface DeckSection {
  id: string;
  name: string;
  badge: boolean;
  items: LocalPullRequest[];
}

const key = (value: string) => value.toLowerCase();

/** The pull request's values of one condition field, lower case. */
function valuesOf(
  item: LocalPullRequest,
  field: DeckConditionField,
  now: number,
): string[] {
  const { facts } = item;
  switch (field) {
    case "author":
      return facts.viewerIsAuthor
        ? ["you", key(facts.author.login)]
        : [key(facts.author.login)];
    case "reviewer": {
      const logins = new Set(reviewerNamesOf(facts).keys());
      if (
        logins.has(key(item.viewerLogin)) ||
        facts.reviewRequests.some((request) => request.includesViewer)
      )
        logins.add("you");
      return [...logins];
    }
    case "pr-status":
      // A merging pull request is still open, so Returned to you keeps one
      // sent back, while Approved and Waiting for reviewers leave it out.
      // Conflicts stop the merge, as in its merge status.
      if (facts.state !== "open") return [facts.state];
      if (facts.draft) return ["draft"];
      return mergeStatusOf(item) === "merging" ? ["open", "merging"] : ["open"];
    case "review-status":
      return [...reviewStatusesOf(item)];
    case "pushed-since-review":
      return [pushedSinceLastReview(item) ? "yes" : "no"];
    case "activity-since-push":
      return [activitySinceLastPush(item) ? "yes" : "no"];
    case "ci":
      return [facts.checks];
    case "merge-status":
      return [mergeStatusOf(item)];
    case "triage":
      return [triageOf(item, now)];
    case "reason":
      return item.status === "active" && item.reason ? [item.reason] : [];
    case "repository":
      return [key(facts.repository)];
    case "label":
      return (facts.labels ?? []).map((label) => key(label.name));
    case "provider":
      return [item.pluginId];
  }
}

/** Reads each field of one pull request once, however many sections ask. */
function fieldReader(item: LocalPullRequest, now: number) {
  const known = new Map<DeckConditionField, ReadonlySet<string>>();
  return (field: DeckConditionField) => {
    let values = known.get(field);
    if (!values) {
      values = new Set(valuesOf(item, field, now));
      known.set(field, values);
    }
    return values;
  };
}

/** A condition ready to test: always or never matching, or its values in lower case. */
type CompiledCondition =
  boolean | { field: DeckConditionField; negate: boolean; values: string[] };

/**
 * One condition, compiled once per evaluation. Of a field with known
 * values, only those count: a condition left with none of them, such as a
 * newer Ajour's "CI is not: Skipped", never matches, nor does one this
 * Ajour can't read. One without values, as the editor adds it, always does.
 */
function compileCondition(condition: DeckSectionCondition): CompiledCondition {
  if (!isReadableDeckCondition(condition)) return false;
  if (!condition.values.length) return true;
  const known = DECK_CONDITION_VALUES[condition.field];
  const values = known
    ? condition.values.filter((value) => Object.hasOwn(known, value))
    : condition.values;
  if (!values.length) return false;
  return {
    field: condition.field,
    negate: condition.negate,
    values: values.map(key),
  };
}

function matches(
  read: (field: DeckConditionField) => ReadonlySet<string>,
  groups: readonly (readonly CompiledCondition[])[],
) {
  if (!groups.length) return true;
  return groups.some((conditions) =>
    conditions.every((condition) => {
      if (typeof condition === "boolean") return condition;
      const values = read(condition.field);
      const any = condition.values.some((value) => values.has(value));
      return condition.negate ? !any : any;
    }),
  );
}

/**
 * Ties break on the repository and number, which every sync names the same
 * way, then the local id: pull requests from one sync share their times.
 */
const byId = (a: LocalPullRequest, b: LocalPullRequest) =>
  a.facts.repository.localeCompare(b.facts.repository) ||
  a.facts.number - b.facts.number ||
  a._id.localeCompare(b._id);

const size = (item: LocalPullRequest) =>
  (item.facts.additions ?? 0) + (item.facts.deletions ?? 0);

/** Ascending order of each sort field. */
const ASCENDING: Record<
  DeckSortField,
  (a: LocalPullRequest, b: LocalPullRequest) => number
> = {
  // A longer wait is an earlier start.
  waited: (a, b) => b.activeAt - a.activeAt,
  updated: (a, b) => a.facts.updatedAt - b.facts.updatedAt,
  created: (a, b) => a.facts.createdAt - b.facts.createdAt,
  size: (a, b) => size(a) - size(b),
  title: (a, b) => a.facts.title.localeCompare(b.facts.title),
  returns: (a, b) => (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0),
  closed: (a, b) => (a.closedAt ?? 0) - (b.closedAt ?? 0),
};

function sorter({ field, direction }: DeckSectionSort) {
  const ascending = ASCENDING[field];
  const sign = direction === "desc" ? -1 : 1;
  return (a: LocalPullRequest, b: LocalPullRequest) =>
    sign * ascending(a, b) || byId(a, b);
}

/**
 * Every section of `definitions`, in their order, with its sorted pull
 * requests, an empty one included. Each pull request goes to the first
 * section whose filters match, and none when no section does.
 */
export function evaluateDeckSections(
  items: readonly LocalPullRequest[],
  definitions: readonly DeckSectionDefinition[],
  context: DeckSectionContext,
): DeckSection[] {
  const groups = assignToSections(items, definitions, context.now);
  return definitions.map((definition, index) => ({
    id: definition.id,
    name: definition.name,
    badge: definition.badge,
    items: ordered(groups[index]!, definition, context),
  }));
}

/** Each section's pull requests, unsorted: each goes to the first that matches. */
function assignToSections(
  items: readonly LocalPullRequest[],
  definitions: readonly DeckSectionDefinition[],
  now: number,
) {
  const groups = definitions.map((): LocalPullRequest[] => []);
  const filters = definitions.map((definition) =>
    definition.groups.map((conditions) => conditions.map(compileCondition)),
  );
  for (const item of items) {
    const read = fieldReader(item, now);
    const index = filters.findIndex((filter) => matches(read, filter));
    if (index >= 0) groups[index]!.push(item);
  }
  return groups;
}

/** A section's pull requests in its sort, a stack's layers together. */
function ordered(
  items: LocalPullRequest[],
  definition: DeckSectionDefinition,
  context: DeckSectionContext,
) {
  const sorted = items.sort(sorter(definition.sort));
  return context.stacks ? groupByStack(sorted, context.stacks) : sorted;
}

/**
 * The pull requests that add to Deck's badge: those in the sections of
 * `definitions` whose `badge` is on, section by section from the top, each
 * in its section's order. The nav's count and the sidebar's Pull requests
 * section list these. Only those sections sort, as the clock ticks it.
 */
export function deckBadgeItems(
  items: readonly LocalPullRequest[],
  definitions: readonly DeckSectionDefinition[],
  context: DeckSectionContext,
): LocalPullRequest[] {
  const groups = assignToSections(items, definitions, context.now);
  return definitions.flatMap((definition, index) =>
    definition.badge ? ordered(groups[index]!, definition, context) : [],
  );
}
