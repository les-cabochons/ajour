import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  BridgeToolCall,
  BridgeToolResult,
} from "../../../packages/shared/agent-tools.ts";
import { CREATE_WORK_ITEM_PLACEMENT_REFUSAL } from "../../../packages/shared/agent-tools.ts";
import { deckPullRequestKey } from "../../../packages/shared/deck.ts";
import type { AjourEvent } from "../../../packages/wide-events/catalog.ts";
import { createRecordingSink } from "../../../packages/wide-events/sinks.ts";
import { AgentSessions } from "./agent-sessions.ts";
import type { LocalLogReader } from "./local-log-reader.ts";
import {
  addRepositoryFolderForServer,
  startAppApiServer,
  stopAppApiServer,
} from "./server.ts";
import { fakeCliAdapter } from "./test-support/fake-cli-adapter.ts";
import {
  TEST_WINDOW_TOKEN,
  windowTokenHeader,
} from "./test-support/window-token.ts";

const TEST_ORIGIN = "http://127.0.0.1:5173";
const MCP_EVENT_NAMES: ReadonlySet<string> = new Set([
  "mcp.request",
  "agent_tool.call",
  "agent.session",
  "agent.run",
]);
const running: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type TestApiOptions = Omit<
  Parameters<typeof startAppApiServer>[0] & object,
  "port" | "statePath"
>;

/** Starts a real API on a free port, with a temporary state file. */
async function startTestApi(options: TestApiOptions = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "ajour-mcp-"));
  const sink = createRecordingSink<AjourEvent>();
  // The MCP and agent events. Each /api request the test makes emits its
  // own, which request-events.test.ts covers.
  const logged: AjourEvent[] = [];
  const recordMcp = (event: Parameters<typeof sink.emit>[0]) => {
    sink.emit(event);
    if (MCP_EVENT_NAMES.has(event.name)) logged.push(event as AjourEvent);
  };
  const server = await startAppApiServer({
    port: 0,
    statePath: path.join(root, "state.json"),
    installedPluginDirectory: path.join(root, "installed"),
    allowDevelopmentPlugins: false,
    projectDataShapePluginDirectories: [],
    allowedOrigins: [TEST_ORIGIN],
    windowToken: TEST_WINDOW_TOKEN,
    eventSink: { emit: recordMcp },
    ...options,
  });
  const { port } = server.address() as AddressInfo;
  running.push(async () => {
    await stopAppApiServer(server);
    await rm(root, { recursive: true, force: true });
  });
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    logged,
    all: sink.events,
    server,
  };
}

/** Calls an /api route the way the renderer does, with its origin. */
async function apiRequest(baseUrl: string, pathname: string, body?: unknown) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...windowTokenHeader,
      Origin: TEST_ORIGIN,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

async function enableMcpWithClient(baseUrl: string, name = "Claude Code") {
  await apiRequest(baseUrl, "/api/mcp/settings", { enabled: true });
  const created = await apiRequest(baseUrl, "/api/mcp/clients", { name });
  return created.body as {
    client: { id: string; name: string };
    token: string;
  };
}

interface SseEvent {
  event: string;
  data: unknown;
}

/**
 * A fake Ajour window: opens the bridge stream, answers tool calls with
 * `handle`, and records every event. `ended` resolves when the API ends the stream.
 */
async function openFakeRenderer(
  baseUrl: string,
  handle: (call: BridgeToolCall) => BridgeToolResult | undefined = () =>
    undefined,
  endpoint = "/api/mcp/bridge",
) {
  const controller = new AbortController();
  const response = await fetch(`${baseUrl}${endpoint}`, {
    headers: { ...windowTokenHeader, Origin: TEST_ORIGIN },
    signal: controller.signal,
  });
  const events: SseEvent[] = [];
  const listeners = new Set<() => void>();
  if (!response.ok || !response.body) {
    return {
      status: response.status,
      events,
      ended: Promise.resolve(),
      close: () => undefined,
      waitFor: async () => undefined as never,
    };
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const ended = (async () => {
    let buffer = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += value;
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const raw = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf("\n\n");
          const event = raw.match(/^event: (.+)$/m)?.[1];
          const data = raw.match(/^data: (.+)$/m)?.[1];
          if (!event || data === undefined) continue;
          const parsed = { event, data: JSON.parse(data) as unknown };
          events.push(parsed);
          listeners.forEach((listener) => listener());
          if (event === "tool-call") {
            const result = handle(parsed.data as BridgeToolCall);
            if (result)
              await apiRequest(baseUrl, "/api/mcp/bridge/results", result);
          }
        }
      }
    } catch {
      // Aborted by the test.
    }
  })();

  /**
   * Resolves with the first event named `name` whose data passes `matches`,
   * whether it already arrived or arrives later.
   */
  function waitFor(
    name: string,
    matches: (data: any) => boolean = () => true,
  ): Promise<SseEvent> {
    return new Promise((resolve) => {
      const check = () => {
        const match = events.find(
          (event) => event.event === name && matches(event.data),
        );
        if (match) {
          listeners.delete(check);
          resolve(match);
        }
      };
      listeners.add(check);
      check();
    });
  }

  return {
    status: response.status,
    events,
    ended,
    close: () => controller.abort(),
    waitFor,
  };
}

