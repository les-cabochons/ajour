import { describe, expect, it } from "vitest";
import type { AgentTaskStatus } from "@ajour/shared/agent-runs";
import type {
  LocalAppState,
  LocalTimesheetEntry,
  WeeklyCapacityTargets,
} from "@/domain/local-state";
import { briefWeek, type WeekBriefInput } from "./chat-suggestions";

const HOUR = 3_600_000;
const MINUTE = 60_000;

const targets: WeeklyCapacityTargets = {
  monday: 8 * HOUR,
  tuesday: 8 * HOUR,
  wednesday: 8 * HOUR,
  thursday: 8 * HOUR,
  friday: 8 * HOUR,
  saturday: 0,
  sunday: 0,
};

const projects = [
  { _id: "atlas", name: "Atlas", tasks: [{ _id: "dev", name: "Dev" }] },
  {
    _id: "internal",
    name: "Internal",
    tasks: [{ _id: "meetings", name: "Meetings" }],
  },
] as unknown as LocalAppState["projects"];

let next = 0;
function entry(
  localDate: string,
  hours: number,
  overrides: Partial<LocalTimesheetEntry> = {},
): LocalTimesheetEntry {
  next += 1;
  return {
    _id: `e${next}`,
    localDate,
    projectId: "atlas",
    taskId: "dev",
    label: "Dev",
    note: `Work ${next}`,
    durationMs: hours * HOUR,
    sourceBlockIds: [],
    committedAt: next,
    ...overrides,
  };
}

const workday: AgentTaskStatus = {
  pluginId: "workday",
  pluginName: "Workday",
  taskId: "enter",
  label: "Enter in Workday",
  placement: "submit-week",
  estimateMinutes: 4,
  settings: [],
  values: {},
  blockers: [],
};

function brief(overrides: Partial<WeekBriefInput>) {
  return briefWeek({
    weekOf: "2026-11-23",
    today: "2026-11-28",
    entries: [],
    projects,
    capacityTargets: targets,
    submitted: false,
    tasks: [],
    ...overrides,
  });
}

/** Mon to Thu full, Friday 2h short, two entries without a note. */
const week = () => [
  entry("2026-11-23", 8),
  entry("2026-11-24", 8),
  entry("2026-11-25", 8),
  entry("2026-11-26", 5),
  entry("2026-11-26", 3, { note: "" }),
  entry("2026-11-27", 4, { note: "  " }),
  entry("2026-11-27", 2),
  // Another week's entry never counts.
  entry("2026-11-16", 3),
];

describe("briefWeek", () => {
  it("leads with the week's saved total against its target", () => {
    const result = brief({ entries: week() });
    expect(result.totalMs).toBe(38 * HOUR);
    expect(result.targetMs).toBe(40 * HOUR);
  });

  it("joins only true findings: a short past day, missing notes, not submitted", () => {
    expect(brief({ entries: week() }).findings).toEqual([
      "Friday is 2h short",
      "2 entries have no note",
      "not submitted yet",
    ]);
  });

  it("counts several short days, and today never as short", () => {
    const result = brief({
      today: "2026-11-25",
      entries: [entry("2026-11-23", 6), entry("2026-11-24", 6)],
    });
    expect(result.findings).toEqual(["2 days are short"]);
  });

  it("finds nothing in a submitted week", () => {
    const result = brief({ entries: week(), submitted: true });
    expect(result.findings).toEqual([]);
    expect(result.suggestions).toEqual([]);
  });

  it("suggests the calendar, notes, the short day, then each plugin task", () => {
    const result = brief({ entries: week(), tasks: [workday] });
    expect(
      result.suggestions.map(({ title, detail }) => ({ title, detail })),
    ).toEqual([
      {
        title: "Fill the week from your calendar",
        detail: "Paste a screenshot",
      },
      {
        title: "Write notes for 2 entries",
        detail: "Thu and Fri, Atlas / Dev",
      },
      { title: "Fill Friday's 2h", detail: "6:00 of 8:00 logged" },
      {
        title: "Enter in Workday",
        detail: "Workday plugin · about 4 min",
      },
    ]);
    expect(result.suggestions[1]).toMatchObject({
      kind: "prompt",
      prompt: expect.stringContaining("the week of Nov 23"),
    });
  });

  it("suggests tidying a note spelled several ways", () => {
    const result = brief({
      today: "2026-11-24",
      entries: [
        entry("2026-11-23", 0.5, { note: "Daily standup" }),
        entry("2026-11-23", 0.5, {
          note: "daily stand-up",
          projectId: "internal",
          taskId: "meetings",
        }),
        entry("2026-11-24", 0.5, { note: "Daily standup" }),
        entry("2026-11-24", 7.5),
        entry("2026-11-23", 7),
      ],
    });
    const tidy = result.suggestions.find((row) => row.id === "tidy");
    expect(tidy).toMatchObject({
      title: "Tidy the “Daily standup” entries",
      detail: "3 named 2 ways, on 2 projects",
    });
  });

  it("disables a plugin task with its blocker or the run already going", () => {
    const blocked = brief({
      tasks: [{ ...workday, blockers: ["Fill in Workday timesheet URL"] }],
    });
    expect(
      blocked.suggestions.find((row) => row.kind === "task"),
    ).toMatchObject({
      detail: "Fill in Workday timesheet URL",
      disabledReason: "Fill in Workday timesheet URL",
    });
    const going = brief({
      tasks: [workday],
      tasksBlocked: "An agent task is already running.",
    });
    expect(going.suggestions.find((row) => row.kind === "task")).toMatchObject({
      disabledReason: "An agent task is already running.",
    });
  });

  it("says nothing of a week with no target and no entries", () => {
    const none = Object.fromEntries(
      Object.keys(targets).map((key) => [key, 0]),
    ) as unknown as WeeklyCapacityTargets;
    const result = brief({ capacityTargets: none });
    expect(result).toMatchObject({ totalMs: 0, targetMs: 0, findings: [] });
    // Only the calendar, which needs nothing from the week.
    expect(result.suggestions.map((row) => row.id)).toEqual(["calendar"]);
  });

  it("names a single missing note in the singular", () => {
    const result = brief({
      today: "2026-11-23",
      entries: [entry("2026-11-23", 30 / 60, { note: "" })],
    });
    expect(result.findings).toEqual(["1 entry has no note"]);
    expect(result.totalMs).toBe(30 * MINUTE);
  });
});
