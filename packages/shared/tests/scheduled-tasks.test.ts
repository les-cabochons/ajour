import { describe, expect, it } from "vitest";
import {
  formatScheduledKeys,
  parseScheduledKeys,
  sameScheduledCapture,
  scheduledRunClaimSchema,
  scheduledTaskCaptureSchema,
  scheduledTaskInputSchema,
} from "../scheduled-tasks.ts";

const FRIDAY_SIX = Date.parse("2026-12-04T23:00:00Z");

describe("the schemas", () => {
  const input = {
    name: "Daily commits",
    prompt: "Turn today's commits into entries.",
    time: "18:00",
    days: [5, 1, 1, 3],
    timeZone: "America/Montreal",
  };

  it("keeps a task's days once each, in order", () => {
    expect(scheduledTaskInputSchema.parse(input).days).toEqual([1, 3, 5]);
  });

  it("refuses a time, a day, a time zone or a length outside the rules", () => {
    for (const bad of [
      { time: "24:00" },
      { time: "9:00" },
      { time: "18:60" },
      { days: [] },
      { days: [7] },
      { days: [1.5] },
      { timeZone: "Mars/Olympus" },
      { name: "" },
      { name: "x".repeat(81) },
      { prompt: " " },
      { prompt: "x".repeat(8001) },
      { extra: true },
    ]) {
      expect(
        scheduledTaskInputSchema.safeParse({ ...input, ...bad }).success,
        JSON.stringify(bad),
      ).toBe(false);
    }
  });

  it("says whether a claim is for a due time or Run now", () => {
    const occurrence = new Date(FRIDAY_SIX).toISOString();
    expect(
      scheduledRunClaimSchema.safeParse({
        kind: "scheduled",
        activeFrom: 1,
        occurrence,
        outcome: "running",
      }).success,
    ).toBe(true);
    expect(
      scheduledRunClaimSchema.safeParse({ occurrence, outcome: "running" })
        .success,
    ).toBe(false);
  });

  it("claims an occurrence only as running or skipped", () => {
    const occurrence = new Date(FRIDAY_SIX).toISOString();
    expect(
      scheduledRunClaimSchema.safeParse({
        kind: "now",
        occurrence,
        outcome: "running",
      }).success,
    ).toBe(true);
    expect(
      scheduledRunClaimSchema.safeParse({
        kind: "now",
        occurrence,
        outcome: "done",
      }).success,
    ).toBe(false);
    expect(
      scheduledRunClaimSchema.safeParse({
        kind: "now",
        occurrence: "Friday",
        outcome: "skipped",
      }).success,
    ).toBe(false);
  });
});

