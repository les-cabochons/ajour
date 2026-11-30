import { describe, expect, it } from "vitest";
import {
  APP_SHORTCUTS,
  ITEM_SHORTCUTS,
  SHORTCUTS,
  blocksDigitShortcuts,
  blocksSingleKeyShortcuts,
  filterShortcuts,
  formatAlternateKeys,
  formatAriaKeyShortcuts,
  formatShortcutKeys,
  getShortcut,
  isDigitChord,
  matchesChord,
  resolveShortcut,
  type ShortcutChord,
  type ShortcutKeyEvent,
  type ShortcutScope,
} from "./shortcuts";

const sequenceOf = (shortcut: (typeof SHORTCUTS)[number]) =>
  formatShortcutKeys(shortcut, "other").join(" then ");

/** A number key on the top row. `key` is what the layout types, such as "!" with Shift. */
function pressDigit(
  code: string,
  key: string,
  modifiers: Partial<ShortcutKeyEvent> = {},
) {
  return press(key, { code, ...modifiers });
}

function press(key: string, modifiers: Partial<ShortcutKeyEvent> = {}) {
  return {
    key,
    code: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...modifiers,
  };
}

function resolvedId(
  event: ShortcutKeyEvent,
  prefix = [] as { key: string; mod?: boolean }[],
  platform: "mac" | "other" = "mac",
) {
  const resolution = resolveShortcut(APP_SHORTCUTS, prefix, event, platform);
  return resolution.kind === "action" ? resolution.shortcut.id : resolution;
}

/** A stand-in for a focused DOM element; `inside` lists the selectors it sits within. */
function element(
  tagName: string,
  { inside = [] as string[], isContentEditable = false } = {},
) {
  return {
    tagName,
    isContentEditable,
    closest: (selector: string) =>
      inside.some((role) => selector.includes(role)) ? {} : null,
  };
}

