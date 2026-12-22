import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  addScheduledTask,
  removeScheduledTask,
  restoreScheduledTask,
} from "./scheduled-tasks.ts";
import type { ScheduledTask } from "../../../packages/shared/scheduled-tasks.ts";
import {
  apiRequest,
  startLocalApi,
  TEST_ORIGIN,
} from "./test-support/local-api.ts";
import { windowTokenHeader } from "./test-support/window-token.ts";

/*
 * Settings › Scheduled tasks through the local API (#1021, #1022): the
 * records survive a restart, and each time of a task is claimed once,
 * whichever window asks, so it never runs twice. Its events name the task
 * by id, never by its name or prompt (ADR 0011).
 */

const cleanUps: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanUp of cleanUps.splice(0).reverse()) await cleanUp();
});

const INPUT = {
  name: "Daily commits",
  prompt: "Turn today's commits into entries.",
  time: "18:00",
  days: [1, 2, 3, 4, 5],
  timeZone: "America/Montreal",
};

async function start(statePath?: string) {
  const api = await startLocalApi(statePath ? { statePath } : {});
  cleanUps.push(api.stop);
  return api;
}

async function remove(baseUrl: string, pathname: string) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: "DELETE",
    headers: { ...windowTokenHeader, Origin: TEST_ORIGIN },
  });
  return { status: response.status, body: (await response.json()) as any };
}

const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

