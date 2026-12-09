const {
  protectedRepositoryFolders,
  createFolderChooser,
  createCloneChooser,
} = require("./repository-folders.cjs");
const { execFile } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { existsSync, readdirSync } = require("node:fs");
const fsPromises = require("node:fs/promises");
const { stat } = fsPromises;
const os = require("node:os");
const http = require("node:http");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  powerMonitor,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  systemPreferences,
  Tray,
  WebContentsView,
} = require("electron");
// On its own line so the IPC check in code-standards.md can tell this import
// from any other use of the object: only `createIpcListeners` may take it.
const { ipcMain } = require("electron");
const { autoUpdater } = require("electron-updater");
const {
  buildAppMenuTemplate,
  findAppMenuRoleItem,
  getAppMenuModel,
} = require("./app-menu.cjs");
const { createAutomaticUpdateController } = require("./automatic-update.cjs");
const {
  createCliCommandController,
  cliInstallDirectory,
} = require("./cli-command.cjs");
const {
  createInstructionController,
  registerInstructionIpc,
} = require("./agent-instructions.cjs");
const { createTrayPanelController } = require("./tray-panel.cjs");
const { createManualRedirectFetch } = require("./manual-redirect-fetch.cjs");
const {
  createPowerShellRegistry,
  createWindowsUserPath,
  createMacosCommandLink,
} = require("./cli-path.cjs");
const {
  MAC_ICON_SYMBOLS,
  objectActionIdOf,
  buildContextMenuTemplate,
  buildEditContextMenuTemplate,
  getPopupPosition,
  normalizeContextMenuItems,
} = require("./context-menu.cjs");
const {
  pluginInstallResultOf,
  selectPluginArchive,
} = require("./plugin-install.cjs");
const { createSafeStorageCipher } = require("./secret-cipher.cjs");
const { createBrokerNetwork } = require("./broker-transport.cjs");
const { PLUGIN_SCHEME } = require("./plugin-renderer-policy.cjs");
const {
  createPluginRendererRuntime,
} = require("./plugin-renderer-runtime.cjs");
const { launchSandboxRefusal } = require("./plugin-sandbox.cjs");
const {
  PROCESS_RECORD_FILE,
  createProcessRecord,
  sweepOrphanedRenderers,
} = require("./plugin-renderer-sweep.cjs");
const { createPluginCatalogService } = require("./plugin-catalog.cjs");
const { isOfficialSourceUrl } = require("./plugin-sources.cjs");
const {
  loadPluginCatalogSettings,
  savePluginCatalogSettings,
} = require("./plugin-catalog-settings.cjs");
const {
  clearDevelopmentPluginDirectories,
  loadDevelopmentPluginDirectories,
  saveDevelopmentPluginDirectories,
  selectDevelopmentPluginDirectory,
} = require("./development-plugin-settings.cjs");
const { createIpcListeners, refusedSender } = require("./ipc-listeners.cjs");
const {
  createWindowCapture,
  keysAfterOf,
  WindowCaptureError,
} = require("./window-capture.cjs");
const { createSystemNotices } = require("./system-notices.cjs");
const {
  closeActionOf,
  createTrayController,
  firstCloseNotice,
  loadWindowSettings,
  saveWindowSettings,
} = require("./keep-running.cjs");
const { createLocalLogs } = require("./local-logs.cjs");
const {
  createLocalLogQuery,
  INVALID_LOG_QUERY,
} = require("./local-log-query.cjs");
const {
  loadDesktopBootstrapLocalState,
} = require("./local-state-bootstrap.cjs");
const {
  apiLaunchOf,
  apiStopOf,
  createLaunchContext,
  createMainEvents,
  loadLocalLogFile,
  loadMainEmitter,
  loadMainSink,
  readLaunchVersion,
  triggerOf,
  writeLaunchVersion,
} = require("./main-events.cjs");
const { classifyNavigation } = require("./navigation.cjs");
const { stopWithin } = require("./stop-within.cjs");
const {
  getPlatformWindowChromeOptions,
  getWindowsTitleBarOverlay,
} = require("./window-chrome.cjs");
const { watchWindow } = require("./window-recovery.cjs");
const {
  addWindowApiToken,
  createWindowApiToken,
} = require("./window-api-token.cjs");
const {
  createUpdateCheckCoordinator,
  fetchReleaseNotes,
  isAllowedReleaseUrl,
} = require("./update-check.cjs");

// On macOS, safeStorage keeps its key in a keychain item named after the
// app, so a development build takes a name of its own and never touches the
// release build's key. A release build never changes its name: that would
// lose the key, and every saved secret with it. The data folder is pinned
// below, so the name doesn't move it.
if (!app.isPackaged) app.setName("Ajour Dev");

// A development build keeps its data in a folder of its own, so it never
// opens the release build's vault with another key. AJOUR_USER_DATA_PATH
// still points either build anywhere.
const DESKTOP_USER_DATA_DIRNAME = app.isPackaged ? "Ajour" : "Ajour Dev";
const stableUserDataPath =
  process.env.AJOUR_USER_DATA_PATH ??
  path.join(app.getPath("appData"), DESKTOP_USER_DATA_DIRNAME);
if (app.getPath("userData") !== stableUserDataPath) {
  app.setPath("userData", stableUserDataPath);
}

// Windows shows notifications for the installer's Start menu shortcut, whose
// app ID is electron-builder's appId.
if (process.platform === "win32" && app.isPackaged) {
  app.setAppUserModelId("com.lescabochons.ajour");
}

// The main process's wide events (docs/logging-strategy.md). Units can start
// at once: the package loads below, the way the local API does, and takes
// over what was recorded meanwhile.
const events = createMainEvents();
const launch = createLaunchContext({
  version: app.getVersion(),
  packaged: app.isPackaged,
  // The packaged build's commit, which electron-builder injects.
  commit: /** @type {{ buildCommit?: string }} */ (require("../package.json"))
    .buildCommit,
  platform: process.platform,
  arch: process.arch,
  electron: process.versions.electron,
  randomUUID,
});
// Why the app quits, for app.quit: what set it off, or "other".
let quitTrigger = "other";

process.on("uncaughtExceptionMonitor", (error, origin) => {
  if (origin === "uncaughtException") {
    recordAppError(error, "uncaught_exception");
  }
});
// Node has no observe-only event for rejections, and a listener silences
// its warning. Events go nowhere by default, so the warning is kept.
process.on("unhandledRejection", (reason) => {
  recordAppError(reason, "unhandled_rejection");
  process.emitWarning(
    `Unhandled promise rejection: ${describeRejection(reason)}`,
    "UnhandledPromiseRejectionWarning",
  );
});

const hasSingleInstanceLock = app.requestSingleInstanceLock();

protocol.registerSchemesAsPrivileged([
  {
    scheme: "app",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
  {
    // Each plugin's origin, `ajour-plugin://<id>` (plugin-renderer-runtime.cjs).
    // Standard and secure only: no service workers, no CSP bypass, no fetch
    // of it from anywhere else, no code cache.
    scheme: PLUGIN_SCHEME,
    privileges: { standard: true, secure: true },
  },
]);

const staticRoot = app.isPackaged
  ? path.join(process.resourcesPath, "dist-desktop")
  : path.resolve(__dirname, "../../web/dist-desktop");
const iconPath = app.isPackaged
  ? path.join(process.resourcesPath, "assets", "ajour-icon.png")
  : path.resolve(__dirname, "../../../assets/ajour-icon.png");
const preloadPath = path.resolve(__dirname, "preload.cjs");
const INTERNAL_APP_API_HOST = process.env.AJOUR_APP_API_HOST ?? "127.0.0.1";
const INTERNAL_APP_API_PORT = Number(process.env.AJOUR_APP_API_PORT ?? 8787);
// The local API answers only requests that carry this launch's token, which
// main adds to the window's. It's kept in memory and never written anywhere.
const windowApiToken = createWindowApiToken();
const internalAppApiRuntimeRoot = app.isPackaged
  ? path.join(process.resourcesPath, "internal-app-runtime")
  : path.resolve(__dirname, "../../..");
const internalAppApiEntryPath = app.isPackaged
  ? path.join(internalAppApiRuntimeRoot, "apps/api/src/server.ts")
  : path.resolve(__dirname, "../../api/src/server.ts");

const wideEventsRoot = path.join(
  internalAppApiRuntimeRoot,
  "packages/wide-events",
);
// The local log file (ADR 0014): off until the user turns it on, and then
// one NDJSON file per UTC day in userData/logs/events. Only the process that
// holds the single instance lock opens it: the one that lost the lock opens
// nothing, so its app.lock_refused event never reaches the file.
const localLogDirectory = path.join(app.getPath("userData"), "logs", "events");
const localLogs = createLocalLogs({
  settingsPath: path.join(app.getPath("userData"), "local-log-settings.json"),
  directory: localLogDirectory,
  openPath: (directory) => shell.openPath(directory),
  events,
  launchId: launch.launch_id,
  // The window's forwarding follows whether main is writing (#440).
  onWritingChange: () => sendWideEventsForwarding(),
  open: (settings) =>
    hasSingleInstanceLock
      ? loadLocalLogFile({
          packageRoot: wideEventsRoot,
          directory: localLogDirectory,
          settings,
        })
      : null,
});
// The one sink of main's events and the local API's: the console with
// AJOUR_WIDE_EVENTS=console, and the local log file. Undefined when the
// package can't load, so the local API falls back to the switch.
const mainEventSink = loadMainSink({
  packageRoot: wideEventsRoot,
  sinkSwitch: process.env.AJOUR_WIDE_EVENTS,
  logFile: localLogs.file,
}).catch(() => undefined);
void loadMainEmitter({
  packageRoot: wideEventsRoot,
  launch,
  homeDirectory: app.getPath("home"),
  userDataPath: app.getPath("userData"),
  sink: mainEventSink,
}).then(
  (createEmitter) => events.attach(createEmitter),
  () => events.abandon(),
);

let internalAppApiServer = null;
let internalAppApiStartPromise = null;
let internalAppApiStopPromise = null;
let internalAppApiModulePromise = null;
let desktopBootstrapLocalState;
let developmentPluginDirectoriesOverride;
let mainWindow = null;
let gracefulQuitStarted = false;
let pluginCatalogRefreshPromise = null;
let pluginCatalogRefreshTimer = null;
// Unsigned local macOS builds cannot update to a Developer ID signed release.
const macSignedRelease = /** @type {{ macSignedRelease?: boolean }} */ (
  require("../package.json")
).macSignedRelease;
const automaticUpdatesEnabled =
  app.isPackaged &&
  (process.platform === "win32" ||
    (process.platform === "darwin" && macSignedRelease === true));
const appMenuModel = getAppMenuModel({
  platform: process.platform,
  developmentBuild: !app.isPackaged,
  appName: app.name,
});
const checkForUpdatesCoordinated = createUpdateCheckCoordinator();
// What's new reads the notes through the same cache and backoff as checks.
const releaseNotesCoordinated = createUpdateCheckCoordinator({
  checkForUpdatesImpl: fetchReleaseNotes,
});
const automaticUpdateController = createAutomaticUpdateController({
  autoUpdater,
  isEnabled: automaticUpdatesEnabled,
  checkForUpdates: (track, report) =>
    checkForUpdatesCoordinated({
      track,
      currentVersion: app.getVersion(),
      fetchImpl: net.fetch,
      report,
    }),
  onStateChanged: (state) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("ajour:update-state-changed", state);
    }
  },
  dialog,
  getMainWindow: () => mainWindow,
  prepareToInstall: prepareToInstallUpdate,
  resetInstallPreparation: cancelUpdateInstallPreparation,
  events,
});

const developmentPluginSettingsPath = path.join(
  app.getPath("userData"),
  "development-plugins.json",
);
const pluginCatalogSettingsPath = path.join(
  app.getPath("userData"),
  "plugin-catalog-settings.json",
);
let pluginCatalogSettings = loadPluginCatalogSettings(
  pluginCatalogSettingsPath,
);
/** Saves the catalog settings with `changes`, keeping the rest. */
function updatePluginCatalogSettings(changes) {
  pluginCatalogSettings = savePluginCatalogSettings(pluginCatalogSettingsPath, {
    ...pluginCatalogSettings,
    ...changes,
  });
  return pluginCatalogSettings;
}

