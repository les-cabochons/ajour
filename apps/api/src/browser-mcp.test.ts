import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import type { AjourEvent } from "../../../packages/wide-events/catalog.ts";
import { createRecordingSink } from "../../../packages/wide-events/sinks.ts";
import {
  AjourChrome,
  type ChromeContext,
} from "./agent-runner/ajour-chrome.ts";
import { BROWSER_MCP_PATH, BrowserMcp } from "./browser-mcp.ts";
import { createApiEvents } from "./events.ts";
import { createMcpClient } from "./mcp-clients.ts";
import { serveWithEvent } from "./routes.ts";
import { AppApiStorage } from "./storage.ts";
import { apiRequest, startLocalApi } from "./test-support/local-api.ts";

/**
 * Ajour's Chrome window's endpoint, /mcp/browser (ADR 0032), served by the
 * real Playwright MCP over HTTP behind the real token check and request
 * seam, on a fake Chrome. Who reaches it, and that everyone who may shares
 * one Chrome.
 */

/**
 * Chrome as Playwright's persistent context gives it. It starts with no
 * page, so Playwright's tools find none to read; Settings' button opens one.
 */
class FakeChrome extends EventEmitter implements ChromeContext {
  closed = false;
  readonly openPages: (EventEmitter & {
    bringToFront(): Promise<void>;
    isClosed(): boolean;
  })[] = [];
  pages() {
    return this.openPages;
  }
  async newPage() {
    const page = Object.assign(new EventEmitter(), {
      bringToFront: async () => undefined,
      isClosed: () => false,
    });
    this.openPages.push(page);
    return page;
  }
  browser() {
    return null;
  }
  async close() {
    this.closed = true;
    this.emit("close");
  }
}

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), "ajour-browser-mcp-"));
  cleanups.push(() =>
    rm(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  const tempRoot = path.join(root, "temp");
  await mkdir(tempRoot);
  const storage = new AppApiStorage(path.join(root, "state.json"));
  const sink = createRecordingSink<AjourEvent>();
  const events = createApiEvents({ sink, userDataPath: root });
  const launched: FakeChrome[] = [];
  const chrome = new AjourChrome({
    profileDirectory: path.join(root, "agent-browser-profile"),
    events,
    launch: async () => {
      const context = new FakeChrome();
      launched.push(context);
      return context;
    },
  });
  /** The clients that hold the agent slot now. */
  const driving = new Set<string>();
  const browser = new BrowserMcp({
    chrome,
    storage,
    drives: (clientId) => driving.has(clientId),
    readBody: async (request) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      return chunks.length === 0
        ? undefined
        : JSON.parse(Buffer.concat(chunks).toString("utf8"));
    },
    tempRoot,
  });
  const server: Server = createServer((request, response) => {
    void serveWithEvent(
      events,
      request,
      response,
      { trigger: "agent", origin: "none" },
      (unit) => browser.handle(request, response, unit),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    await browser.close();
    await chrome.shutdown();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const url = new URL(
    `http://127.0.0.1:${(server.address() as AddressInfo).port}${BROWSER_MCP_PATH}`,
  );

  /** An agent's MCP client on the browser, with `token` as its bearer token. */
  async function connect(token?: string) {
    const transport = new StreamableHTTPClientTransport(url, {
      requestInit: token
        ? { headers: { Authorization: `Bearer ${token}` } }
        : {},
    });
    const client = new Client({ name: "test-agent", version: "1.0.0" });
    await client.connect(transport);
    cleanups.push(() => client.close().catch(() => undefined));
    return { client, transport };
  }

  /** A run's or a chat's client, which Ajour creates. */
  async function agentClient(name: string) {
    const created = await createMcpClient(storage, name, { tools: [] });
    return { id: created.client.id, token: created.token };
  }

  /** One raw request, as an agent or another local process sends it. */
  async function post(
    body: unknown,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    return fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify(body),
    });
  }

  const requestEvents = () =>
    sink.events.filter((event) => event.name === "browser_mcp.request");

  return {
    browser,
    chrome,
    storage,
    driving,
    launched,
    tempRoot,
    connect,
    agentClient,
    post,
    requestEvents,
    sink,
  };
}

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "local-process", version: "1.0.0" },
  },
};

