// @vitest-environment jsdom
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type {
  AgentRunnerOverview,
  AgentRunStarted,
  AgentTaskStatus,
  AgentTurnEvent,
} from "@ajour/shared/agent-runs";
import type { AgentSession, AgentsSnapshot } from "@ajour/shared/agent-tools";
import { TooltipProvider } from "@/components/ui/tooltip";
import * as api from "@/lib/app-api";
import { receiveAgentTurnEvent } from "@/lib/agent-turns";
import { refreshAgentRunner } from "@/lib/agent-runner";
import { localStore } from "@/lib/local-store";
import { ShortcutProvider } from "@/lib/shortcut-handlers";
import { publishShownEntrySelection } from "@/lib/shown-entry-selection";
import {
  TIMESHEET_CHATS_STORAGE_KEY,
  adoptTaskChat,
  resetTimesheetChatsForTests,
} from "@/lib/timesheet-chats";
import {
  installDomShims,
  renderRoutes,
  stubNarrowView,
} from "@/test-support/dom";
import {
  closeAgentPanel,
  openAgentPanel,
  setAgentsSnapshot,
  useAgentBridgeState,
} from "./agent-bridge-state";
import { AgentPanelHost } from "./agent-panel-host";

/*
 * The agent panel: a home that knows the shown week, chats about the
 * timesheet that send the page's selection and week, receipts with one
 * Undo, the slash menu, and the cards of what agents do on their own. The
 * local API module is mocked; a turn's events reach the panel as they come
 * from the window's stream.
 */

vi.mock("@/lib/app-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-api")>()),
  startTimesheetChat: vi.fn(),
  startAgentRun: vi.fn(),
  cancelAgentTurn: vi.fn(),
  getAgentRunner: vi.fn(),
  answerAgentQuestion: vi.fn(),
  dismissAgentSession: vi.fn(),
  stopAgentRun: vi.fn(),
  markAgentsSeen: vi.fn(),
  undoScheduledTaskWrite: vi.fn(),
  answerToolApproval: vi.fn(),
}));

vi.mock("@/lib/chat-image-encode", () => ({
  encodeChatImage: vi.fn(async (blob: Blob) => ({
    mediaType: blob.type,
    data: "aGk=",
  })),
}));

let urls = 0;
beforeAll(async () => {
  installDomShims();
  // The host loads the panel on first open; load it once before the tests.
  await import("@/features/agents/agent-panel");
  URL.createObjectURL = vi.fn(() => `blob:image-${(urls += 1)}`);
  URL.revokeObjectURL = vi.fn();
});

const MINUTE = 60_000;
const SHOWN = "2026-11-25";
const WEEK_OF = "2026-11-23";

const workday: AgentTaskStatus = {
  pluginId: "workday",
  pluginName: "Workday",
  taskId: "enter",
  label: "Enter in Workday",
  placement: "submit-week",
  estimateMinutes: 4,
  settings: [],
  values: {},
  blockers: [],
};

const RUNNER: AgentRunnerOverview = {
  settings: {
    cli: "claude-code",
    browserMode: "my-chrome",
    model: "",
    permission: "full",
  },
  clis: [
    {
      id: "claude-code",
      label: "Claude Code",
      supported: true,
      installed: true,
    },
  ],
  tasks: [workday],
  currentRun: null,
};

const EMPTY: AgentsSnapshot = {
  sessions: [],
  openQuestions: [],
  activity: [],
  errors: [],
  seenAt: 0,
};

const Shell = ({ children }: { children: ReactNode }) => (
  <ShortcutProvider>
    <TooltipProvider>{children}</TooltipProvider>
  </ShortcutProvider>
);

/** Shows the panel's open state as the indicator would toggle it. */
function OpenState() {
  const { panelOpen } = useAgentBridgeState();
  return <output data-testid="open">{String(panelOpen)}</output>;
}

async function renderPanel() {
  await renderRoutes({
    shell: Shell,
    routes: {
      "/": () => (
        <div className="flex">
          <OpenState />
          <AgentPanelHost shownDate={SHOWN} />
        </div>
      ),
    },
  });
  act(openAgentPanel);
  return screen.findByRole("complementary", { name: "Agent" });
}

const textOf = (element: Element | null) => element?.textContent ?? "";
const valueOf = (element: Element) => (element as HTMLTextAreaElement).value;

const composer = () => screen.getByRole("combobox", { name: "Message" });

function type(text: string) {
  fireEvent.change(composer(), { target: { value: text } });
}

function send(event: AgentTurnEvent) {
  act(() => receiveAgentTurnEvent(event));
}
/** Each test's turn has its own id: the window keeps a turn's events. */
const ids = { turnId: "turn-0", conversationId: "conv-1" };
let turns = 0;
/** What the API's snapshot holds, which marking the panel seen answers. */
let snapshotNow: AgentsSnapshot;
function showSnapshot(snapshot: AgentsSnapshot) {
  snapshotNow = snapshot;
  setAgentsSnapshot(snapshot);
}

/** Two saved entries on Monday, and their ids. */
function twoEntries() {
  localStore.addProject({
    name: "Atlas",
    color: "#6366f1",
    tasks: [{ name: "Dev" }],
  });
  const project = localStore
    .snapshot()
    .projects.find((candidate) => candidate.name === "Atlas")!;
  for (const note of ["standup", "Stand-up"]) {
    localStore.saveManualTimeEntry({
      localDate: WEEK_OF,
      projectId: project._id,
      taskId: project.tasks[0]!._id,
      note,
      durationMs: 25 * MINUTE,
    });
  }
  saved = localStore
    .snapshot()
    .timesheetEntries.filter((entry) => entry.localDate === WEEK_OF)
    .map((entry) => entry._id);
  return saved;
}

