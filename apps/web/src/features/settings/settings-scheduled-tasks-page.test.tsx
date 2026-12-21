// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type {
  ScheduledRunClaim,
  ScheduledTask,
  ScheduledTaskInput,
} from "@ajour/shared/scheduled-tasks";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  CALENDAR_STARTER_PROMPT,
  OUTLOOK_STARTER_PROMPT,
} from "@/domain/agents/scheduled-task-starters";
import * as api from "@/lib/app-api";
import { DAILY_COMMITS_STARTER } from "@/domain/agents/scheduled-tasks";
import {
  resetScheduledTasksForTests,
  setScheduledTasks,
} from "@/lib/scheduled-tasks";
import {
  getTimesheetChats,
  resetTimesheetChatsForTests,
  TIMESHEET_CHATS_STORAGE_KEY,
} from "@/lib/timesheet-chats";
import { installDomShims, renderRoutes } from "@/test-support/dom";
import { SettingsScheduledTasksPage } from "./settings-scheduled-tasks-page";

/*
 * Settings › Scheduled tasks (#1021, #1022): the rows with when each task
 * runs and how its last run went, the dialog that adds or edits one, the
 * switch, Run now and Remove. The local API module is mocked and keeps the
 * tasks as the real one does.
 */

vi.mock("@/lib/app-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-api")>()),
  listScheduledTasks: vi.fn(),
  addScheduledTask: vi.fn(),
  updateScheduledTask: vi.fn(),
  removeScheduledTask: vi.fn(),
  claimScheduledRun: vi.fn(),
  endScheduledRun: vi.fn(),
  startTimesheetChat: vi.fn(),
}));

beforeAll(installDomShims);

// Friday December 4, 2026, noon in Montreal.
const NOON = Date.parse("2026-12-04T17:00:00Z");

let kept: ScheduledTask[] = [];

