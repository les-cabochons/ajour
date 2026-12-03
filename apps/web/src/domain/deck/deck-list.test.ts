import { describe, expect, it } from "vitest";
import type { CodeHostPullRequestFacts } from "@ajour/shared";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import { pullRequestFacts } from "../../../tests/fixtures/pull-requests";
import {
  createDeckSearch,
  deckFilterOptions,
  deckSectionOf,
  deckSections,
  matchesDeckFilters,
} from "./deck-list";

const now = 1_000_000;

const pr = (
  number: number,
  item: Partial<LocalPullRequest> = {},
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
  ...item,
  facts: {
    ...pullRequestFacts,
    id: `pr${number}`,
    number,
    title: `Change ${number}`,
    viewerIsAuthor: false,
    state: "open",
    ...facts,
  },
});

const numbers = (items: readonly LocalPullRequest[]) =>
  items.map((item) => item.facts.number);

describe("Deck's sections", () => {
  it("puts each pull request in the first section that fits", () => {
    expect(deckSectionOf(pr(1), now)).toBe("review");
    expect(deckSectionOf(pr(2, { reason: "changes-requested" }), now)).toBe(
      "review",
    );
    expect(deckSectionOf(pr(3, { reason: "manual" }), now)).toBe("review");
    expect(deckSectionOf(pr(4, { reason: "mentioned" }), now)).toBe("mentions");
    expect(deckSectionOf(pr(5, { reason: "new-reply" }), now)).toBe("mentions");
    expect(
      deckSectionOf(
        pr(6, { reason: "new-review" }, { viewerIsAuthor: true }),
        now,
      ),
    ).toBe("yours");
    expect(
      deckSectionOf(
        pr(7, { status: "settled" }, { viewerIsAuthor: true }),
        now,
      ),
    ).toBe("yours");
    expect(deckSectionOf(pr(8, { snoozedUntil: now + 1 }), now)).toBe(
      "snoozed",
    );
    expect(
      deckSectionOf(
        pr(9, { snoozedUntil: now + 1 }, { viewerIsAuthor: true }),
        now,
      ),
    ).toBe("snoozed");
    expect(deckSectionOf(pr(10, { status: "settled" }), now)).toBe("settled");
    expect(
      deckSectionOf(
        pr(
          11,
          { closedAt: now - 1 },
          { state: "merged", viewerIsAuthor: true },
        ),
        now,
      ),
    ).toBe("closed");
  });

  it("treats a snooze that ended as on the plate again", () => {
    expect(deckSectionOf(pr(1, { snoozedUntil: now - 1 }), now)).toBe("review");
  });

  it("lists only the sections with pull requests, in their order", () => {
    const sections = deckSections(
      [pr(1, { status: "settled" }), pr(2, { reason: "mentioned" }), pr(3)],
      now,
    );
    expect(sections.map((section) => section.title)).toEqual([
      "Needs your review",
      "Mentions and replies",
      "Settled",
    ]);
  });

  it("orders the plate longest waiting first", () => {
    const [review] = deckSections(
      [
        pr(1, { activeAt: 30 }),
        pr(2, { activeAt: 10 }),
        pr(3, { activeAt: 20 }),
      ],
      now,
    );
    expect(numbers(review!.items)).toEqual([2, 3, 1]);
  });

  it("breaks a tie by repository and number, whatever the local ids", () => {
    const [review] = deckSections(
      [
        pr(9, { _id: "a", activeAt: 5 }, { repository: "acme/web" }),
        pr(12, { _id: "b", activeAt: 5 }),
        pr(3, { _id: "c", activeAt: 5 }),
      ],
      now,
    );
    expect(numbers(review!.items)).toEqual([3, 12, 9]);
  });

  it("puts the user's own on the plate before their settled ones", () => {
    const mine = { viewerIsAuthor: true };
    const [yours] = deckSections(
      [
        pr(1, { status: "settled" }, { ...mine, updatedAt: 10 }),
        pr(2, { status: "settled" }, { ...mine, updatedAt: 20 }),
        pr(3, { reason: "new-review", activeAt: 50 }, mine),
        pr(4, { reason: "new-comment", activeAt: 40 }, mine),
      ],
      now,
    );
    expect(numbers(yours!.items)).toEqual([4, 3, 2, 1]);
  });

  it("orders snoozed by when they return and closed newest first", () => {
    const sections = deckSections(
      [
        pr(1, { snoozedUntil: now + 20 }),
        pr(2, { snoozedUntil: now + 10 }),
        pr(3, { closedAt: now - 20 }, { state: "closed" }),
        pr(4, { closedAt: now - 10 }, { state: "merged" }),
      ],
      now,
    );
    expect(sections.map((s) => numbers(s.items))).toEqual([
      [2, 1],
      [4, 3],
    ]);
  });
});

