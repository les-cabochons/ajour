/**
 * The keyboard shortcut registry. Key handling, the "?" overlay, the command
 * palette and the object action menus read it. See "Keyboard" in
 * docs/agents/ux-spec.md.
 *
 * This module is pure: it only describes shortcuts and matches key events. The
 * handlers that run app shortcuts live in `lib/shortcut-handlers.tsx`; the
 * focused row or card runs "item" shortcuts through `lib/item-keys.ts`.
 */

// Type-only, so this module stays free of runtime imports: the desktop menu
// tests load it outside the web app's path aliases.
import type { ClipboardCommand } from "@/domain/actions/object-actions";
import type { PinnedTaskSlot } from "@/domain/local-state";

export type ShortcutPlatform = "mac" | "other";

/**
 * One key press. `key` is a lowercase letter, the character the key types, such
 * as "[" or "?", or a named key from `KeyboardEvent.key`, such as "Enter" or
 * "ArrowUp". `mod` is Cmd on macOS and Ctrl elsewhere.
 */
export interface KeyChord {
  key: string;
  mod?: boolean;
  alt?: boolean;
  /** Only named keys read it, as in Shift+F10. */
  shift?: boolean;
}

/**
 * Any number key from 1 to 0, with or without Shift. It matches on
 * `event.code` (Digit1 to Digit0), because Shift+digit types a symbol that
 * changes with the keyboard layout, and some layouts need Shift for the digit.
 */
export interface DigitChord {
  digit: true;
  shift?: boolean;
}

export type ShortcutChord = KeyChord | DigitChord;

export function isDigitChord(chord: ShortcutChord): chord is DigitChord {
  return "digit" in chord;
}

/**
 * Where a shortcut works: anywhere in the app, only on the Time page, only on
 * Deck's review page ("deck"), only while lines are selected there
 * ("lines"), or on the focused row, card or Grid cell ("item"). A page's
 * keys win over the app's only on that page; elsewhere nothing handles
 * them, so they keep their meaning there, such as F on a focused task.
 * The keys of selected lines win over the app's only while lines are
 * selected, so C continues an entry otherwise.
 */
export type ShortcutScope = "global" | "time" | "deck" | "lines" | "item";

export type ShortcutActionId =
  | "entry.new"
  | "item.open-parent"
  | "entry.stop-or-start"
  | "entry.continue"
  | "time.today"
  | "time.previous"
  | "time.next"
  | "time.day-view"
  | "time.week-view"
  | "go.time"
  | "go.backlog"
  | "go.projects"
  | "go.settings"
  | "app.settings"
  | "app.toggle-sidebar"
  | "app.command-palette"
  | "app.agent-panel"
  | "app.shortcuts"
  | "pinned.new-entry"
  | "pinned.start"
  | "deck.next-concern"
  | "deck.previous-concern"
  | "deck.guide-tree"
  | "deck.stack"
  | "deck.chat"
  | "deck.review-comment"
  | "deck.review-request-changes"
  | "deck.review-approve"
  | "deck.review-quick-approve"
  | "deck.add-to-review"
  | "deck.lines-explain"
  | "deck.lines-comment"
  | "deck.lines-ask"
  | "deck.lines-leave"
  | "item.edit"
  | "item.settle"
  | "item.settle-ask"
  | "item.snooze"
  | "item.duplicate"
  | "item.move-to"
  | "item.favorite"
  | "item.delete"
  | "item.delete-row"
  | "item.move-up"
  | "item.move-down"
  | "item.open-menu"
  | "item.peek"
  | "item.change-state"
  | "item.change-priority"
  | "item.state-previous"
  | "item.state-next"
  | "item.focus-up"
  | "item.focus-down"
  | "item.focus-left"
  | "item.focus-right";

export interface ShortcutDefinition {
  id: ShortcutActionId;
  label: string;
  scope: ShortcutScope;
  /** Chords pressed one after the other. Most shortcuts have one; "G then T" has two. */
  keys: readonly ShortcutChord[];
  /**
   * Other single chords that run the same action, such as Enter for Edit. Menus
   * show `keys`; the "?" overlay shows both.
   */
  alternateKeys?: readonly KeyChord[];
}

