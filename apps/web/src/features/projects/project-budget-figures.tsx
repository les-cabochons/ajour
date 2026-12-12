import { useId, useMemo, useState, type ReactNode } from "react";
import type { ProjectSourceBudgetStatus } from "@ajour/shared";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Figure, FigureRow, Value } from "@/components/ui/value";
import type {
  LocalProject,
  LocalProjectSource,
  LocalProjectSourceBudget,
  LocalTimesheetEntry,
} from "@/domain/local-state";
import {
  RECONCILIATION_TOLERANCE_MS,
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
import { cn } from "@/lib/utils";

/*
 * A project's budget in the figures under its title (#509, #1007, ADR 0016):
 * Budget used, Budget left and the budget, with the bar under them. The
 * project's own budget reads there when it has one, else its task budgets.
 * On a managed project, Budget used adds two writers' figures, the source's
 * consumed hours as of its time and Ajour's Not counted yet with the user's
 * adjustment, and the label's tooltip lists them. Under the figures, a note
 * on the user's own hours: what the source has for them against what they
 * committed, or the plugin's sentence on why it can't say. Nothing here
 * names a product: the source's label does.
 */

const STATUS_LABELS: Record<ProjectSourceBudgetStatus, string> = {
  ok: "Within budget",
  warning: "Near its budget",
  over: "Over budget",
  unknown: "Unknown",
};

/** The bar's tone for a used share of a budget. */
export function budgetTone(ratio: number) {
  if (ratio > 1) return "is-danger";
  if (ratio >= 0.8) return "is-warning";
  return "";
}

export function BudgetBar({
  ratio,
  className,
}: {
  ratio: number;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn("project-progress", budgetTone(ratio), className)}
    >
      <i style={{ width: `${Math.min(100, Math.round(ratio * 100))}%` }} />
    </span>
  );
}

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

function formatEntryDay(localDate: string) {
  return formatShortLocalDate(localDate, new Date().getFullYear());
}

/**
 * A figure's label with a dotted underline, whose tooltip says what the
 * figure counts (council round 16). It takes focus, so a keyboard or a tap
 * opens the tooltip too.
 */