describe("Deck's filters", () => {
  const security = { name: "Security", color: "d73a4a" };
  const items = [
    pr(
      1,
      {},
      { labels: [security, { name: "feature" }], repository: "acme/api" },
    ),
    pr(2, {}, { labels: [{ name: "security" }], repository: "acme/web" }),
    pr(
      3,
      { pluginId: "azure-devops", pluginName: "Azure DevOps" },
      {
        repository: "Platform/infra",
        author: { login: "leo", displayName: "Léo Martin", isBot: false },
      },
    ),
  ];

  it("counts each value, most common first, labels without case", () => {
    expect(deckFilterOptions(items, "label")).toEqual([
      { value: "security", label: "Security", color: "d73a4a", count: 2 },
      { value: "feature", label: "feature", count: 1 },
    ]);
    expect(
      deckFilterOptions(items, "provider").map((o) => [o.label, o.count]),
    ).toEqual([
      ["GitHub", 2],
      ["Azure DevOps", 1],
    ]);
    expect(deckFilterOptions(items, "author").at(-1)).toMatchObject({
      value: "leo",
      label: "Léo Martin",
    });
  });

  it("matches any value of one field and every field", () => {
    const match = (filters: Parameters<typeof matchesDeckFilters>[1]) =>
      numbers(items.filter((item) => matchesDeckFilters(item, filters)));
    expect(match([])).toEqual([1, 2, 3]);
    expect(match([{ field: "label", value: "security" }])).toEqual([1, 2]);
    expect(
      match([
        { field: "label", value: "security" },
        { field: "label", value: "feature" },
      ]),
    ).toEqual([1, 2]);
    expect(
      match([
        { field: "label", value: "security" },
        { field: "repository", value: "acme/web" },
      ]),
    ).toEqual([2]);
    expect(match([{ field: "provider", value: "azure-devops" }])).toEqual([3]);
  });

  it("leaves out pull requests without labels when labels are filtered", () => {
    const old = pr(4, {}, { labels: undefined });
    expect(
      matchesDeckFilters(old, [{ field: "label", value: "security" }]),
    ).toBe(false);
  });
});

describe("Deck's search", () => {
  const item = pr(
    482,
    { connectionLabel: "Work" },
    {
      title: "Rotate refresh tokens",
      repository: "acme/api",
      labels: [{ name: "sécurité" }],
      author: { login: "maya", displayName: "Maya Chen", isBot: false },
    },
  );

  it("finds words in the title, repository, labels and author", () => {
    for (const query of [
      "refresh",
      "ACME/API",
      "securite",
      "maya chen",
      "github",
    ])
      expect(createDeckSearch(query).matches(item)).toBe(true);
    expect(createDeckSearch("refresh billing").matches(item)).toBe(false);
  });

  it("finds the number from its start, with or without #", () => {
    expect(createDeckSearch("48").matches(item)).toBe(true);
    expect(createDeckSearch("#482").matches(item)).toBe(true);
    expect(createDeckSearch("82").matches(item)).toBe(false);
  });

  it("matches everything while blank", () => {
    expect(createDeckSearch("  ").active).toBe(false);
    expect(createDeckSearch("").matches(item)).toBe(true);
  });
});
