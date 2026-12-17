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
  "the connection turns on the Azure DevOps {string} profile, with {string} a Feature and {string} tagged {string}",
  async ({ page }, name: string, spec: string, item: string, label: string) => {
    expect(name).toBe("Feature → PBI → Task");
    await page.addInitScript(
      ({ spec, item, label }) => {
        if (sessionStorage.getItem("agent-work-feature-pbi-task")) return;
        sessionStorage.setItem("agent-work-feature-pbi-task", "true");
        const state = JSON.parse(localStorage.getItem("ajour.local-state.v2")!);
        state.processProfiles = {
          fixture: { profileIds: ["feature-pbi-task"] },
        };
        for (const workItem of state.workItems) {
          if (workItem.title === spec) workItem.sourceWorkItemType = "Feature";
          if (workItem.title === item) {
            workItem.sourceWorkItemType = "Product Backlog Item";
            workItem.labels = [{ name: label }];
          }
        }
        localStorage.setItem("ajour.local-state.v2", JSON.stringify(state));
      },
      { spec, item, label },
    );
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

Given(
  "the tracker knows me as {string} and assigns every item to {string} but {string}",
  async ({ page }, me: string, other: string, mine: string) => {
    const overview = structuredClone(commentsOverview);
    const group = overview.connectionGroups[0]!;
    group.plugin.capabilities.connector = {
      processProfiles: [skills, wayfinder],
    };
    group.connections = group.connections.map((connection) => ({
      ...connection,
      backlogViewerAssignee: { id: "me", displayName: me },
    }));
    overview.plugins = overview.connectionGroups.map((group) => group.plugin);
    // Registered last, so it answers before the background's route.
    await page.route("**/api/plugins", (route) =>
      route.fulfill({ json: overview, headers: cors }),
    );
    await page.addInitScript(
      ({ me, other, mine }) => {
        if (sessionStorage.getItem("agent-work-assignees")) return;
        sessionStorage.setItem("agent-work-assignees", "true");
        const state = JSON.parse(localStorage.getItem("ajour.local-state.v2")!);
        for (const workItem of state.workItems) {
          workItem.assignee =
            workItem.title === mine
              ? { id: "me", displayName: me }
              : { id: "kai", displayName: other };
        }
        localStorage.setItem("ajour.local-state.v2", JSON.stringify(state));
      },
      { me, other, mine },
    );
  },
);

Given(
  "{string} left the sync and is archived",
  async ({ page }, title: string) => {
    await page.addInitScript((title) => {
      if (sessionStorage.getItem("agent-work-archived")) return;
      sessionStorage.setItem("agent-work-archived", "true");
      const state = JSON.parse(localStorage.getItem("ajour.local-state.v2")!);
      for (const workItem of state.workItems) {
        if (workItem.title !== title) continue;
        workItem.status = "archived";
        workItem.archivedAt = Date.now();
        workItem.archivedByMissingSync = true;
      }
      localStorage.setItem("ajour.local-state.v2", JSON.stringify(state));
    }, title);
  },
);

When("I open the Backlog's archive grouped by state", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "ajour.backlog-view",
      JSON.stringify({
        layout: "list",
        grouping: "state",
        filters: [{ field: "state", value: ":archived" }],
      }),
    ),
  );
  await page.goto("/backlog");
});

When("I open the Backlog grouped by state", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "ajour.backlog-view",
      JSON.stringify({ layout: "list", grouping: "state" }),
    ),
  );
  await page.goto("/backlog");
});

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

/** Spec progress (#1078). */

Given(
  "the profiles count Open as not started and Closed as done",
  async ({ page }) => {
    const stateBuckets = { Open: "notStarted", Closed: "done" };
    const overview = structuredClone(commentsOverview);
    overview.connectionGroups[0]!.plugin.capabilities.connector = {
      processProfiles: [
        { ...skills, stateBuckets },
        { ...wayfinder, stateBuckets },
      ],
      settle: true,
    } as never;
    overview.plugins = overview.connectionGroups.map((group) => group.plugin);
    // Registered last, so it answers before the background's route.
    await page.route("**/api/plugins", (route) =>
      route.fulfill({ json: overview, headers: cors }),
    );
    await page.route("**/connections/fixture/settle-states", (route) =>
      route.fulfill({
        json: {
          states: [
            { name: "Open", category: "Open", done: false },
            { name: "Closed", category: "Closed", done: true },
          ],
        },
        headers: cors,
      }),
    );
  },
);