/** Entries a test saved, deleted after it. */
let saved: string[] = [];

beforeEach(async () => {
  // Tuesday of the shown week: Monday is over, the rest still ahead.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 24, 12));
  stubNarrowView(false);
  window.localStorage.removeItem(TIMESHEET_CHATS_STORAGE_KEY);
  resetTimesheetChatsForTests();
  vi.mocked(api.getAgentRunner).mockResolvedValue(RUNNER);
  turns += 1;
  ids.turnId = `turn-${turns}`;
  vi.mocked(api.markAgentsSeen).mockImplementation(async () => snapshotNow);
  vi.mocked(api.cancelAgentTurn).mockResolvedValue({ cancelled: true });
  vi.mocked(api.startTimesheetChat).mockImplementation(async () => ({
    id: ids.turnId,
    conversationId: "conv-1",
    task: "timesheet.chat",
    chat: "chat",
    state: "running",
  }));
  showSnapshot(EMPTY);
  await refreshAgentRunner();
});

afterEach(() => {
  if (saved.length) localStore.deleteTimesheetEntries(saved);
  saved = [];
  vi.useRealTimers();
  act(closeAgentPanel);
  publishShownEntrySelection([]);
  cleanup();
  vi.clearAllMocks();
});

it("opens on the shown week with what it needs, and a suggestion fills the composer", async () => {
  twoEntries();
  const panel = await renderPanel();
  const week = within(panel).getByRole("region", { name: "This week" });
  expect(textOf(week)).toContain("0:50");
  expect(textOf(week)).toContain("of 40:00 this week");
  expect(textOf(panel)).toContain("Monday is 7h10 short");
  expect(textOf(panel)).toContain("Tidy the “standup” entries");
  // The plugin's task sits with them, with its estimate.
  expect(textOf(panel)).toContain("Workday plugin · about 4 min");
  await waitFor(() => expect(document.activeElement).toBe(composer()));

  fireEvent.click(
    within(panel).getByRole("button", { name: /Tidy the “standup” entries/ }),
  );
  expect(valueOf(composer())).toBe(
    "Give the entries of the week of Nov 23 named “standup” and “Stand-up” one name, “standup”.",
  );
});

it("sends the page's selection and week with a message, and streams the reply with its follow-ups", async () => {
  const [first, second] = twoEntries();
  publishShownEntrySelection([first!, second!]);
  const panel = await renderPanel();
  expect(within(panel).getByText("2 selected")).toBeTruthy();
  expect(within(panel).getByText("Week of Nov 23")).toBeTruthy();

  type("Call these Daily standup");
  fireEvent.keyDown(composer(), { key: "Enter" });

  await waitFor(() =>
    expect(api.startTimesheetChat).toHaveBeenCalledWith({
      task: "timesheet.chat",
      chat: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/),
      message: "Call these Daily standup",
      context: {
        today: expect.any(String),
        weekOf: WEEK_OF,
        selectedEntryIds: [first, second],
      },
      permission: "full",
    }),
  );
  expect(valueOf(composer())).toBe("");
  const log = within(panel).getByRole("log", { name: "Messages" });
  expect(textOf(log)).toContain("2 entries");
  expect(textOf(within(panel).getByRole("status"))).toContain("Thinking…");
  // The header names the chat by its first message.
  expect(
    within(panel).getByRole("button", { name: /Call these Daily standup/ }),
  ).toBeTruthy();

  send({ type: "started", ...ids });
  send({ type: "text", ...ids, index: 0, text: "Done.\n" });
  send({
    type: "text",
    ...ids,
    index: 1,
    text: "Follow-ups: Same for November | Split Thursday",
  });
  expect(textOf(log)).toContain("Done.");
  expect(textOf(log)).not.toContain("Follow-ups");
  expect(within(panel).getByRole("button", { name: "Stop" })).toBeTruthy();
  send({ type: "ended", ...ids, outcome: "done" });

  const pill = await within(panel).findByRole("button", {
    name: "Same for November",
  });
  fireEvent.click(pill);
  await waitFor(() =>
    expect(api.startTimesheetChat).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: "Same for November" }),
    ),
  );
});

it("shows a write's receipt with only the changed parts lit, and its one Undo", async () => {
  const entryIds = twoEntries();
  const panel = await renderPanel();
  type("Rename them");
  fireEvent.click(within(panel).getByRole("button", { name: "Send" }));
  await waitFor(() => expect(api.startTimesheetChat).toHaveBeenCalled());
  send({ type: "started", ...ids });

  const before = localStore.snapshot().timesheetEntries;
  const { undoToken } = localStore.runWithUndo(() => {
    for (const entryId of entryIds) {
      const entry = before.find((candidate) => candidate._id === entryId)!;
      localStore.updateTimesheetEntry(entryId, {
        projectId: entry.projectId,
        taskId: entry.taskId,
        note: "Daily standup",
        durationMs: entry.durationMs,
      });
    }
  });
  const state = (note: string) => ({
    date: WEEK_OF,
    note,
    label: "Atlas / Dev",
    minutes: 25,
  });
  send({
    type: "action",
    ...ids,
    action: {
      id: "req-1",
      kind: "timesheet",
      text: "Edited 2 entries",
      entryCount: 2,
      entries: [
        {
          entryId: entryIds[0]!,
          before: state("standup"),
          after: state("Daily standup"),
        },
        {
          entryId: entryIds[1]!,
          before: state("Stand-up"),
          after: state("Daily standup"),
        },
      ],
      undoToken: undoToken!,
    },
  });

  const receipt = within(panel).getByText("Edited 2 entries").closest("li")!;
  expect(textOf(receipt)).toContain("· 0:50");
  const lit = receipt.querySelectorAll("mark");
  expect([...lit].map((mark) => mark.textContent)).toEqual([
    "Daily standup (was standup)",
    "Daily standup (was Stand-up)",
  ]);
  // The label and the time didn't change: nothing lights them.
  expect(within(receipt).getAllByText(/Atlas \/ Dev/)).toHaveLength(2);

  fireEvent.click(within(receipt).getByRole("button", { name: "Undo" }));
  expect(within(receipt).getByText("Undone")).toBeTruthy();
  expect(
    localStore
      .snapshot()
      .timesheetEntries.filter((entry) => entryIds.includes(entry._id))
      .map((entry) => entry.note),
  ).toEqual(["standup", "Stand-up"]);
});

