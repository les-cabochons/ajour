import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AjourEvent } from "../../../packages/wide-events/catalog.ts";
import { createRecordingSink } from "../../../packages/wide-events/sinks.ts";
import { AjourChrome } from "./agent-runner/ajour-chrome.ts";
import {
  loadPlaywrightMcp,
  type BrowserPageOwner,
} from "./agent-runner/playwright-mcp.ts";
import { BROWSER_MCP_PATH, BrowserMcp } from "./browser-mcp.ts";
import { createApiEvents } from "./events.ts";
import { createMcpClient } from "./mcp-clients.ts";
import { serveWithEvent } from "./routes.ts";
import { AppApiStorage } from "./storage.ts";
import { currentTab, FakeChrome } from "./test-support/fake-chrome.ts";
import { apiRequest, startLocalApi } from "./test-support/local-api.ts";

/**
 * Ajour's Chrome window's endpoint, /mcp/browser (ADR 0032), served by the
 * real Playwright MCP over HTTP behind the real token check and request
 * seam, on a fake Chrome. Who reaches it, and that everyone who may shares
 * one Chrome.
 */

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(
  options: {
    /** Runs before the request's body is read. */
    beforeBody?: () => Promise<void>;
    /** Runs before Playwright MCP's server for a session is made. */
    beforeConnection?: () => Promise<void>;
    /** Fills the temp root before the endpoint starts. */
    leftovers?: (tempRoot: string) => Promise<void>;
    /** The temp root is gone. */
    noTempRoot?: boolean;
  } = {},
) {
  const root = await mkdtemp(path.join(os.tmpdir(), "ajour-browser-mcp-"));
  cleanups.push(() =>
    rm(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  const tempRoot = path.join(root, "temp");
  if (!options.noTempRoot) await mkdir(tempRoot);
  await options.leftovers?.(tempRoot);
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
    events,
    storage,
    drives: (clientId) => driving.has(clientId),
    readBody: async (request) => {
      await options.beforeBody?.();
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      return chunks.length === 0
        ? undefined
        : JSON.parse(Buffer.concat(chunks).toString("utf8"));
    },
    tempRoot,
    playwright: () => ({
      createConnection: async (config, context) => {
        await options.beforeConnection?.();
        return loadPlaywrightMcp().createConnection(config, context);
      },
    }),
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

  /**
   * A client Ajour allowed the browser and that holds the agent slot now,
   * as a run's or a chat's turn's.
   */
  async function driver(name: string, owner: BrowserPageOwner) {
    const created = await agentClient(name);
    browser.allow(created.id, owner);
    driving.add(created.id);
    return created;
  }

  /** The tab a session's `browser_tabs` list marks current, by its address. */
  async function listTabs(client: Client): Promise<string | undefined> {
    const result = await client.callTool({
      name: "browser_tabs",
      arguments: { action: "list" },
    });
    expect(result.isError).toBeFalsy();
    const [content] = result.content as { type: string; text: string }[];
    return currentTab(content!.text);
  }

  const sessionFolders = async () =>
    (await readdir(tempRoot)).filter((name) =>
      name.startsWith("ajour-browser-"),
    );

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
    driver,
    listTabs,
    sessionFolders,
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
    api.browser.allow(run.id, { run: "r-1" });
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
    api.browser.allow(run.id, { run: "r-1" });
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
    api.browser.allow(chat.id, { chat: "timesheet:browser-1" });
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
    api.browser.allow(chat.id, { chat: "timesheet:browser-1" });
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

  it("records a tool name only when it is one of Playwright's own, never a name a caller made up", async () => {
    const api = await setup();
    const run = await api.agentClient("Workday run");
    api.browser.allow(run.id, { run: "r-1" });
    const response = await api.post(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "browser_customer_alice_private_project",
          arguments: {},
        },
      },
      { Authorization: `Bearer ${run.token}` },
    );
    expect(response.status).toBe(400);
    const event = api.requestEvents().at(-1)!;
    expect(event).toMatchObject({
      outcome_reason: "unknown_session",
      browser_mcp: { tool: "other" },
    });
    expect(JSON.stringify(api.sink.events)).not.toContain("alice");
  });

  it("never lets one client use another client's session", async () => {
    const api = await setup();
    const run = await api.agentClient("Workday run");
    const chat = await api.agentClient("Timesheet chat");
    api.browser.allow(run.id, { run: "r-1" });
    api.browser.allow(chat.id, { chat: "timesheet:browser-1" });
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
    api.browser.allow(run.id, { run: "r-1" });
    api.browser.allow(chat.id, { chat: "timesheet:browser-1" });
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
    api.browser.allow(chat.id, { chat: "timesheet:browser-1" });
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

describe("/mcp/browser's sweep of an earlier Ajour's session folders", () => {
  it("removes the folders whose Ajour is gone, keeps a running one's, and counts them", async () => {
    // A process that ended: the Ajour that crashed.
    const gone = spawnSync(process.execPath, ["-e", ""]).pid;
    const api = await setup({
      leftovers: async (tempRoot) => {
        for (const [name, pid] of [
          ["ajour-browser-crashed", gone],
          ["ajour-browser-running", process.pid],
        ] as const) {
          await mkdir(path.join(tempRoot, name));
          await writeFile(path.join(tempRoot, name, "ajour.pid"), String(pid));
        }
      },
    });
    await vi.waitFor(() =>
      expect(
        api.sink.events.find((event) => event.name === "browser_mcp.sweep"),
      ).toMatchObject({
        outcome: "ok",
        kind: "job",
        browser_mcp: { removed_folder_count: 1 },
      }),
    );
    expect(await api.sessionFolders()).toEqual(["ajour-browser-running"]);
  });

  it("records a sweep that failed, without the folder's path", async () => {
    const api = await setup({ noTempRoot: true });
    await vi.waitFor(() =>
      expect(
        api.sink.events.find((event) => event.name === "browser_mcp.sweep"),
      ).toMatchObject({
        outcome: "error",
        error: { code: "ENOENT" },
        browser_mcp: { removed_folder_count: 0 },
      }),
    );
    expect(
      JSON.stringify(
        api.sink.events.find((event) => event.name === "browser_mcp.sweep"),
      ),
    ).not.toContain("ajour-browser-mcp-");
  });
});

/** A promise the test resolves, and one that says the code reached it. */
function gate() {
  let open!: () => void;
  let reached!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  const arrived = new Promise<void>((resolve) => (reached = resolve));
  return {
    open,
    arrived,
    wait: async () => {
      reached();
      await opened;
    },
  };
}

describe("/mcp/browser when Ajour takes the browser back meanwhile", () => {
  it("refuses an initialize whose body came in after the withdraw, and opens no session", async () => {
    const body = gate();
    const api = await setup({ beforeBody: body.wait });
    const chat = await api.driver("Timesheet chat", {
      chat: "timesheet:browser-1",
    });
    const response = api.post(INITIALIZE, {
      Authorization: `Bearer ${chat.token}`,
    });
    await body.arrived;
    await api.browser.withdraw(chat.id);
    body.open();

    expect((await response).status).toBe(403);
    expect(api.requestEvents().at(-1)!.outcome_reason).toBe(
      "browser_not_allowed",
    );
    expect(await api.sessionFolders()).toEqual([]);
  });

  it("drops a session that was opening when the withdraw came", async () => {
    const connection = gate();
    const api = await setup({ beforeConnection: connection.wait });
    const chat = await api.driver("Timesheet chat", {
      chat: "timesheet:browser-1",
    });
    const response = api.post(INITIALIZE, {
      Authorization: `Bearer ${chat.token}`,
    });
    await connection.arrived;
    await api.browser.withdraw(chat.id);
    connection.open();

    expect((await response).status).toBe(403);
    expect(api.requestEvents().at(-1)!.outcome_reason).toBe(
      "browser_not_allowed",
    );
    expect(await api.sessionFolders()).toEqual([]);
  });
});

describe("/mcp/browser continues on the owner's page (#1048)", () => {
  it("brings a chat back to the page it signed in on, after a plugin run used its own tab", async () => {
    const api = await setup();
    // The user opened Ajour's Chrome from Settings: its first tab is theirs.
    await api.chrome.open();
    api.launched[0]!.openPages[0]!.address = "https://start.example/";
    const owner = { chat: "timesheet:browser-1" };
    const first = await api.driver("Timesheet chat", owner);
    const chatAgent = await api.connect(first.token);
    expect(await api.listTabs(chatAgent.client)).toBe("about:blank");
    // The agent opened the sign-in page, and the user signs in there.
    const signIn = api.launched[0]!.openPages[1]!;
    signIn.address = "https://login.example/";
    await api.browser.withdraw(first.id);
    api.driving.clear();

    // A plugin run, meanwhile, gets a tab of its own.
    const run = await api.driver("Workday run", { run: "r-1" });
    const runAgent = await api.connect(run.token);
    const runTab = await api.listTabs(runAgent.client);
    expect(runTab).toBe("about:blank");
    expect(api.launched[0]!.openPages).toHaveLength(3);
    api.launched[0]!.openPages[2]!.address = "https://workday.example/";
    await api.browser.withdraw(run.id);
    api.driving.clear();

    // The chat answers again, with a new client after it was reopened.
    const next = await api.driver("Timesheet chat", owner);
    const nextAgent = await api.connect(next.token);
    expect(await api.listTabs(nextAgent.client)).toBe("https://login.example/");
    expect(api.launched).toHaveLength(1);
  });

  it("starts a new session on the tab its owner selected last, with several tabs open", async () => {
    const api = await setup();
    const owner = { chat: "timesheet:browser-1" };
    const chat = await api.driver("Timesheet chat", owner);
    const first = await api.connect(chat.token);
    await api.listTabs(first.client);
    const chrome = api.launched[0]!;
    chrome.openPages[0]!.address = "https://mail.example/";
    await first.client.callTool({
      name: "browser_tabs",
      arguments: { action: "new" },
    });
    await first.client.callTool({
      name: "browser_tabs",
      arguments: { action: "new" },
    });
    chrome.openPages[1]!.address = "https://calendar.example/";
    chrome.openPages[2]!.address = "https://intranet.example/";
    const selected = await first.client.callTool({
      name: "browser_tabs",
      arguments: { action: "select", index: 1 },
    });
    expect(selected.isError).toBeFalsy();

    // Codex starts a process per turn: a new session for the same client.
    await first.transport.terminateSession();
    const second = await api.connect(chat.token);
    expect(await api.listTabs(second.client)).toBe("https://calendar.example/");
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
    expect(first).toEqual({ status: 200, body: { started: true } });
    const again = await apiRequest(api.baseUrl, "/api/agents/browser/open", {});
    expect(again).toEqual({ status: 200, body: { started: false } });
    expect(api.launched).toHaveLength(1);
    expect(api.routeEvents("agent_browser.open").at(-1)).toMatchObject({
      outcome: "ok",
      agent_browser: { started: false },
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
