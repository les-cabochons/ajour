// @vitest-environment jsdom
import type { ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import type { CodeHostPullRequestFacts } from "@ajour/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cachePluginsOverview } from "@/lib/app-api";
import { DECK_VIEW_STORAGE_KEY, resetDeckViewForTests } from "@/lib/deck-view";
import { localStore } from "@/lib/local-store";
import { ShortcutProvider } from "@/lib/shortcut-handlers";
import { installDomShims, renderRoutes } from "@/test-support/dom";
import {
  codeHostOverview,
  pullRequestFacts,
} from "../../../tests/fixtures/pull-requests";
import { DeckPage } from "./deck-page";

/*
 * Deck's rows, after Graphite's inbox (#1031): the author's avatar, the
 * title over a line that says who, where and why, then the reviewers and
 * their votes, the review, CI and merge status, the changes and when it was
 * updated. Every icon has a tooltip, and the row's description reads them.
 */

beforeAll(() => installDomShims());

const HOUR = 3_600_000;
const user = (login: string, extra: { displayName?: string } = {}) => ({
  login,
  isBot: false,
  ...extra,
});

const facts = (
  number: number,
  extra: Partial<CodeHostPullRequestFacts>,
): CodeHostPullRequestFacts => ({
  ...pullRequestFacts,
  id: `pr${number}`,
  number,
  url: `https://github.com/acme/api/pull/${number}`,
  updatedAt: Date.now() - 2 * HOUR - 60_000,
  ...extra,
});

const MAYA_AVATAR = "https://avatars.example/maya.png";

const PULL_REQUESTS = [
  facts(482, {
    title: "Rotate refresh tokens",
    author: {
      ...user("maya", { displayName: "Maya Chen" }),
      avatarUrl: MAYA_AVATAR,
    },
    labels: [
      { name: "security", color: "d73a4a" },
      { name: "feature" },
      { name: "api" },
    ],
    reviewRequestEvents: [
      {
        id: "e1",
        author: user("bob"),
        createdAt: Date.now() - 3 * HOUR,
        includesViewer: true,
      },
    ],
    approvals: [
      { reviewer: user("bob"), vote: "approved" },
      { reviewer: user("ana", { displayName: "Ana Ruiz" }), vote: "none" },
      { reviewer: user("carl"), vote: "changes_requested" },
      { reviewer: user("dee"), vote: "approved" },
    ],
    additions: 214,
    deletions: 38,
    checks: "failure",
    mergeability: "conflicting",
  }),
  facts(1207, {
    title: "Split the invoice export",
    repository: "acme/web",
    reviewRequests: [{ kind: "team", name: "acme/web", includesViewer: true }],
    approvals: [{ reviewer: user("acme/web"), vote: "none" }],
  }),
  facts(3310, {
    title: "Calendar suggestions panel",
    author: user("alex"),
    viewerIsAuthor: true,
    reviewRequests: [],
    // A plugin too old to send votes: the reviews alone.
    approvals: undefined,
    reviews: [
      {
        id: "r1",
        author: user("bob"),
        verdict: "approved",
        submittedAt: Date.now() - HOUR,
      },
    ],
  }),
  facts(3402, {
    title: "Retry failed webhooks",
    author: user("alex"),
    viewerIsAuthor: true,
    reviewRequests: [],
    approvals: [{ reviewer: user("bob"), vote: "approved" }],
    // Set to merge on its own once its checks pass.
    merging: true,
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
  localStore.removeConnectionPullRequests("github", "work");
  window.localStorage.removeItem(DECK_VIEW_STORAGE_KEY);
  resetDeckViewForTests();
});

const renderDeck = () =>
  renderRoutes({
    shell: Shell,
    path: "/deck",
    routes: { "/deck": () => <DeckPage /> },
  });

const rowOf = (title: string) =>
  screen.getByRole("link", { name: `Open ${title}` });

const descriptionOf = (row: HTMLElement) =>
  document.getElementById(row.getAttribute("aria-describedby")!)!.textContent;

/** Rests the pointer on the icon whose tooltip says `text`, and reads it. */
async function tooltipOf(scope: HTMLElement, text: string) {
  const icon = scope.querySelector<HTMLElement>(
    `[data-tooltip="${CSS.escape(text)}"]`,
  );
  expect(icon, `an icon with the tooltip "${text}"`).toBeTruthy();
  fireEvent.pointerOver(icon!);
  return (await screen.findByRole("tooltip", {}, { timeout: 5000 }))
    .textContent;
}

it("shows the author, two lines and every column, and its description reads them", async () => {
  await renderDeck();
  const row = rowOf("Rotate refresh tokens");

  // The author's avatar, drawn at a fixed size, lazily.
  const avatar = row.querySelector<HTMLImageElement>(
    `img[src="${MAYA_AVATAR}"]`,
  )!;
  expect(avatar.getAttribute("loading")).toBe("lazy");
  expect(avatar.getAttribute("width")).toBe(avatar.getAttribute("height"));
  // The title's line: the title and two labels, the third counted.
  expect(within(row).getByText("Rotate refresh tokens")).toBeTruthy();
  expect(within(row).getByText("security")).toBeTruthy();
  expect(within(row).getByText("feature")).toBeTruthy();
  expect(within(row).queryByText("api")).toBeNull();
  // The second line: who, where, and why with who asked.
  expect(within(row).getByText("Maya Chen")).toBeTruthy();
  expect(within(row).getByText("acme/api #482")).toBeTruthy();
  expect(within(row).getByText("Review requested by bob")).toBeTruthy();
  // Three reviewers show, and the fourth is counted.
  expect(row.querySelectorAll("[data-reviewer]")).toHaveLength(3);
  expect(
    within(row).getByText("+1", { selector: ".deck-list-reviewers *" }),
  ).toBeTruthy();
  expect(within(row).getByText("+214")).toBeTruthy();
  expect(within(row).getByText("−38")).toBeTruthy();
  expect(within(row).getByText("2h")).toBeTruthy();

  expect(descriptionOf(row)).toBe(
    "acme/api #482. By Maya Chen. Labels: security, feature, api. " +
      "Review requested by bob. " +
      "Reviewers: bob approved, Ana Ruiz waiting, carl requested changes, dee approved. " +
      "Changes requested. Checks failed. Has conflicts. " +
      "214 lines added, 38 removed. Updated 2h ago",
  );
});

it("gives every icon a tooltip, the header's too", async () => {
  await renderDeck();
  const row = rowOf("Rotate refresh tokens");

  expect(await tooltipOf(row, "Changes requested")).toBe("Changes requested");
  expect(await tooltipOf(row, "Checks failed")).toBe("Checks failed");
  expect(await tooltipOf(row, "Has conflicts")).toBe("Has conflicts");
  expect(await tooltipOf(row, "carl · Requested changes")).toBe(
    "carl · Requested changes",
  );
  const head = document.querySelector<HTMLElement>(".deck-list-head")!;
  expect(await tooltipOf(head, "Merge status")).toBe("Merge status");
});

it("falls back to the author's initials when the avatar doesn't load", async () => {
  await renderDeck();
  const row = rowOf("Rotate refresh tokens");
  const avatar = row.querySelector<HTMLImageElement>(
    `img[src="${MAYA_AVATAR}"]`,
  )!;

  fireEvent.error(avatar);

  await waitFor(() => expect(avatar.hidden).toBe(true));
  expect(within(row).getByText("MC")).toBeTruthy();
});

it("shows a team asked to review as a group", async () => {
  await renderDeck();
  const row = rowOf("Split the invoice export");

  const team = row.querySelector<HTMLElement>("[data-reviewer]")!;
  expect(team.dataset.reviewer).toBe("team");
  expect(team.querySelector("img")).toBeNull();
  expect(await tooltipOf(row, "acme/web team · Waiting")).toBe(
    "acme/web team · Waiting",
  );
  expect(descriptionOf(row)).toContain("Reviewers: acme/web team waiting.");
});

it("shows no reviewers from a plugin too old to send votes, and still the review", async () => {
  await renderDeck();
  const row = rowOf("Calendar suggestions panel");

  expect(row.querySelectorAll("[data-reviewer]")).toHaveLength(0);
  const description = descriptionOf(row);
  expect(description).not.toContain("Reviewers");
  expect(description).toContain("Approved. Checks passed. Can merge.");
  // The user's own pull request, not on their plate, says no why.
  expect(description).toBe(
    "acme/api #3310. By alex. Approved. Checks passed. Can merge. Updated 2h ago",
  );
});

it("mounts a row's … menu only while the row is hovered or focused", async () => {
  await renderDeck();
  const row = rowOf("Rotate refresh tokens");
  const other = rowOf("Split the invoice export");
  const menuButton = () =>
    within(row).getByRole("button", {
      name: "Actions for Rotate refresh tokens",
    });
  const live = (scope: HTMLElement) =>
    scope.querySelector('[data-slot="tooltip-trigger"]') !== null;

  // At rest every row keeps its button and label, but mounts no menu or
  // tooltip: a list of 200 rows can't afford one each.
  expect(menuButton().getAttribute("tabindex")).toBe("-1");
  expect(live(row)).toBe(false);
  expect(live(other)).toBe(false);

  fireEvent.pointerEnter(row);
  await waitFor(() => expect(live(row)).toBe(true));
  expect(live(other)).toBe(false);
  fireEvent.click(menuButton());
  expect(await screen.findByRole("menuitem", { name: /Settle/ })).toBeTruthy();
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: "Escape",
  });
  fireEvent.pointerLeave(row);
});

it("opens a focused row's … menu with the . key", async () => {
  await renderDeck();
  const row = rowOf("Split the invoice export");

  row.focus();
  await waitFor(() =>
    expect(row.querySelector('[data-slot="tooltip-trigger"]')).not.toBeNull(),
  );
  fireEvent.keyDown(row, { key: "." });

  expect(await screen.findByRole("menuitem", { name: /Settle/ })).toBeTruthy();
});

it("shows the Merge column's states, merging too, each with its tooltip", async () => {
  await renderDeck();
  const merging = rowOf("Retry failed webhooks");

  // The user's own merging pull request waits on nothing they can do.
  expect(
    within(screen.getByRole("region", { name: "Settled" })).getByRole("link", {
      name: "Open Retry failed webhooks",
    }),
  ).toBe(merging);
  expect(await tooltipOf(merging, "Merging")).toBe("Merging");
  expect(descriptionOf(merging)).toContain("Approved. Checks passed. Merging.");
  expect(
    await tooltipOf(rowOf("Calendar suggestions panel"), "Can merge"),
  ).toBe("Can merge");
  expect(await tooltipOf(rowOf("Rotate refresh tokens"), "Has conflicts")).toBe(
    "Has conflicts",
  );
});
