// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { AgentTurnEvent } from "@ajour/shared/agent-runs";
import type {
  ScheduledRunClaim,
  ScheduledRunEnd,
  ScheduledTask,
} from "@ajour/shared/scheduled-tasks";
import * as api from "@/lib/app-api";
import { receiveAgentTurnEvent } from "@/lib/agent-turns";
import {
  holdsScheduledRun,
  resetScheduledTasksForTests,
  runScheduledTask,
  tickScheduledTasks,
} from "@/lib/scheduled-tasks";
import {
  getTimesheetChats,
  resetTimesheetChatsForTests,
  TIMESHEET_CHATS_STORAGE_KEY,
} from "@/lib/timesheet-chats";
import { chatGoing } from "@/domain/agents/timesheet-chat";
import { noticeScheduledRun } from "@/lib/scheduled-run-notice";
import { installDomShims } from "@/test-support/dom";
import {
  ScheduledTaskScheduler,
  SCHEDULED_TASK_POLL_MS,
} from "./scheduled-task-scheduler";

/*
 * The window's scheduler (#1021, #1022): at a task's time it claims the
 * time with the local API and runs the prompt as a timesheet chat Ajour
 * starts; a time it sees more than 5 minutes late is recorded as skipped;
 * a busy agent makes the run wait, then fail as "Busy". The local API
 * module is mocked and keeps the tasks as the real one does; a turn's
 * events reach the window as they come on its stream.
 */

vi.mock("@/lib/app-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-api")>()),
  listScheduledTasks: vi.fn(),
  claimScheduledRun: vi.fn(),
  endScheduledRun: vi.fn(),
  startTimesheetChat: vi.fn(),
  cancelAgentTurn: vi.fn(),
  chatTurnGoing: vi.fn(),
  agentFreeForScheduledRun: vi.fn(),
}));

// The notice of how a run ended: its toasts are tested on their own.
vi.mock("@/lib/scheduled-run-notice", () => ({
  noticeScheduledRun: vi.fn(),
  setScheduledRunChatOpener: vi.fn(() => () => undefined),
}));

// jsdom draws no image: the capture's encoding is the pasted image's own.
vi.mock("@/lib/chat-image-encode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chat-image-encode")>()),
  encodeChatImage: vi.fn(async (blob: Blob) => ({
    mediaType: "image/png",
    data: btoa(`encoded-${blob.size}`),
  })),
}));

beforeAll(installDomShims);

const MINUTE = 60_000;
// Friday December 4, 2026, 18:00 in Montreal.
const FRIDAY_SIX = Date.parse("2026-12-04T23:00:00Z");

let kept: ScheduledTask[] = [];
let turns = 0;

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
    createdAt: FRIDAY_SIX - 7 * 24 * 60 * MINUTE,
    activeFrom: FRIDAY_SIX - 7 * 24 * 60 * MINUTE,
    ...overrides,
  };
}

/** The local API's scheduled tasks, claimed and ended as it would. */
function apiKeeps(...tasks: ScheduledTask[]) {
  kept = tasks;
  vi.mocked(api.listScheduledTasks).mockImplementation(async () =>
    structuredClone(kept),
  );
  vi.mocked(api.claimScheduledRun).mockImplementation(
    async (id: string, claim: ScheduledRunClaim) => {
      const found = kept.find((one) => one.id === id)!;
      // As the local API refuses a due time of a task that changed.
      if (
        claim.kind === "scheduled" &&
        (!found.enabled || found.activeFrom !== claim.activeFrom)
      ) {
        throw new api.AppApiError("That task changed.", 409);
      }
      if (
        found.lastRun?.outcome === "running" ||
        (found.lastRun &&
          Date.parse(found.lastRun.occurrence) >= Date.parse(claim.occurrence))
      ) {
        throw new api.AppApiError("That time already has a run.", 409);
      }
      const { kind: _kind, activeFrom: _from, ...run } = claim;
      found.lastRun = { ...run, at: Date.now(), claimedAt: Date.now() };
      return structuredClone(found);
    },
  );
  vi.mocked(api.endScheduledRun).mockImplementation(
    async (id: string, end: ScheduledRunEnd) => {
      const found = kept.find((one) => one.id === id)!;
      found.lastRun = { ...found.lastRun!, ...end, at: Date.now() };
      return structuredClone(found);
    },
  );
}

