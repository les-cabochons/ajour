import { showToast } from "@/components/ui/toast";
import { LockedWeekError } from "@/domain/time/locked-weeks";
import { StaleWindowError } from "@/lib/stale-window-error";
import { storeCommandThatThrew } from "@/lib/store-command-events";
import { wideEvents } from "@/lib/wide-events";

/**
 * Emits one `app.error` event: where the error came from, what showed it to
 * the user, the store command that threw it if one did, and its message only
 * once scrubbed.
 */
function recordAppError(
  error: unknown,
  origin: "uncaught_exception" | "unhandled_rejection" | "error_boundary",
  handledBy: "toast" | "error_page" | "none",
) {
  const unit = wideEvents.start("app.error", {
    kind: "crash",
    trigger: "system",
    detached: true,
  });
  unit.set({
    crash: {
      origin,
      active_unit: storeCommandThatThrew(error),
      handled_by: handledBy,
    },
  });
  unit.fail(error);
  unit.end();
}

/**
 * The React root's `onCaughtError`: records an error that an error boundary
 * caught while React rendered. Such an error never reaches the window, so
 * the window's handler below never sees it. Today the only boundary is the
 * router's, whose error page replaces the whole app.
 */
export function recordCaughtError(error: unknown) {
  recordAppError(error, "error_boundary", "error_page");
}

/**
 * The renderer's handler for uncaught errors and unhandled rejections. Each
 * one emits an `app.error` event through `recordAppError`.
 *
 * It also shows Ajour's refusal of a write to a submitted week as a toast.
 * Every local store write runs the lock check and throws `LockedWeekError`,
 * and React reports an error thrown in an event handler to the window. So
 * this one listener covers every write path without a disabled state of its
 * own: Cmd+V, Start and Stop, Continue, the command palette, Undo and
 * imports. It also shows `StaleWindowError`, the refusal of a write made
 * before this window read another window's Submit or Reopen. The command's
 * own event already recorded the refusal. Other errors pass through
 * untouched.
 */
export function installAppErrorHandler(
  target: Pick<EventTarget, "addEventListener"> = window,
) {
  const handle = (
    event: Event,
    error: unknown,
    origin: "uncaught_exception" | "unhandled_rejection",
  ) => {
    const refusal =
      error instanceof LockedWeekError || error instanceof StaleWindowError;
    if (refusal) {
      event.preventDefault();
      showToast(error.message);
    }
    recordAppError(error, origin, refusal ? "toast" : "none");
  };
  target.addEventListener("error", (event) => {
    const { error } = event as ErrorEvent;
    // An error event without an error is browser noise, such as a
    // ResizeObserver loop warning, or a resource that failed to load.
    if (error === null || error === undefined) return;
    handle(event, error, "uncaught_exception");
  });
  target.addEventListener("unhandledrejection", (event) =>
    handle(
      event,
      (event as PromiseRejectionEvent).reason,
      "unhandled_rejection",
    ),
  );
}
