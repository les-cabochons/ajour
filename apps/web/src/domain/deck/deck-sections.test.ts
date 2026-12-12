import { describe, expect, it } from "vitest";
import type { CodeHostPullRequestFacts } from "@ajour/shared";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import { pullRequestFacts } from "../../../tests/fixtures/pull-requests";
import {
  DEFAULT_DECK_SECTIONS,
  deckBadgeItems,
  evaluateDeckSections,
  type DeckSectionDefinition,
} from "./deck-sections";
import { deckStackIndex } from "./stacks";

const now = 1_000_000;
const user = (login: string) => ({ login, isBot: false });

/** Someone else's pull request asking the user for a review, by default. */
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
    author: user("maya"),
    viewerIsAuthor: false,
    state: "open",
    ...facts,
  },
});

/** The user's own pull request, waiting on its reviewers. */
const mine = (
  number: number,
  item: Partial<LocalPullRequest> = {},
  facts: Partial<CodeHostPullRequestFacts> = {},
) =>
  pr(
    number,
    { status: "settled", reason: undefined, ...item },
    {
      author: user("alex"),
      viewerIsAuthor: true,
      reviewRequests: [{ kind: "user", name: "bob", includesViewer: false }],
      ...facts,
    },
  );

const review = (
  verdict: "approved" | "changes_requested" | "commented",
  submittedAt: number,
  login = "bob",
) => ({
  id: `${login}-${submittedAt}`,
  author: user(login),
  verdict,
  submittedAt,
});

const numbers = (items: readonly LocalPullRequest[]) =>
  items.map((item) => item.facts.number);

/** Each section's name with its pull requests' numbers. */
const byName = (
  items: readonly LocalPullRequest[],
  definitions: readonly DeckSectionDefinition[] = DEFAULT_DECK_SECTIONS,
) =>
  Object.fromEntries(
    evaluateDeckSections(items, definitions, { now }).map((section) => [
      section.name,
      numbers(section.items),
    ]),
  );

