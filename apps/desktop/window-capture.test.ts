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
  keysAfterOf,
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
    // Each press checks the window in front right before its one SendInput
    // call and right after it, with nothing to wait on between them, and
    // lets go of what a partial or failed call left down.
    const press = PRESS_KEYS_SCRIPT.slice(
      PRESS_KEYS_SCRIPT.indexOf("public static string PressIn"),
      PRESS_KEYS_SCRIPT.indexOf("static void Release"),
    );
    const order = [
      "!AppInFront(window)",
      "sent = Send(inputs)",
      "finally",
      "Release(codes, sent)",
      "AppInFront(window) ?",
    ].map((step) => press.indexOf(step));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(press.match(/Send\(/g)).toHaveLength(1);
    const loop = PRESS_KEYS_SCRIPT.slice(
      PRESS_KEYS_SCRIPT.indexOf("foreach ($codes in $presses)"),
    );
    expect(loop).toContain("[AjourKeys]::PressIn($handle, $codes)");
    expect(loop).toContain("focus_lost");
    expect(PRESS_KEYS_SCRIPT).not.toContain("GetForegroundWindow() -ne");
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
      .capture({ window: "Calendar", app: "Outlook", keys: ["Ctrl+2", "Tab"] })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(WindowCaptureError);
    expect(failure).toMatchObject({
      reason: "focus_lost",
      message:
        "Another window came in front while Ajour pressed the keys in Outlook",
      keys: 1,
    });
    expect(steps.slice(steps.indexOf("keys"))).toEqual(["keys"]);
  });

  it("fails the run, saying so, when the window never came in front to press its keys (#1061)", async () => {
    const { capture, steps } = harness({
      script: outlook,
      windows: outlookWindow,
      pressed: '{"result":"not_in_front","pressed":0}',
    });
    const failure = await capture
      .capture({ window: "Calendar", app: "Outlook", keys: ["Ctrl+2"] })
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({
      reason: "not_in_front",
      message:
        "Ajour couldn't bring Outlook's window in front to press its keys",
      keys: 0,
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
    // To the window owner's process only, never through System Events.
    expect(MAC_PRESS_KEYS_SCRIPT).toContain("$.CGEventPostToPid(pid, event)");
    expect(MAC_PRESS_KEYS_SCRIPT).not.toMatch(/System Events|CGEventPost\(/);
    // Right before each press, the window must still be the one in front.
    const loop = MAC_PRESS_KEYS_SCRIPT.slice(
      MAC_PRESS_KEYS_SCRIPT.indexOf("for (const key of keys)"),
    );
    expect(loop.indexOf("inFront()")).toBeGreaterThan(0);
    expect(loop.indexOf("inFront()")).toBeLessThan(
      loop.indexOf("post(key, true)"),
    );
  });
});

describe("the keys a task presses after the capture (#1046)", () => {
  const outlook = JSON.stringify({
    handle: 42,
    width: 1200,
    height: 800,
    restored: false,
  });
  const outlookWindow = [source("window:42:0", "Mail - Outlook")];
  /** The key script's answers, the first keys' then the keys after's. */
  const answers = (...each: Array<string | (() => string)>) => {
    let call = 0;
    return () => {
      const next = each[Math.min(call, each.length - 1)]!;
      call += 1;
      return typeof next === "function" ? next() : next;
    };
  };
  const PRESSED = '{"result":"pressed","pressed":1}';
  const request = {
    window: "Calendar",
    app: "Outlook",
    keys: ["Ctrl+2"],
    keysAfter: ["Ctrl+1"],
  };

  it("takes them in their one form only, at most 5, as the first keys", () => {
    expect(
      parseCaptureRequest(
        { window: "Calendar", keys: ["Ctrl+2"], keysAfter: ["Ctrl+1", "Tab"] },
        "win32",
      ),
    ).toEqual({
      window: "Calendar",
      keys: ["Ctrl+2"],
      keysAfter: ["Ctrl+1", "Tab"],
    });
    expect(
      parseCaptureRequest(
        { window: "Calendar", keysAfter: ["Escape"] },
        "win32",
      ),
    ).toEqual({ window: "Calendar", keysAfter: ["Escape"] });
    for (const keysAfter of [
      [],
      "Ctrl+1",
      ["ctrl+1"],
      ["Enter"],
      ["Delete"],
      ["Backspace"],
      ["Ctrl+1", "1", "2", "3", "4", "5"],
      ["Cmd+1"],
    ]) {
      expect(
        () => parseCaptureRequest({ window: "Calendar", keysAfter }, "win32"),
        JSON.stringify(keysAfter),
      ).toThrow(WindowCaptureError);
    }
  });

  it("refuses keys after it can't press before looking for any window", async () => {
    const { capture, execFile, getSources } = harness();
    await expect(
      capture.capture({ window: "Calendar", keysAfter: ["Enter"] }),
    ).rejects.toMatchObject({ reason: "invalid_keys" });
    expect(execFile).not.toHaveBeenCalled();
    expect(getSources).not.toHaveBeenCalled();
  });

  it("on Windows, presses them in the same window once the image is taken, without bringing it back in front", async () => {
    const { capture, steps, keyCalls } = harness({
      script: outlook,
      windows: outlookWindow,
      pressed: answers(PRESSED, PRESSED),
    });

    const result = await capture.capture(request);

    expect(result).toMatchObject({
      image: "data:image/png;base64,window:42:0",
      keys: 1,
      keysAfter: 1,
    });
    expect(result.keysAfterFailure).toBeUndefined();
    expect(steps.slice(steps.indexOf("keys"))).toEqual([
      "keys",
      "sleep 1500",
      "sources",
      "keys",
    ]);
    const [first, after] = keyCalls();
    expect(first![2].env).toMatchObject({
      AJOUR_KEYS_WINDOW: "42",
      AJOUR_KEYS: "17,50",
      AJOUR_KEYS_RAISE: "1",
    });
    expect(after![2].env).toMatchObject({
      AJOUR_KEYS_WINDOW: "42",
      AJOUR_KEYS: "17,49",
      AJOUR_KEYS_RAISE: "0",
    });
  });

  it("presses them after a capture that failed once it reached the window, and still fails the run", async () => {
    const { capture, steps } = harness({
      script: outlook,
      // The window is there, but its capture comes back empty.
      windows: [source("window:42:0", "Mail - Outlook", true)],
      pressed: answers(PRESSED, PRESSED),
    });
    const failure = await capture
      .capture(request)
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(WindowCaptureError);
    expect(failure).toMatchObject({ reason: "not_found" });
    expect(keysAfterOf(failure)).toEqual({ keysAfter: 1 });
    expect(steps.filter((step) => step === "keys")).toHaveLength(2);
  });

  it("presses none when the first keys didn't all go in", async () => {
    for (const first of [
      '{"result":"focus_lost","pressed":0}',
      '{"result":"focus_lost","pressed":1}',
      '{"result":"failed","pressed":0}',
    ]) {
      const { capture, keyCalls } = harness({
        script: outlook,
        windows: outlookWindow,
        pressed: answers(first, PRESSED),
      });
      const failure = await capture
        .capture({ ...request, keys: ["Ctrl+2", "Tab"] })
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(WindowCaptureError);
      expect(keysAfterOf(failure)).toBeUndefined();
      expect(keyCalls()).toHaveLength(1);
    }
  });

  it("presses none when no window was reached", async () => {
    const { capture, keyCalls } = harness({ script: "{}", windows: [] });
    const failure = await capture
      .capture({ window: "Calendar", keysAfter: ["Ctrl+1"] })
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ reason: "not_found" });
    expect(keysAfterOf(failure)).toBeUndefined();
    expect(keyCalls()).toEqual([]);
  });

  it("presses none behind a lock, and keeps the image taken before it", async () => {
    let looks = 0;
    const { capture, keyCalls } = harness({
      script: outlook,
      windows: outlookWindow,
      pressed: answers(PRESSED, PRESSED),
      // The search, the keys, the capture and the image are unlocked; the
      // screen locks once the image is taken.
      idle: () => (++looks > 4 ? "locked" : "active"),
    });
    const result = await capture.capture(request);
    expect(result).toMatchObject({
      image: "data:image/png;base64,window:42:0",
      keys: 1,
      keysAfter: 0,
      keysAfterFailure: "locked",
    });
    expect(result).not.toHaveProperty("keysAfterWarning");
    expect(keyCalls()).toHaveLength(1);
  });

  it("presses none behind a lock that failed the capture", async () => {
    let looks = 0;
    const { capture, keyCalls } = harness({
      script: outlook,
      windows: outlookWindow,
      pressed: answers(PRESSED, PRESSED),
      // Locked once the first keys are pressed.
      idle: () => (++looks > 2 ? "locked" : "active"),
    });
    const failure = await capture
      .capture(request)
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ reason: "locked" });
    // A lock is expected: no warning.
    expect(keysAfterOf(failure)).toEqual({
      keysAfter: 0,
      keysAfterFailure: "locked",
    });
    expect(keyCalls()).toHaveLength(1);
  });

  const COULD_NOT_PRESS =
    "Couldn't press the keys to press after in Outlook's window, so it may not be back as it was";

  it("never fails the run, nor discards the image, when they fail, and warns only of what the user can fix", async () => {
    for (const [after, reason, pressed, warning] of [
      // Expected: the user moved on, or the window went away.
      ['{"result":"focus_lost","pressed":0}', "focus_lost", 0, undefined],
      ['{"result":"focus_lost","pressed":1}', "focus_lost", 1, undefined],
      ['{"result":"gone","pressed":0}', "not_found", 0, undefined],
      // Keys Ajour couldn't press: the user can change them.
      ['{"result":"failed","pressed":0}', "keys_failed", 0, COULD_NOT_PRESS],
      ["not json", "keys_failed", 0, COULD_NOT_PRESS],
      [
        () => {
          throw new Error("PowerShell couldn't run");
        },
        "keys_failed",
        0,
        COULD_NOT_PRESS,
      ],
    ] as const) {
      const { capture } = harness({
        script: outlook,
        windows: outlookWindow,
        pressed: answers(PRESSED, after),
      });
      const result = await capture.capture({
        ...request,
        keysAfter: ["Ctrl+1", "Tab"],
      });
      expect(result, reason).toMatchObject({
        image: "data:image/png;base64,window:42:0",
        keys: 1,
        keysAfter: pressed,
        keysAfterFailure: reason,
      });
      expect(result.keysAfterWarning, reason).toBe(warning);
    }
  });

  it("keeps how they went when the capture fails with an error of its own", async () => {
    const native = new Error("desktopCapturer failed");
    const { capture, getSources, keyCalls } = harness({
      script: outlook,
      windows: outlookWindow,
      pressed: answers(PRESSED, PRESSED),
    });
    getSources.mockRejectedValueOnce(native);
    const failure = await capture
      .capture(request)
      .catch((error: unknown) => error);
    // The same error, unwrapped, and the keys after still pressed.
    expect(failure).toBe(native);
    expect(keyCalls()).toHaveLength(2);
    expect(keysAfterOf(failure)).toEqual({ keysAfter: 1 });
    expect(keysAfterOf(new Error("another"))).toBeUndefined();
    expect(keysAfterOf("not an error")).toBeUndefined();
  });

  it("with no first keys, presses them after the capture of the window it reached, and may bring it in front", async () => {
    const { capture, steps, keyCalls } = harness({
      script: outlook,
      windows: outlookWindow,
    });
    const result = await capture.capture({
      window: "Calendar",
      keysAfter: ["Escape"],
    });
    expect(result).toMatchObject({ keys: 0, keysAfter: 1 });
    expect(steps).not.toContain("sleep 1500");
    expect(steps.at(-1)).toBe("keys");
    expect(keyCalls()).toHaveLength(1);
    expect(keyCalls()[0]![2].env).toMatchObject({
      AJOUR_KEYS: "27",
      AJOUR_KEYS_RAISE: "1",
    });
  });

  it("without keys after, runs the key script once and says nothing of them", async () => {
    const { capture, keyCalls } = harness({
      script: outlook,
      windows: outlookWindow,
    });
    const result = await capture.capture({
      window: "Calendar",
      keys: ["Ctrl+2"],
    });
    expect(keyCalls()).toHaveLength(1);
    expect(result).not.toHaveProperty("keysAfter");
    expect(result).not.toHaveProperty("keysAfterFailure");
  });

  it("on macOS, presses them to the window's app without bringing it back, and an Accessibility refusal doesn't fail the run", async () => {
    const { capture, keyCalls } = harness({
      platform: "darwin",
      owners: { "8": "Microsoft Outlook" },
      windows: [source("window:8:0", "Microsoft Outlook")],
      pressed: answers(PRESSED, PRESSED),
    });
    const result = await capture.capture({
      window: "Calendar",
      app: "Outlook",
      keys: ["Cmd+2"],
      keysAfter: ["Cmd+1"],
    });
    expect(result).toMatchObject({ keys: 1, keysAfter: 1 });
    const [, after] = keyCalls();
    expect(after![0]).toBe("osascript");
    expect(after![2].env).toMatchObject({
      AJOUR_KEYS_WINDOW: "8",
      AJOUR_KEYS: JSON.stringify([{ key: "1", using: ["command down"] }]),
      AJOUR_KEYS_RAISE: "0",
    });

    const refused = harness({
      platform: "darwin",
      trusted: false,
      owners: { "8": "Microsoft Outlook" },
      windows: [source("window:8:0", "Microsoft Outlook")],
    });
    expect(
      await refused.capture.capture({
        window: "Calendar",
        app: "Outlook",
        keysAfter: ["Cmd+1"],
      }),
    ).toMatchObject({
      image: "data:image/png;base64,window:8:0",
      keysAfter: 0,
      keysAfterFailure: "no_permission",
      // The user can fix it: the same words as for the keys first.
      keysAfterWarning:
        "Ajour needs Accessibility access to press keys in Outlook. Turn on Ajour in System Settings › Privacy & Security › Accessibility",
    });
    expect(refused.keyCalls()).toEqual([]);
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

  /** Runs the macOS script in a fake Mac: no window is on screen. */
  const runMac = (presses: unknown) =>
    runMacScript({ presses, windows: [] }).answer;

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
      AJOUR_KEYS_RAISE: "1",
    });
    // The keys after a capture never bring the window back in front.
    expect(
      macPressKeysCommand(8, ["Cmd+1"], {}, false).options.env,
    ).toMatchObject({ AJOUR_KEYS_RAISE: "0" });
    expect(
      pressKeysCommand(8, ["Ctrl+1"], {}, false).options.env,
    ).toMatchObject({ AJOUR_KEYS_RAISE: "0" });
    expect(pressKeysCommand(8, ["Ctrl+1"], {}).options.env).toMatchObject({
      AJOUR_KEYS_RAISE: "1",
    });
    // Each script brings the window in front only when told to.
    expect(PRESS_KEYS_SCRIPT).toContain(
      "if (-not $inFront -and $env:AJOUR_KEYS_RAISE -eq '1') {",
    );
    expect(MAC_PRESS_KEYS_SCRIPT).toContain(
      "if (read('AJOUR_KEYS_RAISE') === '1' && !inFront()) {",
    );
  });
});

