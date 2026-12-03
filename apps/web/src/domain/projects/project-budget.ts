import {
  projectBudgetFormatSchema,
  type ProjectBudgetFormat,
  type ProjectSourceMe,
} from "@ajour/shared";
import type {
  LocalProject,
  LocalProjectSourceBudget,
  LocalTimesheetEntry,
  LocalTimesheetEntryCommit,
  LocalTimesheetTombstone,
} from "@/domain/local-state";
import {
  normalizeProjectTaskAdjustmentMs,
  normalizeProjectTaskBudgetMs,
  sameBudgetMs,
} from "@/domain/projects/task-budget";
import { formatLocalDateFromTimestamp } from "@/domain/time/duration";

export const HOUR_MS = 3_600_000;

/*
 * A project's budget figures (#509, #1007, ADR 0016). The source writes the
 * budget and the consumed hours as of a time it gives; Ajour computes what
 * the source can't have yet from the entries and their committed copies.
 * Every function is pure and nothing it returns is stored.
 */

/**
 * The entries a managed project's figures read: those on the project, those
 * whose committed copy is on it (so one moved off it counts), and the deleted
 * ones whose committed copy was on it. A deleted entry has no time on any
 * project now, so it stands as an entry of no project and no time, holding
 * its committed copy: it subtracts that copy from Not counted yet and counts
 * on the reconciliation's committed side.
 */
export function budgetEntries(
  projectId: string,
  entries: readonly LocalTimesheetEntry[],
  tombstones: readonly LocalTimesheetTombstone[],
): LocalTimesheetEntry[] {
  const deleted: LocalTimesheetEntry[] = [];
  for (const { entryId, commit } of tombstones) {
    if (commit.projectId !== projectId) continue;
    deleted.push({
      _id: entryId,
      localDate: commit.localDate,
      label: "",
      durationMs: 0,
      sourceBlockIds: [],
      committedAt: commit.at,
      commit,
    });
  }
  return [
    ...entries.filter(
      (entry) =>
        entry.projectId === projectId || entry.commit?.projectId === projectId,
    ),
    ...deleted,
  ];
}

/** Whether the timesheet tool had this committed copy by `asOfMs`. */
function reachedSource(
  commit: LocalTimesheetEntryCommit | undefined,
  asOfMs: number,
): commit is LocalTimesheetEntryCommit {
  // Local time never reaches the timesheet tool.
  return Boolean(commit && !commit.local && commit.at <= asOfMs);
}

/** Whether a day is in the period that starts on `since`. Without one, all are. */
function inPeriod(localDate: string, since: string | undefined) {
  return !since || localDate >= since;
}

/** Where a time sits: an entry now, or its committed copy. */
type TimePlace = Pick<
  LocalTimesheetEntry,
  "projectId" | "taskId" | "localDate"
>;

/**
 * Not counted yet, summed by place: each entry adds its time where it is now,
 * and subtracts its committed copy where the source could have it by
 * `asOfMs`. `placeOf` names the sum a time belongs to, or undefined to leave
 * it out. The project's figure and each task's use this one rule.
 */
function notCountedByPlace(
  entries: readonly LocalTimesheetEntry[],
  asOfMs: number,
  placeOf: (time: TimePlace) => string | undefined,
): Map<string, number> {
  const totals = new Map<string, number>();
  const add = (place: string | undefined, durationMs: number) => {
    if (place !== undefined) {
      totals.set(place, (totals.get(place) ?? 0) + durationMs);
    }
  };
  for (const entry of entries) {
    add(placeOf(entry), entry.durationMs);
    const { commit } = entry;
    if (reachedSource(commit, asOfMs)) add(placeOf(commit), -commit.durationMs);
  }
  return totals;
}