/** The turn each start answers: its own id. */
const turnIds = { turnId: "", conversationId: "conv-1" };

function send(event: AgentTurnEvent) {
  act(() => receiveAgentTurnEvent(event));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(FRIDAY_SIX + MINUTE);
  window.localStorage.removeItem(TIMESHEET_CHATS_STORAGE_KEY);
  resetTimesheetChatsForTests();
  resetScheduledTasksForTests();
  turns += 1;
  turnIds.turnId = `scheduled-turn-${turns}`;
  vi.mocked(api.startTimesheetChat).mockImplementation(async (request) => ({
    id: turnIds.turnId,
    conversationId: "conv-1",
    task: "timesheet.chat",
    chat: request.chat,
    state: "running",
  }));
  vi.mocked(api.cancelAgentTurn).mockResolvedValue({ cancelled: true });
  // The local API still has the chat's turn going, unless a test says not.
  vi.mocked(api.chatTurnGoing).mockResolvedValue(true);
  // The agent is free for a run's start, unless a test says not.
  vi.mocked(api.agentFreeForScheduledRun).mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
  delete window.ajourDesktop;
});

it("runs a task at its time as a chat Ajour starts, without opening it, and records how it went", async () => {
  apiKeeps(task());

  await tickScheduledTasks();

  const claim = vi.mocked(api.claimScheduledRun).mock.calls[0]!;
  expect(claim[0]).toBe("daily");
  expect(claim[1]).toMatchObject({
    kind: "scheduled",
    activeFrom: kept[0]!.activeFrom,
    occurrence: new Date(FRIDAY_SIX).toISOString(),
    outcome: "running",
  });
  const chatId = claim[1].chat!;
  expect(api.startTimesheetChat).toHaveBeenCalledWith({
    task: "timesheet.chat",
    chat: chatId,
    message: "Turn today's commits into entries.",
    context: { today: expect.any(String) },
    whenIdle: true,
    scheduled: {
      taskId: "daily",
      occurrence: new Date(FRIDAY_SIX).toISOString(),
      kind: "scheduled",
      activeFrom: kept[0]!.activeFrom,
    },
  });
  const { chats, openId } = getTimesheetChats();
  expect(openId).toBeNull();
  expect(chats[0]).toMatchObject({
    id: chatId,
    title: "Daily commits · Dec 4",
    origin: { kind: "scheduled", taskId: "daily", taskName: "Daily commits" },
  });

  // The agent writes six entries, then its reply ends.
  send({
    type: "action",
    ...turnIds,
    action: {
      id: "write-1",
      kind: "timesheet",
      text: "Added 6 entries",
      entryCount: 6,
      undoToken: "undo-1",
    },
  });
  send({ type: "text", ...turnIds, index: 0, text: "Added your commits." });
  send({ type: "ended", ...turnIds, outcome: "done" });

  await vi.waitFor(() =>
    expect(api.endScheduledRun).toHaveBeenCalledWith("daily", {
      occurrence: new Date(FRIDAY_SIX).toISOString(),
      outcome: "done",
      chat: chatId,
      summary: "6 entries",
    }),
  );
  expect(noticeScheduledRun).toHaveBeenCalledWith("Daily commits", {
    outcome: "done",
    chat: chatId,
    summary: "6 entries",
  });
  // Once a day: the next tick runs nothing more.
  vi.setSystemTime(FRIDAY_SIX + 2 * MINUTE);
  await tickScheduledTasks();
  expect(api.claimScheduledRun).toHaveBeenCalledTimes(1);
  expect(api.startTimesheetChat).toHaveBeenCalledTimes(1);
});

it("records a time it sees more than 5 minutes late as skipped, and starts nothing", async () => {
  vi.setSystemTime(FRIDAY_SIX + 10 * MINUTE);
  apiKeeps(task());

  await tickScheduledTasks();

  expect(api.claimScheduledRun).toHaveBeenCalledWith("daily", {
    kind: "scheduled",
    activeFrom: kept[0]!.activeFrom,
    occurrence: new Date(FRIDAY_SIX).toISOString(),
    outcome: "skipped",
    reason: "Ajour was closed",
  });
  expect(api.startTimesheetChat).not.toHaveBeenCalled();
  expect(kept[0]!.lastRun).toMatchObject({ outcome: "skipped" });
});