/** A US keyboard: each character key's code and what it types. */
const US_LAYOUT: Record<number, string> = Object.fromEntries(
  [..."asdfhgzxcv"].map((key, code) => [code, key]),
);
Object.assign(US_LAYOUT, {
  11: "b",
  12: "q",
  13: "w",
  14: "e",
  15: "r",
  16: "y",
  17: "t",
  18: "1",
  19: "2",
  20: "3",
  21: "4",
  22: "6",
  23: "5",
  25: "9",
  26: "7",
  28: "8",
  29: "0",
  31: "o",
  32: "u",
  34: "i",
  35: "p",
  37: "l",
  38: "j",
  40: "k",
  45: "n",
  46: "m",
  // Return, Tab and Space type too, but are never asked.
  36: "\r",
  48: "\t",
  49: " ",
});

interface MacWindow {
  kCGWindowNumber: number;
  kCGWindowOwnerPID: number;
  kCGWindowLayer: number;
}

/**
 * Runs the macOS script in Node's vm with the Mac faked: the windows on
 * screen, top first, the frontmost app, the keyboard layout, and each key
 * event posted, to which process. `onPost` runs after each post, and may
 * move focus or throw. System Events can't be reached.
 */
function runMacScript({
  presses,
  windows,
  frontPid = windows[0]?.kCGWindowOwnerPID ?? 0,
  layout = US_LAYOUT,
  activates = true,
  raise = true,
  onPost,
}: {
  presses: unknown;
  windows: MacWindow[];
  frontPid?: number;
  layout?: Record<number, string>;
  /** Whether the window's app comes in front when the script asks. */
  activates?: boolean;
  /** Whether the script may bring the window in front (the first keys). */
  raise?: boolean;
  onPost?: (world: MacWorld, count: number) => void;
}) {
  const world: MacWorld = { windows, frontPid, posted: [], activated: [] };
  const command = macPressKeysCommand(5, ["Cmd+2"], {}, raise);
  const env: Record<string, string> = {
    ...command.options.env,
    AJOUR_KEYS: JSON.stringify(presses),
  };
  let attempts = 0;
  const context = vm.createContext({
    ObjC: {
      import: () => undefined,
      unwrap: (value: unknown) => value,
      deepUnwrap: () => world.windows,
      castRefToObject: (value: unknown) => value,
    },
    $: {
      NSProcessInfo: {
        processInfo: { environment: { objectForKey: (n: string) => env[n] } },
      },
      CGWindowListCopyWindowInfo: () => ({}),
      NSWorkspace: {
        sharedWorkspace: {
          get frontmostApplication() {
            return {
              isNil: () => false,
              processIdentifier: world.frontPid,
            };
          },
        },
      },
      NSRunningApplication: {
        runningApplicationWithProcessIdentifier: (pid: number) => ({
          isNil: () => false,
          activateWithOptions: () => {
            world.activated.push(pid);
            if (activates) world.frontPid = pid;
          },
        }),
      },
      CGEventCreateKeyboardEvent: (
        _source: unknown,
        code: number,
        down: boolean,
      ) => ({ code, down, flags: 0 }),
      CGEventKeyboardGetUnicodeString: (
        event: { code: number },
        _max: number,
        length: number[],
        chars: number[],
      ) => {
        const typed = layout[event.code];
        length[0] = typed === undefined ? 0 : 1;
        if (typed !== undefined) chars[0] = typed.charCodeAt(0);
      },
      CGEventSetFlags: (event: { flags: number }, flags: number) => {
        event.flags = flags;
      },
      CGEventPostToPid: (
        pid: number,
        event: { code: number; down: boolean; flags: number },
      ) => {
        attempts += 1;
        onPost?.(world, attempts);
        world.posted.push({ pid, ...event });
      },
    },
    Ref: () => [],
    Application: () => {
      throw new Error("System Events must not be reached.");
    },
    delay: () => undefined,
  });
  const answer = JSON.parse(
    vm.runInContext(command.args[3], context) as string,
  ) as { result: string; pressed: number };
  return { answer, world };
}

