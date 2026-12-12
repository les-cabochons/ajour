import { expect, type Page } from "@playwright/test";
import { createBdd } from "playwright-bdd";
import { commentsOverview } from "../../fixtures/backlog-comments";

const { Given, When, Then } = createBdd();
const cors = { "access-control-allow-origin": "*" };

/** Group: Spec (#1075), and the With column (#1079). */

const skills = {
  id: "matt-pocock-skills",
  name: "Matt Pocock skills",
  spec: { treeTop: true },
  with: [
    { when: { labels: ["ready-for-human"] }, with: "you" },
    { when: { labels: ["ready-for-agent"] }, with: "agent" },
  ],
};
const wayfinder = {
  id: "wayfinder",
  name: "Wayfinder",
  spec: { labels: ["wayfinder:map"], showAs: "Map" },
  with: [],
};

Given(
  "I have a spec tree synced from a plugin that ships process profiles",
  async ({ page }) => {
    const overview = structuredClone(commentsOverview);
    overview.connectionGroups[0]!.plugin.capabilities.connector = {
      processProfiles: [skills, wayfinder],
    };
    overview.plugins = overview.connectionGroups.map((group) => group.plugin);
    await page.route("**/api/plugins", (route) =>
      route.fulfill({ json: overview, headers: cors }),
    );
    await page.addInitScript(() => {
      if (sessionStorage.getItem("agent-work-fixture")) return;
      localStorage.clear();
      sessionStorage.setItem("agent-work-fixture", "true");
      const now = Date.now();
      const issue = (
        sourceId: string,
        title: string,
        extra: Record<string, unknown> = {},
      ) => ({
        _id: `issue-${sourceId}`,
        title,
        status: "active",
        source: "example",
        sourceConnectionId: "fixture",
        sourceConnectionLabel: "Work",
        sourceId,
        sourceExternalId: sourceId,
        sourceProjectName: "acme/site",
        sourceWorkItemType: "Issue",
        sourceStatusKey: "open",
        sourceStatusLabel: "Open",
        workflowStateId: "todo",
        createdAt: now,
        ...extra,
      });
      localStorage.setItem(
        "ajour.local-state.v2",
        JSON.stringify({
          workflowStates: [
            { _id: "todo", name: "To do", color: "#64748b", createdAt: 1 },
          ],
          projects: [],
          workItems: [
            issue("1", "Invoice export to PDF"),
            issue("2", "Export one invoice", { parentSourceId: "1" }),
            issue("3", "Pick the paper size", {
              parentSourceId: "2",
              labels: [{ name: "ready-for-human" }],
            }),
            issue("10", "Agent work in Backlog", {
              labels: [{ name: "wayfinder:map" }],
            }),
            issue("11", "Which surfaces show specs", { parentSourceId: "10" }),
            issue("20", "Fix the login typo", {
              labels: [{ name: "ready-for-agent" }],
            }),
          ],
        }),
      );
    });
  },
);

Given(
  "the connection turns on the Wayfinder and Matt Pocock skills profiles",
  async ({ page }) => {
    await page.addInitScript(() => {
      if (sessionStorage.getItem("agent-work-profiles")) return;
      sessionStorage.setItem("agent-work-profiles", "true");
      const state = JSON.parse(localStorage.getItem("ajour.local-state.v2")!);
      state.processProfiles = {
        fixture: { profileIds: ["wayfinder", "matt-pocock-skills"] },
      };
      localStorage.setItem("ajour.local-state.v2", JSON.stringify(state));
    });
  },
);

Given(
  "the spec {string} also holds {string} with {string} below it",
  async ({ page }, spec: string, item: string, subitem: string) => {
    await page.addInitScript(
      ({ spec, item, subitem }) => {
        if (sessionStorage.getItem("agent-work-second-item")) return;
        sessionStorage.setItem("agent-work-second-item", "true");
        const state = JSON.parse(localStorage.getItem("ajour.local-state.v2")!);
        const parent = state.workItems.find(
          (workItem: { title: string }) => workItem.title === spec,
        );
        const issue = (sourceId: string, title: string, parentId: string) => ({
          ...parent,
          _id: `issue-${sourceId}`,
          title,
          sourceId,
          sourceExternalId: sourceId,
          parentSourceId: parentId,
          labels: undefined,
        });
        state.workItems.push(
          issue("4", item, parent.sourceId),
          issue("5", subitem, "4"),
        );
        localStorage.setItem("ajour.local-state.v2", JSON.stringify(state));
      },
      { spec, item, subitem },
    );
  },
);

When("I open the Backlog grouped by spec", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "ajour.backlog-view",
      JSON.stringify({ layout: "list", grouping: "spec" }),
    ),
  );
  await page.goto("/backlog");
});

const group = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });

