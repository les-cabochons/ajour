// @ts-check
const path = require("node:path");

/*
 * A scheduled task reads a desktop app by window capture only (#1025, ADR
 * 0031): main brings the app's window up, captures that one window, never
 * the whole screen, and gives the window a PNG it sends as the first
 * message's image. Nothing here clicks in the app. The only keys it presses
 * are the few the user set in Settings (#1046): some before the capture,
 * such as Ctrl+2 for Outlook's calendar, and some after it, such as Ctrl+1
 * to put Outlook back on its mail, in that verified window only, while it
 * is in front. A capture never reaches an event, a log or diagnostics: only
 * how it went does, and how many keys were pressed, never which.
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
/** The most key presses before a capture, as the shared schema keeps them. */
const KEYS_MAX = 5;
/** How long the window has to redraw after the last press. */
const KEYS_SETTLE_MS = 1500;

/**
 * One press in the one form Settings saves it in
 * (`parseScheduledKeys` in packages/shared/scheduled-tasks.ts): modifiers in
 * the order Ctrl, Alt, Shift, Cmd, then one key. Enter, Delete and
 * Backspace aren't keys here. The user chooses the others, and what they do
 * in the app is the user's to decide. Main checks it again: it never trusts
 * the window.
 */
const KEY_PRESS =
  /^(Ctrl\+)?(Alt\+)?(Shift\+)?(Cmd\+)?([A-Z0-9]|F[1-9]|F1[0-2]|Up|Down|Left|Right|Home|End|PageUp|PageDown|Tab|Escape)$/;

/**
 * @typedef {"locked" | "not_found" | "launch_refused" | "launch_failed" | "unsupported_system" | "unverified" | "invalid_keys" | "not_in_front" | "focus_lost" | "no_permission" | "keys_failed"} WindowCaptureReason
 */

/**
 * How the keys after a capture went (#1046), when the task has some: how
 * many were pressed, and why not all, never which. They never fail a run.
 * `keysAfterWarning` is the sentence the run's notice shows when the user
 * can fix why they failed: Accessibility access, or keys Ajour couldn't
 * press. A lost focus, a lock or a closed window are expected, and warn of
 * nothing.
 * @typedef {{ keysAfter?: number, keysAfterFailure?: WindowCaptureReason, keysAfterWarning?: string }} KeysAfter
 */

/**
 * How the keys after went for a capture that failed after its first keys
 * ran, by its error, whatever the error: a native one from the system is
 * thrown as it is, so this keeps it beside the error rather than on it.
 * @type {WeakMap<object, KeysAfter>}
 */
const keysAfterOfError = new WeakMap();

/**
 * How the keys after went for the failed capture that threw `error`, or
 * undefined when it pressed none: main records it before it rethrows.
 * @param {unknown} error
 * @returns {KeysAfter | undefined}
 */
function keysAfterOf(error) {
  return typeof error === "object" && error !== null
    ? keysAfterOfError.get(error)
    : undefined;
}

/** Why a capture failed, with the sentence the task's row shows. */
class WindowCaptureError extends Error {
  /**
   * @param {WindowCaptureReason} reason
   * @param {string} message
   * @param {number} [keys] How many keys were pressed before it failed.
   */
  constructor(reason, message, keys) {
    super(message);
    this.reason = reason;
    if (keys !== undefined) this.keys = keys;
  }
}

const text = (/** @type {unknown} */ value, /** @type {number} */ max) =>
  typeof value === "string" && value.trim() !== "" && value.length <= max;

/**
 * The keys to press, or a thrown refusal: 1 to 5 presses, each in its one
 * form, Cmd only on macOS.
 * @param {unknown} value
 * @param {NodeJS.Platform | undefined} platform
 * @returns {string[]}
 */
