import { describe, expect, it } from "vitest";
import {
  scheduledTaskInputSchema,
  type ScheduledTask,
} from "@ajour/shared/scheduled-tasks";
import {
  captureLabel,
  captureMatchOf,
  scheduledRunNotice,
  busyWaitOver,
  DAILY_COMMITS_STARTER,
  describeLastRun,
  describeNextRun,
  describeSchedule,
  latestOccurrence,
  leftRunExpired,
  nextOccurrence,
  note,
  parseTypedTime,
  scheduledChatTitle,
  scheduledRunEnding,
  scheduledTaskDecision,
  SCHEDULED_RUN_BUSY_MS,
  SCHEDULED_RUN_GRACE_MS,
  SCHEDULED_RUN_LEFT_LIMIT_MS,
  waitingRunVerdict,
} from "./scheduled-tasks";
import type { TimesheetChat } from "./timesheet-chat";

const WEEKDAYS = [1, 2, 3, 4, 5];
const MINUTE = 60_000;

/** A weekday task at 18:00 in Montreal, added long ago. */
function task(overrides: Partial<ScheduledTask> = {}): ScheduledTask {
  return {
    id: "task",
    name: "Daily commits",
    prompt: "Turn today's commits into entries.",
    time: "18:00",
    days: WEEKDAYS,
    timeZone: "America/Montreal",
    enabled: true,
    browser: false,
    createdBy: "settings",
    createdAt: Date.parse("2026-11-01T00:00:00Z"),
    activeFrom: Date.parse("2026-11-01T00:00:00Z"),
    ...overrides,
  };
}

// Friday December 4, 2026, 18:00 in Montreal is 23:00 UTC (EST, UTC-5).
const FRIDAY_SIX = Date.parse("2026-12-04T23:00:00Z");

describe("latestOccurrence", () => {
  it("is today's time once it passed, on one of the task's days", () => {
    expect(latestOccurrence(task(), FRIDAY_SIX + MINUTE)).toBe(FRIDAY_SIX);
    expect(latestOccurrence(task(), FRIDAY_SIX)).toBe(FRIDAY_SIX);
  });

  it("is the day before's time while today's hasn't come", () => {
    expect(latestOccurrence(task(), FRIDAY_SIX - MINUTE)).toBe(
      Date.parse("2026-12-03T23:00:00Z"),
    );
  });

  it("skips the days the task doesn't run on", () => {
    // Monday morning: the last weekday time was Friday's.
    expect(latestOccurrence(task(), Date.parse("2026-12-07T14:00:00Z"))).toBe(
      FRIDAY_SIX,
    );
    // A Saturday-only task, read on Friday evening: last Saturday's.
    expect(latestOccurrence(task({ days: [6] }), FRIDAY_SIX + MINUTE)).toBe(
      Date.parse("2026-11-28T23:00:00Z"),
    );
  });

  it("reads the time in the task's time zone, not the computer's", () => {
    // 18:00 in Paris on that Friday is 17:00 UTC.
    expect(
      latestOccurrence(
        task({ timeZone: "Europe/Paris" }),
        Date.parse("2026-12-04T17:30:00Z"),
      ),
    ).toBe(Date.parse("2026-12-04T17:00:00Z"));
  });

  it("follows the wall clock across daylight saving time", () => {
    // Montreal moves to EDT (UTC-4) on Sunday March 8, 2026.
    const daily = task({ time: "09:00", days: [0, 1, 2, 3, 4, 5, 6] });
    expect(latestOccurrence(daily, Date.parse("2026-03-07T15:00:00Z"))).toBe(
      Date.parse("2026-03-07T14:00:00Z"),
    );
    expect(latestOccurrence(daily, Date.parse("2026-03-08T15:00:00Z"))).toBe(
      Date.parse("2026-03-08T13:00:00Z"),
    );
    // And back to EST on Sunday November 1, 2026.
    expect(latestOccurrence(daily, Date.parse("2026-11-01T15:00:00Z"))).toBe(
      Date.parse("2026-11-01T14:00:00Z"),
    );
    expect(latestOccurrence(daily, Date.parse("2026-10-31T15:00:00Z"))).toBe(
      Date.parse("2026-10-31T13:00:00Z"),
    );
  });

  it("runs a time the clock skips after the gap, and a repeated one at its first", () => {
    const at = (value: string) => Date.parse(value);
    // Montreal, March 8, 2026: 02:00 jumps to 03:00, so 02:30 runs at 03:30 EDT.
    const early = task({ time: "02:30", days: [0] });
    expect(latestOccurrence(early, at("2026-03-08T12:00:00Z"))).toBe(
      at("2026-03-08T07:30:00Z"),
    );
    // November 1: 01:30 comes twice, first in EDT, then in EST.
    const repeated = task({ time: "01:30", days: [0] });
    expect(latestOccurrence(repeated, at("2026-11-01T12:00:00Z"))).toBe(
      at("2026-11-01T05:30:00Z"),
    );
    // The southern hemisphere: Sydney, October 4, 2026, 02:00 jumps to 03:00.
    const sydneyGap = task({
      time: "02:30",
      days: [0],
      timeZone: "Australia/Sydney",
    });
    expect(latestOccurrence(sydneyGap, at("2026-10-04T12:00:00Z"))).toBe(
      at("2026-10-03T16:30:00Z"),
    );
    // And April 5, 2026: 03:00 falls back to 02:00, so 02:30 comes twice.
    const sydneyOverlap = task({
      time: "02:30",
      days: [0],
      timeZone: "Australia/Sydney",
    });
    expect(latestOccurrence(sydneyOverlap, at("2026-04-05T12:00:00Z"))).toBe(
      at("2026-04-04T15:30:00Z"),
    );
    // An ordinary time next to a change is unmoved.
    const nine = task({ time: "03:30", days: [0] });
    expect(latestOccurrence(nine, at("2026-03-08T12:00:00Z"))).toBe(
      at("2026-03-08T07:30:00Z"),
    );
  });
});