Given(
  "the workflow maps Open to {string} and Closed to {string}",
  async ({ page }, open: string, closed: string) => {
    await page.addInitScript(
      ({ open, closed }) => {
        if (sessionStorage.getItem("agent-work-mapped")) return;
        sessionStorage.setItem("agent-work-mapped", "true");
        const state = JSON.parse(localStorage.getItem("ajour.local-state.v2")!);
        state.workflowStates = [
          { _id: "todo", name: open, color: "#64748b", createdAt: 1 },
          {
            _id: "done",
            name: closed,
            color: "#059669",
            done: true,
            createdAt: 1,
          },
        ];
        const mapping = (
          key: string,
          label: string,
          workflowStateId: string,
        ) => ({
          source: "example",
          connectionId: "fixture",
          sourceStatusKey: key,
          sourceStatusLabel: label,
          workflowStateId,
        });
        state.workflowStateMappings = [
          mapping("open", "Open", "todo"),
          mapping("closed", "Closed", "done"),
        ];
        localStorage.setItem("ajour.local-state.v2", JSON.stringify(state));
      },
      { open, closed },
    );
  },
);

Then(
  "the spec {string} is {word} in {string}",
  async ({ page }, spec: string, status: string, stateName: string) => {
    await expect
      .poll(() =>
        page.evaluate((title) => {
          const state = JSON.parse(
            localStorage.getItem("ajour.local-state.v2")!,
          );
          const item = state.workItems.find(
            (workItem: { title: string }) => workItem.title === title,
          );
          const workflowState = state.workflowStates.find(
            (candidate: { _id: string }) =>
              candidate._id === item.workflowStateId,
          );
          return `${item.status === "archived" ? "closed" : "open"} in ${workflowState?.name}`;
        }, spec),
      )
      .toBe(`${status} in ${stateName}`);
  },
);

Then(
  "the spec {string} waits to write {string} to the source",
  async ({ page }, spec: string, sourceState: string) => {
    await expect
      .poll(() =>
        page.evaluate((title) => {
          const state = JSON.parse(
            localStorage.getItem("ajour.local-state.v2")!,
          );
          const item = state.workItems.find(
            (workItem: { title: string }) => workItem.title === title,
          );
          return {
            sourceStatusLabel: item.sourceStatusLabel,
            pendingState: item.pendingSourceWrite?.state,
          };
        }, spec),
      )
      .toEqual({ sourceStatusLabel: sourceState, pendingState: sourceState });
  },
);

Then("the list has no group {string}", async ({ page }, name: string) => {
  await expect(group(page, name)).toHaveCount(0);
});

Given("{string} is Closed in the source", async ({ page }, title: string) => {
  await page.addInitScript((closed) => {
    if (sessionStorage.getItem("agent-work-closed")) return;
    sessionStorage.setItem("agent-work-closed", "true");
    const state = JSON.parse(localStorage.getItem("ajour.local-state.v2")!);
    for (const item of state.workItems) {
      if (item.title === closed) {
        item.sourceStatusKey = "closed";
        item.sourceStatusLabel = "Closed";
        // Closed maps to the done state, so a sync closes it in Ajour too.
        if (
          state.workflowStates.some((s: { _id: string }) => s._id === "done")
        ) {
          item.workflowStateId = "done";
          item.importedWorkflowStateId = "done";
          item.status = "archived";
        }
      }
    }
    localStorage.setItem("ajour.local-state.v2", JSON.stringify(state));
  }, title);
});

Then(
  "the spec {string} reads {string} and {string}",
  async ({ page }, spec: string, sourceState: string, progress: string) => {
    const region = group(page, spec);
    await expect(region.locator(".backlog-spec-state")).toHaveText(sourceState);
    await expect(region.locator(".backlog-spec-progress")).toHaveText(progress);
  },
);

When(
  "I move the spec {string} to {string} from its hint",
  async ({ page }, spec: string, sourceState: string) => {
    await group(page, spec)
      .getByRole("button", { name: `Move to ${sourceState}` })
      .click();
    await expect(
      page.getByText(`Moved to ${sourceState} in Example`),
    ).toBeVisible();
  },
);

/** The With column (#1079). */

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

