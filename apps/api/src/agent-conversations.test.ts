import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentTurnEvent } from "../../../packages/shared/agent-runs.ts";
import {
  readToolInputSchemas,
  sessionToolInputSchemas,
  writeToolInputSchemas,
  type BridgeToolCall,
} from "../../../packages/shared/agent-tools.ts";
import {
  apiReadToolInputSchemas,
  apiWriteToolInputSchemas,
} from "../../../packages/shared/api-agent-tools.ts";
import { deckPullRequestKey } from "../../../packages/shared/deck.ts";
import type { AjourEvent } from "../../../packages/wide-events/catalog.ts";
import type { AgentCliAdapter } from "./agent-runner/adapter.ts";
import { OPENCODE_NO_IMAGES } from "./agent-runner/adapters/opencode.ts";
import { createMcpClient } from "./mcp-clients.ts";
import { AppApiStorage } from "./storage.ts";
import { currentTab, FakeChrome } from "./test-support/fake-chrome.ts";
import { windowTokenHeader } from "./test-support/window-token.ts";
import {
  fakeCliAdapter,
  fakeCodexAdapter,
  fakeOpencodeAdapter,
  type FakeConversation,
} from "./test-support/fake-cli-adapter.ts";
import {
  apiRequest,
  openEventStream,
  startLocalApi,
  TEST_ORIGIN,
} from "./test-support/local-api.ts";

/**
 * A pull request's conversation through the local API (#778), with the fake
 * CLI playing Claude Code's stream-json. Turn events come on the window's
 * stream that the handoffs bridge opens, which needs no MCP.
 */

const running: (() => Promise<void> | void)[] = [];

/** Each test's fake CLI reports, so the escapees it started are killed after it. */
const reports: string[] = [];

afterEach(async () => {
  try {
    for (const stop of running.splice(0).reverse()) await stop();
  } finally {
    for (const report of reports.splice(0)) await killEscapees(report);
  }
});

/** Kills what a fake CLI's escapee step started, when it still runs. */
async function killEscapees(report: string) {
  const lines = (await readFile(report, "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { grandchildPid?: number });
  for (const { grandchildPid } of lines) {
    if (grandchildPid === undefined) continue;
    try {
      process.kill(grandchildPid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

/** Two Deck pull requests of one repository, which each test allows first (#791). */
const REPOSITORY = "acme/billing-api";
const deckKey = (number: number) =>
  deckPullRequestKey({
    pluginId: "github",
    connectionId: "work",
    repository: REPOSITORY,
    number,
  });
const PR = { pullRequest: deckKey(482), head: "a41c9e2" };
const OTHER_PR = { pullRequest: deckKey(485), head: "b52d0f3" };
/** How the agent's refusals name PR. */
const PR_LABEL = `${REPOSITORY}#482`;
const ICON = "<svg viewBox='0 0 16 16'><path d='M0 0h16v16H0z' /></svg>";

/** One turn the fake CLI answers: it reads it, streams `pieces`, and ends it. */
const answer = (...pieces: string[]) => [
  { readTurn: true },
  { stream: pieces },
  { result: true },
];

/** A development plugin with one timesheet task, "Enter in Workday". */
async function createTimesheetPlugin(root: string) {
  const directory = path.join(root, "plugins", "ajp-workday-agent");
  await mkdir(path.join(directory, "prompts"), { recursive: true });
  await writeFile(
    path.join(directory, "plugin.json"),
    JSON.stringify({
      id: "ajp-workday-agent",
      version: "4.0.0",
      apiVersion: 4,
      displayName: "Workday tasks",
      description: "Test agent tasks.",
      iconSvg: ICON,
      capabilities: {
        agentTask: {
          tasks: [
            {
              id: "enter-week",
              label: "Enter in Workday",
              placement: "commit-week",
              prompt: "prompts/enter-week.md",
              estimateMinutes: 5,
              tools: [],
            },
          ],
        },
      },
    }),
    "utf8",
  );
  await writeFile(
    path.join(directory, "prompts", "enter-week.md"),
    "Enter the week of {{weekOf}}.",
    "utf8",
  );
  return directory;
}

interface Launch {
  pid: number;
  argv: string[];
}

/**
 * Starts the API with the fake CLI as Claude Code, which runs
 * `conversation(launch)` for each conversation process, a timesheet task's
 * task chat's too, and opens the window's event stream with MCP off.
 */
async function startConversationApi(
  conversation: FakeConversation,
  options: {
    idleMs?: number;
    interruptGraceMs?: number;
    stallMs?: number;
    killGraceMs?: number;
    cli?: "claude-code" | "codex" | "opencode";
    statePath?: string;
    /** Claude Code as an adapter that can't take a turn's images. */
    withoutImages?: boolean;
    /** The browser mode in Settings › Agents; "my-chrome" by default. */
    browserMode?: "my-chrome" | "ajour-chrome";
    /** How long a held call waits for the user (#1040). */
    waitForAnswerMs?: number;
  } = {},
) {
  // Ajour's Chrome window, faked: each start of it, its pages, and whether
  // it closed.
  const chromes: FakeChrome[] = [];
  const root = await mkdtemp(path.join(os.tmpdir(), "ajour-conversation-"));
  running.push(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const report = path.join(root, "report.jsonl");
  reports.push(report);
  // Where the runner finds `claude`, `codex` and `opencode`. The fake CLI runs in their place.
  const bin = path.join(root, "bin");
  await mkdir(bin);
  for (const name of ["claude", "codex", "opencode"]) {
    await writeFile(path.join(bin, name), "#!/bin/sh\nexit 0\n", {
      mode: 0o755,
    });
  }
  let mcpUrl = "";
  const api = await startLocalApi({
    developmentPluginDirectories: [await createTimesheetPlugin(root)],
    allowDevelopmentPlugins: true,
    agentCliPath: bin,
    agentCliAdapters: [
      withoutImages(
        fakeCliAdapter(report, () => mcpUrl, conversation),
        options.withoutImages === true,
      ),
      fakeCodexAdapter(report, () => mcpUrl, conversation),
      fakeOpencodeAdapter(report, () => mcpUrl, conversation),
    ],
    agentChromeInstalled: async () => true,
    agentChromeLaunch: async () => {
      const chrome = new FakeChrome();
      chromes.push(chrome);
      return chrome;
    },
    ...(options.idleMs ? { agentConversationIdleMs: options.idleMs } : {}),
    agentInterruptGraceMs: options.interruptGraceMs ?? 5000,
    ...(options.stallMs ? { agentTurnStallMs: options.stallMs } : {}),
    ...(options.killGraceMs ? { agentKillGraceMs: options.killGraceMs } : {}),
    ...(options.statePath ? { statePath: options.statePath } : {}),
    ...(options.waitForAnswerMs
      ? { mcpWaitForAnswerMs: options.waitForAnswerMs }
      : {}),
  });
  running.push(api.stop);
  mcpUrl = `${api.baseUrl}/mcp/ajour`;
  await apiRequest(api.baseUrl, "/api/agents/settings", {
    cli: options.cli ?? "claude-code",
    browserMode: options.browserMode ?? "my-chrome",
  });
  // The user allowed the repository's pull requests with this agent.
  expect(
    (
      await apiRequest(
        api.baseUrl,
        "/api/deck/github/connections/work/consent",
        {
          repository: REPOSITORY,
          cli: options.cli ?? "claude-code",
        },
      )
    ).status,
  ).toBe(200);
  const stream = await openEventStream(api.baseUrl, "/api/handoffs/bridge");
  running.push(stream.close);

  const turnEvents = () =>
    stream.events
      .filter((event) => event.event === "agent-turn")
      .map((event) => event.data as AgentTurnEvent);
  const reportLines = async () =>
    (await readFile(report, "utf8").catch(() => ""))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, any>);

  return {
    ...api,
    /** Each start of Ajour's Chrome window, in order. */
    chromes,
    /** What each `browserMcp` step of the fake CLI got back, in order. */
    async browserReplies(): Promise<{ status: number; reply: any }[]> {
      return (await reportLines())
        .filter((line) => line.browserMcp)
        .map((line) => line.browserMcp);
    },
    /**
     * The tab each `browser_tabs` list of the fake CLI found current, by
     * its address, in order.
     */
    async currentTabs(): Promise<(string | undefined)[]> {
      return (await reportLines())
        .filter((line) => line.browserMcp)
        .map((line) => {
          const text = line.browserMcp.reply?.result?.content?.[0]?.text;
          return typeof text === "string" ? currentTab(text) : undefined;
        });
    },
    async startTurn(
      body: Record<string, unknown> = {},
    ): Promise<{ status: number; body: any }> {
      return apiRequest(api.baseUrl, "/api/agent-runs", {
        task: "deck.ask",
        ...PR,
        ...body,
      });
    },
    /** A message of the agent panel's chat `chat`, as the window sends it. */
    chat(chat: string, body: Record<string, unknown> = {}) {
      return apiRequest(api.baseUrl, "/api/agent-runs", {
        task: "timesheet.chat",
        chat,
        message: "Rename these notes to Review.",
        ...body,
      });
    },
    /** The tool calls the bridge handed the window, in order. */
    toolCalls(): BridgeToolCall[] {
      return stream.events
        .filter((event) => event.event === "tool-call")
        .map((event) => event.data as BridgeToolCall);
    },
    /** Answers each tool call the bridge hands the window with `output`. */
    answerToolCalls(output: (call: BridgeToolCall) => unknown) {
      const answered = new Set<string>();
      const timer = setInterval(() => {
        for (const event of stream.events) {
          if (event.event !== "tool-call") continue;
          const call = event.data as BridgeToolCall;
          if (answered.has(call.requestId)) continue;
          answered.add(call.requestId);
          void apiRequest(api.baseUrl, "/api/mcp/bridge/results", {
            requestId: call.requestId,
            ok: true,
            output: output(call),
          });
        }
      }, 10);
      running.push(() => clearInterval(timer));
    },
    startTimesheetTask(body: Record<string, unknown> = {}) {
      return apiRequest(api.baseUrl, "/api/agent-runs", {
        pluginId: "ajp-workday-agent",
        taskId: "enter-week",
        weekOf: "2026-10-12",
        ...body,
      });
    },
    /** The agent sessions, as the agent panel reads them. */
    async sessions(): Promise<
      { id: string; state: string; messages: any[] }[]
    > {
      return (await apiRequest(api.baseUrl, "/api/mcp/seen", {})).body.sessions;
    },
    cancel(turnId: string) {
      return apiRequest(api.baseUrl, `/api/agent-turns/${turnId}/cancel`, {});
    },
    /** The first `agent-turn` event of `type` that matches. */
    waitForTurnEvent<Type extends AgentTurnEvent["type"]>(
      type: Type,
      matches: (
        event: Extract<AgentTurnEvent, { type: Type }>,
      ) => boolean = () => true,
    ) {
      return stream.waitFor<Extract<AgentTurnEvent, { type: Type }>>(
        "agent-turn",
        (event) =>
          event.type === type &&
          matches(event as Extract<AgentTurnEvent, { type: Type }>),
      );
    },
    /** A turn's own events, in order. */
    eventsOf(turnId: string) {
      return turnEvents().filter(
        (event) => "turnId" in event && event.turnId === turnId,
      );
    },
    turnEvents,
    /** The first event named `name` on the window's stream that matches. */
    waitForWindowEvent: stream.waitFor,
    /** Each process the fake CLI started, in order. */
    async launches(): Promise<Launch[]> {
      return (await reportLines()).filter(
        (line): line is Launch => typeof line.pid === "number",
      );
    },
    /** Each turn the fake CLI read on stdin, in order: its text. */
    async turnsRead(): Promise<string[]> {
      return (await reportLines())
        .filter((line) => line.stdin?.type === "user")
        .map((line) => {
          const { content } = line.stdin.message;
          return Array.isArray(content)
            ? content
                .filter((block: { type: string }) => block.type === "text")
                .map((block: { text: string }) => block.text)
                .join("")
            : String(content);
        });
    },
    /** The image blocks of each turn the fake CLI read on stdin, in order. */
    async imagesRead(): Promise<unknown[][]> {
      return (await reportLines())
        .filter((line) => line.stdin?.type === "user")
        .map((line) => {
          const { content } = line.stdin.message;
          return Array.isArray(content)
            ? content.filter(
                (block: { type: string }) => block.type === "image",
              )
            : [];
        });
    },
    /** What the fake CLI reported under `key`, in order. */
    async reported(key: string): Promise<unknown[]> {
      return (await reportLines()).flatMap((line) =>
        line[key] === undefined ? [] : [line[key]],
      );
    },
    /** Each turn a Codex process read on stdin, in order. */
    async codexTurnsRead(): Promise<string[]> {
      return (await reportLines()).flatMap((line) =>
        typeof line.codexTurn === "string" ? [line.codexTurn] : [],
      );
    },
    /** Each turn an OpenCode process read, in order. */
    async acpTurnsRead(): Promise<string[]> {
      return (await reportLines()).flatMap((line) =>
        typeof line.acpTurn === "string" ? [line.acpTurn] : [],
      );
    },
    /** Each session an OpenCode process loaded, in order. */
    async acpLoads(): Promise<string[]> {
      return (await reportLines()).flatMap((line) =>
        line.stdin?.method === "session/load"
          ? [String(line.stdin.params.sessionId)]
          : [],
      );
    },
    /** The active MCP clients, as Settings > MCP lists them. */
    async clients(): Promise<{ id: string; name: string }[]> {
      return (await apiRequest(api.baseUrl, "/api/mcp/settings")).body.clients;
    },
    async currentRun() {
      return (await apiRequest(api.baseUrl, "/api/agent-runs/current")).body
        .run;
    },
    async mcpReplies() {
      return (await reportLines()).flatMap((line) =>
        line.mcp ? [line.mcp as { status: number; reply: any }] : [],
      );
    },
  };
}

/** The adapter, or one whose conversation can't take a turn's images. */
function withoutImages(adapter: AgentCliAdapter, strip: boolean) {
  if (!strip) return adapter;
  const { images: _images, ...conversation } = adapter.conversation;
  return { ...adapter, conversation };
}

const named = (events: AjourEvent[], name: string) =>
  events.filter((event) => event.name === name) as (AjourEvent &
    Record<string, any>)[];

describe("a pull request's conversation", () => {
  it(
    "streams a turn's text, then ends it, with MCP off",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(() => [
        { readTurn: true },
        { session: "s-1" },
        { stream: ["Hel", "lo"] },
        { result: true },
        { readTurn: true },
      ]);

      const started = await api.startTurn({ message: "What does this do?" });

      expect(started.status).toBe(201);
      expect(started.body).toMatchObject({
        task: "deck.ask",
        ...PR,
        state: "running",
      });
      const turnId = started.body.id as string;
      await api.waitForTurnEvent("ended", (event) => event.turnId === turnId);
      expect(api.eventsOf(turnId)).toEqual([
        {
          type: "started",
          turnId,
          conversationId: started.body.conversationId,
        },
        expect.objectContaining({ type: "text", index: 0, text: "Hel" }),
        expect.objectContaining({ type: "text", index: 1, text: "lo" }),
        expect.objectContaining({ type: "ended", outcome: "done" }),
      ]);
      const [read] = await api.turnsRead();
      expect(read).toContain("Answer the user's question");
      expect(read).toContain("What does this do?");
    },
  );

  it(
    "reuses the conversation for a second turn on the same pull request",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(() => [
        ...answer("First"),
        ...answer("Second"),
        { readTurn: true },
      ]);

      const first = (await api.startTurn()).body;
      await api.waitForTurnEvent("ended", (event) => event.turnId === first.id);
      const second = (await api.startTurn({ task: "deck.chat" })).body;
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === second.id,
      );

      expect(second.conversationId).toBe(first.conversationId);
      expect(await api.launches()).toHaveLength(1);
      expect(await api.turnsRead()).toHaveLength(2);
      expect(api.eventsOf(second.id)).toContainEqual(
        expect.objectContaining({ type: "text", text: "Second" }),
      );
    },
  );

  it(
    "runs a second turn after the first, waiting for it",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(() => [
        { readTurn: true },
        { wait: 400 },
        { result: true },
        ...answer("Second"),
        { readTurn: true },
      ]);

      const first = (await api.startTurn()).body;
      const second = (await api.startTurn()).body;

      expect(second.state).toBe("waiting");
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === second.id,
      );
      expect(api.eventsOf(second.id)[0]).toMatchObject({
        type: "waiting",
        waitingFor: "turn",
      });
      const order = api
        .turnEvents()
        .filter((event) => event.type === "started" || event.type === "ended")
        .map((event) => [event.type, "turnId" in event && event.turnId]);
      expect(order).toEqual([
        ["started", first.id],
        ["ended", first.id],
        ["started", second.id],
        ["ended", second.id],
      ]);
    },
  );

  it(
    "closes the conversation when a turn comes for another pull request",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(() => [
        { session: "s-1" },
        ...answer("About 482"),
        { readTurn: true },
      ]);

      const first = (await api.startTurn()).body;
      await api.waitForTurnEvent("ended", (event) => event.turnId === first.id);
      const second = (await api.startTurn(OTHER_PR)).body;

      expect(await api.waitForTurnEvent("conversation-closed")).toEqual({
        type: "conversation-closed",
        conversationId: first.conversationId,
        reason: "replaced",
      });
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === second.id,
      );
      expect(second.conversationId).not.toBe(first.conversationId);
      expect(await api.launches()).toHaveLength(2);
    },
  );

  it(
    "resumes the provider's conversation when the pull request comes back",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(({ index }) => [
        { session: `s-${index}` },
        ...answer(`Answer ${index}`),
        { readTurn: true },
      ]);

      for (const binding of [PR, OTHER_PR, PR]) {
        const turn = (await api.startTurn(binding)).body;
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === turn.id && event.outcome === "done",
        );
      }

      const launches = await api.launches();
      expect(launches).toHaveLength(3);
      expect(launches[0]!.argv).not.toContain("--resume");
      expect(launches[1]!.argv).not.toContain("--resume");
      const resume = launches[2]!.argv.indexOf("--resume");
      expect(launches[2]!.argv[resume + 1]).toBe("s-0");
    },
  );

  it(
    "cancels a running turn by interrupting it, and frees the slot",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(({ index }) =>
        index === 0
          ? [
              { readTurn: true },
              { stream: ["Thinking"] },
              { waitForInterrupt: true },
              { result: true },
              ...answer("After"),
              { readTurn: true },
            ]
          : [...answer("Entered"), { readTurn: true }],
      );
      await apiRequest(api.baseUrl, "/api/mcp/settings", { enabled: true });

      const turn = (await api.startTurn()).body;
      await api.waitForTurnEvent("text", (event) => event.turnId === turn.id);
      expect((await api.cancel(turn.id)).status).toBe(200);
      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === turn.id,
        ),
      ).toMatchObject({ outcome: "cancelled" });
      expect((await api.cancel(turn.id)).status).toBe(404);

      // The slot is free: a timesheet task starts at once, and the
      // conversation still takes its next turn.
      const run = await api.startTimesheetTask();
      expect(run.status).toBe(201);
      await vi.waitFor(
        async () =>
          expect(
            (await apiRequest(api.baseUrl, "/api/agent-runs/current")).body.run,
          ).toBeNull(),
        { timeout: 10_000 },
      );
      const next = (await api.startTurn()).body;
      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === next.id,
        ),
      ).toMatchObject({ outcome: "done" });
      expect(await api.launches()).toHaveLength(2);
    },
  );

  it(
    "ends the process of a turn that ignores the interrupt",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(
        () => [{ readTurn: true }, { stream: ["Stuck"] }, { hang: true }],
        { interruptGraceMs: 200 },
      );

      const turn = (await api.startTurn()).body;
      await api.waitForTurnEvent("text", (event) => event.turnId === turn.id);
      await api.cancel(turn.id);

      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === turn.id,
        ),
      ).toMatchObject({ outcome: "cancelled" });
      const turnEvent = named(api.events, "agent.turn").find(
        (event) => event.agent?.turn_id === turn.id,
      );
      expect(turnEvent).toMatchObject({
        outcome: "cancelled",
        agent: { stop_reason: "interrupt_timeout" },
      });
    },
  );

  it(
    "cancels a waiting turn without sending it",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(() => [
        { readTurn: true },
        { wait: 600 },
        { result: true },
        { readTurn: true },
      ]);

      const first = (await api.startTurn()).body;
      const second = (await api.startTurn()).body;
      expect((await api.cancel(second.id)).status).toBe(200);

      // It ends at once, while the turn ahead of it still runs.
      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === second.id,
        ),
      ).toMatchObject({ outcome: "cancelled" });
      expect(
        api
          .turnEvents()
          .some((event) => event.type === "ended" && event.turnId === first.id),
      ).toBe(false);
      expect((await api.cancel(second.id)).status).toBe(404);
      await api.waitForTurnEvent("ended", (event) => event.turnId === first.id);
      expect(await api.turnsRead()).toHaveLength(1);
      expect(api.eventsOf(second.id).map((event) => event.type)).toEqual([
        "waiting",
        "ended",
      ]);
    },
  );

  it(
    "closes an idle conversation and resumes it on the next turn",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(
        ({ index }) => [
          { session: `s-${index}` },
          ...answer("Hi"),
          { readTurn: true },
        ],
        { idleMs: 300 },
      );

      const first = (await api.startTurn()).body;
      expect(await api.waitForTurnEvent("conversation-closed")).toMatchObject({
        conversationId: first.conversationId,
        reason: "idle",
      });
      const second = (await api.startTurn()).body;
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === second.id,
      );

      const launches = await api.launches();
      expect(launches[1]!.argv).toEqual(
        expect.arrayContaining(["--resume", "s-0"]),
      );
    },
  );
});

