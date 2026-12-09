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
const FIELDS = ["title", "body", "chatId", "outcome"];

/**
 * The notice as the window sends it, or a refusal that names the field: a
 * title, an optional body, the chat it opens and the run's outcome. The
 * window's `SystemNotice` (`apps/web/src/domain/agents/scheduled-tasks.ts`)
 * has the same fields.
 * @param {unknown} value
 * @returns {{ title: string, body?: string, chatId?: string, outcome: "done" | "failed" | "stopped" }}
 */
function parseNoticeRequest(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("A notice is an object.");
  }
  const notice = /** @type {Record<string, unknown>} */ (value);
  if (Object.keys(notice).some((key) => !FIELDS.includes(key))) {
    throw new Error(
      "A notice holds only a title, a body, a chat id and an outcome.",
    );
  }
  const { title, body, chatId, outcome } = notice;
  if (typeof title !== "string" || !title.trim() || title.length > TITLE_MAX) {
    throw new Error(
      `A notice needs a title of at most ${TITLE_MAX} characters.`,
    );
  }
  if (
    body !== undefined &&
    (typeof body !== "string" || body.length > BODY_MAX)
  ) {
    throw new Error(
      `A notice's body is text of at most ${BODY_MAX} characters.`,
    );
  }
  if (
    chatId !== undefined &&
    (typeof chatId !== "string" || !CHAT_ID.test(chatId))
  ) {
    throw new Error("A notice's chat id isn't one Ajour makes.");
  }
  if (!OUTCOMES.includes(/** @type {string} */ (outcome))) {
    throw new Error("A notice's outcome is done, failed or stopped.");
  }
  return {
    title: title.trim(),
    ...(body ? { body: /** @type {string} */ (body) } : {}),
    ...(chatId ? { chatId: /** @type {string} */ (chatId) } : {}),
    outcome: /** @type {"done" | "failed" | "stopped"} */ (outcome),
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
