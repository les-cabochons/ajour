import { createRequire } from "node:module";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { parseScheduledKeys } from "../../packages/shared/scheduled-tasks";

const require = createRequire(import.meta.url);
const {
  CAPTURE_WIDTH_MAX,
  KEYS_SETTLE_MS,
  MAC_PRESS_KEYS_SCRIPT,
  PRESS_KEYS_SCRIPT,
  RESTORE_WINDOW_SCRIPT,
  WINDOWS_ALLOWED_CODES,
  WINDOW_OWNERS_SCRIPT,
  WindowCaptureError,
  captureSize,
  captureSupported,
  createWindowCapture,
  macKeyPresses,
  macPressKeysCommand,
  parseCaptureRequest,
  pressKeysCommand,
  restoreWindowCommand,
  windowMatches,
  windowsKeyCodes,
} = require("./electron/window-capture.cjs");

/*
 * A scheduled task reads a desktop app by capturing its window only
 * (#1025): main checks what the window asks, finds the window by its title,
 * restores it through a fixed PowerShell script that gets the user's words
 * only in its environment, and captures that one window.
 */

// An absolute path on the system the tests run on: main checks it with it.
const OUTLOOK =
  process.platform === "win32"
    ? "C:\\Program Files\\Microsoft Office\\OUTLOOK.EXE"
    : "/opt/office/OUTLOOK";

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
  idle = "active" as string | (() => string),
  allowed = [] as string[],
  openFailure = "",
  afterPolls = 1,
  /** What the owner script answers on macOS: window number to owner. */
  owners = {} as Record<string, string> | "fails",
  /** What the script that presses keys answers, on either system. */
  pressed = '{"result":"pressed","pressed":1}' as string | (() => string),
  /** Whether macOS lets Ajour press keys (Accessibility). */
  trusted = true,
} = {}) {
  let clock = 0;
  let launched = false;
  let polls = 0;
  const steps: string[] = [];
  const getSources = vi.fn(async () => {
    steps.push("sources");
    if (launched) polls += 1;
    return launched && polls >= afterPolls ? afterLaunch : windows;
  });
  const isKeys = (file: string, args: string[], options?: { env?: object }) =>
    file === "osascript"
      ? args[3] === MAC_PRESS_KEYS_SCRIPT
      : options?.env !== undefined && "AJOUR_KEYS" in options.env;
  const execFile = vi.fn(
    async (file: string, args: string[], options?: { env?: object }) => {
      if (isKeys(file, args, options)) {
        steps.push("keys");
        return { stdout: typeof pressed === "function" ? pressed() : pressed };
      }
      if (file === "osascript") {
        if (owners === "fails") throw new Error("osascript failed");
        return { stdout: JSON.stringify(owners) };
      }
      return { stdout: typeof script === "function" ? script() : script };
    },
  );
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
    idleState: typeof idle === "function" ? idle : () => idle,
    display: () => ({ width: 1920, height: 1080, scaleFactor: 1.5 }),
    ownSourceIds: () => ["window:1:0"],
    ownProcessIds: () => [100, 101],
    readAllowedApps: async () => allowed,
    writeAllowedApps,
    showOpenDialog: async () => ({ canceled: false, filePaths: [OUTLOOK] }),
    env: { PATH: "C:\\Windows" },
    accessibilityTrusted: () => trusted,
    sleep: async (ms: number) => {
      steps.push(`sleep ${ms}`);
      clock += ms;
    },
    now: () => clock,
  });
  return {
    capture,
    getSources,
    execFile,
    openPath,
    writeAllowedApps,
    elapsed: () => clock,
    steps,
    /** The calls of the script that presses keys. */
    keyCalls: () =>
      execFile.mock.calls.filter(([file, args, options]) =>
        isKeys(file, args, options),
      ),
  };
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

  it("skips Ajour's own processes, and falls back to the app's main window when no title holds the words", () => {
    const command = restoreWindowCommand(
      { window: "Calendar", app: "Outlook" },
      {},
      [100, 101],
    );
    expect(command.options.env.AJOUR_CAPTURE_SKIP).toBe("100,101");
    expect(RESTORE_WINDOW_SCRIPT).toContain("$skip -notcontains $_.Id");
    expect(RESTORE_WINDOW_SCRIPT).toMatch(
      /if \(\$null -eq \$found -and \$app -ne ''\)/,
    );
  });

  it.runIf(process.platform === "win32")(
    "runs on Windows, and answers nothing when no window matches",
    { timeout: 60_000 },
    async () => {
      const { execFile } = await import("node:child_process");
      const command = restoreWindowCommand(
        { window: "no window holds this 6f1f4fe0", app: "nor this 2d1a6ce3" },
        process.env,
        [process.pid],
      );
      const stdout = await new Promise<string>((resolve, reject) =>
        execFile(
          command.file,
          command.args,
          { ...command.options, timeout: 55_000 },
          (error, out) => (error ? reject(error) : resolve(String(out))),
        ),
      );
      expect(JSON.parse(stdout.trim())).toEqual({});
    },
  );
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

  it("starts the app the user picked when no window matches, waits for its window among the shown ones, and runs PowerShell once more to restore it", async () => {
    let looks = 0;
    const { capture, openPath, execFile } = harness({
      allowed: [OUTLOOK],
      script: () =>
        ++looks < 2
          ? "{}"
          : JSON.stringify({ handle: 9, width: 900, height: 600 }),
      afterLaunch: [source("window:9:0", "Calendar - Outlook")],
      afterPolls: 4,
    });

    const result = await capture.capture({
      window: "Calendar",
      app: "Outlook",
      launch: OUTLOOK,
    });

    expect(openPath).toHaveBeenCalledWith(OUTLOOK);
    expect(result).toMatchObject({
      launched: true,
      image: "data:image/png;base64,window:9:0",
    });
    // Once to look before starting it, once to restore what it showed: the
    // wait itself polls the window list only.
    expect(execFile).toHaveBeenCalledTimes(2);
  });

  it("gives up 20 seconds after starting the app, without PowerShell on each poll", async () => {
    const { capture, execFile, elapsed } = harness({ allowed: [OUTLOOK] });
    await expect(
      capture.capture({ window: "Calendar", app: "Outlook", launch: OUTLOOK }),
    ).rejects.toMatchObject({
      reason: "not_found",
      message: "Couldn't find Outlook's window",
    });
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(elapsed()).toBeLessThanOrEqual(20_000);
    expect(elapsed()).toBeGreaterThanOrEqual(19_000);
  });

  it("falls back to the app's window when no title holds the words, as Outlook on its mail", async () => {
    const { capture } = harness({
      platform: "darwin",
      owners: {
        "3": "Notes",
        "4": "Microsoft Outlook",
        "5": "Microsoft Outlook",
      },
      windows: [
        source("window:3:0", "Notes"),
        source("window:4:0", "Inbox - alex@acme.com - Outlook"),
      ],
    });
    expect(
      (await capture.capture({ window: "Calendar", app: "Outlook" })).image,
    ).toBe("data:image/png;base64,window:4:0");

    const both = harness({
      platform: "darwin",
      owners: { "4": "Microsoft Outlook", "5": "Microsoft Outlook" },
      windows: [
        source("window:4:0", "Inbox - Outlook"),
        source("window:5:0", "Calendar - Outlook"),
      ],
    });
    expect(
      (await both.capture.capture({ window: "Calendar", app: "Outlook" }))
        .image,
    ).toBe("data:image/png;base64,window:5:0");
  });

  it("outside Windows, where a title seldom names its app, takes the title's words before the app's other window", async () => {
    const { capture } = harness({
      platform: "darwin",
      owners: { "4": "Microsoft Outlook", "5": "Microsoft Outlook" },
      windows: [
        source("window:4:0", "Microsoft Outlook"),
        source("window:5:0", "Calendar"),
      ],
    });
    expect(
      (await capture.capture({ window: "Calendar", app: "Microsoft Outlook" }))
        .image,
    ).toBe("data:image/png;base64,window:5:0");

    // Windows names the program: a title alone isn't the app's window.
    const windows = harness({ windows: [source("window:5:0", "Calendar")] });
    await expect(
      windows.capture.capture({ window: "Calendar", app: "Outlook" }),
    ).rejects.toMatchObject({ reason: "not_found" });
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
      platform: "darwin",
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
    expect(await capture.chooseApp()).toBe(OUTLOOK);
    expect(writeAllowedApps).toHaveBeenCalledWith([OUTLOOK]);
  });
});