describe("the one agent slot", () => {
  it(
    "runs a timesheet task's turn after a running turn, and leaves that conversation open",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(({ index }) =>
        index === 0
          ? [
              { readTurn: true },
              { wait: 800 },
              { result: true },
              { readTurn: true },
            ]
          : [...answer("Entered the week."), { readTurn: true }],
      );
      await apiRequest(api.baseUrl, "/api/mcp/settings", { enabled: true });

      const turn = (await api.startTurn()).body;
      await api.waitForTurnEvent(
        "started",
        (event) => event.turnId === turn.id,
      );
      const started = Date.now();
      const run = await api.startTimesheetTask();
      // The start answers at once: the run's turn waits for the slot.
      expect(run.status).toBe(201);
      expect(Date.now() - started).toBeLessThan(700);
      // Two timesheet tasks still can't run together.
      expect((await api.startTimesheetTask()).status).toBe(409);

      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === run.body.turnId && event.outcome === "done",
      );
      expect(api.eventsOf(run.body.turnId).map((event) => event.type)).toEqual([
        "waiting",
        "started",
        "text",
        "ended",
      ]);
      expect(api.eventsOf(run.body.turnId)[0]).toMatchObject({
        waitingFor: "turn",
      });
      await vi.waitFor(async () => expect(await api.currentRun()).toBeNull());
      // The pull request's conversation was never replaced.
      expect(
        api
          .turnEvents()
          .some(
            (event) =>
              event.type === "conversation-closed" &&
              event.conversationId === turn.conversationId,
          ),
      ).toBe(false);
    },
  );

  it(
    "makes a turn wait while a timesheet task runs, without stopping the task",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(({ index }) =>
        index === 0
          ? [
              { readTurn: true },
              { wait: 800 },
              { stream: ["Done."] },
              { result: true },
              { readTurn: true },
            ]
          : [...answer("Done waiting"), { readTurn: true }],
      );
      await apiRequest(api.baseUrl, "/api/mcp/settings", { enabled: true });

      const run = (await api.startTimesheetTask()).body;
      const turn = (await api.chat("chat-2")).body;

      expect(turn.state).toBe("waiting");
      expect(
        await api.waitForTurnEvent(
          "waiting",
          (event) => event.turnId === turn.id,
        ),
      ).toMatchObject({ waitingFor: "agent-run" });
      await api.waitForTurnEvent("ended", (event) => event.turnId === turn.id);
      expect(
        api.eventsOf(run.turnId).find((event) => event.type === "ended"),
      ).toMatchObject({ outcome: "done" });
      expect(await api.currentRun()).toBeNull();
      expect(api.eventsOf(turn.id).map((event) => event.type)).toEqual([
        "waiting",
        "started",
        "text",
        "ended",
      ]);
      // Once its run ended, the task chat's conversation made way for the
      // chat that took the agent.
      await api.waitForTurnEvent(
        "conversation-closed",
        (event) =>
          event.conversationId === run.conversationId &&
          event.reason === "replaced",
      );
    },
  );

  it(
    "turns MCP on when a timesheet task starts while it is off",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(() => [
        ...answer("Fine"),
        { readTurn: true },
      ]);

      const run = await api.startTimesheetTask();

      expect(run.status).toBe(201);
      expect(run.body.mcpTurnedOn).toBe(true);
      expect(
        (await apiRequest(api.baseUrl, "/api/mcp/settings")).body.enabled,
      ).toBe(true);
      const again = await api.startTimesheetTask().catch(() => undefined);
      expect(again?.body.mcpTurnedOn).toBeUndefined();
    },
  );
});

describe("a task chat (#1015)", () => {
  it(
    "streams the run as its chat's first turn, with the session tools, the user's tools and the browser",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(() => [
        { readTurn: true },
        { session: "s-task" },
        { mcp: { method: "tools/list" } },
        { stream: ["Opening ", "Workday"] },
        { result: true },
        { readTurn: true },
      ]);
      await apiRequest(api.baseUrl, "/api/mcp/settings", { enabled: true });

      const run = await api.startTimesheetTask({ chat: "task-chat-1" });

      expect(run.status).toBe(201);
      expect(run.body).toMatchObject({
        chat: "task-chat-1",
        turnId: expect.any(String),
        conversationId: expect.any(String),
        sessionId: expect.any(String),
      });
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === run.body.turnId && event.outcome === "done",
      );
      expect(
        api
          .eventsOf(run.body.turnId)
          .flatMap((event) => (event.type === "text" ? [event.text] : [])),
      ).toEqual(["Opening ", "Workday"]);
      const [prompt] = await api.turnsRead();
      expect(prompt).toContain(`Use the Ajour session ${run.body.sessionId}.`);
      expect(prompt).toContain("Enter the week of 2026-10-12.");
      const [list] = await api.mcpReplies();
      const tools = list!.reply.result.tools.map(
        (tool: { name: string }) => tool.name,
      );
      expect(tools).toEqual(
        expect.arrayContaining([
          "begin_session",
          "update_session",
          "end_session",
          "ask",
          "wait_for_answer",
          "list_projects",
          "edit_entries",
          "get_week_changes",
        ]),
      );
      const [launch] = await api.launches();
      expect(launch!.argv).toEqual(expect.arrayContaining(["mcp__playwright"]));
      await vi.waitFor(async () => expect(await api.currentRun()).toBeNull());
      const session = (await api.sessions()).find(
        (candidate) => candidate.id === run.body.sessionId,
      );
      expect(session?.state).toBe("done");
      // The chat stays open for what the user says next.
      expect(
        api.turnEvents().some((event) => event.type === "conversation-closed"),
      ).toBe(false);
    },
  );

  it(
    "ends the run as cancelled when its card's Stop stops the chat's turn",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(() => [
        { readTurn: true },
        { stream: ["Working"] },
        { waitForInterrupt: true },
        { readTurn: true },
      ]);
      await apiRequest(api.baseUrl, "/api/mcp/settings", { enabled: true });
      const run = (await api.startTimesheetTask()).body;
      await api.waitForTurnEvent(
        "text",
        (event) => event.turnId === run.turnId,
      );

      expect(
        (await apiRequest(api.baseUrl, `/api/agent-runs/${run.id}/stop`, {}))
          .status,
      ).toBe(200);

      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === run.turnId,
        ),
      ).toMatchObject({ outcome: "cancelled" });
      await vi.waitFor(async () => expect(await api.currentRun()).toBeNull());
      const session = (await api.sessions()).find(
        (candidate) => candidate.id === run.sessionId,
      );
      expect(session?.state).toBe("cancelled");
    },
  );

  it(
    "ends the run as cancelled when the chat's Stop cancels its turn",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(() => [
        { readTurn: true },
        { stream: ["Working"] },
        { waitForInterrupt: true },
        { readTurn: true },
      ]);
      await apiRequest(api.baseUrl, "/api/mcp/settings", { enabled: true });
      const run = (await api.startTimesheetTask()).body;
      await api.waitForTurnEvent(
        "text",
        (event) => event.turnId === run.turnId,
      );

      expect((await api.cancel(run.turnId)).status).toBe(200);

      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === run.turnId,
        ),
      ).toMatchObject({ outcome: "cancelled" });
      await vi.waitFor(async () => expect(await api.currentRun()).toBeNull());
      const session = (await api.sessions()).find(
        (candidate) => candidate.id === run.sessionId,
      );
      expect(session?.state).toBe("cancelled");
    },
  );
});

describe("a conversation's tools", () => {
  it(
    "binds the client to the pull request: Deck's reads, no data or session tool, even with MCP off",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(() => [
        { readTurn: true },
        { mcp: { method: "tools/list" } },
        {
          mcp: {
            method: "tools/call",
            params: { name: "list_projects", arguments: {} },
          },
        },
        {
          mcp: {
            method: "tools/call",
            params: {
              name: "begin_session",
              arguments: { title: "Review", estimateMinutes: 5 },
            },
          },
        },
        { result: true },
        { readTurn: true },
      ]);

      const turn = (await api.startTurn()).body;
      await api.waitForTurnEvent("ended", (event) => event.turnId === turn.id);

      const [list, projects, session] = await api.mcpReplies();
      expect(list).toMatchObject({ status: 200 });
      expect(
        list!.reply.result.tools.map((tool: { name: string }) => tool.name),
      ).toEqual([
        "read_hunks",
        "read_file",
        "read_threads",
        "read_guide",
        "submit_guide",
        // The chat's writes, which only a chat turn may call (#796).
        "add_draft_comment",
        "post_comment",
        "reply_to_thread",
        "resolve_thread",
        "submit_review",
        "edit_title",
        "set_draft",
      ]);
      for (const [reply, tool] of [
        [projects, "list_projects"],
        [session, "begin_session"],
      ] as const) {
        expect(reply!.reply.result.isError).toBe(true);
        expect(reply!.reply.result.content[0].text).toBe(
          `This conversation is bound to pull request ${PR_LABEL} at head ${PR.head}. Ajour refuses ${tool}, which is outside it. Use only the tools that tools/list returns.`,
        );
      }
      expect(
        named(api.events, "agent_tool.call").map((event) => [
          event.agent_tool?.name,
          event.outcome,
          event.outcome_reason,
        ]),
      ).toEqual([
        ["list_projects", "refused", "outside_pull_request"],
        ["begin_session", "refused", "outside_pull_request"],
      ]);
    },
  );

  it(
    "revokes the client when the conversation closes",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(({ index }) =>
        index === 0
          ? [...answer("One"), { readTurn: true }]
          : [
              { readTurn: true },
              { mcp: { method: "tools/list" } },
              { result: true },
              { readTurn: true },
            ],
      );
      const first = (await api.startTurn()).body;
      await api.waitForTurnEvent("ended", (event) => event.turnId === first.id);
      // The active clients: a revoked one leaves the list.
      const clients = async () =>
        (
          (await apiRequest(api.baseUrl, "/api/mcp/settings")).body.clients as {
            id: string;
          }[]
        ).map((client) => client.id);
      const [firstClient] = await clients();

      const second = (await api.startTurn(OTHER_PR)).body;
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === second.id,
      );

      const after = await clients();
      expect(after).toHaveLength(1);
      expect(after).not.toContain(firstClient);
      // The second conversation's client works; the first one's is revoked.
      const [list] = await api.mcpReplies();
      expect(list!.status).toBe(200);
    },
  );
});

