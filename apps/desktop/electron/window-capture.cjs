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
   * @param {"locked" | "not_found" | "launch_refused" | "launch_failed" | "unsupported_system" | "unverified"} reason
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
 * name when set, in its title or as its program's name; with none, the
 * main window of the app's program, such as Outlook showing its mail.
 * Ajour's own processes are skipped. It answers the window's handle and
 * size in pixels, or `{}`. The words come in the environment, never in the
 * script, so nothing the user typed runs.
 */
const RESTORE_WINDOW_SCRIPT = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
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
$skip = @(([string]$env:AJOUR_CAPTURE_SKIP).Split(',', [StringSplitOptions]::RemoveEmptyEntries) | ForEach-Object { [int]$_ })
$ignoreCase = [StringComparison]::OrdinalIgnoreCase
$windows = @(Get-Process | Where-Object {
  $_.MainWindowHandle -ne [IntPtr]::Zero -and $skip -notcontains $_.Id
})
$found = $windows | Where-Object {
  $_.MainWindowTitle.IndexOf($words, $ignoreCase) -ge 0 -and
  ($app -eq '' -or $_.MainWindowTitle.IndexOf($app, $ignoreCase) -ge 0 -or $_.ProcessName.IndexOf($app, $ignoreCase) -ge 0)
} | Select-Object -First 1
if ($null -eq $found -and $app -ne '') {
  $found = $windows | Where-Object {
    $_.ProcessName.IndexOf($app, $ignoreCase) -ge 0 -or $_.MainWindowTitle.IndexOf($app, $ignoreCase) -ge 0
  } | Select-Object -First 1
}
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
 * @param {readonly number[]} [skip] Ajour's own process ids.
 */
function restoreWindowCommand(request, env, skip = []) {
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
        AJOUR_CAPTURE_SKIP: skip.join(","),
      },
      windowsHide: true,
      shell: false,
      timeout: 15_000,
    },
  };
}

/**
 * Lists each on-screen window's number and its owner's name on macOS, with
 * no input from a task: the number is the one `desktopCapturer`'s source id
 * carries (`window:<number>:0`), and an owner's name needs no permission.
 * Answers a JSON object, number to owner.
 */
const WINDOW_OWNERS_SCRIPT = `ObjC.import('CoreGraphics')
const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll, $.kCGNullWindowID)))
const owners = {}
for (const one of list) {
  if (one.kCGWindowOwnerName) owners[String(one.kCGWindowNumber)] = one.kCGWindowOwnerName
}
JSON.stringify(owners)
`;

