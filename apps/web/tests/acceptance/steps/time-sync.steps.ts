import { expect, type Page } from "@playwright/test";
import { createBdd } from "playwright-bdd";
import type { TimeSyncEntryValues, TimeSyncRequest } from "@ajour/shared";
import {
  deleteExampleRemoteEntry,
  editExampleRemoteEntry,
  exampleProjectSourceManifest,
  logExampleRemoteEntry,
  runExampleTimeSyncRound,
  startExampleRemoteTimer,
  stopExampleRemoteTimer,
} from "../../../../../packages/example/index.ts";
import { timeEntryEditor } from "../../fixtures/time-entry-editor";

/*
 * Time sync (#691 to #696): the example planner declares a project source
 * and a time sync. A mocked local API serves it. With Time entries off, it
 * answers turning it on as the API does when the plugin refuses the
 * connection: a 400 with the connection's label and the plugin's sentence.
 * With Time entries on, its sync-time-entries route is a stateful fake
 * remote: the example planner's own in-memory remote, one per page, where
 * a step logs, edits and deletes entries, or starts and stops a timer, as
 * another tool would. It keeps a change marker, so it answers a check round
 * unchanged until something changes there (#843). The page's clock runs as
 * usual, so the checks every 5 seconds go by themselves, and a step moves
 * it forward to stand for minutes of work.
 */

const { Given, When, Then } = createBdd();
const apiUrl = "http://127.0.0.1:8787";
const cors = { "access-control-allow-origin": "*" };
const CONNECTION = "planner";
const REFUSAL =
  "Planner: Time entries need a token that can write. This one can only read.";

const plugin = {
  ...exampleProjectSourceManifest,
  connectionFields: exampleProjectSourceManifest.connectionFields.map(
    (field) => ({ secret: false, ...field }),
  ),
};

/**
 * The plugins overview, with Time entries on or off. The example planner
 * syncs notes, so its connection carries Send notes (#1101), off unless a
 * step saved it on.
 */
function overview(timeSync: "on" | "off" = "off", sendNotes = false) {
  return {
    vault: { state: "available" },
    pluginsEnabled: true,
    plugins: [plugin],
    connectionGroups: [
      {
        plugin,
        enabled: true,
        inactiveCapabilities: timeSync === "on" ? [] : ["timeSync"],
        connections: [
          {
            id: CONNECTION,
            pluginId: plugin.id,
            label: "Planner",
            tenantLabel: "Example",
            autoSync: false,
            autoSyncIntervalMinutes: 15,
            connectedAt: 1,
            lastSyncAt: Date.now(),
            pendingImportCount: 0,
            selectedImportCount: 0,
            configSummary: {},
            ...(sendNotes ? { sendNotes: true } : {}),
            editableValues: {
              label: "Planner",
              tenantLabel: "Example",
              serviceUrl: "https://planner.example",
              sendNotes,
            },
          },
        ],
      },
    ],
    totalPendingImportCount: 0,
    totalSelectedImportCount: 0,
  };
}

Given(
  "the example planner is connected, and refuses a token that can only read for time entries",
  async ({ page }) => {
    // Synced a moment ago, so the project source scheduler leaves it alone.
    await page.addInitScript(
      ({ connectionId, pluginId }) => {
        if (sessionStorage.getItem("time-sync-fixture")) return;
        localStorage.clear();
        sessionStorage.setItem("time-sync-fixture", "true");
        localStorage.setItem(
          "ajour.local-state.v2",
          JSON.stringify({
            projectSources: {
              [connectionId]: {
                pluginId,
                label: "Example planner",
                asOf: "2026-10-01T00:00:00.000Z",
                syncedAt: Date.now(),
                held: [],
              },
            },
          }),
        );
      },
      { connectionId: CONNECTION, pluginId: plugin.id },
    );
    await page.route(`${apiUrl}/api/plugins`, (route) =>
      route.fulfill({ json: overview(), headers: cors }),
    );
    await page.route(
      `${apiUrl}/api/plugins/${plugin.id}/activation`,
      async (route) => {
        expect(route.request().postDataJSON()).toEqual({
          enabled: true,
          capability: "timeSync",
        });
        await route.fulfill({
          status: 400,
          json: { error: REFUSAL },
          headers: cors,
        });
      },
    );
  },
);