describe("scheduled task records", () => {
  it("adds a task on, keeps it across a restart, changes and removes it, and names it by id only in events", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ajour-scheduled-"));
    cleanUps.push(() => rm(root, { recursive: true, force: true }));
    const statePath = path.join(root, "state.json");
    const first = await start(statePath);

    const added = await apiRequest(first.baseUrl, "/api/scheduled-tasks", {
      ...INPUT,
      days: [5, 1, 3, 2, 4, 1],
    });

    expect(added.status).toBe(201);
    const task = added.body as ScheduledTask;
    expect(task).toMatchObject({
      ...INPUT,
      enabled: true,
      browser: false,
      createdBy: "settings",
    });
    expect(task.activeFrom).toBe(task.createdAt);
    expect(task).not.toHaveProperty("lastRun");
    await first.stop();
    cleanUps.pop();

    const second = await start(statePath);
    expect(
      (await apiRequest(second.baseUrl, "/api/scheduled-tasks")).body,
    ).toEqual([task]);

    const turnedOff = await apiRequest(
      second.baseUrl,
      `/api/scheduled-tasks/${task.id}`,
      { enabled: false },
    );
    expect(turnedOff.body).toMatchObject({ enabled: false, time: "18:00" });
    const turnedOn = await apiRequest(
      second.baseUrl,
      `/api/scheduled-tasks/${task.id}`,
      { enabled: true, time: "17:30" },
    );
    // Its times count from now: one it passed while off is never skipped.
    expect(turnedOn.body.activeFrom).toBeGreaterThan(task.activeFrom);
    expect(turnedOn.body).toMatchObject({ enabled: true, time: "17:30" });

    const removed = await remove(
      second.baseUrl,
      `/api/scheduled-tasks/${task.id}`,
    );
    expect(removed).toEqual({ status: 200, body: [] });
    expect(
      (await remove(second.baseUrl, `/api/scheduled-tasks/${task.id}`)).status,
    ).toBe(404);

    const events = [...first.events, ...second.events].filter((event) =>
      event.name.startsWith("scheduled_task."),
    );
    expect(events.map((event) => event.name)).toEqual([
      "scheduled_task.add",
      "scheduled_task.list",
      "scheduled_task.update",
      "scheduled_task.update",
      "scheduled_task.remove",
      "scheduled_task.remove",
    ]);
    expect(events[0]).toMatchObject({
      kind: "request",
      outcome: "ok",
      scheduled_task: { id: task.id },
    });
    expect(events[1]).toMatchObject({ scheduled_task: { count: 1 } });
    expect(events[2]).toMatchObject({
      scheduled_task: { id: task.id, enabled: false },
    });
    expect(events[5]).toMatchObject({
      outcome: "refused",
      outcome_reason: "not_found",
    });
    const written = JSON.stringify(events);
    expect(written).not.toContain(INPUT.name);
    expect(written).not.toContain(INPUT.prompt);
  });

  it("keeps a task's times counting from when they were set when only its name or prompt change", async () => {
    const api = await start();
    const added = (await apiRequest(api.baseUrl, "/api/scheduled-tasks", INPUT))
      .body as ScheduledTask;
    await new Promise((resolve) => setTimeout(resolve, 5));

    const renamed = await apiRequest(
      api.baseUrl,
      `/api/scheduled-tasks/${added.id}`,
      {
        name: "Evening commits",
        prompt: "Something else.",
        time: INPUT.time,
        days: INPUT.days,
        timeZone: INPUT.timeZone,
      },
    );
    expect(renamed.body).toMatchObject({
      name: "Evening commits",
      timeZone: INPUT.timeZone,
      activeFrom: added.activeFrom,
    });

    const moved = await apiRequest(
      api.baseUrl,
      `/api/scheduled-tasks/${added.id}`,
      { timeZone: "Europe/Paris" },
    );
    expect(moved.body.activeFrom).toBeGreaterThan(added.activeFrom);
  });

  it("keeps the missed times a task runs, and a change of them or null starts its times from now (#1158)", async () => {
    const api = await start();
    const added = (
      await apiRequest(api.baseUrl, "/api/scheduled-tasks", {
        ...INPUT,
        catchUp: { runs: 1, days: 7 },
      })
    ).body as ScheduledTask;
    expect(added.catchUp).toEqual({ runs: 1, days: 7 });
    await new Promise((resolve) => setTimeout(resolve, 5));

    const more = await apiRequest(
      api.baseUrl,
      `/api/scheduled-tasks/${added.id}`,
      { catchUp: { runs: 3, days: 7 } },
    );
    expect(more.body.catchUp).toEqual({ runs: 3, days: 7 });
    expect(more.body.activeFrom).toBeGreaterThan(added.activeFrom);
    await new Promise((resolve) => setTimeout(resolve, 5));

    const skips = await apiRequest(
      api.baseUrl,
      `/api/scheduled-tasks/${added.id}`,
      { catchUp: null },
    );
    expect(skips.body.catchUp).toBeUndefined();
    expect(skips.body.activeFrom).toBeGreaterThan(more.body.activeFrom);

    for (const catchUp of [
      { runs: 0, days: 7 },
      { runs: 1, days: 31 },
    ]) {
      expect(
        (
          await apiRequest(api.baseUrl, `/api/scheduled-tasks/${added.id}`, {
            catchUp,
          })
        ).status,
      ).toBe(400);
    }
  });

  it("keeps Use the browser and the desktop app a task reads, and a change of null takes the app away (#1025)", async () => {
    const api = await start();
    const capture = {
      window: "Calendar",
      app: "Outlook",
      launch: "C:\\Program Files\\Microsoft Office\\OUTLOOK.EXE",
    };
    const added = (
      await apiRequest(api.baseUrl, "/api/scheduled-tasks", {
        ...INPUT,
        browser: true,
        capture,
      })
    ).body as ScheduledTask;
    expect(added).toMatchObject({ browser: true, capture });

    const plain = (await apiRequest(api.baseUrl, "/api/scheduled-tasks", INPUT))
      .body as ScheduledTask;
    expect(plain.browser).toBe(false);
    expect(plain.capture).toBeUndefined();

    const kept = await apiRequest(
      api.baseUrl,
      `/api/scheduled-tasks/${added.id}`,
      { browser: false },
    );
    expect(kept.body).toMatchObject({ browser: false, capture });
    const without = await apiRequest(
      api.baseUrl,
      `/api/scheduled-tasks/${added.id}`,
      { capture: null },
    );
    expect(without.body.capture).toBeUndefined();
    expect(
      (
        await apiRequest(api.baseUrl, `/api/scheduled-tasks/${added.id}`, {
          capture: { window: " " },
        })
      ).status,
    ).toBe(400);
  });

  it("keeps the keys a task presses first in their one form, and refuses one it can't press (#1046)", async () => {
    const api = await start();
    const added = (
      await apiRequest(api.baseUrl, "/api/scheduled-tasks", {
        ...INPUT,
        capture: { window: "Calendar", app: "Outlook", keys: ["ctrl + 2"] },
      })
    ).body as ScheduledTask;
    expect(added.capture).toEqual({
      window: "Calendar",
      app: "Outlook",
      keys: ["Ctrl+2"],
    });

    for (const keys of [
      ["Enter"],
      ["Ctrl+Q+W"],
      [],
      ["1", "2", "3", "4", "5", "6"],
    ]) {
      const refused = await apiRequest(
        api.baseUrl,
        `/api/scheduled-tasks/${added.id}`,
        { capture: { window: "Calendar", keys } },
      );
      expect(refused.status, JSON.stringify(keys)).toBe(400);
    }
    const kept = (await apiRequest(api.baseUrl, "/api/scheduled-tasks"))
      .body as ScheduledTask[];
    expect(kept[0]!.capture?.keys).toEqual(["Ctrl+2"]);
  });

  it("keeps the keys a task presses after in their one form, and refuses one it can't press (#1046)", async () => {
    const api = await start();
    const added = (
      await apiRequest(api.baseUrl, "/api/scheduled-tasks", {
        ...INPUT,
        capture: {
          window: "Calendar",
          app: "Outlook",
          keys: ["Ctrl+2"],
          keysAfter: ["ctrl + 1"],
        },
      })
    ).body as ScheduledTask;
    expect(added.capture).toEqual({
      window: "Calendar",
      app: "Outlook",
      keys: ["Ctrl+2"],
      keysAfter: ["Ctrl+1"],
    });

    for (const keysAfter of [
      ["Enter"],
      ["Delete"],
      ["Ctrl+Q+W"],
      [],
      ["1", "2", "3", "4", "5", "6"],
    ]) {
      const refused = await apiRequest(
        api.baseUrl,
        `/api/scheduled-tasks/${added.id}`,
        { capture: { window: "Calendar", keysAfter } },
      );
      expect(refused.status, JSON.stringify(keysAfter)).toBe(400);
    }
    const kept = (await apiRequest(api.baseUrl, "/api/scheduled-tasks"))
      .body as ScheduledTask[];
    expect(kept[0]!.capture?.keysAfter).toEqual(["Ctrl+1"]);
  });

  it("refuses a time, days, a time zone or a prompt it can't run", async () => {
    const api = await start();
    for (const bad of [
      { time: "6pm" },
      { days: [] },
      { days: [7] },
      { timeZone: "Nowhere/Here" },
      { prompt: "x".repeat(8001) },
      { name: "x".repeat(81) },
    ]) {
      const refused = await apiRequest(api.baseUrl, "/api/scheduled-tasks", {
        ...INPUT,
        ...bad,
      });
      expect(refused.status, JSON.stringify(bad)).toBe(400);
    }
    expect(
      (await apiRequest(api.baseUrl, "/api/scheduled-tasks")).body,
    ).toEqual([]);
  });
});