export function HelpLabel({
  children,
  help,
}: {
  children: ReactNode;
  help: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            className="cursor-help underline decoration-dotted underline-offset-2"
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{help}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Budget used, Budget left and the budget, with the bar under them. The bar
 * fills with Budget used: part, part, whole (council round 25). The names
 * say what they count, so "Budget used" never reads as All time (council
 * round 4). Budget left goes below zero, in red, once the budget is spent.
 */
export function BudgetFigureGroup({
  usedMs,
  leftMs,
  budgetMs,
  usedLabel = "Budget used",
  budgetLabel,
}: {
  usedMs: number;
  leftMs: number;
  budgetMs: number;
  usedLabel?: ReactNode;
  budgetLabel: ReactNode;
}) {
  // A budget of 0 is over as soon as any time counts.
  const ratio = budgetMs > 0 ? usedMs / budgetMs : usedMs > 0 ? 2 : 0;
  return (
    <div className="flex flex-col gap-2.5">
      <FigureRow>
        <Figure label={usedLabel}>
          <span
            className={cn(
              // Plain like the other figures; amber and red only warn.
              "project-figure-consumed",
              budgetTone(ratio),
            )}
          >
            {formatSignedClock(usedMs)}
          </span>
        </Figure>
        <Figure label="Budget left">
          <span className={leftMs < 0 ? "text-destructive" : undefined}>
            {formatSignedClock(leftMs)}
          </span>
        </Figure>
        <Figure label={budgetLabel}>{formatClockDuration(budgetMs)}</Figure>
      </FigureRow>
      <BudgetBar ratio={ratio} className="project-progress-wide" />
    </div>
  );
}

/**
 * The budget figure's label: what the number is, and its month for a
 * monthly or per task budget. "October retainer", "October forecast",
 * "Fixed cost".
 */
function budgetLabel(figures: ProjectBudgetFigures) {
  if (figures.format === "fixed") return "Fixed cost";
  const month = formatBudgetMonth(figures.month!);
  return figures.format === "monthly"
    ? `${month} retainer`
    : `${month} forecast`;
}

/**
 * What Budget used adds up, one line each: the source's consumed hours as of
 * its time and Not counted yet on a managed project, else the time logged in
 * the budget's period; then the user's adjustment.
 */
function UsedBreakdown({
  figures,
  sourceLabel,
  startsOn,
}: {
  figures: ProjectBudgetFigures;
  sourceLabel: string | undefined;
  startsOn: string | undefined;
}) {
  const lines: [string, string][] = [];
  if (figures.asOf) {
    lines.push(
      [
        `${sourceLabel ?? "The source"} as of ${formatAsOf(figures.asOf)}`,
        formatClockDuration(figures.consumedMs),
      ],
      ["Not counted yet", formatSignedClock(figures.notCountedMs ?? 0)],
    );
  } else {
    const period = figures.month
      ? `in ${formatBudgetMonth(figures.month)}`
      : startsOn
        ? `since ${formatEntryDay(startsOn)}`
        : "all time";
    lines.push([`Logged ${period}`, formatClockDuration(figures.consumedMs)]);
  }
  if (figures.adjustmentMs) {
    lines.push(["Adjustment", formatAdjustmentClock(figures.adjustmentMs)]);
  }
  return (
    <span className="grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5">
      {lines.map(([label, value]) => (
        <span key={label} className="contents">
          <span>{label}</span>
          <Value className="text-right text-background">{value}</Value>
        </span>
      ))}
    </span>
  );
}

/**
 * A project's own budget in the figures: Budget used, Budget left and the
 * budget, or only Budget used while the budget has no hours.
 */
export function ProjectBudgetGroup({
  figures,
  sourceLabel,
  startsOn,
}: {
  figures: ProjectBudgetFigures;
  /** The source's label, on a managed project. */
  sourceLabel: string | undefined;
  /** The project's first day, from which a fixed budget counts. */
  startsOn: string | undefined;
}) {
  const usedLabel = (
    <HelpLabel
      help={
        <UsedBreakdown
          figures={figures}
          sourceLabel={sourceLabel}
          startsOn={startsOn}
        />
      }
    >
      Budget used
    </HelpLabel>
  );
  if (figures.budgetMs === undefined) {
    return (
      <FigureRow>
        <Figure label={usedLabel}>{formatSignedClock(figures.usedMs)}</Figure>
        <Figure label={budgetLabel(figures)}>
          <span className="font-sans">No hours</span>
        </Figure>
      </FigureRow>
    );
  }
  return (
    <BudgetFigureGroup
      usedMs={figures.usedMs}
      leftMs={figures.remainingMs ?? figures.budgetMs - figures.usedMs}
      budgetMs={figures.budgetMs}
      usedLabel={usedLabel}
      budgetLabel={budgetLabel(figures)}
    />
  );
}

/**
 * A managed project's money budget: Ajour can't subtract hours from it, so
 * it shows the source's reading only.
 */
export function SourceBudgetStatus({
  budget,
  sourceLabel,
}: {
  budget: LocalProjectSourceBudget;
  sourceLabel: string | undefined;
}) {
  const status = budget.status ?? "unknown";
  return (
    <Figure
      label={
        <HelpLabel
          help={`${sourceLabel ?? "The source"}'s reading, as of ${formatAsOf(budget.asOf)}`}
        >
          Budget
        </HelpLabel>
      }
    >
      <span
        className={cn("font-sans", status === "over" && "text-destructive")}
      >
        {STATUS_LABELS[status]}
      </span>
    </Figure>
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

/**
 * The note under a managed project's figures on the user's own hours: what
 * the source has for them against what they committed before its time, with
 * the tasks that differ, or the plugin's sentence on why it can't say.
 * Nothing on a project of the user's own.
 */
export function ProjectHoursNote({
  project,
  entries,
  source,
}: {
  project: LocalProject;
  /**
   * The project's entries, and those whose committed copy is on it, so an
   * entry moved off it counts.
   */
  entries: readonly LocalTimesheetEntry[];
  /** The connection's record: the source's label and the user's hours. */
  source: LocalProjectSource | undefined;
}) {
  const [listOpen, setListOpen] = useState(false);
  const listId = useId();
  const asOf = project.source
    ? (project.budget?.asOf ?? source?.asOf)
    : undefined;
  const reconciled = useMemo(
    () => (asOf ? reconciliation(project, entries, source?.me, asOf) : null),
    [project, entries, source?.me, asOf],
  );
  const hoursNote =
    project.source && source?.me && !source.me.hoursAvailable
      ? source.me.hoursNote
      : undefined;

  if (!(reconciled && asOf) && !hoursNote) return null;
  const label = source?.label ?? "The source";

  return (
    <section className="project-hours-note" aria-label="Your hours">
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
      ) : (
        <p className="project-budget-note">{hoursNote}</p>
      )}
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
