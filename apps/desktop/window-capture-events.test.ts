import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { noWindowSession, recordingEvents } from "./recording-events.ts";

const require = createRequire(import.meta.url);
const {
  createIpcListeners,
  refusedSender,
} = require("./electron/ipc-listeners.cjs");
const {
  WindowCaptureError,
  createWindowCapture,
  keysAfterOf,
} = require("./electron/window-capture.cjs");

/*
 * The `window_capture.capture` wide event as main.cjs records it, with the
 * registered handler run against a recording sink (#1046, ADR 0011): it
 * counts the keys pressed, before and after the capture, says why the keys
 * after failed, and never holds which.
 */

async function setUp(capture: (request: unknown) => Promise<unknown>) {
  const source = (
    await readFile(new URL("./electron/main.cjs", import.meta.url), "utf8")
  ).replace(/\r\n/g, "\n");
  const mainWindow = { webContents: { mainFrame: {} } };
  const { events, recorded } = recordingEvents();
  let invoke: (event: unknown, request: unknown) => Promise<unknown>;
  const context = vm.createContext({
    mainWindow,
    events,
    refusedSender,
    WindowCaptureError,
    keysAfterOf,
    windowCapture: { capture },
    ipc: createIpcListeners(
      {
        handle: (_channel: string, handler: typeof invoke) => {
          invoke = handler;
        },
      },
      { events, windowSession: noWindowSession },
    ),
  });
  const slice = (start: string, end: string) => {
    const startIndex = source.indexOf(start);
    const endIndex = source.indexOf(end, startIndex);
    expect(startIndex).toBeGreaterThanOrEqual(0);
    expect(endIndex).toBeGreaterThan(startIndex);
    return source.slice(startIndex, endIndex);
  };
  vm.runInContext(
    slice(
      "function assertActiveDesktopWindow(",
      "function assertDevelopmentBuild(",
    ) +
      slice('ipc.handle("ajour:capture-window"', "// How a scheduled run went"),
    context,
  );
  const event = {
    sender: mainWindow.webContents,
    senderFrame: mainWindow.webContents.mainFrame,
  };
  return { recorded, call: (request: unknown) => invoke!(event, request) };
}

const KEYS = ["Ctrl+2", "Ctrl+Shift+K"];

/**
 * Main's real capture on a faked system: on Windows PowerShell finds
 * Outlook's window 42, on macOS Outlook owns window 42; each key script
 * presses all its keys, and `getSources` answers what the test gives, or
 * rejects. `trusted` is macOS' Accessibility access.
 */
function realCapture(
  getSources: () => Promise<unknown[]>,
  { platform = "win32", trusted = true } = {},
) {
  return createWindowCapture({
    platform,
    desktopCapturer: { getSources },
    openPath: async () => "",
    execFile: async (
      file: string,
      _args: string[],
      options: { env: object },
    ) => ({
      stdout:
        "AJOUR_KEYS" in options.env
          ? '{"result":"pressed","pressed":1}'
          : file === "osascript"
            ? '{"42":"Microsoft Outlook"}'
            : '{"handle":42,"width":1200,"height":800,"restored":false}',
    }),
    idleState: () => "active",
    display: () => ({ width: 1920, height: 1080, scaleFactor: 1 }),
    ownSourceIds: () => [],
    ownProcessIds: () => [],
    readAllowedApps: async () => [],
    writeAllowedApps: async () => undefined,
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    env: {},
    accessibilityTrusted: () => trusted,
    sleep: async () => undefined,
    now: () => 0,
  }).capture;
}

const OUTLOOK = {
  window: "Calendar",
  app: "Outlook",
  keys: ["Ctrl+2"],
  keysAfter: ["Ctrl+1"],
};