describe("Deck's default sections", () => {
  it("puts each pull request in the first section that fits, and lists every section", () => {
    expect(
      byName([
        pr(1),
        mine(2, { status: "active", reason: "new-comment" }),
        mine(3, {}, { reviews: [review("approved", 10)] }),
        mine(4),
        mine(5, {}, { draft: true }),
        pr(6, { snoozedUntil: now + 1 }),
        pr(7, { status: "settled" }),
        pr(8, { closedAt: now - 1 }, { state: "merged" }),
      ]),
    ).toEqual({
      "Needs your review": [1],
      "Returned to you": [2],
      Approved: [3],
      "Waiting for reviewers": [4],
      Drafts: [5],
      Snoozed: [6],
      Settled: [7],
      "Recently closed": [8],
    });
  });

  it("lists every section even when it is empty", () => {
    expect(byName([])).toEqual({
      "Needs your review": [],
      "Returned to you": [],
      Approved: [],
      "Waiting for reviewers": [],
      Drafts: [],
      Snoozed: [],
      Settled: [],
      "Recently closed": [],
    });
  });

  it("puts a mention on someone else's pull request in Needs your review", () => {
    expect(
      byName([pr(1, { reason: "mentioned" }, { reviewRequests: [] })])[
        "Needs your review"
      ],
    ).toEqual([1]);
  });

  it("takes the user's own pull request out of Returned to you once they push after a change request", () => {
    const sentBack = { reviews: [review("changes_requested", 50)] };
    expect(
      byName([mine(1, {}, { ...sentBack, lastPushedAt: 40 })])[
        "Returned to you"
      ],
    ).toEqual([1]);
    // On the plate for the review itself, and still leaving after the push.
    const pushed = byName([
      mine(
        1,
        { status: "active", reason: "new-review" },
        { ...sentBack, lastPushedAt: 60 },
      ),
    ]);
    expect(pushed["Returned to you"]).toEqual([]);
    expect(pushed["Waiting for reviewers"]).toEqual([1]);
  });

  it("returns the user's own pull request to them for a comment or mention after their push", () => {
    const sentBack = {
      reviews: [review("changes_requested", 50)],
      lastPushedAt: 60,
    };
    const comment = (mentionsViewer: boolean) => ({
      id: `c${Number(mentionsViewer)}`,
      author: user("bob"),
      createdAt: 70,
      mentionsViewer,
    });
    expect(
      byName([
        mine(
          1,
          { status: "active", reason: "new-comment" },
          { ...sentBack, comments: [comment(false)] },
        ),
        mine(
          2,
          { status: "active", reason: "mentioned" },
          { ...sentBack, comments: [comment(true)] },
        ),
        mine(
          3,
          { status: "active", reason: "new-review" },
          {
            ...sentBack,
            reviews: [...sentBack.reviews, review("commented", 70)],
          },
        ),
      ])["Returned to you"],
    ).toEqual([1, 2, 3]);
  });

  it("leaves activity from before the push, or from a bot, answered by the push", () => {
    expect(
      byName([
        mine(
          1,
          { status: "active", reason: "new-comment" },
          {
            reviews: [review("changes_requested", 50)],
            comments: [
              {
                id: "c1",
                author: user("bob"),
                createdAt: 55,
                mentionsViewer: false,
              },
              {
                id: "c2",
                author: { login: "ci-bot", isBot: true },
                createdAt: 70,
                mentionsViewer: false,
              },
            ],
            lastPushedAt: 60,
          },
        ),
      ])["Waiting for reviewers"],
    ).toEqual([1]);
  });

  it("keeps the user's own snoozed pull request in Snoozed", () => {
    expect(
      byName([
        mine(
          1,
          { status: "active", snoozedUntil: now + 1 },
          { reviews: [review("approved", 10)] },
        ),
        mine(
          2,
          { status: "active", snoozedUntil: now + 1 },
          { reviews: [review("changes_requested", 10)], lastPushedAt: 5 },
        ),
      ]).Snoozed,
    ).toEqual([1, 2]);
  });

  it("settles the user's own merging pull requests, approved or waiting", () => {
    const sections = byName([
      mine(1, {}, { reviews: [review("approved", 10)], merging: true }),
      mine(2, {}, { merging: true }),
    ]);
    expect(sections.Approved).toEqual([]);
    expect(sections["Waiting for reviewers"]).toEqual([]);
    expect(sections.Settled).toEqual([1, 2]);
  });

  it("keeps a merging pull request with conflicts out of Settled, as the conflicts stop the merge", () => {
    const sections = byName([
      mine(
        1,
        {},
        {
          reviews: [review("approved", 10)],
          merging: true,
          mergeability: "conflicting",
        },
      ),
      mine(2, {}, { merging: true, mergeability: "conflicting" }),
    ]);
    expect(sections.Approved).toEqual([1]);
    expect(sections["Waiting for reviewers"]).toEqual([2]);
    expect(sections.Settled).toEqual([]);
  });

  it("keeps the user's merging pull request in Returned to you when it was sent back", () => {
    expect(
      byName([
        mine(
          1,
          {},
          {
            reviews: [review("changes_requested", 50)],
            lastPushedAt: 40,
            merging: true,
          },
        ),
      ])["Returned to you"],
    ).toEqual([1]);
  });

  it("merges nothing without the fact, as from a plugin that doesn't send it", () => {
    const sections = byName([
      mine(1, {}, { reviews: [review("approved", 10)], merging: undefined }),
      mine(2, {}, { merging: false }),
    ]);
    expect(sections.Approved).toEqual([1]);
    expect(sections["Waiting for reviewers"]).toEqual([2]);
  });

  it("settles what waits on someone else: others' settled or reviewed ones", () => {
    expect(
      byName([
        pr(
          1,
          { status: "settled" },
          { reviews: [review("approved", 10, "alex")] },
        ),
        pr(2, { status: "settled" }, { reviewRequests: [] }),
      ]).Settled,
    ).toEqual([1, 2]);
  });

  it("orders the plate longest waiting first, a tie by repository and number", () => {
    const sections = byName([
      pr(9, { _id: "a", activeAt: 5 }, { repository: "acme/web" }),
      pr(12, { _id: "b", activeAt: 5 }),
      pr(3, { _id: "c", activeAt: 5 }),
      pr(1, { activeAt: 1 }),
    ]);
    expect(sections["Needs your review"]).toEqual([1, 3, 12, 9]);
  });

  it("orders snoozed by when they return and closed newest first", () => {
    const sections = byName([
      pr(1, { snoozedUntil: now + 20 }),
      pr(2, { snoozedUntil: now + 10 }),
      pr(3, { closedAt: now - 20 }, { state: "closed" }),
      pr(4, { closedAt: now - 10 }, { state: "merged" }),
    ]);
    expect(sections.Snoozed).toEqual([2, 1]);
    expect(sections["Recently closed"]).toEqual([4, 3]);
  });

  it("keeps a stack's layers together, bottom first", () => {
    const layer = (
      number: number,
      head: string,
      base: string,
      activeAt: number,
    ) =>
      pr(
        number,
        { activeAt },
        {
          headRef: head,
          baseRef: base,
          headSha: `head-${number}`,
          repositoryIdentity: {
            cloneUrls: ["https://github.com/acme/api.git"],
          },
        },
      );
    const items = [
      layer(81, "b", "a", 1),
      pr(50, { activeAt: 2 }),
      layer(80, "a", "main", 3),
    ];
    const [review] = evaluateDeckSections(items, DEFAULT_DECK_SECTIONS, {
      now,
      stacks: deckStackIndex(items),
    });
    expect(numbers(review!.items)).toEqual([80, 81, 50]);
  });
});