describe("a scheduled task's runs", () => {
  async function withTask() {
    const api = await start();
    const task = (await apiRequest(api.baseUrl, "/api/scheduled-tasks", INPUT))
      .body as ScheduledTask;
    // Run now by default: a claim of a time the window found due says so.
    const claim = (body: object) =>
      apiRequest(api.baseUrl, `/api/scheduled-tasks/${task.id}/occurrences`, {
        kind: "now",
        ...body,
      });
    const end = (body: object) =>
      apiRequest(
        api.baseUrl,
        `/api/scheduled-tasks/${task.id}/occurrences/end`,
        body,
      );
    return { api, task, claim, end };
  }

  it("claims a time once, records how its run ended, and refuses that time or an earlier one again", async () => {
    const { api, task, claim, end } = await withTask();
    const occurrence = minutesAgo(2);

    const claimed = await claim({
      occurrence,
      outcome: "running",
      chat: "chat-1",
    });
    expect(claimed.status).toBe(200);
    expect(claimed.body.lastRun).toMatchObject({
      occurrence,
      outcome: "running",
      chat: "chat-1",
    });

    // A second window, or the same one after a restart, finds it taken.
    const again = await claim({ occurrence, outcome: "running" });
    expect(again.status).toBe(409);
    // While it goes, no other time of the task is claimed either.
    expect(
      (await claim({ occurrence: minutesAgo(1), outcome: "skipped" })).status,
    ).toBe(409);

    const ended = await end({
      occurrence,
      outcome: "done",
      summary: "6 entries",
    });
    expect(ended.status).toBe(200);
    expect(ended.body.lastRun).toEqual({
      occurrence,
      at: expect.any(Number),
      claimedAt: claimed.body.lastRun.at,
      outcome: "done",
      chat: "chat-1",
      summary: "6 entries",
    });
    // Only the run it claimed ends.
    expect((await end({ occurrence, outcome: "failed" })).status).toBe(409);
    expect(
      (await claim({ occurrence: minutesAgo(10), outcome: "running" })).status,
    ).toBe(409);

    const events = api.events.filter(
      (event) =>
        event.name === "scheduled_task.claim" ||
        event.name === "scheduled_task.end",
    );
    expect(events.map((event) => [event.name, event.outcome])).toEqual([
      ["scheduled_task.claim", "ok"],
      ["scheduled_task.claim", "refused"],
      ["scheduled_task.claim", "refused"],
      ["scheduled_task.end", "ok"],
      ["scheduled_task.end", "refused"],
      ["scheduled_task.claim", "refused"],
    ]);
    expect(events[0]).toMatchObject({
      scheduled_task: { id: task.id, outcome: "running" },
    });
    expect(events[1]).toMatchObject({ outcome_reason: "already_claimed" });
    expect(events[3]).toMatchObject({
      scheduled_task: { id: task.id, outcome: "done" },
    });
    expect(events[4]).toMatchObject({ outcome_reason: "not_running" });
    expect(JSON.stringify(events)).not.toContain("6 entries");
  });

  it("keeps when a run was claimed, so a run of a missed time stands for none after it (#1158)", async () => {
    const { claim, end } = await withTask();
    const yesterday = minutesAgo(24 * 60);

    const claimed = await claim({ occurrence: yesterday, outcome: "running" });
    expect(claimed.body.lastRun).toMatchObject({
      occurrence: yesterday,
      claimedAt: claimed.body.lastRun.at,
    });
    expect(claimed.body.lastRun.claimedAt).toBeGreaterThan(
      Date.parse(yesterday),
    );

    const ended = await end({ occurrence: yesterday, outcome: "done" });
    expect(ended.body.lastRun.claimedAt).toBe(claimed.body.lastRun.claimedAt);
    expect(ended.body.lastRun.at).toBeGreaterThanOrEqual(
      claimed.body.lastRun.claimedAt,
    );
  });

  it("records a missed time as skipped with its reason, and a later time can still run", async () => {
    const { claim } = await withTask();

    const skipped = await claim({
      occurrence: minutesAgo(60),
      outcome: "skipped",
      reason: "Ajour was closed",
    });

    expect(skipped.status).toBe(200);
    expect(skipped.body.lastRun).toMatchObject({
      outcome: "skipped",
      reason: "Ajour was closed",
    });
    expect(
      (await claim({ occurrence: minutesAgo(0), outcome: "running" })).status,
    ).toBe(200);
  });

  it("refuses a time still to come, and a task that isn't there", async () => {
    const { api, claim } = await withTask();

    const early = await claim({
      occurrence: new Date(Date.now() + 10 * 60_000).toISOString(),
      outcome: "running",
    });
    expect(early.status).toBe(400);
    expect(
      (
        await apiRequest(api.baseUrl, "/api/scheduled-tasks/gone/occurrences", {
          kind: "now",
          occurrence: minutesAgo(1),
          outcome: "running",
        })
      ).status,
    ).toBe(404);
    expect(
      api.events
        .filter((event) => event.name === "scheduled_task.claim")
        .map((event) => event.outcome_reason),
    ).toEqual(["not_due", "not_found"]);
  });

  it("refuses a scheduled claim once the task is off or its times changed, but not Run now", async () => {
    const { api, task, claim } = await withTask();
    const update = (body: object) =>
      apiRequest(api.baseUrl, `/api/scheduled-tasks/${task.id}`, body);
    const scheduled = (activeFrom: number | undefined, minutes: number) =>
      claim({
        kind: "scheduled",
        ...(activeFrom === undefined ? {} : { activeFrom }),
        occurrence: minutesAgo(minutes),
        outcome: "running",
      });

    // Another window turned it off after this one read it.
    const off = (await update({ enabled: false })).body as ScheduledTask;
    const refusedOff = await scheduled(task.activeFrom, 4);
    expect(refusedOff.status).toBe(409);
    expect(
      (await claim({ occurrence: minutesAgo(4), outcome: "skipped" })).status,
    ).toBe(200);

    // On again, and moved to 20:00: the old read no longer counts.
    const back = (await update({ enabled: true, time: "20:00" }))
      .body as ScheduledTask;
    expect(back.activeFrom).toBeGreaterThanOrEqual(off.activeFrom);
    expect((await scheduled(task.activeFrom, 3)).status).toBe(409);
    expect((await scheduled(undefined, 3)).status).toBe(409);
    expect((await scheduled(back.activeFrom, 3)).status).toBe(200);

    expect(
      api.events
        .filter((event) => event.name === "scheduled_task.claim")
        .map((event) => event.outcome_reason),
    ).toEqual(["disabled", undefined, "changed", "changed", undefined]);
  });
});

