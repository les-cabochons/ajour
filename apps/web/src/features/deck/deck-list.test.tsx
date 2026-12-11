// @vitest-environment jsdom
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import type { CodeHostPullRequestFacts } from "@ajour/shared";
import { deckPullRequestKey } from "@ajour/shared/deck";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cachePluginsOverview } from "@/lib/app-api";
import {
  DECK_VIEW_STORAGE_KEY,
  resetDeckViewForTests,
  updateDeckSearch,
} from "@/lib/deck-view";
import { setHandoffs } from "@/lib/handoffs";
import { localStore } from "@/lib/local-store";
import { ShortcutProvider } from "@/lib/shortcut-handlers";
import { installDomShims, renderRoutes } from "@/test-support/dom";
import { handoffRecord } from "../../../tests/fixtures/handoffs";
import {
  codeHostOverview,
  pullRequestFacts,
} from "../../../tests/fixtures/pull-requests";
import { DeckPage } from "./deck-page";

/*
 * Deck's list: sections like GitHub's and Graphite's, a table
 * of two-line rows (#1031, `deck-rows.test.tsx`), and Backlog's
 * Search and Filter to narrow it. Two review requests and the user's own
 * pull request, synced from one GitHub connection.
 */

beforeAll(() => installDomShims());

const facts = (
  number: number,
  extra: Partial<CodeHostPullRequestFacts>,
): CodeHostPullRequestFacts => ({
  ...pullRequestFacts,
  id: `pr${number}`,
  number,
  url: `https://github.com/acme/api/pull/${number}`,
  ...extra,
});

const PULL_REQUESTS = [
  facts(482, {
    title: "Rotate refresh tokens",
    author: { login: "maya", displayName: "Maya Chen", isBot: false },
    labels: [
      { name: "security", color: "d73a4a" },
      { name: "feature" },
      { name: "api" },
    ],
    additions: 214,
    deletions: 38,
    checks: "failure",
  }),
  facts(1207, {
    title: "Split the invoice export",
    repository: "acme/web",
    labels: [{ name: "billing" }],
  }),
  facts(3310, {
    title: "Calendar suggestions panel",
    viewerIsAuthor: true,
    reviewRequests: [],
  }),
];

const Shell = ({ children }: { children: ReactNode }) => (
  <ShortcutProvider>
    <TooltipProvider>{children}</TooltipProvider>
  </ShortcutProvider>
);

beforeEach(() => {
  cachePluginsOverview(codeHostOverview);
  localStore.syncPullRequests(
    {
      pluginId: "github",
      pluginName: "GitHub",
      connectionId: "work",
      connectionLabel: "Work",
    },
    { viewer: { login: "alex", isBot: false }, pullRequests: PULL_REQUESTS },
  );
});

afterEach(() => {
  cleanup();
  setHandoffs([]);
  localStore.removeConnectionPullRequests("github", "work");
  window.localStorage.removeItem(DECK_VIEW_STORAGE_KEY);
  resetDeckViewForTests();
  updateDeckSearch({ open: false, query: "" });
});

const renderDeck = () =>
  renderRoutes({
    shell: Shell,
    path: "/deck",
    routes: { "/deck": () => <DeckPage /> },
  });

const rowTitles = () =>
  screen
    .queryAllByRole("link", { name: /^Open / })
    .map((row) => row.getAttribute("aria-label"));

it("shows every section, empty ones with a count of 0, and a row per pull request", async () => {
  await renderDeck();

  const sections = screen.getAllByRole("region");
  expect(
    sections.map((section) => [
      section.getAttribute("aria-label"),
      within(section).getAllByRole("button")[0]!.textContent,
    ]),
  ).toEqual([
    ["Needs your review", "Needs your review2"],
    ["Returned to you", "Returned to you0"],
    ["Approved", "Approved0"],
    ["Waiting for reviewers", "Waiting for reviewers1"],
    ["Drafts", "Drafts0"],
    ["Snoozed", "Snoozed0"],
    ["Settled", "Settled0"],
    ["Recently closed", "Recently closed0"],
  ]);
  const review = screen.getByRole("region", { name: "Needs your review" });
  expect(
    within(review)
      .getAllByRole("link")
      .map((row) => row.getAttribute("aria-label")),
  ).toEqual(["Open Rotate refresh tokens", "Open Split the invoice export"]);
  const yours = screen.getByRole("region", { name: "Waiting for reviewers" });
  expect(within(yours).getByText("Calendar suggestions panel")).toBeTruthy();
  expect(
    within(screen.getByRole("region", { name: "Drafts" })).getByText(
      "No pull requests",
    ),
  ).toBeTruthy();

  const row = within(review).getByRole("link", {
    name: "Open Rotate refresh tokens",
  });
  // Two labels show, and the third is counted.
  expect(within(row).getByText("security")).toBeTruthy();
  expect(within(row).getByText("feature")).toBeTruthy();
  expect(within(row).queryByText("api")).toBeNull();
  expect(within(row).getByText("+1")).toBeTruthy();
  expect(within(row).getByText("acme/api #482")).toBeTruthy();
  expect(within(row).getByText("Review requested")).toBeTruthy();
  expect(within(row).getByText("+214")).toBeTruthy();
  expect(within(row).getByText("−38")).toBeTruthy();
  // A screen reader hears the title, then every column as the description.
  const description = document.getElementById(
    row.getAttribute("aria-describedby")!,
  )!.textContent;
  expect(description).toBe(
    "acme/api #482. By Maya Chen. Labels: security, feature, api. Review requested. Waiting for review. Checks failed. Can merge. 214 lines added, 38 removed. Updated " +
      within(row).getByText(/^\d+[hd]$/).textContent +
      " ago",
  );
  expect(row.parentElement!.getAttribute("role")).toBe("listitem");
  // The user's own pull request waits on its reviewers: its section says so.
  expect(within(yours).queryByText("Settled")).toBeNull();
});