describe("a conversation's wide events", () => {
  it(
    "log each turn and the conversation, never the message or the answer",
    { timeout: 20_000 },
    async () => {
      const message = "message-canary-5b1e";
      const text = "answer-canary-9c3d";
      const api = await startConversationApi(() => [
        { session: "s-1" },
        ...answer(text, " more"),
        { readTurn: true },
      ]);

      const turn = (await api.startTurn({ message })).body;
      await api.waitForTurnEvent("ended", (event) => event.turnId === turn.id);
      await api.startTurn(OTHER_PR);
      await api.waitForTurnEvent("conversation-closed");

      const [turnEvent] = named(api.events, "agent.turn");
      expect(turnEvent).toMatchObject({
        kind: "job",
        outcome: "ok",
        agent: {
          turn_id: turn.id,
          conversation_id: turn.conversationId,
          task: "deck.ask",
          cli: "claude-code",
          resumed: false,
          text_piece_count: 2,
          tool_call_count: 0,
        },
      });
      const [conversationEvent] = named(api.events, "agent.conversation");
      expect(conversationEvent).toMatchObject({
        kind: "job",
        outcome: "ok",
        agent: {
          conversation_id: turn.conversationId,
          client_id: expect.any(String),
          conversation_mode: "warm",
          turn_count: 1,
          launch_count: 1,
          resume_count: 0,
          close_reason: "replaced",
        },
        cleanup: { outcome: "ok", failed_steps: [] },
      });
      expect(
        named(api.events, "agent_run.start").map((event) => [
          event.agent?.task_id,
          event.agent?.turn_id !== undefined,
        ]),
      ).toEqual([
        ["deck.ask", true],
        ["deck.ask", true],
      ]);
      const logged = JSON.stringify(api.events);
      expect(logged).not.toContain(message);
      expect(logged).not.toContain(text);
    },
  );

  it(
    "logs a cancel request and the cancelled turn",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(() => [
        { readTurn: true },
        { waitForInterrupt: true },
        { result: true },
        { readTurn: true },
      ]);
      const turn = (await api.startTurn()).body;
      await api.waitForTurnEvent(
        "started",
        (event) => event.turnId === turn.id,
      );

      await api.cancel(turn.id);
      await api.waitForTurnEvent("ended", (event) => event.turnId === turn.id);
      await api.cancel("not-a-turn");

      expect(
        named(api.events, "agent_turn.cancel").map((event) => [
          event.outcome,
          event.outcome_reason,
          event.agent?.turn_id,
        ]),
      ).toEqual([
        ["ok", undefined, turn.id],
        ["refused", "not_running", "not-a-turn"],
      ]);
      expect(
        named(api.events, "agent.turn").find(
          (event) => event.agent?.turn_id === turn.id,
        ),
      ).toMatchObject({ outcome: "cancelled", agent: { stop_reason: "user" } });
    },
  );
});

/** The init event Claude Code prints, with the given MCP server status. */
const initLine = (status: string) =>
  JSON.stringify({
    type: "system",
    subtype: "init",
    session_id: "s-0",
    mcp_servers: [{ name: "ajour", status }],
  });

describe("a turn that goes wrong", () => {
  it(
    "fails a turn whose CLI dies, frees the slot, and resumes on the next turn",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(({ index }) =>
        index === 0
          ? [
              { session: "s-0" },
              { readTurn: true },
              { stream: ["Par"] },
              { stderr: "boom" },
              { exit: 3 },
            ]
          : [{ session: "s-1" }, ...answer("Back"), { readTurn: true }],
      );

      const first = (await api.startTurn()).body;
      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === first.id,
        ),
      ).toMatchObject({
        outcome: "failed",
        error: "Claude Code stopped: boom",
      });
      const second = await api.startTurn();

      expect(second.body).toMatchObject({
        state: "running",
        conversationId: first.conversationId,
      });
      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === second.body.id,
        ),
      ).toMatchObject({ outcome: "done" });
      const launches = await api.launches();
      expect(launches).toHaveLength(2);
      expect(launches[1]!.argv).toEqual(
        expect.arrayContaining(["--resume", "s-0"]),
      );
      expect(
        named(api.events, "agent.turn").find(
          (event) => event.agent?.turn_id === first.id,
        ),
      ).toMatchObject({
        outcome: "error",
        outcome_reason: "cli_exited",
        agent: { exit_code: 3, text_piece_count: 1 },
      });
    },
  );

  it(
    "ends a cancelled turn whose CLI exits but never closes, as a Windows shim's child keeps the pipes",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(
        ({ index }) =>
          index === 0
            ? [
                { session: "s-0" },
                { readTurn: true },
                { stream: ["Working"] },
                // Holds the output open after the CLI is ended.
                { escapee: 15_000 },
                { hang: true },
              ]
            : [{ session: "s-1" }, ...answer("Next"), { readTurn: true }],
        { interruptGraceMs: 100, killGraceMs: 300 },
      );

      const turn = (await api.startTurn()).body;
      await api.waitForTurnEvent("text", (event) => event.turnId === turn.id);
      await vi.waitFor(async () =>
        expect(
          (await readFile(reports.at(-1)!, "utf8")).includes("grandchildPid"),
        ).toBe(true),
      );
      const cancelledAt = Date.now();
      await api.cancel(turn.id);

      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === turn.id,
        ),
      ).toMatchObject({ outcome: "cancelled" });
      // The interrupt grace, the kill grace and a second, not the escapee's 15.
      expect(Date.now() - cancelledAt).toBeLessThan(5000);
      const next = await api.startTurn();
      expect(next.body.state).toBe("running");
      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === next.body.id,
        ),
      ).toMatchObject({ outcome: "done" });
    },
  );

  it(
    "fails a turn whose CLI goes quiet past the stall limit, and frees the slot",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(
        ({ index }) =>
          index === 0
            ? [
                { session: "s-0" },
                { readTurn: true },
                { stream: ["Hm"] },
                { hang: true },
              ]
            : [{ session: "s-1" }, ...answer("Awake"), { readTurn: true }],
        // The stall clock starts with the turn, so the limit also covers the
        // process starting. A turn that stalls before it's sent never reaches
        // the process, and the next turn would go to that process and hang.
        { stallMs: 1_500, killGraceMs: 300 },
      );

      const turn = (await api.startTurn()).body;

      // The CLI answered, then went quiet.
      await api.waitForTurnEvent(
        "text",
        (event) => event.turnId === turn.id && event.text === "Hm",
      );
      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === turn.id,
        ),
      ).toMatchObject({
        outcome: "failed",
        error: "The agent stopped answering.",
      });
      expect(
        named(api.events, "agent.turn").find(
          (event) => event.agent?.turn_id === turn.id,
        ),
      ).toMatchObject({
        outcome: "error",
        outcome_reason: "stalled",
        agent: { stop_reason: "stalled" },
      });
      const next = await api.startTurn();
      expect(next.body.state).toBe("running");
      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === next.body.id,
        ),
      ).toMatchObject({ outcome: "done" });
      // Ajour ended the quiet process, so the next turn ran on a new one.
      expect(await api.launches()).toHaveLength(2);
    },
  );

  it(
    "fails a turn whose process can't start, and closes the conversation",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(() => ({
        steps: [],
        // A file in a folder that doesn't exist can't be written.
        files: { [path.join("missing", "prompt.md")]: "x" },
      }));

      const turn = (await api.startTurn()).body;

      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === turn.id,
        ),
      ).toMatchObject({
        outcome: "failed",
        error: "Ajour could not start the agent.",
      });
      expect(await api.waitForTurnEvent("conversation-closed")).toMatchObject({
        conversationId: turn.conversationId,
        reason: "failed",
      });
      expect(
        named(api.events, "agent.turn").find(
          (event) => event.agent?.turn_id === turn.id,
        ),
      ).toMatchObject({
        outcome: "error",
        launch: { failed_step: "write_files" },
      });
      expect(await api.launches()).toEqual([]);
      expect(await api.clients()).toEqual([]);
    },
  );

  it(
    "fails a turn whose Ajour MCP server didn't start",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(() => [
        { stdout: initLine("failed") },
        { hang: true },
      ]);

      const turn = (await api.startTurn()).body;

      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === turn.id,
        ),
      ).toMatchObject({
        outcome: "failed",
        error: "The ajour MCP server did not start.",
      });
      expect(
        named(api.events, "agent.turn").find(
          (event) => event.agent?.turn_id === turn.id,
        ),
      ).toMatchObject({ outcome: "error", outcome_reason: "mcp_failed" });
    },
  );

  // Each ending ends the first turn's process. The queued turn waits for it
  // to finish, then runs on a new one, here about a new head.
  it.each([
    {
      ending: "the MCP server failing",
      first: [
        { readTurn: true },
        { stdout: initLine("failed") },
        { hang: true },
      ],
      outcome: {
        outcome: "failed",
        error: "The ajour MCP server did not start.",
      },
      cancel: false,
    },
    {
      ending: "the CLI exiting",
      first: [{ readTurn: true }, { stderr: "boom" }, { exit: 3 }],
      outcome: { outcome: "failed", error: "Claude Code stopped: boom" },
      cancel: false,
    },
    {
      ending: "the stall limit",
      first: [{ readTurn: true }, { hang: true }],
      outcome: { outcome: "failed", error: "The agent stopped answering." },
      cancel: false,
    },
    {
      // The CLI never answers the interrupt, so Ajour ends it.
      ending: "a cancel the CLI ignores",
      first: [{ readTurn: true }, { stream: ["Working"] }, { hang: true }],
      outcome: { outcome: "cancelled" },
      cancel: true,
    },
  ])(
    "runs a queued turn on a new process after $ending",
    { timeout: 20_000 },
    async ({ first: script, outcome, cancel }) => {
      const api = await startConversationApi(
        ({ index }) =>
          index === 0
            ? [{ session: "s-0" }, ...script]
            : [{ session: "s-0" }, ...answer("Next"), { readTurn: true }],
        { stallMs: 1500, killGraceMs: 300, interruptGraceMs: 100 },
      );

      const first = (await api.startTurn()).body;
      const queued = (await api.startTurn({ head: "c63e1f4" })).body;
      expect(queued.state).toBe("waiting");
      if (cancel) {
        await api.waitForTurnEvent(
          "text",
          (event) => event.turnId === first.id,
        );
        await api.cancel(first.id);
      }

      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === first.id,
        ),
      ).toMatchObject(outcome);
      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === queued.id,
        ),
      ).toMatchObject({ outcome: "done" });
      expect(api.eventsOf(queued.id)).toContainEqual(
        expect.objectContaining({ type: "text", text: "Next" }),
      );
      const launches = await api.launches();
      expect(launches).toHaveLength(2);
      expect(launches[1]!.argv).toEqual(
        expect.arrayContaining(["--resume", "s-0"]),
      );
      const read = await api.turnsRead();
      expect(read).toHaveLength(2);
      expect(read[1]).toContain("head changed from a41c9e2 to c63e1f4");
    },
  );

  it(
    "runs a queued turn after a turn whose resume found no conversation",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(
        ({ index }) =>
          index === 1
            ? [{ resumeFails: true }]
            : index === 0
              ? [{ session: "s-0" }, ...answer("First"), { readTurn: true }]
              : [
                  { session: "s-2" },
                  ...answer("Fresh"),
                  ...answer("Queued"),
                  { readTurn: true },
                ],
        { idleMs: 300 },
      );
      const first = (await api.startTurn()).body;
      await api.waitForTurnEvent("ended", (event) => event.turnId === first.id);
      await api.waitForTurnEvent("conversation-closed");

      const retried = (await api.startTurn()).body;
      const queued = (await api.startTurn()).body;

      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === retried.id,
        ),
      ).toMatchObject({ outcome: "done", historyLost: true });
      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === queued.id,
        ),
      ).toMatchObject({ outcome: "done" });
      expect(api.eventsOf(queued.id)).toContainEqual(
        expect.objectContaining({ type: "text", text: "Queued" }),
      );
      expect(await api.launches()).toHaveLength(3);
    },
  );

  it(
    "keeps a turn whose CLI reports progress only on stderr",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(
        () => [
          { session: "s-0" },
          { readTurn: true },
          // Quiet on stdout for 2.4 s, past the 1.5 s limit, which leaves room
          // for process startup before the first stderr line.
          ...Array.from({ length: 8 }, () => [
            { stderr: "Retrying the request" },
            { wait: 300 },
          ]).flat(),
          { stream: ["Done"] },
          { result: true },
          { readTurn: true },
        ],
        { stallMs: 1_500, killGraceMs: 300 },
      );

      const turn = (await api.startTurn()).body;

      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === turn.id,
        ),
      ).toMatchObject({ outcome: "done" });
    },
  );

  it(
    "starts the turn over without the history when the resume finds no conversation",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(
        ({ index }) =>
          index === 1
            ? [{ resumeFails: true }]
            : [
                { session: `s-${index}` },
                ...answer(index === 0 ? "First" : "Fresh"),
                { readTurn: true },
              ],
        { idleMs: 300 },
      );
      const first = (await api.startTurn()).body;
      await api.waitForTurnEvent("ended", (event) => event.turnId === first.id);
      await api.waitForTurnEvent("conversation-closed");

      const second = (await api.startTurn({ message: "Still there?" })).body;

      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === second.id,
        ),
      ).toEqual({
        type: "ended",
        turnId: second.id,
        conversationId: second.conversationId,
        outcome: "done",
        historyLost: true,
      });
      expect(api.eventsOf(second.id)).toContainEqual(
        expect.objectContaining({ type: "text", text: "Fresh" }),
      );
      const launches = await api.launches();
      expect(
        launches.map((launch) => launch.argv.includes("--resume")),
      ).toEqual([false, true, false]);
      const read = await api.turnsRead();
      expect(read).toHaveLength(2);
      expect(read[1]).toContain("could not be restored");
      expect(read[1]).toContain("Still there?");
      expect(
        named(api.events, "agent.turn").find(
          (event) => event.agent?.turn_id === second.id,
        ),
      ).toMatchObject({
        outcome: "ok",
        agent: { resumed: false, history_lost: true },
      });
    },
  );
});