interface MacWorld {
  windows: MacWindow[];
  frontPid: number;
  posted: Array<{ pid: number; code: number; down: boolean; flags: number }>;
  activated: number[];
}

const COMMAND = 0x100000;
const outlookOnTop: MacWindow = {
  kCGWindowNumber: 5,
  kCGWindowOwnerPID: 77,
  kCGWindowLayer: 0,
};
const ajourOnTop: MacWindow = {
  kCGWindowNumber: 9,
  kCGWindowOwnerPID: 100,
  kCGWindowLayer: 0,
};

describe("the macOS script delivers the keys to the window's app only (#1046)", () => {
  it("posts each key down and up, with its modifiers' flags, to the window owner's process", () => {
    const { answer, world } = runMacScript({
      presses: macKeyPresses(["Cmd+2", "Ctrl+Shift+A", "Tab"]),
      windows: [outlookOnTop],
    });
    expect(answer).toEqual({ result: "pressed", pressed: 3 });
    expect(world.posted).toEqual([
      { pid: 77, code: 19, down: true, flags: COMMAND },
      { pid: 77, code: 19, down: false, flags: COMMAND },
      { pid: 77, code: 0, down: true, flags: 0x40000 | 0x20000 },
      { pid: 77, code: 0, down: false, flags: 0x40000 | 0x20000 },
      { pid: 77, code: 48, down: true, flags: 0 },
      { pid: 77, code: 48, down: false, flags: 0 },
    ]);
  });

  it("brings the window's app in front first when it isn't", () => {
    const { answer, world } = runMacScript({
      presses: macKeyPresses(["Cmd+2"]),
      windows: [outlookOnTop],
      frontPid: 100,
    });
    expect(world.activated).toEqual([77]);
    expect(answer).toEqual({ result: "pressed", pressed: 1 });
    expect(world.posted.every((one) => one.pid === 77)).toBe(true);
  });

  it("stops as focus_lost when another window, Ajour's included, comes in front, and posts nothing more", () => {
    const { answer, world } = runMacScript({
      presses: macKeyPresses(["Cmd+2", "Tab"]),
      windows: [outlookOnTop],
      // Ajour's window takes focus right after the first press.
      onPost: (now, count) => {
        if (count === 2) {
          now.windows = [ajourOnTop, outlookOnTop];
          now.frontPid = 100;
        }
      },
    });
    expect(answer).toEqual({ result: "focus_lost", pressed: 1 });
    expect(world.posted).toHaveLength(2);
    expect(world.posted.every((one) => one.pid === 77)).toBe(true);
  });

  it("for the keys after a capture, never brings the window back in front: presses nothing when it isn't", () => {
    for (const world of [
      { windows: [outlookOnTop], frontPid: 100 },
      { windows: [ajourOnTop, outlookOnTop], frontPid: 100 },
    ]) {
      const { answer, world: after } = runMacScript({
        presses: macKeyPresses(["Cmd+1"]),
        raise: false,
        ...world,
      });
      expect(after.activated).toEqual([]);
      expect(answer).toEqual({ result: "focus_lost", pressed: 0 });
      expect(after.posted).toEqual([]);
    }
    // Still in front: pressed, to the window owner's process only.
    const { answer, world } = runMacScript({
      presses: macKeyPresses(["Cmd+1"]),
      raise: false,
      windows: [outlookOnTop],
    });
    expect(answer).toEqual({ result: "pressed", pressed: 1 });
    expect(world.activated).toEqual([]);
    expect(world.posted.every((one) => one.pid === 77)).toBe(true);
  });

  it("presses nothing, and answers not_in_front, when the window never comes on top or its app never becomes the frontmost (#1061)", () => {
    for (const world of [
      // Ajour's window is over Outlook's, in Outlook's app.
      { windows: [ajourOnTop, outlookOnTop], frontPid: 77 },
      // Outlook's window is on top, but another app stays the frontmost.
      { windows: [outlookOnTop], frontPid: 100, activates: false },
    ]) {
      const { answer, world: after } = runMacScript({
        presses: macKeyPresses(["Cmd+2"]),
        ...world,
      });
      // Activated again every 100 ms for 2 s.
      expect(after.activated).toEqual(Array.from({ length: 20 }, () => 77));
      expect(answer).toEqual({ result: "not_in_front", pressed: 0 });
      expect(after.posted).toEqual([]);
    }
  });

  it("lets go of a key it pushed down when a post fails, and answers failed", () => {
    const { answer, world } = runMacScript({
      presses: macKeyPresses(["Cmd+2", "Tab"]),
      windows: [outlookOnTop],
      // The key up of the first press fails once.
      onPost: (_now, count) => {
        if (count === 2) throw new Error("post failed");
      },
    });
    expect(answer).toEqual({ result: "failed", pressed: 0 });
    expect(world.posted).toEqual([
      { pid: 77, code: 19, down: true, flags: COMMAND },
      { pid: 77, code: 19, down: false, flags: COMMAND },
    ]);
  });

  it("presses a letter as the key that types it on the layout in use, and fails a letter the layout can't type", () => {
    // AZERTY: A and Q swap, and the number row types digits only with Shift.
    const azerty: Record<number, string> = {
      ...US_LAYOUT,
      0: "q",
      12: "a",
      18: "&",
      19: "é",
    };
    const french = runMacScript({
      presses: macKeyPresses(["Cmd+A", "Cmd+2"]),
      windows: [outlookOnTop],
      layout: azerty,
    });
    expect(french.answer).toEqual({ result: "pressed", pressed: 2 });
    expect(french.world.posted.filter((one) => one.down)).toEqual([
      { pid: 77, code: 12, down: true, flags: COMMAND },
      { pid: 77, code: 19, down: true, flags: COMMAND },
    ]);
    // A layout with no Latin letters: never a guess.
    const cyrillic = runMacScript({
      presses: macKeyPresses(["Cmd+A"]),
      windows: [outlookOnTop],
      layout: { 0: "ф" },
    });
    expect(cyrillic.answer).toEqual({ result: "failed", pressed: 0 });
    expect(cyrillic.world.posted).toEqual([]);
  });
});

