// @ts-check

/**
 * @typedef {import("../../../packages/wide-events/catalog.ts").AjourCatalog} AjourCatalog
 * @typedef {import("../../../packages/wide-events/catalog.ts").EventName<AjourCatalog>} EventName
 */

/**
 * The catalog's events an IPC channel may emit: those whose kinds include `ipc`.
 * @typedef {{ [Name in EventName]: "ipc" extends import("../../../packages/wide-events/catalog.ts").KindOf<AjourCatalog, Name> ? Name : never }[EventName]} IpcEventName
 */

/**
 * @typedef {object} IpcChannel
 * @property {IpcEventName} event The wide event each call emits.
 * @property {"plugin-renderer"} [sender] Set only by the channel of a plugin's hidden page. Every other channel refuses that page (ipc-listeners.cjs).
 * @property {"invoke" | "message" | "sync"} mode `invoke` registers with `ipc.handle`, `message` with `ipc.onMessage`, `sync` with `ipc.answerSync`.
 * @property {"failures"} [record] Set only by the channel that forwards the renderer's events: a call the wrapper accepts and that succeeds emits nothing, so forwarding never writes an event per batch (ipc-listeners.cjs).
 */

/**
 * Every IPC channel of the main process, with the event its calls emit. The
 * wrapper in ipc-listeners.cjs refuses a channel that is missing here, and
 * `just typecheck` refuses an event name the catalog lacks or that is not an
 * IPC event (packages/wide-events/lib/ajour-catalog.ts).
 *
 * @satisfies {Record<string, IpcChannel>}
 */