describe("a conversation on Codex", () => {
  it(
    "runs one process per turn and resumes the thread for the next",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(
        ({ index }) => [
          { codexThread: "t-1" },
          { codexReadTurn: true },
          { codexMessage: index === 0 ? "First answer" : "Second answer" },
          { codexDone: true },
        ],
        { cli: "codex" },
      );

      const first = (await api.startTurn({ message: "Why?" })).body;
      await api.waitForTurnEvent("ended", (event) => event.turnId === first.id);
      const second = (await api.startTurn({ task: "deck.chat" })).body;
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === second.id,
      );

      expect(second.conversationId).toBe(first.conversationId);
      for (const [turn, text] of [
        [first, "First answer"],
        [second, "Second answer"],
      ] as const) {
        expect(api.eventsOf(turn.id).map((event) => event.type)).toEqual([
          "started",
          "text",
          "ended",
        ]);
        expect(api.eventsOf(turn.id)[1]).toMatchObject({ text });
        expect(api.eventsOf(turn.id)[2]).toMatchObject({ outcome: "done" });
      }
      const launches = await api.launches();
      expect(launches).toHaveLength(2);
      expect(launches[0]!.argv).not.toContain("resume");
      expect(launches[1]!.argv).toContain("resume");
      expect(launches[1]!.argv.slice(-2)).toEqual(["t-1", "-"]);
      const read = await api.codexTurnsRead();
      expect(read).toHaveLength(2);
      expect(read[0]).toContain("Why?");
      expect(
        named(api.events, "agent.turn").map((event) => event.agent?.resumed),
      ).toEqual([false, true]);
    },
  );

  it("fails a Codex turn its CLI fails", { timeout: 20_000 }, async () => {
    const api = await startConversationApi(
      () => [
        { codexThread: "t-1" },
        { codexReadTurn: true },
        { codexDone: "Rate limited." },
        { exit: 1 },
      ],
      { cli: "codex" },
    );

    const turn = (await api.startTurn()).body;

    expect(
      await api.waitForTurnEvent("ended", (event) => event.turnId === turn.id),
    ).toMatchObject({ outcome: "failed", error: "Rate limited." });
  });
});

/** One OpenCode turn the fake CLI answers: it reads it, streams `pieces`, and ends it. */
const acpAnswer = (...pieces: string[]) => [
  { acpReadTurn: true },
  { acpStream: pieces },
  { acpDone: true },
];

/** The line OpenCode logs when an MCP server doesn't start. */
const OPENCODE_MCP_FAILED =
  'timestamp=2026-11-24T07:15:29.127Z level=WARN run=12f67fb8 message="server unavailable" key=ajour type=remote status=failed';

describe("a conversation on OpenCode", () => {
  it(
    "keeps one warm ACP process across turns and streams their text, with MCP off",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(
        () => [
          { acpSession: "ses-0" },
          { acpReadTurn: true },
          { mcp: { method: "tools/list" } },
          { acpToolCall: true },
          { acpStream: ["Hel", "lo"] },
          { acpDone: true },
          ...acpAnswer("Second"),
          { acpReadTurn: true },
        ],
        { cli: "opencode" },
      );

      const first = (await api.startTurn({ message: "What does this do?" }))
        .body;
      await api.waitForTurnEvent("ended", (event) => event.turnId === first.id);
      const second = (await api.startTurn({ task: "deck.chat" })).body;
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === second.id,
      );

      expect(api.eventsOf(first.id)).toEqual([
        {
          type: "started",
          turnId: first.id,
          conversationId: first.conversationId,
        },
        expect.objectContaining({ type: "text", index: 0, text: "Hel" }),
        expect.objectContaining({ type: "text", index: 1, text: "lo" }),
        expect.objectContaining({ type: "ended", outcome: "done" }),
      ]);
      expect(second.conversationId).toBe(first.conversationId);
      expect(api.eventsOf(second.id)).toContainEqual(
        expect.objectContaining({ type: "text", text: "Second" }),
      );
      const launches = await api.launches();
      expect(launches).toHaveLength(1);
      expect(launches[0]!.argv[0]).toBe("acp");
      const read = await api.acpTurnsRead();
      expect(read).toHaveLength(2);
      expect(read[0]).toContain("What does this do?");
      // The client is bound to the pull request, so it lists no tool.
      const [list] = await api.mcpReplies();
      expect(list).toMatchObject({ status: 200 });
      expect(
        list!.reply.result.tools.map((tool: { name: string }) => tool.name),
      ).toEqual([
        "read_hunks",
        "read_file",
        "read_threads",
        "read_guide",
        "submit_guide",
        // The chat's writes, which only a chat turn may call (#796).
        "add_draft_comment",
        "post_comment",
        "reply_to_thread",
        "resolve_thread",
        "submit_review",
        "edit_title",
        "set_draft",
      ]);
      expect(
        named(api.events, "agent.turn").find(
          (event) => event.agent?.turn_id === first.id,
        ),
      ).toMatchObject({
        outcome: "ok",
        agent: { cli: "opencode", tool_call_count: 1, text_piece_count: 2 },
      });
    },
  );

  it(
    "cancels a running turn with session/cancel and keeps the process",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(
        () => [
          { acpReadTurn: true },
          { acpStream: ["Thinking"] },
          { acpWaitForCancel: true },
          { acpDone: true },
          ...acpAnswer("After"),
          { acpReadTurn: true },
        ],
        { cli: "opencode" },
      );

      const turn = (await api.startTurn()).body;
      await api.waitForTurnEvent("text", (event) => event.turnId === turn.id);
      expect((await api.cancel(turn.id)).status).toBe(200);

      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === turn.id,
        ),
      ).toMatchObject({ outcome: "cancelled" });
      const next = (await api.startTurn()).body;
      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === next.id,
        ),
      ).toMatchObject({ outcome: "done" });
      expect(await api.launches()).toHaveLength(1);
      expect(
        named(api.events, "agent.turn").find(
          (event) => event.agent?.turn_id === turn.id,
        ),
      ).toMatchObject({ outcome: "cancelled", agent: { stop_reason: "user" } });
    },
  );

  it(
    "loads the session again after an idle close, without replaying its history",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(
        ({ index }) => [
          { acpSession: `ses-${index}` },
          ...acpAnswer(`Answer ${index}`),
          { acpReadTurn: true },
        ],
        { cli: "opencode", idleMs: 300 },
      );

      const first = (await api.startTurn()).body;
      expect(await api.waitForTurnEvent("conversation-closed")).toMatchObject({
        conversationId: first.conversationId,
        reason: "idle",
      });
      const second = (await api.startTurn()).body;
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === second.id,
      );

      expect(await api.launches()).toHaveLength(2);
      expect(await api.acpLoads()).toEqual(["ses-0"]);
      // The fake replays "An earlier answer" before the load answers.
      expect(
        api
          .eventsOf(second.id)
          .flatMap((event) => (event.type === "text" ? [event.text] : [])),
      ).toEqual(["Answer 1"]);
      expect(
        named(api.events, "agent.turn").find(
          (event) => event.agent?.turn_id === second.id,
        ),
      ).toMatchObject({ outcome: "ok", agent: { resumed: true } });
    },
  );

  it(
    "starts the turn over without the history when the session to load is gone",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(
        ({ index }) =>
          index === 1
            ? [{ acpLoadFails: true }, { acpReadTurn: true }]
            : [
                { acpSession: `ses-${index}` },
                ...acpAnswer(index === 0 ? "First" : "Fresh"),
                { acpReadTurn: true },
              ],
        { cli: "opencode", idleMs: 300 },
      );
      const first = (await api.startTurn()).body;
      await api.waitForTurnEvent("ended", (event) => event.turnId === first.id);
      await api.waitForTurnEvent("conversation-closed");

      const second = (await api.startTurn({ message: "Still there?" })).body;

      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === second.id,
        ),
      ).toMatchObject({ outcome: "done", historyLost: true });
      expect(api.eventsOf(second.id)).toContainEqual(
        expect.objectContaining({ type: "text", text: "Fresh" }),
      );
      expect(await api.launches()).toHaveLength(3);
      expect(await api.acpLoads()).toEqual(["ses-0"]);
      const read = await api.acpTurnsRead();
      expect(read).toHaveLength(2);
      expect(read[1]).toContain("could not be restored");
      expect(read[1]).toContain("Still there?");
    },
  );

  it.each([
    {
      ending: "its MCP server fails",
      script: [{ acpHoldSession: true }, { stderr: OPENCODE_MCP_FAILED }],
      cancel: false,
      outcome: {
        outcome: "failed",
        error: "The ajour MCP server did not start.",
      },
    },
    {
      ending: "the user cancels",
      script: [{ acpHoldSession: true }],
      cancel: true,
      outcome: { outcome: "cancelled" },
    },
  ])(
    "keeps the session to load when $ending while it loads",
    { timeout: 30_000 },
    async ({ script, cancel, outcome }) => {
      const api = await startConversationApi(
        ({ index }) =>
          index === 1
            ? [...script, { hang: true }]
            : [
                { acpSession: `ses-${index}` },
                ...acpAnswer(`Answer ${index}`),
                { acpReadTurn: true },
              ],
        { cli: "opencode", idleMs: 300, killGraceMs: 300 },
      );
      const first = (await api.startTurn()).body;
      await api.waitForTurnEvent("ended", (event) => event.turnId === first.id);
      await api.waitForTurnEvent("conversation-closed");

      const loading = (await api.startTurn()).body;
      if (cancel) {
        await vi.waitFor(async () =>
          expect(await api.acpLoads()).toHaveLength(1),
        );
        await api.cancel(loading.id);
      }
      const ended = await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === loading.id,
      );
      expect(ended).toMatchObject(outcome);
      expect(ended).not.toHaveProperty("historyLost");
      const next = (await api.startTurn()).body;
      const nextEnded = await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === next.id,
      );

      // The process that was loading it never said the session was gone,
      // so the next one loads it again.
      expect(nextEnded).toMatchObject({ outcome: "done" });
      expect(nextEnded).not.toHaveProperty("historyLost");
      expect(await api.launches()).toHaveLength(3);
      expect((await api.acpLoads()).at(-1)).toBe("ses-0");
    },
  );

  it(
    "ends a process whose session didn't open, and runs the next turn on a new one",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(
        ({ index }) =>
          index === 0
            ? [{ acpNewFails: "Model not found" }, { hang: true }]
            : [...acpAnswer("Opened"), { acpReadTurn: true }],
        { cli: "opencode", killGraceMs: 300 },
      );

      const turn = (await api.startTurn()).body;
      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === turn.id,
        ),
      ).toMatchObject({ outcome: "failed", error: "Model not found" });
      const next = (await api.startTurn()).body;

      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === next.id,
        ),
      ).toMatchObject({ outcome: "done" });
      expect(await api.launches()).toHaveLength(2);
    },
  );

  it(
    "fails a turn whose Ajour MCP server didn't start, which OpenCode only logs",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(
        () => [{ stderr: OPENCODE_MCP_FAILED }, { hang: true }],
        { cli: "opencode", killGraceMs: 300 },
      );

      const turn = (await api.startTurn()).body;

      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === turn.id,
        ),
      ).toMatchObject({
        outcome: "failed",
        error: "The ajour MCP server did not start.",
      });
      expect(
        named(api.events, "agent.turn").find(
          (event) => event.agent?.turn_id === turn.id,
        ),
      ).toMatchObject({ outcome: "error", outcome_reason: "mcp_failed" });
    },
  );

  it(
    "fails a turn whose provider failed, which OpenCode only logs, and keeps the process",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(
        () => [
          { acpReadTurn: true },
          {
            stderr:
              'timestamp=2026-11-24T07:22:39.894Z level=ERROR message="stream error" providerID=opencode error.error="AI_APICallError: Free usage limit reached."',
          },
          // OpenCode answers the prompt only once it is cancelled.
          { acpWaitForCancel: true },
          { acpDone: true },
          ...acpAnswer("Back"),
          { acpReadTurn: true },
        ],
        { cli: "opencode" },
      );

      const turn = (await api.startTurn()).body;

      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === turn.id,
        ),
      ).toMatchObject({
        outcome: "failed",
        error: "Free usage limit reached.",
      });
      const next = (await api.startTurn()).body;
      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === next.id,
        ),
      ).toMatchObject({ outcome: "done" });
      expect(await api.launches()).toHaveLength(1);
    },
  );

  it("fails a turn its prompt request fails", { timeout: 20_000 }, async () => {
    const api = await startConversationApi(
      () => [
        { acpReadTurn: true },
        { acpDone: "Model not found" },
        { acpReadTurn: true },
      ],
      { cli: "opencode" },
    );

    const turn = (await api.startTurn()).body;

    expect(
      await api.waitForTurnEvent("ended", (event) => event.turnId === turn.id),
    ).toMatchObject({ outcome: "failed", error: "Model not found" });
  });
});

describe("a conversation across heads", () => {
  const NEW_HEAD = "c63e1f4";

  it(
    "keeps the conversation for a new head, rebinds its tools and tells the agent",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(() => [
        { session: "s-0" },
        ...answer("At the old head"),
        { readTurn: true },
        {
          mcp: {
            method: "tools/call",
            params: { name: "list_projects", arguments: {} },
          },
        },
        { result: true },
        { readTurn: true },
      ]);

      const first = (await api.startTurn()).body;
      await api.waitForTurnEvent("ended", (event) => event.turnId === first.id);
      const second = (await api.startTurn({ head: NEW_HEAD })).body;
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === second.id,
      );

      expect(second).toMatchObject({
        conversationId: first.conversationId,
        head: NEW_HEAD,
      });
      expect(
        api.turnEvents().some((event) => event.type === "conversation-closed"),
      ).toBe(false);
      expect(await api.launches()).toHaveLength(1);
      const read = await api.turnsRead();
      expect(read[1]).toContain(
        `The pull request's head changed from ${PR.head} to ${NEW_HEAD}.`,
      );
      expect(read[0]).not.toContain("head changed");
      // The same client, bound to the new head.
      const [refused] = await api.mcpReplies();
      expect(refused!.reply.result.content[0].text).toContain(
        `bound to pull request ${PR_LABEL} at head ${NEW_HEAD}.`,
      );
      expect(await api.clients()).toHaveLength(1);
      expect(
        named(api.events, "agent.turn").map(
          (event) => event.agent?.head_changed,
        ),
      ).toEqual([undefined, true]);
    },
  );

  it(
    "tells a resumed conversation when its pull request's head moved meanwhile",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(({ index }) => [
        { session: `s-${index}` },
        ...answer(`Answer ${index}`),
        { readTurn: true },
      ]);

      for (const binding of [PR, OTHER_PR, { ...PR, head: NEW_HEAD }]) {
        const turn = (await api.startTurn(binding)).body;
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === turn.id && event.outcome === "done",
        );
      }

      const launches = await api.launches();
      expect(launches[2]!.argv).toEqual(
        expect.arrayContaining(["--resume", "s-0"]),
      );
      const read = await api.turnsRead();
      expect(read[2]).toContain(
        `The pull request's head changed from ${PR.head} to ${NEW_HEAD}.`,
      );
    },
  );
});