describe("each section's sort", () => {
  /** One section that takes everything, sorted by `sort`. */
  const sorted = (
    sort: DeckSectionDefinition["sort"],
    items: readonly LocalPullRequest[],
  ) =>
    byName(items, [{ id: "all", name: "All", groups: [], sort, badge: false }])
      .All;
  /** Two pull requests that tie, in another order than the tie's. */
  const tied = (item: Partial<LocalPullRequest>, facts = {}) => [
    pr(7, { _id: "c", ...item }, { repository: "acme/web", ...facts }),
    pr(12, { _id: "b", ...item }, facts),
    pr(3, { _id: "a", ...item }, facts),
  ];
  const tie = [3, 12, 7];

  it.each([
    [
      "waited",
      "desc",
      [pr(1, { activeAt: 30 }), pr(2, { activeAt: 10 })],
      [2, 1],
    ],
    [
      "waited",
      "asc",
      [pr(1, { activeAt: 10 }), pr(2, { activeAt: 30 })],
      [2, 1],
    ],
    [
      "updated",
      "desc",
      [pr(1, {}, { updatedAt: 10 }), pr(2, {}, { updatedAt: 30 })],
      [2, 1],
    ],
    [
      "updated",
      "asc",
      [pr(1, {}, { updatedAt: 30 }), pr(2, {}, { updatedAt: 10 })],
      [2, 1],
    ],
    [
      "created",
      "desc",
      [pr(1, {}, { createdAt: 10 }), pr(2, {}, { createdAt: 30 })],
      [2, 1],
    ],
    [
      "created",
      "asc",
      [pr(1, {}, { createdAt: 30 }), pr(2, {}, { createdAt: 10 })],
      [2, 1],
    ],
    [
      "size",
      "desc",
      [
        pr(1, {}, { additions: 40, deletions: 0 }),
        pr(2, {}, { additions: 20, deletions: 30 }),
        pr(3, {}, { additions: undefined, deletions: undefined }),
      ],
      [2, 1, 3],
    ],
    [
      "size",
      "asc",
      [
        pr(1, {}, { additions: 20, deletions: 30 }),
        pr(2, {}, { additions: 40, deletions: 0 }),
      ],
      [2, 1],
    ],
    [
      "title",
      "asc",
      [
        pr(1, {}, { title: "rotate tokens" }),
        pr(2, {}, { title: "Add export" }),
      ],
      [2, 1],
    ],
    [
      "title",
      "desc",
      [
        pr(1, {}, { title: "Add export" }),
        pr(2, {}, { title: "rotate tokens" }),
      ],
      [2, 1],
    ],
    [
      "returns",
      "asc",
      [pr(1, { snoozedUntil: now + 20 }), pr(2, { snoozedUntil: now + 10 })],
      [2, 1],
    ],
    [
      "closed",
      "desc",
      [
        pr(1, { closedAt: now - 20 }, { state: "closed" }),
        pr(2, { closedAt: now - 10 }, { state: "merged" }),
      ],
      [2, 1],
    ],
  ] as const)("sorts by %s, %s", (field, direction, items, expected) => {
    expect(sorted({ field, direction }, items)).toEqual(expected);
  });

  it.each([
    ["waited", { activeAt: 5 }, {}],
    ["updated", {}, { updatedAt: 5 }],
    ["created", {}, { createdAt: 5 }],
    ["size", {}, { additions: 5, deletions: 5 }],
    ["title", {}, { title: "Same title" }],
    ["returns", { snoozedUntil: now + 5 }, {}],
    ["closed", { closedAt: now - 5 }, { state: "merged" }],
  ] as const)(
    "breaks a %s tie by repository and number, either way",
    (field, item, facts) => {
      for (const direction of ["asc", "desc"] as const)
        expect(sorted({ field, direction }, tied(item, facts))).toEqual(tie);
    },
  );

  it("keeps a stack together under any sort, where its first layer sorts", () => {
    const layer = (number: number, head: string, base: string, title: string) =>
      pr(
        number,
        {},
        {
          title,
          headRef: head,
          baseRef: base,
          headSha: `head-${number}`,
          repositoryIdentity: {
            cloneUrls: ["https://github.com/acme/api.git"],
          },
        },
      );
    const items = [
      layer(81, "b", "a", "Zip the export"),
      pr(50, {}, { title: "Make the badge count" }),
      layer(80, "a", "main", "Add the export"),
    ];
    const [all] = evaluateDeckSections(
      items,
      [
        {
          id: "all",
          name: "All",
          groups: [],
          sort: { field: "title", direction: "asc" },
          badge: false,
        },
      ],
      { now, stacks: deckStackIndex(items) },
    );
    expect(numbers(all!.items)).toEqual([80, 81, 50]);
  });

  it("sorts each section on its own", () => {
    const items = [
      pr(1, { activeAt: 10 }, { updatedAt: 10 }),
      pr(2, { activeAt: 30 }, { updatedAt: 30 }),
      pr(3, {}, { repository: "acme/web", updatedAt: 10 }),
      pr(4, {}, { repository: "acme/web", updatedAt: 30 }),
    ];
    const repository = (value: string) => [
      [{ field: "repository" as const, negate: false, values: [value] }],
    ];
    expect(
      byName(items, [
        {
          id: "api",
          name: "Api",
          groups: repository("acme/api"),
          sort: { field: "updated", direction: "asc" },
          badge: false,
        },
        {
          id: "web",
          name: "Web",
          groups: repository("acme/web"),
          sort: { field: "updated", direction: "desc" },
          badge: false,
        },
      ]),
    ).toEqual({ Api: [1, 2], Web: [4, 3] });
  });
});