/**
 * Not counted yet: the user's time on the project the source can't have by
 * `asOf`. An entry counts what it holds on the project now, less what its
 * committed copy held there when the source could have it. So an entry never
 * committed, committed after `asOf` or committed as local time counts in
 * full, a stale entry counts its difference from the copy, and an entry moved
 * off the project subtracts its committed hours. With `since`, the budget's
 * first day, only time dated from that day counts.
 *
 * Known limitation: `commit` keeps only an entry's latest copy. An entry
 * committed before `asOf`, then edited and committed again after it, shows
 * the later copy, which the source can't have, so the whole entry counts here
 * until the next snapshot passes the re-commit.
 */
export function notCountedMs(
  project: Pick<LocalProject, "_id">,
  entries: readonly LocalTimesheetEntry[],
  asOf: string,
  since?: string,
): number {
  return (
    notCountedByPlace(entries, Date.parse(asOf), (time) =>
      time.projectId === project._id && inPeriod(time.localDate, since)
        ? project._id
        : undefined,
    ).get(project._id) ?? 0
  );
}

/** How a source task's used hours add up. */
export interface SourceTaskUsage {
  /** The hours everyone used on the task as the source counts them, as of `asOf`. */
  sourceMs: number;
  /** The user's time on the task the source can't have yet, as `notCountedMs` counts it. */
  notCountedMs: number;
}

/**
 * The hours used on each task of a managed project that the source gives
 * worked hours for, by task ID: the source's figure for everyone, plus the
 * user's time on the task it can't have by `asOf`. The task budget covers the
 * task's whole life, so all of it counts, with no first day. The user's
 * adjustment comes on top, as on any task. A task that left the source keeps
 * the hours of the report before, so it is left out, like a task the source
 * gives none for: those read the time logged in Ajour.
 *
 * `entries` are the project's `budgetEntries`, so an entry moved to another
 * task subtracts its committed hours from the task it left.
 */
export function sourceTaskUsage(
  project: Pick<LocalProject, "_id" | "tasks">,
  entries: readonly LocalTimesheetEntry[],
  asOf: string,
): Map<string, SourceTaskUsage> {
  const notCounted = notCountedByPlace(entries, Date.parse(asOf), (time) =>
    time.projectId === project._id ? time.taskId : undefined,
  );
  const usage = new Map<string, SourceTaskUsage>();
  for (const task of project.tasks) {
    const workedHours = task.archivedByMissingSync
      ? undefined
      : task.source?.workedHours;
    if (workedHours === undefined) continue;
    usage.set(task._id, {
      sourceMs: Math.round(workedHours * HOUR_MS),
      notCountedMs: notCounted.get(task._id) ?? 0,
    });
  }
  return usage;
}

/**
 * The estimated Remaining: the source's remaining hours, or its total less
 * its consumed hours, less Not counted yet. Undefined for a money budget,
 * which Ajour can't subtract hours from, and for one with nothing left to
 * read.
 */
export function remainingEstimate(
  budget: LocalProjectSourceBudget,
  notCounted: number,
): number | undefined {
  const sourceRemaining = sourceRemainingMs(budget);
  return sourceRemaining === undefined
    ? undefined
    : sourceRemaining - notCounted;
}

/** The source's own remaining hours in ms, before Not counted yet. */
export function sourceRemainingMs(
  budget: LocalProjectSourceBudget,
): number | undefined {
  if (budget.unit !== "hours") return undefined;
  const remainingHours =
    budget.remaining ??
    (budget.total === undefined ? undefined : budget.total - budget.consumed);
  return remainingHours === undefined
    ? undefined
    : Math.round(remainingHours * HOUR_MS);
}

/** An hours budget's total and consumed hours, in ms. */
export function budgetHoursMs(budget: LocalProjectSourceBudget): {
  totalMs?: number;
  consumedMs: number;
} {
  return {
    ...(budget.total === undefined
      ? {}
      : { totalMs: Math.round(budget.total * HOUR_MS) }),
    consumedMs: Math.round(budget.consumed * HOUR_MS),
  };
}