it("says why Undo can't undo a write any more", async () => {
  const panel = await renderPanel();
  type("Rename");
  fireEvent.keyDown(composer(), { key: "Enter" });
  await waitFor(() => expect(api.startTimesheetChat).toHaveBeenCalled());
  send({
    type: "action",
    ...ids,
    action: {
      id: "req-2",
      kind: "timesheet",
      text: "Stopped the entry",
      undoToken: "gone",
    },
  });
  fireEvent.click(within(panel).getByRole("button", { name: "Undo" }));
  expect(textOf(within(panel).getByRole("alert"))).toContain(
    "That change can't be undone any more.",
  );
});

it("shows a scheduled task the chat added as a line whose Undo the local API answers (#1023)", async () => {
  const panel = await renderPanel();
  type("Every weekday at 6pm, turn my commits into entries");
  fireEvent.keyDown(composer(), { key: "Enter" });
  await waitFor(() => expect(api.startTimesheetChat).toHaveBeenCalled());
  send({ type: "started", ...ids });
  for (const [id, text, undoToken] of [
    ["receipt-1", "Scheduled Daily commits · Weekdays at 18:00", "token-1"],
    ["receipt-2", "Removed the scheduled task Weekly review", "token-2"],
  ]) {
    send({
      type: "action",
      ...ids,
      action: { id: id!, kind: "scheduled_task", text: text!, undoToken },
    });
  }
  vi.mocked(api.undoScheduledTaskWrite)
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error("That change can't be undone any more."));

  const created = within(panel)
    .getByText("Scheduled Daily commits · Weekdays at 18:00")
    .closest("li")!;
  fireEvent.click(within(created).getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(within(created).getByText("Undone")).toBeTruthy());
  expect(api.undoScheduledTaskWrite).toHaveBeenCalledWith("token-1");

  const removed = within(panel)
    .getByText("Removed the scheduled task Weekly review")
    .closest("li")!;
  fireEvent.click(within(removed).getByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(textOf(within(removed).getByRole("alert"))).toContain(
      "That change can't be undone any more.",
    ),
  );
  expect(api.undoScheduledTaskWrite).toHaveBeenLastCalledWith("token-2");
});

/** A run an agent started with start_agent_task, as the window hears of it. */
const agentStartedRun = (chat: string) => ({
  id: "run-7",
  pluginId: "workday",
  taskId: "enter",
  weekOf: WEEK_OF,
  sessionId: "s7",
  startedAt: 0,
  chat,
  turnId: `${ids.turnId}-task`,
  conversationId: "conv-task",
});

it("adds a task chat the chat started to Recent without leaving the chat, and its receipt opens it (#1038)", async () => {
  const panel = await renderPanel();
  type("Submit this week to Workday");
  fireEvent.keyDown(composer(), { key: "Enter" });
  await waitFor(() => expect(api.startTimesheetChat).toHaveBeenCalled());
  send({ type: "started", ...ids });

  act(() =>
    adoptTaskChat({
      run: agentStartedRun("task-chat-7"),
      label: "Enter in Workday",
    }),
  );
  send({
    type: "action",
    ...ids,
    action: {
      id: "receipt-7",
      kind: "task_started",
      text: "Started Enter in Workday · Week of Nov 23",
      taskChat: {
        chat: "task-chat-7",
        label: "Enter in Workday",
        weekOf: WEEK_OF,
      },
    },
  });

  // The asking chat stays open, with the receipt in its reply.
  const log = within(panel).getByRole("log", { name: "Messages" });
  expect(textOf(log)).toContain("Submit this week to Workday");
  const receipt = within(log)
    .getByText("Started Enter in Workday · Week of Nov 23")
    .closest("li")!;
  // The run streams into its own chat, which the window follows already.
  send({
    type: "text",
    turnId: `${ids.turnId}-task`,
    conversationId: "conv-task",
    index: 0,
    text: "Opening Workday.",
  });
  expect(textOf(log)).not.toContain("Opening Workday.");

  fireEvent.click(
    within(receipt).getByRole("button", { name: "Open Enter in Workday" }),
  );
  const opened = await within(panel).findByRole("log", { name: "Messages" });
  expect(textOf(opened)).toContain("Enter in Workday for the week of Nov 23.");
  expect(textOf(opened)).toContain("Opening Workday.");
  expect(textOf(panel)).toContain("Enter in Workday · Week of Nov 23");
});