it("never runs an off task, or a task on a day it doesn't run", async () => {
  apiKeeps(
    task({ id: "off", enabled: false }),
    task({ id: "weekend", days: [0, 6] }),
  );

  await tickScheduledTasks();

  expect(api.claimScheduledRun).toHaveBeenCalledTimes(1);
  // The weekend task's last time, Sunday's, came long ago: skipped, not run.
  expect(api.claimScheduledRun).toHaveBeenCalledWith(
    "weekend",
    expect.objectContaining({ outcome: "skipped" }),
  );
  expect(api.startTimesheetChat).not.toHaveBeenCalled();
});

it("waits while the agent is busy, starts once it is free, and fails as Busy after 30 minutes", async () => {
  apiKeeps(task(), task({ id: "late", name: "Late notes" }));
  vi.mocked(api.startTimesheetChat).mockRejectedValue(
    new api.AppApiError("Another agent turn or run is going.", 409),
  );

  await tickScheduledTasks();
  // Both claimed, neither started, and no chat kept for either.
  expect(api.claimScheduledRun).toHaveBeenCalledTimes(2);
  expect(getTimesheetChats().chats).toEqual([]);

  // The first one's next try finds the agent free.
  vi.mocked(api.startTimesheetChat).mockImplementationOnce(async (request) => ({
    id: turnIds.turnId,
    conversationId: "conv-1",
    task: "timesheet.chat",
    chat: request.chat,
    state: "running",
  }));
  vi.setSystemTime(FRIDAY_SIX + 2 * MINUTE);
  await tickScheduledTasks();
  expect(getTimesheetChats().chats.map((chat) => chat.title)).toEqual([
    "Daily commits · Dec 4",
  ]);

  // The other waits half an hour, then fails as Busy.
  vi.setSystemTime(FRIDAY_SIX + 32 * MINUTE);
  await tickScheduledTasks();
  expect(api.endScheduledRun).toHaveBeenCalledWith("late", {
    occurrence: new Date(FRIDAY_SIX).toISOString(),
    outcome: "failed",
    reason: "Busy",
  });
});

it("ends a run as stopped, without starting it, when its task is turned off while it waits", async () => {
  apiKeeps(task());
  vi.mocked(api.startTimesheetChat).mockRejectedValue(
    new api.AppApiError("Another agent turn or run is going.", 409),
  );
  await tickScheduledTasks();
  expect(api.startTimesheetChat).toHaveBeenCalledTimes(1);

  // The user turns the task off, and the agent frees up.
  kept[0]!.enabled = false;
  vi.mocked(api.startTimesheetChat).mockImplementation(async (request) => ({
    id: turnIds.turnId,
    conversationId: "conv-1",
    task: "timesheet.chat",
    chat: request.chat,
    state: "running",
  }));
  vi.setSystemTime(FRIDAY_SIX + 2 * MINUTE);
  await tickScheduledTasks();

  expect(api.startTimesheetChat).toHaveBeenCalledTimes(1);
  expect(api.endScheduledRun).toHaveBeenCalledWith("daily", {
    occurrence: new Date(FRIDAY_SIX).toISOString(),
    outcome: "stopped",
  });
  expect(kept[0]!.lastRun).toMatchObject({ outcome: "stopped" });
  expect(getTimesheetChats().chats).toEqual([]);
  // A run that never started its chat has nothing to tell.
  expect(noticeScheduledRun).not.toHaveBeenCalled();
});

it("starts nothing for a waiting run whose task was removed", async () => {
  apiKeeps(task());
  vi.mocked(api.startTimesheetChat).mockRejectedValue(
    new api.AppApiError("Another agent turn or run is going.", 409),
  );
  await tickScheduledTasks();

  kept = [];
  vi.mocked(api.startTimesheetChat).mockResolvedValue({
    id: turnIds.turnId,
    conversationId: "conv-1",
    task: "timesheet.chat",
    chat: "x",
    state: "running",
  });
  vi.setSystemTime(FRIDAY_SIX + 2 * MINUTE);
  await tickScheduledTasks();

  expect(api.startTimesheetChat).toHaveBeenCalledTimes(1);
  expect(api.endScheduledRun).not.toHaveBeenCalled();
});

