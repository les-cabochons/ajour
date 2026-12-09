import type { ScheduledRunEnding } from "@ajour/shared/scheduled-tasks";
import { showActionToast, showErrorToast } from "@/components/ui/toast";
import { scheduledRunNotice } from "@/domain/agents/scheduled-tasks";
import { traceCarrier } from "@/lib/wide-events";

/*
 * The notice of how a scheduled run ended (#1026): a toast with Open chat
 * while the window shows, a system notification while it is hidden, whose
 * click shows the window on the chat. One notice at a time: a run that ends
 * while another's toast shows replaces it. Its text never reaches an event;
 * the notice's event records the outcome only.
 */

/** How long a notice of a run that went well shows. A failure stays. */
const DONE_NOTICE_MS = 12_000;

let openChat: ((chatId: string) => void) | undefined;
/**
 * Closes the notice showing. The next notice closes it and shows its own
 * toast, rather than reusing its id, which would keep the fields the new
 * one doesn't set, such as Open chat on a failure or the error style on a
 * done run.
 */
let closeShown: (() => void) | undefined;

/**
 * Sets how Open chat, or a click on the system notification, opens a run's
 * chat: the scheduler in the app shell sets it. Returns how to unset it.
 */
export function setScheduledRunChatOpener(open: (chatId: string) => void) {
  openChat = open;
  return () => {
    if (openChat === open) openChat = undefined;
  };
}

/** Opens a run's chat, as a notice's Open chat does. */
export function openScheduledRunChat(chatId: string) {
  openChat?.(chatId);
}

/**
 * Says how the run of the task named `name` ended, with `warning` when
 * something the user can fix went wrong without failing it (#1046). A done
 * notice with a warning stays until dismissed, as a failure does.
 */
export function noticeScheduledRun(
  name: string,
  ending: ScheduledRunEnding,
  options: { warning?: string } = {},
) {
  const notice = scheduledRunNotice(name, ending, options.warning);
  const { title, body, chatId } = notice;
  const hidden =
    typeof document !== "undefined" && document.visibilityState === "hidden";
  const showNotice = window.ajourDesktop?.showNotice;
  if (hidden && showNotice) {
    void showNotice(notice, traceCarrier()).catch(() => undefined);
    return;
  }
  closeShown?.();
  closeShown = !chatId
    ? // A run that failed before its chat started, such as a locked screen.
      showErrorToast({ title, ...(body ? { description: body } : {}) })
    : showActionToast({
        title,
        ...(body ? { description: body } : {}),
        actionLabel: "Open chat",
        onAction: () => openScheduledRunChat(chatId),
        timeout:
          ending.outcome === "done" && !options.warning ? DONE_NOTICE_MS : 0,
      });
}