it("marks a pull request the review bot reviewed, and says so to a screen reader (#987)", async () => {
  setHandoffs([
    handoffRecord({
      pullRequest: {
        key: deckPullRequestKey({
          pluginId: "github",
          connectionId: "work",
          repository: "acme/web",
          number: 1207,
        }),
        head: "abc123",
        root: "C:/deck/acme-web",
        bot: true,
      },
    }),
  ]);
  await renderDeck();

  const row = screen.getByRole("link", {
    name: "Open Split the invoice export",
  });
  expect(within(row).getByText("Bot reviewed")).toBeTruthy();
  expect(
    document.getElementById(row.getAttribute("aria-describedby")!)!.textContent,
  ).toContain("Bot reviewed");
  const other = screen.getByRole("link", {
    name: "Open Rotate refresh tokens",
  });
  expect(within(other).queryByText("Bot reviewed")).toBeNull();
});

it("filters by a label from the Filter menu, with each label's count", async () => {
  await renderDeck();

  fireEvent.click(screen.getByRole("button", { name: "Filter" }));
  fireEvent.click(await screen.findByRole("option", { name: "Label" }));
  const security = await screen.findByRole("option", { name: /security/ });
  expect(security.textContent).toContain("1");
  fireEvent.click(security);
  act(() => {
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  });

  expect(rowTitles()).toEqual(["Open Rotate refresh tokens"]);
  expect(
    screen.getByRole("button", { name: "Edit Label filter" }).textContent,
  ).toContain("security");
  // Saved for this device.
  expect(window.localStorage.getItem(DECK_VIEW_STORAGE_KEY)).toContain(
    '"field":"label","value":"security"',
  );

  fireEvent.click(screen.getByRole("button", { name: "Remove Label filter" }));
  expect(rowTitles()).toHaveLength(3);
});

it("filters by repository and provider, every field together", async () => {
  await renderDeck();

  fireEvent.click(screen.getByRole("button", { name: "Filter" }));
  fireEvent.click(await screen.findByRole("option", { name: "Repository" }));
  fireEvent.click(await screen.findByRole("option", { name: /acme\/web/ }));
  act(() => {
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  });

  expect(rowTitles()).toEqual(["Open Split the invoice export"]);
});

it("searches titles, labels and numbers, and says when nothing matches", async () => {
  await renderDeck();

  act(() => updateDeckSearch({ open: true, query: "billing" }));
  expect(rowTitles()).toEqual(["Open Split the invoice export"]);
  act(() => updateDeckSearch({ query: "#33" }));
  expect(rowTitles()).toEqual(["Open Calendar suggestions panel"]);
  act(() => updateDeckSearch({ query: "nothing like it" }));
  expect(rowTitles()).toEqual([]);
  expect(screen.getByText("No matching pull requests")).toBeTruthy();
});

it("folds a section and keeps it folded on this device", async () => {
  await renderDeck();

  fireEvent.click(
    screen.getByRole("button", { name: /^Waiting for reviewers/ }),
  );
  expect(screen.queryByText("Calendar suggestions panel")).toBeNull();
  expect(
    screen
      .getByRole("button", { name: /^Waiting for reviewers/ })
      .getAttribute("aria-expanded"),
  ).toBe("false");

  cleanup();
  resetDeckViewForTests();
  await renderDeck();
  expect(screen.queryByText("Calendar suggestions panel")).toBeNull();
});
