import { useId, useMemo, useState } from "react";
import type { ProjectSourceBudgetStatus } from "@ajour/shared";
import { PropertyList, PropertyRow } from "@/components/property-list";
import { Value } from "@/components/ui/value";
import type {
  LocalProject,
  LocalProjectSource,
  LocalTimesheetEntry,
} from "@/domain/local-state";
import {
  PROJECT_BUDGET_FORMAT_LABELS,
  RECONCILIATION_TOLERANCE_MS,
  projectBudgetFigures,
  reconciliation,
  type ProjectBudgetFigures,
  type Reconciliation,
} from "@/domain/projects/project-budget";
import {
  formatClockDuration,
  formatCompactDuration,
  formatLocalDateFromTimestamp,
} from "@/domain/time/duration";
import { formatShortLocalDate } from "@/domain/time/local-date";

/*
 * A project's budget card (#509, ADR 0016). On a managed project, two
 * writers: the source's figures as of its time, and Ajour's Not counted yet
 * and the user's adjustment, with the Remaining it estimates from them. Then
 * a note on the user's own hours: what the source has for them against what
 * they committed, or the plugin's sentence on why it can't say. On a project
 * of the user's own, the time logged in Ajour in the budget's period. The
 * card names the source by its label only.
 */

const STATUS_LABELS: Record<ProjectSourceBudgetStatus, string> = {
  ok: "Within budget",
  warning: "Near its budget",
  over: "Over budget",
  unknown: "Unknown",
};

/** "Oct 31, 7:59 PM", with the year when it is not this one. */
function formatAsOf(asOf: string) {
  const date = new Date(asOf);
  const day = formatShortLocalDate(
    formatLocalDateFromTimestamp(date.getTime()),
    new Date().getFullYear(),
  );
  const time = date.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
  return `${day}, ${time}`;
}

/** "h:mm" with one minus sign (U+2212), and none for a value that reads 0:00. */
function formatSignedClock(durationMs: number) {
  const clock = formatClockDuration(Math.abs(durationMs));
  return durationMs < 0 && clock !== "0:00" ? `−${clock}` : clock;
}

/** "+1:30" or "−2:00": an adjustment, which always says its sign. */
function formatAdjustmentClock(durationMs: number) {
  const clock = formatClockDuration(Math.abs(durationMs));
  return `${durationMs < 0 ? "−" : "+"}${clock}`;
}

/** "December", with the year when it is not this one: "December 2025". */
function formatBudgetMonth(month: string) {
  const date = new Date(`${month}-01T12:00:00`);
  const name = date.toLocaleDateString("en-US", { month: "long" });
  return Number(month.slice(0, 4)) === new Date().getFullYear()
    ? name
    : `${name} ${month.slice(0, 4)}`;
}

/**
 * "Estimate: 8:30 − 2:00 − 1:00": what Remaining comes from, the base less
 * Not counted yet and the adjustment, each with the sign it takes.
 */
function formatEstimate(figures: ProjectBudgetFigures) {
  // Taking off a negative figure adds it.
  const less = (durationMs: number) =>
    durationMs < 0 && formatClockDuration(-durationMs) !== "0:00"
      ? `+ ${formatClockDuration(-durationMs)}`
      : `− ${formatClockDuration(Math.abs(durationMs))}`;
  const parts = [
    formatSignedClock(figures.baseRemainingMs!),
    less(figures.notCountedMs ?? 0),
  ];
  if (figures.adjustmentMs) parts.push(less(figures.adjustmentMs));
  return `Estimate: ${parts.join(" ")}`;
}

function formatEntryDay(localDate: string) {
  return formatShortLocalDate(localDate, new Date().getFullYear());
}

/**
 * A row whose value has a quieter line under it, such as its time. The
 * label lines up with the value. `text` is a word, such as a status, rather
 * than a number.
 */
function TwoLineRow({
  label,
  value,
  line,
  tone,
  text = false,
}: {
  label: string;
  value: string;
  line: string;
  tone?: "danger";
  text?: boolean;
}) {
  return (
    <PropertyRow label={label} className="self-start">
      <span className="flex min-w-0 flex-col py-1">
        {text ? (
          <span>{value}</span>
        ) : (
          <Value size="base" tone={tone}>
            {value}
          </Value>
        )}
        <span className="text-xs text-muted-foreground">{line}</span>
      </span>
    </PropertyRow>
  );
}

