import { describe, expect, it } from "vitest";
import { DEFAULT_DECK_SECTIONS } from "./deck-sections";
import type { CodeHostPullRequestFacts } from "@ajour/shared";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import { pullRequestFacts } from "../../../tests/fixtures/pull-requests";
import {
  addDeckCondition,
  addDeckSection,
  changeDeckCondition,
  deckConditionOptions,
  deleteDeckSection,
  moveDeckSection,
  removeDeckCondition,
  deckConditionSentence,
  normalizeDeckSections,
} from "./deck-section-edits";

const pr = (
  number: number,
  facts: Partial<CodeHostPullRequestFacts> = {},
): LocalPullRequest => ({
  _id: `work:acme/api:${number}`,
  pluginId: "github",
  pluginName: "GitHub",
  connectionId: "work",
  connectionLabel: "Work",
  viewerLogin: "alex",
  status: "active",
  activeAt: number,
  reason: "review-requested",
  missingFromSync: false,
  facts: { ...pullRequestFacts, id: `pr${number}`, number, ...facts },
});

describe("normalizeDeckSections", () => {
  it("reads absent or broken sections as the defaults", () => {
    expect(normalizeDeckSections(undefined)).toBeUndefined();
    expect(normalizeDeckSections("sections")).toBeUndefined();
  });

  it("keeps what it can't read as stored, so a newer Ajour gets it back", () => {
    const stored = [
      {
        id: "mine",
        name: "Mine",
        color: "red",
        groups: [
          [
            { field: "author", negate: false, values: ["you"], extra: 1 },
            { field: "owner", negate: false, values: ["you"] },
            { field: "triage", negate: "yes", values: ["snoozed", 4] },
          ],
          "not a group",
        ],
        sort: { field: "waited", direction: "desc", nulls: "last" },
        badge: true,
      },
      { id: "", name: "No id", groups: [], sort: {}, badge: false },
      {
        id: "later",
        name: "Later",
        groups: [],
        sort: { field: "priority", direction: "up" },
      },
      { id: "mine", name: "Twice", groups: [], badge: false },
    ];

    expect(normalizeDeckSections(stored)).toEqual([
      {
        id: "mine",
        name: "Mine",
        color: "red",
        groups: [
          [
            { field: "author", negate: false, values: ["you"], extra: 1 },
            { field: "owner", negate: false, values: ["you"] },
            { field: "triage", negate: "yes", values: ["snoozed", 4] },
          ],
          ["not a group"],
        ],
        sort: { field: "waited", direction: "desc" },
        badge: true,
      },
      {
        id: "later",
        name: "Later",
        groups: [],
        sort: { field: "updated", direction: "desc" },
        badge: false,
      },
    ]);
  });

  it("gives a sort it doesn't know the section's default, or the latest update first", () => {
    const sorts = normalizeDeckSections([
      { id: "review", sort: { field: "priority", direction: "asc" } },
      { id: "snoozed", sort: { field: "title", direction: "up" } },
      { id: "mine", sort: { field: "reviewers", direction: "asc" } },
      { id: "mine2", sort: "title" },
      { id: "mine3", sort: { field: "title", direction: "asc" } },
    ])!.map((section) => section.sort);
    expect(sorts).toEqual([
      { field: "waited", direction: "desc" },
      { field: "returns", direction: "asc" },
      { field: "updated", direction: "desc" },
      { field: "updated", direction: "desc" },
      { field: "title", direction: "asc" },
    ]);
  });

  it("keeps the defaults as they are", () => {
    expect(normalizeDeckSections(DEFAULT_DECK_SECTIONS)).toEqual(
      DEFAULT_DECK_SECTIONS,
    );
  });
});

describe("deckConditionSentence", () => {
  it("reads a condition as a sentence, with its values' names", () => {
    expect(
      deckConditionSentence({
        field: "author",
        negate: false,
        values: ["you"],
      }),
    ).toBe("Author is: you");
    expect(
      deckConditionSentence({
        field: "review-status",
        negate: true,
        values: ["fully-approved", "changes-requested"],
      }),
    ).toBe("Review status is not: Fully approved, Changes requested");
    expect(
      deckConditionSentence(
        { field: "repository", negate: false, values: ["acme/api"] },
        [{ value: "acme/api", label: "Acme/API" }],
      ),
    ).toBe("Repository is: Acme/API");
  });

  it("says a condition without values matches anything", () => {
    expect(
      deckConditionSentence({ field: "label", negate: false, values: [] }),
    ).toBe("Label is: anything");
  });
});