When("I peek at {string}", async ({ page }, title: string) => {
  await row(page, title).locator(".backlog-item-title").first().click();
  const peek = page.getByRole("complementary", { name: "Backlog item peek" });
  // A click selects the row; Space opens its peek when another shows.
  if (!(await peek.getByText(title, { exact: true }).count())) {
    await row(page, title).first().press("Space");
  }
  await expect(peek.getByText(title, { exact: true }).first()).toBeVisible();
});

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

/** Blocking order and the spec page's Items tab (#1080). */

Given(
  "the spec {string} also holds {string}, which {string} blocks",
  async ({ page }, spec: string, item: string, blocker: string) => {
    await page.addInitScript(
      ({ spec, item, blocker }) => {
        if (sessionStorage.getItem("agent-work-blocked-item")) return;
        sessionStorage.setItem("agent-work-blocked-item", "true");
        const state = JSON.parse(localStorage.getItem("ajour.local-state.v2")!);
        const find = (title: string) =>
          state.workItems.find(
            (workItem: { title: string }) => workItem.title === title,
          );
        const parent = find(spec);
        state.workItems.push({
          ...parent,
          _id: "issue-6",
          title: item,
          sourceId: "6",
          sourceExternalId: "6",
          parentSourceId: parent.sourceId,
          labels: undefined,
          blockedBy: [find(blocker).sourceId],
        });
        localStorage.setItem("ajour.local-state.v2", JSON.stringify(state));
      },
      { spec, item, blocker },
    );
  },
);

When("I open the page of the spec {string}", async ({ page }, spec: string) => {
  await group(page, spec)
    .locator(".backlog-group-header")
    .getByRole("link", { name: spec })
    .click();
  await expect(
    page.getByRole("heading", { name: spec, level: 1 }),
  ).toBeVisible();
});

Then(
  "the page leads with {string} over {string}",
  async ({ page }, label: string, value: string) => {
    const figure = page.getByText(label, { exact: true });
    await expect(figure).toBeVisible();
    await expect(page.getByText(value, { exact: true })).toBeVisible();
    // The enlarged figure opens the row: nothing sits before it.
    const [labelBox, remainingBox] = await Promise.all([
      figure.boundingBox(),
      page.getByText("Remaining", { exact: true }).boundingBox(),
    ]);
    expect(labelBox!.y < remainingBox!.y || labelBox!.x < remainingBox!.x).toBe(
      true,
    );
  },
);

When("I open the spec's Items tab", async ({ page }) => {
  await page.getByRole("tab", { name: /^Items/ }).click();
});

const tier = (page: Page, name: string) =>
  page.getByRole("tabpanel").getByRole("region", { name, exact: true });

Then(
  "the Items tab lists {string} under {string}",
  async ({ page }, titles: string, name: string) => {
    await expect(
      tier(page, name).locator(".backlog-item-row-title"),
    ).toHaveText(titles.split(", "));
  },
);

Then(
  "the Items tab lists {string} under {string}, waiting on {string}",
  async ({ page }, title: string, name: string, blocker: string) => {
    const section = tier(page, name);
    await expect(section.locator(".backlog-item-row-title")).toHaveText([
      title,
    ]);
    await expect(section.getByText(`Waits on ${blocker}`)).toBeVisible();
  },
);

/** Needs you: the sidebar's section, With: You and reasons (#1081). */

Given(
  "the profiles mark reasons with {string} and count {string} as a review",
  async ({ page }, marker: string, reviewState: string) => {
    const stateBuckets = { [reviewState]: "inReview" };
    const overview = structuredClone(commentsOverview);
    const comments =
      overview.connectionGroups[0]!.plugin.capabilities.connector!.comments;
    overview.connectionGroups[0]!.plugin.capabilities.connector = {
      processProfiles: [
        { ...skills, reasonMarker: marker, stateBuckets },
        { ...wayfinder, reasonMarker: marker, stateBuckets },
      ],
      comments,
    } as never;
    overview.plugins = overview.connectionGroups.map((group) => group.plugin);
    // Registered last, so it answers before the background's route.
    await page.route("**/api/plugins", (route) =>
      route.fulfill({ json: overview, headers: cors }),
    );
  },
);

