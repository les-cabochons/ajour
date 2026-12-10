import { describe, expect, it } from "vitest";
import { parseScheduledKeys } from "@ajour/shared/scheduled-tasks";
import {
  applyKeyRecording,
  recordKey,
  type RecordedKeyEvent,
} from "./scheduled-key-recording";

const key = (
  code: string,
  modifiers: Partial<
    Pick<
      RecordedKeyEvent,
      "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"
    >
  > = {},
): RecordedKeyEvent => ({
  key: code,
  code,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...modifiers,
});

describe("a key pressed in a keys field (#1061)", () => {
  it("records each press by where its key is, modifiers first, in the form Settings saves", () => {
    const presses = [
      key("Digit2", { ctrlKey: true }),
      key("KeyA", { ctrlKey: true, shiftKey: true }),
      key("Digit2", { shiftKey: true }),
      key("F5", { altKey: true }),
      key("ArrowDown"),
      key("PageUp"),
      key("Escape"),
      key("Tab", { ctrlKey: true }),
      key("KeyK", { metaKey: true }),
    ].map((event) => recordKey(event));
    expect(presses).toEqual(
      [
        "Ctrl+2",
        "Ctrl+Shift+A",
        "Shift+2",
        "Alt+F5",
        "Down",
        "PageUp",
        "Escape",
        "Ctrl+Tab",
        "Cmd+K",
      ].map((press) => ({ kind: "add", press })),
    );
    // Each reads back as itself.
    for (const recorded of presses) {
      if (recorded.kind !== "add") continue;
      expect(parseScheduledKeys(recorded.press)).toEqual({
        keys: [recorded.press],
      });
    }
  });

  it("names a letter as the layout types it, and a digit by its number-row key", () => {
    // AZERTY: the key in QWERTY's Q place types A, the number row types é.
    expect(recordKey(key("KeyQ", { key: "a", ctrlKey: true }))).toEqual({
      kind: "add",
      press: "Ctrl+A",
    });
    expect(recordKey(key("KeyQ", { key: "A", shiftKey: true }))).toEqual({
      kind: "add",
      press: "Shift+A",
    });
    expect(recordKey(key("Digit2", { key: "é", ctrlKey: true }))).toEqual({
      kind: "add",
      press: "Ctrl+2",
    });
    // Option+A types å on macOS: the letter of its place.
    expect(recordKey(key("KeyA", { key: "å", altKey: true }))).toEqual({
      kind: "add",
      press: "Alt+A",
    });
  });

  it("keeps a key Ajour can't press by its name, so Save says why", () => {
    expect(recordKey(key("CapsLock"))).toEqual({
      kind: "add",
      press: "CapsLock",
    });
    const recorded = recordKey(key("Space", { ctrlKey: true }));
    expect(recorded).toEqual({ kind: "add", press: "Ctrl+Space" });
    expect(parseScheduledKeys("Ctrl+Space")).toMatchObject({
      error: expect.stringContaining(`"Ctrl+Space"`),
    });
  });

  it("leaves Tab, Shift+Tab and Enter to the browser, and waits on a modifier alone", () => {
    expect(recordKey(key("Tab"))).toEqual({ kind: "browser" });
    expect(recordKey(key("Tab", { shiftKey: true }))).toEqual({
      kind: "browser",
    });
    expect(recordKey(key("Enter"))).toEqual({ kind: "browser" });
    expect(recordKey(key("NumpadEnter"))).toEqual({ kind: "browser" });
    for (const code of ["ControlLeft", "ShiftRight", "AltLeft", "MetaLeft"]) {
      expect(recordKey(key(code))).toEqual({ kind: "wait" });
    }
  });

  it("removes the last press with Backspace, and clears them with Delete", () => {
    expect(recordKey(key("Backspace"))).toEqual({ kind: "remove_last" });
    expect(recordKey(key("Delete"))).toEqual({ kind: "clear" });
    expect(applyKeyRecording("Ctrl+2, Tab", { kind: "remove_last" })).toBe(
      "Ctrl+2",
    );
    expect(applyKeyRecording("Ctrl+2", { kind: "remove_last" })).toBe("");
    expect(applyKeyRecording("Ctrl+2, Tab", { kind: "clear" })).toBe("");
  });

  it("adds a press after the others, and none past the fifth", () => {
    expect(applyKeyRecording("", { kind: "add", press: "Ctrl+2" })).toBe(
      "Ctrl+2",
    );
    expect(applyKeyRecording("Ctrl+2", { kind: "add", press: "Tab" })).toBe(
      "Ctrl+2, Tab",
    );
    expect(
      applyKeyRecording("A, B, C, D, E", { kind: "add", press: "F" }),
    ).toBe("A, B, C, D, E");
    expect(applyKeyRecording("Ctrl+2", { kind: "browser" })).toBe("Ctrl+2");
  });
});