const IPC_CHANNELS = {
  "ajour:choose-folder": { event: "repository_folder.choose", mode: "invoke" },
  "ajour:choose-deck-clone": { event: "deck.clone_choose", mode: "invoke" },
  "ajour:get-bootstrap-local-state": {
    event: "local_state.recover",
    mode: "sync",
  },
  "ajour:get-runtime-info": { event: "app.runtime_info", mode: "sync" },
  "ajour:get-app-menu": { event: "app.menu_model", mode: "sync" },
  "ajour:run-menu-item": { event: "menu.run_item", mode: "message" },
  "ajour:show-context-menu": { event: "context_menu.show", mode: "invoke" },
  "ajour:run-edit-command": { event: "edit.run", mode: "message" },
  "ajour:set-theme-source": { event: "window.set_theme", mode: "message" },
  "ajour:set-window-chrome-theme": {
    event: "window.set_theme",
    mode: "message",
  },
  // Whether closing the window keeps Ajour running (keep-running.cjs).
  "ajour:get-window-settings": { event: "window.get_settings", mode: "invoke" },
  "ajour:configure-window-settings": {
    event: "window.configure",
    mode: "invoke",
  },
  // The ajour command (cli-command.cjs, #568). Main pushes each change on
  // `ajour:cli-command-changed`, which, like every push, needs no entry.
  "ajour:add-cli-command-wsl": { event: "cli_command.wsl_add", mode: "invoke" },
  "ajour:remove-cli-command-wsl": {
    event: "cli_command.wsl_remove",
    mode: "invoke",
  },
  "ajour:get-terminal-app": { event: "terminal.read", mode: "invoke" },
  "ajour:set-terminal-app": { event: "terminal.update", mode: "invoke" },
  "ajour:get-cli-command": { event: "cli_command.get_state", mode: "invoke" },
  "ajour:instruction-list": {
    event: "agent_instructions.list",
    mode: "invoke",
  },
  "ajour:instruction-preview": {
    event: "agent_instructions.preview",
    mode: "invoke",
  },
  "ajour:instruction-apply": {
    event: "agent_instructions.apply",
    mode: "invoke",
  },
  "ajour:remove-cli-command": { event: "cli_command.remove", mode: "invoke" },
  "ajour:install-cli-command": {
    event: "cli_command.install",
    mode: "invoke",
  },
  // The running entry for the tray icon, sent when it changes.
  "ajour:set-tray-state": { event: "tray.set_state", mode: "message" },
  "ajour:tray-panel-command": {
    event: "tray.panel_command",
    mode: "message",
  },
  "ajour:check-for-updates": { event: "update.check", mode: "invoke" },
  "ajour:get-update-state": { event: "update.get_state", mode: "invoke" },
  // What's new: the track's latest releases and their notes.
  "ajour:get-release-notes": {
    event: "update.release_notes",
    mode: "invoke",
  },
  "ajour:update-and-restart": { event: "update.install", mode: "invoke" },
  // Choosing a track checks it at once.
  "ajour:configure-automatic-updates": {
    event: "update.check",
    mode: "invoke",
  },
  "ajour:open-update-release": {
    event: "update.open_release",
    mode: "invoke",
  },
  "ajour:install-plugin": { event: "plugin.install", mode: "invoke" },
  "ajour:get-plugin-catalog": { event: "catalog.get", mode: "invoke" },
  "ajour:get-plugin-catalog-settings": {
    event: "catalog.get_settings",
    mode: "invoke",
  },
  "ajour:configure-plugin-catalog": {
    event: "catalog.configure",
    mode: "invoke",
  },
  "ajour:download-catalog-plugin": { event: "plugin.install", mode: "invoke" },
  "ajour:inspect-plugin-source": {
    event: "catalog.inspect_source",
    mode: "invoke",
  },
  "ajour:add-plugin-source": { event: "catalog.add_source", mode: "invoke" },
  "ajour:remove-plugin-source": {
    event: "catalog.remove_source",
    mode: "invoke",
  },
  "ajour:uninstall-plugin": { event: "plugin.uninstall", mode: "invoke" },
  "ajour:get-development-plugin-settings": {
    event: "dev_plugins.get_settings",
    mode: "invoke",
  },
  "ajour:select-development-plugin-directory": {
    event: "dev_plugins.configure",
    mode: "invoke",
  },
  "ajour:clear-development-plugin-directories": {
    event: "dev_plugins.configure",
    mode: "invoke",
  },
  // The local log file's settings (local-logs.cjs, ADR 0014).
  "ajour:get-logs-status": { event: "logs.status", mode: "invoke" },
  "ajour:configure-logs": { event: "logs.configure", mode: "invoke" },
  "ajour:delete-all-logs": { event: "logs.delete_all", mode: "invoke" },
  "ajour:open-logs-folder": { event: "logs.open_folder", mode: "invoke" },
  // The renderer's wide events, in batches for the local log file (#440).
  // Each batch it takes is counted on logs.sweep instead of emitting its own
  // event, which would add a line to the file for every batch forwarded.
  "ajour:forward-wide-events": {
    event: "wide_events.forward",
    mode: "message",
    record: "failures",
  },
  // The diagnostics viewer's reads of the local log file (#442), answered by
  // local-log-query.cjs. A tail's events go to the window on
  // `ajour:logs-tail-events`, which, like every push, needs no entry.
  "ajour:query-logs": { event: "logs.query", mode: "invoke" },
  "ajour:get-log-trace": { event: "logs.trace", mode: "invoke" },
  "ajour:list-log-actions": { event: "logs.actions", mode: "invoke" },
  "ajour:aggregate-logs": { event: "logs.aggregate", mode: "invoke" },
  "ajour:set-logs-tail": { event: "logs.tail", mode: "invoke" },
  // Scheduled tasks that read a desktop app (window-capture.cjs, #1025):
  // the picker's windows, the app to start, and the capture of one window.
  "ajour:list-capture-windows": {
    event: "window_capture.list",
    mode: "invoke",
  },
  "ajour:choose-capture-app": {
    event: "window_capture.choose_app",
    mode: "invoke",
  },
  "ajour:capture-window": { event: "window_capture.capture", mode: "invoke" },
  // How a scheduled run went, as a system notification while the window is
  // hidden (system-notices.cjs, #1026). A click comes back on
  // `ajour:notice-clicked`, which, like every push, needs no entry.
  "ajour:show-notice": { event: "notice.show", mode: "invoke" },
  // The one channel of a plugin's hidden page, not the window's
  // (plugin-renderer-runtime.cjs).
  "ajour:plugin-renderer": {
    event: "plugin_renderer.call",
    mode: "invoke",
    sender: "plugin-renderer",
  },
};

module.exports = {
  IPC_CHANNELS,
};