it("names the client that started a task chat in its first message, and keeps the open chat (#1038)", async () => {
  const panel = await renderPanel();

  act(() =>
    adoptTaskChat({
      run: agentStartedRun("task-chat-8"),
      label: "Enter in Workday",
      startedBy: "Claude Code",
    }),
  );
  // A second word of the same chat changes nothing.
  act(() =>
    adoptTaskChat({
      run: agentStartedRun("task-chat-8"),
      label: "Enter in Workday",
      startedBy: "Claude Code",
    }),
  );

  // The home stays, and lists it in Recent.
  const recent = await within(panel).findByRole("region", { name: "Recent" });
  expect(within(recent).getAllByRole("button")).toHaveLength(1);
  expect(textOf(recent)).toContain("Enter in Workday · Week of Nov 23");
  fireEvent.click(
    within(recent).getByRole("button", { name: /Enter in Workday/ }),
  );
  const log = await within(panel).findByRole("log", { name: "Messages" });
  expect(textOf(log)).toContain(
    "Claude Code started Enter in Workday for the week of Nov 23.",
  );
});

/** Opens the composer's permission picker and picks `mode`. */
async function pickPermission(panel: HTMLElement, mode: string) {
  fireEvent.click(within(panel).getByRole("button", { name: /^Permissions:/ }));
  const modes = await screen.findByRole("group", { name: "Permissions" });
  fireEvent.click(within(modes).getByRole("button", { name: mode }));
}

it("keeps each chat's permission mode from the composer's picker, and starts a new chat in the default (#1039)", async () => {
  const panel = await renderPanel();
  const picker = () =>
    within(panel).getByRole("button", { name: /^Permissions:/ });
  expect(picker().getAttribute("aria-label")).toBe("Permissions: Full access");

  await pickPermission(panel, "Read only");
  expect(textOf(document.body)).toContain(
    "Reads and answers. Changes nothing.",
  );
  await waitFor(() =>
    expect(picker().getAttribute("aria-label")).toBe("Permissions: Read only"),
  );
  type("What did I log on Monday?");
  fireEvent.keyDown(composer(), { key: "Enter" });
  await waitFor(() =>
    expect(api.startTimesheetChat).toHaveBeenLastCalledWith(
      expect.objectContaining({ permission: "read" }),
    ),
  );
  send({ type: "started", ...ids });
  send({ type: "ended", ...ids, outcome: "done" });
  expect(
    JSON.parse(window.localStorage.getItem(TIMESHEET_CHATS_STORAGE_KEY)!)[0],
  ).toMatchObject({ permission: "read" });

  // A new chat starts in the default; the first one keeps its own.
  fireEvent.click(within(panel).getByRole("button", { name: "New chat" }));
  await waitFor(() =>
    expect(picker().getAttribute("aria-label")).toBe(
      "Permissions: Full access",
    ),
  );
  const recent = await within(panel).findByRole("region", { name: "Recent" });
  fireEvent.click(
    within(recent).getByRole("button", { name: /What did I log on Monday/ }),
  );
  await waitFor(() =>
    expect(picker().getAttribute("aria-label")).toBe("Permissions: Read only"),
  );
});

it("starts a new chat in the mode Settings › Agents sets as the default (#1039)", async () => {
  vi.mocked(api.getAgentRunner).mockResolvedValue({
    ...RUNNER,
    settings: { ...RUNNER.settings, permission: "read" },
  });
  await refreshAgentRunner();
  const panel = await renderPanel();
  expect(
    within(panel)
      .getByRole("button", { name: /^Permissions:/ })
      .getAttribute("aria-label"),
  ).toBe("Permissions: Read only");

  type("Rename these to Review");
  fireEvent.keyDown(composer(), { key: "Enter" });

  await waitFor(() =>
    expect(api.startTimesheetChat).toHaveBeenLastCalledWith(
      expect.objectContaining({ permission: "read" }),
    ),
  );
});

/** A write an Ask chat's agent asked for, as the window hears of it. */
function askFor(id: string, tool: string, input: Record<string, unknown>) {
  send({
    type: "approval",
    ...ids,
    approval: { id, tool, input, expiresAt: Date.now() + 50_000 },
  });
}

it("asks before an Ask chat's write, and Allow sends the answer until the local API settles it (#1040)", async () => {
  vi.mocked(api.answerToolApproval).mockResolvedValue({ answered: true });
  const panel = await renderPanel();
  await pickPermission(panel, "Ask");
  type("Submit this week to Workday");
  fireEvent.keyDown(composer(), { key: "Enter" });
  await waitFor(() =>
    expect(api.startTimesheetChat).toHaveBeenLastCalledWith(
      expect.objectContaining({ permission: "ask" }),
    ),
  );
  send({ type: "started", ...ids });
  askFor("a1", "start_agent_task", {
    pluginId: "workday",
    taskId: "enter",
  });

  const card = within(panel).getByRole("group", {
    name: "Start Enter in Workday for this week?",
  });
  const allow = within(card).getByRole("button", { name: "Allow" });
  // Nothing was being typed, so Allow takes the focus.
  expect(document.activeElement).toBe(allow);
  fireEvent.click(allow);
  expect(api.answerToolApproval).toHaveBeenCalledWith(
    ids.turnId,
    "a1",
    "allow",
  );
  await waitFor(() => expect(allow.hasAttribute("disabled")).toBe(true));
  send({
    type: "approval-settled",
    ...ids,
    id: "a1",
    outcome: "allowed",
  });
  expect(within(card).queryByRole("button")).toBeNull();
  expect(textOf(card)).toContain("Allowed");
  send({ type: "ended", ...ids, outcome: "done" });
  // A settled card is kept with the chat.
  expect(
    JSON.parse(window.localStorage.getItem(TIMESHEET_CHATS_STORAGE_KEY)!)[0]
      .entries[1],
  ).toMatchObject({ kind: "approval", state: "allowed" });
});