// Whether closing the window keeps Ajour running, and whether the first
// close's notice has shown (keep-running.cjs). Main reads it before the
// window exists.
const windowSettingsPath = path.join(
  app.getPath("userData"),
  "window-settings.json",
);
let windowSettings = loadWindowSettings(windowSettingsPath);
/**
 * Saves the window settings with `changes`, keeping the rest. Throws when the
 * file can't be written, and keeps the settings as they were.
 */
function updateWindowSettings(changes) {
  windowSettings = saveWindowSettings(windowSettingsPath, {
    ...windowSettings,
    ...changes,
  });
  return windowSettings;
}
// Set when Windows asks to end the session: closing the window then quits.
let sessionEnding = false;

// The tray icon, or menu bar item on macOS, while Ajour keeps running.
const tray = createTrayController({
  platform: process.platform,
  createTray: () => new Tray(trayIcon()),
  buildMenu: (template) => Menu.buildFromTemplate(template),
  onAction: runTrayAction,
  onPanelRequested: () => trayPanel.toggle(),
  imageForState: (running) => trayIcon(running),
});

const trayPanel = createTrayPanelController({
  platform: process.platform,
  getBounds: () => tray.bounds(),
  getWorkArea: (bounds) => screen.getDisplayMatching(bounds).workArea,
  request: () => sendTrayPanelState("open"),
  visibility: (visible) => {
    // The panel's document runs on its owner's frame clock, which Chromium
    // pauses while the owner is hidden: popups would freeze mid-animation.
    // The owner runs unthrottled only while the panel shows.
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.setBackgroundThrottling(!visible);
    }
    sendTrayPanelState(visible ? "show" : "hide");
  },
});

// Returns false when there is no window to render the panel.
function sendTrayPanelState(state) {
  if (
    !mainWindow ||
    mainWindow.isDestroyed() ||
    mainWindow.webContents.isDestroyed()
  ) {
    return false;
  }
  mainWindow.webContents.send("ajour:tray-panel", state);
  return true;
}

// The ajour command, installed from Settings › General › Terminal (#568).
// A development build has no release of its own version, so it installs
// only from a local fake release (AJOUR_CLI_RELEASE_ORIGIN), and into the
// folder AJOUR_CLI_INSTALL_DIR names: the real-app check's. A packaged build
// ignores both.
const cliCommand = createCliCommandController({
  // It follows each redirect itself, to check where it leads.
  events,
  followRetryMs: app.isPackaged
    ? undefined
    : Number(process.env.AJOUR_CLI_FOLLOW_RETRY_MS),
  fetch: createManualRedirectFetch(net),
  fs: fsPromises,
  exec: (file, args, options) =>
    new Promise((resolve, reject) => {
      execFile(
        file,
        args,
        { windowsHide: true, maxBuffer: 4 * 1024 * 1024, ...options },
        // `encoding: "buffer"` keeps the bytes: WSL's list may be UTF-16LE.
        (error, stdout) =>
          error
            ? reject(error)
            : resolve({
                stdout: Buffer.isBuffer(stdout) ? stdout : String(stdout),
              }),
      );
    }),
  platform: process.platform,
  arch: process.arch,
  appVersion: app.getVersion(),
  development: !app.isPackaged,
  releaseOrigin: app.isPackaged
    ? undefined
    : process.env.AJOUR_CLI_RELEASE_ORIGIN,
  allowAdHocSignature:
    !app.isPackaged && process.env.AJOUR_CLI_ADHOC_SIGNATURE === "1",
  paths: {
    installDir: cliInstallDirectory({
      platform: process.platform,
      packaged: app.isPackaged,
      home: os.homedir(),
      env: process.env,
    }),
    recordFile: path.join(app.getPath("userData"), "cli-command.json"),
    // The system's tar by its absolute path: a bare name would search the
    // working folder first.
    tar:
      process.platform === "darwin"
        ? "/usr/bin/tar"
        : path.win32.join(
            process.env.SystemRoot || "C:\\Windows",
            "System32",
            "tar.exe",
          ),
  },
  link:
    process.platform === "darwin"
      ? createMacosCommandLink({
          fs: fsPromises,
          exec: (file, args, options) =>
            new Promise((resolve, reject) =>
              execFile(file, args, options, (error, stdout) =>
                error ? reject(error) : resolve({ stdout }),
              ),
            ),
        })
      : createWindowsUserPath({
          registry: createPowerShellRegistry(),
          events,
        }),
});
cliCommand.onChange((state) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("ajour:cli-command-changed", state);
  }
});

const pluginCatalogService = createPluginCatalogService({
  cacheDirectory: path.join(app.getPath("userData"), "plugin-catalog"),
  fetchImpl: net.fetch,
  getSources: () => pluginCatalogSettings.sources,
  // The host family is found once, when a source is first read.
  onHostKind: (url, hostKind) => {
    updatePluginCatalogSettings({
      sources: pluginCatalogSettings.sources.map((source) =>
        source.url === url ? { ...source, hostKind } : source,
      ),
    });
  },
});

/** The catalog settings the renderer may read and change. */
function pluginCatalogSettingsForRenderer() {
  return {
    refreshMinutes: pluginCatalogSettings.refreshMinutes,
    allowUnsignedInstalls: pluginCatalogSettings.allowUnsignedInstalls,
  };
}

/**
 * Refreshes the plugin catalog, once at a time. It never rejects, so its
 * `catalog.refresh` event takes its outcome from the refresh itself.
 */
function refreshPluginCatalog(trigger) {
  pluginCatalogRefreshPromise ??= events
    .run(
      "catalog.refresh",
      { kind: "job", trigger: triggerOf(trigger), detached: true },
      (unit) => {
        unit.set({ catalog: { trigger } });
        return pluginCatalogService.refresh({ unit });
      },
    )
    .then((catalog) => {
      mainWindow?.webContents.send("ajour:plugin-catalog-updated", catalog);
      return catalog;
    })
    .finally(() => {
      pluginCatalogRefreshPromise = null;
    });
  return pluginCatalogRefreshPromise;
}

function schedulePluginCatalogRefresh() {
  if (pluginCatalogRefreshTimer) {
    clearInterval(pluginCatalogRefreshTimer);
    pluginCatalogRefreshTimer = null;
  }
  if (pluginCatalogSettings.refreshMinutes === 0) {
    return;
  }
  pluginCatalogRefreshTimer = setInterval(
    () => {
      void refreshPluginCatalog("interval");
    },
    pluginCatalogSettings.refreshMinutes * 60 * 1000,
  );
  pluginCatalogRefreshTimer.unref?.();
}

// Every IPC channel registers through `ipc`, which emits each call's event,
// named in ipc-channels.cjs. None can throw into the main process, and a
// failed synchronous request answers null.
const ipc = createIpcListeners(ipcMain, {
  events,
  windowSession: () => session.defaultSession,
});

// Read once per launch. A read that finds nothing or fails stays null until
// the next launch, even when a crashed window reloads and asks again.
ipc.answerSync("ajour:get-bootstrap-local-state", () => {
  const unit = events.current();
  if (desktopBootstrapLocalState !== undefined) {
    unit?.set({ local_state: { cached: true } });
    return desktopBootstrapLocalState;
  }
  desktopBootstrapLocalState = null;
  const report = {};
  desktopBootstrapLocalState = loadDesktopBootstrapLocalState({
    appDataPath: app.getPath("appData"),
    currentUserDataPath: app.getPath("userData"),
    report,
  });
  unit?.set({
    local_state: {
      cached: false,
      source: report.source,
      legacy_folder_count: report.legacy_folder_count,
      bytes_scanned: report.bytes_scanned,
      record_counts: report.record_counts,
    },
  });
  if (report.error) unit?.fail(report.error);
  return desktopBootstrapLocalState;
});

ipc.answerSync("ajour:get-runtime-info", () => ({
  automaticUpdatesEnabled,
  developmentBuild: !app.isPackaged,
  platform: process.platform,
  version: app.getVersion(),
  launch,
  // Whether main is writing the local log file, so the renderer forwards
  // its wide events at first; main pushes each change (#440).
  wideEventsForwarding: localLogs.writing(),
}));

ipc.answerSync("ajour:get-app-menu", () => appMenuModel);

// The Windows title bar menus run role items (Copy, Zoom in, Exit) through the
// hidden native menu, so they behave like the macOS menu bar.
ipc.onMessage("ajour:run-menu-item", (event, itemId) => {
  assertActiveDesktopWindow(event, "run a menu item");
  const roleItem = findAppMenuRoleItem(appMenuModel, itemId);
  if (!roleItem) {
    return;
  }
  events.current()?.set({ menu: { item_id: itemId } });

  Menu.getApplicationMenu()
    ?.getMenuItemById(itemId)
    ?.click(undefined, mainWindow, mainWindow.webContents);
});

// Object right-click menus. Resolves with the picked item's id, or null when
// the menu closes without a pick.
ipc.handle("ajour:show-context-menu", (event, items, position) => {
  assertActiveDesktopWindow(event, "show a context menu");
  const unit = events.current();
  const menuItems = normalizeContextMenuItems(items);
  unit?.set({
    context_menu: {
      item_count: Array.isArray(items) ? items.length : 0,
      kept_count: menuItems.length,
      picked: false,
    },
  });
  if (menuItems.length === 0) {
    return null;
  }

  return new Promise((resolve) => {
    let settled = false;
    const settle = (id) => {
      if (!settled) {
        settled = true;
        if (id !== null) {
          unit?.set({
            context_menu: { picked: true, action_id: objectActionIdOf(id) },
          });
        }
        resolve(id);
      }
    };
    const menu = Menu.buildFromTemplate(
      buildContextMenuTemplate(menuItems, {
        platform: process.platform,
        onSelect: settle,
        getIcon: getContextMenuIcon,
      }),
    );
    menu.popup({
      window: mainWindow,
      ...getPopupPosition(position, event.sender.getZoomFactor()),
      // Let a click that closed the menu report its pick first.
      callback: () => setTimeout(() => settle(null)),
    });
  });
});

// Cut and Copy from an object menu run the page's own commands, which fire
// the cut and copy events the renderer listens to, as the Edit menu does.
ipc.onMessage("ajour:run-edit-command", (event, command) => {
  assertActiveDesktopWindow(event, "run an edit command");
  if (command === "cut" || command === "copy") {
    events.current()?.set({ edit: { command } });
  }
  if (command === "cut") {
    event.sender.cut();
  } else if (command === "copy") {
    event.sender.copy();
  }
});

// Native menus and macOS window chrome follow the app's theme, not only the
// system's.
ipc.onMessage("ajour:set-theme-source", (event, mode) => {
  assertActiveDesktopWindow(event, "update the theme");
  if (mode === "system" || mode === "dark" || mode === "light") {
    events.current()?.set({ theme: { value: mode } });
    nativeTheme.themeSource = mode;
  }
});

ipc.onMessage("ajour:set-window-chrome-theme", (event, theme) => {
  assertActiveDesktopWindow(event, "update the window chrome theme");
  if (process.platform !== "win32") {
    return;
  }
  if (theme !== "dark" && theme !== "light") {
    return;
  }

  events.current()?.set({ theme: { value: theme } });
  mainWindow.setTitleBarOverlay(getWindowsTitleBarOverlay(theme));
});

ipc.handle("ajour:get-window-settings", (event) => {
  assertActiveDesktopWindow(event, "read the window settings");
  events
    .current()
    ?.set({ keep_running: { enabled: windowSettings.keep_running } });
  return { keepRunning: windowSettings.keep_running };
});