describe("the keys a task presses first (#1046)", () => {
  it("reads each press in one form: modifiers in order, then the key", () => {
    expect(parseScheduledKeys("ctrl+2")).toEqual({ keys: ["Ctrl+2"] });
    expect(
      parseScheduledKeys(" shift + ctrl+a, Tab  esc PgDn page up "),
    ).toEqual({
      keys: ["Ctrl+Shift+A", "Tab", "Escape", "PageDown", "PageUp"],
    });
  });

  it("takes the aliases a user types, and Cmd on macOS", () => {
    expect(
      parseScheduledKeys("Control+Option+Up, alt+shift+arrowleft", {
        mac: true,
      }),
    ).toEqual({ keys: ["Ctrl+Alt+Up", "Alt+Shift+Left"] });
    expect(parseScheduledKeys("command+2", { mac: true })).toEqual({
      keys: ["Cmd+2"],
    });
    expect(parseScheduledKeys("Home End f1 9 z")).toEqual({
      keys: ["Home", "End", "F1", "9", "Z"],
    });
    expect(parseScheduledKeys("   ")).toEqual({ keys: [] });
  });

  it("refuses Enter, Delete and Backspace", () => {
    for (const text of [
      "Enter",
      "Ctrl+Enter",
      "Return",
      "Delete",
      "Shift+Del",
      "Backspace",
    ]) {
      expect(parseScheduledKeys(text), text).toEqual({
        error: "Ajour never presses Enter, Delete or Backspace.",
      });
    }
  });

  it("refuses a press it can't read, more than 5, and Cmd off macOS", () => {
    for (const text of [
      "Ctrl",
      "Ctrl+",
      "Ctrl+2+3",
      "F13",
      "Space",
      "Win+2",
      "é",
      "Ctrl+ab",
    ]) {
      const result = parseScheduledKeys(text);
      expect("error" in result && result.error, text).toMatch(
        /^Ajour can't press ".+"\. Press a letter, a digit, F1–F12, an arrow, Home, End, Page Up, Page Down, Tab or Escape, with Ctrl, Alt or Shift\.$/,
      );
    }
    expect(parseScheduledKeys("1 2 3 4 5 6")).toEqual({
      error: "At most 5 presses.",
    });
    expect(parseScheduledKeys("Cmd+2", { mac: false })).toEqual({
      error: "Cmd is a macOS key: use Ctrl.",
    });
    expect(parseScheduledKeys("Cmd+2")).toEqual({ keys: ["Cmd+2"] });
  });

  it("formats the saved presses back for the field", () => {
    expect(formatScheduledKeys(["Ctrl+2", "Tab"])).toBe("Ctrl+2, Tab");
    expect(formatScheduledKeys([])).toBe("");
  });

  it("keeps a capture's presses in their one form, and refuses others", () => {
    const capture = { window: "Calendar", app: "Outlook" };
    expect(
      scheduledTaskCaptureSchema.parse({ ...capture, keys: ["ctrl+2"] }).keys,
    ).toEqual(["Ctrl+2"]);
    // Older tasks have none, and still parse.
    expect(scheduledTaskCaptureSchema.parse(capture).keys).toBeUndefined();
    for (const keys of [
      [],
      ["Enter"],
      ["Ctrl+2", "1", "2", "3", "4", "5"],
      ["Ctrl+2, Tab"],
      "Ctrl+2",
    ]) {
      expect(
        scheduledTaskCaptureSchema.safeParse({ ...capture, keys }).success,
        JSON.stringify(keys),
      ).toBe(false);
    }
  });

  it("keeps the presses after the capture as it keeps the first ones (#1046)", () => {
    const capture = { window: "Calendar", app: "Outlook" };
    expect(
      scheduledTaskCaptureSchema.parse({
        ...capture,
        keys: ["ctrl+2"],
        keysAfter: ["ctrl + 1"],
      }),
    ).toEqual({ ...capture, keys: ["Ctrl+2"], keysAfter: ["Ctrl+1"] });
    // Only presses after, with none first.
    expect(
      scheduledTaskCaptureSchema.parse({ ...capture, keysAfter: ["Escape"] })
        .keysAfter,
    ).toEqual(["Escape"]);
    // Older tasks have none, and still parse.
    expect(scheduledTaskCaptureSchema.parse(capture).keysAfter).toBeUndefined();
    for (const keysAfter of [
      [],
      ["Enter"],
      ["Backspace"],
      ["Ctrl+1", "1", "2", "3", "4", "5"],
      "Ctrl+1",
    ]) {
      expect(
        scheduledTaskCaptureSchema.safeParse({ ...capture, keysAfter }).success,
        JSON.stringify(keysAfter),
      ).toBe(false);
    }
  });

  it("makes a run's capture stale when its presses after change", () => {
    const capture = { window: "Calendar", app: "Outlook", keys: ["Ctrl+2"] };
    expect(
      sameScheduledCapture(
        { ...capture, keysAfter: ["Ctrl+1"] },
        { ...capture, keysAfter: ["Ctrl+1"] },
      ),
    ).toBe(true);
    expect(
      sameScheduledCapture({ ...capture, keysAfter: ["Ctrl+1"] }, capture),
    ).toBe(false);
    expect(
      sameScheduledCapture(
        { ...capture, keysAfter: ["Ctrl+1"] },
        { ...capture, keysAfter: ["Ctrl+3"] },
      ),
    ).toBe(false);
    // The same presses before and after are not the same capture.
    expect(
      sameScheduledCapture(
        { window: "Calendar", keys: ["Ctrl+1"] },
        { window: "Calendar", keysAfter: ["Ctrl+1"] },
      ),
    ).toBe(false);
  });

  it("makes a run's capture stale when its presses change", () => {
    const capture = { window: "Calendar", app: "Outlook" };
    expect(
      sameScheduledCapture(
        { ...capture, keys: ["Ctrl+2"] },
        { ...capture, keys: ["Ctrl+2"] },
      ),
    ).toBe(true);
    expect(
      sameScheduledCapture({ ...capture, keys: ["Ctrl+2"] }, capture),
    ).toBe(false);
    expect(
      sameScheduledCapture(
        { ...capture, keys: ["Ctrl+2"] },
        { ...capture, keys: ["Ctrl+3"] },
      ),
    ).toBe(false);
  });
});