it("starts nothing when another window turned the task off or moved it between the read and the claim", async () => {
  apiKeeps(task(), task({ id: "moved", name: "Moved" }));
  const read = vi.mocked(api.listScheduledTasks).getMockImplementation()!;
  vi.mocked(api.listScheduledTasks).mockImplementationOnce(async () => {
    const snapshot = await read();
    kept[0]!.enabled = false;
    kept[1]!.time = "20:00";
    kept[1]!.activeFrom = FRIDAY_SIX + MINUTE;
    return snapshot;
  });

  await tickScheduledTasks();

  expect(api.claimScheduledRun).toHaveBeenCalledTimes(2);
  expect(api.startTimesheetChat).not.toHaveBeenCalled();
  expect(kept.map((one) => one.lastRun)).toEqual([undefined, undefined]);
});

it("starts nothing when the claim comes back for a task that is off, unless it is Run now", async () => {
  apiKeeps(task());
  const off = { ...task(), enabled: false };
  vi.mocked(api.claimScheduledRun).mockImplementation(async (_id, claim) => ({
    ...off,
    lastRun: { ...claim, at: Date.now() },
  }));

  expect(await runScheduledTask(task(), FRIDAY_SIX)).toBeUndefined();
  expect(api.startTimesheetChat).not.toHaveBeenCalled();
  expect(api.endScheduledRun).toHaveBeenCalledWith(
    "daily",
    expect.objectContaining({ outcome: "stopped" }),
  );

  expect(
    await runScheduledTask(task(), FRIDAY_SIX, { runNow: true }),
  ).toMatchObject({ run: "started" });
  expect(api.startTimesheetChat).toHaveBeenCalledTimes(1);
});

it("fails a run claimed while busy as Busy, without starting it, when its next try comes after 30 minutes", async () => {
  apiKeeps(task());
  vi.mocked(api.startTimesheetChat).mockRejectedValue(
    new api.AppApiError("Another agent turn or run is going.", 409),
  );
  await tickScheduledTasks();
  expect(api.startTimesheetChat).toHaveBeenCalledTimes(1);

  // The computer slept; the agent is free when it wakes, 40 minutes later.
  vi.mocked(api.startTimesheetChat).mockClear();
  vi.setSystemTime(FRIDAY_SIX + 41 * MINUTE);
  await tickScheduledTasks();

  expect(api.startTimesheetChat).not.toHaveBeenCalled();
  expect(api.endScheduledRun).toHaveBeenCalledWith("daily", {
    occurrence: new Date(FRIDAY_SIX).toISOString(),
    outcome: "failed",
    reason: "Busy",
  });
});

it("ends a run whose reply's end was lost once the local API has no turn for its chat", async () => {
  apiKeeps(task());
  await tickScheduledTasks();
  const chatId = vi.mocked(api.claimScheduledRun).mock.calls[0]![1].chat!;

  // Under a minute: no question yet. Then the API still has the turn.
  vi.setSystemTime(FRIDAY_SIX + MINUTE + 30_000);
  await tickScheduledTasks();
  expect(api.chatTurnGoing).not.toHaveBeenCalled();
  vi.setSystemTime(FRIDAY_SIX + 3 * MINUTE);
  await tickScheduledTasks();
  expect(api.chatTurnGoing).toHaveBeenCalledWith(chatId);
  expect(api.endScheduledRun).not.toHaveBeenCalled();

  // The API crashed or the stream broke: its turn is gone, the end never came.
  vi.mocked(api.chatTurnGoing).mockResolvedValue(false);
  vi.setSystemTime(FRIDAY_SIX + 4 * MINUTE);
  await tickScheduledTasks();
  expect(api.endScheduledRun).toHaveBeenCalledWith("daily", {
    occurrence: new Date(FRIDAY_SIX).toISOString(),
    outcome: "failed",
    chat: chatId,
    reason: "Lost the agent's reply",
  });
  // The task is free again: its next time can run, and Run now.
  expect(kept[0]!.lastRun).toMatchObject({ outcome: "failed" });
});