describe("shortcut registry", () => {
  it("lists every global key from the UX spec once", () => {
    const keys = APP_SHORTCUTS.map((shortcut) =>
      formatShortcutKeys(shortcut, "mac").join(" then "),
    );
    expect(keys).toEqual([
      "N",
      "S",
      "C",
      "T",
      "[",
      "]",
      "D",
      "W",
      "G then T",
      "G then B",
      "G then P",
      "G then S",
      "⌘,",
      "⌘B",
      "⌘K",
      "⌘J",
      "?",
      "1 to 0",
      "⇧1 to ⇧0",
      "J",
      "K",
      "F",
      "L",
      "A",
      "R then C",
      "R then N",
      "R then A",
      "R then Y",
      "⌘↩",
      "E",
      "C",
      "A",
      "Escape",
    ]);
    expect(new Set(SHORTCUTS.map((shortcut) => shortcut.id)).size).toBe(
      SHORTCUTS.length,
    );
  });

  it("gives no two app keys that work at once the same keys, Deck's review page keys included", () => {
    // Global keys work with every page's; the Time page and Deck's review
    // page never show together. The keys of selected lines work on the
    // review page with its own keys, and win over the app's while lines
    // are selected: those are listed below.
    const page = (scope: ShortcutScope) => (scope === "lines" ? "deck" : scope);
    const together = (left: ShortcutScope, right: ShortcutScope) =>
      left === "lines" || right === "lines"
        ? page(left) === page(right)
        : left === right || left === "global" || right === "global";
    const sequence = (shortcut: (typeof APP_SHORTCUTS)[number]) =>
      formatShortcutKeys(shortcut, "other");
    const startsWith = (long: string[], short: string[]) =>
      short.every((key, index) => long[index] === key);
    const collisions = APP_SHORTCUTS.flatMap((left, index) =>
      APP_SHORTCUTS.slice(index + 1)
        .filter(
          (right) =>
            together(left.scope, right.scope) &&
            (startsWith(sequence(left), sequence(right)) ||
              startsWith(sequence(right), sequence(left))),
        )
        .map((right) => `${left.id} and ${right.id}`),
    );

    // A opens the chat, and asks about selected lines while their toolbar
    // shows: the keys of selected lines win then (#796).
    expect(collisions).toEqual(["deck.chat and deck.lines-ask"]);
    expect(
      APP_SHORTCUTS.filter((shortcut) => shortcut.scope === "deck").map(
        (shortcut) => [shortcut.id, sequence(shortcut).join(" then ")],
      ),
    ).toEqual([
      ["deck.next-concern", "J"],
      ["deck.previous-concern", "K"],
      ["deck.guide-tree", "F"],
      ["deck.stack", "L"],
      ["deck.chat", "A"],
      ["deck.review-comment", "R then C"],
      ["deck.review-request-changes", "R then N"],
      ["deck.review-approve", "R then A"],
      ["deck.review-quick-approve", "R then Y"],
      ["deck.add-to-review", "Ctrl+Enter"],
    ]);
    const lines = APP_SHORTCUTS.filter(
      (shortcut) => shortcut.scope === "lines",
    );
    expect(
      lines.map((shortcut) => [shortcut.id, sequence(shortcut).join(" then ")]),
    ).toEqual([
      ["deck.lines-explain", "E"],
      ["deck.lines-comment", "C"],
      ["deck.lines-ask", "A"],
      ["deck.lines-leave", "Escape"],
    ]);
    // While lines are selected, C is Comment rather than Continue.
    expect(
      lines.flatMap((shortcut) =>
        APP_SHORTCUTS.filter(
          (other) =>
            other.scope === "global" &&
            sequence(other).join() === sequence(shortcut).join(),
        ).map((other) => `${shortcut.id} over ${other.id}`),
      ),
    ).toEqual(["deck.lines-comment over entry.continue"]);
  });

  it("keeps E, F and S for the app and the focused row outside Deck's review page", () => {
    const outsideDeck = SHORTCUTS.filter(
      (shortcut) => shortcut.scope !== "deck" && shortcut.scope !== "lines",
    );
    const meaning = (key: string) =>
      outsideDeck
        .filter((shortcut) => sequenceOf(shortcut) === key)
        .map((shortcut) => shortcut.id);

    expect(meaning("E")).toEqual(["item.settle"]);
    expect(meaning("F")).toEqual(["item.favorite"]);
    expect(meaning("S")).toEqual(["entry.stop-or-start"]);
    expect(meaning("C")).toEqual(["entry.continue"]);
    // L opens the full stack on the review page, and nothing else takes it.
    expect(meaning("L")).toEqual([]);
    // Only the review page's own keys are new there, and S and E aren't.
    expect(
      SHORTCUTS.filter(
        (shortcut) =>
          shortcut.scope === "deck" &&
          ["E", "S"].includes(sequenceOf(shortcut)),
      ),
    ).toEqual([]);
  });

  it("lists the keys of focused rows and cards from the UX spec", () => {
    const keys = (platform: "mac" | "other") =>
      ITEM_SHORTCUTS.map((shortcut) =>
        [
          ...formatShortcutKeys(shortcut, platform),
          ...formatAlternateKeys(shortcut, platform),
        ].join(" or "),
      );

    expect(keys("mac")).toEqual([
      "↩",
      "⇧↩",
      "E",
      "⇧E",
      "B",
      "⌘D",
      "M",
      "F",
      "⌫ or ⌦",
      "⇧⌫",
      "⌥↑",
      "⌥↓",
      ". or Menu or ⇧F10",
      "Space",
      "⇧S",
      "P",
      "⌥←",
      "⌥→",
      "↑",
      "↓",
      "←",
      "→",
    ]);
    expect(keys("other")).toEqual([
      "Enter",
      "Shift+Enter",
      "E",
      "Shift+E",
      "B",
      "Ctrl+D",
      "M",
      "F",
      "Backspace or Del",
      "Shift+Backspace",
      "Alt+↑",
      "Alt+↓",
      ". or Menu or Shift+F10",
      "Space",
      "Shift+S",
      "P",
      "Alt+←",
      "Alt+→",
      "↑",
      "↓",
      "←",
      "→",
    ]);
  });

  it("never uses the first key of a sequence as a shortcut on its own", () => {
    const keyOf = (chord: ShortcutChord) =>
      isDigitChord(chord) ? undefined : chord;
    const sequenceStarts = SHORTCUTS.filter(
      (shortcut) => shortcut.keys.length > 1,
    ).map((shortcut) => keyOf(shortcut.keys[0]!)?.key);
    const singleKeys = SHORTCUTS.filter(
      (shortcut) =>
        shortcut.keys.length === 1 && !keyOf(shortcut.keys[0]!)?.mod,
    ).map((shortcut) => keyOf(shortcut.keys[0]!)?.key);

    expect(sequenceStarts.filter((key) => singleKeys.includes(key))).toEqual(
      [],
    );
  });

  it("formats the sidebar toggle for tooltips and aria-keyshortcuts", () => {
    const toggle = getShortcut("app.toggle-sidebar");
    expect(formatShortcutKeys(toggle, "mac")).toEqual(["⌘B"]);
    expect(formatShortcutKeys(toggle, "other")).toEqual(["Ctrl+B"]);
    expect(formatAriaKeyShortcuts(toggle, "mac")).toBe("Meta+B");
    expect(formatAriaKeyShortcuts(toggle, "other")).toBe("Control+B");
    expect(
      formatAriaKeyShortcuts(getShortcut("go.time"), "mac"),
    ).toBeUndefined();
    expect(formatAriaKeyShortcuts(getShortcut("item.edit"), "mac")).toBe(
      "Enter",
    );
    expect(formatAriaKeyShortcuts(getShortcut("item.move-up"), "other")).toBe(
      "Alt+ArrowUp",
    );
  });

  it("filters by label or key, ignoring case", () => {
    const ids = (query: string) =>
      filterShortcuts(SHORTCUTS, query, "mac").map((shortcut) => shortcut.id);

    expect(ids("")).toHaveLength(SHORTCUTS.length);
    expect(ids("sidebar")).toEqual(["app.toggle-sidebar"]);
    expect(ids("⌘")).toEqual([
      "app.settings",
      "app.toggle-sidebar",
      "app.command-palette",
      "app.agent-panel",
      "deck.add-to-review",
      "item.duplicate",
    ]);
    expect(ids("BACKLOG")).toEqual([
      "entry.stop-or-start",
      "go.backlog",
      "item.settle",
      "item.settle-ask",
      "item.snooze",
    ]);
    expect(ids("⇧F10")).toEqual(["item.open-menu"]);
    expect(ids("nothing like this")).toEqual([]);
  });
});

