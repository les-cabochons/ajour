// @ts-check
const path = require("node:path");

/*
 * A scheduled task reads a desktop app by window capture only (#1025, ADR
 * 0031): main brings the app's window up, captures that one window, never
 * the whole screen, and gives the window a PNG it sends as the first
 * message's image. Nothing here clicks or types in the app. A capture never
 * reaches an event, a log or diagnostics: only how it went does.
 */

/** The longest window or app match, as the shared schema keeps it. */
const MATCH_MAX = 120;
/** The longest app path, as the shared schema keeps it. */
const LAUNCH_MAX = 1024;
/** How long a started app has to show its window. */
const LAUNCH_WAIT_MS = 20_000;
/** How often main looks for the started app's window. */
const LAUNCH_POLL_MS = 1000;
/** How long a window brought up has to draw before the capture. */
const SETTLE_MS = 1000;
/** The widest capture: the window scales the image down to send it anyway. */
const CAPTURE_WIDTH_MAX = 2560;
/** The most windows the picker lists. */
const LIST_MAX = 100;
/** The most apps the user picked to start that main keeps. */
const ALLOWED_APPS_MAX = 50;

/** Why a capture failed, with the sentence the task's row shows. */
class WindowCaptureError extends Error {
  /**
   * @param {"locked" | "not_found" | "launch_refused" | "launch_failed"} reason
   * @param {string} message
   */
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}

const text = (/** @type {unknown} */ value, /** @type {number} */ max) =>
  typeof value === "string" && value.trim() !== "" && value.length <= max;

/**
 * The window to read, as the window sends it, or a thrown refusal: words
 * the title holds, the app's name when set, and the app to start when set,
 * an absolute path.
 * @param {unknown} value
 * @returns {{ window: string, app?: string, launch?: string }}
 */
function parseCaptureRequest(value) {
  const request = /** @type {Record<string, unknown>} */ (value);
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(request).some(
      (key) => !["window", "app", "launch"].includes(key),
    ) ||
    !text(request.window, MATCH_MAX) ||
    (request.app !== undefined && !text(request.app, MATCH_MAX)) ||
    (request.launch !== undefined &&
      (!text(request.launch, LAUNCH_MAX) ||
        !path.isAbsolute(/** @type {string} */ (request.launch))))
  ) {
    throw new Error("Choose the window to read.");
  }
  return {
    window: /** @type {string} */ (request.window).trim(),
    ...(request.app === undefined
      ? {}
      : { app: /** @type {string} */ (request.app).trim() }),
    ...(request.launch === undefined
      ? {}
      : { launch: /** @type {string} */ (request.launch) }),
  };
}

const holds = (/** @type {string} */ haystack, /** @type {string} */ needle) =>
  haystack.toLocaleLowerCase().includes(needle.toLocaleLowerCase());

/**
 * Whether a window is the one to read: its title holds the window's words,
 * and the app's name when set, in its title or as its program's name.
 * @param {{ title: string, program?: string }} window
 * @param {{ window: string, app?: string }} request
 */
function windowMatches(window, request) {
  if (!holds(window.title, request.window)) return false;
  if (!request.app) return true;
  return (
    holds(window.title, request.app) ||
    (window.program !== undefined && holds(window.program, request.app))
  );
}

/** What the task's row names when no window matched. */
const windowLabel = (/** @type {{ window: string, app?: string }} */ request) =>
  request.app ?? request.window;

/**
 * Finds the window on Windows, also when minimised, and restores it: the
 * first process whose main window's title holds the words, and the app's
 * name when set, in its title or as its program's name. It answers the
 * window's handle and size in pixels, or `{}`. The words come in the
 * environment, never in the script, so nothing the user typed runs.
 */