Then(
  "the spec {string} heads {string} with {string} below it",
  async ({ page }, spec: string, item: string, subitem: string) => {
    const region = group(page, spec);
    await expect(region.getByRole("heading", { name: spec })).toBeVisible();
    await expect(region.locator(".backlog-item-title")).toHaveText([
      item,
      subitem,
    ]);
    // The subitem sits indented below its parent.
    const [parentBox, childBox] = await Promise.all(
      [item, subitem].map((title) =>
        region
          .getByRole("listitem")
          .filter({
            has: page.locator(".backlog-item-title", {
              hasText: new RegExp(`^${title}$`),
            }),
          })
          .locator(".backlog-item-leading")
          .boundingBox(),
      ),
    );
    expect(childBox!.x).toBeGreaterThan(parentBox!.x);
  },
);

Then(
  "the spec {string} shows the label {string}",
  async ({ page }, spec: string, label: string) => {
    await expect(group(page, spec).locator("[data-slot=chip]")).toHaveText(
      label,
    );
  },
);

Then(
  "{string} is the last group and holds {string}",
  async ({ page }, name: string, title: string) => {
    const groups = page.locator(".backlog-list-group");
    await expect(groups.last()).toHaveAttribute("aria-label", name);
    await expect(groups.last().getByText(title)).toBeVisible();
  },
);

const specRow = (page: Page, title: string) =>
  page.getByRole("listitem").filter({
    has: page.locator(".backlog-item-title", {
      hasText: new RegExp(`^${title}$`),
    }),
  });

/** Presses a row and moves the pointer, leaving the button down. */
async function dragRowTo(
  page: Page,
  title: string,
  to: { x: number; y: number },
) {
  const from = await specRow(page, title)
    .locator(".backlog-item-title")
    .boundingBox();
  await page.mouse.move(from!.x + 20, from!.y + 8);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
}

When(
  "I drag the spec row {string} below {string} without dropping",
  async ({ page }, title: string, targetTitle: string) => {
    const to = await specRow(page, targetTitle).boundingBox();
    await dragRowTo(page, title, { x: to!.x + 40, y: to!.y + to!.height - 3 });
  },
);

When(
  "I drag the spec row {string} into the spec {string} without dropping",
  async ({ page }, title: string, spec: string) => {
    const to = await specRow(
      page,
      // The other spec's first row.
      (await group(page, spec)
        .locator(".backlog-item-title")
        .first()
        .textContent())!,
    ).boundingBox();
    await dragRowTo(page, title, { x: to!.x + 40, y: to!.y + 3 });
  },
);

Then(
  "the spec {string} lists {string}",
  async ({ page }, spec: string, titles: string) => {
    await expect(group(page, spec).locator(".backlog-item-title")).toHaveText(
      titles.split(", "),
    );
  },
);

Then("no group takes the dragged row", async ({ page }) => {
  await expect(page.locator(".is-drop-target")).toHaveCount(0);
  await expect(
    page.locator(".backlog-drop-before, .backlog-drop-after"),
  ).toHaveCount(0);
  await page.mouse.up();
});

When("I fold the spec {string}", async ({ page }, spec: string) => {
  await group(page, spec)
    .getByRole("button", { name: `Collapse ${spec}` })
    .click();
});

Then("the spec {string} shows no rows", async ({ page }, spec: string) => {
  await expect(group(page, spec).getByRole("listitem")).toHaveCount(0);
  await expect(
    group(page, spec).getByRole("button", { name: `Expand ${spec}` }),
  ).toHaveAttribute("aria-expanded", "false");
});

Then("the Backlog asks to turn on a process", async ({ page }) => {
  await expect(
    page.getByText("Turn on a process for this connection"),
  ).toBeVisible();
  await expect(group(page, "No spec").getByRole("listitem")).toHaveCount(6);
});

Then(
  "the link {string} leads to the connection's Process section",
  async ({ page }, name: string) => {
    const link = page.getByRole("link", { name });
    await expect(link).toHaveAttribute("href", /plugins\/example/);
    await expect(link).toHaveAttribute("href", /connection=fixture/);
    await expect(link).toHaveAttribute("href", /section=process/);
  },
);

const row = (page: Page, title: string) =>
  page.getByRole("listitem").filter({
    has: page.locator(".backlog-item-title", {
      hasText: new RegExp(`^${title}$`),
    }),
  });

Then(
  "{string} is with {string}",
  async ({ page }, title: string, word: string) => {
    await expect(row(page, title).locator(".backlog-item-with")).toHaveText(
      new RegExp(`${word}$`),
    );
  },
);

Then("{string} has no With", async ({ page }, title: string) => {
  await expect(row(page, title).locator(".backlog-item-with")).toBeEmpty();
});

Then(
  "the row {string} shows {string}",
  async ({ page }, title: string, text: string) => {
    await expect(row(page, title).getByText(text)).toBeVisible();
  },
);

Then(
  "the header of the spec {string} shows {string}",
  async ({ page }, spec: string, text: string) => {
    await expect(
      group(page, spec).locator(".backlog-group-header").getByText(text),
    ).toBeVisible();
  },
);