/** A task whose committed hours differ from the source's hours for the user. */
export interface ReconciledTask {
  /** Undefined for time committed on the project without a task. */
  taskId?: string;
  name: string;
  /** The source's hours for the user on the task (`myHours`). */
  sourceMs: number;
  /** What the user committed on it that the source could have by `asOf`. */
  committedMs: number;
  /** The entries behind `committedMs`, as the timesheet tool got them. */
  entries: LocalTimesheetEntry[];
}

export interface Reconciliation {
  /** The source's hours for the user across the tasks it gives them for. */
  sourceMs: number;
  /** What the user committed on those tasks, and on none, that the source could have. */
  committedMs: number;
  /** |sourceMs - committedMs|: what "See the Z" is. */
  differenceMs: number;
  /** The tasks that differ, in the project's order. Empty when all match. */
  tasks: ReconciledTask[];
}

/** A difference under a minute is the source rounding its hours. */
export const RECONCILIATION_TOLERANCE_MS = 60_000;

/**
 * Whether what the user committed on the project matches what the source
 * has for them, task by task. It compares the committed copies the source
 * could have, sent before `asOf` and not as local time, with each task's
 * `myHours`. A task without `myHours`, or one that left the source, is
 * unknown, not zero: it is left out of the comparison and of both totals.
 * With `me.hoursSince`, only copies dated from that day count. Null when the source can't give the user's hours.
 */
export function reconciliation(
  project: Pick<LocalProject, "_id" | "tasks">,
  entries: readonly LocalTimesheetEntry[],
  me: ProjectSourceMe | undefined,
  asOf: string,
): Reconciliation | null {
  if (!me?.hoursAvailable) return null;
  const asOfMs = Date.parse(asOf);
  const committedByTask = new Map<
    string | undefined,
    { committedMs: number; entries: LocalTimesheetEntry[] }
  >();
  for (const entry of entries) {
    const { commit } = entry;
    if (
      !reachedSource(commit, asOfMs) ||
      commit.projectId !== project._id ||
      !inPeriod(commit.localDate, me.hoursSince)
    ) {
      continue;
    }
    const task = committedByTask.get(commit.taskId) ?? {
      committedMs: 0,
      entries: [],
    };
    task.committedMs += commit.durationMs;
    task.entries.push(entry);
    committedByTask.set(commit.taskId, task);
  }

  let sourceMs = 0;
  let committedMs = 0;
  const compared: ReconciledTask[] = [];
  for (const task of project.tasks) {
    const committed = committedByTask.get(task._id);
    committedByTask.delete(task._id);
    // A task that left the source keeps the hours of the report before, so
    // its hours are unknown now, like a task the source gives none for.
    const myHours = task.archivedByMissingSync
      ? undefined
      : task.source?.myHours;
    if (myHours === undefined) continue;
    const taskSourceMs = Math.round(myHours * HOUR_MS);
    sourceMs += taskSourceMs;
    committedMs += committed?.committedMs ?? 0;
    compared.push({
      taskId: task._id,
      name: task.name,
      sourceMs: taskSourceMs,
      committedMs: committed?.committedMs ?? 0,
      entries: committed?.entries ?? [],
    });
  }
  // Time committed on no task, and on tasks the project no longer has, which
  // are one row.
  const removed: ReconciledTask = {
    name: "A removed task",
    sourceMs: 0,
    committedMs: 0,
    entries: [],
  };
  for (const [taskId, committed] of committedByTask) {
    committedMs += committed.committedMs;
    if (taskId === undefined) {
      compared.push({ name: "No task", sourceMs: 0, ...committed });
    } else {
      removed.committedMs += committed.committedMs;
      removed.entries.push(...committed.entries);
    }
  }
  if (removed.entries.length > 0) compared.push(removed);

  return {
    sourceMs,
    committedMs,
    differenceMs: Math.abs(sourceMs - committedMs),
    tasks: compared.filter(
      (task) =>
        Math.abs(task.committedMs - task.sourceMs) >=
        RECONCILIATION_TOLERANCE_MS,
    ),
  };
}