describe("a timesheet chat's conversation (ADR 0025)", () => {
  const CONTEXT = {
    today: "2026-11-25",
    weekOf: "2026-11-23",
    selectedEntryIds: ["entry-1", "entry-2"],
  };

  it(
    "runs with MCP off and no Deck consent, with the page's context in its turn",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(() => [
        ...answer("Done."),
        { readTurn: true },
      ]);

      const started = await api.chat("chat-1", { context: CONTEXT });

      expect(started.status).toBe(201);
      expect(started.body).toMatchObject({
        task: "timesheet.chat",
        chat: "chat-1",
        state: "running",
      });
      expect(started.body).not.toHaveProperty("pullRequest");
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === started.body.id && event.outcome === "done",
      );
      const [read] = await api.turnsRead();
      expect(read).toContain("Today is 2026-11-25.");
      expect(read).toContain("The page shows the week of Monday 2026-11-23");
      expect(read).toContain(
        'The user selected these entries: entry-1, entry-2. "These" and "the selected entries" mean them.',
      );
      expect(read).toContain("Rename these notes to Review.");
      // Its own client, which Ajour revokes when the conversation closes.
      expect((await api.clients()).map((client) => client.name)).toEqual([
        "Claude Code, timesheet chat",
      ]);
    },
  );

  it(
    "gives its client every data tool and no session tool, and sends its calls with their turn",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(() => [
        { readTurn: true },
        { mcp: { method: "tools/list" } },
        {
          mcp: {
            method: "tools/call",
            params: { name: "get_running_timer", arguments: {} },
          },
        },
        {
          mcp: {
            method: "tools/call",
            params: {
              name: "begin_session",
              arguments: { title: "Rename", estimateMinutes: 5 },
            },
          },
        },
        { result: true },
        // A call after its turn ended, which nothing the user asked for runs.
        { wait: 300 },
        {
          mcp: {
            method: "tools/call",
            params: { name: "get_running_timer", arguments: {} },
          },
        },
        { readTurn: true },
      ]);
      api.answerToolCalls(() => ({ running: null }));

      const turn = (await api.chat("chat-1")).body;
      await api.waitForTurnEvent("ended", (event) => event.turnId === turn.id);
      await vi.waitFor(async () =>
        expect(await api.mcpReplies()).toHaveLength(4),
      );

      const [list, timer, session, late] = await api.mcpReplies();
      const names = list!.reply.result.tools.map(
        (tool: { name: string }) => tool.name,
      );
      expect([...names].sort()).toEqual(
        [
          ...Object.keys(readToolInputSchemas),
          ...Object.keys(writeToolInputSchemas),
          ...Object.keys(apiReadToolInputSchemas),
          ...Object.keys(apiWriteToolInputSchemas),
        ].sort(),
      );
      expect(names).toContain("edit_entries");
      expect(names).toContain("submit_week");
      for (const tool of Object.keys(sessionToolInputSchemas)) {
        expect(names).not.toContain(tool);
      }
      expect(timer!.reply.result.structuredContent).toEqual({ running: null });
      expect(api.toolCalls()).toHaveLength(1);
      expect(api.toolCalls()[0]).toMatchObject({
        tool: "get_running_timer",
        turn: { turnId: turn.id, conversationId: turn.conversationId },
      });
      expect(session!.reply.result.isError).toBe(true);
      expect(session!.reply.result.content[0].text).toBe(
        "A timesheet chat has no agent session, so Ajour refuses begin_session. Answer in your reply instead: the user reads it in the chat. Use only the tools that tools/list returns.",
      );
      expect(late!.reply.result.isError).toBe(true);
      expect(late!.reply.result.content[0].text).toBe(
        "This chat's turn has ended, so Ajour refuses get_running_timer. Wait for the user's next message.",
      );
      expect(
        named(api.events, "agent_tool.call").map((event) => [
          event.agent_tool?.name,
          event.outcome,
          event.outcome_reason,
        ]),
      ).toEqual([
        ["get_running_timer", "ok", undefined],
        ["begin_session", "refused", "outside_chat"],
        ["get_running_timer", "refused", "chat_turn_ended"],
      ]);
    },
  );

  it(
    "keeps one conversation per chat: another chat replaces it, and coming back resumes it",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(({ index }) => [
        { session: `s-${index}` },
        ...answer(`Answer ${index}`),
        { readTurn: true },
      ]);

      const turns = [];
      for (const chat of ["chat-1", "chat-2", "chat-1"]) {
        const turn = (await api.chat(chat)).body;
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === turn.id && event.outcome === "done",
        );
        turns.push(turn);
      }

      expect(new Set(turns.map((turn) => turn.conversationId)).size).toBe(3);
      const launches = await api.launches();
      expect(launches).toHaveLength(3);
      expect(launches[1]!.argv).not.toContain("--resume");
      const resume = launches[2]!.argv.indexOf("--resume");
      expect(launches[2]!.argv[resume + 1]).toBe("s-0");
    },
  );

  it(
    "replaces a pull request's conversation, which resumes when Deck comes back, and the reverse",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(({ index }) => [
        { session: `s-${index}` },
        ...answer(`Answer ${index}`),
        { readTurn: true },
      ]);

      const deck = (await api.startTurn()).body;
      await api.waitForTurnEvent("ended", (event) => event.turnId === deck.id);
      const chat = (await api.chat("chat-1")).body;
      expect(await api.waitForTurnEvent("conversation-closed")).toEqual({
        type: "conversation-closed",
        conversationId: deck.conversationId,
        reason: "replaced",
      });
      await api.waitForTurnEvent("ended", (event) => event.turnId === chat.id);
      const back = (await api.startTurn()).body;
      expect(
        await api.waitForTurnEvent(
          "conversation-closed",
          (event) => event.conversationId === chat.conversationId,
        ),
      ).toMatchObject({ reason: "replaced" });
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === back.id && event.outcome === "done",
      );

      expect(back).toMatchObject({ task: "deck.ask", ...PR });
      const launches = await api.launches();
      expect(launches).toHaveLength(3);
      const resume = launches[2]!.argv.indexOf("--resume");
      expect(launches[2]!.argv[resume + 1]).toBe("s-0");
      // Each conversation's client went with it.
      expect((await api.clients()).map((client) => client.name)).toEqual([
        "Claude Code, pull request conversation",
      ]);
    },
  );

  it(
    "refuses a scheduled run's message while another chat's turn goes, without stopping it, and takes it once that turn ended (#1022)",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(({ index }) => [
        { session: `s-${index}` },
        { wait: 1500 },
        ...answer(`Answer ${index}`),
        { readTurn: true },
      ]);

      const users = (await api.chat("chat-1")).body;
      const refused = await api.chat("scheduled-1", { whenIdle: true });

      expect(refused.status).toBe(409);
      expect(refused.body.error).toBe("Another agent turn or run is going.");
      // The user's turn ends as it would have.
      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === users.id,
        ),
      ).toMatchObject({ outcome: "done" });
      const scheduled = await api.chat("scheduled-1", { whenIdle: true });
      expect(scheduled.status).toBe(201);
      await api.waitForTurnEvent(
        "ended",
        (event) =>
          event.turnId === scheduled.body.id && event.outcome === "done",
      );
      expect(await api.launches()).toHaveLength(2);
    },
  );

  describe("a scheduled run's start checks its claim (#1021)", () => {
    const TASK = {
      name: "Daily commits",
      prompt: "Turn today's commits into entries.",
      time: "18:00",
      days: [0, 1, 2, 3, 4, 5, 6],
      timeZone: "America/Montreal",
    };

    /** A task with a run claimed, as its window would, and that run's start. */
    async function claimed(
      kind: "scheduled" | "now" = "scheduled",
      extra: Record<string, unknown> = {},
    ) {
      const api = await startConversationApi(({ index }) => [
        { session: `s-${index}` },
        ...answer(`Answer ${index}`),
        { readTurn: true },
      ]);
      const task = (
        await apiRequest(api.baseUrl, "/api/scheduled-tasks", {
          ...TASK,
          ...extra,
        })
      ).body;
      const occurrence = new Date(Date.now() - 60_000).toISOString();
      const claim = await apiRequest(
        api.baseUrl,
        `/api/scheduled-tasks/${task.id}/occurrences`,
        {
          kind,
          ...(kind === "scheduled" ? { activeFrom: task.activeFrom } : {}),
          occurrence,
          outcome: "running",
          chat: "scheduled-1",
        },
      );
      expect(claim.status).toBe(200);
      const edit = (body: Record<string, unknown>) =>
        apiRequest(api.baseUrl, `/api/scheduled-tasks/${task.id}`, body);
      const start = (scheduled: Record<string, unknown> = {}) =>
        api.chat("scheduled-1", {
          whenIdle: true,
          message: TASK.prompt,
          scheduled: {
            taskId: task.id,
            occurrence,
            kind,
            ...(kind === "scheduled" ? { activeFrom: task.activeFrom } : {}),
            ...scheduled,
          },
        });
      const lastRun = async () =>
        (
          (await apiRequest(api.baseUrl, "/api/scheduled-tasks")).body as any[]
        ).find((candidate) => candidate.id === task.id).lastRun;
      return { api, task, edit, start, lastRun };
    }

    it("refuses for good a start of a task turned off after its claim, and stops its run", async () => {
      const { api, edit, start, lastRun } = await claimed();
      await edit({ enabled: false });

      const refused = await start();

      expect(refused.status).toBe(409);
      expect(refused.body.reason).toBe("disabled");
      expect(await lastRun()).toMatchObject({ outcome: "stopped" });
      expect(await api.launches()).toHaveLength(0);
    });

    it("refuses for good a start of a task whose time changed after its claim", async () => {
      const { api, edit, start, lastRun } = await claimed();
      await edit({ time: "19:30" });

      const refused = await start();

      expect(refused.status).toBe(409);
      expect(refused.body.reason).toBe("changed");
      expect(await lastRun()).toMatchObject({ outcome: "stopped" });
      expect(await api.launches()).toHaveLength(0);
    });

    it("refuses a start of a task removed after its claim", async () => {
      const { api, task, start } = await claimed();
      await fetch(`${api.baseUrl}/api/scheduled-tasks/${task.id}`, {
        method: "DELETE",
        headers: { ...windowTokenHeader, Origin: TEST_ORIGIN },
      });

      const refused = await start();

      expect(refused.status).toBe(409);
      expect(refused.body.reason).toBe("gone");
    });

    it("takes a start after an edit that leaves its times alone", async () => {
      const { api, edit, start } = await claimed();
      await edit({ name: "Evening commits" });

      const started = await start();

      expect(started.status).toBe(201);
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === started.body.id && event.outcome === "done",
      );
    });

    it("refuses for good a start whose prompt was edited after its claim, Run now too", async () => {
      for (const kind of ["scheduled", "now"] as const) {
        const { api, edit, start, lastRun } = await claimed(kind);
        await edit({ prompt: "Only summarize. Do not write entries." });

        const refused = await start();

        expect(refused.status).toBe(409);
        expect(refused.body.reason).toBe("changed");
        expect(await lastRun()).toMatchObject({ outcome: "stopped" });
        expect(await api.launches()).toHaveLength(0);
      }
    });

    const capture = { window: "Calendar", app: "Outlook" };

    it.each([
      ["another window", { capture: { window: "Inbox", app: "Outlook" } }],
      ["no window", { capture: null }],
      // The keys it presses first are part of what it reads (#1046).
      ["other keys first", { capture: { ...capture, keys: ["Ctrl+2"] } }],
      // And so are the keys it presses after.
      ["other keys after", { capture: { ...capture, keysAfter: ["Ctrl+1"] } }],
    ])(
      "refuses for good a start whose desktop app changed after its claim: %s (#1025)",
      async (_name, change) => {
        const { api, edit, start, lastRun } = await claimed("now", {
          capture,
        });
        await edit(change);

        const refused = await start({ capture });

        expect(refused.status).toBe(409);
        expect(refused.body.reason).toBe("changed");
        expect(await lastRun()).toMatchObject({ outcome: "stopped" });
        expect(await api.launches()).toHaveLength(0);
      },
    );

    it("refuses a start that captured nothing for a task that reads an app (#1025)", async () => {
      const unread = await claimed("now", { capture });
      expect((await unread.start()).body.reason).toBe("changed");
    });

    it("takes a start that captured what its claim read, keys included (#1025, #1046)", async () => {
      const { api, start } = await claimed("now", { capture });
      const started = await start({ capture });
      expect(started.status).toBe(201);
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === started.body.id && event.outcome === "done",
      );

      // A start that names the keys it pressed, before and after, as its
      // claim read them.
      const pressing = {
        ...capture,
        keys: ["Ctrl+2"],
        keysAfter: ["Ctrl+1"],
      };
      const withKeys = await claimed("now", { capture: pressing });
      const pressed = await withKeys.start({ capture: pressing });
      expect(pressed.status).toBe(201);
      await withKeys.api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === pressed.body.id && event.outcome === "done",
      );
    });

    it("takes Run now's start of a task that is off", async () => {
      const { api, edit, start } = await claimed("now");
      await edit({ enabled: false });

      const started = await start();

      expect(started.status).toBe(201);
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === started.body.id && event.outcome === "done",
      );
    });

    it(
      "gives the chat Playwright MCP only while the task's record has Use the browser on, read again at each of the chat's turns (#1025)",
      { timeout: 30_000 },
      async () => {
        const api = await startConversationApi(({ index }) => [
          { session: `s-${index}` },
          ...answer(`Answer ${index}`),
          ...answer(`Again ${index}`),
          { readTurn: true },
        ]);
        const run = async (browser: boolean, chat: string) => {
          const task = (
            await apiRequest(api.baseUrl, "/api/scheduled-tasks", {
              ...TASK,
              name: chat,
              browser,
            })
          ).body;
          expect(task.browser).toBe(browser);
          const occurrence = new Date(Date.now() - 60_000).toISOString();
          await apiRequest(
            api.baseUrl,
            `/api/scheduled-tasks/${task.id}/occurrences`,
            { kind: "now", occurrence, outcome: "running", chat },
          );
          const started = await api.chat(chat, {
            whenIdle: true,
            message: TASK.prompt,
            scheduled: { taskId: task.id, occurrence, kind: "now" },
          });
          expect(started.status).toBe(201);
          await api.waitForTurnEvent(
            "ended",
            (event) => event.turnId === started.body.id,
          );
          return task as { id: string };
        };
        const usesBrowser = (launch: Launch) =>
          launch.argv.includes("mcp__playwright");

        const plain = await run(false, "plain-1");
        const browsing = await run(true, "browser-1");
        const next = async (chat: string) => {
          const turn = await api.chat(chat, { continues: true });
          expect(turn.status).toBe(201);
          await api.waitForTurnEvent(
            "ended",
            (event) => event.turnId === turn.body.id,
          );
        };
        const setBrowser = (id: string, browser: boolean) =>
          apiRequest(api.baseUrl, `/api/scheduled-tasks/${id}`, { browser });
        // The user's next message in that chat keeps it.
        await next("browser-1");
        // Each later turn reads the task's record again, never the window.
        await setBrowser(browsing.id, false);
        await next("browser-1");
        await setBrowser(plain.id, true);
        await next("plain-1");

        const launches = await api.launches();
        expect(launches.map(usesBrowser)).toEqual([false, true, false, true]);
      },
    );

    /** A scheduled task with Use the browser on, run once in its chat. */
    async function browserRun(
      api: Awaited<ReturnType<typeof startConversationApi>>,
      chat: string,
    ) {
      const task = (
        await apiRequest(api.baseUrl, "/api/scheduled-tasks", {
          ...TASK,
          name: chat,
          browser: true,
        })
      ).body;
      const occurrence = new Date(Date.now() - 60_000).toISOString();
      await apiRequest(
        api.baseUrl,
        `/api/scheduled-tasks/${task.id}/occurrences`,
        { kind: "now", occurrence, outcome: "running", chat },
      );
      const started = await api.chat(chat, {
        whenIdle: true,
        message: TASK.prompt,
        scheduled: { taskId: task.id, occurrence, kind: "now" },
      });
      expect(started.status).toBe(201);
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === started.body.id,
      );
      return started.body;
    }

    it(
      "opens a new browser chat when the browser mode changed, instead of keeping the old mode (#1025)",
      { timeout: 30_000 },
      async () => {
        const api = await startConversationApi(({ index }) => [
          { session: `s-${index}` },
          ...answer(`Answer ${index}`),
          ...answer(`Again ${index}`),
          { readTurn: true },
        ]);
        const first = await browserRun(api, "browser-1");
        await apiRequest(api.baseUrl, "/api/agents/settings", {
          browserMode: "ajour-chrome",
        });
        const next = (await api.chat("browser-1", { continues: true })).body;
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === next.id,
        );

        expect(next.conversationId).not.toBe(first.conversationId);
        expect(await api.launches()).toHaveLength(2);
      },
    );

    /**
     * The user opens Ajour's Chrome from Settings first: its first tab is
     * theirs, so an agent's tab is the second.
     */
    async function openUserWindow(
      api: Awaited<ReturnType<typeof startConversationApi>>,
    ) {
      expect(
        (await apiRequest(api.baseUrl, "/api/agents/browser/open", {})).body,
      ).toEqual({ started: true });
      api.chromes[0]!.openPages[0]!.address = "https://start.example/";
    }

    /** A tool call on Ajour's Chrome window, as an agent's Playwright MCP makes it. */
    const LIST_TABS = {
      browserMcp: {
        method: "tools/call",
        params: { name: "browser_tabs", arguments: { action: "list" } },
      },
    };

    it(
      "keeps a warm browser chat open when a plugin run starts, both driving the one Chrome Ajour keeps (ADR 0032)",
      { timeout: 30_000 },
      async () => {
        const api = await startConversationApi(
          ({ index }) => [
            { session: `s-${index}` },
            { readTurn: true },
            LIST_TABS,
            { stream: [`Answer ${index}`] },
            { result: true },
            { readTurn: true },
          ],
          // The plugin run's task chat is the second conversation (#1015).
          { browserMode: "ajour-chrome" },
        );
        await apiRequest(api.baseUrl, "/api/mcp/settings", { enabled: true });
        const chat = await browserRun(api, "browser-1");

        expect((await api.startTimesheetTask()).status).toBe(201);
        await vi.waitFor(async () =>
          expect(await api.browserReplies()).toHaveLength(2),
        );

        // The run never closed the chat: one Chrome, still open. Once the
        // run is over, its own task chat is the one that gives way (#1015).
        expect(
          api
            .turnEvents()
            .some(
              (event) =>
                event.type === "conversation-closed" &&
                event.conversationId === chat.conversationId,
            ),
        ).toBe(false);
        expect(api.chromes).toHaveLength(1);
        expect(api.chromes[0]!.closed).toBe(false);
        for (const { status, reply } of await api.browserReplies()) {
          expect(status).toBe(200);
          expect(reply.error).toBeUndefined();
        }
        // The chat's process was never ended for the run.
        expect(await api.launches()).toHaveLength(2);
      },
    );

    it(
      "keeps Ajour's Chrome window open between a Codex chat's answers, each from its own process (ADR 0032)",
      { timeout: 30_000 },
      async () => {
        const api = await startConversationApi(
          () => [
            { codexThread: "t-1" },
            { codexReadTurn: true },
            LIST_TABS,
            { codexMessage: "Sign in in the Chrome window, then reply." },
            { codexDone: true },
          ],
          { cli: "codex", browserMode: "ajour-chrome" },
        );
        await openUserWindow(api);
        const first = await browserRun(api, "browser-1");
        // The agent stopped at a sign-in on its tab; the user signs in there.
        api.chromes[0]!.openPages[1]!.address = "https://login.example/";
        const next = (
          await api.chat("browser-1", { continues: true, message: "Done" })
        ).body;
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === next.id,
        );

        expect(next.conversationId).toBe(first.conversationId);
        expect(await api.launches()).toHaveLength(2);
        expect(api.chromes).toHaveLength(1);
        expect(api.chromes[0]!.closed).toBe(false);
        const replies = await api.browserReplies();
        expect(replies).toHaveLength(2);
        for (const { status, reply } of replies) {
          expect(status).toBe(200);
          expect(reply.error).toBeUndefined();
        }
        // The next answer's process continues on the chat's page, not on the
        // first tab, which is the user's.
        expect(await api.currentTabs()).toEqual([
          "about:blank",
          "https://login.example/",
        ]);
      },
    );

    it(
      "keeps Ajour's Chrome window open between a warm Claude Code chat's answers, on the page it stopped at (ADR 0032)",
      { timeout: 30_000 },
      async () => {
        const api = await startConversationApi(
          () => [
            { session: "s-1" },
            { readTurn: true },
            LIST_TABS,
            { stream: ["Sign in in the Chrome window, then reply."] },
            { result: true },
            { readTurn: true },
            LIST_TABS,
            { stream: ["Signed in."] },
            { result: true },
            { readTurn: true },
          ],
          { browserMode: "ajour-chrome" },
        );
        await openUserWindow(api);
        const first = await browserRun(api, "browser-1");
        api.chromes[0]!.openPages[1]!.address = "https://login.example/";
        const next = (
          await api.chat("browser-1", { continues: true, message: "Done" })
        ).body;
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === next.id,
        );

        expect(next.conversationId).toBe(first.conversationId);
        // One warm process, and one Chrome, open between the answers.
        expect(await api.launches()).toHaveLength(1);
        expect(api.chromes).toHaveLength(1);
        expect(api.chromes[0]!.closed).toBe(false);
        expect(await api.currentTabs()).toEqual([
          "about:blank",
          "https://login.example/",
        ]);
      },
    );

    it(
      "continues on the chat's page once its Claude Code chat was closed for idling and reopened (#1048)",
      { timeout: 30_000 },
      async () => {
        const api = await startConversationApi(
          () => [
            { session: "s-1" },
            { readTurn: true },
            LIST_TABS,
            { stream: ["Sign in in the Chrome window, then reply."] },
            { result: true },
            { readTurn: true },
          ],
          { browserMode: "ajour-chrome", idleMs: 300 },
        );
        await openUserWindow(api);
        await browserRun(api, "browser-1");
        api.chromes[0]!.openPages[1]!.address = "https://login.example/";
        await api.waitForTurnEvent("conversation-closed");
        const next = (
          await api.chat("browser-1", { continues: true, message: "Done" })
        ).body;
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === next.id,
        );

        // A new process, with a new client, on the chat's page.
        expect(await api.launches()).toHaveLength(2);
        expect(api.chromes).toHaveLength(1);
        expect(await api.currentTabs()).toEqual([
          "about:blank",
          "https://login.example/",
        ]);
      },
    );

    it(
      "records each tool call at /mcp/browser with the real agent slot, and never a page's address",
      { timeout: 30_000 },
      async () => {
        const api = await startConversationApi(
          ({ index }) =>
            index === 0
              ? [
                  { session: "s-1" },
                  { readTurn: true },
                  // In its turn: the chat holds the slot.
                  LIST_TABS,
                  { stream: ["Done."] },
                  { result: true },
                  // Between turns: it doesn't.
                  { wait: 500 },
                  LIST_TABS,
                  { readTurn: true },
                ]
              : // The plugin run's task chat (#1015), whose turn holds it.
                [
                  { session: "s-run" },
                  { readTurn: true },
                  LIST_TABS,
                  { stream: ["Entered."] },
                  { result: true },
                  { readTurn: true },
                ],
          { browserMode: "ajour-chrome" },
        );
        await apiRequest(api.baseUrl, "/api/mcp/settings", { enabled: true });
        await browserRun(api, "browser-1");
        api.chromes[0]!.openPages[0]!.address = "https://mail.example/inbox";
        await vi.waitFor(async () =>
          expect(await api.browserReplies()).toHaveLength(2),
        );
        expect((await api.startTimesheetTask()).status).toBe(201);
        await vi.waitFor(async () =>
          expect(await api.browserReplies()).toHaveLength(3),
        );

        const [chatReply, betweenTurns, runReply] = await api.browserReplies();
        expect(chatReply!.reply.result).toBeDefined();
        expect(betweenTurns!.reply.error.message).toMatch(
          /holds the browser now/,
        );
        expect(runReply!.reply.result).toBeDefined();

        await vi.waitFor(() =>
          expect(api.events.some((event) => event.name === "agent.run")).toBe(
            true,
          ),
        );
        const runClient = api.events.find((event) => event.name === "agent.run")
          ?.agent?.client_id;
        const calls = api.events.filter(
          (event) =>
            event.name === "browser_mcp.request" &&
            event.mcp?.method === "tools/call",
        );
        // The chat's client, which its conversation's event names once it closes.
        const chatClient = calls[0]?.agent?.client_id;
        expect(calls).toEqual([
          expect.objectContaining({
            outcome: "ok",
            agent: { client_id: chatClient },
            browser_mcp: { tool: "browser_tabs" },
            http: expect.objectContaining({ route: "/mcp/browser" }),
          }),
          expect.objectContaining({
            outcome: "refused",
            outcome_reason: "not_driving",
            agent: { client_id: chatClient },
            browser_mcp: { tool: "browser_tabs" },
          }),
          expect.objectContaining({
            outcome: "ok",
            agent: { client_id: runClient },
            browser_mcp: { tool: "browser_tabs" },
          }),
        ]);
        expect(chatClient).toBeDefined();
        expect(runClient).toBeDefined();
        expect(runClient).not.toBe(chatClient);
        // The run's reply showed the chat's page; no event names it.
        expect(JSON.stringify(runReply)).toContain("mail.example");
        expect(JSON.stringify(api.events)).not.toContain("mail.example");
      },
    );

    it("keeps a busy answer retryable, then refuses it for good once the task was turned off", async () => {
      const api = await startConversationApi(({ index }) => [
        { session: `s-${index}` },
        { wait: 1500 },
        ...answer(`Answer ${index}`),
        { readTurn: true },
      ]);
      const task = (await apiRequest(api.baseUrl, "/api/scheduled-tasks", TASK))
        .body;
      const occurrence = new Date(Date.now() - 60_000).toISOString();
      await apiRequest(
        api.baseUrl,
        `/api/scheduled-tasks/${task.id}/occurrences`,
        {
          kind: "scheduled",
          activeFrom: task.activeFrom,
          occurrence,
          outcome: "running",
          chat: "scheduled-1",
        },
      );
      const scheduled = {
        taskId: task.id,
        occurrence,
        kind: "scheduled",
        activeFrom: task.activeFrom,
      };
      const users = (await api.chat("chat-1")).body;

      const busy = await api.chat("scheduled-1", {
        whenIdle: true,
        message: TASK.prompt,
        scheduled,
      });
      expect(busy.status).toBe(409);
      expect(busy.body.reason).toBeUndefined();

      await apiRequest(api.baseUrl, `/api/scheduled-tasks/${task.id}`, {
        enabled: false,
      });
      const refused = await api.chat("scheduled-1", {
        whenIdle: true,
        message: TASK.prompt,
        scheduled,
      });
      expect(refused.body.reason).toBe("disabled");
      await api.waitForTurnEvent("ended", (event) => event.turnId === users.id);
    });
  });

  it(
    "says whether a chat's turn still goes, as the window's authority on a lost reply (#1022)",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(({ index }) => [
        { session: `s-${index}` },
        { wait: 1500 },
        ...answer(`Answer ${index}`),
        { readTurn: true },
      ]);
      const going = async (chat: string) =>
        (await apiRequest(api.baseUrl, `/api/agent-chats/${chat}/turn`)).body
          .going;

      expect(await going("chat-1")).toBe(false);
      const turn = (await api.chat("chat-1")).body;
      expect(await going("chat-1")).toBe(true);
      expect(await going("chat-2")).toBe(false);
      await api.waitForTurnEvent("ended", (event) => event.turnId === turn.id);
      expect(await going("chat-1")).toBe(false);
    },
  );

  it(
    "says whether the agent is free for a scheduled run's start, as its admission would (#1025)",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(({ index }) => [
        { session: `s-${index}` },
        { wait: 1500 },
        ...answer(`Answer ${index}`),
        { readTurn: true },
      ]);
      const free = async (chat: string) =>
        (await apiRequest(api.baseUrl, `/api/agent-chats/${chat}/turn`)).body
          .free;

      expect(await free("scheduled-1")).toBe(true);
      const turn = (await api.chat("chat-1")).body;
      // Busy for any chat while another chat's turn goes.
      expect(await free("scheduled-1")).toBe(false);
      expect((await api.chat("scheduled-1", { whenIdle: true })).status).toBe(
        409,
      );
      await api.waitForTurnEvent("ended", (event) => event.turnId === turn.id);
      expect(await free("scheduled-1")).toBe(true);
    },
  );

  it(
    "refuses a chat id the window can't have made",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(() => []);

      const refused = await api.chat("chat 1/../x");

      expect(refused.status).toBe(400);
      expect(await api.launches()).toEqual([]);
    },
  );
});