ipc.handle("ajour:configure-window-settings", (event, changes) => {
  assertActiveDesktopWindow(event, "change the window settings");
  const unit = events.current();
  if (typeof changes?.keepRunning !== "boolean") {
    unit?.refuse("invalid_settings");
    throw new Error(
      "Invalid window settings: keepRunning must be true or false.",
    );
  }
  const before = windowSettings.keep_running;
  try {
    updateWindowSettings({ keep_running: changes.keepRunning });
  } catch (error) {
    // The next launch would read the old value: the switch keeps it.
    unit?.set({
      keep_running: { enabled_before: before, enabled_after: before },
    });
    throw new Error("Ajour could not write to its data folder.", {
      cause: error,
    });
  }
  unit?.set({
    keep_running: {
      enabled_before: before,
      enabled_after: windowSettings.keep_running,
    },
  });
  if (windowSettings.keep_running) tray.show();
  else tray.remove();
  return { keepRunning: windowSettings.keep_running };
});

const { terminalSettings, openPluginLink } = require("./terminal-settings.cjs");
/**
 * An installed terminal's icon, 32px for a 16px spot on a 2x screen. On macOS
 * 26, `app.getFileIcon` gives the same blank square for every app, so the
 * Quick Look thumbnail reads the real one there.
 */
async function terminalIcon(where) {
  const image =
    process.platform === "darwin"
      ? await nativeImage.createThumbnailFromPath(where, {
          width: 32,
          height: 32,
        })
      : await app.getFileIcon(where, { size: "normal" });
  return image.isEmpty() ? undefined : image.toDataURL();
}
const terminalPreferences = () =>
  terminalSettings(
    process.platform,
    path.join(app.getPath("userData"), "terminal-app.json"),
    { icon: terminalIcon },
  );
// The API opens terminal commands in the chosen app, where it is installed.
const resolveTerminalApp = () => terminalPreferences().resolve();
ipc.handle("ajour:get-terminal-app", async (event) => {
  assertActiveDesktopWindow(event, "read the terminal app");
  return terminalPreferences().list();
});
ipc.handle("ajour:set-terminal-app", async (event, value) => {
  assertActiveDesktopWindow(event, "set the terminal app");
  return terminalPreferences().save(value);
});

// A scheduled task reads a desktop app by capturing its window only, never
// the screen, and never clicks in it (window-capture.cjs, #1025). The only
// keys it presses are the ones the user set in Settings, before and after
// the capture, in that window only (#1046). Main starts only an app the user picked in its own dialog,
// kept here.
const captureAppsFile = () =>
  path.join(app.getPath("userData"), "capture-apps.json");
const windowCapture = createWindowCapture({
  platform: process.platform,
  desktopCapturer,
  openPath: (target) => shell.openPath(target),
  execFile: (file, args, options) =>
    new Promise((resolve, reject) =>
      execFile(file, args, options, (error, stdout) =>
        error ? reject(error) : resolve({ stdout: String(stdout) }),
      ),
    ),
  idleState: () => powerMonitor.getSystemIdleState(1),
  display: () => {
    const display = screen.getPrimaryDisplay();
    return {
      width: display.size.width,
      height: display.size.height,
      scaleFactor: display.scaleFactor,
    };
  },
  // Ajour's windows, the tray panel's too, are never offered or captured.
  ownSourceIds: () =>
    BrowserWindow.getAllWindows()
      .filter((window) => !window.isDestroyed())
      .map((window) => window.getMediaSourceId()),
  ownProcessIds: () => [
    process.pid,
    ...app.getAppMetrics().map((metric) => metric.pid),
  ],
  readAllowedApps: async () => {
    try {
      const saved = JSON.parse(
        await fsPromises.readFile(captureAppsFile(), "utf8"),
      );
      return Array.isArray(saved)
        ? saved.filter((one) => typeof one === "string")
        : [];
    } catch {
      return [];
    }
  },
  writeAllowedApps: (apps) =>
    fsPromises.writeFile(captureAppsFile(), JSON.stringify(apps), "utf8"),
  showOpenDialog: (options) =>
    mainWindow
      ? dialog.showOpenDialog(mainWindow, options)
      : dialog.showOpenDialog(options),
  // macOS: keys need Accessibility access. False asks nothing of the user.
  accessibilityTrusted: () =>
    systemPreferences?.isTrustedAccessibilityClient?.(false) ?? false,
});
ipc.handle("ajour:list-capture-windows", async (event) => {
  assertActiveDesktopWindow(event, "list the windows to read");
  const windows = await windowCapture.listWindows();
  events.current()?.set({ window_capture: { count: windows.length } });
  return windows;
});
ipc.handle("ajour:choose-capture-app", async (event) => {
  assertActiveDesktopWindow(event, "choose the app to start");
  const chosen = await windowCapture.chooseApp();
  events.current()?.set({ window_capture: { chosen: chosen !== null } });
  if (chosen === null) events.current()?.cancel();
  return chosen;
});
ipc.handle("ajour:capture-window", async (event, request) => {
  assertActiveDesktopWindow(event, "read a window");
  try {
    const capture = await windowCapture.capture(request);
    events.current()?.set({
      window_capture: {
        launched: capture.launched,
        restored: capture.restored,
        width: capture.width,
        height: capture.height,
        // How many keys it pressed first, never which (#1046).
        keys: capture.keys,
        // And after the capture, with why they failed: never the run's.
        ...keysAfterFields(capture),
      },
    });
    return { image: capture.image, ...keysAfterWarning(capture) };
  } catch (error) {
    // How the keys after went, also for an error the system threw, which
    // is rethrown as it is once recorded.
    const after = keysAfterOf(error) ?? {};
    events.current()?.set({ window_capture: keysAfterFields(after) });
    if (!(error instanceof WindowCaptureError)) {
      if (after.keysAfterWarning === undefined) throw error;
      // Rethrown, the warning would be lost on the way to the window: the
      // event records the error, and the window gets a failure with it.
      events.current()?.fail(error);
      return {
        failed: `Couldn't read ${captureRequestLabel(request)}'s window`,
        ...keysAfterWarning(after),
      };
    }
    if (error.keys !== undefined) {
      events.current()?.set({ window_capture: { keys: error.keys } });
    }
    events.current()?.refuse(error.reason);
    return { failed: error.message, ...keysAfterWarning(after) };
  }
});

/**
 * How the keys after a capture went, as `window_capture.capture` records
 * them: how many, and why they failed, never which (#1046). Nothing when
 * the task has none.
 * @param {{ keysAfter?: number, keysAfterFailure?: string }} capture
 */
function keysAfterFields(capture) {
  // Never `keysAfterWarning`: its words name the app.
  return {
    ...(capture.keysAfter === undefined
      ? {}
      : { keys_after: capture.keysAfter }),
    ...(capture.keysAfterFailure === undefined
      ? {}
      : { keys_after_failure: capture.keysAfterFailure }),
  };
}

/**
 * What a failure names the app a capture reads by, as the window's own
 * failure does: its app, else its window's words. Only called for a request
 * the capture already took.
 * @param {unknown} request
 */
function captureRequestLabel(request) {
  const { app, window } = /** @type {{ app?: unknown, window?: unknown }} */ (
    request ?? {}
  );
  return typeof app === "string" && app.trim()
    ? app.trim()
    : typeof window === "string" && window.trim()
      ? window.trim()
      : "the app";
}

/**
 * The warning the window shows with the run's notice when the keys after
 * failed for a reason the user can fix, such as Accessibility access.
 * @param {{ keysAfterWarning?: string }} capture
 */
function keysAfterWarning(capture) {
  return capture.keysAfterWarning === undefined
    ? {}
    : { warning: capture.keysAfterWarning };
}

// How a scheduled run went, while the window is hidden (#1026). A click
// shows the window and opens the run's chat there.
const systemNotices = createSystemNotices({
  Notification,
  onClick: ({ chatId }) => {
    showMainWindow();
    if (chatId && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("ajour:notice-clicked", { chatId });
    }
  },
});
ipc.handle("ajour:show-notice", (event, notice) => {
  assertActiveDesktopWindow(event, "show a notice");
  const shown = systemNotices.show(notice);
  events.current()?.set({ notice: { outcome: notice.outcome, shown } });
  return shown;
});

ipc.handle("ajour:get-cli-command", async (event) => {
  assertActiveDesktopWindow(event, "read the ajour command's state");
  return await cliCommand.state();
});

registerInstructionIpc(
  { handle: ipc.handle },
  createInstructionController({
    home: os.homedir(),
    runtime: {
      packaged: app.isPackaged,
      userData: app.getPath("userData"),
      exe: app.getPath("exe"),
      resources: process.resourcesPath,
      runtimeRoot: internalAppApiRuntimeRoot,
    },
    editor: () =>
      import(
        pathToFileURL(
          path.join(
            internalAppApiRuntimeRoot,
            "packages/shared/agent-instructions.ts",
          ),
        ).toString()
      ),
  }),
  assertActiveDesktopWindow,
);

// The renderer passes nothing: main picks the release, the URL and the folder.
ipc.handle("ajour:install-cli-command", async (event) => {
  assertActiveDesktopWindow(event, "install the ajour command");
  return await cliCommand.install({ unit: events.current() });
});

ipc.handle("ajour:add-cli-command-wsl", async (event, options) => {
  assertActiveDesktopWindow(event, "add the ajour command to WSL");
  return await cliCommand.addWsl(
    typeof options?.distro === "string" ? options.distro : "",
    { unit: events.current() },
  );
});

ipc.handle("ajour:remove-cli-command-wsl", async (event, options) => {
  assertActiveDesktopWindow(event, "remove the ajour command from WSL");
  return await cliCommand.removeWsl(
    typeof options?.distro === "string" ? options.distro : "",
    { unit: events.current() },
  );
});

ipc.handle("ajour:remove-cli-command", async (event) => {
  assertActiveDesktopWindow(event, "remove the ajour command");
  return await cliCommand.remove({ unit: events.current() });
});

// The window sends the running entry when it changes; main counts its time.
ipc.onMessage("ajour:set-tray-state", (event, state) => {
  assertActiveDesktopWindow(event, "update the tray icon");
  tray.setState(state);
  events.current()?.set({ tray: { running: tray.entry() !== null } });
});

ipc.onMessage("ajour:tray-panel-command", (event, command) => {
  assertActiveDesktopWindow(event, "control the timer panel");
  if (["ready", "hide", "open-main"].includes(command)) {
    events.current()?.set({ tray_panel: { command } });
  }
  if (command === "ready") trayPanel.ready();
  else if (command === "hide") trayPanel.hide();
  else if (command === "open-main") {
    trayPanel.hide();
    showMainWindow();
  }
});

ipc.handle("ajour:check-for-updates", async (event, track) => {
  assertActiveDesktopWindow(event, "check for application updates");
  // A check for Ajour checks its plugins too: the catalog lists their
  // latest versions. The check doesn't wait for it, and the Plugins page
  // updates when the refresh sends the new catalog.
  void refreshPluginCatalog("update_check");
  return await automaticUpdateController.checkNow(track, {
    unit: events.current(),
  });
});

ipc.handle("ajour:get-update-state", (event) => {
  assertActiveDesktopWindow(event, "read application update state");
  return automaticUpdateController.getState();
});

/**
 * What's new: the track's latest releases with their notes. The event holds
 * how they were read, never their text.
 */
ipc.handle("ajour:get-release-notes", async (event, track) => {
  assertActiveDesktopWindow(event, "read application release notes");
  const unit = events.current();
  const report = {};
  try {
    const notes = await releaseNotesCoordinated({
      track,
      currentVersion: app.getVersion(),
      fetchImpl: net.fetch,
      report,
    });
    unit?.set({ update: { release_count: notes.length } });
    return notes;
  } finally {
    unit?.set({
      update: {
        ...(track === "stable" || track === "nightly" ? { track } : {}),
        ...report,
      },
    });
  }
});

ipc.handle("ajour:update-and-restart", async (event, track, version) => {
  assertActiveDesktopWindow(event, "update and restart the application");
  return await automaticUpdateController.updateAndRestart(track, version, {
    unit: events.current(),
  });
});

ipc.handle("ajour:configure-automatic-updates", async (event, track) => {
  assertActiveDesktopWindow(event, "configure automatic application updates");
  await automaticUpdateController.configure(track, { unit: events.current() });
});