/*
 * A project's own budget, in one of three formats: per task, monthly or
 * fixed. The source writes a managed project's, and the user may type their
 * own over it, as on a task (#816). The user's adjustment adds to the used
 * hours, as a task's does, and a monthly or per task budget counts it in its
 * month only. Shared projects keep all of it personal.
 */

/** The fields a project's budget reads. */
export type ProjectBudgetFields = Pick<
  LocalProject,
  | "_id"
  | "source"
  | "budget"
  | "budgetFormat"
  | "budgetMs"
  | "budgetAdjustment"
  | "startsOn"
>;

/** What the user reads for each format. */
export const PROJECT_BUDGET_FORMAT_LABELS: Record<ProjectBudgetFormat, string> =
  {
    perTask: "Per task",
    monthly: "Monthly",
    fixed: "Fixed cost",
  };

/** What a format's budget is called: the month's retainer or forecast, or the total. */
export const PROJECT_BUDGET_AMOUNT_LABELS: Record<ProjectBudgetFormat, string> =
  {
    perTask: "Forecast",
    monthly: "Retainer",
    fixed: "Total",
  };

/** Whether a budget of this format covers a month. */
export function isMonthlyFormat(format: ProjectBudgetFormat) {
  return format !== "fixed";
}

/**
 * How the project's budget counts: the source's format on a managed
 * project, else the user's. A source budget from before formats reads as
 * fixed, so an adjustment never drops out of it at a month's end.
 */
export function projectBudgetFormat(
  project: Pick<ProjectBudgetFields, "source" | "budget" | "budgetFormat">,
): ProjectBudgetFormat | undefined {
  const sourceBudget = project.source ? project.budget : undefined;
  if (sourceBudget?.format) return sourceBudget.format;
  if (project.budgetFormat) return project.budgetFormat;
  return sourceBudget ? "fixed" : undefined;
}

/** The source's hours budget on a managed project, if it gives one. */
function sourceHoursBudget(project: ProjectBudgetFields) {
  return project.source && project.budget?.unit === "hours"
    ? project.budget
    : undefined;
}

/**
 * The month a monthly or per task budget covers, `YYYY-MM`: the source's
 * period on a managed project, which ends when its figures do, else today's.
 */
export function projectBudgetMonth(
  project: ProjectBudgetFields,
  today: string,
): string {
  const sourceBudget = sourceHoursBudget(project);
  if (!sourceBudget) return today.slice(0, 7);
  return (
    sourceBudget.since ??
    formatLocalDateFromTimestamp(Date.parse(sourceBudget.asOf))
  ).slice(0, 7);
}

/** A project's budget figures, as the page reads them. Nothing here is stored. */
export interface ProjectBudgetFigures {
  format: ProjectBudgetFormat;
  /** The month a monthly or per task budget covers, `YYYY-MM`. */
  month?: string;
  /** The budget the figures read against: the user's own, else the source's. */
  budgetMs?: number;
  /** Whether the user typed their own budget over the source's. */
  overridden: boolean;
  /** The source's budget, on a managed project that gives one. */
  sourceBudgetMs?: number;
  /**
   * The time counted before what Ajour adds: the source's, as of `asOf`, on
   * a managed project, else the time logged in Ajour in the budget's period.
   */
  consumedMs: number;
  /** When the source's figures are from. Absent when Ajour counts the time. */
  asOf?: string;
  /** The user's time the source can't have yet. Absent when Ajour counts the time. */
  notCountedMs?: number;
  /** The user's adjustment that counts in this period, 0 without one. */
  adjustmentMs: number;
  /** Consumed, plus Not counted yet, plus the adjustment. */
  usedMs: number;
  /**
   * What Remaining starts from: the source's remaining, or the budget less
   * consumed when the user typed their own or Ajour counts the time.
   */
  baseRemainingMs?: number;
  /** The base less Not counted yet and the adjustment. */
  remainingMs?: number;
}

/** Whether a day falls in the budget's period. */
function inBudgetPeriod(
  localDate: string,
  month: string | undefined,
  startsOn: string | undefined,
) {
  if (month) return localDate.startsWith(`${month}-`);
  return !startsOn || localDate >= startsOn;
}

