import { useEffect, useRef } from "react";
import { openAgentPanel } from "@/features/agents/agent-bridge-state";
import { useCloseSettings } from "@/features/settings/settings-link";
import { setScheduledRunChatOpener } from "@/lib/scheduled-run-notice";
import { tickScheduledTasks } from "@/lib/scheduled-tasks";
import { openTimesheetChat } from "@/lib/timesheet-chats";

/** How often the window looks for a due scheduled task. */
export const SCHEDULED_TASK_POLL_MS = 30_000;

/**
 * Runs scheduled tasks at their time (#1021, #1022), mounted in the app
 * shell, so it also runs while the window is hidden. Every 30 seconds it
 * runs one tick of `lib/scheduled-tasks.ts`, never two at once: a time
 * that came in the last 5 minutes runs as a timesheet chat, and an older
 * one, as after a launch or a wake from sleep, is recorded as skipped.
 * The tick emits no event of its own; each claim and end is one.
 */
export function ScheduledTaskScheduler() {
  const loop = useRef({
    cancelled: false,
    running: false,
    timeoutId: undefined as number | undefined,
  });

  useEffect(() => {
    const state = loop.current;
    state.cancelled = false;

    const scheduleNext = () => {
      if (state.cancelled) return;
      state.timeoutId = window.setTimeout(() => {
        void tick();
      }, SCHEDULED_TASK_POLL_MS);
    };

    const tick = async () => {
      if (state.cancelled || state.running) {
        scheduleNext();
        return;
      }
      state.running = true;
      try {
        await tickScheduledTasks();
      } catch {
        // The list could not be read: the next tick tries again.
      } finally {
        state.running = false;
        scheduleNext();
      }
    };

    void tick();

    return () => {
      state.cancelled = true;
      if (state.timeoutId !== undefined) window.clearTimeout(state.timeoutId);
    };
  }, []);

  return null;
}

/**
 * Opens a scheduled run's chat from its notice (#1026): the toast's Open
 * chat, or a click on the system notification main sends back while the
 * window was hidden. Mounted in the app shell beside the scheduler.
 */
export function ScheduledRunNotices() {
  const closeSettings = useCloseSettings();

  useEffect(() => {
    const open = (chatId: string) => {
      openTimesheetChat(chatId);
      openAgentPanel();
      void closeSettings();
    };
    const unset = setScheduledRunChatOpener(open);
    const unsubscribe = window.ajourDesktop?.onNoticeClicked?.(({ chatId }) =>
      open(chatId),
    );
    return () => {
      unset();
      unsubscribe?.();
    };
  }, [closeSettings]);

  return null;
}