ipc.handle("ajour:open-update-release", async (event, releaseUrl) => {
  assertActiveDesktopWindow(event, "open an application update release");
  const unit = events.current();
  const allowed = isAllowedReleaseUrl(releaseUrl);
  unit?.set({ update: { release_allowed: allowed } });
  if (!allowed) {
    unit?.refuse("url_not_allowed");
    throw new Error("The update release URL is not allowed.");
  }
  await shell.openExternal(releaseUrl);
});

/** A plugin ID fit for an event: the catalog's pattern, or nothing. */
function pluginIdForEvent(pluginId) {
  return typeof pluginId === "string" &&
    /^[a-z0-9][a-z0-9_-]{1,63}$/u.test(pluginId)
    ? pluginId
    : undefined;
}

/** A source address as the renderer sends it, or nothing usable. */
function assertSourceAddress(url) {
  if (typeof url !== "string" || url.length < 1 || url.length > 500) {
    throw new Error("Enter the repository's address.");
  }
  return url;
}

/**
 * Asks before every unsigned install, in the main process so no renderer
 * can skip it. Throws `unsigned_not_allowed` while unsigned installs are
 * off, and resolves false when the person cancels.
 */
async function confirmUnsignedInstall(unit, { message, detail }) {
  unit?.set({ plugin: { signed: false } });
  if (!pluginCatalogSettings.allowUnsignedInstalls) {
    throw Object.assign(
      new Error(
        "Installing unsigned plugins is off. Turn on Allow unsigned plugins in Settings, Plugins to install this one.",
      ),
      { code: "unsigned_not_allowed" },
    );
  }
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    title: "Unsigned plugin",
    message,
    detail: `${detail}\n\nAn unsigned plugin runs with the access you give its connections. Install it only if you trust the person who made it.`,
    buttons: ["Install", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  return response === 0;
}

/**
 * Installs a plugin archive through the local API, and adds what the install
 * did to `unit`, the call's `plugin.install` event.
 */
async function installPluginArchive(unit, archive, ...options) {
  unit?.set({ plugin: { archive_bytes: archive.archiveBytes.byteLength } });
  try {
    await ensureInternalAppApiRunning();
  } catch (error) {
    unit?.set({ plugin: { result: "api_unavailable" } });
    throw error;
  }
  if (!internalAppApiServer || !internalAppApiModulePromise) {
    unit?.set({ plugin: { result: "api_unavailable" } });
    throw new Error("Internal app API unavailable. Restart the app.");
  }

  const { installPluginForServer } = await internalAppApiModulePromise;
  if (typeof installPluginForServer !== "function") {
    unit?.set({ plugin: { result: "api_unavailable" } });
    throw new Error("Internal app API does not support plugin installation.");
  }

  const installStartedAt = Date.now();
  let result;
  try {
    result = await installPluginForServer(
      internalAppApiServer,
      archive.archiveBytes,
      archive.archiveFilename,
      ...options,
    );
  } catch (error) {
    unit?.set({
      plugin: {
        install_ms: Date.now() - installStartedAt,
        result: pluginInstallResultOf(error),
      },
    });
    throw error;
  }
  unit?.set({
    plugin: {
      id: pluginIdForEvent(result?.plugin?.id),
      version: result?.plugin?.version,
      replaced: result?.replaced,
      install_ms: Date.now() - installStartedAt,
      result: result?.replaced ? "updated" : "installed",
    },
  });
  return result;
}

ipc.handle(
  "ajour:choose-deck-clone",
  createCloneChooser({
    window: () => mainWindow,
    assertSender: (event) => {
      assertActiveDesktopWindow(event, "choose a clone");
      if (event.senderFrame !== mainWindow.webContents.mainFrame)
        throw refusedSender("Only the main Ajour frame can choose a clone.");
    },
    show: (owner, options) => dialog.showOpenDialog(owner, options),
    cancel: () => events.current()?.cancel(),
    choose: async (repository, source, chosenPath) => {
      if (!internalAppApiServer)
        throw new Error("Choosing a clone needs the desktop app.");
      const { chooseDeckCloneForServer } = await internalAppApiModulePromise;
      const chosen = await chooseDeckCloneForServer(
        internalAppApiServer,
        repository,
        source,
        chosenPath,
      );
      if ("refused" in chosen) events.current()?.refuse("clone_refused");
      return chosen;
    },
  }),
);

ipc.handle(
  "ajour:choose-folder",
  createFolderChooser({
    window: () => mainWindow,
    assertSender: (event) => {
      assertActiveDesktopWindow(event, "choose a repository folder");
      if (event.senderFrame !== mainWindow.webContents.mainFrame)
        throw refusedSender("Only the main Ajour frame can choose a folder.");
    },
    show: (owner, options) => dialog.showOpenDialog(owner, options),
    cancel: () => events.current()?.cancel(),
    add: async (projectId, chosenPath) => {
      if (!internalAppApiServer)
        throw new Error("Repository folders need the desktop app.");
      const { addRepositoryFolderForServer } =
        await internalAppApiModulePromise;
      return addRepositoryFolderForServer(
        internalAppApiServer,
        projectId,
        chosenPath,
      );
    },
  }),
);

ipc.handle("ajour:install-plugin", async (event) => {
  const unit = events.current();
  unit?.set({ plugin: { source: "archive" } });
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw refusedSender(
      "Plugins can only be installed by the active Ajour window.",
    );
  }
  if (!app.isPackaged) {
    unit?.refuse("development_build");
    throw new Error(
      "Packaged plugin installation is only available in production builds.",
    );
  }

  const dialogStartedAt = Date.now();
  let selectedArchive;
  try {
    selectedArchive = await selectPluginArchive(dialog, mainWindow);
  } catch (error) {
    unit?.set({ plugin: { result: pluginInstallResultOf(error) } });
    throw error;
  } finally {
    unit?.set({ plugin: { dialog_ms: Date.now() - dialogStartedAt } });
  }
  if (!selectedArchive) {
    unit?.set({ plugin: { result: "cancelled" } }).cancel();
    return null;
  }

  // A file carries no signature: Ajour can't tell who made it.
  let confirmed;
  try {
    confirmed = await confirmUnsignedInstall(unit, {
      message: `Install ${selectedArchive.archiveFilename}?`,
      detail:
        "Ajour can't check who made a plugin installed from a file, or that nobody changed it.",
    });
  } catch (error) {
    unit?.set({ plugin: { result: pluginInstallResultOf(error) } });
    throw error;
  }
  if (!confirmed) {
    unit?.set({ plugin: { result: "cancelled" } }).cancel();
    return null;
  }
  // A first install stays inactive, as a download does: turning it on is
  // the consent to what it reaches.
  return await installPluginArchive(unit, selectedArchive, {
    enableAfterInstall: false,
  });
});

ipc.handle("ajour:get-plugin-catalog", async (event) => {
  assertActiveDesktopWindow(event, "read the plugin catalog");
  return (
    pluginCatalogService.getCurrentCatalog() ??
    (await refreshPluginCatalog("request"))
  );
});

ipc.handle("ajour:get-plugin-catalog-settings", async (event) => {
  assertActiveDesktopWindow(event, "read plugin catalog settings");
  return pluginCatalogSettingsForRenderer();
});

ipc.handle("ajour:configure-plugin-catalog", async (event, settings) => {
  assertActiveDesktopWindow(event, "configure the plugin catalog");
  const before = pluginCatalogSettingsForRenderer();
  updatePluginCatalogSettings({
    ...(settings?.refreshMinutes !== undefined
      ? { refreshMinutes: settings.refreshMinutes }
      : {}),
    ...(typeof settings?.allowUnsignedInstalls === "boolean"
      ? { allowUnsignedInstalls: settings.allowUnsignedInstalls }
      : {}),
  });
  events.current()?.set({
    catalog: {
      refresh_minutes_before: before.refreshMinutes,
      refresh_minutes_after: pluginCatalogSettings.refreshMinutes,
      allow_unsigned_installs_before: before.allowUnsignedInstalls,
      allow_unsigned_installs_after:
        pluginCatalogSettings.allowUnsignedInstalls,
    },
  });
  schedulePluginCatalogRefresh();
  return pluginCatalogSettingsForRenderer();
});

ipc.handle("ajour:inspect-plugin-source", async (event, url) => {
  assertActiveDesktopWindow(event, "read a plugin source");
  const unit = events.current();
  try {
    const { publicKey: _publicKey, ...inspection } =
      await pluginCatalogService.inspectSource(assertSourceAddress(url));
    unit?.set({
      source: {
        host_kind: inspection.hostKind,
        official: inspection.official,
        signed: inspection.signed,
        plugin_count: inspection.plugins.length,
        result: "read",
      },
    });
    return inspection;
  } catch (error) {
    unit?.set({ source: { result: "failed" } });
    throw error;
  }
});

/**
 * Adds a source, or approves the key it is signed with now. The renderer
 * sends the fingerprint the person saw; the source is read again here and
 * must still show it, so what is pinned is what was approved.
 */
ipc.handle("ajour:add-plugin-source", async (event, url, keyFingerprint) => {
  assertActiveDesktopWindow(event, "add a plugin source");
  const unit = events.current();
  if (keyFingerprint !== null && typeof keyFingerprint !== "string") {
    throw new Error("The key fingerprint is invalid.");
  }
  let inspection;
  try {
    inspection = await pluginCatalogService.inspectSource(
      assertSourceAddress(url),
    );
  } catch (error) {
    unit?.set({ source: { result: "failed" } });
    throw error;
  }
  unit?.set({
    source: {
      host_kind: inspection.hostKind,
      official: inspection.official,
      signed: inspection.signed,
    },
  });
  if ((inspection.keyFingerprint ?? null) !== keyFingerprint) {
    unit?.set({ source: { result: "key_mismatch" } });
    throw new Error(
      "The source changed while you were reviewing it. Review it again.",
    );
  }
  const saved = {
    url: inspection.url,
    hostKind: inspection.hostKind,
    ...(inspection.publicKey ? { publicKey: inspection.publicKey } : {}),
  };
  const existing = pluginCatalogSettings.sources.some(
    (source) => source.url === inspection.url,
  );
  updatePluginCatalogSettings({
    sources: existing
      ? pluginCatalogSettings.sources.map((source) =>
          source.url === inspection.url ? saved : source,
        )
      : [...pluginCatalogSettings.sources, saved],
  });
  unit?.set({
    source: {
      result: existing ? "key_approved" : "added",
      source_count: pluginCatalogSettings.sources.length,
    },
  });
  return await refreshPluginCatalog("request");
});

ipc.handle("ajour:remove-plugin-source", async (event, url) => {
  assertActiveDesktopWindow(event, "remove a plugin source");
  const unit = events.current();
  const sourceUrl = assertSourceAddress(url);
  const remaining = pluginCatalogSettings.sources.filter(
    (source) => source.url !== sourceUrl,
  );
  unit?.set({
    source: {
      official: isOfficialSourceUrl(sourceUrl),
      result:
        remaining.length < pluginCatalogSettings.sources.length
          ? "removed"
          : "not_found",
    },
  });
  updatePluginCatalogSettings({ sources: remaining });
  unit?.set({ source: { source_count: remaining.length } });
  return await refreshPluginCatalog("request");
});