describe("what main starts or opens (ADR 0031)", () => {
  const MAC_OUTLOOK = "/Applications/Microsoft Outlook.app";

  it("on macOS, opens an app the user picked to bring its window back, and waits for it", async () => {
    const { capture, openPath, execFile } = harness({
      platform: "darwin",
      allowed: [MAC_OUTLOOK],
      owners: { "8": "Microsoft Outlook" },
      afterLaunch: [source("window:8:0", "Calendar")],
      afterPolls: 2,
    });

    const result = await capture.capture({
      window: "Calendar",
      app: "Microsoft Outlook",
      launch: MAC_OUTLOOK,
    });

    expect(openPath).toHaveBeenCalledWith(MAC_OUTLOOK);
    expect(
      execFile.mock.calls.filter(([file]) => file !== "osascript"),
    ).toEqual([]);
    expect(result.image).toBe("data:image/png;base64,window:8:0");
  });

  it("never opens a path the user didn't pick, on any system", async () => {
    for (const platform of ["darwin", "win32"] as const) {
      const { capture, openPath, execFile } = harness({
        platform,
        allowed: ["/Applications/Calculator.app"],
      });
      await expect(
        capture.capture({
          window: "Calendar",
          app: "Microsoft Outlook",
          launch: MAC_OUTLOOK,
        }),
      ).rejects.toMatchObject({ reason: "launch_refused" });
      expect(openPath).not.toHaveBeenCalled();
      expect(
        execFile.mock.calls.filter(
          ([file]) => file !== "powershell.exe" && file !== "osascript",
        ),
      ).toEqual([]);
    }
  });

  it("on macOS, never opens an app by the name the task holds, found or not", async () => {
    const shown = harness({
      platform: "darwin",
      owners: { "8": "Microsoft Outlook" },
      windows: [source("window:8:0", "Calendar - Microsoft Outlook")],
    });
    await shown.capture.capture({
      window: "Calendar",
      app: "Microsoft Outlook",
    });
    expect(
      shown.execFile.mock.calls.filter(([file]) => file !== "osascript"),
    ).toEqual([]);
    expect(shown.openPath).not.toHaveBeenCalled();

    const missing = harness({ platform: "darwin" });
    await expect(
      missing.capture.capture({ window: "Calendar", app: "Microsoft Outlook" }),
    ).rejects.toMatchObject({
      reason: "not_found",
      message:
        "Couldn't find Microsoft Outlook's window. If it's minimised, set Start it with so Ajour can bring it back",
    });
    expect(
      missing.execFile.mock.calls.filter(([file]) => file !== "osascript"),
    ).toEqual([]);
    expect(missing.openPath).not.toHaveBeenCalled();
  });
});