Given("{string} is with me too, In review", async ({ page }, title: string) => {
  await page.addInitScript((title) => {
    if (sessionStorage.getItem("agent-work-in-review")) return;
    sessionStorage.setItem("agent-work-in-review", "true");
    const state = JSON.parse(localStorage.getItem("ajour.local-state.v2")!);
    for (const item of state.workItems) {
      if (item.title !== title) continue;
      item.labels = [{ name: "ready-for-human" }];
      item.sourceStatusKey = "in review";
      item.sourceStatusLabel = "In review";
    }
    localStorage.setItem("ajour.local-state.v2", JSON.stringify(state));
  }, title);
});

Given(
  "{string} has waited {int} day(s)",
  async ({ page }, title: string, days: number) => {
    await page.addInitScript(
      ({ title, days }) => {
        const seeded = `agent-work-waited:${title}`;
        if (sessionStorage.getItem(seeded)) return;
        sessionStorage.setItem(seeded, "true");
        const state = JSON.parse(localStorage.getItem("ajour.local-state.v2")!);
        const item = state.workItems.find(
          (workItem: { title: string }) => workItem.title === title,
        );
        const since = JSON.parse(
          localStorage.getItem("ajour.needs-you-since") ?? "{}",
        );
        since[item._id] = Date.now() - (days * 24 + 2) * 3_600_000;
        localStorage.setItem("ajour.needs-you-since", JSON.stringify(since));
      },
      { title, days },
    );
  },
);

Given(
  "the tracker's newest comment on {string} reads {string}",
  async ({ page }, title: string, body: string) => {
    const sourceIds: Record<string, string> = {
      "Pick the paper size": "3",
      "Export one invoice": "2",
    };
    const viewer = { id: "me", displayName: "Alex" };
    const agent = { id: "agent", displayName: "Build agent" };
    await page.route(
      "**/api/backlog-comments/example/connections/fixture/listItemComments",
      async (route) => {
        const request = route.request().postDataJSON() as { sourceId: string };
        const comments =
          request.sourceId === sourceIds[title]
            ? [
                {
                  id: "older",
                  author: agent,
                  body: "Needs you: which client?",
                  createdAt: "2026-12-01T10:00:00Z",
                },
                {
                  id: "newest",
                  author: agent,
                  body,
                  createdAt: "2026-12-02T10:00:00Z",
                },
              ]
            : [];
        await route.fulfill({ json: { viewer, comments }, headers: cors });
      },
    );
  },
);

When("I open the Time page", async ({ page }) => {
  await page.goto("/");
});

const needsYouSection = (page: Page) =>
  page
    .getByRole("navigation", { name: "Primary navigation" })
    .getByRole("region", { name: "Backlog items that need you" });

Then(
  "the sidebar's Needs you lists {string} waiting {string}, then {string}",
  async ({ page }, first: string, age: string, second: string) => {
    const rows = needsYouSection(page).getByRole("link");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveText(new RegExp(`^${first}${age}$`));
    await expect(rows.nth(1)).toContainText(second);
    await expect(
      needsYouSection(page).getByRole("button", { name: /^Needs you/ }),
    ).toHaveText("Needs you2");
  },
);

When("I click the sidebar's Needs you heading", async ({ page }) => {
  await needsYouSection(page)
    .getByRole("button", { name: /^Needs you/ })
    .click();
});

Then("the Backlog filters to With: You", async ({ page }) => {
  await expect(page).toHaveURL(/\/backlog$/);
  await expect(
    page.getByRole("button", { name: "Edit With filter", exact: true }),
  ).toContainText("You");
});

Then("the Backlog lists {string}", async ({ page }, titles: string) => {
  await expect(
    page.locator(".backlog-workspace .backlog-item-title"),
  ).toHaveText(titles.split(", "));
});

Then(
  "the row {string} says {string} on its second line",
  async ({ page }, title: string, reason: string) => {
    await expect(row(page, title).locator(".backlog-item-reason")).toHaveText(
      reason,
    );
  },
);

Then(
  "the sidebar's Needs you chevron says {string} on hover",
  async ({ page }, label: string) => {
    const chevron = needsYouSection(page).getByRole("button", {
      name: label,
      exact: true,
    });
    await chevron.hover();
    await expect(
      page.locator('[data-slot="tooltip-content"][data-open]'),
    ).toHaveText(label);
    // Leave the pointer off the sidebar, so the tooltip closes.
    await page.mouse.move(0, 0);
  },
);

