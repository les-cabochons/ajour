import { describe, expect, it } from "vitest";
import {
  describeLastRun,
  describeNextRun,
  describeSchedule,
  scheduledRunEnding,
} from "./scheduled-tasks";
import type { TimesheetChat } from "./timesheet-chat";

describe("describeSchedule", () => {
  it("names the days and the time as a row says them", () => {
    expect(describeSchedule({ time: "18:00", days: [1, 2, 3, 4, 5] })).toBe(
      "Weekdays at 18:00",
    );
    expect(
      describeSchedule({ time: "09:00", days: [0, 1, 2, 3, 4, 5, 6] }),
    ).toBe("Every day at 9:00");
    expect(describeSchedule({ time: "10:30", days: [0, 6] })).toBe(
      "Weekends at 10:30",
    );
    // Monday first, Sunday last.
    expect(describeSchedule({ time: "09:00", days: [0, 3, 1] })).toBe(
      "Mon, Wed, Sun at 9:00",
    );
  });
});

describe("describeNextRun", () => {
  // Friday December 4, 2026, noon in Montreal.
  const noon = Date.parse("2026-12-04T17:00:00Z");
  const zone = "America/Montreal";

  it("says today, tomorrow or the weekday, in the task's time zone", () => {
    expect(
      describeNextRun(Date.parse("2026-12-04T23:00:00Z"), noon, zone),
    ).toBe("Today 18:00");
    expect(
      describeNextRun(Date.parse("2026-12-05T14:00:00Z"), noon, zone),
    ).toBe("Tomorrow 9:00");
    expect(
      describeNextRun(Date.parse("2026-12-07T23:00:00Z"), noon, zone),
    ).toBe("Mon 18:00");
  });
});

describe("describeLastRun", () => {
  const run = { occurrence: "2026-12-04T23:00:00.000Z", at: 0 };

  it("says how the last run went", () => {
    expect(
      describeLastRun({ ...run, outcome: "done", summary: "6 entries" }),
    ).toBe("Done · 6 entries");
    expect(describeLastRun({ ...run, outcome: "done" })).toBe("Done");
    expect(describeLastRun({ ...run, outcome: "failed", reason: "Busy" })).toBe(
      "Failed · Busy",
    );
    expect(describeLastRun({ ...run, outcome: "stopped" })).toBe("Stopped");
    expect(
      describeLastRun({
        ...run,
        outcome: "skipped",
        reason: "Ajour was closed",
      }),
    ).toBe("Skipped, Ajour was closed");
    expect(describeLastRun({ ...run, outcome: "running" })).toBe("Running…");
  });
});

describe("scheduledRunEnding", () => {
  const chat = (entries: TimesheetChat["entries"]): TimesheetChat => ({
    id: "chat-1",
    title: "Daily commits · Dec 4",
    createdAt: 0,
    updatedAt: 0,
    entries: [{ kind: "message", id: "m", at: 0, text: "Go" }, ...entries],
  });
  const write = (id: string, entryCount: number) => ({
    kind: "action" as const,
    at: 0,
    action: { id, kind: "timesheet" as const, text: "Added", entryCount },
  });

  it("waits while the reply comes", () => {
    expect(
      scheduledRunEnding(
        chat([{ kind: "reply", id: "r", at: 0, reply: { kind: "asking" } }]),
      ),
    ).toBeUndefined();
  });

  it("is done with the entries its writes changed, failed with why, or stopped", () => {
    expect(
      scheduledRunEnding(
        chat([
          write("a", 4),
          write("b", 2),
          { kind: "reply", id: "r", at: 0, reply: { kind: "done", text: "" } },
        ]),
      ),
    ).toEqual({ outcome: "done", chat: "chat-1", summary: "6 entries" });
    expect(
      scheduledRunEnding(
        chat([
          { kind: "reply", id: "r", at: 0, reply: { kind: "done", text: "" } },
        ]),
      ),
    ).toEqual({ outcome: "done", chat: "chat-1" });
    expect(
      scheduledRunEnding(
        chat([
          {
            kind: "reply",
            id: "r",
            at: 0,
            reply: {
              kind: "failed",
              text: "",
              message: "Pick an installed agent in Settings > Agents.",
            },
          },
        ]),
      ),
    ).toEqual({
      outcome: "failed",
      chat: "chat-1",
      reason: "Pick an installed agent in Settings > Agents.",
    });
    expect(
      scheduledRunEnding(
        chat([
          {
            kind: "reply",
            id: "r",
            at: 0,
            reply: { kind: "stopped", text: "" },
          },
        ]),
      ),
    ).toEqual({ outcome: "stopped", chat: "chat-1" });
  });
});