// Cmd+Z (Undo toast, #31) joins this list when its feature lands, so the overlay
// never lists a key that does nothing.
export const SHORTCUTS: readonly ShortcutDefinition[] = [
  {
    id: "entry.new",
    label: "New entry",
    scope: "global",
    keys: [{ key: "n" }],
  },
  {
    id: "entry.stop-or-start",
    label: "Start the focused backlog item, or stop or start an entry",
    scope: "global",
    keys: [{ key: "s" }],
  },
  {
    id: "entry.continue",
    label: "Continue the focused or most recent entry",
    scope: "global",
    keys: [{ key: "c" }],
  },
  {
    id: "time.today",
    label: "Go to today",
    scope: "global",
    keys: [{ key: "t" }],
  },
  {
    id: "time.previous",
    label: "Previous day or week",
    scope: "time",
    keys: [{ key: "[" }],
  },
  {
    id: "time.next",
    label: "Next day or week",
    scope: "time",
    keys: [{ key: "]" }],
  },
  {
    id: "time.day-view",
    label: "Day view",
    scope: "time",
    keys: [{ key: "d" }],
  },
  {
    id: "time.week-view",
    label: "Week view",
    scope: "time",
    keys: [{ key: "w" }],
  },
  {
    id: "go.time",
    label: "Go to Time",
    scope: "global",
    keys: [{ key: "g" }, { key: "t" }],
  },
  {
    id: "go.backlog",
    label: "Go to Backlog",
    scope: "global",
    keys: [{ key: "g" }, { key: "b" }],
  },
  {
    id: "go.projects",
    label: "Go to Projects",
    scope: "global",
    keys: [{ key: "g" }, { key: "p" }],
  },
  {
    id: "go.settings",
    label: "Go to Settings",
    scope: "global",
    keys: [{ key: "g" }, { key: "s" }],
  },
  {
    id: "app.settings",
    label: "Open Settings",
    scope: "global",
    keys: [{ key: ",", mod: true }],
  },
  {
    id: "app.toggle-sidebar",
    label: "Show or hide the sidebar",
    scope: "global",
    keys: [{ key: "b", mod: true }],
  },
  {
    id: "app.command-palette",
    label: "Command palette",
    scope: "global",
    keys: [{ key: "k", mod: true }],
  },
  // The agent panel's chat about the timesheet. No app or browser key the
  // web build needs takes Mod+J.
  {
    id: "app.agent-panel",
    label: "Open or close the agent panel",
    scope: "global",
    keys: [{ key: "j", mod: true }],
  },
  {
    id: "app.shortcuts",
    label: "Keyboard shortcuts",
    scope: "global",
    keys: [{ key: "?" }],
  },
  // resolveShortcut prefers these over "?" when both match a key press.
  {
    id: "pinned.new-entry",
    label: "New entry for a pinned task",
    scope: "global",
    keys: [{ digit: true }],
  },
  {
    id: "pinned.start",
    label: "Start a pinned task",
    scope: "global",
    keys: [{ digit: true, shift: true }],
  },
  // Deck's review page (#782). S stays the timer key and E Settle, so the
  // review page takes letters the app doesn't use, and F, which only a
  // focused task or project reads.
  {
    id: "deck.next-concern",
    label: "Next concern",
    scope: "deck",
    keys: [{ key: "j" }],
  },
  {
    id: "deck.previous-concern",
    label: "Previous concern",
    scope: "deck",
    keys: [{ key: "k" }],
  },
  {
    id: "deck.guide-tree",
    label: "Open or close the guide tree",
    scope: "deck",
    keys: [{ key: "f" }],
  },
  // Stacks (#788): L opens the full stack. No app key takes L.
  {
    id: "deck.stack",
    label: "Open the full stack",
    scope: "deck",
    keys: [{ key: "l" }],
  },
  // The chat (#796): A opens and closes it. No app key takes A; while lines
  // are selected, their toolbar's A asks about them instead.
  {
    id: "deck.chat",
    label: "Open or close the chat",
    scope: "deck",
    keys: [{ key: "a" }],
  },
  // Finish review (#784): R, then the verdict. R takes no app key, and the
  // second letter only counts after it, so N still starts an entry.
  {
    id: "deck.review-comment",
    label: "Finish review: comment",
    scope: "deck",
    keys: [{ key: "r" }, { key: "c" }],
  },
  {
    id: "deck.review-request-changes",
    label: "Finish review: request changes",
    scope: "deck",
    keys: [{ key: "r" }, { key: "n" }],
  },
  {
    id: "deck.review-approve",
    label: "Finish review: approve",
    scope: "deck",
    keys: [{ key: "r" }, { key: "a" }],
  },
  {
    id: "deck.review-quick-approve",
    label: "Approve at once, with no dialog",
    scope: "deck",
    keys: [{ key: "r" }, { key: "y" }],
  },
  {
    id: "deck.add-to-review",
    label: "Add the comment to the review",
    scope: "deck",
    keys: [{ key: "Enter", mod: true }],
  },
  // Selected lines on the review page (#793): only their toolbar handles
  // these, so E and C keep their meanings while no line is selected.
  {
    id: "deck.lines-explain",
    label: "Explain the selected lines",
    scope: "lines",
    keys: [{ key: "e" }],
  },
  {
    id: "deck.lines-comment",
    label: "Comment on the selected lines",
    scope: "lines",
    keys: [{ key: "c" }],
  },
  {
    id: "deck.lines-ask",
    label: "Ask about the selected lines",
    scope: "lines",
    keys: [{ key: "a" }],
  },
  {
    id: "deck.lines-leave",
    label: "Leave the selected lines",
    scope: "lines",
    keys: [{ key: "Escape" }],
  },
  // The focused row's keys. None is a digit, so pinned tasks keep 1 to 0.
  // Enter goes one level deeper: Edit on entries, tasks and projects, the
  // backlog item page on a backlog item row. E is Settle, as archive in Gmail.
  {
    id: "item.edit",
    label: "Open or edit",
    scope: "item",
    keys: [{ key: "Enter" }],
  },
  {
    id: "item.open-parent",
    label: "Open the parent of a subitem",
    scope: "item",
    keys: [{ key: "Enter", shift: true }],
  },
  {
    id: "item.settle",
    label: "Settle a backlog item or pull request",
    scope: "item",
    keys: [{ key: "e" }],
  },
  {
    id: "item.settle-ask",
    label: "Settle a backlog item with the settle dialog",
    scope: "item",
    keys: [{ key: "e", shift: true }],
  },
  {
    id: "item.snooze",
    label: "Snooze a backlog item or pull request",
    scope: "item",
    keys: [{ key: "b" }],
  },
  {
    id: "item.duplicate",
    label: "Duplicate",
    scope: "item",
    keys: [{ key: "d", mod: true }],
  },
  {
    id: "item.move-to",
    label: "Move to…",
    scope: "item",
    keys: [{ key: "m" }],
  },
  {
    id: "item.favorite",
    label: "Add to or remove from favorites",
    scope: "item",
    keys: [{ key: "f" }],
  },
  {
    id: "item.delete",
    label: "Delete, discard or archive",
    scope: "item",
    keys: [{ key: "Backspace" }],
    alternateKeys: [{ key: "Delete" }],
  },
  // A Grid cell's Backspace deletes its entry, so the whole row takes Shift.
  {
    id: "item.delete-row",
    label: "Delete the Week Grid row",
    scope: "item",
    keys: [{ key: "Backspace", shift: true }],
  },
  {
    id: "item.move-up",
    label: "Move up",
    scope: "item",
    keys: [{ key: "ArrowUp", alt: true }],
  },
  {
    id: "item.move-down",
    label: "Move down",
    scope: "item",
    keys: [{ key: "ArrowDown", alt: true }],
  },
  {
    id: "item.open-menu",
    label: "Open the actions menu",
    scope: "item",
    keys: [{ key: "." }],
    alternateKeys: [{ key: "ContextMenu" }, { key: "F10", shift: true }],
  },
  // Backlog rows and cards: S is the global start or stop key, so the state
  // picker takes Shift+S.
  {
    id: "item.peek",
    label: "Open or close the peek",
    scope: "item",
    keys: [{ key: " " }],
  },
  {
    id: "item.change-state",
    label: "Change state",
    scope: "item",
    keys: [{ key: "s", shift: true }],
  },
  {
    id: "item.change-priority",
    label: "Change priority",
    scope: "item",
    keys: [{ key: "p" }],
  },
  {
    id: "item.state-previous",
    label: "Move to the previous workflow state",
    scope: "item",
    keys: [{ key: "ArrowLeft", alt: true }],
  },
  {
    id: "item.state-next",
    label: "Move to the next workflow state",
    scope: "item",
    keys: [{ key: "ArrowRight", alt: true }],
  },
  {
    id: "item.focus-up",
    label: "Focus the row or card above",
    scope: "item",
    keys: [{ key: "ArrowUp" }],
  },
  {
    id: "item.focus-down",
    label: "Focus the row or card below",
    scope: "item",
    keys: [{ key: "ArrowDown" }],
  },
  {
    id: "item.focus-left",
    label: "Focus the previous day",
    scope: "item",
    keys: [{ key: "ArrowLeft" }],
  },
  {
    id: "item.focus-right",
    label: "Focus the next day",
    scope: "item",
    keys: [{ key: "ArrowRight" }],
  },
];

