import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { AjourCatalog } from "../../../packages/wide-events/catalog.ts";
import type { Unit } from "../../../packages/wide-events/index.ts";
import {
  AjourChromeStoppedError,
  type AjourChrome,
} from "./agent-runner/ajour-chrome.ts";
import {
  loadPlaywrightMcp,
  type PlaywrightMcpModule,
  type PlaywrightMcpServer,
} from "./agent-runner/playwright-mcp.ts";
import { authenticateMcpRequest } from "./mcp-clients.ts";
import { mcpMethod, messageId } from "./mcp-server.ts";
import type { AppApiStorage } from "./storage.ts";

/**
 * Ajour's Chrome window's MCP endpoint (ADR 0032): Playwright MCP, run in
 * the local API's own process, on the Chrome `AjourChrome` keeps. Only the
 * client of a run or a chat that Ajour allowed the browser reaches it, with
 * that client's token, as /mcp/ajour is reached; nothing else on the
 * computer can drive the signed-in browser. Each agent process opens its
 * own MCP session, and sessions share the one Chrome, so the next answer
 * finds the page the last one left.
 */

export const BROWSER_MCP_PATH = "/mcp/browser";

/** A session's work folder, in the temp root. */
const SESSION_FOLDER_PREFIX = "ajour-browser-";
/** Holds the ID of the process that made the folder. */
const OWNER_FILE = "ajour.pid";

/** Whether a process with this ID still runs. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

interface Session {
  id?: string;
  clientId: string;
  transport: StreamableHTTPServerTransport;
  server: PlaywrightMcpServer;
  /** Where Playwright writes the session's snapshots and screenshots. */
  folder: string;
  closed?: Promise<void>;
}

export interface BrowserMcpOptions {
  chrome: AjourChrome;
  storage: Pick<AppApiStorage, "findMcpClientByTokenHash" | "touchMcpClient">;
  /**
   * Whether the client holds the agent slot now: a plugin run's for its
   * whole run, a chat's while its turn runs. Only that client's tool calls
   * drive the browser, so two agents never drive it at once.
   */
  drives: (clientId: string) => boolean;
  readBody: (request: IncomingMessage) => Promise<unknown>;
  /** Where each session's folder goes. */
  tempRoot: string;
  /** The bundled Playwright MCP. Tests give a fake. */
  playwright?: () => Pick<PlaywrightMcpModule, "createConnection">;
}

function writeError(response: ServerResponse, status: number, message: string) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
  };
  if (status === 401) headers["WWW-Authenticate"] = "Bearer";
  response.writeHead(status, headers);
  response.end(JSON.stringify({ error: message }));
}

/** One of Playwright's own tools, or `other`, such as a tool a page registers. */
function browserTool(message: unknown): string {
  const name = (message as { params?: { name?: unknown } } | null | undefined)
    ?.params?.name;
  return typeof name === "string" && /^browser_[a-z_]+$/.test(name)
    ? name
    : "other";
}

function callsTool(body: unknown): boolean {
  const messages = Array.isArray(body) ? body : [body];
  return messages.some((message) => mcpMethod(message) === "tools/call");
}

function isInitialize(body: unknown): boolean {
  const messages = Array.isArray(body) ? body : [body];
  return messages.some((message) => mcpMethod(message) === "initialize");
}

export class BrowserMcp {
  private readonly options: BrowserMcpOptions;
  /** The clients allowed the browser, each with its hold on Chrome. */
  private readonly allowed = new Map<string, () => void>();
  private readonly sessions = new Set<Session>();

  constructor(options: BrowserMcpOptions) {
    this.options = options;
    void this.removeLeftoverFolders().catch(() => undefined);
  }

  /** Lets a run's or a chat's client reach the browser, and keeps Chrome from idling out meanwhile. */
  allow(clientId: string) {
    if (this.allowed.has(clientId)) return;
    this.allowed.set(clientId, this.options.chrome.hold());
  }

  /**
   * Takes the browser back from a client, as its run or chat ends: its
   * sessions close, and its next request is refused. Chrome stays open.
   */
  async withdraw(clientId: string) {
    this.allowed.get(clientId)?.();
    this.allowed.delete(clientId);
    await Promise.all(
      [...this.sessions]
        .filter((session) => session.clientId === clientId)
        .map((session) => this.closeSession(session)),
    );
  }

  /** Whether the client may reach the browser now. */
  allows(clientId: string): boolean {
    return this.allowed.has(clientId);
  }

  /** Ajour quits: every session closes. */
  async close() {
    for (const release of this.allowed.values()) release();
    this.allowed.clear();
    await Promise.all(
      [...this.sessions].map((session) => this.closeSession(session)),
    );
  }

