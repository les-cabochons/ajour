import { useEffect, useMemo, useRef, useState } from "react";
import {
  RiArrowRightSLine as ChevronIcon,
  RiCheckLine as Check,
  RiErrorWarningLine as Warning,
  RiFileCopyLine as Copy,
  RiLockUnlockLine as Unlock,
} from "@remixicon/react";
import { Link, useNavigate } from "@tanstack/react-router";
import { DisabledReason } from "@/components/disabled-reason";
import {
  ObjectActionsButton,
  ObjectContextMenu,
} from "@/components/object-actions-menu";
import { PageHeader } from "@/components/page-header";
import { SectionHeading } from "@/components/section-heading";
import { TooltipButton } from "@/components/tooltip-button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { showToast } from "@/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Value } from "@/components/ui/value";
import {
  formatClockDuration,
  formatDecimalHours,
} from "@/domain/time/duration";
import {
  formatEntryCount,
  getCommitLineActions,
  type CommitLineActionId,
  type ObjectAction,
} from "@/domain/actions/object-actions";
import {
  getLockedWeek,
  getSubmitWeekRefusal,
  lockedWeekMessage,
  type SubmitWeekRefusal,
} from "@/domain/time/locked-weeks";
import {
  isChangeCommittable,
  isTimesheetEntryCommitted,
  listWeekChanges,
} from "@/domain/time/timesheet-commit";
import {
  buildCommitLines,
  describeLineNames,
  formatNotSentNames,
  listLineNameSources,
  resolveLineNameSource,
  summarizeWeek,
  type LineNames,
  type SubmitGroupBy,
  type SubmitLine,
  type SubmitWarning,
} from "@/domain/time/timesheet-submission";
import {
  computeWeekPace,
  getPaceTolerancePercent,
  needsPaceConfirmation,
  type WeekPace,
} from "@/domain/time/week-pace";
import {
  NO_PROPERTY_PLUGINS,
  type PropertyPlugins,
} from "@/domain/projects/plugin-properties";
import type { LocalTimer, LocalTimesheetEntry } from "@/domain/local-state";
import type { LocalProjectIcon } from "@/domain/projects/project-icon";
import {
  AgentTaskButtons,
  AgentTaskWeekLinks,
  AGENT_RUN_GOING_REASON,
  useAgentRunGoing,
  useAgentTaskPresence,
} from "@/features/agents/agent-task-buttons";
import { offerUndo } from "@/features/feedback/undo-toast";
import {
  CommitChangeList,
  CommitChangeStat,
  formatShortDay,
} from "@/features/time/commit-changes";
import { formatWeekRange } from "@/features/time/time-page-header";
import { WeekLockChip } from "@/features/time/week-lock";
import { copyTextToClipboard } from "@/lib/clipboard";
import {
  setCommitChangesSection,
  useCommitChangesSection,
} from "@/lib/commit-changes-section";
import {
  resetCheckedChanges,
  setChangesChecked,
  useUncheckedChangeIds,
} from "@/lib/commit-selection";
import { useLocalState } from "@/lib/local-hooks";
import { localStore, runStoreCommandWith } from "@/lib/local-store";
import { listPropertyPlugins } from "@/lib/plugin-project-properties";
import { ProjectIcon } from "@/lib/project-icons";
import { cn, getIsoWeekDates, todayIsoDate } from "@/lib/utils";
import {
  getTimerContributionMs,
  getTimerDurationsMs,
} from "@/lib/timer-totals";
import { focusWhenLost } from "@/lib/focus-return";
import { useHoverOrFocusWithin } from "@/lib/use-hover-or-focus-within";
import { useIsNarrowView } from "@/lib/use-narrow-view";
import { useRunningClock, useTodayIsoDate } from "@/lib/use-now";

const GROUP_BY_OPTIONS: { value: SubmitGroupBy; label: string }[] = [
  { value: "day-task", label: "Day and task" },
  { value: "day", label: "Day" },
  { value: "task", label: "Task" },
];

function dateAtNoon(localDate: string) {
  return new Date(`${localDate}T12:00:00`);
}

function formatLongDay(localDate: string) {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "short",
    day: "numeric",
  }).format(dateAtNoon(localDate));
}