When("I open the example planner's settings", async ({ page }) => {
  await page.goto(`/settings/plugins/${plugin.id}`);
  await expect(
    page.getByRole("heading", { name: plugin.displayName, exact: true }),
  ).toBeVisible();
});

Then("the example planner's Time entries switch is off", async ({ page }) => {
  await expect(
    page.getByRole("switch", {
      name: `Activate time entries for ${plugin.displayName}`,
      exact: true,
    }),
  ).not.toBeChecked();
});

When("I turn on time entries for the example planner", async ({ page }) => {
  await page
    .getByRole("switch", {
      name: `Activate time entries for ${plugin.displayName}`,
      exact: true,
    })
    .click();
});

/** Today in the browser's time zone, as Ajour dates entries. */
function today() {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
}

/**
 * Each page's fake remote: the example planner's remote under a key of its
 * own, the remote id it first gave each task's entry, the entry another
 * tool logged last, for its edit and delete, how many checks it answered
 * unchanged, with Ajour's saved state before them, and the task of the
 * timer another Ajour runs, for its stop.
 */
const remotes = new WeakMap<
  Page,
  {
    key: string;
    failNextChange?: string;
    firstIds: Map<string, string>;
    loggedId?: string;
    unchangedChecks: number;
    /** Ajour's saved state when the checks a step waits for began. */
    stateBeforeChecks?: string | null;
    otherAjourTimer?: string;
    /** The connection's Send notes, as the last connection save left it. */
    sendNotes?: boolean;
  }
>();

/** What the page's fake remote holds now. */
function remoteEntries(page: Page) {
  const answer = runExampleTimeSyncRound(remotes.get(page)!.key, {
    from: "2000-01-01",
    to: "2100-12-31",
    timeZone: "UTC",
    changes: [],
  });
  // Without a cursor, the planner always lists.
  return "entries" in answer ? answer.entries : [];
}

Given(
  "the example planner manages {string}, with Time entries on",
  async ({ page }, projectName: string) => {
    remotes.set(page, {
      key: `acceptance-${crypto.randomUUID()}`,
      firstIds: new Map(),
      unchangedChecks: 0,
    });
    await page.clock.install();
    // Synced a moment ago, so the project source scheduler leaves it alone.
    await page.addInitScript(
      ({ connectionId, pluginId, projectName }) => {
        if (sessionStorage.getItem("time-sync-fixture")) return;
        localStorage.clear();
        sessionStorage.setItem("time-sync-fixture", "true");
        localStorage.setItem(
          "ajour.local-state.v2",
          JSON.stringify({
            projects: [
              {
                _id: "acme",
                name: projectName,
                code: "ACME-SUP",
                color: "#123456",
                icon: { kind: "preset", name: "dot" },
                status: "active",
                source: {
                  pluginId,
                  connectionId,
                  remoteId: "ACME-SUP",
                  syncedAt: Date.now(),
                },
                tasks: [
                  {
                    _id: "login",
                    name: "Ticket #101 - Login",
                    status: "active",
                    createdAt: 1,
                    source: { remoteId: "1001", assigned: true },
                  },
                  {
                    _id: "export",
                    name: "Ticket #102 - Export",
                    status: "active",
                    createdAt: 1,
                    source: { remoteId: "1002", assigned: true },
                  },
                ],
              },
            ],
            projectSources: {
              [connectionId]: {
                pluginId,
                label: "Example planner",
                asOf: "2026-10-01T00:00:00.000Z",
                syncedAt: Date.now(),
                held: [],
              },
            },
            // The steps log time on the real today. With hours on Saturday
            // and Sunday too, today is a working day whenever CI runs, so
            // its time reaches the commit (#1096). The other days keep
            // their default.
            userPreferences: {
              weeklyCapacityTargets: {
                saturday: 8 * 60 * 60 * 1000,
                sunday: 8 * 60 * 60 * 1000,
              },
            },
          }),
        );
      },
      { connectionId: CONNECTION, pluginId: plugin.id, projectName },
    );
    const current = () => overview("on", remotes.get(page)?.sendNotes);
    await page.route(`${apiUrl}/api/plugins`, (route) =>
      route.fulfill({ json: current(), headers: cors }),
    );
    // A connection save keeps its Send notes, as the local API does.
    await page.route(
      `${apiUrl}/api/plugins/${plugin.id}/connections`,
      async (route) => {
        const { values } = route.request().postDataJSON() as {
          values: { sendNotes?: boolean };
        };
        remotes.get(page)!.sendNotes = values.sendNotes === true;
        await route.fulfill({
          json: {
            overview: current(),
            connection: current().connectionGroups[0]!.connections[0],
          },
          headers: cors,
        });
      },
    );
    await page.route(
      `${apiUrl}/api/plugins/${plugin.id}/connections/${CONNECTION}/sync-time-entries`,
      async (route) => {
        const remote = remotes.get(page)!;
        const request = route.request().postDataJSON() as TimeSyncRequest;
        if (remote.failNextChange && request.changes.length > 0) {
          const error = remote.failNextChange;
          remote.failNextChange = undefined;
          await route.fulfill({ status: 502, json: { error }, headers: cors });
          return;
        }
        const answer = runExampleTimeSyncRound(remote.key, request);
        if ("unchanged" in answer) {
          // As the route answers it: no connection summary.
          remote.unchangedChecks += 1;
          await route.fulfill({ json: answer, headers: cors });
          return;
        }
        await route.fulfill({
          json: {
            connection: current().connectionGroups[0]!.connections[0],
            ...answer,
          },
          headers: cors,
        });
      },
    );
  },
);

