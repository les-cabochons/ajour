import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const {
  createSystemNotices,
  parseNoticeRequest,
} = require("./electron/system-notices.cjs");

/*
 * How a scheduled run went, as a system notification while the window is
 * hidden (#1026): one at a time, and its click opens the run's chat.
 */

function fakeNotifications(supported = true) {
  const made: {
    options: { title: string; body?: string };
    shown: boolean;
    closed: boolean;
    click?: () => void;
  }[] = [];
  class FakeNotification {
    static isSupported = () => supported;
    entry: (typeof made)[number];
    constructor(options: { title: string; body?: string }) {
      this.entry = { options, shown: false, closed: false };
      made.push(this.entry);
    }
    on(_event: "click", listener: () => void) {
      this.entry.click = listener;
    }
    show() {
      this.entry.shown = true;
    }
    close() {
      this.entry.closed = true;
    }
  }
  return { made, Notification: FakeNotification };
}

describe("a scheduled run's system notification", () => {
  it("shows the notice, replaces the last one, and opens its chat on a click", () => {
    const { made, Notification } = fakeNotifications();
    const onClick = vi.fn();
    const notices = createSystemNotices({ Notification, onClick });

    expect(
      notices.show({
        title: "Daily commits added 6 entries",
        chatId: "chat-1",
        outcome: "done",
      }),
    ).toBe(true);
    notices.show({
      title: "Meetings failed",
      body: "Your screen was locked",
      chatId: "chat-2",
      outcome: "failed",
    });

    expect(made.map((one) => [one.options, one.shown, one.closed])).toEqual([
      [{ title: "Daily commits added 6 entries" }, true, true],
      [
        { title: "Meetings failed", body: "Your screen was locked" },
        true,
        false,
      ],
    ]);
    made[1]!.click!();
    expect(onClick).toHaveBeenCalledWith({ chatId: "chat-2" });
  });

  it("says when the system has no notifications", () => {
    const { made, Notification } = fakeNotifications(false);
    const notices = createSystemNotices({ Notification, onClick: vi.fn() });
    expect(
      notices.show({ title: "Daily commits stopped", outcome: "stopped" }),
    ).toBe(false);
    expect(made).toEqual([]);
  });

  it("refuses a notice without a title, an outcome, or with a chat id the window can't have made, saying which field", () => {
    for (const [bad, message] of [
      [null, "A notice is an object."],
      [["Done"], "A notice is an object."],
      [{ title: " ", outcome: "done" }, "A notice needs a title"],
      [{ title: "x".repeat(201), outcome: "done" }, "A notice needs a title"],
      [{ title: "Done", outcome: "skipped" }, "A notice's outcome is"],
      [
        { title: "Done", outcome: "done", chatId: "../chat" },
        "A notice's chat id",
      ],
      [{ title: "Done", outcome: "done", body: 3 }, "A notice's body"],
      [
        { title: "Done", outcome: "done", url: "https://example.com" },
        "A notice holds only",
      ],
    ] as const) {
      expect(() => parseNoticeRequest(bad), JSON.stringify(bad)).toThrow(
        message,
      );
    }
  });
});