/**
 * A project's budget figures, or undefined without a format. On a managed
 * project with the source's hours budget, the source's consumed hours as of
 * its time plus Not counted yet; on any other, the time logged in Ajour in
 * the budget's period: the month for a monthly or per task budget, from the
 * project's first day for a fixed one. A managed project whose source gives
 * only a money budget, and no budget of the user's, has no figures here: the
 * page shows only the source's status.
 *
 * `entries` are the project's: a managed project's `budgetEntries`, so an
 * entry moved off it counts. `today` is the local date.
 */
export function projectBudgetFigures(
  project: ProjectBudgetFields,
  entries: readonly LocalTimesheetEntry[],
  today: string,
): ProjectBudgetFigures | undefined {
  const format = projectBudgetFormat(project);
  if (!format) return undefined;
  const sourceBudget = sourceHoursBudget(project);
  const overridden = Boolean(sourceBudget) && project.budgetMs !== undefined;
  const sourceBudgetMs = sourceBudget
    ? budgetHoursMs(sourceBudget).totalMs
    : undefined;
  const budgetMs =
    sourceBudget && !overridden
      ? sourceBudgetMs
      : normalizeProjectTaskBudgetMs(project.budgetMs);
  if (
    project.source &&
    project.budget &&
    !sourceBudget &&
    budgetMs === undefined
  ) {
    return undefined;
  }
  const month = isMonthlyFormat(format)
    ? projectBudgetMonth(project, today)
    : undefined;
  const adjustment = project.budgetAdjustment;
  const adjustmentMs =
    adjustment && (!month || adjustment.month === month)
      ? (normalizeProjectTaskAdjustmentMs(adjustment.ms) ?? 0)
      : 0;

  if (sourceBudget) {
    const { consumedMs } = budgetHoursMs(sourceBudget);
    const notCounted = notCountedMs(
      project,
      entries,
      sourceBudget.asOf,
      sourceBudget.since,
    );
    const baseRemainingMs = overridden
      ? budgetMs === undefined
        ? undefined
        : budgetMs - consumedMs
      : sourceRemainingMs(sourceBudget);
    return {
      format,
      ...(month ? { month } : {}),
      ...(budgetMs === undefined ? {} : { budgetMs }),
      overridden,
      ...(sourceBudgetMs === undefined ? {} : { sourceBudgetMs }),
      consumedMs,
      asOf: sourceBudget.asOf,
      notCountedMs: notCounted,
      adjustmentMs,
      usedMs: consumedMs + notCounted + adjustmentMs,
      ...(baseRemainingMs === undefined
        ? {}
        : {
            baseRemainingMs,
            remainingMs: baseRemainingMs - notCounted - adjustmentMs,
          }),
    };
  }

  let consumedMs = 0;
  for (const entry of entries) {
    if (
      entry.projectId === project._id &&
      inBudgetPeriod(entry.localDate, month, project.startsOn)
    ) {
      consumedMs += entry.durationMs;
    }
  }
  const baseRemainingMs =
    budgetMs === undefined ? undefined : budgetMs - consumedMs;
  return {
    format,
    ...(month ? { month } : {}),
    ...(budgetMs === undefined ? {} : { budgetMs }),
    overridden: false,
    consumedMs,
    adjustmentMs,
    usedMs: consumedMs + adjustmentMs,
    ...(baseRemainingMs === undefined
      ? {}
      : { baseRemainingMs, remainingMs: baseRemainingMs - adjustmentMs }),
  };
}

/** What the user changes about a project's budget. Undefined leaves a field as it is. */
export interface ProjectBudgetChange {
  /** Null takes the budget off a project of the user's own. */
  format?: ProjectBudgetFormat | null;
  /** The typed budget. Undefined in `budgetMs` clears it. */
  budget?: { budgetMs: number | undefined };
  /** The typed adjustment, for the budget's period. Undefined clears it. */
  adjustment?: { adjustmentMs: number | undefined };
}