/** The systems that can read a window, and tell when the screen is locked. */
const captureSupported = (/** @type {NodeJS.Platform} */ platform) =>
  platform === "win32" || platform === "darwin";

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
 *   ownProcessIds: () => number[],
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

  /**
   * Throws when the screen is locked, or when the system can't say: a
   * capture never goes out on a guess.
   */
  const assertUnlocked = () => {
    if (lockedByEvent) {
      throw new WindowCaptureError("locked", "Your screen was locked");
    }
    let state = "unknown";
    try {
      state = deps.idleState();
    } catch {
      // Treated as unknown below.
    }
    if (state === "locked") {
      throw new WindowCaptureError("locked", "Your screen was locked");
    }
    if (state !== "active" && state !== "idle") {
      throw new WindowCaptureError(
        "unverified",
        "Couldn't tell whether your screen is locked, so Ajour read nothing",
      );
    }
  };

  /** Throws where a window can't be read safely: Electron can't see a lock there. */
  const assertSupported = () => {
    if (!captureSupported(deps.platform)) {
      throw new WindowCaptureError(
        "unsupported_system",
        "Reading a desktop app isn't available on this system",
      );
    }
  };

  /**
   * On macOS, the named app's windows only: each window's owner is read
   * from the system, and a window whose owner can't be told is never read.
   * Elsewhere the list as it is.
   * @template {{ id: string }} T
   * @param {T[]} list
   * @param {{ app?: string }} request
   * @returns {Promise<T[]>}
   */
  async function ownedByApp(list, request) {
    if (deps.platform !== "darwin" || !request.app) return list;
    const app = request.app;
    /** @type {Record<string, unknown>} */
    let owners;
    try {
      const { stdout } = await deps.execFile(
        "osascript",
        ["-l", "JavaScript", "-e", WINDOW_OWNERS_SCRIPT],
        {
          env: deps.env ?? process.env,
          shell: false,
          timeout: 10_000,
        },
      );
      const parsed = JSON.parse(stdout.trim());
      if (typeof parsed !== "object" || parsed === null) throw new Error();
      owners = parsed;
    } catch {
      throw new WindowCaptureError(
        "unverified",
        `Couldn't tell which windows are ${app}'s, so Ajour read nothing`,
      );
    }
    return list.filter((one) => {
      const number = /^window:(\d+):/.exec(one.id)?.[1];
      const owner = number === undefined ? undefined : owners[number];
      return typeof owner === "string" && holds(owner, app);
    });
  }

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
   * The window `request` names among `list`, which gives each window's
   * name only: its title, or its app's name when it has no title (macOS).
   * On Windows, one whose title holds the words and the app's name first;
   * on macOS the list holds the app's windows only, so one whose title
   * holds the words. Last, one whose name holds the app's, such as Outlook
   * on its mail: the starter's prompt has the agent add nothing then.
   * @template {{ name: string }} T
   * @param {T[]} list
   * @param {{ window: string, app?: string }} request
   */
  function pick(list, request) {
    const app = request.app;
    return (
      list.find((one) =>
        deps.platform === "win32"
          ? windowMatches({ title: one.name }, request)
          : holds(one.name, request.window),
      ) ?? (app ? list.find((one) => holds(one.name, app)) : undefined)
    );
  }

  /**
   * On Windows, finds the window through the fixed PowerShell script, also
   * when minimised, and restores it. Undefined elsewhere, when none
   * matches, or when PowerShell couldn't run.
   * @param {{ window: string, app?: string }} request
   * @returns {Promise<{ handle: number, width?: number, height?: number, restored: boolean } | undefined>}
   */
  async function restoreOnWindows(request) {
    if (deps.platform !== "win32") return undefined;
    const command = restoreWindowCommand(
      request,
      deps.env ?? process.env,
      deps.ownProcessIds(),
    );
    try {
      const { stdout } = await deps.execFile(
        command.file,
        command.args,
        command.options,
      );
      const found = JSON.parse(stdout.trim() || "{}");
      if (typeof found.handle !== "number") return undefined;
      return {
        handle: found.handle,
        width: found.width,
        height: found.height,
        restored: found.restored === true,
      };
    } catch {
      // PowerShell couldn't run: the windows shown still answer.
      return undefined;
    }
  }

  /**
   * The window among those shown now. Undefined when none matches.
   * @param {{ window: string, app?: string }} request
   * @returns {Promise<{ sourceId: string, restored: boolean } | undefined>}
   */
  async function findShown(request) {
    const shown = pick(
      await ownedByApp(await sources({ width: 0, height: 0 }), request),
      request,
    );
    return shown ? { sourceId: shown.id, restored: false } : undefined;
  }

  /**
   * Starts the app the user picked, or on macOS opens it again, which
   * brings back a minimised window, and waits up to 20 s for its window.
   * The wait polls the windows shown only; on Windows, the script runs
   * once more to restore the window found. Only a path the user picked in
   * main's own dialog is ever started.
   * @param {{ window: string, app?: string, launch?: string }} request
   */
  async function launch(request) {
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
    for (;;) {
      await sleep(LAUNCH_POLL_MS);
      const shown = await findShown(request);
      if (shown) return (await restoreOnWindows(request)) ?? shown;
      if (now() >= deadline) return undefined;
    }
  }

  /** Why no window matched, as the task's row says it. */
  const notFound = (
    /** @type {{ window: string, app?: string, launch?: string }} */ request,
  ) =>
    new WindowCaptureError(
      "not_found",
      deps.platform === "darwin" && !request.launch
        ? // macOS lists no minimised window: only opening its app brings it back.
          `Couldn't find ${windowLabel(request)}'s window. If it's minimised, set Start it with so Ajour can bring it back`
        : `Couldn't find ${windowLabel(request)}'s window`,
    );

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
      assertSupported();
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
     * The system's file dialog to pick the app a capture starts, over
     * Ajour's window. Main keeps what the user picked, and starts only
     * such an app.
     */
    async chooseApp() {
      assertSupported();
      const selected = await deps.showOpenDialog({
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
      assertSupported();
      assertUnlocked();
      /** @type {{ handle?: number, sourceId?: string, width?: number, height?: number, restored: boolean } | undefined} */
      let found =
        (await restoreOnWindows(request)) ?? (await findShown(request));
      let launched = false;
      if (!found && request.launch) {
        found = await launch(request);
        launched = true;
      }
      if (!found) throw notFound(request);
      // A window brought up or started needs a moment to draw.
      await sleep(SETTLE_MS);
      assertUnlocked();
      const size = captureSize(found, deps.display());
      const windows = await ownedByApp(await sources(size), request);
      const { handle, sourceId } = found;
      const source =
        (handle !== undefined
          ? windows.find((one) => one.id.startsWith(`window:${handle}:`))
          : undefined) ??
        (sourceId !== undefined
          ? windows.find((one) => one.id === sourceId)
          : undefined) ??
        pick(windows, request);
      // The screen may have locked during the awaits above: the image goes
      // nowhere then.
      assertUnlocked();
      if (!source || source.thumbnail.isEmpty()) throw notFound(request);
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
  WINDOW_OWNERS_SCRIPT,
  WindowCaptureError,
  captureSize,
  captureSupported,
  createWindowCapture,
  parseCaptureRequest,
  restoreWindowCommand,
  windowMatches,
};
