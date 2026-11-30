import type {
  TimesheetChatEntryChange,
  TimesheetChatEntryState,
} from "@ajour/shared/agent-runs";
import {
  getLocalProjectDisplayName,
  type LocalAppState,
  type LocalTimesheetEntry,
} from "@/domain/local-state";

/*
 * A timesheet chat's receipt (the agent panel): the entries one write
 * changed, each as it was and as it is. The window builds it from the
 * store before and after the tool call it ran for the chat's turn. The
 * store keeps every untouched entry as the same object, so a write to a few
 * entries of a long timesheet compares only those.
 */

/** The most entries one receipt lists; `count` still says how many changed. */
export const RECEIPT_ENTRIES_MAX = 50;

const MINUTE = 60_000;

/** "Project / Task", or the project alone; empty when the entry has none. */
export function entryLabel(
  state: Pick<LocalAppState, "projects">,
  entry: Pick<LocalTimesheetEntry, "projectId" | "taskId">,
): string {
  const project = state.projects.find((item) => item._id === entry.projectId);
  if (!project) return "";
  const task = project.tasks.find((item) => item._id === entry.taskId);
  const name = getLocalProjectDisplayName(project);
  return task ? `${name} / ${task.name}` : name;
}

function entryState(
  state: Pick<LocalAppState, "projects">,
  entry: LocalTimesheetEntry,
): TimesheetChatEntryState {
  return {
    date: entry.localDate,
    note: entry.note ?? "",
    label: entryLabel(state, entry),
    minutes: Math.round(entry.durationMs / MINUTE),
  };
}

function sameState(
  left: TimesheetChatEntryState,
  right: TimesheetChatEntryState,
) {
  return (
    left.date === right.date &&
    left.note === right.note &&
    left.label === right.label &&
    left.minutes === right.minutes
  );
}

/**
 * The entries `after` changed from `before`, by day: at most
 * RECEIPT_ENTRIES_MAX, and how many in all.
 * An entry whose stored record changed in a way the receipt doesn't show,
 * such as its committed copy, is left out.
 */
export function diffEntriesForReceipt(
  before: Pick<LocalAppState, "projects" | "timesheetEntries">,
  after: Pick<LocalAppState, "projects" | "timesheetEntries">,
): { entries: TimesheetChatEntryChange[]; count: number } {
  if (
    before.timesheetEntries === after.timesheetEntries &&
    before.projects === after.projects
  ) {
    return { entries: [], count: 0 };
  }
  const previous = new Map(
    before.timesheetEntries.map((entry) => [entry._id, entry]),
  );
  // A renamed project changes the label of entries that are the same object.
  const labelsMoved = before.projects !== after.projects;
  const changes: TimesheetChatEntryChange[] = [];
  for (const entry of after.timesheetEntries) {
    const old = previous.get(entry._id);
    previous.delete(entry._id);
    if (old === entry && !labelsMoved) continue;
    const next = entryState(after, entry);
    if (!old) {
      changes.push({ entryId: entry._id, after: next });
      continue;
    }
    const was = entryState(before, old);
    if (!sameState(was, next)) {
      changes.push({ entryId: entry._id, before: was, after: next });
    }
  }
  for (const old of previous.values()) {
    changes.push({ entryId: old._id, before: entryState(before, old) });
  }
  // By day, as the Day view reads them; a stable sort keeps each day's order.
  const dayOf = (change: TimesheetChatEntryChange) =>
    (change.after ?? change.before)!.date;
  changes.sort((left, right) => dayOf(left).localeCompare(dayOf(right)));
  return {
    entries: changes.slice(0, RECEIPT_ENTRIES_MAX),
    count: changes.length,
  };
}

/** Which parts of an entry a change touched, for the receipt's tint. */
export interface ChangedParts {
  note: boolean;
  label: boolean;
  minutes: boolean;
  date: boolean;
}

export function changedParts(change: TimesheetChatEntryChange): ChangedParts {
  const { before, after } = change;
  // A new entry is new as a whole, and its receipt says "Added": lighting
  // every part of every row would mark nothing. A deleted one is struck
  // through instead.
  if (!before || !after) {
    return { note: false, label: false, minutes: false, date: false };
  }
  return {
    note: before.note !== after.note,
    label: before.label !== after.label,
    minutes: before.minutes !== after.minutes,
    date: before.date !== after.date,
  };
}

/** The minutes the changed entries hold now, when the receipt lists them all. */
export function receiptMinutes(
  entries: readonly TimesheetChatEntryChange[],
  count: number,
): number | undefined {
  if (entries.length < count) return undefined;
  return entries.reduce(
    (total, change) => total + (change.after?.minutes ?? 0),
    0,
  );
}