describe("section filters", () => {
  const section = (
    name: string,
    groups: DeckSectionDefinition["groups"],
  ): DeckSectionDefinition => ({
    id: name,
    name,
    groups,
    sort: { field: "updated", direction: "desc" },
    badge: false,
  });
  const rest = section("Rest", []);

  it("gives a pull request to the first section whose filters match", () => {
    const repository = (value: string) => [
      [{ field: "repository" as const, negate: false, values: [value] }],
    ];
    expect(
      byName(
        [pr(1), pr(2, {}, { repository: "acme/web" })],
        [
          section("Api", repository("acme/api")),
          section("Api again", repository("acme/api")),
          rest,
        ],
      ),
    ).toEqual({ Api: [1], "Api again": [], Rest: [2] });
  });

  it("matches any group, and every condition of a group", () => {
    const definitions = [
      section("Picked", [
        [
          { field: "label", negate: false, values: ["bug"] },
          { field: "repository", negate: false, values: ["acme/api"] },
        ],
        [{ field: "author", negate: false, values: ["you"] }],
      ]),
      rest,
    ];
    expect(
      byName(
        [
          pr(1, {}, { labels: [{ name: "Bug" }] }),
          pr(2, {}, { labels: [{ name: "bug" }], repository: "acme/web" }),
          mine(3),
          pr(4),
        ],
        definitions,
      ),
    ).toEqual({ Picked: [1, 3], Rest: [4, 2] });
  });

  it("negates a condition: none of its values match", () => {
    const definitions = [
      section("Not checks", [
        [{ field: "ci", negate: true, values: ["failure", "pending"] }],
      ]),
      rest,
    ];
    expect(
      byName(
        [
          pr(1, {}, { checks: "failure" }),
          pr(2, {}, { checks: "success" }),
          pr(3, {}, { checks: "pending" }),
        ],
        definitions,
      ),
    ).toEqual({ "Not checks": [2], Rest: [1, 3] });
  });

  it("skips a condition without values, as the editor adds one", () => {
    const definitions = [
      section("Api", [
        [
          { field: "repository", negate: false, values: ["acme/api"] },
          { field: "label", negate: false, values: [] },
          { field: "ci", negate: true, values: [] },
        ],
      ]),
      rest,
    ];
    expect(
      byName([pr(1), pr(2, {}, { repository: "acme/web" })], definitions),
    ).toEqual({ Api: [1], Rest: [2] });
  });

  it("never matches a condition it can't read, so a newer Ajour's filters don't widen", () => {
    const definitions = [
      section("Newer field", [
        [{ field: "owner", negate: true, values: ["you"] }],
      ]),
      section("Newer value", [
        [{ field: "ci", negate: true, values: ["skipped"] }],
      ]),
      section("Newer shape", [[{ field: "label", op: "any" }]]),
      rest,
    ];
    expect(byName([pr(1)], definitions)).toEqual({
      "Newer field": [],
      "Newer value": [],
      "Newer shape": [],
      Rest: [1],
    });
  });

  it("matches on the values it knows, beside one it doesn't", () => {
    const definitions = [
      section("Failed", [
        [{ field: "ci", negate: false, values: ["failure", "skipped"] }],
      ]),
      rest,
    ];
    expect(
      byName(
        [pr(1, {}, { checks: "failure" }), pr(2, {}, { checks: "success" })],
        definitions,
      ),
    ).toEqual({ Failed: [1], Rest: [2] });
  });

  it("leaves out a pull request that no section takes", () => {
    const definitions = [
      section("Open", [
        [{ field: "pr-status", negate: false, values: ["open"] }],
      ]),
    ];
    expect(
      byName([pr(1), pr(2, {}, { state: "closed" })], definitions),
    ).toEqual({ Open: [1] });
  });
});