describe("never another app's window", () => {
  const thunderbird = [
    source("window:7:0", "Calendar - Thunderbird"),
    source("window:9:0", "Inbox - Outlook"),
  ];

  it("on macOS, reads the window the named app owns, not another app's with the words", async () => {
    const { capture } = harness({
      platform: "darwin",
      owners: { "7": "Thunderbird", "9": "Microsoft Outlook" },
      windows: thunderbird,
    });
    const result = await capture.capture({
      window: "Calendar",
      app: "Outlook",
    });
    expect(result.image).toBe("data:image/png;base64,window:9:0");
  });

  it("on macOS, with the app closed, never sends Thunderbird's window, and starts the app the user picked instead", async () => {
    const closed = harness({
      platform: "darwin",
      owners: { "7": "Thunderbird" },
      windows: [source("window:7:0", "Calendar - Thunderbird")],
    });
    await expect(
      closed.capture.capture({ window: "Calendar", app: "Outlook" }),
    ).rejects.toMatchObject({ reason: "not_found" });

    const MAC = "/Applications/Microsoft Outlook.app";
    const launching = harness({
      platform: "darwin",
      allowed: [MAC],
      owners: { "7": "Thunderbird", "8": "Microsoft Outlook" },
      windows: [source("window:7:0", "Calendar - Thunderbird")],
      afterLaunch: [
        source("window:7:0", "Calendar - Thunderbird"),
        source("window:8:0", "Calendar"),
      ],
    });
    const result = await launching.capture.capture({
      window: "Calendar",
      app: "Outlook",
      launch: MAC,
    });
    expect(launching.openPath).toHaveBeenCalledWith(MAC);
    expect(result.image).toBe("data:image/png;base64,window:8:0");
  });

  it("on macOS, fails the run when the owners can't be read, or a window has none", async () => {
    const fails = harness({
      platform: "darwin",
      owners: "fails",
      windows: thunderbird,
    });
    await expect(
      fails.capture.capture({ window: "Calendar", app: "Outlook" }),
    ).rejects.toMatchObject({ reason: "unverified" });

    const unknown = harness({
      platform: "darwin",
      owners: {},
      windows: thunderbird,
    });
    await expect(
      unknown.capture.capture({ window: "Calendar", app: "Outlook" }),
    ).rejects.toMatchObject({ reason: "not_found" });
  });

  it("runs the owner script with no shell and none of the task's words", async () => {
    const { capture, execFile } = harness({
      platform: "darwin",
      owners: { "9": "Microsoft Outlook" },
      windows: thunderbird,
    });
    await capture
      .capture({ window: "Calendar'; rm -rf /; '", app: "Outlook" })
      .catch(() => undefined);
    const call = execFile.mock.calls.find(([file]) => file === "osascript")!;
    expect(call[1]).toEqual(["-l", "JavaScript", "-e", WINDOW_OWNERS_SCRIPT]);
    expect(call[2]).toMatchObject({ shell: false });
    expect(WINDOW_OWNERS_SCRIPT).not.toContain("rm -rf");
  });

  it("on Windows, a title alone never makes another program's window the app's", async () => {
    const { capture } = harness({
      windows: [source("window:7:0", "Calendar - Thunderbird")],
    });
    await expect(
      capture.capture({ window: "Calendar", app: "Outlook" }),
    ).rejects.toMatchObject({ reason: "not_found" });
  });
});

