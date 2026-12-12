/**
 * Reloads the window, as Cmd+R does in a development build. Production
 * builds have no Reload menu, so the error page calls this instead.
 */
export function reloadWindow() {
  window.location.reload();
}
