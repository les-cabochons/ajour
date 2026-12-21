import { expect, type Page, type Route } from "@playwright/test";
import { createBdd } from "playwright-bdd";

const { Given, When, Then } = createBdd();
const apiUrl = "http://127.0.0.1:8787";
const cors = { "access-control-allow-origin": "*" };

interface StoredTask {
  id: string;
  name: string;
  prompt: string;
  time: string;
  days: number[];
  timeZone: string;
  enabled: boolean;
  browser: boolean;
  createdBy: string;
  createdAt: number;
  activeFrom: number;
  lastRun?: Record<string, unknown>;
}

interface TasksMock {
  tasks: StoredTask[];
  /** Bodies of the `POST /api/agent-runs` requests. */
  chatRequests: { chat: string; message: string }[];
}

let mock: TasksMock;

const fulfill = (route: Route, json: unknown, status = 200) =>
  route.fulfill({ status, json, headers: cors });

/**
 * Stubs the desktop bridge and the local API's scheduled task routes, which
 * keep the tasks as the real ones do, and the agent run the window starts.
 */
async function mockScheduledTasks(page: Page): Promise<TasksMock> {
  const state: TasksMock = { tasks: [], chatRequests: [] };
  await page.addInitScript(() => {
    window.ajourDesktop = {
      bootstrapLocalState: null,
      runtime: {
        automaticUpdatesEnabled: false,
        developmentBuild: false,
        platform: "win32",
        version: "0.1.0",
      },
    } as unknown as typeof window.ajourDesktop;
  });
  await page.route(`${apiUrl}/api/scheduled-tasks**`, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      return route.fulfill({
        status: 204,
        headers: {
          ...cors,
          "access-control-allow-headers": "*",
          "access-control-allow-methods": "*",
        },
      });
    }
    const path = new URL(request.url()).pathname;
    if (path === "/api/scheduled-tasks" && request.method() === "GET") {
      return fulfill(route, state.tasks);
    }
    if (path === "/api/scheduled-tasks" && request.method() === "POST") {
      const input = request.postDataJSON() as Partial<StoredTask>;
      const task = {
        ...input,
        id: `task-${state.tasks.length + 1}`,
        enabled: true,
        browser: false,
        createdBy: "settings",
        createdAt: Date.now(),
        activeFrom: Date.now(),
      } as StoredTask;
      state.tasks.push(task);
      return fulfill(route, task, 201);
    }
    const [, , , id, , end] = path.split("/");
    const task = state.tasks.find((candidate) => candidate.id === id);
    if (!task) return fulfill(route, { error: "Not found" }, 404);
    const body = request.postDataJSON() as Record<string, unknown>;
    task.lastRun = end
      ? { ...task.lastRun, ...body, at: Date.now() }
      : { ...body, at: Date.now() };
    return fulfill(route, task);
  });
  await page.route(`${apiUrl}/api/agent-runs`, async (route) => {
    const body = route.request().postDataJSON() as {
      chat: string;
      message: string;
    };
    state.chatRequests.push(body);
    return fulfill(
      route,
      {
        id: "turn-1",
        conversationId: "conv-1",
        task: "timesheet.chat",
        chat: body.chat,
        state: "running",
      },
      201,
    );
  });
  return state;
}

const rowOf = (page: Page, name: string) =>
  page
    .getByRole("list", { name: "Scheduled tasks" })
    .getByRole("listitem")
    .filter({ hasText: name });

Given("the desktop app keeps my scheduled tasks", async ({ page }) => {
  mock = await mockScheduledTasks(page);
});

When(
  "I open Settings › Scheduled tasks at {int} pixels wide",
  async ({ page }, width: number) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/settings/scheduled-tasks");
    await expect(
      page.getByRole("heading", { name: "Scheduled tasks" }),
    ).toBeVisible();
  },
);

