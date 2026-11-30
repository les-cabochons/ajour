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
}));

beforeAll(installDomShims);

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
  settings: { cli: "claude-code", browserMode: "my-chrome", model: "" },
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
  expect(document.activeElement).toBe(composer());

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
    new Error("Pick an installed agent in Settings > Agents."),
  );
  type("Again");
  fireEvent.keyDown(composer(), { key: "Enter" });
  expect(textOf(await within(panel).findByRole("alert"))).toContain(
    "Pick an installed agent in Settings > Agents.",
  );
});

it("opens the slash menu at a slash: a starter fills the request, a plugin task starts its run", async () => {
  vi.mocked(api.startAgentRun).mockResolvedValue({
    id: "run-1",
    pluginId: "workday",
    taskId: "enter",
    weekOf: WEEK_OF,
    sessionId: "s1",
    startedAt: 0,
  });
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
    }),
  );
  expect(valueOf(composer())).toBe("");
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