describe("Deck's badge", () => {
  const badgeNumbers = (
    items: readonly LocalPullRequest[],
    definitions: readonly DeckSectionDefinition[] = DEFAULT_DECK_SECTIONS,
  ) => numbers(deckBadgeItems(items, definitions, { now }));

  it("adds nothing from a section that doesn't add to the badge", () => {
    const definitions = DEFAULT_DECK_SECTIONS.map((definition) =>
      definition.id === "review" ? { ...definition, badge: false } : definition,
    );
    expect(badgeNumbers([pr(1), mine(2)], definitions)).toEqual([]);
  });

  it("adds nothing from a snoozed pull request", () => {
    expect(
      badgeNumbers([
        pr(1, { snoozedUntil: now + 1 }),
        mine(
          2,
          { status: "active", reason: "new-review", snoozedUntil: now + 1 },
          { reviews: [review("approved", 10)] },
        ),
      ]),
    ).toEqual([]);
  });

  it("counts the user's approved pull request, not someone else's settled one", () => {
    expect(
      badgeNumbers([
        mine(1, {}, { reviews: [review("approved", 10)] }),
        pr(2, { status: "settled" }),
        mine(3),
      ]),
    ).toEqual([1]);
  });

  it("lists Needs your review, Returned to you, then Approved, each in its order", () => {
    expect(
      badgeNumbers([
        mine(1, {}, { reviews: [review("approved", 10)] }),
        mine(2, { status: "active", reason: "new-comment", activeAt: 9 }),
        pr(3, { activeAt: 7 }),
        pr(4, { activeAt: 5 }),
      ]),
    ).toEqual([4, 3, 2, 1]);
  });
});
