import {
  RiAddLine as AddedIcon,
  RiPencilLine as UpdatedIcon,
  RiSubtractLine as DeletedIcon,
} from "@remixicon/react";
import { DisabledReason } from "@/components/disabled-reason";
import { Checkbox } from "@/components/ui/checkbox";
import { Chip } from "@/components/ui/chip";
import { Value } from "@/components/ui/value";
import type { LocalProject } from "@/domain/local-state";
import {
  getMappedTaskName,
  type TaskPropertyPlugin,
} from "@/domain/projects/plugin-properties";
import {
  formatChangedClockDurations,
  formatClockDuration,
} from "@/domain/time/duration";
import {
  countTimesheetChanges,
  describeTimesheetCommitValues,
  type TimesheetChange,
  type TimesheetChangeKind,
  type TimesheetCommitValues,
} from "@/domain/time/timesheet-commit";
import { cn } from "@/lib/utils";

export const CHANGE_KIND_LABELS: Record<TimesheetChangeKind, string> = {
  added: "Added",
  updated: "Updated",
  deleted: "Deleted",
};

const CHANGE_KIND_ICONS = {
  added: AddedIcon,
  updated: UpdatedIcon,
  deleted: DeletedIcon,
} satisfies Record<TimesheetChangeKind, unknown>;

function dateAtNoon(localDate: string) {
  return new Date(`${localDate}T12:00:00`);
}

/** "Tue 6". Intl orders weekday and day as "6 Tue" in en-US. */
export function formatShortDay(localDate: string) {
  const date = dateAtNoon(localDate);
  const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short" }).format(
    date,
  );
  return `${weekday} ${date.getDate()}`;
}

/** One side of a change, as the row shows it. */
interface ChangeSide {
  day: string;
  project: string;
  task: string;
  /** The names plugins' tools know the task by, when they differ from it. */
  mappedTasks: string[];
  hours: string;
  note: string;
}

const NO_NOTE = "No note";

function describeSide(
  projects: readonly LocalProject[],
  taskPropertyPlugins: readonly TaskPropertyPlugin[],
  values: TimesheetCommitValues | undefined,
): ChangeSide | undefined {
  if (!values) return undefined;
  const names = describeTimesheetCommitValues(projects, values);
  const task = projects
    .find((project) => project._id === values.projectId)
    ?.tasks.find((candidate) => candidate._id === values.taskId);
  return {
    day: formatShortDay(values.localDate),
    project: names.projectName ?? "No project",
    task: names.taskName ?? "No task",
    mappedTasks: task
      ? [
          ...new Set(
            taskPropertyPlugins.flatMap(
              (plugin) => getMappedTaskName(task, plugin) ?? [],
            ),
          ),
        ]
      : [],
    hours: formatClockDuration(values.durationMs),
    note: values.note?.trim() || NO_NOTE,
  };
}

/** A value of the change, as "old → new" when the committed copy differs. */
function ChangeValue({
  before,
  after,
  className,
}: {
  before?: string;
  after?: string;
  className?: string;
}) {
  if (before === undefined || after === undefined || before === after) {
    return <span className={className}>{after ?? before}</span>;
  }
  return (
    <span className={className}>
      <span className="commit-change-old">{before}</span> → {after}
    </span>
  );
}

const WAITING_REASON =
  "The task is Not known yet. Choose what it commits as to include this change.";
const NON_WORKING_DAY_REASON =
  "The day is a non-working day. Move the entry to a working day to include this change.";