  /** Serves one request to /mcp/browser inside its request event. */
  async handle(
    request: IncomingMessage,
    response: ServerResponse,
    requestUnit: Unit<AjourCatalog, "api.request">,
  ): Promise<void> {
    const unit = requestUnit.rename("browser_mcp.request");
    unit.set({ http: { route: BROWSER_MCP_PATH } });
    // Agents are not browsers: an Origin header means a web page calls.
    if (request.headers.origin) {
      unit.refuse("browser_origin");
      writeError(
        response,
        403,
        "The browser endpoint does not accept browser requests.",
      );
      return;
    }
    const authentication = await authenticateMcpRequest(
      this.options.storage as AppApiStorage,
      request.headers.authorization,
    );
    if (authentication.kind !== "ok") {
      if (authentication.kind === "revoked") {
        unit.set({ agent: { client_id: authentication.client.id } });
      }
      unit.refuse(`token_${authentication.kind}`);
      writeError(response, 401, "Unknown or revoked token.");
      return;
    }
    const clientId = authentication.client.id;
    unit.set({ agent: { client_id: clientId } });
    if (!this.allowed.has(clientId)) {
      unit.refuse("browser_not_allowed");
      writeError(response, 403, "This client doesn't have the browser.");
      return;
    }

    const body =
      request.method === "POST"
        ? await this.options.readBody(request)
        : undefined;
    if (body !== undefined) {
      unit.set({ mcp: { method: mcpMethod(body) } });
      if (mcpMethod(body) === "tools/call") {
        unit.set({ browser_mcp: { tool: browserTool(body) } });
      }
    }

    const sessionId = request.headers["mcp-session-id"];
    let session: Session | undefined;
    if (typeof sessionId === "string") {
      session = [...this.sessions].find(
        (candidate) => candidate.id === sessionId,
      );
      // Another client's session is as unknown as one that ended.
      if (!session || session.clientId !== clientId) {
        unit.refuse("unknown_session");
        writeError(response, 404, "Session not found.");
        return;
      }
    } else if (isInitialize(body)) {
      // One agent process per client at a time: Codex starts one per turn,
      // so a new session replaces the one its last turn left.
      await Promise.all(
        [...this.sessions]
          .filter((candidate) => candidate.clientId === clientId)
          .map((candidate) => this.closeSession(candidate)),
      );
      try {
        session = await this.openSession(clientId);
      } catch (error) {
        if (!(error instanceof AjourChromeStoppedError)) throw error;
        unit.refuse("browser_unavailable");
        writeError(response, 503, error.message);
        return;
      }
      unit.set({ browser_mcp: { session_opened: true } });
    } else {
      unit.refuse("unknown_session");
      writeError(response, 400, "Start a session with initialize first.");
      return;
    }

    if (callsTool(body)) {
      // The agent slot decides who drives: a client that doesn't hold it,
      // such as a warm chat while a plugin run goes, gets an error result.
      if (!this.options.drives(clientId)) {
        unit.refuse("not_driving");
        response.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
        });
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: Array.isArray(body) ? null : (messageId(body) ?? null),
            error: {
              code: -32000,
              message:
                "Another agent task or chat holds the browser now. Try again once it ended.",
            },
          }),
        );
        return;
      }
      this.options.chrome.touch();
    }

    await session.transport.handleRequest(request, response, body);
    if (unit.outcome === undefined && response.statusCode >= 400) {
      unit.refuse("protocol_error");
    }
    // An initialize the transport refused opened no session.
    if (!session.id && session.transport.sessionId === undefined) {
      await this.closeSession(session);
    }
  }

  private async openSession(clientId: string): Promise<Session> {
    const { chrome, tempRoot } = this.options;
    const folder = await mkdtemp(path.join(tempRoot, SESSION_FOLDER_PREFIX));
    await writeFile(path.join(folder, OWNER_FILE), String(process.pid));
    const playwright = (this.options.playwright ?? loadPlaywrightMcp)();
    const server = await playwright.createConnection({}, () =>
      chrome.context(),
    );
    // The session's folder is the agent's workspace: Playwright writes its
    // snapshots and screenshots there, never in Ajour's own folder, and
    // asks the client for no roots, which over HTTP would wait for a
    // stream the client may not open.
    const clientCapabilities = server.getClientCapabilities.bind(server);
    server.getClientCapabilities = () => ({
      ...clientCapabilities(),
      roots: {},
    });
    server.listRoots = async () => ({
      roots: [{ uri: pathToFileURL(folder).href }],
    });
    const session: Session = {
      clientId,
      server,
      folder,
      transport: new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        enableJsonResponse: true,
        onsessioninitialized: (id) => {
          session.id = id;
        },
      }),
    };
    session.transport.onclose = () => void this.closeSession(session);
    this.sessions.add(session);
    await server.connect(session.transport);
    return session;
  }

  private closeSession(session: Session): Promise<void> {
    session.closed ??= (async () => {
      this.sessions.delete(session);
      await session.transport.close().catch(() => undefined);
      await session.server.close().catch(() => undefined);
      await rm(session.folder, {
        recursive: true,
        force: true,
        maxRetries: 3,
      }).catch(() => undefined);
    })();
    return session.closed;
  }

  /**
   * Removes the session folders an Ajour that crashed left in the temp
   * root: they may hold a page's snapshot. Only one whose process is gone
   * is removed, so another running Ajour keeps its own.
   */
  private async removeLeftoverFolders() {
    const { tempRoot } = this.options;
    for (const entry of await readdir(tempRoot, { withFileTypes: true })) {
      if (
        !entry.isDirectory() ||
        !entry.name.startsWith(SESSION_FOLDER_PREFIX)
      ) {
        continue;
      }
      const folder = path.join(tempRoot, entry.name);
      const owner = Number(
        await readFile(path.join(folder, OWNER_FILE), "utf8").catch(() => ""),
      );
      if (!Number.isInteger(owner) || owner <= 0 || processAlive(owner)) {
        continue;
      }
      await rm(folder, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