function parseKeys(value, platform) {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > KEYS_MAX ||
    value.some(
      (press) =>
        typeof press !== "string" ||
        !KEY_PRESS.test(press) ||
        (platform !== "darwin" && press.split("+").includes("Cmd")),
    )
  ) {
    throw new WindowCaptureError(
      "invalid_keys",
      "Ajour can't press these keys. Set them again in the task's settings",
    );
  }
  return [...value];
}

/**
 * The window to read, as the window sends it, or a thrown refusal: words
 * the title holds, the app's name when set, the app to start when set, an
 * absolute path, and the keys to press first and after when set.
 * @param {unknown} value
 * @param {NodeJS.Platform} [platform] The system the keys are pressed on.
 * @returns {{ window: string, app?: string, launch?: string, keys?: string[], keysAfter?: string[] }}
 */
function parseCaptureRequest(value, platform) {
  const request = /** @type {Record<string, unknown>} */ (value);
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(request).some(
      (key) => !["window", "app", "launch", "keys", "keysAfter"].includes(key),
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
    ...(request.keys === undefined
      ? {}
      : { keys: parseKeys(request.keys, platform) }),
    ...(request.keysAfter === undefined
      ? {}
      : { keysAfter: parseKeys(request.keysAfter, platform) }),
  };
}

/** Windows' virtual key codes of the modifiers and the named keys. */
const WINDOWS_KEY_CODES = /** @type {Record<string, number>} */ ({
  Ctrl: 0x11,
  Alt: 0x12,
  Shift: 0x10,
  Tab: 0x09,
  Escape: 0x1b,
  PageUp: 0x21,
  PageDown: 0x22,
  End: 0x23,
  Home: 0x24,
  Left: 0x25,
  Up: 0x26,
  Right: 0x27,
  Down: 0x28,
});

/**
 * A press as Windows' virtual key codes, modifiers first: "Ctrl+2" is
 * [0x11, 0x32]. A letter or a digit is its own code, F1 is 0x70.
 * @param {string} press A press in its one form.
 * @returns {number[]}
 */
function windowsKeyCodes(press) {
  return press.split("+").map((part) => {
    const named = WINDOWS_KEY_CODES[part];
    if (named !== undefined) return named;
    if (/^F\d+$/.test(part)) return 0x70 + Number(part.slice(1)) - 1;
    return part.charCodeAt(0);
  });
}

/** The inclusive range of integers `from` to `to`. */
const range = (/** @type {number} */ from, /** @type {number} */ to) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

/**
 * The only virtual key codes the Windows script presses: the modifiers, the
 * named keys, digits, letters and F1 to F12. Enter, Delete and Backspace are
 * not in it. The script checks every code against this list again.
 */
const WINDOWS_ALLOWED_CODES = [
  ...Object.values(WINDOWS_KEY_CODES),
  ...range(0x30, 0x39),
  ...range(0x41, 0x5a),
  ...range(0x70, 0x7b),
];

/** macOS' key codes of the keys that aren't characters, on any layout. */
const MAC_KEY_CODES = /** @type {Record<string, number>} */ ({
  F1: 122,
  F2: 120,
  F3: 99,
  F4: 118,
  F5: 96,
  F6: 97,
  F7: 98,
  F8: 100,
  F9: 101,
  F10: 109,
  F11: 103,
  F12: 111,
  Left: 123,
  Right: 124,
  Down: 125,
  Up: 126,
  Home: 115,
  End: 119,
  PageUp: 116,
  PageDown: 121,
  Tab: 48,
  Escape: 53,
});

/** The modifiers' names in a macOS press, as the script reads them. */
const MAC_MODIFIERS = /** @type {Record<string, string>} */ ({
  Ctrl: "control down",
  Alt: "option down",
  Shift: "shift down",
  Cmd: "command down",
});

/**
 * The keys the character keys of a Mac keyboard have, Return (36), Tab (48)
 * and Space (49) left out: the macOS script asks the layout in use which of
 * them types a letter or a digit.
 */
const MAC_LAYOUT_CODES = range(0, 50).filter(
  (code) => ![36, 48, 49].includes(code),
);