/** The shortcuts the app-wide key listener runs. The focused row runs item shortcuts. */
export const APP_SHORTCUTS = SHORTCUTS.filter(
  (shortcut) => shortcut.scope !== "item",
);

/** The shortcuts of the focused row, card or Grid cell. */
export const ITEM_SHORTCUTS = SHORTCUTS.filter(
  (shortcut) => shortcut.scope === "item",
);

export type ShortcutKeyEvent = Pick<
  KeyboardEvent,
  "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
>;

/** The pinned slot a key event's number key stands for, from Digit1 to Digit0. */
export function getPressedDigit(
  event: Pick<KeyboardEvent, "code">,
): PinnedTaskSlot | undefined {
  // Every digit from 0 to 9 is a slot.
  return /^Digit(\d)$/.exec(event.code)?.[1] as PinnedTaskSlot | undefined;
}

const LETTER = /^[a-z]$/;

/** Named keys such as "Enter" or "F10", as opposed to the character a key types. */
function isNamedKey(key: string) {
  return key.length > 1;
}

/** True when the platform's command key is down: Cmd on macOS, Ctrl elsewhere. */
export function isModifierPress(
  event: ShortcutKeyEvent,
  platform: ShortcutPlatform,
) {
  return platform === "mac" ? event.metaKey : event.ctrlKey;
}

