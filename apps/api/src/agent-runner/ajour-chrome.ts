import type { AjourCatalog } from "../../../../packages/wide-events/catalog.ts";
import type { Unit } from "../../../../packages/wide-events/index.ts";
import { withoutContent } from "../event-errors.ts";
import type { ApiEvents } from "../events.ts";
import {
  loadPlaywrightMcp,
  type ChromeContext,
  type ChromePage,
} from "./playwright-mcp.ts";

/**
 * Ajour's Chrome window (ADR 0032): one Chrome, with Ajour's own profile
 * folder, that Ajour starts and keeps, not each agent's CLI. Plugin runs,
 * scheduled chats and the window the user opens from Settings share it, so
 * it stays open between answers and a sign-in made in it is kept for later
 * runs. The agent slot still decides who drives it; this only owns the
 * process.
 */

/** Starts Chrome with the profile folder. Tests give a fake. */
export type ChromeLauncher = (
  profileDirectory: string,
) => Promise<ChromeContext>;

/**
 * How long Chrome stays open with no agent allowed it, no tool call and no
 * window the user opened: long enough for a sign-in the agent asked for and
 * the user's reply, short enough that a forgotten window doesn't hold the
 * profile all day.
 */
export const AJOUR_CHROME_IDLE_MS = 15 * 60_000;

/** Why Ajour's Chrome closed. */
export type ChromeCloseReason =
  /** Idle for AJOUR_CHROME_IDLE_MS, with nobody holding it. */
  | "idle"
  /** Ajour quit. */
  | "shutdown"
  /** The user closed its last window, or Chrome ended on its own. */
  | "browser_closed";

/**
 * Chrome as the agent sees it: headed, the window's own size, and with no
 * signal handlers, since Ajour's quit closes it and Playwright's handlers
 * would end Ajour's process on Ctrl+C. Playwright still kills it when the
 * process exits.
 */
export const launchChrome: ChromeLauncher = (profileDirectory) =>
  loadPlaywrightMcp().launchPersistentContext(profileDirectory, {
    channel: "chrome",
    headless: false,
    viewport: null,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  });

type BrowserUnit = Unit<AjourCatalog, "agent.browser">;

interface Running {
  context: ChromeContext;
  unit: BrowserUnit;
  /** The pages the user opened or was shown from Settings. */
  userPages: Set<ChromePage>;
  /** Each owner's last page, which its next agent session continues on. */
  ownerPages: Map<string, ChromePage>;
  /** Set once Ajour closes it, so its close event knows why. */
  closing?: ChromeCloseReason;
  /** Ajour's close of it, once begun: a new start waits for it. */
  closed?: Promise<void>;
  toolCalls: number;
  opens: number;
  clients: number;
}

export interface AjourChromeOptions {
  profileDirectory: string;
  events: ApiEvents;
  launch?: ChromeLauncher;
  idleMs?: number;
}

/**
 * Ajour's Chrome as one owner's agent session sees it (#1048): Playwright
 * MCP makes the first page `context.pages()` gives its current tab, so the
 * owner's last page comes first.
 */
export interface ChromeSession {
  context: ChromeContext;
  /**
   * The session selected its tab `index` (`browser_tabs`' select): that
   * page becomes its owner's last page.
   */
  selected(index: number): void;
}

export class AjourChromeStoppedError extends Error {
  constructor() {
    super("Ajour is quitting.");
    this.name = "AjourChromeStoppedError";
  }
}

export class AjourChrome {
  private readonly options: AjourChromeOptions;
  private running: Running | null = null;
  private launching: Promise<Running> | null = null;
  /** Clients allowed the browser now: Chrome never idles out under them. */
  private holds = 0;
  private idleTimer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(options: AjourChromeOptions) {
    this.options = options;
  }

  /** Whether Chrome runs now. */
  isOpen(): boolean {
    return this.running !== null;
  }

