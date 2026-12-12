import {
  useEffect,
  useId,
  useRef,
  type ElementType,
  type KeyboardEvent,
} from "react";
import {
  RiCloseLine as X,
  RiMoneyDollarCircleLine as BillableIcon,
} from "@remixicon/react";
import {
  DraftConflictNotice,
  type DraftConflictView,
} from "@/components/draft-conflict-notice";
import { TooltipButton } from "@/components/tooltip-button";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ToggleChip } from "@/components/ui/toggle-chip";
import { InlineFigure, InlineFigures } from "@/components/ui/inline-figures";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldWarning,
} from "@/components/ui/field";
import { getDuplicateTaskNameWarning } from "@/domain/projects/project-names";
import {
  formatCompactDuration,
  formatDurationHoursInput,
  parseHoursInput,
} from "@/domain/time/duration";
import type { LocalProject } from "@/domain/local-state";
import type { TaskPropertyPlugin } from "@/domain/projects/plugin-properties";
import { PinnedSlotField } from "@/features/projects/pinned-slot";
import {
  LockHint,
  SourceValueControl,
} from "@/features/projects/project-source-ui";
import { isBudgetChangedFromSource } from "@/features/projects/project-task-editor";
import { sourceNameOf } from "@/domain/projects/source-link";
import type {
  ProjectTaskEditorFields,
  ProjectTaskEditorState,
} from "@/features/projects/project-task-editor";
import { TaskPropertyFields } from "@/features/projects/task-property-fields";
import { TaskTimeSyncTargetFields } from "@/features/projects/time-sync-target-row";
import type { ActiveTimeSyncConnection } from "@/lib/time-sync";
import { cn } from "@/lib/utils";

/** Typed hours as figures show them ("120h", "-1h30"), or null if they aren't. */
function formatBudgetFigure(value: string) {
  const text = value.trim();
  const negative = text.startsWith("-");
  const ms = parseHoursInput(text.replace(/^[-+]/, ""));
  return ms === null
    ? null
    : `${negative ? "-" : ""}${formatCompactDuration(ms)}`;
}

/**
 * The form for creating and editing a task: name, billable, budget, adjustment,
 * the pinned slot, and a section per active plugin that adds task properties.
 * It follows the entry editor's rules. Save: the Save button, Enter in a text field,
 * or Cmd/Ctrl+Enter anywhere in the form. Escape closes it through `onDismiss`,
 * which keeps the draft; Cancel or × discard it through `onClose`.
 *
 * The host owns the draft, so the side panel and the narrow-view dialog can swap
 * mid-edit without losing it.
 */