it("ends a lost reply's chat as failed, drops its watcher and lets it take a new message", async () => {
  apiKeeps(task());
  await tickScheduledTasks();
  const chatId = vi.mocked(api.claimScheduledRun).mock.calls[0]![1].chat!;
  expect(
    chatGoing(getTimesheetChats().chats.find((chat) => chat.id === chatId)!),
  ).toBe(true);

  vi.mocked(api.chatTurnGoing).mockResolvedValue(false);
  vi.setSystemTime(FRIDAY_SIX + 4 * MINUTE);
  await tickScheduledTasks();

  const chat = getTimesheetChats().chats.find((one) => one.id === chatId)!;
  expect(chatGoing(chat)).toBe(false);
  expect(chat.entries.at(-1)).toMatchObject({
    kind: "reply",
    reply: { kind: "failed", message: "Lost the agent's reply" },
  });
  // The turn is no longer followed: a late event changes nothing.
  send({ type: "text", ...turnIds, index: 0, text: "late" });
  expect(getTimesheetChats().chats.find((one) => one.id === chatId)).toEqual(
    chat,
  );
});

it("treats a refusal for good as final: no retry, the hold is released and nothing is ended", async () => {
  apiKeeps(task());
  vi.mocked(api.startTimesheetChat).mockRejectedValue(
    new api.AppApiError("That scheduled task was turned off.", 409, undefined, {
      reason: "disabled",
    }),
  );

  await tickScheduledTasks();

  expect(holdsScheduledRun("daily")).toBe(false);
  vi.setSystemTime(FRIDAY_SIX + 2 * MINUTE);
  await tickScheduledTasks();
  expect(api.startTimesheetChat).toHaveBeenCalledTimes(1);
  expect(api.endScheduledRun).not.toHaveBeenCalled();
  expect(getTimesheetChats().chats).toEqual([]);
});

it("leaves another window's live run alone, and settles a left run only once the local API has no turn", async () => {
  apiKeeps(task());
  await tickScheduledTasks();
  const chatId = vi.mocked(api.claimScheduledRun).mock.calls[0]![1].chat!;
  // This window now only reads the run, as a second window does: it holds
  // nothing, and its copy of the chat says the reply ended.
  resetScheduledTasksForTests();
  send({ type: "ended", ...turnIds, outcome: "done" });
  vi.mocked(api.endScheduledRun).mockClear();

  vi.setSystemTime(FRIDAY_SIX + 2 * MINUTE);
  await tickScheduledTasks();
  expect(api.chatTurnGoing).toHaveBeenCalledWith(chatId);
  expect(api.endScheduledRun).not.toHaveBeenCalled();

  vi.mocked(api.chatTurnGoing).mockResolvedValue(false);
  await tickScheduledTasks();
  expect(api.endScheduledRun).toHaveBeenCalledWith(
    "daily",
    expect.objectContaining({ outcome: "done", chat: chatId }),
  );

  // A question that fails settles nothing.
  kept[0]!.lastRun = { ...kept[0]!.lastRun!, outcome: "running" };
  vi.mocked(api.endScheduledRun).mockClear();
  vi.mocked(api.chatTurnGoing).mockRejectedValue(new Error("offline"));
  await tickScheduledTasks();
  expect(api.endScheduledRun).not.toHaveBeenCalled();
});

it("ticks every 30 seconds, one tick at a time", async () => {
  apiKeeps();
  render(<ScheduledTaskScheduler />);
  await vi.waitFor(() =>
    expect(api.listScheduledTasks).toHaveBeenCalledTimes(1),
  );

  await act(() => vi.advanceTimersByTimeAsync(SCHEDULED_TASK_POLL_MS));
  expect(api.listScheduledTasks).toHaveBeenCalledTimes(2);

  // A tick that takes longer than the interval holds the next one.
  let answer: (tasks: ScheduledTask[]) => void = () => undefined;
  vi.mocked(api.listScheduledTasks).mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve)),
  );
  await act(() => vi.advanceTimersByTimeAsync(SCHEDULED_TASK_POLL_MS));
  await act(() => vi.advanceTimersByTimeAsync(SCHEDULED_TASK_POLL_MS));
  expect(api.listScheduledTasks).toHaveBeenCalledTimes(3);
  await act(async () => answer([]));
  await act(() => vi.advanceTimersByTimeAsync(SCHEDULED_TASK_POLL_MS));
  expect(api.listScheduledTasks).toHaveBeenCalledTimes(4);
});