const HOUR = 3_600_000;

/** Decimal hours as clock time, such as 4:00. */
function formatHours(hours: number) {
  return formatClockDuration(hours * HOUR);
}

/** The day a week was submitted, such as "Oct 16". */
function formatLockedDay(lockedAt: number) {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
  }).format(new Date(lockedAt));
}

/**
 * Why Submit week, or a plugin's submit task, is disabled: the short copy for
 * each refusal. A submitted week shows Reopen week instead.
 */
export function getSubmitButtonReason(
  refusal: SubmitWeekRefusal | undefined,
): string | undefined {
  if (refusal?.kind === "uncommitted-changes")
    return "Commit your changes first";
  if (refusal?.kind === "running-entry") return "Stop the running entry first";
  return undefined;
}

function countLabel(count: number, singular: string, plural: string) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function warningKey(warning: SubmitWarning) {
  if (warning.kind === "day-under-target") return warning.localDate;
  if (warning.kind === "waiting-task") return `waiting:${warning.taskId}`;
  if (warning.kind === "non-working-day")
    return `non-working:${warning.localDate}`;
  if (warning.kind === "days-ahead") return "days-ahead";
  return warning.kind;
}

/** A warning's duration: the mono Value, in the list's muted tone. */
function WarningDuration({ ms }: { ms: number }) {
  return <Value tone="muted">{formatClockDuration(ms)}</Value>;
}

