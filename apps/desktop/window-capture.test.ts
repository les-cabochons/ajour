import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const {
  CAPTURE_WIDTH_MAX,
  RESTORE_WINDOW_SCRIPT,
  WindowCaptureError,
  captureSize,
  createWindowCapture,
  parseCaptureRequest,
  restoreWindowCommand,
  windowMatches,
} = require("./electron/window-capture.cjs");

/*
 * A scheduled task reads a desktop app by capturing its window only
 * (#1025): main checks what the window asks, finds the window by its title,
 * restores it through a fixed PowerShell script that gets the user's words
 * only in its environment, and captures that one window.
 */

const OUTLOOK = "C:\\Program Files\\Microsoft Office\\OUTLOOK.EXE";

interface FakeSource {
  id: string;
  name: string;
  thumbnail: {
    isEmpty(): boolean;
    toDataURL(): string;
    getSize(): { width: number; height: number };
  };
  appIcon: null;
}

const source = (id: string, name: string, empty = false): FakeSource => ({
  id,
  name,
  thumbnail: {
    isEmpty: () => empty,
    toDataURL: () => `data:image/png;base64,${id}`,
    getSize: () => ({ width: 1200, height: 800 }),
  },
  appIcon: null,
});

function harness({
  platform = "win32",
  windows = [] as FakeSource[],
  afterLaunch = [] as FakeSource[],
  script = "{}" as string | (() => string),
  idle = "active",
  allowed = [] as string[],
  openFailure = "",
} = {}) {
  let clock = 0;
  let launched = false;
  const getSources = vi.fn(async () => (launched ? afterLaunch : windows));
  const execFile = vi.fn(async () => ({
    stdout: typeof script === "function" ? script() : script,
  }));
  const openPath = vi.fn(async () => {
    launched = true;
    return openFailure;
  });
  const writeAllowedApps = vi.fn(async () => undefined);
  const capture = createWindowCapture({
    platform,
    desktopCapturer: { getSources },
    openPath,
    execFile,
    idleState: () => idle,
    display: () => ({ width: 1920, height: 1080, scaleFactor: 1.5 }),
    ownSourceIds: () => ["window:1:0"],
    readAllowedApps: async () => allowed,
    writeAllowedApps,
    showOpenDialog: async () => ({ canceled: false, filePaths: [OUTLOOK] }),
    env: { PATH: "C:\\Windows" },
    sleep: async (ms: number) => {
      clock += ms;
    },
    now: () => clock,
  });
  return { capture, getSources, execFile, openPath, writeAllowedApps };
}

describe("what the window asks", () => {
  it("takes words the title holds, an app and an absolute app path", () => {
    expect(
      parseCaptureRequest({
        window: " Calendar ",
        app: "Outlook",
        launch: OUTLOOK,
      }),
    ).toEqual({ window: "Calendar", app: "Outlook", launch: OUTLOOK });
  });

  it("refuses anything else", () => {
    for (const bad of [
      null,
      "Calendar",
      [],
      {},
      { window: " " },
      { window: "x".repeat(121) },
      { window: "Calendar", app: "" },
      { window: "Calendar", launch: "outlook.exe" },
      { window: "Calendar", launch: 42 },
      { window: "Calendar", screen: true },
    ]) {
      expect(() => parseCaptureRequest(bad), JSON.stringify(bad)).toThrow(
        "Choose the window to read.",
      );
    }
  });
});

describe("which window matches", () => {
  it("needs the title's words, and the app in its title or as its program", () => {
    const request = { window: "calendar", app: "OUTLOOK" };
    expect(
      windowMatches({ title: "Calendar - alex@acme.com - Outlook" }, request),
    ).toBe(true);
    expect(
      windowMatches(
        { title: "Calendar - alex@acme.com", program: "outlook" },
        request,
      ),
    ).toBe(true);
    expect(windowMatches({ title: "Calendar - Thunderbird" }, request)).toBe(
      false,
    );
    expect(windowMatches({ title: "Inbox - Outlook" }, request)).toBe(false);
    expect(
      windowMatches({ title: "My calendar" }, { window: "Calendar" }),
    ).toBe(true);
  });
});

describe("the PowerShell that restores a minimised window", () => {
  it("runs a fixed script without a shell, the user's words only in its environment", () => {
    const words = "Calendar'; Remove-Item C:\\ -Recurse; '";
    const command = restoreWindowCommand(
      { window: words, app: "Outlook" },
      { PATH: "C:\\Windows" },
    );

    expect(command.file).toBe("powershell.exe");
    expect(command.options).toMatchObject({ shell: false, windowsHide: true });
    expect(command.options.env).toMatchObject({
      PATH: "C:\\Windows",
      AJOUR_CAPTURE_WINDOW: words,
      AJOUR_CAPTURE_APP: "Outlook",
    });
    expect(command.args.slice(0, -1)).toEqual([
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
    ]);
    // The encoded script is the fixed one, whatever the words.
    expect(
      Buffer.from(command.args.at(-1)!, "base64").toString("utf16le"),
    ).toBe(RESTORE_WINDOW_SCRIPT);
    expect(command.args.join(" ")).not.toContain("Calendar");
    expect(
      restoreWindowCommand({ window: "Calendar" }, {}).options.env
        .AJOUR_CAPTURE_APP,
    ).toBe("");
    // It restores (SW_RESTORE) only a minimised window, and clicks nothing.
    expect(RESTORE_WINDOW_SCRIPT).toContain("ShowWindow($handle, 9)");
    expect(RESTORE_WINDOW_SCRIPT).not.toMatch(/SendInput|mouse_event|keybd/i);
  });
});