describe("the keys a task presses first (#1046)", () => {
  const outlook = JSON.stringify({
    handle: 42,
    width: 1200,
    height: 800,
    restored: false,
  });
  const outlookWindow = [source("window:42:0", "Mail - Outlook")];

  it("takes presses in their one form only, at most 5, and Cmd only on macOS", () => {
    const request = { window: "Calendar", app: "Outlook" };
    expect(
      parseCaptureRequest({ ...request, keys: ["Ctrl+2", "Tab"] }, "win32"),
    ).toEqual({ ...request, keys: ["Ctrl+2", "Tab"] });
    expect(
      parseCaptureRequest({ ...request, keys: ["Cmd+2"] }, "darwin").keys,
    ).toEqual(["Cmd+2"]);
    for (const keys of [
      [],
      "Ctrl+2",
      ["ctrl+2"],
      ["Enter"],
      ["Ctrl+Delete"],
      ["Backspace"],
      ["2+Ctrl"],
      ["Shift+Ctrl+2"],
      ["Ctrl+2", "1", "2", "3", "4", "5"],
      [2],
      ["Cmd+2"],
    ]) {
      expect(
        () => parseCaptureRequest({ ...request, keys }, "win32"),
        JSON.stringify(keys),
      ).toThrow(WindowCaptureError);
    }
  });

  it("reads every press Settings saves, and refuses what Settings refuses", () => {
    const typed = [
      "ctrl+2",
      "shift+ctrl+a",
      "alt+f4",
      "page up",
      "esc",
      "tab",
      "Home End Left Right Up",
      "Down F12 0 z",
      "ctrl+shift+alt+pagedown",
    ];
    for (const text of typed) {
      const read = parseScheduledKeys(text);
      if ("error" in read) throw new Error(read.error);
      expect(
        parseCaptureRequest({ window: "Calendar", keys: read.keys }, "win32")
          .keys,
        text,
      ).toEqual(read.keys);
    }
    for (const press of ["Enter", "Ctrl+Return", "Delete", "Backspace"]) {
      expect("error" in parseScheduledKeys(press)).toBe(true);
      expect(() =>
        parseCaptureRequest({ window: "Calendar", keys: [press] }, "darwin"),
      ).toThrow(WindowCaptureError);
    }
  });

  it("names each press by Windows' virtual key codes, modifiers first", () => {
    expect(windowsKeyCodes("Ctrl+2")).toEqual([0x11, 0x32]);
    expect(windowsKeyCodes("Ctrl+Alt+Shift+A")).toEqual([
      0x11, 0x12, 0x10, 0x41,
    ]);
    expect(windowsKeyCodes("F12")).toEqual([0x7b]);
    expect(windowsKeyCodes("PageDown")).toEqual([0x22]);
    expect(windowsKeyCodes("Escape")).toEqual([0x1b]);
  });

  it("names each press for System Events on macOS", () => {
    expect(macKeyPresses(["Cmd+2", "Ctrl+Alt+Shift+A", "F1", "Tab"])).toEqual([
      { key: "2", using: ["command down"] },
      {
        key: "a",
        using: ["control down", "option down", "shift down"],
      },
      { code: 122, using: [] },
      { code: 48, using: [] },
    ]);
  });

  it("on Windows, presses them through a fixed PowerShell script with no shell, the keys and window only in its environment", () => {
    const command = pressKeysCommand(42, ["Ctrl+2", "Tab"], {
      PATH: "C:\\Windows",
    });
    expect(command.file).toBe("powershell.exe");
    expect(command.options).toMatchObject({ shell: false, windowsHide: true });
    expect(command.options.env).toMatchObject({
      PATH: "C:\\Windows",
      AJOUR_KEYS_WINDOW: "42",
      AJOUR_KEYS: "17,50;9",
    });
    expect(
      Buffer.from(command.args.at(-1)!, "base64").toString("utf16le"),
    ).toBe(PRESS_KEYS_SCRIPT);
    // Right before each press, the window must still be the one in front.
    const loop = PRESS_KEYS_SCRIPT.slice(
      PRESS_KEYS_SCRIPT.indexOf("foreach ($codes in $presses)"),
    );
    expect(loop.indexOf("GetForegroundWindow() -ne $handle")).toBeGreaterThan(
      0,
    );
    expect(loop.indexOf("GetForegroundWindow() -ne $handle")).toBeLessThan(
      loop.indexOf("[AjourKeys]::Press("),
    );
    expect(loop).toContain("focus_lost");
    expect(PRESS_KEYS_SCRIPT).not.toMatch(
      /mouse_event|SendKeys|\$env:(?!AJOUR_KEYS)/,
    );
  });

  it.runIf(process.platform === "win32")(
    "runs on Windows, and answers that a window that isn't there is gone",
    { timeout: 60_000 },
    async () => {
      const { execFile } = await import("node:child_process");
      const command = pressKeysCommand(1, ["Ctrl+2"], process.env);
      const stdout = await new Promise<string>((resolve, reject) =>
        execFile(
          command.file,
          command.args,
          { ...command.options, timeout: 55_000 },
          (error, out) => (error ? reject(error) : resolve(String(out))),
        ),
      );
      expect(JSON.parse(stdout.trim())).toEqual({ result: "gone", pressed: 0 });
    },
  );

  it("on Windows, presses them in the window it found, waits 1.5 s, then captures it", async () => {
    const { capture, steps, keyCalls } = harness({
      script: outlook,
      windows: outlookWindow,
      pressed: '{"result":"pressed","pressed":2}',
    });

    const result = await capture.capture({
      window: "Calendar",
      app: "Outlook",
      keys: ["Ctrl+2", "Tab"],
    });

    expect(result).toMatchObject({
      image: "data:image/png;base64,window:42:0",
      keys: 2,
    });
    expect(keyCalls()).toHaveLength(1);
    expect(keyCalls()[0]![2].env).toMatchObject({
      AJOUR_KEYS_WINDOW: "42",
      AJOUR_KEYS: "17,50;9",
    });
    expect(KEYS_SETTLE_MS).toBe(1500);
    expect(steps.slice(steps.indexOf("keys"))).toEqual([
      "keys",
      "sleep 1500",
      "sources",
    ]);
  });

  it("on Windows, takes the handle of a window found among the shown ones", async () => {
    const { capture, keyCalls } = harness({
      windows: [source("window:77:0", "Calendar - Outlook")],
    });
    await capture.capture({ window: "Calendar", keys: ["Ctrl+2"] });
    expect(keyCalls()[0]![2].env).toMatchObject({ AJOUR_KEYS_WINDOW: "77" });
  });

  it("fails the run when the window lost focus, and captures nothing", async () => {
    const { capture, steps } = harness({
      script: outlook,
      windows: outlookWindow,
      pressed: '{"result":"focus_lost","pressed":1}',
    });
    const failure = await capture
      .capture({ window: "Calendar", keys: ["Ctrl+2", "Tab"] })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(WindowCaptureError);
    expect(failure).toMatchObject({
      reason: "focus_lost",
      message: "The app's window lost focus",
      keys: 1,
    });
    expect(steps.slice(steps.indexOf("keys"))).toEqual(["keys"]);
  });

  it("fails the run when the keys couldn't be pressed", async () => {
    for (const pressed of [
      '{"result":"failed","pressed":0}',
      "not json",
      () => {
        throw new Error("PowerShell couldn't run");
      },
    ]) {
      const { capture } = harness({
        script: outlook,
        windows: outlookWindow,
        pressed,
      });
      await expect(
        capture.capture({
          window: "Calendar",
          app: "Outlook",
          keys: ["Ctrl+2"],
        }),
      ).rejects.toMatchObject({
        reason: "keys_failed",
        message: "Couldn't press the keys in Outlook's window",
      });
    }
  });

  it("presses nothing behind a lock: the lock is checked right before the keys", async () => {
    let looks = 0;
    const { capture, keyCalls } = harness({
      script: outlook,
      windows: outlookWindow,
      // Unlocked for the search, locked once the window settled.
      idle: () => (++looks > 1 ? "locked" : "active"),
    });
    await expect(
      capture.capture({ window: "Calendar", keys: ["Ctrl+2"] }),
    ).rejects.toMatchObject({ reason: "locked" });
    expect(keyCalls()).toEqual([]);
  });

  it("refuses keys it can't press before looking for any window", async () => {
    const { capture, execFile, getSources } = harness();
    await expect(
      capture.capture({ window: "Calendar", keys: ["Enter"] }),
    ).rejects.toMatchObject({ reason: "invalid_keys" });
    expect(execFile).not.toHaveBeenCalled();
    expect(getSources).not.toHaveBeenCalled();
  });

  it("without keys, runs no key script and captures after the window settles", async () => {
    const { capture, keyCalls, steps } = harness({
      script: outlook,
      windows: outlookWindow,
    });
    const result = await capture.capture({ window: "Calendar" });
    expect(keyCalls()).toEqual([]);
    expect(result.keys).toBe(0);
    expect(steps).not.toContain("sleep 1500");
  });

  it("on macOS, asks for Accessibility before anything is pressed", async () => {
    const { capture, keyCalls } = harness({
      platform: "darwin",
      trusted: false,
      owners: { "8": "Microsoft Outlook" },
      windows: [source("window:8:0", "Calendar")],
    });
    await expect(
      capture.capture({
        window: "Calendar",
        app: "Outlook",
        keys: ["Cmd+2"],
      }),
    ).rejects.toMatchObject({
      reason: "no_permission",
      message:
        "Ajour needs Accessibility access to press keys in Outlook. Turn on Ajour in System Settings › Privacy & Security › Accessibility",
    });
    expect(keyCalls()).toEqual([]);
  });

  it("on macOS, presses them through System Events in the app's window, with no task text in the script", async () => {
    const { capture, keyCalls } = harness({
      platform: "darwin",
      owners: { "8": "Microsoft Outlook" },
      windows: [source("window:8:0", "Microsoft Outlook")],
    });
    const result = await capture.capture({
      window: "Calendar'; do shell script \"rm -rf ~\"; '",
      app: "Outlook",
      keys: ["Cmd+2"],
    });
    expect(result.image).toBe("data:image/png;base64,window:8:0");
    const [file, args, options] = keyCalls()[0]!;
    expect(file).toBe("osascript");
    expect(args).toEqual(["-l", "JavaScript", "-e", MAC_PRESS_KEYS_SCRIPT]);
    expect(options).toMatchObject({ shell: false });
    expect(options.env).toMatchObject({
      AJOUR_KEYS_WINDOW: "8",
      AJOUR_KEYS: JSON.stringify([{ key: "2", using: ["command down"] }]),
    });
    expect(MAC_PRESS_KEYS_SCRIPT).not.toContain("rm -rf");
    expect(MAC_PRESS_KEYS_SCRIPT).toContain("Application('System Events')");
    // Right before each press, the window must still be the one in front.
    const loop = MAC_PRESS_KEYS_SCRIPT.slice(
      MAC_PRESS_KEYS_SCRIPT.indexOf("for (const press of presses)"),
    );
    expect(loop.indexOf("inFront()")).toBeGreaterThan(0);
    expect(loop.indexOf("inFront()")).toBeLessThan(loop.indexOf("keystroke"));
  });

  it("on macOS, says so when the system refuses the keys", async () => {
    for (const [answer, message] of [
      [
        "denied",
        "Ajour needs Accessibility access to press keys in Outlook. Turn on Ajour in System Settings › Privacy & Security › Accessibility",
      ],
      [
        "automation_denied",
        "Ajour needs to control System Events to press keys in Outlook. Turn it on in System Settings › Privacy & Security › Automation",
      ],
    ]) {
      const { capture } = harness({
        platform: "darwin",
        owners: { "8": "Microsoft Outlook" },
        windows: [source("window:8:0", "Calendar")],
        pressed: JSON.stringify({ result: answer, pressed: 0 }),
      });
      await expect(
        capture.capture({
          window: "Calendar",
          app: "Outlook",
          keys: ["Cmd+2"],
        }),
      ).rejects.toMatchObject({ reason: "no_permission", message });
    }
  });
});