function lowerFirst(text: string) {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function countUnderTargetDays(warnings: SubmitWarning[]) {
  return warnings.filter((warning) => warning.kind === "day-under-target")
    .length;
}

/**
 * Two or more days under target share one line, "3 days under target: 6:00
 * short", that opens the day-by-day amounts, so the summary leads with one
 * warning instead of a stack of alike ones. One day keeps its own line.
 */
function UnderTargetDays({ warnings }: { warnings: SubmitWarning[] }) {
  const [open, setOpen] = useState(false);
  const days = warnings.filter(
    (warning) => warning.kind === "day-under-target",
  );
  if (days.length < 2) return null;
  const shortMs = days.reduce(
    (sum, day) => sum + Math.max(0, day.targetMs - day.loggedMs),
    0,
  );
  return (
    <li className="submit-warning-group">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="commit-under-target-days"
        className="submit-warning-toggle"
        onClick={() => setOpen(!open)}
      >
        <Warning aria-hidden />
        <span>
          {days.length} days under target: <WarningDuration ms={shortMs} />{" "}
          short
        </span>
        <ChevronIcon
          aria-hidden="true"
          className={cn("submit-warning-chevron", open && "rotate-90")}
        />
      </button>
      {open ? (
        <ul id="commit-under-target-days" className="submit-warning-days">
          {days.map((day) => (
            <li key={warningKey(day)}>{formatWarning(day)}</li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function formatWarning(warning: SubmitWarning) {
  if (warning.kind === "missing-task") {
    return `${countLabel(warning.entryCount, "entry has", "entries have")} no task`;
  }
  if (warning.kind === "waiting-task") {
    return (
      <>
        <WarningDuration ms={warning.durationMs} /> on {warning.taskName} waits
        for a task to commit as.
      </>
    );
  }
  if (warning.kind === "non-working-day") {
    return (
      <>
        <WarningDuration ms={warning.durationMs} /> on{" "}
        {formatShortDay(warning.localDate)}, a non-working day, stays out of the
        commit. Move it to a working day or delete it.
      </>
    );
  }
  if (warning.kind === "days-ahead") {
    const days =
      warning.fromDate === warning.toDate
        ? `${formatShortDay(warning.fromDate)} is`
        : `${formatShortDay(warning.fromDate)} – ${formatShortDay(warning.toDate)} are`;
    return (
      <>
        {days} still ahead: <WarningDuration ms={warning.remainingMs} /> of
        target left
      </>
    );
  }
  return (
    <>
      {formatShortDay(warning.localDate)} has{" "}
      <WarningDuration ms={warning.loggedMs} /> of{" "}
      <WarningDuration ms={warning.targetMs} />
    </>
  );
}

/**
 * A value that copies itself. The icon is always visible, and a checkmark
 * replaces it for a second after copying. `copyValue` differs from the shown
 * text for hours, which show clock time and copy decimals.
 */
function CopyValue({
  label,
  text,
  copyValue = text,
  placeholder,
  className,
}: {
  label: string;
  text?: string;
  copyValue?: string;
  placeholder: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const resetRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(resetRef.current), []);

  if (!text || !copyValue) {
    return (
      <span className={cn("px-1 text-muted-foreground", className)}>
        {placeholder}
      </span>
    );
  }

  return (
    <button
      type="button"
      aria-label={`Copy ${label}: ${copyValue}`}
      title={`Copy ${copyValue}`}
      className={cn("submit-copy", className)}
      onClick={() => {
        void copyTextToClipboard(copyValue).then((ok) => {
          if (!ok) return;
          setCopied(true);
          window.clearTimeout(resetRef.current);
          resetRef.current = window.setTimeout(() => setCopied(false), 1000);
        });
      }}
    >
      <span className="min-w-0 break-words">{text}</span>
      {copied ? (
        <Check aria-hidden className="is-copied" />
      ) : (
        <Copy aria-hidden />
      )}
    </button>
  );
}

/**
 * One line: the project and task as one copy button ("Project · Task", copied
 * as "Project Task" for the timesheet's search box), then the hours and the
 * comments. `names` comes from `describeLineNames`. A line with a committed
 * entry opens its actions, Mark as not committed, on right-click and from its
 * "…" button, which sits before the hours so they keep the Changes' edge. The
 * button mounts its menu and tooltip only while the line is hovered or
 * focused, as list rows do, unless `alwaysLive`.
 */
function SubmitLineRow({
  line,
  names,
  projectColor,
  projectIcon,
  actions,
  onAction,
  alwaysLive,
}: {
  line: SubmitLine;
  names?: LineNames;
  projectColor?: string;
  projectIcon?: LocalProjectIcon;
  /** From `getCommitLineActions`: empty when nothing on the line is committed. */
  actions: ObjectAction<CommitLineActionId>[];
  onAction: (id: CommitLineActionId) => void;
  /** The narrow view always shows the "…", so its menu is always mounted. */
  alwaysLive: boolean;
}) {
  const reveal = useHoverOrFocusWithin();
  const children = (
    <>
      <div className="submit-line-main">
        <ProjectIcon
          icon={projectIcon}
          color={projectColor ?? "var(--text-tertiary)"}
          className="submit-line-dot"
          fallback="dot"
        />
        {names && "pending" in names ? (
          // The saved plugin names are loading: copy nothing rather than
          // Ajour's name.
          <span className="px-1 text-muted-foreground">Loading names…</span>
        ) : (
          <CopyValue
            label="project and task"
            text={names?.shown}
            copyValue={names?.copied}
            placeholder="No project or task"
          />
        )}
      </div>
      {actions.length > 0 ? (
        <ObjectActionsButton
          actions={actions}
          onAction={onAction}
          label={`Actions for ${line.taskName ?? line.projectName ?? "this line"}`}
          className="submit-line-actions"
          live={alwaysLive || reveal.active}
        />
      ) : null}
      <CopyValue
        label="hours"
        text={formatClockDuration(line.durationMs)}
        copyValue={formatDecimalHours(line.durationMs)}
        placeholder=""
        className="submit-copy-hours"
      />
      <CopyValue
        label="comments"
        text={line.comments}
        placeholder="No comments"
        className="submit-line-comments"
      />
    </>
  );
  // `data-line-key` lets focus find the line again once its "…" is gone.
  const rowProps = {
    ...reveal.props,
    className: "submit-line",
    "data-line-key": line.key,
  };
  if (actions.length === 0) return <li {...rowProps}>{children}</li>;
  return (
    <ObjectContextMenu
      actions={actions}
      onAction={onAction}
      render={<li {...rowProps} />}
    >
      {children}
    </ObjectContextMenu>
  );
}

/**
 * The Commit page for the week that holds `date`: the changes since the last
 * commit, each with a checkbox, under a heading that counts them by kind and
 * collapses them, saved per device, then the week's lines to copy into the
 * external timesheet. The Names switch picks Ajour's or a plugin's project
 * names for the lines, and is saved in the user preferences. A line's menu
 * marks its committed entries as not committed. Mark as committed saves the
 * checked changes. Submit week checks the pace, then locks the week; a
 * submitted week shows its lock and Reopen week instead.
 */
/**
 * "The running entry's 0:47 isn't counted until it stops.": the time the
 * Week and Day totals add for the running entry, so this page's total plus it
 * makes theirs (usability testing, 2026-11-06). It ticks on its own clock, so
 * the page doesn't render every second.
 */
function RunningEntryNote({
  timer,
  timesheetEntries,
}: {
  timer: LocalTimer;
  timesheetEntries: LocalTimesheetEntry[];
}) {
  const now = useRunningClock(true);
  const addedMs = getTimerContributionMs({
    timer,
    timesheetEntries,
    runningDurationMs: getTimerDurationsMs(timer, now).runningDurationMs,
  });
  return (
    <span>
      The running entry&apos;s {formatClockDuration(addedMs)} isn&apos;t counted
      until it stops.
    </span>
  );
}

export function CommitPage({
  date,
  returnView,
}: {
  date: string;
  /** The Time view to return to. */
  returnView?: "week";
}) {
  const navigate = useNavigate();
  const state = useLocalState();
  const narrow = useIsNarrowView();
  // Every project: a line may be on an archived one.
  const projects = state.projects;
  const weekDates = useMemo(() => getIsoWeekDates(date), [date]);
  // Agents read the unchecked changes under the same Monday key.
  const weekOf = weekDates[0]!;
  const runningTimer = state.timers.find((timer) =>
    weekDates.includes(timer.localDate),
  );
  const runningThisWeek = runningTimer !== undefined;
  const [groupBy, setGroupBy] = useState<SubmitGroupBy>("day-task");
  // Saved per device, so a folded list stays folded on the next visit.
  const changesOpen = useCommitChangesSection() === "expanded";
  const [linesOpen, setLinesOpen] = useState(true);
  // Undefined until loaded, so a saved plugin choice waits instead of
  // showing Ajour's names first.
  const [plugins, setPlugins] = useState<PropertyPlugins>();
  const nameSources = useMemo(() => listLineNameSources(plugins), [plugins]);
  const nameSource = resolveLineNameSource(
    state.userPreferences.commitLinesNameSource,
    plugins,
  );

  useEffect(() => {
    let active = true;
    // A failed overview leaves only Ajour's names; the page works.
    void listPropertyPlugins()
      .then((next) => active && setPlugins(next))
      // The overview call's own event records the failure.
      .catch(() => {
        if (active) setPlugins(NO_PROPERTY_PLUGINS);
      });
    return () => {
      active = false;
    };
  }, []);

  // Opening a week's page checks every change again.
  useEffect(() => resetCheckedChanges(weekOf), [weekOf]);
  const uncheckedIds = useUncheckedChangeIds(weekOf);

  const weekEntries = useMemo(() => {
    const weekDateSet = new Set(weekDates);
    return state.timesheetEntries.filter((entry) =>
      weekDateSet.has(entry.localDate),
    );
  }, [state.timesheetEntries, weekDates]);
  const changes = useMemo(
    () =>
      listWeekChanges({
        entries: state.timesheetEntries,
        tombstones: state.timesheetTombstones,
        projects,
        capacityTargets: state.userPreferences.weeklyCapacityTargets,
        weekDates,
      }),
    [
      state.timesheetEntries,
      state.timesheetTombstones,
      state.userPreferences.weeklyCapacityTargets,
      projects,
      weekDates,
    ],
  );
  // A change on a Not known yet task or a non-working day is never checked:
  // nobody commits it until the user fixes its entry.
  const checkedIds = useMemo(
    () =>
      changes
        .filter(isChangeCommittable)
        .map((change) => change.entryId)
        .filter((entryId) => !uncheckedIds.has(entryId)),
    [changes, uncheckedIds],
  );
  const sections = useMemo(
    () =>
      buildCommitLines({
        entries: weekEntries,
        groupBy,
        projects,
        capacityTargets: state.userPreferences.weeklyCapacityTargets,
        weekDates,
      }),
    [
      groupBy,
      projects,
      state.userPreferences.weeklyCapacityTargets,
      weekDates,
      weekEntries,
    ],
  );
  const lineCount = sections.reduce(
    (count, section) => count + section.lines.length,
    0,
  );
  const projectMap = useMemo(
    () => new Map(projects.map((project) => [project._id, project])),
    [projects],
  );
  const entryMap = useMemo(
    () => new Map(weekEntries.map((entry) => [entry._id, entry])),
    [weekEntries],
  );
  // Refreshes at local midnight, so a day that arrives moves out of "still ahead".
  const today = useTodayIsoDate();
  const summary = useMemo(
    () =>
      summarizeWeek({
        capacityTargets: state.userPreferences.weeklyCapacityTargets,
        weekDates,
        weekEntries,
        projects,
        today,
      }),
    [
      state.userPreferences.weeklyCapacityTargets,
      weekDates,
      weekEntries,
      projects,
      today,
    ],
  );
  const submitTasks = useAgentTaskPresence("submit-week");
  const lockedWeek = getLockedWeek(state, weekOf);
  const submitReason = lockedWeek
    ? undefined
    : getSubmitButtonReason(getSubmitWeekRefusal(state, weekOf));
  // An agent run may submit the week itself. Locking it by hand meanwhile
  // would make the run's own submission fail.
  const agentRunGoing = useAgentRunGoing();
  const [agentStarting, setAgentStarting] = useState(false);
  const manualSubmitReason =
    submitReason ??
    (agentRunGoing || agentStarting ? AGENT_RUN_GOING_REASON : undefined);
  // The pace the confirmation shows. It stays set after the dialog closes, so
  // the closing dialog keeps its title; `paceCheckOpen` drives the dialog.
  const [paceCheck, setPaceCheck] = useState<WeekPace | null>(null);
  const [paceCheckOpen, setPaceCheckOpen] = useState(false);
  const progress =
    summary.targetMs > 0
      ? Math.min(100, (summary.totalMs / summary.targetMs) * 100)
      : 100;

  function markCommitted() {
    const count = checkedIds.length;
    offerUndo(localStore.markTimesheetEntriesCommitted(checkedIds), {
      title: `${count} ${count === 1 ? "change" : "changes"} committed`,
      subject: "entry",
    });
  }

  /**
   * A line's Mark as not committed: its committed entries go back to Changes
   * as updated, for when the timesheet must get them again though nothing
   * Ajour compares changed, such as a project's new timesheet link.
   */
  function markLineNotCommitted(line: SubmitLine, committedIds: string[]) {
    offerUndo(localStore.markTimesheetEntriesNotCommitted(committedIds), {
      title:
        line.entryIds.length === 1
          ? "Marked as not committed"
          : `Marked ${formatEntryCount(committedIds.length)} as not committed`,
      subject: "entry",
    });
    // With nothing committed left, the line's "…" goes away with its menu:
    // focus moves to the line's hours, as Stop on the timer card moves it to
    // Start ("Focus after an action" in docs/agents/ux-spec.md).
    focusWhenLost(() =>
      document.querySelector<HTMLElement>(
        `.submit-line[data-line-key="${CSS.escape(line.key)}"] .submit-copy-hours`,
      ),
    );
  }

  function lockWeek(paceWarningShown: boolean) {
    setPaceCheckOpen(false);
    const { undoToken, result } = runStoreCommandWith(
      "submitWeek",
      [weekOf],
      (unit) => unit.set({ week: { pace_warning_shown: paceWarningShown } }),
    );
    if (!result.ok) {
      showToast(result.message);
      return;
    }
    offerUndo(undoToken, { title: "Week submitted", subject: "week" });
  }

  /** Submit week: asks first when the week is off pace, then locks it. */
  function requestSubmit() {
    const pace = computeWeekPace({
      weekDates,
      today: todayIsoDate(),
      capacityTargets: state.userPreferences.weeklyCapacityTargets,
      loggedMs: summary.totalMs,
      tolerancePercent: getPaceTolerancePercent(state.userPreferences),
    });
    if (
      needsPaceConfirmation(
        pace.status,
        state.userPreferences.warnWhenSubmittingUnderCapacity,
      )
    ) {
      setPaceCheck(pace);
      setPaceCheckOpen(true);
      return;
    }
    lockWeek(false);
  }

  function reopen() {
    offerUndo(localStore.reopenWeek(weekOf), {
      title: "Week reopened",
      subject: "week",
    });
  }

  function goBack() {
    void navigate({
      to: "/time/$date",
      params: { date },
      search: { view: returnView } as never,
    });
  }

  // Every line of a submitted week greys its action with the week's reason.
  const lineLockedReason = lockedWeek ? lockedWeekMessage(weekOf) : undefined;

  const daysAhead = summary.warnings.find(
    (warning) => warning.kind === "days-ahead",
  );
  const title = `Commit week of ${formatWeekRange(weekDates)}`;

  return (
    <div className="commit-page">
      {/* The week's actions are page actions, after the title, so they stay
          in view however long the week (council round 5). */}
      <PageHeader
        // Back the way detail pages go: the view it came from, as a crumb
        // (council round 21).
        breadcrumb={[
          {
            label: returnView === "week" ? "Week" : "Day",
            to: "/time/$date",
            params: { date },
            onClick: (event) => {
              event.preventDefault();
              goBack();
            },
          },
          { label: title, heading: true },
        ]}
        actions={
          <div
            role="group"
            aria-label="Commit actions"
            className="flex items-center gap-2 empty:hidden"
          >
            {lockedWeek ? (
              <Button variant="outline" onClick={reopen}>
                <Unlock data-icon="inline-start" />
                Reopen week
              </Button>
            ) : (
              <>
                <AgentTaskButtons
                  weekOf={weekOf}
                  placement="commit-week"
                  onStartingChange={setAgentStarting}
                />
                {/* What each action does is its tooltip, not prose above the
                    list (council round 11). */}
                {changes.length > 0 ? (
                  <TooltipButton
                    label="Records the checked changes as sent"
                    aria-label="Mark as committed"
                    render={
                      <Button
                        disabled={checkedIds.length === 0}
                        onClick={markCommitted}
                      />
                    }
                  >
                    Mark as committed
                  </TooltipButton>
                ) : null}
                {submitTasks === "present" ? (
                  <AgentTaskButtons
                    weekOf={weekOf}
                    placement="submit-week"
                    disabledReason={submitReason}
                    // Primary once nothing is left to commit, like Submit week.
                    primary={changes.length === 0}
                    onStartingChange={setAgentStarting}
                  />
                ) : null}
                <DisabledReason label="Submit week" reason={manualSubmitReason}>
                  <TooltipButton
                    label="Locks the week once it is in your timesheet"
                    aria-label="Submit week"
                    render={
                      <Button
                        // Keep manual submission available; the agent is
                        // primary when it provides the ready week's next step.
                        variant={
                          changes.length > 0 || submitTasks === "present"
                            ? "outline"
                            : "default"
                        }
                        disabled={manualSubmitReason !== undefined}
                        onClick={requestSubmit}
                      />
                    }
                  >
                    {/* No padlock: the button locks the week, it is not locked
                        (council round 30). */}
                    Submit week
                  </TooltipButton>
                </DisabledReason>
              </>
            )}
          </div>
        }
      />

      <section aria-label="Week summary" className="submit-summary">
        <div className="submit-summary-total">
          <Value size="figure">{formatClockDuration(summary.totalMs)}</Value>
          <span className="text-sm text-muted-foreground">
            logged of {formatClockDuration(summary.targetMs)} target
          </span>
        </div>
        <div
          role="progressbar"
          aria-label="Week total against target"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress)}
          className={cn("submit-progress", !summary.isUnderTarget && "is-met")}
        >
          <div style={{ width: `${progress}%` }} />
        </div>
        {summary.warnings.length > 0 || runningThisWeek ? (
          <ul className="submit-warnings">
            <UnderTargetDays warnings={summary.warnings} />
            {summary.warnings
              .filter(
                (warning) =>
                  warning.kind !== "days-ahead" &&
                  (warning.kind !== "day-under-target" ||
                    countUnderTargetDays(summary.warnings) < 2),
              )
              .map((warning) => (
                <li key={warningKey(warning)}>
                  <Warning aria-hidden />
                  <span>{formatWarning(warning)}</span>
                  {warning.kind === "waiting-task" ? (
                    <Link
                      to="/projects/$projectId"
                      params={{ projectId: warning.projectId }}
                      search={
                        {
                          action: "edit",
                          target: warning.taskId,
                          parent: warning.projectId,
                        } as never
                      }
                      className="submit-warning-action"
                    >
                      Edit task
                    </Link>
                  ) : null}
                  {warning.kind === "non-working-day" ? (
                    <Link
                      to="/time/$date"
                      params={{ date: warning.localDate }}
                      search={{ view: "day" } as never}
                      className="submit-warning-action"
                    >
                      Open day
                    </Link>
                  ) : null}
                </li>
              ))}
            {/* Information, not warnings: no icon (council round 5). The
                Time view counts the running entry; this page counts what is
                saved, so say so (round 4). */}
            {daysAhead ? (
              <li className="is-calm">
                <span>{formatWarning(daysAhead)}</span>
              </li>
            ) : null}
            {runningTimer ? (
              <li className="is-calm">
                <RunningEntryNote
                  timer={runningTimer}
                  timesheetEntries={state.timesheetEntries}
                />
              </li>
            ) : null}
          </ul>
        ) : null}
        {lockedWeek ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <WeekLockChip />
            Submitted {formatLockedDay(lockedWeek.lockedAt)}. Its entries are
            read-only until you reopen the week.
          </p>
        ) : null}
        <AgentTaskWeekLinks weekOf={weekOf} />
      </section>

      <section aria-labelledby="commit-changes-heading">
        <SectionHeading
          id="commit-changes-heading"
          trailing={
            changes.length > 0 ? (
              <span className="flex items-center gap-3">
                {changesOpen ? (
                  <span>
                    {checkedIds.length} of {changes.length} checked
                  </span>
                ) : null}
                <CommitChangeStat changes={changes} />
              </span>
            ) : undefined
          }
        >
          <button
            type="button"
            aria-expanded={changesOpen}
            aria-controls="commit-changes-content"
            className="-ml-1 flex items-center gap-1 text-left hover:text-foreground"
            onClick={() =>
              setCommitChangesSection(changesOpen ? "collapsed" : "expanded")
            }
          >
            <ChevronIcon
              aria-hidden="true"
              className={cn("size-4", changesOpen && "rotate-90")}
            />
            Changes
          </button>
        </SectionHeading>
        {!lockedWeek && manualSubmitReason ? (
          // What Submit week waits for, without a hover (council round 6).
          <p className="commit-actions-caption">
            {/* Every prerequisite in one sentence, so the sequence shows
                before it starts (council round 19). */}
            {manualSubmitReason === "Commit your changes first"
              ? runningThisWeek
                ? "Commit your changes and stop the running entry before submitting."
                : "Commit changes before submitting."
              : manualSubmitReason === "Stop the running entry first"
                ? "Stop the running entry before submitting."
                : `Submit week waits: ${lowerFirst(manualSubmitReason)}${/[.!?]$/.test(manualSubmitReason) ? "" : "."}`}
          </p>
        ) : null}
        {changesOpen ? (
          <div id="commit-changes-content">
            <CommitChangeList
              changes={changes}
              // Every project: a deleted entry may be on an archived one.
              projects={state.projects}
              taskPropertyPlugins={plugins?.tasks ?? []}
              uncheckedIds={uncheckedIds}
              onCheckedChange={(entryId, checked) =>
                setChangesChecked(weekOf, [entryId], checked)
              }
            />
            {summary.local.durationMs > 0 ? (
              <p className="commit-local-time">
                Not sent: {formatNotSentNames(summary.local)}{" "}
                <Value>{formatClockDuration(summary.local.durationMs)}</Value>
              </p>
            ) : null}
          </div>
        ) : null}
      </section>

      <section
        aria-labelledby="commit-lines-heading"
        className="flex flex-col gap-3"
      >
        {/* A disclosure with a count, like Changes (council round 11). */}
        <SectionHeading
          id="commit-lines-heading"
          trailing={
            linesOpen && weekEntries.length > 0
              ? `${lineCount} ${lineCount === 1 ? "line" : "lines"}`
              : undefined
          }
        >
          <button
            type="button"
            aria-expanded={linesOpen}
            aria-controls="commit-lines-content"
            className="-ml-1 flex items-center gap-1 text-left hover:text-foreground"
            onClick={() => setLinesOpen(!linesOpen)}
          >
            <ChevronIcon
              aria-hidden="true"
              className={cn("size-4", linesOpen && "rotate-90")}
            />
            Lines
          </button>
        </SectionHeading>
        {!linesOpen ? null : weekEntries.length === 0 ? (
          <Empty align="start" className="px-0">
            <EmptyHeader>
              <EmptyTitle>No entries this week.</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : (
          <div id="commit-lines-content" className="flex flex-col gap-3">
            <div className="submit-toolbar">
              <div className="flex items-center gap-2">
                <span
                  id="commit-group-by-label"
                  className="submit-toolbar-label"
                >
                  Group by
                </span>
                <ToggleGroup
                  value={[groupBy]}
                  onValueChange={(values: unknown[]) => {
                    const next = GROUP_BY_OPTIONS.find(
                      (option) => option.value === values[0],
                    );
                    if (next) setGroupBy(next.value);
                  }}
                  variant="outline"
                  aria-labelledby="commit-group-by-label"
                >
                  {GROUP_BY_OPTIONS.map((option) => (
                    <ToggleGroupItem key={option.value} value={option.value}>
                      {option.label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>
              {/* Only Ajour to choose from without a plugin: no switch. */}
              {nameSources.length > 1 ? (
                <div className="flex items-center gap-2">
                  <span
                    id="commit-names-label"
                    className="submit-toolbar-label"
                  >
                    Names
                  </span>
                  <ToggleGroup
                    value={nameSource ? [nameSource] : []}
                    onValueChange={(values: unknown[]) => {
                      const next = nameSources.find(
                        (option) => option.id === values[0],
                      );
                      if (next) {
                        localStore.setUserPreferences({
                          commitLinesNameSource: next.id,
                        });
                      }
                    }}
                    variant="outline"
                    aria-labelledby="commit-names-label"
                  >
                    {nameSources.map((option) => (
                      <ToggleGroupItem key={option.id} value={option.id}>
                        {option.label}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </div>
              ) : null}
              {/* Says the clipboard format before it is pasted elsewhere
                  (council round 12). */}
              <span className="submit-toolbar-label ml-auto">
                Click a value to copy it. Hours copy as decimals.
              </span>
            </div>

            <div>
              {sections.map((section) => (
                <section
                  key={section.key}
                  aria-label={
                    section.localDate
                      ? formatLongDay(section.localDate)
                      : "Week"
                  }
                >
                  {section.localDate ? (
                    <SectionHeading>
                      {formatLongDay(section.localDate)}
                    </SectionHeading>
                  ) : null}
                  <ul className="submit-lines">
                    {section.lines.map((line) => {
                      const project = line.projectId
                        ? projectMap.get(line.projectId)
                        : undefined;
                      const committedIds = line.entryIds.filter((entryId) => {
                        const entry = entryMap.get(entryId);
                        return entry ? isTimesheetEntryCommitted(entry) : false;
                      });
                      return (
                        <SubmitLineRow
                          key={line.key}
                          line={line}
                          actions={getCommitLineActions({
                            entries: line.entryIds.length,
                            committed: committedIds.length,
                            lockedReason: lineLockedReason,
                          })}
                          onAction={() =>
                            markLineNotCommitted(line, committedIds)
                          }
                          alwaysLive={narrow}
                          names={describeLineNames(
                            line,
                            nameSource,
                            projects,
                            plugins,
                          )}
                          projectColor={project?.color}
                          projectIcon={project?.icon}
                        />
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>
          </div>
        )}
      </section>

      <AlertDialog open={paceCheckOpen} onOpenChange={setPaceCheckOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {paceCheck?.status === "over"
                ? "Submit a week over pace?"
                : "Submit a week under pace?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {paceCheck
                ? `You logged ${formatHours(paceCheck.loggedHours)} of the ${formatHours(paceCheck.expectedHours)} expected by now.`
                : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Review</AlertDialogCancel>
            <AlertDialogAction onClick={() => lockWeek(true)}>
              Submit anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
