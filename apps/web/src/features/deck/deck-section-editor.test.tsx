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
import { TooltipProvider } from "@/components/ui/tooltip";
import { DEFAULT_DECK_SECTIONS } from "@/domain/deck/deck-sections";
import { undoLatestKept } from "@/features/feedback/undo-toast";
import { cachePluginsOverview } from "@/lib/app-api";
import {
  DECK_VIEW_STORAGE_KEY,
  resetDeckViewForTests,
  updateDeckView,
} from "@/lib/deck-view";
import { localStore } from "@/lib/local-store";
import { ShortcutProvider } from "@/lib/shortcut-handlers";
import { installDomShims, renderRoutes } from "@/test-support/dom";
import {
  codeHostOverview,
  pullRequestFacts,
} from "../../../tests/fixtures/pull-requests";
import { DeckPage } from "./deck-page";

/*
 * Deck's section editor (#1033): the gear opens a sheet that edits the
 * section's name, filters and badge, and the list follows at once. Two
 * review requests and the user's own pull request, waiting for reviewers.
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
  }),
  facts(1207, { title: "Split the invoice export", repository: "acme/web" }),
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
  localStore.removeConnectionPullRequests("github", "work");
  localStore.setDeckSections(undefined);
  window.localStorage.removeItem(DECK_VIEW_STORAGE_KEY);
  resetDeckViewForTests();
});

const renderDeck = () =>
  renderRoutes({
    shell: Shell,
    path: "/deck",
    routes: { "/deck": () => <DeckPage /> },
  });

/**
 * Deck's sections, top to bottom. The editor is a modal sheet, so the
 * list behind it is hidden from assistive technology while it is open.
 */
const shelves = () =>
  screen
    .getAllByRole("region", { hidden: true })
    .filter((region) => region.classList.contains("backlog-shelf"));

/** Each section's name and count, top to bottom. */
const counts = () =>
  Object.fromEntries(
    shelves().map((section) => [
      section.getAttribute("aria-label"),
      Number(section.querySelector(".backlog-group-count")!.textContent),
    ]),
  );

async function choose(combobox: HTMLElement, name: string) {
  fireEvent.click(combobox);
  const option = await screen.findByRole("option", { name });
  fireEvent.keyDown(option, { key: "Enter" });
  fireEvent.click(option);
  await act(async () => {});
}

const openEditor = (section: string) => {
  fireEvent.click(screen.getByRole("button", { name: `Edit ${section}` }));
  return screen.getByRole("dialog", { name: `Edit ${section}` });
};

it("edits a section's condition from its gear, the counts follow, and Undo puts the pull request back", async () => {
  await renderDeck();
  expect(counts()).toMatchObject({
    "Waiting for reviewers": 1,
    Settled: 0,
  });

  const editor = openEditor("Waiting for reviewers");
  const author = within(editor).getByRole("group", {
    name: "Author is: you",
  });
  await choose(
    within(author).getByRole("combobox", { name: "Author: is or is not" }),
    "is not",
  );

  expect(
    within(editor).getByRole("group", { name: "Author is not: you" }),
  ).toBeTruthy();
  expect(counts()).toMatchObject({
    "Waiting for reviewers": 0,
    Settled: 1,
  });

  act(() => void undoLatestKept());
  expect(counts()).toMatchObject({
    "Waiting for reviewers": 1,
    Settled: 0,
  });
});

it("adds a condition and a filter group, joined by And and Or", async () => {
  await renderDeck();
  const editor = openEditor("Waiting for reviewers");

  fireEvent.click(
    within(editor).getAllByRole("button", { name: "Add condition" })[0]!,
  );
  const added = within(editor).getByRole("group", {
    name: "Author is: anything",
  });
  await choose(
    within(added).getByRole("combobox", { name: "Condition field" }),
    "Repository",
  );
  const repository = within(editor).getByRole("group", {
    name: "Repository is: anything",
  });
  fireEvent.click(
    within(repository).getByRole("button", { name: "Repository values" }),
  );
  fireEvent.click(await screen.findByRole("option", { name: /acme\/web/ }));
  await act(async () => {});
  // The user's own pull request is in acme/api, so it leaves the section.
  expect(counts()).toMatchObject({ "Waiting for reviewers": 0 });

  fireEvent.click(
    within(editor).getByRole("button", { name: "Add filter group" }),
  );
  expect(within(editor).getByText("Or")).toBeTruthy();
  expect(
    within(editor).getAllByRole("group", { name: /^Filter group/ }),
  ).toHaveLength(2);
  // A new group's condition has no value yet, so it matches everything.
  expect(counts()).toMatchObject({ "Waiting for reviewers": 1 });

  fireEvent.click(
    within(editor).getByRole("button", {
      name: "Remove condition: Author is: anything",
    }),
  );
  expect(
    within(editor).getAllByRole("group", { name: /^Filter group/ }),
  ).toHaveLength(1);
});