/** Connects an MCP client the way Claude Code or Codex would. */
async function connectAgent(baseUrl: string, token: string) {
  const agent = new Client({ name: "test-agent", version: "1.0.0" });
  await agent.connect(
    new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp/ajour`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  running.push(() => agent.close());
  return agent;
}

/** The text of a tool result's first content block. */
function resultText(result: Awaited<ReturnType<Client["callTool"]>>) {
  const [first] = result.content as { type: string; text: string }[];
  return first?.text ?? "";
}

const acmeProjects = {
  projects: [{ projectId: "p1", name: "Acme", tasks: [] }],
};

describe("MCP settings routes", () => {
  it.each([true, false])(
    "publishes handoff snapshots on the window's bridge with MCP enabled=%s",
    async (enabled) => {
      const { baseUrl } = await startTestApi();
      await apiRequest(baseUrl, "/api/mcp/settings", { enabled });
      const renderer = await openFakeRenderer(
        baseUrl,
        undefined,
        enabled ? "/api/mcp/bridge" : "/api/handoffs/bridge",
      );
      try {
        expect(renderer.status).toBe(200);
        expect(await renderer.waitFor("handoffs")).toEqual({
          event: "handoffs",
          data: [],
        });
        if (!enabled) {
          const refused = await apiRequest(baseUrl, "/mcp/ajour", {});
          expect(refused.status).toBe(404);
          expect(
            renderer.events.some(({ event }) => event === "tool-call"),
          ).toBe(false);
        }
      } finally {
        renderer.close();
      }
    },
  );

  it("keeps MCP off by default and turns it on", async () => {
    const { baseUrl } = await startTestApi();
    expect((await apiRequest(baseUrl, "/api/mcp/settings")).body).toEqual({
      enabled: false,
      clients: [],
    });
    const updated = await apiRequest(baseUrl, "/api/mcp/settings", {
      enabled: true,
    });
    expect(updated.body.enabled).toBe(true);
  });

  it("shows a new client's token once and lists the client without it", async () => {
    const { baseUrl } = await startTestApi();
    const created = await enableMcpWithClient(baseUrl, "Codex");
    expect(created.token).toMatch(/^ajour_/);

    const settings = await apiRequest(baseUrl, "/api/mcp/settings");
    expect(settings.body.clients).toEqual([
      expect.objectContaining({ id: created.client.id, name: "Codex" }),
    ]);
    expect(JSON.stringify(settings.body)).not.toContain(created.token);

    const revoked = await apiRequest(
      baseUrl,
      `/api/mcp/clients/${created.client.id}/revoke`,
      {},
    );
    expect(revoked.body.clients).toEqual([]);
  });

  it("refuses the bridge while MCP is off", async () => {
    const { baseUrl } = await startTestApi();
    const renderer = await openFakeRenderer(baseUrl);
    expect(renderer.status).toBe(404);
  });

  it("refuses a bridge request with no Origin, as a web page's image tag sends", async () => {
    const { baseUrl } = await startTestApi();
    await apiRequest(baseUrl, "/api/mcp/settings", { enabled: true });
    const controller = new AbortController();

    const response = await fetch(`${baseUrl}/api/mcp/bridge`, {
      headers: windowTokenHeader,
      signal: controller.signal,
    });
    controller.abort();

    expect(response.status).toBe(403);
  });

  it("turning MCP off fails the window's pending tool calls and keeps its stream", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    // A window that never answers, so the call stays pending.
    const renderer = await openFakeRenderer(baseUrl);
    expect(renderer.status).toBe(200);
    let ended = false;
    void renderer.ended.then(() => {
      ended = true;
    });
    const agent = await connectAgent(baseUrl, token);
    const call = agent.callTool({ name: "list_projects", arguments: {} });
    await renderer.waitFor("tool-call");

    await apiRequest(baseUrl, "/api/mcp/settings", { enabled: false });

    expect((await call).isError).toBe(true);
    // The stream also carries handoffs and agent turns, which need no MCP.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(ended).toBe(false);
    renderer.close();
  });
});

describe("MCP endpoint", () => {
  it("answers 404 while MCP is off, to agents and web pages alike", async () => {
    const { baseUrl } = await startTestApi();
    const response = await fetch(`${baseUrl}/mcp/ajour`, {
      method: "POST",
      headers: { Authorization: "Bearer ajour_x" },
    });
    expect(response.status).toBe(404);
    const fromPage = await fetch(`${baseUrl}/mcp/ajour`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN },
    });
    expect(fromPage.status).toBe(404);
  });

  it("answers 404 to a user's own client while MCP is off, without marking it used", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    await apiRequest(baseUrl, "/api/mcp/settings", { enabled: false });

    const response = await fetch(`${baseUrl}/mcp/ajour`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

    expect(response.status).toBe(404);
    const [client] = (await apiRequest(baseUrl, "/api/mcp/settings")).body
      .clients;
    expect(client).not.toHaveProperty("lastUsedAt");
    expect(logged).toEqual([
      expect.objectContaining({
        name: "mcp.request",
        outcome: "refused",
        outcome_reason: "mcp_off",
      }),
    ]);
  });

  it("refuses browser requests even with a valid token", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const response = await fetch(`${baseUrl}/mcp/ajour`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, Origin: TEST_ORIGIN },
    });
    expect(response.status).toBe(403);
    expect(logged).toEqual([
      expect.objectContaining({
        name: "mcp.request",
        kind: "request",
        outcome: "refused",
        outcome_reason: "browser_origin",
      }),
    ]);
  });

  it("answers 401 without a token and with a revoked one", async () => {
    const { baseUrl, logged } = await startTestApi();
    const created = await enableMcpWithClient(baseUrl);
    const missing = await fetch(`${baseUrl}/mcp/ajour`, { method: "POST" });
    expect(missing.status).toBe(401);
    const unknown = await fetch(`${baseUrl}/mcp/ajour`, {
      method: "POST",
      headers: { Authorization: "Bearer ajour_nobody" },
    });
    expect(unknown.status).toBe(401);

    await apiRequest(
      baseUrl,
      `/api/mcp/clients/${created.client.id}/revoke`,
      {},
    );
    const revoked = await fetch(`${baseUrl}/mcp/ajour`, {
      method: "POST",
      headers: { Authorization: `Bearer ${created.token}` },
    });
    expect(revoked.status).toBe(401);
    expect(
      logged.map(({ name, outcome, outcome_reason, agent }) => ({
        name,
        outcome,
        outcome_reason,
        agent,
      })),
    ).toEqual([
      {
        name: "mcp.request",
        outcome: "refused",
        outcome_reason: "token_missing",
        agent: undefined,
      },
      {
        name: "mcp.request",
        outcome: "refused",
        outcome_reason: "token_unknown",
        agent: undefined,
      },
      {
        name: "mcp.request",
        outcome: "refused",
        outcome_reason: "token_revoked",
        agent: { client_id: created.client.id },
      },
    ]);
    // A token never enters an event.
    expect(JSON.stringify(logged)).not.toContain(created.token);
  });

  it("runs a read tool in the renderer and names the client", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token, client } = await enableMcpWithClient(baseUrl, "Claude Code");
    const calls: BridgeToolCall[] = [];
    await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      return {
        requestId: call.requestId,
        ok: true,
        output: acmeProjects,
      };
    });
    const agent = await connectAgent(baseUrl, token);

    const result = await agent.callTool({
      name: "list_projects",
      arguments: {},
    });

    expect(result.structuredContent).toEqual(acmeProjects);
    expect(JSON.parse(resultText(result))).toEqual(acmeProjects);
    expect(calls[0]).toMatchObject({
      tool: "list_projects",
      client: { name: "Claude Code" },
    });
    const toolCalls = logged.filter(
      (event) => event.name === "agent_tool.call",
    );
    expect(toolCalls).toEqual([
      {
        schema: 1,
        name: "agent_tool.call",
        kind: "request",
        runtime: "api",
        outcome: "ok",
        started_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
        duration_ms: expect.any(Number),
        trace_id: expect.stringMatching(/^[0-9a-f]{32}$/),
        span_id: expect.stringMatching(/^[0-9a-f]{16}$/),
        launch_id: expect.any(String),
        trigger: "agent",
        app: expect.objectContaining({ channel: "dev", packaged: false }),
        device: expect.objectContaining({ platform: process.platform }),
        agent: { client_id: client.id },
        agent_tool: {
          name: "list_projects",
          access: "read",
          bridge_ms: expect.any(Number),
        },
        http: {
          method: "POST",
          route: "/mcp/ajour",
          status_code: 200,
          request_bytes: expect.any(Number),
          response_bytes: expect.any(Number),
          origin: "none",
        },
      },
    ]);
    // Neither the tool's input nor its output enters an event.
    expect(JSON.stringify(logged)).not.toContain("Acme");
  });

  it("names every other MCP method mcp.request", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token, client } = await enableMcpWithClient(baseUrl);
    const agent = await connectAgent(baseUrl, token);

    await agent.listTools();

    expect(
      logged.map(({ name, outcome, mcp, agent: ids }) => ({
        name,
        outcome,
        mcp,
        agent: ids,
      })),
    ).toEqual(
      ["initialize", "notifications/initialized", "tools/list"].map(
        (method) => ({
          name: "mcp.request",
          outcome: "ok",
          mcp: { method },
          agent: { client_id: client.id },
        }),
      ),
    );
  });

  /** Posts a raw JSON-RPC body to the MCP endpoint, as an agent would. */
  const postMcp = (baseUrl: string, token: string, body: string) =>
    fetch(`${baseUrl}/mcp/ajour`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body,
    });

  it("refuses a body that isn't JSON as the agent's mistake, never with the body's text", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);

    const response = await postMcp(
      baseUrl,
      token,
      '{"note": "Lunch with Ana about the raise",',
    );

    expect(response.status).toBe(400);
    expect(logged).toEqual([
      expect.objectContaining({
        name: "mcp.request",
        outcome: "refused",
        outcome_reason: "invalid_request",
        error: { type: "SyntaxError", code: "invalid_json" },
      }),
    ]);
    expect(JSON.stringify(logged)).not.toContain("Ana");
  });

  it("records a tool whose handler throws as an error, not as the agent's invalid call", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const agent = await connectAgent(baseUrl, token);
    vi.spyOn(AgentSessions.prototype, "begin").mockImplementation(() => {
      throw new TypeError("Cannot begin Fill Workday");
    });

    const result = await agent.callTool({
      name: "begin_session",
      arguments: { title: "Fill Workday", estimateMinutes: 10 },
    });

    expect(result.isError).toBe(true);
    const [call] = logged.filter((event) => event.name === "agent_tool.call");
    expect(call).toMatchObject({
      outcome: "error",
      agent_tool: { name: "begin_session", access: "session" },
      error: { type: "TypeError" },
    });
    expect(call).not.toHaveProperty("outcome_reason");
  });

  it("records a tool call the SDK rejects, with the tool's name and never its arguments", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const agent = await connectAgent(baseUrl, token);

    const unknown = await agent.callTool({
      name: "delete_everything",
      arguments: {},
    });
    const invalid = await agent.callTool({
      name: "list_time_entries",
      arguments: { from: "Lunch with Ana", to: 3 },
    });

    expect(unknown.isError).toBe(true);
    expect(invalid.isError).toBe(true);
    expect(
      logged
        .filter((event) => event.name === "agent_tool.call")
        .map(({ outcome, outcome_reason, agent_tool }) => ({
          outcome,
          outcome_reason,
          agent_tool,
        })),
    ).toEqual([
      {
        outcome: "refused",
        outcome_reason: "invalid_call",
        agent_tool: { name: "other" },
      },
      {
        outcome: "refused",
        outcome_reason: "invalid_call",
        agent_tool: { name: "list_time_entries" },
      },
    ]);
    expect(JSON.stringify(logged)).not.toMatch(/delete_everything|Ana/);
  });

  it("records a batch of messages as one mcp.request that counts its tool calls", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const call = (id: number) => ({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "list_projects", arguments: {} },
    });

    await postMcp(baseUrl, token, JSON.stringify([call(1), call(2)]));

    expect(logged).toEqual([
      expect.objectContaining({
        name: "mcp.request",
        mcp: { method: "batch", call_count: 2 },
      }),
    ]);
  });

  it("refuses a batch whose requests share an id before any of them runs", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const calls: BridgeToolCall[] = [];
    await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      return { requestId: call.requestId, ok: true, output: acmeProjects };
    });
    const listProjects = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "list_projects", arguments: {} },
    };

    const response = await postMcp(
      baseUrl,
      token,
      JSON.stringify([listProjects, listProjects]),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600 },
    });
    expect(calls).toEqual([]);
    expect(logged).toEqual([
      expect.objectContaining({
        name: "mcp.request",
        outcome: "refused",
        outcome_reason: "duplicate_id",
        mcp: { method: "batch", call_count: 2 },
      }),
    ]);
  });

  it("ends a batch with its worst outcome: a timeout beside an ok call", async () => {
    const { baseUrl, logged } = await startTestApi({ mcpBridgeTimeoutMs: 100 });
    const { token } = await enableMcpWithClient(baseUrl);
    // The window answers list_projects and never get_running_timer.
    await openFakeRenderer(baseUrl, (call) =>
      call.tool === "list_projects"
        ? { requestId: call.requestId, ok: true, output: acmeProjects }
        : undefined,
    );

    await postMcp(
      baseUrl,
      token,
      JSON.stringify([
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "list_projects", arguments: {} },
        },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "get_running_timer", arguments: {} },
        },
      ]),
    );

    expect(logged).toEqual([
      expect.objectContaining({
        name: "mcp.request",
        outcome: "timeout",
        // Settled by the batch, ended once by the request seam: it still
        // gets the status and the size.
        http: expect.objectContaining({
          status_code: 200,
          response_bytes: expect.any(Number),
        }),
        step_failures: [
          {
            name: "agent_tool.call",
            outcome: "timeout",
            outcome_reason: "bridge_timeout",
            error_type: "BridgeCallError",
          },
        ],
      }),
    ]);
  });

  it("never downgrades a batch's own error to a call's refusal", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);

    await postMcp(
      baseUrl,
      token,
      JSON.stringify([
        { jsonrpc: "2.0", id: 1, method: "no/such_method" },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "delete_everything", arguments: {} },
        },
      ]),
    );

    expect(logged).toEqual([
      expect.objectContaining({
        name: "mcp.request",
        outcome: "error",
        error: { type: "McpError", code: "-32601" },
        step_failures: [
          {
            name: "agent_tool.call",
            outcome: "refused",
            outcome_reason: "invalid_call",
          },
        ],
      }),
    ]);
  });

  it("fails a batch whose call failed, and lists the call, never its text", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);

    // No Ajour window: list_projects can't reach the renderer.
    await postMcp(
      baseUrl,
      token,
      JSON.stringify([
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "list_projects", arguments: {} },
        },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "begin_session",
            arguments: { title: "Fill Workday", estimateMinutes: 10 },
          },
        },
      ]),
    );

    expect(logged).toEqual([
      expect.objectContaining({
        name: "mcp.request",
        outcome: "error",
        mcp: { method: "batch", call_count: 2 },
        steps: ["agent_tool.call", "agent_tool.call"],
        step_failures: [
          {
            name: "agent_tool.call",
            outcome: "error",
            outcome_reason: "bridge_unavailable",
            error_type: "BridgeCallError",
          },
        ],
      }),
    ]);
    expect(JSON.stringify(logged)).not.toContain("Fill Workday");
  });

  it("refuses a request the transport rejects, by its HTTP status", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);

    const response = await postMcp(
      baseUrl,
      token,
      JSON.stringify({
        jsonrpc: "1.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_projects", arguments: {} },
      }),
    );

    expect(response.status).toBe(400);
    expect(logged).toEqual([
      expect.objectContaining({
        outcome: "refused",
        outcome_reason: "protocol_error",
        http: expect.objectContaining({ status_code: 400, origin: "none" }),
      }),
    ]);
  });

  it("refuses a tool call that never reaches its handler: a notification, or one with no params", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);

    await postMcp(
      baseUrl,
      token,
      JSON.stringify({
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name: "list_projects", arguments: {} },
      }),
    );
    await postMcp(
      baseUrl,
      token,
      JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call" }),
    );

    expect(
      logged.map(({ name, outcome, outcome_reason }) => ({
        name,
        outcome,
        outcome_reason,
      })),
    ).toEqual([
      {
        name: "agent_tool.call",
        outcome: "refused",
        outcome_reason: "invalid_call",
      },
      {
        name: "agent_tool.call",
        outcome: "refused",
        outcome_reason: "invalid_call",
      },
    ]);
  });

  it("records an output the SDK rejects after the handler returned as an output mismatch", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const agent = await connectAgent(baseUrl, token);
    vi.spyOn(AgentSessions.prototype, "ask").mockImplementation(
      () => ({ id: 5 }) as never,
    );

    const result = await agent.callTool({
      name: "ask",
      arguments: { question: "Which project for Globex?" },
    });

    expect(result.isError).toBe(true);
    expect(logged.filter((event) => event.name === "agent_tool.call")).toEqual([
      expect.objectContaining({
        outcome: "error",
        outcome_reason: "output_mismatch",
        agent_tool: { name: "ask", access: "session" },
      }),
    ]);
    expect(JSON.stringify(logged)).not.toContain("Globex");
  });

  it("reports renderer output that breaks the tool's output schema as an error", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl, "Claude Code");
    const renderer = await openFakeRenderer(baseUrl, (call) => ({
      requestId: call.requestId,
      ok: true,
      output: { projects: ["Acme"] },
    }));
    const agent = await connectAgent(baseUrl, token);

    const result = await agent.callTool({
      name: "list_projects",
      arguments: {},
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toBe(
      "Ajour returned list_projects output that does not match its schema.",
    );
    expect(logged).toContainEqual(
      expect.objectContaining({
        name: "agent_tool.call",
        agent_tool: expect.objectContaining({ name: "list_projects" }),
        outcome: "error",
        outcome_reason: "output_mismatch",
      }),
    );
    await renderer.waitFor("agents", (data) => data.errors.length > 0);
  });

  it("checks the terminal's reads: targets, pinned slots, commit-as and short ids", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl, "Claude Code");
    const calls: BridgeToolCall[] = [];
    const projects = {
      projects: [
        {
          projectId: "p1",
          name: "Acme",
          fullName: "Acme Corporation",
          displayName: "Acme",
          localOnly: false,
          tasks: [
            {
              taskId: "t1",
              name: "Run",
              pinnedSlot: 10,
              commitsAs: { kind: "task", name: "07 Run" },
            },
          ],
        },
      ],
    };
    const found = {
      entries: [
        {
          entryId: "timesheet_3f2a9c1e-7b4d-4e8a-9c0b-1d2e3f4a5b6c",
          shortId: "3f2a9c1e7b4d4e8a9c0b1d2e3f4a5b6c",
          date: "2024-03-04",
          state: "saved",
          minutes: 30,
        },
      ],
      running: null,
    };
    const entries = {
      entries: [],
      running: null,
      targets: [{ date: "2026-10-12", hours: 8 }],
    };
    let badProjects = false;
    await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      const output =
        call.tool === "find_entries"
          ? found
          : call.tool === "list_time_entries"
            ? entries
            : badProjects
              ? {
                  projects: [
                    {
                      ...projects.projects[0],
                      tasks: [
                        {
                          taskId: "t1",
                          name: "Run",
                          commitsAs: { kind: "waiting" },
                        },
                      ],
                    },
                  ],
                }
              : projects;
      return { requestId: call.requestId, ok: true, output };
    });
    const agent = await connectAgent(baseUrl, token);

    const { tools } = await agent.listTools();
    expect(tools.map((tool) => tool.name)).toContain("find_entries");
    expect(
      await agent.callTool({ name: "list_projects", arguments: {} }),
    ).toMatchObject({ structuredContent: projects });
    expect(
      await agent.callTool({
        name: "list_time_entries",
        arguments: { from: "2026-10-12", to: "2026-10-12" },
      }),
    ).toMatchObject({ structuredContent: entries });
    expect(
      await agent.callTool({
        name: "find_entries",
        arguments: { idPrefix: "3f2a9c1" },
      }),
    ).toMatchObject({ structuredContent: found });
    expect(calls.at(-1)).toMatchObject({
      tool: "find_entries",
      input: { idPrefix: "3f2a9c1" },
    });

    const short = await agent.callTool({
      name: "find_entries",
      arguments: { idPrefix: "3f2" },
    });
    expect(short.isError).toBe(true);
    expect(calls).toHaveLength(3);

    badProjects = true;
    const bad = await agent.callTool({ name: "list_projects", arguments: {} });
    expect(bad.isError).toBe(true);
    expect(resultText(bad)).toBe(
      "Ajour returned list_projects output that does not match its schema.",
    );
  });

  it("forwards continue_entry and checks its running entry, the saved one and its Undo token", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl, "Terminal");
    const calls: BridgeToolCall[] = [];
    const output = {
      running: {
        timerId: "timer_2",
        shortId: "3f9a2c1e",
        date: "2026-11-04",
        countedMinutes: 91,
        taskName: "07 Export",
      },
      saved: {
        entryId: "timesheet_1",
        date: "2026-11-04",
        state: "saved",
        minutes: 12,
      },
      undoToken: "undo_7",
    };
    let answer: unknown = output;
    await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      return { requestId: call.requestId, ok: true, output: answer };
    });
    const agent = await connectAgent(baseUrl, token);

    const { tools } = await agent.listTools();
    expect(tools.map((tool) => tool.name)).toContain("continue_entry");
    expect(
      await agent.callTool({
        name: "continue_entry",
        arguments: { entryId: "timesheet_9" },
      }),
    ).toMatchObject({ structuredContent: output });
    expect(calls.at(-1)).toMatchObject({
      tool: "continue_entry",
      input: { entryId: "timesheet_9" },
    });

    answer = { running: output.running };
    const bad = await agent.callTool({
      name: "continue_entry",
      arguments: { entryId: "timesheet_9" },
    });
    expect(bad.isError).toBe(true);
    expect(resultText(bad)).toBe(
      "Ajour returned continue_entry output that does not match its schema.",
    );
  });

  it("forwards get_last_saved_entry and checks its entry", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl, "Terminal");
    const calls: BridgeToolCall[] = [];
    const output = {
      entry: {
        entryId: "timesheet_1",
        shortId: "3f9a2c1e",
        date: "2026-10-20",
        state: "saved",
        minutes: 45,
        savedAt: "2026-11-04T09:00:00.000Z",
      },
    };
    let answer: unknown = output;
    await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      return { requestId: call.requestId, ok: true, output: answer };
    });
    const agent = await connectAgent(baseUrl, token);

    const { tools } = await agent.listTools();
    expect(tools.map((tool) => tool.name)).toContain("get_last_saved_entry");
    expect(
      await agent.callTool({ name: "get_last_saved_entry", arguments: {} }),
    ).toMatchObject({ structuredContent: output });
    expect(calls.at(-1)).toMatchObject({
      tool: "get_last_saved_entry",
      input: {},
    });

    answer = { entry: null };
    expect(
      await agent.callTool({ name: "get_last_saved_entry", arguments: {} }),
    ).toMatchObject({ structuredContent: { entry: null } });

    answer = {};
    const bad = await agent.callTool({
      name: "get_last_saved_entry",
      arguments: {},
    });
    expect(bad.isError).toBe(true);
    expect(resultText(bad)).toBe(
      "Ajour returned get_last_saved_entry output that does not match its schema.",
    );
  });

  it("lists the read and write tools and forwards a write with its input", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl, "Claude Code");
    const calls: BridgeToolCall[] = [];
    await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      return {
        requestId: call.requestId,
        ok: true,
        output: { committed: 1, undoToken: "undo_1" },
      };
    });
    const agent = await connectAgent(baseUrl, token);

    const { tools } = await agent.listTools();
    // 76 data, session and log tools, Deck's fourteen for a client the
    // user created (#981, #982, #988, #1172), the five the API answers
    // itself (#1023, #1024, #1163), and the window's fourteen app control
    // tools (#1163, #1170, #1171).
    expect(tools).toHaveLength(109);
    expect(tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        "list_pull_requests",
        "read_pull_request",
        "edit_draft_comment",
        "remove_draft_comment",
        "settle_pull_request",
        "unsettle_pull_request",
        "snooze_pull_request",
        "unsnooze_pull_request",
        "start_timer",
        "create_entries",
        "edit_entries",
        "relocate_entries",
        "reorder_entries",
        "delete_entries",
        "discard_timer",
        "undo",
        "get_week_changes",
        "get_week_lines",
        "find_entries",
        "get_week_status",
        "mark_entries_committed",
        "mark_entries_not_committed",
        "submit_week",
        "reopen_week",
        "list_calendar_suggestions",
        "accept_calendar_suggestions",
        "dismiss_calendar_suggestions",
        "hide_calendar_meeting",
        "forget_calendar_meeting",
        "create_work_item",
        "restore_work_item",
        "list_work_item_comments",
        "post_work_item_comment",
        "edit_work_item_comment",
        "react_to_work_item_comment",
        "list_specs",
        "get_spec",
        "set_work_item_with",
        "assign_work_item",
        "set_work_item_labels",
        "set_blockers",
        "create_spec",
        "refresh_work_items",
        "create_project",
        "edit_project",
        "archive_project",
        "restore_project",
        "reorder_projects",
        "create_task",
        "edit_task",
        "archive_tasks",
        "restore_tasks",
        "merge_task",
        "reorder_tasks",
        "run_scheduled_task",
        "edit_scheduled_task",
        "delete_work_item",
        "pin_work_item",
        "unpin_work_item",
        "reorder_work_items",
        "set_source_state",
        "sync_connection",
        "list_held_changes",
        "send_held_change",
        "resolve_description_conflict",
        "resolve_estimate_conflict",
        "import_staged_items",
        "dismiss_staged_items",
        "get_preferences",
        "update_preferences",
        "add_workflow_state",
        "rename_workflow_state",
        "move_workflow_state",
        "delete_workflow_state",
      ]),
    );
    expect(tools.map((tool) => tool.name)).not.toContain("get_submit_lines");

    expect(
      await agent.callTool({
        name: "mark_entries_committed",
        arguments: { changes: [{ entryId: "e1", version: "v:0a1b2c3d" }] },
      }),
    ).toMatchObject({
      structuredContent: { committed: 1, undoToken: "undo_1" },
    });
    expect(calls[0]).toMatchObject({
      tool: "mark_entries_committed",
      input: { changes: [{ entryId: "e1", version: "v:0a1b2c3d" }] },
    });
  });

  it("hands Deck's writes to the window with their input, and gives the agent its Undo token (#1172)", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl, "Claude Code");
    const pullRequest = deckPullRequestKey({
      pluginId: "github",
      connectionId: "work",
      repository: "acme/api",
      number: 7,
    });
    const calls: BridgeToolCall[] = [];
    await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      return {
        requestId: call.requestId,
        ok: true,
        output: { draftId: "draft-1", undoToken: "undo_1" },
      };
    });
    const agent = await connectAgent(baseUrl, token);

    expect(
      await agent.callTool({
        name: "edit_draft_comment",
        arguments: { pullRequest, draftId: "draft-1", body: "Why shout?" },
      }),
    ).toMatchObject({
      structuredContent: { draftId: "draft-1", undoToken: "undo_1" },
    });
    expect(calls).toEqual([
      expect.objectContaining({
        tool: "edit_draft_comment",
        input: { pullRequest, draftId: "draft-1", body: "Why shout?" },
      }),
    ]);

    // A time that isn't one never reaches the window.
    const refused = await agent.callTool({
      name: "snooze_pull_request",
      arguments: { pullRequest, until: "tomorrow" },
    });
    expect(refused.isError).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("gives the agent where a tracker write went, with no undoToken (ADR 0034)", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl, "Claude Code");
    const trackerWrite = {
      outcome: "held",
      message:
        'Held for Sync review: editing work items is off on the "Work" connection, so Azure DevOps is unchanged.',
    };
    await openFakeRenderer(baseUrl, (call) => ({
      requestId: call.requestId,
      ok: true,
      output: {
        workItemId: "w1",
        title: "Synced",
        status: "active",
        workflowState: "Review",
        workflowStateId: "review",
        priority: null,
        source: "azure_devops",
        trackerWrite,
        undoToken: null,
      },
    }));
    const agent = await connectAgent(baseUrl, token);

    expect(
      await agent.callTool({
        name: "move_work_item",
        arguments: { item: "w1", workflowStateId: "review" },
      }),
    ).toMatchObject({
      structuredContent: { trackerWrite, undoToken: null },
    });
  });

  it("forwards the spec reads and checks their answers (#1084)", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl, "Claude Code");
    const calls: BridgeToolCall[] = [];
    const spec = {
      workItemId: "w100",
      title: "Invoice export",
      label: "Feature",
      profile: "Feature → PBI → Task",
      status: "active",
      sourceState: "Active",
      specProgress: {
        progress: "inProgress",
        done: 1,
        total: 3,
        disagrees: false,
      },
      needYou: 1,
    };
    const blocking = {
      tier: "last",
      waitSteps: 1,
      cycle: false,
      blockers: [
        { reference: "101", workItemId: "w101", title: "CSV", done: false },
      ],
      blockerCount: 1,
    };
    const outputs: Record<string, unknown> = {
      list_specs: { specs: [spec], total: 1 },
      get_spec: {
        spec,
        rows: [
          {
            workItemId: "w102",
            title: "Email export",
            level: "item",
            depth: 1,
            parentWorkItemId: "w100",
            status: "active",
            sourceState: "New",
            with: { with: "agent", by: "rules" },
            needYou: 0,
            blocking,
          },
        ],
        total: 1,
        specsInside: [],
        specsInsideCount: 0,
      },
      get_work_item: {
        workItemId: "w102",
        title: "Email export",
        status: "active",
        priority: null,
        source: "azure_devops",
        subitems: [],
        spec: {
          workItemId: "w100",
          title: "Invoice export",
          profile: "Feature → PBI → Task",
          level: "item",
        },
        with: { with: "you", by: "handoff" },
        needYou: 0,
        blocking,
      },
    };
    await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      return {
        requestId: call.requestId,
        ok: true,
        output: outputs[call.tool],
      };
    });
    const agent = await connectAgent(baseUrl, token);

    for (const [name, args] of [
      ["list_specs", { limit: 10 }],
      ["get_spec", { item: "AB#100", cursor: "w101" }],
      ["get_work_item", { item: "AB#102" }],
    ] as const) {
      const result = await agent.callTool({ name, arguments: args });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual(outputs[name]);
    }
    expect(calls.map((call) => [call.tool, call.input])).toEqual([
      ["list_specs", { limit: 10 }],
      ["get_spec", { item: "AB#100", cursor: "w101", limit: 100 }],
      ["get_work_item", { item: "AB#102" }],
    ]);
  });

  it("forwards the writes that change who has an item, and checks their answers (#1085)", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl, "Claude Code");
    const calls: BridgeToolCall[] = [];
    const item = {
      workItemId: "w101",
      title: "Export CSV",
      status: "active",
      priority: null,
      source: "azure_devops",
      externalId: "101",
      undoToken: null,
    };
    const outputs: Record<string, unknown> = {
      set_work_item_with: {
        ...item,
        labels: ["billing", "ready-for-human"],
        assignees: [{ id: "me", name: "Alex" }],
        with: { with: "you", by: "rules" },
        trackerWrite: {
          outcome: "held",
          message:
            'Held for Sync review, with the comment: editing work items is off on the "Work" connection, so Azure DevOps is unchanged.',
        },
      },
      assign_work_item: {
        ...item,
        assignees: [],
        with: { with: "agent", by: "rules" },
        trackerWrite: {
          outcome: "written",
          message: "Written to Azure DevOps.",
        },
      },
      set_work_item_labels: {
        ...item,
        labels: ["billing"],
        trackerWrite: {
          outcome: "written",
          message: "Written to Azure DevOps.",
        },
      },
      set_blockers: {
        ...item,
        blockedBy: [{ reference: "100", workItemId: "w100", title: "Schema" }],
        trackerWrite: {
          outcome: "written",
          message: "Written to Azure DevOps.",
        },
      },
    };
    await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      return {
        requestId: call.requestId,
        ok: true,
        output: outputs[call.tool],
      };
    });
    const agent = await connectAgent(baseUrl, token);

    for (const [name, args] of [
      [
        "set_work_item_with",
        { item: "AB#101", with: "you", reason: "Which format?" },
      ],
      ["assign_work_item", { item: "AB#101", person: null }],
      ["set_work_item_labels", { item: "AB#101", remove: ["ready-for-agent"] }],
      ["set_blockers", { item: "AB#101", add: ["AB#100"] }],
    ] as const) {
      const result = await agent.callTool({ name, arguments: args });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual(outputs[name]);
    }
    expect(calls.map((call) => [call.tool, call.input])).toEqual([
      [
        "set_work_item_with",
        { item: "AB#101", with: "you", reason: "Which format?" },
      ],
      ["assign_work_item", { item: "AB#101", person: null }],
      [
        "set_work_item_labels",
        { item: "AB#101", add: [], remove: ["ready-for-agent"] },
      ],
      ["set_blockers", { item: "AB#101", add: ["AB#100"], remove: [] }],
    ]);
  });

  it("hands a create in a tracker to the window, and gives the agent its reference and what's missing (#1091)", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl, "Claude Code");
    const calls: BridgeToolCall[] = [];
    const created = {
      workItemId: "w12",
      title: "PDF export",
      status: "active",
      priority: null,
      source: "github",
      sourceProjectName: "acme/api",
      externalId: "acme/api#12",
      sourceUrl: "https://github.com/acme/api/issues/12",
      labels: ["ready-for-agent"],
      undoToken: null,
      trackerWrite: {
        outcome: "partial",
        message:
          "Created in GitHub as acme/api#12, but a step after it failed. Don't create it again: fix what's missing.",
      },
      missing: ["The sub-issue link to acme/api#1: GitHub refused it."],
    };
    await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      return { requestId: call.requestId, ok: true, output: created };
    });
    const agent = await connectAgent(baseUrl, token);
    const { tools } = await agent.listTools();
    const description = (name: string) =>
      tools.find((tool) => tool.name === name)?.description ?? "";
    expect(description("create_spec")).toMatch(/Create work items/);
    expect(description("create_work_item")).toMatch(/source/);

    for (const [name, args] of [
      [
        "create_spec",
        {
          in: "acme/api",
          title: "PDF export",
          description: "## Why",
          with: "agent",
        },
      ],
      [
        "create_work_item",
        { title: "Render it", parentWorkItemId: "acme/api#1", source: true },
      ],
    ] as const) {
      const result = await agent.callTool({ name, arguments: args });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual(created);
    }
    expect(calls.map((call) => [call.tool, call.input])).toEqual([
      [
        "create_spec",
        {
          in: "acme/api",
          title: "PDF export",
          description: "## Why",
          with: "agent",
        },
      ],
      [
        "create_work_item",
        { title: "Render it", parentWorkItemId: "acme/api#1", source: true },
      ],
    ]);
  });

  it("hands refresh_work_items to the window, and gives the agent each item's outcome (#1087)", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const calls: BridgeToolCall[] = [];
    const output = {
      items: [
        {
          item: "AB#100",
          workItemId: "w100",
          title: "Invoice export",
          externalId: "100",
          scope: "spec",
          treeItemCount: 4,
          outcome: "refreshed",
        },
        {
          item: "acme/api#3",
          outcome: "failed",
          message: "Ajour found no backlog item acme/api#3.",
        },
      ],
      undoToken: null,
    };
    await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      return { requestId: call.requestId, ok: true, output };
    });
    const agent = await connectAgent(baseUrl, token);
    const { tools } = await agent.listTools();
    expect(
      tools.find((tool) => tool.name === "refresh_work_items")?.description,
    ).toMatch(/az boards/);

    const result = await agent.callTool({
      name: "refresh_work_items",
      arguments: { items: ["AB#100", "acme/api#3"] },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual(output);
    expect(calls.map((call) => [call.tool, call.input])).toEqual([
      ["refresh_work_items", { items: ["AB#100", "acme/api#3"] }],
    ]);
  });

  it("refuses refresh_work_items with no items before the window runs it (#1087)", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const calls: BridgeToolCall[] = [];
    await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      return { requestId: call.requestId, ok: true, output: {} };
    });
    const agent = await connectAgent(baseUrl, token);

    const result = await agent.callTool({
      name: "refresh_work_items",
      arguments: { items: [] },
    });

    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it("refuses a create_spec without a description before the window runs it (#1091)", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const calls: BridgeToolCall[] = [];
    await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      return { requestId: call.requestId, ok: true, output: {} };
    });
    const agent = await connectAgent(baseUrl, token);

    const result = await agent.callTool({
      name: "create_spec",
      arguments: { in: "acme/api", title: "PDF export" },
    });

    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it("hands create_work_item's area and iteration to the window, which refuses them, rather than dropping them (#1092)", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const calls: BridgeToolCall[] = [];
    await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      return {
        requestId: call.requestId,
        ok: false,
        error: CREATE_WORK_ITEM_PLACEMENT_REFUSAL,
      };
    });
    const agent = await connectAgent(baseUrl, token);
    const { tools } = await agent.listTools();
    const properties = tools.find((tool) => tool.name === "create_work_item")
      ?.inputSchema.properties as Record<string, { description?: string }>;
    expect(properties.area?.description).toMatch(/^Refused/);
    expect(properties.iteration?.description).toMatch(/^Refused/);

    const args = {
      title: "Triage me",
      source: "acme/api",
      type: "Issue",
      area: "Payments",
      iteration: "Sprint 13",
    };
    const result = await agent.callTool({
      name: "create_work_item",
      arguments: args,
    });

    expect(result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: CREATE_WORK_ITEM_PLACEMENT_REFUSAL }],
    });
    expect(calls.map((call) => [call.tool, call.input])).toEqual([
      ["create_work_item", args],
    ]);
  });

  it("gives the agent the window's refusal of a write the plugin can't make (#1085)", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    await openFakeRenderer(baseUrl, (call) => ({
      requestId: call.requestId,
      ok: false,
      error: "Azure DevOps can't write labels.",
    }));
    const agent = await connectAgent(baseUrl, token);

    expect(
      await agent.callTool({
        name: "set_work_item_labels",
        arguments: { item: "AB#101", add: ["bug"] },
      }),
    ).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Azure DevOps can't write labels." }],
    });
  });

  it("refuses a with other than agent, you or nobody before the window runs it (#1085)", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const calls: BridgeToolCall[] = [];
    await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      return { requestId: call.requestId, ok: true, output: {} };
    });
    const agent = await connectAgent(baseUrl, token);

    const result = await agent.callTool({
      name: "set_work_item_with",
      arguments: { item: "AB#101", with: "someoneElse" },
    });

    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it("says when no process profile is on in list_specs's answer (#1084)", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const noProcess =
      "Turn on a process for this connection: no process profile is on, so Ajour reads no specs.";
    await openFakeRenderer(baseUrl, (call) => ({
      requestId: call.requestId,
      ok: true,
      output: { specs: [], total: 0, noProcess },
    }));
    const agent = await connectAgent(baseUrl, token);

    expect(
      await agent.callTool({ name: "list_specs", arguments: {} }),
    ).toMatchObject({ structuredContent: { specs: [], noProcess } });
  });

  it("says when Ajour couldn't read the plugins in time, in list_specs and get_work_item (#1084)", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const pluginsUnread =
      "Ajour couldn't read the plugins in time, so it can't tell which process profiles are on: try again in a moment.";
    const outputs: Record<string, unknown> = {
      list_specs: { specs: [], total: 0, pluginsUnread },
      get_work_item: {
        workItemId: "w102",
        title: "Email export",
        status: "active",
        priority: null,
        source: "azure_devops",
        subitems: [],
        pluginsUnread,
      },
    };
    await openFakeRenderer(baseUrl, (call) => ({
      requestId: call.requestId,
      ok: true,
      output: outputs[call.tool],
    }));
    const agent = await connectAgent(baseUrl, token);

    expect(
      await agent.callTool({ name: "list_specs", arguments: {} }),
    ).toMatchObject({ structuredContent: { specs: [], pluginsUnread } });
    expect(
      await agent.callTool({
        name: "get_work_item",
        arguments: { item: "AB#102" },
      }),
    ).toMatchObject({ structuredContent: { pluginsUnread } });
  });

  it("refuses a page of more than 200 specs before the window runs it", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const calls: BridgeToolCall[] = [];
    await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      return { requestId: call.requestId, ok: true, output: {} };
    });
    const agent = await connectAgent(baseUrl, token);

    const result = await agent.callTool({
      name: "get_spec",
      arguments: { item: "AB#100", limit: 201 },
    });

    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it("returns the renderer's refusal as a tool error", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    await openFakeRenderer(baseUrl, (call) => ({
      requestId: call.requestId,
      ok: false,
      error: "No backlog item has the id x.",
    }));
    const agent = await connectAgent(baseUrl, token);

    const result = await agent.callTool({
      name: "get_work_item",
      arguments: { item: "x" },
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toBe("No backlog item has the id x.");
    expect(logged).toContainEqual(
      expect.objectContaining({
        name: "agent_tool.call",
        outcome: "refused",
        agent_tool: expect.objectContaining({ name: "get_work_item" }),
      }),
    );
  });

  it("tells a caller that still sends workItemId to send item", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    await openFakeRenderer(baseUrl, (call) => ({
      requestId: call.requestId,
      ok: true,
      output: {},
    }));
    const agent = await connectAgent(baseUrl, token);

    const result = await agent.callTool({
      name: "get_work_item",
      arguments: { workItemId: "w1" },
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("replace `workItemId` with `item`");
  });

  it("logs a renderer exception as an error and shows it in the indicator", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const renderer = await openFakeRenderer(baseUrl, (call) => ({
      requestId: call.requestId,
      ok: false,
      error: "Cannot read properties of undefined",
      failed: true,
    }));
    const agent = await connectAgent(baseUrl, token);

    const result = await agent.callTool({
      name: "list_projects",
      arguments: {},
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toBe("Cannot read properties of undefined");
    expect(logged).toContainEqual(
      expect.objectContaining({
        name: "agent_tool.call",
        agent_tool: expect.objectContaining({ name: "list_projects" }),
        outcome: "error",
        outcome_reason: "tool_failed",
        error: {
          type: "Error",
          message: "Cannot read properties of undefined",
        },
      }),
    );
    const published = await renderer.waitFor(
      "agents",
      (data) => data.errors.length === 1,
    );
    expect(published.data).toMatchObject({
      errors: [{ message: "Cannot read properties of undefined" }],
    });
  });

  it("tells the agent to open Ajour when no window is connected", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const agent = await connectAgent(baseUrl, token);

    const result = await agent.callTool({
      name: "list_projects",
      arguments: {},
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toBe("Open the Ajour window to use this tool.");
    expect(logged).toContainEqual(
      expect.objectContaining({
        name: "agent_tool.call",
        outcome: "error",
        outcome_reason: "bridge_unavailable",
      }),
    );
  });

  it("warns that a tracker create may have happened when the window doesn't answer in time (#1091)", async () => {
    const { baseUrl } = await startTestApi({ mcpBridgeTimeoutMs: 100 });
    const { token } = await enableMcpWithClient(baseUrl);
    await openFakeRenderer(baseUrl, () => undefined);
    const agent = await connectAgent(baseUrl, token);

    const spec = await agent.callTool({
      name: "create_spec",
      arguments: { in: "acme/api", title: "PDF export", description: "" },
    });
    const item = await agent.callTool({
      name: "create_work_item",
      arguments: {
        title: "Render it",
        parentWorkItemId: "acme/api#1",
        source: true,
      },
    });
    const local = await agent.callTool({
      name: "create_work_item",
      arguments: { title: "Ask design" },
    });

    expect(resultText(spec)).toBe(
      'Ajour did not answer in time. Ajour may have created it in its tracker: look for "PDF export" there before you create it again.',
    );
    expect(resultText(item)).toBe(
      'Ajour did not answer in time. Ajour may have created it in its tracker: look for "Render it" there before you create it again.',
    );
    expect(resultText(local)).toBe("Ajour did not answer in time.");
  });

  it("times out when the window does not answer", async () => {
    const { baseUrl, logged } = await startTestApi({ mcpBridgeTimeoutMs: 100 });
    const { token } = await enableMcpWithClient(baseUrl);
    await openFakeRenderer(baseUrl, () => undefined);
    const agent = await connectAgent(baseUrl, token);

    const result = await agent.callTool({
      name: "list_projects",
      arguments: {},
    });

    expect(resultText(result)).toBe("Ajour did not answer in time.");
    expect(logged).toContainEqual(
      expect.objectContaining({
        name: "agent_tool.call",
        outcome: "timeout",
        outcome_reason: "bridge_timeout",
      }),
    );
  });
});

describe("agent sessions over MCP", () => {
  it("runs a session from begin to end and publishes it", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const renderer = await openFakeRenderer(baseUrl);
    const agent = await connectAgent(baseUrl, token);

    const begun = JSON.parse(
      resultText(
        await agent.callTool({
          name: "begin_session",
          arguments: { title: "Fill Workday", estimateMinutes: 10 },
        }),
      ),
    ) as { sessionId: string };
    const published = await renderer.waitFor(
      "agents",
      (data) => data.sessions.length === 1,
    );
    expect(published.data).toMatchObject({
      sessions: [{ title: "Fill Workday", state: "active" }],
    });
    expect(logged).toContainEqual(
      expect.objectContaining({
        name: "agent_tool.call",
        agent_tool: { name: "begin_session", access: "session" },
        agent: expect.objectContaining({ session_id: begun.sessionId }),
      }),
    );

    await agent.callTool({
      name: "end_session",
      arguments: {
        sessionId: begun.sessionId,
        outcome: "done",
        summary: "Entered 5 lines",
      },
    });
    const ended = logged.filter((event) => event.name === "agent.session");
    expect(ended).toEqual([
      expect.objectContaining({
        kind: "job",
        runtime: "api",
        trigger: "agent",
        outcome: "ok",
        agent: {
          client_id: expect.any(String),
          session_id: begun.sessionId,
          update_count: 0,
          question_count: 0,
          stall_count: 0,
        },
      }),
    ]);
    // The session is a child span of the begin_session call that started it.
    const begin = logged.find(
      (event) => event.agent_tool?.name === "begin_session",
    )!;
    expect(ended[0]).toMatchObject({
      trace_id: begin.trace_id,
      parent_span_id: begin.span_id,
    });
    // Wide events carry ids and counts, never what the agent or user wrote.
    expect(JSON.stringify(logged)).not.toContain("Entered 5 lines");
    expect(JSON.stringify(logged)).not.toContain("Fill Workday");
  });

  it("returns the user's answer to wait_for_answer", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const renderer = await openFakeRenderer(baseUrl);
    const agent = await connectAgent(baseUrl, token);

    const asked = JSON.parse(
      resultText(
        await agent.callTool({
          name: "ask",
          arguments: {
            question: "Which project?",
            choices: ["Acme", "Globex"],
          },
        }),
      ),
    ) as { questionId: string };
    await renderer.waitFor("agents", (data) => data.openQuestions.length === 1);

    const waiting = agent.callTool({
      name: "wait_for_answer",
      arguments: { questionId: asked.questionId },
    });
    await apiRequest(baseUrl, `/api/mcp/questions/${asked.questionId}/answer`, {
      text: "Acme",
    });

    expect(JSON.parse(resultText(await waiting))).toEqual({
      status: "answered",
      answer: "Acme",
    });
  });

  it("answers 409 for a question that is closed", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const agent = await connectAgent(baseUrl, token);
    const asked = JSON.parse(
      resultText(
        await agent.callTool({ name: "ask", arguments: { question: "Ok?" } }),
      ),
    ) as { questionId: string };
    const path = `/api/mcp/questions/${asked.questionId}/answer`;

    expect((await apiRequest(baseUrl, path, { text: "Yes" })).status).toBe(200);
    expect((await apiRequest(baseUrl, path, { text: "Again" })).status).toBe(
      409,
    );
  });

  it("dismisses a session, withdraws its question and answers 409 the second time", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const agent = await connectAgent(baseUrl, token);
    const begun = JSON.parse(
      resultText(
        await agent.callTool({
          name: "begin_session",
          arguments: { title: "Fill Workday", estimateMinutes: 10 },
        }),
      ),
    ) as { sessionId: string };
    const asked = JSON.parse(
      resultText(
        await agent.callTool({
          name: "ask",
          arguments: { question: "Which project?", sessionId: begun.sessionId },
        }),
      ),
    ) as { questionId: string };
    const waiting = agent.callTool({
      name: "wait_for_answer",
      arguments: { questionId: asked.questionId },
    });
    const path = `/api/mcp/sessions/${begun.sessionId}/dismiss`;

    const dismissed = await apiRequest(baseUrl, path, {});

    expect(dismissed.status).toBe(200);
    expect(dismissed.body.sessions[0]).toMatchObject({ state: "cancelled" });
    expect(dismissed.body.openQuestions).toEqual([]);
    expect(JSON.parse(resultText(await waiting))).toEqual({
      status: "withdrawn",
    });
    expect(logged).toContainEqual(
      expect.objectContaining({
        name: "agent.session",
        agent: expect.objectContaining({ session_id: begun.sessionId }),
        outcome: "cancelled",
        outcome_reason: "dismissed",
      }),
    );
    expect((await apiRequest(baseUrl, path, {})).status).toBe(409);
    expect(
      (await apiRequest(baseUrl, "/api/mcp/sessions/nope/dismiss", {})).status,
    ).toBe(409);
  });

  it("returns waiting when no answer comes within the wait", async () => {
    const { baseUrl } = await startTestApi({ mcpWaitForAnswerMs: 50 });
    const { token } = await enableMcpWithClient(baseUrl);
    const agent = await connectAgent(baseUrl, token);
    const asked = JSON.parse(
      resultText(
        await agent.callTool({ name: "ask", arguments: { question: "Ok?" } }),
      ),
    ) as { questionId: string };

    const result = await agent.callTool({
      name: "wait_for_answer",
      arguments: { questionId: asked.questionId },
    });

    expect(JSON.parse(resultText(result))).toEqual({ status: "waiting" });
  });

  it("publishes the seen time when the panel opens", async () => {
    const { baseUrl } = await startTestApi();
    await apiRequest(baseUrl, "/api/mcp/settings", { enabled: true });
    const renderer = await openFakeRenderer(baseUrl);
    await renderer.waitFor("agents", (data) => data.seenAt === 0);

    const seen = await apiRequest(baseUrl, "/api/mcp/seen", {});

    expect(seen.body.seenAt).toBeGreaterThan(0);
    await renderer.waitFor("agents", (data) => data.seenAt > 0);
  });

  it("records a write in the activity list and a missing window as an error", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl, "Codex");
    const agent = await connectAgent(baseUrl, token);
    await agent.callTool({ name: "list_projects", arguments: {} });

    const renderer = await openFakeRenderer(baseUrl, (call) => ({
      requestId: call.requestId,
      ok: true,
      output: {
        running: { timerId: "t1", date: "2026-10-14", countedMinutes: 0 },
        undoToken: "undo_1",
      },
      activity: {
        action: "Started an entry",
        objectId: "t1",
        objectTitle: "Acme \u00b7 Build",
      },
    }));
    const first = await renderer.waitFor(
      "agents",
      (data) => data.errors.length > 0,
    );
    expect(first.data).toMatchObject({
      errors: [
        {
          message: "Open the Ajour window to use this tool.",
          client: { name: "Codex" },
        },
      ],
    });

    await agent.callTool({
      name: "start_timer",
      arguments: { projectId: "p" },
    });
    const after = await renderer.waitFor(
      "agents",
      (data) => data.activity.length > 0,
    );
    expect(after.data).toMatchObject({
      activity: [
        {
          outcome: "ok",
          tool: "start_timer",
          objectTitle: "Acme \u00b7 Build",
        },
      ],
    });
  });

  it("lists a refused write in the activity list, but not a refused read", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl, "Codex");
    const renderer = await openFakeRenderer(baseUrl, (call) => ({
      requestId: call.requestId,
      ok: false,
      error: "Restore the item first",
    }));
    const agent = await connectAgent(baseUrl, token);

    await agent.callTool({ name: "list_projects", arguments: {} });
    await agent.callTool({
      name: "edit_work_item",
      arguments: { item: "w1", title: "New" },
    });
    const after = await renderer.waitFor(
      "agents",
      (data) => data.activity.length > 0,
    );
    expect(after.data).toMatchObject({
      activity: [
        expect.objectContaining({
          outcome: "refused",
          tool: "edit_work_item",
          reason: "Restore the item first",
        }),
      ],
    });
  });
});

/**
 * A fake of main's local log query service: it records each read and answers
 * with `events` and `trace`, or throws `refusal` as the service refuses a
 * filter outside its formats.
 */
function fakeLocalLogs(
  options: {
    writing?: boolean;
    events?: Record<string, unknown>[];
    trace?: Awaited<ReturnType<LocalLogReader["trace"]>>;
    refusal?: string;
  } = {},
) {
  const queries: Parameters<LocalLogReader["query"]>[] = [];
  const traces: string[] = [];
  const refuse = () => {
    if (options.refusal)
      throw Object.assign(new Error(options.refusal), {
        code: "invalid_log_query",
      });
  };
  const reader: LocalLogReader = {
    writing: () => options.writing ?? true,
    query: async (...args) => {
      queries.push(args);
      refuse();
      const events = options.events ?? [];
      return { events, next_cursor: "1~2026-11-18~3", match_count: 7 };
    },
    trace: async (traceId) => {
      traces.push(traceId);
      refuse();
      return options.trace!;
    },
  };
  return { reader, queries, traces };
}

/** One local log event, as the file stores it. */
const logEvent = (name: string, span: string, outcome = "ok") => ({
  schema: 1,
  name,
  runtime: "api",
  outcome,
  trace_id: "cbe30512b1ccfa3e8ad29a62c9022bde",
  span_id: span,
});

describe("local log tools over MCP", () => {
  it("finds log events with the log's own filter, and says logging is on", async () => {
    const failed = {
      ...logEvent("handoff.start", "7c9921149472f5b1", "error"),
      error: {
        type: "Error",
        message: "T3 Code returned output Ajour can't read.",
      },
    };
    const logs = fakeLocalLogs({ events: [failed] });
    const { baseUrl, logged } = await startTestApi({ localLogs: logs.reader });
    const { token, client } = await enableMcpWithClient(baseUrl);
    const agent = await connectAgent(baseUrl, token);

    const result = await agent.callTool({
      name: "find_log_events",
      arguments: {
        from: "2026-11-18T19:00:00Z",
        outcome: "problems",
        namePrefix: "handoff.",
        pluginId: "agent-handoff",
        limit: 2,
      },
    });

    expect(logs.queries).toEqual([
      [
        {
          from: "2026-11-18T19:00:00Z",
          outcome: "problems",
          name_prefix: "handoff.",
          plugin_id: "agent-handoff",
        },
        { limit: 2 },
      ],
    ]);
    expect(result.structuredContent).toEqual({
      logging: "on",
      events: [failed],
      matchCount: 7,
      nextCursor: "1~2026-11-18~3",
    });
    expect(logged.filter((event) => event.name === "agent_tool.call")).toEqual([
      expect.objectContaining({
        outcome: "ok",
        agent: { client_id: client.id },
        agent_tool: { name: "find_log_events", access: "read" },
      }),
    ]);
    // What the log holds never enters the call's own event.
    expect(JSON.stringify(logged)).not.toContain("can't read");
  });

  it("asks for 50 events when the agent names no limit, and says logging is off", async () => {
    const logs = fakeLocalLogs({ writing: false });
    const { baseUrl } = await startTestApi({ localLogs: logs.reader });
    const { token } = await enableMcpWithClient(baseUrl);
    const agent = await connectAgent(baseUrl, token);

    const result = await agent.callTool({
      name: "find_log_events",
      arguments: { cursor: "1~2026-11-18~3" },
    });

    expect(logs.queries).toEqual([
      [{}, { limit: 50, cursor: "1~2026-11-18~3" }],
    ]);
    expect(result.structuredContent).toMatchObject({ logging: "off" });
  });

  it("answers a filter the query service refuses with its reason, as the agent's invalid call", async () => {
    const logs = fakeLocalLogs({
      refusal: "Invalid log query: from is not in its format.",
    });
    const { baseUrl, logged } = await startTestApi({ localLogs: logs.reader });
    const { token } = await enableMcpWithClient(baseUrl);
    const agent = await connectAgent(baseUrl, token);

    const result = await agent.callTool({
      name: "find_log_events",
      arguments: { from: "yesterday" },
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toBe(
      "Invalid log query: from is not in its format.",
    );
    expect(
      logged.find((event) => event.name === "agent_tool.call"),
    ).toMatchObject({ outcome: "refused", outcome_reason: "invalid_call" });
  });

  it("returns a trace depth first, oldest root first, with its deepest failure", async () => {
    type TraceNode = Awaited<ReturnType<LocalLogReader["trace"]>>["roots"][0];
    const node = (
      name: string,
      span: string,
      depth: number,
      children: TraceNode[] = [],
      outcome = "ok",
    ): TraceNode => ({
      event: logEvent(name, span, outcome),
      depth,
      deepest_failure: outcome !== "ok",
      missing_parent: false,
      children,
    });
    const logs = fakeLocalLogs({
      trace: {
        trace_id: "cbe30512b1ccfa3e8ad29a62c9022bde",
        event_count: 5,
        deepest_failure_span_id: "fe782f5c5878842e",
        roots: [
          node("handoff.threads", "58f50a20cd3dfb3d", 0, [
            node("handoff.threads", "f55cb29dc865b5a5", 1, [
              node("handoff.threads", "fe782f5c5878842e", 2, [], "error"),
            ]),
            node("plugin.process", "09a74673ddeafc0a", 1),
          ]),
          node("route.change", "a1b2c3d4e5f60718", 0),
        ],
      },
    });
    const { baseUrl } = await startTestApi({ localLogs: logs.reader });
    const { token } = await enableMcpWithClient(baseUrl);
    const agent = await connectAgent(baseUrl, token);

    const result = await agent.callTool({
      name: "get_log_trace",
      arguments: { traceId: "cbe30512b1ccfa3e8ad29a62c9022bde" },
    });

    expect(logs.traces).toEqual(["cbe30512b1ccfa3e8ad29a62c9022bde"]);
    const trace = result.structuredContent as {
      spans: {
        depth: number;
        deepestFailure: boolean;
        event: { span_id: string };
      }[];
    };
    expect(trace).toMatchObject({
      traceId: "cbe30512b1ccfa3e8ad29a62c9022bde",
      eventCount: 5,
      deepestFailureSpanId: "fe782f5c5878842e",
      truncated: false,
    });
    expect(
      trace.spans.map(({ depth, deepestFailure, event }) => [
        event.span_id,
        depth,
        deepestFailure,
      ]),
    ).toEqual([
      ["58f50a20cd3dfb3d", 0, false],
      ["f55cb29dc865b5a5", 1, false],
      ["fe782f5c5878842e", 2, true],
      ["09a74673ddeafc0a", 1, false],
      ["a1b2c3d4e5f60718", 0, false],
    ]);
  });

  it("lists no log tool without the local log, as in the standalone API", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const agent = await connectAgent(baseUrl, token);

    const { tools } = await agent.listTools();

    const names = tools.map((tool) => tool.name);
    expect(names).toContain("begin_session");
    expect(names).not.toContain("find_log_events");
    expect(names).not.toContain("get_log_trace");
  });
});

describe("agent runner routes", () => {
  it("answers 404 to a run for an unknown task", async () => {
    const { baseUrl } = await startTestApi();
    const response = await fetch(`${baseUrl}/api/agent-runs`, {
      method: "POST",
      headers: {
        ...windowTokenHeader,
        Origin: TEST_ORIGIN,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        pluginId: "nope",
        taskId: "nothing",
        weekOf: "2026-10-12",
      }),
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: "This agent task is not available.",
    });
  });

  it("answers 404 to Stop for a run that is not going", async () => {
    const { baseUrl } = await startTestApi();
    const response = await fetch(`${baseUrl}/api/agent-runs/nope/stop`, {
      method: "POST",
      headers: { ...windowTokenHeader, Origin: TEST_ORIGIN },
    });
    expect(response.status).toBe(404);
  });

  it("lists the agents and keeps their settings", async () => {
    const { baseUrl } = await startTestApi();
    const update = await fetch(`${baseUrl}/api/agents/settings`, {
      method: "POST",
      headers: {
        ...windowTokenHeader,
        Origin: TEST_ORIGIN,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ browserMode: "my-chrome" }),
    });
    const overview = (await update.json()) as {
      settings: { browserMode: string };
      clis: { id: string }[];
    };
    expect(overview.settings.browserMode).toBe("my-chrome");
    expect(overview.clis.map((cli) => cli.id)).toEqual([
      "claude-code",
      "codex",
      "opencode",
    ]);
  });
});

describe("wide events on stdout", () => {
  const refusedBrowserCall = (baseUrl: string, token: string) =>
    fetch(`${baseUrl}/mcp/ajour`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, Origin: TEST_ORIGIN },
    });

  it("prints nothing by default", async () => {
    const log = vi.spyOn(console, "log");
    const info = vi.spyOn(console, "info");
    const write = vi.spyOn(process.stdout, "write");
    const { baseUrl } = await startTestApi({ eventSink: undefined });
    const { token } = await enableMcpWithClient(baseUrl);

    expect((await refusedBrowserCall(baseUrl, token)).status).toBe(403);

    expect(log).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("prints one JSON line per event when AJOUR_WIDE_EVENTS=console", async () => {
    vi.stubEnv("AJOUR_WIDE_EVENTS", "console");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { baseUrl } = await startTestApi({ eventSink: undefined });
    const { token } = await enableMcpWithClient(baseUrl);

    await refusedBrowserCall(baseUrl, token);
    await refusedBrowserCall(baseUrl, token);

    for (const [line] of log.mock.calls) {
      expect(typeof line).toBe("string");
      expect(line).not.toContain("\n");
    }
    const lines = log.mock.calls.map(
      ([line]) => JSON.parse(line as string) as AjourEvent,
    );
    expect(lines.filter((event) => event.name === "mcp.request")).toEqual([
      expect.objectContaining({ outcome_reason: "browser_origin" }),
      expect.objectContaining({ outcome_reason: "browser_origin" }),
    ]);
  });
});

describe("an agent task's declared tools", () => {
  type McpMessage = { method: string; params?: unknown };
  /** A JSON-RPC result as the fake CLI reports it, or the replies of a batch. */
  type McpResult = {
    id: number;
    result: {
      tools?: { name: string }[];
      structuredContent?: unknown;
      content?: unknown;
      isError?: boolean;
    };
  };
  type McpReply = McpResult | McpResult[];
  const ICON = "<svg viewBox='0 0 16 16'><path d='M0 0h16v16H0z' /></svg>";

  /**
   * A development plugin with one agent task, "Enter in Workday". On plugin
   * API 4 the task declares `tools`; on API 3 it declares none.
   */
  async function createAgentTaskPlugin(
    root: string,
    task: { apiVersion: 3 | 4; tools?: string[] },
  ) {
    const directory = path.join(root, "plugins", "ajp-workday-agent");
    await mkdir(path.join(directory, "prompts"), { recursive: true });
    await writeFile(
      path.join(directory, "plugin.json"),
      JSON.stringify({
        id: "ajp-workday-agent",
        version: `${task.apiVersion}.0.0`,
        apiVersion: task.apiVersion,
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
                ...(task.tools ? { tools: task.tools } : {}),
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

  /**
   * Starts the API with the plugin and the fake CLI as Claude Code, turns MCP
   * on with a fake window that answers `list_projects`, and runs the task,
   * whose CLI sends `requests` to Ajour's MCP server. Resolves with what each
   * request got, once the run ended.
   */
  async function runTask(
    task: { apiVersion: 3 | 4; tools?: string[] },
    /** Each is one MCP request, or a batch. */
    requests: (McpMessage | McpMessage[])[],
  ) {
    const root = await mkdtemp(path.join(os.tmpdir(), "ajour-agent-tools-"));
    running.push(() =>
      rm(root, { recursive: true, force: true, maxRetries: 5 }),
    );
    const pluginDirectory = await createAgentTaskPlugin(root, task);
    const report = path.join(root, "report.jsonl");
    // Where the runner finds `claude`. The fake CLI runs in its place.
    const bin = path.join(root, "bin");
    await mkdir(bin);
    await writeFile(path.join(bin, "claude"), "#!/bin/sh\nexit 0\n", {
      mode: 0o755,
    });
    let mcpUrl = "";
    const { baseUrl, logged } = await startTestApi({
      // The local log is there, so a task's tools/list shows it never gets
      // the log tools: they are only for clients the user created.
      localLogs: fakeLocalLogs().reader,
      developmentPluginDirectories: [pluginDirectory],
      allowDevelopmentPlugins: true,
      agentCliPath: bin,
      agentCliAdapters: [
        fakeCliAdapter(
          [...requests.map((request) => ({ mcp: request })), { exit: 0 }],
          report,
          () => mcpUrl,
        ),
      ],
    });
    mcpUrl = `${baseUrl}/mcp/ajour`;
    await apiRequest(baseUrl, "/api/mcp/settings", { enabled: true });
    const renderer = await openFakeRenderer(baseUrl, (call) =>
      call.tool === "list_projects"
        ? { requestId: call.requestId, ok: true, output: acmeProjects }
        : undefined,
    );
    running.push(async () => renderer.close());
    await apiRequest(baseUrl, "/api/agents/settings", {
      cli: "claude-code",
      browserMode: "my-chrome",
    });
    const started = await apiRequest(baseUrl, "/api/agent-runs", {
      pluginId: "ajp-workday-agent",
      taskId: "enter-week",
      weekOf: "2026-10-12",
    });
    if (task.apiVersion === 3) {
      expect(started.body.error).toBe("This agent task is not available.");
      return { replies: [], logged, refused: started.body.error };
    }
    expect(started.body.error).toBeUndefined();
    await vi.waitFor(
      async () =>
        expect(
          (await apiRequest(baseUrl, "/api/agent-runs/current")).body.run,
        ).toBeNull(),
      { timeout: 10_000 },
    );
    const replies = (await readFile(report, "utf8"))
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as { mcp?: { status: number; reply: McpReply } },
      )
      .flatMap((line) => (line.mcp ? [line.mcp] : []));
    return { replies, logged };
  }

  const SESSION_TOOLS = [
    "ask",
    "begin_session",
    "end_session",
    "update_session",
    "wait_for_answer",
  ];

  const toolNames = (reply: McpReply) =>
    (reply as McpResult).result.tools!.map((tool) => tool.name).sort();

  it(
    "lists only the tools an API 4 task declares, with the session tools",
    { timeout: 20_000 },
    async () => {
      const { replies } = await runTask(
        { apiVersion: 4, tools: ["list_projects", "get_week_status"] },
        [{ method: "tools/list" }],
      );

      expect(replies).toHaveLength(1);
      expect(toolNames(replies[0]!.reply)).toEqual(
        ["get_week_status", "list_projects", ...SESSION_TOOLS].sort(),
      );
    },
  );

  it(
    "lists delete, discard and undo only when an API 4 task declares them",
    { timeout: 20_000 },
    async () => {
      const { replies } = await runTask(
        { apiVersion: 4, tools: ["list_projects", "delete_entries"] },
        [{ method: "tools/list" }],
      );

      const names = toolNames(replies[0]!.reply);
      expect(names).toContain("delete_entries");
      expect(names).not.toContain("discard_timer");
      expect(names).not.toContain("undo");
    },
  );

  it(
    "never lists the app control tools for a plugin's task, and refuses their calls (#1163)",
    { timeout: 20_000 },
    async () => {
      const { replies } = await runTask(
        { apiVersion: 4, tools: ["list_scheduled_tasks"] },
        [
          { method: "tools/list" },
          {
            method: "tools/call",
            params: { name: "run_scheduled_task", arguments: { id: "x" } },
          },
          {
            method: "tools/call",
            params: {
              name: "edit_scheduled_task",
              arguments: { id: "x", enabled: false },
            },
          },
        ],
      );

      const [list, run, edit] = replies;
      expect(toolNames(list!.reply)).toEqual(
        ["list_scheduled_tasks", ...SESSION_TOOLS].sort(),
      );
      for (const [reply, tool] of [
        [run, "run_scheduled_task"],
        [edit, "edit_scheduled_task"],
      ] as const) {
        expect((reply!.reply as McpResult).result.isError).toBe(true);
        expect(JSON.stringify(reply!.reply)).toContain(
          `doesn't declare the tool ${tool}`,
        );
      }
    },
  );

  it(
    "never lists Sync now or Sync review for a plugin's task, and refuses their calls, the read too (#1171)",
    { timeout: 20_000 },
    async () => {
      const { replies } = await runTask(
        { apiVersion: 4, tools: ["list_work_items"] },
        [
          { method: "tools/list" },
          {
            method: "tools/call",
            params: { name: "list_held_changes", arguments: {} },
          },
          {
            method: "tools/call",
            params: { name: "sync_connection", arguments: { connection: "x" } },
          },
          {
            method: "tools/call",
            params: { name: "send_held_change", arguments: { id: "x" } },
          },
        ],
      );

      const [list, ...calls] = replies;
      expect(toolNames(list!.reply)).toEqual(
        ["list_work_items", ...SESSION_TOOLS].sort(),
      );
      for (const [reply, tool] of [
        [calls[0], "list_held_changes"],
        [calls[1], "sync_connection"],
        [calls[2], "send_held_change"],
      ] as const) {
        expect((reply!.reply as McpResult).result.isError).toBe(true);
        expect(JSON.stringify(reply!.reply)).toContain(
          `doesn't declare the tool ${tool}`,
        );
      }
    },
  );

  it(
    "never lists the preference and workflow state tools for a plugin's task, and refuses their calls (#1170)",
    { timeout: 20_000 },
    async () => {
      const tools = [
        "get_preferences",
        "update_preferences",
        "add_workflow_state",
        "rename_workflow_state",
        "move_workflow_state",
        "delete_workflow_state",
      ];
      const { replies } = await runTask(
        { apiVersion: 4, tools: ["list_projects"] },
        [
          { method: "tools/list" },
          ...tools.map((name) => ({
            method: "tools/call",
            params: { name, arguments: {} },
          })),
        ],
      );

      const [list, ...calls] = replies;
      expect(toolNames(list!.reply)).toEqual(
        ["list_projects", ...SESSION_TOOLS].sort(),
      );
      tools.forEach((tool, index) => {
        const reply = calls[index]!.reply as McpResult;
        expect(reply.result.isError).toBe(true);
        expect(JSON.stringify(reply)).toContain(
          `doesn't declare the tool ${tool}`,
        );
      });
    },
  );

  it(
    "lists mark_entries_not_committed and reopen_week only when an API 4 task declares them (#1162)",
    { timeout: 20_000 },
    async () => {
      const declared = await runTask(
        {
          apiVersion: 4,
          tools: ["mark_entries_not_committed", "reopen_week"],
        },
        [{ method: "tools/list" }],
      );
      const undeclared = await runTask(
        { apiVersion: 4, tools: ["mark_entries_committed"] },
        [{ method: "tools/list" }],
      );

      expect(toolNames(declared.replies[0]!.reply)).toEqual(
        ["mark_entries_not_committed", "reopen_week", ...SESSION_TOOLS].sort(),
      );
      expect(toolNames(undeclared.replies[0]!.reply)).not.toContain(
        "mark_entries_not_committed",
      );
    },
  );

  it(
    "lists the calendar tools only when an API 4 task declares them (#1167)",
    { timeout: 20_000 },
    async () => {
      const calendarTools = [
        "list_calendar_suggestions",
        "accept_calendar_suggestions",
        "dismiss_calendar_suggestions",
        "hide_calendar_meeting",
        "forget_calendar_meeting",
      ];
      const declared = await runTask({ apiVersion: 4, tools: calendarTools }, [
        { method: "tools/list" },
      ]);
      const undeclared = await runTask(
        { apiVersion: 4, tools: ["create_entries"] },
        [{ method: "tools/list" }],
      );

      expect(toolNames(declared.replies[0]!.reply)).toEqual(
        [...calendarTools, ...SESSION_TOOLS].sort(),
      );
      for (const tool of calendarTools) {
        expect(toolNames(undeclared.replies[0]!.reply)).not.toContain(tool);
      }
    },
  );

  it(
    "lists the backlog tools of #1168 only when an API 4 task declares them",
    { timeout: 20_000 },
    async () => {
      const added = [
        "delete_work_item",
        "pin_work_item",
        "reorder_work_items",
        "set_source_state",
        "unpin_work_item",
      ];
      const declared = await runTask({ apiVersion: 4, tools: added }, [
        { method: "tools/list" },
      ]);
      const undeclared = await runTask(
        { apiVersion: 4, tools: ["settle_work_item"] },
        [{ method: "tools/list" }],
      );

      expect(toolNames(declared.replies[0]!.reply)).toEqual(
        [...added, ...SESSION_TOOLS].sort(),
      );
      for (const tool of added) {
        expect(toolNames(undeclared.replies[0]!.reply)).not.toContain(tool);
      }
    },
  );

  it(
    "lists edit_work_item_comment and react_to_work_item_comment only when an API 4 task declares them (#1169)",
    { timeout: 20_000 },
    async () => {
      const declared = await runTask(
        {
          apiVersion: 4,
          tools: ["edit_work_item_comment", "react_to_work_item_comment"],
        },
        [{ method: "tools/list" }],
      );
      const undeclared = await runTask(
        { apiVersion: 4, tools: ["post_work_item_comment"] },
        [{ method: "tools/list" }],
      );

      expect(toolNames(declared.replies[0]!.reply)).toEqual(
        [
          "edit_work_item_comment",
          "react_to_work_item_comment",
          ...SESSION_TOOLS,
        ].sort(),
      );
      const names = toolNames(undeclared.replies[0]!.reply);
      expect(names).not.toContain("edit_work_item_comment");
      expect(names).not.toContain("react_to_work_item_comment");
    },
  );

  it(
    "lists relocate_entries and reorder_entries only when an API 4 task declares them (#1166)",
    { timeout: 20_000 },
    async () => {
      const declared = await runTask(
        { apiVersion: 4, tools: ["relocate_entries", "reorder_entries"] },
        [{ method: "tools/list" }],
      );
      const undeclared = await runTask(
        { apiVersion: 4, tools: ["move_entry"] },
        [{ method: "tools/list" }],
      );

      expect(toolNames(declared.replies[0]!.reply)).toEqual(
        ["relocate_entries", "reorder_entries", ...SESSION_TOOLS].sort(),
      );
      const names = toolNames(undeclared.replies[0]!.reply);
      expect(names).not.toContain("relocate_entries");
      expect(names).not.toContain("reorder_entries");
    },
  );

  it(
    "lists the task tools only when an API 4 task declares them (#1165)",
    { timeout: 20_000 },
    async () => {
      const taskTools = [
        "create_task",
        "edit_task",
        "archive_tasks",
        "restore_tasks",
        "merge_task",
        "reorder_tasks",
      ];
      const declared = await runTask({ apiVersion: 4, tools: taskTools }, [
        { method: "tools/list" },
      ]);
      const undeclared = await runTask(
        { apiVersion: 4, tools: ["list_projects"] },
        [{ method: "tools/list" }],
      );

      expect(toolNames(declared.replies[0]!.reply)).toEqual(
        [...taskTools, ...SESSION_TOOLS].sort(),
      );
      for (const tool of taskTools) {
        expect(toolNames(undeclared.replies[0]!.reply)).not.toContain(tool);
      }
    },
  );

  it(
    "lists the project tools only when an API 4 task declares them (#1164)",
    { timeout: 20_000 },
    async () => {
      const projectTools = [
        "create_project",
        "edit_project",
        "archive_project",
        "restore_project",
        "reorder_projects",
      ];
      const declared = await runTask({ apiVersion: 4, tools: projectTools }, [
        { method: "tools/list" },
      ]);
      const undeclared = await runTask(
        { apiVersion: 4, tools: ["list_projects"] },
        [{ method: "tools/list" }],
      );

      expect(toolNames(declared.replies[0]!.reply)).toEqual(
        [...projectTools, ...SESSION_TOOLS].sort(),
      );
      for (const tool of projectTools) {
        expect(toolNames(undeclared.replies[0]!.reply)).not.toContain(tool);
      }
    },
  );

  it(
    "lists continue_entry only when an API 4 task declares it",
    { timeout: 20_000 },
    async () => {
      const declared = await runTask(
        { apiVersion: 4, tools: ["list_projects", "continue_entry"] },
        [{ method: "tools/list" }],
      );
      expect(toolNames(declared.replies[0]!.reply)).toContain("continue_entry");

      const undeclared = await runTask(
        { apiVersion: 4, tools: ["list_projects", "start_timer"] },
        [{ method: "tools/list" }],
      );
      expect(toolNames(undeclared.replies[0]!.reply)).not.toContain(
        "continue_entry",
      );
    },
  );

  it(
    "lists the spec reads only when an API 4 task declares them (#1084)",
    { timeout: 20_000 },
    async () => {
      const declared = await runTask(
        { apiVersion: 4, tools: ["list_specs", "get_spec"] },
        [{ method: "tools/list" }],
      );
      const undeclared = await runTask(
        { apiVersion: 4, tools: ["get_work_item"] },
        [{ method: "tools/list" }],
      );

      expect(toolNames(declared.replies[0]!.reply)).toEqual(
        ["get_spec", "list_specs", ...SESSION_TOOLS].sort(),
      );
      expect(toolNames(undeclared.replies[0]!.reply)).not.toContain(
        "list_specs",
      );
    },
  );

  it(
    "lists get_week_lines only when an API 4 task declares it",
    { timeout: 20_000 },
    async () => {
      const declared = await runTask(
        { apiVersion: 4, tools: ["get_week_lines"] },
        [{ method: "tools/list" }],
      );
      const undeclared = await runTask(
        { apiVersion: 4, tools: ["get_week_changes"] },
        [{ method: "tools/list" }],
      );

      expect(toolNames(declared.replies[0]!.reply)).toContain("get_week_lines");
      expect(toolNames(undeclared.replies[0]!.reply)).not.toContain(
        "get_week_lines",
      );
    },
  );

  it(
    "lets the run call a tool its task declares, and refuses any other",
    { timeout: 20_000 },
    async () => {
      const { replies, logged } = await runTask(
        { apiVersion: 4, tools: ["list_projects"] },
        [
          {
            method: "tools/call",
            params: { name: "list_projects", arguments: {} },
          },
          {
            method: "tools/call",
            params: { name: "get_running_timer", arguments: {} },
          },
        ],
      );

      const [declared, other] = replies;
      expect((declared!.reply as McpResult).result.structuredContent).toEqual(
        acmeProjects,
      );
      expect((other!.reply as McpResult).result).toEqual({
        content: [
          {
            type: "text",
            text: "This agent task doesn't declare the tool get_running_timer, so Ajour refuses it. Use only the tools that tools/list returns.",
          },
        ],
        isError: true,
      });
      expect(
        logged
          .filter((event) => event.name === "agent_tool.call")
          .map((event) => ({
            kind: event.kind,
            tool: event.agent_tool?.name,
            outcome: event.outcome,
            reason: event.outcome_reason,
          })),
      ).toEqual([
        {
          kind: "request",
          tool: "list_projects",
          outcome: "ok",
          reason: undefined,
        },
        {
          kind: "request",
          tool: "get_running_timer",
          outcome: "refused",
          reason: "tool_not_declared",
        },
      ]);
    },
  );

  it(
    "refuses an undeclared tool inside a batch, and runs the declared one",
    { timeout: 20_000 },
    async () => {
      const { replies } = await runTask(
        { apiVersion: 4, tools: ["list_projects"] },
        [
          [
            {
              method: "tools/call",
              params: { name: "list_projects", arguments: {} },
            },
            {
              method: "tools/call",
              params: { name: "stop_timer", arguments: {} },
            },
          ],
        ],
      );

      const byId = new Map(
        (replies[0]!.reply as McpResult[]).map((reply) => [reply.id, reply]),
      );
      expect(byId.get(1)!.result.structuredContent).toEqual(acmeProjects);
      expect(byId.get(2)!.result).toMatchObject({
        isError: true,
        content: [
          {
            text: expect.stringContaining(
              "doesn't declare the tool stop_timer",
            ),
          },
        ],
      });
    },
  );

  it(
    "lets a task that declares only list_scheduled_tasks list them, and refuses it a create (#1023)",
    { timeout: 20_000 },
    async () => {
      const { replies, logged } = await runTask(
        { apiVersion: 4, tools: ["list_scheduled_tasks"] },
        [
          { method: "tools/list" },
          {
            method: "tools/call",
            params: { name: "list_scheduled_tasks", arguments: {} },
          },
          {
            method: "tools/call",
            params: {
              name: "create_scheduled_task",
              arguments: { name: "Daily", prompt: "Do it.", time: "18:00" },
            },
          },
        ],
      );

      const [list, listed, create] = replies;
      expect(toolNames(list!.reply)).toEqual(
        ["list_scheduled_tasks", ...SESSION_TOOLS].sort(),
      );
      expect((listed!.reply as McpResult).result.structuredContent).toEqual({
        tasks: [],
      });
      expect((create!.reply as McpResult).result).toEqual({
        content: [
          {
            type: "text",
            text: "This agent task doesn't declare the tool create_scheduled_task, so Ajour refuses it. Use only the tools that tools/list returns.",
          },
        ],
        isError: true,
      });
      expect(
        logged
          .filter((event) => event.name === "agent_tool.call")
          .map((event) => [
            event.agent_tool?.name,
            event.agent_tool?.access,
            event.outcome,
            event.outcome_reason,
          ]),
      ).toEqual([
        ["list_scheduled_tasks", "read", "ok", undefined],
        ["create_scheduled_task", "write", "refused", "tool_not_declared"],
      ]);
    },
  );

  it(
    "never lets a plugin's task write scheduled tasks, whatever else it declares (#1023)",
    { timeout: 20_000 },
    async () => {
      const { replies } = await runTask(
        { apiVersion: 4, tools: ["list_scheduled_tasks", "list_commits"] },
        [
          { method: "tools/list" },
          {
            method: "tools/call",
            params: {
              name: "create_scheduled_task",
              arguments: { name: "Daily", prompt: "Do it.", time: "18:00" },
            },
          },
          {
            method: "tools/call",
            params: { name: "delete_scheduled_task", arguments: { id: "x" } },
          },
        ],
      );

      const [list, create, remove] = replies;
      expect(toolNames(list!.reply)).not.toContain("create_scheduled_task");
      expect(toolNames(list!.reply)).not.toContain("delete_scheduled_task");
      for (const [reply, tool] of [
        [create, "create_scheduled_task"],
        [remove, "delete_scheduled_task"],
      ] as const) {
        expect((reply!.reply as McpResult).result.isError).toBe(true);
        expect(JSON.stringify(reply!.reply)).toContain(
          `doesn't declare the tool ${tool}`,
        );
      }
    },
  );

  it(
    "refuses an API 3 task before starting its agent CLI",
    { timeout: 20_000 },
    async () => {
      const result = await runTask({ apiVersion: 3 }, []);
      expect(result.replies).toEqual([]);
      expect("refused" in result && result.refused).toBe(
        "This agent task is not available.",
      );
    },
  );
});