describe("the window_capture.capture event", () => {
  it("counts the keys pressed on success, never which", async () => {
    const { recorded, call } = await setUp(async () => ({
      image: "data:image/png;base64,AAAA",
      width: 1200,
      height: 800,
      launched: false,
      restored: false,
      keys: 2,
    }));
    expect(await call({ window: "Calendar", keys: KEYS })).toEqual({
      image: "data:image/png;base64,AAAA",
    });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      name: "window_capture.capture",
      kind: "ipc",
      outcome: "ok",
      window_capture: { keys: 2, width: 1200, height: 800 },
    });
    const text = JSON.stringify(recorded);
    expect(text).not.toContain("Ctrl");
    expect(text).not.toContain("Calendar");
    expect(text).not.toContain("AAAA");
  });

  it("counts the keys pressed before a failure, with its reason, never which", async () => {
    const { recorded, call } = await setUp(async () => {
      throw new WindowCaptureError(
        "focus_lost",
        "The app's window lost focus",
        1,
      );
    });
    expect(await call({ window: "Calendar", keys: KEYS })).toEqual({
      failed: "The app's window lost focus",
    });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      name: "window_capture.capture",
      outcome: "refused",
      outcome_reason: "focus_lost",
      window_capture: { keys: 1 },
    });
    const text = JSON.stringify(recorded);
    expect(text).not.toContain("Ctrl");
    expect(text).not.toContain("Calendar");
  });

  it("counts the keys pressed after the capture, and why they failed, never which", async () => {
    const { recorded, call } = await setUp(async () => ({
      image: "data:image/png;base64,AAAA",
      width: 1200,
      height: 800,
      launched: false,
      restored: false,
      keys: 1,
      keysAfter: 0,
      keysAfterFailure: "focus_lost",
    }));
    // A failure of the keys after never fails the run.
    expect(
      await call({
        window: "Calendar",
        keys: ["Ctrl+2"],
        keysAfter: ["Ctrl+1"],
      }),
    ).toEqual({ image: "data:image/png;base64,AAAA" });
    expect(recorded[0]).toMatchObject({
      name: "window_capture.capture",
      outcome: "ok",
      window_capture: {
        keys: 1,
        keys_after: 0,
        keys_after_failure: "focus_lost",
      },
    });
    expect(recorded[0]!.outcome_reason).toBeUndefined();
    expect(JSON.stringify(recorded)).not.toContain("Ctrl");
  });

  it("counts the keys pressed after a failed capture beside its reason", async () => {
    const empty = {
      id: "window:42:0",
      name: "Mail - Outlook",
      thumbnail: { isEmpty: () => true },
    };
    const { recorded, call } = await setUp(realCapture(async () => [empty]));
    expect(await call(OUTLOOK)).toEqual({
      failed: "Couldn't find Outlook's window",
    });
    expect(recorded[0]).toMatchObject({
      outcome: "refused",
      outcome_reason: "not_found",
      window_capture: { keys_after: 1 },
    });
    expect(recorded[0]!.window_capture?.keys_after_failure).toBeUndefined();
  });

  it("counts the keys pressed after a capture that failed with a native error, then rethrows it", async () => {
    const { recorded, call } = await setUp(
      realCapture(async () => {
        throw new Error("desktopCapturer failed");
      }),
    );
    await expect(call(OUTLOOK)).rejects.toThrow("desktopCapturer failed");
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.outcome).toBe("error");
    expect(recorded[0]).toMatchObject({
      name: "window_capture.capture",
      window_capture: { keys_after: 1 },
    });
    expect(recorded[0]!.outcome).not.toBe("ok");
    expect(JSON.stringify(recorded)).not.toContain("Ctrl");
  });

  it("on a native error with a warning, records the error and answers a failure that carries the warning", async () => {
    const warning =
      "Ajour needs Accessibility access to press keys in Outlook. Turn on Ajour in System Settings › Privacy & Security › Accessibility";
    let looks = 0;
    const { recorded, call } = await setUp(
      realCapture(
        async () => {
          if (++looks === 1) {
            return [{ id: "window:42:0", name: "Calendar", thumbnail: {} }];
          }
          throw new Error("desktopCapturer failed");
        },
        { platform: "darwin", trusted: false },
      ),
    );
    // Not rethrown: the window would lose the warning with it.
    expect(
      await call({ window: "Calendar", app: "Outlook", keysAfter: ["Cmd+1"] }),
    ).toEqual({ failed: "Couldn't read Outlook's window", warning });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      name: "window_capture.capture",
      outcome: "error",
      window_capture: { keys_after: 0, keys_after_failure: "no_permission" },
    });
    expect(JSON.stringify(recorded)).toContain("desktopCapturer failed");
    expect(JSON.stringify(recorded)).not.toContain("Accessibility");
  });

  it("gives the window the warning of keys after the user can fix, beside the image or the failure", async () => {
    const warning =
      "Ajour needs Accessibility access to press keys in Outlook. Turn on Ajour in System Settings › Privacy & Security › Accessibility";
    const done = await setUp(async () => ({
      image: "data:image/png;base64,AAAA",
      width: 1200,
      height: 800,
      launched: false,
      restored: false,
      keys: 0,
      keysAfter: 0,
      keysAfterFailure: "no_permission",
      keysAfterWarning: warning,
    }));
    expect(await done.call(OUTLOOK)).toEqual({
      image: "data:image/png;base64,AAAA",
      warning,
    });
    expect(done.recorded[0]).toMatchObject({
      outcome: "ok",
      window_capture: { keys_after: 0, keys_after_failure: "no_permission" },
    });
    // The event holds the reason, never the words.
    expect(JSON.stringify(done.recorded)).not.toContain("Accessibility");

    // A capture that failed after the window was reached says both.
    let looks = 0;
    const failed = await setUp(
      realCapture(
        async () =>
          ++looks === 1
            ? [{ id: "window:42:0", name: "Calendar", thumbnail: {} }]
            : [],
        { platform: "darwin", trusted: false },
      ),
    );
    expect(
      await failed.call({
        window: "Calendar",
        app: "Outlook",
        keysAfter: ["Cmd+1"],
      }),
    ).toEqual({
      failed:
        "Couldn't find Outlook's window. If it's minimised, set Start it with so Ajour can bring it back",
      warning,
    });
    expect(failed.recorded[0]).toMatchObject({
      outcome: "refused",
      outcome_reason: "not_found",
      window_capture: { keys_after: 0, keys_after_failure: "no_permission" },
    });
    expect(JSON.stringify(failed.recorded)).not.toContain("Accessibility");
  });

  it("says nothing of keys after when the task has none", async () => {
    const { recorded, call } = await setUp(async () => ({
      image: "data:image/png;base64,AAAA",
      width: 1200,
      height: 800,
      launched: false,
      restored: false,
      keys: 0,
    }));
    await call({ window: "Calendar" });
    expect(recorded[0]!.window_capture).not.toHaveProperty("keys_after");
    expect(recorded[0]!.window_capture).not.toHaveProperty(
      "keys_after_failure",
    );
  });

  it("records no keys count for a failure before any press", async () => {
    const { recorded, call } = await setUp(async () => {
      throw new WindowCaptureError("not_found", "Couldn't find the window");
    });
    await call({ window: "Calendar" });
    expect(recorded[0]).toMatchObject({ outcome_reason: "not_found" });
    expect(recorded[0]!.window_capture?.keys).toBeUndefined();
  });
});