When("the window is {int}px wide", async ({ page }, width: number) => {
  await page.setViewportSize({ width, height: 844 });
});

Then(
  "the row {string} shows its title over {string}",
  async ({ page }, title: string, reason: string) => {
    const item = row(page, title);
    const titleBox = item.locator(".backlog-item-title");
    const reasonLine = item.locator(".backlog-item-reason");
    await expect(titleBox).toBeVisible();
    await expect(reasonLine).toHaveText(reason);
    const rowBox = (await item.boundingBox())!;
    const titleRect = (await titleBox.boundingBox())!;
    const reasonRect = (await reasonLine.boundingBox())!;
    expect(rowBox.height).toBe(52);
    expect(titleRect.y + titleRect.height).toBeLessThanOrEqual(
      reasonRect.y + 1,
    );
    expect(titleRect.x).toBeCloseTo(reasonRect.x, 0);
    expect(
      await item.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
  },
);

When(
  "{string} goes back to the agent in another window",
  async ({ page }, title: string) => {
    await page.evaluate((title) => {
      const key = "ajour.local-state.v2";
      const before = localStorage.getItem(key);
      const state = JSON.parse(before!);
      for (const item of state.workItems) {
        if (item.title === title) item.labels = [{ name: "ready-for-agent" }];
      }
      const after = JSON.stringify(state);
      localStorage.setItem(key, after);
      window.dispatchEvent(
        new StorageEvent("storage", {
          key,
          oldValue: before,
          newValue: after,
          storageArea: localStorage,
        }),
      );
    }, title);
  },
);

Then(
  "the sidebar's Needs you lists only {string}",
  async ({ page }, title: string) => {
    const rows = needsYouSection(page).getByRole("link");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(title);
  },
);

Then(
  "the spec's Needs you card lists {string} with {string}",
  async ({ page }, title: string, reason: string) => {
    // The sidebar's section has the same name; the card is the page's.
    const card = page
      .locator(".backlog-item-side-cards")
      .getByRole("region", { name: "Needs you", exact: true });
    const link = card.getByRole("link");
    await expect(link).toHaveCount(1);
    await expect(link.locator(".backlog-item-row-title")).toHaveText(title);
    await expect(link.locator(".backlog-item-reason")).toHaveText(reason);
  },
);

Given("Backlog is saved as a board with subitems hidden", async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("agent-work-board")) return;
    sessionStorage.setItem("agent-work-board", "true");
    localStorage.setItem(
      "ajour.backlog-view",
      JSON.stringify({ layout: "board", showSubitems: false }),
    );
  });
});

const needsYouRow = (page: Page, title: string) =>
  needsYouSection(page).locator("[data-needs-you-item-id]", {
    hasText: title,
  });

When(
  "I press {string} on the sidebar's Needs you row {string}",
  async ({ page }, key: string, title: string) => {
    await needsYouRow(page, title).focus();
    await page.keyboard.press(key);
  },
);

Then(
  "the sidebar's Needs you row {string} has focus",
  async ({ page }, title: string) => {
    await expect(needsYouRow(page, title)).toBeFocused();
  },
);

Then("the page of {string} opens", async ({ page }, title: string) => {
  await expect(
    page.getByRole("heading", { name: title, level: 1 }),
  ).toBeVisible();
});

Then("Backlog shows a list with its subitems", async ({ page }) => {
  const view = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("ajour.backlog-view") ?? "{}"),
  );
  expect(view).toMatchObject({ layout: "list", showSubitems: true });
});

// Waits are recorded only once the handoff list is known, which the
// acceptance server has no route for.
Given("Ajour runs no handoffs", async ({ page }) => {
  await page.route(/\/api\/handoffs(\?.*)?$/, (route) =>
    route.fulfill({ json: [], headers: cors }),
  );
});

