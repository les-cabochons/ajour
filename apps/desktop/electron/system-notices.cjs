// @ts-check

/*
 * A notice the window asks main to show as a system notification while it
 * is hidden (#1026): how a scheduled run went. Clicking it shows the window
 * and opens the run's chat. Its text never reaches an event.
 */

const TITLE_MAX = 200;
const BODY_MAX = 300;
const CHAT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const OUTCOMES = ["done", "failed", "stopped"];

/**
 * The notice as the window sends it, or a thrown refusal: a title, an
 * optional body, the chat it opens and the run's outcome.
 * @param {unknown} value
 * @returns {{ title: string, body?: string, chatId?: string, outcome: "done" | "failed" | "stopped" }}
 */
function parseNoticeRequest(value) {
  const notice = /** @type {Record<string, unknown>} */ (value);
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(notice).some(
      (key) => !["title", "body", "chatId", "outcome"].includes(key),
    ) ||
    typeof notice.title !== "string" ||
    !notice.title.trim() ||
    notice.title.length > TITLE_MAX ||
    (notice.body !== undefined &&
      (typeof notice.body !== "string" || notice.body.length > BODY_MAX)) ||
    (notice.chatId !== undefined &&
      (typeof notice.chatId !== "string" || !CHAT_ID.test(notice.chatId))) ||
    !OUTCOMES.includes(/** @type {string} */ (notice.outcome))
  ) {
    throw new Error("A notice needs a title.");
  }
  return {
    title: notice.title.trim(),
    ...(notice.body ? { body: /** @type {string} */ (notice.body) } : {}),
    ...(notice.chatId ? { chatId: /** @type {string} */ (notice.chatId) } : {}),
    outcome: /** @type {"done" | "failed" | "stopped"} */ (notice.outcome),
  };
}

/**
 * The system notifications of scheduled runs. One shows at a time: a new
 * one replaces the last, so two runs ending together don't stack, and the
 * shown one is kept referenced, so its click still arrives.
 * @param {{
 *   Notification: { isSupported(): boolean, new (options: { title: string, body?: string }): { on(event: "click", listener: () => void): void, show(): void, close(): void } },
 *   onClick: (notice: { chatId?: string }) => void,
 * }} deps
 */
function createSystemNotices({ Notification, onClick }) {
  /** @type {{ close(): void } | undefined} */
  let shown;
  return {
    /**
     * Shows the notice; false when the system has no notifications.
     * @param {unknown} value
     */
    show(value) {
      const notice = parseNoticeRequest(value);
      if (!Notification.isSupported()) return false;
      const notification = new Notification({
        title: notice.title,
        ...(notice.body ? { body: notice.body } : {}),
      });
      notification.on("click", () => {
        if (shown === notification) shown = undefined;
        onClick(notice.chatId ? { chatId: notice.chatId } : {});
      });
      shown?.close();
      shown = notification;
      notification.show();
      return true;
    },
  };
}

module.exports = { createSystemNotices, parseNoticeRequest };