Given(
  "the planner fails the next round that brings a change with {string}",
  async ({ page }, message: string) => {
    remotes.get(page)!.failNextChange = message;
  },
);

/** Logs `hours` on the task today in the Day view, with a note when given. */
async function logToday(
  page: Page,
  hours: string,
  task: string,
  note?: string,
) {
  await page.goto(`/time/${today()}?view=day`);
  await page.getByRole("button", { name: "Create time entry" }).click();
  const editor = timeEntryEditor(page);
  await editor.getByRole("button", { name: "Project or task" }).click();
  await page.getByPlaceholder("Search projects and tasks...").fill(task);
  await page.locator("[cmdk-item]").filter({ hasText: task }).first().click();
  await editor.getByRole("textbox", { name: "Hours", exact: true }).fill(hours);
  if (note) {
    await editor.getByRole("textbox", { name: "Note", exact: true }).fill(note);
  }
  await editor.getByRole("button", { name: "Create entry" }).click();
  await expect(
    page.locator(".time-entry-row").filter({ hasText: task }),
  ).toContainText(hours);
}

When(
  "I log {string} on {string} today",
  async ({ page }, hours: string, task: string) => {
    await logToday(page, hours, task);
  },
);

When(
  "I log {string} on {string} today with the note {string}",
  async ({ page }, hours: string, task: string, note: string) => {
    await logToday(page, hours, task, note);
  },
);

When(
  "I change today's {string} entry to {string} hours",
  async ({ page }, task: string, hours: string) => {
    await page.goto(`/time/${today()}?view=day`);
    const row = page.locator(".time-entry-row").filter({ hasText: task });
    await row.dblclick();
    await timeEntryEditor(page)
      .getByRole("textbox", { name: "Hours", exact: true })
      .fill(hours);
    await timeEntryEditor(page).getByRole("button", { name: "Save" }).click();
    await expect(row).toContainText(hours);
  },
);

When("I delete today's {string} entry", async ({ page }, task: string) => {
  await page.goto(`/time/${today()}?view=day`);
  await page
    .locator(".time-entry-row")
    .filter({ hasText: task })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(
    page.locator(".time-entry-row").filter({ hasText: task }),
  ).toHaveCount(0);
});

Then(
  "the planner holds {int} minutes on {string} today",
  async ({ page }, minutes: number, task: string) => {
    // A round goes 2 seconds after the change, or after the 5 second wait
    // that follows a failed one.
    await expect
      .poll(
        () =>
          remoteEntries(page).map((entry) => ({
            localDate: entry.localDate,
            minutes: entry.minutes,
            taskName: entry.taskName,
            projectRemoteId: entry.projectRemoteId,
          })),
        { timeout: 15_000 },
      )
      .toEqual([
        {
          localDate: today(),
          minutes,
          taskName: task,
          projectRemoteId: "ACME-SUP",
        },
      ]);
  },
);