describe("nextOccurrence", () => {
  it("is the first time after now on one of the task's days", () => {
    expect(nextOccurrence(task(), FRIDAY_SIX - MINUTE)).toBe(FRIDAY_SIX);
    // Friday's passed: Monday's.
    expect(nextOccurrence(task(), FRIDAY_SIX)).toBe(
      Date.parse("2026-12-07T23:00:00Z"),
    );
  });
});

describe("scheduledTaskDecision", () => {
  it("fires a time that came less than 5 minutes ago", () => {
    expect(scheduledTaskDecision(task(), FRIDAY_SIX + 2 * MINUTE)).toEqual({
      kind: "fire",
      occurrence: FRIDAY_SIX,
    });
    expect(
      scheduledTaskDecision(task(), FRIDAY_SIX + SCHEDULED_RUN_GRACE_MS),
    ).toEqual({ kind: "fire", occurrence: FRIDAY_SIX });
  });

  it("skips a time older than 5 minutes, as after a launch or a wake", () => {
    expect(scheduledTaskDecision(task(), FRIDAY_SIX + 10 * MINUTE)).toEqual({
      kind: "skip",
      occurrence: FRIDAY_SIX,
    });
  });

  it("does nothing for an off task", () => {
    expect(
      scheduledTaskDecision(task({ enabled: false }), FRIDAY_SIX + MINUTE),
    ).toEqual({ kind: "none" });
  });

  it("fires once a day: a recorded time is neither fired nor skipped again", () => {
    const ran = task({
      lastRun: {
        occurrence: new Date(FRIDAY_SIX).toISOString(),
        at: FRIDAY_SIX,
        outcome: "done",
      },
    });
    expect(scheduledTaskDecision(ran, FRIDAY_SIX + MINUTE)).toEqual({
      kind: "none",
    });
    expect(scheduledTaskDecision(ran, FRIDAY_SIX + 60 * MINUTE)).toEqual({
      kind: "none",
    });
    // Monday's time fires again.
    const monday = Date.parse("2026-12-07T23:00:00Z");
    expect(scheduledTaskDecision(ran, monday + MINUTE)).toEqual({
      kind: "fire",
      occurrence: monday,
    });
  });

  it("does nothing for a time before a Run now that already ran that day", () => {
    const ranNow = task({
      lastRun: {
        occurrence: new Date(FRIDAY_SIX + 3 * MINUTE).toISOString(),
        at: FRIDAY_SIX + 3 * MINUTE,
        outcome: "done",
      },
    });
    expect(scheduledTaskDecision(ranNow, FRIDAY_SIX + 4 * MINUTE)).toEqual({
      kind: "none",
    });
  });

  it("waits while a run of the task still goes", () => {
    const going = task({
      lastRun: {
        occurrence: new Date(FRIDAY_SIX - 60 * MINUTE).toISOString(),
        at: FRIDAY_SIX - 60 * MINUTE,
        outcome: "running",
      },
    });
    expect(scheduledTaskDecision(going, FRIDAY_SIX + MINUTE)).toEqual({
      kind: "none",
    });
  });

  it("neither fires nor skips today's time when the task was added after it", () => {
    const added = FRIDAY_SIX + 3 * MINUTE;
    const late = task({ createdAt: added, activeFrom: added });
    expect(scheduledTaskDecision(late, FRIDAY_SIX + 4 * MINUTE)).toEqual({
      kind: "none",
    });
    expect(scheduledTaskDecision(late, FRIDAY_SIX + 60 * MINUTE)).toEqual({
      kind: "none",
    });
  });
});

