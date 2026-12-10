import {
  SCHEDULED_KEYS_MAX,
  formatScheduledKeys,
} from "@ajour/shared/scheduled-tasks";

/** The parts of a keyboard event a keys field reads (#1061). */
export interface RecordedKeyEvent {
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/**
 * What a key pressed in a scheduled task's keys field does to it (#1061):
 * adds a press, removes the last (Backspace) or all (Delete), or leaves the
 * key to the browser: Tab and Shift+Tab move between fields, and Enter
 * saves. A modifier alone adds nothing yet.
 */
export type KeyRecording =
  | { kind: "add"; press: string }
  | { kind: "remove_last" }
  | { kind: "clear" }
  | { kind: "browser" }
  | { kind: "wait" };

const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "ShiftLeft",
  "ShiftRight",
  "MetaLeft",
  "MetaRight",
  "OSLeft",
  "OSRight",
]);

const NAMED_CODES: Readonly<Record<string, string>> = {
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Tab: "Tab",
  Escape: "Escape",
};

/**
 * The key a press names. A letter is the one the key types on the layout
 * in use, as Ajour presses it, so Ctrl+A on an AZERTY keyboard is "Ctrl+A";
 * where the key types no letter, as Option+A on macOS, it is the letter of
 * its place. A digit is its number-row key, so Shift+2 is "Shift+2" and
 * never "@" or "é". A key Ajour can't press keeps the code's name, such as
 * "Space", and Save says why it can't be pressed.
 */
function keyName(key: string, code: string): string {
  if (/^[a-z]$/i.test(key)) return key.toUpperCase();
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1]!;
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1]!;
  if (/^F([1-9]|1[0-2])$/.test(code)) return code;
  return NAMED_CODES[code] ?? code;
}

/** What `event`, pressed in a keys field, does to its presses. */
export function recordKey(event: RecordedKeyEvent): KeyRecording {
  const { key, code, ctrlKey, altKey, shiftKey, metaKey } = event;
  if (code === "" || MODIFIER_CODES.has(code)) return { kind: "wait" };
  if (code === "Enter" || code === "NumpadEnter") return { kind: "browser" };
  // Tab and Shift+Tab move between fields, so the field never traps them.
  if (code === "Tab" && !ctrlKey && !altKey && !metaKey) {
    return { kind: "browser" };
  }
  if (code === "Backspace") return { kind: "remove_last" };
  if (code === "Delete") return { kind: "clear" };
  const modifiers = [
    ctrlKey ? "Ctrl" : null,
    altKey ? "Alt" : null,
    shiftKey ? "Shift" : null,
    metaKey ? "Cmd" : null,
  ].filter((one): one is string => one !== null);
  return { kind: "add", press: [...modifiers, keyName(key, code)].join("+") };
}

/** The field's presses, as it shows them: "Ctrl+2, Tab". */
const pressesOf = (text: string) =>
  text
    .split(",")
    .map((press) => press.trim())
    .filter(Boolean);

/**
 * The field's text once `recording` applied to it. A press past the fifth
 * is not added.
 */
export function applyKeyRecording(
  text: string,
  recording: KeyRecording,
): string {
  const presses = pressesOf(text);
  switch (recording.kind) {
    case "add":
      return presses.length >= SCHEDULED_KEYS_MAX
        ? formatScheduledKeys(presses)
        : formatScheduledKeys([...presses, recording.press]);
    case "remove_last":
      return formatScheduledKeys(presses.slice(0, -1));
    case "clear":
      return "";
    default:
      return text;
  }
}