describe("/mcp/browser", () => {
  it("refuses a request without a token, and starts no Chrome", async () => {
    const api = await setup();
    const response = await api.post(INITIALIZE);
    expect(response.status).toBe(401);
    expect(api.launched).toEqual([]);
    expect(api.requestEvents().at(-1)).toMatchObject({
      outcome: "refused",
      outcome_reason: "token_missing",
      http: { route: BROWSER_MCP_PATH, status_code: 401 },
    });
  });

  it("refuses a client that Ajour didn't allow the browser, such as one the user created", async () => {
    const api = await setup();
    const created = await createMcpClient(api.storage, "Claude Code");
    const response = await api.post(INITIALIZE, {
      Authorization: `Bearer ${created.token}`,
    });
    expect(response.status).toBe(403);
    expect(api.requestEvents().at(-1)).toMatchObject({
      outcome: "refused",
      outcome_reason: "browser_not_allowed",
      agent: { client_id: created.client.id },
    });
    expect(api.launched).toEqual([]);
  });

  it("refuses a web page's request, whatever its token", async () => {
    const api = await setup();
    const run = await api.agentClient("Workday run");
    api.browser.allow(run.id);
    const response = await api.post(INITIALIZE, {
      Authorization: `Bearer ${run.token}`,
      Origin: "https://evil.example",
    });
    expect(response.status).toBe(403);
    expect(api.requestEvents().at(-1)!.outcome_reason).toBe("browser_origin");
  });

  it("serves Playwright's tools to an allowed client, and its first tool call starts Chrome", async () => {
    const api = await setup();
    const run = await api.agentClient("Workday run");
    api.browser.allow(run.id);
    api.driving.add(run.id);
    const { client } = await api.connect(run.token);

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["browser_navigate", "browser_snapshot"]),
    );
    expect(api.launched).toEqual([]);

    await client.callTool({
      name: "browser_tabs",
      arguments: { action: "list" },
    });
    expect(api.launched).toHaveLength(1);
    const call = api
      .requestEvents()
      .find((event) => event.mcp?.method === "tools/call");
    expect(call).toMatchObject({
      outcome: "ok",
      browser_mcp: { tool: "browser_tabs" },
      agent: { client_id: run.id },
    });
    // Its session's folder, where Playwright writes, is in the temp root.
    expect(
      (await readdir(api.tempRoot)).filter((name) =>
        name.startsWith("ajour-browser-"),
      ),
    ).toHaveLength(1);
  });

  it("refuses a client after its token was revoked, even in its open session", async () => {
    const api = await setup();
    const chat = await api.agentClient("Timesheet chat");
    api.browser.allow(chat.id);
    const { client } = await api.connect(chat.token);
    await client.listTools();

    await api.storage.revokeMcpClient(chat.id, Date.now());
    await expect(client.listTools()).rejects.toThrow();
    expect(api.requestEvents().at(-1)).toMatchObject({
      outcome: "refused",
      outcome_reason: "token_revoked",
      agent: { client_id: chat.id },
    });
  });

  it("closes a client's sessions once Ajour takes the browser back, and refuses its next request", async () => {
    const api = await setup();
    const chat = await api.agentClient("Timesheet chat");
    api.browser.allow(chat.id);
    const { client } = await api.connect(chat.token);
    await client.listTools();

    await api.browser.withdraw(chat.id);
    expect(
      (await readdir(api.tempRoot)).filter((name) =>
        name.startsWith("ajour-browser-"),
      ),
    ).toEqual([]);
    await expect(client.listTools()).rejects.toThrow();
    expect(api.requestEvents().at(-1)!.outcome_reason).toBe(
      "browser_not_allowed",
    );
  });

  it("never lets one client use another client's session", async () => {
    const api = await setup();
    const run = await api.agentClient("Workday run");
    const chat = await api.agentClient("Timesheet chat");
    api.browser.allow(run.id);
    api.browser.allow(chat.id);
    const { transport } = await api.connect(run.token);
    const response = await api.post(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      {
        Authorization: `Bearer ${chat.token}`,
        "Mcp-Session-Id": transport.sessionId!,
      },
    );
    expect(response.status).toBe(404);
    expect(api.requestEvents().at(-1)!.outcome_reason).toBe("unknown_session");
  });

  it("shares one Chrome between a plugin run and a chat, and only the holder of the agent slot drives it", async () => {
    const api = await setup();
    const run = await api.agentClient("Workday run");
    const chat = await api.agentClient("Timesheet chat");
    api.browser.allow(run.id);
    api.browser.allow(chat.id);
    const runAgent = await api.connect(run.token);
    const chatAgent = await api.connect(chat.token);

    // The chat's turn holds the slot.
    api.driving.add(chat.id);
    await chatAgent.client.callTool({
      name: "browser_tabs",
      arguments: { action: "list" },
    });
    // The run waits: its tool call is refused while the chat drives.
    await expect(
      runAgent.client.callTool({
        name: "browser_tabs",
        arguments: { action: "list" },
      }),
    ).rejects.toThrow(/holds the browser now/);
    expect(api.requestEvents().at(-1)!.outcome_reason).toBe("not_driving");

    // The chat's turn ends and the run takes the slot: the same Chrome.
    api.driving.clear();
    api.driving.add(run.id);
    await runAgent.client.callTool({
      name: "browser_tabs",
      arguments: { action: "list" },
    });
    expect(api.launched).toHaveLength(1);
    expect(api.launched[0]!.closed).toBe(false);
  });

  it("keeps Chrome open when a client's session ends, so the next process finds it as it was", async () => {
    const api = await setup();
    const chat = await api.agentClient("Codex chat");
    api.browser.allow(chat.id);
    api.driving.add(chat.id);
    // Codex starts one process per turn: each opens its own session.
    for (let turn = 0; turn < 2; turn += 1) {
      const { client, transport } = await api.connect(chat.token);
      await client.callTool({
        name: "browser_tabs",
        arguments: { action: "list" },
      });
      await transport.terminateSession();
      await client.close();
    }
    expect(api.launched).toHaveLength(1);
    expect(api.launched[0]!.closed).toBe(false);
    expect(api.chrome.isOpen()).toBe(true);
  });
});