describe("a task that runs missed times (#1158)", () => {
  const DAY = 24 * 60 * MINUTE;
  // Friday December 4, 2026, 9:00 in Montreal.
  const FRIDAY_NINE = Date.parse("2026-12-04T14:00:00Z");

  /** Ends the run going as done, as its turn's end does. */
  async function replyEnds() {
    send({ type: "ended", ...turnIds, outcome: "done" });
    await vi.waitFor(() => expect(holdsScheduledRun("daily")).toBe(false));
  }

  it("runs the 9:00 time Ajour missed when it opens at 11:00, for the day it was due", async () => {
    vi.setSystemTime(FRIDAY_NINE + 2 * 60 * MINUTE);
    apiKeeps(task({ time: "09:00", catchUp: { runs: 1, days: 7 } }));

    await tickScheduledTasks();

    expect(api.claimScheduledRun).toHaveBeenCalledWith(
      "daily",
      expect.objectContaining({
        kind: "scheduled",
        occurrence: new Date(FRIDAY_NINE).toISOString(),
        outcome: "running",
      }),
    );
    expect(api.startTimesheetChat).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Turn today's commits into entries.",
        context: {
          today: expect.any(String),
          lateRun: { date: "2026-12-04", time: "09:00" },
        },
      }),
    );
    expect(getTimesheetChats().chats[0]?.title).toBe("Daily commits · Dec 4");
  });

  it("runs the latest 3 of 5 missed days, oldest first, one after the other", async () => {
    // Saturday December 5, 10:00: Monday to Friday at 18:00 went by.
    vi.setSystemTime(FRIDAY_SIX + 16 * 60 * MINUTE);
    apiKeeps(
      task({
        catchUp: { runs: 3, days: 7 },
        lastRun: {
          occurrence: new Date(FRIDAY_SIX - 7 * DAY).toISOString(),
          at: FRIDAY_SIX - 7 * DAY + 5 * MINUTE,
          outcome: "done",
        },
      }),
    );

    const claimed: string[] = [];
    for (let tick = 0; tick < 4; tick += 1) {
      turnIds.turnId = `catch-up-turn-${tick}`;
      vi.mocked(api.claimScheduledRun).mockClear();
      await tickScheduledTasks();
      const claim = vi.mocked(api.claimScheduledRun).mock.calls[0]?.[1];
      if (!claim) break;
      claimed.push(claim.occurrence);
      await replyEnds();
      vi.setSystemTime(Date.now() + MINUTE);
    }

    expect(claimed).toEqual([
      new Date(FRIDAY_SIX - 2 * DAY).toISOString(),
      new Date(FRIDAY_SIX - DAY).toISOString(),
      new Date(FRIDAY_SIX).toISOString(),
    ]);
    expect(
      vi
        .mocked(api.startTimesheetChat)
        .mock.calls.map(([start]) => start.context?.lateRun?.date),
    ).toEqual(["2026-12-02", "2026-12-03", "2026-12-04"]);
  });
});