describe("a plugin's task a chat starts (#1038)", () => {
  it(
    "starts it as a task chat that waits for the chat's turn, with a receipt in the chat that names it",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(({ index }) =>
        index === 0
          ? [
              { readTurn: true },
              {
                mcp: {
                  method: "tools/call",
                  params: { name: "list_agent_tasks", arguments: {} },
                },
              },
              {
                mcp: {
                  method: "tools/call",
                  params: {
                    name: "start_agent_task",
                    arguments: {
                      pluginId: "ajp-workday-agent",
                      taskId: "enter-week",
                      weekOf: "2026-10-14",
                    },
                  },
                },
              },
              { stream: ["Started Enter in Workday."] },
              { result: true },
              { readTurn: true },
            ]
          : [
              { readTurn: true },
              { stream: ["Opening Workday"] },
              { result: true },
              { readTurn: true },
            ],
      );

      const turn = (
        await api.chat("chat-1", { message: "Submit this week to Workday" })
      ).body;
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === turn.id && event.outcome === "done",
      );

      const [listed, started] = await api.mcpReplies();
      expect(listed!.reply.result.structuredContent.tasks).toEqual([
        expect.objectContaining({ taskId: "enter-week", blockers: [] }),
      ]);
      expect(started!.reply.result.isError).toBeUndefined();
      const { chat } = started!.reply.result.structuredContent;
      expect(
        api
          .eventsOf(turn.id)
          .flatMap((event) => (event.type === "action" ? [event.action] : [])),
      ).toEqual([
        {
          id: expect.any(String),
          kind: "task_started",
          text: "Started Enter in Workday · Week of Oct 12",
          taskChat: { chat, label: "Enter in Workday", weekOf: "2026-10-12" },
        },
      ]);
      // Ajour's own chat started it: no client named, and MCP turned on.
      const adopted = await api.waitForWindowEvent<{
        run: { chat: string; turnId: string; startedBy?: unknown };
        label: string;
        startedBy?: string;
        mcpTurnedOn?: boolean;
      }>("task-chat-started");
      expect(adopted).toEqual({
        run: expect.objectContaining({ chat, weekOf: "2026-10-12" }),
        label: "Enter in Workday",
        mcpTurnedOn: true,
      });
      expect(adopted.run.startedBy).toBeUndefined();
      // Its turn took the slot once the chat's turn ended.
      await api.waitForTurnEvent(
        "ended",
        (event) =>
          event.turnId === adopted.run.turnId && event.outcome === "done",
      );
      expect(api.eventsOf(adopted.run.turnId)[0]).toMatchObject({
        type: "waiting",
        waitingFor: "turn",
      });
      await vi.waitFor(async () => expect(await api.currentRun()).toBeNull());
    },
  );

  it(
    "refuses a task chat's agent a start, as it does a scheduled task write",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(() => [
        { readTurn: true },
        {
          mcp: {
            method: "tools/call",
            params: {
              name: "start_agent_task",
              arguments: {
                pluginId: "ajp-workday-agent",
                taskId: "enter-week",
              },
            },
          },
        },
        { result: true },
        { readTurn: true },
      ]);
      await apiRequest(api.baseUrl, "/api/mcp/settings", { enabled: true });

      const run = (await api.startTimesheetTask()).body;
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === run.turnId,
      );

      const [refused] = await api.mcpReplies();
      expect(refused!.reply.result.isError).toBe(true);
      expect(refused!.reply.result.content[0].text).toBe(
        "A plugin's agent task started this chat, so Ajour refuses start_agent_task in it: a task never starts another one. The user can start a task from its button, or from a chat they start. Use only the tools that tools/list returns.",
      );
    },
  );
});

