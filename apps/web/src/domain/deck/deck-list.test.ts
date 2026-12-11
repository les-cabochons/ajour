import { describe, expect, it } from "vitest";
import type { CodeHostPullRequestFacts } from "@ajour/shared";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import { pullRequestFacts } from "../../../tests/fixtures/pull-requests";
import {
  createDeckSearch,
  deckFilterOptions,
  matchesDeckFilters,
} from "./deck-list";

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