it("renames a section and makes it add to Deck's badge", async () => {
  await renderDeck();
  const editor = openEditor("Drafts");

  const name = within(editor).getByRole("textbox", { name: "Section name" });
  fireEvent.change(name, { target: { value: "Not ready" } });
  fireEvent.blur(name);
  expect(
    screen.getByRole("region", { name: "Not ready", hidden: true }),
  ).toBeTruthy();
  expect(screen.getByRole("dialog", { name: "Edit Not ready" })).toBeTruthy();

  const badge = within(editor).getByRole("checkbox", {
    name: "Pull requests in this section add to Deck's badge",
  });
  expect(badge.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(badge);
  expect(
    localStore.snapshot().deckSections?.find((s) => s.id === "drafts"),
  ).toMatchObject({ name: "Not ready", badge: true });
});

it("puts the section's name back in its field on Undo", async () => {
  await renderDeck();
  const editor = openEditor("Drafts");
  const name = within(editor).getByRole("textbox", { name: "Section name" });
  fireEvent.change(name, { target: { value: "Not ready" } });
  fireEvent.blur(name);

  act(() => void undoLatestKept());
  expect(screen.getByRole("dialog", { name: "Edit Drafts" })).toBeTruthy();
  expect((name as HTMLInputElement).value).toBe("Drafts");
});

it("shows a newer Ajour's condition as one it can't read, which can only go", async () => {
  localStore.setDeckSections(
    DEFAULT_DECK_SECTIONS.map((section) =>
      section.id === "drafts"
        ? {
            ...section,
            groups: [
              [
                ...section.groups[0]!,
                { field: "owner", negate: true, values: ["you"] },
              ],
            ],
          }
        : section,
    ),
  );
  await renderDeck();
  const editor = openEditor("Drafts");
  const newer = within(editor).getByRole("group", {
    name: "A filter this version of Ajour can't read",
  });
  expect(within(newer).queryByRole("combobox")).toBeNull();

  fireEvent.click(
    within(newer).getByRole("button", {
      name: "Remove condition: A filter this version of Ajour can't read",
    }),
  );
  expect(
    localStore.snapshot().deckSections?.find((s) => s.id === "drafts")?.groups,
  ).toEqual(DEFAULT_DECK_SECTIONS.find((s) => s.id === "drafts")!.groups);
});

it("moves and deletes sections from their menu, adds one after the last, and resets them", async () => {
  updateDeckView({ folded: ["drafts"] });
  await renderDeck();
  const names = () => shelves().map((s) => s.getAttribute("aria-label"));

  fireEvent.click(
    screen.getByRole("button", { name: "More actions for Approved" }),
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Move up" }));
  await act(async () => {});
  expect(names().slice(0, 3)).toEqual([
    "Needs your review",
    "Approved",
    "Returned to you",
  ]);

  fireEvent.click(
    screen.getByRole("button", { name: "More actions for Drafts" }),
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
  await act(async () => {});
  expect(names()).not.toContain("Drafts");
  // The deleted section's fold goes with it.
  expect(
    JSON.parse(window.localStorage.getItem(DECK_VIEW_STORAGE_KEY)!),
  ).toMatchObject({ folded: [] });

  fireEvent.click(screen.getByRole("button", { name: "Add section" }));
  await act(async () => {});
  expect(names().at(-1)).toBe("New section");
  // The new section opens in the editor.
  expect(screen.getByRole("dialog", { name: "Edit New section" })).toBeTruthy();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await act(async () => {});

  fireEvent.click(screen.getByRole("button", { name: "More Deck actions" }));
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Reset sections" }),
  );
  await act(async () => {});
  expect(names()).toEqual([
    "Needs your review",
    "Returned to you",
    "Approved",
    "Waiting for reviewers",
    "Drafts",
    "Snoozed",
    "Settled",
    "Recently closed",
  ]);
  expect(localStore.snapshot().deckSections).toBeUndefined();
});

it("deletes the section from its editor", async () => {
  await renderDeck();
  const editor = openEditor("Snoozed");
  fireEvent.click(
    within(editor).getByRole("button", { name: "Delete section" }),
  );
  await act(async () => {});
  expect(
    screen.queryByRole("region", { name: "Snoozed", hidden: true }),
  ).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

/** The titles of a section's rows, top to bottom. */
const titles = (section: string) =>
  within(screen.getByRole("region", { name: section, hidden: true }))
    .getAllByRole("listitem", { hidden: true })
    .map((row) =>
      PULL_REQUESTS.map((pr) => pr.title).find((title) =>
        row.textContent?.includes(title),
      ),
    );

const sortOf = (id: string) =>
  localStore.snapshot().deckSections?.find((section) => section.id === id)
    ?.sort;

it("sorts one section from its header's sort menu, leaves the others, and Undo puts it back", async () => {
  await renderDeck();
  expect(titles("Needs your review")).toEqual([
    "Rotate refresh tokens",
    "Split the invoice export",
  ]);

  fireEvent.click(
    screen.getByRole("button", {
      name: "Sort Needs your review: Waited, longest first",
    }),
  );
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Title" }));
  await act(async () => {});
  // The menu stays open to pick the direction too.
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Z to A" }));
  await act(async () => {});

  expect(titles("Needs your review")).toEqual([
    "Split the invoice export",
    "Rotate refresh tokens",
  ]);
  expect(sortOf("review")).toEqual({ field: "title", direction: "desc" });
  expect(sortOf("returned")).toEqual({ field: "waited", direction: "desc" });
  expect(
    screen.getByRole("button", {
      name: "Sort Needs your review: Title, Z to A",
    }),
  ).toBeTruthy();

  act(() => void undoLatestKept());
  expect(sortOf("review")).toEqual({ field: "title", direction: "asc" });
  act(() => void undoLatestKept());
  expect(localStore.snapshot().deckSections).toBeUndefined();
});

it("sorts a section from the editor's Sort field", async () => {
  await renderDeck();
  const editor = openEditor("Needs your review");

  await choose(
    within(editor).getByRole("combobox", { name: "Sort by" }),
    "Title",
  );
  await choose(
    within(editor).getByRole("combobox", { name: "Order" }),
    "Z to A",
  );

  expect(sortOf("review")).toEqual({ field: "title", direction: "desc" });
  expect(titles("Needs your review")).toEqual([
    "Split the invoice export",
    "Rotate refresh tokens",
  ]);
});