describe("the screen's lock", () => {
  it("discards the image when the screen locks during the last window query", async () => {
    const lockDuring = harnessLockingDuringCapture();
    await expect(
      lockDuring.capture.capture({ window: "Calendar" }),
    ).rejects.toMatchObject({
      reason: "locked",
      message: "Your screen was locked",
    });
  });

  it("fails the run when the lock state can't be read on Windows or macOS", async () => {
    for (const platform of ["win32", "darwin"]) {
      for (const idle of [
        () => "unknown",
        () => {
          throw new Error("no power monitor");
        },
      ]) {
        const { capture, getSources } = harness({ platform, idle });
        await expect(
          capture.capture({ window: "Calendar" }),
        ).rejects.toMatchObject({ reason: "unverified" });
        expect(getSources).not.toHaveBeenCalled();
      }
    }
  });

  it("is unavailable on Linux, where no lock is seen: nothing is listed, chosen or captured", async () => {
    const { capture, getSources } = harness({
      platform: "linux",
      windows: [source("window:5:0", "Calendar")],
    });
    for (const call of [
      () => capture.capture({ window: "Calendar" }),
      () => capture.listWindows(),
      () => capture.chooseApp(),
    ]) {
      await expect(call()).rejects.toMatchObject({
        reason: "unsupported_system",
      });
    }
    expect(getSources).not.toHaveBeenCalled();
    expect(captureSupported("linux")).toBe(false);
    expect(captureSupported("win32")).toBe(true);
    expect(captureSupported("darwin")).toBe(true);
  });
});