export function ProjectTaskEditorForm({
  fields,
  editor,
  showNameError,
  projectName,
  taskId,
  trackedMs,
  taskPropertyPlugins = [],
  otherTaskNames = [],
  projectLocalOnly = false,
  project,
  sourceLock,
  sourceBudget,
  sourceHours,
  timeSync,
  onFieldsChange,
  onSave,
  onClose,
  onDismiss,
  titleAs: Title = "h2",
  className,
  createMore,
  conflicts = [],
  onKeepMine,
  onUseTheirs,
}: {
  fields: ProjectTaskEditorFields;
  editor: ProjectTaskEditorState;
  /** A new task hides "Enter a task name." until Save or a switch is blocked by it. */
  showNameError: boolean;
  projectName: string;
  /** The saved task. Absent for a new task. */
  taskId?: string;
  /** Time logged on a saved task. Absent for a new task. */
  trackedMs?: number;
  /** Active plugins that add task properties, each shown as a section. */
  taskPropertyPlugins?: TaskPropertyPlugin[];
  /** The names of the project's other active tasks, offered by a property that names a task. */
  otherTaskNames?: string[];
  /** The project is Local only, so the plugin sections show no Commits as choice. */
  projectLocalOnly?: boolean;
  /** The task's project, where Another task… can create the task it maps to. */
  project?: Pick<LocalProject, "_id" | "tasks" | "team">;
  /**
   * Present when the task's project source sets its name and billable: they
   * read as the source's, with a lock naming it by `label`. The budget can
   * change (`sourceBudget`); adjustment, the pinned slot and Commits as stay
   * the user's.
   */
  sourceLock?: { label: string | undefined };
  /**
   * Present when the task's project source sets its budget: the source's
   * budget, which the user may change. A link follows the field, then a
   * revert once the typed budget differs (#816).
   */
  sourceBudget?: { label: string | undefined; budgetMs: number | undefined };
  /**
   * Present when the source gives the task's worked hours: the source's
   * figure for everyone, and the user's time on the task it can't have yet.
   * The task's row reads their sum with the adjustment against the budget.
   */
  sourceHours?: {
    label: string | undefined;
    sourceMs: number;
    notCountedMs: number;
  };
  /**
   * The active time sync connections, with the task's project and every
   * project: a field set per connection that doesn't manage the project
   * says where the task's time goes (#1100).
   */
  timeSync?: {
    project: LocalProject;
    projects: readonly LocalProject[];
    connections: readonly ActiveTimeSyncConnection[];
  };
  onFieldsChange: (patch: Partial<ProjectTaskEditorFields>) => void;
  onSave: () => void;
  /** Cancel and ×: the draft is discarded. */
  onClose: () => void;
  /** Escape: the host keeps the draft. Without it, Escape is `onClose`. */
  onDismiss?: () => void;
  /** A dialog host passes its title component so the heading labels the dialog. */
  titleAs?: ElementType;
  className?: string;
  /**
   * Create more, shown on a new task: on, Create keeps the composer open
   * with a blank task, as Linear's.
   */
  createMore?: {
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
  };
  /**
   * Fields of a kept draft that the saved task changed too. Save waits for
   * each to be settled (`DraftConflictNotice`).
   */
  conflicts?: readonly DraftConflictView[];
  onKeepMine?: (id: string) => void;
  onUseTheirs?: (id: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const lockId = useId();
  const nameError = showNameError || !editor.isNew ? editor.nameError : null;

  useEffect(() => {
    rootRef.current
      ?.querySelector<HTMLInputElement>("input:not([readonly])")
      ?.focus();
  }, []);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented) {
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      (onDismiss ?? onClose)();
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      onSave();
    }
  }

  function saveOnEnter(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) {
      return;
    }
    event.preventDefault();
    onSave();
  }

  return (
    <div
      ref={rootRef}
      className={cn("composer-root flex flex-col gap-4", className)}
      onKeyDown={handleKeyDown}
    >
      <header className="flex min-w-0 flex-col gap-0.5 pe-20">
        {/* No "New task" line: the project it belongs to opens the
              composer (forms council round 15). */}
        <Title className="sr-only">
          {editor.isNew ? "New task" : "Edit task"}
        </Title>
        <span className="truncate text-xs text-muted-foreground">
          {projectName}
        </span>
      </header>
      <TooltipButton
        label="Close"
        render={
          <Button
            variant="ghost"
            size="icon"
            className="composer-actions"
            onClick={onClose}
          />
        }
      >
        <X />
      </TooltipButton>

      <DraftConflictNotice
        conflicts={conflicts}
        onKeepMine={(id) => onKeepMine?.(id)}
        onUseTheirs={(id) => onUseTheirs?.(id)}
      />

      {/* A composer, as the backlog editor's: the name to write in, then
          the task's properties as chips (forms council round 6). */}
      <FieldGroup className="composer gap-3">
        <Field data-invalid={Boolean(nameError)}>
          <FieldLabel htmlFor="project-task-editor-name" className="sr-only">
            Name
          </FieldLabel>
          <span className="flex min-w-0 items-center gap-2">
            <input
              id="project-task-editor-name"
              className="composer-title min-w-0"
              autoComplete="off"
              value={fields.name}
              placeholder="Task name"
              readOnly={Boolean(sourceLock)}
              aria-describedby={sourceLock ? `${lockId}-name` : undefined}
              aria-invalid={Boolean(nameError)}
              onChange={(event) => onFieldsChange({ name: event.target.value })}
              onKeyDown={saveOnEnter}
            />
            {sourceLock ? (
              <LockHint label={sourceLock.label} id={`${lockId}-name`} />
            ) : null}
          </span>
          {nameError ? <span className="field-error">{nameError}</span> : null}
          {sourceLock ? null : (
            <FieldWarning>
              {getDuplicateTaskNameWarning(
                projectName,
                project?.tasks ?? [],
                fields.name,
                taskId,
              )}
            </FieldWarning>
          )}
        </Field>
        {/* Budget and adjustment are one sentence under the name, typed in
            place, as a backlog item's estimates (forms council round 13). */}
        <InlineFigures aria-label="Budget">
          <InlineFigure
            id="project-task-editor-budget"
            label="budget"
            value={fields.budget}
            onChange={(budget) => onFieldsChange({ budget })}
            format={formatBudgetFigure}
            invalid={Boolean(editor.budgetError)}
            onKeyDown={saveOnEnter}
            describedBy={
              [
                sourceBudget ? `${lockId}-budget` : undefined,
                editor.budgetError
                  ? "project-task-editor-budget-error"
                  : undefined,
              ]
                .filter(Boolean)
                .join(" ") || undefined
            }
            trailing={
              sourceBudget ? (
                <SourceValueControl
                  label={sourceBudget.label}
                  id={`${lockId}-budget`}
                  sourceValue={
                    sourceBudget.budgetMs === undefined
                      ? "no budget"
                      : formatCompactDuration(sourceBudget.budgetMs)
                  }
                  changed={isBudgetChangedFromSource(
                    fields.budget,
                    sourceBudget.budgetMs,
                  )}
                  onRevert={() => {
                    onFieldsChange({
                      budget:
                        sourceBudget.budgetMs === undefined
                          ? ""
                          : formatDurationHoursInput(sourceBudget.budgetMs),
                    });
                    // The revert button goes once the value is the
                    // source's, so the budget keeps the focus.
                    document
                      .getElementById("project-task-editor-budget")
                      ?.focus();
                  }}
                />
              ) : undefined
            }
          />
          <InlineFigure
            id="project-task-editor-adjustment"
            label="adjustment"
            value={fields.adjustment}
            onChange={(adjustment) => onFieldsChange({ adjustment })}
            format={formatBudgetFigure}
            invalid={Boolean(editor.adjustmentError)}
            onKeyDown={saveOnEnter}
            describedBy={
              editor.adjustmentError
                ? "project-task-editor-adjustment-error"
                : undefined
            }
          />
        </InlineFigures>
        <div className="composer-chips" role="group" aria-label="Properties">
          <ToggleChip
            id="project-task-editor-billable"
            checked={fields.billable}
            onCheckedChange={(billable) => {
              if (!sourceLock) onFieldsChange({ billable });
            }}
            aria-disabled={sourceLock ? true : undefined}
            aria-describedby={sourceLock ? `${lockId}-billable` : undefined}
            className={sourceLock ? "cursor-not-allowed opacity-70" : undefined}
            icon={<BillableIcon aria-hidden className="size-3.5" />}
          >
            Billable
            {sourceLock ? (
              <LockHint label={sourceLock.label} id={`${lockId}-billable`} />
            ) : null}
          </ToggleChip>
          <PinnedSlotField
            taskName={fields.name}
            taskId={taskId}
            slot={fields.pinnedSlot}
            onChange={(pinnedSlot) => onFieldsChange({ pinnedSlot })}
          />
        </div>
        {editor.budgetError ? (
          <span id="project-task-editor-budget-error" className="field-error">
            Budget: {editor.budgetError}
          </span>
        ) : null}
        {editor.adjustmentError ? (
          <span
            id="project-task-editor-adjustment-error"
            className="field-error"
          >
            Adjustment: {editor.adjustmentError}
          </span>
        ) : null}
        <TaskPropertyFields
          plugins={taskPropertyPlugins}
          taskName={fields.name}
          otherTaskNames={otherTaskNames}
          pluginProperties={fields.pluginProperties}
          commitAs={fields.commitAs}
          choosingAnotherTask={fields.choosingAnotherTask}
          commitsAsError={editor.commitsAsError}
          projectLocalOnly={projectLocalOnly}
          project={project}
          editorSession={taskId ?? "new"}
          onChange={onFieldsChange}
        />
        {timeSync ? (
          <TaskTimeSyncTargetFields
            project={timeSync.project}
            projects={timeSync.projects}
            connections={timeSync.connections}
            overrides={fields.timeSyncTargets}
            onChange={(timeSyncTargets) => onFieldsChange({ timeSyncTargets })}
          />
        ) : null}
        {trackedMs !== undefined ? (
          <p className="text-xs text-muted-foreground">
            Tracked{" "}
            <span className="font-mono text-foreground">
              {formatDurationHoursInput(trackedMs)}
            </span>
          </p>
        ) : null}
        {sourceHours ? (
          <p className="text-xs text-muted-foreground">
            {sourceNameOf(sourceHours.label, true)} counts{" "}
            <span className="font-mono text-foreground">
              {formatDurationHoursInput(sourceHours.sourceMs)}
            </span>{" "}
            for everyone · Not counted yet{" "}
            <span className="font-mono text-foreground">
              {/* One minus sign (U+2212), as the budget card writes it. */}
              {sourceHours.notCountedMs < 0 &&
              formatDurationHoursInput(-sourceHours.notCountedMs) !== "0:00"
                ? "\u2212"
                : ""}
              {formatDurationHoursInput(Math.abs(sourceHours.notCountedMs))}
            </span>
          </p>
        ) : null}
      </FieldGroup>

      <footer className="flex flex-wrap items-center justify-end gap-2">
        {editor.isNew && createMore ? (
          <label className="mr-auto flex items-center gap-2 text-xs text-muted-foreground">
            <Switch
              checked={createMore.checked}
              onCheckedChange={createMore.onCheckedChange}
            />
            Create more
          </label>
        ) : null}
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="button"
          disabled={!editor.canSave || conflicts.length > 0}
          onClick={onSave}
        >
          {editor.isNew ? "Create task" : "Save"}
        </Button>
      </footer>
    </div>
  );
}
