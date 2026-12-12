import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isHttpServer } from "./adapter.ts";
import { browserServer, loadPlaywrightMcp } from "./playwright-mcp.ts";

const URL = "http://127.0.0.1:8797/mcp/browser";

describe("browserServer", () => {
  it("serves Ajour's Chrome window over HTTP, never as a process the CLI starts (ADR 0032)", () => {
    const server = browserServer({
      browserMode: "ajour-chrome",
      ajourChromeUrl: URL,
    });
    expect(server).toEqual({ url: URL });
  });

  it("runs the bundled CLI with the browser extension for the user's Chrome", () => {
    const server = browserServer({
      browserMode: "my-chrome",
      ajourChromeUrl: URL,
    });
    if (isHttpServer(server)) throw new Error("Expected a stdio server.");
    expect(server.command).toBe(process.execPath);
    const [script, ...flags] = server.args;
    expect(script).toMatch(/cli\.js$/);
    expect(existsSync(script!)).toBe(true);
    expect(flags).toEqual(["--extension"]);
  });
});

describe("loadPlaywrightMcp", () => {
  it("loads the bundled Playwright MCP's server and the playwright-core it pins", () => {
    const playwright = loadPlaywrightMcp();
    expect(typeof playwright.createConnection).toBe("function");
    expect(typeof playwright.launchPersistentContext).toBe("function");
  });
});