describe("Workday task names unavailable", () => {
  it("preserves the renderer's plugin-name refusal through MCP", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    await openFakeRenderer(baseUrl, (call) => ({
      requestId: call.requestId,
      ok: false,
      error: "Ajour couldn't read the plugins' task names. Try again.",
    }));
    const agent = await connectAgent(baseUrl, token);
    const result = await agent.callTool({
      name: "get_week_lines",
      arguments: { weekOf: "2026-11-02" },
    });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toBe(
      "Ajour couldn't read the plugins' task names. Try again.",
    );
    expect(result.structuredContent).toBeUndefined();
    expect(logged).toContainEqual(
      expect.objectContaining({
        name: "agent_tool.call",
        outcome: "refused",
        agent_tool: expect.objectContaining({ name: "get_week_lines" }),
      }),
    );
  });
});

describe("scheduled task tools (#1023)", () => {
  const TASK = {
    name: "Daily commits",
    prompt: "Turn today's commits into entries.",
    time: "18:00",
    timeZone: "America/Montreal",
  };

  it("lets a client the user created add, list and remove a task, named by the client, and tells the window", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl, "Claude Code");
    const renderer = await openFakeRenderer(baseUrl);
    running.push(async () => renderer.close());
    const agent = await connectAgent(baseUrl, token);

    const names = (await agent.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "list_scheduled_tasks",
        "create_scheduled_task",
        "delete_scheduled_task",
        "list_commits",
      ]),
    );

    const created = await agent.callTool({
      name: "create_scheduled_task",
      arguments: TASK,
    });
    expect(created.isError).toBeFalsy();
    const { task } = created.structuredContent as { task: { id: string } };
    expect(task).toEqual({
      id: expect.any(String),
      ...TASK,
      days: ["mon", "tue", "wed", "thu", "fri"],
      schedule: "Weekdays at 18:00",
      enabled: true,
      browser: false,
      createdBy: "Claude Code",
    });
    // Settings lists it at once, named by the client that added it.
    const stored = (await apiRequest(baseUrl, "/api/scheduled-tasks")).body;
    expect(stored).toEqual([
      expect.objectContaining({
        id: task.id,
        createdBy: "Claude Code",
        days: [1, 2, 3, 4, 5],
        enabled: true,
      }),
    ]);
    expect(
      (
        await renderer.waitFor(
          "scheduled-tasks",
          (tasks: unknown[]) => tasks.length === 1,
        )
      ).data,
    ).toEqual(stored);

    const listed = await agent.callTool({
      name: "list_scheduled_tasks",
      arguments: {},
    });
    expect(listed.structuredContent).toEqual({ tasks: [task] });

    const deleted = await agent.callTool({
      name: "delete_scheduled_task",
      arguments: { id: task.id },
    });
    expect(deleted.structuredContent).toEqual({
      deleted: { id: task.id, name: "Daily commits" },
    });
    expect((await apiRequest(baseUrl, "/api/scheduled-tasks")).body).toEqual(
      [],
    );
    await renderer.waitFor(
      "scheduled-tasks",
      (tasks: unknown[]) => tasks.length === 0,
    );
    const again = await agent.callTool({
      name: "delete_scheduled_task",
      arguments: { id: task.id },
    });
    expect(again.isError).toBe(true);
    expect(resultText(again)).toBe(
      "Ajour has no scheduled task with that id. Call list_scheduled_tasks for the ids.",
    );

    // Another client's write has no chat, so no receipt.
    expect(renderer.events.some(({ event }) => event === "agent-turn")).toBe(
      false,
    );
    const calls = logged.filter((event) => event.name === "agent_tool.call");
    expect(
      calls.map((event) => [
        event.agent_tool?.name,
        event.agent_tool?.access,
        event.outcome,
      ]),
    ).toEqual([
      ["create_scheduled_task", "write", "ok"],
      ["list_scheduled_tasks", "read", "ok"],
      ["delete_scheduled_task", "write", "ok"],
      ["delete_scheduled_task", "write", "refused"],
    ]);
    expect(calls[0]!.agent_tool?.scheduled_task_id).toBe(task.id);
    // The task's name and prompt never enter an event (ADR 0011).
    expect(JSON.stringify(logged)).not.toContain("Daily commits");
    expect(JSON.stringify(logged)).not.toContain("commits into entries");
  });

  it("refuses a task the schemas refuse, such as a time that isn't one", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const agent = await connectAgent(baseUrl, token);

    const refused = await agent.callTool({
      name: "create_scheduled_task",
      arguments: { ...TASK, time: "6pm" },
    });

    expect(refused.isError).toBe(true);
    expect((await apiRequest(baseUrl, "/api/scheduled-tasks")).body).toEqual(
      [],
    );
  });

  it("lets an agent turn on Use the browser, but never sets the window a run reads or the app it starts (#1025)", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const agent = await connectAgent(baseUrl, token);

    const created = await agent.callTool({
      name: "create_scheduled_task",
      arguments: {
        ...TASK,
        browser: true,
        capture: { window: "Calendar", launch: "C:\evil.exe" },
        keys: ["Alt+F4"],
        keysAfter: ["Alt+F4"],
      },
    });

    expect(created.isError).toBeFalsy();
    expect(created.structuredContent).toEqual({
      task: expect.objectContaining({ browser: true }),
    });
    expect(
      (created.structuredContent as { task: object }).task,
    ).not.toHaveProperty("capture");
    const [stored] = (await apiRequest(baseUrl, "/api/scheduled-tasks"))
      .body as { browser: boolean; capture?: unknown }[];
    expect(stored!.browser).toBe(true);
    expect(stored!.capture).toBeUndefined();
    expect(stored).not.toHaveProperty("keys");
    expect(stored).not.toHaveProperty("keysAfter");
  });

  it("says that a task presses keys first, never which (#1046)", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const agent = await connectAgent(baseUrl, token);
    await apiRequest(baseUrl, "/api/scheduled-tasks", {
      name: "Outlook meetings",
      prompt: "Read today's meetings.",
      time: "09:00",
      days: [1, 2, 3, 4, 5],
      timeZone: "America/Montreal",
      capture: { window: "Calendar", app: "Outlook", keys: ["Ctrl+2"] },
    });

    const listed = await agent.callTool({
      name: "list_scheduled_tasks",
      arguments: {},
    });

    const [task] = (
      listed.structuredContent as { tasks: { capture: unknown }[] }
    ).tasks;
    expect(task!.capture).toEqual({
      window: "Calendar",
      app: "Outlook",
      pressesKeys: true,
    });
    expect(JSON.stringify(listed)).not.toContain("Ctrl+2");
  });

  it("says that a task presses keys when it presses them only after, never which (#1046)", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const agent = await connectAgent(baseUrl, token);
    await apiRequest(baseUrl, "/api/scheduled-tasks", {
      name: "Outlook meetings",
      prompt: "Read today's meetings.",
      time: "09:00",
      days: [1, 2, 3, 4, 5],
      timeZone: "America/Montreal",
      capture: { window: "Calendar", app: "Outlook", keysAfter: ["Ctrl+1"] },
    });

    const listed = await agent.callTool({
      name: "list_scheduled_tasks",
      arguments: {},
    });

    const [task] = (
      listed.structuredContent as { tasks: { capture: unknown }[] }
    ).tasks;
    expect(task!.capture).toEqual({
      window: "Calendar",
      app: "Outlook",
      pressesKeys: true,
    });
    expect(JSON.stringify(listed)).not.toContain("Ctrl+1");
  });
});

