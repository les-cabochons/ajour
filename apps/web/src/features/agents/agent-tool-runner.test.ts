import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { processProfileSchema } from "@ajour/shared";
import { dataToolOutputSchemas } from "@ajour/shared/agent-tools";
import type {
  ScheduledRunClaim,
  ScheduledRunEnd,
  ScheduledTask,
} from "@ajour/shared/scheduled-tasks";
import {
  deckClientWriteToolOutputSchemas,
  deckDraftCommentResultSchema,
  deckPullRequestKey,
  type DeckClientWriteToolName,
} from "@ajour/shared/deck";
import { pullRequestFacts } from "../../../tests/fixtures/pull-requests";
import { HEX_COLOR_ERROR } from "@/domain/hex-color";
import { PROJECT_CODE_ERROR } from "@/domain/projects/project-names";
import gitHubLabelWritesPlugin from "../../../../desktop/fixtures/ajour-plugins-github-label-writes-plugin.json";
import azureDevOpsCreateItemsPlugin from "../../../../desktop/fixtures/ajour-plugins-azure-devops-create-items-plugin.json";
import { fixtureSnapshot } from "../../../../../packages/example/index.ts";
import type { AjourEvent } from "@ajour/wide-events/catalog.ts";
import { createRecordingSink } from "@ajour/wide-events/sinks.ts";

type DataToolName = keyof typeof dataToolOutputSchemas;

const {
  offerUndo,
  canWriteToSource,
  sendPendingSourceWrites,
  listBacklogSettleStates,
  fetchPluginsOverview,
  listItemComments,
  postItemComment,
  editItemComment,
  setItemCommentReaction,
  showUndoToast,
  showErrorToast,
  readBacklogDescription,
  writeBacklogDescription,
  listPropertyPlugins,
  writeBacklogSettle,
  getCachedPluginsOverview,
  getPluginsOverview,
  syncBacklogConnection,
  searchBacklogAssignees,
  createBacklogItemInSource,
  listScheduledTasks,
  claimScheduledRun,
  endScheduledRun,
  startTimesheetChat,
  listCalendarEvents,
  listBacklogImportCandidates,
  updateBacklogImportSelection,
  commitSelectedBacklogImports,
  dismissBacklogImportCandidates,
  restoreDismissedBacklogImports,
  syncTeamConnection,
  getDeckCacheStorage,
  saveDeckCacheCap,
  saveDeckReviewClonesCap,
  getWorktreeSettings,
  saveWorktreeSettings,
} = vi.hoisted(() => ({
  offerUndo: vi.fn(),
  canWriteToSource: vi.fn((_item: { title: string }) => false),
  sendPendingSourceWrites: vi.fn(),
  listBacklogSettleStates: vi.fn(),
  fetchPluginsOverview: vi.fn(),
  listItemComments: vi.fn(),
  postItemComment: vi.fn(),
  editItemComment: vi.fn(),
  setItemCommentReaction: vi.fn(),
  showUndoToast: vi.fn(),
  showErrorToast: vi.fn(),
  readBacklogDescription: vi.fn(),
  writeBacklogDescription: vi.fn(),
  listPropertyPlugins: vi.fn(),
  writeBacklogSettle: vi.fn(),
  getCachedPluginsOverview: vi.fn(),
  getPluginsOverview: vi.fn(),
  syncBacklogConnection: vi.fn(),
  searchBacklogAssignees: vi.fn(),
  createBacklogItemInSource: vi.fn(),
  listScheduledTasks: vi.fn(),
  claimScheduledRun: vi.fn(),
  endScheduledRun: vi.fn(),
  startTimesheetChat: vi.fn(),
  listCalendarEvents: vi.fn(),
  listBacklogImportCandidates: vi.fn(),
  updateBacklogImportSelection: vi.fn(),
  commitSelectedBacklogImports: vi.fn(),
  dismissBacklogImportCandidates: vi.fn(),
  restoreDismissedBacklogImports: vi.fn(),
  syncTeamConnection: vi.fn(),
  getDeckCacheStorage: vi.fn(),
  saveDeckCacheCap: vi.fn(),
  saveDeckReviewClonesCap: vi.fn(),
  getWorktreeSettings: vi.fn(),
  saveWorktreeSettings: vi.fn(),
}));
vi.mock("@/features/feedback/undo-toast", () => ({ offerUndo }));
/**
 * Mocked again after each `vi.resetModules`, which keeps mocked modules: its
 * real functions then use the test's own local store.
 */
function mockSourceWrites() {
  vi.doMock(
    "@/features/backlog/backlog-source-writes",
    async (importOriginal) => ({
      ...(await importOriginal<object>()),
      canWriteToSource,
      canWriteSettle: canWriteToSource,
      sendPendingSourceWrites,
    }),
  );
}
mockSourceWrites();
/**
 * The local API's requests, mocked. Mocked again after each
 * `vi.resetModules`, as `mockSourceWrites` is: its real functions, such as
 * the import that follows Sync selected to backlog, then use the test's own
 * local store.
 */
function mockAppApi() {
  vi.doMock("@/lib/app-api", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    listBacklogSettleStates,
    fetchPluginsOverview,
    listItemComments,
    postItemComment,
    editItemComment,
    setItemCommentReaction,
    readBacklogDescription,
    writeBacklogDescription,
    writeBacklogSettle,
    getCachedPluginsOverview,
    getPluginsOverview,
    syncBacklogConnection,
    searchBacklogAssignees,
    createBacklogItemInSource,
    listScheduledTasks,
    claimScheduledRun,
    endScheduledRun,
    startTimesheetChat,
    listCalendarEvents,
    listBacklogImportCandidates,
    updateBacklogImportSelection,
    commitSelectedBacklogImports,
    dismissBacklogImportCandidates,
    restoreDismissedBacklogImports,
    getDeckCacheStorage,
    saveDeckCacheCap,
    saveDeckReviewClonesCap,
    getWorktreeSettings,
    saveWorktreeSettings,
  }));
}
mockAppApi();
vi.mock("@/lib/team-sync", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  syncTeamConnection,
}));
vi.mock("@/components/ui/toast", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  showUndoToast,
  showErrorToast,
}));
vi.mock("@/lib/plugin-project-properties", () => ({
  listPropertyPlugins,
}));

const client = { id: "c1", name: "Claude Code" };

function installMockWindow() {
  const storage = new Map<string, string>();
  const createStorage = (target: Map<string, string>) => ({
    get length() {
      return target.size;
    },
    key: (index: number) => Array.from(target.keys())[index] ?? null,
    getItem: (key: string) => target.get(key) ?? null,
    setItem: (key: string, value: string) => void target.set(key, value),
    removeItem: (key: string) => void target.delete(key),
    clear: () => target.clear(),
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      localStorage: createStorage(storage),
      sessionStorage: createStorage(new Map()),
    },
  });
}

/** The recorded command events, as the name, trigger and surface the dispatcher gave each. */
function agentCommands(sink: { events: readonly AjourEvent[] }) {
  return sink.events
    .filter((event) => event.kind === "command")
    .map((event) => ({
      name: event.name,
      trigger: event.trigger,
      surface: event.surface ?? null,
    }));
}

/** Loads a fresh store and runner, and a project "Acme" with a task "Build". */
async function setup() {
  const sink = createRecordingSink<AjourEvent>();
  const { replaceEventSink } = await import("@/lib/wide-events");
  replaceEventSink(sink);
  const { localStore } = await import("@/lib/local-store");
  const { runAgentToolCall } =
    await import("@/features/agents/agent-tool-runner");
  localStore.addProject({
    name: "Acme",
    color: "#123456",
    tasks: [{ name: "Build" }, { name: "Old", status: "archived" }],
  });
  const project = localStore
    .snapshot()
    .projects.find((candidate) => candidate.name === "Acme")!;
  const task = (name: string) =>
    project.tasks.find((candidate) => candidate.name === name)!;
  sink.events.length = 0;
  let next = 0;
  // Every successful output must pass the schema the API checks it against.
  const call = async (tool: string, input: unknown = {}) => {
    const result = await runAgentToolCall({
      requestId: `r${(next += 1)}`,
      tool,
      input,
      client,
    });
    if (result.ok) {
      // Deck's draft comment answers the local API's own schema (#796).
      (tool === "deck_add_draft_comment"
        ? deckDraftCommentResultSchema
        : Object.hasOwn(deckClientWriteToolOutputSchemas, tool)
          ? deckClientWriteToolOutputSchemas[tool as DeckClientWriteToolName]
          : dataToolOutputSchemas[tool as DataToolName]
      ).parse(result.output);
    }
    return result;
  };
  /** The change of `entryId` as get_week_changes gives it, for marking. */
  const readChange = async (entryId: string, weekOf = "2026-10-13") => {
    const result = (await call("get_week_changes", {
      weekOf,
      onlyChecked: false,
    })) as {
      output: { changes: { entryId: string; version: string }[] };
    };
    const change = result.output.changes.find(
      (item) => item.entryId === entryId,
    );
    if (!change) throw new Error(`No change for ${entryId}.`);
    return { entryId, version: change.version };
  };
  return { localStore, call, readChange, project, task, sink };
}

// The first import of these heavy modules is slow and, under full-suite load,
// used to eat the first test's timeout. Load them once here so the transform
// cost is paid before any test starts. Each test still gets a fresh copy.
beforeAll(async () => {
  installMockWindow();
  await import("@/lib/local-store");
  await import("@/features/agents/agent-tool-runner");
  await import("@/lib/app-api");
}, 60_000);

beforeEach(() => {
  vi.resetModules();
  mockSourceWrites();
  mockAppApi();
  installMockWindow();
  listPropertyPlugins.mockResolvedValue({ projects: [], tasks: [] });
  offerUndo.mockClear();
  sendPendingSourceWrites.mockClear();
  postItemComment.mockClear();
  writeBacklogSettle.mockReset();
  writeBacklogSettle.mockResolvedValue({});
  getCachedPluginsOverview.mockReset();
  // The local API isn't running: a read that asks it for the plugins waits
  // for nothing.
  getPluginsOverview.mockReset();
  getPluginsOverview.mockRejectedValue(new Error("Ajour isn't running."));
  // Agents may write to the synced item's tracker unless a test says not.
  fetchPluginsOverview.mockReset();
  fetchPluginsOverview.mockResolvedValue(pluginsOverview("readWrite"));
  syncBacklogConnection.mockReset();
  canWriteToSource.mockReturnValue(false);
  listBacklogSettleStates.mockResolvedValue({
    states: [
      { name: "Active", category: "In progress", done: false },
      { name: "Resolved", category: "Resolved", done: false },
      { name: "In QA", category: "Resolved", done: false },
      { name: "Closed", category: "Done", done: true },
    ],
  });
});

/** Imports one synced Azure DevOps item, in source state Active. */
function importSyncedItem(
  localStore: Awaited<ReturnType<typeof setup>>["localStore"],
  description?: { text: string; lost?: string[] },
  priority?: "urgent" | "high" | "medium" | "low",
) {
  localStore.importSyncedWorkItems([
    {
      id: "connector-1",
      source: "azure_devops",
      connectionId: "ado-1",
      connectionLabel: "Main connection",
      tenantLabel: "Contoso",
      sourceId: "101",
      externalId: "101",
      sourceUrl: "https://dev.azure.com/contoso/project/_workitems/edit/101",
      title: "Synced",
      projectName: "Mercury",
      workItemType: "Task",
      state: "Active",
      selected: true,
      pushedAt: 1,
      ...(description ? { description } : {}),
      ...(priority ? { priority } : {}),
    },
  ]);
  canWriteToSource.mockReturnValue(true);
  return localStore
    .snapshot()
    .workItems.find((item) => item.title === "Synced")!._id;
}

describe("a tool call the bridge runs", () => {
  /** Runs the call as the bridge does: inside its `agent_tool.call` job. */
  async function runInJob(tool: string, input: unknown) {
    const { wideEvents } = await import("@/lib/wide-events");
    const { runAgentToolCall } =
      await import("@/features/agents/agent-tool-runner");
    return wideEvents.run(
      "agent_tool.call",
      { kind: "job", trigger: "agent" },
      (unit) =>
        runAgentToolCall({ requestId: "r1", tool, input, client }, unit),
    );
  }

  it("folds its writes into the job's one event, also those after an await", async () => {
    const { localStore, sink } = await setup();
    const workItemId = importSyncedItem(localStore);
    sink.events.length = 0;

    // The settle awaits the source's states before it writes.
    const result = await runInJob("settle_work_item", {
      item: workItemId,
      sourceState: "in qa",
    });

    expect(result).toMatchObject({ ok: true });
    // Its tracker write goes at once, as a job of its own (ADR 0034).
    expect(sink.events).toEqual([
      expect.objectContaining({
        name: "backlog.write_source",
        trigger: "system",
        outcome: "ok",
      }),
      expect.objectContaining({
        name: "agent_tool.call",
        trigger: "agent",
        outcome: "ok",
        agent_tool: { undo_offered: false },
        steps: ["backlog_item.settle", "backlog_item.write_at_once"],
        counts: expect.objectContaining({ store_write_count: 2 }),
      }),
    ]);
  });

  it("folds an entry write into it too", async () => {
    const { sink, project, task } = await setup();

    await runInJob("start_timer", {
      projectId: project._id,
      taskId: task("Build")._id,
    });

    expect(sink.events).toEqual([
      expect.objectContaining({
        name: "agent_tool.call",
        steps: ["time_entry.start"],
        agent_tool: { undo_offered: true },
      }),
    ]);
  });
});

describe("an agent move that reads the source's states", () => {
  it("keeps the source states a move reads in the move's own event and trace", async () => {
    const { call, localStore, sink } = await setup();
    const workItemId = importSyncedItem(localStore);
    const done = localStore
      .snapshot()
      .workflowStates.find((state) => state.done)!;
    localStore.setWorkflowStateMapping({
      source: "azure_devops",
      connectionId: "ado-1",
      sourceStatusKey: "closed",
      sourceStatusLabel: "Closed",
      workflowStateId: done._id,
    });
    // The real client, so the call it makes is counted, not mocked away.
    const actual =
      await vi.importActual<typeof import("@/lib/app-api")>("@/lib/app-api");
    listBacklogSettleStates.mockImplementation(actual.listBacklogSettleStates);
    const fetch = vi.fn(async () =>
      Response.json({
        states: [
          { name: "Active", category: "In progress", done: false },
          { name: "Closed", category: "Done", done: true },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetch);
    sink.events.length = 0;

    const result = await call("move_work_item", {
      item: workItemId,
      workflowStateId: done._id,
    });

    expect(result).toMatchObject({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sink.events.map((event) => event.name)).not.toContain(
      "source_state.list",
    );
    const moves = sink.events.filter(
      (event) => event.name === "backlog_item.move",
    );
    expect(moves).toEqual([
      expect.objectContaining({
        name: "backlog_item.move",
        trigger: "agent",
        counts: expect.objectContaining({ api_call_count: 1 }),
      }),
    ]);
    const headers = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1]
      .headers as Record<string, string>;
    expect(headers.traceparent).toContain(moves[0]!.trace_id);
  });
});

describe("agent read tools", () => {
  it("lists projects through the runner", async () => {
    const { call } = await setup();
    const result = await call("list_projects");
    expect(result.ok).toBe(true);
    expect(result.ok && result.output).toEqual({
      projects: expect.arrayContaining([
        expect.objectContaining({
          name: "Acme",
          tasks: [expect.objectContaining({ name: "Build" })],
        }),
      ]),
    });
  });

  it("refuses invalid input with the field and reason", async () => {
    const { call } = await setup();
    const result = await call("list_time_entries", {
      from: "yesterday",
      to: "2026-10-14",
    });
    expect(result).toEqual({
      requestId: "r1",
      ok: false,
      error: "from: Use a date such as 2026-10-14.",
    });
  });

  it("refuses a tool Ajour does not have", async () => {
    const { call } = await setup();
    expect(await call("delete_everything")).toMatchObject({
      ok: false,
      error: "Ajour has no tool named delete_everything.",
    });
  });
});

describe("a draft comment from Deck's chat (#796)", () => {
  const draftCall = (headSha = "a41c9e2f0d") => ({
    turnId: "turn-1",
    pluginId: "github",
    connectionId: "gh-1",
    repository: "acme/api",
    number: 7,
    headSha,
    anchor: { path: "src/api.ts", side: "head", line: 2 },
    body: "Rename this.",
    lineText: "TWO",
  });

  it("adds it to the pull request's draft review and answers its id", async () => {
    const { call, localStore } = await setup();

    const result = await call("deck_add_draft_comment", draftCall());

    const [review] = localStore.snapshot().deckDraftReviews ?? [];
    expect(review).toMatchObject({
      repository: "acme/api",
      number: 7,
      headSha: "a41c9e2f0d",
      comments: [
        {
          path: "src/api.ts",
          side: "head",
          line: 2,
          body: "Rename this.",
          lineText: "TWO",
        },
      ],
    });
    expect(result).toEqual({
      requestId: "r1",
      ok: true,
      output: { draftId: review!.comments[0]!.id },
    });
  });

  it("refuses one on another head than the draft's", async () => {
    const { call, localStore } = await setup();
    await call("deck_add_draft_comment", draftCall());

    expect(
      await call("deck_add_draft_comment", draftCall("b52d0f3a11")),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("on another head"),
    });
    expect(localStore.snapshot().deckDraftReviews?.[0]?.comments).toHaveLength(
      1,
    );
  });
});

describe("Deck's draft comments and pull requests from an agent (#1172)", () => {
  const ref = {
    pluginId: "github",
    connectionId: "work",
    repository: "acme/api",
    number: 1,
  };
  const pullRequest = deckPullRequestKey(ref);
  const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString();

  /** Deck lists acme/api#1, open and on the user's plate, with one draft comment. */
  async function deckSetup(state: "open" | "merged" = "open") {
    const context = await setup();
    const { localStore, sink } = context;
    localStore.syncPullRequests(
      {
        pluginId: "github",
        pluginName: "GitHub",
        connectionId: "work",
        connectionLabel: "Work",
      },
      {
        viewer: { login: "alex", isBot: false },
        pullRequests: [{ ...pullRequestFacts, state }],
      },
    );
    const added = localStore.addClientDraftComment(ref, {
      headSha: pullRequestFacts.headSha,
      anchor: { path: "src/api.ts", side: "head", line: 2 },
      body: "Why upper case?",
      lineText: "TWO",
      source: { client: "Claude Code" },
    })!;
    sink.events.length = 0;
    const draftComments = () =>
      localStore.snapshot().deckDraftReviews?.[0]?.comments ?? [];
    const listed = () => localStore.snapshot().pullRequests![0]!;
    return { ...context, draftId: added.comment.id, draftComments, listed };
  }

  it("edits a draft comment as Edit does, and its Undo brings the words back", async () => {
    const { call, localStore, sink, draftId, draftComments } =
      await deckSetup();

    expect(
      await call("edit_draft_comment", {
        pullRequest,
        draftId,
        body: "Why shout?",
      }),
    ).toMatchObject({
      ok: true,
      output: { draftId, undoToken: expect.any(String) },
      activity: { action: "Edited a draft comment", objectId: draftId },
    });
    expect(draftComments()).toEqual([
      expect.objectContaining({ id: draftId, body: "Why shout?" }),
    ]);
    expect(agentCommands(sink)).toEqual([
      { name: "deck.draft_comment_edit", trigger: "agent", surface: null },
    ]);
    const [token, options] = offerUndo.mock.calls.at(-1)!;
    expect(options.title).toBe("Claude Code: Edited a draft comment");
    expect(localStore.undo(token)).toBe("restored");
    expect(draftComments()).toEqual([
      expect.objectContaining({ id: draftId, body: "Why upper case?" }),
    ]);
  });

  it("removes a draft comment as Remove does, and its Undo puts it back", async () => {
    const { call, localStore, sink, draftId, draftComments } =
      await deckSetup();

    expect(
      await call("remove_draft_comment", { pullRequest, draftId }),
    ).toMatchObject({
      ok: true,
      output: { draftId, undoToken: expect.any(String) },
      activity: { action: "Removed a draft comment" },
    });
    // The draft review goes with its last comment.
    expect(localStore.snapshot().deckDraftReviews).toEqual([]);
    expect(agentCommands(sink)).toEqual([
      { name: "deck.draft_comment_remove", trigger: "agent", surface: null },
    ]);
    expect(localStore.undo(offerUndo.mock.calls.at(-1)![0])).toBe("restored");
    expect(draftComments()).toEqual([
      expect.objectContaining({ id: draftId, body: "Why upper case?" }),
    ]);
  });

  it("refuses an edit the review page doesn't offer, and still removes the comment", async () => {
    const { call, localStore, draftId, draftComments } = await deckSetup();

    expect(
      await call("edit_draft_comment", {
        pullRequest,
        draftId: "draft_comment_nope",
        body: "Hi.",
      }),
    ).toMatchObject({
      ok: false,
      error:
        "acme/api#1's draft review has no comment draft_comment_nope, so Ajour changed nothing. add_draft_comment gives each comment's draftId.",
    });
    // A push changed its line: the page offers Remove only.
    localStore.refreshDraftReview(ref, {
      headSha: "two",
      baseSha: "base",
      files: [],
    });
    expect(
      await call("edit_draft_comment", { pullRequest, draftId, body: "Hi." }),
    ).toMatchObject({
      ok: false,
      error:
        "That draft comment is outdated: a push changed its lines, so Ajour changed nothing. Remove it, and add a new one on the lines read_hunks shows.",
    });
    expect(draftComments()[0]).toMatchObject({ body: "Why upper case?" });
    expect(
      await call("remove_draft_comment", { pullRequest, draftId }),
    ).toMatchObject({ ok: true });
  });

  it("refuses an edit on a pull request that isn't open", async () => {
    const { call, draftId } = await deckSetup("merged");

    expect(
      await call("edit_draft_comment", { pullRequest, draftId, body: "Hi." }),
    ).toMatchObject({
      ok: false,
      error:
        "acme/api#1 is merged, so its draft comments can be removed but not edited.",
    });
  });

  it("settles, unsettles, snoozes and ends a snooze as the pull request's row does, each with Undo", async () => {
    const { call, localStore, sink, listed } = await deckSetup();

    expect(await call("settle_pull_request", { pullRequest })).toMatchObject({
      ok: true,
      output: {
        id: pullRequest,
        group: "settled",
        undoToken: expect.any(String),
      },
      activity: { action: "Settled a pull request", objectTitle: "acme/api#1" },
    });
    expect(agentCommands(sink)).toEqual([
      { name: "pull_request.settle", trigger: "agent", surface: null },
    ]);
    expect(offerUndo.mock.calls.at(-1)![1].title).toBe(
      "Claude Code: Settled a pull request",
    );
    expect(localStore.undo(offerUndo.mock.calls.at(-1)![0])).toBe("restored");
    expect(listed().status).toBe("active");

    await call("settle_pull_request", { pullRequest });
    expect(await call("unsettle_pull_request", { pullRequest })).toMatchObject({
      ok: true,
      output: { group: "active" },
    });

    const until = tomorrow();
    expect(
      await call("snooze_pull_request", { pullRequest, until }),
    ).toMatchObject({ ok: true, output: { group: "snoozed" } });
    expect(listed().snoozedUntil).toBe(Date.parse(until));
    expect(await call("unsnooze_pull_request", { pullRequest })).toMatchObject({
      ok: true,
      output: { group: "active" },
    });
    expect(listed().snoozedUntil).toBeUndefined();
  });

  it("refuses what the row doesn't offer, with the reason", async () => {
    const { call, localStore, listed } = await deckSetup();
    const before = listed();

    expect(
      await call("snooze_pull_request", {
        pullRequest,
        until: new Date(Date.now() - 60_000).toISOString(),
      }),
    ).toMatchObject({ ok: false, error: "Pick a time in the future." });
    expect(await call("unsettle_pull_request", { pullRequest })).toMatchObject({
      ok: false,
      error: "acme/api#1 isn't settled.",
    });
    expect(await call("unsnooze_pull_request", { pullRequest })).toMatchObject({
      ok: false,
      error: "acme/api#1 isn't snoozed.",
    });
    expect(listed()).toEqual(before);

    localStore.changePullRequest(before._id, { type: "settle" });
    expect(await call("settle_pull_request", { pullRequest })).toMatchObject({
      ok: false,
      error: "acme/api#1 is settled already.",
    });
    expect(
      await call("snooze_pull_request", { pullRequest, until: tomorrow() }),
    ).toMatchObject({
      ok: false,
      error: "acme/api#1 is settled: unsettle it first.",
    });

    const other = deckPullRequestKey({ ...ref, number: 2 });
    expect(
      await call("settle_pull_request", { pullRequest: other }),
    ).toMatchObject({
      ok: false,
      error:
        "Deck doesn't list acme/api#2. Call list_pull_requests for the id of a pull request it lists.",
    });
  });

  it("refuses to settle or snooze a pull request that isn't open", async () => {
    const { call } = await deckSetup("merged");

    expect(await call("settle_pull_request", { pullRequest })).toMatchObject({
      ok: false,
      error:
        "acme/api#1 is merged: Deck settles and snoozes open pull requests only.",
    });
  });

  it("shows a chat's writes in its chat, and names its draft comments by the agent alone", async () => {
    const { localStore, listed } = await deckSetup();
    const { runAgentToolCall } =
      await import("@/features/agents/agent-tool-runner");
    const { watchAgentTurn } = await import("@/lib/agent-turns");
    const turn = { turnId: "turn-1", conversationId: "conv-1" };
    const chat = { id: "c2", name: "Claude Code, timesheet chat" };
    const events: { action?: unknown }[] = [];
    watchAgentTurn("turn-1", (event) => events.push(event as never));

    const settled = await runAgentToolCall({
      requestId: "req-1",
      tool: "settle_pull_request",
      input: { pullRequest },
      client: chat,
      turn,
    });
    const added = await runAgentToolCall({
      requestId: "req-2",
      tool: "deck_client_add_draft_comment",
      input: {
        ...ref,
        headSha: pullRequestFacts.headSha,
        anchor: { path: "src/api.ts", side: "head", line: 3 },
        body: "And here.",
        lineText: "three",
      },
      client: chat,
      turn,
    });

    expect(listed().status).toBe("settled");
    expect(added).toMatchObject({ ok: true });
    expect(events.map((event) => event.action)).toEqual([
      {
        id: "req-1",
        kind: "timesheet",
        text: "Settled a pull request",
        undoToken: (settled as { output: { undoToken: string } }).output
          .undoToken,
      },
      {
        id: "req-2",
        kind: "timesheet",
        text: "Added a draft comment",
        undoToken: expect.any(String),
      },
    ]);
    const comments = () =>
      localStore.snapshot().deckDraftReviews?.[0]?.comments ?? [];
    expect(comments().at(-1)?.source).toEqual({ client: "Claude Code" });

    // The comment stays in Ajour until the user sends the review, so the
    // chat's line undoes it (ADR 0042).
    const count = comments().length;
    const { undoToken } = events[1]!.action as { undoToken: string };
    expect(localStore.undo(undoToken)).toBe("restored");
    expect(comments()).toHaveLength(count - 1);
  });
});

describe("the Commit page's lines as a read tool", () => {
  it("returns the week's lines with the name a mapped task commits as, in the output schema", async () => {
    listPropertyPlugins.mockResolvedValue({
      projects: [],
      tasks: [
        {
          pluginId: "workday-agent",
          capability: {
            section: "Workday",
            fields: [
              { id: "task", label: "Workday task", defaultFrom: "name" },
            ],
          },
        },
      ],
    });
    const { call, localStore, project, task } = await setup();
    const build = task("Build");
    localStore.updateProjectTask(project._id, build._id, {
      pluginProperties: { "workday-agent": { task: "07 Run" } },
    });
    for (const note of ["Specs", "Specs", "Review"]) {
      localStore.saveManualTimeEntry({
        localDate: "2026-10-13",
        projectId: project._id,
        taskId: build._id,
        durationMs: 30 * 60_000,
        note,
      });
    }

    const result = await call("get_week_lines", { weekOf: "2026-10-15" });
    expect(result).toMatchObject({
      ok: true,
      output: {
        weekOf: "2026-10-12",
        groupBy: "day-task",
        locked: false,
        sections: [
          {
            localDate: "2026-10-13",
            lines: [
              {
                projectName: "Acme",
                taskName: "07 Run",
                hours: 1.5,
                comments: "Specs | Review",
              },
            ],
          },
        ],
        notSent: { hours: 0, items: [] },
        waiting: { hours: 0, tasks: [] },
        nonWorkingDays: { hours: 0, days: [] },
        running: null,
      },
    });

    const byEntry = await call("get_week_lines", {
      weekOf: "2026-10-12",
      groupBy: "day",
    });
    expect(
      byEntry.ok &&
        (byEntry.output as { sections: { lines: unknown[] }[] }).sections[0]!
          .lines,
    ).toHaveLength(3);
  });

  it("refuses a grouping the Commit page does not offer", async () => {
    const { call } = await setup();
    expect(
      await call("get_week_lines", { weekOf: "2026-10-12", groupBy: "week" }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("groupBy") });
  });
});

describe("agent timer and entry tools", () => {
  it("starts an entry on a task, labels the Undo toast and can be undone", async () => {
    const { call, localStore, project, task, sink } = await setup();

    const result = await call("start_timer", {
      projectId: project._id,
      taskId: task("Build")._id,
      note: "Pairing",
    });

    expect(result).toMatchObject({
      ok: true,
      activity: { action: "Started an entry", objectTitle: "Acme · Build" },
    });
    expect(localStore.snapshot().timers[0]).toMatchObject({ note: "Pairing" });
    expect(agentCommands(sink)).toEqual([
      { name: "time_entry.start", trigger: "agent", surface: null },
    ]);
    const [token, options] = offerUndo.mock.calls[0]!;
    expect(options.title).toBe("Claude Code: Started an entry");
    expect(localStore.undo(token)).toBe("restored");
    expect(localStore.snapshot().timers).toHaveLength(0);
  });

  it("refuses to start an entry on an archived task", async () => {
    const { call, project, task } = await setup();
    expect(
      await call("start_timer", {
        projectId: project._id,
        taskId: task("Old")._id,
      }),
    ).toMatchObject({ ok: false, error: "Restore the task first" });
  });

  it("refuses to move the running entry", async () => {
    const { call, localStore, project, task } = await setup();
    const { todayIsoDate } = await import("@/lib/utils");
    localStore.saveManualTimeEntry({
      localDate: todayIsoDate(),
      projectId: project._id,
      taskId: task("Build")._id,
      durationMs: 30 * 60_000,
    });
    const entry = localStore.snapshot().timesheetEntries[0]!;
    localStore.continueTimesheetEntry(entry._id);

    expect(
      await call("move_entry", { entryId: entry._id, date: "2026-01-05" }),
    ).toMatchObject({ ok: false, error: "Stop the running entry first" });
  });

  it("keeps the task when edit_entry repeats the entry's project", async () => {
    const { call, localStore, project, task } = await setup();
    localStore.saveManualTimeEntry({
      localDate: "2026-10-13",
      projectId: project._id,
      taskId: task("Build")._id,
      durationMs: 30 * 60_000,
    });
    const entry = localStore.snapshot().timesheetEntries[0]!;

    expect(
      await call("edit_entry", {
        entryId: entry._id,
        projectId: project._id,
        note: "Renamed",
      }),
    ).toMatchObject({ ok: true });
    expect(localStore.snapshot().timesheetEntries[0]).toMatchObject({
      taskId: task("Build")._id,
      note: "Renamed",
    });
  });

  it("drops the task when edit_entry moves the entry to another project", async () => {
    const { call, localStore, project, task } = await setup();
    localStore.addProject({ name: "Other", color: "#654321" });
    const other = localStore
      .snapshot()
      .projects.find((candidate) => candidate.name === "Other")!;
    localStore.saveManualTimeEntry({
      localDate: "2026-10-13",
      projectId: project._id,
      taskId: task("Build")._id,
      durationMs: 30 * 60_000,
    });
    const entry = localStore.snapshot().timesheetEntries[0]!;

    expect(
      await call("edit_entry", { entryId: entry._id, projectId: other._id }),
    ).toMatchObject({ ok: true });
    expect(localStore.snapshot().timesheetEntries[0]).toMatchObject({
      projectId: other._id,
    });
    expect(localStore.snapshot().timesheetEntries[0]!.taskId).toBeUndefined();
  });

  it("keeps the task when edit_running_entry repeats the current project", async () => {
    const { call, localStore, project, task } = await setup();
    await call("start_timer", {
      projectId: project._id,
      taskId: task("Build")._id,
    });

    expect(
      await call("edit_running_entry", {
        projectId: project._id,
        note: "Renamed",
      }),
    ).toMatchObject({ ok: true });
    expect(localStore.snapshot().timers[0]).toMatchObject({
      taskId: task("Build")._id,
      note: "Renamed",
    });
  });

  it("lists a new entry as added, commits it, then lists no change", async () => {
    const { call, readChange, project, task } = await setup();
    const created = await call("create_entry", {
      date: "2026-10-13",
      projectId: project._id,
      taskId: task("Build")._id,
      minutes: 90,
      note: "Workshop",
    });
    const entryId = (created as { output: { entryId: string } }).output.entryId;

    expect(
      await call("get_week_changes", { weekOf: "2026-10-14" }),
    ).toMatchObject({
      ok: true,
      output: {
        changes: [
          {
            change: "added",
            entryId,
            externalId: expect.stringMatching(/^ajour:[0-9a-f]{8}$/),
            version: expect.stringMatching(/^v:[0-9a-f]{8}$/),
            current: { date: "2026-10-13", hours: 1.5, note: "Workshop" },
          },
        ],
      },
    });
    expect(
      await call("mark_entries_committed", {
        changes: [await readChange(entryId)],
      }),
    ).toMatchObject({ ok: true, output: { committed: 1 } });
    expect(offerUndo.mock.calls.at(-1)![1].title).toBe(
      "Claude Code: Marked 1 change as committed",
    );
    expect(
      await call("get_week_changes", { weekOf: "2026-10-14" }),
    ).toMatchObject({
      ok: true,
      output: { changes: [] },
    });
    expect(
      await call("list_time_entries", { from: "2026-10-12", to: "2026-10-18" }),
    ).toMatchObject({
      ok: true,
      output: { entries: [{ entryId, state: "committed" }] },
    });
  });

  it("commits a deleted entry by clearing its tombstone", async () => {
    const { call, readChange, localStore, project, task } = await setup();
    localStore.saveManualTimeEntry({
      localDate: "2026-10-13",
      projectId: project._id,
      taskId: task("Build")._id,
      durationMs: 30 * 60_000,
    });
    const entryId = localStore.snapshot().timesheetEntries[0]!._id;
    localStore.markTimesheetEntriesCommitted([entryId]);
    localStore.deleteTimesheetEntry(entryId);

    expect(
      await call("get_week_changes", { weekOf: "2026-10-13" }),
    ).toMatchObject({
      ok: true,
      output: {
        changes: [{ change: "deleted", entryId, committed: { hours: 0.5 } }],
      },
    });
    expect(
      await call("mark_entries_committed", {
        changes: [await readChange(entryId)],
      }),
    ).toMatchObject({ ok: true, output: { committed: 1 } });
    expect(localStore.snapshot().timesheetTombstones).toEqual([]);
  });

  it("refuses an id that is neither an entry nor a deleted entry", async () => {
    const { call } = await setup();

    expect(
      await call("mark_entries_committed", {
        changes: [{ entryId: "nope", version: "v:00000000" }],
      }),
    ).toMatchObject({
      ok: false,
      error:
        "No entry or deleted entry has the id nope. Call get_week_changes.",
    });
  });

  /** Saves an entry of 30 minutes on Monday and returns its id. */
  function saveEntry(
    localStore: Awaited<ReturnType<typeof setup>>["localStore"],
    projectId: string,
  ) {
    localStore.saveManualTimeEntry({
      localDate: "2026-10-13",
      projectId,
      durationMs: 30 * 60_000,
    });
    return localStore.snapshot().timesheetEntries.at(-1)!._id;
  }

  it("refuses a change the user edited since the agent read it, and writes nothing", async () => {
    const { call, readChange, localStore, project } = await setup();
    const entryId = saveEntry(localStore, project._id);
    const read = await readChange(entryId);
    localStore.updateTimesheetEntry(entryId, {
      projectId: project._id,
      durationMs: 45 * 60_000,
    });
    const before = localStore.snapshot();

    expect(
      await call("mark_entries_committed", { changes: [read] }),
    ).toMatchObject({
      ok: false,
      error: `${entryId} changed since you read it. Call get_week_changes again and apply its current values.`,
    });
    expect(localStore.snapshot().timesheetEntries).toEqual(
      before.timesheetEntries,
    );
    expect(localStore.snapshot().timesheetEntries[0]!.commit).toBeUndefined();
  });

  it("refuses a change whose task the user mapped to another Workday task since the agent read it", async () => {
    listPropertyPlugins.mockResolvedValue({
      projects: [],
      tasks: [
        {
          pluginId: "workday-agent",
          capability: {
            section: "Workday",
            fields: [
              { id: "task", label: "Workday task", defaultFrom: "name" },
            ],
          },
        },
      ],
    });
    const { call, readChange, localStore, project } = await setup();
    const build = project.tasks.find((task) => task.name === "Build")!;
    localStore.saveManualTimeEntry({
      localDate: "2026-10-13",
      projectId: project._id,
      taskId: build._id,
      durationMs: 30 * 60_000,
    });
    const entryId = localStore.snapshot().timesheetEntries.at(-1)!._id;
    const read = await readChange(entryId);
    localStore.updateProjectTask(project._id, build._id, {
      pluginProperties: { "workday-agent": { task: "07 Run" } },
    });

    expect(
      await call("mark_entries_committed", { changes: [read] }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining(`${entryId} changed since you read it`),
    });
    expect(
      localStore.snapshot().timesheetEntries.at(-1)!.commit,
    ).toBeUndefined();

    expect(
      await call("mark_entries_committed", {
        changes: [await readChange(entryId)],
      }),
    ).toMatchObject({ ok: true });
  });

  it("refuses a change whose entry the user deleted since the agent read it", async () => {
    const { call, readChange, localStore, project } = await setup();
    const entryId = saveEntry(localStore, project._id);
    localStore.markTimesheetEntriesCommitted([entryId]);
    localStore.updateTimesheetEntry(entryId, {
      projectId: project._id,
      durationMs: 45 * 60_000,
    });
    const read = await readChange(entryId);
    localStore.deleteTimesheetEntry(entryId);

    expect(
      await call("mark_entries_committed", { changes: [read] }),
    ).toMatchObject({ ok: false, error: expect.stringContaining(entryId) });
    expect(localStore.snapshot().timesheetTombstones).toHaveLength(1);
  });

  it("refuses a deleted change once undo restored the entry", async () => {
    const { call, readChange, localStore, project } = await setup();
    const entryId = saveEntry(localStore, project._id);
    localStore.markTimesheetEntriesCommitted([entryId]);
    const undoToken = localStore.deleteTimesheetEntry(entryId)!;
    const read = await readChange(entryId);
    localStore.undo(undoToken);

    expect(
      await call("mark_entries_committed", { changes: [read] }),
    ).toMatchObject({
      ok: false,
      error: `${entryId} changed since you read it. Call get_week_changes again and apply its current values.`,
    });
    expect(localStore.snapshot().timesheetEntries).toHaveLength(1);
  });

  it("refuses a whole call when one of its changes is stale, naming each stale id", async () => {
    const { call, readChange, localStore, project } = await setup();
    const good = saveEntry(localStore, project._id);
    const staleA = saveEntry(localStore, project._id);
    const staleB = saveEntry(localStore, project._id);
    const changes = [
      await readChange(good),
      await readChange(staleA),
      await readChange(staleB),
    ];
    for (const entryId of [staleA, staleB]) {
      localStore.updateTimesheetEntry(entryId, {
        projectId: project._id,
        note: "Edited",
        durationMs: 30 * 60_000,
      });
    }

    expect(await call("mark_entries_committed", { changes })).toMatchObject({
      ok: false,
      error: `${staleA}, ${staleB} changed since you read it. Call get_week_changes again and apply its current values.`,
    });
    expect(
      localStore.snapshot().timesheetEntries.every((entry) => !entry.commit),
    ).toBe(true);
  });

  it("leaves out the changes the user unchecked on the Commit page", async () => {
    const { call, localStore, project } = await setup();
    const { setChangesChecked } = await import("@/lib/commit-selection");
    localStore.saveManualTimeEntry({
      localDate: "2026-10-13",
      projectId: project._id,
      durationMs: 30 * 60_000,
    });
    const entryId = localStore.snapshot().timesheetEntries[0]!._id;
    setChangesChecked("2026-10-12", [entryId], false);

    expect(
      await call("get_week_changes", { weekOf: "2026-10-13" }),
    ).toMatchObject({
      ok: true,
      output: { changes: [] },
    });
    expect(
      await call("get_week_changes", {
        weekOf: "2026-10-13",
        onlyChecked: false,
      }),
    ).toMatchObject({
      ok: true,
      output: { changes: [{ entryId, checked: false }] },
    });
  });

  it("refuses to create an entry on an archived or unknown backlog item", async () => {
    const { call, localStore, project, task } = await setup();
    localStore.addWorkItem({ title: "Old story" });
    const workItem = localStore.snapshot().workItems[0]!;
    localStore.archiveWorkItem(workItem._id);
    expect(localStore.snapshot().workItems[0]!.status).toBe("archived");
    const entry = {
      date: "2026-10-13",
      projectId: project._id,
      taskId: task("Build")._id,
      minutes: 30,
    };

    expect(
      await call("create_entry", { ...entry, workItemId: workItem._id }),
    ).toMatchObject({ ok: false, error: "Restore the item first" });
    expect(
      await call("create_entry", { ...entry, workItemId: "missing" }),
    ).toMatchObject({
      ok: false,
      error: "No backlog item has the id missing. Call list_work_items.",
    });
    expect(localStore.snapshot().timesheetEntries).toHaveLength(0);
  });

  it("stops the running entry", async () => {
    const { call, localStore, project } = await setup();
    await call("start_timer", { projectId: project._id });
    expect(await call("stop_timer")).toMatchObject({ ok: true });
    expect(localStore.snapshot().timers).toHaveLength(0);
    expect(await call("stop_timer")).toMatchObject({
      ok: false,
      error: "No entry is running.",
    });
  });

  it("duplicates an entry to another day and keeps the original", async () => {
    const { call, localStore, project, task } = await setup();
    localStore.saveManualTimeEntry({
      localDate: "2026-10-13",
      projectId: project._id,
      taskId: task("Build")._id,
      durationMs: 30 * 60_000,
    });
    const entry = localStore.snapshot().timesheetEntries[0]!;

    expect(
      await call("duplicate_entry", { entryId: entry._id, date: "2026-10-14" }),
    ).toMatchObject({
      ok: true,
      output: { date: "2026-10-14", minutes: 30, state: "saved" },
    });
    expect(
      localStore
        .snapshot()
        .timesheetEntries.map((candidate) => candidate.localDate)
        .sort(),
    ).toEqual(["2026-10-13", "2026-10-14"]);
    expect(offerUndo.mock.calls.at(-1)![1].title).toBe(
      "Claude Code: Duplicated an entry",
    );
  });

  it("returns each write's Undo token in its output", async () => {
    const { call, localStore, project } = await setup();

    const started = await call("start_timer", { projectId: project._id });

    expect(started).toMatchObject({
      ok: true,
      output: { undoToken: expect.any(String) },
    });
    const { undoToken } = (started as { output: { undoToken: string } }).output;
    expect(offerUndo.mock.calls.at(-1)![0]).toBe(undoToken);
    expect(localStore.undo(undoToken)).toBe("restored");
  });
});

describe("agent delete, discard and undo tools", () => {
  // Thursday, October 15, 2026, 3 p.m.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 15, 15));
  });
  afterEach(() => vi.useRealTimers());

  /** Saves a 30-minute entry on Acme · Build and returns its id. */
  function saveEntry(
    context: Awaited<ReturnType<typeof setup>>,
    localDate = "2026-10-13",
  ) {
    const before = new Set(
      context.localStore.snapshot().timesheetEntries.map((entry) => entry._id),
    );
    context.localStore.saveManualTimeEntry({
      localDate,
      projectId: context.project._id,
      taskId: context.task("Build")._id,
      durationMs: 30 * 60_000,
    });
    return context.localStore
      .snapshot()
      .timesheetEntries.find((entry) => !before.has(entry._id))!._id;
  }

  it("deletes entries in one action, leaves a committed one's tombstone, and undo brings them back", async () => {
    const context = await setup();
    const { call, localStore, sink } = context;
    const saved = saveEntry(context);
    const committed = saveEntry(context, "2026-10-14");
    localStore.markTimesheetEntriesCommitted([committed]);
    sink.events.length = 0;

    const deleted = await call("delete_entries", {
      entryIds: [saved, committed, saved],
    });

    expect(deleted).toMatchObject({
      ok: true,
      output: { deleted: 2, undoToken: expect.any(String) },
      activity: { action: "Deleted 2 entries", objectTitle: "2 entries" },
    });
    expect(localStore.snapshot().timesheetEntries).toEqual([]);
    expect(
      localStore.snapshot().timesheetTombstones.map((item) => item.entryId),
    ).toEqual([committed]);
    expect(agentCommands(sink)).toEqual([
      { name: "time_entry.delete", trigger: "agent", surface: null },
    ]);
    const { undoToken } = (deleted as { output: { undoToken: string } }).output;
    expect(offerUndo.mock.calls.at(-1)).toEqual([
      undoToken,
      expect.objectContaining({ title: "Claude Code: Deleted 2 entries" }),
    ]);

    expect(await call("undo", { undoToken })).toMatchObject({
      ok: true,
      output: { undone: "Deleted 2 entries", undoToken: null },
      activity: { action: "Undid: Deleted 2 entries" },
    });
    expect(
      localStore
        .snapshot()
        .timesheetEntries.map((entry) => entry._id)
        .sort(),
    ).toEqual([saved, committed].sort());
    expect(localStore.snapshot().timesheetTombstones).toEqual([]);
  });

  it("refuses the whole call when one id is the running entry, and deletes nothing", async () => {
    const context = await setup();
    const { call, localStore } = context;
    const other = saveEntry(context);
    const continued = saveEntry(context, "2026-10-15");
    localStore.continueTimesheetEntry(continued);

    expect(
      await call("delete_entries", { entryIds: [other, continued] }),
    ).toMatchObject({ ok: false, error: "Stop the running entry first" });
    expect(localStore.snapshot().timesheetEntries).toHaveLength(2);

    // A running entry that started from nothing is refused by its timer id.
    localStore.saveTimer(localStore.snapshot().timers[0]!._id);
    localStore.startTimer({ projectId: context.project._id });
    const timerId = localStore.snapshot().timers[0]!._id;
    expect(
      await call("delete_entries", { entryIds: [other, timerId] }),
    ).toMatchObject({ ok: false, error: "Stop the running entry first" });
    expect(localStore.snapshot().timesheetEntries).toHaveLength(2);
    expect(localStore.snapshot().timers).toHaveLength(1);
  });

  it("refuses an unknown id and an empty list", async () => {
    const context = await setup();
    const { call, localStore } = context;
    const entryId = saveEntry(context);

    expect(
      await call("delete_entries", { entryIds: [entryId, "timesheet_gone"] }),
    ).toMatchObject({
      ok: false,
      error: "No entry has the id timesheet_gone. Call list_time_entries.",
    });
    expect(await call("delete_entries", { entryIds: [] })).toMatchObject({
      ok: false,
      error: expect.stringContaining("entryIds"),
    });
    expect(localStore.snapshot().timesheetEntries).toHaveLength(1);
  });

  it("discards a running entry that started from nothing, and undo brings it back", async () => {
    const { call, localStore, project } = await setup();
    await call("start_timer", { projectId: project._id });
    vi.setSystemTime(new Date(2026, 9, 15, 15, 25));

    const discarded = await call("discard_timer");

    expect(discarded).toMatchObject({
      ok: true,
      output: { discardedMinutes: 25, undoToken: expect.any(String) },
      activity: {
        action: "Discarded the running entry",
        objectTitle: "Acme",
      },
    });
    expect(localStore.snapshot().timers).toEqual([]);
    expect(localStore.snapshot().timesheetEntries).toEqual([]);
    expect(offerUndo.mock.calls.at(-1)![1].title).toBe(
      "Claude Code: Discarded the running entry",
    );

    const { undoToken } = (discarded as { output: { undoToken: string } })
      .output;
    expect(await call("undo", { undoToken })).toMatchObject({
      ok: true,
      output: { undone: "Discarded the running entry" },
    });
    expect(localStore.snapshot().timers).toHaveLength(1);
  });

  it("keeps a continued entry's saved time and drops only the time since it last started", async () => {
    const context = await setup();
    const { call, localStore } = context;
    const entryId = saveEntry(context, "2026-10-15");
    localStore.continueTimesheetEntry(entryId);
    vi.setSystemTime(new Date(2026, 9, 15, 15, 20));

    expect(await call("discard_timer")).toMatchObject({
      ok: true,
      output: { discardedMinutes: 20 },
    });
    expect(localStore.snapshot().timers).toEqual([]);
    expect(localStore.snapshot().timesheetEntries).toMatchObject([
      { _id: entryId, durationMs: 30 * 60_000 },
    ]);
  });

  it("refuses to discard when nothing runs", async () => {
    const { call } = await setup();
    expect(await call("discard_timer")).toMatchObject({
      ok: false,
      error: "Nothing is running",
    });
  });

  it("refuses an undo a later action replaced, and one whose record changed since", async () => {
    const context = await setup();
    const { call, localStore, project, task } = context;
    const entryId = saveEntry(context);

    const deleted = (await call("delete_entries", {
      entryIds: [entryId],
    })) as { output: { undoToken: string } };
    expect(deleted.output).toMatchObject({ deleted: 1 });
    await call("create_entry", {
      date: "2026-10-14",
      projectId: project._id,
      minutes: 15,
    });
    expect(
      await call("undo", { undoToken: deleted.output.undoToken }),
    ).toMatchObject({
      ok: false,
      error: "That change can't be undone any more.",
    });
    expect(
      localStore
        .snapshot()
        .timesheetEntries.some((entry) => entry._id === entryId),
    ).toBe(false);

    // The user edits the entry the agent edited, and that edit's Undo ends.
    const added = localStore.snapshot().timesheetEntries[0]!;
    const edited = (await call("edit_entry", {
      entryId: added._id,
      minutes: 45,
    })) as { output: { undoToken: string } };
    localStore.forgetUndo(
      localStore.updateTimesheetEntry(added._id, {
        projectId: project._id,
        taskId: task("Build")._id,
        durationMs: 60 * 60_000,
      })!,
    );
    expect(
      await call("undo", { undoToken: edited.output.undoToken }),
    ).toMatchObject({
      ok: false,
      error: "Can't undo. The entry changed after that action.",
    });
    expect(localStore.snapshot().timesheetEntries[0]!.durationMs).toBe(
      60 * 60_000,
    );
  });

  it("refuses an undo whose toast already closed", async () => {
    const context = await setup();
    const { call, localStore } = context;
    const entryId = saveEntry(context);
    const deleted = (await call("delete_entries", {
      entryIds: [entryId],
    })) as { output: { undoToken: string } };

    localStore.forgetUndo(deleted.output.undoToken);

    expect(
      await call("undo", { undoToken: deleted.output.undoToken }),
    ).toMatchObject({
      ok: false,
      error: "That change can't be undone any more.",
    });
  });

  it("refuses another client's token with the expired sentence, and leaves it to its own client", async () => {
    const { runAgentToolCall } =
      await import("@/features/agents/agent-tool-runner");
    const context = await setup();
    const { localStore } = context;
    const entryId = saveEntry(context);
    const other = { id: "c2", name: "Cursor" };
    const run = (who: typeof client, tool: string, input: unknown) =>
      runAgentToolCall({ requestId: "r", tool, input, client: who });

    const deleted = (await run(client, "delete_entries", {
      entryIds: [entryId],
    })) as { output: { undoToken: string } };
    const { undoToken } = deleted.output;

    expect(await run(other, "undo", { undoToken })).toEqual({
      requestId: "r",
      ok: false,
      error: "That change can't be undone any more.",
    });
    expect(
      localStore
        .snapshot()
        .timesheetEntries.some((entry) => entry._id === entryId),
    ).toBe(false);

    // The refusal spent nothing: the client that deleted can still undo.
    expect(await run(client, "undo", { undoToken })).toMatchObject({
      ok: true,
      output: { undone: "Deleted 1 entry" },
      activity: { action: "Undid: Deleted 1 entry" },
    });
    expect(
      localStore
        .snapshot()
        .timesheetEntries.some((entry) => entry._id === entryId),
    ).toBe(true);
  });
});

describe("the running entry for the terminal", () => {
  // Thursday, October 15, 2026, 3 p.m.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 15, 15));
  });
  afterEach(() => vi.useRealTimers());

  /** Saves an entry on Acme · Build and returns its id. */
  function saveEntry(
    context: Awaited<ReturnType<typeof setup>>,
    localDate: string,
    minutes = 30,
  ) {
    const before = new Set(
      context.localStore.snapshot().timesheetEntries.map((entry) => entry._id),
    );
    context.localStore.saveManualTimeEntry({
      localDate,
      projectId: context.project._id,
      taskId: context.task("Build")._id,
      note: "Rate limiter",
      durationMs: minutes * 60_000,
    });
    return context.localStore
      .snapshot()
      .timesheetEntries.find((entry) => !before.has(entry._id))!._id;
  }

  it("continues today's entry with its saved time, offers Undo, and undo stops it", async () => {
    const context = await setup();
    const { call, localStore } = context;
    const entryId = saveEntry(context, "2026-10-15", 88);

    const continued = await call("continue_entry", { entryId });

    const { entryShortId } = await import("@ajour/shared/entry-short-id");
    expect(continued).toMatchObject({
      ok: true,
      output: {
        running: {
          shortId: entryShortId(entryId),
          date: "2026-10-15",
          countedMinutes: 88,
          note: "Rate limiter",
          taskName: "Build",
        },
        undoToken: expect.any(String),
      },
      activity: { action: "Continued an entry", objectTitle: "Acme · Build" },
    });
    expect(
      (continued as { output: Record<string, unknown> }).output,
    ).not.toHaveProperty("saved");
    expect(localStore.snapshot().timers[0]).toMatchObject({ entryId });
    expect(offerUndo.mock.calls.at(-1)![1].title).toBe(
      "Claude Code: Continued an entry",
    );

    const { undoToken } = (continued as { output: { undoToken: string } })
      .output;
    expect(await call("undo", { undoToken })).toMatchObject({
      ok: true,
      output: { undone: "Continued an entry" },
    });
    expect(localStore.snapshot().timers).toEqual([]);
    expect(localStore.snapshot().timesheetEntries).toMatchObject([
      { _id: entryId, durationMs: 88 * 60_000 },
    ]);
  });

  it("starts a new entry today from another day's entry, which stays as it is", async () => {
    const context = await setup();
    const { call, localStore } = context;
    const monday = saveEntry(context, "2026-10-12", 45);

    const continued = await call("continue_entry", { entryId: monday });

    expect(continued).toMatchObject({
      ok: true,
      output: {
        running: {
          date: "2026-10-15",
          countedMinutes: 0,
          note: "Rate limiter",
          taskName: "Build",
        },
      },
    });
    const timer = localStore.snapshot().timers[0]!;
    expect(timer.entryId).toBeUndefined();
    expect(localStore.snapshot().timesheetEntries).toMatchObject([
      { _id: monday, localDate: "2026-10-12", durationMs: 45 * 60_000 },
    ]);
  });

  it("saves the running entry first, as Switch does, and returns the saved one", async () => {
    const context = await setup();
    const { call, localStore, project } = context;
    const entryId = saveEntry(context, "2026-10-15");
    await call("start_timer", { projectId: project._id, note: "Sync" });
    vi.setSystemTime(new Date(2026, 9, 15, 15, 20));

    const continued = await call("continue_entry", { entryId });

    expect(continued).toMatchObject({
      ok: true,
      output: {
        saved: {
          state: "saved",
          minutes: 20,
          note: "Sync",
          date: "2026-10-15",
        },
        running: { countedMinutes: 30 },
      },
    });
    expect(localStore.snapshot().timers).toHaveLength(1);
    expect(localStore.snapshot().timesheetEntries).toHaveLength(2);
  });

  it("refuses the running entry, by its entry or its timer, and an unknown id", async () => {
    const context = await setup();
    const { call, localStore, project } = context;
    const entryId = saveEntry(context, "2026-10-15");
    localStore.continueTimesheetEntry(entryId);

    expect(await call("continue_entry", { entryId })).toMatchObject({
      ok: false,
      error: "Already running",
    });
    localStore.saveTimer(localStore.snapshot().timers[0]!._id);
    await call("start_timer", { projectId: project._id });
    const timerId = localStore.snapshot().timers[0]!._id;
    expect(await call("continue_entry", { entryId: timerId })).toMatchObject({
      ok: false,
      error: "Already running",
    });
    expect(
      await call("continue_entry", { entryId: "timesheet_gone" }),
    ).toMatchObject({
      ok: false,
      error: "No entry has the id timesheet_gone. Call list_time_entries.",
    });
  });

  it("refuses to move or duplicate a new running entry by its timer, as the window does", async () => {
    const { call, localStore, project } = await setup();
    await call("start_timer", { projectId: project._id });
    const timerId = localStore.snapshot().timers[0]!._id;

    for (const [tool, input] of [
      ["move_entry", { entryId: timerId, date: "2026-10-14" }],
      ["duplicate_entry", { entryId: timerId }],
      ["duplicate_entry", { entryId: timerId, date: "2026-10-14" }],
    ] as const) {
      expect(await call(tool, input), tool).toMatchObject({
        ok: false,
        error: "Stop the running entry first",
      });
    }
    expect(localStore.snapshot().timesheetEntries).toEqual([]);
  });

  it("starts an empty entry, as S does, counting on from a given time", async () => {
    const { call, localStore } = await setup();

    const started = await call("start_timer", {
      note: "Untriaged",
      countedMinutes: 20,
    });

    expect(started).toMatchObject({
      ok: true,
      output: { running: { countedMinutes: 20, note: "Untriaged" } },
      activity: { action: "Started an entry", objectTitle: "Untitled entry" },
    });
    expect(localStore.snapshot().timers[0]).toMatchObject({
      accumulatedDurationMs: 20 * 60_000,
    });
    expect(localStore.snapshot().timers[0]!.projectId).toBeUndefined();
    expect(await call("start_timer", { taskId: "t1" })).toMatchObject({
      ok: false,
      error: "Pass the task's projectId too.",
    });
  });

  it("returns the entry a Switch saved, and the entry Stop saved", async () => {
    const context = await setup();
    const { call, project, task } = context;
    await call("start_timer", { projectId: project._id, note: "First" });
    vi.setSystemTime(new Date(2026, 9, 15, 15, 30));

    const switched = await call("start_timer", {
      projectId: project._id,
      taskId: task("Build")._id,
    });
    expect(switched).toMatchObject({
      ok: true,
      output: {
        saved: { state: "saved", minutes: 30, note: "First" },
        running: { countedMinutes: 0, taskName: "Build" },
      },
    });
    vi.setSystemTime(new Date(2026, 9, 15, 15, 45));

    const stopped = await call("stop_timer");
    const { entryShortId } = await import("@ajour/shared/entry-short-id");
    const saved = context.localStore
      .snapshot()
      .timesheetEntries.find((entry) => entry.durationMs === 15 * 60_000)!;
    expect(stopped).toMatchObject({
      ok: true,
      output: {
        stopped: true,
        countedMinutes: 15,
        entry: {
          entryId: saved._id,
          shortId: entryShortId(saved._id),
          minutes: 15,
          taskName: "Build",
          state: "saved",
        },
      },
    });
  });
});

describe("agent tools on submitted weeks", () => {
  // Thursday, October 15, 2026: today is in the week of the 12th.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 15, 15));
  });
  afterEach(() => vi.useRealTimers());

  /** One committed 90-minute entry on Tuesday the 13th. */
  async function committedWeek() {
    const context = await setup();
    const created = await context.call("create_entry", {
      date: "2026-10-13",
      projectId: context.project._id,
      taskId: context.task("Build")._id,
      minutes: 90,
      note: "Workshop",
    });
    const entryId = (created as { output: { entryId: string } }).output.entryId;
    /** The version get_week_status returns now, for submit_week. */
    const readVersion = async (weekOf = "2026-10-12") =>
      (
        (await context.call("get_week_status", { weekOf })) as {
          output: { version: string };
        }
      ).output.version;
    return { ...context, entryId, readVersion };
  }

  it("reports the status, and submits the week once every change is committed", async () => {
    const { call, readChange, readVersion, entryId, sink } =
      await committedWeek();

    expect(
      await call("get_week_status", { weekOf: "2026-10-18" }),
    ).toMatchObject({
      ok: true,
      output: { weekOf: "2026-10-12", locked: false, uncommittedChanges: 1 },
    });
    expect(
      await call("submit_week", {
        weekOf: "2026-10-14",
        version: await readVersion(),
      }),
    ).toMatchObject({
      ok: false,
      error:
        "Commit your changes first. The week of 2026-10-12 has 1 change that is not committed.",
    });

    sink.events.length = 0;
    await call("mark_entries_committed", {
      changes: [await readChange(entryId)],
    });
    expect(agentCommands(sink)).toEqual([
      { name: "time_entry.commit", trigger: "agent", surface: null },
    ]);

    expect(
      await call("get_week_status", { weekOf: "2026-10-12" }),
    ).toMatchObject({
      ok: true,
      output: {
        uncommittedChanges: 0,
        committedHoursByDay: expect.arrayContaining([
          { date: "2026-10-13", hours: 1.5 },
        ]),
        committedEntries: [
          {
            entryId,
            externalId: expect.stringMatching(/^ajour:[0-9a-f]{8}$/),
            committed: { date: "2026-10-13", hours: 1.5, note: "Workshop" },
          },
        ],
        pace: { loggedHours: 1.5, status: "under" },
      },
    });
    // A Sunday locks its Monday's week.
    const version = await readVersion();
    sink.events.length = 0;
    expect(
      await call("submit_week", { weekOf: "2026-10-18", version }),
    ).toMatchObject({
      ok: true,
      output: { weekOf: "2026-10-12", locked: true },
    });
    expect(agentCommands(sink)).toEqual([
      { name: "week.submit", trigger: "agent", surface: null },
    ]);
    expect(offerUndo.mock.calls.at(-1)![1].title).toBe(
      "Claude Code: Submitted the week",
    );
    expect(
      await call("get_week_status", { weekOf: "2026-10-12" }),
    ).toMatchObject({
      ok: true,
      output: { locked: true },
    });
  });

  it("refuses to submit a week that changed since get_week_status", async () => {
    const {
      call,
      readChange,
      readVersion,
      localStore,
      project,
      task,
      entryId,
    } = await committedWeek();
    await call("mark_entries_committed", {
      changes: [await readChange(entryId)],
    });
    const version = await readVersion();
    // The user edits the entry and commits it again: still no change, but the
    // committed values the agent compared are gone.
    localStore.updateTimesheetEntry(entryId, {
      projectId: project._id,
      taskId: task("Build")._id,
      note: "Workshop",
      durationMs: 2 * 60 * 60 * 1000,
    });
    await call("mark_entries_committed", {
      changes: [await readChange(entryId)],
    });

    expect(
      await call("submit_week", { weekOf: "2026-10-12", version }),
    ).toMatchObject({
      ok: false,
      error: "The week changed since you read it. Call get_week_status again.",
    });
    expect(localStore.snapshot().lockedWeeks).toEqual([]);
  });

  it("refuses every entry write to a submitted week, with the reason", async () => {
    const { call, readChange, readVersion, localStore, project, entryId } =
      await committedWeek();
    await call("mark_entries_committed", {
      changes: [await readChange(entryId)],
    });
    await call("submit_week", {
      weekOf: "2026-10-12",
      version: await readVersion(),
    });
    const reason = "The week of Oct 12 is submitted. Reopen it to change it.";

    for (const [tool, input] of [
      [
        "create_entry",
        { date: "2026-10-16", projectId: project._id, minutes: 30 },
      ],
      ["edit_entry", { entryId, minutes: 30 }],
      ["move_entry", { entryId, date: "2026-10-20" }],
      ["duplicate_entry", { entryId }],
      [
        "mark_entries_committed",
        { changes: [{ entryId, version: "v:00000000" }] },
      ],
      ["start_timer", { projectId: project._id }],
      ["delete_entries", { entryIds: [entryId] }],
    ] as const) {
      expect(await call(tool, input), tool).toMatchObject({
        ok: false,
        error: reason,
      });
    }
    expect(localStore.snapshot().timers).toEqual([]);
    expect(
      await call("edit_entries", { changes: [{ entryId, minutes: 30 }] }),
    ).toMatchObject({ ok: false, error: expect.stringContaining(reason) });
    // One entry in a submitted week refuses the whole call.
    const created = (await call("create_entry", {
      date: "2026-10-20",
      projectId: project._id,
      minutes: 30,
    })) as { output: { entryId: string } };
    expect(
      await call("delete_entries", {
        entryIds: [created.output.entryId, entryId],
      }),
    ).toMatchObject({ ok: false, error: reason });
    expect(
      localStore.snapshot().timesheetEntries.map((entry) => entry._id),
    ).toEqual(expect.arrayContaining([entryId, created.output.entryId]));
    // A copy to an open week leaves the submitted entry as it is.
    expect(
      await call("duplicate_entry", { entryId, date: "2026-10-20" }),
    ).toMatchObject({ ok: true, output: { date: "2026-10-20" } });
  });
});

describe("recommitting entries and reopening a week (#1162)", () => {
  // Thursday, October 15, 2026: today is in the week of the 12th.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 15, 15));
  });
  afterEach(() => vi.useRealTimers());

  /** Two committed entries on Tuesday the 13th, and one never committed. */
  async function committedEntries() {
    const context = await setup();
    const add = async (minutes: number, note: string) =>
      (
        (await context.call("create_entry", {
          date: "2026-10-13",
          projectId: context.project._id,
          taskId: context.task("Build")._id,
          minutes,
          note,
        })) as { output: { entryId: string } }
      ).output.entryId;
    const first = await add(90, "Workshop");
    const second = await add(30, "Review");
    context.localStore.markTimesheetEntriesCommitted([first, second]);
    const fresh = await add(15, "Not sent yet");
    return { ...context, first, second, fresh };
  }

  it("marks entries as not committed, as the menu does, so the Commit page lists them as updated", async () => {
    const { call, localStore, first, second, sink } = await committedEntries();
    sink.events.length = 0;

    expect(
      await call("mark_entries_not_committed", { entryIds: [first, second] }),
    ).toMatchObject({
      ok: true,
      output: { marked: 2, undoToken: expect.any(String) },
      activity: { action: "Marked 2 entries as not committed" },
    });
    expect(agentCommands(sink)).toEqual([
      { name: "time_entry.uncommit", trigger: "agent", surface: null },
    ]);
    // Updated with nothing changed: the next commit writes them again.
    const changes = (
      (await call("get_week_changes", {
        weekOf: "2026-10-13",
        onlyChecked: false,
      })) as {
        output: {
          changes: {
            change: string;
            entryId: string;
            current?: unknown;
            committed?: unknown;
          }[];
        };
      }
    ).output.changes;
    for (const entryId of [first, second]) {
      const change = changes.find((item) => item.entryId === entryId);
      expect(change).toMatchObject({ change: "updated" });
      expect(change!.current).toEqual(change!.committed);
    }

    // The one Undo brings both committed copies back.
    const [token, options] = offerUndo.mock.calls.at(-1)!;
    expect(options.title).toBe(
      "Claude Code: Marked 2 entries as not committed",
    );
    expect(localStore.undo(token)).toBe("restored");
    expect(
      await call("list_time_entries", { from: "2026-10-12", to: "2026-10-18" }),
    ).toMatchObject({
      ok: true,
      output: {
        entries: expect.arrayContaining([
          expect.objectContaining({ entryId: first, state: "committed" }),
          expect.objectContaining({ entryId: second, state: "committed" }),
        ]),
      },
    });
  });

  it("refuses the whole call for an entry that isn't committed, marking none", async () => {
    const { call, localStore, first, fresh } = await committedEntries();
    const before = localStore.snapshot().timesheetEntries;

    expect(
      await call("mark_entries_not_committed", { entryIds: [first, fresh] }),
    ).toMatchObject({
      ok: false,
      error: `The entry ${fresh} isn't committed, so there is nothing to mark. Only an entry the external timesheet holds as it is can be marked as not committed.`,
    });
    expect(localStore.snapshot().timesheetEntries).toEqual(before);
    expect(
      await call("mark_entries_not_committed", { entryIds: ["nope"] }),
    ).toMatchObject({
      ok: false,
      error: "No entry has the id nope. Call list_time_entries.",
    });
  });

  it("refuses to mark entries in a submitted week, and reopens the week with Undo", async () => {
    const { call, localStore, first, second, fresh, sink } =
      await committedEntries();
    localStore.markTimesheetEntriesCommitted([fresh]);
    localStore.submitWeek("2026-10-12");
    const before = localStore.snapshot().timesheetEntries;

    expect(
      await call("mark_entries_not_committed", { entryIds: [first] }),
    ).toMatchObject({
      ok: false,
      error: "The week of Oct 12 is submitted. Reopen it to change it.",
    });
    expect(localStore.snapshot().timesheetEntries).toEqual(before);

    sink.events.length = 0;
    // Any day of the week names it, as on the Commit page.
    expect(await call("reopen_week", { weekOf: "2026-10-16" })).toMatchObject({
      ok: true,
      output: {
        weekOf: "2026-10-12",
        locked: false,
        undoToken: expect.any(String),
      },
      activity: { action: "Reopened the week" },
    });
    expect(agentCommands(sink)).toEqual([
      { name: "week.reopen", trigger: "agent", surface: null },
    ]);
    expect(localStore.snapshot().lockedWeeks).toEqual([]);

    // Its Undo submits the week again.
    const [token, options] = offerUndo.mock.calls.at(-1)!;
    expect(options.title).toBe("Claude Code: Reopened the week");
    expect(localStore.undo(token)).toBe("restored");
    expect(localStore.snapshot().lockedWeeks).toMatchObject([
      { weekOf: "2026-10-12" },
    ]);

    await call("reopen_week", { weekOf: "2026-10-12" });
    expect(
      await call("mark_entries_not_committed", { entryIds: [second] }),
    ).toMatchObject({ ok: true, output: { marked: 1 } });
  });

  it("refuses to reopen a week that isn't submitted", async () => {
    const { call } = await committedEntries();

    expect(await call("reopen_week", { weekOf: "2026-10-12" })).toMatchObject({
      ok: false,
      error:
        "The week of 2026-10-12 isn't submitted, so there is nothing to reopen.",
    });
  });
});

describe("agent task tools (#1165)", () => {
  // Thursday, October 15, 2026: today is in the week of the 12th.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 15, 15));
  });
  afterEach(() => vi.useRealTimers());

  const planner = {
    pluginId: "example-project-source",
    connectionId: "planner",
  };

  /**
   * The example planner's projects: Acme - Support is managed, with a task
   * the planner closed, and a task "Knowledge transfer" of the user's own.
   */
  async function withManagedProject() {
    const context = await setup();
    const { localStore } = context;
    localStore.applyProjectSourceSync(planner, fixtureSnapshot, Date.now());
    const support = () =>
      localStore
        .snapshot()
        .projects.find((project) => project.code === "ACME-SUP")!;
    localStore.addProjectTask(support()._id, { name: "Knowledge transfer" });
    const sourceTask = (name: string) =>
      support().tasks.find((task) => task.name === name)!;
    context.sink.events.length = 0;
    return { ...context, support, sourceTask };
  }

  /** The task as the store holds it now, by its id. */
  function taskOf(
    localStore: Awaited<ReturnType<typeof setup>>["localStore"],
    taskId: string,
  ) {
    return localStore
      .snapshot()
      .projects.flatMap((project) => project.tasks)
      .find((task) => task._id === taskId)!;
  }

  describe("create_task", () => {
    it("creates a task as a picker does, with Undo", async () => {
      const { call, localStore, project, sink } = await setup();

      const result = await call("create_task", {
        projectId: project._id,
        name: "  Run   support ",
      });

      expect(result).toMatchObject({
        ok: true,
        output: {
          name: "Run support",
          projectId: project._id,
          outcome: "created",
          undoToken: expect.any(String),
        },
        activity: {
          action: "Created the task",
          objectTitle: "Acme · Run support",
        },
      });
      expect(agentCommands(sink)).toEqual([
        { name: "task.create", trigger: "agent", surface: null },
      ]);
      const { taskId } = (result as { output: { taskId: string } }).output;
      expect(taskOf(localStore, taskId)).toMatchObject({
        name: "Run support",
        status: "active",
      });

      const [token] = offerUndo.mock.calls.at(-1)!;
      expect(localStore.undo(token)).toBe("restored");
      expect(taskOf(localStore, taskId)).toBeUndefined();
    });

    it("restores an archived task of the name, and finds an active one without a write", async () => {
      const { call, localStore, project, task } = await setup();

      expect(
        await call("create_task", { projectId: project._id, name: "old" }),
      ).toMatchObject({
        ok: true,
        output: {
          taskId: task("Old")._id,
          name: "Old",
          outcome: "restored",
          undoToken: expect.any(String),
        },
        activity: { action: "Restored the task" },
      });
      expect(taskOf(localStore, task("Old")._id).status).toBe("active");

      offerUndo.mockClear();
      expect(
        await call("create_task", { projectId: project._id, name: "BUILD" }),
      ).toMatchObject({
        ok: true,
        output: {
          taskId: task("Build")._id,
          name: "Build",
          outcome: "existing",
          undoToken: null,
        },
      });
      expect(offerUndo).not.toHaveBeenCalled();
    });

    it("refuses to restore a task of that name its source closed", async () => {
      const { call, localStore, support } = await withManagedProject();
      const before = localStore.snapshot().projects;

      expect(
        await call("create_task", {
          projectId: support()._id,
          name: "ticket #099 - time zone",
        }),
      ).toMatchObject({
        ok: false,
        error:
          "Can't restore Ticket #099 - Time zone. Example planner closed this task.",
      });
      expect(localStore.snapshot().projects).toBe(before);
    });
  });

  describe("edit_task", () => {
    it("changes the task editor's fields and its star in one action, with one Undo", async () => {
      const { call, localStore, task, sink } = await setup();
      const build = task("Build")._id;

      expect(
        await call("edit_task", {
          taskId: build,
          name: "Build and ship",
          billable: false,
          budgetHours: 12.5,
          adjustmentHours: -1.5,
          favorite: true,
        }),
      ).toMatchObject({
        ok: true,
        output: {
          taskId: build,
          name: "Build and ship",
          favorite: true,
          undoToken: expect.any(String),
        },
        activity: {
          action: "Edited the task",
          objectTitle: "Acme · Build and ship",
        },
      });
      // One write, named by the task editor's Save.
      expect(agentCommands(sink)).toEqual([
        { name: "task.update", trigger: "agent", surface: null },
      ]);
      expect(taskOf(localStore, build)).toMatchObject({
        name: "Build and ship",
        billable: false,
        budgetMs: 12.5 * 3_600_000,
        adjustmentMs: -1.5 * 3_600_000,
        favoritedAt: expect.any(Number),
      });

      const [token] = offerUndo.mock.calls.at(-1)!;
      expect(localStore.undo(token)).toBe("restored");
      expect(taskOf(localStore, build)).toMatchObject({
        name: "Build",
        billable: true,
      });
      expect(taskOf(localStore, build).budgetMs).toBeUndefined();
      expect(taskOf(localStore, build).favoritedAt).toBeUndefined();
    });

    it("moves a shortcut another task holds, as Assign shortcut… does, and names that task", async () => {
      const { call, localStore, project, task, sink } = await setup();
      localStore.addProjectTask(project._id, { name: "Run", pinnedSlot: "3" });
      const run = localStore
        .snapshot()
        .projects.find((candidate) => candidate.name === "Acme")!
        .tasks.find((candidate) => candidate.name === "Run")!;
      const build = task("Build")._id;
      sink.events.length = 0;

      expect(
        await call("edit_task", { taskId: build, pinnedSlot: 3 }),
      ).toMatchObject({
        ok: true,
        output: {
          taskId: build,
          pinnedSlot: 3,
          slotTakenFrom: {
            taskId: run._id,
            name: "Run",
            projectId: project._id,
            projectName: "Acme",
          },
        },
        activity: { action: "Edited the task. Shortcut 3 moved from Run" },
      });
      expect(agentCommands(sink)).toEqual([
        { name: "task.pin", trigger: "agent", surface: null },
      ]);
      expect(taskOf(localStore, build).pinnedSlot).toBe("3");
      expect(taskOf(localStore, run._id).pinnedSlot).toBeUndefined();

      // Its Undo gives the slot back to Run.
      const [token] = offerUndo.mock.calls.at(-1)!;
      expect(localStore.undo(token)).toBe("restored");
      expect(taskOf(localStore, run._id).pinnedSlot).toBe("3");

      // Slot 10 is the key 0, and null clears it.
      await call("edit_task", { taskId: build, pinnedSlot: 10 });
      expect(taskOf(localStore, build).pinnedSlot).toBe("0");
      await call("edit_task", { taskId: build, pinnedSlot: null });
      expect(taskOf(localStore, build).pinnedSlot).toBeUndefined();
    });

    it("sets what a task commits as, and a plugin's task fields", async () => {
      listPropertyPlugins.mockResolvedValue({
        projects: [],
        tasks: [
          {
            pluginId: "timesheet",
            capability: {
              section: "Timesheet",
              fields: [
                { id: "task", label: "Task", defaultFrom: "name" },
                { id: "worktag", label: "Worktag" },
              ],
            },
          },
        ],
      });
      const { call, localStore, project, task } = await setup();
      localStore.addProjectTask(project._id, { name: "Run" });
      const build = task("Build")._id;

      expect(
        await call("edit_task", {
          taskId: build,
          commitsAs: { kind: "task", name: "run" },
          properties: [
            { section: "timesheet", field: "Worktag", value: "W-1" },
          ],
        }),
      ).toMatchObject({ ok: true });
      expect(taskOf(localStore, build)).toMatchObject({
        pluginProperties: { timesheet: { task: "Run", worktag: "W-1" } },
      });
      expect(taskOf(localStore, build).commitAs).toBeUndefined();

      // Not known yet drops the mapping, as the editor's Commits as does.
      await call("edit_task", {
        taskId: build,
        commitsAs: { kind: "not-known-yet" },
      });
      expect(taskOf(localStore, build)).toMatchObject({
        commitAs: "waiting",
        pluginProperties: { timesheet: { worktag: "W-1" } },
      });

      expect(
        await call("edit_task", {
          taskId: build,
          properties: [{ section: "Timesheet", field: "Client", value: "X" }],
        }),
      ).toMatchObject({
        ok: false,
        error:
          "Timesheet has no task field Client. Its fields: Task (task), Worktag (worktag).",
      });
      expect(
        await call("edit_task", {
          taskId: build,
          commitsAs: { kind: "task", name: "Deploy" },
        }),
      ).toMatchObject({
        ok: false,
        error:
          "Acme has no active task named Deploy. Create it with create_task first.",
      });
    });

    it("sends a task's time to a task of a project a time sync connection manages", async () => {
      const { call, localStore, task, sourceTask } = await withManagedProject();
      getPluginsOverview.mockResolvedValue({
        ...pluginsOverview(),
        connectionGroups: [
          {
            plugin: {
              ...pluginsOverview().plugins[0]!,
              id: planner.pluginId,
              displayName: "Example planner",
              capabilities: { timeSync: {} },
            },
            enabled: true,
            connections: [
              {
                ...pluginsOverview().connectionGroups[0]!.connections[0]!,
                id: planner.connectionId,
                pluginId: planner.pluginId,
                label: "Planner",
              },
            ],
          },
        ],
      });
      const build = task("Build")._id;

      expect(
        await call("edit_task", {
          taskId: build,
          timeSync: [
            {
              connection: "planner",
              sendTo: { taskId: sourceTask("Ticket #101 - Login")._id },
            },
          ],
        }),
      ).toMatchObject({ ok: true });
      expect(taskOf(localStore, build).timeSyncTargets).toEqual({
        [planner.pluginId]: {
          [planner.connectionId]: {
            projectRemoteId: "ACME-SUP",
            taskRemoteId: "1001",
          },
        },
      });

      await call("edit_task", {
        taskId: build,
        timeSync: [{ connection: "Planner", sendTo: "dont-send" }],
      });
      expect(taskOf(localStore, build).timeSyncTargets).toEqual({
        [planner.pluginId]: { [planner.connectionId]: "dontSend" },
      });
      await call("edit_task", {
        taskId: build,
        timeSync: [{ connection: "Planner", sendTo: "same-as-project" }],
      });
      expect(taskOf(localStore, build).timeSyncTargets).toBeUndefined();

      expect(
        await call("edit_task", {
          taskId: sourceTask("Ticket #101 - Login")._id,
          timeSync: [{ connection: "Planner", sendTo: "dont-send" }],
        }),
      ).toMatchObject({
        ok: false,
        error:
          "Planner manages Acme - Support, so its tasks' time goes there as themselves.",
      });
      expect(
        await call("edit_task", {
          taskId: build,
          timeSync: [{ connection: "Elsewhere", sendTo: "dont-send" }],
        }),
      ).toMatchObject({
        ok: false,
        error:
          "No active time sync connection is named Elsewhere. Ajour's are: Planner.",
      });
    });

    it("refuses what the task editor locks or doesn't offer", async () => {
      const { call, localStore, task, sourceTask } = await withManagedProject();
      const before = localStore.snapshot().projects;

      expect(
        await call("edit_task", {
          taskId: sourceTask("Ticket #101 - Login")._id,
          name: "Login",
        }),
      ).toMatchObject({
        ok: false,
        error: "Example planner sets this task's name and billable.",
      });
      expect(
        await call("edit_task", { taskId: task("Old")._id, pinnedSlot: 2 }),
      ).toMatchObject({ ok: false, error: "Restore the task first" });
      expect(
        await call("edit_task", { taskId: task("Build")._id }),
      ).toMatchObject({
        ok: false,
        error: "Give at least one field to change.",
      });
      expect(
        await call("edit_task", { taskId: "nope", name: "X" }),
      ).toMatchObject({
        ok: false,
        error: "No task has the id nope. Call list_projects.",
      });
      expect(localStore.snapshot().projects).toBe(before);
    });
  });

  describe("archive_tasks and restore_tasks", () => {
    it("archives tasks in one action, saving the running entry on one, and restores them with Undo", async () => {
      const { call, localStore, project, task, sink } = await setup();
      localStore.addProjectTask(project._id, { name: "Run" });
      const run = localStore
        .snapshot()
        .projects.find((candidate) => candidate.name === "Acme")!
        .tasks.find((candidate) => candidate.name === "Run")!;
      const build = task("Build")._id;
      await call("start_timer", { projectId: project._id, taskId: build });
      sink.events.length = 0;

      expect(
        await call("archive_tasks", { taskIds: [build, run._id] }),
      ).toMatchObject({
        ok: true,
        output: {
          archived: 2,
          savedRunningEntry: true,
          undoToken: expect.any(String),
        },
        activity: {
          action: "Archived 2 tasks. Its running entry stopped and was saved",
        },
      });
      expect(agentCommands(sink)).toEqual([
        { name: "task.archive", trigger: "agent", surface: null },
      ]);
      expect(localStore.snapshot().timers).toEqual([]);
      expect(taskOf(localStore, build).status).toBe("archived");
      expect(taskOf(localStore, run._id).status).toBe("archived");

      // Restore has no Undo in the menus; an agent's has one.
      sink.events.length = 0;
      expect(await call("restore_tasks", { taskIds: [build] })).toMatchObject({
        ok: true,
        output: { restored: 1, undoToken: expect.any(String) },
        activity: { action: "Restored the task" },
      });
      expect(agentCommands(sink)).toEqual([
        { name: "task.restore", trigger: "agent", surface: null },
      ]);
      const [token] = offerUndo.mock.calls.at(-1)!;
      expect(localStore.undo(token)).toBe("restored");
      expect(taskOf(localStore, build).status).toBe("archived");
    });

    it("refuses the whole call for a task that can't change, changing none", async () => {
      const { call, localStore, task } = await setup();
      const before = localStore.snapshot().projects;

      expect(
        await call("archive_tasks", {
          taskIds: [task("Build")._id, task("Old")._id],
        }),
      ).toMatchObject({
        ok: false,
        error: "The task Old is already archived.",
      });
      expect(
        await call("restore_tasks", { taskIds: [task("Build")._id] }),
      ).toMatchObject({ ok: false, error: "The task Build isn't archived." });
      expect(localStore.snapshot().projects).toBe(before);
    });

    it("refuses to restore a task its source closed", async () => {
      const { call, localStore, sourceTask } = await withManagedProject();
      const closed = sourceTask("Ticket #099 - Time zone");
      expect(closed.status).toBe("archived");
      const before = localStore.snapshot().projects;

      expect(
        await call("restore_tasks", { taskIds: [closed._id] }),
      ).toMatchObject({
        ok: false,
        error:
          "Can't restore Ticket #099 - Time zone. Example planner closed this task.",
      });
      expect(localStore.snapshot().projects).toBe(before);
    });
  });

  describe("merge_task", () => {
    it("moves the entries and the running entry, keeps a submitted week's, and archives the task", async () => {
      const { call, localStore, support, sourceTask, sink } =
        await withManagedProject();
      const from = sourceTask("Knowledge transfer")._id;
      const into = sourceTask("Ticket #101 - Login")._id;
      const add = async (date: string, minutes: number) =>
        (
          (await call("create_entry", {
            date,
            projectId: support()._id,
            taskId: from,
            minutes,
          })) as { output: { entryId: string } }
        ).output.entryId;
      const submitted = await add("2026-10-06", 60);
      const first = await add("2026-10-13", 30);
      const second = await add("2026-10-14", 45);
      localStore.markTimesheetEntriesCommitted([submitted]);
      localStore.submitWeek("2026-10-05");
      await call("start_timer", { projectId: support()._id, taskId: from });
      sink.events.length = 0;

      expect(
        await call("merge_task", { taskId: from, intoTaskId: into }),
      ).toMatchObject({
        ok: true,
        output: {
          intoTaskId: into,
          movedEntries: 2,
          keptEntries: 1,
          movedRunningEntry: true,
          undoToken: expect.any(String),
        },
        activity: {
          action:
            "2 entries moved to Ticket #101 - Login. 1 entry in submitted weeks stays.",
          objectTitle: "Acme - Support · Knowledge transfer",
        },
      });
      expect(agentCommands(sink)).toEqual([
        { name: "task.merge", trigger: "agent", surface: null },
      ]);
      const taskIdOf = (entryId: string) =>
        localStore
          .snapshot()
          .timesheetEntries.find((entry) => entry._id === entryId)!.taskId;
      expect([first, second].map(taskIdOf)).toEqual([into, into]);
      expect(taskIdOf(submitted)).toBe(from);
      expect(localStore.snapshot().timers[0]!.taskId).toBe(into);
      expect(taskOf(localStore, from).status).toBe("archived");

      const [token] = offerUndo.mock.calls.at(-1)!;
      expect(localStore.undo(token)).toBe("restored");
      expect([first, second].map(taskIdOf)).toEqual([from, from]);
      expect(taskOf(localStore, from).status).toBe("active");
    });

    it("refuses what Merge into… refuses, with its reason", async () => {
      const { call, localStore, project, task } = await setup();
      localStore.addProjectTask(project._id, { name: "Run" });
      const run = localStore
        .snapshot()
        .projects.find((candidate) => candidate.name === "Acme")!
        .tasks.find((candidate) => candidate.name === "Run")!;

      expect(
        await call("merge_task", {
          taskId: task("Build")._id,
          intoTaskId: run._id,
        }),
      ).toMatchObject({
        ok: false,
        error: "Can't merge. Only the tasks of a managed project merge.",
      });
    });
  });

  describe("reorder_tasks", () => {
    it("puts a project's active tasks in the order given, with Undo", async () => {
      const { call, localStore, project, task, sink } = await setup();
      localStore.addProjectTask(project._id, { name: "Run" });
      const run = localStore
        .snapshot()
        .projects.find((candidate) => candidate.name === "Acme")!
        .tasks.find((candidate) => candidate.name === "Run")!;
      const build = task("Build")._id;
      sink.events.length = 0;

      expect(
        await call("reorder_tasks", {
          projectId: project._id,
          taskIds: [run._id, build],
        }),
      ).toMatchObject({
        ok: true,
        output: {
          projectId: project._id,
          taskIds: [run._id, build],
          undoToken: expect.any(String),
        },
        activity: { action: "Reordered the tasks", objectTitle: "Acme" },
      });
      expect(agentCommands(sink)).toEqual([
        { name: "task.reorder", trigger: "agent", surface: null },
      ]);
      const activeIds = () =>
        localStore
          .snapshot()
          .projects.find((candidate) => candidate.name === "Acme")!
          .tasks.filter((candidate) => candidate.status === "active")
          .map((candidate) => candidate._id);
      expect(activeIds()).toEqual([run._id, build]);

      const [token] = offerUndo.mock.calls.at(-1)!;
      expect(localStore.undo(token)).toBe("restored");
      expect(activeIds()).toEqual([build, run._id]);
    });

    it("refuses a list that leaves out an active task, repeats one, or names another project's", async () => {
      const { call, localStore, project, task } = await setup();
      localStore.addProjectTask(project._id, { name: "Run" });
      const before = localStore.snapshot().projects;

      expect(
        await call("reorder_tasks", {
          projectId: project._id,
          taskIds: [task("Build")._id],
        }),
      ).toMatchObject({
        ok: false,
        error:
          "List every active task of Acme once, in the new order: it has 2.",
      });
      expect(
        await call("reorder_tasks", {
          projectId: project._id,
          taskIds: [task("Build")._id, task("Old")._id],
        }),
      ).toMatchObject({
        ok: false,
        error: `Acme has no active task with the id ${task("Old")._id}. Call list_projects.`,
      });
      expect(
        await call("reorder_tasks", {
          projectId: project._id,
          taskIds: [task("Build")._id, task("Build")._id],
        }),
      ).toMatchObject({
        ok: false,
        error: "Ajour changed nothing: list each task once.",
      });
      expect(localStore.snapshot().projects).toBe(before);
    });
  });
});

describe("calendar suggestions (#1167)", () => {
  // Thursday, October 15, 2026: today is in the week of the 12th.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 15, 15));
    listCalendarEvents.mockReset();
    getCachedPluginsOverview.mockReturnValue(calendarOverview());
  });
  afterEach(() => vi.useRealTimers());

  /** A local time on October 2026, so the day holds in any time zone. */
  const at = (day: number, hour: number, minute = 0) =>
    new Date(2026, 9, day, hour, minute).getTime();

  /** An accepted, busy event of the "Work calendar" connection. */
  const event = (
    eventId: string,
    title: string,
    startsAt: number,
    minutes: number,
    extra: Record<string, unknown> = {},
  ) => ({
    eventId,
    startsAt,
    endsAt: startsAt + minutes * 60_000,
    allDay: false,
    title,
    status: "confirmed",
    response: "accepted",
    busy: true,
    ...extra,
  });

  /**
   * The week of Oct 12: the standup on Monday and Wednesday, a one-off
   * design review on Tuesday, a declined town hall and an all-day
   * conference the Settings filters hide, and a cancelled sync. The week of
   * Oct 19 has Monday's standup.
   */
  const EVENTS = [
    event("standup", "Daily standup", at(13, 9, 30), 15, {
      seriesId: "standup",
    }),
    event("review", "Design review", at(14, 13), 60),
    event("standup", "Daily standup", at(15, 9, 30), 15, {
      seriesId: "standup",
    }),
    event("townhall", "Town hall", at(15, 16), 60, { response: "declined" }),
    event("conference", "Conference", at(16, 0), 24 * 60, { allDay: true }),
    event("sync", "Old sync", at(16, 11), 30, { status: "cancelled" }),
    event("standup", "Daily standup", at(19, 9, 30), 15, {
      seriesId: "standup",
    }),
  ];

  /** A calendar plugin with one connection, "Work calendar". */
  function calendarOverview() {
    const plugin = {
      id: "ics",
      version: "1.0.0",
      apiVersion: 3,
      displayName: "ICS calendar",
      iconSvg: "<svg />",
      entrypoint: "plugin.js",
      capabilities: { calendar: {} },
      connectionFields: [],
    };
    return {
      pluginsEnabled: true,
      plugins: [plugin],
      connectionGroups: [
        {
          plugin,
          enabled: true,
          connections: [
            {
              id: "work",
              pluginId: "ics",
              label: "Work calendar",
              autoSync: false,
              autoSyncIntervalMinutes: 15,
              connectedAt: 1,
              pendingImportCount: 0,
              selectedImportCount: 0,
              configSummary: {},
              editableValues: {},
            },
          ],
        },
      ],
      totalPendingImportCount: 0,
      totalSelectedImportCount: 0,
    };
  }

  type Suggestion = {
    suggestionId: string;
    date: string;
    title: string;
    projectId?: string;
    taskId?: string;
    remembered: boolean;
  };

  /** The calendar answers each range with its events, as a plugin does. */
  async function withCalendar() {
    listCalendarEvents.mockImplementation(
      async (_pluginId: string, _connectionId: string, request) => ({
        events: EVENTS.filter((item) => {
          const date = new Date(item.startsAt);
          const local = `2026-10-${String(date.getDate()).padStart(2, "0")}`;
          return local >= request.from && local <= request.to;
        }),
      }),
    );
    const context = await setup();
    const list = async (from = "2026-10-12", to = "2026-10-18") => {
      const result = (await context.call("list_calendar_suggestions", {
        from,
        to,
      })) as { ok: boolean; output: { suggestions: Suggestion[] } };
      expect(result.ok).toBe(true);
      return result.output.suggestions;
    };
    /** The listed suggestion with this title on this day. */
    const find = async (title: string, date: string) => {
      const found = (await list()).find(
        (item) => item.title === title && item.date === date,
      );
      if (!found) throw new Error(`No ${title} on ${date}.`);
      return found;
    };
    return { ...context, list, find };
  }

  it("lists the suggestions the Week page's Calendar panel shows, from the same fetch of the week", async () => {
    const { call } = await withCalendar();

    expect(
      await call("list_calendar_suggestions", {
        from: "2026-10-12",
        to: "2026-10-18",
      }),
    ).toMatchObject({
      ok: true,
      output: {
        suggestions: [
          {
            suggestionId: expect.stringMatching(/^2026-10-13\./),
            date: "2026-10-13",
            start: "09:30",
            end: "09:45",
            minutes: 15,
            title: "Daily standup",
            allDay: false,
            recurring: true,
            remembered: false,
            calendar: "Work calendar",
          },
          {
            date: "2026-10-14",
            start: "13:00",
            end: "14:00",
            minutes: 60,
            title: "Design review",
            recurring: false,
          },
          { date: "2026-10-15", title: "Daily standup", recurring: true },
        ],
        // The town hall and the conference, as "2 events hidden by your
        // calendar settings" says on the Day page.
        hidden: 2,
        errors: [],
      },
    });
    // The Week page's own range: one fetch of the whole week.
    expect(listCalendarEvents).toHaveBeenCalledTimes(1);
    expect(listCalendarEvents).toHaveBeenCalledWith("ics", "work", {
      from: "2026-10-12",
      to: "2026-10-18",
      timeZone: expect.any(String),
    });

    // Show hidden: the filtered ones too, with why. A day of the same week
    // reads the week already fetched.
    expect(
      await call("list_calendar_suggestions", {
        from: "2026-10-15",
        to: "2026-10-16",
        includeHidden: true,
      }),
    ).toMatchObject({
      ok: true,
      output: {
        suggestions: [
          { title: "Daily standup" },
          { title: "Town hall", hiddenBy: "declined" },
          { title: "Conference", hiddenBy: "allDay", allDay: true },
        ],
        hidden: 0,
      },
    });
    expect(listCalendarEvents).toHaveBeenCalledTimes(1);

    // A range across two weeks reads each week, as each Week page does.
    const across = (await call("list_calendar_suggestions", {
      from: "2026-10-15",
      to: "2026-10-19",
    })) as { output: { suggestions: Suggestion[] } };
    expect(across.output.suggestions.map((item) => item.date)).toEqual([
      "2026-10-15",
      "2026-10-19",
    ]);
    expect(listCalendarEvents).toHaveBeenCalledTimes(2);
    expect(listCalendarEvents).toHaveBeenLastCalledWith("ics", "work", {
      from: "2026-10-19",
      to: "2026-10-25",
      timeZone: expect.any(String),
    });
  });

  it("adds suggestions as Choose project… does: the entries, each marked added, and the meeting's project remembered, with one Undo", async () => {
    const { call, localStore, project, task, list, find, sink } =
      await withCalendar();
    const standup = await find("Daily standup", "2026-10-13");
    const review = await find("Design review", "2026-10-14");
    sink.events.length = 0;

    expect(
      await call("accept_calendar_suggestions", {
        suggestions: [
          {
            suggestionId: standup.suggestionId,
            projectId: project._id,
            taskId: task("Build")._id,
            remember: true,
          },
          // A one-off event has no meeting to remember.
          {
            suggestionId: review.suggestionId,
            projectId: project._id,
            remember: true,
          },
        ],
      }),
    ).toMatchObject({
      ok: true,
      output: {
        entries: [
          {
            date: "2026-10-13",
            minutes: 15,
            note: "Daily standup",
            projectId: project._id,
            projectName: "Acme",
            taskId: task("Build")._id,
            taskName: "Build",
          },
          {
            date: "2026-10-14",
            minutes: 60,
            note: "Design review",
            projectId: project._id,
          },
        ],
        remembered: 1,
        undoToken: expect.any(String),
      },
      activity: { action: "Added 2 entries" },
    });
    // The same store action as Add, Choose project… and Add checked.
    expect(agentCommands(sink)).toEqual([
      { name: "suggestion.add", trigger: "agent", surface: null },
    ]);

    // Both are added, and Wednesday's standup now comes with Acme · Build.
    expect(await list()).toEqual([
      expect.objectContaining({
        date: "2026-10-15",
        title: "Daily standup",
        projectId: project._id,
        projectName: "Acme",
        taskId: task("Build")._id,
        taskName: "Build",
        remembered: true,
      }),
    ]);

    // The one Undo takes back the entries, the decisions and the meeting.
    const [token, options] = offerUndo.mock.calls.at(-1)!;
    expect(options.title).toBe("Claude Code: Added 2 entries");
    expect(localStore.undo(token)).toBe("restored");
    expect(localStore.snapshot().timesheetEntries).toEqual([]);
    expect(await list()).toEqual([
      expect.objectContaining({ title: "Daily standup", remembered: false }),
      expect.objectContaining({ title: "Design review" }),
      expect.not.objectContaining({ projectId: expect.anything() }),
    ]);
  });

  it("adds a suggestion on its remembered project as Add does, and refuses the whole call when one can't be added", async () => {
    const { call, localStore, project, task, find } = await withCalendar();
    const monday = await find("Daily standup", "2026-10-13");
    await call("accept_calendar_suggestions", {
      suggestions: [
        {
          suggestionId: monday.suggestionId,
          projectId: project._id,
          taskId: task("Build")._id,
          remember: true,
        },
      ],
    });
    const wednesday = await find("Daily standup", "2026-10-15");
    const review = await find("Design review", "2026-10-14");
    const before = localStore.snapshot().timesheetEntries;

    // A suggestion without a project, as Add is disabled on it.
    expect(
      await call("accept_calendar_suggestions", {
        suggestions: [
          { suggestionId: wednesday.suggestionId },
          { suggestionId: review.suggestionId },
        ],
      }),
    ).toMatchObject({
      ok: false,
      error: `Ajour added nothing: Design review on 2026-10-14 has no project. Pass a projectId from list_projects.`,
    });
    // An archived task, as the project picker leaves it out.
    expect(
      await call("accept_calendar_suggestions", {
        suggestions: [
          {
            suggestionId: review.suggestionId,
            projectId: project._id,
            taskId: task("Old")._id,
          },
        ],
      }),
    ).toMatchObject({
      ok: false,
      error: expect.stringMatching(
        /^Ajour added nothing: Design review on 2026-10-14 can't be added\. /,
      ),
    });
    // One already added is gone from the suggestions.
    expect(
      await call("accept_calendar_suggestions", {
        suggestions: [{ suggestionId: monday.suggestionId }],
      }),
    ).toMatchObject({
      ok: false,
      error: `No calendar suggestion has the id ${monday.suggestionId}. Call list_calendar_suggestions.`,
    });
    expect(
      await call("accept_calendar_suggestions", {
        suggestions: [
          { suggestionId: wednesday.suggestionId },
          { suggestionId: wednesday.suggestionId },
        ],
      }),
    ).toMatchObject({
      ok: false,
      error: `Ajour added nothing: ${wednesday.suggestionId} is listed twice.`,
    });
    expect(localStore.snapshot().timesheetEntries).toEqual(before);

    // Add: the remembered project and task.
    expect(
      await call("accept_calendar_suggestions", {
        suggestions: [{ suggestionId: wednesday.suggestionId }],
      }),
    ).toMatchObject({
      ok: true,
      output: {
        entries: [
          {
            date: "2026-10-15",
            projectId: project._id,
            taskId: task("Build")._id,
          },
        ],
        remembered: 0,
      },
      activity: { action: "Added Daily standup" },
    });
  });

  it("dismisses an occurrence as Dismiss does, with Undo", async () => {
    const { call, localStore, list, find, sink } = await withCalendar();
    const review = await find("Design review", "2026-10-14");
    const standup = await find("Daily standup", "2026-10-13");
    sink.events.length = 0;

    expect(
      await call("dismiss_calendar_suggestions", {
        suggestionIds: [review.suggestionId, standup.suggestionId],
      }),
    ).toMatchObject({
      ok: true,
      output: { dismissed: 2, undoToken: expect.any(String) },
      activity: { action: "Dismissed 2 meetings" },
    });
    expect(agentCommands(sink)).toEqual([
      { name: "suggestion.dismiss", trigger: "agent", surface: null },
    ]);
    // Wednesday's standup stays: Dismiss is for one occurrence.
    expect((await list()).map((item) => item.date)).toEqual(["2026-10-15"]);

    const [token, options] = offerUndo.mock.calls.at(-1)!;
    expect(options.title).toBe("Claude Code: Dismissed 2 meetings");
    expect(localStore.undo(token)).toBe("restored");
    expect(await list()).toHaveLength(3);
  });

  it("hides a recurring meeting as Hide this meeting does, with Undo, and refuses a one-off event", async () => {
    const { call, localStore, list, find, sink } = await withCalendar();
    const standup = await find("Daily standup", "2026-10-13");
    const review = await find("Design review", "2026-10-14");

    expect(
      await call("hide_calendar_meeting", {
        suggestionId: review.suggestionId,
      }),
    ).toMatchObject({ ok: false, error: "Only for recurring meetings" });

    sink.events.length = 0;
    expect(
      await call("hide_calendar_meeting", {
        suggestionId: standup.suggestionId,
      }),
    ).toMatchObject({
      ok: true,
      output: {
        meeting: "Daily standup",
        hidden: true,
        undoToken: expect.any(String),
      },
      activity: { action: "Hid the meeting Daily standup" },
    });
    expect(agentCommands(sink)).toEqual([
      { name: "event_rule.hide", trigger: "agent", surface: null },
    ]);
    // Every occurrence goes.
    expect((await list()).map((item) => item.title)).toEqual(["Design review"]);

    const [token] = offerUndo.mock.calls.at(-1)!;
    expect(localStore.undo(token)).toBe("restored");
    expect(await list()).toHaveLength(3);
  });

  it("forgets a remembered meeting as Forget this meeting does, with Undo, and refuses one with nothing remembered", async () => {
    const { call, localStore, project, task, find, sink } =
      await withCalendar();
    const monday = await find("Daily standup", "2026-10-13");

    expect(
      await call("forget_calendar_meeting", {
        suggestionId: monday.suggestionId,
      }),
    ).toMatchObject({ ok: false, error: "Nothing remembered yet" });

    await call("accept_calendar_suggestions", {
      suggestions: [
        {
          suggestionId: monday.suggestionId,
          projectId: project._id,
          taskId: task("Build")._id,
          remember: true,
        },
      ],
    });
    const wednesday = await find("Daily standup", "2026-10-15");
    expect(wednesday).toMatchObject({
      projectId: project._id,
      remembered: true,
    });

    sink.events.length = 0;
    expect(
      await call("forget_calendar_meeting", {
        suggestionId: wednesday.suggestionId,
      }),
    ).toMatchObject({
      ok: true,
      output: {
        meeting: "Daily standup",
        remembered: false,
        undoToken: expect.any(String),
      },
      activity: { action: "Forgot the project of Daily standup" },
    });
    expect(agentCommands(sink)).toEqual([
      { name: "event_rule.forget", trigger: "agent", surface: null },
    ]);
    const forgotten = await find("Daily standup", "2026-10-15");
    expect(forgotten).toMatchObject({ remembered: false });
    expect(forgotten.projectId).toBeUndefined();

    const [token] = offerUndo.mock.calls.at(-1)!;
    expect(localStore.undo(token)).toBe("restored");
    expect(await find("Daily standup", "2026-10-15")).toMatchObject({
      projectId: project._id,
      remembered: true,
    });
  });

  it("lists nothing in a submitted week and refuses its suggestions with the lock's reason", async () => {
    const { call, localStore, find, list } = await withCalendar();
    const review = await find("Design review", "2026-10-14");
    localStore.submitWeek("2026-10-12");

    expect(await list()).toEqual([]);
    expect(
      await call("dismiss_calendar_suggestions", {
        suggestionIds: [review.suggestionId],
      }),
    ).toMatchObject({
      ok: false,
      error: "The week of Oct 12 is submitted. Reopen it to change it.",
    });
  });

  it("says when no calendar is connected, or when one couldn't be read", async () => {
    const { call } = await withCalendar();

    // A failed fetch is read again on the next call, and fails again.
    listCalendarEvents.mockRejectedValue(
      new Error("The calendar address no longer exists (HTTP 404)."),
    );
    expect(
      await call("list_calendar_suggestions", {
        from: "2026-10-12",
        to: "2026-10-18",
      }),
    ).toMatchObject({
      ok: true,
      output: {
        suggestions: [],
        errors: [
          {
            calendar: "Work calendar",
            message: "The calendar address no longer exists (HTTP 404).",
          },
        ],
      },
    });
    expect(
      await call("dismiss_calendar_suggestions", {
        suggestionIds: ["2026-10-14.00000000"],
      }),
    ).toMatchObject({
      ok: false,
      error:
        "No calendar suggestion has the id 2026-10-14.00000000. Call list_calendar_suggestions. Ajour couldn't read Work calendar: The calendar address no longer exists (HTTP 404).",
    });
    expect(
      await call("hide_calendar_meeting", { suggestionId: "standup" }),
    ).toMatchObject({
      ok: false,
      error:
        "No calendar suggestion has the id standup. Call list_calendar_suggestions.",
    });

    getCachedPluginsOverview.mockReturnValue(pluginsOverview("readWrite"));
    expect(
      await call("list_calendar_suggestions", {
        from: "2026-10-12",
        to: "2026-10-18",
      }),
    ).toMatchObject({
      ok: false,
      error:
        "No calendar is connected to Ajour, so it has no calendar suggestions. The user adds a calendar plugin and its connection in Settings › Plugins.",
    });
  });
});

describe("agents create, edit, archive and reorder projects (#1164)", () => {
  const STORAGE_KEY = "ajour.local-state.v2";

  /**
   * Saves a state the store loads in `setup`: "Client work", which the
   * Planner connection c1 manages, with its task Design, and "Closed
   * client", which Planner archived as complete.
   */
  function preloadPlannerProjects() {
    const source = {
      pluginId: "planner",
      connectionId: "c1",
      remoteId: "P1",
      syncedAt: 1,
    };
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        projects: [
          {
            _id: "client-work",
            name: "Client work",
            code: "CW",
            color: "#123456",
            icon: { kind: "preset", name: "dot" },
            status: "active",
            source,
            tasks: [
              {
                _id: "design",
                name: "Design",
                status: "active",
                createdAt: 1,
                source: { remoteId: "T1", assigned: true },
              },
            ],
          },
          {
            _id: "closed-client",
            name: "Closed client",
            color: "#123456",
            icon: { kind: "preset", name: "dot" },
            status: "archived",
            archivedBySource: true,
            source: { ...source, remoteId: "P2" },
            tasks: [],
          },
        ],
        projectSources: {
          c1: {
            pluginId: "planner",
            label: "Planner",
            asOf: "2026-11-01T00:00:00.000Z",
            syncedAt: 1,
            held: [],
          },
        },
      }),
    );
  }

  /** Planner's connection c1, with Time entries on. */
  function plannerTimeSyncOverview() {
    const plugin = {
      id: "planner",
      version: "1.0.0",
      apiVersion: 4,
      displayName: "Planner",
      iconSvg: "<svg />",
      entrypoint: "plugin.js",
      capabilities: { timeSync: {} },
      connectionFields: [],
    };
    return {
      pluginsEnabled: true,
      plugins: [plugin],
      connectionGroups: [
        {
          plugin,
          enabled: true,
          connections: [
            {
              id: "c1",
              pluginId: "planner",
              label: "Main planner",
              autoSync: false,
              autoSyncIntervalMinutes: 15,
              connectedAt: 1,
              pendingImportCount: 0,
              selectedImportCount: 0,
              configSummary: {},
              editableValues: {},
            },
          ],
        },
      ],
      totalPendingImportCount: 0,
      totalSelectedImportCount: 0,
    };
  }

  /** The stored project, as the store has it now. */
  const storedProject = (
    localStore: Awaited<ReturnType<typeof setup>>["localStore"],
    projectId: string,
  ) =>
    localStore.snapshot().projects.find((project) => project._id === projectId);

  it("creates a project as New project does, kept local, with an Undo the app doesn't offer", async () => {
    const { call, localStore, sink } = await setup();

    const result = await call("create_project", {
      name: "Acme Support",
      code: "acme-02",
      localOnly: true,
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        name: "Acme Support",
        fullName: "Acme Support",
        code: "ACME-02",
        localOnly: true,
        tasks: [],
        undoToken: expect.any(String),
      },
      activity: { action: "Created a project", objectTitle: "Acme Support" },
    });
    // One agent call is one command, named by its first store action.
    expect(agentCommands(sink)).toEqual([
      { name: "project.create", trigger: "agent", surface: null },
    ]);
    const { projectId } = (result as { output: { projectId: string } }).output;
    // The project form's defaults for what the agent left out.
    expect(storedProject(localStore, projectId)).toMatchObject({
      name: "Acme Support",
      displayName: "Acme Support",
      code: "ACME-02",
      color: "#1f7667",
      icon: { kind: "preset", name: "dot" },
      localOnly: true,
      status: "active",
    });

    // ADR 0042: an agent's create has an Undo, where the app has none.
    const [token, options] = offerUndo.mock.calls.at(-1)!;
    expect(options.title).toBe("Claude Code: Created a project");
    expect(localStore.undo(token)).toBe("restored");
    expect(storedProject(localStore, projectId)).toBeUndefined();
  });

  it("refuses a code, color or icon the project form refuses, creating nothing", async () => {
    const { call, localStore } = await setup();
    const before = localStore.snapshot().projects;

    expect(
      await call("create_project", { name: "Acme Support", code: "ACME 02" }),
    ).toMatchObject({ ok: false, error: PROJECT_CODE_ERROR });
    expect(
      await call("create_project", { name: "Acme Support", color: "teal" }),
    ).toMatchObject({ ok: false, error: HEX_COLOR_ERROR });
    expect(
      await call("create_project", { name: "Acme Support", icon: "unicorn" }),
    ).toMatchObject({
      ok: false,
      error: expect.stringMatching(
        /^No project icon is named unicorn\. Use one of: dot, plane, .*rocket/,
      ),
    });
    expect(localStore.snapshot().projects).toEqual(before);
  });

  it("edits names, code, color, icon, Local only and favorite as the Properties card does, in one Undo", async () => {
    const { call, localStore, project, sink } = await setup();

    const result = await call("edit_project", {
      projectId: project._id,
      name: "ACM",
      fullName: "Acme Corporation",
      code: "acm",
      color: "#F80",
      icon: "rocket",
      localOnly: true,
      favorite: true,
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        projectId: project._id,
        name: "ACM",
        fullName: "Acme Corporation",
        code: "ACM",
        localOnly: true,
        favorite: true,
        undoToken: expect.any(String),
      },
      activity: { action: "Edited the project", objectTitle: "ACM" },
    });
    expect(agentCommands(sink)).toEqual([
      { name: "project.update", trigger: "agent", surface: null },
    ]);
    expect(storedProject(localStore, project._id)).toMatchObject({
      color: "#ff8800",
      icon: { kind: "preset", name: "rocket" },
      favoritedAt: expect.any(Number),
    });

    // One Undo takes back every field.
    const [token, options] = offerUndo.mock.calls.at(-1)!;
    expect(options.title).toBe("Claude Code: Edited the project");
    expect(localStore.undo(token)).toBe("restored");
    expect(storedProject(localStore, project._id)).toEqual(project);
  });

  it("refuses an edit with nothing to change, of an archived project, or of what a project's source owns", async () => {
    preloadPlannerProjects();
    const { call, localStore, project } = await setup();

    expect(
      await call("edit_project", { projectId: project._id }),
    ).toMatchObject({
      ok: false,
      error: "Name at least one field of the project to change.",
    });
    expect(
      await call("edit_project", { projectId: "nope", name: "X" }),
    ).toMatchObject({
      ok: false,
      error: "No project has the id nope. Call list_projects.",
    });
    expect(
      await call("edit_project", { projectId: "client-work", code: "NEW" }),
    ).toMatchObject({
      ok: false,
      error:
        "Planner manages Client work's full name and code, so Ajour can't change them.",
    });
    // The rest of a managed project is the user's.
    expect(
      await call("edit_project", {
        projectId: "client-work",
        name: "Client",
      }),
    ).toMatchObject({ ok: true, output: { name: "Client", code: "CW" } });

    localStore.archiveProject(project._id);
    expect(
      await call("edit_project", { projectId: project._id, favorite: true }),
    ).toMatchObject({ ok: false, error: "Restore the project first" });
  });

  describe("rounding", () => {
    // Thursday, October 15, 2026.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(2026, 9, 15, 15));
    });
    afterEach(() => vi.useRealTimers());

    it("re-rounds the project's entries of the weeks not submitted, and says how many", async () => {
      const { call, localStore, project, task, sink } = await setup();
      const save = (localDate: string, minutes: number) =>
        localStore.saveManualTimeEntry({
          localDate,
          projectId: project._id,
          taskId: task("Build")._id,
          durationMs: minutes * 60_000,
        });
      save("2026-10-13", 7);
      save("2026-10-14", 22);
      // Last week is submitted: its entry keeps its time.
      save("2026-10-06", 7);
      localStore.markTimesheetEntriesCommitted(
        localStore
          .snapshot()
          .timesheetEntries.filter((entry) => entry.localDate === "2026-10-06")
          .map((entry) => entry._id),
      );
      localStore.submitWeek("2026-10-05");
      expect(localStore.snapshot().lockedWeeks).toMatchObject([
        { weekOf: "2026-10-05" },
      ]);
      const minutesByDate = () =>
        Object.fromEntries(
          localStore
            .snapshot()
            .timesheetEntries.map((entry) => [
              entry.localDate,
              entry.durationMs / 60_000,
            ]),
        );
      sink.events.length = 0;

      const rounding = { mode: "up", stepMinutes: 15, minimumMinutes: 0 };
      expect(
        await call("edit_project", { projectId: project._id, rounding }),
      ).toMatchObject({
        ok: true,
        output: { rounding, reroundedEntries: 2 },
        activity: { action: "Edited the project. Re-rounded 2 entries" },
      });
      expect(agentCommands(sink)).toEqual([
        { name: "project.update", trigger: "agent", surface: null },
      ]);
      expect(minutesByDate()).toEqual({
        "2026-10-13": 15,
        "2026-10-14": 30,
        "2026-10-06": 7,
      });

      // Null rounds as Settings › Time says again.
      const result = await call("edit_project", {
        projectId: project._id,
        rounding: null,
      });
      expect(result).toMatchObject({
        ok: true,
        output: { reroundedEntries: 2 },
      });
      expect(result.ok && result.output).not.toHaveProperty("rounding");
      expect(minutesByDate()).toEqual({
        "2026-10-13": 7,
        "2026-10-14": 22,
        "2026-10-06": 7,
      });
    });
  });

  it("sets a plugin property and where the project's time goes, as the Properties card does", async () => {
    preloadPlannerProjects();
    listPropertyPlugins.mockResolvedValue({
      projects: [
        {
          pluginId: "workday-agent",
          capability: {
            section: "Timesheet",
            fields: [
              {
                id: "project",
                label: "Timesheet project",
                defaultFrom: "fullName",
              },
            ],
          },
        },
      ],
      tasks: [],
    });
    getPluginsOverview.mockResolvedValue(plannerTimeSyncOverview());
    const { call, localStore, project, sink } = await setup();

    expect(
      await call("edit_project", {
        projectId: project._id,
        properties: [
          {
            pluginId: "workday-agent",
            fieldId: "project",
            value: "ACME-100 Support",
          },
        ],
        timeSyncTarget: { projectId: "client-work", taskId: "design" },
      }),
    ).toMatchObject({ ok: true, activity: { action: "Edited the project" } });
    expect(agentCommands(sink)).toEqual([
      { name: "project.update", trigger: "agent", surface: null },
    ]);
    expect(storedProject(localStore, project._id)).toMatchObject({
      pluginProperties: { "workday-agent": { project: "ACME-100 Support" } },
      timeSyncTargets: {
        planner: { c1: { projectRemoteId: "P1", taskRemoteId: "T1" } },
      },
    });

    // Don't send, by the connection's name.
    expect(
      await call("edit_project", {
        projectId: project._id,
        stopTimeSyncTo: "main planner",
      }),
    ).toMatchObject({ ok: true });
    expect(storedProject(localStore, project._id)?.timeSyncTargets).toBe(
      undefined,
    );

    // A refusal names what Ajour has.
    expect(
      await call("edit_project", {
        projectId: project._id,
        properties: [
          { pluginId: "workday-agent", fieldId: "code", value: "A" },
        ],
      }),
    ).toMatchObject({
      ok: false,
      error:
        "No plugin project property is workday-agent's code. Ajour has: workday-agent's project (Timesheet › Timesheet project).",
    });
    expect(
      await call("edit_project", {
        projectId: project._id,
        timeSyncTarget: { projectId: project._id, taskId: "design" },
      }),
    ).toMatchObject({
      ok: false,
      error:
        "Acme's time can't go to that task: pick an active task of a project a time sync connection manages. Time sync connections: Main planner (Planner, c1).",
    });
    expect(
      await call("edit_project", {
        projectId: project._id,
        stopTimeSyncTo: "Other",
      }),
    ).toMatchObject({
      ok: false,
      error:
        "No time sync connection is named Other. Time sync connections: Main planner (Planner, c1).",
    });
  });

  it("archives a project as Archive does, stopping and saving its running entry, with Undo", async () => {
    const { call, localStore, project, task, sink } = await setup();
    await call("start_timer", {
      projectId: project._id,
      taskId: task("Build")._id,
    });
    sink.events.length = 0;

    expect(
      await call("archive_project", { projectId: project._id }),
    ).toMatchObject({
      ok: true,
      output: {
        projectId: project._id,
        archived: true,
        savedRunningEntry: true,
        undoToken: expect.any(String),
      },
      activity: {
        action: "Archived the project and saved its running entry",
        objectTitle: "Acme",
      },
    });
    expect(agentCommands(sink)).toEqual([
      { name: "project.archive", trigger: "agent", surface: null },
    ]);
    expect(localStore.snapshot().timers).toEqual([]);
    expect(localStore.snapshot().timesheetEntries).toHaveLength(1);

    // The Undo makes it active again, with its entry running.
    const [token] = offerUndo.mock.calls.at(-1)!;
    expect(localStore.undo(token)).toBe("restored");
    expect(storedProject(localStore, project._id)?.status).toBe("active");
    expect(localStore.snapshot().timers).toHaveLength(1);

    await call("archive_project", { projectId: project._id });
    expect(
      await call("archive_project", { projectId: project._id }),
    ).toMatchObject({ ok: false, error: "Acme is already archived." });
  });

  it("restores a project with Undo, and refuses one its source archived", async () => {
    preloadPlannerProjects();
    const { call, localStore, project, sink } = await setup();
    localStore.archiveProject(project._id);
    sink.events.length = 0;

    const result = await call("restore_project", { projectId: project._id });
    expect(result).toMatchObject({
      ok: true,
      output: { projectId: project._id, undoToken: expect.any(String) },
      activity: { action: "Restored the project", objectTitle: "Acme" },
    });
    expect(result.ok && result.output).not.toHaveProperty("archived");
    expect(agentCommands(sink)).toEqual([
      { name: "project.restore", trigger: "agent", surface: null },
    ]);
    const [token] = offerUndo.mock.calls.at(-1)!;
    expect(localStore.undo(token)).toBe("restored");
    expect(storedProject(localStore, project._id)?.status).toBe("archived");

    // The toast's words, as Restore says them.
    expect(
      await call("restore_project", { projectId: "closed-client" }),
    ).toMatchObject({
      ok: false,
      error: "Can't restore. Planner marks this project complete.",
    });
    expect(
      await call("restore_project", { projectId: "client-work" }),
    ).toMatchObject({ ok: false, error: "Client work isn't archived." });
  });

  it("reorders the active projects as a drag does, with Undo", async () => {
    const { call, localStore, sink } = await setup();
    localStore.addProject({
      name: "Gone",
      color: "#123456",
      status: "archived",
    });
    const listed = async () =>
      (
        (await call("list_projects")) as {
          output: { projects: { projectId: string }[] };
        }
      ).output.projects.map((listedProject) => listedProject.projectId);
    const order = await listed();
    const reversed = [...order].reverse();
    sink.events.length = 0;

    expect(
      await call("reorder_projects", { projectIds: reversed }),
    ).toMatchObject({
      ok: true,
      output: { projectIds: reversed },
      activity: { action: "Reordered the projects" },
    });
    expect(agentCommands(sink)).toEqual([
      { name: "project.reorder", trigger: "agent", surface: null },
    ]);
    expect(await listed()).toEqual(reversed);

    const [token] = offerUndo.mock.calls.at(-1)!;
    expect(localStore.undo(token)).toBe("restored");
    expect(await listed()).toEqual(order);

    // Every active project, once: the order of the others would be a guess.
    expect(
      await call("reorder_projects", { projectIds: order.slice(1) }),
    ).toMatchObject({
      ok: false,
      error: `Name every active project once, in the new order. Left out: ${order[0]}.`,
    });
  });

  it("lists archived projects and tasks, marked as such, only when asked", async () => {
    const { call, localStore } = await setup();
    localStore.addProject({
      name: "Old client",
      color: "#123456",
      status: "archived",
      tasks: [{ name: "Audit" }],
    });

    /** The listed projects after the two the store starts with. */
    const listed = async (input: object = {}) =>
      (
        (await call("list_projects", input)) as {
          output: { projects: Record<string, unknown>[] };
        }
      ).output.projects.slice(2);

    expect(await listed()).toMatchObject([
      { name: "Acme", tasks: [{ name: "Build" }] },
    ]);
    const all = await listed({ includeArchived: true });
    expect(all).toMatchObject([
      {
        name: "Acme",
        tasks: [{ name: "Build" }, { name: "Old", archived: true }],
      },
      { name: "Old client", archived: true, tasks: [{ name: "Audit" }] },
    ]);
    expect(all[0]).not.toHaveProperty("archived");
  });
});

describe("agent work item tools", () => {
  it("creates an item and moves it to a done state, which closes it", async () => {
    const { call, localStore } = await setup();
    const done = localStore
      .snapshot()
      .workflowStates.find((state) => state.done)!;

    const created = await call("create_work_item", { title: "Write the spec" });
    const workItemId = (created as { output: { workItemId: string } }).output
      .workItemId;
    const moved = await call("move_work_item", {
      item: workItemId,
      workflowStateId: done._id,
    });

    expect(moved).toMatchObject({ ok: true, output: { status: "archived" } });
    expect(offerUndo.mock.calls.at(-1)![1].title).toMatch(
      /^Claude Code: Closed in /,
    );
  });

  it("asks the agent to choose when a parent's open subitems are in question", async () => {
    const { call, localStore } = await setup();
    localStore.setUserPreferences({ closeParentSubitems: "ask" });
    const parentId = localStore.addWorkItem({ title: "Parent" });
    localStore.addWorkItem({ title: "Child", parentWorkItemId: parentId });

    expect(await call("settle_work_item", { item: parentId })).toMatchObject({
      ok: false,
      error:
        "This item has 1 open subitem. Call again with includeSubitems true or false.",
    });
    expect(
      await call("settle_work_item", {
        item: parentId,
        includeSubitems: true,
      }),
    ).toMatchObject({ ok: true });
    expect(
      localStore
        .snapshot()
        .workItems.every((item) => item.status === "archived"),
    ).toBe(true);
  });

  it("refuses a snooze in the past", async () => {
    const { call, localStore } = await setup();
    const workItemId = localStore.addWorkItem({ title: "Later" });
    expect(
      await call("snooze_work_item", {
        item: workItemId,
        until: "2020-01-01T09:00:00Z",
      }),
    ).toMatchObject({ ok: false, error: "Pick a time in the future." });
  });

  it("settles a synced item in the source state the agent picks, and writes it at once with no Undo", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);

    expect(await call("settle_work_item", { item: workItemId })).toMatchObject({
      ok: false,
      error:
        "This item's source asks which state it settles in. Call again with sourceState, one of: Active, Resolved, In QA, Closed.",
    });
    expect(
      await call("settle_work_item", {
        item: workItemId,
        sourceState: "in qa",
      }),
    ).toMatchObject({
      ok: true,
      output: {
        status: "settled",
        undoToken: null,
        trackerWrite: { outcome: "written" },
      },
    });
    expect(writeBacklogSettle).toHaveBeenCalledExactlyOnceWith(
      "azure_devops",
      "ado-1",
      expect.objectContaining({ sourceId: "101", state: "In QA" }),
    );
    expect(offerUndo).not.toHaveBeenCalled();
  });

  it("refuses No priority on a synced item whose source has one", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore, undefined, "high");

    expect(
      await call("edit_work_item", { item: workItemId, priority: null }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining(
        "Ajour can't clear the priority in its source.",
      ),
    });
    expect(writeBacklogSettle).not.toHaveBeenCalled();
  });

  it("moves a synced item in the source state the agent picks when its workflow state stands for several", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    const review = localStore.addWorkflowState("Review", "#2563eb");
    for (const sourceStatusLabel of ["Resolved", "In QA"]) {
      localStore.setWorkflowStateMapping({
        source: "azure_devops",
        connectionId: "ado-1",
        sourceStatusKey: sourceStatusLabel.toLowerCase(),
        sourceStatusLabel,
        workflowStateId: review,
      });
    }
    localStore.setWorkflowStateWriteRule({
      source: "azure_devops",
      connectionId: "ado-1",
      workflowStateId: review,
      write: { kind: "ask" },
    });

    expect(
      await call("move_work_item", {
        item: workItemId,
        workflowStateId: review,
      }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("Call again with sourceState, one of:"),
    });
    expect(
      await call("move_work_item", {
        item: workItemId,
        workflowStateId: review,
        sourceState: "In QA",
      }),
    ).toMatchObject({
      ok: true,
      output: { workflowState: "Review", undoToken: null },
    });
    expect(writeBacklogSettle).toHaveBeenCalledExactlyOnceWith(
      "azure_devops",
      "ado-1",
      expect.objectContaining({ sourceId: "101", state: "In QA" }),
    );
  });

  it("settles a synced item locally, then unsettles it", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    // Its plugin can't write, so Settle stays in Ajour.
    canWriteToSource.mockReturnValue(false);

    expect(await call("settle_work_item", { item: workItemId })).toMatchObject({
      ok: true,
      output: { status: "settled" },
    });
    expect(
      await call("unsettle_work_item", { item: workItemId }),
    ).toMatchObject({
      ok: true,
      output: { status: "active" },
    });
    expect(offerUndo.mock.calls.at(-1)![1].title).toBe(
      "Claude Code: Unsettled a backlog item",
    );
  });

  it("ends a snooze early", async () => {
    const { call, localStore } = await setup();
    const workItemId = localStore.addWorkItem({ title: "Later" });
    const until = new Date(Date.now() + 86_400_000).toISOString();

    expect(
      await call("snooze_work_item", { item: workItemId, until }),
    ).toMatchObject({ ok: true, output: { snoozedUntil: until } });
    const unsnoozed = await call("unsnooze_work_item", { item: workItemId });
    expect(unsnoozed).toMatchObject({ ok: true });
    expect(unsnoozed.ok && unsnoozed.output).not.toHaveProperty("snoozedUntil");
  });

  it("archives a synced item and refuses Archive on a manual one", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    const manualId = localStore.addWorkItem({ title: "Manual" });

    expect(await call("archive_work_item", { item: workItemId })).toMatchObject(
      {
        ok: true,
        output: { status: "archived" },
      },
    );
    expect(await call("archive_work_item", { item: manualId })).toMatchObject({
      ok: false,
    });
  });

  it("gives the action set's reason when the item is archived", async () => {
    const { call, localStore } = await setup();
    const workItemId = localStore.addWorkItem({ title: "Old" });
    await call("settle_work_item", { item: workItemId });

    expect(
      await call("edit_work_item", { item: workItemId, title: "New" }),
    ).toMatchObject({
      ok: false,
      error: "Restore the item first",
    });
    expect(await call("restore_work_item", { item: workItemId })).toMatchObject(
      {
        ok: true,
        output: { status: "active" },
      },
    );
    expect(offerUndo.mock.calls.at(-1)![1].title).toBe(
      "Claude Code: Restored a backlog item",
    );
  });

  it("drops the old task when an edit changes the project", async () => {
    const { call, localStore, project, task } = await setup();
    localStore.addProject({ name: "Other", color: "#654321" });
    const other = localStore
      .snapshot()
      .projects.find((candidate) => candidate.name === "Other")!;
    const workItemId = localStore.addWorkItem({
      title: "Mapped",
      projectId: project._id,
      taskId: task("Build")._id,
    });

    expect(
      await call("edit_work_item", { item: workItemId, projectId: other._id }),
    ).toMatchObject({ ok: true });
    const item = localStore
      .snapshot()
      .workItems.find((candidate) => candidate._id === workItemId)!;
    expect(item.projectId).toBe(other._id);
    expect(item.taskId).toBeUndefined();
  });

  it("keeps the task when an item edit repeats its current project", async () => {
    const { call, localStore, project, task } = await setup();
    const workItemId = localStore.addWorkItem({
      title: "Mapped",
      projectId: project._id,
      taskId: task("Build")._id,
    });

    expect(
      await call("edit_work_item", {
        item: workItemId,
        projectId: project._id,
        title: "Renamed",
      }),
    ).toMatchObject({ ok: true });
    const item = localStore
      .snapshot()
      .workItems.find((candidate) => candidate._id === workItemId)!;
    expect(item.taskId).toBe(task("Build")._id);
  });

  it("creates a subitem under a subitem, and refuses an item created in a done state", async () => {
    const { call, localStore } = await setup();
    const parentId = localStore.addWorkItem({ title: "Parent" });
    const childId = localStore.addWorkItem({
      title: "Child",
      parentWorkItemId: parentId,
    });
    const done = localStore
      .snapshot()
      .workflowStates.find((state) => state.done)!;

    expect(
      await call("create_work_item", {
        title: "Deep",
        parentWorkItemId: childId,
      }),
    ).toMatchObject({ ok: true });
    expect(
      localStore.snapshot().workItems.find((item) => item.title === "Deep"),
    ).toMatchObject({ parentWorkItemId: childId });
    expect(
      await call("create_work_item", {
        title: "Done",
        workflowStateId: done._id,
      }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("done state"),
    });
  });

  it("edits the original and completed estimates with Undo, as the editor does (#1168)", async () => {
    const { call, localStore } = await setup();
    const workItemId = localStore.addWorkItem({
      title: "Estimated",
      remainingEstimateHours: 5,
    });

    expect(
      await call("edit_work_item", {
        item: workItemId,
        originalEstimateHours: 8,
        completedEstimateHours: 3,
      }),
    ).toMatchObject({
      ok: true,
      output: {
        originalEstimateHours: 8,
        remainingEstimateHours: 5,
        completedEstimateHours: 3,
        undoToken: expect.any(String),
      },
    });
    const find = () =>
      localStore.snapshot().workItems.find((item) => item._id === workItemId)!;
    // Null clears one, as an empty field in the editor does.
    expect(
      await call("edit_work_item", {
        item: workItemId,
        completedEstimateHours: null,
      }),
    ).toMatchObject({ ok: true });
    expect(find()).toMatchObject({
      originalEstimateHours: 8,
      completedEstimateHours: undefined,
    });

    const [token] = offerUndo.mock.calls.at(-1)!;
    expect(localStore.undo(token)).toBe("restored");
    expect(find()).toMatchObject({
      originalEstimateHours: 8,
      completedEstimateHours: 3,
    });
  });
});

describe("deleting, pinning and reordering backlog items (#1168)", () => {
  it("deletes an item with its subitems, as Delete does, and its one Undo brings them all back", async () => {
    const { call, localStore, sink } = await setup();
    const parentId = localStore.addWorkItem({ title: "Parent" });
    const childId = localStore.addWorkItem({
      title: "Child",
      parentWorkItemId: parentId,
    });
    localStore.addWorkItem({ title: "Grandchild", parentWorkItemId: childId });
    localStore.addWorkItem({ title: "Other" });
    sink.events.length = 0;

    expect(await call("delete_work_item", { item: parentId })).toMatchObject({
      ok: true,
      output: {
        workItemId: parentId,
        deleted: 3,
        undoToken: expect.any(String),
      },
      activity: { action: "Deleted a backlog item and 2 subitems" },
    });
    expect(agentCommands(sink)).toEqual([
      { name: "backlog_item.delete", trigger: "agent", surface: null },
    ]);
    const titles = () =>
      localStore
        .snapshot()
        .workItems.map((item) => item.title)
        .sort();
    expect(titles()).toEqual(["Other"]);

    const [token, options] = offerUndo.mock.calls.at(-1)!;
    expect(options.title).toBe(
      "Claude Code: Deleted a backlog item and 2 subitems",
    );
    expect(localStore.undo(token)).toBe("restored");
    expect(titles()).toEqual(["Child", "Grandchild", "Other", "Parent"]);
  });

  it("deletes a synced item in Ajour only, writing nothing to its tracker", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);

    expect(await call("delete_work_item", { item: workItemId })).toMatchObject({
      ok: true,
      output: { deleted: 1, undoToken: expect.any(String) },
      activity: { action: "Deleted a backlog item" },
    });
    expect(writeBacklogSettle).not.toHaveBeenCalled();
    expect(localStore.snapshot().workItems).toEqual([]);
  });

  it("pins and unpins an item, each with an Undo, as the menu does", async () => {
    const { call, localStore, sink } = await setup();
    const workItemId = localStore.addWorkItem({ title: "Keep in view" });
    const find = () =>
      localStore.snapshot().workItems.find((item) => item._id === workItemId)!;
    sink.events.length = 0;

    expect(await call("pin_work_item", { item: workItemId })).toMatchObject({
      ok: true,
      output: { pinned: true, undoToken: expect.any(String) },
      activity: { action: "Pinned a backlog item" },
    });
    expect(agentCommands(sink)).toContainEqual({
      name: "backlog_item.pin",
      trigger: "agent",
      surface: null,
    });
    expect(find().pinnedAt).toEqual(expect.any(Number));
    const [pinToken] = offerUndo.mock.calls.at(-1)!;
    expect(localStore.undo(pinToken)).toBe("restored");
    expect(find().pinnedAt).toBeUndefined();

    await call("pin_work_item", { item: workItemId });
    sink.events.length = 0;
    const unpinned = await call("unpin_work_item", { item: workItemId });
    expect(unpinned).toMatchObject({
      ok: true,
      output: { undoToken: expect.any(String) },
      activity: { action: "Unpinned a backlog item" },
    });
    expect(unpinned.ok && unpinned.output).not.toHaveProperty("pinned");
    expect(agentCommands(sink)).toContainEqual({
      name: "backlog_item.unpin",
      trigger: "agent",
      surface: null,
    });
    const [unpinToken] = offerUndo.mock.calls.at(-1)!;
    expect(localStore.undo(unpinToken)).toBe("restored");
    expect(find().pinnedAt).toEqual(expect.any(Number));
  });

  it("refuses to pin a settled item, and to unpin one that isn't pinned, with the menu's reason", async () => {
    const { call, localStore } = await setup();
    const workItemId = localStore.addWorkItem({ title: "Waiting" });
    localStore.addWorkItem({ title: "Other" });

    expect(await call("unpin_work_item", { item: workItemId })).toMatchObject({
      ok: false,
      error: "The item isn't pinned.",
    });
    localStore.settleWorkItem(workItemId);
    // A settled manual item is archived.
    expect(await call("pin_work_item", { item: workItemId })).toMatchObject({
      ok: false,
      error: "Restore the item first",
    });
  });

  it("reorders items among the slots they hold, as a drag does, with Undo", async () => {
    const { call, localStore, sink } = await setup();
    localStore.setBacklogSortMode("custom");
    const [a, b, c] = ["A", "B", "C"].map((title) =>
      localStore.addWorkItem({ title }),
    );
    localStore.addWorkItem({ title: "D" });
    const order = () =>
      localStore.snapshot().workItems.map((item) => item.title);
    const before = order();
    sink.events.length = 0;

    expect(
      await call("reorder_work_items", { items: [c, a, b] }),
    ).toMatchObject({
      ok: true,
      output: { reordered: 3, undoToken: expect.any(String) },
      activity: { action: "Reordered 3 backlog items" },
    });
    expect(agentCommands(sink)).toEqual([
      { name: "backlog_item.reorder", trigger: "agent", surface: null },
    ]);
    // D keeps its slot; A, B and C take theirs in the new order.
    const after = order();
    expect(after.filter((title) => title !== "D")).toEqual(["C", "A", "B"]);
    expect(after.indexOf("D")).toBe(before.indexOf("D"));

    const [token, options] = offerUndo.mock.calls.at(-1)!;
    expect(options.title).toBe("Claude Code: Reordered 3 backlog items");
    expect(localStore.undo(token)).toBe("restored");
    expect(order()).toEqual(before);
  });

  it("refuses items that no drag could reorder together, reordering nothing", async () => {
    const { call, localStore } = await setup();
    localStore.setBacklogSortMode("custom");
    const parentId = localStore.addWorkItem({ title: "Parent" });
    const childId = localStore.addWorkItem({
      title: "Child",
      parentWorkItemId: parentId,
    });
    const urgent = localStore.addWorkItem({ title: "Urgent", priority: 1 });
    const low = localStore.addWorkItem({ title: "Low", priority: 4 });
    const before = localStore.snapshot().workItems;

    // The custom order moves top-level items: a subitem sits below its parent.
    expect(
      await call("reorder_work_items", { items: [childId, parentId] }),
    ).toMatchObject({
      ok: false,
      error:
        'The custom order moves top-level items only: "Child" is a subitem, which sits below its parent.',
    });
    // Priority order moves an item among the items of its level only.
    localStore.setBacklogSortMode("priority_asc");
    expect(
      await call("reorder_work_items", { items: [low, urgent] }),
    ).toMatchObject({
      ok: false,
      error:
        'Priority order moves an item among the items of its level only: "Low" and "Urgent" have different priorities. Change a priority with edit_work_item.',
    });
    localStore.setBacklogSortMode("created");
    expect(
      await call("reorder_work_items", { items: [urgent, low] }),
    ).toMatchObject({
      ok: false,
      error:
        "The backlog is sorted by a field, so no order can be set by hand. The user picks Custom or Priority in the Backlog page's sort to order items.",
    });
    expect(
      await call("reorder_work_items", { items: [urgent, urgent] }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("twice"),
    });
    expect(localStore.snapshot().workItems).toEqual(before);
  });

  it("refuses an order the items already have", async () => {
    const { call, localStore } = await setup();
    localStore.setBacklogSortMode("custom");
    const [a, b] = ["A", "B"].map((title) => localStore.addWorkItem({ title }));
    const inOrder = localStore
      .snapshot()
      .workItems.filter((item) => item._id === a || item._id === b)
      .map((item) => item._id);

    expect(await call("reorder_work_items", { items: inOrder })).toMatchObject({
      ok: false,
      error: "The items are already in this order.",
    });
  });
});

/** The synced item's plugin, with comments, and its connection's agent access. */
function pluginsOverview(
  agentAccess?: "none" | "read" | "readWrite",
  connector: Record<string, unknown> = {},
) {
  const plugin = {
    id: "azure_devops",
    version: "1.0.0",
    apiVersion: 3,
    displayName: "Azure DevOps",
    iconSvg: "<svg />",
    entrypoint: "plugin.js",
    capabilities: {
      connector: { settle: true, comments: { maxLength: 40 }, ...connector },
    },
    connectionFields: [],
  };
  return {
    pluginsEnabled: true,
    plugins: [plugin],
    connectionGroups: [
      {
        plugin,
        enabled: true,
        connections: [
          {
            id: "ado-1",
            pluginId: "azure_devops",
            label: "Main connection",
            tenantLabel: "Contoso",
            autoSync: false,
            autoSyncIntervalMinutes: 15,
            connectedAt: 1,
            pendingImportCount: 0,
            selectedImportCount: 0,
            configSummary: {},
            editableValues: {},
            ...(agentAccess ? { agentAccess } : {}),
          },
        ],
      },
    ],
    totalPendingImportCount: 0,
    totalSelectedImportCount: 0,
  };
}

const me = { id: "me", displayName: "Alex" };
const ana = { id: "ana", displayName: "Ana Silva" };

describe("an agent's tracker writes (ADR 0034)", () => {
  beforeEach(() => {
    writeBacklogSettle.mockReset();
    writeBacklogSettle.mockResolvedValue({});
    getCachedPluginsOverview.mockReturnValue(pluginsOverview("readWrite"));
    showUndoToast.mockClear();
  });

  /** Maps source state Closed to the done workflow state, and returns it. */
  function mapClosedToDone(
    localStore: Awaited<ReturnType<typeof setup>>["localStore"],
  ) {
    const done = localStore
      .snapshot()
      .workflowStates.find((state) => state.done)!;
    localStore.setWorkflowStateMapping({
      source: "azure_devops",
      connectionId: "ado-1",
      sourceStatusKey: "closed",
      sourceStatusLabel: "Closed",
      workflowStateId: done._id,
    });
    return done;
  }

  it("moves a synced item in its tracker at once, with no Undo, and says where it went", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    const done = mapClosedToDone(localStore);
    // Azure DevOps answers with the item's revision after the write.
    writeBacklogSettle.mockResolvedValue({ state: "Closed", revision: "7" });

    const result = await call("move_work_item", {
      item: workItemId,
      workflowStateId: done._id,
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        undoToken: null,
        trackerWrite: {
          outcome: "written",
          message: "Written to Azure DevOps.",
        },
      },
    });
    expect(writeBacklogSettle).toHaveBeenCalledExactlyOnceWith(
      "azure_devops",
      "ado-1",
      expect.objectContaining({ sourceId: "101", state: "Closed" }),
    );
    expect(offerUndo).not.toHaveBeenCalled();
    expect(showUndoToast).not.toHaveBeenCalled();
    expect(
      localStore.snapshot().workItems.find((item) => item._id === workItemId)
        ?.pendingSourceWrite,
    ).toBeUndefined();
    const { mcpWritesOf } = await import("@/lib/mcp-writes");
    expect(mcpWritesOf(workItemId)).toEqual([
      expect.objectContaining({
        itemId: workItemId,
        pluginId: "azure_devops",
        connectionId: "ado-1",
        sourceId: "101",
        changes: ["state"],
        // Activity matches the change by these, never by time alone.
        values: { state: { from: "Active", to: "Closed" } },
        revision: "7",
        client: "Claude Code",
      }),
    ]);
  });

  it("records no value for a write the tracker answered without a revision, since it may have changed nothing", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    const done = mapClosedToDone(localStore);
    // The user closed the item in the tracker, and Ajour still shows it
    // Active. GitHub answers Closed without writing, and gives no revision.
    writeBacklogSettle.mockResolvedValue({ state: "Closed" });

    const result = await call("move_work_item", {
      item: workItemId,
      workflowStateId: done._id,
    });

    expect(result).toMatchObject({
      ok: true,
      output: { trackerWrite: { outcome: "written" } },
    });
    const { mcpWritesOf } = await import("@/lib/mcp-writes");
    const [recorded] = mcpWritesOf(workItemId);
    expect(recorded).toMatchObject({ changes: ["state"] });
    // Without a value, Activity never gives the agent the user's close.
    expect(recorded?.values).toBeUndefined();
  });

  it("refuses while the user's own change to the item waits in its Undo window, sending nothing", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore, undefined, "high");
    const done = mapClosedToDone(localStore);
    // The user's level change, whose write waits for its Undo toast.
    localStore.updateWorkItemWithUndo(workItemId, { priority: 3 }, undefined, {
      writesToSource: true,
    });

    for (const [tool, input] of [
      ["move_work_item", { item: workItemId, workflowStateId: done._id }],
      ["edit_work_item", { item: workItemId, priority: 2 }],
      ["settle_work_item", { item: workItemId, sourceState: "In QA" }],
    ] as const) {
      expect(await call(tool, input)).toMatchObject({
        ok: false,
        error:
          "The user's last change to this item is still in its Undo window, so Ajour can't write to Azure DevOps yet. Try again in a few seconds.",
      });
    }
    expect(writeBacklogSettle).not.toHaveBeenCalled();
    expect(
      localStore.snapshot().workItems.find((item) => item._id === workItemId),
    ).toMatchObject({ priority: 3, status: "active" });
  });

  /**
   * Imports the synced item "Synced" (source id 101) with a synced subitem
   * "Child" (source id 102), both at level High, and returns their ids.
   */
  function importSyncedItemWithSubitem(
    localStore: Awaited<ReturnType<typeof setup>>["localStore"],
  ) {
    const candidate = (
      id: string,
      sourceId: string,
      title: string,
      parentSourceId?: string,
    ) => ({
      id,
      source: "azure_devops",
      connectionId: "ado-1",
      connectionLabel: "Main connection",
      tenantLabel: "Contoso",
      sourceId,
      externalId: sourceId,
      ...(parentSourceId ? { parentSourceId } : {}),
      sourceUrl: `https://dev.azure.com/contoso/project/_workitems/edit/${sourceId}`,
      title,
      projectName: "Mercury",
      workItemType: "Task",
      state: "Active",
      priority: "high" as const,
      selected: true,
      pushedAt: 1,
    });
    localStore.importSyncedWorkItems([
      candidate("connector-1", "101", "Synced"),
      candidate("connector-2", "102", "Child", "101"),
    ]);
    canWriteToSource.mockReturnValue(true);
    const idOf = (title: string) =>
      localStore.snapshot().workItems.find((item) => item.title === title)!._id;
    return { workItemId: idOf("Synced"), childId: idOf("Child") };
  }

  it.each(["item", "subitem"] as const)(
    "refuses a move when the user changes the %s it moves while its source states load",
    async (changed) => {
      const { call, localStore } = await setup();
      const { workItemId, childId } = importSyncedItemWithSubitem(localStore);
      const changedId = changed === "item" ? workItemId : childId;
      const done = mapClosedToDone(localStore);
      listBacklogSettleStates.mockImplementationOnce(async () => {
        // The user's level change, whose write waits for its Undo toast.
        localStore.updateWorkItemWithUndo(
          changedId,
          { priority: 3 },
          undefined,
          { writesToSource: true },
        );
        return { states: [{ name: "Closed", category: "Done", done: true }] };
      });

      expect(
        await call("move_work_item", {
          item: workItemId,
          workflowStateId: done._id,
          includeSubitems: true,
        }),
      ).toMatchObject({
        ok: false,
        error:
          "The user's last change to this item is still in its Undo window, so Ajour can't write to Azure DevOps yet. Try again in a few seconds.",
      });
      expect(writeBacklogSettle).not.toHaveBeenCalled();
      const after = localStore.snapshot().workItems;
      expect(after.find((item) => item._id === workItemId)?.status).toBe(
        "active",
      );
      // The user's write still waits for its Undo window.
      expect(
        after.find((item) => item._id === changedId)?.pendingSourceWrite,
      ).toMatchObject({ priority: 3, readyAt: expect.any(Number) });
    },
  );

  it("names the items written and the items held when a move writes some and holds others", async () => {
    const { call, localStore } = await setup();
    const { workItemId, childId } = importSyncedItemWithSubitem(localStore);
    const done = mapClosedToDone(localStore);
    // The user's level change to the subitem, held for Sync review.
    localStore.updateWorkItemWithUndo(childId, { priority: 3 }, undefined, {
      writesToSource: true,
    });
    localStore.holdSourceWrite(childId);

    const result = await call("move_work_item", {
      item: workItemId,
      workflowStateId: done._id,
      includeSubitems: true,
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        undoToken: null,
        trackerWrite: {
          outcome: "partial",
          message:
            // Editing is on: the subitem waits behind the user's held change.
            'Written to Azure DevOps: "Synced". Held for Sync review: an earlier change to the item waits there for the user\'s approval, so Azure DevOps is unchanged for "Child".',
          written: [{ workItemId, tracker: "Azure DevOps" }],
          held: [{ workItemId: childId, tracker: "Azure DevOps" }],
        },
      },
    });
    expect(writeBacklogSettle).toHaveBeenCalledExactlyOnceWith(
      "azure_devops",
      "ado-1",
      expect.objectContaining({ sourceId: "101", state: "Closed" }),
    );
  });

  it("keeps the Undo of a move that changes only Ajour", async () => {
    const { call, localStore } = await setup();
    const workItemId = localStore.addWorkItem({ title: "Local" });
    const done = localStore
      .snapshot()
      .workflowStates.find((state) => state.done)!;

    expect(
      await call("move_work_item", {
        item: workItemId,
        workflowStateId: done._id,
      }),
    ).toMatchObject({ ok: true, output: { undoToken: expect.any(String) } });
    expect(writeBacklogSettle).not.toHaveBeenCalled();
    expect(offerUndo).toHaveBeenCalledOnce();
    const { mcpWritesOf } = await import("@/lib/mcp-writes");
    expect(mcpWritesOf(workItemId)).toEqual([]);
  });

  it("holds the move like the user's when editing work items is off, and says the tracker is unchanged", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    const done = mapClosedToDone(localStore);
    const { AppApiError } = await import("@/lib/app-api");
    writeBacklogSettle.mockRejectedValue(
      new AppApiError("Editing work items is off.", 403, "editWorkItems"),
    );

    const result = await call("move_work_item", {
      item: workItemId,
      workflowStateId: done._id,
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        undoToken: null,
        trackerWrite: {
          outcome: "held",
          message:
            'Held for Sync review: editing work items is off on the "Main connection" connection, so Azure DevOps is unchanged.',
        },
      },
    });
    expect(
      localStore.snapshot().workItems.find((item) => item._id === workItemId)
        ?.pendingSourceWrite,
    ).toMatchObject({ state: "Closed", heldAt: expect.any(Number) });
  });

  it("writes a new priority at once, and keeps an Undo for the local fields of the same edit", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore, undefined, "high");

    const result = await call("edit_work_item", {
      item: workItemId,
      priority: 3,
      remainingEstimateHours: 4,
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        priority: 3,
        undoToken: expect.any(String),
        trackerWrite: {
          outcome: "written",
          message: "Written to Azure DevOps.",
        },
      },
    });
    expect(writeBacklogSettle).toHaveBeenCalledExactlyOnceWith(
      "azure_devops",
      "ado-1",
      expect.objectContaining({ sourceId: "101", priority: expect.anything() }),
    );
    // The agent's Undo takes back the estimate only: the level is written.
    const undoToken = (result as { output: { undoToken: string } }).output
      .undoToken;
    expect(await call("undo", { undoToken })).toMatchObject({ ok: true });
    expect(
      localStore.snapshot().workItems.find((item) => item._id === workItemId),
    ).toMatchObject({ priority: 3, remainingEstimateHours: undefined });
  });
});

describe("an agent's change of source state (#1168)", () => {
  beforeEach(() => {
    getCachedPluginsOverview.mockReturnValue(pluginsOverview("readWrite"));
  });

  /**
   * A synced item in source state Active, in workflow state Doing, which
   * stands for Active and, unless `alone`, In QA too.
   */
  async function setupDoing({ alone = false } = {}) {
    const context = await setup();
    const doing = context.localStore.addWorkflowState("Doing", "#2563eb");
    for (const sourceStatusLabel of alone ? ["Active"] : ["Active", "In QA"]) {
      context.localStore.setWorkflowStateMapping({
        source: "azure_devops",
        connectionId: "ado-1",
        sourceStatusKey: sourceStatusLabel.toLowerCase(),
        sourceStatusLabel,
        workflowStateId: doing,
      });
    }
    const workItemId = importSyncedItem(context.localStore);
    const find = () =>
      context.localStore
        .snapshot()
        .workItems.find((item) => item._id === workItemId)!;
    return { ...context, doing, workItemId, find };
  }

  it("changes only the source state, as Change source state… does, and writes it at once with no Undo", async () => {
    const { call, doing, workItemId, find, sink } = await setupDoing();
    sink.events.length = 0;

    expect(
      await call("set_source_state", {
        item: workItemId,
        sourceState: "in qa",
      }),
    ).toMatchObject({
      ok: true,
      output: {
        workflowStateId: doing,
        undoToken: null,
        trackerWrite: {
          outcome: "written",
          message: "Written to Azure DevOps.",
        },
      },
      activity: { action: "Set the source state to In QA" },
    });
    expect(agentCommands(sink)).toContainEqual({
      name: "backlog_item.change_source_state",
      trigger: "agent",
      surface: null,
    });
    expect(writeBacklogSettle).toHaveBeenCalledExactlyOnceWith(
      "azure_devops",
      "ado-1",
      expect.objectContaining({ sourceId: "101", state: "In QA" }),
    );
    expect(find()).toMatchObject({
      workflowStateId: doing,
      sourceStatusLabel: "In QA",
      pendingSourceWrite: undefined,
    });
    expect(offerUndo).not.toHaveBeenCalled();
  });

  it("refuses a state its workflow state doesn't stand for, naming the ones it does", async () => {
    const { call, workItemId, find } = await setupDoing();
    const before = find();

    expect(
      await call("set_source_state", {
        item: workItemId,
        sourceState: "Closed",
      }),
    ).toMatchObject({
      ok: false,
      error:
        "Closed is not another state that Doing stands for in the item's source. Call again with sourceState, one of: In QA. To change the workflow state too, use move_work_item.",
    });
    expect(writeBacklogSettle).not.toHaveBeenCalled();
    expect(find()).toEqual(before);
  });

  it("refuses an item whose workflow state stands for no other source state, and a manual item", async () => {
    const { call, workItemId, localStore } = await setupDoing({ alone: true });
    const manualId = localStore.addWorkItem({ title: "Manual" });

    expect(
      await call("set_source_state", {
        item: workItemId,
        sourceState: "In QA",
      }),
    ).toMatchObject({
      ok: false,
      error:
        "Doing stands for no other state in the item's source. Use move_work_item to move the item to another workflow state.",
    });
    // A manual item has no source to write to.
    canWriteToSource.mockReturnValue(false);
    expect(
      await call("set_source_state", { item: manualId, sourceState: "Done" }),
    ).toMatchObject({
      ok: false,
      error:
        "This item is only in Ajour, or its plugin can't write to its source, so it has no source state to change.",
    });
    expect(writeBacklogSettle).not.toHaveBeenCalled();
  });

  it("refuses with the reason when the item's source states don't load", async () => {
    const { call, workItemId } = await setupDoing();
    listBacklogSettleStates.mockRejectedValue(new Error("Offline."));

    expect(
      await call("set_source_state", {
        item: workItemId,
        sourceState: "In QA",
      }),
    ).toMatchObject({
      ok: false,
      error: "Ajour couldn't load the item's source states: Offline.",
    });
    expect(writeBacklogSettle).not.toHaveBeenCalled();
  });
});

describe("an agent's title edit on a synced item (#1094)", () => {
  beforeEach(() => {
    writeBacklogSettle.mockReset();
    writeBacklogSettle.mockResolvedValue({});
    getCachedPluginsOverview.mockReturnValue(
      pluginsOverview("readWrite", { title: { write: true } }),
    );
    showUndoToast.mockClear();
  });

  const itemOf = (
    localStore: Awaited<ReturnType<typeof setup>>["localStore"],
    workItemId: string,
  ) => localStore.snapshot().workItems.find((item) => item._id === workItemId);

  it("writes a new title to the tracker at once, and keeps an Undo for the local fields of the same edit", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);

    const result = await call("edit_work_item", {
      item: workItemId,
      title: "Renamed in Ajour",
      remainingEstimateHours: 4,
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        title: "Renamed in Ajour",
        undoToken: expect.any(String),
        trackerWrite: {
          outcome: "written",
          message: "Written to Azure DevOps.",
        },
      },
    });
    expect(writeBacklogSettle).toHaveBeenCalledExactlyOnceWith(
      "azure_devops",
      "ado-1",
      { sourceId: "101", title: "Renamed in Ajour" },
    );
    expect(showUndoToast).not.toHaveBeenCalled();
    const { mcpWritesOf } = await import("@/lib/mcp-writes");
    expect(mcpWritesOf(workItemId)).toEqual([
      expect.objectContaining({ changes: ["title"] }),
    ]);
    // The agent's Undo takes back the estimate only: the title is written.
    const undoToken = (result as { output: { undoToken: string } }).output
      .undoToken;
    expect(await call("undo", { undoToken })).toMatchObject({ ok: true });
    expect(itemOf(localStore, workItemId)).toMatchObject({
      title: "Renamed in Ajour",
      remainingEstimateHours: undefined,
    });
  });

  it("refuses a title edit when the item's plugin can't write titles, and changes nothing", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    getCachedPluginsOverview.mockReturnValue(pluginsOverview("readWrite"));

    expect(
      await call("edit_work_item", {
        item: workItemId,
        title: "Renamed in Ajour",
        remainingEstimateHours: 4,
      }),
    ).toMatchObject({
      ok: false,
      error:
        "Azure DevOps doesn't take title changes from Ajour, so this item's title follows Azure DevOps. Change it there.",
    });
    expect(writeBacklogSettle).not.toHaveBeenCalled();
    expect(itemOf(localStore, workItemId)).toMatchObject({
      title: "Synced",
      remainingEstimateHours: undefined,
    });
  });

  it("refuses a title longer than the tracker takes", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    getCachedPluginsOverview.mockReturnValue(
      pluginsOverview("readWrite", { title: { write: true, maxLength: 10 } }),
    );

    expect(
      await call("edit_work_item", { item: workItemId, title: "Eleven char" }),
    ).toMatchObject({
      ok: false,
      error:
        "Azure DevOps takes titles of at most 10 characters. This one has 11.",
    });
    expect(writeBacklogSettle).not.toHaveBeenCalled();
  });

  it("holds the title like the user's write when editing work items is off, and says the tracker is unchanged", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    const { AppApiError } = await import("@/lib/app-api");
    writeBacklogSettle.mockRejectedValue(
      new AppApiError("Editing work items is off.", 403, "editWorkItems"),
    );

    const result = await call("edit_work_item", {
      item: workItemId,
      title: "Renamed in Ajour",
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        title: "Renamed in Ajour",
        undoToken: null,
        trackerWrite: {
          outcome: "held",
          message:
            'Held for Sync review: editing work items is off on the "Main connection" connection, so Azure DevOps is unchanged.',
        },
      },
    });
    expect(itemOf(localStore, workItemId)?.pendingSourceWrite).toMatchObject({
      title: "Renamed in Ajour",
      heldAt: expect.any(Number),
    });
  });

  it("puts the title back when the tracker refuses it, and says why", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    writeBacklogSettle.mockRejectedValue(new Error("The token can't write."));

    const result = await call("edit_work_item", {
      item: workItemId,
      title: "Renamed in Ajour",
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        title: "Synced",
        trackerWrite: {
          outcome: "failed",
          message: expect.stringContaining(
            "Not written to Azure DevOps: The token can't write.",
          ),
        },
      },
    });
    expect(itemOf(localStore, workItemId)?.pendingSourceWrite).toBeUndefined();
  });
});

describe("Agent access on an agent's tracker writes (spec #1067)", () => {
  const writesTitles = { title: { write: true } };

  beforeEach(() => {
    writeBacklogSettle.mockReset();
    writeBacklogSettle.mockResolvedValue({});
    getCachedPluginsOverview.mockReturnValue(
      pluginsOverview("readWrite", writesTitles),
    );
  });

  type Write = "title" | "priority" | "move" | "settle" | "sourceState";
  const writes: Write[] = [
    "title",
    "priority",
    "move",
    "settle",
    "sourceState",
  ];

  /**
   * Makes the agent's `write` on a synced item at level High, with `access`
   * on its connection, and Edit work items on or off there.
   */
  async function attempt(
    write: Write,
    access: "none" | "read" | "readWrite",
    editWorkItems: boolean,
  ) {
    const { call, localStore } = await setup();
    // The item's workflow state stands for Active and In QA, so its source
    // state can change without a move (#1168).
    const doing = localStore.addWorkflowState("Doing", "#2563eb");
    for (const sourceStatusLabel of ["Active", "In QA"]) {
      localStore.setWorkflowStateMapping({
        source: "azure_devops",
        connectionId: "ado-1",
        sourceStatusKey: sourceStatusLabel.toLowerCase(),
        sourceStatusLabel,
        workflowStateId: doing,
      });
    }
    const workItemId = importSyncedItem(localStore, undefined, "high");
    const done = localStore
      .snapshot()
      .workflowStates.find((state) => state.done)!;
    localStore.setWorkflowStateMapping({
      source: "azure_devops",
      connectionId: "ado-1",
      sourceStatusKey: "closed",
      sourceStatusLabel: "Closed",
      workflowStateId: done._id,
    });
    fetchPluginsOverview.mockResolvedValue(
      pluginsOverview(access, writesTitles),
    );
    if (!editWorkItems) {
      const { AppApiError } = await import("@/lib/app-api");
      writeBacklogSettle.mockRejectedValue(
        new AppApiError("Editing work items is off.", 403, "editWorkItems"),
      );
    }
    const find = () =>
      localStore.snapshot().workItems.find((item) => item._id === workItemId)!;
    const before = find();
    const [tool, input] = {
      title: ["edit_work_item", { item: workItemId, title: "Renamed" }],
      priority: ["edit_work_item", { item: workItemId, priority: 3 }],
      move: ["move_work_item", { item: workItemId, workflowStateId: done._id }],
      settle: ["settle_work_item", { item: workItemId, sourceState: "In QA" }],
      sourceState: [
        "set_source_state",
        { item: workItemId, sourceState: "In QA" },
      ],
    }[write] as [string, unknown];
    const result = await call(tool, input);
    return { result, before, after: find() };
  }

  it.each(
    writes.flatMap((write) =>
      (["none", "read"] as const).flatMap((access) =>
        [true, false].map((editWorkItems) => ({
          write,
          access,
          editWorkItems,
        })),
      ),
    ),
  )(
    "refuses a $write write with $access access (Edit work items $editWorkItems), changing nothing",
    async ({ write, access, editWorkItems }) => {
      const { result, before, after } = await attempt(
        write,
        access,
        editWorkItems,
      );

      expect(result).toMatchObject({
        ok: false,
        error:
          'The user hasn\'t allowed agents to write to Azure DevOps on the "Main connection" connection. They can set "Agent access" to "Read and write" on it in Ajour\'s Settings, under Plugins.',
      });
      expect(writeBacklogSettle).not.toHaveBeenCalled();
      expect(after).toEqual(before);
    },
  );

  it.each(writes)(
    "writes a %s write at once with Read and write access",
    async (write) => {
      const { result } = await attempt(write, "readWrite", true);

      expect(result).toMatchObject({
        ok: true,
        output: { trackerWrite: { outcome: "written" } },
      });
      expect(writeBacklogSettle).toHaveBeenCalledOnce();
    },
  );

  it.each(writes)(
    "holds a %s write for Sync review with Read and write access when Edit work items is off",
    async (write) => {
      const { result, after } = await attempt(write, "readWrite", false);

      expect(result).toMatchObject({
        ok: true,
        output: { trackerWrite: { outcome: "held" } },
      });
      expect(after.pendingSourceWrite?.heldAt).toEqual(expect.any(Number));
    },
  );
});

describe("agent comment tools", () => {
  beforeEach(() => {
    getCachedPluginsOverview.mockReturnValue(pluginsOverview("readWrite"));
    fetchPluginsOverview.mockReset();
    listItemComments.mockReset();
    postItemComment.mockReset();
    showUndoToast.mockClear();
    showErrorToast.mockClear();
  });

  it("refuses comments until the user allows agents on the connection", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    fetchPluginsOverview.mockResolvedValue(pluginsOverview());

    expect(
      await call("list_work_item_comments", { item: workItemId }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining(
        'The user hasn\'t allowed agents to read comments on the "Main connection" connection.',
      ),
    });

    fetchPluginsOverview.mockResolvedValue(pluginsOverview("read"));
    listItemComments.mockResolvedValue({ viewer: me, comments: [] });
    expect(
      await call("list_work_item_comments", { item: workItemId }),
    ).toMatchObject({ ok: true, output: { comments: [] } });
    expect(
      await call("post_work_item_comment", { item: workItemId, body: "Done" }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("hasn't allowed agents to post comments"),
    });
    expect(showUndoToast).not.toHaveBeenCalled();
  });

  it("lists comments oldest first, marking the user's own and leaving out deleted ones", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    fetchPluginsOverview.mockResolvedValue(pluginsOverview("read"));
    window.localStorage.setItem(
      "ajour.pending-comment-deletes",
      JSON.stringify([
        {
          itemId: workItemId,
          pluginId: "azure_devops",
          connectionId: "ado-1",
          sourceId: "101",
          commentId: "c3",
          at: 1,
        },
        {
          itemId: "elsewhere",
          pluginId: "azure_devops",
          connectionId: "other-connection",
          sourceId: "101",
          commentId: "c1",
          at: 1,
        },
      ]),
    );
    listItemComments.mockResolvedValue({
      viewer: me,
      total: 9,
      earlierCursor: "page-2",
      comments: [
        {
          id: "c1",
          author: ana,
          body: "Can you look?",
          createdAt: "2026-10-17T09:00:00Z",
        },
        {
          id: "c2",
          author: me,
          body: "On it",
          createdAt: "2026-10-17T10:00:00Z",
          updatedAt: "2026-10-17T10:05:00Z",
          reactions: [{ reaction: "like", count: 2, viewerReacted: true }],
        },
        {
          id: "c3",
          author: me,
          body: "Deleted",
          createdAt: "2026-10-17T11:00:00Z",
        },
      ],
    });

    const result = await call("list_work_item_comments", {
      item: workItemId,
      limit: 5,
      cursor: "page-1",
    });

    // Marked as an agent's, so the API checks Read again.
    expect(listItemComments).toHaveBeenCalledWith(
      "azure_devops",
      "ado-1",
      { sourceId: "101", limit: 5, cursor: "page-1" },
      { agent: true },
    );
    expect(result).toEqual({
      requestId: expect.any(String),
      ok: true,
      output: {
        total: 9,
        earlierCursor: "page-2",
        comments: [
          {
            commentId: "c1",
            author: { id: "ana", name: "Ana Silva" },
            byUser: false,
            body: "Can you look?",
            createdAt: "2026-10-17T09:00:00Z",
          },
          {
            commentId: "c2",
            author: { id: "me", name: "Alex" },
            byUser: true,
            body: "On it",
            createdAt: "2026-10-17T10:00:00Z",
            updatedAt: "2026-10-17T10:05:00Z",
            reactions: [{ reaction: "like", count: 2, byUser: true }],
          },
        ],
      },
    });
  });

  it("posts a comment at once, with no Undo, says where it went and records it", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    fetchPluginsOverview.mockResolvedValue(pluginsOverview("readWrite"));
    postItemComment.mockResolvedValue({
      comment: {
        id: "c9",
        author: me,
        body: "Fixed in 1.2",
        createdAt: "2026-10-18T10:00:00Z",
      },
    });

    expect(
      await call("post_work_item_comment", {
        item: workItemId,
        body: "Fixed in 1.2",
      }),
    ).toMatchObject({
      ok: true,
      output: {
        workItemId,
        undoToken: null,
        trackerWrite: {
          outcome: "written",
          message: "Posted to Azure DevOps.",
        },
      },
      activity: {
        action: "Commented on a backlog item",
        objectId: workItemId,
        objectTitle: "Synced",
      },
    });
    expect(postItemComment).toHaveBeenCalledExactlyOnceWith(
      "azure_devops",
      "ado-1",
      { sourceId: "101", body: "Fixed in 1.2" },
      { agent: true },
    );
    expect(showUndoToast).not.toHaveBeenCalled();
    const { mcpWritesOf } = await import("@/lib/mcp-writes");
    expect(mcpWritesOf(workItemId)).toEqual([
      expect.objectContaining({
        pluginId: "azure_devops",
        connectionId: "ado-1",
        sourceId: "101",
        changes: ["comment"],
        client: "Claude Code",
      }),
    ]);
  });

  it("holds a comment like the user's when editing work items is off, and says the tracker is unchanged", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    fetchPluginsOverview.mockResolvedValue(pluginsOverview("readWrite"));
    const { AppApiError } = await import("@/lib/app-api");
    postItemComment.mockRejectedValue(
      new AppApiError("Editing work items is off.", 403, "editWorkItems"),
    );

    expect(
      await call("post_work_item_comment", {
        item: workItemId,
        body: "Fixed in 1.2",
      }),
    ).toMatchObject({
      ok: true,
      output: {
        trackerWrite: {
          outcome: "held",
          message:
            'Held for Sync review: editing work items is off on the "Main connection" connection, so Azure DevOps is unchanged.',
        },
      },
    });
    const { heldCommentEdits } = await import("@/lib/held-edits");
    expect(heldCommentEdits()).toEqual([
      expect.objectContaining({
        itemId: workItemId,
        body: "Fixed in 1.2",
        agentClient: "Claude Code",
      }),
    ]);
    const { mcpWritesOf } = await import("@/lib/mcp-writes");
    expect(mcpWritesOf(workItemId)).toEqual([]);
  });

  it("says in the tool call's event that the comment offered no Undo", async () => {
    const { localStore, sink } = await setup();
    const workItemId = importSyncedItem(localStore);
    fetchPluginsOverview.mockResolvedValue(pluginsOverview("readWrite"));
    postItemComment.mockResolvedValue({
      comment: { id: "c9", author: me, body: "Canary text", createdAt: "" },
    });
    const { wideEvents } = await import("@/lib/wide-events");
    const { runAgentToolCall } =
      await import("@/features/agents/agent-tool-runner");
    sink.events.length = 0;

    const result = await wideEvents.run(
      "agent_tool.call",
      { kind: "job", trigger: "agent" },
      (unit) =>
        runAgentToolCall(
          {
            requestId: "r1",
            tool: "post_work_item_comment",
            input: { item: workItemId, body: "Canary text" },
            client,
          },
          unit,
        ),
    );

    expect(result).toMatchObject({ ok: true });
    expect(sink.events).toEqual([
      expect.objectContaining({
        name: "agent_tool.call",
        outcome: "ok",
        agent_tool: { undo_offered: false },
      }),
    ]);
    expect(JSON.stringify(sink.events)).not.toContain("Canary");
  });

  it("refuses with the reason when the post fails, keeping nothing", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    fetchPluginsOverview.mockResolvedValue(pluginsOverview("readWrite"));
    postItemComment.mockRejectedValue(new Error("No access."));

    expect(
      await call("post_work_item_comment", {
        item: workItemId,
        body: "Fixed in 1.2",
      }),
    ).toMatchObject({
      ok: false,
      error: "Ajour couldn't post the comment to Azure DevOps: No access.",
    });
    expect(showErrorToast).not.toHaveBeenCalled();
    const { getCommentDraft } = await import("@/lib/comment-drafts");
    expect(getCommentDraft(workItemId)).toBeUndefined();
  });

  it("refuses a comment longer than the source takes", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    fetchPluginsOverview.mockResolvedValue(pluginsOverview("readWrite"));

    expect(
      await call("post_work_item_comment", {
        item: workItemId,
        body: "x".repeat(41),
      }),
    ).toMatchObject({
      ok: false,
      error:
        "The item's source takes comments of at most 40 characters. This one has 41.",
    });
  });

  it("posts an agent's comment exactly as written, indented code and all", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    fetchPluginsOverview.mockResolvedValue(pluginsOverview("readWrite"));
    postItemComment.mockResolvedValue({
      comment: { id: "c9", author: me, body: "", createdAt: "" },
    });

    expect(
      await call("post_work_item_comment", {
        item: workItemId,
        body: "    code\n",
      }),
    ).toMatchObject({ ok: true });
    expect(postItemComment).toHaveBeenCalledExactlyOnceWith(
      "azure_devops",
      "ado-1",
      { sourceId: "101", body: "    code\n" },
      { agent: true },
    );
  });

  it("settles with a comment exactly as written", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    fetchPluginsOverview.mockResolvedValue(pluginsOverview("readWrite"));
    postItemComment.mockResolvedValue({
      comment: { id: "c9", author: me, body: "", createdAt: "" },
    });

    expect(
      await call("settle_work_item", {
        item: workItemId,
        sourceState: "In QA",
        comment: "    code\n",
      }),
    ).toMatchObject({ ok: true });
    expect(postItemComment).toHaveBeenCalledExactlyOnceWith(
      "azure_devops",
      "ado-1",
      { sourceId: "101", body: "    code\n" },
      { agent: true },
    );
  });

  it("refuses a comment with only blanks, posting nothing", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    fetchPluginsOverview.mockResolvedValue(pluginsOverview("readWrite"));

    expect(
      await call("post_work_item_comment", {
        item: workItemId,
        body: " \n\t ",
      }),
    ).toMatchObject({ ok: false });
    expect(postItemComment).not.toHaveBeenCalled();
  });

  it("settles with a comment, posted at once after the settle's write", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    fetchPluginsOverview.mockResolvedValue(pluginsOverview("read"));

    expect(
      await call("settle_work_item", {
        item: workItemId,
        sourceState: "In QA",
        comment: "Waiting on QA",
      }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("hasn't allowed agents to post comments"),
    });
    expect(
      localStore.snapshot().workItems.find((item) => item._id === workItemId)
        ?.status,
    ).toBe("active");

    fetchPluginsOverview.mockResolvedValue(pluginsOverview("readWrite"));
    postItemComment.mockResolvedValue({
      comment: { id: "c9", author: me, body: "Waiting on QA", createdAt: "" },
    });
    expect(
      await call("settle_work_item", {
        item: workItemId,
        sourceState: "In QA",
        comment: "Waiting on QA",
      }),
    ).toMatchObject({
      ok: true,
      output: {
        status: "settled",
        undoToken: null,
        trackerWrite: {
          outcome: "written",
          message: "Written to Azure DevOps, with the comment.",
        },
      },
    });
    expect(postItemComment).toHaveBeenCalledExactlyOnceWith(
      "azure_devops",
      "ado-1",
      { sourceId: "101", body: "Waiting on QA" },
      { agent: true },
    );
    expect(writeBacklogSettle.mock.invocationCallOrder[0]).toBeLessThan(
      postItemComment.mock.invocationCallOrder[0]!,
    );
    const { settleCommentsOf } = await import("@/lib/settle-comments");
    expect(settleCommentsOf(workItemId)).toEqual([]);
    const { mcpWritesOf } = await import("@/lib/mcp-writes");
    expect(mcpWritesOf(workItemId).map((write) => write.changes)).toEqual(
      expect.arrayContaining([["state"], ["comment"]]),
    );
  });

  it.each([
    [
      "the tracker didn't confirm it",
      "Azure DevOps may have posted the comment. Its answer doesn't name the comment. Check the item in Azure DevOps before you post it again.",
      "Written to Azure DevOps, but Ajour couldn't confirm the comment, so it may have been posted: Azure DevOps may have posted the comment. Its answer doesn't name the comment. Check the item in Azure DevOps before you post it again.",
    ],
    [
      "its answer was lost",
      undefined,
      "Written to Azure DevOps, but Ajour couldn't confirm the comment, so it may have been posted: Failed to fetch. Check the item in Azure DevOps before you post it again.",
    ],
  ])(
    "says a settle's comment may have been posted when %s",
    async (_case, uncertain, message) => {
      const { call, localStore } = await setup();
      const workItemId = importSyncedItem(localStore);
      fetchPluginsOverview.mockResolvedValue(pluginsOverview("readWrite"));
      const { AppApiError } = await import("@/lib/app-api");
      postItemComment.mockRejectedValue(
        uncertain
          ? new AppApiError(uncertain, 502)
          : new TypeError("Failed to fetch"),
      );

      const result = await call("settle_work_item", {
        item: workItemId,
        sourceState: "In QA",
        comment: "Waiting on QA",
      });

      expect(result).toMatchObject({
        ok: true,
        output: { trackerWrite: { outcome: "failed", message } },
      });
      expect(JSON.stringify(result)).not.toContain("wasn't posted");
    },
  );

  it("says a settle's comment wasn't posted when Ajour refused it before the tracker saw it", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    fetchPluginsOverview.mockResolvedValue(pluginsOverview("readWrite"));
    const { AppApiError } = await import("@/lib/app-api");
    postItemComment.mockRejectedValue(
      new AppApiError("This plugin does not provide comments.", 404),
    );

    expect(
      await call("settle_work_item", {
        item: workItemId,
        sourceState: "In QA",
        comment: "Waiting on QA",
      }),
    ).toMatchObject({
      ok: true,
      output: {
        trackerWrite: {
          outcome: "failed",
          message:
            "Written to Azure DevOps, but the comment wasn't posted: This plugin does not provide comments.",
        },
      },
    });
  });

  it("holds a settle's comment with its held write, posting nothing", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    fetchPluginsOverview.mockResolvedValue(pluginsOverview("readWrite"));
    const { AppApiError } = await import("@/lib/app-api");
    writeBacklogSettle.mockRejectedValue(
      new AppApiError("Editing work items is off.", 403, "editWorkItems"),
    );

    expect(
      await call("settle_work_item", {
        item: workItemId,
        sourceState: "In QA",
        comment: "Waiting on QA",
      }),
    ).toMatchObject({
      ok: true,
      output: {
        trackerWrite: {
          outcome: "held",
          message:
            'Held for Sync review, with the comment: editing work items is off on the "Main connection" connection, so Azure DevOps is unchanged.',
        },
      },
    });
    expect(postItemComment).not.toHaveBeenCalled();
    const { heldCommentEdits } = await import("@/lib/held-edits");
    expect(heldCommentEdits()).toEqual([
      expect.objectContaining({ itemId: workItemId, body: "Waiting on QA" }),
    ]);
  });

  it("keeps the Undo of a settle that stays in Ajour, and posts its comment at once", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    // Its plugin can't write states, so the settle stays in Ajour.
    canWriteToSource.mockReturnValue(false);
    fetchPluginsOverview.mockResolvedValue(pluginsOverview("readWrite"));
    postItemComment.mockResolvedValue({
      comment: { id: "c9", author: me, body: "Waiting on QA", createdAt: "" },
    });

    expect(
      await call("settle_work_item", {
        item: workItemId,
        comment: "Waiting on QA",
      }),
    ).toMatchObject({
      ok: true,
      output: {
        status: "settled",
        undoToken: expect.any(String),
        trackerWrite: {
          outcome: "written",
          message: "Posted to Azure DevOps.",
        },
      },
    });
    expect(writeBacklogSettle).not.toHaveBeenCalled();
    expect(postItemComment).toHaveBeenCalledOnce();
  });

  it("posts no settle comment when the settle's write fails", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    fetchPluginsOverview.mockResolvedValue(pluginsOverview("readWrite"));
    writeBacklogSettle.mockRejectedValue(new Error("Server down."));

    expect(
      await call("settle_work_item", {
        item: workItemId,
        sourceState: "In QA",
        comment: "Waiting on QA",
      }),
    ).toMatchObject({
      ok: true,
      output: {
        status: "active",
        trackerWrite: {
          outcome: "failed",
          message: expect.stringMatching(
            /^Not written to Azure DevOps: Server down\. .* The comment wasn't posted\.$/,
          ),
        },
      },
    });
    expect(postItemComment).not.toHaveBeenCalled();
  });

  /** Queues a comment as an older Ajour left it behind its Undo toast. */
  async function queueLeftComment(workItemId: string) {
    const { queueAgentComment } = await import("@/lib/agent-comments");
    queueAgentComment({
      id: "left-1",
      itemId: workItemId,
      pluginId: "azure_devops",
      connectionId: "ado-1",
      sourceId: "101",
      body: "Fixed in 1.2",
      clientName: "Claude Code",
      at: 1,
    });
    return await import("@/features/agents/agent-comment-tools");
  }

  it("keeps a comment left from an older Ajour as a draft when the user revoked access", async () => {
    const { localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    fetchPluginsOverview.mockResolvedValue(pluginsOverview("read"));
    const { flushAgentComments } = await queueLeftComment(workItemId);

    await flushAgentComments();

    expect(showErrorToast).toHaveBeenCalledWith({
      title: `Claude Code's comment on "Synced" wasn't posted`,
      description:
        "Agents can no longer post comments on its connection. It's kept as a draft on the item.",
    });
    expect(postItemComment).not.toHaveBeenCalled();
    const { getCommentDraft } = await import("@/lib/comment-drafts");
    expect(getCommentDraft(workItemId)).toBe("Fixed in 1.2");
  });

  it("drops a comment left from an older Ajour whose item was deleted", async () => {
    const { localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    fetchPluginsOverview.mockResolvedValue(pluginsOverview("readWrite"));
    const { flushAgentComments } = await queueLeftComment(workItemId);

    localStore.deleteWorkItem(workItemId);
    await flushAgentComments();

    expect(postItemComment).not.toHaveBeenCalled();
    expect(showErrorToast).not.toHaveBeenCalled();
  });

  it("drops a comment left from an older Ajour whose item is deleted while its access is read", async () => {
    const { localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    const { flushAgentComments } = await queueLeftComment(workItemId);
    let answer!: (overview: unknown) => void;
    fetchPluginsOverview.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );

    const flushed = flushAgentComments();
    localStore.deleteWorkItem(workItemId);
    answer(pluginsOverview("readWrite"));
    await flushed;

    expect(postItemComment).not.toHaveBeenCalled();
  });
});

describe("comment edits, reactions, and comment and snooze (#1169)", () => {
  /** The synced item's plugin editing comments and taking two reactions. */
  const commentsOverview = (agentAccess?: "none" | "read" | "readWrite") =>
    pluginsOverview(agentAccess, {
      comments: { maxLength: 40, edit: true, reactions: ["like", "heart"] },
    });
  const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString();

  beforeEach(() => {
    getCachedPluginsOverview.mockReturnValue(commentsOverview("readWrite"));
    fetchPluginsOverview.mockReset();
    fetchPluginsOverview.mockResolvedValue(commentsOverview("readWrite"));
    listItemComments.mockReset();
    listItemComments.mockResolvedValue({
      viewer: me,
      comments: [
        {
          id: "c1",
          author: ana,
          body: "Can you look?",
          createdAt: "2026-10-17T09:00:00Z",
        },
        {
          id: "c2",
          author: me,
          body: "On it",
          createdAt: "2026-10-17T10:00:00Z",
        },
      ],
    });
    postItemComment.mockReset();
    editItemComment.mockReset();
    setItemCommentReaction.mockReset();
    showUndoToast.mockClear();
  });

  it("edits the user's own comment in its tracker at once, with no Undo", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    editItemComment.mockResolvedValue({
      comment: {
        id: "c2",
        author: me,
        body: "Fixed in 1.3",
        createdAt: "2026-10-17T10:00:00Z",
        updatedAt: "2026-10-18T10:00:00Z",
      },
    });

    expect(
      await call("edit_work_item_comment", {
        item: workItemId,
        commentId: "c2",
        body: "Fixed in 1.3",
      }),
    ).toMatchObject({
      ok: true,
      output: {
        workItemId,
        commentId: "c2",
        undoToken: null,
        trackerWrite: {
          outcome: "written",
          message: "Written to Azure DevOps.",
        },
      },
      activity: {
        action: "Edited a comment on a backlog item",
        objectId: workItemId,
      },
    });
    // The edit the comment's Edit saves, marked as an agent's so the API
    // checks Read and write again.
    expect(editItemComment).toHaveBeenCalledExactlyOnceWith(
      "azure_devops",
      "ado-1",
      { sourceId: "101", commentId: "c2", body: "Fixed in 1.3" },
      { agent: true, itemId: workItemId },
    );
    expect(offerUndo).not.toHaveBeenCalled();
    const { mcpWritesOf } = await import("@/lib/mcp-writes");
    expect(mcpWritesOf(workItemId)).toEqual([
      expect.objectContaining({ changes: ["comment"], client: "Claude Code" }),
    ]);
  });

  it("holds an edit for Sync review when editing work items is off", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    const { AppApiError } = await import("@/lib/app-api");
    editItemComment.mockRejectedValue(
      new AppApiError("Editing work items is off.", 403, "editWorkItems"),
    );

    expect(
      await call("edit_work_item_comment", {
        item: workItemId,
        commentId: "c2",
        body: "Fixed in 1.3",
      }),
    ).toMatchObject({
      ok: true,
      output: {
        undoToken: null,
        trackerWrite: {
          outcome: "held",
          message:
            'Held for Sync review: editing work items is off on the "Main connection" connection, so Azure DevOps is unchanged.',
        },
      },
    });
    const { heldCommentEdits } = await import("@/lib/held-edits");
    expect(heldCommentEdits()).toEqual([
      expect.objectContaining({
        kind: "commentEdit",
        itemId: workItemId,
        commentId: "c2",
        body: "Fixed in 1.3",
      }),
    ]);
  });

  it("refuses to edit a comment the UI offers no Edit on, changing nothing", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    const edit = (commentId: string, body = "Fixed in 1.3") =>
      call("edit_work_item_comment", { item: workItemId, commentId, body });

    expect(await edit("c1")).toMatchObject({
      ok: false,
      error:
        "Ajour edits only the user's own comments, and Ana Silva wrote this one.",
    });
    expect(await edit("c9")).toMatchObject({
      ok: false,
      error:
        "The item has no comment c9 among its newest comments. Read them again with list_work_item_comments.",
    });
    expect(await edit("c2", "x".repeat(41))).toMatchObject({
      ok: false,
      error:
        "The item's source takes comments of at most 40 characters. This one has 41.",
    });
    fetchPluginsOverview.mockResolvedValue(pluginsOverview("readWrite"));
    expect(await edit("c2")).toMatchObject({
      ok: false,
      error: "Azure DevOps doesn't let Ajour edit comments.",
    });
    expect(editItemComment).not.toHaveBeenCalled();
  });

  it("looks for the comment in earlier pages", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    listItemComments
      .mockResolvedValueOnce({
        viewer: me,
        earlierCursor: "page-2",
        comments: [{ id: "c5", author: ana, body: "New", createdAt: "" }],
      })
      .mockResolvedValueOnce({
        viewer: me,
        comments: [{ id: "c2", author: me, body: "Old", createdAt: "" }],
      });
    editItemComment.mockResolvedValue({
      comment: { id: "c2", author: me, body: "Older", createdAt: "" },
    });

    expect(
      await call("edit_work_item_comment", {
        item: workItemId,
        commentId: "c2",
        body: "Older",
      }),
    ).toMatchObject({ ok: true });
    expect(listItemComments).toHaveBeenLastCalledWith(
      "azure_devops",
      "ado-1",
      { sourceId: "101", limit: 50, cursor: "page-2" },
      { agent: true },
    );
  });

  it("sets a reaction and takes it back", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    setItemCommentReaction.mockResolvedValueOnce({
      reactions: [{ reaction: "like", count: 2, viewerReacted: true }],
    });

    expect(
      await call("react_to_work_item_comment", {
        item: workItemId,
        commentId: "c1",
        reaction: "like",
        on: true,
      }),
    ).toMatchObject({
      ok: true,
      output: {
        workItemId,
        commentId: "c1",
        reactions: [{ reaction: "like", count: 2, byUser: true }],
        undoToken: null,
        trackerWrite: {
          outcome: "written",
          message: "Written to Azure DevOps.",
        },
      },
      activity: { action: "Reacted to a comment on a backlog item" },
    });
    expect(setItemCommentReaction).toHaveBeenLastCalledWith(
      "azure_devops",
      "ado-1",
      { sourceId: "101", commentId: "c1", reaction: "like", reacted: true },
      { agent: true, itemId: workItemId },
    );

    setItemCommentReaction.mockResolvedValueOnce({
      reactions: [{ reaction: "like", count: 1, viewerReacted: false }],
    });
    expect(
      await call("react_to_work_item_comment", {
        item: workItemId,
        commentId: "c1",
        reaction: "like",
        on: false,
      }),
    ).toMatchObject({
      ok: true,
      output: { reactions: [{ reaction: "like", count: 1, byUser: false }] },
      activity: {
        action: "Removed a reaction from a comment on a backlog item",
      },
    });
    expect(setItemCommentReaction).toHaveBeenLastCalledWith(
      "azure_devops",
      "ado-1",
      { sourceId: "101", commentId: "c1", reaction: "like", reacted: false },
      { agent: true, itemId: workItemId },
    );
    expect(offerUndo).not.toHaveBeenCalled();
  });

  it("refuses a reaction the tracker doesn't take, or one it refused", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    const react = (reaction: string) =>
      call("react_to_work_item_comment", {
        item: workItemId,
        commentId: "c1",
        reaction,
        on: true,
      });

    expect(await react("rocket")).toMatchObject({
      ok: false,
      error: "Azure DevOps takes these reactions from Ajour: like, heart.",
    });
    expect(setItemCommentReaction).not.toHaveBeenCalled();

    // The UI holds no reaction: it says why it wasn't saved.
    const { AppApiError } = await import("@/lib/app-api");
    setItemCommentReaction.mockRejectedValue(
      new AppApiError(
        'The "Main connection" connection\'s access doesn\'t include "Edit work items". Turn it on in the connection\'s settings.',
        403,
        "editWorkItems",
      ),
    );
    expect(await react("like")).toMatchObject({
      ok: false,
      error:
        "Ajour couldn't set the reaction in Azure DevOps: The \"Main connection\" connection's access doesn't include \"Edit work items\". Turn it on in the connection's settings.",
    });
    const { heldCommentEdits } = await import("@/lib/held-edits");
    expect(heldCommentEdits()).toEqual([]);
  });

  it("comments and snoozes in one call: the snooze keeps its Undo, the comment goes at once", async () => {
    const { call, localStore, sink } = await setup();
    const workItemId = importSyncedItem(localStore);
    postItemComment.mockResolvedValue({
      comment: { id: "c9", author: me, body: "Back Monday", createdAt: "" },
    });
    const until = tomorrow();
    sink.events.length = 0;

    const result = await call("snooze_work_item", {
      item: workItemId,
      until,
      comment: "Back Monday",
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        snoozedUntil: until,
        undoToken: expect.any(String),
        trackerWrite: {
          outcome: "written",
          message: "Posted to Azure DevOps.",
        },
      },
      activity: { action: "Snoozed a backlog item" },
    });
    // The store action Snooze runs, then the comment, as the agent's own.
    expect(agentCommands(sink)).toEqual([
      { name: "backlog_item.snooze", trigger: "agent", surface: null },
    ]);
    expect(postItemComment).toHaveBeenCalledExactlyOnceWith(
      "azure_devops",
      "ado-1",
      { sourceId: "101", body: "Back Monday" },
      { agent: true },
    );
    // The Undo takes back the snooze; the comment stays posted.
    const { undoToken } = (result as { output: { undoToken: string } }).output;
    expect(await call("undo", { undoToken })).toMatchObject({ ok: true });
    expect(
      localStore.snapshot().workItems.find((item) => item._id === workItemId)
        ?.snoozedUntil,
    ).toBeUndefined();
  });

  it.each([["none" as const], ["read" as const]])(
    "refuses an edit, a reaction, and a comment and snooze on a connection with %s",
    async (access) => {
      const { call, localStore } = await setup();
      const workItemId = importSyncedItem(localStore);
      fetchPluginsOverview.mockResolvedValue(commentsOverview(access));

      expect(
        await call("edit_work_item_comment", {
          item: workItemId,
          commentId: "c2",
          body: "Fixed",
        }),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining(
          'The user hasn\'t allowed agents to edit comments on the "Main connection" connection.',
        ),
      });
      expect(
        await call("react_to_work_item_comment", {
          item: workItemId,
          commentId: "c1",
          reaction: "like",
          on: true,
        }),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining(
          'The user hasn\'t allowed agents to react to comments on the "Main connection" connection.',
        ),
      });
      expect(
        await call("snooze_work_item", {
          item: workItemId,
          until: tomorrow(),
          comment: "Back Monday",
        }),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining(
          'The user hasn\'t allowed agents to post comments on the "Main connection" connection.',
        ),
      });
      expect(
        localStore.snapshot().workItems.find((item) => item._id === workItemId)
          ?.snoozedUntil,
      ).toBeUndefined();
      expect(editItemComment).not.toHaveBeenCalled();
      expect(setItemCommentReaction).not.toHaveBeenCalled();
      expect(postItemComment).not.toHaveBeenCalled();
    },
  );
});

/** The synced item's plugin writing descriptions, with the connection's settings. */
function descriptionOverview(
  agentAccess?: "none" | "read" | "readWrite",
  options: { write?: boolean; allowLossy?: boolean } = {},
) {
  const overview = pluginsOverview(agentAccess);
  const group = overview.connectionGroups[0]!;
  (group.plugin.capabilities.connector as Record<string, unknown>).description =
    {
      write: options.write ?? true,
    };
  if (options.allowLossy) {
    (group.connections[0] as Record<string, unknown>).allowLossyConversion =
      true;
  }
  return overview;
}

/** A synced item whose description syncs both ways, last agreed on `text`. */
function importDescribedItem(
  localStore: Awaited<ReturnType<typeof setup>>["localStore"],
  text: string,
  lost?: string[],
) {
  return importSyncedItem(localStore, { text, ...(lost ? { lost } : {}) });
}

describe("an agent's change to a synced description", () => {
  const BASE = "Goal\n\nSteps\n\nDone when";
  beforeEach(() => {
    fetchPluginsOverview.mockReset();
    readBacklogDescription.mockReset();
    writeBacklogDescription.mockReset();
    showErrorToast.mockClear();
  });

  /** The source holds `text`, and writes what it is asked to unless `answer` says otherwise. */
  function source(text: string, lost?: string[]) {
    readBacklogDescription.mockResolvedValue({
      description: { text, ...(lost ? { lost } : {}) },
    });
    writeBacklogDescription.mockImplementation(
      async (
        _plugin: string,
        _connection: string,
        request: { text: string },
      ) => ({
        outcome: "written",
        description: { text: request.text },
      }),
    );
  }

  it("writes it to the source through the user's save, marked as an agent's", async () => {
    const { call, localStore, sink } = await setup();
    const workItemId = importDescribedItem(localStore, BASE);
    fetchPluginsOverview.mockResolvedValue(descriptionOverview("readWrite"));
    source(BASE);

    const mine = "Goal\n\nMy steps\n\nDone when";
    sink.events.length = 0;
    expect(
      await call("edit_work_item", { item: workItemId, description: mine }),
    ).toMatchObject({
      ok: true,
      output: { descriptionSave: { outcome: "written" } },
    });
    expect(readBacklogDescription).toHaveBeenCalledWith(
      "azure_devops",
      "ado-1",
      "101",
      true,
    );
    expect(writeBacklogDescription).toHaveBeenCalledWith(
      "azure_devops",
      "ado-1",
      { sourceId: "101", text: mine, expected: BASE },
      true,
    );
    expect(
      localStore.snapshot().workItems.find((item) => item._id === workItemId)
        ?.descriptionSync,
    ).toMatchObject({ baseline: mine, remote: mine });
    expect(agentCommands(sink)).toEqual([
      { name: "backlog_item.update", trigger: "agent", surface: null },
      {
        name: "backlog_item.save_description",
        trigger: "agent",
        surface: null,
      },
      { name: "backlog_item.update", trigger: "agent", surface: null },
    ]);
  });

  it("gives the other fields and what the timelog sets one Undo, which keeps the text", async () => {
    const { call, localStore } = await setup();
    const workItemId = importDescribedItem(localStore, BASE);
    fetchPluginsOverview.mockResolvedValue(descriptionOverview("readWrite"));
    source(BASE);

    const mine = "---\ntimelog:\n  project: Acme\n  task: Build\n---\nMine";
    const result = await call("edit_work_item", {
      item: workItemId,
      remainingEstimateHours: 3,
      description: mine,
    });
    expect(result).toMatchObject({
      ok: true,
      output: { descriptionSave: { outcome: "written" } },
    });
    const find = () =>
      localStore.snapshot().workItems.find((item) => item._id === workItemId)!;
    expect(find()).toMatchObject({
      remainingEstimateHours: 3,
      description: mine,
    });
    expect(find().projectId).toBeDefined();

    expect(localStore.undo(offerUndo.mock.calls.at(-1)![0])).toBe("restored");
    expect(find()).toMatchObject({
      remainingEstimateHours: undefined,
      description: mine,
    });
    expect(find().projectId).toBeUndefined();
  });

  it("merges with a change in the source to other lines", async () => {
    const { call, localStore } = await setup();
    const workItemId = importDescribedItem(localStore, BASE);
    fetchPluginsOverview.mockResolvedValue(descriptionOverview("readWrite"));
    source("Their goal\n\nSteps\n\nDone when");

    expect(
      await call("edit_work_item", {
        item: workItemId,
        description: "Goal\n\nMy steps\n\nDone when",
      }),
    ).toMatchObject({
      ok: true,
      output: { descriptionSave: { outcome: "merged" } },
    });
    expect(
      localStore.snapshot().workItems.find((item) => item._id === workItemId)
        ?.description,
    ).toBe("Their goal\n\nMy steps\n\nDone when");
  });

  it("reports a conflict to the agent, writing nothing", async () => {
    const { call, localStore, sink } = await setup();
    const workItemId = importDescribedItem(localStore, BASE);
    fetchPluginsOverview.mockResolvedValue(descriptionOverview("readWrite"));
    source("Goal\n\nTheir steps\n\nDone when");
    sink.events.length = 0;

    expect(
      await call("edit_work_item", {
        item: workItemId,
        description: "Goal\n\nMy steps\n\nDone when",
      }),
    ).toMatchObject({
      ok: true,
      output: {
        descriptionSave: {
          outcome: "conflict",
          message: expect.stringContaining(
            "The user resolves the conflict in Sync review.",
          ),
        },
      },
    });
    expect(writeBacklogDescription).not.toHaveBeenCalled();
    // The conflict is recorded after the read's await, still as the agent's.
    expect(agentCommands(sink)).toEqual([
      { name: "backlog_item.update", trigger: "agent", surface: null },
      {
        name: "backlog_item.save_description",
        trigger: "agent",
        surface: null,
      },
      { name: "backlog_item.update", trigger: "agent", surface: null },
    ]);
  });

  it("records a draft a sync put in conflict as the agent's, writing nothing", async () => {
    const { call, localStore, sink } = await setup();
    const workItemId = importDescribedItem(localStore, BASE);
    fetchPluginsOverview.mockResolvedValue(descriptionOverview("readWrite"));
    source(BASE);
    const { markDescriptionDraftConflict } =
      await import("@/lib/description-save");
    markDescriptionDraftConflict(workItemId, BASE);
    sink.events.length = 0;

    expect(
      await call("edit_work_item", {
        item: workItemId,
        description: "Goal\n\nMy steps\n\nDone when",
      }),
    ).toMatchObject({
      ok: true,
      output: { descriptionSave: { outcome: "conflict" } },
    });
    expect(readBacklogDescription).not.toHaveBeenCalled();
    expect(writeBacklogDescription).not.toHaveBeenCalled();
    expect(agentCommands(sink)).toEqual([
      { name: "backlog_item.update", trigger: "agent", surface: null },
      {
        name: "backlog_item.save_description",
        trigger: "agent",
        surface: null,
      },
      { name: "backlog_item.update", trigger: "agent", surface: null },
    ]);
  });

  it("refuses without Read and write on the connection, changing nothing", async () => {
    const { call, localStore } = await setup();
    const workItemId = importDescribedItem(localStore, BASE);
    source(BASE);
    for (const access of [undefined, "read"] as const) {
      fetchPluginsOverview.mockResolvedValue(descriptionOverview(access));
      expect(
        await call("edit_work_item", {
          item: workItemId,
          remainingEstimateHours: 3,
          description: "Mine",
        }),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining(
          'The user hasn\'t allowed agents to change descriptions on the "Main connection" connection.',
        ),
      });
    }
    const item = localStore
      .snapshot()
      .workItems.find((entry) => entry._id === workItemId);
    expect(item).toMatchObject({
      remainingEstimateHours: undefined,
      description: BASE,
    });
    expect(readBacklogDescription).not.toHaveBeenCalled();
  });

  it("refuses a description the plugin cannot write, or one that is cut", async () => {
    const { call, localStore } = await setup();
    const workItemId = importDescribedItem(localStore, BASE);
    fetchPluginsOverview.mockResolvedValue(
      descriptionOverview("readWrite", { write: false }),
    );
    expect(
      await call("edit_work_item", { item: workItemId, description: "Mine" }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("Ajour can't write to"),
    });

    fetchPluginsOverview.mockResolvedValue(descriptionOverview("readWrite"));
    localStore.updateSyncedDescription(workItemId, (item) => ({
      description: item.description,
      descriptionSync: { ...item.descriptionSync!, cut: true },
    }));
    expect(
      await call("edit_work_item", { item: workItemId, description: "Mine" }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("longer than Ajour keeps"),
    });
  });

  it("refuses lossy text unless the connection allows lossy conversion, then writes the loss it allows", async () => {
    const { call, localStore } = await setup();
    const workItemId = importDescribedItem(localStore, BASE, ["underline"]);
    source(BASE, ["underline"]);

    fetchPluginsOverview.mockResolvedValue(descriptionOverview("readWrite"));
    expect(
      await call("edit_work_item", { item: workItemId, description: "Mine" }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("lose its underline"),
    });

    fetchPluginsOverview.mockResolvedValue(
      descriptionOverview("readWrite", { allowLossy: true }),
    );
    expect(
      await call("edit_work_item", { item: workItemId, description: "Mine" }),
    ).toMatchObject({
      ok: true,
      output: { descriptionSave: { outcome: "written" } },
    });
    expect(writeBacklogDescription).toHaveBeenCalledWith(
      "azure_devops",
      "ado-1",
      expect.objectContaining({ text: "Mine", allowedLoss: ["underline"] }),
      true,
    );
  });

  it("refuses when a sync changes the description while the settings are read", async () => {
    const { call, localStore } = await setup();
    const workItemId = importDescribedItem(localStore, BASE);
    const theirs = "Goal\n\nTheir steps\n\nDone when";
    fetchPluginsOverview.mockImplementation(async () => {
      localStore.updateSyncedDescription(workItemId, () => ({
        description: theirs,
        descriptionSync: { baseline: theirs, remote: theirs },
      }));
      return descriptionOverview("readWrite");
    });
    source(theirs);

    expect(
      await call("edit_work_item", {
        item: workItemId,
        remainingEstimateHours: 3,
        description: "Goal\n\nMy steps\n\nDone when",
      }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining(
        "The description changed while Ajour checked the edit.",
      ),
    });
    expect(
      localStore.snapshot().workItems.find((item) => item._id === workItemId),
    ).toMatchObject({ remainingEstimateHours: undefined, description: theirs });
    expect(writeBacklogDescription).not.toHaveBeenCalled();
  });

  it("refuses an item archived while the settings are read", async () => {
    const { call, localStore } = await setup();
    const workItemId = importDescribedItem(localStore, BASE);
    fetchPluginsOverview.mockImplementation(async () => {
      localStore.archiveWorkItem(workItemId);
      return descriptionOverview("readWrite");
    });
    source(BASE);

    expect(
      await call("edit_work_item", { item: workItemId, description: "Mine" }),
    ).toMatchObject({
      ok: false,
    });
    expect(
      localStore.snapshot().workItems.find((item) => item._id === workItemId)
        ?.description,
    ).toBe(BASE);
    expect(readBacklogDescription).not.toHaveBeenCalled();
  });

  it("reports a conflict the description already has, for its own text", async () => {
    const { call, localStore } = await setup();
    const workItemId = importDescribedItem(localStore, BASE);
    localStore.updateSyncedDescription(workItemId, (item) => ({
      description: "Mine",
      descriptionSync: {
        ...item.descriptionSync!,
        remote: "Theirs",
        conflict: { detectedAt: 1, localText: "Mine", remoteText: "Theirs" },
      },
    }));
    fetchPluginsOverview.mockResolvedValue(descriptionOverview("readWrite"));
    source("Theirs");

    expect(
      await call("edit_work_item", { item: workItemId, description: "Mine" }),
    ).toMatchObject({
      ok: true,
      output: {
        descriptionSave: {
          outcome: "conflict",
          message: expect.stringContaining("already conflicts"),
        },
      },
    });
    expect(writeBacklogDescription).not.toHaveBeenCalled();
  });

  it("keeps the text in Ajour and says why when the write fails", async () => {
    const { call, localStore, sink } = await setup();
    const workItemId = importDescribedItem(localStore, BASE);
    fetchPluginsOverview.mockResolvedValue(descriptionOverview("readWrite"));
    source(BASE);
    writeBacklogDescription.mockRejectedValue(new Error("The token expired."));
    sink.events.length = 0;

    expect(
      await call("edit_work_item", { item: workItemId, description: "Mine" }),
    ).toMatchObject({
      ok: true,
      output: {
        descriptionSave: {
          outcome: "failed",
          message: expect.stringContaining("The token expired."),
        },
      },
    });
    expect(
      localStore.snapshot().workItems.find((item) => item._id === workItemId)
        ?.description,
    ).toBe("Mine");
    // The failure is recorded after the write's await, still as the agent's.
    expect(agentCommands(sink)).toEqual([
      { name: "backlog_item.update", trigger: "agent", surface: null },
      {
        name: "backlog_item.save_description",
        trigger: "agent",
        surface: null,
      },
      { name: "backlog_item.update", trigger: "agent", surface: null },
    ]);
  });

  it("leaves a description that is not synced to the usual edit, with Undo", async () => {
    const { call, localStore } = await setup();
    const workItemId = importSyncedItem(localStore);
    fetchPluginsOverview.mockResolvedValue(descriptionOverview("readWrite"));

    expect(
      await call("edit_work_item", {
        item: workItemId,
        description: "Local notes",
      }),
    ).toMatchObject({
      ok: true,
    });
    expect(readBacklogDescription).not.toHaveBeenCalled();
    expect(
      localStore.snapshot().workItems.find((item) => item._id === workItemId)
        ?.description,
    ).toBe("Local notes");
  });
});

describe("agent reads for the terminal", () => {
  const workdayTask = {
    pluginId: "workday-agent",
    capability: {
      section: "Workday",
      fields: [{ id: "task", label: "Workday task", defaultFrom: "name" }],
    },
  };

  it("gives a week's seven targets as Settings › General holds them", async () => {
    const { call, localStore } = await setup();
    localStore.setUserPreferences({
      weeklyCapacityTargets: {
        monday: 8 * 3_600_000,
        tuesday: 7.5 * 3_600_000,
        wednesday: 8 * 3_600_000,
        thursday: 8 * 3_600_000,
        friday: 4 * 3_600_000,
        saturday: 0,
        sunday: 0,
      },
    });

    const result = await call("list_time_entries", {
      from: "2026-10-12",
      to: "2026-10-18",
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        targets: [
          { date: "2026-10-12", hours: 8 },
          { date: "2026-10-13", hours: 7.5 },
          { date: "2026-10-14", hours: 8 },
          { date: "2026-10-15", hours: 8 },
          { date: "2026-10-16", hours: 4 },
          { date: "2026-10-17", hours: 0 },
          { date: "2026-10-18", hours: 0 },
        ],
      },
    });
  });

  it("lists pinned slots, full names and each of the four commit-as kinds", async () => {
    listPropertyPlugins.mockResolvedValue({
      projects: [],
      tasks: [workdayTask],
    });
    const { call, localStore, project, task } = await setup();
    localStore.updateProject(project._id, { displayName: "ACM" });
    localStore.addProjectTask(project._id, { name: "Run" });
    localStore.addProjectTask(project._id, { name: "Discovery" });
    localStore.addProjectTask(project._id, { name: "Learning" });
    const tasks = localStore
      .snapshot()
      .projects.find((candidate) => candidate._id === project._id)!.tasks;
    const id = (name: string) =>
      tasks.find((candidate) => candidate.name === name)!._id;
    localStore.updateProjectTask(project._id, task("Build")._id, {
      pinnedSlot: "1",
    });
    localStore.updateProjectTask(project._id, id("Run"), {
      pinnedSlot: "0",
      pluginProperties: { "workday-agent": { task: "07 Run" } },
    });
    localStore.updateProjectTask(project._id, id("Discovery"), {
      commitAs: "waiting",
    });
    localStore.updateProjectTask(project._id, id("Learning"), {
      commitAs: "local",
    });

    const result = await call("list_projects");

    expect(result.ok).toBe(true);
    const acme = (
      result as { output: { projects: { projectId: string }[] } }
    ).output.projects.find((item) => item.projectId === project._id);
    expect(acme).toEqual({
      projectId: project._id,
      name: "ACM",
      fullName: "Acme",
      displayName: "ACM",
      localOnly: false,
      tasks: [
        {
          taskId: task("Build")._id,
          name: "Build",
          pinnedSlot: 1,
          commitsAs: { kind: "own" },
        },
        {
          taskId: id("Run"),
          name: "Run",
          pinnedSlot: 10,
          commitsAs: { kind: "task", name: "07 Run" },
        },
        {
          taskId: id("Discovery"),
          name: "Discovery",
          commitsAs: { kind: "not-known-yet" },
        },
        {
          taskId: id("Learning"),
          name: "Learning",
          commitsAs: { kind: "local-only" },
        },
      ],
    });
  });

  it("finds one entry for a unique prefix, several for a shared one, and none for an unknown one", async () => {
    let next = 0;
    // Every id Ajour creates here shares the short id prefix 3f2a.
    vi.spyOn(globalThis.crypto, "randomUUID").mockImplementation(
      () =>
        `3f2a${String((next += 1)).padStart(4, "0")}-0000-4000-8000-000000000000` as `${string}-${string}-${string}-${string}-${string}`,
    );
    const { call, localStore, project, task } = await setup();
    for (const localDate of ["2025-01-06", "2026-10-13"]) {
      localStore.saveManualTimeEntry({
        localDate,
        projectId: project._id,
        taskId: task("Build")._id,
        durationMs: 30 * 60_000,
      });
    }
    const [older, newer] = localStore.snapshot().timesheetEntries;
    const shortIdOf = (entryId: string) =>
      entryId.slice("timesheet_".length).replaceAll("-", "");
    vi.mocked(globalThis.crypto.randomUUID).mockRestore();

    const unique = await call("find_entries", {
      idPrefix: shortIdOf(older!._id),
    });
    expect(unique).toMatchObject({
      ok: true,
      output: {
        entries: [
          {
            entryId: older!._id,
            shortId: shortIdOf(older!._id),
            date: "2025-01-06",
            minutes: 30,
            taskName: "Build",
          },
        ],
        running: null,
      },
    });
    expect(unique.ok && unique.output).toMatchObject({
      entries: { length: 1 },
    });

    const shared = await call("find_entries", { idPrefix: "3f2a" });
    expect(
      shared.ok &&
        (shared.output as { entries: { entryId: string }[] }).entries.map(
          (item) => item.entryId,
        ),
    ).toEqual([older!._id, newer!._id]);

    expect(await call("find_entries", { idPrefix: "beef" })).toMatchObject({
      ok: true,
      output: { entries: [], running: null },
    });
  });

  it("gives the saved entry used last, from any day, and not the running one", async () => {
    const { call, localStore, project, task } = await setup();
    expect(await call("get_last_saved_entry", {})).toMatchObject({
      ok: true,
      output: { entry: null },
    });
    localStore.saveManualTimeEntry({
      localDate: "2025-01-06",
      projectId: project._id,
      taskId: task("Build")._id,
      durationMs: 30 * 60_000,
    });
    const [saved] = localStore.snapshot().timesheetEntries;
    await call("start_timer", { projectId: project._id });

    expect(await call("get_last_saved_entry", {})).toMatchObject({
      ok: true,
      output: {
        entry: {
          entryId: saved!._id,
          date: "2025-01-06",
          state: "saved",
          taskName: "Build",
        },
      },
    });
  });

  it("finds the running entry by its short id", async () => {
    const { call, project } = await setup();
    const started = await call("start_timer", { projectId: project._id });
    const { shortId } = (
      started as { output: { running: { shortId: string } } }
    ).output.running;

    expect(
      await call("find_entries", { idPrefix: shortId.slice(0, 7) }),
    ).toMatchObject({
      ok: true,
      output: { entries: [], running: { shortId } },
    });
  });

  describe("when the plugins cannot name tasks", () => {
    /** Acme with Build, and Run, which a Workday value may rename. */
    async function setupWithRun() {
      const context = await setup();
      const { localStore, project } = context;
      localStore.addProjectTask(project._id, { name: "Run" });
      const run = localStore
        .snapshot()
        .projects.find((candidate) => candidate._id === project._id)!
        .tasks.find((candidate) => candidate.name === "Run")!;
      localStore.updateProjectTask(project._id, run._id, {
        pluginProperties: { "workday-agent": { task: "07 Run" } },
      });
      return context;
    }

    async function commitsAsOf(result: unknown, projectId: string) {
      const output = (
        result as {
          output: {
            projects: {
              projectId: string;
              tasks: { name: string; commitsAs: unknown }[];
            }[];
          };
        }
      ).output;
      return output.projects
        .find((item) => item.projectId === projectId)!
        .tasks.map((item) => [item.name, item.commitsAs]);
    }

    it("says a task a plugin may rename commits as unknown when loading them fails", async () => {
      listPropertyPlugins.mockRejectedValue(new Error("Plugin host down"));
      const { call, project } = await setupWithRun();

      const result = await call("list_projects");

      expect(result.ok).toBe(true);
      expect(await commitsAsOf(result, project._id)).toEqual([
        ["Build", { kind: "own" }],
        ["Run", { kind: "unknown" }],
      ]);
    });

    it("answers with the projects past the deadline when discovery never ends", async () => {
      listPropertyPlugins.mockReturnValue(new Promise(() => undefined));
      const { call, project } = await setupWithRun();
      const { PLUGIN_NAMES_DEADLINE_MS } =
        await import("@/features/agents/agent-tool-runner");
      expect(PLUGIN_NAMES_DEADLINE_MS).toBeLessThanOrEqual(3_000);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const pending = call("list_projects");
        await vi.advanceTimersByTimeAsync(PLUGIN_NAMES_DEADLINE_MS);
        const result = await pending;

        expect(result.ok).toBe(true);
        expect(await commitsAsOf(result, project._id)).toEqual([
          ["Build", { kind: "own" }],
          ["Run", { kind: "unknown" }],
        ]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("never names a task from a cached overview when the fresh load is late or fails", async () => {
      // The window still holds an overview that names Run, as it would after
      // the API restarted with a replacement package.
      const { call, project } = await setupWithRun();
      const { cachePluginsOverview } = await import("@/lib/app-api");
      cachePluginsOverview({
        pluginsEnabled: true,
        connectionGroups: [
          {
            enabled: true,
            plugin: {
              id: "workday-agent",
              capabilities: { taskProperties: workdayTask.capability },
            },
          },
        ],
      } as unknown as Parameters<typeof cachePluginsOverview>[0]);
      const { PLUGIN_NAMES_DEADLINE_MS } =
        await import("@/features/agents/agent-tool-runner");
      const unknownRun = [
        ["Build", { kind: "own" }],
        ["Run", { kind: "unknown" }],
      ];

      listPropertyPlugins.mockRejectedValue(new Error("Plugin host down"));
      expect(
        await commitsAsOf(await call("list_projects"), project._id),
      ).toEqual(unknownRun);

      listPropertyPlugins.mockReturnValue(new Promise(() => undefined));
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const pending = call("list_projects");
        await vi.advanceTimersByTimeAsync(PLUGIN_NAMES_DEADLINE_MS);

        expect(await commitsAsOf(await pending, project._id)).toEqual(
          unknownRun,
        );
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("names a task as the plugin the Commit page's Names choice selects", async () => {
    listPropertyPlugins.mockResolvedValue({
      projects: [],
      tasks: [
        workdayTask,
        {
          pluginId: "jira-agent",
          capability: {
            section: "Jira",
            fields: [{ id: "task", label: "Jira task", defaultFrom: "name" }],
          },
        },
      ],
    });
    const { call, localStore, project, task } = await setup();
    localStore.updateProjectTask(project._id, task("Build")._id, {
      pluginProperties: {
        "workday-agent": { task: "07 Run" },
        "jira-agent": { task: "OPS-12 Run" },
      },
    });
    localStore.setUserPreferences({ commitLinesNameSource: "jira-agent" });

    const result = (await call("list_projects")) as {
      output: {
        projects: { projectId: string; tasks: { commitsAs: unknown }[] }[];
      };
    };

    expect(
      result.output.projects.find((item) => item.projectId === project._id)!
        .tasks[0]!.commitsAs,
    ).toEqual({ kind: "task", name: "OPS-12 Run" });
  });

  it("finds a running entry that continues a saved one by its timer's short id too", async () => {
    const { call, localStore, project, task } = await setup();
    const { todayIsoDate } = await import("@/lib/utils");
    localStore.saveManualTimeEntry({
      localDate: todayIsoDate(),
      projectId: project._id,
      taskId: task("Build")._id,
      durationMs: 30 * 60_000,
    });
    const saved = localStore.snapshot().timesheetEntries[0]!;
    // Only today's entry resumes, linked to its timer.
    localStore.continueTimesheetEntry(saved._id);
    const timer = localStore.snapshot().timers[0]!;
    expect(timer.entryId).toBe(saved._id);
    const shortIdOf = (id: string) =>
      id.slice(id.indexOf("_") + 1).replaceAll("-", "");

    expect(
      await call("find_entries", {
        idPrefix: shortIdOf(timer._id).slice(0, 8),
      }),
    ).toMatchObject({
      ok: true,
      output: {
        running: { timerId: timer._id, shortId: shortIdOf(saved._id) },
      },
    });
  });

  it("refuses a prefix under 4 characters", async () => {
    const { call } = await setup();
    expect(await call("find_entries", { idPrefix: "3f2" })).toEqual({
      requestId: "r1",
      ok: false,
      error: "idPrefix: Use 4 to 32 lowercase hex characters, such as 3f2a9c1.",
    });
  });
});

describe("week reads require plugin task names only for mapped entries", () => {
  for (const tool of [
    "get_week_lines",
    "get_week_changes",
    "get_week_status",
  ]) {
    for (const discovery of ["failed", "late"]) {
      for (const scenario of [
        "empty",
        "own",
        "empty properties",
        "same name",
        "other week",
        "mapped",
      ]) {
        it(`${tool} with ${scenario} entries when discovery is ${discovery}`, async () => {
          const { call, localStore, project, task } = await setup();
          if (scenario !== "empty") {
            localStore.saveManualTimeEntry({
              localDate:
                scenario === "other week" ? "2026-10-26" : "2026-11-02",
              projectId: project._id,
              taskId: task("Build")._id,
              durationMs: 60 * 60_000,
            });
          }
          const value =
            scenario === "empty properties"
              ? "  "
              : scenario === "same name"
                ? "Build"
                : "07 Build";
          if (scenario !== "own")
            localStore.updateProjectTask(project._id, task("Build")._id, {
              pluginProperties: { "workday-agent": { task: value } },
            });
          if (tool === "get_week_status")
            localStore.markTimesheetEntriesCommitted(
              localStore.snapshot().timesheetEntries.map((entry) => entry._id),
            );
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          try {
            if (discovery === "failed")
              listPropertyPlugins.mockRejectedValueOnce(new Error("offline"));
            else listPropertyPlugins.mockReturnValueOnce(new Promise(() => {}));
            const pending = call(tool, { weekOf: "2026-11-02" });
            await vi.advanceTimersByTimeAsync(2_000);
            const result = await pending;
            if (scenario === "mapped")
              expect(result).toMatchObject({
                ok: false,
                error:
                  "Ajour couldn't read the plugins' task names. Try again.",
              });
            else {
              expect(result.ok).toBe(true);
              if (scenario !== "empty" && scenario !== "other week")
                expect(JSON.stringify(result)).toContain("Build");
            }
          } finally {
            vi.useRealTimers();
          }
        });
      }
    }
  }
});

it("bounds task totals and exclusions to selected days before grouping", async () => {
  const { call, localStore, project, task } = await setup();
  for (const localDate of ["2026-11-02", "2026-11-03"])
    localStore.saveManualTimeEntry({
      localDate,
      projectId: project._id,
      taskId: task("Build")._id,
      durationMs: 90 * 60_000,
      note: localDate,
    });
  localStore.addProjectTask(project._id, { name: "Admin" });
  localStore.addProjectTask(project._id, { name: "Discovery" });
  const tasks = localStore
    .snapshot()
    .projects.find((p) => p._id === project._id)!.tasks;
  for (const [name, commitAs] of [
    ["Admin", "local"],
    ["Discovery", "waiting"],
  ] as const) {
    const taskId = tasks.find((t) => t.name === name)!._id;
    localStore.updateProjectTask(project._id, taskId, { commitAs });
    for (const localDate of ["2026-11-02", "2026-11-03"])
      localStore.saveManualTimeEntry({
        localDate,
        projectId: project._id,
        taskId,
        durationMs: 60 * 60_000,
      });
  }
  expect(
    await call("get_week_lines", {
      weekOf: "2026-11-02",
      from: "2026-11-03",
      to: "2026-11-03",
      groupBy: "task",
    }),
  ).toMatchObject({
    ok: true,
    output: {
      weekOf: "2026-11-02",
      sections: [{ lines: [{ hours: 1.5, comments: "2026-11-03" }] }],
      notSent: { hours: 1, items: [{ taskName: "Admin", hours: 1 }] },
      waiting: { hours: 1, tasks: [{ taskName: "Discovery", hours: 1 }] },
      nonWorkingDays: { hours: 0, days: [] },
      running: null,
    },
  });
});

describe("edit_entries", () => {
  /** Three saved entries on Acme · Build, on Monday to Wednesday. */
  async function threeEntries() {
    const context = await setup();
    for (const [localDate, note] of [
      ["2026-10-12", "standup"],
      ["2026-10-13", "Stand-up"],
      ["2026-10-14", "daily standup"],
    ] as const) {
      context.localStore.saveManualTimeEntry({
        localDate,
        projectId: context.project._id,
        taskId: context.task("Build")._id,
        note,
        durationMs: 25 * 60_000,
      });
    }
    context.localStore.addProject({
      name: "Office",
      color: "#654321",
      tasks: [{ name: "Meetings" }],
    });
    const internal = context.localStore
      .snapshot()
      .projects.find((candidate) => candidate.name === "Office")!;
    const ids = context.localStore
      .snapshot()
      .timesheetEntries.map((entry) => entry._id);
    return { ...context, internal, ids };
  }

  it("changes every entry in one action with one Undo", async () => {
    const { call, localStore, internal, ids } = await threeEntries();
    offerUndo.mockClear();

    const result = await call("edit_entries", {
      changes: ids.map((entryId) => ({
        entryId,
        note: "Daily standup",
        projectId: internal._id,
        taskId: internal.tasks[0]!._id,
      })),
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        entries: ids.map((entryId) => ({
          entryId,
          note: "Daily standup",
          projectName: "Office",
          taskName: "Meetings",
        })),
      },
      activity: { action: "Edited 3 entries", objectTitle: "3 entries" },
    });
    expect(offerUndo).toHaveBeenCalledTimes(1);
    expect(offerUndo.mock.calls[0]![1].title).toBe(
      "Claude Code: Edited 3 entries",
    );
    const token = offerUndo.mock.calls[0]![0] as string;
    expect(localStore.undo(token)).toBe("restored");
    expect(
      localStore.snapshot().timesheetEntries.map((entry) => entry.note),
    ).toEqual(["standup", "Stand-up", "daily standup"]);
  });

  it("drops the old task when a change moves an entry to another project", async () => {
    const { call, localStore, internal, ids } = await threeEntries();
    expect(
      await call("edit_entries", {
        changes: [{ entryId: ids[0], projectId: internal._id }],
      }),
    ).toMatchObject({ ok: true });
    const moved = localStore
      .snapshot()
      .timesheetEntries.find((entry) => entry._id === ids[0])!;
    expect(moved).toMatchObject({ projectId: internal._id });
    expect(moved.taskId).toBeUndefined();
  });

  it("refuses the whole call, naming the entry, when one change can't apply", async () => {
    const { call, localStore, project, internal, ids } = await threeEntries();
    const before = localStore.snapshot().timesheetEntries;
    for (const [change, reason] of [
      [{ entryId: "missing", note: "x" }, "No entry has the id missing"],
      [{ entryId: ids[1]!, projectId: "nope" }, "No project has the id nope"],
      [
        {
          entryId: ids[1]!,
          taskId: project.tasks[0]!._id,
          projectId: internal._id,
        },
        "has no task with the id",
      ],
    ] as const) {
      const result = await call("edit_entries", {
        changes: [{ entryId: ids[0], note: "First" }, change],
      });
      expect(result).toMatchObject({
        ok: false,
        error: expect.stringContaining(reason),
      });
      expect((result as { error: string }).error).toContain(
        `entry ${change.entryId} can't change`,
      );
    }
    expect(localStore.snapshot().timesheetEntries).toEqual(before);
  });

  it("refuses the running entry and an entry listed twice", async () => {
    const { call, localStore, ids } = await threeEntries();
    expect(
      await call("edit_entries", {
        changes: [
          { entryId: ids[0], note: "a" },
          { entryId: ids[0], note: "b" },
        ],
      }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("once") });
    const { todayIsoDate } = await import("@/lib/utils");
    localStore.saveManualTimeEntry({
      localDate: todayIsoDate(),
      durationMs: 60_000,
    });
    const today = localStore
      .snapshot()
      .timesheetEntries.find((entry) => !ids.includes(entry._id))!;
    localStore.continueTimesheetEntry(today._id);
    expect(
      await call("edit_entries", {
        changes: [{ entryId: today._id, note: "x" }],
      }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("Use edit_running_entry"),
    });
  });
});

describe("moving, copying and ordering several entries (#1166)", () => {
  // Thursday, October 15, 2026: today is in the week of the 12th.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 15, 9));
  });
  afterEach(() => vi.useRealTimers());

  /**
   * Two entries on Monday the 12th, "standup" and "review", and two on
   * Friday the 16th, "planning" and "demo", saved a minute apart, so each
   * day reads in the order they were added.
   */
  async function twoDays() {
    const context = await setup();
    const add = (localDate: string, note: string) => {
      vi.setSystemTime(Date.now() + 60_000);
      context.localStore.saveManualTimeEntry({
        localDate,
        projectId: context.project._id,
        taskId: context.task("Build")._id,
        note,
        durationMs: 30 * 60_000,
      });
      return context.localStore.snapshot().timesheetEntries.at(-1)!._id;
    };
    const standup = add("2026-10-12", "standup");
    const review = add("2026-10-12", "review");
    const planning = add("2026-10-16", "planning");
    const demo = add("2026-10-16", "demo");
    vi.setSystemTime(Date.now() + 60_000);
    /** The notes of a day's entries, in the order list_time_entries gives. */
    const dayNotes = async (date: string) =>
      (
        (await context.call("list_time_entries", { from: date, to: date })) as {
          output: { entries: { note: string }[] };
        }
      ).output.entries.map((entry) => entry.note);
    context.sink.events.length = 0;
    offerUndo.mockClear();
    return { ...context, standup, review, planning, demo, dayNotes };
  }

  it("moves several entries to a day in one write, and one Undo takes them all back", async () => {
    const { call, localStore, standup, review, dayNotes, sink } =
      await twoDays();

    expect(
      await call("relocate_entries", {
        entryIds: [review, standup],
        date: "2026-10-16",
        mode: "move",
      }),
    ).toMatchObject({
      ok: true,
      output: {
        entries: [
          { entryId: review, date: "2026-10-16", note: "review" },
          { entryId: standup, date: "2026-10-16", note: "standup" },
        ],
        undoToken: expect.any(String),
      },
      activity: { action: "Moved 2 entries to Oct 16" },
    });
    // The store action of Move 2 entries to…, cut and paste.
    expect(agentCommands(sink)).toEqual([
      { name: "time_entry.move", trigger: "agent", surface: null },
    ]);
    // They land at the end of the day, in the order asked.
    expect(await dayNotes("2026-10-16")).toEqual([
      "planning",
      "demo",
      "review",
      "standup",
    ]);
    expect(await dayNotes("2026-10-12")).toEqual([]);

    expect(offerUndo).toHaveBeenCalledTimes(1);
    const [token, options] = offerUndo.mock.calls[0]!;
    expect(options.title).toBe("Claude Code: Moved 2 entries to Oct 16");
    expect(localStore.undo(token)).toBe("restored");
    expect(await dayNotes("2026-10-12")).toEqual(["standup", "review"]);
    expect(await dayNotes("2026-10-16")).toEqual(["planning", "demo"]);
  });

  it("copies entries in front of beforeEntryId, with one Undo", async () => {
    const { call, localStore, standup, review, demo, dayNotes, sink } =
      await twoDays();

    const result = await call("relocate_entries", {
      entryIds: [standup, review],
      date: "2026-10-16",
      mode: "duplicate",
      beforeEntryId: demo,
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        entries: [
          { date: "2026-10-16", note: "standup" },
          { date: "2026-10-16", note: "review" },
        ],
      },
      activity: { action: "Duplicated 2 entries to Oct 16" },
    });
    // The copies are new entries; the originals stay on Monday.
    const copies = (
      result as { output: { entries: { entryId: string }[] } }
    ).output.entries.map((entry) => entry.entryId);
    expect(copies).not.toContain(standup);
    expect(copies).not.toContain(review);
    expect(await dayNotes("2026-10-12")).toEqual(["standup", "review"]);
    expect(await dayNotes("2026-10-16")).toEqual([
      "planning",
      "standup",
      "review",
      "demo",
    ]);
    // The store action of Duplicate 2 entries to… and a paste of a copy.
    expect(agentCommands(sink)).toEqual([
      { name: "time_entry.duplicate", trigger: "agent", surface: null },
    ]);

    expect(offerUndo).toHaveBeenCalledTimes(1);
    expect(localStore.undo(offerUndo.mock.calls[0]![0])).toBe("restored");
    expect(await dayNotes("2026-10-16")).toEqual(["planning", "demo"]);
  });

  it("moves an entry in front of beforeEntryId, as a drag does", async () => {
    const { call, review, planning, dayNotes } = await twoDays();

    expect(
      await call("relocate_entries", {
        entryIds: [review],
        date: "2026-10-16",
        mode: "move",
        beforeEntryId: planning,
      }),
    ).toMatchObject({
      ok: true,
      output: { entries: [{ entryId: review, date: "2026-10-16" }] },
      activity: { action: "Moved 1 entry to Oct 16" },
    });
    expect(await dayNotes("2026-10-16")).toEqual([
      "review",
      "planning",
      "demo",
    ]);
  });

  it("refuses the whole call, changing nothing, when one entry can't go", async () => {
    const { call, localStore, standup, review, planning } = await twoDays();
    // Continue on today's entry makes it the running entry.
    localStore.saveManualTimeEntry({
      localDate: "2026-10-15",
      durationMs: 60_000,
      note: "today",
    });
    const today = localStore.snapshot().timesheetEntries.at(-1)!._id;
    localStore.continueTimesheetEntry(today);
    const timerId = localStore.snapshot().timers[0]!._id;
    const before = localStore.snapshot().timesheetEntries;

    for (const [input, error] of [
      [{ entryIds: [standup, today] }, "Stop the running entry first"],
      [{ entryIds: [timerId] }, "Stop the running entry first"],
      [
        { entryIds: [standup, "nope"] },
        "No entry has the id nope. Call list_time_entries.",
      ],
      [
        { entryIds: [standup, standup] },
        "Ajour changed nothing: list each entry once.",
      ],
      [
        { entryIds: [standup], beforeEntryId: review },
        `The entry ${review} is on 2026-10-12, not on 2026-10-16. Pass an entry of 2026-10-16 as beforeEntryId.`,
      ],
      [
        { entryIds: [standup, planning], beforeEntryId: planning },
        "beforeEntryId can't be one of the entries you move.",
      ],
    ] as const) {
      expect(
        await call("relocate_entries", {
          date: "2026-10-16",
          mode: "move",
          ...input,
        }),
        JSON.stringify(input),
      ).toMatchObject({ ok: false, error });
    }
    expect(localStore.snapshot().timesheetEntries).toEqual(before);
  });

  it("refuses to change a submitted week, and copies out of one, as Duplicate to… does", async () => {
    const { call, localStore, standup, review, planning, demo, dayNotes } =
      await twoDays();
    localStore.submitWeek("2026-10-19");
    const before = localStore.snapshot().timesheetEntries;

    // A paste into a submitted week is disabled in the menus.
    expect(
      await call("relocate_entries", {
        entryIds: [standup],
        date: "2026-10-20",
        mode: "duplicate",
      }),
    ).toMatchObject({
      ok: false,
      error: "The week of Oct 19 is submitted. Reopen it to change it.",
    });
    expect(localStore.snapshot().timesheetEntries).toEqual(before);

    localStore.markTimesheetEntriesCommitted([standup, review, planning, demo]);
    localStore.submitWeek("2026-10-12");
    const locked = localStore.snapshot().timesheetEntries;
    expect(
      await call("relocate_entries", {
        entryIds: [standup],
        date: "2026-10-27",
        mode: "move",
      }),
    ).toMatchObject({
      ok: false,
      error: "The week of Oct 12 is submitted. Reopen it to change it.",
    });
    expect(localStore.snapshot().timesheetEntries).toEqual(locked);

    expect(
      await call("relocate_entries", {
        entryIds: [standup, review],
        date: "2026-10-27",
        mode: "duplicate",
      }),
    ).toMatchObject({ ok: true });
    expect(await dayNotes("2026-10-27")).toEqual(["standup", "review"]);
  });

  it("sets a day's order, as a drag does, with Undo", async () => {
    const { call, localStore, planning, demo, dayNotes, sink } =
      await twoDays();

    expect(
      await call("reorder_entries", {
        date: "2026-10-16",
        entryIds: [demo, planning],
      }),
    ).toMatchObject({
      ok: true,
      output: {
        date: "2026-10-16",
        entryIds: [demo, planning],
        undoToken: expect.any(String),
      },
      activity: { action: "Reordered the entries of Oct 16" },
    });
    expect(agentCommands(sink)).toEqual([
      { name: "time_entry.reorder", trigger: "agent", surface: null },
    ]);
    expect(await dayNotes("2026-10-16")).toEqual(["demo", "planning"]);

    // The window has no Undo for a reorder; an agent's gets one (ADR 0042).
    const [token, options] = offerUndo.mock.calls.at(-1)!;
    expect(options.title).toBe("Claude Code: Reordered the entries of Oct 16");
    expect(localStore.undo(token)).toBe("restored");
    expect(await dayNotes("2026-10-16")).toEqual(["planning", "demo"]);
  });

  it("refuses an order that leaves out, repeats or borrows an entry, or a submitted day", async () => {
    const { call, localStore, standup, review, planning, demo } =
      await twoDays();
    const before = localStore.snapshot().timesheetEntries;
    const reorder = (entryIds: string[]) =>
      call("reorder_entries", { date: "2026-10-16", entryIds });

    expect(await reorder([demo])).toMatchObject({
      ok: false,
      error: `Ajour changed nothing: list every entry of 2026-10-16 once, in the new order. Missing: ${planning}.`,
    });
    expect(await reorder([demo, planning, demo])).toMatchObject({
      ok: false,
      error: "Ajour changed nothing: list each entry once.",
    });
    expect(await reorder([demo, planning, standup])).toMatchObject({
      ok: false,
      error: `The entry ${standup} is on 2026-10-12, not on 2026-10-16.`,
    });
    expect(await reorder([demo, "nope"])).toMatchObject({
      ok: false,
      error: "No entry has the id nope. Call list_time_entries.",
    });
    expect(localStore.snapshot().timesheetEntries).toEqual(before);

    localStore.markTimesheetEntriesCommitted([standup, review, planning, demo]);
    localStore.submitWeek("2026-10-12");
    expect(await reorder([demo, planning])).toMatchObject({
      ok: false,
      error: "The week of Oct 12 is submitted. Reopen it to change it.",
    });
  });

  it("changes an entry's date and note in one write, as the side panel saves them", async () => {
    const { call, localStore, standup, dayNotes, sink } = await twoDays();

    expect(
      await call("edit_entry", {
        entryId: standup,
        date: "2026-10-16",
        note: "standup, moved",
      }),
    ).toMatchObject({
      ok: true,
      output: {
        entryId: standup,
        date: "2026-10-16",
        note: "standup, moved",
        undoToken: expect.any(String),
      },
    });
    // The side panel's save of a new day.
    expect(agentCommands(sink)).toEqual([
      { name: "time_entry.move", trigger: "agent", surface: null },
    ]);
    expect(offerUndo).toHaveBeenCalledTimes(1);
    expect(localStore.undo(offerUndo.mock.calls[0]![0])).toBe("restored");
    expect(await dayNotes("2026-10-12")).toEqual(["standup", "review"]);
  });

  it("changes several entries' dates in one edit_entries write, with one Undo", async () => {
    const { call, localStore, standup, review, dayNotes } = await twoDays();

    expect(
      await call("edit_entries", {
        changes: [
          { entryId: standup, date: "2026-10-16" },
          { entryId: review, note: "code review" },
        ],
      }),
    ).toMatchObject({
      ok: true,
      output: {
        entries: [
          { entryId: standup, date: "2026-10-16", note: "standup" },
          { entryId: review, date: "2026-10-12", note: "code review" },
        ],
      },
    });
    expect(await dayNotes("2026-10-16")).toEqual([
      "planning",
      "demo",
      "standup",
    ]);
    expect(offerUndo).toHaveBeenCalledTimes(1);
    expect(localStore.undo(offerUndo.mock.calls[0]![0])).toBe("restored");
    expect(await dayNotes("2026-10-12")).toEqual(["standup", "review"]);
  });

  it("refuses an edit that changes a submitted week, changing nothing", async () => {
    const { call, localStore, standup, review, planning, demo } =
      await twoDays();
    localStore.submitWeek("2026-10-19");
    const before = localStore.snapshot().timesheetEntries;
    const reason = "The week of Oct 19 is submitted. Reopen it to change it.";

    expect(
      await call("edit_entry", { entryId: standup, date: "2026-10-20" }),
    ).toMatchObject({ ok: false, error: reason });
    const result = await call("edit_entries", {
      changes: [
        { entryId: review, note: "first" },
        { entryId: standup, date: "2026-10-20" },
      ],
    });
    expect(result).toMatchObject({
      ok: false,
      error: `Ajour changed nothing: entry ${standup} can't change. ${reason}`,
    });
    expect(localStore.snapshot().timesheetEntries).toEqual(before);

    // An entry already in a submitted week refuses the whole call too.
    localStore.reopenWeek("2026-10-19");
    localStore.markTimesheetEntriesCommitted([standup, review, planning, demo]);
    localStore.submitWeek("2026-10-12");
    localStore.saveManualTimeEntry({
      localDate: "2026-10-20",
      note: "open",
      durationMs: 60_000,
    });
    const open = localStore.snapshot().timesheetEntries.at(-1)!._id;
    const lockedBefore = localStore.snapshot().timesheetEntries;
    expect(
      await call("edit_entries", {
        changes: [
          { entryId: open, note: "changed" },
          { entryId: review, note: "changed" },
        ],
      }),
    ).toMatchObject({
      ok: false,
      error: `Ajour changed nothing: entry ${review} can't change. The week of Oct 12 is submitted. Reopen it to change it.`,
    });
    expect(localStore.snapshot().timesheetEntries).toEqual(lockedBefore);
  });
});

describe("a timesheet chat's writes", () => {
  const turn = { turnId: "turn-1", conversationId: "conv-1" };

  it("sends the chat a receipt of the entries a write changed, with its Undo", async () => {
    const { localStore, project, task } = await setup();
    const { runAgentToolCall } =
      await import("@/features/agents/agent-tool-runner");
    const { watchAgentTurn } = await import("@/lib/agent-turns");
    for (const note of ["standup", "Planning"]) {
      localStore.saveManualTimeEntry({
        localDate: "2026-10-13",
        projectId: project._id,
        taskId: task("Build")._id,
        note,
        durationMs: 25 * 60_000,
      });
    }
    const first = localStore
      .snapshot()
      .timesheetEntries.find((entry) => entry.note === "standup")!;
    const events: unknown[] = [];
    watchAgentTurn("turn-1", (event) => events.push(event));

    const result = await runAgentToolCall({
      requestId: "req-7",
      tool: "edit_entries",
      input: { changes: [{ entryId: first._id, note: "Daily standup" }] },
      client,
      turn,
    });

    expect(result).toMatchObject({ ok: true });
    expect(events).toEqual([
      {
        type: "action",
        ...turn,
        action: {
          id: "req-7",
          kind: "timesheet",
          text: "Edited 1 entry",
          entryCount: 1,
          entries: [
            {
              entryId: first._id,
              before: {
                date: "2026-10-13",
                note: "standup",
                label: "Acme / Build",
                minutes: 25,
              },
              after: {
                date: "2026-10-13",
                note: "Daily standup",
                label: "Acme / Build",
                minutes: 25,
              },
            },
          ],
          undoToken: (result as { output: { undoToken: string } }).output
            .undoToken,
        },
      },
    ]);
  });

  it("gives another write its line alone, and tells no chat of a call without a turn", async () => {
    const { call, localStore } = await setup();
    const { runAgentToolCall } =
      await import("@/features/agents/agent-tool-runner");
    const { watchAgentTurn } = await import("@/lib/agent-turns");
    const events: { action?: unknown }[] = [];
    watchAgentTurn("turn-1", (event) => events.push(event as never));

    await call("start_timer", {});
    expect(events).toEqual([]);
    await runAgentToolCall({
      requestId: "req-8",
      tool: "discard_timer",
      input: {},
      client,
      turn,
    });
    expect(localStore.snapshot().timers).toEqual([]);
    expect(events).toHaveLength(1);
    expect(events[0]!.action).toMatchObject({
      id: "req-8",
      kind: "timesheet",
      text: "Discarded the running entry",
    });
  });
});

describe("running a scheduled task now (#1163)", () => {
  const turn = { turnId: "turn-1", conversationId: "conv-1" };
  /** A task that is off: Run now runs it all the same. */
  const DAILY: ScheduledTask = {
    id: "daily",
    name: "Daily commits",
    prompt: "Turn today's commits into entries.",
    time: "18:00",
    days: [1, 2, 3, 4, 5],
    timeZone: "America/Montreal",
    enabled: false,
    browser: false,
    createdBy: "settings",
    createdAt: 1,
    activeFrom: 1,
  };

  /**
   * The desktop app's local API, which keeps the task, claims and ends its
   * runs as the real one does, and refuses a run's start as busy until
   * `free()`, as while a chat's reply goes.
   */
  async function desktopApi() {
    Object.assign(window, { ajourDesktop: {} });
    const { AppApiError } = await import("@/lib/app-api");
    let kept = structuredClone(DAILY);
    listScheduledTasks.mockReset();
    listScheduledTasks.mockImplementation(async () => [structuredClone(kept)]);
    claimScheduledRun.mockReset();
    claimScheduledRun.mockImplementation(
      async (_id: string, claim: ScheduledRunClaim) => {
        if (kept.lastRun?.outcome === "running") {
          throw new AppApiError("That task already runs.", 409);
        }
        const { kind: _kind, activeFrom: _from, ...run } = claim;
        kept = { ...kept, lastRun: { ...run, at: Date.now() } };
        return structuredClone(kept);
      },
    );
    endScheduledRun.mockReset();
    endScheduledRun.mockImplementation(
      async (_id: string, end: ScheduledRunEnd) => {
        kept = {
          ...kept,
          lastRun: { ...kept.lastRun!, ...end, at: Date.now() },
        };
        return structuredClone(kept);
      },
    );
    let busy = true;
    startTimesheetChat.mockReset();
    startTimesheetChat.mockImplementation(async () => {
      if (busy) {
        throw new AppApiError("Another agent turn or run is going.", 409);
      }
      return { id: "run-turn", conversationId: "conv-run" };
    });
    return {
      free: () => {
        busy = false;
      },
    };
  }

  it("runs it as Run now from a chat, whose own reply holds the agent, so its chat starts once that reply ended", async () => {
    await setup();
    const api = await desktopApi();
    const { runAgentToolCall } =
      await import("@/features/agents/agent-tool-runner");
    const { watchAgentTurn } = await import("@/lib/agent-turns");
    const { tickScheduledTasks } = await import("@/lib/scheduled-tasks");
    const { getTimesheetChats } = await import("@/lib/timesheet-chats");
    const events: { action?: unknown }[] = [];
    watchAgentTurn("turn-1", (event) => events.push(event as never));
    offerUndo.mockClear();

    const result = await runAgentToolCall({
      requestId: "req-run",
      tool: "run_scheduled_task",
      input: { id: "daily" },
      client,
      turn,
    });

    expect(result).toEqual({
      requestId: "req-run",
      ok: true,
      output: {
        id: "daily",
        name: "Daily commits",
        chatId: expect.any(String),
        run: "waiting",
        undoToken: null,
      },
      activity: {
        action: "Started Daily commits",
        objectId: "daily",
        objectTitle: "Daily commits",
      },
    });
    dataToolOutputSchemas.run_scheduled_task.parse(
      (result as { output: unknown }).output,
    );
    const { chatId } = (result as { output: { chatId: string } }).output;
    // Settings' Run now: a claim of the moment, then a start that waits.
    expect(claimScheduledRun).toHaveBeenCalledWith(
      "daily",
      expect.objectContaining({
        kind: "now",
        outcome: "running",
        chat: chatId,
      }),
    );
    expect(startTimesheetChat).toHaveBeenCalledWith(
      expect.objectContaining({
        chat: chatId,
        message: "Turn today's commits into entries.",
        whenIdle: true,
        scheduled: expect.objectContaining({ taskId: "daily", kind: "now" }),
      }),
    );
    // The asking chat's line, with Open on the run's chat; no Undo.
    expect(events.map((event) => event.action)).toEqual([
      {
        id: "req-run",
        kind: "timesheet",
        text: "Started Daily commits",
        chat: chatId,
      },
    ]);
    expect(offerUndo).not.toHaveBeenCalled();
    expect(getTimesheetChats().chats.map((chat) => chat.id)).not.toContain(
      chatId,
    );

    // As Run now is off while a run of the task goes.
    expect(
      await runAgentToolCall({
        requestId: "req-again",
        tool: "run_scheduled_task",
        input: { id: "daily" },
        client,
      }),
    ).toEqual({
      requestId: "req-again",
      ok: false,
      error: "Daily commits is already running.",
    });

    // The asking reply ends: the scheduler's next tick starts the run.
    api.free();
    await tickScheduledTasks();
    expect(getTimesheetChats().chats.map((chat) => chat.id)).toContain(chatId);
  });

  it("starts the run's chat at once for a client the user created, with no turn running", async () => {
    const { call } = await setup();
    const api = await desktopApi();
    api.free();
    const { getTimesheetChats } = await import("@/lib/timesheet-chats");

    const result = await call("run_scheduled_task", { id: "daily" });

    expect(result).toMatchObject({
      ok: true,
      output: { id: "daily", run: "started", undoToken: null },
    });
    const { chatId } = (result as { output: { chatId: string } }).output;
    expect(
      getTimesheetChats().chats.find((chat) => chat.id === chatId),
    ).toMatchObject({
      origin: { kind: "scheduled", taskId: "daily", taskName: "Daily commits" },
    });
  });

  it("refuses a task Ajour doesn't have, and runs nothing", async () => {
    const { call } = await setup();
    await desktopApi();

    expect(await call("run_scheduled_task", { id: "nope" })).toMatchObject({
      ok: false,
      error:
        "Ajour has no scheduled task with that id. Call list_scheduled_tasks for the ids.",
    });
    expect(claimScheduledRun).not.toHaveBeenCalled();
  });
});

describe("Sync now and Sync review (#1171)", () => {
  const BASE = "Goal\n\nSteps\n\nDone when";

  beforeEach(() => {
    readBacklogDescription.mockReset();
    writeBacklogDescription.mockReset();
    listBacklogImportCandidates.mockReset();
    updateBacklogImportSelection.mockReset();
    updateBacklogImportSelection.mockResolvedValue({ updatedCount: 1 });
    commitSelectedBacklogImports.mockReset();
    dismissBacklogImportCandidates.mockReset();
    restoreDismissedBacklogImports.mockReset();
    syncTeamConnection.mockReset();
    showUndoToast.mockClear();
  });

  /** A Settings › Plugins overview whose one connection has `connection`'s fields. */
  function overviewWith(
    connection: Record<string, unknown> = {},
    capabilities: Record<string, unknown> = {},
  ) {
    const overview = descriptionOverview("readWrite");
    const group = overview.connectionGroups[0]!;
    Object.assign(group.plugin.capabilities, capabilities);
    Object.assign(group.connections[0]!, connection);
    return overview;
  }

  /** What a review-mode backlog sync answers, as the local API does. */
  const backlogSyncResult = {
    connection: { label: "Main connection" },
    mode: "review",
    stagedCount: 2,
    updatedCount: 1,
    skippedCount: 0,
    workItemUpdates: [],
  };

  /** A staged item of the Main connection, as the local API lists it. */
  function stagedItem(id: string, sourceId: string, selected = false) {
    return {
      id,
      source: "azure_devops",
      connectionId: "ado-1",
      connectionLabel: "Main connection",
      tenantLabel: "Contoso",
      sourceId,
      externalId: sourceId,
      title: `Staged ${sourceId}`,
      projectName: "Mercury",
      workItemType: "Task",
      state: "Active",
      selected,
      pushedAt: 1,
    };
  }

  describe("sync_connection", () => {
    it("runs Sync now's syncs on the connection named by its name: its backlog as the agent's, then its team's projects, in Settings' words", async () => {
      const { call } = await setup();
      fetchPluginsOverview.mockResolvedValue(overviewWith({}, { team: {} }));
      syncBacklogConnection.mockResolvedValue(backlogSyncResult);
      syncTeamConnection.mockResolvedValue({
        rounds: 1,
        sentProjectCount: 0,
        createdProjectIds: ["p1"],
        updatedProjectIds: [],
        heldArrivals: [],
        unsendable: [],
        incomplete: false,
      });

      const result = await call("sync_connection", {
        connection: "main connection",
      });

      expect(result).toEqual({
        requestId: expect.any(String),
        ok: true,
        output: {
          connectionId: "ado-1",
          connection: "Main connection",
          syncs: [
            {
              kind: "backlog",
              outcome: "synced",
              message: "Main connection · 2 staged · 1 refreshed · 0 skipped",
            },
            {
              kind: "team",
              outcome: "synced",
              message: "Main connection · 1 added",
            },
          ],
          undoToken: null,
        },
        activity: expect.objectContaining({ action: "Synced Main connection" }),
      });
      // The local API decides from Agent access whether it uploads.
      expect(syncBacklogConnection).toHaveBeenCalledWith(
        "azure_devops",
        "ado-1",
        { agent: true },
        { byAgent: true },
      );
      expect(syncTeamConnection).toHaveBeenCalledWith("azure_devops", "ado-1");
      expect(offerUndo).not.toHaveBeenCalled();
    });

    it("says which sync failed, and still runs the others", async () => {
      const { call } = await setup();
      fetchPluginsOverview.mockResolvedValue(overviewWith({}, { team: {} }));
      syncBacklogConnection.mockRejectedValue(new Error("The token expired."));
      syncTeamConnection.mockResolvedValue({
        rounds: 1,
        sentProjectCount: 0,
        createdProjectIds: [],
        updatedProjectIds: [],
        heldArrivals: [],
        unsendable: [],
        incomplete: false,
      });

      expect(
        await call("sync_connection", { connection: "ado-1" }),
      ).toMatchObject({
        ok: true,
        output: {
          syncs: [
            {
              kind: "backlog",
              outcome: "failed",
              message: "The token expired.",
            },
            { kind: "team", outcome: "synced" },
          ],
        },
        activity: { action: "Synced Main connection, 1 sync failed" },
      });
    });

    it("is refused on a paused connection with the reason its row shows, as Sync now is off then", async () => {
      const { call } = await setup();
      fetchPluginsOverview.mockResolvedValue(
        overviewWith({
          paused: { reason: "secret_rejected", message: "401" },
        }),
      );

      expect(
        await call("sync_connection", { connection: "Main connection" }),
      ).toEqual({
        requestId: expect.any(String),
        ok: false,
        error:
          "Main connection is paused, so it can't sync. Azure DevOps refused the token. Sync is paused. Edit the connection to replace it.",
      });
      expect(syncBacklogConnection).not.toHaveBeenCalled();
    });

    it("is refused while a rate limit holds the connection, as the scheduler holds it, and runs once its interval passed", async () => {
      const { call } = await setup();
      const now = Date.now();
      fetchPluginsOverview.mockResolvedValue(
        overviewWith({ backlogRetryAfterAt: now + 10 * 60_000 }),
      );
      const held = await call("sync_connection", { connection: "ado-1" });
      expect(held).toMatchObject({ ok: false });
      expect(!held.ok && held.error).toMatch(
        /^Main connection is held by a rate limit: Azure DevOps takes requests again at .+\. Sync it after that\.$/,
      );

      fetchPluginsOverview.mockResolvedValue(
        overviewWith({ backlogRateLimitedAt: now - 5 * 60_000 }),
      );
      expect(
        await call("sync_connection", { connection: "ado-1" }),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining("met a rate limit at Azure DevOps"),
      });
      expect(syncBacklogConnection).not.toHaveBeenCalled();

      // Its 15-minute interval passed since the rate limit.
      fetchPluginsOverview.mockResolvedValue(
        overviewWith({ backlogRateLimitedAt: now - 16 * 60_000 }),
      );
      syncBacklogConnection.mockResolvedValue(backlogSyncResult);
      expect(
        await call("sync_connection", { connection: "ado-1" }),
      ).toMatchObject({ ok: true });
    });

    it("names the connections when none has that name", async () => {
      const { call } = await setup();
      fetchPluginsOverview.mockResolvedValue(overviewWith());

      expect(
        await call("sync_connection", { connection: "Personal" }),
      ).toMatchObject({
        ok: false,
        error:
          'Ajour has no connection named "Personal". Its connections: "Main connection".',
      });
    });
  });

  describe("held changes", () => {
    /** An item whose description change Ajour held, as with editing off. */
    async function heldDescription() {
      const context = await setup();
      const { localStore } = context;
      const workItemId = importDescribedItem(localStore, BASE);
      localStore.updateSyncedDescription(workItemId, (item) => ({
        description: "Mine",
        descriptionSync: item.descriptionSync!,
      }));
      localStore.holdDescription(workItemId);
      return { ...context, workItemId };
    }

    it("lists a held change with the id send_held_change takes, and sends it through Sync review's Send, at once with no Undo", async () => {
      const { call, localStore, workItemId } = await heldDescription();
      fetchPluginsOverview.mockResolvedValue(overviewWith());
      listBacklogImportCandidates.mockResolvedValue({
        items: [],
        totalCount: 0,
        selectedCount: 0,
      });
      readBacklogDescription.mockResolvedValue({ description: { text: BASE } });
      writeBacklogDescription.mockImplementation(
        async (
          _plugin: string,
          _connection: string,
          request: { text: string },
        ) => ({
          outcome: "written",
          description: { text: request.text },
        }),
      );

      const listed = await call("list_held_changes");
      expect(listed).toMatchObject({
        ok: true,
        output: {
          heldChanges: [
            {
              kind: "description",
              label: "Description",
              workItemId,
              title: "Synced",
              connection: "Main connection",
              detail: "Mine",
            },
          ],
        },
      });
      const { id } = (listed as { output: { heldChanges: { id: string }[] } })
        .output.heldChanges[0]!;

      const sent = await call("send_held_change", { id });

      expect(sent).toMatchObject({
        ok: true,
        output: {
          id,
          kind: "description",
          workItemId,
          outcome: "sent",
          undoToken: null,
        },
      });
      expect(writeBacklogDescription).toHaveBeenCalledWith(
        "azure_devops",
        "ado-1",
        { sourceId: "101", text: "Mine", expected: BASE },
        false,
      );
      expect(
        localStore.snapshot().workItems.find((item) => item._id === workItemId)
          ?.descriptionSync?.held,
      ).toBeUndefined();
      expect(offerUndo).not.toHaveBeenCalled();
    });

    it("says a held estimate failed when its upload fails, rather than sent", async () => {
      const { call, localStore } = await setup();
      const workItemId = importSyncedItem(localStore);
      localStore.markHeldEstimates(
        { pluginId: "azure_devops", connectionId: "ado-1" },
        [{ localWorkItemId: workItemId, fields: ["remainingEstimateHours"] }],
      );
      fetchPluginsOverview.mockResolvedValue(overviewWith());
      listBacklogImportCandidates.mockResolvedValue({
        items: [],
        totalCount: 0,
        selectedCount: 0,
      });
      syncBacklogConnection.mockRejectedValueOnce(
        new Error("Azure DevOps didn't answer."),
      );
      const listed = (await call("list_held_changes")) as {
        output: { heldChanges: { id: string; kind: string }[] };
      };
      const held = listed.output.heldChanges.find(
        (change) => change.kind === "estimate",
      );

      expect(await call("send_held_change", { id: held!.id })).toMatchObject({
        ok: true,
        output: {
          kind: "estimate",
          outcome: "failed",
          message: "Azure DevOps didn't answer.",
        },
      });
    });

    it("says a held comment failed when the tracker refuses it, rather than sent", async () => {
      const { call, localStore } = await setup();
      const workItemId = importSyncedItem(localStore);
      const { holdCommentEdit } = await import("@/lib/held-edits");
      holdCommentEdit({
        kind: "comment",
        itemId: workItemId,
        pluginId: "azure_devops",
        connectionId: "ado-1",
        sourceId: "101",
        body: "Waiting on the client",
      });
      fetchPluginsOverview.mockResolvedValue(overviewWith());
      listBacklogImportCandidates.mockResolvedValue({
        items: [],
        totalCount: 0,
        selectedCount: 0,
      });
      postItemComment.mockRejectedValueOnce(
        new Error("Azure DevOps refused the comment."),
      );
      const listed = (await call("list_held_changes")) as {
        output: { heldChanges: { id: string; kind: string }[] };
      };
      const held = listed.output.heldChanges.find(
        (change) => change.kind === "comment",
      );

      expect(await call("send_held_change", { id: held!.id })).toMatchObject({
        ok: true,
        output: {
          kind: "comment",
          outcome: "failed",
          message: "Azure DevOps refused the comment.",
        },
      });
    });

    it("is refused with Sync review's reason while editing work items is off, which only the user turns on", async () => {
      const { call } = await heldDescription();
      const overview = overviewWith({ access: [] });
      Object.assign(overview.connectionGroups[0]!, {
        connectionAccess: [
          {
            id: "editWorkItems",
            label: "Edit work items",
            always: false,
            operations: ["writeDescription"],
          },
        ],
      });
      fetchPluginsOverview.mockResolvedValue(overview);
      listBacklogImportCandidates.mockRejectedValue(new Error("No API."));

      const listed = (await call("list_held_changes")) as {
        output: {
          heldChanges: { id: string; blocked?: string }[];
          stagedItemsUnavailable?: string;
        };
      };
      const [held] = listed.output.heldChanges;
      expect(held!.blocked).toBe(
        "Editing work items is off for its connection. The user turns it on in Ajour's Settings › Plugins.",
      );
      expect(listed.output.stagedItemsUnavailable).toContain("No API.");

      expect(await call("send_held_change", { id: held!.id })).toMatchObject({
        ok: false,
        error: held!.blocked,
      });
      expect(readBacklogDescription).not.toHaveBeenCalled();
    });

    it("is refused without Read and write on the connection, as the agent's other tracker writes are", async () => {
      const { call } = await heldDescription();
      fetchPluginsOverview.mockResolvedValue(descriptionOverview("read"));
      listBacklogImportCandidates.mockResolvedValue({
        items: [],
        totalCount: 0,
        selectedCount: 0,
      });
      const listed = (await call("list_held_changes")) as {
        output: { heldChanges: { id: string }[] };
      };

      expect(
        await call("send_held_change", {
          id: listed.output.heldChanges[0]!.id,
        }),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining('"Agent access" to "Read and write"'),
      });
      expect(readBacklogDescription).not.toHaveBeenCalled();
    });
  });

  describe("conflicts", () => {
    /** A synced item whose description conflicts: Mine here, Theirs there. */
    async function describedConflict() {
      const context = await setup();
      const { localStore } = context;
      const workItemId = importDescribedItem(localStore, BASE);
      localStore.updateSyncedDescription(workItemId, (item) => ({
        description: "Mine",
        descriptionSync: {
          ...item.descriptionSync!,
          remote: "Theirs",
          conflict: { detectedAt: 1, localText: "Mine", remoteText: "Theirs" },
        },
      }));
      fetchPluginsOverview.mockResolvedValue(overviewWith());
      // The overview the app keeps once it read it, which names the tracker.
      getCachedPluginsOverview.mockReturnValue(overviewWith());
      return { ...context, workItemId };
    }
    const find = (
      localStore: Awaited<ReturnType<typeof setup>>["localStore"],
      workItemId: string,
    ) =>
      localStore.snapshot().workItems.find((item) => item._id === workItemId)!;

    it("keeps mine through Keep mine's save, written to the tracker at once with no Undo (ADR 0034)", async () => {
      const { call, localStore, workItemId, sink } = await describedConflict();
      readBacklogDescription.mockResolvedValue({
        description: { text: "Theirs" },
      });
      writeBacklogDescription.mockImplementation(
        async (
          _plugin: string,
          _connection: string,
          request: { text: string },
        ) => ({
          outcome: "written",
          description: { text: request.text },
        }),
      );
      sink.events.length = 0;

      expect(
        await call("resolve_description_conflict", {
          item: workItemId,
          keep: "mine",
        }),
      ).toMatchObject({
        ok: true,
        output: {
          workItemId,
          description: "Mine",
          trackerWrite: {
            outcome: "written",
            message: "Written to Azure DevOps.",
          },
          undoToken: null,
        },
      });
      expect(writeBacklogDescription).toHaveBeenCalledWith(
        "azure_devops",
        "ado-1",
        { sourceId: "101", text: "Mine", expected: "Theirs" },
        true,
      );
      expect(
        find(localStore, workItemId).descriptionSync?.conflict,
      ).toBeUndefined();
      expect(offerUndo).not.toHaveBeenCalled();
      expect(agentCommands(sink)).toEqual([
        {
          name: "backlog_item.save_description",
          trigger: "agent",
          surface: null,
        },
      ]);
    });

    it("takes the source's text through Take source, whose Undo brings the conflict back", async () => {
      const { call, localStore, workItemId } = await describedConflict();

      const result = await call("resolve_description_conflict", {
        item: workItemId,
        keep: "source",
      });

      expect(result).toMatchObject({
        ok: true,
        output: { description: "Theirs", undoToken: expect.any(String) },
      });
      expect(writeBacklogDescription).not.toHaveBeenCalled();
      const token = (result as { output: { undoToken: string } }).output
        .undoToken;
      expect(localStore.undo(token)).toBe("restored");
      expect(find(localStore, workItemId)).toMatchObject({
        description: "Mine",
        descriptionSync: { conflict: { remoteText: "Theirs" } },
      });
    });

    it("is refused on a description with no conflict", async () => {
      const { call, localStore } = await setup();
      const workItemId = importDescribedItem(localStore, BASE);

      expect(
        await call("resolve_description_conflict", {
          item: workItemId,
          keep: "source",
        }),
      ).toMatchObject({
        ok: false,
        error:
          "This item's description has no conflict. Call list_held_changes for those that do.",
      });
    });

    /** A synced item whose remaining estimate conflicts: 2 here, 7 there. */
    async function estimateConflict() {
      const context = await setup();
      const { localStore } = context;
      const workItemId = importSyncedItem(localStore);
      localStore.applyBacklogSyncWorkItemUpdates([
        {
          localWorkItemId: workItemId,
          sourceId: "101",
          fields: {
            remainingEstimateHours: {
              status: "conflict",
              localValue: 2,
              remoteValue: 7,
              baselineValue: 3,
            },
          },
        },
      ]);
      return { ...context, workItemId };
    }

    it("lists an estimate conflict, and accepts the remote value through Accept remote's store action, with Undo", async () => {
      const { call, localStore, workItemId, sink } = await estimateConflict();
      listBacklogImportCandidates.mockResolvedValue({
        items: [],
        totalCount: 0,
        selectedCount: 0,
      });

      expect(await call("list_held_changes")).toMatchObject({
        ok: true,
        output: {
          estimateIssues: [
            {
              workItemId,
              field: "remainingEstimateHours",
              conflict: { local: 2, remote: 7, lastSynced: 3 },
            },
          ],
        },
      });
      sink.events.length = 0;
      const result = await call("resolve_estimate_conflict", {
        item: workItemId,
        field: "remainingEstimateHours",
        choice: "acceptRemote",
      });

      expect(result).toMatchObject({
        ok: true,
        output: {
          field: "remainingEstimateHours",
          value: 7,
          undoToken: expect.any(String),
        },
      });
      expect(agentCommands(sink)).toContainEqual({
        name: "backlog_item.resolve_estimate",
        trigger: "agent",
        surface: null,
      });
      const token = (result as { output: { undoToken: string } }).output
        .undoToken;
      expect(localStore.undo(token)).toBe("restored");
      expect(
        find(localStore, workItemId).estimateSync?.remainingEstimateHours
          ?.conflict,
      ).toMatchObject({ localValue: 2, remoteValue: 7 });
    });

    it("refuses Keep local without Read and write Agent access, since its value goes to the tracker, and changes nothing", async () => {
      const { call, localStore, workItemId } = await estimateConflict();
      fetchPluginsOverview.mockResolvedValue(descriptionOverview("read"));

      expect(
        await call("resolve_estimate_conflict", {
          item: workItemId,
          field: "remainingEstimateHours",
          choice: "keepLocal",
        }),
      ).toMatchObject({
        ok: false,
        error:
          'The user hasn\'t allowed agents to write to Main connection on the "Main connection" connection. They can set "Agent access" to "Read and write" on it in Ajour\'s Settings, under Plugins.',
      });
      expect(
        find(localStore, workItemId).estimateSync?.remainingEstimateHours
          ?.conflict,
      ).toMatchObject({ localValue: 2, remoteValue: 7 });
    });

    it("refuses Keep local on an estimate with no conflict", async () => {
      const { call, localStore } = await setup();
      const workItemId = importSyncedItem(localStore);

      expect(
        await call("resolve_estimate_conflict", {
          item: workItemId,
          field: "remainingEstimateHours",
          choice: "keepLocal",
        }),
      ).toMatchObject({
        ok: false,
        error:
          "This estimate has no conflict. Call list_held_changes for those that do.",
      });
    });
  });

  describe("staged items", () => {
    it("imports only the named staged items in one commit, leaves the user's selection alone, and its Undo takes them out of the backlog", async () => {
      const { call, localStore } = await setup();
      listBacklogImportCandidates.mockResolvedValue({
        items: [stagedItem("s1", "201"), stagedItem("s2", "202", true)],
        totalCount: 2,
        selectedCount: 1,
      });
      commitSelectedBacklogImports.mockResolvedValue({
        items: [stagedItem("s1", "201", true)],
        committedCount: 1,
      });

      const result = await call("import_staged_items", { ids: ["s1"] });

      expect(result).toMatchObject({
        ok: true,
        output: {
          importedCount: 1,
          updatedCount: 0,
          workItems: [{ title: "Staged 201", externalId: "201" }],
          undoToken: expect.any(String),
        },
      });
      // Sync selected to backlog, for s1 alone: the user's s2 waits, selected.
      expect(updateBacklogImportSelection).not.toHaveBeenCalled();
      expect(commitSelectedBacklogImports.mock.calls).toEqual([[["s1"]]]);
      const titles = () =>
        localStore.snapshot().workItems.map((item) => item.title);
      expect(titles()).toContain("Staged 201");

      const token = (result as { output: { undoToken: string } }).output
        .undoToken;
      expect(localStore.undo(token)).toBe("restored");
      expect(titles()).not.toContain("Staged 201");
    });

    it("refuses an id Sync review doesn't stage, importing nothing", async () => {
      const { call } = await setup();
      listBacklogImportCandidates.mockResolvedValue({
        items: [stagedItem("s1", "201")],
        totalCount: 1,
        selectedCount: 0,
      });

      expect(await call("import_staged_items", { ids: ["s9"] })).toMatchObject({
        ok: false,
        error:
          "Sync review has no staged item s9. Call list_held_changes for the ids.",
      });
      expect(updateBacklogImportSelection).not.toHaveBeenCalled();
      expect(commitSelectedBacklogImports).not.toHaveBeenCalled();
    });

    it("dismisses staged items as Dismiss does, with the user's Undo toast, which restores them", async () => {
      const { call } = await setup();
      listBacklogImportCandidates.mockResolvedValue({
        items: [stagedItem("s1", "201"), stagedItem("s2", "202")],
        totalCount: 2,
        selectedCount: 0,
      });
      dismissBacklogImportCandidates.mockResolvedValue({
        dismissedCount: 2,
        undoToken: "restore-1",
      });
      restoreDismissedBacklogImports.mockResolvedValue("restored");

      expect(
        await call("dismiss_staged_items", { ids: ["s1", "s2"] }),
      ).toMatchObject({
        ok: true,
        output: { dismissedCount: 2, undoToken: null },
        activity: { action: "Dismissed 2 staged items" },
      });
      expect(dismissBacklogImportCandidates).toHaveBeenCalledWith(["s1", "s2"]);
      expect(showUndoToast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Claude Code: Dismissed 2 staged items",
        }),
      );

      showUndoToast.mock.calls.at(-1)![0].onUndo();
      expect(restoreDismissedBacklogImports).toHaveBeenCalledWith("restore-1");
    });

    it("lists a staged item with the backlog item an import would update", async () => {
      const { call, localStore } = await setup();
      const workItemId = importSyncedItem(localStore);
      listBacklogImportCandidates.mockResolvedValue({
        items: [stagedItem("s1", "101"), stagedItem("s2", "202")],
        totalCount: 2,
        selectedCount: 0,
      });

      expect(await call("list_held_changes")).toMatchObject({
        ok: true,
        output: {
          stagedItems: [
            {
              id: "s1",
              title: "Staged 101",
              connection: "Main connection",
              updatesWorkItemId: workItemId,
            },
            { id: "s2", title: "Staged 202" },
          ],
        },
      });
    });
  });
});

describe("preferences and workflow states (#1170)", () => {
  const HOUR = 3_600_000;
  const GB = 1024 ** 3;

  /**
   * The desktop app's bridge and the local API, keeping their settings as
   * the real ones do: each save answers what it now holds.
   */
  function outsideSettings() {
    const kept = {
      keepRunning: false,
      terminal: "com.apple.Terminal",
      log: {
        enabled: false,
        retention_days: 7,
        size_limit_mb: 250,
        include_sensitive: false,
      },
      storage: { capBytes: GB, reviewClones: { capBytes: 10 * GB } },
      worktrees: {
        startIn: "worktree",
        cleanUp: {
          finished: { enabled: true, days: 3 },
          unused: { enabled: false, days: 30 },
        },
      },
    };
    const bridge = {
      runtime: { platform: "darwin" },
      getWindowSettings: vi.fn(async () => ({ keepRunning: kept.keepRunning })),
      configureWindowSettings: vi.fn(
        async ({ keepRunning }: { keepRunning: boolean }) => {
          kept.keepRunning = keepRunning;
          return { keepRunning };
        },
      ),
      getTerminalApp: vi.fn(async () => ({
        value: kept.terminal,
        choices: [
          { value: "com.apple.Terminal", label: "Terminal" },
          { value: "com.googlecode.iterm2", label: "iTerm2" },
        ],
      })),
      setTerminalApp: vi.fn(async (value: string) => {
        kept.terminal = value;
        return value;
      }),
      getLogsStatus: vi.fn(async () => ({ settings: { ...kept.log } })),
      configureLogs: vi.fn(async (changes: Partial<typeof kept.log>) => {
        Object.assign(kept.log, changes);
        return { settings: { ...kept.log } };
      }),
    };
    Object.assign(window, { ajourDesktop: bridge });
    getDeckCacheStorage.mockReset();
    getDeckCacheStorage.mockImplementation(async () =>
      structuredClone(kept.storage),
    );
    saveDeckCacheCap.mockReset();
    saveDeckCacheCap.mockImplementation(async (capBytes: number) => {
      kept.storage.capBytes = capBytes;
      return structuredClone(kept.storage);
    });
    saveDeckReviewClonesCap.mockReset();
    saveDeckReviewClonesCap.mockImplementation(async (capBytes: number) => {
      kept.storage.reviewClones.capBytes = capBytes;
      return structuredClone(kept.storage);
    });
    getWorktreeSettings.mockReset();
    getWorktreeSettings.mockImplementation(async () =>
      structuredClone(kept.worktrees),
    );
    saveWorktreeSettings.mockReset();
    saveWorktreeSettings.mockImplementation(
      async (update: {
        startIn?: string;
        cleanUp?: Partial<typeof kept.worktrees.cleanUp>;
      }) => {
        kept.worktrees = {
          startIn: update.startIn ?? kept.worktrees.startIn,
          cleanUp: { ...kept.worktrees.cleanUp, ...update.cleanUp },
        };
        return structuredClone(kept.worktrees);
      },
    );
    return { kept, bridge };
  }

  /** A hidden recurring meeting, as Hide this meeting leaves it. */
  function hideStandup(
    localStore: Awaited<ReturnType<typeof setup>>["localStore"],
  ) {
    localStore.hideCalendarMeeting({
      pluginId: "calendar",
      connectionId: "work",
      seriesId: "standup-series",
      title: "Daily standup",
      untitled: false,
    } as never);
    return localStore.snapshot().calendarEventRules![0]!;
  }

  describe("get_preferences", () => {
    it("reads every preference as Settings shows it, with the workflow and the remembered meetings", async () => {
      const { call, localStore } = await setup();
      outsideSettings();
      const meeting = hideStandup(localStore);

      const result = await call("get_preferences");

      expect(result).toMatchObject({
        ok: true,
        output: {
          time: {
            weekdayHours: { monday: 8, friday: 8, saturday: 0 },
            hideNonWorkingDays: false,
            overCapacityWarning: true,
            paceTolerancePercent: 20,
            rounding: { mode: "nearest", stepMinutes: 1, minimumMinutes: 0 },
          },
          calendar: {
            hideAllDay: true,
            rememberedMeetings: [
              { id: meeting._id, title: "Daily standup", hidden: true },
            ],
          },
          backlog: { closeParentSubitems: "ask" },
          general: {
            changesEndSnoozeEarly: false,
            keepRunning: false,
            terminalApp: "com.apple.Terminal",
            terminalApps: [
              { value: "com.apple.Terminal", label: "Terminal" },
              { value: "com.googlecode.iterm2", label: "iTerm2" },
            ],
          },
          appearance: {
            colorMode: "system",
            sidebarDensity: "comfortable",
            sidebarGrouping: "list",
          },
          storage: { cacheSizeLimit: "1 GB", reviewClonesSizeLimit: "10 GB" },
          worktrees: {
            startIn: "worktree",
            removeFinished: { enabled: true, days: 3 },
            removeUnused: { enabled: false, days: 30 },
          },
          diagnostics: { writeEventsToLocalFile: false, keepLogsForDays: 7 },
          workflow: {
            states: [
              { name: "To do", position: 1, done: false, itemCount: 0 },
              { name: "In progress", position: 2 },
              { name: "In review", position: 3 },
              { name: "Done", position: 4, done: true },
            ],
          },
        },
      });
      expect(result).not.toHaveProperty("output.unread");
      // A read: no Undo and no line in a chat.
      expect(result).not.toHaveProperty("activity");
      expect(offerUndo).not.toHaveBeenCalled();
    });

    it("says what it couldn't read in the browser, where the desktop app's settings aren't", async () => {
      const { call } = await setup();
      getDeckCacheStorage.mockRejectedValue(new Error("Ajour isn't running."));
      getWorktreeSettings.mockRejectedValue(new Error("Ajour isn't running."));

      const result = await call("get_preferences");

      expect(result).toMatchObject({ ok: true });
      const output = (result as { output: Record<string, unknown> }).output;
      expect(output).not.toHaveProperty("storage");
      expect(output).not.toHaveProperty("diagnostics");
      expect(output).not.toHaveProperty("general.keepRunning");
      expect(output.unread).toEqual([
        "diagnostics: only in Ajour's desktop app.",
        "general.keepRunning: only in Ajour's desktop app.",
        "general.terminalApp: only in Ajour's desktop app, on macOS and Windows.",
        "storage: Ajour's local API didn't answer.",
        "worktrees: Ajour's local API didn't answer.",
      ]);
    });
  });

  describe("update_preferences", () => {
    it("changes the window's preferences as their Settings controls do, in one action whose Undo puts them back", async () => {
      const { call, localStore, sink } = await setup();
      const before = localStore.snapshot().userPreferences;

      const result = await call("update_preferences", {
        time: {
          weekdayHours: { friday: 6, saturday: 0 },
          hideNonWorkingDays: true,
          overCapacityWarning: false,
          underTargetSubmitWarning: false,
          paceTolerancePercent: 30,
          rounding: { mode: "up", stepMinutes: 15, minimumMinutes: 15 },
        },
        calendar: { hideFree: false, hideShorterThanMinutes: 10 },
        backlog: { closeParentSubitems: "include" },
        general: { changesEndSnoozeEarly: true },
        appearance: { colorMode: "dark" },
      });

      // Saturday is already 0: a value already set isn't a change.
      expect(result).toMatchObject({
        ok: true,
        output: {
          changed: {
            time: {
              weekdayHours: { friday: 6 },
              hideNonWorkingDays: true,
              paceTolerancePercent: 30,
              rounding: { mode: "up", stepMinutes: 15, minimumMinutes: 15 },
            },
            calendar: { hideFree: false, hideShorterThanMinutes: 10 },
            backlog: { closeParentSubitems: "include" },
            general: { changesEndSnoozeEarly: true },
            appearance: { colorMode: "dark" },
          },
          undoToken: expect.any(String),
        },
        activity: {
          action: "Changed 13 preferences",
          objectTitle: "Settings",
        },
      });
      expect(result).not.toHaveProperty(
        "output.changed.time.weekdayHours.saturday",
      );
      // What each Settings control saves.
      expect(localStore.snapshot().userPreferences).toMatchObject({
        weeklyCapacityTargets: {
          ...before.weeklyCapacityTargets,
          friday: 6 * HOUR,
        },
        hideNonWorkingDays: true,
        warnWhenOverCapacity: false,
        warnWhenSubmittingUnderCapacity: false,
        paceTolerancePercent: 30,
        timeRounding: {
          mode: "up",
          stepMinutes: 15,
          minimumMinutes: 15,
          roundTypedHours: true,
        },
        calendarSuggestions: {
          hideAllDay: true,
          hideFree: false,
          minimumMinutes: 10,
          refreshMinutes: 10,
        },
        closeParentSubitems: "include",
        changesEndSnoozeEarly: true,
        themeMode: "dark",
      });
      expect(agentCommands(sink)).toEqual([
        { name: "preferences.update", trigger: "agent", surface: null },
      ]);

      const [token, options] = offerUndo.mock.calls.at(-1)!;
      expect(options.title).toBe("Claude Code: Changed 13 preferences");
      expect(localStore.undo(token)).toBe("restored");
      expect(localStore.snapshot().userPreferences).toEqual(before);
    });

    it("saves the desktop app's and the local API's settings through their own saves, and Undo puts back those not changed since", async () => {
      const { call, localStore } = await setup();
      const { kept, bridge } = outsideSettings();
      const { getSidebarLayout } = await import("@/lib/sidebar-layout");

      const result = await call("update_preferences", {
        general: { keepRunning: true, terminalApp: "com.googlecode.iterm2" },
        appearance: { sidebarDensity: "compact", sidebarGrouping: "project" },
        storage: { cacheSizeLimit: "5 GB", reviewClonesSizeLimit: "20 GB" },
        worktrees: {
          startIn: "ask",
          removeUnused: { enabled: true },
        },
        diagnostics: { writeEventsToLocalFile: true, keepLogsForDays: 30 },
      });

      expect(result).toMatchObject({
        ok: true,
        output: {
          changed: {
            general: {
              keepRunning: true,
              terminalApp: "com.googlecode.iterm2",
            },
            appearance: {
              sidebarDensity: "compact",
              sidebarGrouping: "project",
            },
            storage: { cacheSizeLimit: "5 GB", reviewClonesSizeLimit: "20 GB" },
            worktrees: { startIn: "ask", removeUnused: { enabled: true } },
            diagnostics: { writeEventsToLocalFile: true, keepLogsForDays: 30 },
          },
          undoToken: expect.any(String),
        },
      });
      expect(bridge.configureWindowSettings).toHaveBeenCalledWith({
        keepRunning: true,
      });
      expect(bridge.setTerminalApp).toHaveBeenCalledWith(
        "com.googlecode.iterm2",
      );
      expect(bridge.configureLogs).toHaveBeenCalledWith(
        { enabled: true },
        undefined,
      );
      expect(bridge.configureLogs).toHaveBeenCalledWith(
        { retention_days: 30 },
        undefined,
      );
      expect(saveDeckCacheCap).toHaveBeenCalledWith(5 * GB);
      expect(saveDeckReviewClonesCap).toHaveBeenCalledWith(20 * GB);
      expect(saveWorktreeSettings).toHaveBeenCalledWith({ startIn: "ask" });
      // The rule's other value stays: the page saves the whole rule.
      expect(saveWorktreeSettings).toHaveBeenCalledWith({
        cleanUp: { unused: { enabled: true, days: 30 } },
      });
      expect(getSidebarLayout()).toMatchObject({
        density: "compact",
        grouping: "project",
      });
      // The user turns Keep running off again before Undo.
      kept.keepRunning = false;
      bridge.configureWindowSettings.mockClear();

      const [token] = offerUndo.mock.calls.at(-1)!;
      expect(localStore.undo(token)).toBe("restored");

      await vi.waitFor(() =>
        expect(kept.worktrees).toEqual({
          startIn: "worktree",
          cleanUp: {
            finished: { enabled: true, days: 3 },
            unused: { enabled: false, days: 30 },
          },
        }),
      );
      expect(kept.terminal).toBe("com.apple.Terminal");
      expect(kept.log).toMatchObject({ enabled: false, retention_days: 7 });
      expect(kept.storage).toEqual({
        capBytes: GB,
        reviewClones: { capBytes: 10 * GB },
      });
      expect(getSidebarLayout()).toMatchObject({
        density: "comfortable",
        grouping: "list",
      });
      // Changed since: Undo leaves it as the user set it.
      expect(bridge.configureWindowSettings).not.toHaveBeenCalled();
    });

    it.each([
      [{ updateTrack: "nightly" }, "updateTrack isn't a preference"],
      [
        { diagnostics: { includeSensitiveFields: true } },
        "includeSensitiveFields isn't a preference",
      ],
      [
        { backlog: { askBeforeOpeningDescriptionLinks: false } },
        "askBeforeOpeningDescriptionLinks isn't a preference",
      ],
      [{ time: { weekdayHours: { funday: 4 } } }, "funday isn't a preference"],
    ])(
      "refuses %j, a trust setting or a field it doesn't know, and changes nothing",
      async (refused, message) => {
        const { call, localStore } = await setup();
        const { bridge } = outsideSettings();
        const before = localStore.snapshot();

        const result = await call("update_preferences", {
          ...refused,
          general: { keepRunning: true },
          appearance: { colorMode: "dark" },
        });

        expect(result).toMatchObject({ ok: false });
        expect((result as { error: string }).error).toContain(message);
        expect((result as { error: string }).error).toContain(
          "These stay with the user in Ajour's Settings: the trust settings",
        );
        expect(localStore.snapshot()).toBe(before);
        expect(bridge.configureWindowSettings).not.toHaveBeenCalled();
        expect(offerUndo).not.toHaveBeenCalled();
      },
    );

    it("puts back what it saved and changes nothing when a save fails", async () => {
      const { call, localStore } = await setup();
      const { kept } = outsideSettings();
      saveDeckCacheCap.mockRejectedValue(new Error("Ajour isn't running."));
      const before = localStore.snapshot();

      const result = await call("update_preferences", {
        general: { keepRunning: true },
        storage: { cacheSizeLimit: "5 GB" },
        appearance: { colorMode: "dark" },
      });

      expect(result).toMatchObject({
        ok: false,
        error:
          "Ajour couldn't save the cache's size limit, so it changed nothing.",
      });
      expect(kept.keepRunning).toBe(false);
      expect(localStore.snapshot()).toBe(before);
    });

    it("refuses a desktop app setting in the browser", async () => {
      const { call } = await setup();

      expect(
        await call("update_preferences", { general: { keepRunning: true } }),
      ).toMatchObject({
        ok: false,
        error:
          "Keep running is a setting of Ajour's desktop app, so Ajour changed nothing.",
      });
    });

    it("refuses a terminal app that isn't installed, naming those that are", async () => {
      const { call } = await setup();
      const { bridge } = outsideSettings();

      expect(
        await call("update_preferences", { general: { terminalApp: "Warp" } }),
      ).toMatchObject({
        ok: false,
        error:
          "No installed terminal app is Warp, so Ajour changed nothing. Name one of: com.apple.Terminal, com.googlecode.iterm2.",
      });
      expect(bridge.setTerminalApp).not.toHaveBeenCalled();
    });

    it("removes a remembered meeting as Remove does, so a hidden one shows again, with Undo", async () => {
      const { call, localStore, sink } = await setup();
      const meeting = hideStandup(localStore);
      sink.events.length = 0;

      expect(
        await call("update_preferences", {
          calendar: { removeRememberedMeetings: [meeting._id] },
        }),
      ).toMatchObject({
        ok: true,
        output: {
          changed: { calendar: { removeRememberedMeetings: [meeting._id] } },
        },
        activity: { action: "Changed a preference" },
      });
      expect(localStore.snapshot().calendarEventRules).toEqual([]);
      expect(agentCommands(sink)).toEqual([
        { name: "event_rule.forget", trigger: "agent", surface: null },
      ]);

      const [token] = offerUndo.mock.calls.at(-1)!;
      expect(localStore.undo(token)).toBe("restored");
      expect(localStore.snapshot().calendarEventRules).toEqual([meeting]);

      expect(
        await call("update_preferences", {
          calendar: { removeRememberedMeetings: ["nope"] },
          appearance: { colorMode: "dark" },
        }),
      ).toMatchObject({
        ok: false,
        error:
          "Ajour remembers no meeting with the id nope, so it changed nothing. get_preferences lists them under calendar.rememberedMeetings.",
      });
      expect(localStore.snapshot().userPreferences.themeMode).toBe("system");
    });

    it("answers a value already set with no change and no Undo, and refuses an empty call", async () => {
      const { call } = await setup();

      expect(
        await call("update_preferences", {
          appearance: { colorMode: "system" },
        }),
      ).toMatchObject({
        ok: true,
        output: { changed: {}, undoToken: null },
        activity: { action: "Preferences already set" },
      });
      expect(offerUndo).not.toHaveBeenCalled();
      expect(await call("update_preferences", { time: {} })).toMatchObject({
        ok: false,
        error:
          "Name at least one preference to change. get_preferences lists them.",
      });
    });
  });

  describe("workflow state tools", () => {
    const states = (
      localStore: Awaited<ReturnType<typeof setup>>["localStore"],
    ) => localStore.snapshot().workflowStates.map((status) => status.name);

    it("adds a state at the end as Add state does, with Undo", async () => {
      const { call, localStore, sink } = await setup();

      const result = await call("add_workflow_state", { name: "  Blocked " });

      expect(result).toMatchObject({
        ok: true,
        output: {
          name: "Blocked",
          color: "#64748b",
          done: false,
          position: 5,
          itemCount: 0,
          undoToken: expect.any(String),
        },
        activity: {
          action: "Added the workflow state",
          objectTitle: "Blocked",
        },
      });
      expect(agentCommands(sink)).toEqual([
        { name: "workflow_state.create", trigger: "agent", surface: null },
      ]);
      expect(
        await call("add_workflow_state", { name: "blocked" }),
      ).toMatchObject({ ok: false, error: "Workflow state already exists." });

      const [token] = offerUndo.mock.calls.at(-1)!;
      expect(localStore.undo(token)).toBe("restored");
      expect(states(localStore)).toEqual([
        "To do",
        "In progress",
        "In review",
        "Done",
      ]);
    });

    it("renames a state and changes its color and Done switch as its row does, by id or name, with Undo", async () => {
      const { call, localStore, sink } = await setup();
      const review = localStore
        .snapshot()
        .workflowStates.find((status) => status.name === "In review")!;

      expect(
        await call("rename_workflow_state", {
          state: "in review",
          name: "Code review",
          color: "#2563EB",
          done: true,
        }),
      ).toMatchObject({
        ok: true,
        output: {
          id: review._id,
          name: "Code review",
          color: "#2563eb",
          done: true,
          position: 3,
        },
        activity: { action: "Renamed In review to Code review" },
      });
      expect(agentCommands(sink)).toEqual([
        { name: "workflow_state.update", trigger: "agent", surface: null },
      ]);

      const [token] = offerUndo.mock.calls.at(-1)!;
      expect(localStore.undo(token)).toBe("restored");
      expect(
        localStore
          .snapshot()
          .workflowStates.find((status) => status._id === review._id),
      ).toEqual(review);

      // The page's refusals.
      expect(
        await call("rename_workflow_state", { state: "Done", done: false }),
      ).toMatchObject({
        ok: false,
        error: "The workflow needs at least one done state.",
      });
      expect(
        await call("rename_workflow_state", { state: "To do", name: "done" }),
      ).toMatchObject({ ok: false, error: "Workflow state already exists." });
      expect(
        await call("rename_workflow_state", { state: "Shipped", name: "Out" }),
      ).toMatchObject({
        ok: false,
        error:
          "Ajour has no workflow state Shipped. get_preferences lists them under workflow.states.",
      });
    });

    it("moves a state to a position as Move up and Move down do, in one action with one Undo", async () => {
      const { call, localStore, sink } = await setup();

      expect(
        await call("move_workflow_state", { state: "In review", position: 1 }),
      ).toMatchObject({
        ok: true,
        output: { name: "In review", position: 1 },
        activity: { action: "Moved the workflow state to position 1" },
      });
      expect(states(localStore)).toEqual([
        "In review",
        "To do",
        "In progress",
        "Done",
      ]);
      // Two places, as two presses of Move up: one event, one Undo.
      expect(agentCommands(sink)).toEqual([
        { name: "workflow_state.move", trigger: "agent", surface: null },
      ]);
      expect(offerUndo).toHaveBeenCalledTimes(1);

      const [token] = offerUndo.mock.calls.at(-1)!;
      expect(localStore.undo(token)).toBe("restored");
      expect(states(localStore)).toEqual([
        "To do",
        "In progress",
        "In review",
        "Done",
      ]);
      expect(
        await call("move_workflow_state", { state: "Done", position: 5 }),
      ).toMatchObject({
        ok: false,
        error: "The workflow has 4 states: give a position from 1 to 4.",
      });
    });

    it("removes a state as Remove does: its items go where the dialog sends them, with Undo", async () => {
      const { call, localStore, sink } = await setup();
      const workflow = localStore.snapshot().workflowStates;
      const [todo, doing, review] = workflow;
      localStore.addWorkItem({
        title: "Ship it",
        workflowStateId: review!._id,
      } as never);
      const itemId = localStore
        .snapshot()
        .workItems.find((item) => item.title === "Ship it")!._id;
      sink.events.length = 0;

      // The dialog asks where the items go: an agent says so.
      expect(
        await call("delete_workflow_state", { state: "In review" }),
      ).toMatchObject({
        ok: false,
        error:
          "1 item is in In review. Call again with moveItemsTo, one of: To do, In progress.",
      });

      expect(
        await call("delete_workflow_state", {
          state: review!._id,
          moveItemsTo: "In progress",
        }),
      ).toMatchObject({
        ok: true,
        output: {
          id: review!._id,
          name: "In review",
          itemCount: 1,
          movedTo: { id: doing!._id, name: "In progress" },
          undoToken: expect.any(String),
        },
        activity: { action: "Removed the workflow state In review" },
      });
      expect(agentCommands(sink)).toEqual([
        { name: "workflow_state.delete", trigger: "agent", surface: null },
      ]);
      expect(
        localStore.snapshot().workItems.find((item) => item._id === itemId),
      ).toMatchObject({ workflowStateId: doing!._id });

      const [token] = offerUndo.mock.calls.at(-1)!;
      expect(localStore.undo(token)).toBe("restored");
      expect(localStore.snapshot().workflowStates).toEqual(workflow);

      expect(
        await call("delete_workflow_state", { state: "Done" }),
      ).toMatchObject({
        ok: false,
        error: "The workflow needs at least one done state.",
      });
      expect(
        await call("delete_workflow_state", {
          state: todo!._id,
          moveItemsTo: "Done",
        }),
      ).toMatchObject({
        ok: false,
        error: "Pick another state of the same kind for its items.",
      });
    });
  });
});

describe("create_entries", () => {
  it("adds every entry in one action with one Undo, in the order asked", async () => {
    const { call, localStore, project, task } = await setup();
    offerUndo.mockClear();
    const result = await call("create_entries", {
      entries: [
        {
          date: "2026-10-14",
          projectId: project._id,
          taskId: task("Build")._id,
          note: "Design review",
          minutes: 60,
        },
        { date: "2026-10-12", projectId: project._id, minutes: 30 },
      ],
    });
    expect(result).toMatchObject({
      ok: true,
      output: {
        entries: [
          { date: "2026-10-14", note: "Design review", minutes: 60 },
          { date: "2026-10-12", minutes: 30 },
        ],
      },
      activity: { action: "Added 2 entries", objectTitle: "2 entries" },
    });
    expect(offerUndo).toHaveBeenCalledTimes(1);
    expect(offerUndo.mock.calls[0]![1].title).toBe(
      "Claude Code: Added 2 entries",
    );
    expect(localStore.undo(offerUndo.mock.calls[0]![0] as string)).toBe(
      "restored",
    );
    expect(localStore.snapshot().timesheetEntries).toEqual([]);
  });

  it("refuses the whole call, naming the entry, when one can't be added", async () => {
    const { call, localStore, project, task } = await setup();
    for (const [wanted, reason] of [
      [{ date: "2026-10-13", projectId: "nope", minutes: 5 }, "No project"],
      [
        {
          date: "2026-10-13",
          projectId: project._id,
          taskId: task("Old")._id,
          minutes: 5,
        },
        "",
      ],
      [
        {
          date: "2026-10-13",
          projectId: project._id,
          workItemId: "missing",
          minutes: 5,
        },
        "",
      ],
    ] as const) {
      const result = await call("create_entries", {
        entries: [
          { date: "2026-10-12", projectId: project._id, minutes: 30 },
          wanted,
        ],
      });
      expect(result).toMatchObject({
        ok: false,
        error: expect.stringContaining("Ajour added nothing: entry 2"),
      });
      expect((result as { error: string }).error).toContain(reason);
    }
    expect(localStore.snapshot().timesheetEntries).toEqual([]);
  });

  it("sends a chat the new entries as its receipt, by day", async () => {
    const { localStore, project } = await setup();
    const { runAgentToolCall } =
      await import("@/features/agents/agent-tool-runner");
    const { watchAgentTurn } = await import("@/lib/agent-turns");
    const events: { action?: { text: string; entries?: unknown[] } }[] = [];
    watchAgentTurn("turn-create", (event) => events.push(event as never));
    await runAgentToolCall({
      requestId: "req-c",
      tool: "create_entries",
      input: {
        entries: [
          { date: "2026-10-14", projectId: project._id, minutes: 60 },
          { date: "2026-10-12", projectId: project._id, minutes: 30 },
        ],
      },
      client,
      turn: { turnId: "turn-create", conversationId: "conv-1" },
    });
    expect(localStore.snapshot().timesheetEntries).toHaveLength(2);
    expect(events[0]!.action).toMatchObject({
      text: "Added 2 entries",
      entryCount: 2,
      entries: [
        { after: { date: "2026-10-12", minutes: 30, label: "Acme" } },
        { after: { date: "2026-10-14", minutes: 60 } },
      ],
    });
  });
});

describe("a timesheet chat's comment on a backlog item", () => {
  it("shows as the chat's line, with no Undo toast", async () => {
    const { localStore } = await setup();
    const { runAgentToolCall } =
      await import("@/features/agents/agent-tool-runner");
    const { watchAgentTurn } = await import("@/lib/agent-turns");
    const workItemId = importSyncedItem(localStore);
    fetchPluginsOverview.mockResolvedValue(pluginsOverview("readWrite"));
    postItemComment.mockResolvedValue({
      comment: { id: "c9", author: me, body: "Fixed in 1.2", createdAt: "" },
    });
    showUndoToast.mockClear();
    const turn = { turnId: "turn-comment", conversationId: "conv-1" };
    const events: unknown[] = [];
    watchAgentTurn(turn.turnId, (event) => events.push(event));

    const result = await runAgentToolCall({
      requestId: "req-comment",
      tool: "post_work_item_comment",
      input: { item: workItemId, body: "Fixed in 1.2" },
      client: { id: "chat", name: "Claude Code, timesheet chat" },
      turn,
    });

    expect(result).toMatchObject({ ok: true });
    // It went to the tracker at once, so the chat's line offers no Undo.
    expect(events).toEqual([
      {
        type: "action",
        ...turn,
        action: {
          id: "req-comment",
          kind: "timesheet",
          text: "Commented on a backlog item",
        },
      },
    ]);
    expect(showUndoToast).not.toHaveBeenCalled();
    expect(postItemComment).toHaveBeenCalledOnce();
  });
});

describe("tracker references in work item tools (#1068)", () => {
  const ADO_URL = "https://dev.azure.com/contoso/Mercury/_workitems/edit";
  const candidate = (values: {
    source: string;
    connectionId: string;
    connectionLabel: string;
    sourceId: string;
    externalId: string;
    sourceUrl?: string;
    title: string;
  }) => ({
    id: `connector-${values.externalId}`,
    tenantLabel: "Contoso",
    projectName: "Mercury",
    workItemType: "Task",
    state: "Active",
    selected: true,
    pushedAt: 1,
    ...values,
  });
  const adoItem = (number: number, title: string) =>
    candidate({
      source: "azure_devops",
      connectionId: "ado-1",
      connectionLabel: "Contoso boards",
      sourceId: `${ADO_URL}/${number}`,
      externalId: String(number),
      sourceUrl: `${ADO_URL}/${number}`,
      title,
    });
  const githubItem = (repository: string, number: number, title: string) =>
    candidate({
      source: "github",
      connectionId: "gh-1",
      connectionLabel: "GitHub",
      sourceId: `https://github.com/${repository}/issues/${number}`,
      externalId: `${repository}#${number}`,
      sourceUrl: `https://github.com/${repository}/issues/${number}`,
      title,
    });

  /** An Azure DevOps item, a GitHub issue and a Jira issue, by title. */
  async function setupTrackers() {
    const context = await setup();
    context.localStore.importSyncedWorkItems([
      adoItem(4123, "Board item"),
      githubItem("acme/api", 12, "Issue"),
      candidate({
        source: "jira",
        connectionId: "jira-1",
        connectionLabel: "Jira",
        sourceId: "10023",
        externalId: "PAY-12",
        sourceUrl: "https://acme.atlassian.net/browse/PAY-12",
        title: "Jira issue",
      }),
    ]);
    const idOf = (title: string) =>
      context.localStore
        .snapshot()
        .workItems.find((item) => item.title === title)!._id;
    return { ...context, idOf };
  }

  /** The fake host's one-item sync: imports `items`, as the source returns them. */
  function sourceReturns(...items: ReturnType<typeof candidate>[]) {
    syncBacklogConnection.mockImplementation(async () => {
      const { localStore } = await import("@/lib/local-store");
      localStore.importSyncedWorkItems(items);
      return {};
    });
  }

  it.each([
    ["Ajour's id", undefined],
    ["AB#4123", undefined],
    ["ab#4123", undefined],
    [`${ADO_URL}/4123`, undefined],
    [`${ADO_URL}/4123/`, undefined],
    ["4123", "Contoso boards"],
    ["#4123", "ado-1"],
  ])("finds the board item by %s", async (reference, connection) => {
    const { call, idOf } = await setupTrackers();
    const item = reference === "Ajour's id" ? idOf("Board item") : reference;

    const result = await call("get_work_item", {
      item,
      ...(connection ? { connection } : {}),
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        workItemId: idOf("Board item"),
        externalId: "4123",
        sourceUrl: `${ADO_URL}/4123`,
      },
    });
    expect(syncBacklogConnection).not.toHaveBeenCalled();
  });

  it.each([
    ["acme/api#12", "Issue"],
    ["Acme/API#12", "Issue"],
    ["https://github.com/acme/api/issues/12", "Issue"],
    ["PAY-12", "Jira issue"],
    ["pay-12", "Jira issue"],
    ["https://acme.atlassian.net/browse/PAY-12", "Jira issue"],
  ])("finds %s", async (item, title) => {
    const { call, idOf } = await setupTrackers();

    const result = await call("get_work_item", { item });

    expect(result).toMatchObject({
      ok: true,
      output: { workItemId: idOf(title) },
    });
  });

  it("takes a reference in a write, and its result names the item in its source", async () => {
    const { call, idOf } = await setupTrackers();

    const result = await call("snooze_work_item", {
      item: "acme/api#12",
      until: "2099-01-01T09:00:00Z",
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        workItemId: idOf("Issue"),
        externalId: "acme/api#12",
        sourceUrl: "https://github.com/acme/api/issues/12",
      },
    });
  });

  it("asks for the connection when a number names items on two connections", async () => {
    const { call, localStore } = await setupTrackers();
    localStore.importSyncedWorkItems([
      { ...adoItem(4123, "Other board item"), connectionId: "ado-2" },
    ]);

    const result = await call("get_work_item", { item: "AB#4123" });

    expect(result).toEqual({
      requestId: expect.any(String),
      ok: false,
      error: expect.stringMatching(/AB#4123.*connection/),
    });
    expect(syncBacklogConnection).not.toHaveBeenCalled();
  });

  it("refreshes an unknown Azure DevOps reference once on its connection, then uses the item", async () => {
    const { call, localStore } = await setupTrackers();
    sourceReturns(adoItem(4200, "Just created"));

    const result = await call("get_work_item", { item: "AB#4200" });

    expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
    expect(syncBacklogConnection).toHaveBeenCalledWith(
      "azure_devops",
      "ado-1",
      {
        refresh: true,
        sourceId: `${ADO_URL}/4200`,
        externalId: "4200",
      },
      { byAgent: true },
    );
    const created = localStore
      .snapshot()
      .workItems.find((item) => item.title === "Just created")!;
    expect(result).toMatchObject({
      ok: true,
      output: { workItemId: created._id, externalId: "4200" },
    });
  });

  it("refreshes an unknown GitHub reference at the issue's address", async () => {
    const { call } = await setupTrackers();
    sourceReturns(githubItem("acme/web", 3, "New issue"));

    const result = await call("get_work_item", { item: "acme/web#3" });

    expect(syncBacklogConnection).toHaveBeenCalledWith(
      "github",
      "gh-1",
      {
        refresh: true,
        sourceId: "https://github.com/acme/web/issues/3",
        externalId: "acme/web#3",
      },
      { byAgent: true },
    );
    expect(result).toMatchObject({ ok: true });
  });

  it("refreshes an unknown URL on the connection whose items share its address, at its clean address", async () => {
    const { call } = await setupTrackers();
    sourceReturns(adoItem(4300, "From a link"));

    const result = await call("get_work_item", {
      item: `${ADO_URL}/4300/?fullScreen=true#comments`,
    });

    expect(syncBacklogConnection).toHaveBeenCalledWith(
      "azure_devops",
      "ado-1",
      { refresh: true, sourceId: `${ADO_URL}/4300`, externalId: "4300" },
      { byAgent: true },
    );
    expect(result).toMatchObject({ ok: true });
  });

  it("reads the reference out of an unknown Jira URL, whose source ids aren't addresses", async () => {
    const { call } = await setupTrackers();
    sourceReturns();

    await call("get_work_item", {
      item: "https://acme.atlassian.net/browse/PAY-99",
    });

    expect(syncBacklogConnection).toHaveBeenCalledWith(
      "jira",
      "jira-1",
      {
        refresh: true,
        sourceId: "https://acme.atlassian.net/browse/PAY-99",
        externalId: "PAY-99",
      },
      { byAgent: true },
    );
  });

  it("refreshes on a named connection that has no item in Ajour yet", async () => {
    const { call } = await setupTrackers();
    const overview = pluginsOverview();
    overview.connectionGroups[0]!.connections[0]!.id = "ado-new";
    overview.connectionGroups[0]!.connections[0]!.label = "New boards";
    getCachedPluginsOverview.mockReturnValue(overview);
    sourceReturns();

    await call("get_work_item", { item: "AB#7", connection: "new boards" });

    expect(syncBacklogConnection).toHaveBeenCalledWith(
      "azure_devops",
      "ado-new",
      { refresh: true, sourceId: "7", externalId: "7" },
      { byAgent: true },
    );
  });

  it("refuses a connection name Ajour doesn't know, without a refresh", async () => {
    const { call } = await setupTrackers();

    const result = await call("get_work_item", {
      item: "4123",
      connection: "Nowhere",
    });

    expect(syncBacklogConnection).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringContaining("no connection named Nowhere"),
    });
  });

  it("never refreshes outside the connection's address for a reference with dot segments", async () => {
    const { call } = await setupTrackers();

    const result = await call("get_work_item", { item: "acme/..#3" });

    expect(syncBacklogConnection).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false });
  });

  it("refuses after one refresh that doesn't find it, naming the reference", async () => {
    const { call } = await setupTrackers();
    sourceReturns();

    const result = await call("move_work_item", {
      item: "AB#4999",
      workflowStateId: "any",
    });

    expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      requestId: expect.any(String),
      ok: false,
      error: expect.stringMatching(/AB#4999.*Contoso boards/),
    });
  });

  it("refuses with the source's reason when the refresh fails", async () => {
    const { call } = await setupTrackers();
    syncBacklogConnection.mockRejectedValue(
      new Error("The source did not return this item."),
    );

    const result = await call("get_work_item", { item: "PAY-99" });

    expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(
        /PAY-99.*The source did not return this item\./,
      ),
    });
  });

  it("tells an old caller that sends workItemId to send item instead", async () => {
    const { call, idOf } = await setupTrackers();

    const result = await call("get_work_item", {
      workItemId: idOf("Board item"),
    });

    expect(syncBacklogConnection).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringContaining("replace `workItemId` with `item`"),
    });
  });

  it("finds an item it refreshed by a URL without its project, by the same organization and id", async () => {
    const { call, localStore } = await setupTrackers();
    sourceReturns(adoItem(4200, "Linked without project"));

    const result = await call("get_work_item", {
      item: "https://contoso.visualstudio.com/_workitems/edit/4200",
    });

    expect(syncBacklogConnection).toHaveBeenCalledWith(
      "azure_devops",
      "ado-1",
      { refresh: true, sourceId: `${ADO_URL}/4200`, externalId: "4200" },
      { byAgent: true },
    );
    const refreshed = localStore
      .snapshot()
      .workItems.find((item) => item.title === "Linked without project")!;
    expect(result).toMatchObject({
      ok: true,
      output: { workItemId: refreshed._id },
    });
  });

  it("asks for the connection when another organization could hold the number, though only one has it synced", async () => {
    const { call, localStore } = await setupTrackers();
    localStore.importSyncedWorkItems([
      {
        ...adoItem(77, "Fabrikam item"),
        connectionId: "ado-fabrikam",
        connectionLabel: "Fabrikam",
        sourceId: "https://dev.azure.com/fabrikam/Ops/_workitems/edit/77",
        sourceUrl: "https://dev.azure.com/fabrikam/Ops/_workitems/edit/77",
      },
    ]);

    const result = await call("snooze_work_item", {
      item: "AB#4123",
      until: "2099-01-01T09:00:00Z",
    });

    expect(syncBacklogConnection).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/several connections \(.*Fabrikam.*\)/),
    });
  });

  it("refuses an unknown id without a refresh", async () => {
    const { call } = await setupTrackers();

    const result = await call("get_work_item", { item: "not-an-item" });

    expect(syncBacklogConnection).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringContaining("not-an-item"),
    });
  });
});

describe("agents read specs (#1084)", () => {
  const featurePbiTask = {
    id: "feature-pbi-task",
    name: "Feature → PBI → Task",
    spec: { itemTypes: ["Feature"], showAs: "Feature" },
    levels: { subitemTypes: ["Task"] },
    with: [
      { when: { itemTypes: ["Task"], done: false }, with: "you" },
      { when: { itemTypes: ["Product Backlog Item"] }, with: "agent" },
    ],
    stateBuckets: {
      New: "notStarted",
      Active: "inProgress",
      Done: "done",
      Removed: "dropped",
    },
  };

  /** The overview with the Azure DevOps plugin shipping the profile. */
  function overviewWithProfile() {
    const overview = pluginsOverview("readWrite", {
      processProfiles: [featurePbiTask],
      blockers: {},
    });
    overview.connectionGroups[0]!.connections[0]!.label = "Contoso boards";
    return overview;
  }

  const adoItem = (
    sourceId: string,
    title: string,
    workItemType: string,
    state: string,
    extra: Record<string, unknown> = {},
  ) => ({
    id: `connector-${sourceId}`,
    source: "azure_devops",
    connectionId: "ado-1",
    connectionLabel: "Contoso boards",
    tenantLabel: "Contoso",
    sourceId,
    externalId: sourceId,
    sourceUrl: `https://dev.azure.com/contoso/Billing/_workitems/edit/${sourceId}`,
    title,
    projectName: "Billing",
    workItemType,
    state,
    selected: true,
    pushedAt: 1,
    ...extra,
  });

  /**
   * A Feature "Invoice export" (Active) with three PBIs: "Export CSV"
   * (Active, with a Task "Write parser"), "Email export" (New, blocked by
   * Export CSV) and "Old export" (Done); and a Feature "Payments" alone.
   */
  async function setupSpecs({ turnOn = true } = {}) {
    getCachedPluginsOverview.mockReturnValue(overviewWithProfile());
    const context = await setup();
    context.localStore.importSyncedWorkItems([
      adoItem("100", "Invoice export", "Feature", "Active"),
      adoItem("101", "Export CSV", "Product Backlog Item", "Active", {
        parentSourceId: "100",
      }),
      adoItem("102", "Email export", "Product Backlog Item", "New", {
        parentSourceId: "100",
        blockedBy: ["101"],
      }),
      adoItem("103", "Write parser", "Task", "New", {
        parentSourceId: "101",
      }),
      adoItem("104", "Old export", "Product Backlog Item", "Done", {
        parentSourceId: "100",
        stateDone: true,
      }),
      adoItem("200", "Payments", "Feature", "New"),
    ]);
    if (turnOn) {
      context.localStore.setProcessSettings("ado-1", {
        profileIds: ["feature-pbi-task"],
      });
    }
    const idOf = (title: string) =>
      context.localStore
        .snapshot()
        .workItems.find((item) => item.title === title)!._id;
    return { ...context, idOf };
  }

  it("lists each spec with its source state, Spec progress, With and need-you count", async () => {
    const { call, idOf } = await setupSpecs();

    const result = await call("list_specs", {});

    expect(result).toMatchObject({
      ok: true,
      output: {
        total: 2,
        specs: [
          {
            workItemId: idOf("Invoice export"),
            title: "Invoice export",
            label: "Feature",
            profile: "Feature → PBI → Task",
            sourceState: "Active",
            externalId: "100",
            specProgress: {
              progress: "inProgress",
              done: 1,
              total: 3,
              disagrees: false,
            },
            needYou: 1,
          },
          { title: "Payments", sourceState: "New", needYou: 0 },
        ],
      },
    });
    const output = (result as { output: Record<string, unknown> }).output;
    expect(output).not.toHaveProperty("nextCursor");
    expect(output).not.toHaveProperty("noProcess");
  });

  it("pages the specs with a cursor", async () => {
    const { call, idOf } = await setupSpecs();

    const first = (await call("list_specs", { limit: 1 })) as {
      output: { specs: { title: string }[]; nextCursor?: string };
    };
    expect(first.output.specs.map((spec) => spec.title)).toEqual([
      "Invoice export",
    ]);
    expect(first.output.nextCursor).toEqual(expect.any(String));
    expect(first.output.nextCursor).not.toContain(idOf("Invoice export"));

    const second = (await call("list_specs", {
      limit: 1,
      cursor: first.output.nextCursor,
    })) as { output: { specs: { title: string }[]; nextCursor?: string } };
    expect(second.output.specs.map((spec) => spec.title)).toEqual(["Payments"]);
    expect(second.output.nextCursor).toBeUndefined();
  });

  it("says no process is on, as the Backlog page does", async () => {
    const { call } = await setupSpecs({ turnOn: false });

    const result = await call("list_specs", {});

    expect(result).toMatchObject({
      ok: true,
      output: {
        specs: [],
        total: 0,
        noProcess: expect.stringContaining(
          "Turn on a process for this connection",
        ),
      },
    });
    expect(
      (result as { output: { noProcess: string } }).output.noProcess,
    ).toContain("Process for Contoso boards");
  });

  it("gives a spec's tree in blocking order, each row's state, With, blockers and need-you count", async () => {
    const { call, idOf } = await setupSpecs();

    const result = (await call("get_spec", { item: "AB#100" })) as {
      ok: true;
      output: {
        spec: Record<string, unknown>;
        rows: Record<string, unknown>[];
        total: number;
      };
    };

    expect(result.ok).toBe(true);
    expect(result.output.spec).toMatchObject({
      workItemId: idOf("Invoice export"),
      needYou: 1,
    });
    expect(result.output.total).toBe(4);
    expect(
      result.output.rows.map((row) => [row.title, row.level, row.depth]),
    ).toEqual([
      ["Export CSV", "item", 1],
      ["Write parser", "subitem", 2],
      ["Email export", "item", 1],
      ["Old export", "item", 1],
    ]);
    expect(result.output.rows[0]).toMatchObject({
      parentWorkItemId: idOf("Invoice export"),
      sourceState: "Active",
      with: { with: "agent", by: "rules" },
      needYou: 1,
      blocking: { tier: "start", waitSteps: 0, blockers: [], blockerCount: 0 },
    });
    expect(result.output.rows[1]).toMatchObject({
      parentWorkItemId: idOf("Export CSV"),
      with: { with: "you", by: "rules" },
      needYou: 0,
    });
    expect(result.output.rows[2]).toMatchObject({
      sourceState: "New",
      blocking: {
        tier: "last",
        waitSteps: 1,
        cycle: false,
        blockers: [
          {
            reference: "101",
            workItemId: idOf("Export CSV"),
            title: "Export CSV",
            done: false,
          },
        ],
        blockerCount: 1,
      },
    });
    expect(result.output.rows[3]).toMatchObject({
      blocking: { tier: "done" },
    });
  });

  it("names a spec inside the tree instead of listing its items", async () => {
    const { call, localStore, idOf } = await setupSpecs();
    localStore.importSyncedWorkItems([
      adoItem("300", "Export formats", "Feature", "New", {
        parentSourceId: "101",
      }),
      adoItem("301", "PDF export", "Product Backlog Item", "New", {
        parentSourceId: "300",
      }),
    ]);

    const result = (await call("get_spec", { item: "AB#100" })) as {
      output: {
        rows: { title: string }[];
        specsInside: Record<string, unknown>[];
        specsInsideCount: number;
      };
    };

    expect(result.output.rows.map((row) => row.title)).not.toContain(
      "PDF export",
    );
    expect(result.output.rows.map((row) => row.title)).not.toContain(
      "Export formats",
    );
    expect(result.output.specsInside).toEqual([
      {
        workItemId: idOf("Export formats"),
        title: "Export formats",
        label: "Feature",
        profile: "Feature → PBI → Task",
      },
    ]);
    expect(result.output.specsInsideCount).toBe(1);
  });

  it("reads With from a live handoff first", async () => {
    const { call } = await setupSpecs();
    const { localStore } = await import("@/lib/local-store");
    const { setHandoffs } = await import("@/lib/handoffs");
    const workItemId = localStore
      .snapshot()
      .workItems.find((item) => item.title === "Write parser")!._id;
    setHandoffs([
      { id: "h1", workItemId, state: "working", paused: false } as never,
    ]);

    const result = await call("get_work_item", { item: "AB#103" });

    expect(result).toMatchObject({
      ok: true,
      output: { with: { with: "agent", by: "handoff" } },
    });
  });

  it("asks the local API for the plugins when the window has none yet", async () => {
    const { call } = await setupSpecs({ turnOn: false });
    getCachedPluginsOverview.mockReturnValue(undefined);
    getPluginsOverview.mockResolvedValue(overviewWithProfile());

    const result = await call("list_specs", {});

    expect(getPluginsOverview).toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: true,
      output: {
        noProcess: expect.stringContaining("Process for Contoso boards"),
      },
    });
  });

  it("doesn't claim no connection ships a profile when it can't read the plugins", async () => {
    const { call } = await setupSpecs({ turnOn: false });
    getCachedPluginsOverview.mockReturnValue(undefined);

    const result = (await call("list_specs", {})) as {
      output: { noProcess: string };
    };

    expect(result.output.noProcess).toContain(
      "Turn on a process for this connection",
    );
    expect(result.output.noProcess).toContain("a connection's Process section");
  });

  /** A copy of the shipped profile, under its own id. */
  function copyOfProfile(id: string) {
    const base = processProfileSchema.parse(featurePbiTask);
    return {
      from: base.id,
      base,
      profile: { ...base, id, name: "My features" },
    };
  }

  const PLUGINS_UNREAD = "couldn't read the plugins in time";

  it("says it couldn't read the plugins in time instead of reading a shipped profile as off", async () => {
    const { call } = await setupSpecs();
    getCachedPluginsOverview.mockReturnValue(undefined);
    getPluginsOverview.mockResolvedValue(undefined);

    const result = await call("list_specs", {});

    expect(getPluginsOverview).toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: true,
      output: {
        specs: [],
        total: 0,
        pluginsUnread: expect.stringContaining(PLUGINS_UNREAD),
      },
    });
    const output = (result as { output: Record<string, unknown> }).output;
    expect(output.pluginsUnread).toContain("try again");
    expect(output).not.toHaveProperty("noProcess");
  });

  it("gives no partial list when a copy is on beside a shipped profile it couldn't read", async () => {
    const { call, localStore } = await setupSpecs();
    localStore.setProcessSettings("ado-1", {
      profileIds: ["copy:mine", "feature-pbi-task"],
      copies: [copyOfProfile("copy:mine")],
    });
    getCachedPluginsOverview.mockReturnValue(undefined);
    getPluginsOverview.mockResolvedValue(undefined);

    const result = await call("list_specs", {});

    expect(result).toMatchObject({
      ok: true,
      output: {
        specs: [],
        total: 0,
        pluginsUnread: expect.stringContaining(PLUGINS_UNREAD),
      },
    });
  });

  it("reads the specs from the copies alone without the plugins", async () => {
    const { call, localStore } = await setupSpecs({ turnOn: false });
    localStore.setProcessSettings("ado-1", {
      profileIds: ["copy:mine"],
      copies: [copyOfProfile("copy:mine")],
    });
    getCachedPluginsOverview.mockReturnValue(undefined);
    getPluginsOverview.mockResolvedValue(undefined);

    const result = await call("list_specs", {});

    expect(result).toMatchObject({
      ok: true,
      output: { total: 2, specs: [{ profile: "My features" }, {}] },
    });
    expect(
      (result as { output: Record<string, unknown> }).output,
    ).not.toHaveProperty("pluginsUnread");
  });

  it("refuses get_spec while it couldn't read the plugins", async () => {
    const { call } = await setupSpecs();
    getCachedPluginsOverview.mockReturnValue(undefined);
    getPluginsOverview.mockResolvedValue(undefined);

    const result = await call("get_spec", { item: "AB#100" });

    expect(result).toMatchObject({
      ok: false,
      error: expect.stringContaining(PLUGINS_UNREAD),
    });
  });

  it("doesn't claim in get_work_item that no process is on while it couldn't read the plugins", async () => {
    const { call } = await setupSpecs();
    getCachedPluginsOverview.mockReturnValue(undefined);
    getPluginsOverview.mockResolvedValue(undefined);

    const result = await call("get_work_item", { item: "AB#102" });

    expect(result).toMatchObject({
      ok: true,
      output: {
        title: "Email export",
        pluginsUnread: expect.stringContaining(PLUGINS_UNREAD),
      },
    });
    const output = (result as { output: Record<string, unknown> }).output;
    expect(output).not.toHaveProperty("noProcess");
    expect(output).not.toHaveProperty("spec");
  });

  it("reads a plain item without waiting for the plugins", async () => {
    const { call } = await setupSpecs({ turnOn: false });
    getCachedPluginsOverview.mockReturnValue(undefined);

    const result = await call("get_work_item", { item: "AB#102" });

    expect(getPluginsOverview).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: true,
      output: { title: "Email export" },
    });
    expect(
      (result as { output: Record<string, unknown> }).output,
    ).not.toHaveProperty("noProcess");
  });

  it("reads the spec of an item in it", async () => {
    const { call, idOf } = await setupSpecs();

    const result = await call("get_spec", { item: "AB#103" });

    expect(result).toMatchObject({
      ok: true,
      output: { spec: { workItemId: idOf("Invoice export") } },
    });
  });

  it("pages a spec's rows with a cursor", async () => {
    const { call } = await setupSpecs();

    const first = (await call("get_spec", { item: "AB#100", limit: 3 })) as {
      output: { rows: { title: string }[]; nextCursor?: string };
    };
    expect(first.output.rows).toHaveLength(3);
    const second = (await call("get_spec", {
      item: "AB#100",
      limit: 3,
      cursor: first.output.nextCursor,
    })) as { output: { rows: { title: string }[]; nextCursor?: string } };

    expect(second.output.rows.map((row) => row.title)).toEqual(["Old export"]);
    expect(second.output.nextCursor).toBeUndefined();
  });

  it("refuses a list_specs cursor once the list changed, though its spec is still there", async () => {
    const { call, localStore } = await setupSpecs();
    const first = (await call("list_specs", { limit: 1 })) as {
      output: { nextCursor?: string };
    };
    localStore.importSyncedWorkItems([
      adoItem("400", "Refunds", "Feature", "New"),
    ]);

    const result = await call("list_specs", {
      limit: 1,
      cursor: first.output.nextCursor,
    });

    expect(result).toMatchObject({
      ok: false,
      error: expect.stringContaining("call list_specs again without `cursor`"),
    });
  });

  it("refuses a get_spec cursor once the spec's order changed", async () => {
    const { call, localStore } = await setupSpecs();
    const first = (await call("get_spec", { item: "AB#100", limit: 2 })) as {
      output: { nextCursor?: string };
    };
    localStore.importSyncedWorkItems([
      adoItem("105", "Zip export", "Product Backlog Item", "New", {
        parentSourceId: "100",
      }),
    ]);

    const result = await call("get_spec", {
      item: "AB#100",
      limit: 2,
      cursor: first.output.nextCursor,
    });

    expect(result).toMatchObject({
      ok: false,
      error: expect.stringContaining("call get_spec again without `cursor`"),
    });
  });

  it("refuses a cursor the list no longer holds", async () => {
    const { call } = await setupSpecs();

    const result = await call("list_specs", { cursor: "gone" });

    expect(result).toMatchObject({
      ok: false,
      error: expect.stringContaining("without `cursor`"),
    });
  });

  it("refuses get_spec with the Backlog page's words while no process is on", async () => {
    const { call } = await setupSpecs({ turnOn: false });

    const result = await call("get_spec", { item: "AB#100" });

    expect(result).toMatchObject({
      ok: false,
      error: expect.stringContaining("Turn on a process for this connection"),
    });
  });

  it("refuses get_spec for an item outside every spec", async () => {
    const { call, localStore } = await setupSpecs();
    const loose = localStore.addWorkItem({ title: "Loose" });

    const result = await call("get_spec", { item: loose });

    expect(result).toMatchObject({
      ok: false,
      error: expect.stringContaining("list_specs"),
    });
  });

  it("gives get_work_item the item's With, spec and blockers", async () => {
    const { call, idOf } = await setupSpecs();

    const result = await call("get_work_item", { item: "AB#102" });

    expect(result).toMatchObject({
      ok: true,
      output: {
        title: "Email export",
        spec: {
          workItemId: idOf("Invoice export"),
          title: "Invoice export",
          label: "Feature",
          profile: "Feature → PBI → Task",
          level: "item",
        },
        with: { with: "agent", by: "rules" },
        needYou: 0,
        blocking: {
          tier: "last",
          blockers: [{ reference: "101", workItemId: idOf("Export CSV") }],
        },
      },
    });
    expect(
      (result as { output: Record<string, unknown> }).output,
    ).not.toHaveProperty("noProcess");
  });

  it("says in get_work_item that no process is on for the item's connection", async () => {
    const { call } = await setupSpecs({ turnOn: false });

    const result = await call("get_work_item", { item: "AB#102" });

    expect(result).toMatchObject({
      ok: true,
      output: {
        title: "Email export",
        noProcess: expect.stringContaining(
          "Turn on a process for this connection",
        ),
      },
    });
    const output = (result as { output: Record<string, unknown> }).output;
    expect(output).not.toHaveProperty("spec");
    expect(output).not.toHaveProperty("with");
  });

  it("caps the blockers it lists, and counts them all", async () => {
    const { call, localStore } = await setupSpecs();
    const blockers = Array.from({ length: 30 }, (_, at) => String(500 + at));
    localStore.importSyncedWorkItems([
      adoItem("105", "Many waits", "Product Backlog Item", "New", {
        parentSourceId: "100",
        blockedBy: blockers,
      }),
    ]);

    const result = (await call("get_work_item", { item: "AB#105" })) as {
      output: { blocking: { blockers: unknown[]; blockerCount: number } };
    };

    expect(result.output.blocking.blockers).toHaveLength(20);
    expect(result.output.blocking.blockerCount).toBe(30);
    expect(result.output.blocking.blockers[0]).toEqual({
      reference: "500",
      done: null,
    });
  });
});

describe("agents change who has an item (#1085)", () => {
  const featurePbiTask = {
    id: "feature-pbi-task",
    name: "Feature → PBI → Task",
    spec: { itemTypes: ["Feature"], showAs: "Feature" },
    levels: { subitemTypes: ["Task"] },
    with: [
      { when: { done: true }, with: "nobody" },
      // Research is an agent's, whoever claims it, as in Wayfinder.
      { when: { labels: ["research"] }, with: "agent" },
      { when: { labels: ["ready-for-human"] }, with: "you" },
      { when: { labels: ["ready-for-agent"] }, with: "agent" },
      {
        when: { itemTypes: ["Task"], assignee: "me", done: false },
        with: "you",
      },
    ],
    withChanges: {
      you: {
        addLabels: ["ready-for-human"],
        removeLabels: ["ready-for-agent"],
        assignee: "me",
      },
      agent: {
        addLabels: ["ready-for-agent"],
        removeLabels: ["ready-for-human"],
        assignee: "unchanged",
      },
      nobody: {
        removeLabels: ["ready-for-agent", "ready-for-human"],
        assignee: "unassigned",
      },
    },
    reasonMarker: "Needs you:",
    stateBuckets: { New: "notStarted", Active: "inProgress", Done: "done" },
  };

  /**
   * The overview with the Azure DevOps plugin shipping the profile, writing
   * labels and assignees, with `access` for agents on its connection.
   */
  function overview(
    access: "none" | "read" | "readWrite" = "readWrite",
    connector: Record<string, unknown> = {},
  ) {
    const built = pluginsOverview(access, {
      processProfiles: [featurePbiTask],
      labels: { write: true },
      assign: true,
      ...connector,
    });
    Object.assign(built.connectionGroups[0]!.connections[0]!, {
      backlogViewerAssignee: me,
    });
    return built;
  }

  function useOverview(built: ReturnType<typeof overview>) {
    getCachedPluginsOverview.mockReturnValue(built);
    fetchPluginsOverview.mockResolvedValue(built);
  }

  const adoItem = (
    sourceId: string,
    title: string,
    workItemType: string,
    extra: Record<string, unknown> = {},
  ) => ({
    id: `connector-${sourceId}`,
    source: "azure_devops",
    connectionId: "ado-1",
    connectionLabel: "Main connection",
    tenantLabel: "Contoso",
    sourceId,
    externalId: sourceId,
    sourceUrl: `https://dev.azure.com/contoso/Billing/_workitems/edit/${sourceId}`,
    title,
    projectName: "Billing",
    workItemType,
    state: "Active",
    selected: true,
    pushedAt: 1,
    labels: [],
    assignee: null,
    ...extra,
  });

  /**
   * A Feature "Invoice export" with a PBI "Export CSV" tagged
   * ready-for-agent and a PBI "Spike" tagged research; a lone PBI "Loose".
   */
  async function setupItems({
    turnOn = true,
    built = overview(),
  }: { turnOn?: boolean; built?: ReturnType<typeof overview> } = {}) {
    useOverview(built);
    const context = await setup();
    context.localStore.importSyncedWorkItems([
      adoItem("100", "Invoice export", "Feature"),
      adoItem("101", "Export CSV", "Product Backlog Item", {
        parentSourceId: "100",
        labels: [{ name: "ready-for-agent" }, { name: "billing" }],
        assignee: ana,
      }),
      adoItem("102", "Spike", "Product Backlog Item", {
        parentSourceId: "100",
        labels: [{ name: "research" }],
      }),
      adoItem("103", "Loose", "Product Backlog Item"),
    ]);
    canWriteToSource.mockReturnValue(true);
    if (turnOn) {
      context.localStore.setProcessSettings("ado-1", {
        profileIds: ["feature-pbi-task"],
      });
    }
    const idOf = (title: string) =>
      context.localStore
        .snapshot()
        .workItems.find((item) => item.title === title)!._id;
    const find = (title: string) =>
      context.localStore
        .snapshot()
        .workItems.find((item) => item.title === title)!;
    return { ...context, idOf, find };
  }

  beforeEach(() => {
    writeBacklogSettle.mockReset();
    writeBacklogSettle.mockResolvedValue({ revision: "8" });
    postItemComment.mockReset();
    postItemComment.mockImplementation(
      async (
        _plugin: string,
        _connection: string,
        request: { body: string },
      ) => ({
        comment: {
          id: "c1",
          author: me,
          body: request.body,
          createdAt: "2026-12-12T10:00:00Z",
        },
      }),
    );
    searchBacklogAssignees.mockReset();
    searchBacklogAssignees.mockResolvedValue({ people: [] });
    showUndoToast.mockClear();
  });

  describe("set_work_item_with", () => {
    it("puts the item with the user as the profile says, at once, and posts the marked reason", async () => {
      const { call, idOf, find } = await setupItems();

      const result = await call("set_work_item_with", {
        item: idOf("Export CSV"),
        with: "you",
        reason: "Which format do you want?",
      });

      expect(result).toMatchObject({
        ok: true,
        output: {
          workItemId: idOf("Export CSV"),
          undoToken: null,
          with: { with: "you", by: "rules" },
          labels: ["billing", "ready-for-human"],
          assignees: [{ id: "me", name: "Alex" }],
          trackerWrite: {
            outcome: "written",
            message: "Written to Azure DevOps, with the comment.",
          },
        },
        activity: {
          action: "Put a backlog item with you",
          objectId: idOf("Export CSV"),
        },
      });
      expect(writeBacklogSettle).toHaveBeenCalledExactlyOnceWith(
        "azure_devops",
        "ado-1",
        {
          sourceId: "101",
          addLabels: ["ready-for-human"],
          removeLabels: ["ready-for-agent"],
          assignee: "me",
        },
      );
      expect(postItemComment).toHaveBeenCalledExactlyOnceWith(
        "azure_devops",
        "ado-1",
        { sourceId: "101", body: "Needs you: Which format do you want?" },
        { agent: true },
      );
      expect(find("Export CSV").pendingSourceWrite).toBeUndefined();
      expect(offerUndo).not.toHaveBeenCalled();
      expect(showUndoToast).not.toHaveBeenCalled();
      const { mcpWritesOf } = await import("@/lib/mcp-writes");
      expect(mcpWritesOf(idOf("Export CSV"))).toEqual([
        expect.objectContaining({ changes: ["comment"] }),
        expect.objectContaining({
          changes: ["assignee", "labels"],
          client: "Claude Code",
        }),
      ]);
    });

    it("folds its writes into the tool call's one event, as the agent's", async () => {
      const { idOf, sink } = await setupItems();
      sink.events.length = 0;
      const { wideEvents } = await import("@/lib/wide-events");
      const { runAgentToolCall } =
        await import("@/features/agents/agent-tool-runner");

      // The process read and the access check await before the writes.
      await wideEvents.run(
        "agent_tool.call",
        { kind: "job", trigger: "agent" },
        (unit) =>
          runAgentToolCall(
            {
              requestId: "r1",
              tool: "set_work_item_with",
              input: { item: idOf("Export CSV"), with: "nobody" },
              client,
            },
            unit,
          ),
      );

      expect(sink.events).toContainEqual(
        expect.objectContaining({
          name: "agent_tool.call",
          trigger: "agent",
          outcome: "ok",
          agent_tool: { undo_offered: false },
          steps: ["backlog_item.write_to_source", "backlog_item.write_at_once"],
        }),
      );
    });

    it("keeps a reason that already starts with the marker as written", async () => {
      const { call, idOf } = await setupItems();

      await call("set_work_item_with", {
        item: idOf("Export CSV"),
        with: "you",
        reason: "Needs you: pick a format",
      });

      expect(postItemComment).toHaveBeenCalledWith(
        "azure_devops",
        "ado-1",
        { sourceId: "101", body: "Needs you: pick a format" },
        { agent: true },
      );
    });

    it("puts the item with nobody or an agent, writing only what changes", async () => {
      const { call, idOf, find } = await setupItems();

      expect(
        await call("set_work_item_with", {
          item: idOf("Export CSV"),
          with: "nobody",
        }),
      ).toMatchObject({
        ok: true,
        output: {
          with: { with: "nobody", by: "rules" },
          trackerWrite: { outcome: "written" },
        },
      });
      expect(writeBacklogSettle).toHaveBeenLastCalledWith(
        "azure_devops",
        "ado-1",
        { sourceId: "101", removeLabels: ["ready-for-agent"], assignee: null },
      );
      expect(find("Export CSV").assignee).toBeNull();

      expect(
        await call("set_work_item_with", {
          item: idOf("Export CSV"),
          with: "agent",
        }),
      ).toMatchObject({
        ok: true,
        output: { with: { with: "agent", by: "rules" } },
      });
      expect(writeBacklogSettle).toHaveBeenLastCalledWith(
        "azure_devops",
        "ado-1",
        { sourceId: "101", addLabels: ["ready-for-agent"] },
      );
      expect(postItemComment).not.toHaveBeenCalled();
    });

    it("writes nothing for an item already with whom it asks", async () => {
      const { call, idOf } = await setupItems();

      const result = await call("set_work_item_with", {
        item: idOf("Export CSV"),
        with: "agent",
      });

      expect(result).toMatchObject({
        ok: true,
        output: { with: { with: "agent" } },
      });
      expect(
        (result as { output: Record<string, unknown> }).output.trackerWrite,
      ).toBeUndefined();
      expect(writeBacklogSettle).not.toHaveBeenCalled();
    });

    it("holds the write and the reason when editing work items is off, and says the tracker is unchanged", async () => {
      const { call, idOf, find } = await setupItems();
      const { AppApiError } = await import("@/lib/app-api");
      writeBacklogSettle.mockRejectedValue(
        new AppApiError("Editing work items is off.", 403, "editWorkItems"),
      );

      const result = await call("set_work_item_with", {
        item: idOf("Export CSV"),
        with: "you",
        reason: "Which format?",
      });

      expect(result).toMatchObject({
        ok: true,
        output: {
          trackerWrite: {
            outcome: "held",
            message:
              'Held for Sync review, with the comment: editing work items is off on the "Main connection" connection, so Azure DevOps is unchanged.',
          },
        },
      });
      expect(postItemComment).not.toHaveBeenCalled();
      expect(find("Export CSV").pendingSourceWrite).toMatchObject({
        addLabels: ["ready-for-human"],
        heldAt: expect.any(Number),
      });
    });

    it("posts no comment when the tracker refuses the write, and says so", async () => {
      const { call, idOf } = await setupItems();
      writeBacklogSettle.mockRejectedValue(new Error("The server is down."));

      const result = await call("set_work_item_with", {
        item: idOf("Export CSV"),
        with: "you",
        reason: "Which format?",
      });

      expect(result).toMatchObject({
        ok: true,
        output: {
          trackerWrite: {
            outcome: "failed",
            message: expect.stringMatching(
              /^Not written to Azure DevOps: .*The server is down\..* The comment wasn't posted\.$/,
            ),
          },
        },
      });
      expect(writeBacklogSettle).toHaveBeenCalledOnce();
      expect(postItemComment).not.toHaveBeenCalled();
    });

    it("refuses when a sync changes the item's labels between its plan and its write", async () => {
      const { call, idOf, find, localStore } = await setupItems();
      const built = overview();
      // The access check is the first await after the plan: a sync lands
      // while it reads the plugin settings.
      fetchPluginsOverview.mockImplementation(async () => {
        localStore.importSyncedWorkItems([
          adoItem("101", "Export CSV", "Product Backlog Item", {
            parentSourceId: "100",
            labels: [{ name: "ready-for-human" }, { name: "billing" }],
            assignee: ana,
          }),
        ]);
        return built;
      });

      expect(
        await call("set_work_item_with", {
          item: idOf("Export CSV"),
          with: "nobody",
        }),
      ).toEqual({
        requestId: expect.any(String),
        ok: false,
        error:
          "The item changed while Ajour prepared the write. Read it again with get_work_item.",
      });
      expect(writeBacklogSettle).not.toHaveBeenCalled();
      expect(find("Export CSV")).toMatchObject({
        labels: [{ name: "ready-for-human" }, { name: "billing" }],
        assignee: ana,
      });
      expect(find("Export CSV").pendingSourceWrite).toBeUndefined();
    });

    it.each([
      [
        "with you and no reason",
        { with: "you" },
        "Give a reason with you: the user reads it in Needs you, so they know what you ask.",
      ],
      [
        "a reason with an agent",
        { with: "agent", reason: "Go" },
        "A reason goes with you only. Post anything else with post_work_item_comment.",
      ],
    ])("refuses %s, changing nothing", async (_case, input, error) => {
      const { call, idOf } = await setupItems();

      expect(
        await call("set_work_item_with", {
          item: idOf("Export CSV"),
          ...input,
        }),
      ).toEqual({ requestId: expect.any(String), ok: false, error });
      expect(writeBacklogSettle).not.toHaveBeenCalled();
    });

    it("refuses when the profile's rules would leave the item with someone else", async () => {
      const { call, idOf } = await setupItems();

      expect(
        await call("set_work_item_with", {
          item: idOf("Spike"),
          with: "you",
          reason: "Look",
        }),
      ).toMatchObject({
        ok: false,
        error:
          "Feature → PBI → Task can't put this item with you: its rules would leave it with an agent.",
      });
      expect(writeBacklogSettle).not.toHaveBeenCalled();
      expect(postItemComment).not.toHaveBeenCalled();
    });

    it("refuses with no profile on, outside every spec, and while the plugins can't be read", async () => {
      const off = await setupItems({ turnOn: false });
      expect(
        await off.call("set_work_item_with", {
          item: off.idOf("Export CSV"),
          with: "agent",
        }),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining("Turn on a process for this connection"),
      });

      const on = await setupItems();
      expect(
        await on.call("set_work_item_with", {
          item: on.idOf("Loose"),
          with: "agent",
        }),
      ).toMatchObject({
        ok: false,
        error:
          "This item is in no spec, so no process profile says who has it.",
      });

      getCachedPluginsOverview.mockReturnValue(null);
      expect(
        await on.call("set_work_item_with", {
          item: on.idOf("Export CSV"),
          with: "nobody",
        }),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining(
          "Ajour couldn't read the plugins in time",
        ),
      });
      expect(writeBacklogSettle).not.toHaveBeenCalled();
    });

    it("refuses what the plugin can't write, and a reason where it has no comments", async () => {
      const noLabels = await setupItems({
        built: overview("readWrite", { labels: {} }),
      });
      expect(
        await noLabels.call("set_work_item_with", {
          item: noLabels.idOf("Export CSV"),
          with: "nobody",
        }),
      ).toMatchObject({ ok: false, error: "Azure DevOps can't write labels." });

      const noComments = await setupItems({
        built: overview("readWrite", { comments: undefined }),
      });
      expect(
        await noComments.call("set_work_item_with", {
          item: noComments.idOf("Export CSV"),
          with: "you",
          reason: "Look",
        }),
      ).toMatchObject({
        ok: false,
        error:
          "Azure DevOps doesn't take comments from Ajour, so Ajour can't post your reason. Ask the user in your reply instead.",
      });
      expect(writeBacklogSettle).not.toHaveBeenCalled();
    });

    it("refuses without Read and write agent access, changing nothing", async () => {
      const { call, idOf, find } = await setupItems();
      fetchPluginsOverview.mockResolvedValue(overview("read"));
      const before = find("Export CSV");

      expect(
        await call("set_work_item_with", {
          item: idOf("Export CSV"),
          with: "nobody",
        }),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining(
          "The user hasn't allowed agents to write to Azure DevOps",
        ),
      });
      expect(find("Export CSV")).toEqual(before);
    });
  });

  describe("settle_work_item's priority, assignee and hand-back (#1168)", () => {
    /** Two PBIs of the Feature with the user by their ready-for-human label. */
    async function setupWithYou() {
      const context = await setupItems();
      context.localStore.importSyncedWorkItems(
        ["104", "105"].map((sourceId, at) =>
          adoItem(sourceId, `Ask ${"AB"[at]}`, "Product Backlog Item", {
            parentSourceId: "100",
            labels: [{ name: "ready-for-human" }],
            assignee: ana,
          }),
        ),
      );
      return context;
    }

    it("replies and hands back in one call, writing the same change as the Settle dialog", async () => {
      const { call, idOf, find, localStore } = await setupWithYou();
      const { states } = await listBacklogSettleStates();
      // The user settles Ask A in the dialog: Resolved, High, assigned to
      // themselves, with the hand-back chip on.
      const { settleBacklogItemWithUndo } =
        await import("@/features/backlog/settle-dialog");
      const { sendSourceWritesNow } =
        await import("@/features/backlog/backlog-source-writes");
      await settleBacklogItemWithUndo(
        find("Ask A"),
        { state: { name: "Resolved", done: false }, priority: 2, assignee: me },
        undefined,
        "ask",
        false,
        true,
        states,
      );
      const [dialogToken] = offerUndo.mock.calls.at(-1)!;
      localStore.writeSourceAtOnce(dialogToken, [idOf("Ask A")]);
      await sendSourceWritesNow([idOf("Ask A")]);
      const [, , dialogWrite] = writeBacklogSettle.mock.calls.at(-1)!;
      writeBacklogSettle.mockClear();
      offerUndo.mockClear();

      const result = await call("settle_work_item", {
        item: idOf("Ask B"),
        sourceState: "Resolved",
        priority: 2,
        assigneeId: "me",
        comment: "CSV, please.",
      });

      expect(result).toMatchObject({
        ok: true,
        output: {
          status: "settled",
          undoToken: null,
          handBack: { outcome: "handedBack" },
          trackerWrite: {
            outcome: "written",
            message: "Written to Azure DevOps, with the comment.",
          },
        },
        activity: { action: "Settled and handed back a backlog item" },
      });
      const [, , agentWrite] = writeBacklogSettle.mock.calls.at(-1)!;
      expect(agentWrite).toEqual({ ...dialogWrite, sourceId: "105" });
      expect(agentWrite).toMatchObject({
        state: "Resolved",
        addLabels: ["ready-for-agent"],
        removeLabels: ["ready-for-human"],
        assignee: "me",
      });
      expect(postItemComment).toHaveBeenCalledExactlyOnceWith(
        "azure_devops",
        "ado-1",
        { sourceId: "105", body: "CSV, please." },
        { agent: true },
      );
      expect(offerUndo).not.toHaveBeenCalled();
    });

    it("settles without the hand-back when handBack is false, as the dialog's chip does", async () => {
      const { call, idOf } = await setupWithYou();

      const result = await call("settle_work_item", {
        item: idOf("Ask B"),
        sourceState: "Resolved",
        handBack: false,
      });

      expect(result).toMatchObject({
        ok: true,
        activity: { action: "Settled a backlog item" },
      });
      expect(result.ok && result.output).not.toHaveProperty("handBack");
      expect(writeBacklogSettle).toHaveBeenCalledExactlyOnceWith(
        "azure_devops",
        "ado-1",
        { sourceId: "105", state: "Resolved" },
      );
    });

    it("settles in Ajour and says why it didn't hand back when the item's plugin can't write", async () => {
      const { call, idOf } = await setupWithYou();
      canWriteToSource.mockReturnValue(false);

      expect(
        await call("settle_work_item", { item: idOf("Ask B") }),
      ).toMatchObject({
        ok: true,
        output: {
          status: "settled",
          undoToken: expect.any(String),
          handBack: {
            outcome: "refused",
            reason: "Its plugin can't write to the source now.",
          },
        },
      });
      expect(writeBacklogSettle).not.toHaveBeenCalled();
    });

    it("refuses a priority or an assignee on an item that settles in Ajour only, changing nothing", async () => {
      const { call, localStore } = await setupWithYou();
      const manualId = localStore.addWorkItem({ title: "Manual" });
      // A manual item has no source to write to.
      canWriteToSource.mockReturnValue(false);

      for (const extra of [{ priority: 1 }, { assigneeId: "me" }]) {
        expect(
          await call("settle_work_item", { item: manualId, ...extra }),
        ).toMatchObject({
          ok: false,
          error:
            "This item settles in Ajour only, so no priority or assignee goes with it. Change its priority with edit_work_item.",
        });
      }
      expect(
        localStore.snapshot().workItems.find((item) => item._id === manualId),
      ).toMatchObject({ status: "active" });
    });

    it("refuses an assignee when the item's plugin can't write assignees", async () => {
      const { call, idOf } = await setupWithYou();
      useOverview(overview("readWrite", { assign: false }));

      expect(
        await call("settle_work_item", {
          item: idOf("Ask B"),
          sourceState: "Resolved",
          assigneeId: "me",
        }),
      ).toMatchObject({
        ok: false,
        error: "Azure DevOps can't write assignees.",
      });
      expect(writeBacklogSettle).not.toHaveBeenCalled();
    });
  });

  describe("assign_work_item", () => {
    it("assigns the user with me, at once", async () => {
      const { call, idOf } = await setupItems();

      expect(
        await call("assign_work_item", { item: idOf("Spike"), person: "me" }),
      ).toMatchObject({
        ok: true,
        output: {
          undoToken: null,
          assignees: [{ id: "me", name: "Alex" }],
          trackerWrite: { outcome: "written" },
        },
        activity: { action: "Assigned a backlog item" },
      });
      expect(writeBacklogSettle).toHaveBeenCalledExactlyOnceWith(
        "azure_devops",
        "ado-1",
        { sourceId: "102", assignee: "me" },
      );
    });

    it("finds a person by name among those the tracker can assign", async () => {
      const { call, idOf } = await setupItems();
      const sam = { id: "sam@contoso.com", displayName: "Sam Lee" };
      searchBacklogAssignees.mockResolvedValue({ people: [sam, ana] });

      expect(
        await call("assign_work_item", {
          item: idOf("Spike"),
          person: "sam lee",
        }),
      ).toMatchObject({
        ok: true,
        output: { assignees: [{ id: "sam@contoso.com", name: "Sam Lee" }] },
      });
      expect(searchBacklogAssignees).toHaveBeenCalledWith(
        "azure_devops",
        "ado-1",
        { sourceId: "102", query: "sam lee", limit: 20 },
      );
      expect(writeBacklogSettle).toHaveBeenCalledWith("azure_devops", "ado-1", {
        sourceId: "102",
        assignee: "sam@contoso.com",
      });
    });

    it("refuses a person it can't name exactly, offering whom it found", async () => {
      const { call, idOf } = await setupItems();
      searchBacklogAssignees.mockResolvedValue({
        people: [
          { id: "sam1", displayName: "Sam Lee" },
          { id: "sam2", displayName: "Sam Leroy" },
        ],
      });

      expect(
        await call("assign_work_item", { item: idOf("Spike"), person: "Sam" }),
      ).toMatchObject({
        ok: false,
        error:
          'No one Azure DevOps can assign is exactly "Sam". Call again with one of: Sam Lee (sam1), Sam Leroy (sam2).',
      });
      expect(writeBacklogSettle).not.toHaveBeenCalled();
    });

    it("refuses a name two people Ajour knows share, offering their ids", async () => {
      const { call, idOf, localStore } = await setupItems();
      localStore.setProcessSettings("ado-1", {
        profileIds: ["feature-pbi-task"],
        agentAccounts: [
          { id: "bot1", displayName: "Builder" },
          { id: "bot2", displayName: "Builder" },
        ],
      });

      expect(
        await call("assign_work_item", {
          item: idOf("Spike"),
          person: "Builder",
        }),
      ).toMatchObject({
        ok: false,
        error:
          'More than one person Azure DevOps can assign is "Builder". Call again with one of their ids: Builder (bot1), Builder (bot2).',
      });
      expect(writeBacklogSettle).not.toHaveBeenCalled();
    });

    it("unassigns with null, and says who has the item now", async () => {
      const { call, idOf, find } = await setupItems();

      expect(
        await call("assign_work_item", {
          item: idOf("Export CSV"),
          person: null,
        }),
      ).toMatchObject({
        ok: true,
        output: {
          assignees: [],
          with: { with: "agent", by: "rules" },
          trackerWrite: { outcome: "written" },
        },
      });
      expect(find("Export CSV").assignee).toBeNull();
    });

    it("refuses on a plugin that doesn't write assignees", async () => {
      const { call, idOf } = await setupItems({
        built: overview("readWrite", { assign: undefined }),
      });

      expect(
        await call("assign_work_item", { item: idOf("Spike"), person: "me" }),
      ).toMatchObject({
        ok: false,
        error: "Azure DevOps can't write assignees.",
      });
    });

    it("refuses without Read and write agent access, changing nothing", async () => {
      const { call, idOf, find } = await setupItems();
      fetchPluginsOverview.mockResolvedValue(overview("read"));
      const before = find("Spike");

      expect(
        await call("assign_work_item", { item: idOf("Spike"), person: "me" }),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining(
          "The user hasn't allowed agents to write to Azure DevOps",
        ),
      });
      expect(find("Spike")).toEqual(before);
      expect(writeBacklogSettle).not.toHaveBeenCalled();
    });

    it("holds the assignee when editing work items is off, and says the tracker is unchanged", async () => {
      const { call, idOf } = await setupItems();
      const { AppApiError } = await import("@/lib/app-api");
      writeBacklogSettle.mockRejectedValue(
        new AppApiError("Editing work items is off.", 403, "editWorkItems"),
      );

      expect(
        await call("assign_work_item", { item: idOf("Spike"), person: "me" }),
      ).toMatchObject({
        ok: true,
        output: {
          trackerWrite: {
            outcome: "held",
            message: expect.stringContaining("Azure DevOps is unchanged"),
          },
        },
      });
    });
  });

  describe("set_work_item_labels", () => {
    it("adds and removes labels at once, and says who has the item now", async () => {
      const { call, idOf } = await setupItems();

      expect(
        await call("set_work_item_labels", {
          item: idOf("Export CSV"),
          add: ["ready-for-human"],
          remove: ["ready-for-agent"],
        }),
      ).toMatchObject({
        ok: true,
        output: {
          labels: ["billing", "ready-for-human"],
          with: { with: "you", by: "rules" },
          trackerWrite: { outcome: "written" },
        },
        activity: { action: "Changed a backlog item's labels" },
      });
      expect(writeBacklogSettle).toHaveBeenCalledExactlyOnceWith(
        "azure_devops",
        "ado-1",
        {
          sourceId: "101",
          addLabels: ["ready-for-human"],
          removeLabels: ["ready-for-agent"],
        },
      );
    });

    it("works with no process profile on", async () => {
      const { call, idOf } = await setupItems({ turnOn: false });

      const result = await call("set_work_item_labels", {
        item: idOf("Loose"),
        add: ["bug"],
      });

      expect(result).toMatchObject({
        ok: true,
        output: { labels: ["bug"], trackerWrite: { outcome: "written" } },
      });
      expect(
        (result as { output: Record<string, unknown> }).output.with,
      ).toBeUndefined();
    });

    it("writes nothing for labels the item already has or lacks", async () => {
      const { call, idOf } = await setupItems();

      const result = await call("set_work_item_labels", {
        item: idOf("Export CSV"),
        add: ["billing"],
        remove: ["urgent"],
      });

      expect(result).toMatchObject({ ok: true });
      expect(
        (result as { output: Record<string, unknown> }).output.trackerWrite,
      ).toBeUndefined();
      expect(writeBacklogSettle).not.toHaveBeenCalled();
    });

    it.each([
      [{}, "Name at least one label to add or remove."],
      [
        { add: ["bug"], remove: ["bug"] },
        "A label can't be both added and removed: bug.",
      ],
      [
        { add: ["Bug", "BUG"], remove: ["bug"] },
        "A label can't be both added and removed: Bug.",
      ],
    ])("refuses %j", async (input, error) => {
      const { call, idOf } = await setupItems();

      expect(
        await call("set_work_item_labels", {
          item: idOf("Export CSV"),
          ...input,
        }),
      ).toMatchObject({ ok: false, error });
    });

    it("refuses without Read and write agent access, changing nothing", async () => {
      const { call, idOf, find } = await setupItems();
      fetchPluginsOverview.mockResolvedValue(overview("read"));
      const before = find("Export CSV");

      expect(
        await call("set_work_item_labels", {
          item: idOf("Export CSV"),
          add: ["bug"],
        }),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining(
          "The user hasn't allowed agents to write to Azure DevOps",
        ),
      });
      expect(find("Export CSV")).toEqual(before);
      expect(writeBacklogSettle).not.toHaveBeenCalled();
    });

    it("sends nothing when it changes nothing on an item that holds the user's write", async () => {
      const { call, idOf, find, localStore } = await setupItems();
      // The user's level change, held for Sync review: past its Undo window.
      localStore.updateWorkItemWithUndo(
        idOf("Export CSV"),
        { priority: 3 },
        undefined,
        { writesToSource: true },
      );
      localStore.holdSourceWrite(idOf("Export CSV"));
      const held = find("Export CSV").pendingSourceWrite;

      const result = await call("set_work_item_labels", {
        item: idOf("Export CSV"),
        add: ["billing"],
      });

      expect(result).toMatchObject({ ok: true });
      expect(
        (result as { output: Record<string, unknown> }).output.trackerWrite,
      ).toBeUndefined();
      expect(writeBacklogSettle).not.toHaveBeenCalled();
      expect(find("Export CSV").pendingSourceWrite).toEqual(held);
    });

    it("refuses while the user's own change waits in its Undo window, each tool, sending nothing", async () => {
      const { call, idOf, find, localStore } = await setupItems();
      const item = idOf("Export CSV");
      // The user's level change, whose write waits for its Undo toast.
      localStore.updateWorkItemWithUndo(item, { priority: 3 }, undefined, {
        writesToSource: true,
      });
      const waiting = find("Export CSV").pendingSourceWrite;

      for (const [tool, input] of [
        ["set_work_item_with", { item, with: "nobody" }],
        ["assign_work_item", { item, person: "me" }],
        ["set_work_item_labels", { item, add: ["bug"] }],
      ] as const) {
        expect(await call(tool, input)).toMatchObject({
          ok: false,
          error:
            "The user's last change to this item is still in its Undo window, so Ajour can't write to Azure DevOps yet. Try again in a few seconds.",
        });
      }
      expect(writeBacklogSettle).not.toHaveBeenCalled();
      expect(find("Export CSV")).toMatchObject({
        labels: [{ name: "ready-for-agent" }, { name: "billing" }],
        assignee: ana,
        pendingSourceWrite: waiting,
      });
    });

    it("refuses on a done item, each tool, changing nothing", async () => {
      const { call, idOf, find, localStore } = await setupItems();
      localStore.archiveWorkItem(idOf("Export CSV"));
      const item = idOf("Export CSV");
      const error =
        "This item is done in Ajour, so Ajour doesn't change it in Azure DevOps.";

      for (const [tool, input] of [
        ["set_work_item_with", { item, with: "nobody" }],
        ["assign_work_item", { item, person: "me" }],
        ["set_work_item_labels", { item, add: ["bug"] }],
      ] as const) {
        expect(await call(tool, input)).toMatchObject({ ok: false, error });
      }
      expect(find("Export CSV").pendingSourceWrite).toBeUndefined();
      expect(writeBacklogSettle).not.toHaveBeenCalled();
      expect(postItemComment).not.toHaveBeenCalled();
    });

    it("refuses on a plugin that doesn't write labels, and on a manual item", async () => {
      const { call, idOf, localStore } = await setupItems({
        built: overview("readWrite", { labels: {} }),
      });
      expect(
        await call("set_work_item_labels", {
          item: idOf("Export CSV"),
          add: ["bug"],
        }),
      ).toMatchObject({ ok: false, error: "Azure DevOps can't write labels." });

      localStore.addWorkItem({ title: "Mine" });
      expect(
        await call("set_work_item_labels", {
          item: idOf("Mine"),
          add: ["bug"],
        }),
      ).toMatchObject({
        ok: false,
        error:
          "This item is only in Ajour, so it has no tracker to write labels to.",
      });
    });
  });

  describe("set_blockers (#1093)", () => {
    const url = (sourceId: string) =>
      `https://dev.azure.com/contoso/Billing/_workitems/edit/${sourceId}`;

    /** The items of setupItems, with "Export CSV" blocked by "Loose" and an item Ajour doesn't hold (999). */
    async function setupBlockers(
      built = overview("readWrite", { blockers: { write: true } }),
    ) {
      const context = await setupItems({ built });
      context.localStore.importSyncedWorkItems([
        adoItem("101", "Export CSV", "Product Backlog Item", {
          parentSourceId: "100",
          labels: [{ name: "ready-for-agent" }, { name: "billing" }],
          assignee: ana,
          blockedBy: ["103", "999"],
        }),
        adoItem("201", "Elsewhere", "Product Backlog Item", {
          connectionId: "ado-2",
          connectionLabel: "Other connection",
        }),
      ]);
      return context;
    }

    it("links and unlinks blockers at once, by any item reference, and says what blocks the item now", async () => {
      const { call, idOf, find } = await setupBlockers();

      expect(
        await call("set_blockers", {
          item: idOf("Export CSV"),
          add: [url("102")],
          remove: [idOf("Loose"), "999"],
        }),
      ).toMatchObject({
        ok: true,
        output: {
          blockedBy: [
            {
              reference: "102",
              workItemId: idOf("Spike"),
              title: "Spike",
              sourceUrl: url("102"),
            },
          ],
          trackerWrite: { outcome: "written" },
          undoToken: null,
        },
        activity: { action: "Changed what blocks a backlog item" },
      });
      expect(writeBacklogSettle).toHaveBeenCalledExactlyOnceWith(
        "azure_devops",
        "ado-1",
        {
          sourceId: "101",
          addBlockedBy: ["102"],
          removeBlockedBy: ["103", "999"],
        },
      );
      expect(find("Export CSV").blockedBy).toEqual(["102"]);
      expect(showUndoToast).not.toHaveBeenCalled();
      const { mcpWritesOf } = await import("@/lib/mcp-writes");
      expect(mcpWritesOf(idOf("Export CSV"))).toEqual([
        expect.objectContaining({ changes: ["blockers"] }),
      ]);
    });

    it("holds the links when editing work items is off, and says the tracker is unchanged", async () => {
      const { call, idOf, find } = await setupBlockers();
      const { AppApiError } = await import("@/lib/app-api");
      writeBacklogSettle.mockRejectedValue(
        new AppApiError("Editing work items is off.", 403, "editWorkItems"),
      );

      expect(
        await call("set_blockers", {
          item: idOf("Export CSV"),
          add: [idOf("Spike")],
        }),
      ).toMatchObject({
        ok: true,
        output: {
          trackerWrite: {
            outcome: "held",
            message: expect.stringContaining("Azure DevOps is unchanged"),
          },
        },
      });
      expect(find("Export CSV").pendingSourceWrite).toMatchObject({
        addBlockedBy: ["102"],
        heldAt: expect.any(Number),
      });
    });

    it("sends an unlink Ajour's copy doesn't show, so the tracker's own read decides", async () => {
      const { call, idOf } = await setupBlockers();

      expect(
        await call("set_blockers", {
          item: idOf("Export CSV"),
          remove: [idOf("Spike")],
        }),
      ).toMatchObject({
        ok: true,
        output: { trackerWrite: { outcome: "written" } },
      });
      expect(writeBacklogSettle).toHaveBeenCalledExactlyOnceWith(
        "azure_devops",
        "ado-1",
        { sourceId: "101", removeBlockedBy: ["102"] },
      );
    });

    it("refreshes an unknown blocker once, and refuses with the source's reason", async () => {
      // One connection only, so the reference alone names where to look.
      const { call, idOf } = await setupItems({
        built: overview("readWrite", { blockers: { write: true } }),
      });
      syncBacklogConnection.mockRejectedValue(
        new Error("The source did not return this item."),
      );

      expect(
        await call("set_blockers", {
          item: idOf("Export CSV"),
          add: [url("998")],
        }),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining("The source did not return this item."),
      });
      expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
      expect(writeBacklogSettle).not.toHaveBeenCalled();
    });

    it("refuses when agent access turns off while a blocker refreshes", async () => {
      const { call, idOf, find } = await setupBlockers();
      syncBacklogConnection.mockImplementation(async () => {
        // The user sets Agent access to Read while Ajour reads the blocker.
        fetchPluginsOverview.mockResolvedValue(
          overview("read", { blockers: { write: true } }),
        );
        const { localStore } = await import("@/lib/local-store");
        localStore.importSyncedWorkItems([
          adoItem("104", "Fresh", "Product Backlog Item"),
        ]);
        return {};
      });

      expect(
        await call("set_blockers", {
          item: idOf("Export CSV"),
          add: [url("104")],
        }),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining(
          "The user hasn't allowed agents to write to Azure DevOps",
        ),
      });
      expect(writeBacklogSettle).not.toHaveBeenCalled();
      expect(find("Export CSV").pendingSourceWrite).toBeUndefined();
    });

    it("refuses a blocker on another connection, changing nothing", async () => {
      const { call, idOf, find } = await setupBlockers();
      const before = find("Export CSV");

      expect(
        await call("set_blockers", {
          item: idOf("Export CSV"),
          add: [idOf("Spike"), idOf("Elsewhere")],
        }),
      ).toMatchObject({
        ok: false,
        error:
          'Blocking links stay within one connection: "Elsewhere" is on "Other connection", and the item is on "Main connection".',
      });
      expect(find("Export CSV")).toEqual(before);
      expect(writeBacklogSettle).not.toHaveBeenCalled();
    });

    it.each([
      [{}, "Name at least one blocker to add or remove."],
      [{ add: ["self"] }, "An item can't block itself."],
      [
        { add: ["spike"], remove: ["spike"] },
        `A blocker can't be both added and removed: "Spike".`,
      ],
    ])("refuses %j", async (input, error) => {
      const { call, idOf } = await setupBlockers();
      const named = (refs: string[] | undefined) =>
        refs?.map((ref) =>
          ref === "self" ? idOf("Export CSV") : idOf("Spike"),
        );

      expect(
        await call("set_blockers", {
          item: idOf("Export CSV"),
          ...("add" in input ? { add: named(input.add) } : {}),
          ...("remove" in input ? { remove: named(input.remove) } : {}),
        }),
      ).toMatchObject({ ok: false, error });
      expect(writeBacklogSettle).not.toHaveBeenCalled();
    });

    it("refuses without Read and write agent access, changing nothing", async () => {
      const { call, idOf, find } = await setupBlockers();
      fetchPluginsOverview.mockResolvedValue(
        overview("read", { blockers: { write: true } }),
      );
      const before = find("Export CSV");

      expect(
        await call("set_blockers", {
          item: idOf("Export CSV"),
          add: [idOf("Spike")],
        }),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining(
          "The user hasn't allowed agents to write to Azure DevOps",
        ),
      });
      expect(find("Export CSV")).toEqual(before);
    });

    it("sends an unlink made while the link is on its way after it, so the link doesn't come back", async () => {
      const { call, idOf, find } = await setupBlockers();
      let land: (value: unknown) => void = () => {};
      writeBacklogSettle.mockImplementationOnce(
        () => new Promise((resolve) => (land = resolve)),
      );

      const linking = call("set_blockers", {
        item: idOf("Export CSV"),
        add: [idOf("Spike")],
      });
      await vi.waitFor(() => expect(writeBacklogSettle).toHaveBeenCalled());
      const unlinking = call("set_blockers", {
        item: idOf("Export CSV"),
        remove: [idOf("Spike")],
      });
      // The unlink waits as the next write while the link is on its way.
      await vi.waitFor(() =>
        expect(find("Export CSV").pendingSourceWrite).toMatchObject({
          removeBlockedBy: ["102"],
        }),
      );
      expect(
        find("Export CSV").pendingSourceWrite?.addBlockedBy,
      ).toBeUndefined();
      land({ revision: "9" });
      await Promise.all([linking, unlinking]);

      expect(writeBacklogSettle).toHaveBeenCalledTimes(2);
      expect(writeBacklogSettle).toHaveBeenLastCalledWith(
        "azure_devops",
        "ado-1",
        { sourceId: "101", removeBlockedBy: ["102"] },
      );
      expect(find("Export CSV")).toMatchObject({
        blockedBy: ["103", "999"],
        pendingSourceWrite: undefined,
      });
    });

    it("sends again a link that failed on its way while a later change waited", async () => {
      const { call, idOf, find } = await setupBlockers();
      let fail: (error: Error) => void = () => {};
      writeBacklogSettle.mockImplementationOnce(
        () => new Promise((_, reject) => (fail = reject)),
      );

      const linking = call("set_blockers", {
        item: idOf("Export CSV"),
        add: [idOf("Spike")],
      });
      await vi.waitFor(() => expect(writeBacklogSettle).toHaveBeenCalled());
      const later = call("set_blockers", {
        item: idOf("Export CSV"),
        add: [idOf("Invoice export")],
      });
      // The saved write keeps the link on its way until the tracker answers.
      await vi.waitFor(() =>
        expect(find("Export CSV").pendingSourceWrite).toMatchObject({
          addBlockedBy: ["102", "100"],
        }),
      );
      fail(new Error("The connection dropped."));
      await Promise.all([linking, later]);

      expect(writeBacklogSettle).toHaveBeenLastCalledWith(
        "azure_devops",
        "ado-1",
        { sourceId: "101", addBlockedBy: ["102", "100"] },
      );
    });

    it("says an earlier change waits in Sync review when editing is on but the item's write is held", async () => {
      const { call, idOf, find } = await setupBlockers();
      const { AppApiError } = await import("@/lib/app-api");
      writeBacklogSettle.mockRejectedValueOnce(
        new AppApiError("Editing work items is off.", 403, "editWorkItems"),
      );
      await call("set_blockers", {
        item: idOf("Export CSV"),
        add: [idOf("Spike")],
      });

      // The user turned editing on, but hasn't sent the held link.
      expect(
        await call("set_blockers", {
          item: idOf("Export CSV"),
          add: [idOf("Invoice export")],
        }),
      ).toMatchObject({
        ok: true,
        output: {
          trackerWrite: {
            outcome: "held",
            message:
              "Held for Sync review: an earlier change to the item waits there for the user's approval, so Azure DevOps is unchanged.",
          },
        },
      });
      expect(writeBacklogSettle).toHaveBeenCalledTimes(1);
      expect(find("Export CSV").pendingSourceWrite).toMatchObject({
        heldAt: expect.any(Number),
        addBlockedBy: ["102", "100"],
      });
    });

    it("refuses a change that would take the held write past 100 links, keeping the hold", async () => {
      const { call, idOf, find, localStore } = await setupBlockers();
      const many = Array.from({ length: 100 }, (_, index) => `x${index}`);
      localStore.importSyncedWorkItems([
        adoItem("101", "Export CSV", "Product Backlog Item", {
          parentSourceId: "100",
          blockedBy: [...many, "103"],
        }),
      ]);
      const { AppApiError } = await import("@/lib/app-api");
      writeBacklogSettle.mockRejectedValueOnce(
        new AppApiError("Editing work items is off.", 403, "editWorkItems"),
      );
      await call("set_blockers", { item: idOf("Export CSV"), remove: many });
      const held = find("Export CSV").pendingSourceWrite;
      expect(held).toMatchObject({ heldAt: expect.any(Number) });

      expect(
        await call("set_blockers", {
          item: idOf("Export CSV"),
          remove: [idOf("Loose")],
        }),
      ).toMatchObject({
        ok: false,
        error:
          "One write to Azure DevOps sends at most 100 blocking links each way, and this change would take the item's waiting write past that. Nothing changed: the user can send or discard the waiting change in Sync review first.",
      });
      expect(find("Export CSV").pendingSourceWrite).toEqual(held);
      expect(writeBacklogSettle).toHaveBeenCalledTimes(1);
    });

    it("refuses AB# on a GitHub issue, even where an issue has that number", async () => {
      const built = overview("readWrite", { blockers: { write: true } });
      const adoGroup = built.connectionGroups[0]!;
      const gitHubPlugin = {
        ...adoGroup.plugin,
        id: "github",
        displayName: "GitHub",
      };
      built.connectionGroups.push({
        ...adoGroup,
        plugin: gitHubPlugin,
        connections: [
          {
            ...adoGroup.connections[0]!,
            id: "gh-1",
            pluginId: "github",
            label: "Acme",
          },
        ],
      });
      built.plugins.push(gitHubPlugin);
      const { call, localStore, idOf } = await setupItems({ built });
      const issue = (number: number, title: string) => ({
        id: `connector-gh-${number}`,
        source: "github",
        connectionId: "gh-1",
        connectionLabel: "Acme",
        tenantLabel: "acme",
        workItemType: "Issue",
        sourceId: `acme/api#${number}`,
        externalId: `acme/api#${number}`,
        sourceUrl: `https://github.com/acme/api/issues/${number}`,
        title,
        selected: true,
        pushedAt: 1,
        labels: [],
        blockedBy: [],
      });
      localStore.importSyncedWorkItems([
        issue(5, "Issue five"),
        issue(103, "Issue 103"),
      ]);

      expect(
        await call("set_blockers", {
          item: idOf("Issue five"),
          add: ["AB#103"],
        }),
      ).toMatchObject({
        ok: false,
        error:
          'Blocking links stay within one connection: "Loose" is on "Main connection", and the item is on "Acme".',
      });
      expect(writeBacklogSettle).not.toHaveBeenCalled();
    });

    it("refuses on a plugin that doesn't write blocking links, and on a manual item", async () => {
      const { call, idOf, localStore } = await setupBlockers(
        overview("readWrite", { blockers: {} }),
      );
      expect(
        await call("set_blockers", {
          item: idOf("Export CSV"),
          add: [idOf("Spike")],
        }),
      ).toMatchObject({
        ok: false,
        error: "Azure DevOps can't write blocking links.",
      });

      localStore.addWorkItem({ title: "Mine" });
      expect(
        await call("set_blockers", {
          item: idOf("Mine"),
          add: [idOf("Spike")],
        }),
      ).toMatchObject({
        ok: false,
        error:
          "This item is only in Ajour, so it has no tracker to write blocking links to.",
      });
    });
  });
});

describe("an agent's creates in a tracker (#1091)", () => {
  /** The GitHub plugin's profiles, as it ships them. */
  const [mattPocock, wayfinder] = gitHubLabelWritesPlugin.capabilities.connector
    .processProfiles as unknown[];
  const createWorkItems = {
    id: "createWorkItems",
    label: "Create work items",
    tokenScope: "Issues (Read and write)",
    always: false,
    operations: ["createItem"],
  };
  const editWorkItems = {
    id: "editWorkItems",
    label: "Edit work items",
    tokenScope: "Issues (Read and write)",
    always: false,
    operations: ["writeSettle"],
  };

  /**
   * A GitHub connection "Work" whose plugin creates items and ships its two
   * profiles, with `agentAccess` and Create work items as given.
   */
  function gitHubOverview({
    agentAccess = "readWrite",
    create = true,
    capability = true,
    connector = {},
    edit,
  }: {
    agentAccess?: "none" | "read" | "readWrite";
    create?: boolean;
    capability?: boolean;
    connector?: Record<string, unknown>;
    /** An Edit work items choice gating settle writes, on or off. */
    edit?: boolean;
  } = {}) {
    const plugin = {
      id: "github",
      version: "0.29.0",
      apiVersion: 4,
      displayName: "GitHub",
      iconSvg: "<svg />",
      entrypoint: "src/plugin.ts",
      capabilities: {
        connector: {
          settle: true,
          assign: true,
          labels: { write: true },
          description: { write: true, maxLength: 65536 },
          processProfiles: [mattPocock, wayfinder],
          ...(capability ? { createItem: {} } : {}),
          ...connector,
        },
      },
      connectionFields: [],
    };
    return {
      pluginsEnabled: true,
      plugins: [plugin],
      connectionGroups: [
        {
          plugin,
          enabled: true,
          connectionAccess: [
            createWorkItems,
            ...(edit === undefined ? [] : [editWorkItems]),
          ],
          connections: [
            {
              id: "gh-1",
              pluginId: "github",
              label: "Work",
              tenantLabel: "acme",
              autoSync: false,
              autoSyncIntervalMinutes: 15,
              connectedAt: 1,
              pendingImportCount: 0,
              selectedImportCount: 0,
              configSummary: {},
              editableValues: {},
              agentAccess,
              access: [
                ...(create ? ["createWorkItems"] : []),
                ...(edit ? ["editWorkItems"] : []),
              ],
              backlogViewerAssignee: me,
            },
          ],
        },
      ],
      totalPendingImportCount: 0,
      totalSelectedImportCount: 0,
    };
  }

  const issueUrl = (number: number) =>
    `https://github.com/acme/api/issues/${number}`;
  const issue = (
    number: number,
    title: string,
    extra: Record<string, unknown> = {},
  ) => ({
    id: `connector-gh-${number}`,
    source: "github",
    connectionId: "gh-1",
    connectionLabel: "Work",
    tenantLabel: "acme",
    sourceId: issueUrl(number),
    externalId: `acme/api#${number}`,
    sourceUrl: issueUrl(number),
    title,
    projectName: "acme/api",
    workItemType: "Issue",
    state: "Open",
    selected: true,
    pushedAt: 1,
    labels: [],
    assignee: null,
    ...extra,
  });

  /**
   * GitHub with its profiles on, and an issue "Invoice export" (#1) with an
   * item under it (#2). Each create answers the next issue number, and the
   * refresh after it brings the issue in as the tracker would have it.
   */
  async function setupGitHub({
    built = gitHubOverview(),
    turnOn = true,
    created = {},
    refresh = true,
  }: {
    built?: ReturnType<typeof gitHubOverview>;
    turnOn?: boolean;
    created?: Record<string, unknown>;
    refresh?: boolean;
  } = {}) {
    getCachedPluginsOverview.mockReturnValue(built);
    fetchPluginsOverview.mockResolvedValue(built);
    const context = await setup();
    context.localStore.importSyncedWorkItems([
      issue(1, "Invoice export"),
      issue(2, "Export CSV", {
        parentSourceId: issueUrl(1),
        labels: [{ name: "ready-for-agent" }],
      }),
    ]);
    if (turnOn) {
      context.localStore.setProcessSettings("gh-1", {
        profileIds: ["matt-pocock-skills", "wayfinder"],
      });
    }
    let next = 11;
    const requests: Record<string, unknown>[] = [];
    createBacklogItemInSource.mockImplementation(
      async (_plugin: string, _connection: string, request) => {
        requests.push(request);
        next += 1;
        return {
          sourceId: issueUrl(next),
          externalId: `acme/api#${next}`,
          url: issueUrl(next),
          ...created,
        };
      },
    );
    syncBacklogConnection.mockImplementation(
      async (
        _plugin: string,
        _connection: string,
        input: { sourceId: string },
      ) => {
        if (!refresh) throw new Error("GitHub is down.");
        const request = requests.at(-1)!;
        const number = Number(input.sourceId.split("/").at(-1));
        context.localStore.importSyncedWorkItems([
          issue(number, request.title as string, {
            labels: ((request.labels as string[]) ?? []).map((name) => ({
              name,
            })),
            ...(request.parentSourceId
              ? { parentSourceId: request.parentSourceId }
              : {}),
            ...(request.assignee ? { assignee: me } : {}),
            createdAt: new Date().toISOString(),
          }),
        ]);
        return {};
      },
    );
    const find = (title: string) =>
      context.localStore
        .snapshot()
        .workItems.find((item) => item.title === title);
    return { ...context, requests, find };
  }

  beforeEach(() => {
    createBacklogItemInSource.mockReset();
    showUndoToast.mockClear();
  });

  it("creates a spec in the source project as the profile's spec, at once, and brings it into the backlog", async () => {
    const { call, find } = await setupGitHub();

    const result = await call("create_spec", {
      in: "acme/api",
      title: "PDF export",
      description: "## Why\n\nClients print invoices.",
    });

    expect(createBacklogItemInSource).toHaveBeenCalledExactlyOnceWith(
      "github",
      "gh-1",
      {
        sourceProject: "acme/api",
        title: "PDF export",
        description: "## Why\n\nClients print invoices.",
        labels: ["ready-for-agent"],
      },
    );
    expect(syncBacklogConnection).toHaveBeenCalledExactlyOnceWith(
      "github",
      "gh-1",
      {
        refresh: true,
        sourceId: issueUrl(12),
        externalId: "acme/api#12",
      },
      { byAgent: true },
    );
    const spec = find("PDF export")!;
    expect(result).toMatchObject({
      ok: true,
      output: {
        workItemId: spec._id,
        externalId: "acme/api#12",
        sourceUrl: issueUrl(12),
        undoToken: null,
        trackerWrite: {
          outcome: "written",
          message: "Created in GitHub as acme/api#12.",
        },
      },
      activity: { action: "Created a spec in GitHub", objectId: spec._id },
    });
    expect(offerUndo).not.toHaveBeenCalled();
    expect(showUndoToast).not.toHaveBeenCalled();
    const { mcpWritesOf } = await import("@/lib/mcp-writes");
    expect(
      mcpWritesOf(spec._id, {
        pluginId: "github",
        connectionId: "gh-1",
        sourceId: issueUrl(12),
      }),
    ).toEqual([
      expect.objectContaining({
        changes: ["created"],
        client: "Claude Code",
        sourceId: issueUrl(12),
      }),
    ]);
  });

  it("creates an item in its parent's tracker one level down, with the With change", async () => {
    const { call, find } = await setupGitHub();

    const asItem = await call("create_work_item", {
      title: "Render the PDF",
      parentWorkItemId: "acme/api#1",
      source: true,
    });
    const asSubitem = await call("create_work_item", {
      title: "Pick a font",
      description: "Serif.",
      parentWorkItemId: find("Export CSV")!._id,
      source: true,
      with: "you",
    });

    expect(createBacklogItemInSource.mock.calls.map((args) => args[2])).toEqual(
      [
        {
          sourceProject: "acme/api",
          title: "Render the PDF",
          parentSourceId: issueUrl(1),
          labels: ["ready-for-agent"],
        },
        {
          sourceProject: "acme/api",
          title: "Pick a font",
          description: "Serif.",
          parentSourceId: issueUrl(2),
          labels: ["ready-for-human"],
          assignee: "me",
        },
      ],
    );
    expect(asItem).toMatchObject({
      ok: true,
      output: { workItemId: find("Render the PDF")!._id },
      activity: { action: "Created a backlog item in GitHub" },
    });
    expect(asSubitem).toMatchObject({
      ok: true,
      output: {
        workItemId: find("Pick a font")!._id,
        with: { with: "you", by: "rules" },
      },
      activity: { action: "Created a subitem in GitHub" },
    });
  });

  it("refuses while Create work items is off, or agents can't write, creating nothing", async () => {
    const off = await setupGitHub({ built: gitHubOverview({ create: false }) });

    await expect(
      off.call("create_spec", { in: "acme/api", title: "X", description: "" }),
    ).resolves.toEqual({
      requestId: expect.any(String),
      ok: false,
      error:
        'Creating work items is off on the "Work" connection, so Ajour created nothing in GitHub. The user can turn on "Create work items" on it in Ajour\'s Settings, under Plugins.',
    });

    fetchPluginsOverview.mockResolvedValue(
      gitHubOverview({ agentAccess: "read" }),
    );
    await expect(
      off.call("create_work_item", {
        title: "X",
        parentWorkItemId: "acme/api#1",
        source: true,
      }),
    ).resolves.toMatchObject({
      ok: false,
      error:
        'The user hasn\'t allowed agents to write to GitHub on the "Work" connection. They can set "Agent access" to "Read and write" on it in Ajour\'s Settings, under Plugins.',
    });
    expect(createBacklogItemInSource).not.toHaveBeenCalled();
  });

  it("refuses when the plugin can't create, and keeps local fields out of a create in a tracker", async () => {
    const { call } = await setupGitHub({
      built: gitHubOverview({ capability: false }),
    });

    await expect(
      call("create_spec", { in: "acme/api", title: "X", description: "" }),
    ).resolves.toMatchObject({
      ok: false,
      error: "GitHub can't create items from Ajour.",
    });
    await expect(
      call("create_work_item", {
        title: "X",
        parentWorkItemId: "acme/api#1",
        source: true,
        priority: 2,
      }),
    ).resolves.toMatchObject({
      ok: false,
      error:
        "With source, Ajour creates the item in its tracker from its title, description, parent, with and type. Set priority with edit_work_item once it's created.",
    });
    expect(createBacklogItemInSource).not.toHaveBeenCalled();
  });

  it("returns the new item and what's missing when a step after the create failed", async () => {
    const { call, find } = await setupGitHub({
      created: {
        missing: [
          "The sub-issue link to acme/api#1: GitHub refused it: too many sub-issues.",
        ],
      },
    });

    const result = await call("create_work_item", {
      title: "Render the PDF",
      parentWorkItemId: "acme/api#1",
      source: true,
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        workItemId: find("Render the PDF")!._id,
        externalId: "acme/api#12",
        trackerWrite: {
          outcome: "partial",
          message:
            "Created in GitHub as acme/api#12, but a step after it failed. Don't create it again: fix what's missing.",
        },
        missing: [
          "The sub-issue link to acme/api#1: GitHub refused it: too many sub-issues.",
        ],
      },
    });
  });

  it("returns the tracker's reference when the refresh can't bring the item in", async () => {
    const { call } = await setupGitHub({ refresh: false });

    const result = await call("create_spec", {
      in: "acme/api",
      title: "PDF export",
      description: "",
    });

    expect(result).toEqual({
      requestId: expect.any(String),
      ok: true,
      output: {
        title: "PDF export",
        source: "github",
        sourceProjectName: "acme/api",
        externalId: "acme/api#12",
        sourceUrl: issueUrl(12),
        undoToken: null,
        trackerWrite: {
          outcome: "written",
          message:
            "Created in GitHub as acme/api#12. It isn't in Ajour's backlog yet: refreshing it failed: GitHub is down. Name it by acme/api#12 later.",
        },
      },
      activity: {
        action: "Created a spec in GitHub",
        objectId: issueUrl(12),
        objectTitle: "PDF export",
      },
    });
  });

  it("with no process on, refuses a spec, and creates an item only with a type", async () => {
    const { call, requests } = await setupGitHub({ turnOn: false });

    await expect(
      call("create_spec", { in: "acme/api", title: "X", description: "" }),
    ).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("Turn on a process for this connection."),
    });
    await expect(
      call("create_work_item", { title: "Triage me", source: "acme/api" }),
    ).resolves.toMatchObject({
      ok: false,
      error:
        "No process is on for acme/api, so Ajour can't tell what to create it as. Give a type, such as Issue on GitHub or Task on Azure DevOps.",
    });
    expect(
      await call("create_work_item", {
        title: "Triage me",
        source: "acme/api",
        type: "Issue",
      }),
    ).toMatchObject({ ok: true });
    expect(requests).toEqual([
      { sourceProject: "acme/api", itemType: "Issue", title: "Triage me" },
    ]);
  });

  it("says nothing was created when the plugin refused, and to look first when Ajour can't tell", async () => {
    const { call } = await setupGitHub();
    const { AppApiError } = await import("@/lib/app-api");
    createBacklogItemInSource.mockRejectedValueOnce(
      new AppApiError(
        'acme/api has no label "ready-for-agent".',
        502,
        undefined,
        {
          created: "no",
        },
      ),
    );
    createBacklogItemInSource.mockRejectedValueOnce(
      new AppApiError("GitHub timed out.", 502, undefined, {
        created: "unknown",
      }),
    );
    createBacklogItemInSource.mockRejectedValueOnce(
      new Error(
        "Internal app API unavailable. Restart the app. socket hang up",
      ),
    );
    // The user turned Create work items off while the create ran.
    createBacklogItemInSource.mockRejectedValueOnce(
      new AppApiError(
        'Creating work items is off on the "Work" connection.',
        403,
        undefined,
        { reason: "access_off", created: "unknown" },
      ),
    );
    // Refused before the plugin ran: nothing was sent.
    createBacklogItemInSource.mockRejectedValueOnce(
      new AppApiError(
        'Creating work items is off on the "Work" connection.',
        403,
        undefined,
        { reason: "access_off" },
      ),
    );
    const spec = { in: "acme/api", title: "PDF export", description: "" };

    await expect(call("create_spec", spec)).resolves.toMatchObject({
      ok: false,
      error:
        'GitHub didn\'t create it: acme/api has no label "ready-for-agent".',
    });
    await expect(call("create_spec", spec)).resolves.toMatchObject({
      ok: false,
      error:
        'Ajour couldn\'t tell whether GitHub created it: GitHub timed out. Look for "PDF export" in acme/api before you create it again.',
    });
    await expect(call("create_spec", spec)).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(
        /^Ajour couldn't tell whether GitHub created it: .*Look for "PDF export" in acme\/api/,
      ),
    });
    await expect(call("create_spec", spec)).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(
        /^Ajour couldn't tell whether GitHub created it: Creating work items is off/,
      ),
    });
    await expect(call("create_spec", spec)).resolves.toMatchObject({
      ok: false,
      error:
        'GitHub didn\'t create it: Creating work items is off on the "Work" connection.',
    });
    expect(syncBacklogConnection).not.toHaveBeenCalled();
  });

  it("keeps the created item's source id for the next full sync, and its Activity record when the refresh fails", async () => {
    const { call, localStore, find } = await setupGitHub({ refresh: false });

    await call("create_spec", {
      in: "acme/api",
      title: "PDF export",
      description: "",
    });

    const state = localStore.snapshot();
    expect(state.agentCreatedSourceIds).toEqual({
      "gh-1": [
        {
          sourceId: issueUrl(12),
          profileId: "matt-pocock-skills",
          sourceProject: "acme/api",
        },
      ],
    });
    // The next full sync asks for it whatever the rules say: a tree-top spec
    // with no item yet is no spec, and nobody has it.
    const { specTreeScopeOf } =
      await import("@/domain/backlog/process-profiles");
    const { agentCreatedOf } =
      await import("@/domain/backlog/agent-created-items");
    expect(
      specTreeScopeOf(
        {
          connectionId: "gh-1",
          available: [mattPocock, wayfinder].map((profile) =>
            processProfileSchema.parse(profile),
          ),
          settings: state.processProfiles?.["gh-1"],
        },
        agentCreatedOf(state.agentCreatedSourceIds, "gh-1"),
      ),
    ).toMatchObject({ created: [issueUrl(12)] });

    // A later sync brings it in: Activity names the agent on its Created row.
    localStore.importSyncedWorkItems([issue(12, "PDF export")]);
    const { mcpWritesOf } = await import("@/lib/mcp-writes");
    expect(
      mcpWritesOf(find("PDF export")!._id, {
        pluginId: "github",
        connectionId: "gh-1",
        sourceId: issueUrl(12),
      }),
    ).toEqual([
      expect.objectContaining({ changes: ["created"], client: "Claude Code" }),
    ]);
  });

  it("keeps only tree tops: an item created under a parent comes with its parent's tree, unless its link failed", async () => {
    const linked = await setupGitHub();
    await linked.call("create_work_item", {
      title: "Render the PDF",
      parentWorkItemId: "acme/api#1",
      source: true,
    });
    expect(linked.localStore.snapshot().agentCreatedSourceIds).toBeUndefined();

    const unlinked = await setupGitHub({
      created: { missing: ["It isn't a sub-issue of acme/api#1."] },
    });
    await unlinked.call("create_work_item", {
      title: "Render the PDF",
      parentWorkItemId: "acme/api#1",
      source: true,
    });
    expect(unlinked.localStore.snapshot().agentCreatedSourceIds).toEqual({
      "gh-1": [
        {
          sourceId: issueUrl(12),
          profileId: "matt-pocock-skills",
          sourceProject: "acme/api",
        },
      ],
    });
  });

  it("returns the reference as a partial success when Ajour fails to keep the created item, never inviting a retry", async () => {
    const { call, localStore, find } = await setupGitHub();
    vi.spyOn(localStore, "keepAgentCreatedSourceId").mockImplementation(() => {
      throw new Error("This window is out of date.");
    });

    const result = await call("create_spec", {
      in: "acme/api",
      title: "PDF export",
      description: "",
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        workItemId: find("PDF export")!._id,
        externalId: "acme/api#12",
        trackerWrite: {
          outcome: "partial",
          message:
            "Created in GitHub as acme/api#12, but Ajour couldn't keep it for its full syncs: This window is out of date. It may leave Ajour's backlog until a sync finds it again. Don't create it again: name it by acme/api#12.",
        },
      },
    });
    expect(createBacklogItemInSource).toHaveBeenCalledTimes(1);
  });

  it("asks for the connection's id when two connections share the name given, creating nothing", async () => {
    const built = gitHubOverview();
    const group = built.connectionGroups[0]!;
    group.connections.push({ ...group.connections[0]!, id: "gh-2" });
    const { call, localStore } = await setupGitHub({ built });
    localStore.setProcessSettings("gh-2", { profileIds: ["wayfinder"] });

    await expect(
      call("create_spec", {
        in: "acme/api",
        connection: "work",
        title: "PDF export",
        description: "",
      }),
    ).resolves.toMatchObject({
      ok: false,
      error:
        'Several connections are named "work": gh-1, gh-2. Pass the id of the one to create it on.',
    });
    expect(createBacklogItemInSource).not.toHaveBeenCalled();

    expect(
      await call("create_spec", {
        in: "acme/api",
        connection: "gh-2",
        title: "PDF export",
        description: "",
      }),
    ).toMatchObject({ ok: true });
    expect(createBacklogItemInSource).toHaveBeenLastCalledWith(
      "github",
      "gh-2",
      expect.objectContaining({ labels: ["wayfinder:map"] }),
    );
  });

  it("follows a source project's own profiles whatever case the agent writes its name in", async () => {
    const { call, localStore } = await setupGitHub();
    const webUrl = "https://github.com/Acme/Web/issues/5";
    localStore.importSyncedWorkItems([
      issue(5, "Theme", {
        id: "connector-gh-web-5",
        sourceId: webUrl,
        sourceUrl: webUrl,
        externalId: "Acme/Web#5",
        projectName: "Acme/Web",
      }),
    ]);
    localStore.setProcessSettings("gh-1", {
      profileIds: ["matt-pocock-skills", "wayfinder"],
      projects: { "Acme/Web": ["wayfinder"], "Acme/Docs": ["wayfinder"] },
    });

    await call("create_spec", {
      in: "acme/web",
      title: "Dark mode",
      description: "",
    });
    // A project Ajour has no item from yet is named by its override.
    await call("create_spec", {
      in: "ACME/docs",
      title: "Guides",
      description: "",
    });

    expect(createBacklogItemInSource.mock.calls.map((args) => args[2])).toEqual(
      [
        {
          sourceProject: "Acme/Web",
          title: "Dark mode",
          labels: ["wayfinder:map"],
        },
        {
          sourceProject: "Acme/Docs",
          title: "Guides",
          labels: ["wayfinder:map"],
        },
      ],
    );
  });

  it("refuses with, type or connection on an item only in Ajour", async () => {
    const { call } = await setupGitHub();

    await expect(
      call("create_work_item", { title: "Ask design", with: "agent" }),
    ).resolves.toMatchObject({
      ok: false,
      error:
        "with applies to an item created in a tracker: give source too, or leave out with for an item only in Ajour.",
    });
  });

  it("without source, creates the item only in Ajour, under a parent named by its tracker's reference", async () => {
    const { call, find } = await setupGitHub();

    expect(
      await call("create_work_item", {
        title: "Ask design",
        parentWorkItemId: "acme/api#2",
      }),
    ).toMatchObject({ ok: true, activity: { action: "Added a backlog item" } });
    expect(find("Ask design")).toMatchObject({
      source: "manual",
      parentWorkItemId: find("Export CSV")!._id,
    });
    expect(createBacklogItemInSource).not.toHaveBeenCalled();
  });

  it("asks for the connection when no connection that creates holds the source project", async () => {
    const { call } = await setupGitHub();

    expect(
      await call("create_spec", {
        in: "acme/web",
        title: "Dark mode",
        description: "",
      }),
    ).toMatchObject({ ok: true });
    expect(createBacklogItemInSource).toHaveBeenLastCalledWith(
      "github",
      "gh-1",
      expect.objectContaining({ sourceProject: "acme/web" }),
    );
    await expect(
      call("create_spec", {
        in: "acme/web",
        connection: "Home",
        title: "Dark mode",
        description: "",
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: 'No backlog connection is named "Home". Name one of: Work.',
    });
  });

  describe("blocked_by (#1093)", () => {
    const writesBlockers = { blockers: { write: true } };

    it("links blockers in the same create, by any item reference", async () => {
      const { call, find } = await setupGitHub({
        built: gitHubOverview({ connector: writesBlockers }),
      });

      const result = await call("create_work_item", {
        title: "Render the PDF",
        parentWorkItemId: "acme/api#1",
        source: true,
        blocked_by: ["acme/api#2", find("Invoice export")!._id],
      });

      expect(result).toMatchObject({
        ok: true,
        output: { trackerWrite: { outcome: "written" } },
      });
      expect(createBacklogItemInSource).toHaveBeenCalledExactlyOnceWith(
        "github",
        "gh-1",
        expect.objectContaining({
          parentSourceId: issueUrl(1),
          blockedBy: [issueUrl(2), issueUrl(1)],
        }),
      );
    });

    it("says a blocking link that failed after the create is missing, never to create it again", async () => {
      const { call } = await setupGitHub({
        built: gitHubOverview({ connector: writesBlockers }),
        created: {
          missing: ["It isn't blocked by acme/api#2: GitHub refused the link."],
        },
      });

      expect(
        await call("create_work_item", {
          title: "Render the PDF",
          parentWorkItemId: "acme/api#1",
          source: true,
          blocked_by: ["acme/api#2"],
        }),
      ).toMatchObject({
        ok: true,
        output: {
          trackerWrite: { outcome: "partial" },
          missing: ["It isn't blocked by acme/api#2: GitHub refused the link."],
        },
      });
    });

    it("keeps an item under its parent out of the tree tops when only a blocking link failed", async () => {
      const blockerFailed = (parentLinked: boolean) =>
        setupGitHub({
          built: gitHubOverview({ connector: writesBlockers }),
          created: {
            missing: [
              "It isn't blocked by acme/api#2: GitHub refused the link.",
            ],
            parentLinked,
          },
        });
      const ask = {
        title: "Render the PDF",
        parentWorkItemId: "acme/api#1",
        source: true,
        blocked_by: ["acme/api#2"],
      };

      const linked = await blockerFailed(true);
      await linked.call("create_work_item", ask);
      expect(
        linked.localStore.snapshot().agentCreatedSourceIds,
      ).toBeUndefined();

      const unlinked = await blockerFailed(false);
      await unlinked.call("create_work_item", ask);
      expect(
        unlinked.localStore.snapshot().agentCreatedSourceIds?.["gh-1"],
      ).toHaveLength(1);
    });

    it("refuses before the create: a plugin that doesn't write links, Edit work items off, another connection, or an item only in Ajour", async () => {
      const ask = (blockedBy: string[]) => ({
        title: "Render the PDF",
        parentWorkItemId: "acme/api#1",
        source: true,
        blocked_by: blockedBy,
      });

      const readsOnly = await setupGitHub();
      expect(
        await readsOnly.call("create_work_item", ask(["acme/api#2"])),
      ).toMatchObject({
        ok: false,
        error: "GitHub can't write blocking links, so leave out blocked_by.",
      });

      const editOff = await setupGitHub({
        built: gitHubOverview({ connector: writesBlockers, edit: false }),
      });
      expect(
        await editOff.call("create_work_item", ask(["acme/api#2"])),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining(
          'Editing work items is off on the "Work" connection, and blocking links count as edits, so Ajour created nothing in GitHub. To link them anyway, take two steps: call create_work_item again without blocked_by, then set_blockers on the new item, and Ajour holds those links for the user to approve in Sync review.',
        ),
      });

      const elsewhere = await setupGitHub({
        built: gitHubOverview({ connector: writesBlockers }),
      });
      elsewhere.localStore.importSyncedWorkItems([
        {
          ...issue(9, "Other repo's issue"),
          connectionId: "gh-2",
          connectionLabel: "Personal",
          id: "connector-gh2-9",
          sourceId: "https://github.com/me/side/issues/9",
          sourceUrl: "https://github.com/me/side/issues/9",
          externalId: "me/side#9",
        },
      ]);
      expect(
        await elsewhere.call(
          "create_work_item",
          ask([elsewhere.find("Other repo's issue")!._id]),
        ),
      ).toMatchObject({
        ok: false,
        error: `Blocking links stay within one connection: "Other repo's issue" is on "Personal", and the item is on "Work".`,
      });
      elsewhere.localStore.addWorkItem({ title: "Mine" });
      expect(
        await elsewhere.call(
          "create_work_item",
          ask([elsewhere.find("Mine")!._id]),
        ),
      ).toMatchObject({
        ok: false,
        error: `"Mine" is only in Ajour, so it can't block an item in GitHub.`,
      });
      expect(createBacklogItemInSource).not.toHaveBeenCalled();
    });

    it("refuses blocked_by on an item only in Ajour", async () => {
      const { call } = await setupGitHub();

      expect(
        await call("create_work_item", {
          title: "Local",
          blocked_by: ["acme/api#2"],
        }),
      ).toMatchObject({
        ok: false,
        error:
          "blocked_by links items in a tracker: give source to create it there, or leave out blocked_by.",
      });
    });
  });

  it("refuses area and iteration on a tracker that doesn't place items by them, creating nothing (#1092)", async () => {
    const { call } = await setupGitHub();

    await expect(
      call("create_spec", {
        in: "acme/api",
        title: "PDF export",
        description: "",
        area: "Payments",
      }),
    ).resolves.toMatchObject({
      ok: false,
      error:
        "GitHub doesn't place items by area or iteration. Leave out area and iteration.",
    });
    expect(createBacklogItemInSource).not.toHaveBeenCalled();
  });

  it("refuses area and iteration on create_work_item rather than dropping them, creating nothing (#1092)", async () => {
    const { call, localStore } = await setupGitHub();
    const refusal = {
      ok: false,
      error:
        "create_work_item doesn't take area or iteration: an item under a parent takes its parent's, and one at the top goes in the project's root. Leave out area and iteration, or give them to create_spec.",
    };

    await expect(
      call("create_work_item", {
        title: "Render the PDF",
        parentWorkItemId: "acme/api#1",
        source: true,
        area: "Payments",
      }),
    ).resolves.toMatchObject(refusal);
    await expect(
      call("create_work_item", {
        title: "Triage me",
        source: "acme/api",
        type: "Issue",
        iteration: "Sprint 13",
      }),
    ).resolves.toMatchObject(refusal);
    expect(createBacklogItemInSource).not.toHaveBeenCalled();
    const before = localStore.snapshot().workItems.length;
    await expect(
      call("create_work_item", { title: "Only here", area: "Payments" }),
    ).resolves.toMatchObject(refusal);
    expect(localStore.snapshot().workItems).toHaveLength(before);
  });

  it("creates a spec on Azure DevOps in the area and iteration asked for (#1092)", async () => {
    const plugin = azureDevOpsCreateItemsPlugin as unknown as ReturnType<
      typeof gitHubOverview
    >["plugins"][number];
    const built = {
      ...gitHubOverview(),
      plugins: [plugin],
      connectionGroups: [
        {
          plugin,
          enabled: true,
          connectionAccess: azureDevOpsCreateItemsPlugin.connectionAccess,
          connections: [
            {
              ...gitHubOverview().connectionGroups[0]!.connections[0]!,
              id: "ado-1",
              pluginId: "azure_devops",
              label: "Contoso",
              access: ["createWorkItems"],
            },
          ],
        },
      ],
    } as unknown as ReturnType<typeof gitHubOverview>;
    getCachedPluginsOverview.mockReturnValue(built);
    fetchPluginsOverview.mockResolvedValue(built);
    const { call, localStore } = await setup();
    localStore.setProcessSettings("ado-1", {
      profileIds: ["feature-pbi-task"],
    });
    createBacklogItemInSource.mockResolvedValue({
      sourceId: "https://dev.azure.com/contoso/Mercury/_workitems/edit/42",
      externalId: "42",
      url: "https://dev.azure.com/contoso/Mercury/_workitems/edit/42",
    });
    syncBacklogConnection.mockResolvedValue({});

    const result = await call("create_spec", {
      in: "Mercury",
      title: "Checkout v2",
      description: "Pay in one step.",
      area: "Payments",
      iteration: "Release 3\\Sprint 13",
    });

    expect(createBacklogItemInSource).toHaveBeenCalledExactlyOnceWith(
      "azure_devops",
      "ado-1",
      {
        sourceProject: "Mercury",
        itemType: "Feature",
        title: "Checkout v2",
        description: "Pay in one step.",
        area: "Payments",
        iteration: "Release 3\\Sprint 13",
      },
    );
    expect(result).toMatchObject({
      ok: true,
      output: { externalId: "42", trackerWrite: { outcome: "written" } },
    });
  });
});

describe("agents refresh items and spec trees (#1087)", () => {
  const featurePbiTask = {
    id: "feature-pbi-task",
    name: "Feature → PBI → Task",
    spec: { itemTypes: ["Feature"], showAs: "Feature" },
    levels: { subitemTypes: ["Task"] },
    with: [{ when: { itemTypes: ["Task"], done: false }, with: "you" }],
  };

  const adoItem = (
    sourceId: string,
    title: string,
    workItemType: string,
    extra: Record<string, unknown> = {},
  ) => ({
    id: `connector-${sourceId}`,
    source: "azure_devops",
    connectionId: "ado-1",
    connectionLabel: "Contoso boards",
    tenantLabel: "Contoso",
    sourceId,
    externalId: sourceId,
    sourceUrl: `https://dev.azure.com/contoso/Billing/_workitems/edit/${sourceId}`,
    title,
    projectName: "Billing",
    workItemType,
    state: "Active",
    selected: true,
    pushedAt: 1,
    ...extra,
  });

  /**
   * A Feature "Invoice export" with a PBI "Export CSV" (with a Task "Write
   * parser"), a done PBI "Old export", and a Feature "Payments" alone; and a
   * local item "Plan the week".
   */
  async function setupTrees() {
    const overview = pluginsOverview("readWrite", {
      processProfiles: [featurePbiTask],
    });
    overview.connectionGroups[0]!.connections[0]!.label = "Contoso boards";
    getCachedPluginsOverview.mockReturnValue(overview);
    const context = await setup();
    context.localStore.importSyncedWorkItems([
      adoItem("100", "Invoice export", "Feature"),
      adoItem("101", "Export CSV", "Product Backlog Item", {
        parentSourceId: "100",
      }),
      adoItem("103", "Write parser", "Task", { parentSourceId: "101" }),
      adoItem("104", "Old export", "Product Backlog Item", {
        parentSourceId: "100",
        state: "Done",
        stateDone: true,
      }),
      adoItem("200", "Payments", "Feature"),
    ]);
    context.localStore.setProcessSettings("ado-1", {
      profileIds: ["feature-pbi-task"],
    });
    context.localStore.addWorkItem({ title: "Plan the week" });
    const idOf = (title: string) =>
      context.localStore
        .snapshot()
        .workItems.find((item) => item.title === title)!._id;
    // The fake host returns every item it is named that it knows.
    const known = new Set(["100", "101", "103", "104", "200"]);
    syncBacklogConnection.mockImplementation(
      async (
        _pluginId: string,
        _connectionId: string,
        input: { sourceIds?: string[]; sourceId?: string },
      ) => {
        const asked = input.sourceIds ?? [input.sourceId!];
        return {
          items: asked
            .filter((id) => known.has(id))
            .map((id) => ({ sourceId: id })),
          doneItems: [],
        };
      },
    );
    return { ...context, idOf };
  }

  it("refreshes the items it names on one connection in one sync, with no Undo", async () => {
    const { call, idOf } = await setupTrees();

    const result = await call("refresh_work_items", {
      items: [idOf("Export CSV"), "AB#200"],
    });

    expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
    expect(syncBacklogConnection).toHaveBeenCalledWith(
      "azure_devops",
      "ado-1",
      { refresh: true, sourceIds: ["101", "200"] },
      { byAgent: true },
    );
    expect(result).toMatchObject({
      ok: true,
      output: {
        undoToken: null,
        items: [
          {
            item: idOf("Export CSV"),
            workItemId: idOf("Export CSV"),
            title: "Export CSV",
            scope: "item",
            outcome: "refreshed",
          },
          {
            item: "AB#200",
            workItemId: idOf("Payments"),
            externalId: "200",
            scope: "spec",
            outcome: "refreshed",
          },
        ],
      },
      activity: { action: "Refreshed 2 items" },
    });
    expect(offerUndo).not.toHaveBeenCalled();
  });

  it("refreshes a spec with every open item of its tree", async () => {
    const { call, idOf } = await setupTrees();

    const result = await call("refresh_work_items", {
      items: [idOf("Invoice export")],
    });

    expect(syncBacklogConnection).toHaveBeenCalledWith(
      "azure_devops",
      "ado-1",
      { refresh: true, sourceIds: ["100", "101", "103"] },
      { byAgent: true },
    );
    expect(result).toMatchObject({
      ok: true,
      output: {
        items: [
          {
            workItemId: idOf("Invoice export"),
            scope: "spec",
            treeItemCount: 2,
            outcome: "refreshed",
          },
        ],
      },
      activity: { action: "Refreshed Invoice export" },
    });
  });

  it("refreshes an item's own spec tree once when the call names the spec too", async () => {
    const { call, idOf } = await setupTrees();

    await call("refresh_work_items", {
      items: [idOf("Write parser"), idOf("Invoice export")],
    });

    expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
    expect(syncBacklogConnection).toHaveBeenCalledWith(
      "azure_devops",
      "ado-1",
      { refresh: true, sourceIds: ["103", "100", "101"] },
      { byAgent: true },
    );
  });

  it("says a local item has nothing to refresh, and an item the source didn't return wasn't", async () => {
    const { call, idOf } = await setupTrees();
    syncBacklogConnection.mockResolvedValue({ items: [], doneItems: [] });

    const result = await call("refresh_work_items", {
      items: [idOf("Plan the week"), idOf("Export CSV")],
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        items: [
          {
            workItemId: idOf("Plan the week"),
            outcome: "failed",
            message: expect.stringContaining("only in Ajour"),
          },
          {
            workItemId: idOf("Export CSV"),
            outcome: "failed",
            message: expect.stringContaining("Contoso boards didn't return it"),
          },
        ],
      },
    });
  });

  it("counts a done item the source returns as refreshed", async () => {
    const { call, idOf } = await setupTrees();
    syncBacklogConnection.mockResolvedValue({
      items: [],
      doneItems: [{ sourceId: "101" }],
    });

    const result = await call("refresh_work_items", {
      items: [idOf("Export CSV")],
    });

    expect(result).toMatchObject({
      ok: true,
      output: { items: [{ outcome: "refreshed" }] },
    });
  });

  it("says why a refresh failed", async () => {
    const { call, idOf } = await setupTrees();
    syncBacklogConnection.mockRejectedValue(new Error("Azure DevOps is down."));

    const result = await call("refresh_work_items", {
      items: [idOf("Export CSV")],
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        items: [
          {
            outcome: "failed",
            message:
              "Refreshing it from Contoso boards failed: Azure DevOps is down.",
          },
        ],
      },
    });
  });

  it("says why a reference names no item, and still refreshes the others", async () => {
    const { call, idOf } = await setupTrees();

    const result = await call("refresh_work_items", {
      items: ["no-such-id", idOf("Export CSV")],
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        items: [
          {
            item: "no-such-id",
            outcome: "failed",
            message: expect.any(String),
          },
          { workItemId: idOf("Export CSV"), outcome: "refreshed" },
        ],
      },
    });
  });

  it("calls a spec partial, with how many of its tree didn't come back and why", async () => {
    const { call, idOf } = await setupTrees();
    // The tracker returns the spec, and leaves out the Task.
    syncBacklogConnection.mockResolvedValue({
      items: [{ sourceId: "100" }, { sourceId: "101" }],
      doneItems: [],
    });

    const result = await call("refresh_work_items", {
      items: [idOf("Invoice export")],
    });

    expect(result).toMatchObject({
      ok: true,
      output: {
        items: [
          {
            scope: "spec",
            outcome: "partial",
            treeItemCount: 2,
            notRefreshedCount: 1,
            message: expect.stringContaining(
              "1 because Contoso boards didn't return them",
            ),
          },
        ],
      },
      activity: { action: "Couldn't refresh Invoice export" },
    });
  });

  it("answers with the titles the refresh brought, and records a failed refresh as one", async () => {
    const { call, idOf, localStore } = await setupTrees();
    syncBacklogConnection.mockImplementationOnce(async () => {
      localStore.importSyncedWorkItems([
        adoItem("101", "Export CSV and XLSX", "Product Backlog Item", {
          parentSourceId: "100",
        }),
      ]);
      return { items: [{ sourceId: "101" }], doneItems: [] };
    });

    const renamed = await call("refresh_work_items", {
      items: [idOf("Export CSV")],
    });
    syncBacklogConnection.mockRejectedValueOnce(new Error("Offline."));
    const failed = await call("refresh_work_items", {
      items: [idOf("Export CSV and XLSX"), "AB#200"],
    });

    expect(renamed).toMatchObject({
      output: { items: [{ title: "Export CSV and XLSX" }] },
      activity: { action: "Refreshed Export CSV and XLSX" },
    });
    expect(failed).toMatchObject({
      output: { items: [{ outcome: "failed" }, { outcome: "failed" }] },
      activity: { action: "Couldn't refresh 2 items" },
    });
  });

  it("reads references Ajour hasn't synced in the same sync as the others", async () => {
    const { call, idOf, localStore } = await setupTrees();
    const created = Array.from({ length: 15 }, (_, index) => `${300 + index}`);
    syncBacklogConnection.mockImplementation(
      async (
        _pluginId: string,
        _connectionId: string,
        input: { sourceIds: string[] },
      ) => {
        localStore.importSyncedWorkItems(
          created.map((id) =>
            adoItem(id, `New ${id}`, "Product Backlog Item", {
              parentSourceId: "100",
            }),
          ),
        );
        return {
          items: input.sourceIds.map((sourceId) => ({ sourceId })),
          doneItems: [],
        };
      },
    );

    const result = await call("refresh_work_items", {
      items: [...created.map((id) => `AB#${id}`), idOf("Invoice export")],
    });

    expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
    expect(syncBacklogConnection.mock.calls[0]![2].sourceIds).toEqual([
      "100",
      "101",
      "103",
      ...created,
    ]);
    expect(result).toMatchObject({
      ok: true,
      activity: { action: "Refreshed 16 items" },
    });
  });

  it("brings in a reference Ajour hasn't synced with one refresh, not two", async () => {
    const { call, localStore } = await setupTrees();
    syncBacklogConnection.mockImplementation(async () => {
      localStore.importSyncedWorkItems([
        adoItem("300", "Just created", "Product Backlog Item"),
      ]);
      return { items: [{ sourceId: "300" }], doneItems: [] };
    });

    const result = await call("refresh_work_items", { items: ["AB#300"] });

    expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      ok: true,
      output: { items: [{ title: "Just created", outcome: "refreshed" }] },
    });
  });

  /** Items whose source ids are their Billing addresses, as Azure DevOps's are. */
  const billingAddress = (id: string, project = "Billing") =>
    `https://dev.azure.com/contoso/${project}/_workitems/edit/${id}`;
  const addressedItem = (id: string, title: string, project = "Billing") =>
    adoItem(billingAddress(id, project), title, "Product Backlog Item", {
      id: `connector-${project}-${id}`,
      externalId: id,
      sourceUrl: billingAddress(id, project),
      projectName: project,
    });

  it("finds a reference in another project with a one-item refresh when the shared read's guessed address misses", async () => {
    const { call, localStore } = await setupTrees();
    localStore.importSyncedWorkItems([addressedItem("4100", "Billing item")]);
    // The tracker has AB#4200 in Payroll, not at the guessed Billing address:
    // only a one-item read, which matches the reference, finds it.
    syncBacklogConnection.mockImplementation(
      async (
        _pluginId: string,
        _connectionId: string,
        input: { sourceIds?: string[]; externalId?: string },
      ) => {
        if (input.sourceIds) return { items: [], doneItems: [] };
        localStore.importSyncedWorkItems([
          addressedItem(input.externalId!, "Payroll item", "Payroll"),
        ]);
        return { items: [], doneItems: [] };
      },
    );

    const result = await call("refresh_work_items", { items: ["AB#4200"] });

    expect(syncBacklogConnection.mock.calls.map((entry) => entry[2])).toEqual([
      { refresh: true, sourceIds: [billingAddress("4200")] },
      { refresh: true, sourceId: billingAddress("4200"), externalId: "4200" },
    ]);
    expect(result).toMatchObject({
      ok: true,
      output: { items: [{ title: "Payroll item", outcome: "refreshed" }] },
    });
  });

  it("doesn't read a reference again when the shared read asked for exactly it", async () => {
    const { call } = await setupTrees();

    const result = await call("refresh_work_items", { items: ["AB#999"] });

    expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      ok: true,
      output: {
        items: [
          {
            item: "AB#999",
            outcome: "failed",
            message: expect.stringContaining("still found no open item"),
          },
        ],
      },
    });
  });

  it("finds AB# on an Azure DevOps connection with no item yet with a one-item refresh when the bare id misses", async () => {
    getCachedPluginsOverview.mockReturnValue(pluginsOverview("readWrite"));
    const { call, localStore } = await setup();
    // Its work items' source ids are addresses: the bare id is a guess.
    syncBacklogConnection.mockImplementation(
      async (
        _pluginId: string,
        _connectionId: string,
        input: { sourceIds?: string[]; externalId?: string },
      ) => {
        if (input.sourceIds) return { items: [], doneItems: [] };
        localStore.importSyncedWorkItems([
          addressedItem(input.externalId!, "Payroll item", "Payroll"),
        ]);
        return { items: [], doneItems: [] };
      },
    );

    const result = await call("refresh_work_items", { items: ["AB#4200"] });

    expect(syncBacklogConnection.mock.calls.map((entry) => entry[2])).toEqual([
      { refresh: true, sourceIds: ["4200"] },
      { refresh: true, sourceId: "4200", externalId: "4200" },
    ]);
    expect(result).toMatchObject({
      ok: true,
      output: { items: [{ title: "Payroll item", outcome: "refreshed" }] },
    });
  });

  it("doesn't read a guessed reference again when the shared read returned it done", async () => {
    const { call, localStore } = await setupTrees();
    localStore.importSyncedWorkItems([addressedItem("4100", "Billing item")]);
    syncBacklogConnection.mockImplementation(
      async (
        _pluginId: string,
        _connectionId: string,
        input: { sourceIds: string[] },
      ) => ({
        items: [],
        doneItems: input.sourceIds.map((sourceId) => ({ sourceId })),
      }),
    );

    const result = await call("refresh_work_items", { items: ["AB#4200"] });

    expect(syncBacklogConnection).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      ok: true,
      output: {
        items: [
          {
            item: "AB#4200",
            outcome: "failed",
            message: expect.stringContaining("it may be closed"),
          },
        ],
      },
    });
  });

  it("reads several guessed references at once, a few at a time", async () => {
    const { call, localStore } = await setupTrees();
    localStore.importSyncedWorkItems([addressedItem("4100", "Billing item")]);
    let reading = 0;
    let most = 0;
    syncBacklogConnection.mockImplementation(
      async (_pluginId: string, _connectionId: string, input: object) => {
        if ("sourceIds" in input) return { items: [], doneItems: [] };
        reading += 1;
        most = Math.max(most, reading);
        await new Promise((resolve) => setTimeout(resolve, 10));
        reading -= 1;
        return { items: [], doneItems: [] };
      },
    );

    await call("refresh_work_items", {
      items: Array.from({ length: 8 }, (_, index) => `AB#${4200 + index}`),
    });

    expect(syncBacklogConnection).toHaveBeenCalledTimes(9);
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(4);
  });

  it("refreshes the tree of an item the read made a spec before calling it one", async () => {
    const labeledSpecs = {
      id: "labeled-specs",
      name: "Labeled specs",
      spec: { labels: ["spec"], showAs: "Spec" },
      levels: {},
      with: [],
    };
    const overview = pluginsOverview("readWrite", {
      processProfiles: [labeledSpecs],
    });
    getCachedPluginsOverview.mockReturnValue(overview);
    const { call, localStore } = await setup();
    localStore.importSyncedWorkItems([
      adoItem("500", "Billing revamp", "Product Backlog Item"),
      adoItem("501", "Collect needs", "Task", { parentSourceId: "500" }),
    ]);
    localStore.setProcessSettings("ado-1", { profileIds: ["labeled-specs"] });
    // Someone added the spec label in the tracker.
    syncBacklogConnection.mockImplementation(
      async (
        _pluginId: string,
        _connectionId: string,
        input: { sourceIds: string[] },
      ) => {
        localStore.importSyncedWorkItems([
          adoItem("500", "Billing revamp", "Product Backlog Item", {
            labels: [{ name: "spec" }],
          }),
          adoItem("501", "Collect needs", "Task", { parentSourceId: "500" }),
        ]);
        return {
          items: input.sourceIds.map((sourceId) => ({ sourceId })),
          doneItems: [],
        };
      },
    );
    const id = localStore
      .snapshot()
      .workItems.find((item) => item.title === "Billing revamp")!._id;

    const result = await call("refresh_work_items", { items: [id] });

    expect(
      syncBacklogConnection.mock.calls.map((entry) => entry[2].sourceIds),
    ).toEqual([["500"], ["500", "501"]]);
    expect(result).toMatchObject({
      ok: true,
      output: {
        items: [{ scope: "spec", outcome: "refreshed", treeItemCount: 1 }],
      },
    });
  });

  it("gives a named child the outcome of the read of the tree it is in", async () => {
    const labeledSpecs = {
      id: "labeled-specs",
      name: "Labeled specs",
      spec: { labels: ["spec"], showAs: "Spec" },
      levels: {},
      with: [],
    };
    getCachedPluginsOverview.mockReturnValue(
      pluginsOverview("readWrite", { processProfiles: [labeledSpecs] }),
    );
    const { call, localStore } = await setup();
    localStore.importSyncedWorkItems([
      adoItem("500", "Billing revamp", "Product Backlog Item"),
      adoItem("501", "Collect needs", "Task", { parentSourceId: "500" }),
    ]);
    localStore.setProcessSettings("ado-1", { profileIds: ["labeled-specs"] });
    // The first read misses the child; the spec label came with it, so the
    // tree's read returns both.
    syncBacklogConnection.mockImplementation(
      async (
        _pluginId: string,
        _connectionId: string,
        input: { sourceIds: string[] },
      ) => {
        localStore.importSyncedWorkItems([
          adoItem("500", "Billing revamp", "Product Backlog Item", {
            labels: [{ name: "spec" }],
          }),
          adoItem("501", "Collect needs", "Task", { parentSourceId: "500" }),
        ]);
        const first = syncBacklogConnection.mock.calls.length === 1;
        return {
          items: input.sourceIds
            .filter((sourceId) => !first || sourceId !== "501")
            .map((sourceId) => ({ sourceId })),
          doneItems: [],
        };
      },
    );
    const idOf = (title: string) =>
      localStore.snapshot().workItems.find((item) => item.title === title)!._id;

    const result = await call("refresh_work_items", {
      items: [idOf("Billing revamp"), idOf("Collect needs")],
    });

    expect(syncBacklogConnection).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({
      ok: true,
      output: {
        items: [
          { title: "Billing revamp", scope: "spec", outcome: "refreshed" },
          { title: "Collect needs", scope: "item", outcome: "refreshed" },
        ],
      },
      activity: { action: "Refreshed 2 items" },
    });
  });
});
