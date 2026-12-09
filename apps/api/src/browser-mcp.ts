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
  type ChromeSession,
} from "./agent-runner/ajour-chrome.ts";
import {
  loadPlaywrightMcp,
  type BrowserPageOwner,
  type PlaywrightMcpModule,
  type PlaywrightMcpServer,
} from "./agent-runner/playwright-mcp.ts";
import { withoutContent } from "./event-errors.ts";
import type { ApiEvents } from "./events.ts";
import { authenticateMcpRequest } from "./mcp-clients.ts";
import { mcpMethod, messageId, writeMcpError } from "./mcp-server.ts";
import type { AppApiStorage } from "./storage.ts";

/**
 * Ajour's Chrome window's MCP endpoint (ADR 0032): Playwright MCP, run in
 * the local API's own process, on the Chrome `AjourChrome` keeps. Only the
 * client of a run or a chat that Ajour allowed the browser reaches it, with
 * that client's token, as /mcp/ajour is reached; nothing else on the
 * computer can drive the signed-in browser. Each agent process opens its
 * own MCP session, and sessions share the one Chrome. A session starts on
 * its owner's last page (#1048), so the next answer finds the page the last
 * one left, whatever other runs and chats did meanwhile.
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

/** Ajour took the browser back from the client while its session opened. */
class BrowserWithdrawnError extends Error {
  constructor() {
    super("This client doesn't have the browser.");
    this.name = "BrowserWithdrawnError";
  }
}

/** A client Ajour allowed the browser. */
interface Allowed {
  /** Lets go of its hold on Chrome. */
  release: () => void;
  owner: BrowserPageOwner;
}

/** The key Ajour's Chrome tracks an owner's last page by. */
function ownerKey(owner: BrowserPageOwner): string {
  return "chat" in owner ? `chat:${owner.chat}` : `run:${owner.run}`;
}

interface Session {
  id?: string;
  clientId: string;
  /** Set at its first tool call, when Playwright MCP asks for Chrome. */
  chrome?: ChromeSession;
  transport: StreamableHTTPServerTransport;
  server: PlaywrightMcpServer;
  /** Where Playwright writes the session's snapshots and screenshots. */
  folder: string;
  closed?: Promise<void>;
}

