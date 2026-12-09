import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AjourEvent } from "../../../../packages/wide-events/catalog.ts";
import { createRecordingSink } from "../../../../packages/wide-events/sinks.ts";
import { createApiEvents } from "../events.ts";
import {
  AJOUR_CHROME_IDLE_MS,
  AjourChrome,
  AjourChromeStoppedError,
  type ChromeContext,
  type ChromePage,
} from "./ajour-chrome.ts";

/** A page of the fake Chrome, which records being brought to the front. */
class FakePage extends EventEmitter implements ChromePage {
  closed = false;
  fronted = 0;
  async bringToFront() {
    this.fronted += 1;
  }
  isClosed() {
    return this.closed;
  }
  /** The user closes the tab. */
  closeByUser() {
    this.closed = true;
    this.emit("close");
  }
}

/** Chrome as Playwright's persistent context gives it, with one blank page. */
class FakeChrome extends EventEmitter implements ChromeContext {
  readonly openPages: FakePage[] = [new FakePage()];
  closed = false;
  pages() {
    return this.openPages.filter((page) => !page.closed);
  }
  async newPage() {
    const page = new FakePage();
    this.openPages.push(page);
    return page;
  }
  async close() {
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

function setup(options: { idleMs?: number; fail?: Error } = {}) {
  const sink = createRecordingSink<AjourEvent>();
  const launched: FakeChrome[] = [];
  const profiles: string[] = [];
  const chrome = new AjourChrome({
    profileDirectory: "/data/agent-browser-profile",
    events: createApiEvents({ sink, userDataPath: "/data" }),
    ...(options.idleMs === undefined ? {} : { idleMs: options.idleMs }),
    launch: async (profile) => {
      profiles.push(profile);
      if (options.fail) throw options.fail;
      const context = new FakeChrome();
      launched.push(context);
      return context;
    },
  });
  stops.push(() => chrome.shutdown());
  const browserEvents = () =>
    sink.events.filter((event) => event.name === "agent.browser");
  return { chrome, launched, profiles, browserEvents };
}

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(stops.splice(0).map((stop) => stop()));
});

describe("AjourChrome", () => {
  it("starts one Chrome with Ajour's profile, however many callers ask at once (ADR 0032)", async () => {
    const { chrome, launched, profiles } = setup();
    const [first, second, third] = await Promise.all([
      chrome.context(),
      chrome.context(),
      chrome.context(),
    ]);
    expect(launched).toHaveLength(1);
    expect(profiles).toEqual(["/data/agent-browser-profile"]);
    expect(second).toBe(first);
    expect(third).toBe(first);
    // Settings' button shows that Chrome, never a second one.
    expect(await chrome.open()).toBe("shown");
    expect(launched).toHaveLength(1);
  });

  it("opens Chrome from Settings, showing the newest page and opening one only when there is none", async () => {
    const { chrome, launched } = setup();
    expect(await chrome.open()).toBe("launched");
    const context = launched[0]!;
    expect(context.openPages).toHaveLength(1);
    expect(context.openPages[0]!.fronted).toBe(1);

    // The agent's page stays as it is: the button only brings it up.
    const agentPage = await context.newPage();
    expect(await chrome.open()).toBe("shown");
    expect(agentPage.fronted).toBe(1);
    expect(context.openPages).toHaveLength(2);

    context.openPages.forEach((page) => page.closeByUser());
    await chrome.open();
    expect(context.openPages).toHaveLength(3);
    expect(context.openPages[2]!.fronted).toBe(1);
  });

  it("closes after the idle time with nobody holding it, and records why without a page's content", async () => {
    vi.useFakeTimers();
    const { chrome, launched, browserEvents } = setup();
    await chrome.context();
    chrome.touch();
    chrome.touch();
    await vi.advanceTimersByTimeAsync(AJOUR_CHROME_IDLE_MS - 1);
    expect(launched[0]!.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(launched[0]!.closed).toBe(true);
    expect(chrome.isOpen()).toBe(false);

    const [event] = browserEvents();
    expect(event).toMatchObject({
      name: "agent.browser",
      kind: "job",
      outcome: "ok",
      agent_browser: {
        launched_by: "agent",
        close_reason: "idle",
        tool_call_count: 2,
        open_count: 0,
      },
    });
    expect(JSON.stringify(event)).not.toContain("agent-browser-profile");
  });

  it("stays open while a run or chat holds it, and idles out from when the last lets go", async () => {
    vi.useFakeTimers();
    const { chrome, launched, browserEvents } = setup({ idleMs: 1000 });
    const run = chrome.hold();
    const chat = chrome.hold();
    await chrome.context();
    await vi.advanceTimersByTimeAsync(5000);
    expect(launched[0]!.closed).toBe(false);

    run();
    run();
    await vi.advanceTimersByTimeAsync(5000);
    expect(launched[0]!.closed).toBe(false);

    chat();
    await vi.advanceTimersByTimeAsync(999);
    expect(launched[0]!.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(launched[0]!.closed).toBe(true);
    expect(browserEvents()[0]!.agent_browser).toMatchObject({
      client_count: 2,
      close_reason: "idle",
    });
  });

  it("never idles out while a window the user opened is open", async () => {
    vi.useFakeTimers();
    const { chrome, launched, browserEvents } = setup({ idleMs: 1000 });
    await chrome.open();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(launched[0]!.closed).toBe(false);

    launched[0]!.openPages[0]!.closeByUser();
    await vi.advanceTimersByTimeAsync(1000);
    expect(launched[0]!.closed).toBe(true);
    expect(browserEvents()[0]!.agent_browser).toMatchObject({
      launched_by: "user",
      open_count: 1,
      close_reason: "idle",
    });
  });

  it("starts again after the user closed it", async () => {
    const { chrome, launched, browserEvents } = setup();
    await chrome.context();
    launched[0]!.quitByUser();
    expect(chrome.isOpen()).toBe(false);
    expect(browserEvents()[0]!.agent_browser!.close_reason).toBe(
      "browser_closed",
    );

    await chrome.context();
    expect(launched).toHaveLength(2);
  });

  it("closes when Ajour quits, and never starts again", async () => {
    const { chrome, launched, browserEvents } = setup();
    await chrome.context();
    await chrome.shutdown();
    expect(launched[0]!.closed).toBe(true);
    expect(browserEvents()[0]!.agent_browser!.close_reason).toBe("shutdown");
    await expect(chrome.context()).rejects.toBeInstanceOf(
      AjourChromeStoppedError,
    );
    await expect(chrome.open()).rejects.toBeInstanceOf(AjourChromeStoppedError);
    expect(launched).toHaveLength(1);
  });

  it("closes a Chrome that was still starting when Ajour quit", async () => {
    const { chrome, launched } = setup();
    const starting = chrome.context();
    await chrome.shutdown();
    await expect(starting).rejects.toBeInstanceOf(AjourChromeStoppedError);
    expect(launched[0]!.closed).toBe(true);
    expect(chrome.isOpen()).toBe(false);
  });

  it("says Chrome didn't start, records the failure, and tries again on the next call", async () => {
    const { chrome, profiles, browserEvents } = setup({
      fail: new Error("profile at C:\\Users\\someone\\x is in use"),
    });
    await expect(chrome.context()).rejects.toThrow(
      "Ajour couldn't start Chrome.",
    );
    expect(browserEvents()[0]).toMatchObject({
      outcome: "error",
      outcome_reason: "launch_failed",
    });
    await expect(chrome.open()).rejects.toThrow();
    expect(profiles).toHaveLength(2);
  });
});