// `url` names the plugin's source, when more than one lists it.
ipc.handle("ajour:download-catalog-plugin", async (event, pluginId, url) => {
  assertActiveDesktopWindow(event, "download a plugin");
  const unit = events.current();
  unit?.set({
    plugin: { source: "catalog", id: pluginIdForEvent(pluginId) },
  });
  if (!app.isPackaged) {
    unit?.refuse("development_build");
    throw new Error(
      "Catalog plugin downloads are only available in production builds.",
    );
  }
  if (
    typeof pluginId !== "string" ||
    pluginId.length < 2 ||
    pluginId.length > 64
  ) {
    throw new Error("The catalog plugin identifier is invalid.");
  }
  if (url !== undefined && url !== null) {
    assertSourceAddress(url);
  }

  const entry = pluginCatalogService
    .getCurrentCatalog()
    .entries.find(
      (candidate) =>
        candidate.id === pluginId && (!url || candidate.source?.url === url),
    );
  // Asked before the download, every time the plugin is unsigned.
  if (entry && !entry.source?.signed) {
    let confirmed;
    try {
      confirmed = await confirmUnsignedInstall(unit, {
        message: `Install ${entry.title} ${entry.version}, an unsigned plugin?`,
        detail: `${entry.source?.name ?? "Its source"} doesn't sign its plugins with a key you approved, so Ajour can't check who made this one.`,
      });
    } catch (error) {
      unit?.set({ plugin: { result: pluginInstallResultOf(error) } });
      throw error;
    }
    if (!confirmed) {
      unit?.set({ plugin: { result: "cancelled" } }).cancel();
      return null;
    }
  }

  const downloadStartedAt = Date.now();
  let downloaded;
  try {
    downloaded = await pluginCatalogService.downloadPluginArchive(
      pluginId,
      url || undefined,
    );
  } catch (error) {
    unit?.set({ plugin: { result: pluginInstallResultOf(error) } });
    throw error;
  } finally {
    unit?.set({ plugin: { download_ms: Date.now() - downloadStartedAt } });
  }
  // An unsigned plugin installs only after the warning above.
  if (!downloaded.signed && entry?.source?.signed !== false) {
    unit?.set({ plugin: { result: "cancelled" } }).cancel();
    throw new Error(
      "The plugin's source changed while it downloaded. Try again.",
    );
  }
  unit?.set({ plugin: { signed: downloaded.signed } });
  const result = await installPluginArchive(unit, downloaded, {
    enableAfterInstall: false,
    origin: downloaded.origin,
  });
  return { type: "plugin", result };
});

ipc.handle("ajour:uninstall-plugin", async (event, pluginId) => {
  const unit = events.current();
  unit?.set({ plugin: { id: pluginIdForEvent(pluginId) } });
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw refusedSender(
      "Plugins can only be uninstalled by the active Ajour window.",
    );
  }
  if (!app.isPackaged) {
    unit?.refuse("development_build");
    throw new Error(
      "Development directory plugins cannot be uninstalled by the app.",
    );
  }

  try {
    await ensureInternalAppApiRunning();
  } catch (error) {
    unit?.set({ plugin: { result: "api_unavailable" } });
    throw error;
  }
  if (!internalAppApiServer || !internalAppApiModulePromise) {
    unit?.set({ plugin: { result: "api_unavailable" } });
    throw new Error("Internal app API unavailable. Restart the app.");
  }

  const { uninstallPluginForServer } = await internalAppApiModulePromise;
  if (typeof uninstallPluginForServer !== "function") {
    unit?.set({ plugin: { result: "api_unavailable" } });
    throw new Error("Internal app API does not support plugin uninstall.");
  }

  try {
    const result = await uninstallPluginForServer(
      internalAppApiServer,
      pluginId,
    );
    unit?.set({ plugin: { result: "uninstalled" } });
    return result;
  } catch (error) {
    unit?.set({ plugin: { result: "failed" } });
    throw error;
  }
});

// The local log file's settings page (ADR 0014). Settings › Diagnostics
// reads its state, saves its settings and deletes every log.
ipc.handle("ajour:get-logs-status", async (event) => {
  assertActiveDesktopWindow(event, "read the log settings");
  return await localLogs.status();
});

ipc.handle("ajour:configure-logs", async (event, settings) => {
  assertActiveDesktopWindow(event, "configure logging");
  // The log file tells the window when writing starts or stops (#440).
  return await localLogs.configure(settings);
});

ipc.handle("ajour:delete-all-logs", async (event) => {
  assertActiveDesktopWindow(event, "delete the logs");
  return await localLogs.deleteAll();
});

// Open folder: main opens the log folder itself and answers nothing, so the
// path never reaches the renderer.
ipc.handle("ajour:open-logs-folder", async (event) => {
  assertActiveDesktopWindow(event, "open the log folder");
  await localLogs.openFolder();
});

// The renderer's wide events, in batches while main is writing (#440). Only
// the active window's are written. The wrapper records a refused batch, and
// emits nothing for one it takes: `logs.sweep` counts those.
ipc.onMessage("ajour:forward-wide-events", (event, batch) => {
  assertActiveDesktopWindow(event, "forward wide events");
  localLogs.forward(batch);
});

/**
 * Tells the window whether to forward its wide events: whether main is
 * writing. Turning logging on or off, or a write failing and stopping it
 * with a warning, switches the renderer's sink without a reload, so it stops
 * building and sending events main would drop. The preload keeps the last
 * value for the page (#440).
 */
function sendWideEventsForwarding() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(
      "ajour:wide-events-forwarding",
      localLogs.writing(),
    );
  }
}

ipc.handle("ajour:get-development-plugin-settings", async (event) => {
  assertActiveDesktopWindow(event, "read development plugin settings");
  return getDevelopmentPluginSettings();
});

ipc.handle("ajour:select-development-plugin-directory", async (event) => {
  assertDevelopmentBuild(event, "configure development plugin directories");
  const unit = events.current();
  unit?.set({
    dev_plugins: {
      action: "select",
      directory_count_before: resolveDevelopmentPluginDirectories().length,
    },
  });
  const directory = await selectDevelopmentPluginDirectory(dialog, mainWindow);
  if (!directory) {
    unit?.set({ dev_plugins: { result: "cancelled" } }).cancel();
    return null;
  }

  await configureDevelopmentPluginDirectories(unit, [directory]);
  return getDevelopmentPluginSettings();
});

ipc.handle("ajour:clear-development-plugin-directories", async (event) => {
  assertDevelopmentBuild(event, "reset development plugin directories");
  const unit = events.current();
  unit?.set({
    dev_plugins: {
      action: "clear",
      directory_count_before: resolveDevelopmentPluginDirectories().length,
    },
  });
  await configureDevelopmentPluginDirectories(unit, null);
  return getDevelopmentPluginSettings();
});

/** Applies development plugin folders, and records the result on `unit`. */
async function configureDevelopmentPluginDirectories(unit, directories) {
  try {
    await applyDevelopmentPluginDirectories(directories);
    unit?.set({ dev_plugins: { result: "applied" } });
  } catch (error) {
    unit?.set({ dev_plugins: { result: "rolled_back" } });
    throw error;
  } finally {
    unit?.set({
      dev_plugins: {
        directory_count_after: resolveDevelopmentPluginDirectories().length,
      },
    });
  }
}

// The diagnostics viewer's reads of the local log file (#442). The renderer
// never reads a day file: it asks for events, a trace, the actions, the
// Overview's figures or a tail, and the query service answers from the day
// files in userData/logs/events, whether logging is on now or not. Nothing
// the renderer passes is a path (local-log-query.cjs).
const localLogQuery = createLocalLogQuery({
  directory: path.join(app.getPath("userData"), "logs", "events"),
  launch: {
    launch_id: launch.launch_id,
    started_at_ms: Math.round(performance.timeOrigin),
  },
});
// What the log file writes goes to the tails, and emits nothing: a tail
// doesn't write what it delivers.
void localLogs.file.then((logFile) =>
  logFile?.onWrite((lines) => localLogQuery.written(lines)),
);

/** What one of the viewer's reads read, for its event: never its filter. */
function logReadFields(result, resultCount) {
  return {
    file_count: result.file_count,
    missing_file_count: result.missing_file_count,
    skipped_line_count: result.skipped_line_count,
    ...(typeof result.match_count === "number"
      ? { match_count: result.match_count }
      : {}),
    result_count: resultCount,
  };
}

/**
 * Runs one of the viewer's calls for the active window. A filter outside
 * its closed shape refuses the call as `invalid_query`.
 */
async function readLocalLogs(event, read) {
  assertActiveDesktopWindow(event, "read the logs");
  const unit = events.current();
  try {
    return await read(unit);
  } catch (error) {
    if (error?.code === INVALID_LOG_QUERY) unit?.refuse("invalid_query");
    throw error;
  }
}

ipc.handle("ajour:query-logs", (event, filter, page) =>
  readLocalLogs(event, async (unit) => {
    const result = await localLogQuery.query(filter, page);
    unit?.set({ logs: logReadFields(result, result.events.length) });
    return result;
  }),
);

ipc.handle("ajour:get-log-trace", (event, traceId) =>
  readLocalLogs(event, async (unit) => {
    const result = await localLogQuery.trace(traceId);
    unit?.set({
      logs: {
        ...logReadFields(result, result.event_count),
        runtime_count: result.runtimes.length,
        has_failure: result.deepest_failure_span_id !== null,
      },
    });
    return result;
  }),
);

ipc.handle("ajour:list-log-actions", (event, filter, page) =>
  readLocalLogs(event, async (unit) => {
    const result = await localLogQuery.actions(filter, page);
    unit?.set({
      logs: {
        ...logReadFields(result, result.actions.length),
        show: result.show,
      },
    });
    return result;
  }),
);

ipc.handle("ajour:aggregate-logs", (event, options) =>
  readLocalLogs(event, async (unit) => {
    const result = await localLogQuery.aggregate(options);
    unit?.set({
      logs: {
        ...logReadFields(result, result.counts.length),
        range: result.range,
        crash_count: result.crash_count,
      },
    });
    return result;
  }),
);

/** The windows whose tails end when they close or load another page. */
const logTailOwners = new WeakSet();

function endLogTailsWithPage(owner) {
  if (logTailOwners.has(owner) || typeof owner?.on !== "function") return;
  logTailOwners.add(owner);
  owner.on("destroyed", () => localLogQuery.dropOwner(owner));
  owner.on("did-start-navigation", (navigation) => {
    if (navigation?.isMainFrame !== false && !navigation?.isSameDocument) {
      localLogQuery.dropOwner(owner);
    }
  });
}

// Starts tail `id` of the window with `filter`, or stops it when `filter` is
// null. Its events reach the window on `ajour:logs-tail-events`, as they are
// written: a push, so following the tail emits nothing.
ipc.handle("ajour:set-logs-tail", (event, id, filter) =>
  readLocalLogs(event, async (unit) => {
    const owner = event.sender;
    const subscribed = filter !== null;
    if (subscribed) {
      endLogTailsWithPage(owner);
      localLogQuery.subscribe(owner, id, filter, (delivered) => {
        if (!owner.isDestroyed?.()) {
          owner.send("ajour:logs-tail-events", id, delivered);
        }
      });
    } else {
      localLogQuery.unsubscribe(owner, id);
    }
    unit?.set({
      logs: {
        subscribed,
        tail_count: localLogQuery.subscriptionCount(owner),
      },
    });
    return { id, subscribed };
  }),
);

/** Runs a registry action in the renderer, such as "time.day-view". */
function sendMenuAction(action) {
  mainWindow?.webContents.send("ajour:menu-action", action);
}

const contextMenuIcons = new Map();

/** The macOS menu icon for `icon`, or undefined where it cannot load. */
function getContextMenuIcon(icon) {
  if (process.platform !== "darwin") {
    return undefined;
  }
  if (!contextMenuIcons.has(icon)) {
    let image;
    try {
      image = nativeImage
        .createFromNamedImage(MAC_ICON_SYMBOLS[icon])
        .resize({ height: 14 });
      image.setTemplateImage(true);
    } catch {
      image = undefined;
    }
    contextMenuIcons.set(icon, image && !image.isEmpty() ? image : undefined);
  }
  return contextMenuIcons.get(icon);
}

/**
 * Shows the edit menu on a right-click that no object menu claimed. Object
 * menus cancel the page's contextmenu event, so Electron only reports the
 * right-clicks they leave alone. `copySelection` copies selected text outside
 * a field; the main window's page needs it to skip its own copy listeners.
 */
