import { expect, type Page } from "@playwright/test";
import { createBdd } from "playwright-bdd";
import { commentsOverview } from "../../fixtures/backlog-comments";
import { syncWithParentDescription } from "../../fixtures/backlog-descriptions";

const { Given, When, Then } = createBdd();
const cors = { "access-control-allow-origin": "*" };

/** The Example plugin with one connection, so items name their tool. */
async function routeOverview(page: Page) {
  const overview = structuredClone(commentsOverview);
  overview.connectionGroups[0]!.plugin.capabilities.connector = {};
  overview.connectionGroups[0]!.connections[0]!.backlogLastSyncAt =
    Date.now() - 120_000;
  await page.route("**/api/plugins", (route) =>
    route.fulfill({ json: overview, headers: cors }),
  );
}

/** Marks the fixture's Backlog parent as synced from the Example plugin. */
async function syncParent(page: Page, extra: Record<string, unknown>) {
  await page.evaluate((extra) => {
    const state = JSON.parse(localStorage.getItem("ajour.local-state.v2")!);
    const parent = state.workItems.find(
      (item: { _id: string }) => item._id === "parent",
    );
    Object.assign(parent, {
      source: "example",
      sourceId: "source-parent",
      sourceConnectionId: "fixture",
      sourceUrl: "https://example.test/items/42",
      ...extra,
    });
    localStorage.setItem("ajour.local-state.v2", JSON.stringify(state));
  }, extra);
}

/** The source pages a test opens, served blank instead of over the network. */
async function serveSourcePages(page: Page) {
  await page.context().route("https://example.test/**", (route) =>
    route.fulfill({
      body: "<title>Source</title>",
      contentType: "text/html",
    }),
  );
}

Given(
  "the Backlog parent is synced under a parent outside the backlog",
  async ({ page }) => {
    await routeOverview(page);
    await syncParent(page, { parentSourceId: "source-story" });
    // The fake plugin's answer: the parent candidate, under someone else's
    // story, which comes as a context item.
    await page.route(
      "**/api/plugins/example/connections/fixture/sync",
      async (route) => {
        const result = syncWithParentDescription({ text: "From the source" });
        result.items[0]!.parentSourceId = "source-story";
        result.connection.backlogLastSyncAt = Date.now();
        result.sourceItems = [
          {
            source: "example",
            connectionId: "fixture",
            sourceId: "source-parent",
            externalId: "42",
            sourceUrl: "https://example.test/items/42",
            title: "Backlog parent",
            workItemType: "Task",
            parentSourceId: "source-story",
          },
          {
            source: "example",
            connectionId: "fixture",
            sourceId: "source-story",
            externalId: "7",
            sourceUrl: "https://example.test/items/7",
            title: "Undo a cell edit",
            workItemType: "Story",
            state: "Active",
            stateDone: false,
            assignedTo: "Maya Chen",
          },
        ];
        await route.fulfill({ json: result, headers: cors });
      },
    );
    await page.reload();
  },
);

Given(
  "the Backlog parent was archived as missing from sync",
  async ({ page }) => {
    await routeOverview(page);
    await syncParent(page, {
      status: "archived",
      archivedAt: Date.now(),
      archivedByMissingSync: true,
    });
    await page.reload();
  },
);

When("I open the Backlog subitem page", async ({ page }) => {
  await page.goto("/backlog/child");
  await expect(
    page.getByRole("heading", { name: "Backlog subitem", level: 1 }),
  ).toBeVisible();
});

function parentLink(page: Page, name: string) {
  return page
    .locator(".backlog-item-page-meta")
    .getByRole("link", { name, exact: true });
}

Then(
  "the item page shows its parent {string} as a source item of {string}",
  async ({ page }, title: string, owner: string) => {
    const link = parentLink(page, `${title}, opens in Example`);
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link.locator(".source-item-dot")).toBeVisible();
    await expect(link.locator(".source-item-icon")).toBeVisible();
    await expect(link.locator(".source-item-initials")).toHaveText(
      owner
        .split(" ")
        .map((part) => part[0])
        .join(""),
    );
    const look = await link.evaluate((element) => {
      const dot = element.querySelector(".source-item-dot")!;
      const probe = document.createElement("span");
      probe.style.color = "var(--text-tertiary)";
      element.append(probe);
      const tertiary = getComputedStyle(probe).color;
      probe.remove();
      return {
        color: getComputedStyle(element).color,
        tertiary,
        dotBorder: getComputedStyle(dot).borderStyle,
      };
    });
    expect(look.color).toBe(look.tertiary);
    expect(look.dotBorder).toBe("dashed");
  },
);

