/*
 * A timesheet chat's reply may end with one line of suggested next
 * messages, `Follow-ups: a | b | c`. The panel shows them as pills under
 * the answer, and a pill sends its words. The line itself never shows,
 * even while it streams in.
 */

/** The most pills one reply offers. */
export const FOLLOW_UPS_MAX = 3;
/** The longest pill: a longer suggestion is dropped, not cut. */
export const FOLLOW_UP_MAX_LENGTH = 120;

const PREFIX = "follow-ups:";

/**
 * Splits a reply's text from its follow-ups line, the last non-blank line
 * when it starts with `Follow-ups:`. While the reply streams (`done`
 * false), a last line that could still become that line is held back too,
 * so the pills never flash as text first.
 */
export function splitFollowUps(
  text: string,
  { done }: { done: boolean },
): { text: string; followUps: string[] } {
  const trimmed = text.replace(/\s+$/, "");
  const cut = trimmed.lastIndexOf("\n");
  const last = trimmed.slice(cut + 1).trim();
  const body = cut < 0 ? "" : trimmed.slice(0, cut).replace(/\s+$/, "");
  const lower = last.toLowerCase();
  if (lower.startsWith(PREFIX)) {
    if (!done) return { text: body, followUps: [] };
    const followUps = last
      .slice(PREFIX.length)
      .split("|")
      .map((part) => part.trim())
      .filter((part) => part && part.length <= FOLLOW_UP_MAX_LENGTH);
    return {
      text: body,
      followUps: [...new Set(followUps)].slice(0, FOLLOW_UPS_MAX),
    };
  }
  if (!done && last && PREFIX.startsWith(lower)) {
    return { text: body, followUps: [] };
  }
  return { text, followUps: [] };
}
