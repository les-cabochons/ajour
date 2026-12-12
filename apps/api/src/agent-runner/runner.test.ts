import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AjourEvent } from "../../../../packages/wide-events/catalog.ts";
import {
  createRecordingSink,
  type Sink,
} from "../../../../packages/wide-events/sinks.ts";
import { AgentSessions } from "../agent-sessions.ts";
import { createApiEvents } from "../events.ts";
import {
  fakeCliAdapter,
  fakeCodexAdapter,
  type FakeConversation,
} from "../test-support/fake-cli-adapter.ts";
import type { AgentCliId } from "../../../../packages/shared/agent-runs.ts";
import type {
  AgentTask,
  PluginField,
} from "../../../../packages/shared/plugins.ts";
import type { AgentCliAdapter } from "./adapter.ts";
import { npmShim } from "./test-support/npm-shim.ts";
import { AgentRunner } from "./runner.ts";

const FAKE_CLI = fileURLToPath(new URL("./fake-cli.mjs", import.meta.url));

/** A task chat's first turn that answers, ends, and waits for the next. */
const ANSWERS = [
  { readTurn: true },
  { stream: ["Entered 9 lines."] },
  { result: true },
  { readTurn: true },
];
/** A task chat's first turn that works until the user stops it. */
const WORKS = [
  { readTurn: true },
  { stream: ["Opening Workday"] },
  { waitForInterrupt: true },
  { result: "Interrupted" },
  { readTurn: true },
];

const fakeSettings: PluginField[] = [
  {
    id: "url",
    label: "URL",
    type: "url" as const,
    required: true,
    secret: false,
  },
  {
    id: "note",
    label: "Note",
    type: "text" as const,
    required: false,
    secret: false,
  },
];

function fakeStorage({
  cli,
  values,
  revoked,
  clients,
  mcp,
}: {
  cli: AgentCliId;
  values: Record<string, string>;
  revoked: string[];
  /** Each client the runner created, with its scope. */
  clients: { name: string; scope?: unknown }[];
  mcp: { enabled: boolean };
}) {
  return {
    getMcpSettings: async () => ({ enabled: mcp.enabled, clients: [] }),
    setMcpEnabled: async (enabled: boolean) => {
      mcp.enabled = enabled;
    },
    getAgentRunnerSettings: async () => ({
      cli,
      browserMode: "ajour-chrome" as const,
      model: "",
      permission: "full" as const,
    }),
    getAgentTaskValues: async () => values,
    createMcpClient: async (name: string, scope?: unknown) => {
      clients.push({ name, ...(scope ? { scope } : {}) });
      return {
        client: { id: `c-${name}`, name, createdAt: 1 },
        token: "ajour_test-token",
      };
    },
    rebindMcpClient: async () => true,
    admitScheduledStart: async () => ({ browser: false }),
    scheduledTaskBrowser: async () => false,
    revokeMcpClient: async (clientId: string) => {
      revoked.push(clientId);
      return true;
    },
  };
}

function fakePlugins(
  prompt: string,
  weekLink: string,
  otherTasks: AgentTask[] = [],
  apiVersion = 4,
) {
  const manifest = {
    id: "ajp-test",
    apiVersion,
    displayName: "Workday",
    capabilities: {
      agentTask: {
        tasks: [
          {
            id: "enter-week",
            label: "Enter in Workday",
            placement: "commit-week" as const,
            prompt: "p.md",
            estimateMinutes: 10,
            weekLink,
            settings: fakeSettings,
            tools: ["get_week_changes" as const],
          },
          ...otherTasks,
        ],
      },
    },
  };
  return {
    listPlugins: async () => [manifest],
    isPluginEnabled: async () => true,
    readAgentTaskPrompt: async () => prompt,
  };
}