function task(overrides: Partial<ScheduledTask> = {}): ScheduledTask {
  return {
    id: "daily",
    name: "Daily commits",
    prompt: "Turn today's commits into entries.",
    time: "18:00",
    days: [1, 2, 3, 4, 5],
    timeZone: "America/Montreal",
    enabled: true,
    browser: false,
    createdBy: "settings",
    createdAt: NOON - 86_400_000,
    activeFrom: NOON - 86_400_000,
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOON);
  window.localStorage.removeItem(TIMESHEET_CHATS_STORAGE_KEY);
  resetTimesheetChatsForTests();
  resetScheduledTasksForTests();
  kept = [];
  vi.mocked(api.listScheduledTasks).mockImplementation(async () =>
    structuredClone(kept),
  );
  vi.mocked(api.addScheduledTask).mockImplementation(
    async (input: ScheduledTaskInput) => {
      const { capture, catchUp, ...rest } = input;
      const added = task({
        id: `task-${kept.length + 1}`,
        ...rest,
        ...(capture ? { capture } : {}),
        ...(catchUp ? { catchUp } : {}),
        days: [...input.days].sort(),
        enabled: true,
      });
      kept = [...kept, added];
      return added;
    },
  );
  vi.mocked(api.updateScheduledTask).mockImplementation(async (id, update) => {
    kept = kept.map((one) =>
      one.id === id ? ({ ...one, ...update } as ScheduledTask) : one,
    );
    return kept.find((one) => one.id === id)!;
  });
  vi.mocked(api.removeScheduledTask).mockImplementation(async (id) => {
    kept = kept.filter((one) => one.id !== id);
    return kept;
  });
  vi.mocked(api.claimScheduledRun).mockImplementation(
    async (id: string, claim: ScheduledRunClaim) => {
      const found = kept.find((one) => one.id === id)!;
      found.lastRun = { ...claim, at: Date.now() };
      return structuredClone(found);
    },
  );
  vi.mocked(api.startTimesheetChat).mockImplementation(async (request) => ({
    id: "turn-1",
    conversationId: "conv-1",
    task: "timesheet.chat",
    chat: request.chat,
    state: "running",
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
  delete window.ajourDesktop;
});

const renderPage = () =>
  renderRoutes({
    routes: {
      "/": () => (
        <TooltipProvider>
          <SettingsScheduledTasksPage />
          <Toaster />
        </TooltipProvider>
      ),
    },
  });

const textOf = (element: Element | null | undefined) =>
  element?.textContent ?? "";

/**
 * Waits for the dialog's own first focus. It lands after the dialog shows,
 * so on a slow machine it would otherwise move focus off a field the test
 * just found invalid.
 */
const dialogFocused = (dialog: HTMLElement) =>
  waitFor(() =>
    expect(
      document.activeElement !== dialog &&
        dialog.contains(document.activeElement),
    ).toBe(true),
  );

/**
 * Presses one key in a keys field (#1061): `code` is where it is on the
 * keyboard. Answers whether the browser kept its own job for it.
 */
const press = (
  field: HTMLElement,
  code: string,
  modifiers: {
    ctrl?: boolean;
    alt?: boolean;
    shift?: boolean;
    meta?: boolean;
  } = {},
) =>
  fireEvent.keyDown(field, {
    code,
    key: code,
    ctrlKey: modifiers.ctrl ?? false,
    altKey: modifiers.alt ?? false,
    shiftKey: modifiers.shift ?? false,
    metaKey: modifiers.meta ?? false,
  });

const rows = () =>
  within(screen.getByRole("list", { name: "Scheduled tasks" })).getAllByRole(
    "listitem",
  );

it("says so when there is no task yet", async () => {
  await renderPage();

  await screen.findByText(/No scheduled task yet/);
});

it("adds a task on weekdays by default, with day toggles named in full", async () => {
  await renderPage();
  await screen.findByText(/No scheduled task yet/);

  fireEvent.click(screen.getByRole("button", { name: "Add scheduled task" }));
  const dialog = await screen.findByRole("dialog", {
    name: "Add scheduled task",
  });
  const day = (name: string) => within(dialog).getByRole("button", { name });
  expect(
    [
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
      "Sunday",
    ].map((name) => day(name).getAttribute("aria-pressed")),
  ).toEqual(["true", "true", "true", "true", "true", "false", "false"]);

  // Saving without a name says what's missing, and sends nothing.
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Add scheduled task" }),
  );
  const nameField = within(dialog).getByLabelText("Name");
  await waitFor(() =>
    expect(nameField.getAttribute("aria-invalid")).toBe("true"),
  );
  expect(
    textOf(
      document.getElementById(nameField.getAttribute("aria-describedby")!),
    ),
  ).toBe("Give the task a name.");
  expect(document.activeElement).toBe(nameField);
  expect(api.addScheduledTask).not.toHaveBeenCalled();

  fireEvent.change(within(dialog).getByLabelText("Name"), {
    target: { value: "Daily commits" },
  });
  fireEvent.change(within(dialog).getByLabelText("Prompt"), {
    target: { value: "Turn today's commits into entries." },
  });
  fireEvent.change(within(dialog).getByLabelText("Time"), {
    target: { value: "9:00" },
  });
  fireEvent.click(day("Friday"));
  expect(day("Friday").getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Add scheduled task" }),
  );

  await waitFor(() =>
    expect(api.addScheduledTask).toHaveBeenCalledWith({
      name: "Daily commits",
      prompt: "Turn today's commits into entries.",
      time: "09:00",
      days: [1, 2, 3, 4],
      timeZone: expect.any(String),
      browser: false,
    }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(rows()).toHaveLength(1);
  expect(textOf(rows()[0])).toContain("Daily commits");
  expect(textOf(rows()[0])).toContain("Mon, Tue, Wed, Thu at 9:00");
});

it("offers the commits starter, which fills the dialog with its name, weekdays at 18:00 and its prompt (#1024)", async () => {
  await renderPage();
  await screen.findByText(/No scheduled task yet/);

  fireEvent.click(
    screen.getByRole("button", { name: "Turn today's commits into entries" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Add scheduled task",
  });
  expect(
    (within(dialog).getByLabelText("Name") as HTMLInputElement).value,
  ).toBe("Daily commits");
  expect(
    (within(dialog).getByLabelText("Time") as HTMLInputElement).value,
  ).toBe("18:00");
  expect(
    (within(dialog).getByLabelText("Prompt") as HTMLTextAreaElement).value,
  ).toBe(DAILY_COMMITS_STARTER.prompt);
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Add scheduled task" }),
  );

  await waitFor(() =>
    expect(api.addScheduledTask).toHaveBeenCalledWith({
      name: "Daily commits",
      prompt: DAILY_COMMITS_STARTER.prompt,
      time: "18:00",
      days: [1, 2, 3, 4, 5],
      timeZone: expect.any(String),
      browser: false,
    }),
  );
});

it("names the client that added a task, but not Settings or Ajour's own chat, and shows one an agent adds at once (#1023)", async () => {
  kept = [
    task({ id: "settings", name: "From Settings" }),
    task({ id: "chat", name: "From the chat", createdBy: "chat" }),
  ];
  await renderPage();
  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(textOf(rows()[0])).not.toContain("Added by");
  expect(textOf(rows()[1])).not.toContain("Added by");

  // The local API sends the list on the window's stream after an agent's
  // tool added a task.
  setScheduledTasks([
    ...kept,
    task({ id: "mcp", name: "From Claude Code", createdBy: "Claude Code" }),
  ]);

  await waitFor(() => expect(rows()).toHaveLength(3));
  expect(textOf(rows()[2])).toContain("From Claude Code");
  expect(textOf(rows()[2])).toContain("Added by Claude Code");
});

it("shows when each task runs next and how its last run went", async () => {
  kept = [
    task({
      lastRun: {
        occurrence: "2026-12-03T23:00:00.000Z",
        at: NOON,
        outcome: "done",
        summary: "6 entries",
      },
    }),
    task({
      id: "missed",
      name: "Meetings",
      time: "08:00",
      days: [0, 1, 2, 3, 4, 5, 6],
      lastRun: {
        occurrence: "2026-12-04T13:00:00.000Z",
        at: NOON,
        outcome: "skipped",
        reason: "Ajour was closed",
      },
    }),
    task({ id: "off", name: "Weekly notes", enabled: false }),
  ];

  await renderPage();

  await waitFor(() => expect(rows()).toHaveLength(3));
  const [daily, missed, off] = rows();
  expect(textOf(daily)).toContain("Weekdays at 18:00 · Next: Today 18:00");
  expect(textOf(daily)).toContain("Last run: Done · 6 entries");
  expect(textOf(missed)).toContain("Every day at 8:00 · Next: Tomorrow 8:00");
  expect(textOf(missed)).toContain("Last run: Skipped, Ajour was closed");
  expect(textOf(off)).toContain("Weekdays at 18:00 · Off");
  expect(
    within(off!)
      .getByRole("switch", { name: "Activate Weekly notes" })
      .getAttribute("aria-checked"),
  ).toBe("false");
});

it("turns a task off with its switch", async () => {
  kept = [task()];
  await renderPage();

  fireEvent.click(
    await screen.findByRole("switch", { name: "Deactivate Daily commits" }),
  );

  await waitFor(() =>
    expect(api.updateScheduledTask).toHaveBeenCalledWith("daily", {
      enabled: false,
    }),
  );
  expect(
    (
      await screen.findByRole("switch", { name: "Activate Daily commits" })
    ).getAttribute("aria-checked"),
  ).toBe("false");
});

it("runs a task now as a chat Ajour starts, and shows it running", async () => {
  kept = [task()];
  await renderPage();

  fireEvent.click(await screen.findByRole("button", { name: "Run now" }));

  await waitFor(() =>
    expect(api.claimScheduledRun).toHaveBeenCalledWith(
      "daily",
      expect.objectContaining({
        kind: "now",
        occurrence: new Date(NOON).toISOString(),
        outcome: "running",
      }),
    ),
  );
  await waitFor(() =>
    expect(getTimesheetChats().chats[0]).toMatchObject({
      title: "Daily commits · Dec 4",
    }),
  );
  expect(textOf(rows()[0])).toContain("Last run: Running…");
  expect(screen.getByRole("button", { name: "Run now" })).toHaveProperty(
    "disabled",
    true,
  );
});

it("removes a task only once the user confirms", async () => {
  kept = [task()];
  await renderPage();

  fireEvent.click(
    await screen.findByRole("button", { name: "Remove Daily commits" }),
  );
  const confirm = await screen.findByRole("alertdialog", {
    name: "Remove Daily commits?",
  });
  fireEvent.click(within(confirm).getByRole("button", { name: "Remove task" }));

  await waitFor(() =>
    expect(api.removeScheduledTask).toHaveBeenCalledWith("daily"),
  );
  await screen.findByText(/No scheduled task yet/);
});

it("says beside the time field why a typed time can't be saved", async () => {
  await renderPage();
  await screen.findByText(/No scheduled task yet/);
  fireEvent.click(screen.getByRole("button", { name: "Add scheduled task" }));
  const dialog = await screen.findByRole("dialog", {
    name: "Add scheduled task",
  });
  await dialogFocused(dialog);
  fireEvent.change(within(dialog).getByLabelText("Name"), {
    target: { value: "Daily commits" },
  });
  fireEvent.change(within(dialog).getByLabelText("Prompt"), {
    target: { value: "Turn today's commits into entries." },
  });
  const time = within(dialog).getByLabelText("Time");
  fireEvent.change(time, { target: { value: "25:00" } });
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Add scheduled task" }),
  );

  await waitFor(() => expect(time.getAttribute("aria-invalid")).toBe("true"));
  expect(
    textOf(document.getElementById(time.getAttribute("aria-describedby")!)),
  ).toBe("A time is HH:mm, from 00:00 to 23:59.");
  await waitFor(() => expect(document.activeElement).toBe(time));
  expect(api.addScheduledTask).not.toHaveBeenCalled();

  // Clearing the days says so beside the days.
  fireEvent.change(time, { target: { value: "18:00" } });
  for (const name of ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]) {
    fireEvent.click(within(dialog).getByRole("button", { name }));
  }
  const days = within(dialog).getByRole("group", { name: "Days" });
  await waitFor(() => expect(days.getAttribute("aria-invalid")).toBe("true"));
  expect(
    textOf(document.getElementById(days.getAttribute("aria-describedby")!)),
  ).toBe("Pick at least one day.");
});

it("keeps a task's time zone when an edit only changes its name", async () => {
  kept = [task({ timeZone: "Europe/Paris" })];
  await renderPage();

  fireEvent.click(
    await screen.findByRole("button", { name: "Edit Daily commits" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Edit scheduled task",
  });
  fireEvent.change(within(dialog).getByLabelText("Name"), {
    target: { value: "Evening commits" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

  await waitFor(() =>
    expect(api.updateScheduledTask).toHaveBeenCalledWith("daily", {
      name: "Evening commits",
      prompt: "Turn today's commits into entries.",
      time: "18:00",
      days: [1, 2, 3, 4, 5],
      timeZone: "Europe/Paris",
      browser: false,
    }),
  );
});

describe("Run missed times (#1158)", () => {
  async function openAdd() {
    await renderPage();
    await screen.findByText(/No scheduled task yet/);
    fireEvent.click(screen.getByRole("button", { name: "Add scheduled task" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Add scheduled task",
    });
    await dialogFocused(dialog);
    fireEvent.change(within(dialog).getByLabelText("Name"), {
      target: { value: "Calendar scan" },
    });
    fireEvent.change(within(dialog).getByLabelText("Prompt"), {
      target: { value: "Add today's meetings." },
    });
    return dialog;
  }

  it("is off for a new task, and on runs the latest missed time of the last 7 days unless changed", async () => {
    const dialog = await openAdd();
    const missed = within(dialog).getByRole("switch", {
      name: "Run missed times",
    });
    expect(missed.getAttribute("aria-checked")).toBe("false");
    expect(within(dialog).queryByLabelText("Missed times to run")).toBeNull();

    fireEvent.click(missed);
    const runs = within(dialog).getByLabelText("Missed times to run");
    const days = within(dialog).getByLabelText("Days back");
    expect((runs as HTMLInputElement).value).toBe("1");
    expect((days as HTMLInputElement).value).toBe("7");
    fireEvent.change(runs, { target: { value: "3" } });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Add scheduled task" }),
    );

    await waitFor(() =>
      expect(api.addScheduledTask).toHaveBeenCalledWith(
        expect.objectContaining({ catchUp: { runs: 3, days: 7 } }),
      ),
    );
  });

  it("says beside its field why a number can't be saved, and sends nothing", async () => {
    const dialog = await openAdd();
    fireEvent.click(
      within(dialog).getByRole("switch", { name: "Run missed times" }),
    );
    const days = within(dialog).getByLabelText("Days back");
    fireEvent.change(days, { target: { value: "45" } });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Add scheduled task" }),
    );

    await waitFor(() => expect(days.getAttribute("aria-invalid")).toBe("true"));
    // The error comes first, then the help under both numbers.
    const [errorId] = days.getAttribute("aria-describedby")!.split(" ");
    expect(textOf(document.getElementById(errorId!))).toBe(
      "Look back at most 30 days.",
    );
    expect(document.activeElement).toBe(days);
    expect(api.addScheduledTask).not.toHaveBeenCalled();
  });

  it("shows a task's missed times on Edit, and turning them off takes them away", async () => {
    kept = [task({ catchUp: { runs: 2, days: 5 } })];
    await renderPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit Daily commits" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Edit scheduled task",
    });
    const missed = within(dialog).getByRole("switch", {
      name: "Run missed times",
    });
    expect(missed.getAttribute("aria-checked")).toBe("true");
    expect(
      (within(dialog).getByLabelText("Missed times to run") as HTMLInputElement)
        .value,
    ).toBe("2");
    expect(
      (within(dialog).getByLabelText("Days back") as HTMLInputElement).value,
    ).toBe("5");

    fireEvent.click(missed);
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(api.updateScheduledTask).toHaveBeenCalledWith(
        "daily",
        expect.objectContaining({ catchUp: null }),
      ),
    );
  });
});

describe("what a run reads (#1025)", () => {
  const OUTLOOK = "C:\\Program Files\\Microsoft Office\\OUTLOOK.EXE";

  it("offers starters on an empty page that fill the dialog, the calendar's with the browser on", async () => {
    await renderPage();
    await screen.findByText(/No scheduled task yet/);
    // Without the desktop app's capture, nothing offers to read an app.
    expect(
      screen.queryByRole("button", {
        name: "Add today's meetings from Outlook",
      }),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Add today's meetings from my calendar",
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Add scheduled task",
    });
    expect(
      (within(dialog).getByLabelText("Name") as HTMLInputElement).value,
    ).toBe("Today's meetings");
    expect(
      within(dialog).queryByRole("switch", { name: "Read a desktop app" }),
    ).toBeNull();
    expect(
      within(dialog)
        .getByRole("switch", { name: "Use the browser" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Add scheduled task" }),
    );

    await waitFor(() =>
      expect(api.addScheduledTask).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Today's meetings",
          prompt: CALENDAR_STARTER_PROMPT,
          browser: true,
        }),
      ),
    );
    expect(vi.mocked(api.addScheduledTask).mock.calls[0]![0].capture).toBe(
      undefined,
    );
  });

  it("reads Outlook's window: picks an open window and the app to start, and says it presses only the keys you set and the agent never clicks or types", async () => {
    const listCaptureWindows = vi.fn(async () => [
      { title: "Calendar - alex@acme.com - Outlook" },
      { title: "Untitled - Notepad" },
    ]);
    const chooseCaptureApp = vi.fn(async () => OUTLOOK);
    window.ajourDesktop = {
      listCaptureWindows,
      chooseCaptureApp,
      captureWindow: vi.fn(),
    };
    await renderPage();
    await screen.findByText(/No scheduled task yet/);

    fireEvent.click(
      screen.getByRole("button", { name: "Add today's meetings from Outlook" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Add scheduled task",
    });
    const readsApp = within(dialog).getByRole("switch", {
      name: "Read a desktop app",
    });
    expect(readsApp.getAttribute("aria-checked")).toBe("true");
    const help = textOf(
      document.getElementById(readsApp.getAttribute("aria-describedby")!),
    );
    expect(help).toContain("Ajour presses only the keys you set");
    expect(help).toContain("the agent never clicks or types");
    expect(help).toContain("Leave the app on its calendar view");
    const windowField = within(dialog).getByLabelText(
      "Window title holds",
    ) as HTMLInputElement;
    const appField = within(dialog).getByLabelText("App") as HTMLInputElement;
    expect([windowField.value, appField.value]).toEqual([
      "Calendar",
      "Outlook",
    ]);

    fireEvent.change(windowField, { target: { value: "" } });
    fireEvent.change(appField, { target: { value: "" } });
    fireEvent.click(
      within(dialog).getByRole("button", { name: /Pick an open window/ }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", {
        name: "Calendar - alex@acme.com - Outlook",
      }),
    );
    expect([windowField.value, appField.value]).toEqual([
      "Calendar",
      "Outlook",
    ]);

    // A dialog that fails says so as an alert, tied to its button.
    chooseCaptureApp.mockRejectedValueOnce(
      new Error("Ajour couldn't open the file dialog."),
    );
    const startWith = within(dialog).getByRole("group", {
      name: "Start it with",
    });
    const choose = within(startWith).getByRole("button", {
      name: "Choose app",
    });
    fireEvent.click(choose);
    const alert = await within(dialog).findByText(
      "Ajour couldn't open the file dialog.",
    );
    expect(alert.getAttribute("role")).toBe("alert");
    expect(choose.getAttribute("aria-describedby")).toContain(alert.id);
    fireEvent.click(choose);
    await waitFor(() => expect(chooseCaptureApp).toHaveBeenCalledTimes(2));
    await within(startWith).findByText("OUTLOOK.EXE");
    expect(
      within(dialog).queryByText("Ajour couldn't open the file dialog."),
    ).toBeNull();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Add scheduled task" }),
    );

    await waitFor(() =>
      expect(api.addScheduledTask).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: OUTLOOK_STARTER_PROMPT,
          browser: false,
          capture: { window: "Calendar", app: "Outlook", launch: OUTLOOK },
        }),
      ),
    );
  });

  it("hides the desktop app where it can't be read, and an edit there keeps it", async () => {
    const capture = { window: "Calendar", app: "Outlook" };
    kept = [task({ capture })];
    await renderPage();
    await waitFor(() => expect(rows()).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Edit Daily commits" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Edit scheduled task",
    });
    expect(
      within(dialog).queryByRole("switch", { name: "Read a desktop app" }),
    ).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.updateScheduledTask).toHaveBeenCalledWith(
        "daily",
        expect.objectContaining({ capture }),
      ),
    );
  });

  it("asks for the window's words, and an edit that stops reading the app takes it away", async () => {
    window.ajourDesktop = { captureWindow: vi.fn() };
    kept = [task({ capture: { window: "Calendar", app: "Outlook" } })];
    await renderPage();
    await waitFor(() => expect(rows()).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Edit Daily commits" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Edit scheduled task",
    });

    const windowField = within(dialog).getByLabelText("Window title holds");
    fireEvent.change(windowField, { target: { value: " " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(windowField.getAttribute("aria-invalid")).toBe("true"),
    );
    expect(api.updateScheduledTask).not.toHaveBeenCalled();

    fireEvent.click(
      within(dialog).getByRole("switch", { name: "Read a desktop app" }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.updateScheduledTask).toHaveBeenCalledWith(
        "daily",
        expect.objectContaining({ capture: null, browser: false }),
      ),
    );
  });

  it("records the keys to press first as the user presses them, and a press it can't make is a field error (#1046, #1061)", async () => {
    window.ajourDesktop = {
      captureWindow: vi.fn(),
      runtime: { platform: "win32" },
    } as unknown as typeof window.ajourDesktop;
    const capture = { window: "Calendar", app: "Outlook" };
    kept = [task({ capture: { ...capture, keys: ["Ctrl+2"] } })];
    await renderPage();
    await waitFor(() => expect(rows()).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Edit Daily commits" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Edit scheduled task",
    });
    await dialogFocused(dialog);

    const keys = within(dialog).getByLabelText(
      "Keys to press first",
    ) as HTMLInputElement;
    expect(keys.value).toBe("Ctrl+2");
    expect(
      textOf(document.getElementById(keys.getAttribute("aria-describedby")!)),
    ).toBe(
      "Press up to 5 keys Ajour presses in the app's window before reading it, such as Ctrl+2 for Outlook's calendar. Backspace removes the last, Delete clears them.",
    );

    // Typing never lands: each key pressed is recorded, by where it is on
    // the keyboard, so Shift+2 is never "@". Backspace removes the last.
    fireEvent.change(keys, { target: { value: "hello" } });
    expect(keys.value).toBe("Ctrl+2");
    press(keys, "Digit3", { ctrl: true });
    press(keys, "Digit2", { shift: true });
    expect(keys.value).toBe("Ctrl+2, Ctrl+3, Shift+2");
    press(keys, "Backspace");
    expect(keys.value).toBe("Ctrl+2, Ctrl+3");
    // A modifier alone adds nothing; at most 5 presses are kept.
    press(keys, "ControlLeft", { ctrl: true });
    for (const code of ["KeyA", "KeyB", "KeyC", "KeyD"]) press(keys, code);
    expect(keys.value).toBe("Ctrl+2, Ctrl+3, A, B, C");
    // Delete clears them.
    press(keys, "Delete");
    expect(keys.value).toBe("");

    const save = within(dialog).getByRole("button", { name: "Save" });
    for (const [pressed, message] of [
      [
        () => press(keys, "Digit2", { meta: true }),
        "Cmd is a macOS key: use Ctrl.",
      ],
      [
        () => press(keys, "Space", { ctrl: true }),
        `Ajour can't press "Ctrl+Space". Press a letter, a digit, F1–F12, an arrow, Home, End, Page Up, Page Down, Tab or Escape, with Ctrl, Alt or Shift.`,
      ],
    ] as const) {
      press(keys, "Delete");
      pressed();
      fireEvent.click(save);
      await waitFor(() =>
        expect(keys.getAttribute("aria-invalid")).toBe("true"),
      );
      expect(within(dialog).getByText(message)).toBeTruthy();
      expect(keys.getAttribute("aria-describedby")).toContain(
        within(dialog).getByText(message).id,
      );
      expect(document.activeElement).toBe(keys);
    }
    expect(api.updateScheduledTask).not.toHaveBeenCalled();

    // Tab and Shift+Tab keep moving between fields; Ctrl+Tab is recorded.
    press(keys, "Delete");
    press(keys, "Digit3", { ctrl: true });
    expect(press(keys, "Tab")).toBe(true);
    expect(press(keys, "Tab", { shift: true })).toBe(true);
    expect(press(keys, "Tab", { ctrl: true })).toBe(false);
    expect(keys.value).toBe("Ctrl+3, Ctrl+Tab");
    fireEvent.click(save);
    await waitFor(() =>
      expect(api.updateScheduledTask).toHaveBeenCalledWith(
        "daily",
        expect.objectContaining({
          capture: { ...capture, keys: ["Ctrl+3", "Ctrl+Tab"] },
        }),
      ),
    );
  });

  it("records the keys to press after under the first keys, with the same checks, and Escape keeps the dialog open (#1046, #1061)", async () => {
    window.ajourDesktop = {
      captureWindow: vi.fn(),
      runtime: { platform: "win32" },
    } as unknown as typeof window.ajourDesktop;
    const capture = { window: "Calendar", app: "Outlook", keys: ["Ctrl+2"] };
    kept = [task({ capture: { ...capture, keysAfter: ["Ctrl+1"] } })];
    await renderPage();
    await waitFor(() => expect(rows()).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Edit Daily commits" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Edit scheduled task",
    });
    await dialogFocused(dialog);

    const first = within(dialog).getByLabelText("Keys to press first");
    const after = within(dialog).getByLabelText(
      "Keys to press after",
    ) as HTMLInputElement;
    // Right under the first keys.
    expect(
      first.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(after.value).toBe("Ctrl+1");
    expect(
      textOf(document.getElementById(after.getAttribute("aria-describedby")!)),
    ).toBe(
      "Press up to 5 keys Ajour presses after reading the window, to put the app back, such as Ctrl+1 for Outlook's Mail. Backspace removes the last, Delete clears them.",
    );

    const save = within(dialog).getByRole("button", { name: "Save" });
    for (const [pressed, message] of [
      [
        () => press(after, "Digit1", { meta: true }),
        "Cmd is a macOS key: use Ctrl.",
      ],
    ] as const) {
      press(after, "Delete");
      pressed();
      fireEvent.click(save);
      await waitFor(() =>
        expect(after.getAttribute("aria-invalid")).toBe("true"),
      );
      expect(first.getAttribute("aria-invalid")).toBeNull();
      expect(within(dialog).getByText(message)).toBeTruthy();
      expect(after.getAttribute("aria-describedby")).toContain(
        within(dialog).getByText(message).id,
      );
      expect(document.activeElement).toBe(after);
    }
    expect(api.updateScheduledTask).not.toHaveBeenCalled();

    press(after, "Delete");
    press(after, "Digit1", { ctrl: true });
    // Escape is a key to press: recorded, and the dialog stays open.
    press(after, "Escape");
    expect(after.value).toBe("Ctrl+1, Escape");
    expect(screen.getByRole("dialog", { name: "Edit scheduled task" })).toBe(
      dialog,
    );
    fireEvent.click(save);
    await waitFor(() =>
      expect(api.updateScheduledTask).toHaveBeenCalledWith(
        "daily",
        expect.objectContaining({
          capture: { ...capture, keysAfter: ["Ctrl+1", "Escape"] },
        }),
      ),
    );
  });

  it("saves keys after with none first", async () => {
    window.ajourDesktop = {
      captureWindow: vi.fn(),
      runtime: { platform: "win32" },
    } as unknown as typeof window.ajourDesktop;
    const capture = { window: "Calendar", app: "Outlook" };
    kept = [task({ capture: { ...capture, keysAfter: ["Ctrl+1"] } })];
    await renderPage();
    await waitFor(() => expect(rows()).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Edit Daily commits" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Edit scheduled task",
    });
    const after = within(dialog).getByLabelText("Keys to press after");
    press(after, "Delete");
    press(after, "Escape");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.updateScheduledTask).toHaveBeenLastCalledWith(
        "daily",
        expect.objectContaining({
          capture: { ...capture, keysAfter: ["Escape"] },
        }),
      ),
    );
  });

  it("presses no key when the field is empty", async () => {
    window.ajourDesktop = {
      captureWindow: vi.fn(),
      runtime: { platform: "darwin" },
    } as unknown as typeof window.ajourDesktop;
    const capture = { window: "Calendar", app: "Outlook" };
    kept = [task({ capture: { ...capture, keys: ["Cmd+2"] } })];
    await renderPage();
    await waitFor(() => expect(rows()).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Edit Daily commits" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Edit scheduled task",
    });
    const keys = within(dialog).getByLabelText("Keys to press first");
    expect((keys as HTMLInputElement).value).toBe("Cmd+2");
    expect(
      (within(dialog).getByLabelText("Keys to press after") as HTMLInputElement)
        .value,
    ).toBe("");

    press(keys, "Delete");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.updateScheduledTask).toHaveBeenCalledWith(
        "daily",
        expect.objectContaining({ capture }),
      ),
    );
  });
});
