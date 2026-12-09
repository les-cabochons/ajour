import { EventEmitter } from "node:events";
import type {
  ChromeContext,
  ChromePage,
} from "../agent-runner/playwright-mcp.ts";

/**
 * A page of a fake Chrome, with as much of Playwright's page as Playwright
 * MCP's `browser_tabs` list reads: its title and address, and no console
 * messages, requests or frames. A test tells pages apart by their address,
 * which the list shows, with `(current)` on the session's current tab.
 */
export class FakePage extends EventEmitter implements ChromePage {
  closed = false;
  /** Times Settings' button brought it to the front. */
  fronted = 0;
  /** Where the page is, which a test sets as the page would navigate. */
  address: string;
  constructor(address = "about:blank") {
    super();
    this.address = address;
  }
  async bringToFront() {
    this.fronted += 1;
  }
  isClosed() {
    return this.closed;
  }
  url() {
    return this.address;
  }
  async title() {
    return "";
  }
  async consoleMessages() {
    return [];
  }
  async pageErrors() {
    return [];
  }
  async requests() {
    return [];
  }
  frames() {
    return [];
  }
  async ariaSnapshot() {
    return "";
  }
  /** The user, or an agent, closes the tab. */
  closeByUser() {
    this.closed = true;
    this.emit("close");
  }
}

/**
 * Chrome as Playwright's persistent context gives it, which Playwright MCP
 * can drive as far as `browser_tabs` goes. It starts with the blank page a
 * persistent context opens, unless `pages` says otherwise.
 */
export class FakeChrome extends EventEmitter implements ChromeContext {
  readonly openPages: FakePage[];
  closed = false;
  readonly debugger = { pausedDetails: () => undefined };
  constructor({ pages = 1 }: { pages?: number } = {}) {
    super();
    this.openPages = Array.from({ length: pages }, () => new FakePage());
  }
  pages() {
    return this.openPages.filter((page) => !page.closed);
  }
  async newPage() {
    const page = new FakePage();
    this.openPages.push(page);
    this.emit("page", page);
    return page;
  }
  browser() {
    return null;
  }
  async route() {}
  async unroute() {}
  async addInitScript() {}
  /** When set, `close()` waits for it, as a slow Chrome takes its time to end. */
  closeGate: Promise<void> | undefined;
  async close() {
    if (this.closed) return;
    await this.closeGate;
    if (this.closed) return;
    this.closed = true;
    this.emit("close");
  }
  /** The user closes Chrome's last window, or Chrome crashes. */
  quitByUser() {
    this.closed = true;
    this.emit("close");
  }
}

/** The tab a `browser_tabs` reply marks current, by its address. */
export function currentTab(text: string): string | undefined {
  return /- \d+: \(current\) \[[^\]]*\]\(([^)]*)\)/.exec(text)?.[1];
}