/**
 * Whether a key event presses `chord`. Alt matches only a chord with `alt`, and
 * the other platform's modifier never matches, so Ctrl+B on macOS keeps its
 * text binding. Letters ignore caps lock but not Shift. Named keys such as F10
 * take Shift only when the chord has `shift`. Symbols such as "?" or "[" ignore
 * Shift, because keyboard layouts need it to type them. Digit chords check
 * Shift themselves.
 */
export function matchesChord(
  event: ShortcutKeyEvent,
  chord: ShortcutChord,
  platform: ShortcutPlatform,
) {
  const otherModifier = platform === "mac" ? event.ctrlKey : event.metaKey;
  const chordMod = !isDigitChord(chord) && Boolean(chord.mod);
  const chordAlt = !isDigitChord(chord) && Boolean(chord.alt);
  if (
    event.altKey !== chordAlt ||
    otherModifier ||
    isModifierPress(event, platform) !== chordMod
  ) {
    return false;
  }

  if (isDigitChord(chord)) {
    return (
      getPressedDigit(event) !== undefined &&
      event.shiftKey === Boolean(chord.shift)
    );
  }

  if (isNamedKey(chord.key)) {
    return event.shiftKey === Boolean(chord.shift) && event.key === chord.key;
  }

  if (LETTER.test(chord.key) || chord.mod) {
    return (
      event.shiftKey === Boolean(chord.shift) &&
      event.key.toLowerCase() === chord.key
    );
  }

  return event.key === chord.key;
}

function sameChord(left: ShortcutChord, right: ShortcutChord) {
  if (isDigitChord(left) || isDigitChord(right)) {
    return (
      isDigitChord(left) &&
      isDigitChord(right) &&
      Boolean(left.shift) === Boolean(right.shift)
    );
  }

  return (
    left.key === right.key &&
    Boolean(left.mod) === Boolean(right.mod) &&
    Boolean(left.alt) === Boolean(right.alt) &&
    Boolean(left.shift) === Boolean(right.shift)
  );
}

export type ShortcutResolution =
  | {
      kind: "action";
      shortcut: ShortcutDefinition;
      /** The number key pressed, for digit shortcuts. */
      digit?: PinnedTaskSlot;
    }
  | { kind: "pending"; prefix: readonly ShortcutChord[] }
  | { kind: "none" };

/**
 * Resolves a key event against the shortcuts, given the chords already pressed
 * in a sequence (`prefix`). A key that does not continue the sequence starts
 * over on its own, so "G then N" still opens a new entry.
 */
