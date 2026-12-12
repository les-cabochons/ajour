import type { TimesheetChatImage } from "@ajour/shared/agent-runs";
import type { ScheduledTaskCapture } from "@ajour/shared/scheduled-tasks";
import { captureLabel } from "@/domain/agents/scheduled-tasks";
import { base64Blob, encodeChatImage } from "@/lib/chat-image-encode";
import { traceCarrier } from "@/lib/wide-events";

/*
 * A scheduled task that reads a desktop app (#1025, ADR 0031): the desktop
 * app's main process brings the app's window up and captures it only, and
 * this window makes the capture ready to send as a pasted image is. The
 * capture stays in memory: it goes to the agent with the run's first
 * message and nowhere else, never to an event or a log.
 */

/** Whether this build can read a desktop app: only the desktop app can. */
export function hasWindowCapture(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.ajourDesktop?.captureWindow === "function"
  );
}

/** The open windows the dialog's picker offers, by title and app icon. */
export async function listCaptureWindows() {
  const list = window.ajourDesktop?.listCaptureWindows;
  if (!list) throw new Error("Reading a desktop app needs the desktop app.");
  return list(traceCarrier());
}

/** The app to start when its window isn't open, or null when cancelled. */
export async function chooseCaptureApp() {
  const choose = window.ajourDesktop?.chooseCaptureApp;
  if (!choose) throw new Error("Reading a desktop app needs the desktop app.");
  return choose(traceCarrier());
}

/** A PNG data URL's bytes. Throws for anything else. */
function dataUrlBlob(url: string): Blob {
  const match = /^data:(image\/png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
  if (!match) throw new Error("Not a PNG.");
  return base64Blob(match[2]!, match[1]!);
}

/**
 * Captures the window the task reads, scaled and encoded as a pasted image
 * is, or why it couldn't: "Your screen was locked", "Couldn't find
 * Outlook's window". `warning` says what the user can fix about the keys
 * pressed after the capture (#1046), which never fail the run.
 */
export async function captureTaskWindow(
  capture: ScheduledTaskCapture,
): Promise<
  | { image: TimesheetChatImage; warning?: string }
  | { failed: string; warning?: string }
> {
  const captureWindow = window.ajourDesktop?.captureWindow;
  if (!captureWindow) {
    return { failed: "Reading a desktop app needs the desktop app" };
  }
  const answer = await captureWindow(capture, traceCarrier());
  const warning = answer.warning ? { warning: answer.warning } : {};
  if ("failed" in answer) return { failed: answer.failed, ...warning };
  try {
    return {
      image: await encodeChatImage(dataUrlBlob(answer.image)),
      ...warning,
    };
  } catch {
    return {
      failed: `Couldn't read ${captureLabel(capture)}'s window`,
      ...warning,
    };
  }
}