export interface BrowserMcpOptions {
  chrome: AjourChrome;
  events: ApiEvents;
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

/**
 * The bundled Playwright MCP's own tool names. A wide event records only
 * these (ADR 0011): a name a caller makes up can hold anything.
 */
const PLAYWRIGHT_TOOLS: ReadonlySet<string> = new Set([
  "browser_annotate",
  "browser_check",
  "browser_click",
  "browser_close",
  "browser_console_clear",
  "browser_console_messages",
  "browser_cookie_clear",
  "browser_cookie_delete",
  "browser_cookie_get",
  "browser_cookie_list",
  "browser_cookie_set",
  "browser_drag",
  "browser_drop",
  "browser_emulate_media",
  "browser_evaluate",
  "browser_file_upload",
  "browser_fill_form",
  "browser_find",
  "browser_generate_locator",
  "browser_get_config",
  "browser_handle_dialog",
  "browser_hide_highlight",
  "browser_highlight",
  "browser_hover",
  "browser_keydown",
  "browser_keyup",
  "browser_localstorage_clear",
  "browser_localstorage_delete",
  "browser_localstorage_get",
  "browser_localstorage_list",
  "browser_localstorage_set",
  "browser_mouse_click_xy",
  "browser_mouse_down",
  "browser_mouse_drag_xy",
  "browser_mouse_move_xy",
  "browser_mouse_up",
  "browser_mouse_wheel",
  "browser_navigate",
  "browser_navigate_back",
  "browser_navigate_forward",
  "browser_network_clear",
  "browser_network_request",
  "browser_network_requests",
  "browser_network_state_set",
  "browser_pdf_save",
  "browser_press_key",
  "browser_press_sequentially",
  "browser_reload",
  "browser_resize",
  "browser_resume",
  "browser_route",
  "browser_route_list",
  "browser_run_code_unsafe",
  "browser_select_option",
  "browser_sessionstorage_clear",
  "browser_sessionstorage_delete",
  "browser_sessionstorage_get",
  "browser_sessionstorage_list",
  "browser_sessionstorage_set",
  "browser_set_storage_state",
  "browser_snapshot",
  "browser_start_recording",
  "browser_start_tracing",
  "browser_start_video",
  "browser_stop_recording",
  "browser_stop_tracing",
  "browser_stop_video",
  "browser_storage_state",
  "browser_tabs",
  "browser_take_screenshot",
  "browser_type",
  "browser_uncheck",
  "browser_unroute",
  "browser_verify_element_visible",
  "browser_verify_list_visible",
  "browser_verify_text_visible",
  "browser_verify_value",
  "browser_video_chapter",
  "browser_video_hide_actions",
  "browser_video_show_actions",
  "browser_wait_for",
  "browser_webmcp_call",
  "browser_webmcp_list",
]);

/** One of Playwright's own tools, or `other`, such as a tool a page registers. */
function browserTool(message: unknown): string {
  const name = (message as { params?: { name?: unknown } } | null | undefined)
    ?.params?.name;
  return typeof name === "string" && PLAYWRIGHT_TOOLS.has(name)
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

/** The tab a `browser_tabs` select call picks, when the body is one. */
function selectedTab(body: unknown): number | undefined {
  if (Array.isArray(body) || mcpMethod(body) !== "tools/call") return;
  const params = (body as { params?: { name?: unknown; arguments?: unknown } })
    .params;
  if (params?.name !== "browser_tabs") return;
  const args = params.arguments as
    { action?: unknown; index?: unknown } | undefined;
  return args?.action === "select" && Number.isInteger(args.index)
    ? (args.index as number)
    : undefined;
}

export class BrowserMcp {
  private readonly options: BrowserMcpOptions;
  /** The clients allowed the browser, each with its hold on Chrome. */
  private readonly allowed = new Map<string, Allowed>();
  private readonly sessions = new Set<Session>();

  constructor(options: BrowserMcpOptions) {
    this.options = options;
    void this.removeLeftoverFolders();
  }

  /**
   * Lets a run's or a chat's client reach the browser, and keeps Chrome
   * from idling out meanwhile. Its sessions continue on `owner`'s last page.
   */
  allow(clientId: string, owner: BrowserPageOwner) {
    if (this.allowed.has(clientId)) return;
    this.allowed.set(clientId, {
      release: this.options.chrome.hold(),
      owner,
    });
  }

  /**
   * Takes the browser back from a client, as its run or chat ends: its
   * sessions close, and its next request is refused. Chrome stays open. A
   * run's page is then free for others; a chat keeps its page for its next
   * answer.
   */
  async withdraw(clientId: string) {
    const allowed = this.allowed.get(clientId);
    this.allowed.delete(clientId);
    if (allowed) {
      allowed.release();
      if ("run" in allowed.owner) {
        this.options.chrome.forget(ownerKey(allowed.owner));
      }
    }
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
    for (const { release } of this.allowed.values()) release();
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
      writeMcpError(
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
      writeMcpError(response, 401, "Unknown or revoked token.");
      return;
    }
    const clientId = authentication.client.id;
    unit.set({ agent: { client_id: clientId } });
    const notAllowed = () => {
      unit.refuse("browser_not_allowed");
      writeMcpError(response, 403, "This client doesn't have the browser.");
    };
    if (!this.allowed.has(clientId)) {
      notAllowed();
      return;
    }

    const body =
      request.method === "POST"
        ? await this.options.readBody(request)
        : undefined;
    // Ajour may have taken the browser back while the body came in.
    if (!this.allowed.has(clientId)) {
      notAllowed();
      return;
    }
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
        writeMcpError(response, 404, "Session not found.");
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
        if (error instanceof BrowserWithdrawnError) {
          notAllowed();
          return;
        }
        if (!(error instanceof AjourChromeStoppedError)) throw error;
        unit.refuse("browser_unavailable");
        writeMcpError(response, 503, error.message);
        return;
      }
      unit.set({ browser_mcp: { session_opened: true } });
    } else {
      unit.refuse("unknown_session");
      writeMcpError(response, 400, "Start a session with initialize first.");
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
    // The tab the agent picked is where its owner's next session starts.
    const tab = selectedTab(body);
    if (tab !== undefined) session.chrome?.selected(tab);
    // An initialize the transport refused opened no session.
    if (!session.id && session.transport.sessionId === undefined) {
      await this.closeSession(session);
    }
  }

  /**
   * Opens a session for the client, on its owner's page. A client Ajour
   * took the browser back from meanwhile gets none: its withdraw already
   * closed its sessions, so one added now would stay until Ajour quits.
   */
  private async openSession(clientId: string): Promise<Session> {
    const { chrome, tempRoot } = this.options;
    const folder = await mkdtemp(path.join(tempRoot, SESSION_FOLDER_PREFIX));
    await writeFile(path.join(folder, OWNER_FILE), String(process.pid));
    const playwright = (this.options.playwright ?? loadPlaywrightMcp)();
    let session: Session | undefined;
    const server = await playwright
      .createConnection({}, async () => {
        const allowed = this.allowed.get(clientId);
        if (!allowed) throw new BrowserWithdrawnError();
        const opened = await chrome.session(ownerKey(allowed.owner));
        if (session) session.chrome = opened;
        return opened.context;
      })
      .catch(async (error: unknown) => {
        await rm(folder, { recursive: true, force: true }).catch(
          () => undefined,
        );
        throw error;
      });
    if (!this.allowed.has(clientId)) {
      await server.close().catch(() => undefined);
      await rm(folder, { recursive: true, force: true }).catch(() => undefined);
      throw new BrowserWithdrawnError();
    }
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
    const opened: Session = {
      clientId,
      server,
      folder,
      transport: new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        enableJsonResponse: true,
        onsessioninitialized: (id) => {
          opened.id = id;
        },
      }),
    };
    session = opened;
    opened.transport.onclose = () => void this.closeSession(opened);
    this.sessions.add(opened);
    await server.connect(opened.transport);
    return opened;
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
   * is removed, so another running Ajour keeps its own. Its
   * `browser_mcp.sweep` event counts them, and records a failure.
   */
  private async removeLeftoverFolders() {
    const { tempRoot, events } = this.options;
    const unit = events.start("browser_mcp.sweep", {
      kind: "job",
      trigger: "system",
      detached: true,
    });
    let removed = 0;
    try {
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
        await rm(folder, { recursive: true, force: true });
        removed += 1;
      }
      if (removed === 0) unit.quiet();
    } catch (error) {
      unit.fail(withoutContent(error));
    } finally {
      unit.set({ browser_mcp: { removed_folder_count: removed } }).end();
    }
  }
}