it("waits again when an answer doesn't arrive, and says a card ran out or was withdrawn (#1040)", async () => {
  vi.mocked(api.answerToolApproval).mockRejectedValue(new Error("offline"));
  const [entry] = twoEntries();
  const panel = await renderPanel();
  await pickPermission(panel, "Ask");
  type("Delete Monday's standup");
  fireEvent.keyDown(composer(), { key: "Enter" });
  await waitFor(() => expect(api.startTimesheetChat).toHaveBeenCalled());
  send({ type: "started", ...ids });
  askFor("a2", "delete_entries", { entryIds: [entry] });

  const card = within(panel).getByRole("group", {
    name: "Delete the Atlas · Dev entry of Nov 23?",
  });
  fireEvent.click(within(card).getByRole("button", { name: "Deny" }));
  expect(api.answerToolApproval).toHaveBeenCalledWith(ids.turnId, "a2", "deny");
  // The answer didn't arrive: the card takes one again.
  await waitFor(() =>
    expect(
      within(card)
        .getByRole("button", { name: "Deny" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  send({
    type: "approval-settled",
    ...ids,
    id: "a2",
    outcome: "expired",
  });
  expect(textOf(card)).toContain("Not answered in time");

  askFor("a3", "stop_timer", {});
  fireEvent.click(within(panel).getByRole("button", { name: "Stop" }));
  send({ type: "ended", ...ids, outcome: "cancelled" });
  const stopped = within(panel).getByRole("group", {
    name: "Stop the running timer?",
  });
  expect(textOf(stopped)).toContain("Withdrawn");
});

it("stops a reply, and shows the API's refusal as the reply's failure", async () => {
  const panel = await renderPanel();
  type("Hello");
  fireEvent.keyDown(composer(), { key: "Enter" });
  await waitFor(() => expect(api.startTimesheetChat).toHaveBeenCalled());
  fireEvent.click(within(panel).getByRole("button", { name: "Stop" }));
  expect(api.cancelAgentTurn).toHaveBeenCalledWith(ids.turnId);
  send({ type: "ended", ...ids, outcome: "cancelled" });
  expect(textOf(panel)).toContain("Stopped.");

  vi.mocked(api.startTimesheetChat).mockRejectedValueOnce(
    new Error("Pick an installed agent in Settings › Agents."),
  );
  type("Again");
  fireEvent.keyDown(composer(), { key: "Enter" });
  expect(textOf(await within(panel).findByRole("alert"))).toContain(
    "Pick an installed agent in Settings › Agents.",
  );
});

it("keeps a stopped message's turn apart from the next message's", async () => {
  // Each start answers when the test says: Stop comes before the first does.
  const starts: ((turnId: string) => void)[] = [];
  vi.mocked(api.startTimesheetChat).mockImplementation(
    () =>
      new Promise((resolve) => {
        starts.push((turnId) =>
          resolve({
            id: turnId,
            conversationId: "conv-1",
            task: "timesheet.chat",
            chat: "chat",
            state: "running",
          }),
        );
      }),
  );
  const panel = await renderPanel();
  type("Delete Monday");
  fireEvent.keyDown(composer(), { key: "Enter" });
  await waitFor(() => expect(starts).toHaveLength(1));
  fireEvent.click(within(panel).getByRole("button", { name: "Stop" }));
  expect(textOf(panel)).toContain("Stopped.");
  type("Show Monday");
  fireEvent.keyDown(composer(), { key: "Enter" });
  await waitFor(() => expect(starts).toHaveLength(2));

  // The stopped message's turn starts late: it is cancelled, and the
  // message sent after it keeps waiting for its own.
  await act(async () => starts[0]!("turn-stopped"));
  await waitFor(() =>
    expect(api.cancelAgentTurn).toHaveBeenCalledExactlyOnceWith("turn-stopped"),
  );
  await act(async () => starts[1]!("turn-next"));
  send({
    type: "text",
    turnId: "turn-stopped",
    conversationId: "conv-1",
    index: 0,
    text: "Deleted Monday.",
  });
  send({
    type: "text",
    turnId: "turn-next",
    conversationId: "conv-1",
    index: 0,
    text: "Monday has two entries.",
  });
  expect(textOf(panel)).toContain("Monday has two entries.");
  expect(textOf(panel)).not.toContain("Deleted Monday.");
  expect(api.cancelAgentTurn).toHaveBeenCalledTimes(1);

  // A write the stopped turn made before the Stop reached it still shows.
  send({
    type: "action",
    turnId: "turn-stopped",
    conversationId: "conv-1",
    action: { id: "late-write", kind: "timesheet", text: "Deleted 2 entries" },
  });
  expect(textOf(panel)).toContain("Deleted 2 entries");
});

/** What the API answers a task's start: its run, the first turn of its chat. */
function startedRun(overrides: Partial<AgentRunStarted> = {}) {
  vi.mocked(api.startAgentRun).mockImplementation(async (request) => ({
    id: "run-1",
    pluginId: request.pluginId,
    taskId: request.taskId,
    weekOf: request.weekOf,
    sessionId: "s1",
    startedAt: 0,
    chat: request.chat!,
    turnId: ids.turnId,
    conversationId: "conv-task",
    ...overrides,
  }));
}

it("opens the slash menu at a slash: a starter fills the request, a plugin task starts its run", async () => {
  startedRun();
  await renderPanel();
  type("/");
  const menu = await screen.findByRole("listbox", {
    name: "Starters and plugin tasks",
  });
  const options = within(menu).getAllByRole("option");
  expect(options.map((option) => option.textContent)).toEqual([
    "/renameRename entries",
    "/moveMove entries to a project",
    "/splitSplit an entry",
    "/gapsFill the week's gaps",
    "/calendarFill the week from a calendar screenshot",
    "/scheduleSchedule a task",
    "/notesWrite missing notes",
    "/enter-in-workdayEnter in Workdayabout 4 min",
  ]);
  expect(composer().getAttribute("aria-activedescendant")).toBe(options[0]!.id);

  fireEvent.keyDown(composer(), { key: "ArrowDown" });
  expect(options[1]!.getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(composer(), { key: "Enter" });
  expect(valueOf(composer())).toBe("Move these entries to ");
  expect(screen.queryByRole("listbox")).toBeNull();

  // Escape closes the menu, and the panel stays.
  type("/work");
  expect(await screen.findByRole("listbox")).toBeTruthy();
  fireEvent.keyDown(composer(), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  expect(textOf(screen.getByTestId("open"))).toContain("true");

  type("/enter");
  fireEvent.keyDown(composer(), { key: "Enter" });
  await waitFor(() =>
    expect(api.startAgentRun).toHaveBeenCalledWith({
      pluginId: "workday",
      taskId: "enter",
      weekOf: WEEK_OF,
      chat: expect.any(String),
    }),
  );
  expect(valueOf(composer())).toBe("");
});

it("starts a plugin task as a chat: Ajour's message, the run streaming as its reply, and its card on top", async () => {
  startedRun({ mcpTurnedOn: true });
  const panel = await renderPanel();
  type("/enter");
  fireEvent.keyDown(composer(), { key: "Enter" });

  const log = await within(panel).findByRole("log", { name: "Messages" });
  expect(textOf(log)).toContain("Enter in Workday for the week of Nov 23.");
  expect(textOf(log)).toContain(
    "Turned on MCP so Enter in Workday can reach your timesheet. Turn it off in Settings › MCP.",
  );
  expect(textOf(panel)).toContain("Enter in Workday · Week of Nov 23");
  const chat = vi.mocked(api.startAgentRun).mock.calls[0]![0].chat!;
  expect(
    JSON.parse(window.localStorage.getItem(TIMESHEET_CHATS_STORAGE_KEY)!)[0],
  ).toMatchObject({
    id: chat,
    task: { pluginId: "workday", runId: "run-1", sessionId: "s1" },
  });

  // The run's session shows as its card, with its question, at the top of
  // the chat only.
  const question = {
    status: "open" as const,
    id: "q1",
    client: { id: "c1", name: "Claude Code, timesheet chat" },
    sessionId: "s1",
    text: "Which project gets the 2 hours?",
    askedAt: Date.now(),
  };
  act(() =>
    showSnapshot({
      ...EMPTY,
      sessions: [
        session({
          runId: "run-1",
          client: { id: "c1", name: "Claude Code, timesheet chat" },
        }),
      ],
      openQuestions: [question],
    }),
  );
  const card = await within(panel).findByRole("region", {
    name: "Enter in Workday",
  });
  expect(textOf(card)).toContain("Claude Code · Working");
  expect(
    within(panel).getByRole("region", { name: "Claude Code asks" }),
  ).toBeTruthy();
  // The run's state is kept with the chat, for after a restart.
  expect(
    JSON.parse(window.localStorage.getItem(TIMESHEET_CHATS_STORAGE_KEY)!)[0]
      .task.state,
  ).toBe("active");
  send({
    type: "started",
    turnId: ids.turnId,
    conversationId: "conv-task",
  });
  send({
    type: "text",
    turnId: ids.turnId,
    conversationId: "conv-task",
    index: 0,
    text: "Opening Workday.",
  });
  expect(textOf(log)).toContain("Opening Workday.");

  // Stop in the composer stops the run's turn, as the card's Stop does.
  const stops = within(panel).getAllByRole("button", { name: "Stop" });
  expect(stops).toHaveLength(2);
  fireEvent.click(stops.at(-1)!);
  await waitFor(() =>
    expect(api.cancelAgentTurn).toHaveBeenCalledWith(ids.turnId),
  );

  // The home lists the task chat with the others, and leaves its card to it.
  fireEvent.click(within(panel).getByRole("button", { name: "New chat" }));
  const recent = await within(panel).findByRole("region", { name: "Recent" });
  expect(textOf(recent)).toContain(
    "Agent task, working: Enter in Workday · Week of Nov 23",
  );
  expect(
    within(panel).queryByRole("region", { name: "Enter in Workday" }),
  ).toBeNull();
  expect(
    within(panel).queryByRole("region", { name: "Claude Code asks" }),
  ).toBeNull();
});

const session = (overrides: Partial<AgentSession>): AgentSession => ({
  id: "s1",
  client: { id: "c1", name: "Claude Code" },
  title: "Enter in Workday",
  state: "active",
  startedAt: Date.now() - 60_000,
  deadlineAt: Date.now() + 30 * MINUTE,
  messages: [{ kind: "update", at: Date.now(), text: "Reading the week" }],
  ...overrides,
});

it("shows a running run as a card with Stop and an agent's question with its choices", async () => {
  vi.mocked(api.answerAgentQuestion).mockImplementation(async () => ({
    ...snapshotNow,
    openQuestions: [],
  }));
  vi.mocked(api.stopAgentRun).mockResolvedValue(EMPTY);
  showSnapshot({
    ...EMPTY,
    sessions: [session({ runId: "run-1" })],
    openQuestions: [
      {
        status: "open",
        id: "q1",
        client: { id: "c1", name: "Claude Code" },
        sessionId: "s1",
        text: "Which project gets the 2 hours?",
        choices: ["Acme", "Globex"],
        askedAt: Date.now(),
      },
    ],
  });
  const panel = await renderPanel();
  const run = within(panel).getByRole("region", { name: "Enter in Workday" });
  expect(textOf(run)).toContain("Reading the week");
  expect(textOf(run)).toContain("Claude Code · Working · 30 min left");
  const question = within(panel).getByRole("region", {
    name: "Claude Code asks",
  });
  fireEvent.click(within(question).getByRole("button", { name: "Globex" }));
  await waitFor(() =>
    expect(api.answerAgentQuestion).toHaveBeenCalledWith("q1", "Globex"),
  );
  fireEvent.click(within(run).getByRole("button", { name: "Stop" }));
  await waitFor(() => expect(api.stopAgentRun).toHaveBeenCalledWith("run-1"));
});

it("keeps an external session's messages behind its card, and an ended run's link", async () => {
  showSnapshot({
    ...EMPTY,
    sessions: [
      session({
        id: "s2",
        title: "Check Jira",
        state: "done",
        endedAt: Date.now(),
        messages: [
          { kind: "update", at: Date.now(), text: "Found 3 tickets" },
          { kind: "end", at: Date.now(), outcome: "done", summary: "All set" },
        ],
      }),
      session({
        id: "s3",
        runId: "run-2",
        state: "done",
        endedAt: Date.now() - 1000,
        link: {
          label: "Open the week in Workday",
          url: "https://wd.example/t",
        },
      }),
    ],
    activity: [
      {
        at: Date.now(),
        client: { id: "c1", name: "Claude Code" },
        tool: "start_timer",
        outcome: "ok",
        action: "Started an entry",
        objectId: "t",
        objectTitle: "Acme · Build",
      },
      {
        at: Date.now(),
        client: { id: "c9", name: "Claude Code, timesheet chat" },
        tool: "edit_entries",
        outcome: "ok",
        action: "Edited 5 entries",
        objectId: "e",
        objectTitle: "5 entries",
      },
    ],
  });
  const panel = await renderPanel();
  const jira = within(panel).getByRole("region", { name: "Check Jira" });
  expect(textOf(jira)).toContain("All set");
  expect(textOf(jira)).not.toContain("Found 3 tickets");
  fireEvent.click(within(jira).getByRole("button", { name: "2 messages" }));
  expect(textOf(jira)).toContain("Found 3 tickets");
  expect(
    within(panel)
      .getByRole("link", { name: "Open the week in Workday" })
      .getAttribute("href"),
  ).toBe("https://wd.example/t");
  expect(within(panel).queryByRole("button", { name: "Stop" })).toBeNull();
  expect(textOf(panel)).toContain(
    "Claude Code: Started an entry · Acme · Build",
  );
  // A chat's writes show once, in the chat.
  expect(textOf(panel)).not.toContain("Edited 5 entries");
});

it("keeps the open chat across a close, and Escape and Cmd+J close it", async () => {
  const panel = await renderPanel();
  type("Keep me");
  fireEvent.keyDown(composer(), { key: "Enter" });
  await waitFor(() => expect(api.startTimesheetChat).toHaveBeenCalled());
  fireEvent.keyDown(composer(), { key: "Escape" });
  expect(textOf(screen.getByTestId("open"))).toContain("false");
  expect(panel.isConnected).toBe(false);

  act(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "j", ctrlKey: true }),
    );
  });
  const again = await screen.findByRole("complementary", { name: "Agent" });
  expect(textOf(within(again).getByRole("log"))).toContain("Keep me");
  // New chat goes back to the home.
  fireEvent.click(within(again).getByRole("button", { name: "New chat" }));
  expect(within(again).getByRole("region", { name: "This week" })).toBeTruthy();
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "j", ctrlKey: true }),
    );
  });
  expect(textOf(screen.getByTestId("open"))).toContain("false");
});