export function resolveShortcut(
  shortcuts: readonly ShortcutDefinition[],
  prefix: readonly ShortcutChord[],
  event: ShortcutKeyEvent,
  platform: ShortcutPlatform,
  handled?: (id: ShortcutActionId) => boolean,
): ShortcutResolution {
  // The keys of selected lines count only while their toolbar handles
  // them, and then win over the app's: C is Comment, and Continue again
  // once no line is selected. Unhandled, they are no keys at all, nor the
  // start of a sequence, so Escape and A pass through.
  const candidates = shortcuts.filter(
    (shortcut) =>
      shortcut.keys.length > prefix.length &&
      prefix.every((chord, index) => sameChord(chord, shortcut.keys[index]!)) &&
      matchesChord(event, shortcut.keys[prefix.length]!, platform) &&
      (shortcut.scope !== "lines" || !handled || handled(shortcut.id)),
  );

  const completes = candidates.filter(
    (shortcut) => shortcut.keys.length === prefix.length + 1,
  );
  // Shift+digit always starts a pinned task, even where it types "?", such as
  // Shift+6 on Canadian French layouts. "?" still works on other layouts.
  const complete =
    completes.find((shortcut) => isDigitChord(shortcut.keys[prefix.length]!)) ??
    (handled
      ? completes.find((shortcut) => shortcut.scope === "lines")
      : undefined) ??
    completes[0] ??
    (prefix.length === 0
      ? shortcuts.find((shortcut) =>
          shortcut.alternateKeys?.some((chord) =>
            matchesChord(event, chord, platform),
          ),
        )
      : undefined);
  if (complete) {
    const lastChord = complete.keys[prefix.length]!;
    return isDigitChord(lastChord)
      ? { kind: "action", shortcut: complete, digit: getPressedDigit(event) }
      : { kind: "action", shortcut: complete };
  }

  const longer = candidates[0];
  if (longer) {
    return { kind: "pending", prefix: longer.keys.slice(0, prefix.length + 1) };
  }

  return prefix.length > 0
    ? resolveShortcut(shortcuts, [], event, platform, handled)
    : { kind: "none" };
}

/** Only what the guard reads from a DOM element, so it runs in unit tests without a DOM. */
interface GuardedElement {
  tagName: string;
  isContentEditable?: boolean;
  closest(selector: string): unknown;
}

function isGuardedElement(target: unknown): target is GuardedElement {
  return (
    typeof target === "object" &&
    target !== null &&
    typeof (target as GuardedElement).tagName === "string" &&
    typeof (target as GuardedElement).closest === "function"
  );
}

const TEXT_FIELD_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

// Menus and listboxes use letters for type-ahead, and dialogs own their keys.
const KEY_OWNER_SELECTOR =
  '[role="menu"], [role="menubar"], [role="listbox"], [role="dialog"], [role="alertdialog"]';

/**
 * True when single-key shortcuts must stay quiet for this focus target: a text
 * field (input, textarea, select or contenteditable), or an open menu, listbox
 * or dialog. Modifier shortcuts such as Cmd+B ignore this guard.
 */
export function blocksSingleKeyShortcuts(target: unknown) {
  if (!isGuardedElement(target)) {
    return false;
  }

  return (
    TEXT_FIELD_TAGS.has(target.tagName.toUpperCase()) ||
    target.isContentEditable === true ||
    target.closest(KEY_OWNER_SELECTOR) !== null
  );
}

/**
 * Week Grid cells and saved Days cards carry this attribute. A focused cell
 * or card keeps the digits for its hours, so pinned task digits do nothing
 * there, even on a cell that does not edit in place. See "Pinned tasks" in the
 * UX spec.
 */
export const GRID_CELL_ATTRIBUTE = "data-grid-cell";

/**
 * True when the digit shortcuts must stay quiet for this focus target, on top
 * of `blocksSingleKeyShortcuts`: focus is on a Week Grid cell or Days card. The handler also
 * skips digits while an entry editor is open (`lib/entry-editor-presence.ts`).
 */
export function blocksDigitShortcuts(target: unknown) {
  return (
    isGuardedElement(target) &&
    target.closest(`[${GRID_CELL_ATTRIBUTE}]`) !== null
  );
}

const NAMED_KEY_LABELS: Record<string, Record<ShortcutPlatform, string>> = {
  ArrowUp: { mac: "↑", other: "↑" },
  ArrowDown: { mac: "↓", other: "↓" },
  ArrowLeft: { mac: "←", other: "←" },
  ArrowRight: { mac: "→", other: "→" },
  Enter: { mac: "↩", other: "Enter" },
  Backspace: { mac: "⌫", other: "Backspace" },
  Delete: { mac: "⌦", other: "Del" },
  ContextMenu: { mac: "Menu", other: "Menu" },
  " ": { mac: "Space", other: "Space" },
};