function showEditContextMenu(
  window,
  params,
  copySelection = () => window.webContents.send("ajour:copy-selection"),
) {
  const { webContents } = window;
  const template = buildEditContextMenuTemplate(params, {
    replaceMisspelling: (word) => webContents.replaceMisspelling(word),
    addToDictionary: (word) =>
      webContents.session.addWordToSpellCheckerDictionary(word),
    copyText: (text) => clipboard.writeText(text),
    copySelection,
  });
  if (template.length > 0) {
    Menu.buildFromTemplate(template).popup({
      window,
      // Where the page asked for the menu: the pointer, or the caret when
      // Shift+F10 or the menu key opened it.
      x: params.x,
      y: params.y,
      // macOS features such as Writing Tools need the frame.
      ...(params.frame ? { frame: params.frame } : {}),
    });
  }
}

/** Refuses a call from any window but the active one. Its event says `refused`. */
function assertActiveDesktopWindow(event, action) {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw refusedSender(`Only the active Ajour window can ${action}.`);
  }
}

function assertDevelopmentBuild(event, action) {
  assertActiveDesktopWindow(event, action);
  if (app.isPackaged) {
    events.current()?.refuse("packaged_build");
    throw new Error(
      "Development plugin directories are unavailable in production builds.",
    );
  }
}

async function resolveAssetPath(requestPath) {
  const normalizedPath = requestPath === "/" ? "/index.html" : requestPath;
  const candidate = path.resolve(staticRoot, `.${normalizedPath}`);
  const relativeCandidate = path.relative(staticRoot, candidate);

  if (
    relativeCandidate.startsWith("..") ||
    path.isAbsolute(relativeCandidate)
  ) {
    return path.join(staticRoot, "index.html");
  }

  try {
    const candidateStat = await stat(candidate);
    if (candidateStat.isDirectory()) {
      return path.join(candidate, "index.html");
    }

    return candidate;
  } catch {
    return path.join(staticRoot, "index.html");
  }
}

function registerStaticProtocol() {
  protocol.handle("app", async (request) => {
    const requestUrl = new URL(request.url);
    const assetPath = await resolveAssetPath(
      decodeURIComponent(requestUrl.pathname),
    );
    return net.fetch(pathToFileURL(assetPath).toString());
  });
}

/**
 * The vault the local API keeps secrets in: a file beside the state file,
 * encrypted by safeStorage. Only the API, in this process, writes it.
 */
function internalAppApiVault(apiModule, statePath) {
  return new apiModule.FileSecretVault({
    filePath: path.join(path.dirname(statePath), "app-api-vault.json"),
    cipher: createSafeStorageCipher({
      safeStorage,
      platform: process.platform,
    }),
  });
}

/**
 * The broker's transport and resolver: `net.request` on sessions of its
 * own, and the pinning tunnel on loopback that holds a request to the
 * addresses the broker checked. Made once, after `ready`, since a session
 * can't exist before. The tunnel ends when the app quits.
 */
let brokerNetwork = null;
function internalAppApiBrokerNetwork() {
  if (!brokerNetwork) {
    brokerNetwork = createBrokerNetwork({ net, session, randomUUID });
    app.once("will-quit", () => {
      void brokerNetwork.close().catch(() => undefined);
    });
  }
  return brokerNetwork;
}

/**
 * The record of live plugin renderers' processes, one for the session: the
 * launch's sweep and the runtime write the same file.
 *
 * @type {ReturnType<typeof createProcessRecord> | undefined}
 */
let pluginProcessRecord;
function pluginRendererProcessRecord() {
  pluginProcessRecord ??= createProcessRecord(
    path.join(app.getPath("userData"), PROCESS_RECORD_FILE),
  );
  return pluginProcessRecord;
}

/**
 * The runtime that runs plugin API 4 packages, each in a sandboxed renderer
 * of its own, made once, after `ready`, in all builds. Without a
 * sandbox, as with `--no-sandbox` or on Linux, it runs no plugin and says why.
 */
let pluginRendererRuntime = null;
function internalAppApiPluginRuntime() {
  pluginRendererRuntime ??= createPluginRendererRuntime({
    app,
    session,
    WebContentsView,
    ipcListeners: ipc,
    events,
    hostDirectory: path.join(__dirname, "plugin-host"),
    preloadPath: path.join(__dirname, "plugin-host", "preload.cjs"),
    platform: process.platform,
    devTools: !app.isPackaged,
    launchRefusal: launchSandboxRefusal({
      argv: process.argv,
      hasSwitch: (name) => app.commandLine.hasSwitch(name),
      env: process.env,
      platform: process.platform,
      inspectorActive: require("node:inspector").url() !== undefined,
    }),
    processRecord: pluginRendererProcessRecord(),
  });
  return pluginRendererRuntime;
}

/** Closes every plugin renderer, so no plugin process outlives a quit. */
async function closePluginRenderers() {
  await pluginRendererRuntime?.closeAll();
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function checkInternalAppApiHealth(timeoutMs = 750) {
  return await new Promise((resolve) => {
    const request = http.get(
      {
        host: INTERNAL_APP_API_HOST,
        port: INTERNAL_APP_API_PORT,
        path: "/api/health",
      },
      (response) => {
        const isHealthy = response.statusCode === 200;
        response.resume();
        response.once("end", () => resolve(isHealthy));
      },
    );

    request.setTimeout(timeoutMs, () => {
      request.destroy(new Error("Internal app API health check timed out"));
    });
    request.once("error", () => resolve(false));
  });
}

async function waitForInternalAppApiStartup(apiProcess) {
  let lastError = null;

  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (internalAppApiServer !== apiProcess) {
      throw lastError ?? new Error("Internal app API failed to start");
    }

    if (await checkInternalAppApiHealth()) {
      return;
    }

    lastError = new Error("Internal app API is still starting");
    await delay(150);
  }

  throw Object.assign(
    lastError ?? new Error("Internal app API failed to start"),
    {
      code: "health_timeout",
    },
  );
}

function internalAppApiPortInUseError(cause) {
  return Object.assign(
    new Error(
      `Ajour's plugin runtime cannot start because port ${INTERNAL_APP_API_PORT} is already in use. Close the other app or development server using this port, then try again.`,
      { cause },
    ),
    { code: "port_in_use" },
  );
}

/** Where a packaged launch keeps the version it ran, for the next app.launch. */
function launchVersionMarker() {
  return path.join(app.getPath("userData"), "last-launch.json");
}

/** Why the local API could not start, as app.launch records it. */
function apiStartFailureOf(error) {
  return ["port_in_use", "health_timeout", "entry_missing"].includes(
    error?.code,
  )
    ? error.code
    : "listen_error";
}

async function ensureInternalAppApiRunning() {
  if (internalAppApiServer) {
    await waitForInternalAppApiStartup(internalAppApiServer);
    return;
  }

  if (internalAppApiStartPromise) {
    return await internalAppApiStartPromise;
  }

  internalAppApiStartPromise = (async () => {
    if (internalAppApiStopPromise) {
      await internalAppApiStopPromise;
    }

    if (await checkInternalAppApiHealth()) {
      throw internalAppApiPortInUseError();
    }

    if (!existsSync(internalAppApiEntryPath)) {
      throw Object.assign(
        new Error(`Internal app API entry missing: ${internalAppApiEntryPath}`),
        { code: "entry_missing" },
      );
    }

    internalAppApiModulePromise ??= import(
      pathToFileURL(internalAppApiEntryPath).toString()
    );
    const internalAppApiModule = await internalAppApiModulePromise;
    const { startAppApiServer } = internalAppApiModule;
    if (typeof startAppApiServer !== "function") {
      throw Object.assign(
        new Error(
          `Internal app API module is missing startAppApiServer: ${internalAppApiEntryPath}`,
        ),
        { code: "entry_missing" },
      );
    }

    const statePath =
      process.env.AJOUR_APP_API_STATE_PATH ??
      path.join(app.getPath("userData"), "app-api-state.json");
    const apiServer = await startAppApiServer({
      host: INTERNAL_APP_API_HOST,
      port: INTERNAL_APP_API_PORT,
      statePath,
      protectedRepositoryFolders: protectedRepositoryFolders({
        platform: process.platform,
        packaged: app.isPackaged,
        userData: app.getPath("userData"),
        exe: app.getPath("exe"),
        resources: process.resourcesPath,
        runtimeRoot: internalAppApiRuntimeRoot,
        home: os.homedir(),
        env: process.env,
      }),
      vault: internalAppApiVault(internalAppApiModule, statePath),
      brokerTransport: internalAppApiBrokerNetwork().transport,
      openExternal: (url, declaredSchemes) =>
        openPluginLink(url, declaredSchemes, (href) =>
          shell.openExternal(href),
        ),
      terminal: resolveTerminalApp,
      // A worktree's "Show in Finder" or "Show in File Explorer": the API
      // resolves the folder from the worktree's id, never from the page.
      openFolder: async (folder) => {
        const failure = await shell.openPath(folder);
        if (failure) throw new Error(failure);
      },
      brokerResolver: internalAppApiBrokerNetwork().resolver,
      pluginRuntime: internalAppApiPluginRuntime(),
      installedPluginDirectory: path.join(app.getPath("userData"), "plugins"),
      developmentPluginDirectories: app.isPackaged
        ? []
        : resolveDevelopmentPluginDirectories(),
      bundledPluginArchives: [],
      allowDevelopmentPlugins: !app.isPackaged,
      // The window's origin: the built renderer's, or the dev server's.
      allowedOrigins:
        app.isPackaged || !process.env.AJOUR_DESKTOP_RENDERER_URL
          ? ["app://local"]
          : ["http://127.0.0.1:5173"],
      windowToken: windowApiToken,
      launch: apiLaunchOf(launch),
      eventSink: await mainEventSink,
      // The MCP log tools read the same files as Settings › Diagnostics.
      localLogs: {
        writing: () => localLogs.writing(),
        query: (filter, page) => localLogQuery.query(filter, page),
        trace: (traceId) => localLogQuery.trace(traceId),
      },
    }).catch((error) => {
      if (error?.code === "EADDRINUSE") {
        throw internalAppApiPortInUseError(error);
      }
      throw error;
    });
    internalAppApiServer = apiServer;

    try {
      await waitForInternalAppApiStartup(apiServer);
    } catch (error) {
      if (internalAppApiServer === apiServer) {
        internalAppApiServer = null;
      }

      await new Promise((resolve, reject) => {
        apiServer.close((closeError) => {
          if (closeError) {
            reject(closeError);
            return;
          }

          resolve();
        });
      });

      throw error;
    }
  })().finally(() => {
    internalAppApiStartPromise = null;
  });

  return await internalAppApiStartPromise;
}

async function stopInternalAppApi() {
  if (internalAppApiStartPromise) {
    try {
      await internalAppApiStartPromise;
    } catch {
      // Start failures already reset internal API state.
    }
  }

  if (!internalAppApiServer) {
    return;
  }

  if (internalAppApiStopPromise) {
    return await internalAppApiStopPromise;
  }

  const apiServer = internalAppApiServer;
  internalAppApiStopPromise = (async () => {
    const { stopAppApiServer } = await internalAppApiModulePromise;
    await stopAppApiServer(apiServer);
    if (internalAppApiServer === apiServer) {
      internalAppApiServer = null;
    }
  })().finally(() => {
    internalAppApiStopPromise = null;
  });

  return await internalAppApiStopPromise;
}

// Quitting waits this long for the local API to stop. The agent runner gives a
// running agent's CLI 5 seconds to exit, then 1 more to clean up, so a healthy
// stop always fits.
const INTERNAL_APP_API_STOP_TIMEOUT_MS = 10_000;

/**
 * Stops the local API for a quit or an update, and never rejects. Resolves
 * "stopped", "failed", or "timed-out" when it is still stopping after the
 * timeout, so quitting never hangs on it.
 */
function stopInternalAppApiWithinTimeout() {
  return stopWithin(stopInternalAppApi(), INTERNAL_APP_API_STOP_TIMEOUT_MS);
}