describe("Ajour's Chrome window in the local API", () => {
  async function startApi(options: { chromeInstalled?: boolean } = {}) {
    const launched: FakeChrome[] = [];
    const api = await startLocalApi({
      agentChromeInstalled: async () => options.chromeInstalled ?? true,
      agentChromeLaunch: async () => {
        const context = new FakeChrome();
        launched.push(context);
        return context;
      },
    });
    cleanups.push(api.stop);
    const routeEvents = (name: string) =>
      api.events.filter((event) => event.name === name);
    return { ...api, launched, routeEvents };
  }

  it("serves /mcp/browser to no one without a token, nor to a client the user created", async () => {
    const api = await startApi();
    const url = `${api.baseUrl}${BROWSER_MCP_PATH}`;
    const post = (headers: Record<string, string>) =>
      fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...headers,
        },
        body: JSON.stringify(INITIALIZE),
      });
    expect((await post({})).status).toBe(401);
    await apiRequest(api.baseUrl, "/api/mcp/settings", { enabled: true });
    const created = await apiRequest(api.baseUrl, "/api/mcp/clients", {
      name: "Claude Code",
    });
    expect(
      (await post({ Authorization: `Bearer ${created.body.token}` })).status,
    ).toBe(403);
    expect(
      api
        .routeEvents("browser_mcp.request")
        .map((event) => event.outcome_reason),
    ).toEqual(["token_missing", "browser_not_allowed"]);
    expect(api.launched).toEqual([]);
  });

  it("opens Ajour's Chrome from Settings, then only shows it", async () => {
    const api = await startApi();
    await apiRequest(api.baseUrl, "/api/agents/settings", {
      browserMode: "ajour-chrome",
    });
    const first = await apiRequest(api.baseUrl, "/api/agents/browser/open", {});
    expect(first).toEqual({ status: 200, body: { shown: "launched" } });
    const again = await apiRequest(api.baseUrl, "/api/agents/browser/open", {});
    expect(again).toEqual({ status: 200, body: { shown: "shown" } });
    expect(api.launched).toHaveLength(1);
    expect(api.routeEvents("agent_browser.open").at(-1)).toMatchObject({
      outcome: "ok",
      agent_browser: { shown: "shown" },
      http: { route: "/api/agents/browser/open" },
    });

    // Quitting Ajour closes it.
    await api.stop();
    cleanups.splice(cleanups.indexOf(api.stop), 1);
    expect(api.launched[0]!.closed).toBe(true);
    expect(api.routeEvents("agent.browser").at(-1)).toMatchObject({
      agent_browser: { launched_by: "user", close_reason: "shutdown" },
    });
  });

  it("refuses to open it on the user's own Chrome, or without Chrome", async () => {
    const api = await startApi({ chromeInstalled: false });
    await apiRequest(api.baseUrl, "/api/agents/settings", {
      browserMode: "my-chrome",
    });
    expect(
      (await apiRequest(api.baseUrl, "/api/agents/browser/open", {})).status,
    ).toBe(409);
    await apiRequest(api.baseUrl, "/api/agents/settings", {
      browserMode: "ajour-chrome",
    });
    expect(
      await apiRequest(api.baseUrl, "/api/agents/browser/open", {}),
    ).toEqual({
      status: 400,
      body: { error: "Install Google Chrome to use the browser." },
    });
    expect(
      api
        .routeEvents("agent_browser.open")
        .map((event) => event.outcome_reason),
    ).toEqual(["browser_mode", "chrome_missing"]);
    expect(api.launched).toEqual([]);
  });
});