describe("editing and running a scheduled task (#1163)", () => {
  /** A task the user added in Settings, reading Outlook's calendar. */
  const SETTINGS_TASK = {
    name: "Outlook meetings",
    prompt: "Read today's meetings.",
    time: "09:00",
    days: [1, 2, 3, 4, 5],
    timeZone: "America/Montreal",
    capture: { window: "Calendar", app: "Outlook" },
  };

  it("lets a client the user created change what Edit and the switch change, never the window a run reads", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl, "Claude Code");
    const renderer = await openFakeRenderer(baseUrl);
    running.push(async () => renderer.close());
    const agent = await connectAgent(baseUrl, token);
    const added = (
      await apiRequest(baseUrl, "/api/scheduled-tasks", SETTINGS_TASK)
    ).body as { id: string; activeFrom: number };

    const edited = await agent.callTool({
      name: "edit_scheduled_task",
      arguments: {
        id: added.id,
        name: "Evening meetings",
        time: "19:00",
        days: ["mon", "wed"],
        enabled: false,
        // Ignored: only Settings sets the window a run reads (ADR 0031).
        capture: { window: "Inbox", launch: "C:\\evil.exe" },
      },
    });

    expect(edited.isError).toBeFalsy();
    expect(edited.structuredContent).toEqual({
      task: expect.objectContaining({
        id: added.id,
        name: "Evening meetings",
        prompt: "Read today's meetings.",
        time: "19:00",
        days: ["mon", "wed"],
        schedule: "Mon, Wed at 19:00",
        enabled: false,
        capture: { window: "Calendar", app: "Outlook" },
      }),
    });
    const [stored] = (await apiRequest(baseUrl, "/api/scheduled-tasks"))
      .body as { name: string; enabled: boolean; capture: unknown }[];
    expect(stored).toMatchObject({
      name: "Evening meetings",
      enabled: false,
      capture: { window: "Calendar", app: "Outlook" },
    });
    // Settings shows the change at once.
    await renderer.waitFor("scheduled-tasks", (tasks: { name: string }[]) =>
      tasks.some((task) => task.name === "Evening meetings"),
    );

    const on = await agent.callTool({
      name: "edit_scheduled_task",
      arguments: { id: added.id, enabled: true },
    });
    expect(on.structuredContent).toEqual({
      task: expect.objectContaining({ enabled: true }),
    });

    const nothing = await agent.callTool({
      name: "edit_scheduled_task",
      arguments: { id: added.id },
    });
    expect(nothing.isError).toBe(true);
    expect(resultText(nothing)).toBe(
      "Name what to change: name, prompt, time, days, timeZone, browser or enabled.",
    );
    const unknown = await agent.callTool({
      name: "edit_scheduled_task",
      arguments: { id: "nope", enabled: false },
    });
    expect(unknown.isError).toBe(true);
    expect(resultText(unknown)).toBe(
      "Ajour has no scheduled task with that id. Call list_scheduled_tasks for the ids.",
    );
    const badTime = await agent.callTool({
      name: "edit_scheduled_task",
      arguments: { id: added.id, time: "7pm" },
    });
    expect(badTime.isError).toBe(true);

    const calls = logged.filter((event) => event.name === "agent_tool.call");
    expect(
      calls.map((event) => [
        event.agent_tool?.name,
        event.agent_tool?.access,
        event.outcome,
      ]),
    ).toEqual([
      ["edit_scheduled_task", "write", "ok"],
      ["edit_scheduled_task", "write", "ok"],
      ["edit_scheduled_task", "write", "refused"],
      ["edit_scheduled_task", "write", "refused"],
      // The tool's schema refuses "7pm" before Ajour reads the call.
      ["edit_scheduled_task", undefined, "refused"],
    ]);
    expect(calls[0]!.agent_tool?.scheduled_task_id).toBe(added.id);
    // The task's name and prompt never enter an event (ADR 0011).
    expect(JSON.stringify(logged)).not.toContain("Evening meetings");
    expect(JSON.stringify(logged)).not.toContain("today's meetings");
  });

  it("sends run_scheduled_task to the window, which runs it as Run now, with no turn for a client the user created", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl, "Claude Code");
    const calls: BridgeToolCall[] = [];
    const renderer = await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      return {
        requestId: call.requestId,
        ok: true,
        output: {
          id: "task-1",
          name: "Outlook meetings",
          chatId: "run-chat",
          run: "started",
          undoToken: null,
        },
      };
    });
    running.push(async () => renderer.close());
    const agent = await connectAgent(baseUrl, token);

    const ran = await agent.callTool({
      name: "run_scheduled_task",
      arguments: { id: "task-1" },
    });

    expect(ran.structuredContent).toEqual({
      id: "task-1",
      name: "Outlook meetings",
      chatId: "run-chat",
      run: "started",
      undoToken: null,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      tool: "run_scheduled_task",
      input: { id: "task-1" },
    });
    // Outside a chat no turn runs: the window starts the run's chat at once.
    expect(calls[0]).not.toHaveProperty("turn");
    expect(
      logged
        .filter((event) => event.name === "agent_tool.call")
        .map((event) => [
          event.agent_tool?.name,
          event.agent_tool?.access,
          event.outcome,
        ]),
    ).toEqual([["run_scheduled_task", "write", "ok"]]);
  });
});