/** The tray icon's image: Windows reads its sizes from the .ico. */
function trayIcon(running = false) {
  if (process.platform === "darwin") {
    const mark = nativeImage.createFromPath(
      path.join(path.dirname(iconPath), "ajour-logo-mark.png"),
    );
    const image = mark.resize({ width: 16, height: 16 });
    image.addRepresentation({
      scaleFactor: 2,
      buffer: mark.resize({ width: 32, height: 32 }).toPNG(),
    });
    image.setTemplateImage(true);
    return image;
  }
  if (process.platform === "win32" && !running) {
    return path.join(path.dirname(iconPath), "ajour-icon.ico");
  }
  const image = nativeImage
    .createFromPath(iconPath)
    .resize({ width: 32, height: 32, quality: "best" });
  if (!running) return image;
  // Native bitmaps are BGRA. A small running mark stays legible at tray size.
  const bitmap = image.toBitmap();
  for (let y = 19; y < 32; y++)
    for (let x = 19; x < 32; x++) {
      if ((x - 25) ** 2 + (y - 25) ** 2 > 36) continue;
      const offset = (y * 32 + x) * 4;
      bitmap[offset] = 120;
      bitmap[offset + 1] = 185;
      bitmap[offset + 2] = 30;
      bitmap[offset + 3] = 255;
    }
  return nativeImage.createFromBitmap(bitmap, { width: 32, height: 32 });
}

/**
 * The tray menu's items. Stop sends the timer the menu showed to the window,
 * which stops it with its own command and Undo, if it still runs.
 */
function runTrayAction(action, entry) {
  if (action === "open") {
    showMainWindow();
  } else if (action === "stop") {
    if (entry && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("ajour:tray-action", {
        action: "stop",
        timerId: entry.timerId,
      });
    }
  } else if (action === "quit") {
    quitTrigger = "tray";
    app.quit();
  }
}

/**
 * Shows the window as it was: hidden by a close, minimized, or behind other
 * windows. Opens a new one when there is none.
 */
function showMainWindow() {
  trayPanel.hide();
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow("activate").catch(quitAfterStartupFailure);
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}

/**
 * The window's close button, Cmd+W or Ctrl+W: hides the window while Ajour
 * keeps running, so its data and the local API stay up. A quit, an update
 * install or the end of the session closes it.
 */
function hideMainWindowOnClose(window, event) {
  const action = closeActionOf({
    quitting: gracefulQuitStarted || sessionEnding,
    keepRunning: windowSettings.keep_running,
  });
  if (action !== "hide") return;
  event.preventDefault();
  if (window.isFullScreen()) {
    // macOS leaves an empty full screen space when a full screen window hides.
    window.once("leave-full-screen", () => window.hide());
    window.setFullScreen(false);
  } else {
    window.hide();
  }
  if (!windowSettings.close_notice_shown) {
    try {
      updateWindowSettings({ close_notice_shown: true });
    } catch {
      // Closing still works; the notice shows again at the next launch.
      windowSettings = { ...windowSettings, close_notice_shown: true };
    }
    if (Notification.isSupported()) {
      new Notification({
        title: "Ajour",
        body: firstCloseNotice(process.platform),
      }).show();
    }
  }
}

/** The app menu's Quit, and the title bar's, which clicks the same item. */
function quitFromMenu() {
  quitTrigger = "menu";
  app.quit();
}

/**
 * Opens `app.quit` for a quit set off by `trigger`. It is its own unit, never
 * part of the IPC call or menu item that asked for it, which ends first.
 */
function startQuit(trigger) {
  return events
    .start("app.quit", {
      kind: "lifecycle",
      trigger: triggerOf(trigger),
      detached: true,
    })
    .set({ quit: { trigger } });
}

/** Set once a Windows session end recorded the quit before-quit never sees. */
let systemQuitRecorded = false;

/**
 * Windows ends the session without before-quit, so the quit the system began
 * is recorded when the session ends, once.
 */
function recordSessionEnd() {
  quitTrigger = "os";
  if (systemQuitRecorded || gracefulQuitStarted) return;
  systemQuitRecorded = true;
  startQuit("os").end();
}

/** Records how the local API's stop ended on a quit. */
function recordApiStop(quit, outcome, stopStartedAt) {
  if (!quit) return;
  quit.set({
    quit: {
      api_stop_ms: Date.now() - stopStartedAt,
      api_stop: apiStopOf(outcome),
    },
  });
}

/** Ends a quit with its local API stop's outcome. */
function endQuit(quit, outcome) {
  if (!quit) return;
  if (outcome === "failed") quit.end("error", "api_stop_failed");
  else if (outcome === "timed-out") quit.end("timeout", "api_stop_timed_out");
  else quit.end();
}

/**
 * Resolves once the wide-events package has loaded and taken the events
 * recorded before it, and the local log file has written what it holds, or
 * after `withinMs`, so no exit path waits longer than quitting allows.
 */
function whenEventsReady(withinMs) {
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(resolve, Math.max(0, withinMs));
  });
  return Promise.race([
    events.ready.then(() => localLogs.flush()),
    deadline,
  ]).finally(() => clearTimeout(timer));
}

/**
 * The quit an update install began, with its local API stop's outcome. It
 * ends when the installer quits Ajour, or as cancelled when the update does
 * not install.
 */
let updateQuit = null;

/**
 * Runs before an update installs, which quits Ajour. Like an ordinary quit, it
 * goes ahead whether the local API stopped, failed to stop or timed out.
 * Resolves the stop outcome, for the install's event.
 */
async function prepareToInstallUpdate() {
  trayPanel.destroy();
  const quit = startQuit("update_install");
  updateQuit = { quit, outcome: undefined };
  const stopStartedAt = Date.now();
  const outcome = await stopInternalAppApiWithinTimeout();
  recordApiStop(quit, outcome, stopStartedAt);
  if (updateQuit?.quit === quit) updateQuit.outcome = outcome;
  // The installer's quit skips before-quit, so the plugin pages close here.
  await closePluginRenderers().catch(() => undefined);
  // The installer's quit skips before-quit's wait for the events.
  await whenEventsReady(
    INTERNAL_APP_API_STOP_TIMEOUT_MS - (Date.now() - stopStartedAt),
  );
  gracefulQuitStarted = true;
  return outcome;
}

/** The update did not install, so the next quit stops the local API again. */
function cancelUpdateInstallPreparation() {
  gracefulQuitStarted = false;
  updateQuit?.quit.end("cancelled", "update_cancelled");
  updateQuit = null;
}

async function resolveRendererUrl() {
  if (process.env.AJOUR_DESKTOP_RENDERER_URL) {
    return process.env.AJOUR_DESKTOP_RENDERER_URL;
  }

  return "app://local/";
}

function resolveDevelopmentPluginDirectories() {
  if (developmentPluginDirectoriesOverride !== undefined) {
    return (
      developmentPluginDirectoriesOverride ??
      resolveAutomaticDevelopmentPluginDirectories()
    );
  }

  const configuredDirectories =
    resolveEnvironmentDevelopmentPluginDirectories();
  if (configuredDirectories.length > 0) {
    return configuredDirectories;
  }

  const savedDirectories = loadDevelopmentPluginDirectories(
    developmentPluginSettingsPath,
  );
  if (savedDirectories) {
    return savedDirectories;
  }

  return resolveRepositoryDevelopmentPluginDirectories();
}

function resolveAutomaticDevelopmentPluginDirectories() {
  const configuredDirectories =
    resolveEnvironmentDevelopmentPluginDirectories();
  return configuredDirectories.length > 0
    ? configuredDirectories
    : resolveRepositoryDevelopmentPluginDirectories();
}

function resolveEnvironmentDevelopmentPluginDirectories() {
  return (
    process.env.AJOUR_DEV_PLUGIN_DIRS?.split(path.delimiter)
      .map((directory) => directory.trim())
      .filter(Boolean) ?? []
  );
}

function resolveRepositoryDevelopmentPluginDirectories() {
  const pluginRoot = path.join(internalAppApiRuntimeRoot, "plugins");
  if (!existsSync(pluginRoot)) {
    return [];
  }

  return readdirSync(pluginRoot, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        existsSync(path.join(pluginRoot, entry.name, "plugin.json")),
    )
    .map((entry) => path.join(pluginRoot, entry.name));
}

function getDevelopmentPluginSettings() {
  if (app.isPackaged) {
    return { available: false, directories: [] };
  }

  return {
    available: true,
    directories: resolveDevelopmentPluginDirectories(),
  };
}

async function applyDevelopmentPluginDirectories(directories) {
  const previousOverride = developmentPluginDirectoriesOverride;
  developmentPluginDirectoriesOverride = directories;

  try {
    await stopInternalAppApi();
    await ensureInternalAppApiRunning();
    if (directories === null) {
      clearDevelopmentPluginDirectories(developmentPluginSettingsPath);
    } else {
      saveDevelopmentPluginDirectories(
        developmentPluginSettingsPath,
        directories,
      );
    }
  } catch (error) {
    developmentPluginDirectoriesOverride = previousOverride;
    await stopInternalAppApi();
    try {
      await ensureInternalAppApiRunning();
    } catch {
      // Preserve the original configuration error for the Debug page.
    }
    throw error;
  }
}

/** A URL's scheme, such as `https:`, or `other`: never the rest of it. */
function schemeOf(url) {
  try {
    const { protocol } = new URL(url);
    return /^[a-z][a-z0-9+.-]{0,31}:$/u.test(protocol) ? protocol : "other";
  } catch {
    return "other";
  }
}

/**
 * Follows a link or navigation from the window as `classifyNavigation`
 * decided, and emits `window.navigate` with its scheme only. Web and mail
 * links open in the system's browser or mail app; a link the system cannot
 * open is dropped.
 */
function followNavigation(url, destination, source) {
  const unit = events.start("window.navigate", {
    kind: "navigation",
    trigger: "user",
    detached: true,
  });
  unit.set({ navigation: { destination, scheme: schemeOf(url), source } });
  if (destination !== "external") {
    unit.end(destination === "blocked" ? "refused" : "ok");
    return;
  }
  shell.openExternal(url).then(
    () => unit.end(),
    (error) => {
      // The system's message can quote the link, so only its type stays.
      const failure = new Error("The system could not open the link.");
      if (typeof error?.name === "string") failure.name = error.name;
      unit.fail(failure).end();
    },
  );
}

/** A rejection's reason as Node's warning prints it. */
function describeRejection(reason) {
  try {
    return reason instanceof Error
      ? (reason.stack ?? reason.message)
      : String(reason);
  } catch {
    return "a value that cannot be printed";
  }
}

/**
 * Records an error nothing else caught as `app.error`, its own event even
 * while another unit is active.
 */
function recordAppError(error, origin, handledBy = "none") {
  events
    .start("app.error", { kind: "crash", trigger: "system", detached: true })
    .set({
      crash: {
        origin,
        handled_by: handledBy,
        active_unit: events.current()?.name,
      },
    })
    .fail(error)
    .end();
}

/**
 * Startup failed before the window could load, as when the window cannot be
 * created. Says why and quits, so no windowless process keeps the instance
 * lock. A local API that cannot start is not such a failure: Ajour opens
 * without plugins.
 */
function quitAfterStartupFailure(error) {
  recordAppError(error, "startup_failure", "dialog");
  dialog.showErrorBox(
    "Ajour could not start",
    typeof error?.message === "string" ? error.message : String(error),
  );
  quitTrigger = "startup_failure";
  app.quit();
}

/**
 * Opens the window and loads the app in it. `trigger` is `launch`, or
 * `activate` when macOS reopens it. Resolves how long the load took, and
 * its outcome: `ok`, `error` or `cancelled`.
 */