it("lists the recent chats under the header's title, and opens one", async () => {
  const panel = await renderPanel();
  type("Fill my week");
  fireEvent.keyDown(composer(), { key: "Enter" });
  await waitFor(() => expect(api.startTimesheetChat).toHaveBeenCalled());
  send({ type: "ended", ...ids, outcome: "done" });
  fireEvent.click(within(panel).getByRole("button", { name: "New chat" }));

  // The menu's "Recent" label once crashed the app: a group label outside
  // its group throws in Base UI.
  fireEvent.click(within(panel).getByRole("button", { name: /recent chats/ }));
  const menu = await screen.findByRole("menu");
  const recent = within(menu).getByRole("group", { name: "Recent" });
  fireEvent.click(
    within(recent).getByRole("menuitem", { name: "Fill my week" }),
  );

  const log = await within(panel).findByRole("log", { name: "Messages" });
  expect(textOf(log)).toContain("Fill my week");
});

it("shows a chat a scheduled task started as started by Ajour, in Recent and on its first message", async () => {
  window.localStorage.setItem(
    TIMESHEET_CHATS_STORAGE_KEY,
    JSON.stringify([
      {
        id: "scheduled-chat",
        title: "Daily commits · Nov 23",
        origin: {
          kind: "scheduled",
          taskId: "daily",
          taskName: "Daily commits",
        },
        createdAt: Date.now(),
        updatedAt: Date.now(),
        entries: [
          {
            kind: "message",
            id: "m1",
            at: Date.now(),
            text: "Turn today's commits into entries.",
          },
          {
            kind: "reply",
            id: "m1:reply",
            at: Date.now(),
            reply: { kind: "done", text: "Added 6 entries." },
          },
        ],
      },
    ]),
  );
  resetTimesheetChatsForTests();
  const panel = await renderPanel();

  fireEvent.click(
    within(panel).getByRole("button", {
      name: /Daily commits · Nov 23\s*Started by Ajour/,
    }),
  );

  const log = await within(panel).findByRole("log", { name: "Messages" });
  expect(textOf(log)).toContain("Started by Ajour · Daily commits");
  expect(textOf(log)).toContain("Turn today's commits into entries.");
});

