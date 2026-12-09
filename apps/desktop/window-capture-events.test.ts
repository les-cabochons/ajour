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
const { WindowCaptureError } = require("./electron/window-capture.cjs");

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
    const { recorded, call } = await setUp(async () => {
      const error = new WindowCaptureError(
        "not_found",
        "Couldn't find Outlook's window",
        1,
      );
      Object.assign(error, { keysAfter: 1 });
      throw error;
    });
    expect(
      await call({
        window: "Calendar",
        keys: ["Ctrl+2"],
        keysAfter: ["Ctrl+1"],
      }),
    ).toEqual({ failed: "Couldn't find Outlook's window" });
    expect(recorded[0]).toMatchObject({
      outcome: "refused",
      outcome_reason: "not_found",
      window_capture: { keys: 1, keys_after: 1 },
    });
    expect(recorded[0]!.window_capture?.keys_after_failure).toBeUndefined();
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