describe("preferences and workflow states (#1170)", () => {
  it("forwards get_preferences as a read and update_preferences as a write, with its input", async () => {
    const { baseUrl, logged } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl, "Claude Code");
    const calls: BridgeToolCall[] = [];
    const renderer = await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      return {
        requestId: call.requestId,
        ok: true,
        output:
          call.tool === "update_preferences"
            ? {
                changed: { time: { weekdayHours: { friday: 6 } } },
                undoToken: "undo_1",
              }
            : PREFERENCES,
      };
    });
    running.push(async () => renderer.close());
    const agent = await connectAgent(baseUrl, token);

    expect(
      (await agent.callTool({ name: "get_preferences", arguments: {} }))
        .structuredContent,
    ).toEqual(PREFERENCES);
    expect(
      (
        await agent.callTool({
          name: "update_preferences",
          arguments: { time: { weekdayHours: { friday: 6 } } },
        })
      ).structuredContent,
    ).toEqual({
      changed: { time: { weekdayHours: { friday: 6 } } },
      undoToken: "undo_1",
    });
    expect(calls.map(({ tool, input }) => [tool, input])).toEqual([
      ["get_preferences", {}],
      ["update_preferences", { time: { weekdayHours: { friday: 6 } } }],
    ]);
    expect(
      logged
        .filter((event) => event.name === "agent_tool.call")
        .map((event) => [event.agent_tool?.name, event.agent_tool?.access]),
    ).toEqual([
      ["get_preferences", "read"],
      ["update_preferences", "write"],
    ]);
  });

  it("refuses a trust setting in update_preferences before the window reads the call, naming it", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl, "Claude Code");
    const calls: BridgeToolCall[] = [];
    const renderer = await openFakeRenderer(baseUrl, (call) => {
      calls.push(call);
      return { requestId: call.requestId, ok: true, output: {} };
    });
    running.push(async () => renderer.close());
    const agent = await connectAgent(baseUrl, token);

    const { tools } = await agent.listTools();
    // The client sees the list is closed.
    expect(
      tools.find((tool) => tool.name === "update_preferences")?.inputSchema,
    ).toMatchObject({ additionalProperties: false });

    const refused = await agent.callTool({
      name: "update_preferences",
      arguments: {
        appearance: { colorMode: "dark" },
        updateTrack: "nightly",
      },
    });

    expect(refused.isError).toBe(true);
    expect(resultText(refused)).toContain(
      "updateTrack isn't a preference Ajour lets an agent change.",
    );
    expect(calls).toEqual([]);
  });
});