it("is a full-height sheet in the narrow view", async () => {
  stubNarrowView(true);
  await renderRoutes({
    shell: Shell,
    routes: { "/": () => <AgentPanelHost shownDate={SHOWN} /> },
  });
  act(openAgentPanel);
  const sheet = await screen.findByRole("dialog", { name: "Agent" });
  expect(within(sheet).getByRole("combobox", { name: "Message" })).toBeTruthy();
});

const png = (name = "calendar.png") =>
  new File([new Uint8Array([1, 2, 3])], name, { type: "image/png" });

function paste(files: File[]) {
  fireEvent.paste(composer(), { clipboardData: { files, types: ["Files"] } });
}

it("takes a pasted screenshot, offers the calendar request, and sends the image with the message", async () => {
  const panel = await renderPanel();
  paste([png()]);
  const tiles = within(panel).getByRole("list", { name: "Images" });
  expect(within(tiles).getByRole("img", { name: "Image 1" })).toBeTruthy();
  fireEvent.click(
    within(panel).getByRole("button", { name: "Fill the week from this" }),
  );
  expect(valueOf(composer())).toMatch(
    /^Fill the week of Nov 23 from this calendar screenshot\./,
  );
  fireEvent.keyDown(composer(), { key: "Enter" });

  await waitFor(() =>
    expect(api.startTimesheetChat).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringMatching(/^Fill the week of Nov 23/),
        images: [{ mediaType: "image/png", data: "aGk=" }],
      }),
    ),
  );
  // The composer is empty again; the message shows its image.
  expect(within(panel).queryByRole("list", { name: "Images" })).toBeNull();
  const log = within(panel).getByRole("log");
  expect(
    within(log).getByRole("button", { name: "Show image 1" }),
  ).toBeTruthy();
});

