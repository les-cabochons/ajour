import { expect, type Page } from "@playwright/test";
import { createBdd } from "playwright-bdd";

/** A form's submit button: Save on an edit, Create … on a new record. */
const SAVE_OR_CREATE = /^(Save|Create (item|subitem|task|entry))$/;

const { Given, When, Then } = createBdd();

function changeList(page: Page) {
  return page.getByRole("list", { name: "Changes" });
}

function changeRow(page: Page, kind: string) {
  return changeList(page).getByRole("listitem", {
    name: new RegExp(`^${kind}: `),
  });
}

Given("I have a committed week of entries", async ({ page }) => {
  await page.route("http://127.0.0.1:8787/api/plugins", (route) =>
    route.fulfill({
      json: {
        pluginsEnabled: true,
        plugins: [],
        connectionGroups: [],
        totalPendingImportCount: 0,
        totalSelectedImportCount: 0,
      },
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  // Seed on the first load only, so later page loads keep what the app saved.
  await page.addInitScript(() => {
    if (sessionStorage.getItem("commit-week-fixture-ready")) return;
    sessionStorage.setItem("commit-week-fixture-ready", "true");
    const hour = 60 * 60 * 1000;
    const entry = (
      _id: string,
      localDate: string,
      taskId: string,
      durationMs: number,
      note: string,
      committedAt: number,
    ) => ({
      _id,
      localDate,
      projectId: "project-atlas",
      taskId,
      label: "",
      note,
      durationMs,
      sourceBlockIds: [],
      committedAt,
      commit: {
        at: 1,
        localDate,
        projectId: "project-atlas",
        taskId,
        note,
        durationMs,
      },
    });
    localStorage.setItem(
      "ajour.local-state.v2",
      JSON.stringify({
        projects: [
          {
            _id: "project-atlas",
            name: "Client Atlas",
            displayName: "Atlas",
            code: "ATL",
            // Read only while the Workday (agent) plugin is mocked as active.
            pluginProperties: {
              "workday-agent": { name: "CA004 Tech & Design" },
            },
            color: "#1f7667",
            icon: { kind: "preset", name: "dot" },
            status: "active",
            tasks: [
              {
                _id: "task-dev",
                name: "Development",
                status: "active",
                createdAt: 1,
              },
              {
                _id: "task-review",
                name: "Code review",
                status: "active",
                createdAt: 1,
              },
            ],
          },
        ],
        timers: [],
        workItems: [],
        timesheetEntries: [
          entry("mon-login", "2026-10-05", "task-dev", hour, "Login form", 1),
          entry("mon-api", "2026-10-05", "task-dev", 2 * hour, "API", 2),
          entry(
            "tue-spec",
            "2026-10-06",
            "task-review",
            hour,
            "Spec review",
            3,
          ),
        ],
        timesheetTombstones: [],
        updatedAt: 1,
      }),
    );
  });
});

Then("the Commit page says everything is committed", async ({ page }) => {
  await expect(
    page.getByRole("heading", { name: "Commit week of October 5–11" }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Everything is committed.")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Mark as committed" }),
  ).toHaveCount(0);
});

When(
  "I change Monday's {string} entry to {string} hours",
  async ({ page }, note: string, hours: string) => {
    // The Time page opens the last view shown, so ask for Day.
    await page.goto("/time/2026-10-05?view=day");
    const row = page.locator(".time-entry-row").filter({ hasText: note });
    await row.dblclick();
    await page.getByRole("textbox", { name: "Hours", exact: true }).fill(hours);
    await page.getByRole("button", { name: SAVE_OR_CREATE }).click();
    await expect(row).toContainText(hours);
  },
);

When("I duplicate Tuesday's {string} entry", async ({ page }, note: string) => {
  await page.goto("/time/2026-10-06");
  await page.getByText(note, { exact: true }).click({ button: "right" });
  // "Duplicate to…" also starts with "Duplicate".
  await page
    .getByRole("menuitem")
    .filter({ hasText: /^Duplicate/ })
    .filter({ hasNotText: "to…" })
    .click();
  await expect(page.getByText(note, { exact: true })).toHaveCount(2);
});

Then("the Commit page lists {int} changes", async ({ page }, count: number) => {
  await expect(changeList(page).getByRole("listitem")).toHaveCount(count, {
    timeout: 15_000,
  });
});

Then("each change kind shows its own symbol", async ({ page }) => {
  for (const kind of ["Added", "Updated", "Deleted"]) {
    await expect(
      changeRow(page, kind).getByRole("img", { name: kind }),
    ).toBeVisible();
  }
});

Then(
  "the {string} change shows {string}",
  async ({ page }, kind: string, text: string) => {
    await expect(changeRow(page, kind)).toContainText(text);
  },
);

When("I uncheck the {string} change", async ({ page }, kind: string) => {
  await changeRow(page, kind).getByRole("checkbox").click();
  await expect(changeRow(page, kind).getByRole("checkbox")).not.toBeChecked();
});

Then(
  "the Commit page lists only the {string} change",
  async ({ page }, kind: string) => {
    await expect(changeList(page).getByRole("listitem")).toHaveCount(1);
    await expect(changeRow(page, kind)).toBeVisible();
    // An unchecked change stays unchecked after the others are committed.
    await expect(changeRow(page, kind).getByRole("checkbox")).not.toBeChecked();
  },
);

When(
  "I mark Monday's {string} entry as not committed",
  async ({ page }, note: string) => {
    await page.goto("/time/2026-10-05");
    await page.getByText(note, { exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Mark as not committed" }).click();
    await expect(page.getByText("Marked as not committed")).toBeVisible();
  },
);

Then(
  "the Commit page lists only an/a {string} change for {string}",
  async ({ page }, kind: string, note: string) => {
    await expect(changeList(page).getByRole("listitem")).toHaveCount(1, {
      timeout: 15_000,
    });
    await expect(changeRow(page, kind)).toContainText(note);
  },
);

When(
  "I choose {string} from the {string} entry's menu",
  async ({ page }, item: string, note: string) => {
    await page.getByText(note, { exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: item }).click();
  },
);

function changesHeading(page: Page) {
  return page.getByRole("button", { name: "Changes", exact: true });
}

When("I collapse the Changes section", async ({ page }) => {
  await expect(changesHeading(page)).toHaveAttribute("aria-expanded", "true", {
    timeout: 15_000,
  });
  await changesHeading(page).click();
});

When("I expand the Changes section", async ({ page }) => {
  await changesHeading(page).click();
  await expect(changesHeading(page)).toHaveAttribute("aria-expanded", "true");
});

Then(
  "the Changes heading counts {string}",
  async ({ page }, counts: string) => {
    await expect(page.getByRole("img", { name: counts })).toBeVisible({
      timeout: 15_000,
    });
  },
);

Then("the Commit page shows no change rows", async ({ page }) => {
  await expect(changesHeading(page)).toHaveAttribute("aria-expanded", "false");
  await expect(changeList(page)).toHaveCount(0);
});

Then("{string} is still on the Commit page", async ({ page }, name: string) => {
  await expect(page.getByRole("button", { name })).toBeVisible();
});

function mondayLine(page: Page, task: string) {
  return page
    .getByRole("region", { name: "Monday, Oct 5" })
    .getByRole("listitem")
    .filter({ hasText: task });
}

Then(
  "Monday's {string} line shows {string}",
  async ({ page }, task: string, text: string) => {
    await expect(
      mondayLine(page, task).getByRole("button", {
        name: /^Copy project and task: /,
      }),
    ).toHaveText(text, { timeout: 15_000 });
  },
);

When(
  "I right-click Monday's {string} line and choose {string}",
  async ({ page }, task: string, item: string) => {
    await mondayLine(page, task).click({ button: "right", timeout: 15_000 });
    await page.getByRole("menuitem", { name: item }).click();
  },
);

When(
  "I choose {string} with the keyboard from the {string} menu of Monday's {string} line",
  async ({ page }, item: string, _button: string, task: string) => {
    // Tab from the line's first copy button reaches its "…", which mounts its
    // menu once the line has focus.
    await mondayLine(page, task)
      .getByRole("button", { name: /^Copy project and task: / })
      .focus();
    await page.keyboard.press("Tab");
    await expect(
      mondayLine(page, task).getByRole("button", {
        name: `Actions for ${task}`,
      }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem", { name: item })).toBeFocused();
    await page.keyboard.press("Enter");
  },
);

Then(
  "the Commit page lists {int} {string} changes that say {string}",
  async ({ page }, count: number, kind: string, text: string) => {
    await expect(changeList(page).getByRole("listitem")).toHaveCount(count, {
      timeout: 15_000,
    });
    const rows = changeRow(page, kind);
    await expect(rows).toHaveCount(count);
    for (const row of await rows.all()) await expect(row).toContainText(text);
  },
);

Then(
  "focus is on the hours of Monday's {string} line",
  async ({ page }, task: string) => {
    await expect(
      mondayLine(page, task).getByRole("button", { name: /^Copy hours: / }),
    ).toBeFocused();
  },
);

When("I show line names from {string}", async ({ page }, source: string) => {
  await page
    .getByRole("group", { name: "Names" })
    .getByRole("button", { name: source, exact: true })
    .click();
});

When(
  "I copy the project and task of Monday's {string} line",
  async ({ page, context }, task: string) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await mondayLine(page, task)
      .getByRole("button", { name: /^Copy project and task: / })
      .click();
  },
);

Then("the clipboard holds {string}", async ({ page }, text: string) => {
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(text);
});

function totalsTrigger(page: Page) {
  return page.getByRole("button", { name: "Show day and week totals" });
}

Then("the titlebar totals read {string}", async ({ page }, text: string) => {
  await expect
    .poll(async () =>
      (await totalsTrigger(page).locator("span").allInnerTexts()).join(" "),
    )
    .toBe(text);
});

Then("the totals popover has no Commit button", async ({ page }) => {
  await totalsTrigger(page).click();
  const popover = page.getByLabel("Current time totals");
  await expect(popover).toContainText("Week total");
  await expect(popover.getByRole("button")).toHaveCount(0);
  await page.keyboard.press("Escape");
});

When("I open today's Day list", async ({ page }) => {
  await page.goto("/time/today");
  await expect(page.locator(".time-page-stack")).toBeVisible({
    timeout: 15_000,
  });
});

Given(
  "my weekly target is {int} hours, all on Monday",
  async ({ page }, hours: number) => {
    // Runs after the week's seed, once, so later loads keep what the app saved.
    await page.addInitScript(
      (targetMs: number) => {
        if (sessionStorage.getItem("weekly-target-ready")) return;
        sessionStorage.setItem("weekly-target-ready", "true");
        const state = JSON.parse(
          localStorage.getItem("ajour.local-state.v2") ?? "{}",
        );
        state.userPreferences = {
          ...state.userPreferences,
          weeklyCapacityTargets: {
            monday: targetMs,
            tuesday: 0,
            wednesday: 0,
            thursday: 0,
            friday: 0,
            saturday: 0,
            sunday: 0,
          },
        };
        localStorage.setItem("ajour.local-state.v2", JSON.stringify(state));
      },
      hours * 60 * 60 * 1000,
    );
  },
);

Then("Monday's {string} entry is back", async ({ page }, note: string) => {
  await expect(page).toHaveURL(/\/time\/2026-10-05/);
  await expect(page.getByText(note, { exact: true })).toHaveCount(1);
});

When("I press Commit week in the top bar", async ({ page }) => {
  await expect(
    page.getByRole("navigation", { name: "Primary navigation" }),
  ).toHaveCount(0);
  // The page's own Commit week, in words in the top bar.
  await page
    .getByRole("button", { name: "Commit week", exact: true })
    .filter({ hasText: "Commit week" })
    .click();
});

function weekCompleteDialog(page: Page) {
  return page.getByRole("alertdialog", { name: "Week complete" });
}

Then(
  "Ajour asks {string}: {string}",
  async ({ page }, title: string, description: string) => {
    const dialog = page.getByRole("alertdialog", { name: title });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(description);
  },
);

When("I answer {string}", async ({ page }, answer: string) => {
  await weekCompleteDialog(page)
    .getByRole("button", { name: answer, exact: true })
    .click();
});

Then(
  "the Commit page for the week of {word} is open",
  async ({ page }, weekOf: string) => {
    await expect(page).toHaveURL(new RegExp(`/time/${weekOf}/commit`));
    await expect(weekCompleteDialog(page)).toHaveCount(0);
    await expect(changeList(page).getByRole("listitem")).toHaveCount(1, {
      timeout: 15_000,
    });
  },
);

Then("Ajour does not ask again", async ({ page }) => {
  await expect(weekCompleteDialog(page)).toHaveCount(0);
  const prompted = await page.evaluate(
    () =>
      JSON.parse(localStorage.getItem("ajour.local-state.v2") ?? "{}")
        .commitPromptedWeeks,
  );
  expect(prompted).toEqual(["2026-10-05"]);
});

Given(
  "an entry has run for {int} hours today",
  async ({ page }, hours: number) => {
    // Runs after the week's seed, once, so later loads keep what the app saved.
    await page.addInitScript(
      (accumulatedDurationMs: number) => {
        if (sessionStorage.getItem("running-entry-ready")) return;
        sessionStorage.setItem("running-entry-ready", "true");
        const state = JSON.parse(
          localStorage.getItem("ajour.local-state.v2") ?? "{}",
        );
        state.timers = [
          {
            _id: "timer-today",
            startedAt: Date.now(),
            localDate: new Intl.DateTimeFormat("en-CA").format(new Date()),
            projectId: "project-atlas",
            taskId: "task-dev",
            note: "Long session",
            accumulatedDurationMs,
          },
        ];
        localStorage.setItem("ajour.local-state.v2", JSON.stringify(state));
      },
      hours * 60 * 60 * 1000,
    );
  },
);

When(
  "I change the note of Monday's {string} entry to {string} without saving",
  async ({ page }, note: string, draft: string) => {
    await page.goto("/time/2026-10-05");
    await page.locator(".time-entry-row").filter({ hasText: note }).dblclick();
    await page.getByRole("textbox", { name: "Note", exact: true }).fill(draft);
  },
);

When("I stop the running entry from the sidebar", async ({ page }) => {
  await page
    .getByRole("navigation", { name: "Primary navigation" })
    .getByRole("region", { name: "Running entry" })
    .getByRole("button", { name: "Stop", exact: true })
    .click();
  await expect(weekCompleteDialog(page)).toBeVisible();
});

Then("the Commit page for the current week is open", async ({ page }) => {
  const monday = await page.evaluate(() => {
    const date = new Date();
    date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
    return new Intl.DateTimeFormat("en-CA").format(date);
  });
  await expect(page).toHaveURL(new RegExp(`/time/${monday}/commit`));
  await expect(weekCompleteDialog(page)).toHaveCount(0);
});

Then(
  "Monday's {string} entry has the note {string}",
  async ({ page }, _note: string, saved: string) => {
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            JSON.parse(
              localStorage.getItem("ajour.local-state.v2") ?? "{}",
            ).timesheetEntries.find(
              (entry: { _id: string }) => entry._id === "mon-api",
            )?.note,
        ),
      )
      .toBe(saved);
  },
);

Given(
  "Monday has new entries on a Not known yet task and a Local only task",
  async ({ page }) => {
    // Runs after the committed week's seed, on the first load only.
    await page.addInitScript(() => {
      if (sessionStorage.getItem("commit-week-commits-as-ready")) return;
      sessionStorage.setItem("commit-week-commits-as-ready", "true");
      const key = "ajour.local-state.v2";
      const state = JSON.parse(localStorage.getItem(key)!) as {
        projects: { tasks: unknown[] }[];
        timesheetEntries: unknown[];
      };
      state.projects[0]!.tasks.push(
        {
          _id: "task-temp",
          name: "Temp migration",
          status: "active",
          createdAt: 1,
          commitAs: "waiting",
        },
        {
          _id: "task-lunch",
          name: "Team lunch",
          status: "active",
          createdAt: 1,
          commitAs: "local",
        },
      );
      const added = (_id: string, taskId: string, note: string) => ({
        _id,
        localDate: "2026-10-05",
        projectId: "project-atlas",
        taskId,
        label: "",
        note,
        durationMs: 60 * 60 * 1000,
        sourceBlockIds: [],
        committedAt: 10,
      });
      state.timesheetEntries.push(
        added("mon-temp", "task-temp", "Migration"),
        added("mon-lunch", "task-lunch", "Lunch"),
      );
      localStorage.setItem(key, JSON.stringify(state));
    });
  },
);

Given("Saturday has a new {string} entry", async ({ page }, note: string) => {
  // Runs after the committed week's seed, on the first load only.
  await page.addInitScript((entryNote) => {
    if (sessionStorage.getItem("commit-week-saturday-ready")) return;
    sessionStorage.setItem("commit-week-saturday-ready", "true");
    const key = "ajour.local-state.v2";
    const state = JSON.parse(localStorage.getItem(key)!) as {
      timesheetEntries: unknown[];
    };
    // 2026-10-10 is a Saturday, which has no capacity by default.
    state.timesheetEntries.push({
      _id: "sat-fix",
      localDate: "2026-10-10",
      projectId: "project-atlas",
      taskId: "task-dev",
      label: "",
      note: entryNote,
      durationMs: 60 * 60 * 1000,
      sourceBlockIds: [],
      committedAt: 10,
    });
    localStorage.setItem(key, JSON.stringify(state));
  }, note);
});

Then(
  "the {string} change of {string} is held for its non-working day",
  async ({ page }, kind: string, note: string) => {
    const row = changeRow(page, kind).filter({ hasText: note });
    await expect(row.getByRole("checkbox")).toBeDisabled();
    await expect(row.getByRole("checkbox")).not.toBeChecked();
    await expect(row.getByText("Non-working day")).toBeVisible();
    await expect(
      row.getByLabel(
        /: The day is a non-working day\. Move the entry to a working day to include this change\.$/,
      ),
    ).toHaveAttribute("tabindex", "0");
  },
);

Then("the Commit page has no lines for Saturday", async ({ page }) => {
  await expect(
    page.getByRole("region", { name: "Monday, Oct 5" }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Saturday, Oct 10" }),
  ).toHaveCount(0);
});

When("I follow Open day in the warning", async ({ page }) => {
  await page
    .locator(".submit-warnings")
    .getByRole("link", { name: "Open day" })
    .click();
  await expect(page).toHaveURL(/\/time\/2026-10-10/);
});

Then("the Commit page warns {string}", async ({ page }, text: string) => {
  await expect(
    page.locator(".submit-warnings li").filter({ hasText: text }),
  ).toBeVisible({ timeout: 15_000 });
});

Then(
  "the {string} change of {string} can't be checked",
  async ({ page }, kind: string, task: string) => {
    const row = changeRow(page, kind).filter({ hasText: task });
    await expect(row.getByRole("checkbox")).toBeDisabled();
    await expect(row.getByRole("checkbox")).not.toBeChecked();
    await expect(row.getByText("Not known yet")).toBeVisible();
    // The reason is reachable from the keyboard, on the focusable wrapper.
    await expect(
      row.getByLabel(
        /: The task is Not known yet\. Choose what it commits as to include this change\.$/,
      ),
    ).toHaveAttribute("tabindex", "0");
  },
);

Then("the Commit page says {string}", async ({ page }, text: string) => {
  await expect(page.locator(".commit-local-time")).toContainText(text);
});

Then("no change or line names {string}", async ({ page }, task: string) => {
  await expect(changeList(page).getByText(task)).toHaveCount(0);
  await expect(mondayLine(page, task)).toHaveCount(0);
});

When("I follow Edit task in the warning", async ({ page }) => {
  await page
    .locator(".submit-warnings")
    .getByRole("link", { name: "Edit task" })
    .click();
});

Then("the task editor opens on {string}", async ({ page }, task: string) => {
  const editor = page.getByRole("dialog", { name: /^(New|Edit) task$/ });
  await expect(editor.getByRole("textbox", { name: "Name" })).toHaveValue(task);
});

Then(
  "{string} is disabled on the Commit page",
  async ({ page }, name: string) => {
    await expect(
      page.getByRole("button", { name, exact: true }),
    ).toBeDisabled();
  },
);