/** get_preferences' answer, as the window gives it. */
const PREFERENCES = {
  time: {
    weekdayHours: {
      monday: 8,
      tuesday: 8,
      wednesday: 8,
      thursday: 8,
      friday: 8,
      saturday: 0,
      sunday: 0,
    },
    hideNonWorkingDays: false,
    overCapacityWarning: true,
    underTargetSubmitWarning: true,
    paceTolerancePercent: 20,
    rounding: {
      mode: "nearest",
      stepMinutes: 1,
      minimumMinutes: 0,
      roundTypedHours: true,
    },
  },
  calendar: {
    hideAllDay: true,
    hideDeclined: true,
    hideFree: true,
    hideUnanswered: false,
    hideShorterThanMinutes: 0,
    refreshMinutes: 10,
    rememberedMeetings: [],
  },
  backlog: { closeParentSubitems: "ask" },
  general: { changesEndSnoozeEarly: false },
  appearance: {
    colorMode: "system",
    sidebarDensity: "comfortable",
    sidebarGrouping: "list",
  },
  workflow: {
    states: [
      {
        id: "done",
        name: "Done",
        color: "#059669",
        done: true,
        position: 1,
        itemCount: 0,
      },
    ],
  },
  unread: ["general.keepRunning: only in Ajour's desktop app."],
};