describe("Undo of a delete (#1023)", () => {
  it("puts the task back with its id and last run, counting its times from now", () => {
    const added = addScheduledTask(
      [],
      {
        name: INPUT.name,
        prompt: INPUT.prompt,
        time: INPUT.time,
        days: INPUT.days,
        timeZone: INPUT.timeZone,
      },
      { id: "task-1", now: 1_000, createdBy: "chat" },
    );
    const withRun = {
      ...added.task,
      lastRun: {
        occurrence: "2026-03-10T22:00:00.000Z",
        outcome: "done" as const,
        at: 600,
      },
    } as ScheduledTask;
    const deleted = removeScheduledTask([withRun], "task-1");

    // A time passed while the task was deleted.
    const restored = restoreScheduledTask(deleted.tasks, deleted.task, 9_000);

    expect(restored.task).toEqual({ ...withRun, activeFrom: 9_000 });
    expect(restored.task.id).toBe("task-1");
    expect(restored.tasks).toEqual([restored.task]);
  });

  it("puts it back beside the tasks that stayed", () => {
    const first = addScheduledTask([], INPUT_FOR_ADD, {
      id: "task-1",
      now: 1_000,
      createdBy: "chat",
    });
    const both = addScheduledTask(first.tasks, INPUT_FOR_ADD, {
      id: "task-2",
      now: 2_000,
      createdBy: "chat",
    });
    const deleted = removeScheduledTask(both.tasks, "task-1");

    const restored = restoreScheduledTask(deleted.tasks, deleted.task, 9_000);

    expect(restored.tasks.map((task) => task.id)).toEqual(["task-1", "task-2"]);
  });
});