describe("a chat's permission mode (#1039)", () => {
  const call = (name: string, args: Record<string, unknown> = {}) => ({
    mcp: { method: "tools/call", params: { name, arguments: args } },
  });
  const READ_ONLY =
    "This chat is read only. Switch it to Ask or Full access in the composer to make changes.";

  it(
    "refuses a Read only chat's writes and task starts with why, before the window sees them, and still reads",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(() => [
        { readTurn: true },
        call("list_projects"),
        call("stop_timer"),
        call("create_scheduled_task", {
          name: "Daily commits",
          prompt: "Turn today's commits into entries.",
          time: "18:00",
        }),
        call("start_agent_task", {
          pluginId: "ajp-workday-agent",
          taskId: "enter-week",
        }),
        { result: true },
        { readTurn: true },
      ]);
      api.answerToolCalls(() => ({ projects: [] }));

      const turn = (
        await api.chat("chat-1", {
          message: "Stop my timer",
          permission: "read",
        })
      ).body;
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === turn.id && event.outcome === "done",
      );

      const replies = (await api.mcpReplies()).map(
        (reply) => reply.reply.result,
      );
      expect(replies[0].isError).toBeUndefined();
      for (const refused of replies.slice(1)) {
        expect(refused.isError).toBe(true);
        expect(refused.content[0].text).toBe(READ_ONLY);
      }
      expect(api.toolCalls().map((toolCall) => toolCall.tool)).toEqual([
        "list_projects",
      ]);
      expect(await api.currentRun()).toBeNull();
      expect(
        (await apiRequest(api.baseUrl, "/api/scheduled-tasks")).body,
      ).toEqual([]);
      expect(
        named(api.events, "agent_tool.call")
          .filter((event) => event.outcome === "refused")
          .map((event) => event.outcome_reason),
      ).toEqual(["chat_read_only", "chat_read_only", "chat_read_only"]);
    },
  );

  it(
    "keeps the default in Settings › Agents, Full access at first, and starts a clicked task in it",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(() => [
        { readTurn: true },
        call("stop_timer"),
        { result: true },
        { readTurn: true },
      ]);
      expect(
        (await apiRequest(api.baseUrl, "/api/agents")).body.settings.permission,
      ).toBe("full");
      expect(
        (
          await apiRequest(api.baseUrl, "/api/agents/settings", {
            permission: "read",
          })
        ).body.settings.permission,
      ).toBe("read");
      await apiRequest(api.baseUrl, "/api/mcp/settings", { enabled: true });

      const run = await api.startTimesheetTask();
      expect(run.body.permission).toBe("read");
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === run.body.turnId,
      );

      const [refused] = await api.mcpReplies();
      expect(refused!.reply.result.content[0].text).toBe(READ_ONLY);
      expect(api.toolCalls()).toEqual([]);
    },
  );
});

describe("a chat in Ask (#1040)", () => {
  const call = (name: string, args: Record<string, unknown> = {}) => ({
    mcp: { method: "tools/call", params: { name, arguments: args } },
  });
  type Approval = Extract<AgentTurnEvent, { type: "approval" }>;
  const answer = (
    baseUrl: string,
    approval: Approval,
    reply: "allow" | "deny",
  ) =>
    apiRequest(
      baseUrl,
      `/api/agent-turns/${approval.turnId}/approvals/${approval.approval.id}`,
      { answer: reply },
    );

  it(
    "holds each write for the chat's card: Allow runs it, Deny refuses it, and reads never ask",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(() => [
        { readTurn: true },
        call("list_projects"),
        call("stop_timer"),
        call("discard_timer"),
        { result: true },
        { readTurn: true },
      ]);
      api.answerToolCalls((toolCall) =>
        toolCall.tool === "list_projects"
          ? { projects: [] }
          : { stopped: true, countedMinutes: 30, undoToken: "undo-1" },
      );

      const turn = (
        await api.chat("chat-1", { message: "Stop it", permission: "ask" })
      ).body;
      const first = await api.waitForTurnEvent("approval");
      expect(first).toMatchObject({
        turnId: turn.id,
        approval: {
          id: expect.any(String),
          tool: "stop_timer",
          input: {},
          expiresAt: expect.any(Number),
        },
      });
      // Only the write waits: the read already ran.
      expect(api.toolCalls().map((toolCall) => toolCall.tool)).toEqual([
        "list_projects",
      ]);
      expect((await answer(api.baseUrl, first, "allow")).status).toBe(200);
      const second = await api.waitForTurnEvent(
        "approval",
        (event) => event.approval.tool === "discard_timer",
      );
      expect((await answer(api.baseUrl, second, "deny")).status).toBe(200);
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === turn.id && event.outcome === "done",
      );

      const replies = (await api.mcpReplies()).map(
        (reply) => reply.reply.result,
      );
      expect(replies[1].isError).toBeUndefined();
      expect(replies[2].isError).toBe(true);
      expect(replies[2].content[0].text).toBe(
        "The user denied this, so Ajour didn't run discard_timer.",
      );
      expect(api.toolCalls().map((toolCall) => toolCall.tool)).toEqual([
        "list_projects",
        "stop_timer",
      ]);
      expect(
        api
          .eventsOf(turn.id)
          .flatMap((event) =>
            event.type === "approval-settled" ? [event.outcome] : [],
          ),
      ).toEqual(["allowed", "denied"]);
      // A card answered once can't be answered again.
      expect((await answer(api.baseUrl, first, "deny")).status).toBe(409);
      expect(
        named(api.events, "agent_tool.call")
          .filter((event) => event.outcome === "refused")
          .map((event) => event.outcome_reason),
      ).toEqual(["user_denied"]);
      expect(
        named(api.events, "agent_turn.approval").map((event) => [
          event.outcome,
          event.outcome_reason,
        ]),
      ).toEqual([
        ["ok", undefined],
        ["ok", undefined],
        ["refused", "not_waiting"],
      ]);
    },
  );

  it(
    "refuses a write the user didn't answer once the wait is over",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(
        () => [
          { readTurn: true },
          call("stop_timer"),
          { result: true },
          { readTurn: true },
        ],
        { waitForAnswerMs: 300 },
      );

      const turn = (
        await api.chat("chat-1", { message: "Stop it", permission: "ask" })
      ).body;
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === turn.id && event.outcome === "done",
      );

      const [expired] = await api.mcpReplies();
      expect(expired!.reply.result.content[0].text).toBe(
        "The user didn't answer, so Ajour didn't run stop_timer. Say what you were about to do, and the user can ask again.",
      );
      expect(api.toolCalls()).toEqual([]);
      expect(
        api
          .eventsOf(turn.id)
          .flatMap((event) =>
            event.type === "approval-settled" ? [event.outcome] : [],
          ),
      ).toEqual(["expired"]);
      expect(
        named(api.events, "agent_tool.call")
          .filter((event) => event.outcome === "refused")
          .map((event) => event.outcome_reason),
      ).toEqual(["approval_expired"]);
    },
  );

  it(
    "withdraws a waiting card when the user stops the turn, and writes nothing",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(() => [
        { readTurn: true },
        call("stop_timer"),
        { waitForInterrupt: true },
        { readTurn: true },
      ]);

      const turn = (
        await api.chat("chat-1", { message: "Stop it", permission: "ask" })
      ).body;
      await api.waitForTurnEvent("approval");
      expect((await api.cancel(turn.id)).status).toBe(200);

      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === turn.id && event.outcome === "cancelled",
      );
      expect(api.toolCalls()).toEqual([]);
      const [withdrawn] = await api.mcpReplies();
      expect(withdrawn!.reply.result.isError).toBe(true);
      expect(
        api
          .eventsOf(turn.id)
          .flatMap((event) =>
            event.type === "approval-settled" ? [event.outcome] : [],
          ),
      ).toEqual(["withdrawn"]);
    },
  );

  it(
    "asks before starting a task, and the task chat it starts asks before its own writes",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(({ index }) =>
        index === 0
          ? [
              { readTurn: true },
              call("start_agent_task", {
                pluginId: "ajp-workday-agent",
                taskId: "enter-week",
              }),
              { result: true },
              { readTurn: true },
            ]
          : [
              { readTurn: true },
              call("stop_timer"),
              { result: true },
              { readTurn: true },
            ],
      );
      api.answerToolCalls(() => ({ running: null, undoToken: "undo-1" }));

      const turn = (
        await api.chat("chat-1", {
          message: "Submit this week to Workday",
          permission: "ask",
        })
      ).body;
      const start = await api.waitForTurnEvent("approval");
      expect(start.approval).toMatchObject({
        tool: "start_agent_task",
        input: { pluginId: "ajp-workday-agent", taskId: "enter-week" },
      });
      expect(await api.currentRun()).toBeNull();
      await answer(api.baseUrl, start, "allow");

      const adopted = await api.waitForWindowEvent<{
        run: { turnId: string; permission?: string };
      }>("task-chat-started");
      expect(adopted.run.permission).toBe("ask");
      const own = await api.waitForTurnEvent(
        "approval",
        (event) => event.turnId === adopted.run.turnId,
      );
      expect(own.approval.tool).toBe("stop_timer");
      await answer(api.baseUrl, own, "allow");
      await api.waitForTurnEvent(
        "ended",
        (event) =>
          event.turnId === adopted.run.turnId && event.outcome === "done",
      );
      expect(api.toolCalls().map((toolCall) => toolCall.tool)).toEqual([
        "stop_timer",
      ]);
      expect(turn.id).not.toBe(adopted.run.turnId);
    },
  );

  it(
    "refuses a start that can't happen before asking, with its reason",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(() => [
        { readTurn: true },
        call("start_agent_task", {
          pluginId: "ajp-workday-agent",
          taskId: "no-such-task",
        }),
        { result: true },
        { readTurn: true },
      ]);

      const turn = (
        await api.chat("chat-1", {
          message: "Submit this week to Workday",
          permission: "ask",
        })
      ).body;
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === turn.id && event.outcome === "done",
      );

      const [refused] = await api.mcpReplies();
      expect(refused!.reply.result.content[0].text).toBe(
        "Ajour has no agent task with that pluginId and taskId. Call list_agent_tasks for them.",
      );
      expect(
        api.eventsOf(turn.id).filter((event) => event.type === "approval"),
      ).toEqual([]);
    },
  );
});

describe("a timesheet chat's scheduled tasks (#1023)", () => {
  it(
    "adds a task from the chat with a receipt whose Undo removes it, and puts back a removed one as it was",
    { timeout: 20_000 },
    async () => {
      let weeklyId = "";
      const api = await startConversationApi(() => [
        { readTurn: true },
        {
          mcp: {
            method: "tools/call",
            params: {
              name: "create_scheduled_task",
              arguments: {
                name: "Daily commits",
                prompt: "Turn today's commits into entries.",
                time: "18:00",
                days: ["mon", "tue", "wed", "thu", "fri"],
              },
            },
          },
        },
        {
          mcp: {
            method: "tools/call",
            params: {
              name: "delete_scheduled_task",
              arguments: { id: weeklyId },
            },
          },
        },
        { stream: ["Daily commits will run on weekdays at 18:00."] },
        { result: true },
        { readTurn: true },
      ]);
      // A task added in Settings that already ran once.
      const weekly = await apiRequest(api.baseUrl, "/api/scheduled-tasks", {
        name: "Weekly review",
        prompt: "Review the week.",
        time: "17:00",
        days: [5],
        timeZone: "America/Montreal",
      });
      weeklyId = weekly.body.id;
      const occurrence = new Date(Date.now() - 60_000).toISOString();
      await apiRequest(
        api.baseUrl,
        `/api/scheduled-tasks/${weeklyId}/occurrences`,
        { kind: "now", occurrence, outcome: "running", chat: "chat-0" },
      );
      const ran = await apiRequest(
        api.baseUrl,
        `/api/scheduled-tasks/${weeklyId}/occurrences/end`,
        { occurrence, outcome: "done", chat: "chat-0", summary: "6 entries" },
      );
      expect(ran.body.lastRun).toMatchObject({ outcome: "done" });

      const turn = (
        await api.chat("chat-1", {
          message: "Every weekday at 6pm, turn my commits into entries",
        })
      ).body;
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === turn.id && event.outcome === "done",
      );

      const replies = await api.mcpReplies();
      expect(replies.map((reply) => reply.reply.result.isError)).toEqual([
        undefined,
        undefined,
      ]);
      const receipts = api
        .eventsOf(turn.id)
        .flatMap((event) => (event.type === "action" ? [event.action] : []));
      expect(receipts).toEqual([
        {
          id: expect.any(String),
          kind: "scheduled_task",
          text: "Scheduled Daily commits · Weekdays at 18:00",
          undoToken: expect.any(String),
        },
        {
          id: expect.any(String),
          kind: "scheduled_task",
          text: "Removed the scheduled task Weekly review",
          undoToken: expect.any(String),
        },
      ]);
      // Ajour's own chat adds it unnamed: its row says no "Added by".
      const listed = (await apiRequest(api.baseUrl, "/api/scheduled-tasks"))
        .body;
      expect(listed).toEqual([
        expect.objectContaining({ name: "Daily commits", createdBy: "chat" }),
      ]);

      const [created, removed] = receipts;
      expect(
        (
          await apiRequest(api.baseUrl, "/api/scheduled-tasks/undo", {
            token: created!.undoToken,
          })
        ).body,
      ).toEqual([]);
      expect(
        (
          await apiRequest(api.baseUrl, "/api/scheduled-tasks/undo", {
            token: removed!.undoToken,
          })
        ).body,
      ).toEqual([
        // Same id and last run; its times count from the Undo, so one that
        // passed while it was deleted is neither run nor skipped.
        { ...ran.body, activeFrom: expect.any(Number) },
      ]);
      const again = await apiRequest(api.baseUrl, "/api/scheduled-tasks/undo", {
        token: removed!.undoToken,
      });
      expect(again).toEqual({
        status: 409,
        body: { error: "That change can't be undone any more." },
      });
      expect(
        named(api.events, "scheduled_task.undo").map((event) => [
          event.outcome,
          event.outcome_reason,
        ]),
      ).toEqual([
        ["ok", undefined],
        ["ok", undefined],
        ["refused", "undo_expired"],
      ]);
    },
  );
});