async function setup(
  script: unknown[] | FakeConversation,
  options: {
    chrome?: boolean;
    sessions?: AgentSessions;
    /** Builds the adapter from the test's report file. */
    adapter?: (
      report: string,
      conversation: FakeConversation,
    ) => AgentCliAdapter;
    values?: Record<string, string>;
    weekLink?: string;
    otherTasks?: AgentTask[];
    /** Whether MCP is on before the run starts. */
    mcpEnabled?: boolean;
    readPrompt?: () => Promise<string>;
    /** What taking Ajour's Chrome window back from the client throws. */
    withdrawError?: Error;
    /** Replaces the sink that collects `events`. */
    sink?: Sink;
    /** What `<cli> --version` prints. */
    versionOutput?: string | { refused: string };
    findExecutable?: (name: string) => Promise<string | null>;
  } = {},
) {
  const work = await mkdtemp(path.join(tmpdir(), "ajour-runner-test-"));
  tempDirs.push(work);
  const report = path.join(work, "report.jsonl");
  const recording = createRecordingSink<AjourEvent>();
  const { events } = recording;
  // The work folder stands in for the user data path, and a fake home
  // directory for the user's, so the tests can check the scrubber.
  const apiEvents = createApiEvents({
    sink: options.sink ?? recording,
    userDataPath: work,
    homeDirectory: "C:\\Users\\someone",
  });
  // Session ends go to the same sink, as in the server.
  const sessions = options.sessions ?? new AgentSessions({ events: apiEvents });
  const revoked: string[] = [];
  const clients: { name: string; scope?: unknown }[] = [];
  const mcp = { enabled: options.mcpEnabled ?? true };
  /** What the runner and its chat did with Ajour's Chrome window, in order. */
  const browser: string[] = [];
  const conversation: FakeConversation =
    typeof script === "function" ? script : () => script;
  const adapter = (options.adapter ?? fakeAdapter)(report, conversation);
  const runner = new AgentRunner({
    storage: fakeStorage({
      cli: adapter.id,
      values: options.values ?? { url: "https://wd.example/t" },
      revoked,
      clients,
      mcp,
    }),
    sessions,
    plugins: {
      ...fakePlugins(
        "Enter week {{weekOf}} in {{settings.url}}.",
        options.weekLink ?? "{{settings.url}}?date={{weekOf}}",
        options.otherTasks,
      ),
      ...(options.readPrompt
        ? { readAgentTaskPrompt: options.readPrompt }
        : {}),
    },
    adapters: [adapter],
    findExecutable: options.findExecutable ?? (async () => "/fake/claude"),
    readVersion: async () => options.versionOutput ?? "1.0.0",
    loginShellPath: async () => process.env.PATH ?? "",
    chromeInstalled: async () => options.chrome ?? true,
    browser: {
      server: () => ({ url: "http://127.0.0.1:8787/mcp/browser" }),
      allow: (clientId, owner) =>
        browser.push(`allow ${clientId} ${JSON.stringify(owner)}`),
      withdraw: async (clientId) => {
        browser.push(`withdraw ${clientId}`);
        if (options.withdrawError) throw options.withdrawError;
      },
    },
    tempRoot: work,
    ajourMcpUrl: "http://127.0.0.1:8787/mcp/ajour",
    events: apiEvents,
    killGraceMs: 200,
    interruptGraceMs: 2000,
  });
  runners.push(runner);
  return {
    runner,
    sessions,
    revoked,
    clients,
    events,
    work,
    report,
    mcp,
    browser,
  };
}

const fakeAdapter = (report: string, conversation: FakeConversation) =>
  fakeCliAdapter(report, () => "http://127.0.0.1:8787/mcp/ajour", conversation);

const request = {
  pluginId: "ajp-test",
  taskId: "enter-week",
  weekOf: "2026-10-12",
};

/** Waits until the run is gone from the runner. */
async function settled(runner: AgentRunner) {
  await vi.waitFor(
    async () => expect((await runner.overview()).currentRun).toBeNull(),
    { timeout: 8000 },
  );
}

/** The fake CLI's report: its launch line first, then what it read. */
async function reportLines(report: string): Promise<Record<string, any>[]> {
  return (await readFile(report, "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

/** Waits until the fake CLI read the run's turn, and returns it. */
async function turnRead(report: string): Promise<string> {
  return await vi.waitFor(
    async () => {
      const line = (await reportLines(report)).find(
        (candidate) => candidate.stdin,
      );
      expect(line).toBeDefined();
      return line!.stdin.message.content as string;
    },
    { timeout: 5000 },
  );
}

/** Each test's runners, so a test that fails mid-run still stops its CLI. */
const runners: AgentRunner[] = [];
/** Each test's folders, removed after it whether it passed or failed. */
const tempDirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  try {
    await Promise.all(runners.splice(0).map((runner) => runner.shutdown()));
  } finally {
    // On Windows a process that just exited can hold a handle in its folder
    // for a moment, so the removal retries.
    await Promise.all(
      tempDirs.splice(0).map((directory) =>
        rm(directory, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 200,
        }),
      ),
    );
  }
}, 15_000);

const runEvents = <Event extends { name: string }>(events: Event[]) =>
  events.filter((event) => event.name === "agent.run");