async function createMainWindow(trigger = "launch") {
  const rendererUrl = await resolveRendererUrl();
  const platformChromeOptions = getPlatformWindowChromeOptions(
    process.platform,
    nativeTheme.shouldUseDarkColors ? "dark" : "light",
  );

  const window = new BrowserWindow({
    width: 1320,
    height: 900,
    minWidth: 390,
    minHeight: 550,
    autoHideMenuBar: true,
    backgroundColor: "#f4eee5",
    icon: iconPath,
    title: "Ajour",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: preloadPath,
      sandbox: true,
    },
    ...platformChromeOptions,
  });

  mainWindow = window;
  window.once("closed", () => {
    if (mainWindow === window) {
      mainWindow = null;
      trayPanel.destroy();
    }
  });

  // Reloads a crashed page, and asks about a hung one or a failed load.
  const recovery = watchWindow(window, {
    url: rendererUrl,
    dialog,
    events,
    quit: () => {
      quitTrigger = "recovery_dialog";
      app.quit();
    },
  });

  window.webContents.setWindowOpenHandler(({ url, frameName }) => {
    // Only this blank child is rendered by the owner through a React portal.
    // It loads no app entrypoint, so there is still one store and one bridge.
    if (url === "about:blank" && frameName === "ajour-tray-panel") {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: 360,
          height: 680,
          minWidth: 0,
          minHeight: 0,
          show: false,
          frame: process.platform === "linux",
          resizable: process.platform === "linux",
          // Linux has no popup: its regular window stays findable.
          skipTaskbar: process.platform !== "linux",
          alwaysOnTop: process.platform !== "linux",
          autoHideMenuBar: true,
          title: "Ajour timer",
          backgroundColor: nativeTheme.shouldUseDarkColors
            ? "#171717"
            : "#ffffff",
          ...(process.platform === "darwin" ? { type: "panel" } : {}),
        },
      };
    }
    followNavigation(url, classifyNavigation(url, rendererUrl), "window_open");
    return { action: "deny" };
  });

  window.webContents.on("did-create-window", (child, details) => {
    if (details.frameName !== "ajour-tray-panel") return;
    trayPanel.attach(child);
    child.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    child.webContents.on("will-navigate", (event) => event.preventDefault());
    child.webContents.on("will-redirect", (event) => event.preventDefault());
    // The panel's fields get the main window's edit menu. Its document has
    // none of the page's copy listeners, so Copy is the browser's own.
    child.webContents.on("context-menu", (_event, params) => {
      showEditContextMenu(child, params, () => child.webContents.copy());
    });
  });

  window.on("session-end", recordSessionEnd);
  window.on("query-session-end", () => {
    sessionEnding = true;
  });
  window.on("close", (event) => hideMainWindowOnClose(window, event));

  window.webContents.on("context-menu", (_event, params) => {
    showEditContextMenu(window, params);
  });

  window.webContents.on("will-navigate", (event, navigationUrl) => {
    const destination = classifyNavigation(navigationUrl, rendererUrl);
    if (destination !== "app") {
      event.preventDefault();
    }
    followNavigation(navigationUrl, destination, "will_navigate");
  });

  const loadStartedAt = Date.now();
  const loadOutcome = await recovery.load(trigger);
  return { loadMs: Date.now() - loadStartedAt, loadOutcome };
}

if (!hasSingleInstanceLock) {
  // This process's one event. The quit waits for the package to load, so the
  // event leaves before the process exits.
  events
    .start("app.lock_refused", {
      kind: "lifecycle",
      trigger: "system",
      detached: true,
    })
    .end();
  void whenEventsReady(INTERNAL_APP_API_STOP_TIMEOUT_MS).then(() => app.quit());
} else {
  // Only this process holds the lock, so a plugin renderer a previous
  // session recorded and left running is an orphan: it ends now. No plugin
  // renderer waits for it, and its answer from a slow system can take as
  // long as it needs: what it couldn't settle stays in the record.
  void sweepOrphanedRenderers({
    filePath: path.join(app.getPath("userData"), PROCESS_RECORD_FILE),
    record: pluginRendererProcessRecord(),
    platform: process.platform,
    execPath: process.execPath,
    events,
  });

  // The local log file's retention sweep, now and every hour, only in the
  // process that holds the lock and writes the file.
  localLogs.startSweeps();
  // From the process start until the window has loaded.
  const launchUnit = events.start("app.launch", {
    kind: "lifecycle",
    trigger: "boot",
    startedAt: Math.round(performance.timeOrigin),
  });
  launchUnit.set({
    launch: {
      renderer_source: process.env.AJOUR_DESKTOP_RENDERER_URL
        ? "dev_server"
        : "app_protocol",
      // Development runs share the user data folder, so only packaged
      // builds read and write the marker.
      ...(app.isPackaged
        ? { previous_version: readLaunchVersion(launchVersionMarker()) }
        : {}),
    },
    catalog: {
      settings_source: existsSync(pluginCatalogSettingsPath)
        ? "saved"
        : "default",
      refresh_minutes: pluginCatalogSettings.refreshMinutes,
    },
  });

  app.on("second-instance", () => {
    const unit = events.start("app.second_launch", {
      kind: "lifecycle",
      trigger: "system",
      detached: true,
    });
    const hadWindow = Boolean(mainWindow);
    let restored = false;
    let shown = false;
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
        restored = true;
      }
      // Hidden by a close while Ajour kept running.
      if (!mainWindow.isVisible()) {
        mainWindow.show();
        shown = true;
      }
      mainWindow.focus();
    }
    unit
      .set({
        second_launch: {
          had_window: hadWindow,
          shown,
          restored,
          focused: hadWindow,
        },
      })
      .end();
  });

  // A renderer's crash is window-recovery.cjs's; these are the other processes.
  app.on("child-process-gone", (_event, details) => {
    events
      .start("process.gone", {
        kind: "crash",
        trigger: "system",
        detached: true,
      })
      .set({
        process: {
          type: String(details?.type ?? "unknown")
            .toLowerCase()
            .replace(/[^a-z0-9]+/gu, "_"),
          reason: details?.reason,
          exit_code: details?.exitCode,
        },
      })
      .end(details?.reason === "clean-exit" ? "ok" : "error");
  });

  app
    .whenReady()
    .then(async () => {
      launchUnit.set({
        launch: { ready_ms: Date.now() - Math.round(performance.timeOrigin) },
      });
      if (process.platform === "darwin") {
        app.dock.setIcon(nativeImage.createFromPath(iconPath));
      }

      if (!process.env.AJOUR_DESKTOP_RENDERER_URL) {
        registerStaticProtocol();
      }

      // Before the window opens, so its first request to the API has it.
      // The hook sits on the default session, used only by the app and its
      // trusted blank timer child. Plugin renderers use their own partitions, and
      // moving the window to one would orphan the renderer's localStorage.
      // Electron allows one onBeforeSendHeaders listener per session, so no
      // other code may register one on it.
      addWindowApiToken(session.defaultSession, {
        apiOrigin: `http://${INTERNAL_APP_API_HOST}:${INTERNAL_APP_API_PORT}`,
        token: windowApiToken,
      });

      // Replaces Electron's default menu, which keeps Reload and DevTools in
      // packaged builds. Windows hides it under the title bar overlay. The
      // renderer can draw the same menus in the title bar, but that is turned
      // off for now.
      Menu.setApplicationMenu(
        Menu.buildFromTemplate(
          buildAppMenuTemplate(appMenuModel, {
            platform: process.platform,
            sendAction: sendMenuAction,
            quit: quitFromMenu,
          }),
        ),
      );

      // macOS and Linux shut down through before-quit.
      powerMonitor.on("shutdown", () => {
        quitTrigger = "os";
      });
      // A scheduled run never captures a locked screen (#1025).
      powerMonitor.on("lock-screen", () => windowCapture.setLocked(true));
      powerMonitor.on("unlock-screen", () => windowCapture.setLocked(false));

      // An install of the ajour command that a quit or a crash cut short
      // is finished first: rolled back, or kept if it committed.
      const commandReconciled = cliCommand.reconcile();
      void commandReconciled.catch(() => undefined);

      void refreshPluginCatalog("launch");
      schedulePluginCatalogRefresh();

      // Ajour opens without plugins when the local API cannot start.
      const apiStartedAt = Date.now();
      try {
        await ensureInternalAppApiRunning();
        launchUnit.set({ api: { outcome: "started" } });
      } catch (error) {
        launchUnit.set({
          api: { outcome: "failed", failure_reason: apiStartFailureOf(error) },
        });
      }
      launchUnit.set({ launch: { api_start_ms: Date.now() - apiStartedAt } });

      const windowStartedAt = Date.now();
      const { loadMs, loadOutcome } = await createMainWindow("launch");
      if (loadOutcome !== "error" && loadOutcome !== "cancelled") {
        void commandReconciled
          .then(() => cliCommand.followAppVersion())
          .catch(() => undefined);
      }
      launchUnit.set({
        launch: {
          window_ms: Date.now() - windowStartedAt,
          renderer_load_ms: loadMs,
        },
      });
      if (loadOutcome === "error") launchUnit.end("error", "load_failed");
      else if (loadOutcome === "cancelled") {
        launchUnit.end("cancelled", "load_cancelled");
      } else {
        launchUnit.end();
        if (app.isPackaged) {
          writeLaunchVersion(launchVersionMarker(), app.getVersion());
        }
      }

      // The tray icon shows while closing the window keeps Ajour running.
      if (windowSettings.keep_running) tray.show();

      // The Dock icon shows the window a close hid, or opens a new one.
      app.on("activate", () => {
        if (mainWindow && !mainWindow.isDestroyed()) showMainWindow();
        else if (BrowserWindow.getAllWindows().length === 0) {
          createMainWindow("activate").catch(quitAfterStartupFailure);
        }
      });
    })
    .catch((error) => {
      // app.error holds the error; the launch says only where it ended.
      launchUnit.end("error", "startup_failed");
      quitAfterStartupFailure(error);
    });

  app.on("before-quit", (event) => {
    if (gracefulQuitStarted) {
      // The installer quits Ajour after its own preparation stopped the API.
      if (updateQuit) endQuit(updateQuit.quit, updateQuit.outcome);
      updateQuit = null;
      return;
    }

    gracefulQuitStarted = true;
    // Close the portal document while its owner can still unmount it. Leaving
    // a same-process child until the owner's closed event can stall Chromium.
    trayPanel.destroy();
    const quitStartedAt = Date.now();
    const quit = systemQuitRecorded ? undefined : startQuit(quitTrigger);
    if (pluginCatalogRefreshTimer) {
      clearInterval(pluginCatalogRefreshTimer);
      pluginCatalogRefreshTimer = null;
    }
    event.preventDefault();
    const updaterStartedAt = Date.now();
    automaticUpdateController.dispose();
    quit?.set({ quit: { updater_ms: Date.now() - updaterStartedAt } });
    // An ajour command install stops its download, and a swap under way
    // finishes or rolls back, within its bound, alongside the API's stop.
    const cliCommandStopped = cliCommand.stop().catch(() => undefined);
    // A failed stop still quits.
    const stopStartedAt = Date.now();
    void stopInternalAppApiWithinTimeout().then(async (outcome) => {
      gracefulQuitStarted = true;
      recordApiStop(quit, outcome, stopStartedAt);
      // The API cancelled their runs as it stopped; their pages close now.
      await closePluginRenderers().catch(() => undefined);
      await cliCommandStopped;
      endQuit(quit, outcome);
      // Events recorded before the package loaded are lost if the process
      // exits first.
      await whenEventsReady(
        INTERNAL_APP_API_STOP_TIMEOUT_MS - (Date.now() - quitStartedAt),
      );
      if (outcome === "timed-out") {
        // Ends the process with the stop still running. Plugin workers are
        // threads, so they end with it. Nothing holds close, beforeunload or
        // will-quit, so app.quit would end it too, as it does when an update
        // installs after a timed-out stop.
        // app.exit skips will-quit: write what the log file still holds,
        // and take the tray icon down, which Windows would leave behind.
        localLogs.drainSync();
        tray.remove();
        trayPanel.destroy();
        app.exit(0);
        return;
      }
      app.quit();
    });
  });

  // An update install's event waits for the app to quit for the installer.
  app.on("will-quit", () => {
    automaticUpdateController.installerQuitting();
    // On a normal quit, endQuit runs before whenEventsReady, so the last
    // flush already holds the quit's event. An update install is the path that
    // ends events after it: the installer's quit ends the update's event here,
    // and the process exits before the batch timer. Write them now.
    localLogs.drainSync();
    tray.remove();
    trayPanel.destroy();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      if (quitTrigger === "other") quitTrigger = "all_windows_closed";
      app.quit();
    }
  });
}
