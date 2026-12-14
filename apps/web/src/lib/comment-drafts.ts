/**
 * Unsent comments, per item and per device, so leaving the page or
 * restarting Ajour keeps what the user typed until they send or discard it
 * (map #234). Like the last visits in `comments-seen.ts`, they live outside
 * the local app state and are never exported. Pasted files are not kept.
 */
export const COMMENT_DRAFTS_STORAGE_KEY = "ajour.comment-drafts";

/** The most drafts kept; the oldest edits are dropped first. */
export const COMMENT_DRAFTS_LIMIT = 100;

export type CommentDrafts = Record<string, { text: string; at: number }>;

/** Broken entries are dropped. */
export function parseCommentDrafts(value: string | null): CommentDrafts {
  try {
    const parsed: unknown = value ? JSON.parse(value) : {};
    if (!parsed || typeof parsed !== "object") return {};
    const drafts: CommentDrafts = {};
    for (const [itemId, draft] of Object.entries(parsed)) {
      if (
        draft &&
        typeof draft === "object" &&
        typeof (draft as { text?: unknown }).text === "string" &&
        typeof (draft as { at?: unknown }).at === "number"
      ) {
        drafts[itemId] = draft as { text: string; at: number };
      }
    }
    return drafts;
  } catch {
    return {};
  }
}

/** Sets or clears an item's draft, keeping at most `limit`, the newest. */
export function withCommentDraft(
  drafts: CommentDrafts,
  itemId: string,
  text: string,
  at: number,
  limit = COMMENT_DRAFTS_LIMIT,
): CommentDrafts {
  const next = { ...drafts };
  if (text.trim()) next[itemId] = { text, at };
  else delete next[itemId];
  return Object.fromEntries(
    Object.entries(next)
      .sort(([, left], [, right]) => right.at - left.at)
      .slice(0, limit),
  );
}

/** Set only while storage refuses the drafts. */
let unsaved: CommentDrafts | undefined;

function read(): CommentDrafts {
  if (unsaved) return unsaved;
  try {
    return parseCommentDrafts(
      window.localStorage.getItem(COMMENT_DRAFTS_STORAGE_KEY),
    );
  } catch {
    // Storage can be unavailable under restrictive privacy settings.
    return {};
  }
}

export function getCommentDraft(itemId: string): string | undefined {
  return read()[itemId]?.text;
}

type DraftListener = (itemId: string, text: string) => void;
const listeners = new Set<DraftListener>();

/** Calls `listener` whenever a draft is saved or cleared, such as by Undo. */
export function subscribeCommentDrafts(listener: DraftListener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Saves the item's unsent comment; empty text clears it. */
export function setCommentDraft(itemId: string, text: string) {
  const drafts = withCommentDraft(read(), itemId, text, Date.now());
  try {
    window.localStorage.setItem(
      COMMENT_DRAFTS_STORAGE_KEY,
      JSON.stringify(drafts),
    );
    unsaved = undefined;
  } catch {
    // The drafts then last until Ajour quits.
    unsaved = drafts;
  }
  for (const listener of listeners) listener(itemId, text);
}

/**
 * The draft left once `sent` went out: what was typed or put back after it,
 * such as a settle's comment that Undo returned meanwhile.
 */
export function draftAfterSend(draft: string, sent: string) {
  if (draft.trim() === sent.trim()) return "";
  if (!draft.startsWith(sent)) return draft;
  const rest = draft.slice(sent.length);
  // Only the blank lines between them go: the first line's indentation stays.
  return rest.trim() ? rest.replace(/^(?:[ \t]*\r?\n)+/, "") : "";
}

/**
 * The draft without `text`, a comment `keepCommentAsDraft` put there, and
 * the blank lines around it; undefined when the draft no longer holds it as
 * it was, as once the user edited it.
 */
export function draftWithout(draft: string, text: string): string | undefined {
  if (draft.trim() === text.trim()) return "";
  const at = draft.indexOf(text);
  if (at === -1 || !text.trim()) return undefined;
  const before = draft.slice(0, at).trimEnd();
  const after = draft.slice(at + text.length).replace(/^\s+/, "");
  return before && after ? `${before}\n\n${after}` : before || after;
}

/** Keeps a comment that wasn't sent as the item's draft, after any draft there. */
export function keepCommentAsDraft(itemId: string, text: string) {
  const current = getCommentDraft(itemId);
  setCommentDraft(
    itemId,
    current?.trim() && current.trim() !== text.trim()
      ? `${current.trimEnd()}\n\n${text}`
      : text,
  );
}