/**
 * The patch a budget change makes. On a managed project whose source gives
 * an hours budget, a typed budget that reads as the source's, to the minute,
 * saves none, and a cleared one saves 0, no budget, as on a task (#816).
 * An adjustment is stored with the month it is for. Taking the format off
 * clears the budget and the adjustment too.
 */
export function projectBudgetPatch(
  project: ProjectBudgetFields,
  change: ProjectBudgetChange,
  today: string,
): Partial<
  Pick<LocalProject, "budgetFormat" | "budgetMs" | "budgetAdjustment">
> {
  const patch: Partial<
    Pick<LocalProject, "budgetFormat" | "budgetMs" | "budgetAdjustment">
  > = {};
  if (change.format === null) {
    return {
      budgetFormat: undefined,
      budgetMs: undefined,
      budgetAdjustment: undefined,
    };
  }
  if (change.format) patch.budgetFormat = change.format;
  if (change.budget) {
    const typedMs = normalizeProjectTaskBudgetMs(change.budget.budgetMs);
    const sourceBudget = sourceHoursBudget(project);
    if (sourceBudget) {
      const sourceMs = budgetHoursMs(sourceBudget).totalMs;
      patch.budgetMs = sameBudgetMs(typedMs, sourceMs)
        ? undefined
        : (typedMs ?? 0);
    } else {
      patch.budgetMs = typedMs;
    }
  }
  if (change.adjustment) {
    const adjustmentMs = normalizeProjectTaskAdjustmentMs(
      change.adjustment.adjustmentMs,
    );
    const format = change.format ?? projectBudgetFormat(project) ?? "fixed";
    patch.budgetAdjustment =
      adjustmentMs === undefined
        ? undefined
        : {
            ms: adjustmentMs,
            month: isMonthlyFormat(format)
              ? projectBudgetMonth(project, today)
              : today.slice(0, 7),
          };
  }
  return patch;
}

/**
 * The project without the source's budget, which becomes its own: for a
 * project whose connection is removed. The user's budget wins over the
 * source's, and a cleared one leaves none.
 */
export function withProjectBudgetFolded<T extends ProjectBudgetFields>(
  project: T,
): T {
  if (!project.source || !project.budget) return project;
  const sourceBudget = sourceHoursBudget(project);
  const format = projectBudgetFormat(project);
  const budgetMs =
    project.budgetMs !== undefined
      ? normalizeProjectTaskBudgetMs(project.budgetMs)
      : sourceBudget
        ? budgetHoursMs(sourceBudget).totalMs
        : undefined;
  return {
    ...project,
    budgetFormat: format,
    budgetMs,
  };
}

/**
 * A project's stored budget fields, cleaned. An unknown format goes, and so
 * do an adjustment of 0 and one without a month. A budget of 0 stays on a
 * managed project only, where it clears the source's; elsewhere it is none.
 */
export function normalizeProjectBudgetFields(
  project: Pick<LocalProject, "budgetFormat" | "budgetMs" | "budgetAdjustment">,
  managed: boolean,
): Pick<LocalProject, "budgetFormat" | "budgetMs" | "budgetAdjustment"> {
  const format = projectBudgetFormatSchema.safeParse(project.budgetFormat);
  const budgetMs =
    typeof project.budgetMs === "number" &&
    Number.isFinite(project.budgetMs) &&
    project.budgetMs >= 0
      ? Math.round(project.budgetMs)
      : undefined;
  const adjustment = project.budgetAdjustment;
  const adjustmentMs = normalizeProjectTaskAdjustmentMs(adjustment?.ms);
  return {
    budgetFormat: format.success ? format.data : undefined,
    budgetMs: managed ? budgetMs : normalizeProjectTaskBudgetMs(budgetMs),
    budgetAdjustment:
      adjustment &&
      adjustmentMs !== undefined &&
      /^\d{4}-\d{2}$/.test(String(adjustment.month))
        ? { ms: adjustmentMs, month: adjustment.month }
        : undefined,
  };
}