/**
 * The system's Cut, Copy and Paste keys. The browser runs them, so they are not
 * in the registry. Menus show them next to an object's clipboard actions.
 */
export const CLIPBOARD_KEYS: Readonly<Record<ClipboardCommand, KeyChord>> = {
  cut: { key: "x", mod: true },
  copy: { key: "c", mod: true },
  paste: { key: "v", mod: true },
};

/** One key chord's label, such as "⌘B", "Ctrl+B", "⌥↑" or "Shift+F10". */
export function formatKeyChord(chord: KeyChord, platform: ShortcutPlatform) {
  const key =
    NAMED_KEY_LABELS[chord.key]?.[platform] ??
    (isNamedKey(chord.key) ? chord.key : chord.key.toUpperCase());
  const modifiers =
    platform === "mac"
      ? [chord.shift && "⇧", chord.alt && "⌥", chord.mod && "⌘"]
      : [chord.mod && "Ctrl+", chord.alt && "Alt+", chord.shift && "Shift+"];
  return `${modifiers.filter(Boolean).join("")}${key}`;
}

/**
 * The labels to show for each chord, such as ["G", "T"], ["⌘B"] or ["Ctrl+B"].
 * A digit chord reads "1 to 0", or "⇧1 to ⇧0" with Shift.
 */
export function formatShortcutKeys(
  shortcut: ShortcutDefinition,
  platform: ShortcutPlatform,
) {
  return shortcut.keys.map((chord) => {
    if (isDigitChord(chord)) {
      const shift = chord.shift ? (platform === "mac" ? "⇧" : "Shift+") : "";
      return `${shift}1 to ${shift}0`;
    }

    return formatKeyChord(chord, platform);
  });
}

/** The labels of a shortcut's alternate keys, such as ["↩"] for Edit on macOS. */
export function formatAlternateKeys(
  shortcut: ShortcutDefinition,
  platform: ShortcutPlatform,
) {
  return (shortcut.alternateKeys ?? []).map((chord) =>
    formatKeyChord(chord, platform),
  );
}

/**
 * The shortcuts whose label or keys contain `query`, ignoring case, in
 * registry order. An empty query keeps them all.
 */
export function filterShortcuts(
  shortcuts: readonly ShortcutDefinition[],
  query: string,
  platform: ShortcutPlatform,
) {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return [...shortcuts];
  }

  return shortcuts.filter((shortcut) =>
    [
      shortcut.label,
      ...formatShortcutKeys(shortcut, platform),
      ...formatAlternateKeys(shortcut, platform),
    ].some((text) => text.toLowerCase().includes(needle)),
  );
}

/**
 * The `aria-keyshortcuts` value for a one-chord shortcut, such as "Meta+B" or
 * "Alt+ArrowUp". Alternate keys follow, separated by spaces. The attribute
 * cannot describe sequences or digit ranges, so they return undefined.
 */
export function formatAriaKeyShortcuts(
  shortcut: ShortcutDefinition,
  platform: ShortcutPlatform,
) {
  const [chord, ...rest] = shortcut.keys;
  if (!chord || rest.length > 0 || isDigitChord(chord)) {
    return undefined;
  }

  return [chord, ...(shortcut.alternateKeys ?? [])]
    .map((keyChord) => formatAriaKeyChord(keyChord, platform))
    .join(" ");
}

/** The `aria-keyshortcuts` value for one chord, such as "Meta+C". */
export function formatAriaKeyChord(
  chord: KeyChord,
  platform: ShortcutPlatform,
) {
  return [
    chord.mod && (platform === "mac" ? "Meta" : "Control"),
    chord.alt && "Alt",
    chord.shift && "Shift",
    isNamedKey(chord.key) ? chord.key : chord.key.toUpperCase(),
  ]
    .filter(Boolean)
    .join("+");
}

export function getShortcut(id: ShortcutActionId): ShortcutDefinition {
  const shortcut = SHORTCUTS.find((item) => item.id === id);
  if (!shortcut) {
    throw new Error(`No shortcut is registered for "${id}".`);
  }

  return shortcut;
}

export function getShortcutPlatform(): ShortcutPlatform {
  return typeof navigator !== "undefined" &&
    /Mac|iPhone|iPad/.test(navigator.userAgent)
    ? "mac"
    : "other";
}