describe("list_commits (#1024)", () => {
  /** Git in `cwd`, as the test's own author unless `env` says. */
  const git = (cwd: string, args: string[], env: Record<string, string> = {}) =>
    promisify(execFile)("git", args, {
      cwd,
      env: { ...process.env, ...env },
    });

  /** A commit authored by `email` at the local time `at`. */
  const commit = (cwd: string, email: string, at: string, subject: string) =>
    git(
      cwd,
      [
        "-c",
        `user.email=${email}`,
        "-c",
        "user.name=Someone",
        "commit",
        "--allow-empty",
        "-q",
        "-m",
        subject,
      ],
      {
        GIT_AUTHOR_DATE: at,
        GIT_COMMITTER_DATE: at,
      },
    );

  it(
    "lists only the user's commits in range, with the folder's project, and reports a folder it can't read",
    { timeout: 30_000 },
    async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "ajour-commits-"));
      running.push(() =>
        rm(root, { recursive: true, force: true, maxRetries: 5 }),
      );
      const repository = path.join(root, "billing-api");
      await mkdir(repository);
      await git(repository, ["init", "-q", "-b", "main"]);
      await git(repository, ["config", "user.email", "me@example.com"]);
      await commit(
        repository,
        "me@example.com",
        "2026-11-20T12:00:00",
        "Before the range",
      );
      await commit(
        repository,
        "me@example.com",
        "2026-11-23T09:15:00",
        "Fix the invoice total",
      );
      await commit(
        repository,
        "other@example.com",
        "2026-11-23T10:00:00",
        "Someone else's work",
      );
      await git(repository, ["checkout", "-q", "-b", "feature/export"]);
      await commit(
        repository,
        "ME@example.com",
        "2026-11-24T16:40:00",
        "Export to CSV",
      );
      const notGit = path.join(root, "notes");
      await mkdir(notGit);
      const gone = path.join(root, "gone");
      await mkdir(gone);

      const { baseUrl, logged, server } = await startTestApi();
      const { token } = await enableMcpWithClient(baseUrl);
      for (const [projectId, folder] of [
        ["p-billing", repository],
        ["p-notes", notGit],
        ["p-gone", gone],
      ] as const) {
        await addRepositoryFolderForServer(server, projectId, folder);
      }
      await rm(gone, { recursive: true, force: true });
      const agent = await connectAgent(baseUrl, token);

      const result = await agent.callTool({
        name: "list_commits",
        arguments: { from: "2026-11-23", to: "2026-11-24" },
      });

      expect(result.isError).toBeFalsy();
      const output = result.structuredContent as {
        commits: Record<string, unknown>[];
        truncated: boolean;
        errors: Record<string, unknown>[];
      };
      expect(output.commits).toEqual([
        {
          hash: expect.stringMatching(/^[0-9a-f]{40}$/),
          authoredAt: expect.stringMatching(/^2026-11-24T16:40:00/),
          subject: "Export to CSV",
          branch: "feature/export",
          folder: "billing-api",
          projectId: "p-billing",
        },
        {
          hash: expect.stringMatching(/^[0-9a-f]{40}$/),
          authoredAt: expect.stringMatching(/^2026-11-23T09:15:00/),
          subject: "Fix the invoice total",
          branch: expect.any(String),
          folder: "billing-api",
          projectId: "p-billing",
        },
      ]);
      expect(output.truncated).toBe(false);
      expect(output.errors).toEqual([
        {
          folder: "notes",
          projectId: "p-notes",
          reason: "This folder isn't a git repository.",
        },
        {
          folder: "gone",
          projectId: "p-gone",
          reason: "This folder no longer exists.",
        },
      ]);
      const [call] = logged.filter((event) => event.name === "agent_tool.call");
      expect(call).toMatchObject({
        outcome: "ok",
        agent_tool: {
          name: "list_commits",
          access: "read",
          commit_count: 2,
          folder_count: 3,
          folder_error_count: 2,
          truncated: false,
        },
      });
      // Counts only: no subject, email or path (ADR 0011).
      const text = JSON.stringify(logged);
      for (const content of ["Export to CSV", "me@example.com", root]) {
        expect(text).not.toContain(content);
      }
    },
  );

  it("refuses a range that ends before it starts, or is longer than 62 days", async () => {
    const { baseUrl } = await startTestApi();
    const { token } = await enableMcpWithClient(baseUrl);
    const agent = await connectAgent(baseUrl, token);

    const backwards = await agent.callTool({
      name: "list_commits",
      arguments: { from: "2026-11-24", to: "2026-11-23" },
    });
    const long = await agent.callTool({
      name: "list_commits",
      arguments: { from: "2026-01-01", to: "2026-11-23" },
    });

    expect(resultText(backwards)).toBe("`to` must be on or after `from`.");
    expect(resultText(long)).toBe("Ask for at most 62 days at a time.");
  });
});
