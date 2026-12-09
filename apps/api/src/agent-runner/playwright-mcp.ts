import { createRequire } from "node:module";
import path from "node:path";
import { readFileSync } from "node:fs";
import type { AgentBrowserMode } from "../../../../packages/shared/agent-runs.ts";
import type { BrowserServerSpec } from "./adapter.ts";

const require = createRequire(import.meta.url);

/**
 * The bundled Playwright MCP's CLI script. Never `npx @latest`. The package
 * does not export `cli.js`, so read the path from its `bin` entry.
 */
function playwrightMcpCli(): string {
  const packageJsonPath = require.resolve("@playwright/mcp/package.json");
  const { bin } = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
    bin: Record<string, string>;
  };
  return path.join(path.dirname(packageJsonPath), bin["playwright-mcp"]!);
}

/**
 * The browser server a run's or a chat's agent gets (ADR 0032). Ajour's
 * Chrome window is Ajour's own: the agent reaches it over HTTP at
 * `ajourChromeUrl`, with its client's token, so the window outlives the
 * agent's process. The user's own Chrome goes through Playwright's
 * extension, as a stdio server the CLI starts, run by the app's own Node.
 * In Electron, `process.execPath` is the Electron binary, which acts as Node
 * with ELECTRON_RUN_AS_NODE.
 */
export function browserServer({
  browserMode,
  ajourChromeUrl,
}: {
  browserMode: AgentBrowserMode;
  ajourChromeUrl: string;
}): BrowserServerSpec {
  if (browserMode === "ajour-chrome") return { url: ajourChromeUrl };
  return {
    command: process.execPath,
    args: [playwrightMcpCli(), "--extension"],
    env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {},
  };
}

/**
 * Whose page a client's sessions on Ajour's Chrome window continue on
 * (#1048): a new session makes its owner's last page its current tab.
 */
export type BrowserPageOwner =
  /**
   * A timesheet chat, by its conversation's key. Its page outlives the
   * conversation, so the answer after a sign-in, or after the chat was
   * reopened, finds the page where the last one stopped.
   */
  | { chat: string }
  /** A plugin run, by its ID. Its page is free for others once it ends. */
  | { run: string };

/**
 * The browser the agent runner gives a plugin run and a browser chat (ADR
 * 0032): the server for the browser mode, and Ajour's Chrome window, which
 * a client reaches only between `allow` and `withdraw`.
 */
export interface AgentBrowser {
  server(browserMode: AgentBrowserMode): BrowserServerSpec;
  allow(clientId: string, owner: BrowserPageOwner): void;
  withdraw(clientId: string): Promise<void>;
}

/** A page of Ajour's Chrome: what Ajour does with it, never what it shows. */
export interface ChromePage {
  bringToFront(): Promise<void>;
  isClosed(): boolean;
  once(event: "close", listener: () => void): unknown;
}

/** Ajour's Chrome as Playwright's persistent context gives it. */
export interface ChromeContext {
  pages(): ChromePage[];
  newPage(): Promise<ChromePage>;
  close(): Promise<void>;
  once(event: "close", listener: () => void): unknown;
}

/** What Ajour uses of the bundled Playwright MCP inside its own process. */
export interface PlaywrightMcpModule {
  /** An MCP server whose tools drive the context `context` gives. */
  createConnection(
    config: Record<string, unknown>,
    context: () => Promise<ChromeContext>,
  ): Promise<PlaywrightMcpServer>;
  /** Starts Chrome with a profile folder that persists. */
  launchPersistentContext(
    profileDirectory: string,
    options: Record<string, unknown>,
  ): Promise<ChromeContext>;
}

/**
 * The SDK server `createConnection` gives. Its SDK is Playwright's own
 * bundled copy, so only the members Ajour calls are typed.
 */
export interface PlaywrightMcpServer {
  connect(transport: unknown): Promise<void>;
  close(): Promise<void>;
  getClientCapabilities(): Record<string, unknown> | undefined;
  listRoots(): Promise<{ roots: { uri: string }[] }>;
}

let loaded: PlaywrightMcpModule | undefined;

/**
 * The bundled Playwright MCP and the playwright-core it pins, loaded at the
 * first use: the bundle is several megabytes, and most launches never open
 * the browser. playwright-core is resolved from Playwright MCP's own folder,
 * so it is the version Playwright MCP was built with, not the repository's
 * older playwright.
 */
export function loadPlaywrightMcp(): PlaywrightMcpModule {
  if (loaded) return loaded;
  const mcpEntry = require.resolve("@playwright/mcp");
  const mcp = require(mcpEntry) as {
    createConnection: PlaywrightMcpModule["createConnection"];
  };
  const core = createRequire(mcpEntry)("playwright-core") as {
    chromium: {
      launchPersistentContext: PlaywrightMcpModule["launchPersistentContext"];
    };
  };
  loaded = {
    createConnection: (config, context) =>
      mcp.createConnection(config, context),
    launchPersistentContext: (profileDirectory, options) =>
      core.chromium.launchPersistentContext(profileDirectory, options),
  };
  return loaded;
}