describe.runIf(process.platform === "win32")(
  "the Windows script, run with Windows' two calls replaced (#1046)",
  () => {
    /**
     * Runs the real script with `Front` answering a throwaway window that is
     * never shown, until its `frontFor`th call, and `Send` printing each
     * call's keys and inserting none: `answers` says how many keys each call
     * reports inserted, all by default, and `throwOn` which calls throw. No
     * key reaches any app, and no window comes in front.
     */
    const runWindows = ({
      keys,
      answers = [],
      frontFrom = 1,
      frontFor = 999,
      throwOn = [],
      raise = true,
      inFront = "window",
    }: {
      keys: string;
      raise?: boolean;
      /**
       * What `Front` answers while the window is in front: the window, a
       * sibling window of the same process, or the desktop's window, which
       * another process owns.
       */
      inFront?: "window" | "sibling" | "other";
      answers?: number[];
      /** The first call of `Front` that answers the window. */
      frontFrom?: number;
      frontFor?: number;
      throwOn?: number[];
    }) => {
      const stub = `Add-Type -AssemblyName System.Windows.Forms
$global:form = New-Object System.Windows.Forms.Form
$global:sibling = New-Object System.Windows.Forms.Form
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class AjourTestDesktop { [DllImport("user32.dll")] public static extern IntPtr GetDesktopWindow(); }'
$global:shown = @{ window = $global:form.Handle; sibling = $global:sibling.Handle; other = [AjourTestDesktop]::GetDesktopWindow() }['${inFront}']
$env:AJOUR_KEYS_WINDOW = [string]$global:form.Handle.ToInt64()
$global:fronts = 0
$global:sends = 0
$global:answers = @(${answers.join(",")})
$global:throwOn = @(${throwOn.join(",")})
[AjourKeys]::Front = {
  $global:fronts += 1
  if ($global:fronts -ge ${frontFrom} -and $global:fronts -le ${frontFor}) { $global:shown } else { [IntPtr]::Zero }
}
[AjourKeys]::Raise = {
  param($window)
  [Console]::Out.WriteLine('send raise')
}
[AjourKeys]::Send = {
  param($inputs)
  $global:sends += 1
  [Console]::Out.WriteLine('send ' + ((@($inputs) | ForEach-Object { [string]$_.Union.Key.Vk + $(if ($_.Union.Key.Flags -band 2) { 'u' } else { 'd' }) }) -join ' '))
  if ($global:throwOn -contains $global:sends) { throw 'SendInput failed.' }
  if ($global:sends -le $global:answers.Length) { return [UInt32]$global:answers[$global:sends - 1] }
  return [UInt32]$inputs.Length
}
`;
      const marker = "$handle = [IntPtr][long]$env:AJOUR_KEYS_WINDOW";
      expect(PRESS_KEYS_SCRIPT).toContain(marker);
      const script = PRESS_KEYS_SCRIPT.replace(marker, `${stub}${marker}`);
      const command = pressKeysCommand(1, ["Ctrl+2"], process.env, raise);
      return import("node:child_process").then(
        ({ execFile }) =>
          new Promise<{ sends: string[]; answer: unknown; failed: boolean }>(
            (resolve) =>
              execFile(
                command.file,
                [
                  ...command.args.slice(0, -1),
                  Buffer.from(script, "utf16le").toString("base64"),
                ],
                {
                  ...command.options,
                  env: { ...command.options.env, AJOUR_KEYS: keys },
                  timeout: 100_000,
                },
                (error, out) => {
                  const lines = String(out).trim().split(/\r?\n/);
                  const json = lines.filter((line) => line.startsWith("{"));
                  resolve({
                    sends: lines
                      .filter((line) => line.startsWith("send "))
                      .map((line) => line.slice(5)),
                    answer: json.length === 1 ? JSON.parse(json[0]!) : null,
                    failed: error !== null,
                  });
                },
              ),
          ),
      );
    };

    it(
      "sends each press as one call, all keys down then up in reverse",
      { timeout: 120_000 },
      async () => {
        expect(await runWindows({ keys: "17,50;9" })).toEqual({
          sends: ["17d 50d 50u 17u", "9d 9u"],
          answer: { result: "pressed", pressed: 2 },
          failed: false,
        });
      },
    );

    it(
      "lets go of every key a partial SendInput left down, modifiers included, and presses nothing more",
      { timeout: 120_000 },
      async () => {
        const runs = await Promise.all([
          // Only Ctrl's down went in: Ctrl is let go.
          runWindows({ keys: "17,50;9", answers: [1] }),
          // Both downs went in: 2 then Ctrl.
          runWindows({ keys: "17,50;9", answers: [2] }),
          // 2 went down and up: Ctrl only.
          runWindows({ keys: "17,50;9", answers: [3] }),
          // Nothing went in: nothing to let go.
          runWindows({ keys: "17,50;9", answers: [0] }),
          // Ctrl+Shift+A, Ctrl and Shift down: Shift, then Ctrl.
          runWindows({ keys: "17,16,65", answers: [2] }),
        ]);
        expect(runs.map(({ sends }) => sends)).toEqual([
          ["17d 50d 50u 17u", "17u"],
          ["17d 50d 50u 17u", "50u", "17u"],
          ["17d 50d 50u 17u", "17u"],
          ["17d 50d 50u 17u"],
          ["17d 16d 65d 65u 16u 17u", "16u", "17u"],
        ]);
        for (const run of runs) {
          expect(run.answer).toEqual({ result: "failed", pressed: 0 });
        }
      },
    );

    it(
      "lets go of every key of the press when SendInput throws",
      { timeout: 120_000 },
      async () => {
        const run = await runWindows({ keys: "17,50;9", throwOn: [1] });
        expect(run.sends).toEqual(["17d 50d 50u 17u", "50u", "17u"]);
        expect(run.failed).toBe(true);
        expect(run.answer).toBeNull();
      },
    );

    it(
      "for the keys after a capture, never brings the window back in front, and presses nothing when it isn't",
      { timeout: 120_000 },
      async () => {
        // `Front` never answers the window: the raise would run, but must not.
        expect(
          await runWindows({ keys: "17,49", frontFor: 0, raise: false }),
        ).toEqual({
          sends: [],
          answer: { result: "focus_lost", pressed: 0 },
          failed: false,
        });
        // Still in front: pressed.
        expect(await runWindows({ keys: "17,49", raise: false })).toEqual({
          sends: ["17d 49d 49u 17u"],
          answer: { result: "pressed", pressed: 1 },
          failed: false,
        });
      },
    );

    it(
      "brings the window in front, trying again until it comes, then presses (#1061)",
      { timeout: 120_000 },
      async () => {
        // In front after the third raise.
        expect(await runWindows({ keys: "17,50", frontFrom: 4 })).toEqual({
          sends: ["raise", "raise", "raise", "17d 50d 50u 17u"],
          answer: { result: "pressed", pressed: 1 },
          failed: false,
        });
      },
    );

    it(
      "presses nothing and answers not_in_front when the window never comes in front within 2 s (#1061)",
      { timeout: 120_000 },
      async () => {
        const run = await runWindows({ keys: "17,50", frontFor: 0 });
        expect(run.sends).toEqual(Array.from({ length: 20 }, () => "raise"));
        expect(run.answer).toEqual({ result: "not_in_front", pressed: 0 });
      },
    );

    it(
      "takes another window of the app's process in front as the app's, and never another app's (#1061)",
      { timeout: 120_000 },
      async () => {
        const [sibling, other] = await Promise.all([
          runWindows({ keys: "17,50", inFront: "sibling" }),
          runWindows({ keys: "17,50", inFront: "other" }),
        ]);
        expect(sibling).toEqual({
          sends: ["17d 50d 50u 17u"],
          answer: { result: "pressed", pressed: 1 },
          failed: false,
        });
        expect(other.sends).toEqual(Array.from({ length: 20 }, () => "raise"));
        expect(other.answer).toEqual({ result: "not_in_front", pressed: 0 });
      },
    );

    it(
      "checks the window in front right before and right after each call, and stops as focus_lost",
      { timeout: 120_000 },
      async () => {
        const [after, before, beforeSecond] = await Promise.all([
          // The window lost focus while the first press was sent.
          runWindows({ keys: "17,50;9", frontFor: 2 }),
          // It lost focus before the first press.
          runWindows({ keys: "17,50;9", frontFor: 1 }),
          // It lost focus between the presses.
          runWindows({ keys: "17,50;9", frontFor: 3 }),
        ]);
        expect(after).toEqual({
          sends: ["17d 50d 50u 17u"],
          answer: { result: "focus_lost", pressed: 1 },
          failed: false,
        });
        expect(before).toEqual({
          sends: [],
          answer: { result: "focus_lost", pressed: 0 },
          failed: false,
        });
        expect(beforeSecond).toEqual({
          sends: ["17d 50d 50u 17u"],
          answer: { result: "focus_lost", pressed: 1 },
          failed: false,
        });
      },
    );
  },
);