it("sends images alone, takes four at most, and says why a file stays out", async () => {
  const panel = await renderPanel();
  paste([png("1.png"), png("2.png"), png("3.png")]);
  paste([png("4.png"), png("5.png")]);
  expect(
    within(panel).getAllByRole("button", { name: /^Remove image/ }),
  ).toHaveLength(4);
  expect(textOf(within(panel).getByRole("status"))).toBe(
    "Up to 4 images per message.",
  );
  fireEvent.click(
    within(panel).getByRole("button", { name: "Remove image 4" }),
  );
  paste([new File(["x"], "notes.pdf", { type: "application/pdf" })]);
  expect(textOf(within(panel).getByRole("status"))).toBe(
    "notes.pdf isn't an image Ajour can send. Use PNG, JPEG, WebP or GIF.",
  );

  fireEvent.click(within(panel).getByRole("button", { name: "Send" }));
  await waitFor(() =>
    expect(api.startTimesheetChat).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "See the attached images.",
        images: expect.arrayContaining([expect.anything()]),
      }),
    ),
  );
  expect(
    vi.mocked(api.startTimesheetChat).mock.calls[0]![0].images,
  ).toHaveLength(3);
});

it("takes images dropped on the panel", async () => {
  const panel = await renderPanel();
  const dataTransfer = { types: ["Files"], files: [png()], dropEffect: "" };
  fireEvent.dragEnter(panel.querySelector(".agent-panel")!, { dataTransfer });
  expect(panel.querySelector("[data-dropping]")).toBeTruthy();
  fireEvent.drop(panel.querySelector(".agent-panel")!, { dataTransfer });
  expect(panel.querySelector("[data-dropping]")).toBeNull();
  expect(
    within(panel).getByRole("button", { name: "Remove image 1" }),
  ).toBeTruthy();
});

it("keeps the images to send again when the agent can't read them", async () => {
  vi.mocked(api.startTimesheetChat).mockRejectedValueOnce(
    new Error(
      "Codex can't read images. Pick another agent in Settings › Agents, or send the message without the image.",
    ),
  );
  const panel = await renderPanel();
  paste([png()]);
  type("Fill my week");
  fireEvent.keyDown(composer(), { key: "Enter" });
  expect(textOf(await within(panel).findByRole("alert"))).toContain(
    "Codex can't read images.",
  );
  expect(
    within(panel).getByRole("button", { name: "Remove image 1" }),
  ).toBeTruthy();
  expect(valueOf(composer())).toBe("Fill my week");
});

it("keeps no image in the recent chats it stores, and names it after a restart", async () => {
  const panel = await renderPanel();
  paste([png()]);
  type("Fill it");
  fireEvent.keyDown(composer(), { key: "Enter" });
  await waitFor(() => expect(api.startTimesheetChat).toHaveBeenCalled());
  send({ type: "ended", ...ids, outcome: "done" });
  const stored = window.localStorage.getItem(TIMESHEET_CHATS_STORAGE_KEY)!;
  expect(stored).toContain('"images":1');
  expect(stored).not.toContain("aGk=");
  expect(stored).not.toContain("blob:");

  act(closeAgentPanel);
  cleanup();
  resetTimesheetChatsForTests();
  const again = await renderPanel();
  fireEvent.click(within(again).getByRole("button", { name: /Fill it/ }));
  const log = within(again).getByRole("log");
  expect(within(log).getByText("Image")).toBeTruthy();
  expect(
    within(log).queryByRole("button", { name: "Show image 1" }),
  ).toBeNull();
  expect(panel.isConnected).toBe(false);
});