function CommitChangeRow({
  change,
  projects,
  taskPropertyPlugins,
  checked,
  onCheckedChange,
}: {
  change: TimesheetChange;
  projects: readonly LocalProject[];
  taskPropertyPlugins: readonly TaskPropertyPlugin[];
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const before = describeSide(
    projects,
    taskPropertyPlugins,
    change.kind === "added" ? undefined : change.committed,
  );
  const after = describeSide(
    projects,
    taskPropertyPlugins,
    change.kind === "deleted" ? undefined : change.current,
  );
  // An updated duration that rounds to the same h:mm shows seconds, so the row
  // always shows what changed.
  if (before && after && change.kind === "updated") {
    const hours = formatChangedClockDurations(
      change.committed.durationMs,
      change.current.durationMs,
    );
    before.hours = hours.before;
    after.hours = hours.after;
  }
  const shown = (after ?? before)!;
  const label = CHANGE_KIND_LABELS[change.kind];
  const title = `${shown.project} · ${shown.task}, ${shown.day}`;
  const Icon = CHANGE_KIND_ICONS[change.kind];
  // A Not known yet task has no name to commit as yet, and time on a
  // non-working day never goes to the timesheet, so their changes stay out
  // until the user fixes the entry.
  const waiting = change.kind !== "deleted" && change.waiting === true;
  const nonWorkingDay =
    change.kind !== "deleted" && change.nonWorkingDay === true;
  const held = waiting || nonWorkingDay;
  // Marked as not committed with no value changed: the row has no "old → new",
  // so the chip says why it is listed.
  const markedOnly =
    change.kind === "updated" && change.changedFields.length === 0;

  return (
    <li
      aria-label={`${label}: ${title}`}
      className={cn(
        "commit-change",
        `is-${change.kind}`,
        (!checked || held) && "is-excluded",
        // The note names the work, so it leads; without one, the task does.
        (after?.note ?? before?.note) === NO_NOTE && "has-no-note",
      )}
    >
      {/* A disabled checkbox takes no focus, so the wrapper says why. */}
      <DisabledReason
        label={`Include ${label.toLowerCase()} change: ${title}`}
        reason={
          waiting
            ? WAITING_REASON
            : nonWorkingDay
              ? NON_WORKING_DAY_REASON
              : undefined
        }
        className="inline-flex"
      >
        <Checkbox
          checked={checked && !held}
          disabled={held}
          aria-label={`Include ${label.toLowerCase()} change: ${title}`}
          onCheckedChange={(next) => onCheckedChange(next)}
        />
      </DisabledReason>
      <Icon role="img" aria-label={label} className="commit-change-symbol" />
      <ChangeValue
        className="commit-change-day"
        before={before?.day}
        after={after?.day}
      />
      <span className="commit-change-work">
        <ChangeValue before={before?.project} after={after?.project} />
        {/* " · " joins a project and its task in every row; " / " is the
            breadcrumb's (council round 25). */}
        <span aria-hidden className="commit-change-sep">
          ·
        </span>
        <ChangeValue before={before?.task} after={after?.task} />
        {/* "as", not an arrow: an arrow in this row means a changed value. */}
        {shown.mappedTasks.map((name) => (
          <span key={name} className="commit-change-mapping">
            as {name}
          </span>
        ))}
        {waiting ? <Chip tone="warning">Not known yet</Chip> : null}
        {nonWorkingDay ? <Chip tone="warning">Non-working day</Chip> : null}
      </span>
      <Value className="commit-change-hours">
        <ChangeValue before={before?.hours} after={after?.hours} />
      </Value>
      {/* The chip follows the note, whose wide track keeps it whole; a long
          note gives way first. */}
      <span className="commit-change-note">
        <ChangeValue
          className="commit-change-note-text"
          before={before?.note}
          after={after?.note}
        />
        {markedOnly ? <Chip>Marked not committed</Chip> : null}
      </span>
    </li>
  );
}

const CHANGE_KINDS: TimesheetChangeKind[] = ["added", "updated", "deleted"];

/**
 * How many changes of each kind the week has, as a diff stat: the kind's
 * symbol and color from the rows, then its count. A kind with none is left
 * out, and nothing shows when there are no changes.
 */
export function CommitChangeStat({ changes }: { changes: TimesheetChange[] }) {
  const counts = countTimesheetChanges(changes);
  const kinds = CHANGE_KINDS.filter((kind) => counts[kind] > 0);
  if (kinds.length === 0) return null;
  const label = kinds
    .map((kind) => `${counts[kind]} ${CHANGE_KIND_LABELS[kind].toLowerCase()}`)
    .join(", ");
  return (
    <span role="img" aria-label={label} className="commit-change-stat">
      {kinds.map((kind) => {
        const Icon = CHANGE_KIND_ICONS[kind];
        return (
          <Value key={kind} className={cn("commit-change-count", `is-${kind}`)}>
            <Icon aria-hidden className="commit-change-symbol" />
            {counts[kind]}
          </Value>
        );
      })}
    </span>
  );
}

/**
 * The week's changes since its last commit, one row each, with its kind's
 * symbol and color and a checkbox. Unchecked changes stay out of the commit,
 * and so do changes on a Not known yet task, whose checkbox is locked. An
 * updated change that was only marked as not committed shows a chip saying so.
 */
export function CommitChangeList({
  changes,
  projects,
  taskPropertyPlugins,
  uncheckedIds,
  onCheckedChange,
}: {
  changes: TimesheetChange[];
  /** Every project, archived ones too, so a deleted entry keeps its names. */
  projects: readonly LocalProject[];
  /** Active plugins that add task properties, for "as 07 Run". */
  taskPropertyPlugins: readonly TaskPropertyPlugin[];
  uncheckedIds: ReadonlySet<string>;
  onCheckedChange: (entryId: string, checked: boolean) => void;
}) {
  if (changes.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">Everything is committed.</p>
    );
  }

  return (
    <ul aria-label="Changes" className="commit-changes">
      {changes.map((change) => (
        <CommitChangeRow
          key={change.entryId}
          change={change}
          projects={projects}
          taskPropertyPlugins={taskPropertyPlugins}
          checked={!uncheckedIds.has(change.entryId)}
          onCheckedChange={(checked) =>
            onCheckedChange(change.entryId, checked)
          }
        />
      ))}
    </ul>
  );
}