/** The handoffs the window lists, as the local API would answer them. */
const handoffsOf = new WeakMap<object, Record<string, unknown>[]>();
function routeHandoffs(page: import("@playwright/test").Page) {
  let records = handoffsOf.get(page);
  if (records) return records;
  records = [];
  handoffsOf.set(page, records);
  const listed = records;
  void page.route(/\/api\/handoffs(\?.*)?$/, (route) =>
    route.fulfill({ json: listed, headers: cors }),
  );
  return records;
}
function handoffOn(
  title: string,
  state: "working" | "needs-you",
  label: string,
  index: number,
) {
  const id = { "Invoice export to PDF": "1", "Export one invoice": "2" }[title];
  expect(id, `no seeded item "${title}"`).toBeTruthy();
  const now = Date.now();
  return {
    id: `thread-${index}`,
    pluginId: "agent-handoff",
    toolId: "t3",
    workItemId: `issue-${id}`,
    projectId: "project-1",
    folderId: "folder-1",
    threadId: `thread-${index}`,
    title,
    startedAt: now - 60_000,
    state,
    checkedAt: now,
    changedAt: now - index,
    native: {},
    history: [{ state, label, at: now - index }],
  };
}

Given(
  "a thread on the spec {string} waits on me, asking {string}",
  async ({ page }, title: string, question: string) => {
    const records = routeHandoffs(page);
    records.push(handoffOn(title, "needs-you", question, records.length));
  },
);

Given("a thread works on {string}", async ({ page }, title: string) => {
  const records = routeHandoffs(page);
  records.push(handoffOn(title, "working", "Working", records.length));
});

Then(
  "the spec's Agents card lists {string} with {string}, then {string} with {string}",
  async (
    { page },
    first: string,
    firstLine: string,
    second: string,
    secondLine: string,
  ) => {
    const card = page
      .locator(".backlog-item-side-cards")
      .getByRole("region", { name: "Agents", exact: true });
    const links = card.getByRole("link");
    await expect(links.locator(".backlog-item-row-title")).toHaveText([
      first,
      second,
    ]);
    await expect(links.locator(".backlog-item-reason")).toHaveText([
      firstLine,
      secondLine,
    ]);
  },
);

Given("the app sidebar starts hidden", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem("ajour.app-sidebar", "hidden"),
  );
});

Then(
  "the spec's Needs you card says {string} has waited {string}",
  async ({ page }, title: string, age: string) => {
    const card = page
      .locator(".backlog-item-side-cards")
      .getByRole("region", { name: "Needs you", exact: true });
    await expect(
      card.getByRole("link", { name: new RegExp(title) }),
    ).toContainText(age);
  },
);

/** Reply and hand back (#1083): what each page's tracker received, in order. */
const trackerWrites = new WeakMap<Page, unknown[]>();

Given(
  "the connection's Matt Pocock skills profile hands items back to the agent",
  async ({ page }) => {
    const overview = structuredClone(commentsOverview);
    const comments =
      overview.connectionGroups[0]!.plugin.capabilities.connector!.comments;
    overview.connectionGroups[0]!.plugin.capabilities.connector = {
      settle: true,
      labels: { write: true },
      comments,
      processProfiles: [
        {
          ...skills,
          reasonMarker: "Needs you:",
          withChanges: {
            you: { addLabels: ["ready-for-human"] },
            agent: {
              addLabels: ["ready-for-agent"],
              removeLabels: ["ready-for-human"],
            },
            nobody: { removeLabels: ["ready-for-human"] },
          },
        },
      ],
    } as never;
    overview.plugins = overview.connectionGroups.map((group) => group.plugin);
    const sent: unknown[] = [];
    trackerWrites.set(page, sent);
    // Registered last, so they answer before the background's routes.
    await page.route("**/api/plugins", (route) =>
      route.fulfill({ json: overview, headers: cors }),
    );
    await page.route("**/connections/fixture/settle", (route) => {
      sent.push({ settle: route.request().postDataJSON() });
      return route.fulfill({ json: { state: "Open" }, headers: cors });
    });
    await page.route(
      "**/api/backlog-comments/example/connections/fixture/postItemComment",
      (route) => {
        const { body } = route.request().postDataJSON() as { body: string };
        sent.push({ comment: body });
        return route.fulfill({
          json: {
            comment: {
              id: "reply",
              author: { id: "me", displayName: "Alex" },
              body,
              createdAt: new Date().toISOString(),
            },
          },
          headers: cors,
        });
      },
    );
    await page.addInitScript(() => {
      if (sessionStorage.getItem("agent-work-hand-back")) return;
      sessionStorage.setItem("agent-work-hand-back", "true");
      const state = JSON.parse(localStorage.getItem("ajour.local-state.v2")!);
      state.processProfiles = {
        fixture: { profileIds: ["matt-pocock-skills"] },
      };
      localStorage.setItem("ajour.local-state.v2", JSON.stringify(state));
    });
  },
);