describe("matchesChord", () => {
  it("uses Cmd on macOS and Ctrl elsewhere", () => {
    const chord = { key: "b", mod: true };
    expect(matchesChord(press("b", { metaKey: true }), chord, "mac")).toBe(
      true,
    );
    expect(matchesChord(press("b", { ctrlKey: true }), chord, "mac")).toBe(
      false,
    );
    expect(matchesChord(press("b", { ctrlKey: true }), chord, "other")).toBe(
      true,
    );
    expect(matchesChord(press("b", { metaKey: true }), chord, "other")).toBe(
      false,
    );
  });

  it("ignores caps lock on letters but not Shift, Alt or a missing modifier", () => {
    const chord = { key: "n" };
    expect(matchesChord(press("N"), chord, "mac")).toBe(true);
    expect(matchesChord(press("N", { shiftKey: true }), chord, "mac")).toBe(
      false,
    );
    expect(matchesChord(press("n", { altKey: true }), chord, "mac")).toBe(
      false,
    );
    expect(matchesChord(press("n", { metaKey: true }), chord, "mac")).toBe(
      false,
    );
    expect(
      matchesChord(
        press("b", { metaKey: true, shiftKey: true }),
        {
          key: "b",
          mod: true,
        },
        "mac",
      ),
    ).toBe(false);
  });

  it("accepts Shift on symbols that need it, such as ?", () => {
    expect(
      matchesChord(press("?", { shiftKey: true }), { key: "?" }, "mac"),
    ).toBe(true);
    expect(matchesChord(press("/"), { key: "?" }, "mac")).toBe(false);
  });

  it("matches Alt and Shift on named keys only as the chord says", () => {
    const moveUp = { key: "ArrowUp", alt: true };
    expect(
      matchesChord(press("ArrowUp", { altKey: true }), moveUp, "mac"),
    ).toBe(true);
    expect(matchesChord(press("ArrowUp"), moveUp, "mac")).toBe(false);
    expect(
      matchesChord(
        press("ArrowUp", { altKey: true }),
        { key: "ArrowUp" },
        "mac",
      ),
    ).toBe(false);

    const shiftF10 = { key: "F10", shift: true };
    expect(
      matchesChord(press("F10", { shiftKey: true }), shiftF10, "other"),
    ).toBe(true);
    expect(matchesChord(press("F10"), shiftF10, "other")).toBe(false);
    expect(
      matchesChord(press("Enter", { shiftKey: true }), { key: "Enter" }, "mac"),
    ).toBe(false);
  });
});