describe("scheduledTaskDecision with Run missed times (#1158)", () => {
  const DAY = 24 * 60 * MINUTE;
  // Saturday December 5, 10:00 in Montreal.
  const SATURDAY_TEN = FRIDAY_SIX + 16 * 60 * MINUTE;
  /** Last ran on Friday November 27 at 18:00: Monday to Friday went by. */
  const lastRun = {
    occurrence: new Date(FRIDAY_SIX - 7 * DAY).toISOString(),
    at: FRIDAY_SIX - 7 * DAY + 5 * MINUTE,
    outcome: "done" as const,
  };

  it("fires the oldest missed time of its days back, and leaves the older ones", () => {
    const threeDays = task({ lastRun, catchUp: { runs: 5, days: 3 } });
    // Wednesday 10:00 is 3 days back: Wednesday 18:00 is the oldest it runs.
    expect(scheduledTaskDecision(threeDays, SATURDAY_TEN)).toEqual({
      kind: "fire",
      occurrence: FRIDAY_SIX - 2 * DAY,
    });
  });

  it("skips the latest missed time, as without it, when every one is older than its days back", () => {
    const mondays = task({ days: [1], catchUp: { runs: 1, days: 3 } });
    // Monday November 30 at 18:00 is 4 days before Friday.
    expect(scheduledTaskDecision(mondays, FRIDAY_SIX)).toEqual({
      kind: "skip",
      occurrence: FRIDAY_SIX - 4 * DAY,
    });
  });

  it("runs the missed times before a time that came on time, when it runs more than one", () => {
    const twoRuns = task({ lastRun, catchUp: { runs: 2, days: 7 } });
    expect(scheduledTaskDecision(twoRuns, FRIDAY_SIX + MINUTE)).toEqual({
      kind: "fire",
      occurrence: FRIDAY_SIX - DAY,
    });
    const oneRun = task({ lastRun, catchUp: { runs: 1, days: 7 } });
    expect(scheduledTaskDecision(oneRun, FRIDAY_SIX + MINUTE)).toEqual({
      kind: "fire",
      occurrence: FRIDAY_SIX,
    });
  });

  it("still runs a day's time that came while a late run of another day went", () => {
    // Monday December 7, 18:00. Friday's late run went 17:59 to 18:01.
    const monday = FRIDAY_SIX + 3 * DAY;
    const fridayRan = task({
      catchUp: { runs: 1, days: 7 },
      lastRun: {
        occurrence: new Date(FRIDAY_SIX).toISOString(),
        claimedAt: monday - MINUTE,
        at: monday + MINUTE,
        outcome: "done",
      },
    });
    expect(scheduledTaskDecision(fridayRan, monday + 2 * MINUTE)).toEqual({
      kind: "fire",
      occurrence: monday,
    });
  });

  it("runs nothing a Run now stands for: every time before it", () => {
    const ranNow = task({
      catchUp: { runs: 5, days: 7 },
      lastRun: {
        occurrence: new Date(SATURDAY_TEN - 30 * MINUTE).toISOString(),
        at: SATURDAY_TEN - 25 * MINUTE,
        claimedAt: SATURDAY_TEN - 30 * MINUTE,
        outcome: "done",
      },
    });
    expect(scheduledTaskDecision(ranNow, SATURDAY_TEN)).toEqual({
      kind: "none",
    });
  });
});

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

  it("says tomorrow by calendar day when the clock changes overnight", () => {
    // Saturday March 7, 2026, 23:30 in Montreal: spring forward at 02:00,
    // so 24 hours on is already Monday.
    const saturdayNight = Date.parse("2026-03-08T04:30:00Z");
    expect(
      describeNextRun(Date.parse("2026-03-08T13:00:00Z"), saturdayNight, zone),
    ).toBe("Tomorrow 9:00");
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
              message: "Pick an installed agent in Settings › Agents.",
            },
          },
        ]),
      ),
    ).toEqual({
      outcome: "failed",
      chat: "chat-1",
      reason: "Pick an installed agent in Settings › Agents.",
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

describe("the decision's covered times", () => {
  it("counts a time as covered when a Run now that began before it was still going", () => {
    // Run now at 17:58 for an 18:00 task, going until 18:07.
    const ranNow = task({
      lastRun: {
        occurrence: new Date(FRIDAY_SIX - 2 * MINUTE).toISOString(),
        at: FRIDAY_SIX + 7 * MINUTE,
        outcome: "done",
      },
    });
    expect(scheduledTaskDecision(ranNow, FRIDAY_SIX + 8 * MINUTE)).toEqual({
      kind: "none",
    });
    expect(scheduledTaskDecision(ranNow, FRIDAY_SIX + 60 * MINUTE)).toEqual({
      kind: "none",
    });
  });

  it("still fires a time after a Run now that ended before it", () => {
    const early = task({
      lastRun: {
        occurrence: new Date(FRIDAY_SIX - 10 * MINUTE).toISOString(),
        at: FRIDAY_SIX - 9 * MINUTE,
        outcome: "done",
      },
    });
    expect(scheduledTaskDecision(early, FRIDAY_SIX + MINUTE)).toEqual({
      kind: "fire",
      occurrence: FRIDAY_SIX,
    });
  });
});

describe("waitingRunVerdict", () => {
  const run = { occurrence: new Date(FRIDAY_SIX).toISOString() };
  const going = (enabled: boolean) => ({
    enabled,
    lastRun: { ...run, at: 0, outcome: "running" as const },
  });

  it("starts the run of a task that is on and still has it going", () => {
    expect(waitingRunVerdict(run, going(true))).toBe("start");
  });

  it("stops the run of a task turned off, and drops one that is gone or ended", () => {
    expect(waitingRunVerdict(run, going(false))).toBe("stop");
    expect(waitingRunVerdict(run, undefined)).toBe("drop");
    expect(
      waitingRunVerdict(run, {
        enabled: true,
        lastRun: { ...run, at: 0, outcome: "done" },
      }),
    ).toBe("drop");
  });

  it("says a run whose desktop app changed since its claim changed (#1025)", () => {
    const outlook = { window: "Calendar", app: "Outlook" };
    const reads = { ...run, capture: outlook };
    expect(waitingRunVerdict(reads, { ...going(true), capture: outlook })).toBe(
      "start",
    );
    expect(
      waitingRunVerdict(reads, {
        ...going(true),
        capture: { ...outlook, window: "Inbox" },
      }),
    ).toBe("changed");
    expect(waitingRunVerdict(reads, going(true))).toBe("changed");
    expect(waitingRunVerdict(run, { ...going(true), capture: outlook })).toBe(
      "changed",
    );
  });
});

describe("the run limits", () => {
  it("fails a run as Busy after 30 minutes of waiting", () => {
    expect(busyWaitOver(0, SCHEDULED_RUN_BUSY_MS - 1)).toBe(false);
    expect(busyWaitOver(0, SCHEDULED_RUN_BUSY_MS)).toBe(true);
  });

  it("counts a left run as stopped once the longest wait and a margin passed", () => {
    expect(leftRunExpired(0, SCHEDULED_RUN_LEFT_LIMIT_MS)).toBe(false);
    expect(leftRunExpired(0, SCHEDULED_RUN_LEFT_LIMIT_MS + 1)).toBe(true);
  });

  it("cuts a note to its limit", () => {
    expect(note("short")).toBe("short");
    expect(note("x".repeat(500))).toHaveLength(200);
  });
});

describe("parseTypedTime", () => {
  it("takes 9:00 and 09:00 as 09:00, and nothing else", () => {
    expect(parseTypedTime("9:00")).toBe("09:00");
    expect(parseTypedTime(" 18:30 ")).toBe("18:30");
    for (const bad of ["", "24:00", "9", "18:60", "9:0", "ab:cd"]) {
      expect(parseTypedTime(bad), bad).toBeUndefined();
    }
  });
});

describe("scheduledChatTitle", () => {
  it("names the day in the task's time zone", () => {
    // 23:00 UTC on Dec 4 is already Dec 5 in Paris.
    const at = Date.parse("2026-12-04T23:00:00Z");
    expect(scheduledChatTitle("Daily commits", at, "America/Montreal")).toBe(
      "Daily commits · Dec 4",
    );
    expect(scheduledChatTitle("Daily commits", at, "Europe/Paris")).toBe(
      "Daily commits · Dec 5",
    );
  });
});

describe("DAILY_COMMITS_STARTER (#1024)", () => {
  it("is a task the local API takes: Daily commits, weekdays at 18:00", () => {
    const parsed = scheduledTaskInputSchema.safeParse({
      ...DAILY_COMMITS_STARTER,
      days: [...DAILY_COMMITS_STARTER.days],
      timeZone: "America/Montreal",
    });
    expect(parsed.success).toBe(true);
    expect(DAILY_COMMITS_STARTER.name).toBe("Daily commits");
    expect(describeSchedule(DAILY_COMMITS_STARTER)).toBe("Weekdays at 18:00");
  });

  it("reads today's commits, leaves out time already entered, and adds by project in one call", () => {
    const { prompt } = DAILY_COMMITS_STARTER;
    for (const tool of [
      "list_commits",
      "list_time_entries",
      "create_entries",
    ]) {
      expect(prompt).toContain(tool);
    }
    expect(prompt).toContain("Group the commits by project");
    expect(prompt).toContain("never add time that is already entered");
    expect(prompt).toContain("summary");
  });
});

describe("the notice of how a run ended (#1026)", () => {
  it("says what a run added, why it failed, or that it stopped", () => {
    expect(
      scheduledRunNotice("Daily commits", {
        outcome: "done",
        chat: "chat-1",
        summary: "6 entries",
      }),
    ).toEqual({
      title: "Daily commits added 6 entries",
      chatId: "chat-1",
      outcome: "done",
    });
    expect(scheduledRunNotice("Daily commits", { outcome: "done" })).toEqual({
      title: "Daily commits is done",
      outcome: "done",
    });
    expect(
      scheduledRunNotice("Meetings", {
        outcome: "failed",
        reason: "Your screen was locked",
      }),
    ).toEqual({
      title: "Meetings failed",
      body: "Your screen was locked",
      outcome: "failed",
    });
    expect(scheduledRunNotice("Meetings", { outcome: "failed" })).toEqual({
      title: "Meetings failed",
      outcome: "failed",
    });
    expect(scheduledRunNotice("Meetings", { outcome: "stopped" })).toEqual({
      title: "Meetings stopped",
      outcome: "stopped",
    });
  });
});

describe("the notice's warning of keys after a capture (#1046)", () => {
  const warning =
    "Ajour needs Accessibility access to press keys in Outlook. Turn on Ajour in System Settings › Privacy & Security › Accessibility";

  it("says it under a done or stopped run, and after a failure's reason", () => {
    expect(
      scheduledRunNotice(
        "Meetings",
        { outcome: "done", chat: "chat-1", summary: "2 entries" },
        warning,
      ),
    ).toEqual({
      title: "Meetings added 2 entries",
      body: warning,
      chatId: "chat-1",
      outcome: "done",
    });
    expect(
      scheduledRunNotice("Meetings", { outcome: "stopped" }, warning).body,
    ).toBe(warning);
    expect(
      scheduledRunNotice(
        "Meetings",
        { outcome: "failed", reason: "Couldn't find Outlook's window" },
        warning,
      ).body,
    ).toBe(`Couldn't find Outlook's window. ${warning}`);
  });

  it("keeps the body short enough for a system notification", () => {
    const body = scheduledRunNotice(
      "Meetings",
      { outcome: "failed", reason: "x".repeat(200) },
      warning,
    ).body!;
    expect(body.length).toBeLessThanOrEqual(300);
    expect(body.endsWith("…")).toBe(true);
  });
});

describe("the desktop app a task reads (#1025)", () => {
  it("suggests the title's first part and its app from a picked window", () => {
    expect(captureMatchOf("Calendar - alex@acme.com - Outlook")).toEqual({
      window: "Calendar",
      app: "Outlook",
    });
    expect(captureMatchOf("Calendar — Thunderbird")).toEqual({
      window: "Calendar",
      app: "Thunderbird",
    });
    expect(captureMatchOf("Notepad")).toEqual({ window: "Notepad" });
    expect(captureMatchOf("x".repeat(200)).window).toHaveLength(120);
  });

  it("names a capture by its app, else by its window", () => {
    expect(captureLabel({ window: "Calendar", app: "Outlook" })).toBe(
      "Outlook",
    );
    expect(captureLabel({ window: "Calendar" })).toBe("Calendar");
  });
});