const peekPanel = (page: Page) =>
  page.getByRole("complementary", { name: "Backlog item peek" });
const peekNeedsYou = (page: Page) =>
  peekPanel(page).getByRole("region", { name: "Needs you" });

When(
  "I choose {string} in the menu of {string}",
  async ({ page }, action: string, title: string) => {
    await row(page, title)
      .locator(".backlog-item-title")
      .first()
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  },
);

Then(
  "the peek's Needs you asks {string} and says the hand-back {string}",
  async ({ page }, reason: string, handBack: string) => {
    await expect(
      peekNeedsYou(page).getByText(reason, { exact: true }),
    ).toBeVisible();
    await expect(
      peekNeedsYou(page).getByText(handBack, { exact: true }),
    ).toBeVisible();
    // The row's menu asked to reply: the reply has the focus.
    await expect(
      peekNeedsYou(page).getByRole("textbox", { name: "Reply" }),
    ).toBeFocused();
  },
);

When(
  "I type the reply {string} and press Reply and hand back",
  async ({ page }, reply: string) => {
    const field = peekNeedsYou(page).getByRole("textbox", { name: "Reply" });
    await field.click();
    await page.keyboard.type(reply);
    await peekNeedsYou(page)
      .getByRole("button", { name: "Reply and hand back", exact: true })
      .click();
  },
);

const pageNeedsYou = (page: Page) =>
  page.getByRole("main").getByRole("region", { name: "Needs you" });

When(
  "I type the reply {string} on the item page",
  async ({ page }, reply: string) => {
    await pageNeedsYou(page).getByRole("textbox", { name: "Reply" }).click();
    await page.keyboard.type(reply);
  },
);

Then("the item page's comment editor shows no draft", async ({ page }) => {
  await expect(
    page.getByRole("button", { name: "Leave a comment…" }),
  ).toBeVisible();
  await expect(page.getByText("Draft:", { exact: true })).toHaveCount(0);
  await expect(
    pageNeedsYou(page).getByRole("textbox", { name: "Reply" }),
  ).toContainText("Use A4.");
});

When("I press Undo", async ({ page }) => {
  await page.getByRole("button", { name: "Undo", exact: true }).click();
});

Then(
  "the peek shows no Needs you, and {string} is settled",
  async ({ page }, title: string) => {
    await expect(peekNeedsYou(page)).toHaveCount(0);
    await expect(
      peekPanel(page).getByRole("heading", { name: title }),
    ).toBeVisible();
    await expect(peekPanel(page).getByText(/^Settled /)).toBeVisible();
  },
);

Then("the sidebar shows no Needs you", async ({ page }) => {
  await expect(needsYouSection(page)).toHaveCount(0);
});

Then(
  "nothing reached the tracker while Undo is available",
  async ({ page }) => {
    await expect(
      page.getByRole("button", { name: "Undo", exact: true }),
    ).toBeVisible();
    expect(trackerWrites.get(page)).toEqual([]);
  },
);

Then("nothing reached the tracker", async ({ page }) => {
  // Give a write that shouldn't go the time it would take.
  await page.waitForTimeout(500);
  expect(trackerWrites.get(page)).toEqual([]);
});

Then(
  "the tracker received the comment {string}, then was asked to add {string} and remove {string} on {string}",
  async (
    { page },
    reply: string,
    added: string,
    removed: string,
    title: string,
  ) => {
    expect(title).toBe("Pick the paper size");
    await expect
      .poll(() => trackerWrites.get(page), { timeout: 15_000 })
      .toEqual([
        { comment: reply },
        {
          settle: {
            sourceId: "3",
            addLabels: [added],
            removeLabels: [removed],
          },
        },
      ]);
  },
);

When(
  "I press Reply on the sidebar's Needs you row {string}",
  async ({ page }, title: string) => {
    // Only the row under the pointer mounts Reply.
    await needsYouSection(page)
      .getByRole("link", { name: new RegExp(title) })
      .hover();
    await needsYouSection(page)
      .getByRole("button", { name: `Reply to ${title}` })
      .click();
  },
);

Then("the peek's reply reads {string}", async ({ page }, reply: string) => {
  await expect(
    peekNeedsYou(page).getByRole("textbox", { name: "Reply" }),
  ).toHaveText(reply);
});
