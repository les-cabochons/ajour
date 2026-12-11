// @vitest-environment jsdom
import type { ReactNode } from "react";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import type { CodeHostPullRequestFacts } from "@ajour/shared";
import { createSidebarMatcher } from "@/domain/backlog/sidebar-filter";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DEFAULT_DECK_SECTIONS } from "@/domain/deck/deck-sections";
import { cachePluginsOverview } from "@/lib/app-api";
import { localStore } from "@/lib/local-store";
import { ShortcutProvider } from "@/lib/shortcut-handlers";
import { installDomShims, renderRoutes } from "@/test-support/dom";
import {
  codeHostOverview,
  pullRequestFacts,
} from "../../../tests/fixtures/pull-requests";
import {
  SidebarPullRequests,
  useSidebarPullRequests,
} from "./sidebar-pull-requests";

/*
 * Deck's count and the sidebar's Pull requests section (#1032): both read
 * the pull requests in the sections that add to Deck's badge.
 */

beforeAll(() => installDomShims());

const user = (login: string) => ({ login, isBot: false });

const facts = (
  number: number,
  extra: Partial<CodeHostPullRequestFacts> = {},
): CodeHostPullRequestFacts => ({
  ...pullRequestFacts,
  id: `pr${number}`,
  number,
  url: `https://github.com/acme/api/pull/${number}`,
  title: `Change ${number}`,
  ...extra,
});

/** The user's own pull request, asking bob for a review. */
const mine = (number: number, extra: Partial<CodeHostPullRequestFacts> = {}) =>
  facts(number, {
    author: user("alex"),
    viewerIsAuthor: true,
    reviewRequests: [{ kind: "user", name: "bob", includesViewer: false }],
    ...extra,
  });

const approvedBy = (login: string, submittedAt: number) => ({
  id: `${login}-${submittedAt}`,
  author: user(login),
  verdict: "approved" as const,
  submittedAt,
});

function sync(pullRequests: CodeHostPullRequestFacts[]) {
  localStore.syncPullRequests(
    {
      pluginId: "github",
      pluginName: "GitHub",
      connectionId: "work",
      connectionLabel: "Work",
    },
    { viewer: user("alex"), pullRequests },
  );
}

const idOf = (number: number) =>
  localStore
    .snapshot()
    .pullRequests!.find((item) => item.facts.number === number)!._id;

const Shell = ({ children }: { children: ReactNode }) => (
  <ShortcutProvider>
    <TooltipProvider>{children}</TooltipProvider>
  </ShortcutProvider>
);

function NavAndSidebar() {
  const pullRequests = useSidebarPullRequests();
  return (
    <>
      <span data-testid="deck-count">{pullRequests.items.length}</span>
      <span data-testid="deck-highlighted">
        {String(pullRequests.returned)}
      </span>
      <SidebarPullRequests
        pathname="/"
        matcher={createSidebarMatcher({ query: "" }, [])}
        pullRequests={pullRequests}
      />
    </>
  );
}

beforeEach(() => cachePluginsOverview(codeHostOverview));

afterEach(() => {
  cleanup();
  localStore.removeConnectionPullRequests("github", "work");
  localStore.setDeckSections(undefined);
});

it("counts and lists the pull requests of the sections that add to Deck's badge", async () => {
  sync([
    facts(1, { author: user("maya") }),
    mine(2, { reviews: [approvedBy("bob", 120)] }),
    mine(3),
    facts(4, { author: user("maya"), reviewRequests: [] }),
  ]);

  await renderRoutes({ shell: Shell, routes: { "/": NavAndSidebar } });

  const section = screen.getByRole("region", {
    name: "Pull requests that need you",
  });
  const rows = within(section)
    .getAllByRole("link")
    .map((row) => row.getAttribute("aria-label"));
  // Needs your review, then Approved; Waiting for reviewers and someone
  // else's settled one stay out.
  expect(rows).toEqual(["Open Change 1", "Open Change 2"]);
  expect(screen.getByTestId("deck-count").textContent).toBe("2");
  expect(screen.getByTestId("deck-highlighted").textContent).toBe("false");
});

it("doesn't give a settled row the reason it once had", async () => {
  sync([mine(2)]);
  // A new review puts it on the plate; settling it keeps it Approved.
  sync([mine(2, { reviews: [approvedBy("bob", 120)], updatedAt: 120 })]);
  localStore.changePullRequest(idOf(2), { type: "settle" });

  await renderRoutes({ shell: Shell, routes: { "/": NavAndSidebar } });

  const row = within(
    screen.getByRole("region", { name: "Pull requests that need you" }),
  ).getByRole("link", { name: "Open Change 2" });
  expect(row.textContent).not.toContain("New review");
});

it("follows the sections the user made add to the badge", async () => {
  sync([facts(1, { author: user("maya") }), mine(3)]);
  // Waiting for reviewers now adds to the badge; Needs your review doesn't.
  localStore.setDeckSections(
    DEFAULT_DECK_SECTIONS.map((section) =>
      section.id === "waiting" || section.id === "review"
        ? { ...section, badge: section.id === "waiting" }
        : section,
    ),
  );

  await renderRoutes({ shell: Shell, routes: { "/": NavAndSidebar } });

  expect(
    within(screen.getByRole("region", { name: "Pull requests that need you" }))
      .getAllByRole("link")
      .map((row) => row.getAttribute("aria-label")),
  ).toEqual(["Open Change 3"]);
  expect(screen.getByTestId("deck-count").textContent).toBe("1");
});

it("lists a section's pull requests in the section's sort", async () => {
  sync([
    facts(1, { author: user("maya"), title: "Rotate tokens" }),
    facts(2, { author: user("maya"), title: "Add export" }),
  ]);
  const rows = () =>
    within(screen.getByRole("region", { name: "Pull requests that need you" }))
      .getAllByRole("link")
      .map((row) => row.getAttribute("aria-label"));

  await renderRoutes({ shell: Shell, routes: { "/": NavAndSidebar } });
  // The same wait, so the repository and number break the tie.
  expect(rows()).toEqual(["Open Rotate tokens", "Open Add export"]);
  cleanup();

  localStore.setDeckSections(
    DEFAULT_DECK_SECTIONS.map((section) =>
      section.id === "review"
        ? { ...section, sort: { field: "title", direction: "asc" } }
        : section,
    ),
  );
  await renderRoutes({ shell: Shell, routes: { "/": NavAndSidebar } });
  expect(rows()).toEqual(["Open Add export", "Open Rotate tokens"]);
});