  /**
   * Ajour's Chrome, started when it isn't running. Every caller gets the
   * same one: a second start never opens the profile twice.
   */
  async context(): Promise<ChromeContext> {
    return (await this.start("agent")).running.context;
  }

  /**
   * Ajour's Chrome for an agent session of `owner` (#1048), started when it
   * isn't running. The session's current tab is the owner's last page, so
   * the next answer continues where the last one stopped, whichever pages
   * other runs and chats used meanwhile. An owner with no page gets one no
   * one else has, the blank page Chrome starts with or a new tab, so it
   * never takes over another owner's page or the user's.
   */
  async session(owner: string): Promise<ChromeSession> {
    const { running } = await this.start("agent");
    const { context, ownerPages } = running;
    const page = await this.pageOf(running, owner);
    /** The pages in the order Playwright MCP first saw them. */
    let first: ChromePage[] | undefined;
    const pages = () => {
      const open = context.pages().filter((other) => !other.isClosed());
      const listed = page.isClosed()
        ? open
        : [page, ...open.filter((other) => other !== page)];
      first ??= listed;
      return listed;
    };
    // Playwright MCP's own tab list: the first pages, then each page Chrome
    // opened since, in the order it opened them, as `browser_tabs` lists it.
    const tabs = () => {
      const seen = first ?? [];
      return [
        ...seen,
        ...context.pages().filter((other) => !seen.includes(other)),
      ].filter((other) => !other.isClosed());
    };
    const newPage = async () => {
      const opened = await context.newPage();
      ownerPages.set(owner, opened);
      return opened;
    };
    const view = new Proxy(context, {
      get(target, property) {
        if (property === "pages") return pages;
        if (property === "newPage") return newPage;
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return {
      context: view,
      selected: (index) => {
        const selected = tabs()[index];
        if (selected && this.running === running) {
          ownerPages.set(owner, selected);
        }
      },
    };
  }

  /**
   * Forgets `owner`'s last page, as when its run ended: the page stays open,
   * free for the next owner that has none.
   */
  forget(owner: string) {
    this.running?.ownerPages.delete(owner);
  }

  /**
   * Shows Ajour's Chrome to the user, for Settings' Open Ajour's Chrome:
   * started when it isn't running, else its newest page is brought to the
   * front. It opens a page only when Chrome has none, so a run that drives
   * a page keeps it, and no second driver is made. Chrome then stays open
   * until the user closes that page or Ajour quits. `started` says whether
   * this call started Chrome.
   */
  async open(): Promise<{ started: boolean }> {
    const { running, started } = await this.start("user");
    running.opens += 1;
    const pages = running.context.pages().filter((page) => !page.isClosed());
    const page = pages.at(-1) ?? (await running.context.newPage());
    await page.bringToFront();
    if (!running.userPages.has(page)) {
      running.userPages.add(page);
      page.once("close", () => this.armIdle());
    }
    this.armIdle();
    return { started };
  }

  /**
   * Keeps Chrome from idling out while a client is allowed it, such as a
   * plugin run or a browser chat. The returned function lets go, once.
   */
  hold(): () => void {
    this.holds += 1;
    if (this.running) this.running.clients += 1;
    clearTimeout(this.idleTimer);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds -= 1;
      this.armIdle();
    };
  }

  /**
   * Counts an agent's tool call. Its client holds Chrome, so no idle wait
   * runs meanwhile; the wait starts once the last hold lets go.
   */
  touch() {
    if (this.running) this.running.toolCalls += 1;
  }

  /** Ajour quits: Chrome closes, and nothing starts it again. */
  async shutdown() {
    this.stopped = true;
    clearTimeout(this.idleTimer);
    await this.launching?.catch(() => undefined);
    await this.close("shutdown");
  }

  /**
   * The running Chrome, launched when there is none. A Chrome that Ajour is
   * closing is never handed out: the start waits for it to end, then
   * launches again. `started` is true only for the call that launched.
   */
  private async start(
    by: "agent" | "user",
  ): Promise<{ running: Running; started: boolean }> {
    for (;;) {
      if (this.stopped) throw new AjourChromeStoppedError();
      const { running } = this;
      if (!running) break;
      if (!running.closing) return { running, started: false };
      await running.closed;
    }
    if (this.launching)
      return { running: await this.launching, started: false };
    this.launching = this.launch(by).finally(() => {
      this.launching = null;
    });
    return { running: await this.launching, started: true };
  }

  private async launch(by: "agent" | "user"): Promise<Running> {
    const unit = this.options.events.start("agent.browser", {
      kind: "job",
      trigger: by === "user" ? "user" : "agent",
      detached: true,
    });
    unit.set({ agent_browser: { launched_by: by } });
    const startedAt = Date.now();
    let context: ChromeContext;
    try {
      context = await (this.options.launch ?? launchChrome)(
        this.options.profileDirectory,
      );
    } catch (error) {
      unit.fail(withoutContent(error), { reason: "launch_failed" }).end();
      throw new Error(
        "Ajour couldn't start Chrome. If Chrome is open with Ajour's profile from an earlier run, close it and try again.",
        { cause: error },
      );
    }
    unit.set({ agent_browser: { launch_ms: Date.now() - startedAt } });
    const running: Running = {
      context,
      unit,
      userPages: new Set(),
      ownerPages: new Map(),
      toolCalls: 0,
      opens: 0,
      clients: this.holds,
    };
    context.once("close", () => this.closed(running));
    // Quitting while Chrome started: it closes at once.
    if (this.stopped) {
      this.running = running;
      await this.close("shutdown");
      throw new AjourChromeStoppedError();
    }
    this.running = running;
    this.armIdle();
    return running;
  }

  /**
   * The owner's last page while it is open. Else a page that is no one's,
   * such as the blank page Chrome starts with or a finished run's, and
   * never one the user opened from Settings; else a new tab.
   */
  private async pageOf(running: Running, owner: string): Promise<ChromePage> {
    const { ownerPages, userPages, context } = running;
    for (const [key, page] of ownerPages) {
      if (page.isClosed()) ownerPages.delete(key);
    }
    const last = ownerPages.get(owner);
    if (last) return last;
    const taken = new Set([...ownerPages.values(), ...userPages]);
    const free = context
      .pages()
      .find((page) => !page.isClosed() && !taken.has(page));
    const page = free ?? (await context.newPage());
    ownerPages.set(owner, page);
    return page;
  }

  /** Whether a page the user opened from Settings is still open. */
  private userWindowOpen(running: Running) {
    return [...running.userPages].some((page) => !page.isClosed());
  }

  /**
   * Starts the idle wait, from now, when nothing keeps Chrome: no client
   * allowed it and no window the user opened.
   */
  private armIdle() {
    clearTimeout(this.idleTimer);
    const { running } = this;
    if (!running || this.stopped || this.holds > 0) return;
    if (this.userWindowOpen(running)) return;
    this.idleTimer = setTimeout(
      () => void this.close("idle"),
      this.options.idleMs ?? AJOUR_CHROME_IDLE_MS,
    );
    this.idleTimer.unref?.();
  }

  private close(reason: ChromeCloseReason): Promise<void> {
    const { running } = this;
    if (!running) return Promise.resolve();
    running.closing ??= reason;
    running.closed ??= (async () => {
      try {
        await running.context.close();
      } catch (error) {
        // Chrome that already ended: its close event ends the unit.
        running.unit.fail(withoutContent(error));
      }
      // A context that closed without its event still counts as closed.
      this.closed(running);
    })();
    return running.closed;
  }

  /** Chrome is gone: by Ajour's close, the user's, or on its own. */
  private closed(running: Running) {
    if (this.running !== running) return;
    this.running = null;
    clearTimeout(this.idleTimer);
    running.unit.set({
      agent_browser: {
        close_reason: running.closing ?? "browser_closed",
        tool_call_count: running.toolCalls,
        open_count: running.opens,
        client_count: running.clients,
      },
    });
    running.unit.end();
  }
}