describe("a timesheet chat message's images (ADR 0025)", () => {
  /** A 1x1 PNG, and a JPEG's first bytes: what the agent must get as sent. */
  const PNG = { mediaType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAE=" };
  const JPEG = { mediaType: "image/jpeg", data: "/9j/4AAQSkZJRgABAQ==" };

  /** No wide event and no turn event holds an image's bytes. */
  function expectNoImageData(api: {
    events: AjourEvent[];
    turnEvents: () => AgentTurnEvent[];
  }) {
    const held = JSON.stringify([api.events, api.turnEvents()]);
    expect(held).not.toContain(PNG.data);
    expect(held).not.toContain(JPEG.data);
  }

  it(
    "sends them to Claude Code as image blocks before the text, and counts them only",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(() => [
        ...answer("Filled."),
        { readTurn: true },
      ]);

      const started = await api.chat("chat-1", {
        message: "Fill my week from my calendar.",
        images: [PNG, JPEG],
      });

      expect(started.status).toBe(201);
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === started.body.id && event.outcome === "done",
      );
      expect(await api.imagesRead()).toEqual([
        [
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: PNG.data },
          },
          {
            type: "image",
            source: {
              type: "base64",
              media_type: "image/jpeg",
              data: JPEG.data,
            },
          },
        ],
      ]);
      const [read] = await api.turnsRead();
      expect(read).toContain("The user attached 2 images to this message.");
      expect(read).toContain("Fill my week from my calendar.");
      await vi.waitFor(() =>
        expect(named(api.events, "agent.turn")).toHaveLength(1),
      );
      expect(named(api.events, "agent.turn")[0]!.agent).toMatchObject({
        task: "timesheet.chat",
        image_count: 2,
      });
      expectNoImageData(api);
    },
  );

  it(
    "sends them again with the turn when the resumed conversation is gone",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(
        ({ index }) =>
          index === 1
            ? [{ resumeFails: true }]
            : index === 0
              ? [{ session: "s-0" }, ...answer("First"), { readTurn: true }]
              : [{ session: "s-2" }, ...answer("Fresh"), { readTurn: true }],
        { idleMs: 300 },
      );
      const first = (await api.chat("chat-1")).body;
      await api.waitForTurnEvent("ended", (event) => event.turnId === first.id);
      await api.waitForTurnEvent("conversation-closed");

      const retried = (await api.chat("chat-1", { images: [PNG] })).body;

      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === retried.id,
        ),
      ).toMatchObject({ outcome: "done", historyLost: true });
      const images = await api.imagesRead();
      expect(images.at(-1)).toEqual([
        {
          type: "image",
          source: { type: "base64", media_type: "image/png", data: PNG.data },
        },
      ]);
      expect((await api.turnsRead()).at(-1)).toContain(
        "The user attached 1 image to this message.",
      );
      expectNoImageData(api);
    },
  );

  it(
    "gives them to Codex as --image files in the work folder, removed when the turn ends",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(
        () => [
          { codexThread: "t-1" },
          { codexReadTurn: true },
          { codexMessage: "Filled." },
          { codexDone: true },
        ],
        { cli: "codex" },
      );

      const turn = (await api.chat("chat-1", { images: [PNG, JPEG] })).body;
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === turn.id && event.outcome === "done",
      );

      expect(await api.reported("codexImages")).toEqual([
        [PNG.data, JPEG.data],
      ]);
      const [launch] = await api.launches();
      const files = launch!.argv.flatMap((value, index) =>
        launch!.argv[index - 1] === "--image" ? [value] : [],
      );
      expect(files.map((file) => path.basename(file))).toEqual([
        "1.png",
        "2.jpg",
      ]);
      expect(path.basename(path.dirname(files[0]!))).toBe(`images-${turn.id}`);
      await vi.waitFor(async () => {
        for (const file of files) {
          await expect(readFile(file)).rejects.toMatchObject({
            code: "ENOENT",
          });
        }
      });
      expect((await api.codexTurnsRead())[0]).toContain(
        "The user attached 2 images to this message.",
      );
      expectNoImageData(api);
    },
  );

  it(
    "sends them to OpenCode as ACP image blocks, and fails the turn when its agent can't read them",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(
        ({ index }) =>
          index === 0
            ? [{ acpReadTurn: true }, { acpDone: true }, { acpReadTurn: true }]
            : [{ acpNoImages: true }, { acpReadTurn: true }],
        { cli: "opencode" },
      );

      const first = (await api.chat("chat-1", { images: [PNG] })).body;
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === first.id && event.outcome === "done",
      );
      expect(await api.reported("acpImages")).toEqual([
        [{ type: "image", mimeType: "image/png", data: PNG.data }],
      ]);

      // Another chat's process, whose agent doesn't advertise images.
      const second = (await api.chat("chat-2", { images: [PNG] })).body;
      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === second.id,
        ),
      ).toMatchObject({ outcome: "failed", error: OPENCODE_NO_IMAGES });
      expect(await api.reported("acpImages")).toHaveLength(1);
      expectNoImageData(api);
    },
  );

  it(
    "takes the most images a message may carry, and answers a larger body as too large",
    { timeout: 60_000 },
    async () => {
      const api = await startConversationApi(() => [
        ...answer("Read them."),
        { readTurn: true },
      ]);
      const largest = { mediaType: "image/png", data: "A".repeat(3_000_000) };

      const taken = await api.chat("chat-1", {
        images: [largest, largest, largest, largest],
      });
      expect(taken.status).toBe(201);
      await api.waitForTurnEvent(
        "ended",
        (event) => event.turnId === taken.body.id && event.outcome === "done",
      );

      const tooLarge = await api.chat("chat-1", {
        images: [largest, largest, largest, largest],
        message: "x".repeat(8000),
        padding: "A".repeat(5_000_000),
      });
      expect(tooLarge).toMatchObject({
        status: 400,
        body: { error: "JSON request body exceeds 16777216 bytes." },
      });
    },
  );

  it(
    "refuses a message with images for an agent that can't read them, before anything starts",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(() => [], {
        withoutImages: true,
      });

      const refused = await api.chat("chat-1", { images: [PNG] });

      expect(refused).toMatchObject({
        status: 400,
        body: {
          error:
            "Claude Code can't read images. Pick another agent in Settings › Agents, or send the message without the image.",
        },
      });
      expect(await api.launches()).toEqual([]);
      // The window reads it from the overview.
      const overview = await apiRequest(api.baseUrl, "/api/agents");
      expect(
        overview.body.clis.map((cli: { id: string; images?: boolean }) => [
          cli.id,
          cli.images,
        ]),
      ).toEqual([
        ["claude-code", false],
        ["codex", true],
        ["opencode", true],
      ]);
    },
  );
});

describe("the MCP endpoint with MCP off", () => {
  it(
    "refuses a conversation's own token sent with an Origin, as a page would",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(() => [
        { readTurn: true },
        { mcp: { method: "tools/list" }, origin: TEST_ORIGIN },
        { mcp: { method: "tools/list" } },
        { result: true },
        { readTurn: true },
      ]);

      const turn = (await api.startTurn()).body;
      await api.waitForTurnEvent("ended", (event) => event.turnId === turn.id);

      const [fromPage, fromAgent] = await api.mcpReplies();
      expect(fromPage!.status).toBe(404);
      expect(fromAgent!.status).toBe(200);
      expect(
        named(api.events, "mcp.request").map((event) => event.outcome_reason),
      ).toEqual(["mcp_off", undefined]);
    },
  );

  it.each([
    {
      conversation: "pull request",
      scope: { pullRequest: { ...PR, cli: "claude-code" as const } },
    },
    {
      conversation: "timesheet chat",
      scope: { timesheetChat: { chat: "chat-1", cli: "claude-code" as const } },
    },
  ])(
    "revokes a $conversation conversation client a crash left, which then gets no answer and no agent panel error",
    { timeout: 20_000 },
    async ({ conversation, scope }) => {
      const root = await mkdtemp(path.join(os.tmpdir(), "ajour-leftover-"));
      running.push(() =>
        rm(root, { recursive: true, force: true, maxRetries: 5 }),
      );
      const statePath = path.join(root, "state.json");
      const leftover = await createMcpClient(
        new AppApiStorage(statePath),
        `Claude Code, ${conversation}`,
        scope,
      );

      const api = await startConversationApi(() => [], { statePath });

      await vi.waitFor(async () => expect(await api.clients()).toEqual([]));
      const response = await fetch(`${api.baseUrl}/mcp/ajour`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${leftover.token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(response.status).toBe(401);
      expect(
        named(api.events, "mcp.request").map((event) => event.outcome_reason),
      ).toEqual(["token_revoked"]);
      // A new window stream starts with the agent panel's snapshot.
      const stream = await openEventStream(api.baseUrl, "/api/handoffs/bridge");
      running.push(stream.close);
      expect(
        (await stream.waitFor<{ errors: unknown[] }>("agents")).errors,
      ).toEqual([]);
    },
  );

  it(
    "keeps a turn's events flowing on the window's stream when MCP turns off",
    { timeout: 20_000 },
    async () => {
      const api = await startConversationApi(() => [
        { readTurn: true },
        { stream: ["Before"] },
        { wait: 600 },
        { stream: ["After"] },
        { result: true },
        { readTurn: true },
      ]);
      await apiRequest(api.baseUrl, "/api/mcp/settings", { enabled: true });
      // The window's stream while MCP is on.
      const stream = await openEventStream(api.baseUrl, "/api/mcp/bridge");
      running.push(stream.close);
      const turn = (await api.startTurn()).body;
      await stream.waitFor<AgentTurnEvent>(
        "agent-turn",
        (event) => event.type === "text" && event.text === "Before",
      );

      await apiRequest(api.baseUrl, "/api/mcp/settings", { enabled: false });

      expect(
        await stream.waitFor<AgentTurnEvent>(
          "agent-turn",
          (event) => event.type === "ended" && event.turnId === turn.id,
        ),
      ).toMatchObject({ outcome: "done" });
      expect(
        stream.events.some(
          (event) =>
            event.event === "agent-turn" &&
            (event.data as AgentTurnEvent).type === "text" &&
            (event.data as { text: string }).text === "After",
        ),
      ).toBe(true);
    },
  );
});

describe("a timesheet chat after Stop, a restart or a crash (ADR 0025)", () => {
  const claimCall = (
    api: { baseUrl: string },
    call: BridgeToolCall,
  ): Promise<{ status: number; body: any }> =>
    apiRequest(api.baseUrl, "/api/mcp/bridge/claims", {
      requestId: call.requestId,
      turnId: call.claim?.turnId,
    });

  it(
    "has the window claim a chat's write, and refuses the claim once the turn stopped",
    { timeout: 30_000 },
    async () => {
      const write = {
        mcp: {
          method: "tools/call",
          params: { name: "stop_timer", arguments: {} },
        },
      };
      const api = await startConversationApi(() => [
        { readTurn: true },
        write,
        write,
        { result: true },
      ]);

      const turn = (await api.chat("chat-1")).body;
      await vi.waitFor(() => expect(api.toolCalls()).toHaveLength(1));
      const [first] = api.toolCalls();
      // The write waits for the window's claim, which names its turn.
      expect(first).toMatchObject({
        tool: "stop_timer",
        claim: { turnId: turn.id },
        turn: { turnId: turn.id },
      });
      expect((await claimCall(api, first!)).body).toEqual({ granted: true });
      await apiRequest(api.baseUrl, "/api/mcp/bridge/results", {
        requestId: first!.requestId,
        ok: true,
        output: { stopped: true, countedMinutes: 5 },
      });

      // The second write reached the window while its turn ran. The user
      // presses Stop before the window gets to it: it never runs.
      await vi.waitFor(() => expect(api.toolCalls()).toHaveLength(2));
      const second = api.toolCalls()[1]!;
      expect((await api.cancel(turn.id)).status).toBe(200);
      expect((await claimCall(api, second)).body).toEqual({
        granted: false,
        reason: "chat_turn_ended",
      });
      await api.waitForTurnEvent("ended", (event) => event.turnId === turn.id);
    },
  );

  it("leaves a chat's reads unclaimed", { timeout: 20_000 }, async () => {
    const api = await startConversationApi(() => [
      { readTurn: true },
      {
        mcp: {
          method: "tools/call",
          params: { name: "get_running_timer", arguments: {} },
        },
      },
      { result: true },
      { readTurn: true },
    ]);
    api.answerToolCalls(() => ({ running: null }));

    const turn = (await api.chat("chat-1")).body;
    await api.waitForTurnEvent("ended", (event) => event.turnId === turn.id);

    expect(api.toolCalls()).toHaveLength(1);
    expect(api.toolCalls()[0]).not.toHaveProperty("claim");
  });

  it(
    "says the agent starts over when the window's chat continues but no conversation is remembered",
    { timeout: 30_000 },
    async () => {
      const api = await startConversationApi(({ index }) => [
        { session: `s-${index}` },
        ...answer(`Answer ${index}`),
        { readTurn: true },
      ]);

      // As after a restart: the window shows earlier answers of this chat.
      const restored = (await api.chat("chat-1", { continues: true })).body;
      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === restored.id,
        ),
      ).toMatchObject({ outcome: "done", historyLost: true });
      // The next message continues the conversation Ajour now holds.
      const next = (await api.chat("chat-1", { continues: true })).body;
      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === next.id,
        ),
      ).not.toHaveProperty("historyLost");
      // A chat's first message starts nothing over.
      const fresh = (await api.chat("chat-2")).body;
      expect(
        await api.waitForTurnEvent(
          "ended",
          (event) => event.turnId === fresh.id,
        ),
      ).not.toHaveProperty("historyLost");

      const [first, second, third] = await api.turnsRead();
      expect(first).toContain(
        "Your earlier messages in this conversation could not be restored",
      );
      expect(second).not.toContain("could not be restored");
      expect(third).not.toContain("could not be restored");
    },
  );

  it(
    "removes the work folders a crashed Ajour left, and keeps a running one's",
    { timeout: 20_000 },
    async () => {
      // A process that has ended: its ID names nothing that runs.
      const ended = spawnSync(process.execPath, ["-e", ""]).pid;
      const folder = async (owner: string | undefined) => {
        const made = await mkdtemp(path.join(os.tmpdir(), "conversation-"));
        running.push(() => rm(made, { recursive: true, force: true }));
        await mkdir(path.join(made, "images-turn"));
        await writeFile(path.join(made, "images-turn", "1.png"), "pixels");
        if (owner) await writeFile(path.join(made, "ajour.pid"), owner);
        return made;
      };
      const crashed = await folder(String(ended));
      const live = await folder(String(process.pid));
      const unmarked = await folder(undefined);

      await startConversationApi(() => [{ exit: 0 }]);

      await vi.waitFor(() => expect(existsSync(crashed)).toBe(false));
      expect(existsSync(live)).toBe(true);
      expect(existsSync(unmarked)).toBe(true);
    },
  );
});
