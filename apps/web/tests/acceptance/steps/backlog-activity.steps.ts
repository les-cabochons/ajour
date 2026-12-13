import { expect } from "@playwright/test";
import { createBdd } from "playwright-bdd";
import { commentsOverview } from "../../fixtures/backlog-comments";

/*
 * The backlog peek's Activity (#1086): the item's changes from its plugin,
 * with the one Ajour's MCP server wrote marked from Ajour's own record.
 */

const { Given, Then } = createBdd();

const apiUrl = "http://127.0.0.1:8787";
const cors = { "access-control-allow-origin": "*" };

const activityOverview = {
  ...commentsOverview,
  connectionGroups: commentsOverview.connectionGroups.map((group) => ({
    ...group,
    plugin: {
      ...group.plugin,
      capabilities: {
        ...group.plugin.capabilities,
        connector: { ...group.plugin.capabilities.connector, activity: {} },
      },
    },
  })),
};
activityOverview.plugins = activityOverview.connectionGroups.map(
  (group) => group.plugin,
);

Given(
  "its plugin reads activity, and an agent moved it through Ajour's MCP server",
  async ({ page }) => {
    // The page's clock, which the record's age and the match follow.
    const now = await page.evaluate(() => Date.now());
    await page.route(`${apiUrl}/api/plugins`, (route) =>
      route.fulfill({ json: activityOverview, headers: cors }),
    );
    await page.route(
      `${apiUrl}/api/plugins/example/connections/fixture/activity`,
      (route) =>
        route.fulfill({
          headers: cors,
          json: {
            viewer: { id: "me", displayName: "Alex" },
            changes: [
              {
                id: "3",
                kind: "state",
                at: new Date(now - 30_000).toISOString(),
                actor: { id: "me", displayName: "Alex" },
                from: "Active",
                to: "Resolved",
              },
              {
                id: "2",
                kind: "assignee",
                at: new Date(now - 86_400_000).toISOString(),
                actor: { id: "ana", displayName: "Ana Silva" },
                to: "Alex",
              },
            ],
          },
        }),
    );
    await page.evaluate((at) => {
      localStorage.setItem(
        "ajour.mcp-writes",
        JSON.stringify([
          {
            itemId: "parent",
            pluginId: "example",
            connectionId: "fixture",
            sourceId: "source-parent",
            changes: ["state"],
            // Activity matches a change by the values the write set.
            values: { state: { from: "Active", to: "Resolved" } },
            client: "Claude Code",
            at,
          },
        ]),
      );
    }, now - 40_000);
    // The page reads the synced item and the record as it loads.
    await page.reload();
  },
);

Then(
  "the peek's Activity shows the move {string} and Ana's assignment by Ana",
  async ({ page }, mark: string) => {
    const rows = page
      .getByRole("list", { name: "Activity" })
      .getByRole("listitem");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("Moved from Active to Resolved");
    await expect(rows.nth(0)).toContainText(`Claude Code ${mark}`);
    await expect(rows.nth(1)).toContainText("Assigned to Alex");
    await expect(rows.nth(1)).toContainText("Ana Silva");
    await expect(rows.nth(1)).not.toContainText(mark);
  },
);

Given(
  "its plugin's activity shows my assignment to {string} when it happens",
  async ({ page }, to: string) => {
    // The change is read when the peek opens, after the write it records.
    await page.route(
      `${apiUrl}/api/plugins/example/connections/fixture/activity`,
      (route) =>
        route.fulfill({
          headers: cors,
          json: {
            viewer: { id: "me", displayName: "Alex" },
            changes: [
              {
                id: "1",
                kind: "assignee",
                at: new Date().toISOString(),
                actor: { id: "me", displayName: "Alex" },
                to,
              },
            ],
          },
        }),
    );
  },
);

Then(
  "the peek's Activity shows the assignment to {string} by {string}",
  async ({ page }, to: string, by: string) => {
    const rows = page
      .getByRole("list", { name: "Activity" })
      .getByRole("listitem");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(`Assigned to ${to}`);
    await expect(rows.first()).toContainText(by);
  },
);