/** Picks a task in the open entry editor, then presses Start. */
async function startOn(page: Page, task: string) {
  const editor = timeEntryEditor(page);
  await editor.getByRole("button", { name: "Project or task" }).click();
  await page.getByPlaceholder("Search projects and tasks...").fill(task);
  await page.locator("[cmdk-item]").filter({ hasText: task }).first().click();
  await editor.getByRole("button", { name: "Start", exact: true }).click();
  await expect(runningEntryCard(page)).toContainText(task);
}

/** The sidebar's card of the running entry. */
function runningEntryCard(page: Page) {
  return page
    .getByRole("navigation", { name: "Primary navigation" })
    .getByRole("region", { name: "Running entry" });
}

When("I start an entry on {string}", async ({ page }, task: string) => {
  await page.goto(`/time/${today()}?view=day`);
  await page.getByRole("button", { name: "Create time entry" }).click();
  await startOn(page, task);
});

// Start on a new entry while another runs: the first is saved, and the new
// one starts at the same instant.
When("I switch to {string}", async ({ page }, task: string) => {
  await page.getByRole("button", { name: "Create time entry" }).first().click();
  await startOn(page, task);
});

When("I stop the running entry", async ({ page }) => {
  await runningEntryCard(page)
    .getByRole("button", { name: "Stop", exact: true })
    .click();
  await expect(runningEntryCard(page)).toHaveCount(0);
});

When("{int} minute(s) pass(es)", async ({ page }, minutes: number) => {
  // Fires the check that falls due meanwhile, once.
  await page.clock.fastForward(minutes * 60_000);
});

/**
 * Waits until the planner holds one entry on `task` as `expected`, and
 * checks it is the entry the planner first gave that task: a stop arrives
 * as the same entry, not a delete and a new one.
 */
async function expectRemoteEntry(
  page: Page,
  task: string,
  expected: { running: boolean; minutes?: number },
) {
  const remote = remotes.get(page)!;
  await expect
    .poll(
      () =>
        remoteEntries(page)
          .filter((entry) => entry.taskName === task)
          .map((entry) => ({
            localDate: entry.localDate,
            running: entry.running,
            counting: entry.countingSince !== undefined,
            ...(expected.minutes === undefined
              ? {}
              : { minutes: entry.minutes }),
          })),
      { timeout: 15_000 },
    )
    .toEqual([
      {
        localDate: today(),
        running: expected.running,
        counting: expected.running,
        ...(expected.minutes === undefined
          ? {}
          : { minutes: expected.minutes }),
      },
    ]);
  const [entry] = remoteEntries(page).filter(
    (candidate) => candidate.taskName === task,
  );
  if (!remote.firstIds.has(task)) remote.firstIds.set(task, entry!.remoteId);
  expect(entry!.remoteId).toBe(remote.firstIds.get(task));
}

Then("the planner shows {string} running", async ({ page }, task: string) => {
  await expectRemoteEntry(page, task, { running: true });
});

Then(
  "the planner shows {string} running for {int} minute(s)",
  async ({ page }, task: string, minutes: number) => {
    await expectRemoteEntry(page, task, { running: true, minutes });
  },
);

Then(
  "the planner shows {string} stopped at {int} minute(s), as the entry it showed running",
  async ({ page }, task: string, minutes: number) => {
    expect(remotes.get(page)!.firstIds.has(task)).toBe(true);
    await expectRemoteEntry(page, task, { running: false, minutes });
  },
);

Then("the planner holds no entry", async ({ page }) => {
  await expect.poll(() => remoteEntries(page), { timeout: 15_000 }).toEqual([]);
});