describe("a task that reads a desktop app (#1025)", () => {
  const OUTLOOK = { window: "Calendar", app: "Outlook" };
  const PNG = `data:image/png;base64,${btoa("png bytes")}`;

  beforeEach(() => {
    // jsdom has no object URLs: the chat shows the capture by one.
    URL.createObjectURL = vi.fn(() => "blob:capture");
    URL.revokeObjectURL = vi.fn();
  });

  function desktop(
    answer:
      | { image: string; warning?: string }
      | { failed: string; warning?: string },
  ) {
    const captureWindow = vi.fn(
      async (_request: unknown, _trace?: unknown) => answer,
    );
    window.ajourDesktop = { captureWindow };
    return captureWindow;
  }

  it("captures the app's window and sends it as the first message's image", async () => {
    const captureWindow = desktop({ image: PNG });
    apiKeeps(task({ capture: OUTLOOK }));

    await tickScheduledTasks();

    expect(captureWindow.mock.calls[0]![0]).toEqual(OUTLOOK);
    expect(api.startTimesheetChat).toHaveBeenCalledWith(
      expect.objectContaining({
        images: [{ mediaType: "image/png", data: btoa("encoded-9") }],
      }),
    );
    const { chats, sentImages } = getTimesheetChats();
    expect(chats[0]!.entries[0]).toMatchObject({ kind: "message", images: 1 });
    expect(Object.values(sentImages)).toEqual([["blob:capture"]]);
  });

  it("captures nothing while the agent is busy, then once, right before the start, when it is free", async () => {
    const captureWindow = desktop({ image: PNG });
    apiKeeps(task({ capture: OUTLOOK }));
    vi.mocked(api.agentFreeForScheduledRun)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false);

    // Two tries, a minute apart, while the agent is busy.
    await tickScheduledTasks();
    vi.setSystemTime(FRIDAY_SIX + 2 * MINUTE);
    await tickScheduledTasks();

    expect(api.agentFreeForScheduledRun).toHaveBeenCalledTimes(2);
    expect(captureWindow).not.toHaveBeenCalled();
    expect(api.startTimesheetChat).not.toHaveBeenCalled();
    expect(holdsScheduledRun("daily")).toBe(true);

    vi.setSystemTime(FRIDAY_SIX + 3 * MINUTE);
    await tickScheduledTasks();

    expect(captureWindow).toHaveBeenCalledTimes(1);
    expect(api.startTimesheetChat).toHaveBeenCalledTimes(1);
    expect(captureWindow.mock.invocationCallOrder[0]!).toBeLessThan(
      vi.mocked(api.startTimesheetChat).mock.invocationCallOrder[0]!,
    );
    expect(api.startTimesheetChat).toHaveBeenCalledWith(
      expect.objectContaining({
        images: [{ mediaType: "image/png", data: btoa("encoded-9") }],
      }),
    );
  });

  it("says in the run's notice why the keys after the capture couldn't put the app back, once its reply ends (#1046)", async () => {
    const warning =
      "Ajour needs Accessibility access to press keys in Outlook. Turn on Ajour in System Settings › Privacy & Security › Accessibility";
    desktop({ image: PNG, warning });
    apiKeeps(task({ capture: { ...OUTLOOK, keysAfter: ["Cmd+1"] } }));

    await tickScheduledTasks();
    // The run goes on: its chat starts with the image.
    expect(api.startTimesheetChat).toHaveBeenCalledWith(
      expect.objectContaining({
        images: [{ mediaType: "image/png", data: btoa("encoded-9") }],
      }),
    );
    expect(noticeScheduledRun).not.toHaveBeenCalled();

    const chatId = vi.mocked(api.claimScheduledRun).mock.calls[0]![1].chat!;
    send({ type: "ended", ...turnIds, outcome: "done" });

    await vi.waitFor(() =>
      expect(noticeScheduledRun).toHaveBeenCalledWith(
        "Daily commits",
        { outcome: "done", chat: chatId },
        { warning },
      ),
    );
    // The row records how the run went, never the warning.
    expect(api.endScheduledRun).toHaveBeenCalledWith("daily", {
      occurrence: new Date(FRIDAY_SIX).toISOString(),
      outcome: "done",
      chat: chatId,
    });
  });

  it("says the warning with a capture that failed", async () => {
    const warning =
      "Couldn't press the keys to press after in Outlook's window";
    desktop({ failed: "Couldn't find Outlook's window", warning });
    apiKeeps(task({ capture: { ...OUTLOOK, keysAfter: ["Ctrl+1"] } }));

    await tickScheduledTasks();

    await vi.waitFor(() =>
      expect(noticeScheduledRun).toHaveBeenCalledWith(
        "Daily commits",
        { outcome: "failed", reason: "Couldn't find Outlook's window" },
        { warning },
      ),
    );
  });

  it("keeps the warning of a capture that failed with an error of the system's own (#1046)", async () => {
    const warning =
      "Ajour needs Accessibility access to press keys in Outlook. Turn on Ajour in System Settings › Privacy & Security › Accessibility";
    // Main's answer when desktopCapturer threw and the keys after failed.
    desktop({ failed: "Couldn't read Outlook's window", warning });
    apiKeeps(task({ capture: { ...OUTLOOK, keysAfter: ["Cmd+1"] } }));

    await tickScheduledTasks();

    await vi.waitFor(() =>
      expect(api.endScheduledRun).toHaveBeenCalledWith("daily", {
        occurrence: new Date(FRIDAY_SIX).toISOString(),
        outcome: "failed",
        reason: "Couldn't read Outlook's window",
      }),
    );
    expect(api.startTimesheetChat).not.toHaveBeenCalled();
    expect(noticeScheduledRun).toHaveBeenCalledWith(
      "Daily commits",
      { outcome: "failed", reason: "Couldn't read Outlook's window" },
      { warning },
    );
  });

  it("asks nothing before starting a run that reads no desktop app", async () => {
    apiKeeps(task());

    await tickScheduledTasks();

    expect(api.agentFreeForScheduledRun).not.toHaveBeenCalled();
    expect(api.startTimesheetChat).toHaveBeenCalledTimes(1);
  });

  it("captures again when the agent turned busy between the capture and the start, with the claim's settings, and names them in the start", async () => {
    let shots = 0;
    const captureWindow = vi.fn(async () => ({
      image: `data:image/png;base64,${btoa(`shot ${++shots}`)}`,
    }));
    window.ajourDesktop = { captureWindow };
    apiKeeps(task({ capture: OUTLOOK }));
    vi.mocked(api.startTimesheetChat).mockRejectedValueOnce(
      new api.AppApiError("Another agent turn or run is going.", 409),
    );

    await tickScheduledTasks();
    vi.setSystemTime(FRIDAY_SIX + 2 * MINUTE);
    await tickScheduledTasks();

    expect(captureWindow).toHaveBeenCalledTimes(2);
    expect(api.startTimesheetChat).toHaveBeenLastCalledWith(
      expect.objectContaining({
        // The second shot: "shot 2" is 6 bytes.
        images: [{ mediaType: "image/png", data: btoa("encoded-6") }],
        scheduled: expect.objectContaining({ capture: OUTLOOK }),
      }),
    );
  });

  it("stops a waiting run whose desktop app changed since its claim, capturing nothing more and telling nothing", async () => {
    const captureWindow = desktop({ image: PNG });
    apiKeeps(task({ capture: OUTLOOK }));
    vi.mocked(api.startTimesheetChat).mockRejectedValueOnce(
      new api.AppApiError("Another agent turn or run is going.", 409),
    );
    await tickScheduledTasks();

    kept[0]!.capture = { window: "Inbox", app: "Outlook" };
    vi.setSystemTime(FRIDAY_SIX + 2 * MINUTE);
    await tickScheduledTasks();

    expect(captureWindow).toHaveBeenCalledTimes(1);
    expect(api.startTimesheetChat).toHaveBeenCalledTimes(1);
    expect(api.endScheduledRun).toHaveBeenCalledWith("daily", {
      occurrence: new Date(FRIDAY_SIX).toISOString(),
      outcome: "stopped",
      reason: "Changed before it started",
    });
    expect(noticeScheduledRun).not.toHaveBeenCalled();
  });

  it("ends the run as failed with the capture's reason, and starts no chat, when the screen is locked", async () => {
    desktop({ failed: "Your screen was locked" });
    apiKeeps(task({ capture: OUTLOOK }));

    await tickScheduledTasks();

    await vi.waitFor(() =>
      expect(api.endScheduledRun).toHaveBeenCalledWith("daily", {
        occurrence: new Date(FRIDAY_SIX).toISOString(),
        outcome: "failed",
        reason: "Your screen was locked",
      }),
    );
    expect(api.startTimesheetChat).not.toHaveBeenCalled();
    expect(getTimesheetChats().chats).toEqual([]);
    expect(holdsScheduledRun("daily")).toBe(false);
    expect(noticeScheduledRun).toHaveBeenCalledWith("Daily commits", {
      outcome: "failed",
      reason: "Your screen was locked",
    });
  });

  it("fails the run when Ajour runs without the desktop app's capture", async () => {
    apiKeeps(task({ capture: OUTLOOK }));

    await tickScheduledTasks();

    await vi.waitFor(() =>
      expect(api.endScheduledRun).toHaveBeenCalledWith(
        "daily",
        expect.objectContaining({ outcome: "failed" }),
      ),
    );
    expect(api.startTimesheetChat).not.toHaveBeenCalled();
  });
});