Then("hovering the parent says {string}", async ({ page }, tooltip: string) => {
  const link = page.locator(".backlog-item-page-meta .source-item-reference");
  const muted = await link.evaluate(
    (element) => getComputedStyle(element).color,
  );
  await link.hover();
  await expect(
    page.locator('[data-slot="tooltip-content"][data-open]'),
  ).toHaveText(tooltip);
  await expect
    .poll(() => link.evaluate((element) => getComputedStyle(element).color))
    .not.toBe(muted);
});

Then(
  "clicking the parent opens {string} in a new window",
  async ({ page }, url: string) => {
    await serveSourcePages(page);
    const popup = page.waitForEvent("popup");
    await page
      .locator(".backlog-item-page-meta .source-item-reference")
      .click();
    await expect.poll(async () => (await popup).url()).toBe(url);
  },
);

Then("its parent {string} opens in Ajour", async ({ page }, title: string) => {
  const link = parentLink(page, title);
  await expect(link).toBeVisible();
  await expect(
    page.locator(".backlog-item-page-meta .source-item-reference"),
  ).toHaveCount(0);
  await link.click();
  await expect(page).toHaveURL(/\/backlog\/parent/);
});

Then(
  "its parent {string} opens {string} in a new window",
  async ({ page }, title: string, url: string) => {
    await serveSourcePages(page);
    const link = parentLink(page, `${title}, opens in Example`);
    await expect(link).toBeVisible();
    const popup = page.waitForEvent("popup");
    await link.click();
    await expect.poll(async () => (await popup).url()).toBe(url);
  },
);

/** A candidate of the Example plugin's connection, as Sync review lists it. */
function stagedCandidate(sourceId: string, extra: Record<string, unknown>) {
  return {
    id: `staged-${sourceId}`,
    source: "example",
    connectionId: "fixture",
    connectionLabel: "Example",
    tenantLabel: "Example",
    sourceId,
    externalId: sourceId,
    sourceUrl: `https://example.test/items/${sourceId}`,
    workItemType: "Task",
    selected: true,
    pushedAt: Date.now(),
    ...extra,
  };
}

Given(
  "two items wait in Sync review, one under a parent outside the backlog and one under the Backlog parent",
  async ({ page }) => {
    await routeOverview(page);
    await syncParent(page, {});
    await page.evaluate(() => {
      localStorage.setItem(
        "ajour.source-items",
        JSON.stringify([
          {
            source: "example",
            connectionId: "fixture",
            sourceId: "source-story",
            externalId: "7",
            sourceUrl: "https://example.test/items/7",
            title: "Undo a cell edit",
            workItemType: "Story",
            assignedTo: "Maya Chen",
          },
        ]),
      );
    });
    const items = [
      stagedCandidate("source-task", {
        title: "Fix the paste",
        parentSourceId: "source-story",
      }),
      stagedCandidate("source-sub", {
        title: "Write the test",
        workItemType: "Bug",
        parentSourceId: "source-parent",
      }),
    ];
    await page.route("**/api/backlog/imports", (route) =>
      route.fulfill({
        json: { items, totalCount: 2, selectedCount: 2 },
        headers: cors,
      }),
    );
  },
);

function stagedRow(page: Page, title: string) {
  return page.locator(".import-review-item").filter({ hasText: title });
}

Then(
  "Sync review lists {string} and {string} side by side, without a context parent",
  async ({ page }, first: string, second: string) => {
    await expect(stagedRow(page, first)).toBeVisible();
    await expect(stagedRow(page, second)).toBeVisible();
    // One flat list: no row sits under another, and no parent is staged.
    await expect(page.locator(".import-review-list > *")).toHaveCount(2);
    await expect(page.getByText("Context parent")).toHaveCount(0);
  },
);

Then(
  "the staged item {string} shows the type {string} and its parent {string} as a source item",
  async ({ page }, title: string, type: string, parent: string) => {
    const row = stagedRow(page, title);
    await expect(row.locator('[data-slot="chip"]')).toHaveText(type);
    const link = row.getByRole("link", {
      name: `${parent}, opens in Example`,
      exact: true,
    });
    await expect(link).toHaveAttribute("href", "https://example.test/items/7");
    await expect(link.locator(".source-item-dot")).toBeVisible();
    await expect(link.locator(".source-item-initials")).toHaveText("MC");
  },
);

Then(
  "the staged item {string} shows its parent {string} opening in Ajour",
  async ({ page }, title: string, parent: string) => {
    await expect(
      stagedRow(page, title).getByRole("link", { name: parent, exact: true }),
    ).toHaveAttribute("href", "/backlog/parent");
  },
);

Then(
  "hovering the staged parent says {string}",
  async ({ page }, tooltip: string) => {
    await page.locator(".import-review-item .source-item-reference").hover();
    await expect(page.getByRole("tooltip")).toHaveText(tooltip);
  },
);