Then(
  "an error toast {string} says {string}",
  async ({ page }, title: string, text: string) => {
    const toasts = page.getByRole("region", { name: "Notifications" });
    await expect(toasts.getByText(title, { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await expect(toasts.getByText(text, { exact: true })).toBeVisible();
  },
);

/** Logs an entry in the page's fake remote as another tool would. */
async function logElsewhere(
  page: Page,
  minutes: number,
  taskName: string,
  projectRemoteId: string,
) {
  const remote = remotes.get(page)!;
  remote.loggedId = logExampleRemoteEntry(remote.key, {
    localDate: today(),
    minutes,
    projectRemoteId,
    taskName,
  }).remoteId;
}

Given(
  "another tool logged {int} minutes on {string} today in the planner",
  async ({ page }, minutes: number, task: string) => {
    await logElsewhere(page, minutes, task, "ACME-SUP");
  },
);

Given(
  "another tool logged {int} minutes on {string} of project {string} today in the planner",
  async ({ page }, minutes: number, task: string, project: string) => {
    await logElsewhere(page, minutes, task, project);
  },
);

When(
  "another tool changes that entry in the planner to {int} minutes",
  async ({ page }, minutes: number) => {
    const remote = remotes.get(page)!;
    editExampleRemoteEntry(remote.key, remote.loggedId!, { minutes });
  },
);

When(
  "another tool changes the planner's {string} entry to {int} minutes",
  async ({ page }, task: string, minutes: number) => {
    const entry = remoteEntries(page).find(
      (candidate) => candidate.taskName === task,
    );
    expect(entry).toBeDefined();
    editExampleRemoteEntry(remotes.get(page)!.key, entry!.remoteId, {
      minutes,
    });
  },
);

When("another tool deletes that entry in the planner", async ({ page }) => {
  const remote = remotes.get(page)!;
  deleteExampleRemoteEntry(remote.key, remote.loggedId!);
});

When(
  "another tool starts a timer on {string} in the planner",
  async ({ page }, task: string) => {
    // Now on the page's clock, which Ajour counts by and the steps move.
    const now = await page.evaluate(() => Date.now());
    startExampleRemoteTimer(remotes.get(page)!.key, {
      localDate: today(),
      projectRemoteId: "ACME-SUP",
      taskName: task,
      countingSince: new Date(now).toISOString(),
    });
  },
);

When("another tool stops the timer in the planner", async ({ page }) => {
  // Now on the page's clock, which Ajour counts by and the steps move.
  const now = await page.evaluate(() => Date.now());
  stopExampleRemoteTimer(remotes.get(page)!.key, new Date(now).toISOString());
});

Then("no entry runs in Ajour within seconds", async ({ page }) => {
  // No step moves the clock: a check, every 5 seconds, brings the stop.
  await expect(runningEntryCard(page)).toHaveCount(0, { timeout: 12_000 });
});

/** Ajour's saved state, as the page keeps it. */
function savedState(page: Page) {
  return page.evaluate(() => localStorage.getItem("ajour.local-state.v2"));
}

/** Waits until the fake remote has answered `count` more checks unchanged. */
async function unchangedChecks(page: Page, count: number) {
  const remote = remotes.get(page)!;
  const target = remote.unchangedChecks + count;
  await expect
    .poll(() => remote.unchangedChecks, { timeout: 20_000 })
    .toBeGreaterThanOrEqual(target);
}

When(
  "the planner answers {int} checks unchanged",
  async ({ page }, count: number) => {
    // The first unchanged answer means Ajour kept the last full one.
    await unchangedChecks(page, 1);
    remotes.get(page)!.stateBeforeChecks = await savedState(page);
    await unchangedChecks(page, count);
  },
);

Then(
  "Ajour's saved state did not change during those checks",
  async ({ page }) => {
    const before = remotes.get(page)!.stateBeforeChecks;
    expect(before).toEqual(expect.any(String));
    expect(await savedState(page)).toBe(before);
  },
);

/**
 * Sends a change to the page's fake remote as another Ajour on the same
 * planner would, such as one on the user's other machine (#853): through
 * the plugin, with its own sync key as the client reference.
 */
function sendAsAnotherAjour(
  page: Page,
  syncKey: string,
  values: TimeSyncEntryValues,
) {
  runExampleTimeSyncRound(remotes.get(page)!.key, {
    from: today(),
    to: today(),
    timeZone: "UTC",
    changes: [{ kind: "upsert", syncKey, values }],
  });
}

const OTHER_AJOUR_TIMER = "timer_on-the-other-machine";

Given(
  "another Ajour logged {int} minutes on {string} today in the planner",
  async ({ page }, minutes: number, task: string) => {
    sendAsAnotherAjour(page, "timesheet_entry_on-the-other-machine", {
      localDate: today(),
      minutes,
      running: false,
      projectRemoteId: "ACME-SUP",
      taskName: task,
    });
  },
);

When(
  "another Ajour starts a timer on {string} in the planner",
  async ({ page }, task: string) => {
    const now = await page.evaluate(() => Date.now());
    remotes.get(page)!.otherAjourTimer = task;
    sendAsAnotherAjour(page, OTHER_AJOUR_TIMER, {
      localDate: today(),
      minutes: 0,
      running: true,
      countingSince: new Date(now).toISOString(),
      projectRemoteId: "ACME-SUP",
      taskName: task,
    });
  },
);

When(
  "another Ajour stops its timer in the planner at {int} minutes",
  async ({ page }, minutes: number) => {
    sendAsAnotherAjour(page, OTHER_AJOUR_TIMER, {
      localDate: today(),
      minutes,
      running: false,
      projectRemoteId: "ACME-SUP",
      taskName: remotes.get(page)!.otherAjourTimer!,
    });
  },
);

Then("the running entry is on {string}", async ({ page }, task: string) => {
  await expect(runningEntryCard(page)).toContainText(task, {
    timeout: 15_000,
  });
});

When("I open today in the Day view", async ({ page }) => {
  await page.goto(`/time/${today()}?view=day`);
});

When("I open this week's Commit page", async ({ page }) => {
  const now = new Date();
  // Back to Monday: getDay() counts Sunday as 0.
  now.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  const monday = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
  await page.goto(`/time/${monday}/commit`);
});

When("I open Sync review", async ({ page }) => {
  await page.goto("/settings/sync-review");
});

When("a minute passes", async ({ page }) => {
  // The runner has the plugins overview, and so its checks, once the page
  // is quiet.
  await page.waitForLoadState("networkidle");
  await page.clock.fastForward("01:00");
});

Then(
  "today's {string} entry shows {string}",
  async ({ page }, task: string, hours: string) => {
    await expect(
      page.locator(".time-entry-row").filter({ hasText: task }),
    ).toContainText(hours);
  },
);

Then("the Day view shows no {string} entry", async ({ page }, task: string) => {
  await expect(
    page.locator(".time-entry-row").filter({ hasText: task }),
  ).toHaveCount(0);
});

Then(
  "Sync review holds {string} on {string} for {string}, because {string}",
  async (
    { page },
    task: string,
    project: string,
    hours: string,
    reason: string,
  ) => {
    const held = page
      .getByRole("region", { name: "Time entries held from Planner" })
      .locator("[data-held-time-entry]");
    await expect(held).toHaveCount(1);
    await expect(held).toContainText(task);
    await expect(held).toContainText(project);
    await expect(held).toContainText(hours);
    await expect(held).toContainText(reason);
  },
);

Given(
  "I have a local project {string} with a task {string}",
  async ({ page }, projectName: string, taskName: string) => {
    // After the time sync fixture's own script, once per test.
    await page.addInitScript(
      ({ projectName, taskName }) => {
        if (sessionStorage.getItem("time-sync-local-project")) return;
        sessionStorage.setItem("time-sync-local-project", "true");
        const state = JSON.parse(
          localStorage.getItem("ajour.local-state.v2") ?? "{}",
        );
        state.projects = [
          ...(state.projects ?? []),
          {
            _id: "home",
            name: projectName,
            color: "#654321",
            icon: { kind: "preset", name: "dot" },
            status: "active",
            tasks: [
              {
                _id: "tinkering",
                name: taskName,
                status: "active",
                createdAt: 1,
              },
            ],
          },
        ];
        localStorage.setItem("ajour.local-state.v2", JSON.stringify(state));
      },
      { projectName, taskName },
    );
  },
);

Given(
  "the local project also has a task {string}",
  async ({ page }, taskName: string) => {
    // After the local project's own script, once per test.
    await page.addInitScript(
      ({ taskName }) => {
        if (sessionStorage.getItem("time-sync-local-task")) return;
        sessionStorage.setItem("time-sync-local-task", "true");
        const state = JSON.parse(
          localStorage.getItem("ajour.local-state.v2") ?? "{}",
        );
        const home = state.projects.find(
          (project: { _id: string }) => project._id === "home",
        );
        home.tasks.push({
          _id: taskName.toLowerCase(),
          name: taskName,
          status: "active",
          createdAt: 2,
        });
        localStorage.setItem("ajour.local-state.v2", JSON.stringify(state));
      },
      { taskName },
    );
  },
);

/** The open task editor. The project's toast is a dialog too. */
function taskEditor(page: Page) {
  return page.getByRole("dialog", { name: "Edit task" });
}

When("I edit the task {string}", async ({ page }, task: string) => {
  await page
    .getByRole("row")
    .filter({ hasText: task })
    .getByText(task, { exact: true })
    .dblclick();
  await expect(taskEditor(page)).toBeVisible();
});

/** A task's time sync field in the open task editor. */
function taskTargetPicker(page: Page, label: string) {
  return taskEditor(page).getByRole("combobox", { name: label, exact: true });
}

Then(
  "the task's {string} field says {string}",
  async ({ page }, label: string, value: string) => {
    const picker = taskTargetPicker(page, label);
    await expect(picker).toHaveValue("");
    await expect(picker).toHaveAttribute("placeholder", value);
  },
);

When(
  "I pick {string} for the task's {string} field and save",
  async ({ page }, choice: string, label: string) => {
    await taskTargetPicker(page, label).click();
    await page.getByRole("option", { name: choice, exact: true }).click();
    await expect(taskTargetPicker(page, label)).toHaveValue(choice);
    await taskEditor(page).getByRole("button", { name: "Save" }).click();
    await expect(taskEditor(page)).toHaveCount(0);
  },
);

Then(
  "the planner holds {int} minutes on {string} and {int} minutes on {string} today",
  async (
    { page },
    firstMinutes: number,
    firstTask: string,
    secondMinutes: number,
    secondTask: string,
  ) => {
    await expect
      .poll(
        () =>
          remoteEntries(page)
            .map((entry) => ({
              localDate: entry.localDate,
              minutes: entry.minutes,
              taskName: entry.taskName,
              projectRemoteId: entry.projectRemoteId,
            }))
            .sort((left, right) => right.minutes - left.minutes),
        { timeout: 15_000 },
      )
      .toEqual(
        [
          { minutes: firstMinutes, taskName: firstTask },
          { minutes: secondMinutes, taskName: secondTask },
        ]
          .sort((left, right) => right.minutes - left.minutes)
          .map((expected) => ({
            localDate: today(),
            ...expected,
            projectRemoteId: "ACME-SUP",
          })),
      );
  },
);

/** A time sync target row's picker on the open project page. */
function targetPicker(page: Page, label: string) {
  return page
    .getByRole("region", { name: "Properties" })
    .getByRole("combobox", { name: label, exact: true });
}

Then(
  "the project's {string} row says {string}",
  async ({ page }, label: string, value: string) => {
    const picker = targetPicker(page, label);
    await expect(picker).toHaveValue("");
    await expect(picker).toHaveAttribute("placeholder", value);
  },
);

Then(
  "the example planner's Time entries switch says notes follow the Send notes switch",
  async ({ page }) => {
    await expect(
      page.getByText(
        "Keep a live copy of your time entries there, both ways. Notes follow each connection's Send notes switch.",
        { exact: true },
      ),
    ).toBeVisible();
  },
);

When("I turn on Send notes for the planner's connection", async ({ page }) => {
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const sendNotes = page.getByRole("switch", { name: "Send notes" });
  await expect(sendNotes).not.toBeChecked();
  await sendNotes.click();
  await page
    .getByRole("button", { name: "Update connection", exact: true })
    .click();
  await expect.poll(() => remotes.get(page)!.sendNotes).toBe(true);
});

Then(
  "the planner holds the description {string} on {string} today",
  async ({ page }, note: string, task: string) => {
    await expect
      .poll(
        () =>
          remoteEntries(page).map((entry) => ({
            localDate: entry.localDate,
            taskName: entry.taskName,
            note: entry.note,
          })),
        { timeout: 15_000 },
      )
      .toEqual([{ localDate: today(), taskName: task, note }]);
  },
);

When(
  "I pick {string} for the project's {string} row",
  async ({ page }, choice: string, label: string) => {
    await targetPicker(page, label).click();
    await page.getByRole("option", { name: choice, exact: true }).click();
    await expect(targetPicker(page, label)).toHaveValue(choice);
  },
);

Then(
  "today's {string} entry is on {string}",
  async ({ page }, task: string, project: string) => {
    await page.goto(`/time/${today()}?view=day`);
    await expect(
      page.locator(".time-entry-row").filter({ hasText: task }),
    ).toContainText(project);
  },
);

When(
  "another tool changes the description of the planner's {string} entry to {string}",
  async ({ page }, task: string, note: string) => {
    const entry = remoteEntries(page).find(
      (candidate) => candidate.taskName === task,
    );
    expect(entry).toBeDefined();
    editExampleRemoteEntry(remotes.get(page)!.key, entry!.remoteId, { note });
  },
);