/** The number row's key of each digit, where the layout types it with Shift. */
const MAC_NUMBER_ROW = /** @type {Record<string, number>} */ ({
  1: 18,
  2: 19,
  3: 20,
  4: 21,
  5: 23,
  6: 22,
  7: 26,
  8: 28,
  9: 25,
  0: 29,
});

/**
 * The presses as the macOS script takes them: a letter or a digit as the
 * character to type, any other key by its key code, and the modifiers held.
 * @param {readonly string[]} keys Presses in their one form.
 * @returns {Array<{ key?: string, code?: number, using: string[] }>}
 */
function macKeyPresses(keys) {
  return keys.map((press) => {
    const parts = press.split("+");
    const key = /** @type {string} */ (parts.pop());
    const using = parts.map(
      (part) => /** @type {string} */ (MAC_MODIFIERS[part]),
    );
    const code = MAC_KEY_CODES[key];
    return code === undefined
      ? { key: key.toLowerCase(), using }
      : { code, using };
  });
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

/**
 * Presses the task's keys in one window on Windows (#1046). The window's
 * handle and the presses come in the environment, as numbers only, each
 * checked again against the keys allowed (never Enter, Delete or
 * Backspace): each press a list of virtual key codes, modifiers first,
 * presses apart by `;`. With `AJOUR_KEYS_RAISE` at 1 (the keys before a
 * capture, or after one with none before) it brings the window in front,
 * raising it again every 100 ms until it is, for up to 2 s, since a window
 * just restored can take longer than one try, and answers `not_in_front`
 * with nothing pressed when it never comes; at 0 (the keys after a capture
 * that pressed some first) it never does, so a window the user moved to
 * meanwhile keeps its focus and nothing is pressed. The window counts as in
 * front when the window in front is it, another of its app's process, or a
 * popup one of them owns (#1061): the new Outlook's process has several top-level windows, and the
 * one its main window handle names isn't always the one Windows reports in
 * front. It presses each with `AjourKeys.PressIn`, which checks that the
 * app's window is in front right before one `SendInput` call, and again
 * right after it. `SendInput` queues its keys, down in order then up in
 * reverse, with no other input between them, and Windows delivers them to
 * the window in front later. Windows has no way to send a press with its
 * modifiers to one window only, so this is best effort: focus can still
 * move between the check and the call, or after the call while the keys
 * wait in the queue, and the check after the call can still see the window
 * in front before they are delivered. It narrows the race and catches most
 * focus changes, stopping as `focus_lost` with nothing more pressed, but a
 * change it misses sends that press to the window that took focus (ADR
 * 0031). When Windows inserts only part of a press, or the call throws,
 * every key it pushed down and didn't let go is let go, modifiers included,
 * so none stays held.
 * It answers `{ result, pressed }`: `pressed`, `not_in_front`,
 * `focus_lost`, `gone` when
 * the window closed, or `failed` when Windows took fewer keys than sent.
 */
const PRESS_KEYS_SCRIPT = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AjourKeys {
  [StructLayout(LayoutKind.Sequential)] public struct KeyInput { public ushort Vk; public ushort Scan; public uint Flags; public uint Time; public IntPtr Extra; }
  // Only sizes the union as Windows expects it: no pointer input is sent.
  [StructLayout(LayoutKind.Sequential)] public struct PointerInput { public int X; public int Y; public uint Data; public uint Flags; public uint Time; public IntPtr Extra; }
  [StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public PointerInput Pointer; [FieldOffset(0)] public KeyInput Key; }
  [StructLayout(LayoutKind.Sequential)] public struct Input { public uint Type; public InputUnion Union; }
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr window);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, IntPtr processId);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] inputs, int size);
  // The window in front, the call that inserts the keys, and the one that
  // brings the window in front. Only the tests replace them, to press
  // nothing in a real app and bring no window in front.
  public static Func<IntPtr> Front = () => GetForegroundWindow();
  public static Func<Input[], uint> Send = (inputs) => SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(Input)));
  public static Action<IntPtr> Raise = (window) => RaiseNow(window);
  // Restores the window when minimised and asks Windows to bring it in
  // front. Windows lets a process do that only with the input of the window
  // in front now, so the call runs attached to it.
  static void RaiseNow(IntPtr window) {
    IntPtr front = GetForegroundWindow();
    uint frontThread = GetWindowThreadProcessId(front, IntPtr.Zero);
    uint own = GetCurrentThreadId();
    bool attached = frontThread != 0 && frontThread != own && AttachThreadInput(own, frontThread, true);
    try {
      if (IsIconic(window)) ShowWindow(window, 9);
      BringWindowToTop(window);
      SetForegroundWindow(window);
    } finally {
      if (attached) AttachThreadInput(own, frontThread, false);
    }
  }
  static Input KeyEvent(ushort code, bool up) {
    Input input = new Input();
    input.Type = 1;
    input.Union.Key.Vk = code;
    uint flags = up ? 2u : 0u;
    // Page Up to Down: the navigation keys, not the keypad's.
    if (code >= 0x21 && code <= 0x28) flags |= 1u;
    input.Union.Key.Flags = flags;
    return input;
  }
  static uint ProcessOf(IntPtr window) {
    uint process = 0;
    if (window != IntPtr.Zero) GetWindowThreadProcessId(window, out process);
    return process;
  }
  // Whether the window in front is the window, or another of its app's
  // process, or a popup one of them owns: the app's window, as Windows
  // reports it in front.
  public static bool AppInFront(IntPtr window) {
    IntPtr front = Front();
    if (front == window) return true;
    uint process = ProcessOf(window);
    if (process == 0 || front == IntPtr.Zero) return false;
    // GA_ROOTOWNER: the window that owns the popup, up the chain.
    return ProcessOf(front) == process || ProcessOf(GetAncestor(front, 3)) == process;
  }
  // Presses one combo in the window: "pressed", "lost_before" with nothing
  // sent, "lost_after" when the window was no longer in front right after
  // the call, or "failed" when Windows took fewer keys than sent.
  // Everything is ready before the first check, so the check and the call
  // run back to back. Best effort only: SendInput queues the keys and
  // Windows delivers them later, so focus that moves after the second check
  // and before delivery goes unseen.
  public static string PressIn(IntPtr window, ushort[] codes) {
    int count = codes.Length;
    Input[] inputs = new Input[count * 2];
    for (int i = 0; i < count; i++) {
      inputs[i] = KeyEvent(codes[i], false);
      inputs[count * 2 - 1 - i] = KeyEvent(codes[i], true);
    }
    if (!AppInFront(window)) return "lost_before";
    // How many of the inputs Windows inserted; -1 while unknown.
    long sent = -1;
    try {
      sent = Send(inputs);
    } finally {
      if (sent != inputs.Length) Release(codes, sent);
    }
    if (sent != inputs.Length) return "failed";
    return AppInFront(window) ? "pressed" : "lost_after";
  }
  // Lets go of each key whose down Windows inserted and whose up it didn't,
  // the last down first, one call each. When the call threw, what it
  // inserted is unknown, so every key of the press is let go: a key up for
  // a key that isn't down does nothing.
  static void Release(ushort[] codes, long sent) {
    int count = codes.Length;
    for (int i = count - 1; i >= 0; i--) {
      bool down = sent < 0 || i < sent;
      bool up = sent >= 0 && count * 2 - 1 - i < sent;
      if (!down || up) continue;
      try { Send(new Input[] { KeyEvent(codes[i], true) }); } catch (Exception) { }
    }
  }
}
'@
$handle = [IntPtr][long]$env:AJOUR_KEYS_WINDOW
$allowed = @(${WINDOWS_ALLOWED_CODES.join(",")})
$presses = New-Object System.Collections.Generic.List[object]
foreach ($press in ([string]$env:AJOUR_KEYS).Split(';')) {
  $codes = [UInt16[]]@($press.Split(',') | ForEach-Object { [UInt16]::Parse($_) })
  if ($codes.Length -lt 1 -or $codes.Length -gt 5 -or @($codes | Where-Object { $allowed -notcontains [int]$_ }).Length -gt 0) { throw 'Not a press.' }
  $presses.Add($codes)
}
if ($presses.Count -lt 1 -or $presses.Count -gt 5) { throw 'Not the keys to press.' }
if (-not [AjourKeys]::IsWindow($handle)) { @{ result = 'gone'; pressed = 0 } | ConvertTo-Json -Compress; exit 0 }
$inFront = [AjourKeys]::AppInFront($handle)
if (-not $inFront -and $env:AJOUR_KEYS_RAISE -eq '1') {
  # A window just restored can take a while to come in front, and Windows
  # may refuse the first try: it is raised again until it is in front, for
  # up to 2 s.
  $tries = 0
  while (-not $inFront -and $tries -lt 20) {
    [AjourKeys]::Raise.Invoke($handle)
    Start-Sleep -Milliseconds 100
    $tries += 1
    $inFront = [AjourKeys]::AppInFront($handle)
  }
  if (-not $inFront) { @{ result = 'not_in_front'; pressed = 0 } | ConvertTo-Json -Compress; exit 0 }
  # In front: a moment for it to take the keyboard.
  Start-Sleep -Milliseconds 300
}
$pressed = 0
foreach ($codes in $presses) {
  $done = [AjourKeys]::PressIn($handle, $codes)
  if ($done -eq 'lost_before') { @{ result = 'focus_lost'; pressed = $pressed } | ConvertTo-Json -Compress; exit 0 }
  if ($done -ne 'pressed' -and $done -ne 'lost_after') { @{ result = 'failed'; pressed = $pressed } | ConvertTo-Json -Compress; exit 0 }
  $pressed += 1
  if ($done -eq 'lost_after') { @{ result = 'focus_lost'; pressed = $pressed } | ConvertTo-Json -Compress; exit 0 }
  Start-Sleep -Milliseconds 150
}
@{ result = 'pressed'; pressed = $pressed } | ConvertTo-Json -Compress
`;

/**
 * The fixed PowerShell command that presses the keys in one window, run
 * with `execFile` and no shell: the script goes encoded, and the window's
 * handle and the keys' codes only in the environment.
 * @param {number} handle The window's handle.
 * @param {readonly string[]} keys Presses in their one form.
 * @param {Record<string, string | undefined>} env
 * @param {boolean} [raise] Whether it may bring the window in front first.
 */
function pressKeysCommand(handle, keys, env, raise = true) {
  return {
    file: "powershell.exe",
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      Buffer.from(PRESS_KEYS_SCRIPT, "utf16le").toString("base64"),
    ],
    options: {
      env: {
        ...env,
        AJOUR_KEYS_WINDOW: String(handle),
        AJOUR_KEYS: keys
          .map((press) => windowsKeyCodes(press).join(","))
          .join(";"),
        AJOUR_KEYS_RAISE: raise ? "1" : "0",
      },
      windowsHide: true,
      shell: false,
      timeout: 15_000,
    },
  };
}

/**
 * Presses the task's keys in one window on macOS (#1046), with none of the
 * task's words in the script: the window's number and the presses come in
 * the environment, and the script checks their shape again. It brings the
 * window's app in front when `AJOUR_KEYS_RAISE` is 1, never when it is 0
 * (the keys after a capture that pressed some first), then, right before
 * each press, checks that the
 * window is the one in front and its app the frontmost, and stops with
 * `focus_lost` when not. Each key goes to the window owner's process only,
 * as a key down and a key up with the modifiers' flags, through
 * `CGEventPostToPid`: a window that takes focus meanwhile, Ajour's own
 * included, never gets one. A letter or a digit goes as the key that types
 * it on the user's keyboard layout, found by asking the layout, so a press
 * is never another key; a letter the layout can't type fails the run, and a
 * digit it types only with Shift goes as its number-row key. A key the
 * script pushed down and didn't let go, when a post throws, is let go
 * before it answers. Posting keys needs Accessibility access, which main
 * checks first (`isTrustedAccessibilityClient`).
 */
const MAC_PRESS_KEYS_SCRIPT = `ObjC.import('CoreGraphics')
ObjC.import('AppKit')
;(() => {
  const env = $.NSProcessInfo.processInfo.environment
  const read = (name) => ObjC.unwrap(env.objectForKey(name))
  const answer = (result, pressed) => JSON.stringify({ result, pressed })
  const target = Number(read('AJOUR_KEYS_WINDOW'))
  let presses
  try {
    presses = JSON.parse(read('AJOUR_KEYS'))
  } catch (error) {
    return answer('failed', 0)
  }
  // Each modifier's flag on a key event.
  const flags = { 'control down': 0x40000, 'option down': 0x80000, 'shift down': 0x20000, 'command down': 0x100000 }
  // The only key codes it presses as such: Enter, Delete and Backspace are not here.
  const allowedCodes = ${JSON.stringify(Object.values(MAC_KEY_CODES))}
  const valid = Number.isInteger(target) && Array.isArray(presses) && presses.length >= 1 && presses.length <= 5 &&
    presses.every((press) => press !== null && typeof press === 'object' && Array.isArray(press.using) &&
      press.using.every((one) => Object.prototype.hasOwnProperty.call(flags, one)) &&
      ((typeof press.key === 'string' && /^[a-z0-9]$/.test(press.key)) || (Number.isInteger(press.code) && allowedCodes.includes(press.code))))
  if (!valid) return answer('failed', 0)
  // The key that types a character on the keyboard layout in use, among the
  // keys that type characters, never Return (36), Tab (48) or Space (49).
  const typed = (code) => {
    const length = Ref()
    const chars = Ref()
    $.CGEventKeyboardGetUnicodeString($.CGEventCreateKeyboardEvent(null, code, true), 1, length, chars)
    return length[0] === 1 ? String.fromCharCode(chars[0]) : ''
  }
  const layoutCodes = ${JSON.stringify(MAC_LAYOUT_CODES)}
  const numberRow = ${JSON.stringify(MAC_NUMBER_ROW)}
  let keys
  try {
    keys = presses.map((press) => {
      let code = press.code
      if (press.key !== undefined) {
        code = layoutCodes.find((one) => typed(one) === press.key)
        if (code === undefined) code = numberRow[press.key]
      }
      return { code, flags: press.using.reduce((all, one) => all | flags[one], 0) }
    })
  } catch (error) {
    return answer('failed', 0)
  }
  if (keys.some((key) => !Number.isInteger(key.code))) return answer('failed', 0)
  const onScreen = () => ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, $.kCGNullWindowID))) || []
  const mine = onScreen().find((one) => one.kCGWindowNumber === target)
  if (!mine) return answer('gone', 0)
  const pid = mine.kCGWindowOwnerPID
  if (!Number.isInteger(pid) || pid <= 0) return answer('gone', 0)
  const inFront = () => {
    const top = onScreen().find((one) => one.kCGWindowLayer === 0)
    const app = $.NSWorkspace.sharedWorkspace.frontmostApplication
    return top !== undefined && top.kCGWindowNumber === target && !app.isNil() && app.processIdentifier === pid
  }
  if (read('AJOUR_KEYS_RAISE') === '1' && !inFront()) {
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid)
    // Activated again every 100 ms until the window is in front, for up to 2 s.
    for (let tries = 0; tries < 20 && !inFront(); tries += 1) {
      if (!app.isNil()) app.activateWithOptions($.NSApplicationActivateIgnoringOtherApps)
      delay(0.1)
    }
    if (!inFront()) return answer('not_in_front', 0)
    delay(0.3)
  }
  // To the window owner's process only, never to the window in front.
  const post = (key, down) => {
    const event = $.CGEventCreateKeyboardEvent(null, key.code, down)
    $.CGEventSetFlags(event, key.flags)
    $.CGEventPostToPid(pid, event)
  }
  // The keys this script pushed down and hasn't let go yet.
  const held = []
  let pressed = 0
  let result = 'pressed'
  try {
    for (const key of keys) {
      if (!inFront()) {
        result = 'focus_lost'
        break
      }
      held.push(key)
      post(key, true)
      post(key, false)
      held.pop()
      pressed += 1
      delay(0.15)
    }
  } catch (error) {
    result = 'failed'
  } finally {
    // A key up for a key that isn't down does nothing.
    for (const key of held.reverse()) {
      try {
        post(key, false)
      } catch (error) {
        // Nothing more it can do.
      }
    }
  }
  return answer(result, pressed)
})()
`;

/**
 * The fixed osascript command that presses the keys in one window on macOS,
 * run with `execFile` and no shell: the script is fixed, and the window's
 * number and the presses only in the environment.
 * @param {number} id The window's number.
 * @param {readonly string[]} keys Presses in their one form.
 * @param {Record<string, string | undefined>} env
 * @param {boolean} [raise] Whether it may bring the window's app in front.
 */
function macPressKeysCommand(id, keys, env, raise = true) {
  return {
    file: "osascript",
    args: ["-l", "JavaScript", "-e", MAC_PRESS_KEYS_SCRIPT],
    options: {
      env: {
        ...env,
        AJOUR_KEYS_WINDOW: String(id),
        AJOUR_KEYS: JSON.stringify(macKeyPresses(keys)),
        AJOUR_KEYS_RAISE: raise ? "1" : "0",
      },
      shell: false,
      timeout: 15_000,
    },
  };
}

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
 *   accessibilityTrusted?: () => boolean,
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

  /**
   * Presses `keys` in the window found, and answers how many it pressed.
   * Throws when the window lost focus, the system refused the keys, or they
   * couldn't be pressed. `raise` lets the script bring the window in front
   * first; without it, a window not in front gets nothing.
   * @param {{ handle?: number, sourceId?: string }} found
   * @param {{ window: string, app?: string }} request
   * @param {readonly string[]} keys
   * @param {boolean} raise
   * @returns {Promise<number>}
   */
  async function pressKeys(found, request, keys, raise) {
    const label = windowLabel(request);
    const keysFailedError = (/** @type {number} */ pressed) =>
      new WindowCaptureError(
        "keys_failed",
        `Couldn't press the keys in ${label}'s window`,
        pressed,
      );
    const accessibilityError = (/** @type {number} */ pressed) =>
      new WindowCaptureError(
        "no_permission",
        `Ajour needs Accessibility access to press keys in ${label}. Turn on Ajour in System Settings › Privacy & Security › Accessibility`,
        pressed,
      );
    // The window's handle on Windows, its number on macOS: the one the
    // source's id carries, `window:<id>:0`, when PowerShell gave none.
    const id =
      found.handle ??
      Number(/^window:(\d+):/.exec(found.sourceId ?? "")?.[1] ?? NaN);
    if (!Number.isSafeInteger(id) || id <= 0) throw keysFailedError(0);
    const env = deps.env ?? process.env;
    if (deps.platform === "darwin" && deps.accessibilityTrusted?.() === false) {
      throw accessibilityError(0);
    }
    const command =
      deps.platform === "win32"
        ? pressKeysCommand(id, keys, env, raise)
        : macPressKeysCommand(id, keys, env, raise);
    /** @type {{ result?: unknown, pressed?: unknown }} */
    let answer;
    try {
      const { stdout } = await deps.execFile(
        command.file,
        command.args,
        command.options,
      );
      answer = JSON.parse(stdout.trim());
    } catch {
      throw keysFailedError(0);
    }
    const pressed =
      typeof answer?.pressed === "number" && Number.isInteger(answer.pressed)
        ? answer.pressed
        : 0;
    switch (answer?.result) {
      case "pressed":
        return pressed;
      case "not_in_front":
        throw new WindowCaptureError(
          "not_in_front",
          `Ajour couldn't bring ${label}'s window in front to press its keys`,
          pressed,
        );
      case "focus_lost":
        throw new WindowCaptureError(
          "focus_lost",
          `Another window came in front while Ajour pressed the keys in ${label}`,
          pressed,
        );
      case "gone":
        throw notFound(request);
      default:
        throw keysFailedError(pressed);
    }
  }

  /**
   * The capture of the window found, once it is ready.
   * @param {{ handle?: number, sourceId?: string, width?: number, height?: number }} found
   * @param {{ window: string, app?: string }} request
   */
  async function read(found, request) {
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
    return { image: source.thumbnail.toDataURL(), width, height };
  }

  /**
   * Presses the keys after a capture (#1046) in the window it reached, once
   * the capture is over, whether it succeeded or failed, and answers how
   * they went. It never throws: the run doesn't fail for them, and the
   * image stays. Nothing is pressed behind a lock, nor in a window no
   * longer in front: when the first keys brought the window in front, it
   * stays the user's choice to leave it (`raise` false).
   * @param {{ handle?: number, sourceId?: string }} found
   * @param {{ window: string, app?: string, keys?: string[], keysAfter?: string[] }} request
   * @returns {Promise<KeysAfter>}
   */
  async function pressKeysAfter(found, request) {
    if (!request.keysAfter) return {};
    try {
      assertUnlocked();
      return {
        keysAfter: await pressKeys(
          found,
          request,
          request.keysAfter,
          !request.keys,
        ),
      };
    } catch (error) {
      const failure =
        error instanceof WindowCaptureError ? error.reason : "keys_failed";
      const warning =
        failure === "no_permission" && error instanceof Error
          ? // The same words as for the keys first.
            error.message
          : failure === "keys_failed"
            ? `Couldn't press the keys to press after in ${windowLabel(request)}'s window, so it may not be back as it was`
            : undefined;
      return {
        keysAfter: error instanceof WindowCaptureError ? (error.keys ?? 0) : 0,
        keysAfterFailure: failure,
        ...(warning ? { keysAfterWarning: warning } : {}),
      };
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
     * Captures the window `value` names as a PNG data URL, after pressing
     * its keys in it when it has some, then presses its keys after, when it
     * has some (`pressKeysAfter`). Throws a `WindowCaptureError` when the
     * screen is locked, the app couldn't start, no window matched within 20
     * seconds, or its first keys couldn't be pressed in that window. For an
     * error thrown after the first keys ran, whatever its kind,
     * `keysAfterOf` answers how the keys after went.
     * @param {unknown} value
     */
    async capture(value) {
      const request = parseCaptureRequest(value, deps.platform);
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
      let keys = 0;
      if (request.keys) {
        keys = await pressKeys(found, request, request.keys, true);
      }
      // The window is reached and its first keys ran: the keys after are
      // pressed whether the capture below succeeds or fails.
      /** @type {Awaited<ReturnType<typeof read>>} */
      let image;
      try {
        if (request.keys) {
          // The app redraws, such as Outlook turning to its calendar.
          await sleep(KEYS_SETTLE_MS);
          assertUnlocked();
        }
        image = await read(found, request);
      } catch (error) {
        const after = await pressKeysAfter(found, request);
        if (
          after.keysAfter !== undefined &&
          typeof error === "object" &&
          error !== null
        ) {
          keysAfterOfError.set(error, after);
        }
        throw error;
      }
      return {
        ...image,
        launched,
        restored: found.restored,
        keys,
        ...(await pressKeysAfter(found, request)),
      };
    },
  };
}

module.exports = {
  CAPTURE_WIDTH_MAX,
  KEYS_SETTLE_MS,
  LAUNCH_WAIT_MS,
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
};