describe("deckConditionOptions", () => {
  const items = [
    pr(1, {
      author: { login: "Maya", displayName: "Maya Chen", isBot: false },
      reviewRequests: [{ kind: "user", name: "bob", includesViewer: false }],
      reviews: [],
    }),
    pr(2, {
      author: { login: "maya", displayName: "Maya Chen", isBot: false },
      reviewRequests: [{ kind: "team", name: "Core", includesViewer: true }],
      reviews: [],
    }),
  ];

  it("offers you first for Author and Reviewer, then the people listed", () => {
    expect(deckConditionOptions(items, "author")).toEqual([
      { value: "you", label: "you" },
      { value: "maya", label: "Maya Chen", count: 2 },
    ]);
    expect(
      deckConditionOptions(items, "reviewer").map((option) => option.value),
    ).toEqual(["you", "bob", "core"]);
  });

  it("offers a fixed field's values in their order", () => {
    expect(deckConditionOptions(items, "triage")).toEqual([
      { value: "on-your-plate", label: "On your plate" },
      { value: "snoozed", label: "Snoozed" },
      { value: "settled", label: "Settled" },
    ]);
  });

  it("offers Merging in PR status and Merge status", () => {
    expect(deckConditionOptions(items, "pr-status")).toEqual([
      { value: "open", label: "Open" },
      { value: "draft", label: "Draft" },
      { value: "merging", label: "Merging" },
      { value: "merged", label: "Merged" },
      { value: "closed", label: "Closed" },
    ]);
    expect(deckConditionOptions(items, "merge-status")).toEqual([
      { value: "can-merge", label: "Can merge" },
      { value: "conflicts", label: "Conflicts" },
      { value: "merging", label: "Merging" },
      { value: "unknown", label: "Unknown" },
    ]);
  });
});

describe("section edits", () => {
  const ids = (sections: readonly { id: string }[]) =>
    sections.map((section) => section.id);

  it("adds a section after the last one, matching everything", () => {
    const sections = addDeckSection(DEFAULT_DECK_SECTIONS, "mine");
    expect(ids(sections).slice(-2)).toEqual(["closed", "mine"]);
    expect(sections.at(-1)).toEqual({
      id: "mine",
      name: "New section",
      groups: [],
      sort: { field: "updated", direction: "desc" },
      badge: false,
    });
  });

  it("moves a section up or down, and not past either end", () => {
    expect(ids(moveDeckSection(DEFAULT_DECK_SECTIONS, "approved", -1))).toEqual(
      [
        "review",
        "approved",
        "returned",
        "waiting",
        "drafts",
        "snoozed",
        "settled",
        "closed",
      ],
    );
    expect(ids(moveDeckSection(DEFAULT_DECK_SECTIONS, "approved", 1))).toEqual([
      "review",
      "returned",
      "waiting",
      "approved",
      "drafts",
      "snoozed",
      "settled",
      "closed",
    ]);
    expect(moveDeckSection(DEFAULT_DECK_SECTIONS, "review", -1)).toBe(
      DEFAULT_DECK_SECTIONS,
    );
  });

  it("deletes a section", () => {
    expect(ids(deleteDeckSection(DEFAULT_DECK_SECTIONS, "drafts"))).toEqual([
      "review",
      "returned",
      "approved",
      "waiting",
      "snoozed",
      "settled",
      "closed",
    ]);
  });
});

describe("condition edits", () => {
  const author = { field: "author" as const, negate: false, values: ["you"] };
  const draft = {
    field: "pr-status" as const,
    negate: false,
    values: ["draft"],
  };

  it("adds a condition to a group, or a new group after the last", () => {
    expect(addDeckCondition([[author]], 0)).toEqual([
      [author, { field: "author", negate: false, values: [] }],
    ]);
    expect(addDeckCondition([[author]], 1)).toEqual([
      [author],
      [{ field: "author", negate: false, values: [] }],
    ]);
  });

  it("removes a condition, and its group once empty", () => {
    expect(removeDeckCondition([[author, draft], [draft]], 0, 1)).toEqual([
      [author],
      [draft],
    ]);
    expect(removeDeckCondition([[author], [draft]], 0, 0)).toEqual([[draft]]);
  });

  it("clears the values when the field changes", () => {
    expect(changeDeckCondition([[author]], 0, 0, { field: "triage" })).toEqual([
      [{ field: "triage", negate: false, values: [] }],
    ]);
    expect(changeDeckCondition([[author]], 0, 0, { negate: true })).toEqual([
      [{ ...author, negate: true }],
    ]);
  });
});