const RESTORE_WINDOW_SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AjourWindows {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
}
'@
[void][AjourWindows]::SetProcessDPIAware()
$words = [string]$env:AJOUR_CAPTURE_WINDOW
$app = [string]$env:AJOUR_CAPTURE_APP
$ignoreCase = [StringComparison]::OrdinalIgnoreCase
$found = Get-Process | Where-Object {
  $_.MainWindowHandle -ne [IntPtr]::Zero -and
  $_.MainWindowTitle.IndexOf($words, $ignoreCase) -ge 0 -and
  ($app -eq '' -or $_.MainWindowTitle.IndexOf($app, $ignoreCase) -ge 0 -or $_.ProcessName.IndexOf($app, $ignoreCase) -ge 0)
} | Select-Object -First 1
if ($null -eq $found) { '{}'; exit 0 }
$handle = $found.MainWindowHandle
$restored = $false
if ([AjourWindows]::IsIconic($handle)) {
  [void][AjourWindows]::ShowWindow($handle, 9)
  $restored = $true
}
$rect = New-Object AjourWindows+Rect
[void][AjourWindows]::GetWindowRect($handle, [ref]$rect)
@{ handle = $handle.ToInt64(); width = $rect.Right - $rect.Left; height = $rect.Bottom - $rect.Top; restored = $restored } | ConvertTo-Json -Compress
`;

/**
 * The fixed PowerShell command that finds and restores the window, run
 * with `execFile` and no shell: the script goes encoded, and the user's
 * words only in the environment.
 * @param {{ window: string, app?: string }} request
 * @param {Record<string, string | undefined>} env
 */
function restoreWindowCommand(request, env) {
  return {
    file: "powershell.exe",
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      Buffer.from(RESTORE_WINDOW_SCRIPT, "utf16le").toString("base64"),
    ],
    options: {
      env: {
        ...env,
        AJOUR_CAPTURE_WINDOW: request.window,
        AJOUR_CAPTURE_APP: request.app ?? "",
      },
      windowsHide: true,
      shell: false,
      timeout: 15_000,
    },
  };
}

/**
 * The capture's size: the window's own, when known, else the display's,
 * never wider than `CAPTURE_WIDTH_MAX`. A thumbnail fits this box and
 * keeps its window's shape.
 * @param {{ width?: number, height?: number }} window
 * @param {{ width: number, height: number, scaleFactor: number }} display
 */
function captureSize(window, display) {
  const known =
    Number.isFinite(window.width) &&
    Number.isFinite(window.height) &&
    /** @type {number} */ (window.width) > 0 &&
    /** @type {number} */ (window.height) > 0;
  const width = known
    ? /** @type {number} */ (window.width)
    : Math.round(display.width * display.scaleFactor);
  const height = known
    ? /** @type {number} */ (window.height)
    : Math.round(display.height * display.scaleFactor);
  const scale = Math.min(1, CAPTURE_WIDTH_MAX / width);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * The desktop app capture of main, its OS calls given so tests drive it.
 * @param {{
 *   platform: NodeJS.Platform,
 *   desktopCapturer: { getSources(options: { types: ["window"], thumbnailSize: { width: number, height: number }, fetchWindowIcons?: boolean }): Promise<Array<{ id: string, name: string, thumbnail: { isEmpty(): boolean, toDataURL(): string, getSize(): { width: number, height: number } }, appIcon?: { isEmpty(): boolean, resize(options: { width: number }): { toDataURL(): string } } | null }>> },
 *   openPath: (path: string) => Promise<string>,
 *   execFile: (file: string, args: string[], options: object) => Promise<{ stdout: string }>,
 *   idleState: () => string,
 *   display: () => { width: number, height: number, scaleFactor: number },
 *   ownSourceIds: () => string[],
 *   readAllowedApps: () => Promise<string[]>,
 *   writeAllowedApps: (apps: string[]) => Promise<void>,
 *   showOpenDialog: (options: object) => Promise<{ canceled: boolean, filePaths: string[] }>,
 *   env?: Record<string, string | undefined>,
 *   sleep?: (ms: number) => Promise<void>,
 *   now?: () => number,
 * }} deps
 */
function createWindowCapture(deps) {
  const sleep =
    deps.sleep ??
    ((/** @type {number} */ ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  let lockedByEvent = false;

  const locked = () => {
    let state = "";
    try {
      state = deps.idleState();
    } catch {
      // An OS that can't say counts as unlocked, unless an event said so.
    }
    return lockedByEvent || state === "locked";
  };

  /** The windows open now, without Ajour's own. */
  async function sources(
    /** @type {{ width: number, height: number }} */ thumbnailSize,
    fetchWindowIcons = false,
  ) {
    const own = new Set(deps.ownSourceIds());
    return (
      await deps.desktopCapturer.getSources({
        types: ["window"],
        thumbnailSize,
        ...(fetchWindowIcons ? { fetchWindowIcons } : {}),
      })
    ).filter((source) => !own.has(source.id) && source.name.trim() !== "");
  }

  /**
   * Finds the window and brings it up when it is minimised: on Windows
   * through the fixed PowerShell script, which also finds a minimised
   * window; on macOS by activating its app; elsewhere among the windows
   * shown. Undefined when none matches.
   * @param {{ window: string, app?: string, launch?: string }} request
   * @returns {Promise<{ handle?: number, width?: number, height?: number, restored: boolean } | undefined>}
   */
  async function locate(request) {
    if (deps.platform === "win32") {
      const command = restoreWindowCommand(request, deps.env ?? process.env);
      try {
        const { stdout } = await deps.execFile(
          command.file,
          command.args,
          command.options,
        );
        const found = JSON.parse(stdout.trim() || "{}");
        if (typeof found.handle === "number") {
          return {
            handle: found.handle,
            width: found.width,
            height: found.height,
            restored: found.restored === true,
          };
        }
      } catch {
        // PowerShell couldn't run.
      }
      // Not a program's main window, or no PowerShell: look among the
      // windows shown.
    }
    const shown = (await sources({ width: 0, height: 0 })).find((source) =>
      windowMatches({ title: source.name }, request),
    );
    if (!shown) return undefined;
    if (deps.platform === "darwin" && (request.launch || request.app)) {
      // Brings the app forward, and its window with it.
      await deps
        .execFile(
          "open",
          request.launch ? [request.launch] : ["-a", request.app ?? ""],
          { shell: false },
        )
        .catch(() => undefined);
      return { restored: true };
    }
    return { restored: false };
  }

  /** Starts the app the user picked, and waits up to 20 s for its window. */
  async function launch(
    /** @type {{ window: string, app?: string, launch?: string }} */ request,
  ) {
    const target = /** @type {string} */ (request.launch);
    if (!(await deps.readAllowedApps()).includes(target)) {
      throw new WindowCaptureError(
        "launch_refused",
        "Choose the app to start again in the task's settings",
      );
    }
    const failure = await deps.openPath(target);
    if (failure) {
      throw new WindowCaptureError(
        "launch_failed",
        `Couldn't start ${path.basename(target)}`,
      );
    }
    const deadline = now() + LAUNCH_WAIT_MS;
    while (now() < deadline) {
      await sleep(LAUNCH_POLL_MS);
      const found = await locate(request);
      if (found) return found;
    }
    return undefined;
  }

  return {
    /** The lock screen's events, which some systems report better. */
    setLocked(/** @type {boolean} */ value) {
      lockedByEvent = value;
    },

    /**
     * The open windows the picker offers: their titles and app icons,
     * never their content.
     */
    async listWindows() {
      return (await sources({ width: 0, height: 0 }, true))
        .slice(0, LIST_MAX)
        .map((source) => ({
          title: source.name,
          ...(source.appIcon && !source.appIcon.isEmpty()
            ? { icon: source.appIcon.resize({ width: 32 }).toDataURL() }
            : {}),
        }));
    },

    /**
     * The system's file dialog to pick the app a capture starts. Main
     * keeps what the user picked, and starts only such an app.
     * @param {unknown} owner
     */
    async chooseApp(owner) {
      const selected = await deps.showOpenDialog({
        owner,
        title: "Choose the app to start",
        properties: ["openFile"],
        filters:
          deps.platform === "win32"
            ? [{ name: "Apps", extensions: ["exe", "lnk"] }]
            : deps.platform === "darwin"
              ? [{ name: "Apps", extensions: ["app"] }]
              : [],
      });
      if (selected.canceled || selected.filePaths.length !== 1) return null;
      const chosen = /** @type {string} */ (selected.filePaths[0]);
      const allowed = (await deps.readAllowedApps()).filter(
        (one) => one !== chosen,
      );
      await deps.writeAllowedApps(
        [...allowed, chosen].slice(-ALLOWED_APPS_MAX),
      );
      return chosen;
    },

    /**
     * Captures the window `value` names as a PNG data URL. Throws a
     * `WindowCaptureError` when the screen is locked, the app couldn't
     * start, or no window matched within 20 seconds.
     * @param {unknown} value
     */
    async capture(value) {
      const request = parseCaptureRequest(value);
      if (locked()) {
        throw new WindowCaptureError("locked", "Your screen was locked");
      }
      let found = await locate(request);
      let launched = false;
      if (!found && request.launch) {
        found = await launch(request);
        launched = true;
      }
      if (!found) {
        throw new WindowCaptureError(
          "not_found",
          `Couldn't find ${windowLabel(request)}'s window`,
        );
      }
      // A window brought up or started needs a moment to draw.
      await sleep(SETTLE_MS);
      if (locked()) {
        throw new WindowCaptureError("locked", "Your screen was locked");
      }
      const size = captureSize(found, deps.display());
      const windows = await sources(size);
      const source =
        (found.handle !== undefined
          ? windows.find((one) => one.id.startsWith(`window:${found.handle}:`))
          : undefined) ??
        windows.find((one) => windowMatches({ title: one.name }, request));
      if (!source || source.thumbnail.isEmpty()) {
        throw new WindowCaptureError(
          "not_found",
          `Couldn't find ${windowLabel(request)}'s window`,
        );
      }
      const { width, height } = source.thumbnail.getSize();
      return {
        image: source.thumbnail.toDataURL(),
        width,
        height,
        launched,
        restored: found.restored,
      };
    },
  };
}

module.exports = {
  CAPTURE_WIDTH_MAX,
  LAUNCH_WAIT_MS,
  RESTORE_WINDOW_SCRIPT,
  WindowCaptureError,
  captureSize,
  createWindowCapture,
  parseCaptureRequest,
  restoreWindowCommand,
  windowMatches,
};