function ReconciliationList({
  id,
  open,
  label,
  result,
}: {
  id: string;
  open: boolean;
  label: string;
  result: Reconciliation;
}) {
  return (
    <ul
      id={id}
      aria-label="Tasks that differ"
      hidden={!open}
      className="project-budget-tasks"
    >
      {result.tasks.map((task) => (
        <li key={task.taskId ?? task.name} className="flex flex-col gap-1">
          <span className="truncate font-medium">{task.name}</span>
          <span className="text-xs text-muted-foreground">
            {label} <Value>{formatClockDuration(task.sourceMs)}</Value>
            {" · "}You <Value>{formatClockDuration(task.committedMs)}</Value>
          </span>
          {task.entries.length > 0 ? (
            <ul
              aria-label={`Entries on ${task.name}`}
              className="flex flex-col"
            >
              {task.entries.map((entry) => (
                <li key={entry._id} className="project-budget-entry">
                  <span className="truncate">
                    {formatEntryDay(entry.commit!.localDate)}
                    {entry.commit!.note ? (
                      <span className="text-muted-foreground">
                        {" · "}
                        {entry.commit!.note}
                      </span>
                    ) : null}
                  </span>
                  <Value>{formatClockDuration(entry.commit!.durationMs)}</Value>
                </li>
              ))}
            </ul>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function ProjectBudgetCard({
  project,
  entries,
  source,
  today,
}: {
  project: LocalProject;
  /**
   * The project's entries. On a managed project, also those whose committed
   * copy is on it, so an entry moved off it counts.
   */
  entries: readonly LocalTimesheetEntry[];
  /** The connection's record: the source's label and the user's hours. */
  source: LocalProjectSource | undefined;
  /** The local date, for the month a project's own budget covers. */
  today: string;
}) {
  const [listOpen, setListOpen] = useState(false);
  const listId = useId();
  // Only a managed project reads the source's budget.
  const budget = project.source ? project.budget : undefined;
  const asOf = budget?.asOf ?? source?.asOf;
  const figures = useMemo(
    () => projectBudgetFigures(project, entries, today),
    [project, entries, today],
  );
  const reconciled = useMemo(
    () => (asOf ? reconciliation(project, entries, source?.me, asOf) : null),
    [project, entries, source?.me, asOf],
  );
  const hoursNote =
    source?.me && !source.me.hoursAvailable ? source.me.hoursNote : undefined;

  if (!figures && !budget && !reconciled && !hoursNote) return null;
  const label = source?.label ?? "The source";
  const month = figures?.month ? formatBudgetMonth(figures.month) : undefined;
  // "Monthly · December", or "Fixed cost": how the budget counts, and when.
  const period = figures
    ? [PROJECT_BUDGET_FORMAT_LABELS[figures.format], month]
        .filter(Boolean)
        .join(" · ")
    : undefined;

  return (
    <section className="project-budget-card" aria-label="Budget">
      {figures ? (
        <PropertyList>
          <TwoLineRow
            label="Budget"
            text={figures.budgetMs === undefined}
            value={
              figures.budgetMs === undefined
                ? "No hours"
                : formatClockDuration(figures.budgetMs)
            }
            line={period!}
          />
          {figures.asOf ? (
            <>
              <TwoLineRow
                label="Consumed"
                value={formatClockDuration(figures.consumedMs)}
                line={`as of ${formatAsOf(figures.asOf)}`}
              />
              <PropertyRow label="Not counted yet">
                <Value size="base">
                  {formatSignedClock(figures.notCountedMs ?? 0)}
                </Value>
              </PropertyRow>
            </>
          ) : (
            <TwoLineRow
              label="Logged"
              value={formatClockDuration(figures.consumedMs)}
              line={month ? `in ${month}` : "All time"}
            />
          )}
          {figures.adjustmentMs ? (
            <PropertyRow label="Adjustment">
              <Value size="base">
                {formatAdjustmentClock(figures.adjustmentMs)}
              </Value>
            </PropertyRow>
          ) : null}
          {figures.remainingMs === undefined ? null : figures.asOf ? (
            // The lines it comes from: the base, less Not counted yet and
            // the adjustment.
            <TwoLineRow
              label="≈ Remaining"
              value={formatSignedClock(figures.remainingMs)}
              tone={figures.remainingMs < 0 ? "danger" : undefined}
              line={formatEstimate(figures)}
            />
          ) : (
            <PropertyRow label="Remaining">
              <Value
                size="base"
                tone={figures.remainingMs < 0 ? "danger" : undefined}
              >
                {formatSignedClock(figures.remainingMs)}
              </Value>
            </PropertyRow>
          )}
        </PropertyList>
      ) : budget?.unit === "money" ? (
        <PropertyList>
          <TwoLineRow
            label="Status"
            text
            value={STATUS_LABELS[budget.status ?? "unknown"]}
            line={`as of ${formatAsOf(budget.asOf)}`}
          />
        </PropertyList>
      ) : null}
      {reconciled && asOf ? (
        <p className="project-budget-note">
          {reconciled.differenceMs < RECONCILIATION_TOLERANCE_MS &&
          reconciled.tasks.length > 0 ? (
            <>
              {label} has {formatCompactDuration(reconciled.sourceMs)} for you,
              as you committed before {formatAsOf(asOf)}, but{" "}
              {reconciled.tasks.length}{" "}
              {reconciled.tasks.length === 1 ? "task differs" : "tasks differ"}.
            </>
          ) : (
            <>
              {label} has {formatCompactDuration(reconciled.sourceMs)} for you.
              You committed {formatCompactDuration(reconciled.committedMs)}{" "}
              before {formatAsOf(asOf)}.
            </>
          )}
          {reconciled.tasks.length > 0 ? (
            <>
              {" "}
              <button
                type="button"
                className="text-primary underline-offset-4 hover:underline"
                aria-expanded={listOpen}
                aria-controls={listId}
                onClick={() => setListOpen((open) => !open)}
              >
                {reconciled.differenceMs < RECONCILIATION_TOLERANCE_MS
                  ? "See them"
                  : `See the ${formatCompactDuration(reconciled.differenceMs)}`}
              </button>
            </>
          ) : null}
        </p>
      ) : hoursNote ? (
        <p className="project-budget-note">{hoursNote}</p>
      ) : null}
      {reconciled && reconciled.tasks.length > 0 ? (
        <ReconciliationList
          id={listId}
          open={listOpen}
          label={label}
          result={reconciled}
        />
      ) : null}
    </section>
  );
}