When(
  "I add the scheduled task {string} at {string} with the prompt {string} using only the keyboard",
  async ({ page }, name: string, time: string, prompt: string) => {
    await page.getByRole("button", { name: "Add scheduled task" }).focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Add scheduled task" });
    await expect(dialog).toBeVisible();
    // Name, then Prompt, then Time, in tab order; Enter in Time saves.
    await dialog.getByLabel("Name").focus();
    await page.keyboard.type(name);
    await page.keyboard.press("Tab");
    await page.keyboard.type(prompt);
    await page.keyboard.press("Tab");
    await expect(dialog.getByLabel("Time", { exact: true })).toBeFocused();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(time);
    await page.keyboard.press("Enter");
  },
);

When(
  "I add the scheduled task {string} with the prompt {string} picking {string} from the time list",
  async ({ page }, name: string, prompt: string, time: string) => {
    await page.getByRole("button", { name: "Add scheduled task" }).click();
    const dialog = page.getByRole("dialog", { name: "Add scheduled task" });
    await dialog.getByLabel("Name").fill(name);
    await dialog.getByLabel("Prompt").fill(prompt);
    // A click opens the list on the task's time, inside the window (#1045).
    await dialog.getByLabel("Time", { exact: true }).click();
    const list = page.getByRole("listbox", { name: "Times" });
    await expect(list).toBeVisible();
    await expect(list.getByRole("option", { name: "18:00" })).toBeInViewport();
    const box = (await list.boundingBox())!;
    const viewport = page.viewportSize()!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    // Escape closes the list and leaves the dialog open.
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(dialog).toBeVisible();
    // An arrow opens the list again on 18:00, the next ones walk it, and
    // Enter picks.
    await page.keyboard.press("ArrowDown");
    // From 18:00, every 30 minutes: two steps down is 19:00.
    expect(time).toBe("19:00");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(list).toHaveCount(0);
    await expect(dialog.getByLabel("Time", { exact: true })).toHaveValue(time);
    // With the list closed, Enter saves.
    await page.keyboard.press("Enter");
  },
);

Then(
  "the list shows {string} as {string}",
  async ({ page }, name: string, schedule: string) => {
    await expect(rowOf(page, name)).toContainText(schedule);
    await expect(
      page.getByRole("dialog", { name: "Add scheduled task" }),
    ).toHaveCount(0);
    expect(mock.tasks.map((task) => task.name)).toEqual([name]);
  },
);

When("I run {string} now", async ({ page }, name: string) => {
  await rowOf(page, name).getByRole("button", { name: "Run now" }).click();
});

Then("the agent was asked {string}", async ({}, prompt: string) => {
  await expect
    .poll(() => mock.chatRequests.map((r) => r.message))
    .toEqual([prompt]);
});

Then(
  "the {string} row says its last run is {string}",
  async ({ page }, name: string, run: string) => {
    await expect(rowOf(page, name)).toContainText(`Last run: ${run}`);
  },
);

When("I open the chat of {string}", async ({ page }, name: string) => {
  await rowOf(page, name).getByRole("button", { name: "Open chat" }).click();
});

Then(
  "the agent panel shows the chat of {string}",
  async ({ page }, name: string) => {
    // The panel is a side column on a wide window and a dialog on a phone:
    // its title heading is the chat's name in both.
    await expect(
      page.getByRole("heading", {
        name: new RegExp(`^${name} · [A-Z][a-z]{2} \\d{1,2}$`),
      }),
    ).toBeVisible();
  },
);

Then("nothing scrolls sideways", async ({ page }) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

Then("the time field says {string}", async ({ page }, message: string) => {
  const dialog = page.getByRole("dialog", { name: "Add scheduled task" });
  const time = dialog.getByLabel("Time", { exact: true });
  await expect(time).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByText(message, { exact: true })).toBeVisible();
  expect(mock.tasks).toEqual([]);
});

Then("the time field has focus", async ({ page }) => {
  await expect(
    page
      .getByRole("dialog", { name: "Add scheduled task" })
      .getByLabel("Time", { exact: true }),
  ).toBeFocused();
});