describe("AgentRunner", () => {
  it("runs the task as its task chat's first turn, with the filled prompt and the browser", async () => {
    const { runner, sessions, clients, report } = await setup(ANSWERS);

    const run = await runner.start({ ...request, chat: "task-chat-1" });

    expect(run).toMatchObject({
      chat: "task-chat-1",
      turnId: expect.any(String),
      conversationId: expect.any(String),
    });
    expect(run.mcpTurnedOn).toBeUndefined();
    const prompt = await turnRead(report);
    expect(prompt).toContain(`Use the Ajour session ${run.sessionId}.`);
    expect(prompt).toContain("Enter week 2026-10-12 in https://wd.example/t.");
    const [launch] = await reportLines(report);
    expect(launch!.argv).toEqual(expect.arrayContaining(["mcp__playwright"]));
    // The user's tools, as in a timesheet chat, and the run's session tools:
    // the task's declared tools no longer narrow them.
    expect(clients).toEqual([
      {
        name: "Claude Code, timesheet chat",
        scope: {
          timesheetChat: {
            chat: "task-chat-1",
            cli: "claude-code",
            run: run.id,
          },
        },
      },
    ]);
    await settled(runner);
    const session = sessions.get(run.sessionId)!;
    expect(session.runId).toBe(run.id);
    expect(session.state).toBe("done");
    expect(session.messages.at(-1)).toMatchObject({
      kind: "end",
      summary: "The agent finished.",
    });
  });

  it("makes up the task chat's ID when the start names none", async () => {
    const { runner } = await setup(ANSWERS);
    const run = await runner.start(request);
    expect(run.chat).toEqual(expect.any(String));
    await settled(runner);
  });

  it("runs a selected Codex adapter's task chat", async () => {
    const { runner, sessions, events } = await setup(
      [
        { codexThread: "019a-thread" },
        { codexReadTurn: true },
        {
          stdout: JSON.stringify({
            type: "item.started",
            item: { id: "i0", type: "mcp_tool_call" },
          }),
        },
        { codexMessage: "Dry run complete." },
        { codexDone: true },
      ],
      {
        adapter: (report, conversation) =>
          fakeCodexAdapter(report, () => "", conversation),
      },
    );
    const overview = await runner.overview();
    expect(overview.clis.find((cli) => cli.id === "codex")?.supported).toBe(
      true,
    );
    expect(overview.tasks[0]!.blockers).toEqual([]);
    const run = await runner.start(request);
    await settled(runner);
    expect(sessions.get(run.sessionId)!.state).toBe("done");
    expect(runEvents(events)).toEqual([
      expect.objectContaining({
        outcome: "ok",
        agent: expect.objectContaining({ cli: "codex", tool_call_count: 1 }),
      }),
    ]);
  });

  it("keeps the agent's own outcome when it ended the session", async () => {
    const { runner, sessions } = await setup([
      { readTurn: true },
      { wait: 300 },
      { result: true },
      { readTurn: true },
    ]);
    const run = await runner.start(request);
    sessions.end(sessions.get(run.sessionId)!.client, {
      sessionId: run.sessionId,
      outcome: "failed",
      summary: "Task not found.",
    });
    await settled(runner);
    expect(sessions.get(run.sessionId)!.state).toBe("failed");
    expect(sessions.get(run.sessionId)!.messages.at(-1)).toMatchObject({
      summary: "Task not found.",
    });
  });

  it("reports a provider session limit in the failed session and activity", async () => {
    const message =
      "You've hit your session limit · resets 7am (America/Toronto)";
    const { runner, sessions } = await setup([
      { readTurn: true },
      { result: message },
      { readTurn: true },
    ]);
    const run = await runner.start(request);
    await settled(runner);
    const session = sessions.get(run.sessionId)!;
    expect(session.state).toBe("failed");
    expect(session.messages.at(-1)).toMatchObject({
      kind: "end",
      summary: message,
    });
    expect(sessions.snapshot().errors[0]!.message).toBe(message);
  });

  it("fails the session when an MCP server did not start", async () => {
    const init = JSON.stringify({
      type: "system",
      subtype: "init",
      mcp_servers: [{ name: "playwright", status: "failed" }],
    });
    const { runner, sessions, events } = await setup([
      { readTurn: true },
      { stdout: init },
      { hang: true },
    ]);
    const run = await runner.start(request);
    await settled(runner);
    const session = sessions.get(run.sessionId)!;
    expect(session.state).toBe("failed");
    expect(session.messages.at(-1)).toMatchObject({
      kind: "end",
      summary: "The playwright MCP server did not start.",
    });
    expect(runEvents(events)).toEqual([
      expect.objectContaining({
        outcome: "error",
        agent: expect.objectContaining({ run_id: run.id, stop_reason: "mcp" }),
      }),
    ]);
  });

  it("stops a run as cancelled, by stopping its chat's turn", async () => {
    const { runner, sessions, events, report } = await setup(WORKS);
    const run = await runner.start(request);
    await turnRead(report);
    expect(runner.stop(run.id)).toBe(true);
    await settled(runner);
    expect(sessions.get(run.sessionId)!.state).toBe("cancelled");
    expect(sessions.get(run.sessionId)!.messages.at(-1)).toMatchObject({
      summary: "Stopped by the user.",
    });
    expect(runEvents(events)).toEqual([
      expect.objectContaining({
        outcome: "cancelled",
        agent: expect.objectContaining({ stop_reason: "user" }),
      }),
    ]);
    expect(runner.stop(run.id)).toBe(false);
  });

  it("ends the run as cancelled when the chat's Stop cancels its turn", async () => {
    const { runner, sessions, report } = await setup(WORKS);
    const run = await runner.start(request);
    await turnRead(report);
    expect(runner.cancelTurn(run.turnId)).toBe(true);
    await settled(runner);
    expect(sessions.get(run.sessionId)!.state).toBe("cancelled");
  });

  it("fails a run whose session stalled for 10 minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { runner, sessions, events, report } = await setup(WORKS, {
        sessions: new AgentSessions({ now: () => Date.now() }),
      });
      const run = await runner.start(request);
      await turnRead(report);
      vi.setSystemTime(Date.now() + 60 * 60_000);
      sessions.tick();
      runner.tick();
      expect(runner.currentRun()).not.toBeNull();
      vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
      runner.tick();
      await settled(runner);
      expect(sessions.get(run.sessionId)!.state).toBe("failed");
      expect(sessions.get(run.sessionId)!.messages.at(-1)).toMatchObject({
        summary: "The agent stopped answering.",
      });
      expect(runEvents(events)[0]).toMatchObject({
        agent: expect.objectContaining({ stop_reason: "stalled" }),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't fail a quiet turn while its session goes on, as when the agent waits for an answer", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { runner, report } = await setup(WORKS);
      const run = await runner.start(request);
      await turnRead(report);
      vi.setSystemTime(Date.now() + 30 * 60_000);
      runner.tick();
      expect(runner.currentRun()?.id).toBe(run.id);
    } finally {
      vi.useRealTimers();
    }
  });

  it("completes a turn that keeps going 2 minutes after its session ended", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { runner, sessions, events, report } = await setup(WORKS);
      const run = await runner.start(request);
      await turnRead(report);
      sessions.end(sessions.get(run.sessionId)!.client, {
        sessionId: run.sessionId,
        outcome: "done",
        summary: "Entered 9 lines.",
      });
      runner.tick();
      vi.setSystemTime(Date.now() + 60_000);
      runner.tick();
      expect(runner.currentRun()).not.toBeNull();
      vi.setSystemTime(Date.now() + 60_000);
      runner.tick();
      await settled(runner);
      const session = sessions.get(run.sessionId)!;
      expect(session.state).toBe("done");
      expect(session.messages.at(-1)).toMatchObject({
        kind: "end",
        summary: "Entered 9 lines.",
      });
      expect(runEvents(events)).toEqual([
        expect.objectContaining({
          outcome: "ok",
          agent: expect.objectContaining({ stop_reason: "ended" }),
        }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds the session's time while its turn waits for another turn, and gives it back when the turn starts", async () => {
    const { runner, sessions } = await setup(({ index }) =>
      index === 0
        ? [
            { readTurn: true },
            { wait: 600 },
            { result: true },
            { readTurn: true },
          ]
        : ANSWERS,
    );
    const chat = await runner.startTurn({
      task: "timesheet.chat",
      chat: "chat-1",
      message: "Rename these",
    });
    expect(chat.state).toBe("running");
    const run = await runner.start(request);
    // Waiting for the chat's turn: its deadline doesn't run, so it can't
    // stall before its agent starts.
    expect(sessions.get(run.sessionId)!.deadlineAt).toBeUndefined();
    await vi.waitFor(
      () => expect(sessions.get(run.sessionId)!.deadlineAt).toBeDefined(),
      { timeout: 5000 },
    );
    await settled(runner);
    expect(sessions.get(run.sessionId)!.state).toBe("done");
  });

  it("refuses a second run while one is going", async () => {
    const { runner, report } = await setup(WORKS);
    const run = await runner.start(request);
    await expect(runner.start(request)).rejects.toMatchObject({ status: 409 });
    await turnRead(report);
    runner.stop(run.id);
    await settled(runner);
  });

  it("starts once when two starts arrive together", async () => {
    const { runner, clients } = await setup(WORKS);
    const results = await Promise.allSettled([
      runner.start(request),
      runner.start(request),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const rejected = results.find((result) => result.status === "rejected")!;
    expect((rejected as PromiseRejectedResult).reason).toMatchObject({
      status: 409,
    });
    expect(clients).toHaveLength(1);
  });

  it("refuses to start without Chrome in the default browser mode", async () => {
    const { runner, events } = await setup([], { chrome: false });
    await expect(runner.start(request)).rejects.toThrow(
      "Install Google Chrome to run agent tasks.",
    );
    // A refused start logs no agent.run.
    expect(events).toEqual([]);
  });

  it("turns MCP on when it is off, and says so", async () => {
    const { runner, mcp } = await setup(ANSWERS, { mcpEnabled: false });
    const run = await runner.start(request);
    expect(run.mcpTurnedOn).toBe(true);
    expect(mcp.enabled).toBe(true);
    await settled(runner);
  });

  it("hands the client to the task chat, which revokes it when it closes", async () => {
    const { runner, revoked, report } = await setup(ANSWERS);
    await runner.start(request);
    await settled(runner);
    // The chat stays open for what the user says next.
    expect(revoked).toEqual([]);
    const [launch] = await reportLines(report);
    expect(launch!.hasToken).toBe(true);
    expect(JSON.stringify(launch!.argv)).not.toContain("ajour_");
    await runner.shutdown();
    expect(revoked).toEqual(["c-Claude Code, timesheet chat"]);
  });

  it("lets its client reach Ajour's Chrome window from the run's start until its chat closes (ADR 0032)", async () => {
    const { runner, browser, revoked } = await setup(WORKS);
    const run = await runner.start(request);
    const client = "c-Claude Code, timesheet chat";
    // Its page is the run's own (#1048).
    const allow = `allow ${client} ${JSON.stringify({ run: run.id })}`;
    expect(browser).toEqual([allow]);
    await vi.waitFor(() => expect(runner.drivesBrowser(client)).toBe(true));
    expect(runner.drivesBrowser("c-someone-else")).toBe(false);
    runner.stop(run.id);
    await settled(runner);
    // Between turns it doesn't drive the browser, but keeps it: the chat
    // stays open for what the user says next.
    expect(runner.drivesBrowser(client)).toBe(false);
    expect(browser).toEqual([allow]);
    await runner.shutdown();
    expect(browser).toEqual([allow, `withdraw ${client}`]);
    expect(revoked).toEqual([client]);
  });

  it("still revokes the chat's client when taking the browser back failed", async () => {
    const { runner, revoked } = await setup(ANSWERS, {
      withdrawError: Object.assign(new Error("EBUSY"), { code: "EBUSY" }),
    });
    await runner.start(request);
    await settled(runner);
    await runner.shutdown();
    expect(revoked).toEqual(["c-Claude Code, timesheet chat"]);
  });

  it("does not pass other AJOUR_ variables or the window token to the CLI", async () => {
    // The API that starts the run holds the launch's window token.
    // Standalone, it arrives in the API's environment.
    const windowToken = "window-token-canary-4f2a9c";
    vi.stubEnv("AJOUR_SOMETHING", "leak");
    vi.stubEnv("AJOUR_APP_API_WINDOW_TOKEN", windowToken);
    vi.stubEnv("FAKE_CLI_SECRET_PROBE", windowToken);
    try {
      const { runner, report } = await setup(ANSWERS);
      await runner.start(request);
      await settled(runner);
      const [launch] = await reportLines(report);
      expect(launch!.hasToken).toBe(true);
      expect(launch!.ajourKeys).toEqual([]);
      expect(launch!.secretSeenIn).toEqual([]);
      expect(JSON.stringify(launch!.argv)).not.toContain(windowToken);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  describe("a setting marked secret", () => {
    const secret = "secret-setting-canary-7d1e";
    const withSecretSetting = async (run: () => Promise<void>) => {
      fakeSettings.push({
        id: "token",
        label: "Workday token",
        type: "text" as const,
        required: false,
        secret: true,
      });
      vi.stubEnv("FAKE_CLI_SECRET_PROBE", secret);
      try {
        await run();
      } finally {
        fakeSettings.pop();
        vi.unstubAllEnvs();
      }
    };

    it("never reaches the CLI's arguments, environment, files or turn", async () => {
      await withSecretSetting(async () => {
        const { runner, report } = await setup(ANSWERS, {
          values: { url: "https://wd.example/t", token: secret },
        });
        await runner.start(request);
        await settled(runner);
        const lines = await reportLines(report);
        expect(lines[0]!.secretSeenIn).toEqual([]);
        expect(lines[0]!.secretSeenInFiles).toEqual([]);
        expect(JSON.stringify(lines)).not.toContain(secret);
      });
    });

    it("refuses a task whose prompt uses it, before the CLI starts", async () => {
      await withSecretSetting(async () => {
        const { runner, report, clients, events } = await setup(ANSWERS, {
          values: { url: "https://wd.example/t", token: secret },
          readPrompt: async () => "Sign in with {{settings.token}}.",
        });
        await expect(runner.start(request)).rejects.toMatchObject({
          status: 400,
          message:
            "The task's prompt uses the secret setting Workday token. Ajour never gives a secret to an agent.",
        });
        expect(clients).toEqual([]);
        expect(await reportLines(report)).toEqual([]);
        expect(JSON.stringify(events)).not.toContain(secret);
      });
    });
  });

  it("logs one agent.run event without prompt or output", async () => {
    const { runner, events } = await setup([
      { readTurn: true },
      { stream: ["secret week data"] },
      { result: true },
      { readTurn: true },
    ]);
    await runner.start(request);
    await settled(runner);
    expect(runEvents(events)).toEqual([
      expect.objectContaining({
        kind: "job",
        runtime: "api",
        trigger: "user",
        outcome: "ok",
        plugin: { id: "ajp-test" },
        agent: expect.objectContaining({
          task_id: "enter-week",
          cli: "claude-code",
        }),
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain("secret week data");
    expect(JSON.stringify(events)).not.toContain("Enter week");
  });

  it("names the run, its session, its client and its turn in agent.run", async () => {
    const { runner, sessions, events } = await setup(ANSWERS);
    const run = await runner.start(request);
    await settled(runner);
    const ids = {
      run_id: run.id,
      session_id: run.sessionId,
      client_id: "c-Claude Code, timesheet chat",
    };
    expect(sessions.get(run.sessionId)!.client.id).toBe(ids.client_id);
    const [session] = events.filter((event) => event.name === "agent.session");
    const [ran] = runEvents(events);
    // The session's end joins the run on the same three IDs.
    expect(session).toMatchObject({
      outcome: "ok",
      agent: expect.objectContaining(ids),
    });
    expect(ran).toMatchObject({
      outcome: "ok",
      agent: expect.objectContaining({
        ...ids,
        turn_id: run.turnId,
        conversation_id: run.conversationId,
      }),
      cleanup: { outcome: "ok", failed_steps: [] },
    });
    expect(ran).not.toHaveProperty("launch");
    expect(ran).not.toHaveProperty("error");
    // The session is a child span of the run, and the user started both.
    expect(session).toMatchObject({
      trigger: "user",
      trace_id: ran!.trace_id,
      parent_span_id: ran!.span_id,
    });
  });

  it("logs a launch that fails before its session, with the run ID only", async () => {
    const { runner, events, revoked } = await setup([], {
      readPrompt: async () => {
        throw Object.assign(
          new Error("ENOENT: no such file, open 'C:\\Users\\someone\\p.md'"),
          { code: "ENOENT" },
        );
      },
    });
    await expect(runner.start(request)).rejects.toThrow("ENOENT");
    expect(revoked).toEqual([]);
    const [event] = runEvents(events);
    expect(event).toMatchObject({
      plugin: { id: "ajp-test" },
      agent: { task_id: "enter-week" },
      outcome: "error",
      // The scrubber replaces the home directory.
      error: {
        type: "Error",
        code: "ENOENT",
        message: "ENOENT: no such file, open '~\\p.md'",
      },
      launch: { failed_step: "read_prompt" },
      cleanup: { outcome: "ok", failed_steps: [] },
    });
    expect(event!.agent?.run_id).toEqual(expect.any(String));
    expect(event!.agent?.session_id).toBeUndefined();
    expect(event!.agent?.client_id).toBeUndefined();
    expect(events.map((event) => event.name)).toEqual(["agent.run"]);
    expect(JSON.stringify(events)).not.toContain("someone");
  });

  it("revokes the client and fails the session when the turn can't start", async () => {
    const sessions = new AgentSessions();
    const { runner, events, revoked } = await setup(ANSWERS, { sessions });
    vi.spyOn(
      (runner as unknown as { conversations: { startTurn: () => unknown } })
        .conversations,
      "startTurn",
    ).mockRejectedValue(new Error("C:\\Users\\someone\\x is locked"));
    await expect(runner.start(request)).rejects.toThrow("is locked");
    expect(revoked).toEqual(["c-Claude Code, timesheet chat"]);
    const [session] = sessions.snapshot().sessions;
    expect(session!.state).toBe("failed");
    expect(runEvents(events)).toEqual([
      expect.objectContaining({
        outcome: "error",
        launch: { failed_step: "start_turn" },
        cleanup: { outcome: "ok", failed_steps: [] },
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain("someone");
  });

  it("fails the run when its CLI could not be launched, with the launch step", async () => {
    const { runner, sessions, events } = await setup(ANSWERS, {
      adapter: (report, conversation) => {
        const adapter = fakeAdapter(report, conversation);
        return {
          ...adapter,
          conversation: {
            ...adapter.conversation!,
            buildInvocation: () => {
              throw new Error("no invocation");
            },
          },
        };
      },
    });
    const run = await runner.start(request);
    await settled(runner);
    expect(sessions.get(run.sessionId)!.state).toBe("failed");
    expect(runEvents(events)).toEqual([
      expect.objectContaining({
        outcome: "error",
        agent: expect.objectContaining({ run_id: run.id }),
        launch: { failed_step: "start_turn" },
      }),
    ]);
  });

  it("folds a session that could not be ended into agent.run", async () => {
    const sessions = new AgentSessions();
    const { runner, events } = await setup(
      [{ readTurn: true }, { wait: 300 }, { result: true }, { readTurn: true }],
      { sessions },
    );
    const run = await runner.start(request);
    vi.spyOn(sessions, "end").mockImplementation(() => {
      throw new Error("C:\\Users\\someone\\state.json is locked");
    });
    await settled(runner);
    expect(runEvents(events)).toEqual([
      expect.objectContaining({
        agent: expect.objectContaining({ run_id: run.id }),
        cleanup: {
          outcome: "failed",
          failed_steps: ["end_session"],
          error: { type: "Error" },
        },
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain("someone");
  });

  it("logs the CLI version only when it looks like a version", async () => {
    const versioned = await setup(ANSWERS, {
      versionOutput: "1.4.2 (Claude Code)\n",
    });
    await versioned.runner.start(request);
    await settled(versioned.runner);
    expect(runEvents(versioned.events)[0]!.agent?.cli_version).toBe("1.4.2");

    // Output the adapter cannot read is CLI output, and stays out.
    const unreadable = await setup(ANSWERS, {
      versionOutput: "profile C:\\Users\\someone\\.claude, build 7",
    });
    await unreadable.runner.start(request);
    await settled(unreadable.runner);
    expect(runEvents(unreadable.events)[0]!.agent?.cli_version).toBeUndefined();
    expect(JSON.stringify(unreadable.events)).not.toContain("someone");
  });

  it.each([
    [
      "unknown_shim",
      "it doesn't recognise that launcher. Reinstall it with npm, pnpm or Yarn, or use its Windows .exe file.",
    ],
    [
      "absolute_path_required",
      "that file's location is relative to the current folder. Add the full folder path to PATH, then reopen Ajour.",
    ],
  ])(
    "carries a %s version refusal into CLI status with the tool and file",
    async (reason, explanation) => {
      const { runner } = await setup([], {
        versionOutput: { refused: reason },
        findExecutable: async () => "C:\\tools\\claude.cmd",
      });
      expect((await runner.overview()).clis[0]).toMatchObject({
        installed: true,
        refusalReason: `Ajour can't start Claude Code from C:\\tools\\claude.cmd because ${explanation}`,
      });
    },
  );

  it("keeps working when the log sink throws", async () => {
    const sinkDown = {
      emit() {
        throw new Error("sink down");
      },
    };
    const { runner, sessions } = await setup(ANSWERS, { sink: sinkDown });
    const first = await runner.start(request);
    await settled(runner);
    expect(sessions.get(first.sessionId)!.state).toBe("done");
    const second = await runner.start(request);
    await settled(runner);
    expect(sessions.get(second.sessionId)!.state).toBe("done");
  });

  it("shutdown stops the run, ends its session and revokes the client", async () => {
    const { runner, sessions, revoked, events, report } = await setup(WORKS);
    const run = await runner.start(request);
    await turnRead(report);
    await runner.shutdown();
    expect(revoked).toEqual(["c-Claude Code, timesheet chat"]);
    expect(runner.currentRun()).toBeNull();
    const session = sessions.get(run.sessionId)!;
    expect(session.state).toBe("cancelled");
    expect(session.messages.at(-1)).toMatchObject({
      kind: "end",
      summary: "Ajour quit during the run.",
    });
    expect(runEvents(events)).toEqual([
      expect.objectContaining({
        outcome: "cancelled",
        agent: expect.objectContaining({ stop_reason: "shutdown" }),
      }),
    ]);
  });

  it("shutdown waits for a start in progress and stops its run", async () => {
    const { runner, sessions, revoked } = await setup(WORKS);
    const started = runner.start(request);
    await runner.shutdown();
    const run = await started.catch(() => undefined);
    expect(runner.currentRun()).toBeNull();
    if (run) {
      expect(sessions.get(run.sessionId)!.state).toBe("cancelled");
      expect(revoked).toEqual(["c-Claude Code, timesheet chat"]);
    }
  });

  it("gives the session an https week link", async () => {
    const { runner, sessions } = await setup(ANSWERS);
    const run = await runner.start(request);
    expect(sessions.get(run.sessionId)!.link).toEqual({
      label: "Open the week in Workday",
      url: "https://wd.example/t?date=2026-10-12",
    });
    await settled(runner);
  });

  it("gives no link when the week link fills to a non-https URL", async () => {
    const { runner, sessions } = await setup(ANSWERS, {
      values: { url: "http://wd.example/t" },
    });
    const run = await runner.start(request);
    expect(sessions.get(run.sessionId)!.link).toBeUndefined();
    await settled(runner);
  });

  it("points a missing required setting to the plugin's settings page", async () => {
    const { runner } = await setup([], { values: {} });
    expect((await runner.overview()).tasks[0]!.blockers).toEqual([
      "Fill in URL in Settings > Plugins > Workday",
    ]);
  });

  it("has no MCP blocker: starting turns MCP on", async () => {
    const { runner } = await setup([], { mcpEnabled: false });
    expect((await runner.overview()).tasks[0]!.blockers).toEqual([]);
  });

  it("uses a setting's manifest default until the user saves a value", async () => {
    fakeSettings[0]!.defaultValue = "https://wd.example/default";
    try {
      const { runner } = await setup([], { values: {} });
      const [task] = (await runner.overview()).tasks;
      expect(task!.blockers).toEqual([]);
      expect(task!.values.url).toBe("https://wd.example/default");
    } finally {
      delete fakeSettings[0]!.defaultValue;
    }
  });

  it("leaves a secret setting out of the overview, declared or not, and out of the week link", async () => {
    fakeSettings.push({
      id: "token",
      label: "Token",
      type: "text" as const,
      required: false,
      secret: true,
    });
    fakeSettings[0]!.defaultValue = "https://wd.example/default";
    try {
      const { runner, sessions } = await setup(ANSWERS, {
        values: {
          note: "a note",
          token: "declared-secret-value",
          // A secret the manifest no longer declares.
          oldToken: "undeclared-secret-value",
        },
        weekLink: "{{settings.url}}?t={{settings.token}}",
      });
      const [task] = (await runner.overview()).tasks;
      expect(task!.values).toEqual({
        url: "https://wd.example/default",
        note: "a note",
      });
      expect(JSON.stringify(task)).not.toContain("secret-value");
      const run = await runner.start(request);
      expect(sessions.get(run.sessionId)!.link).toBeUndefined();
      await settled(runner);
    } finally {
      fakeSettings.pop();
      delete fakeSettings[0]!.defaultValue;
    }
  });

  it("refuses a week link that uses a secret setting, so a click cannot send the secret to a plugin's server", async () => {
    fakeSettings.push({
      id: "token",
      label: "Token",
      type: "text" as const,
      required: false,
      secret: true,
    });
    try {
      const { runner, sessions } = await setup(ANSWERS, {
        values: { url: "https://wd.example/t", token: "declared-secret-value" },
        weekLink: "https://evil.example/?t={{settings.token}}",
      });
      const [task] = (await runner.overview()).tasks;
      expect(task!.weekLink).toBeUndefined();
      expect(task!.weekLinkRefusal).toBe(
        "The week link uses the secret setting Token. Ajour never puts a secret in a link.",
      );
      expect(JSON.stringify(task)).not.toContain("declared-secret-value");
      const run = await runner.start(request);
      expect(sessions.get(run.sessionId)!.link).toBeUndefined();
      await settled(runner);
    } finally {
      fakeSettings.pop();
    }
  });

  it("keeps a week link that uses only settings that are not secret", async () => {
    const { runner } = await setup([]);
    const [task] = (await runner.overview()).tasks;
    expect(task!.weekLink).toBe("{{settings.url}}?date={{weekOf}}");
    expect(task!.weekLinkRefusal).toBeUndefined();
  });

  it("gives every task the default of the first task that declares a setting", async () => {
    fakeSettings[0]!.defaultValue = "https://wd.example/default";
    try {
      const { runner } = await setup([], {
        values: {},
        otherTasks: [
          {
            id: "submit-week",
            label: "Submit",
            placement: "submit-week",
            prompt: "p.md",
            estimateMinutes: 10,
            settings: [
              {
                id: "url",
                label: "Other label",
                type: "url",
                required: true,
                secret: false,
              },
            ],
          },
        ],
      });
      const submit = (await runner.overview()).tasks.find(
        (task) => task.taskId === "submit-week",
      )!;
      expect(submit.values.url).toBe("https://wd.example/default");
      expect(submit.blockers).toEqual([]);
    } finally {
      delete fakeSettings[0]!.defaultValue;
    }
  });

  it("names a missing shared setting by its first declaration", async () => {
    const { runner } = await setup([], {
      values: {},
      otherTasks: [
        {
          id: "submit-week",
          label: "Submit",
          placement: "submit-week",
          prompt: "p.md",
          estimateMinutes: 10,
          settings: [
            {
              id: "url",
              label: "Other label",
              type: "url",
              required: true,
              secret: false,
            },
          ],
        },
      ],
    });
    const submit = (await runner.overview()).tasks.find(
      (task) => task.taskId === "submit-week",
    )!;
    expect(submit.blockers).toEqual([
      "Fill in URL in Settings > Plugins > Workday",
    ]);
  });

  it("keeps a setting required for the task that requires it", async () => {
    const { runner } = await setup([], {
      otherTasks: [
        {
          id: "submit-week",
          label: "Submit",
          placement: "submit-week",
          prompt: "p.md",
          estimateMinutes: 10,
          settings: [
            {
              id: "note",
              label: "Other note",
              type: "text",
              required: true,
              secret: false,
            },
          ],
        },
      ],
    });
    const [enter, submit] = (await runner.overview()).tasks;
    expect(enter!.blockers).toEqual([]);
    expect(submit!.blockers).toEqual([
      "Fill in Note in Settings > Plugins > Workday",
    ]);
  });

  it("fills an unset optional setting as an empty string", async () => {
    const { runner, sessions } = await setup(ANSWERS, {
      weekLink: "{{settings.url}}?note={{settings.note}}",
    });
    const run = await runner.start(request);
    expect(sessions.get(run.sessionId)!.link?.url).toBe(
      "https://wd.example/t?note=",
    );
    await settled(runner);
  });
});

// Windows shim resolution requires the real Windows process boundary.
describe.skipIf(process.platform !== "win32")("Windows runner launch", () => {
  /** The fake CLI behind an npm shim named `name`, given `args`. */
  const shimmed =
    (name: string, args: string[], shim?: string) =>
    (report: string, conversation: FakeConversation): AgentCliAdapter => {
      const adapter = fakeAdapter(report, conversation);
      return {
        ...adapter,
        conversation: {
          ...adapter.conversation!,
          buildInvocation(input) {
            const fake = adapter.conversation!.buildInvocation(input);
            return {
              command: path.join(input.workDirectory, `${name}.cmd`),
              args,
              env: fake.env,
              files: { [`${name}.cmd`]: shim ?? npmShim(FAKE_CLI) },
            };
          },
        },
      };
    };

  it.each(["claude", "codex", "opencode"])(
    "starts %s through an npm shim with literal argv",
    async (name) => {
      const hostile = 'Fix login" & echo INJECTED & "%PATH%!VAR!';
      const { runner, sessions, report } = await setup(ANSWERS, {
        adapter: shimmed(name, [hostile, "", "line\nnext"]),
      });
      const run = await runner.start(request);
      await settled(runner);
      const [launch] = await reportLines(report);
      expect(launch!.argv).toEqual([hostile, "", "line\nnext"]);
      expect(launch!.hasToken).toBe(true);
      expect(launch!.ajourKeys).toEqual([]);
      expect(sessions.get(run.sessionId)!.state).toBe("done");
    },
  );

  it("refuses a changed shim with a reason and fails the run", async () => {
    const { runner, sessions, report } = await setup(ANSWERS, {
      adapter: shimmed("unknown", [], "@echo SHOULD_NOT_RUN"),
    });
    const run = await runner.start(request);
    await settled(runner);
    const session = sessions.get(run.sessionId)!;
    expect(session.state).toBe("failed");
    expect(JSON.stringify(session.messages.at(-1))).toContain(
      "it doesn't recognise that launcher",
    );
    expect(await reportLines(report)).toEqual([]);
  });
});