describe("the capture's size", () => {
  it("is the window's own, the display's when unknown, never wider than 2560", () => {
    expect(
      captureSize(
        { width: 1200, height: 800 },
        { width: 1920, height: 1080, scaleFactor: 1 },
      ),
    ).toEqual({ width: 1200, height: 800 });
    expect(
      captureSize({}, { width: 1920, height: 1080, scaleFactor: 1.5 }),
    ).toEqual({ width: 2560, height: 1440 });
    expect(
      captureSize(
        { width: 5120, height: 1440 },
        { width: 1920, height: 1080, scaleFactor: 1 },
      ),
    ).toEqual({ width: CAPTURE_WIDTH_MAX, height: 720 });
  });
});

describe("a capture", () => {
  it("restores the matching window on Windows and captures only it, at its size", async () => {
    const { capture, getSources } = harness({
      script: JSON.stringify({
        handle: 42,
        width: 1200,
        height: 800,
        restored: true,
      }),
      windows: [
        source("window:7:0", "Calendar - Thunderbird"),
        source("window:42:0", "Calendar - Outlook"),
      ],
    });

    const result = await capture.capture({
      window: "Calendar",
      app: "Outlook",
    });

    expect(result).toMatchObject({
      image: "data:image/png;base64,window:42:0",
      restored: true,
      launched: false,
    });
    const options = getSources.mock.calls.at(-1)![0];
    expect(options).toEqual({
      types: ["window"],
      thumbnailSize: { width: 1200, height: 800 },
    });
  });

  it("fails as locked before it looks for any window", async () => {
    const { capture, execFile, getSources } = harness({ idle: "locked" });
    await expect(capture.capture({ window: "Calendar" })).rejects.toMatchObject(
      {
        reason: "locked",
        message: "Your screen was locked",
      },
    );
    expect(execFile).not.toHaveBeenCalled();
    expect(getSources).not.toHaveBeenCalled();
  });

  it("fails as locked once the lock screen's event said so", async () => {
    const { capture } = harness();
    capture.setLocked(true);
    await expect(
      capture.capture({ window: "Calendar" }),
    ).rejects.toBeInstanceOf(WindowCaptureError);
  });

  it("starts the app the user picked when no window matches, and waits for its window", async () => {
    let looks = 0;
    const { capture, openPath } = harness({
      allowed: [OUTLOOK],
      script: () =>
        ++looks < 4
          ? "{}"
          : JSON.stringify({ handle: 9, width: 900, height: 600 }),
      afterLaunch: [source("window:9:0", "Calendar - Outlook")],
    });

    const result = await capture.capture({
      window: "Calendar",
      app: "Outlook",
      launch: OUTLOOK,
    });

    expect(openPath).toHaveBeenCalledWith(OUTLOOK);
    expect(result).toMatchObject({ launched: true, image: expect.any(String) });
  });

  it("gives up 20 seconds after starting the app", async () => {
    const { capture } = harness({ allowed: [OUTLOOK] });
    await expect(
      capture.capture({ window: "Calendar", app: "Outlook", launch: OUTLOOK }),
    ).rejects.toMatchObject({
      reason: "not_found",
      message: "Couldn't find Outlook's window",
    });
  });

  it("starts no app the user didn't pick on this computer", async () => {
    const { capture, openPath } = harness({ allowed: [] });
    await expect(
      capture.capture({ window: "Calendar", launch: OUTLOOK }),
    ).rejects.toMatchObject({ reason: "launch_refused" });
    expect(openPath).not.toHaveBeenCalled();
  });

  it("fails without a match and nothing to start", async () => {
    const { capture } = harness({
      windows: [source("window:7:0", "Inbox - Outlook")],
    });
    await expect(capture.capture({ window: "Calendar" })).rejects.toMatchObject(
      {
        reason: "not_found",
        message: "Couldn't find Calendar's window",
      },
    );
  });

  it("finds a shown window by its title where there is no PowerShell", async () => {
    const { capture, execFile } = harness({
      platform: "linux",
      windows: [source("window:5:0", "Calendar — Evolution")],
    });
    const result = await capture.capture({ window: "calendar" });
    expect(execFile).not.toHaveBeenCalled();
    expect(result.image).toBe("data:image/png;base64,window:5:0");
  });

  it("lists the open windows' titles but Ajour's own, and keeps the app the user picks", async () => {
    const { capture, writeAllowedApps } = harness({
      windows: [
        source("window:1:0", "Ajour"),
        source("window:5:0", "Calendar"),
      ],
    });
    expect(await capture.listWindows()).toEqual([{ title: "Calendar" }]);
    expect(await capture.chooseApp(undefined)).toBe(OUTLOOK);
    expect(writeAllowedApps).toHaveBeenCalledWith([OUTLOOK]);
  });
});