/** A window whose screen locks while the last getSources is answering. */
function harnessLockingDuringCapture() {
  let locked = false;
  let sourceCalls = 0;
  const capture = createWindowCapture({
    platform: "win32",
    desktopCapturer: {
      getSources: async () => {
        sourceCalls += 1;
        // The look for the window (1), then the capture itself (2).
        if (sourceCalls === 2) locked = true;
        return [source("window:5:0", "Calendar")];
      },
    },
    openPath: async () => "",
    execFile: async () => ({ stdout: "{}" }),
    idleState: () => (locked ? "locked" : "active"),
    display: () => ({ width: 1920, height: 1080, scaleFactor: 1 }),
    ownSourceIds: () => [],
    ownProcessIds: () => [],
    readAllowedApps: async () => [],
    writeAllowedApps: async () => undefined,
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    sleep: async () => undefined,
    now: () => 0,
  });
  return { capture };
}

describe("the scripts check the keys again (#1046)", () => {
  it("allow only letters, digits, F1 to F12, arrows, Home, End, PageUp, PageDown, Tab, Escape and the modifiers on Windows", () => {
    const allowed = new Set<number>(WINDOWS_ALLOWED_CODES);
    expect(allowed.size).toBe(
      3 + 1 + 1 + 8 + 10 + 26 + 12, // modifiers, Tab, Escape, navigation, digits, letters, F keys
    );
    for (const press of ["Ctrl+Alt+Shift+A", "Z", "0", "F12", "PageDown"]) {
      expect(
        windowsKeyCodes(press).every((code: number) => allowed.has(code)),
      ).toBe(true);
    }
    // Enter, Backspace, Delete, Space, and codes the old 1 to 254 check took.
    for (const code of [0x0d, 0x08, 0x2e, 0x20, 0x1b + 1, 254, 1]) {
      expect(allowed.has(code)).toBe(false);
    }
    expect(PRESS_KEYS_SCRIPT).toContain("$allowed -notcontains");
    expect(PRESS_KEYS_SCRIPT).not.toContain("-gt 254");
    // Fixed: no task text, whatever the keys.
    const command = pressKeysCommand(7, ["Ctrl+2"], {});
    expect(
      Buffer.from(command.args.at(-1)!, "base64").toString("utf16le"),
    ).toBe(PRESS_KEYS_SCRIPT);
  });

  it.runIf(process.platform === "win32")(
    "refuse Enter, Delete and Backspace in the Windows script itself, before any window is looked at",
    { timeout: 120_000 },
    async () => {
      const { execFile } = await import("node:child_process");
      const run = (codes: string) => {
        const command = pressKeysCommand(1, ["Ctrl+2"], process.env);
        return new Promise<string>((resolve, reject) =>
          execFile(
            command.file,
            command.args,
            {
              ...command.options,
              env: { ...command.options.env, AJOUR_KEYS: codes },
              timeout: 55_000,
            },
            (error, out) => (error ? reject(error) : resolve(String(out))),
          ),
        );
      };
      for (const codes of ["13", "17,13", "8", "46", "50;13", "255"]) {
        await expect(run(codes)).rejects.toThrow();
      }
      // A press it allows still reaches the window check.
      expect(JSON.parse((await run("17,50")).trim())).toEqual({
        result: "gone",
        pressed: 0,
      });
    },
  );

  /** Runs the macOS script with System Events' calls faked: no window is on screen. */
  const runMac = (presses: unknown) => {
    const command = macPressKeysCommand(
      5,
      ["Cmd+2"],
      {} as Record<string, string>,
    );
    const env: Record<string, string> = {
      ...command.options.env,
      AJOUR_KEYS: JSON.stringify(presses),
    };
    const context = vm.createContext({
      ObjC: {
        import: () => undefined,
        unwrap: (value: unknown) => value,
        deepUnwrap: () => [],
        castRefToObject: (value: unknown) => value,
      },
      $: {
        NSProcessInfo: {
          processInfo: { environment: { objectForKey: (n: string) => env[n] } },
        },
        CGWindowListCopyWindowInfo: () => ({}),
      },
      Application: () => {
        throw new Error("System Events must not be reached.");
      },
      delay: () => undefined,
    });
    return JSON.parse(vm.runInContext(command.args[3], context) as string);
  };

  it("allow only the key codes and characters the parser allows on macOS", () => {
    const allowed = macKeyPresses(["F5", "Tab", "Escape", "PageDown", "Up"]);
    expect(runMac(allowed)).toEqual({ result: "gone", pressed: 0 });
    expect(runMac(macKeyPresses(["Ctrl+Alt+Shift+Cmd+a"]))).toEqual({
      result: "gone",
      pressed: 0,
    });
    // Return 36, Keypad Enter 76, Delete 51, Forward Delete 117, Space 49:
    // all below 128, none allowed.
    for (const code of [36, 76, 51, 117, 49, 0, 127, 128]) {
      expect(runMac([{ code, using: [] }])).toEqual({
        result: "failed",
        pressed: 0,
      });
    }
    for (const key of [
      String.fromCharCode(10),
      String.fromCharCode(8),
      " ",
      "A",
      "ab",
    ]) {
      expect(runMac([{ key, using: [] }])).toEqual({
        result: "failed",
        pressed: 0,
      });
    }
    expect(runMac([{ code: 122, using: ["fn down"] }])).toEqual({
      result: "failed",
      pressed: 0,
    });
    expect(MAC_PRESS_KEYS_SCRIPT).not.toContain("press.code < 128");
  });

  it("builds the macOS command as the Windows one is: fixed script, no shell, the keys only in the environment", () => {
    const command = macPressKeysCommand(8, ["Cmd+2"], { PATH: "/usr/bin" });
    expect(command.file).toBe("osascript");
    expect(command.args).toEqual([
      "-l",
      "JavaScript",
      "-e",
      MAC_PRESS_KEYS_SCRIPT,
    ]);
    expect(command.options).toMatchObject({ shell: false, timeout: 15_000 });
    expect(command.options.env).toEqual({
      PATH: "/usr/bin",
      AJOUR_KEYS_WINDOW: "8",
      AJOUR_KEYS: JSON.stringify([{ key: "2", using: ["command down"] }]),
    });
  });
});
