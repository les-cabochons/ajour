import { expect, type Page } from "@playwright/test";
import { createBdd } from "playwright-bdd";

const { Given, When, Then } = createBdd();

/** The settle writes each page's fixture received, in order. */
const writes = new WeakMap<Page, Array<Record<string, unknown>>>();

const profile = {
  id: "skills",
  name: "Skills",
  spec: { treeTop: true },
  with: [
    { when: { labels: ["ready-for-human"] }, with: "you" },
    { when: { labels: ["ready-for-agent"] }, with: "agent" },
  ],
  withChanges: {
    you: { addLabels: ["ready-for-human"], removeLabels: ["ready-for-agent"] },
    nobody: { removeLabels: ["ready-for-human", "ready-for-agent"] },
    agent: {
      addLabels: ["ready-for-agent"],
      removeLabels: ["ready-for-human"],
    },
  },
};

async function handBackFixture(page: Page, writesLabels: boolean) {
  const plugin = {
    id: "example",
    version: "1.0.0",
    apiVersion: 4,
    displayName: "Fixture source",
    iconSvg:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>',
    entrypoint: "dist/plugin.js",
    capabilities: {
      connector: {
        settle: true,
        labels: writesLabels ? { write: true } : {},
        processProfiles: [profile],
      },
    },
    connectionFields: [
      { id: "url", label: "URL", type: "url", required: true, secret: false },
    ],
  };
  const connection = {
    id: "fixture",
    pluginId: "example",
    label: "Fixture connection",
    tenantLabel: "Fixture tenant",
    autoSync: false,
    autoSyncIntervalMinutes: 15,
    connectedAt: 1,
    pendingImportCount: 0,
    selectedImportCount: 0,
    configSummary: {},
    editableValues: {},
  };
  const headers = { "access-control-allow-origin": "*" };
  const sent: Array<Record<string, unknown>> = [];
  writes.set(page, sent);
  await page.route("**/api/plugins", (route) =>
    route.fulfill({
      headers,
      json: {
        pluginsEnabled: true,
        plugins: [plugin],
        connectionGroups: [
          { plugin, enabled: true, connections: [connection] },
        ],
        totalPendingImportCount: 0,
        totalSelectedImportCount: 0,
      },
    }),
  );
  await page.route("**/connections/fixture/settle-states", (route) =>
    route.fulfill({
      headers,
      json: { states: [{ name: "Open", category: "Open", done: false }] },
    }),
  );
  await page.route("**/connections/fixture/settle", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ headers, json: { state: "Open" } });
  });
  await page.addInitScript(() => {
    if (sessionStorage.getItem("settle-hand-back-fixture")) return;
    localStorage.clear();
    sessionStorage.setItem("settle-hand-back-fixture", "true");
    const synced = {
      source: "example",
      sourceConnectionId: "fixture",
      sourceStatusKey: "open",
      sourceStatusLabel: "Open",
      status: "active",
      createdAt: 1,
    };
    localStorage.setItem(
      "ajour.local-state.v2",
      JSON.stringify({
        workItems: [
          { ...synced, _id: "spec", title: "Sign-in spec", sourceId: "1" },
          {
            ...synced,
            _id: "hand-back-item",
            title: "Fix login redirect",
            sourceId: "2",
            parentSourceId: "1",
            labels: [{ name: "ready-for-human" }, { name: "bug" }],
          },
        ],
        processProfiles: { fixture: { profileIds: ["skills"] } },
      }),
    );
  });
  await page.goto("/backlog/hand-back-item");
  await page.evaluate(async () => {
    const { getPluginsOverview } = await import(
      /* @vite-ignore */ "/src/lib/app-api.ts"
    );
    await getPluginsOverview();
  });
}

const settleDialog = (page: Page) =>
  page.getByRole("dialog", { name: "Settle", exact: true });

Given(
  "I have a backlog item with me under a process profile, whose plugin writes labels",
  async ({ page }) => handBackFixture(page, true),
);

Given(
  "I have a backlog item with me under a process profile, whose plugin doesn't write labels",
  async ({ page }) => handBackFixture(page, false),
);

When("I open Settle on the hand-back fixture", async ({ page }) => {
  await page
    .getByRole("group", { name: /^Lifecycle:/ })
    .getByRole("button", { name: "Settle", exact: true })
    .click();
  await expect(settleDialog(page)).toBeVisible();
  await expect(
    settleDialog(page).getByLabel("State", { exact: true }),
  ).toBeEnabled();
});

Then(
  "the Settle dialog offers {string}, on",
  async ({ page }, name: string) => {
    await expect(
      settleDialog(page).getByRole("checkbox", { name, exact: true }),
    ).toBeChecked();
  },
);

Then("the Settle dialog says {string}", async ({ page }, text: string) => {
  await expect(
    settleDialog(page).getByText(text, { exact: true }),
  ).toBeVisible();
});

Then("no hand-back write occurs while Undo is available", async ({ page }) => {
  await expect(
    page.getByRole("button", { name: "Undo", exact: true }),
  ).toBeVisible();
  expect(writes.get(page)).toEqual([]);
});

Then(
  "the source was asked to add {string} and remove {string}",
  async ({ page }, added: string, removed: string) => {
    await expect
      .poll(() => writes.get(page), { timeout: 15_000 })
      .toEqual([
        { sourceId: "2", addLabels: [added], removeLabels: [removed] },
      ]);
  },
);

Then("the hand-back fixture item is settled", async ({ page }) => {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(
            localStorage.getItem("ajour.local-state.v2")!,
          ).workItems.find(
            (item: { _id: string }) => item._id === "hand-back-item",
          )?.status,
      ),
    )
    .toBe("settled");
});
