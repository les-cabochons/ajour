// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { Toaster } from "@/components/ui/toast";
import { installDomShims } from "@/test-support/dom";
import {
  noticeScheduledRun,
  setScheduledRunChatOpener,
} from "./scheduled-run-notice";

/*
 * The notice of how a scheduled run ended (#1026): a toast with Open chat
 * while the window shows, one at a time; a system notification through the
 * desktop app while the window is hidden.
 */

beforeAll(installDomShims);

const visibility = (state: DocumentVisibilityState) =>
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });

afterEach(() => {
  cleanup();
  visibility("visible");
  delete window.ajourDesktop;
});

it("shows a toast with Open chat, and a second run's notice replaces the first's", async () => {
  const open = vi.fn();
  const unset = setScheduledRunChatOpener(open);
  render(<Toaster />);

  act(() =>
    noticeScheduledRun("Daily commits", {
      outcome: "done",
      chat: "chat-1",
      summary: "6 entries",
    }),
  );
  await screen.findByText("Daily commits added 6 entries");
  act(() =>
    noticeScheduledRun("Meetings", {
      outcome: "failed",
      chat: "chat-2",
      reason: "Lost the agent's reply",
    }),
  );

  await screen.findByText("Meetings failed");
  expect(screen.getByText("Lost the agent's reply")).toBeTruthy();
  expect(screen.queryByText("Daily commits added 6 entries")).toBeNull();
  expect(screen.getAllByRole("button", { name: "Open chat" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Open chat" }));
  expect(open).toHaveBeenCalledWith("chat-2");
  unset();
});

it("says why a run that started no chat failed, without Open chat", async () => {
  render(<Toaster />);

  act(() =>
    noticeScheduledRun("Outlook meetings", {
      outcome: "failed",
      reason: "Your screen was locked",
    }),
  );

  // An error toast is also announced, so its words can show twice.
  expect(
    (await screen.findAllByText("Outlook meetings failed")).length,
  ).toBeGreaterThan(0);
  expect(screen.getAllByText("Your screen was locked").length).toBeGreaterThan(
    0,
  );
  expect(screen.queryByRole("button", { name: "Open chat" })).toBeNull();
});

it("asks the desktop app for a system notification while the window is hidden", async () => {
  const showNotice = vi.fn(async () => true);
  window.ajourDesktop = { showNotice };
  visibility("hidden");
  render(<Toaster />);

  noticeScheduledRun("Daily commits", { outcome: "stopped", chat: "chat-1" });

  expect(showNotice).toHaveBeenCalledWith(
    { title: "Daily commits stopped", chatId: "chat-1", outcome: "stopped" },
    undefined,
  );
  expect(screen.queryByText("Daily commits stopped")).toBeNull();
});