describe("Undo of a create (#1023)", () => {
  it("leaves a task the user edited since, and removes one only run since", () => {
    const added = addScheduledTask([], INPUT_FOR_ADD, {
      id: "task-1",
      now: 1_000,
      createdBy: "chat",
    });
    const edited = { ...added.task, prompt: "Only summarize." };
    const ran = {
      ...added.task,
      lastRun: {
        occurrence: "2026-03-10T22:00:00.000Z",
        outcome: "done" as const,
        at: 600,
      },
    } as ScheduledTask;

    expect(() => removeScheduledTask([edited], "task-1", added.task)).toThrow(
      /changed since/,
    );
    expect(removeScheduledTask([ran], "task-1", added.task).tasks).toEqual([]);
  });

  it("leaves a task whose browser or desktop app the user changed since (#1025)", () => {
    const added = addScheduledTask([], INPUT_FOR_ADD, {
      id: "task-1",
      now: 1_000,
      createdBy: "chat",
    });
    for (const edited of [
      { ...added.task, browser: true },
      { ...added.task, capture: { window: "Calendar" } },
    ]) {
      expect(() => removeScheduledTask([edited], "task-1", added.task)).toThrow(
        /changed since/,
      );
    }
    const reading = { ...added.task, capture: { window: "Calendar" } };
    for (const capture of [
      { window: "Inbox" },
      { window: "Calendar", app: "Outlook" },
      { window: "Calendar", launch: "C:\Outlook.exe" },
    ]) {
      expect(() =>
        removeScheduledTask([{ ...reading, capture }], "task-1", reading),
      ).toThrow(/changed since/);
    }
    expect(
      removeScheduledTask(
        [{ ...reading, capture: { window: "Calendar" } }],
        "task-1",
        reading,
      ).tasks,
    ).toEqual([]);
  });
});

const INPUT_FOR_ADD = {
  name: INPUT.name,
  prompt: INPUT.prompt,
  time: INPUT.time,
  days: INPUT.days,
  timeZone: INPUT.timeZone,
};