describe("resolveShortcut", () => {
  it("resolves single keys and modifier shortcuts", () => {
    expect(resolvedId(press("n"))).toBe("entry.new");
    expect(resolvedId(press("]"))).toBe("time.next");
    expect(resolvedId(press(",", { metaKey: true }))).toBe("app.settings");
    expect(resolvedId(press("b", { ctrlKey: true }), [], "other")).toBe(
      "app.toggle-sidebar",
    );
    expect(resolvedId(press("x"))).toEqual({ kind: "none" });
  });

  it("waits for the second key of G sequences", () => {
    expect(resolvedId(press("g"))).toEqual({
      kind: "pending",
      prefix: [{ key: "g" }],
    });
    expect(resolvedId(press("t"), [{ key: "g" }])).toBe("go.time");
    expect(resolvedId(press("s"), [{ key: "g" }])).toBe("go.settings");
    expect(resolvedId(press("t"))).toBe("time.today");
  });

  it("resolves alternate keys, and leaves item keys out of the app listener", () => {
    const itemId = (event: ShortcutKeyEvent) => {
      const resolution = resolveShortcut(ITEM_SHORTCUTS, [], event, "mac");
      return resolution.kind === "action" ? resolution.shortcut.id : null;
    };

    expect(itemId(press("Enter"))).toBe("item.edit");
    expect(itemId(press("Enter", { shiftKey: true }))).toBe("item.open-parent");
    expect(itemId(press("e"))).toBe("item.settle");
    expect(itemId(press("b"))).toBe("item.snooze");
    expect(itemId(press("Delete"))).toBe("item.delete");
    expect(itemId(press("F10", { shiftKey: true }))).toBe("item.open-menu");
    expect(itemId(press("ArrowDown", { altKey: true }))).toBe("item.move-down");
    expect(resolvedId(press("Enter"))).toEqual({ kind: "none" });
    // Digits stay with pinned tasks and Grid cells.
    expect(itemId(pressDigit("Digit1", "1"))).toBeNull();
    expect(itemId(pressDigit("Digit1", "!", { shiftKey: true }))).toBeNull();
  });

  it("starts over when the next key does not continue the sequence", () => {
    expect(resolvedId(press("n"), [{ key: "g" }])).toBe("entry.new");
    expect(resolvedId(press("x"), [{ key: "g" }])).toEqual({ kind: "none" });
  });

  it("gives C to selected lines only while their toolbar handles it", () => {
    const resolved = (key: string, handled: string[]) => {
      const resolution = resolveShortcut(
        APP_SHORTCUTS,
        [],
        press(key),
        "mac",
        (id) => handled.includes(id),
      );
      return resolution.kind === "action" ? resolution.shortcut.id : null;
    };

    expect(resolved("c", ["entry.continue"])).toBe("entry.continue");
    expect(resolved("c", ["entry.continue", "deck.lines-comment"])).toBe(
      "deck.lines-comment",
    );
    expect(resolved("e", ["deck.lines-explain"])).toBe("deck.lines-explain");
    // With no line selected, the keys of selected lines are no keys at all:
    // never a sequence waiting for its next key, so Escape still closes a
    // panel, and A is the review page's chat (#796).
    for (const key of ["Escape", "e"]) {
      expect(
        resolveShortcut(
          APP_SHORTCUTS,
          [],
          press(key),
          "mac",
          (id) => id === "entry.continue",
        ),
      ).toEqual({ kind: "none" });
    }
    expect(resolved("a", ["deck.lines-ask"])).toBe("deck.lines-ask");
    expect(resolved("a", ["deck.chat"])).toBe("deck.chat");
    expect(resolved("a", ["deck.chat", "deck.lines-ask"])).toBe(
      "deck.lines-ask",
    );
    // R then C still finishes the review on Comment while lines are selected.
    const second = resolveShortcut(
      APP_SHORTCUTS,
      [{ key: "r" }],
      press("c"),
      "mac",
      () => true,
    );
    expect(second.kind === "action" && second.shortcut.id).toBe(
      "deck.review-comment",
    );
  });
});

