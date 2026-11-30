import { describe, expect, it } from "vitest";
import type { LocalAppState, LocalTimesheetEntry } from "@/domain/local-state";
import {
  RECEIPT_ENTRIES_MAX,
  changedParts,
  diffEntriesForReceipt,
  entryLabel,
  receiptMinutes,
} from "./entry-receipt";

const MINUTE = 60_000;

const projects = [
  {
    _id: "atlas",
    name: "Atlas",
    tasks: [{ _id: "dev", name: "Dev" }],
  },
  {
    _id: "internal",
    name: "Internal",
    displayName: "Internal work",
    tasks: [{ _id: "meetings", name: "Meetings" }],
  },
] as unknown as LocalAppState["projects"];

function entry(
  overrides: Partial<LocalTimesheetEntry> & { _id: string },
): LocalTimesheetEntry {
  return {
    localDate: "2026-11-24",
    projectId: "atlas",
    taskId: "dev",
    label: "Dev",
    note: "standup",
    durationMs: 25 * MINUTE,
    sourceBlockIds: [],
    committedAt: 1,
    ...overrides,
  };
}

const state = (timesheetEntries: LocalTimesheetEntry[]) => ({
  projects,
  timesheetEntries,
});

describe("diffEntriesForReceipt", () => {
  it("lists only the entries a write changed, as they were and are", () => {
    const kept = entry({ _id: "kept", note: "Billing export" });
    const renamed = entry({ _id: "renamed" });
    const before = state([kept, renamed]);
    const after = state([
      kept,
      {
        ...renamed,
        note: "Daily standup",
        projectId: "internal",
        taskId: "meetings",
      },
    ]);
    expect(diffEntriesForReceipt(before, after)).toEqual({
      count: 1,
      entries: [
        {
          entryId: "renamed",
          before: {
            date: "2026-11-24",
            note: "standup",
            label: "Atlas / Dev",
            minutes: 25,
          },
          after: {
            date: "2026-11-24",
            note: "Daily standup",
            label: "Internal work / Meetings",
            minutes: 25,
          },
        },
      ],
    });
  });

  it("names new entries without before and deleted ones without after, by day", () => {
    const gone = entry({ _id: "gone", localDate: "2026-11-23" });
    const added = entry({ _id: "added", note: "" });
    const result = diffEntriesForReceipt(state([gone]), state([added]));
    expect(result.entries.map((change) => change.entryId)).toEqual([
      "gone",
      "added",
    ]);
    expect(result.entries[1]!.before).toBeUndefined();
    expect(result.entries[0]!.after).toBeUndefined();
  });

  it("leaves out a record whose shown parts didn't change", () => {
    const one = entry({ _id: "one" });
    expect(
      diffEntriesForReceipt(state([one]), state([{ ...one, committedAt: 9 }])),
    ).toEqual({ entries: [], count: 0 });
  });

  it("compares nothing when the entries and projects are the same objects", () => {
    const entries = [entry({ _id: "one" })];
    const same = state(entries);
    expect(diffEntriesForReceipt(same, { ...same })).toEqual({
      entries: [],
      count: 0,
    });
  });

  it("keeps at most RECEIPT_ENTRIES_MAX entries and counts them all", () => {
    const before = Array.from({ length: RECEIPT_ENTRIES_MAX + 5 }, (_, index) =>
      entry({ _id: `e${index}` }),
    );
    const after = before.map((item) => ({ ...item, note: "renamed" }));
    const result = diffEntriesForReceipt(state(before), state(after));
    expect(result.entries).toHaveLength(RECEIPT_ENTRIES_MAX);
    expect(result.count).toBe(RECEIPT_ENTRIES_MAX + 5);
    expect(receiptMinutes(result.entries, result.count)).toBeUndefined();
  });
});

describe("changedParts", () => {
  it("lights only what changed, all of a new entry, and nothing of a deleted one", () => {
    const was = { date: "2026-11-24", note: "a", label: "X", minutes: 10 };
    expect(
      changedParts({
        entryId: "e",
        before: was,
        after: { ...was, label: "Y", minutes: 20 },
      }),
    ).toEqual({ note: false, label: true, minutes: true, date: false });
    expect(changedParts({ entryId: "e", after: was })).toEqual({
      note: true,
      label: true,
      minutes: true,
      date: true,
    });
    expect(changedParts({ entryId: "e", before: was })).toEqual({
      note: false,
      label: false,
      minutes: false,
      date: false,
    });
  });
});

describe("entryLabel and receiptMinutes", () => {
  it("names the project alone without a task, and nothing without a project", () => {
    expect(entryLabel({ projects }, { projectId: "atlas" })).toBe("Atlas");
    expect(entryLabel({ projects }, {})).toBe("");
  });

  it("sums the changed entries' minutes as they are now", () => {
    const at = { date: "2026-11-24", note: "", label: "" };
    expect(
      receiptMinutes(
        [
          { entryId: "a", after: { ...at, minutes: 25 } },
          { entryId: "b", before: { ...at, minutes: 30 } },
          { entryId: "c", after: { ...at, minutes: 100 } },
        ],
        3,
      ),
    ).toBe(125);
  });
});