describe("blocksSingleKeyShortcuts", () => {
  it("blocks text fields", () => {
    expect(blocksSingleKeyShortcuts(element("INPUT"))).toBe(true);
    expect(blocksSingleKeyShortcuts(element("TEXTAREA"))).toBe(true);
    expect(blocksSingleKeyShortcuts(element("SELECT"))).toBe(true);
    expect(
      blocksSingleKeyShortcuts(element("DIV", { isContentEditable: true })),
    ).toBe(true);
  });

  it("blocks menus, listboxes and dialogs, which own their keys", () => {
    expect(
      blocksSingleKeyShortcuts(element("DIV", { inside: ['"menu"'] })),
    ).toBe(true);
    expect(
      blocksSingleKeyShortcuts(element("BUTTON", { inside: ['"dialog"'] })),
    ).toBe(true);
    expect(
      blocksSingleKeyShortcuts(element("DIV", { inside: ['"listbox"'] })),
    ).toBe(true);
  });

  it("lets buttons, rows and the page body through", () => {
    expect(blocksSingleKeyShortcuts(element("BUTTON"))).toBe(false);
    expect(blocksSingleKeyShortcuts(element("TR"))).toBe(false);
    expect(blocksSingleKeyShortcuts(element("BODY"))).toBe(false);
    expect(blocksSingleKeyShortcuts(null)).toBe(false);
  });
});

describe("pinned task digits", () => {
  function resolveDigit(event: ShortcutKeyEvent) {
    const resolution = resolveShortcut(SHORTCUTS, [], event, "mac");
    return resolution.kind === "action"
      ? { id: resolution.shortcut.id, digit: resolution.digit }
      : resolution;
  }

  it("opens a new entry on a digit and starts on Shift+digit", () => {
    expect(resolveDigit(pressDigit("Digit3", "3"))).toEqual({
      id: "pinned.new-entry",
      digit: "3",
    });
    expect(resolveDigit(pressDigit("Digit0", ")", { shiftKey: true }))).toEqual(
      { id: "pinned.start", digit: "0" },
    );
  });

  it("matches the physical key, whatever the layout types", () => {
    // French AZERTY types "&" on the 1 key and needs Shift for the digit.
    expect(resolveDigit(pressDigit("Digit1", "&"))).toEqual({
      id: "pinned.new-entry",
      digit: "1",
    });
    expect(resolveDigit(pressDigit("Digit1", "1", { shiftKey: true }))).toEqual(
      { id: "pinned.start", digit: "1" },
    );
  });

  it("ignores the numeric keypad and modified digits", () => {
    expect(resolveDigit(pressDigit("Numpad1", "1"))).toEqual({
      kind: "none",
    });
    expect(resolveDigit(pressDigit("Digit1", "1", { metaKey: true }))).toEqual({
      kind: "none",
    });
    expect(resolveDigit(pressDigit("Digit1", "¡", { altKey: true }))).toEqual({
      kind: "none",
    });
  });

  it("starts the pinned task on Shift+6 even where it types ?", () => {
    // Canadian French layouts type "?" with Shift+6.
    expect(resolveDigit(pressDigit("Digit6", "?", { shiftKey: true }))).toEqual(
      { id: "pinned.start", digit: "6" },
    );
    // US layouts type "?" with Shift+Slash, which still opens the list.
    expect(resolveDigit(pressDigit("Slash", "?", { shiftKey: true }))).toEqual({
      id: "app.shortcuts",
      digit: undefined,
    });
  });

  it("stays quiet while focus is on a Week Grid cell", () => {
    expect(
      blocksDigitShortcuts(element("BUTTON", { inside: ["data-grid-cell"] })),
    ).toBe(true);
    expect(blocksDigitShortcuts(element("BUTTON"))).toBe(false);
    expect(blocksDigitShortcuts(null)).toBe(false);
  });
});
