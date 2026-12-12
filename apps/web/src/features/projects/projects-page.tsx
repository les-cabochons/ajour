import { RepositoryFoldersSection } from "./repository-folders-section";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  RiAddLine as Plus,
  RiDownloadLine as Download,
  RiFileTransferLine as FileTransfer,
  RiMoreLine as More,
} from "@remixicon/react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { SettingsLink } from "@/features/settings/settings-link";
import { MessagePanel } from "@/components/app-surface";
import { PageHeader } from "@/components/page-header";
import { SectionHeading } from "@/components/section-heading";
import {
  ObjectActionsButton,
  ObjectContextMenu,
} from "@/components/object-actions-menu";
import { SidePanel } from "@/components/side-panel";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Figure, FigureRow, Value } from "@/components/ui/value";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatClockDuration } from "@/domain/time/duration";
import {
  getProjectActions,
  getTaskActions,
  getTaskSelectionActions,
  type ProjectActionId,
  type TaskActionId,
} from "@/domain/actions/object-actions";
import {
  EMPTY_ENTRY_SELECTION,
  keepShownEntries,
  selectEntryOnClick,
  type EntrySelection,
} from "@/domain/time/entry-selection";
import {
  formatProjectTaskConsumedBadge,
  getProjectTaskConsumedTone,
  getProjectTaskTrackedWithAdjustmentMs,
  getTaskBudgetMs,
  type ProjectTaskConsumedTone,
} from "@/domain/projects/task-budget";
import { isTaskAssignedToUser } from "@/domain/projects/task-assignment";
import { AssignedToYouMark } from "@/features/projects/assigned-to-you-mark";
import {
  getProjectTaskBillableValueLabel,
  isProjectTaskBillable,
} from "@/features/projects/project-task-options";
import {
  getLocalProjectDisplayName,
  type LocalAppState,
  type LocalProject,
  type LocalProjectSource,
  type LocalProjectTask,
  type LocalTimesheetEntry,
  type PinnedTaskSlot,
} from "@/domain/local-state";
import {
  formatRestoreRefusal,
  isManagedProject,
  isSourceTask,
} from "@/domain/projects/project-transitions";
import {
  getProjectSourceLabel,
  sourceNameOf,
} from "@/domain/projects/source-link";
import {
  getProjectEntryDays,
  PROJECT_ENTRY_PAGE_SIZE,
} from "@/domain/projects/project-entry-days";
import {
  PinnedSlotBadge,
  PinnedSlotDialog,
} from "@/features/projects/pinned-slot";
import { ProjectFormDialog } from "@/features/projects/project-form-dialog";
import { ProjectBudgetCard } from "@/features/projects/project-budget-card";
import {
  budgetEntries as budgetEntriesOf,
  sourceTaskUsage,
  type SourceTaskUsage,
} from "@/domain/projects/project-budget";
import {
  ProjectPropertiesCard,
  ProjectTitle,
} from "@/features/projects/project-properties";
import { SharedProjectMark } from "@/features/projects/project-team-ui";
import {
  ManagedProjectMark,
  ManagedProjectTitleMark,
} from "@/features/projects/project-source-ui";
import { useProjectSourceSync } from "@/features/projects/use-project-source-sync";
import type { ProjectFormValues } from "@/features/projects/project-form";
import {
  commitProjectTaskDraft,
  createProjectTaskEditorFields,
  evaluateProjectTaskEditor,
  type ProjectTaskEditorFields,
  type ProjectTaskEditorState,
  type ProjectTaskValues,
} from "@/features/projects/project-task-editor";
import { ProjectTaskEditorForm } from "@/features/projects/project-task-editor-form";
import { describeTaskTimeSyncOverrides } from "@/features/projects/time-sync-target-row";
import { useActiveTimeSyncConnections } from "@/lib/use-active-time-sync-connections";
import { useTaskPropertyPlugins } from "@/features/projects/commits-as";
import { TaskMappingHints } from "@/features/projects/task-property-fields";
import type { TaskPropertyPlugin } from "@/domain/projects/plugin-properties";
import { recordsEqual } from "@/domain/records-equal";
import { offerUndo } from "@/features/feedback/undo-toast";
import {
  describeTaskConflicts,
  getTaskDraftConflicts,
  reconcileTaskDraft,
  resumeTaskDraft,
  settleTaskConflict,
  type KeptTaskDraft,
} from "@/features/projects/project-task-draft";
import {
  dropComposerDraft,
  getComposerDraft,
  keepComposerDraft,
} from "@/lib/composer-drafts";
import {
  MergeTaskDialog,
  TaskMergeSuggestionRow,
  useTaskMergeSuggestionRows,
} from "@/features/projects/task-merge-ui";
import { showToast } from "@/components/ui/toast";
import { isDateLocked } from "@/domain/time/locked-weeks";
import { useActionRequest } from "@/lib/action-request";
import { FOCUS_ATTRIBUTES } from "@/lib/focused-object";
import {
  handleItemKeyDown,
  PROJECT_ACTION_KEYS,
  TASK_ACTION_KEYS,
} from "@/lib/item-keys";
import { useCurrentTeam } from "@/lib/session";
import { useLocalState } from "@/lib/local-hooks";
import {
  setProjectFavorite,
  setTaskFavorite,
} from "@/features/projects/favorites";
import { localStore } from "@/lib/local-store";
import { withEventAttribution } from "@/lib/wide-events";
import {
  createSharedTableDragPointerSession,
  getSharedTableDropOrder,
  getSharedTableDragOverlayTransform,
  getSharedTableDragRowShift,
  getCollapsedRowsHeightAbove,
  getSharedTableDragTargetIndex,
  getSharedTableStepOrder,
  setSharedTableDragDocumentState,
  SHARED_TABLE_DRAG_CLICK_SUPPRESSION_MS,
  type SharedTableDragPointerSession,
} from "@/lib/table-drag";
import { ProjectIcon } from "@/lib/project-icons";
import { openNewEntryEditor } from "@/features/time/new-entry-request";
import { useIsNarrowView } from "@/lib/use-narrow-view";
import { addDaysIsoDate, cn, startOfWeekIsoDate } from "@/lib/utils";

type ProjectMetrics = {
  durationMs: number;
  entryCount: number;
};

type TaskMetricsByProject = Map<string, Map<string, ProjectMetrics>>;

type ProjectModalState =
  { mode: "create" } | { mode: "edit"; projectId: string };

/** The task open in the editor and its unsaved draft. */
type TaskEditorSession = {
  projectId: string;
  /** The saved task being edited. Absent for a new task. */
  taskId?: string;
  fields: ProjectTaskEditorFields;
  /** The task's fields when the draft started, to tell what changed since. */
  base: ProjectTaskEditorFields;
  /**
   * The task's slot when the panel opened. Save writes the slot only if the
   * draft changed it, so a slot moved from a menu meanwhile is not undone.
   */
  openedPinnedSlot: PinnedTaskSlot | undefined;
  /** Set once Save or a switch was blocked, so a missing name shows its error. */
  showErrors: boolean;
  /** Tasks created in a row with Create more, so the composer starts over. */
  createdInRow?: number;
};

/** The task whose Assign shortcut… picker is open, from its row menu or the palette. */
type ShortcutRequest = { projectId: string; task: LocalProjectTask };
type MergeRequest = { projectId: string; taskId: string };

type ProjectTaskFilter = "active" | "archived";

const projectTaskToneClassName: Record<ProjectTaskConsumedTone, string> = {
  default: "",
  success: "is-success",
  warning: "is-warning",
  danger: "is-danger",
  "danger-strong": "is-danger-strong",
};

function getProjectDisplayName(project: LocalProject) {
  return getLocalProjectDisplayName(project);
}

type TaskDragState = {
  taskId: string;
  pointerId: number;
  originIndex: number;
  targetIndex: number;
  pointerX: number;
  pointerY: number;
  offsetX: number;
  offsetY: number;
  originLeft: number;
  minTop: number;
  width: number;
  height: number;
  /** The height of the suggestion rows the drag hides above this task. */
  collapsedAboveY: number;
};

type ProjectDragState = {
  projectId: string;
  pointerId: number;
  originIndex: number;
  targetIndex: number;
  pointerX: number;
  pointerY: number;
  offsetX: number;
  offsetY: number;
  originLeft: number;
  minTop: number;
  width: number;
  height: number;
};

/** A managed project's source task figures, by task ID. See `sourceTaskUsage`. */
type SourceUsage = Map<string, SourceTaskUsage>;

/**
 * What a task has used against its budget, before the user's adjustment: for
 * a task its source gives worked hours for, the source's figure for everyone
 * plus the user's time it can't have yet; for any other, the time logged in
 * Ajour.
 */
function getTaskUsedMs(
  task: LocalProjectTask,
  taskMetrics: Map<string, ProjectMetrics>,
  sourceUsage: SourceUsage | undefined,
) {
  const fromSource = sourceUsage?.get(task._id);
  return fromSource
    ? fromSource.sourceMs + fromSource.notCountedMs
    : (taskMetrics.get(task._id)?.durationMs ?? 0);
}

/** A project's budget: the sum of its active tasks' budgets, and what they consumed. */
function getProjectBudget(
  project: LocalProject,
  taskMetrics: Map<string, ProjectMetrics>,
  sourceUsage?: SourceUsage,
) {
  let budgetMs = 0;
  let consumedMs = 0;
  for (const task of project.tasks) {
    if (task.status !== "active") continue;
    const taskBudget = getTaskBudgetMs(task);
    if (!taskBudget) continue;
    budgetMs += taskBudget;
    consumedMs += Math.max(
      0,
      getProjectTaskTrackedWithAdjustmentMs({
        budgetMs: taskBudget,
        trackedMs: getTaskUsedMs(task, taskMetrics, sourceUsage),
        adjustmentMs: task.adjustmentMs,
      }),
    );
  }
  return { budgetMs, consumedMs };
}

/** The bar's tone for a consumed share of a budget. */
function budgetTone(ratio: number) {
  if (ratio > 1) return "is-danger";
  if (ratio >= 0.8) return "is-warning";
  return "";
}

function BudgetBar({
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

/** "-1:30" for a negative adjustment that outweighs the tracked time. */
function formatSignedClock(durationMs: number) {
  return durationMs < 0
    ? `-${formatClockDuration(-durationMs)}`
    : formatClockDuration(durationMs);
}

function formatEntryDay(localDate: string) {
  return new Date(`${localDate}T12:00:00`).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

function taskSummary(project: LocalProject) {
  const active = project.tasks.filter(
    (task) => task.status === "active",
  ).length;
  const archived = project.tasks.length - active;

  return { active, archived };
}

function isTaskDragBlockedTarget(target: EventTarget | null) {
  return target instanceof HTMLElement
    ? Boolean(
        target.closest(
          "button, input, textarea, select, option, a, [data-no-task-drag='true']",
        ),
      )
    : false;
}

function isProjectDragBlockedTarget(target: EventTarget | null) {
  return target instanceof HTMLElement
    ? Boolean(
        target.closest(
          "button, input, textarea, select, option, [data-no-project-drag='true']",
        ),
      )
    : false;
}

/* ── Project detail content ───────────────────────────────────────── */

/**
 * The Projects page: a row per project with its code, task count, this week's
 * hours and budget. Active projects reorder by dragging; the archive is the
 * same list under the Archived filter.
 */
function ProjectsList({
  projects,
  projectSources,
  archived,
  weekMsByProject,
  taskMetricsByProject,
  sourceUsageByProject,
  dragState,
  pressedProjectId,
  canReorder,
  rowRefs,
  onPointerDown,
  onOpen,
  onProjectAction,
  onReorder,
  onNewProject,
}: {
  projects: LocalProject[];
  /** The project source records, which name a managed project's source. */
  projectSources: LocalAppState["projectSources"];
  archived: boolean;
  weekMsByProject: Map<string, number>;
  taskMetricsByProject: TaskMetricsByProject;
  /** Each managed project's source task figures, so its budget counts everyone's hours. */
  sourceUsageByProject: Map<string, SourceUsage>;
  dragState: ProjectDragState | null;
  pressedProjectId: string | null;
  canReorder: boolean;
  rowRefs: React.MutableRefObject<Map<string, HTMLTableRowElement>>;
  onPointerDown: (
    projectId: string,
    event: React.PointerEvent<HTMLTableRowElement>,
  ) => void;
  onOpen: (projectId: string) => void;
  onProjectAction: (project: LocalProject, actionId: ProjectActionId) => void;
  onReorder: (projectId: string, step: -1 | 1) => void;
  onNewProject: () => void;
}) {
  return (
    <div className="project-list">
      <div className="project-list-filterbar">
        <div
          className="toggle-group project-task-filter-tabs"
          role="tablist"
          aria-label="Filter projects"
        >
          <Link
            to="/projects"
            role="tab"
            aria-selected={!archived}
            className={cn("toggle-item", !archived && "toggle-item-active")}
          >
            Active
          </Link>
          <Link
            to="/projects/archive"
            role="tab"
            aria-selected={archived}
            className={cn("toggle-item", archived && "toggle-item-active")}
          >
            Archived
          </Link>
        </div>
        {/* Wide windows keep import and export as a settings page. */}
        <Link
          to="/settings/projects"
          className="project-list-link desktop:hidden"
        >
          <FileTransfer data-icon="inline-start" />
          Import and export
        </Link>
      </div>
      {projects.length === 0 ? (
        <Empty align="start" className="project-list-empty">
          <EmptyHeader>
            <EmptyTitle>
              {archived ? "No archived projects" : "No projects yet"}
            </EmptyTitle>
            <EmptyDescription>
              {archived
                ? "Archived projects will appear here."
                : "Create your first project."}
            </EmptyDescription>
          </EmptyHeader>
          {archived ? null : (
            <EmptyContent>
              <Button type="button" variant="outline" onClick={onNewProject}>
                <Plus data-icon="inline-start" />
                New project
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <table
          className={cn(
            "project-list-table",
            dragState && "is-project-dragging",
          )}
        >
          <thead>
            <tr className="project-list-head">
              <th scope="col">Project</th>
              <th scope="col" className="project-list-col-tasks">
                Tasks
              </th>
              <th scope="col" className="project-list-col-week">
                This week
              </th>
              <th scope="col" className="project-list-col-budget">
                Budget
              </th>
              <th scope="col" className="project-list-col-actions">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {projects.map((project, index) => {
              const actions = getProjectActions(project);
              const onAction = (actionId: ProjectActionId) =>
                onProjectAction(project, actionId);
              const name = getProjectDisplayName(project);
              const taskMetrics =
                taskMetricsByProject.get(project._id) ?? new Map();
              const budget = getProjectBudget(
                project,
                taskMetrics,
                sourceUsageByProject.get(project._id),
              );
              const activeTasks = project.tasks.filter(
                (task) => task.status === "active",
              ).length;
              const isDragged = dragState?.projectId === project._id;
              const rowShift =
                !archived && dragState
                  ? getSharedTableDragRowShift({
                      itemIndex: index,
                      originIndex: dragState.originIndex,
                      targetIndex: dragState.targetIndex,
                      rowHeight: dragState.height,
                    })
                  : 0;

              return (
                <ObjectContextMenu
                  key={project._id}
                  actions={actions}
                  keys={PROJECT_ACTION_KEYS}
                  onAction={onAction}
                  render={
                    <tr
                      ref={(node) => {
                        if (node) {
                          rowRefs.current.set(project._id, node);
                          return;
                        }
                        rowRefs.current.delete(project._id);
                      }}
                      className={cn(
                        "project-task-row project-list-row",
                        !archived && canReorder && "is-reorderable",
                        pressedProjectId === project._id && "is-pressing",
                        rowShift !== 0 && "is-shifting",
                        isDragged && "is-drag-source",
                      )}
                      style={
                        rowShift !== 0
                          ? { transform: `translate3d(0, ${rowShift}px, 0)` }
                          : undefined
                      }
                      aria-grabbed={!archived ? isDragged : undefined}
                      {...{ [FOCUS_ATTRIBUTES.project]: project._id }}
                      onClick={(event) => {
                        if (
                          event.target instanceof Element &&
                          event.target.closest("a,button,[role=menu]")
                        )
                          return;
                        onOpen(project._id);
                      }}
                      onPointerDown={
                        !archived
                          ? (event) => onPointerDown(project._id, event)
                          : undefined
                      }
                    />
                  }
                >
                  <td className="project-task-name-cell">
                    <ProjectIcon
                      icon={project.icon}
                      color={project.color}
                      className="ajour-sidebar-icon"
                    />
                    <Link
                      to="/projects/$projectId"
                      params={{ projectId: project._id }}
                      className="project-task-name project-list-name"
                      draggable={false}
                      // Alt+Up and Alt+Down reorder, like a drag, and F
                      // stars the project. No other item key acts on projects.
                      onKeyDown={(event) =>
                        handleItemKeyDown(event, {
                          actions,
                          keys: PROJECT_ACTION_KEYS,
                          onAction,
                          onReorder:
                            !archived && canReorder
                              ? (step) => onReorder(project._id, step)
                              : undefined,
                        })
                      }
                    >
                      {name}
                    </Link>
                    {project.code ? <Chip>{project.code}</Chip> : null}
                    {project.team ? <SharedProjectMark /> : null}
                    {isManagedProject(project) ? (
                      <ManagedProjectMark
                        label={getProjectSourceLabel(project, projectSources)}
                      />
                    ) : null}
                  </td>
                  <td className="project-list-col-tasks">
                    <Value tone="muted">{activeTasks}</Value>
                  </td>
                  <td className="project-list-col-week">
                    <Value>
                      {formatClockDuration(
                        weekMsByProject.get(project._id) ?? 0,
                      )}
                    </Value>
                  </td>
                  <td className="project-list-col-budget">
                    {budget.budgetMs > 0 ? (
                      <span className="project-budget">
                        <BudgetBar
                          ratio={budget.consumedMs / budget.budgetMs}
                        />
                        <Value tone="muted">
                          {Math.round(
                            (budget.consumedMs / budget.budgetMs) * 100,
                          )}
                          %
                        </Value>
                      </span>
                    ) : (
                      <span className="text-muted-foreground">No budget</span>
                    )}
                  </td>
                  <td className="project-list-col-actions">
                    <span className="project-task-actions">
                      <ObjectActionsButton
                        actions={actions}
                        keys={PROJECT_ACTION_KEYS}
                        onAction={onAction}
                        label={`Actions for ${name}`}
                      />
                    </span>
                  </td>
                </ObjectContextMenu>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

function ProjectDetail({
  project,
  projectSources,
  metrics,
  taskMetrics,
  editingTaskId,
  onProjectAction,
  onOpenTask,
  onNewTask,
  onLeave,
  onAssignShortcut,
  onMergeInto,
  entries,
  budgetEntries,
  projectSource,
  sourceUsage,
  weekMs,
  taskPropertyPlugins,
}: {
  project: LocalProject;
  /** The project source records, which name a managed project's source. */
  projectSources: LocalAppState["projectSources"];
  metrics: ProjectMetrics;
  taskMetrics: Map<string, ProjectMetrics>;
  /** The project's time entries, newest first. */
  entries: LocalTimesheetEntry[];
  /**
   * For a managed project, its entries, those whose committed copy is on it
   * and the deleted ones whose committed copy was, which the budget card
   * counts.
   */
  budgetEntries: readonly LocalTimesheetEntry[];
  /** A managed project's source record: its label and the user's hours. */
  projectSource: LocalProjectSource | undefined;
  /** A managed project's source task figures, which its task rows read. */
  sourceUsage: SourceUsage | undefined;
  /** Time logged on the project this week. */
  weekMs: number;
  /** The task open in the side panel, highlighted in the list. */
  editingTaskId?: string;
  onProjectAction: (project: LocalProject, actionId: ProjectActionId) => void;
  /** Opens a saved task in the task editor. */
  onOpenTask: (task: LocalProjectTask) => void;
  /** Opens a blank task in the task editor. */
  onNewTask: () => void;
  /** Guards the back link and the entry links out of the project. */
  onLeave: (event: React.MouseEvent<HTMLAnchorElement>) => void;
  /** Opens the slot picker for a task, like the palette's Assign shortcut…. */
  onAssignShortcut: (task: LocalProjectTask) => void;
  /** Opens Merge into…'s task picker for a task of a managed project. */
  onMergeInto: (task: LocalProjectTask) => void;
  /** Active plugins that add task properties, for the "→ 07 Run" hints. */
  taskPropertyPlugins: TaskPropertyPlugin[];
}) {
  const isNarrowView = useIsNarrowView();
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const taskRowRefs = useRef(new Map<string, HTMLTableRowElement>());
  const taskPointerSessionRef = useRef<SharedTableDragPointerSession | null>(
    null,
  );
  const taskDragStateRef = useRef<TaskDragState | null>(null);
  const suppressTaskClickUntilRef = useRef(0);
  const [isImporting, setIsImporting] = useState(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [pressedTaskId, setPressedTaskId] = useState<string | null>(null);
  const [taskFilter, setTaskFilter] = useState<ProjectTaskFilter>("active");
  const [taskDragState, setTaskDragState] = useState<TaskDragState | null>(
    null,
  );
  // The selected task rows, as on the Backlog: a click selects one, Cmd or
  // Ctrl+click adds or removes one, Shift+click selects a range. A double
  // click or Enter opens the task.
  const [storedSelection, setSelection] = useState<EntrySelection>(
    EMPTY_ENTRY_SELECTION,
  );
  const isArchived = project.status === "archived";
  const managed = isManagedProject(project);
  const sourceLabel = getProjectSourceLabel(project, projectSources);
  const sourceSync = useProjectSourceSync(project, sourceLabel);
  const projectActions = getProjectActions(project);

  const summary = taskSummary(project);
  const activeTasks = project.tasks.filter((task) => task.status === "active");
  const activeTaskIds = useMemo(
    () => activeTasks.map((task) => task._id),
    [activeTasks],
  );
  const archivedTasks = project.tasks.filter(
    (task) => task.status === "archived",
  );
  const taskFilters: {
    value: ProjectTaskFilter;
    label: string;
    count: number;
  }[] = [
    { value: "active", label: "Active", count: summary.active },
    { value: "archived", label: "Archived", count: summary.archived },
  ];
  const isArchivedTaskFilter = taskFilter === "archived";
  const draggedTask = useMemo(
    () =>
      taskDragState
        ? (activeTasks.find((task) => task._id === taskDragState.taskId) ??
          null)
        : null,
    [activeTasks, taskDragState],
  );
  const canReorderTasks =
    !isArchived && taskFilter === "active" && activeTasks.length > 1;

  useEffect(() => {
    setTaskFilter("active");
    setImportMessage(null);
    setImportError(null);
    if (importInputRef.current) {
      importInputRef.current.value = "";
    }
  }, [project._id, project.status]);

  useEffect(() => {
    taskDragStateRef.current = taskDragState;
  }, [taskDragState]);

  const clearTaskPointerSession = useCallback(() => {
    const session = taskPointerSessionRef.current;
    if (!session) {
      return;
    }

    session.dispose();
    taskPointerSessionRef.current = null;
  }, []);

  const resetTaskDragVisuals = useCallback(() => {
    setSharedTableDragDocumentState(false, "project-task-drag-active");
  }, []);

  const finishTaskDrag = useCallback(
    (shouldCommit: boolean) => {
      const currentDrag = taskDragStateRef.current;
      if (!currentDrag) {
        setPressedTaskId(null);
        resetTaskDragVisuals();
        return;
      }

      if (shouldCommit && currentDrag.originIndex !== currentDrag.targetIndex) {
        localStore.reorderProjectTask(
          project._id,
          currentDrag.taskId,
          currentDrag.targetIndex,
        );
      }

      suppressTaskClickUntilRef.current =
        performance.now() + SHARED_TABLE_DRAG_CLICK_SUPPRESSION_MS;
      taskDragStateRef.current = null;
      setTaskDragState(null);
      setPressedTaskId(null);
      resetTaskDragVisuals();
    },
    [project._id, resetTaskDragVisuals],
  );

  useEffect(() => {
    return () => {
      clearTaskPointerSession();
      taskDragStateRef.current = null;
      resetTaskDragVisuals();
    };
  }, [clearTaskPointerSession, resetTaskDragVisuals]);

  useEffect(() => {
    clearTaskPointerSession();
    taskDragStateRef.current = null;
    setPressedTaskId(null);
    setTaskDragState(null);
    resetTaskDragVisuals();
  }, [
    project._id,
    project.status,
    clearTaskPointerSession,
    resetTaskDragVisuals,
  ]);

  const handleTaskImport = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    if (isArchived) {
      event.target.value = "";
      return;
    }

    const file = event.target.files?.[0];
    setImportMessage(null);
    setImportError(null);

    if (!file) return;

    setIsImporting(true);
    try {
      const { importTasksFromWorkbook } =
        await import("@/features/projects/project-task-import");
      setImportMessage(
        await importTasksFromWorkbook(project._id, await file.arrayBuffer()),
      );
    } catch (error) {
      setImportError(
        error instanceof Error
          ? error.message
          : "Unable to import tasks from this Excel file.",
      );
    } finally {
      setIsImporting(false);
      event.target.value = "";
    }
  };

  function openImportPicker() {
    importInputRef.current?.click();
  }

  /** Move up and Move down among the active tasks, persisted like a drag. */
  function reorderTask(taskId: string, step: -1 | 1) {
    if (!canReorderTasks) return;
    const next = getSharedTableStepOrder(
      activeTasks.map((task) => task._id),
      taskId,
      step,
    );
    if (next) {
      localStore.reorderProjectTask(project._id, taskId, next.toIndex);
    }
  }

  /** Runs the task action set from the row's right-click menu and "…" button. */
  function runTaskAction(task: LocalProjectTask, actionId: TaskActionId) {
    return withEventAttribution({ surface: "button" }, () => {
      switch (actionId) {
        case "start-entry":
          localStore.startTimer({
            projectId: project._id,
            taskId: task._id,
            accumulatedDurationMs: 0,
          });
          return;
        case "new-entry":
          openNewEntryEditor(
            { kind: "task", projectId: project._id, taskId: task._id },
            { projectId: project._id, taskId: task._id },
          );
          return;
        case "edit":
          onOpenTask(task);
          return;
        case "assign-shortcut":
          onAssignShortcut(task);
          return;
        case "merge-into":
          onMergeInto(task);
          return;
        case "favorite":
        case "unfavorite":
          setTaskFavorite(project._id, task._id, actionId === "favorite");
          return;
        case "archive":
          archiveTask(project._id, task._id);
          return;
        case "restore":
          restoreTask(project._id, task._id);
          return;
      }
    });
  }

  function handleTaskPointerDown(
    taskId: string,
    event: React.PointerEvent<HTMLTableRowElement>,
  ) {
    // Row menus render in portals, but their React events still bubble to the row.
    // Capturing the pointer for them would send the menu item's click to the row.
    if (
      !canReorderTasks ||
      event.button !== 0 ||
      !(event.target instanceof Node) ||
      !event.currentTarget.contains(event.target) ||
      isTaskDragBlockedTarget(event.target)
    ) {
      return;
    }

    const sourceIndex = activeTaskIds.indexOf(taskId);
    if (sourceIndex === -1) {
      return;
    }

    const captureTarget = event.currentTarget;
    captureTarget.setPointerCapture(event.pointerId);
    clearTaskPointerSession();
    setPressedTaskId(taskId);

    const { clientX, clientY, pointerId, pointerType } = event;
    const startDrag = (pointerX: number, pointerY: number) => {
      const row = taskRowRefs.current.get(taskId);
      if (!row) {
        setPressedTaskId(null);
        return;
      }

      const rect = row.getBoundingClientRect();
      const firstRowRect = taskRowRefs.current
        .get(activeTaskIds[0] ?? taskId)
        ?.getBoundingClientRect();
      // Merge suggestion rows hide during a drag, which moves the rows up.
      const collapsedAboveY = getCollapsedRowsHeightAbove(
        row.parentElement?.querySelectorAll("[data-task-merge-suggestion]") ??
          [],
        rect.top,
      );
      setSharedTableDragDocumentState(true, "project-task-drag-active");
      suppressTaskClickUntilRef.current =
        performance.now() + SHARED_TABLE_DRAG_CLICK_SUPPRESSION_MS;
      setPressedTaskId(null);
      const nextDragState: TaskDragState = {
        taskId,
        pointerId,
        originIndex: sourceIndex,
        targetIndex: sourceIndex,
        pointerX,
        pointerY,
        offsetX: pointerX - rect.left,
        offsetY: pointerY - rect.top,
        originLeft: rect.left,
        minTop: firstRowRect?.top ?? rect.top,
        width: rect.width,
        height: rect.height,
        collapsedAboveY,
      };
      taskDragStateRef.current = nextDragState;
      setTaskDragState(nextDragState);
    };

    taskPointerSessionRef.current = createSharedTableDragPointerSession({
      captureTarget,
      pointerId,
      pointerType,
      originX: clientX,
      originY: clientY,
      isDragging: () => taskDragStateRef.current?.pointerId === pointerId,
      onStart: (pointer) => {
        startDrag(pointer.clientX, pointer.clientY);
      },
      onMove: (pointer) => {
        const current = taskDragStateRef.current;
        if (!current) {
          return;
        }

        const nextDragState: TaskDragState = {
          ...current,
          pointerX: pointer.clientX,
          pointerY: pointer.clientY,
          targetIndex: getSharedTableDragTargetIndex(
            activeTaskIds,
            current.taskId,
            pointer.clientY - current.collapsedAboveY,
            taskRowRefs.current,
          ),
        };
        taskDragStateRef.current = nextDragState;
        setTaskDragState(nextDragState);
      },
      onEnd: (shouldCommit) => {
        taskPointerSessionRef.current = null;
        withEventAttribution({ surface: "drag" }, () =>
          finishTaskDrag(shouldCommit),
        );
      },
      onPressEnd: () => {
        taskPointerSessionRef.current = null;
        setPressedTaskId(null);
      },
    });
  }

  function renderConsumedBadge(task: LocalProjectTask) {
    // A source task reads the hours everyone used on it, any other task the
    // time logged in Ajour; both add the user's adjustment.
    const budgetMs = getTaskBudgetMs(task);
    const options = {
      budgetMs,
      trackedMs: getTaskUsedMs(task, taskMetrics, sourceUsage),
      adjustmentMs: task.adjustmentMs,
    };
    const consumedMs = getProjectTaskTrackedWithAdjustmentMs(options);
    const tone = projectTaskToneClassName[getProjectTaskConsumedTone(options)];

    if (!budgetMs) {
      return (
        <Value className={cn("project-task-consumed", tone)}>
          {formatSignedClock(consumedMs)}
        </Value>
      );
    }
    return (
      <span className="project-budget">
        <BudgetBar ratio={Math.max(0, consumedMs) / budgetMs} />
        <Value className={cn("project-task-consumed", tone)}>
          {formatSignedClock(consumedMs)}
          {/* The hours logged lead; the budget follows, quieter (council
              round 21). */}
          <span className="project-budget-of">
            {" "}
            {/* "a of b", as "1 of 2 done" and "logged of 40:00 target"
                read; " / " is the breadcrumb's (council round 26). */}
            of {formatClockDuration(budgetMs)}
          </span>
        </Value>
      </span>
    );
  }

  const visibleTasks = isArchivedTaskFilter ? archivedTasks : activeTasks;
  const visibleTaskIds = visibleTasks.map((task) => task._id);
  // Only shown tasks count as selected. A task hidden by archiving,
  // restoring or the other filter is left out while it is hidden; the stored
  // selection keeps it, so it is selected again if it comes back.
  const selection = keepShownEntries(storedSelection, new Set(visibleTaskIds));
  const selectedIds = new Set(selection.ids);
  // A selection of two or more tasks, in list order, and the actions they
  // share. Every selected row shows the same menu, so they are computed once
  // per render, not once per row: a long Shift-click range stays cheap.
  const selectedTasks =
    selectedIds.size > 1
      ? visibleTasks.filter((task) => selectedIds.has(task._id))
      : [];
  const selectionActions =
    selectedTasks.length > 0
      ? getTaskSelectionActions(project, selectedTasks)
      : [];

  /**
   * Whether a click or double click on a task row is the row's own: not on its
   * "…" button, and not on a menu item, whose React events bubble to the row
   * from their portal. A click that ends a drag is not one either.
   */
  function isRowClick(event: React.MouseEvent<HTMLTableRowElement>) {
    return (
      performance.now() >= suppressTaskClickUntilRef.current &&
      event.target instanceof Element &&
      event.currentTarget.contains(event.target) &&
      !event.target.closest("button,a,input")
    );
  }

  /**
   * A click on a task row selects it, as on the Backlog. In the narrow view a
   * tap opens an active task instead.
   */
  function handleTaskClick(
    task: LocalProjectTask,
    event: React.MouseEvent<HTMLTableRowElement>,
  ) {
    if (!isRowClick(event)) return;
    if (isNarrowView) {
      if (!isArchivedTaskFilter) onOpenTask(task);
      return;
    }
    event.currentTarget.focus();
    setSelection(
      selectEntryOnClick(selection, visibleTaskIds, task._id, {
        range: event.shiftKey,
        toggle: event.metaKey || event.ctrlKey,
      }),
    );
  }

  /**
   * Runs an action of a selection's menu on each selected task, with one Undo
   * where the action of one task has one: Archive and Remove from favorites.
   */
  function runSelectionAction(
    tasks: LocalProjectTask[],
    actionId: TaskActionId,
  ) {
    const count = `${tasks.length} tasks`;
    withEventAttribution({ surface: "button" }, () => {
      switch (actionId) {
        case "favorite":
          for (const task of tasks) {
            localStore.setProjectTaskFavorite(project._id, task._id, true);
          }
          return;
        case "unfavorite": {
          const { undoToken } = localStore.runWithUndo(() => {
            for (const task of tasks) {
              localStore.setProjectTaskFavorite(project._id, task._id, false);
            }
          });
          offerUndo(undoToken, {
            title: `Removed ${count} from favorites`,
            subject: "project",
          });
          return;
        }
        case "archive": {
          const { undoToken } = localStore.runWithUndo(() => {
            for (const task of tasks) {
              localStore.archiveProjectTask(project._id, task._id);
            }
          });
          offerUndo(undoToken, {
            title: `${count} archived`,
            subject: "project",
          });
          return;
        }
        case "restore": {
          // A task its project source closed stays archived; say why once.
          const refusal = tasks
            .map((task) =>
              localStore.unarchiveProjectTask(project._id, task._id),
            )
            .find((reason) => reason !== undefined);
          if (refusal) showToast(formatRestoreRefusal(refusal));
          return;
        }
        default:
          return;
      }
    });
  }
  const mergeSuggestions = useTaskMergeSuggestionRows(
    project,
    entries,
    projectSources,
  );

  function renderTaskRow(task: LocalProjectTask, index: number) {
    const taskActions = getTaskActions(project, task);
    // Archived tasks select, for Restore, but have no editor, drag or
    // reorder.
    const isActiveRow = !isArchivedTaskFilter;
    const isDraggedTask = isActiveRow && taskDragState?.taskId === task._id;
    const rowShift =
      isActiveRow && taskDragState
        ? getSharedTableDragRowShift({
            itemIndex: index,
            originIndex: taskDragState.originIndex,
            targetIndex: taskDragState.targetIndex,
            rowHeight: taskDragState.height,
          })
        : 0;
    const runAction = (actionId: TaskActionId) => runTaskAction(task, actionId);
    const isSelected = selectedIds.has(task._id);
    // Part of a selection of several, the row's menu acts on all of them. It
    // shows no keys: they act on the focused task alone.
    const menu =
      isSelected && selectionActions.length > 0
        ? {
            actions: selectionActions,
            onAction: (actionId: TaskActionId) =>
              runSelectionAction(selectedTasks, actionId),
          }
        : { actions: taskActions, keys: TASK_ACTION_KEYS, onAction: runAction };

    return (
      <ObjectContextMenu<TaskActionId>
        key={task._id}
        {...menu}
        render={
          <tr
            ref={
              isActiveRow
                ? (node) => {
                    if (node) {
                      taskRowRefs.current.set(task._id, node);
                      return;
                    }
                    taskRowRefs.current.delete(task._id);
                  }
                : undefined
            }
            className={cn(
              "project-task-row",
              isActiveRow && canReorderTasks && "is-reorderable",
              pressedTaskId === task._id && "is-pressing",
              rowShift !== 0 && "is-shifting",
              isDraggedTask && "is-drag-source",
              editingTaskId === task._id && "is-editing",
              isSelected && "is-selected",
            )}
            style={
              rowShift !== 0
                ? { transform: `translate3d(0, ${rowShift}px, 0)` }
                : undefined
            }
            aria-grabbed={isActiveRow ? isDraggedTask : undefined}
            {...{ [FOCUS_ATTRIBUTES.task]: task._id }}
            data-focus-column="0"
            tabIndex={0}
            onKeyDown={(event) => {
              if (
                event.key === "Escape" &&
                event.target === event.currentTarget &&
                selection.ids.length > 0
              ) {
                event.preventDefault();
                setSelection(EMPTY_ENTRY_SELECTION);
                return;
              }
              handleItemKeyDown(event, {
                actions: taskActions,
                keys: TASK_ACTION_KEYS,
                onAction: runAction,
                onReorder:
                  isActiveRow && canReorderTasks
                    ? (step) => reorderTask(task._id, step)
                    : undefined,
              });
            }}
            onClick={(event) => handleTaskClick(task, event)}
            // Archived tasks have no editor to open.
            onDoubleClick={
              isActiveRow
                ? (event) => {
                    if (isRowClick(event)) onOpenTask(task);
                  }
                : undefined
            }
            // Shift and Cmd/Ctrl+click extend the selection; the browser must
            // not select the page's text meanwhile.
            onMouseDown={(event) => {
              if (event.shiftKey || event.metaKey || event.ctrlKey) {
                event.preventDefault();
              }
            }}
            onPointerDown={
              isActiveRow
                ? (event) => handleTaskPointerDown(task._id, event)
                : undefined
            }
          />
        }
      >
        <td className="project-task-name-cell">
          <span className="project-task-name">{task.name}</span>
          {/* A managed project's task its source assigns to the user. */}
          {isTaskAssignedToUser(task) ? <AssignedToYouMark /> : null}
          <TaskMappingHints
            task={task}
            plugins={taskPropertyPlugins}
            projectLocalOnly={project.localOnly}
          />
          {/* The shortcut chord, by the name it starts (council round 19). */}
          {task.pinnedSlot ? <PinnedSlotBadge slot={task.pinnedSlot} /> : null}
          {/* Billable is the default: only the exception carries a chip. */}
          {isProjectTaskBillable(task) ? null : (
            <Chip>{getProjectTaskBillableValueLabel(task)}</Chip>
          )}
          {task.status === "archived" ? <Chip>Archived</Chip> : null}
        </td>
        <td className="project-task-trailing">
          <span className="project-task-trailing-content">
            <span className="project-task-actions">
              <ObjectActionsButton
                actions={taskActions}
                keys={TASK_ACTION_KEYS}
                onAction={runAction}
                label={`Actions for ${task.name}`}
              />
            </span>
            {renderConsumedBadge(task)}
          </span>
        </td>
      </ObjectContextMenu>
    );
  }

  // On a managed project the budget card replaces the task budgets: the
  // source writes the budget, and the card shows it with what Ajour adds.
  const budget = project.source
    ? { budgetMs: 0, consumedMs: 0 }
    : getProjectBudget(project, taskMetrics);
  const budgetCard = project.source ? (
    <ProjectBudgetCard
      project={project}
      entries={budgetEntries}
      source={projectSource}
    />
  ) : null;
  const [tab, setTab] = useState<"tasks" | "entries">("tasks");
  // The Time entries tab renders the newest whole days only, and "Show more"
  // adds the next page. The page is keyed by project, so another project
  // starts on its first page again.
  const [entryLimit, setEntryLimit] = useState(PROJECT_ENTRY_PAGE_SIZE);
  const {
    days: entryDays,
    hiddenCount: hiddenEntryCount,
    nextLimit: nextEntryLimit,
  } = useMemo(
    () => getProjectEntryDays(entries, entryLimit),
    [entries, entryLimit],
  );

  return (
    <div
      className="project-detail"
      {...{ [FOCUS_ATTRIBUTES.project]: project._id }}
    >
      <input
        ref={importInputRef}
        type="file"
        accept=".xlsx,.xls,.xlsm"
        className="hidden"
        onChange={(event) => {
          void handleTaskImport(event);
        }}
      />

      {/* The top bar names the page, as the item page's breadcrumb does
          (council round 5). */}
      <PageHeader
        breadcrumb={
          isNarrowView
            ? undefined
            : [
                { label: "Projects", to: "/projects", onClick: onLeave },
                {
                  label: getLocalProjectDisplayName(project),
                  icon: (
                    <ProjectIcon
                      icon={project.icon}
                      color={project.color}
                      className="size-3.5"
                    />
                  ),
                },
              ]
        }
        backLink={
          isNarrowView
            ? undefined
            : { label: "Projects", to: "/projects", onClick: onLeave }
        }
      />

      <ObjectContextMenu
        actions={projectActions}
        keys={PROJECT_ACTION_KEYS}
        onAction={(actionId) => onProjectAction(project, actionId)}
        render={<header className="project-detail-header" />}
      >
        <ProjectIcon
          icon={project.icon}
          color={project.color}
          className="project-header-icon"
        />
        <ProjectTitle project={project} readOnly={isArchived} />
        {project.code ? <Chip>{project.code}</Chip> : null}
        {managed ? (
          <ManagedProjectTitleMark
            label={sourceLabel}
            syncedAt={project.source.syncedAt}
          />
        ) : null}
        {isArchived ? <Chip>Archived</Chip> : null}
      </ObjectContextMenu>

      {isArchived ? (
        <MessagePanel>
          This project is archived. You can consult it here, but project and
          task changes are disabled until you restore it.
        </MessagePanel>
      ) : null}
      {isImporting ? <MessagePanel>Importing tasks…</MessagePanel> : null}
      {importMessage ? <MessagePanel>{importMessage}</MessagePanel> : null}
      {importError ? (
        <MessagePanel tone="warning">{importError}</MessagePanel>
      ) : null}

      <div className="project-detail-columns">
        {/* The figures open the main column, so the Properties card starts
            level with them, as on the backlog item page (council round 7). */}
        <div className="flex min-w-0 flex-col gap-4">
          {/* "This week" is the page's one 28px figure; the budget figures
              form a group with their bar under them only (council round
              11). */}
          <FigureRow className="items-end">
            {/* Lifted by the budget bar and its gap, so every value shares
                one baseline. */}
            <Figure
              label="This week"
              size="figure"
              className={budget.budgetMs > 0 ? "mb-[13px]" : undefined}
            >
              {formatClockDuration(weekMs)}
            </Figure>
            <Figure
              label="All time"
              className={budget.budgetMs > 0 ? "mb-[13px]" : undefined}
            >
              {formatClockDuration(metrics.durationMs)}
            </Figure>
            {budget.budgetMs > 0 ? (
              <div className="flex flex-col gap-2.5">
                <FigureRow>
                  {/* Named for what they count, so "Budget used" never reads
                      as All time (council round 4). Part, part, whole: the
                      bar fills with the first, Budget used (council round
                      25). */}
                  <Figure label="Budget used">
                    <span
                      className={cn(
                        // Plain like the other figures; amber and red only warn.
                        "project-figure-consumed",
                        budgetTone(budget.consumedMs / budget.budgetMs),
                      )}
                    >
                      {formatClockDuration(budget.consumedMs)}
                    </span>
                  </Figure>
                  <Figure label="Budget left">
                    {formatClockDuration(
                      Math.max(0, budget.budgetMs - budget.consumedMs),
                    )}
                  </Figure>
                  <Figure
                    label={
                      // The caption that explained the group is its label's
                      // tooltip (council round 16).
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <span
                              tabIndex={0}
                              className="cursor-help underline decoration-dotted underline-offset-2"
                            />
                          }
                        >
                          Task budgets
                        </TooltipTrigger>
                        <TooltipContent>
                          Budget figures count the active tasks that have a
                          budget.
                        </TooltipContent>
                      </Tooltip>
                    }
                  >
                    {formatClockDuration(budget.budgetMs)}
                  </Figure>
                </FigureRow>
                <BudgetBar
                  ratio={budget.consumedMs / budget.budgetMs}
                  className="project-progress-wide"
                />
              </div>
            ) : (
              <Figure label="Active tasks">{summary.active}</Figure>
            )}
          </FigureRow>
          {/* The narrow view stacks the side cards under the tabs, so the
              budget card follows the figures there instead. */}
          {isNarrowView ? budgetCard : null}

          <Tabs
            value={tab}
            onValueChange={(value) => setTab(value as "tasks" | "entries")}
            className="project-tabs"
          >
            <TabsList
              variant="line"
              className="h-auto w-full justify-start gap-4 rounded-none border-b border-border bg-transparent p-0"
            >
              <TabsTrigger value="tasks" className="flex-none px-0">
                {/* Active tasks, as the Active filter counts them. */}
                Tasks <Value tone="muted">{summary.active}</Value>
              </TabsTrigger>
              <TabsTrigger value="entries" className="flex-none px-0">
                Time entries <Value tone="muted">{entries.length}</Value>
              </TabsTrigger>
            </TabsList>

            <TabsContent value="tasks" className="project-tab-panel">
              {/* The filter sits on the tab row, at its right: the tab already
                names the list (council round 5). */}
              {/* With nothing archived there is nothing to filter: the tab
                  line keeps one selector (council round 30). */}
              {summary.archived > 0 || isArchivedTaskFilter ? (
                <div className="project-task-toolbar">
                  <div
                    className="toggle-group project-task-filter-tabs"
                    role="tablist"
                    aria-label="Filter project tasks"
                  >
                    {taskFilters.map((filter) => {
                      const isActive = taskFilter === filter.value;
                      return (
                        <button
                          key={filter.value}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          className={cn(
                            "toggle-item",
                            isActive && "toggle-item-active",
                          )}
                          onClick={() => setTaskFilter(filter.value)}
                        >
                          <span>{filter.label}</span>
                          <span className="project-task-filter-count">
                            {filter.count}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {visibleTasks.length === 0 ? (
                <Empty align="start" className="project-task-empty">
                  <EmptyHeader>
                    <EmptyTitle>
                      {isArchivedTaskFilter
                        ? "No archived tasks"
                        : "No active tasks"}
                    </EmptyTitle>
                    <EmptyDescription>
                      {isArchivedTaskFilter
                        ? "Archived tasks will appear here."
                        : isArchived
                          ? "This archived project has no active tasks."
                          : managed
                            ? `${sourceNameOf(sourceLabel, true)} adds tasks when it syncs.`
                            : "Create a task, or import tasks from Excel."}
                    </EmptyDescription>
                  </EmptyHeader>
                  {!isArchived && !isArchivedTaskFilter && !managed ? (
                    <EmptyContent>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={isImporting}
                        onClick={openImportPicker}
                      >
                        <Download data-icon="inline-start" />
                        Import tasks…
                      </Button>
                    </EmptyContent>
                  ) : null}
                </Empty>
              ) : (
                <table
                  className={cn(
                    "project-task-table",
                    taskDragState && "is-task-dragging",
                  )}
                >
                  <tbody data-focus-scope>
                    {visibleTasks.map((task, index) => (
                      <Fragment key={task._id}>
                        {renderTaskRow(task, index)}
                        {/* Merge suggestions sit under their task, in the
                            active list only, and hide during a drag. */}
                        {!isArchivedTaskFilter && !taskDragState && !isArchived
                          ? mergeSuggestions
                              .get(task._id)
                              ?.map((suggestion) => (
                                <TaskMergeSuggestionRow
                                  key={`${suggestion.fromTaskId}:${suggestion.intoTaskId}`}
                                  project={project}
                                  suggestion={suggestion}
                                />
                              ))
                          : null}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              )}
              {!isArchived && !isArchivedTaskFilter ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="mt-1 w-fit text-muted-foreground"
                  data-new-task-button=""
                  onClick={onNewTask}
                >
                  <Plus data-icon="inline-start" />
                  New task
                </Button>
              ) : null}
            </TabsContent>

            <TabsContent value="entries" className="project-tab-panel">
              {entryDays.length === 0 ? (
                <Empty align="start" className="project-task-empty">
                  <EmptyHeader>
                    <EmptyTitle>No time logged yet</EmptyTitle>
                    <EmptyDescription>
                      Entries on this project's tasks show here by day.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                entryDays.map((day) => (
                  <div key={day.localDate}>
                    <SectionHeading
                      trailing={
                        <Value>
                          {formatClockDuration(
                            day.entries.reduce(
                              (sum, entry) => sum + entry.durationMs,
                              0,
                            ),
                          )}
                        </Value>
                      }
                    >
                      {formatEntryDay(day.localDate)}
                    </SectionHeading>
                    <div className="project-entry-rows">
                      {day.entries.map((entry) => {
                        const task = project.tasks.find(
                          (candidate) => candidate._id === entry.taskId,
                        );
                        return (
                          <Link
                            key={entry._id}
                            to="/time/$date"
                            params={{ date: entry.localDate }}
                            className="project-entry-row"
                            onClick={onLeave}
                          >
                            <span className="project-entry-task">
                              {task?.name ?? "No task"}
                            </span>
                            <span className="project-entry-note">
                              {entry.note ?? ""}
                            </span>
                            <Value>
                              {formatClockDuration(entry.durationMs)}
                            </Value>
                          </Link>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
              {hiddenEntryCount > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="mt-1 w-fit text-muted-foreground"
                  onClick={() => setEntryLimit(nextEntryLimit)}
                >
                  Show more
                </Button>
              ) : null}
            </TabsContent>
          </Tabs>
          <RepositoryFoldersSection projectId={project._id} />
        </div>
        <div className="project-side-cards">
          {isNarrowView ? null : budgetCard}
          <ProjectPropertiesCard
            project={project}
            sourceLabel={sourceLabel}
            isImporting={isImporting}
            onImport={openImportPicker}
            onArchive={() => onProjectAction(project, "archive")}
            onRestore={() => onProjectAction(project, "restore")}
            sourceSyncing={sourceSync.syncing}
            onSyncSource={sourceSync.syncNow}
          />
        </div>
      </div>

      {draggedTask && taskDragState ? (
        <div
          className="project-task-drag-preview"
          style={{
            width: taskDragState.width,
            minHeight: taskDragState.height,
            transform: getSharedTableDragOverlayTransform(taskDragState),
          }}
        >
          <div className="project-task-name-cell">
            <span className="project-task-name">{draggedTask.name}</span>
            {draggedTask.pinnedSlot ? (
              <PinnedSlotBadge slot={draggedTask.pinnedSlot} />
            ) : null}
            <Chip>{getProjectTaskBillableValueLabel(draggedTask)}</Chip>
          </div>
          {renderConsumedBadge(draggedTask)}
        </div>
      ) : null}
    </div>
  );
}

/** Writes a task draft: updates the saved task, or adds the new one to its project. */
/**
 * Restores a task, or says why it stays archived: its project source closed
 * it or left it out.
 */
/**
 * Puts the focus on the New task button once the composer has closed and
 * handed focus back, so the next task is one Enter away.
 */
function focusNewTaskAfterClose() {
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      document
        .querySelector<HTMLButtonElement>("main [data-new-task-button]")
        ?.focus();
    });
  });
}

/** Said after Archive when the running entry was on what it archived. */
const RUNNING_ENTRY_SAVED = "Its running entry stopped and was saved.";

/** Archives a task with Undo, saying so when its running entry stopped. */
function archiveTask(projectId: string, taskId: string) {
  const archived = localStore.archiveProjectTask(projectId, taskId);
  offerUndo(archived.undoToken, {
    title: archived.result.savedRunningEntry
      ? `Task archived. ${RUNNING_ENTRY_SAVED}`
      : "Task archived",
    subject: "project",
  });
}

function restoreTask(projectId: string, taskId: string) {
  const refusal = localStore.unarchiveProjectTask(projectId, taskId);
  if (refusal) showToast(formatRestoreRefusal(refusal));
}

/** Where a task composer's unsaved draft is kept between openings. */
function getTaskDraftKey(session: { projectId: string; taskId?: string }) {
  return `task:${session.projectId}:${session.taskId ?? "new"}`;
}

/**
 * The task draft against the task as the store holds it this moment, not as
 * the last render saw it: a save from another window can land between the two.
 * A field the user did not change takes the task's value, so Save never writes
 * an old one back.
 */
function readLatestTaskDraft(session: TaskEditorSession) {
  const task = session.taskId
    ? localStore
        .snapshot()
        .projects.find((project) => project._id === session.projectId)
        ?.tasks.find((candidate) => candidate._id === session.taskId)
    : undefined;
  if (!task) {
    return {
      session,
      editor: evaluateProjectTaskEditor(session.fields, undefined),
      conflicted: false,
    };
  }
  const current = createProjectTaskEditorFields(task);
  const draft = reconcileTaskDraft(session, current);
  return {
    session: { ...session, ...draft },
    editor: evaluateProjectTaskEditor(draft.fields, task),
    conflicted: getTaskDraftConflicts(draft, current).length > 0,
  };
}

function writeProjectTask(
  session: TaskEditorSession,
  values: ProjectTaskValues,
) {
  dropComposerDraft(getTaskDraftKey(session));
  if (session.taskId) {
    const { pinnedSlot, ...otherValues } = values;
    localStore.updateProjectTask(
      session.projectId,
      session.taskId,
      pinnedSlot === session.openedPinnedSlot ? otherValues : values,
    );
    return;
  }

  localStore.addProjectTask(session.projectId, values);
}

/* ── Projects page ────────────────────────────────────────────────── */

export function ProjectsPage() {
  const teamState = useCurrentTeam();
  const state = useLocalState();
  const taskPropertyPlugins = useTaskPropertyPlugins();
  const timeSyncConnections = useActiveTimeSyncConnections();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const projectRowRefs = useRef(new Map<string, HTMLTableRowElement>());
  const projectPointerSessionRef = useRef<SharedTableDragPointerSession | null>(
    null,
  );
  const projectDragStateRef = useRef<ProjectDragState | null>(null);
  const suppressProjectClickUntilRef = useRef(0);
  const [projectModalState, setProjectModalState] =
    useState<ProjectModalState | null>(null);
  const [taskEditor, setTaskEditor] = useState<TaskEditorSession | null>(null);
  // Create more in the new task composer, kept while the page stays open.
  const [createMoreTasks, setCreateMoreTasks] = useState(false);
  const [shortcutRequest, setShortcutRequest] =
    useState<ShortcutRequest | null>(null);
  const [mergeRequest, setMergeRequest] = useState<MergeRequest | null>(null);
  const [pressedProjectId, setPressedProjectId] = useState<string | null>(null);
  const [projectDragState, setProjectDragState] =
    useState<ProjectDragState | null>(null);
  const allProjects = state.projects;

  const activeProjects = useMemo(
    () => state.projects.filter((project) => project.status === "active"),
    [state.projects],
  );
  const activeProjectIds = useMemo(
    () => activeProjects.map((project) => project._id),
    [activeProjects],
  );
  const archivedProjects = useMemo(
    () => state.projects.filter((project) => project.status === "archived"),
    [state.projects],
  );

  const metricsByProject = useMemo(() => {
    const metrics = new Map<string, ProjectMetrics>();
    for (const project of state.projects) {
      metrics.set(project._id, { durationMs: 0, entryCount: 0 });
    }
    for (const entry of state.timesheetEntries) {
      if (!entry.projectId) continue;
      const existing = metrics.get(entry.projectId);
      if (!existing) continue;
      existing.durationMs += entry.durationMs;
      existing.entryCount += 1;
    }
    return metrics;
  }, [state.projects, state.timesheetEntries]);

  const taskMetricsByProject = useMemo(() => {
    const metrics: TaskMetricsByProject = new Map();

    for (const project of state.projects) {
      metrics.set(
        project._id,
        new Map(
          project.tasks.map((task) => [
            task._id,
            { durationMs: 0, entryCount: 0 },
          ]),
        ),
      );
    }

    for (const entry of state.timesheetEntries) {
      if (!entry.projectId || !entry.taskId) continue;
      const projectMetrics = metrics.get(entry.projectId);
      const taskMetrics = projectMetrics?.get(entry.taskId);
      if (!taskMetrics) continue;
      taskMetrics.durationMs += entry.durationMs;
      taskMetrics.entryCount += 1;
    }

    return metrics;
  }, [state.projects, state.timesheetEntries]);

  const weekMsByProject = useMemo(() => {
    const weekStart = startOfWeekIsoDate();
    const weekEnd = addDaysIsoDate(weekStart, 6);
    const totals = new Map<string, number>();
    for (const entry of state.timesheetEntries) {
      if (
        !entry.projectId ||
        entry.localDate < weekStart ||
        entry.localDate > weekEnd
      )
        continue;
      totals.set(
        entry.projectId,
        (totals.get(entry.projectId) ?? 0) + entry.durationMs,
      );
    }
    return totals;
  }, [state.timesheetEntries]);

  // Each managed project's task figures: the source's hours for everyone,
  // plus the user's time it can't have yet, counted from the entries on the
  // project, those committed there and the deleted ones.
  const sourceUsageByProject = useMemo(() => {
    const usage = new Map<string, SourceUsage>();
    for (const project of state.projects) {
      const asOf = project.source
        ? state.projectSources?.[project.source.connectionId]?.asOf
        : undefined;
      if (!asOf) continue;
      usage.set(
        project._id,
        sourceTaskUsage(
          project,
          budgetEntriesOf(
            project._id,
            state.timesheetEntries,
            state.timesheetTombstones,
          ),
          asOf,
        ),
      );
    }
    return usage;
  }, [
    state.projects,
    state.projectSources,
    state.timesheetEntries,
    state.timesheetTombstones,
  ]);

  const isArchivePage = pathname === "/projects/archive";

  // Derive selected project from URL
  const selectedProjectId =
    pathname.startsWith("/projects/") && !isArchivePage
      ? decodeURIComponent(pathname.slice("/projects/".length))
      : null;

  const selectedProject = selectedProjectId
    ? (allProjects.find((project) => project._id === selectedProjectId) ?? null)
    : null;
  const taskEditorProject = taskEditor
    ? allProjects.find((project) => project._id === taskEditor.projectId)
    : undefined;
  const taskEditorTask = taskEditor?.taskId
    ? taskEditorProject?.tasks.find((task) => task._id === taskEditor.taskId)
    : undefined;
  // Archiving the project or the task, from any menu, closes its editor.
  const isTaskEditorTargetEditable =
    taskEditorProject?.status === "active" &&
    (!taskEditor?.taskId || taskEditorTask?.status === "active");
  const taskEditorState = taskEditor
    ? evaluateProjectTaskEditor(taskEditor.fields, taskEditorTask)
    : null;
  // Fields of a resumed draft that the task changed too, until settled.
  const taskCurrentFields = useMemo(
    () =>
      taskEditorTask
        ? createProjectTaskEditorFields(taskEditorTask)
        : undefined,
    [taskEditorTask],
  );
  // A field the user did not change follows the task while its editor stays
  // open; a field both changed stays as typed, in conflict, until settled.
  useEffect(() => {
    if (!taskEditor || !taskCurrentFields) return;
    const next = reconcileTaskDraft(taskEditor, taskCurrentFields);
    if (
      recordsEqual(next.fields, taskEditor.fields) &&
      recordsEqual(next.base, taskEditor.base)
    ) {
      return;
    }
    setTaskEditor({ ...taskEditor, ...next });
  }, [taskEditor, taskCurrentFields]);
  const taskConflictGroups =
    taskEditor && taskCurrentFields
      ? getTaskDraftConflicts(taskEditor, taskCurrentFields)
      : [];
  const draggedProject = projectDragState
    ? (activeProjects.find(
        (project) => project._id === projectDragState.projectId,
      ) ?? null)
    : null;
  const canReorderProjects = activeProjects.length > 1;

  useEffect(() => {
    projectDragStateRef.current = projectDragState;
  }, [projectDragState]);

  useEffect(() => {
    if (taskEditor && !isTaskEditorTargetEditable) {
      setTaskEditor(null);
    }
  }, [isTaskEditorTargetEditable, taskEditor]);

  // The task composer's draft is kept while it holds a change, so Escape,
  // or leaving the project, never loses it; Save, Cancel and × end it.
  const taskDraftChanged = taskEditorState?.hasChanges ?? false;
  useEffect(() => {
    if (!taskEditor) return;
    const key = getTaskDraftKey(taskEditor);
    if (taskDraftChanged) {
      keepComposerDraft(key, {
        fields: taskEditor.fields,
        base: taskEditor.base,
      } satisfies KeptTaskDraft);
    } else dropComposerDraft(key);
  }, [taskEditor, taskDraftChanged]);

  // Every in-page path out of a project goes through `leaveProject`. Route changes
  // the page cannot guard, such as the browser's back button, land here after the
  // fact: a valid draft is saved, and an invalid one stays kept for the next
  // opening of its task.
  const taskEditorDraftRef = useRef<{
    session: TaskEditorSession;
    editor: ProjectTaskEditorState;
    conflicted: boolean;
  } | null>(null);
  taskEditorDraftRef.current =
    taskEditor && taskEditorState
      ? {
          session: taskEditor,
          editor: taskEditorState,
          conflicted: taskConflictGroups.length > 0,
        }
      : null;
  useEffect(() => {
    const draft = taskEditorDraftRef.current;
    if (!draft || draft.session.projectId === selectedProjectId) {
      return;
    }

    const latest = readLatestTaskDraft(draft.session);
    // A changed field nobody settled keeps the draft, as an invalid one does.
    const result = latest.conflicted
      ? ({ kind: "invalid" } as const)
      : commitProjectTaskDraft(latest.editor, "switch");
    if (result.kind === "save") {
      writeProjectTask(latest.session, result.values);
    }
    setTaskEditor(null);
  }, [selectedProjectId]);

  const clearProjectPointerSession = useCallback(() => {
    const session = projectPointerSessionRef.current;
    if (!session) {
      return;
    }

    session.dispose();
    projectPointerSessionRef.current = null;
  }, []);

  const resetProjectDragVisuals = useCallback(() => {
    setSharedTableDragDocumentState(false, "project-sidebar-drag-active");
  }, []);

  const finishProjectDrag = useCallback(
    (shouldCommit: boolean) => {
      const currentDrag = projectDragStateRef.current;
      if (!currentDrag) {
        setPressedProjectId(null);
        resetProjectDragVisuals();
        return;
      }

      const order = getSharedTableDropOrder(
        activeProjectIds,
        currentDrag.originIndex,
        currentDrag.targetIndex,
      );
      if (shouldCommit && order) {
        localStore.reorderProjects(order);
      }

      suppressProjectClickUntilRef.current =
        performance.now() + SHARED_TABLE_DRAG_CLICK_SUPPRESSION_MS;
      projectDragStateRef.current = null;
      setProjectDragState(null);
      setPressedProjectId(null);
      resetProjectDragVisuals();
    },
    [activeProjectIds, resetProjectDragVisuals],
  );

  useEffect(() => {
    return () => {
      clearProjectPointerSession();
      projectDragStateRef.current = null;
      resetProjectDragVisuals();
    };
  }, [clearProjectPointerSession, resetProjectDragVisuals]);

  useEffect(() => {
    clearProjectPointerSession();
    projectDragStateRef.current = null;
    setPressedProjectId(null);
    setProjectDragState(null);
    resetProjectDragVisuals();
  }, [activeProjectIds, clearProjectPointerSession, resetProjectDragVisuals]);

  function handleProjectPointerDown(
    projectId: string,
    event: React.PointerEvent<HTMLTableRowElement>,
  ) {
    if (
      !canReorderProjects ||
      event.button !== 0 ||
      isProjectDragBlockedTarget(event.target)
    ) {
      return;
    }

    const sourceIndex = activeProjectIds.indexOf(projectId);
    if (sourceIndex === -1) {
      return;
    }

    clearProjectPointerSession();
    setPressedProjectId(projectId);

    const { clientX, clientY, pointerId, pointerType } = event;
    const startDrag = (pointerX: number, pointerY: number) => {
      const row = projectRowRefs.current.get(projectId);
      if (!row) {
        setPressedProjectId(null);
        return;
      }

      row.setPointerCapture(pointerId);
      const rect = row.getBoundingClientRect();
      const firstRowRect = projectRowRefs.current
        .get(activeProjectIds[0] ?? projectId)
        ?.getBoundingClientRect();
      setSharedTableDragDocumentState(true, "project-sidebar-drag-active");
      suppressProjectClickUntilRef.current =
        performance.now() + SHARED_TABLE_DRAG_CLICK_SUPPRESSION_MS;
      setPressedProjectId(null);
      const nextDragState = {
        projectId,
        pointerId,
        originIndex: sourceIndex,
        targetIndex: sourceIndex,
        pointerX,
        pointerY,
        offsetX: pointerX - rect.left,
        offsetY: pointerY - rect.top,
        originLeft: rect.left,
        minTop: firstRowRect?.top ?? rect.top,
        width: rect.width,
        height: rect.height,
      };
      projectDragStateRef.current = nextDragState;
      setProjectDragState(nextDragState);
    };

    projectPointerSessionRef.current = createSharedTableDragPointerSession({
      // startDrag gives the row pointer capture.
      captureTarget: projectRowRefs.current.get(projectId),
      pointerId,
      pointerType,
      originX: clientX,
      originY: clientY,
      isDragging: () => projectDragStateRef.current?.pointerId === pointerId,
      onStart: (pointer) => {
        startDrag(pointer.clientX, pointer.clientY);
      },
      onMove: (pointer) => {
        const current = projectDragStateRef.current;
        if (!current) {
          return;
        }

        const nextDragState: ProjectDragState = {
          ...current,
          pointerX: pointer.clientX,
          pointerY: pointer.clientY,
          targetIndex: getSharedTableDragTargetIndex(
            activeProjectIds,
            current.projectId,
            pointer.clientY,
            projectRowRefs.current,
          ),
        };
        projectDragStateRef.current = nextDragState;
        setProjectDragState(nextDragState);
      },
      onEnd: (shouldCommit) => {
        projectPointerSessionRef.current = null;
        withEventAttribution({ surface: "drag" }, () =>
          finishProjectDrag(shouldCommit),
        );
      },
      onPressEnd: () => {
        projectPointerSessionRef.current = null;
        setPressedProjectId(null);
      },
    });
  }

  // A project id that no longer resolves goes back to the list.
  useEffect(() => {
    if (selectedProjectId && !selectedProject) {
      void navigate({ to: "/projects", replace: true });
    }
  }, [navigate, selectedProject, selectedProjectId]);

  // The command palette sends its project and task commands here while this page
  // is open, so they pass the same guards as the page's own controls: a valid
  // task draft is saved first, and an invalid one blocks and shows its error.
  // Object actions use `?action=<id>&target=<project id>`, or `&target=<task
  // id>&parent=<project id>` for a task. Only enabled actions run.
  useActionRequest(({ action, target, parent }) => {
    switch (action) {
      case "create-project":
        openCreateProjectModal();
        return;
      case "open-archive":
        goToProject(null);
        return;
      case "open-project":
        if (allProjects.some((project) => project._id === target)) {
          goToProject(target ?? null);
        }
        return;
    }

    const project = allProjects.find((item) => item._id === (parent ?? target));
    if (!project) return;

    if (!parent) {
      // Move up and Move down from the palette.
      if (action === "move-up" || action === "move-down") {
        reorderProject(project._id, action === "move-up" ? -1 : 1);
        return;
      }

      const requested = getProjectActions(project).find(
        (item) => item.id === action && !item.disabledReason,
      );
      if (requested) runProjectAction(project, requested.id);
      return;
    }

    const task = project.tasks.find((item) => item._id === target);
    // Move up and Move down from the palette, among the project's active tasks.
    if (action === "move-up" || action === "move-down") {
      const next =
        task && project.status === "active" && task.status === "active"
          ? getSharedTableStepOrder(
              project.tasks
                .filter((item) => item.status === "active")
                .map((item) => item._id),
              task._id,
              action === "move-up" ? -1 : 1,
            )
          : null;
      if (task && next) {
        localStore.reorderProjectTask(project._id, task._id, next.toIndex);
      }
      return;
    }

    const requested = task
      ? getTaskActions(project, task).find(
          (item) => item.id === action && !item.disabledReason,
        )
      : undefined;
    // Start entry, New entry… and the favorite actions run in the palette,
    // so only these reach the page.
    if (!task || !requested) return;
    if (requested.id === "edit") openTaskEditor(project._id, task);
    if (requested.id === "assign-shortcut") {
      setShortcutRequest({ projectId: project._id, task });
    }
    if (requested.id === "merge-into") {
      setMergeRequest({ projectId: project._id, taskId: task._id });
    }
    if (requested.id === "archive") {
      archiveTask(project._id, task._id);
    }
    if (requested.id === "restore") restoreTask(project._id, task._id);
    // The handlers are declared after the early return below, so a request
    // waits until the page renders them.
  }, Boolean(teamState?.team));

  // A managed project's budget card also counts the entries committed on it
  // that moved elsewhere since.
  const managedProjectId = selectedProject?.source
    ? selectedProject._id
    : undefined;
  const budgetEntries = useMemo(
    () =>
      managedProjectId
        ? budgetEntriesOf(
            managedProjectId,
            state.timesheetEntries,
            state.timesheetTombstones,
          )
        : [],
    [managedProjectId, state.timesheetEntries, state.timesheetTombstones],
  );

  if (!teamState?.team) return null;

  const closeProjectModal = () => {
    setProjectModalState(null);
  };

  /** Creating a project leaves the current one, so the task draft is settled first. */
  const openCreateProjectModal = () => {
    if (!leaveProject()) {
      return;
    }
    setProjectModalState({ mode: "create" });
  };

  /**
   * Saves a valid draft in the task editor before it shows something else.
   * Returns false when the draft is invalid; the editor stays open and shows why.
   */
  const leaveTaskDraft = () => {
    if (!taskEditor || !taskEditorState) {
      return true;
    }
    const latest = readLatestTaskDraft(taskEditor);
    // A changed field nobody settled holds the editor open: the notice says which.
    if (latest.conflicted) {
      setTaskEditor(latest.session);
      return false;
    }

    const result = commitProjectTaskDraft(latest.editor, "switch");
    if (result.kind === "invalid") {
      setTaskEditor({ ...latest.session, showErrors: true });
      return false;
    }

    if (result.kind === "save") {
      writeProjectTask(latest.session, result.values);
    }
    return true;
  };

  /** Opens a saved task, or a blank one, in the task editor, going to its project if needed. */
  const openTaskEditor = (projectId: string, task?: LocalProjectTask) => {
    if (task && taskEditor?.taskId === task._id) {
      return;
    }
    if (!leaveTaskDraft()) {
      return;
    }

    // Escape kept the draft of this task, or of a new one, for this opening,
    // brought up to the task as it is now.
    const resumed = resumeTaskDraft(
      getComposerDraft<KeptTaskDraft>(
        getTaskDraftKey({ projectId, taskId: task?._id }),
      ),
      createProjectTaskEditorFields(task),
      !task,
    );
    setTaskEditor({
      projectId,
      taskId: task?._id,
      ...resumed,
      openedPinnedSlot: task?.pinnedSlot,
      showErrors: false,
    });
    if (projectId !== selectedProjectId) {
      void navigate({ to: "/projects/$projectId", params: { projectId } });
    }
  };

  const saveTaskEditor = () => {
    if (!taskEditor || !taskEditorState) {
      return;
    }
    const latest = readLatestTaskDraft(taskEditor);
    if (latest.conflicted) {
      setTaskEditor(latest.session);
      return;
    }

    const result = commitProjectTaskDraft(latest.editor, "save");
    if (result.kind === "invalid") {
      setTaskEditor({ ...latest.session, showErrors: true });
      return;
    }

    if (result.kind === "save") {
      writeProjectTask(latest.session, result.values);
    }
    if (!taskEditor.taskId && result.kind === "save") {
      if (createMoreTasks) {
        // Create more, as Linear's: a blank composer for the next task, its
        // name field focused.
        setTaskEditor({
          projectId: taskEditor.projectId,
          fields: createProjectTaskEditorFields(),
          base: createProjectTaskEditorFields(),
          openedPinnedSlot: undefined,
          showErrors: false,
          createdInRow: (taskEditor.createdInRow ?? 0) + 1,
        });
        return;
      }
      // Back on New task, so Enter starts the next one.
      focusNewTaskAfterClose();
    }
    setTaskEditor(null);
  };

  /** Settles a changed field of the task draft: the draft's version, or the task's now. */
  const settleTaskEditorConflict = (id: string, keep: "mine" | "theirs") => {
    const group = taskConflictGroups.find(
      (candidate) => candidate.join(",") === id,
    );
    if (!taskEditor || !taskCurrentFields || !group) return;
    const settled = settleTaskConflict(
      taskEditor,
      taskCurrentFields,
      group,
      keep,
    );
    setTaskEditor({ ...taskEditor, ...settled });
  };

  const updateTaskEditorFields = (patch: Partial<ProjectTaskEditorFields>) => {
    setTaskEditor((current) =>
      current ? { ...current, fields: { ...current.fields, ...patch } } : null,
    );
  };

  /**
   * Writes the slot chosen in the Assign shortcut… picker. When the task is
   * open in the panel, its Shortcut field follows, so the panel's Save keeps it.
   */
  const assignShortcut = (
    request: ShortcutRequest,
    slot: PinnedTaskSlot | undefined,
  ) => {
    localStore.setProjectTaskPinnedSlot(
      request.projectId,
      request.task._id,
      slot,
    );
    setTaskEditor((current) =>
      current?.taskId === request.task._id
        ? {
            ...current,
            fields: { ...current.fields, pinnedSlot: slot },
            openedPinnedSlot: slot,
          }
        : current,
    );
  };

  /**
   * The guard for every path that leaves the selected project: saves a valid task
   * draft and closes the editor. Returns false when an invalid draft blocks it.
   */
  const leaveProject = () => {
    if (!leaveTaskDraft()) {
      return false;
    }
    setTaskEditor(null);
    return true;
  };

  /** Goes to a project, or to the archive with `null`, after `leaveProject`. */
  const goToProject = (projectId: string | null) => {
    // Where we are: a project id, null on the archive, undefined on the list.
    const here = isArchivePage ? null : (selectedProjectId ?? undefined);
    if (projectId === here || !leaveProject()) {
      return;
    }

    void navigate(
      projectId
        ? { to: "/projects/$projectId", params: { projectId } }
        : { to: "/projects/archive" },
    );
  };

  const handleLeaveProjectClick = (
    event: React.MouseEvent,
    nextProjectId: string | null,
  ) => {
    if (nextProjectId === selectedProjectId) {
      return;
    }

    if (!leaveProject()) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const openEditProjectModal = (project: LocalProject) => {
    setProjectModalState({ mode: "edit", projectId: project._id });
  };

  /**
   * Move up and Move down among the active projects of the list, persisted
   * like a drag. Archived projects have no order to change.
   */
  const reorderProject = (projectId: string, step: -1 | 1) => {
    const next = getSharedTableStepOrder(activeProjectIds, projectId, step);
    if (next) {
      localStore.reorderProjects(next.order);
    }
  };

  /** Runs the project action set from the list rows, right-click menus and the Properties card. */
  const runProjectAction = (
    project: LocalProject,
    actionId: ProjectActionId,
  ) => {
    return withEventAttribution({ surface: "button" }, () => {
      switch (actionId) {
        case "edit":
          openEditProjectModal(project);
          return;
        case "new-task":
          openTaskEditor(project._id);
          return;
        case "favorite":
        case "unfavorite":
          setProjectFavorite(project._id, actionId === "favorite");
          return;
        case "archive": {
          const archived = localStore.archiveProject(project._id);
          offerUndo(archived.undoToken, {
            title: archived.result.savedRunningEntry
              ? `Project archived. ${RUNNING_ENTRY_SAVED}`
              : "Project archived",
            subject: "project",
          });
          return;
        }
        case "restore": {
          const refusal = localStore.unarchiveProject(project._id);
          if (refusal) showToast(formatRestoreRefusal(refusal));
          return;
        }
      }
    });
  };

  const handleProjectSubmit = (values: ProjectFormValues) => {
    if (!projectModalState) {
      return;
    }

    if (projectModalState.mode === "create") {
      const nextId = localStore.addProject(values);
      closeProjectModal();
      void navigate({
        to: "/projects/$projectId",
        params: { projectId: nextId },
      });
      return;
    }

    localStore.updateProject(projectModalState.projectId, values);
    closeProjectModal();
  };

  const editedProject =
    projectModalState?.mode === "edit"
      ? allProjects.find(
          (project) => project._id === projectModalState.projectId,
        )
      : undefined;
  const visibleTaskEditor =
    taskEditor &&
    taskEditorState &&
    taskEditorProject &&
    isTaskEditorTargetEditable &&
    taskEditor.projectId === selectedProjectId
      ? taskEditor
      : null;
  const taskEditorForm =
    visibleTaskEditor && taskEditorState && taskEditorProject ? (
      <ProjectTaskEditorForm
        key={visibleTaskEditor.createdInRow ?? 0}
        fields={visibleTaskEditor.fields}
        createMore={{
          checked: createMoreTasks,
          onCheckedChange: setCreateMoreTasks,
        }}
        editor={taskEditorState}
        showNameError={visibleTaskEditor.showErrors}
        projectName={getProjectDisplayName(taskEditorProject)}
        taskId={visibleTaskEditor.taskId}
        trackedMs={
          visibleTaskEditor.taskId
            ? (taskMetricsByProject
                .get(visibleTaskEditor.projectId)
                ?.get(visibleTaskEditor.taskId)?.durationMs ?? 0)
            : undefined
        }
        taskPropertyPlugins={taskPropertyPlugins}
        otherTaskNames={taskEditorProject.tasks
          .filter(
            (task) =>
              task.status === "active" && task._id !== visibleTaskEditor.taskId,
          )
          .map((task) => task.name)}
        projectLocalOnly={taskEditorProject.localOnly}
        project={taskEditorProject}
        sourceLock={
          taskEditorTask && isSourceTask(taskEditorTask)
            ? {
                label: getProjectSourceLabel(
                  taskEditorProject,
                  state.projectSources,
                ),
              }
            : undefined
        }
        sourceBudget={
          taskEditorTask && isSourceTask(taskEditorTask)
            ? {
                label: getProjectSourceLabel(
                  taskEditorProject,
                  state.projectSources,
                ),
                budgetMs: taskEditorTask.budgetMs,
              }
            : undefined
        }
        sourceHours={(() => {
          const usage =
            visibleTaskEditor.taskId &&
            sourceUsageByProject
              .get(taskEditorProject._id)
              ?.get(visibleTaskEditor.taskId);
          return usage
            ? {
                label: getProjectSourceLabel(
                  taskEditorProject,
                  state.projectSources,
                ),
                ...usage,
              }
            : undefined;
        })()}
        timeSync={{
          project: taskEditorProject,
          projects: allProjects,
          connections: timeSyncConnections,
        }}
        conflicts={
          taskCurrentFields
            ? describeTaskConflicts(
                taskConflictGroups,
                visibleTaskEditor.fields,
                taskCurrentFields,
                {
                  describeTimeSyncTargets: (overrides) =>
                    describeTaskTimeSyncOverrides(
                      overrides,
                      allProjects,
                      timeSyncConnections,
                    ),
                },
              )
            : []
        }
        onKeepMine={(id) => settleTaskEditorConflict(id, "mine")}
        onUseTheirs={(id) => settleTaskEditorConflict(id, "theirs")}
        onFieldsChange={updateTaskEditorFields}
        onSave={saveTaskEditor}
        // Cancel and × discard the draft; Escape keeps it.
        onClose={() => {
          dropComposerDraft(getTaskDraftKey(visibleTaskEditor));
          setTaskEditor(null);
        }}
        onDismiss={() => setTaskEditor(null)}
        titleAs={DialogTitle}
      />
    ) : null;

  // Memoized: a new array on every render would recompute the merge
  // suggestions on every store write.
  const entriesProjectId = selectedProject?._id;
  const selectedEntries = useMemo(
    () =>
      entriesProjectId
        ? state.timesheetEntries
            .filter((entry) => entry.projectId === entriesProjectId)
            .sort((a, b) => b.localDate.localeCompare(a.localDate))
        : [],
    [state.timesheetEntries, entriesProjectId],
  );
  const listProjects = isArchivePage ? archivedProjects : activeProjects;
  // Read from the state each render, so the picker shows the task as it is.
  const mergeProject = mergeRequest
    ? state.projects.find((project) => project._id === mergeRequest.projectId)
    : undefined;
  const mergeTask = mergeProject?.tasks.find(
    (task) => task._id === mergeRequest?.taskId,
  );
  // The entries that move: those of submitted weeks stay on the task.
  const mergeEntryCount = useMemo(
    () =>
      mergeRequest
        ? state.timesheetEntries.filter(
            (entry) =>
              entry.projectId === mergeRequest.projectId &&
              entry.taskId === mergeRequest.taskId &&
              !isDateLocked(state, entry.localDate),
          ).length
        : 0,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the locks are read from the state
    [state.timesheetEntries, state.lockedWeeks, mergeRequest],
  );

  return (
    <div className="project-page">
      <div className="project-page-main">
        {selectedProject ? (
          <ProjectDetail
            key={selectedProject._id}
            project={selectedProject}
            projectSources={state.projectSources}
            metrics={
              metricsByProject.get(selectedProject._id) ?? {
                durationMs: 0,
                entryCount: 0,
              }
            }
            taskMetrics={
              taskMetricsByProject.get(selectedProject._id) ?? new Map()
            }
            entries={selectedEntries}
            budgetEntries={budgetEntries}
            projectSource={
              selectedProject.source
                ? state.projectSources?.[selectedProject.source.connectionId]
                : undefined
            }
            sourceUsage={sourceUsageByProject.get(selectedProject._id)}
            weekMs={weekMsByProject.get(selectedProject._id) ?? 0}
            editingTaskId={visibleTaskEditor?.taskId}
            onProjectAction={runProjectAction}
            onOpenTask={(task) => openTaskEditor(selectedProject._id, task)}
            onNewTask={() => openTaskEditor(selectedProject._id)}
            onLeave={(event) => handleLeaveProjectClick(event, null)}
            onAssignShortcut={(task) =>
              setShortcutRequest({ projectId: selectedProject._id, task })
            }
            onMergeInto={(task) =>
              setMergeRequest({
                projectId: selectedProject._id,
                taskId: task._id,
              })
            }
            taskPropertyPlugins={taskPropertyPlugins}
          />
        ) : (
          <>
            <h1 className="sr-only">
              {isArchivePage ? "Archived projects" : "Projects"}
            </h1>
            <PageHeader
              actions={
                <>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label="Projects options"
                        />
                      }
                    >
                      <More className="size-4" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        render={<SettingsLink page="projects" />}
                      >
                        Import and export…
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Button
                    type="button"
                    size="lg"
                    onClick={openCreateProjectModal}
                  >
                    <Plus data-icon="inline-start" />
                    New project
                  </Button>
                </>
              }
            />
            <ProjectsList
              projects={listProjects}
              projectSources={state.projectSources}
              archived={isArchivePage}
              weekMsByProject={weekMsByProject}
              taskMetricsByProject={taskMetricsByProject}
              sourceUsageByProject={sourceUsageByProject}
              dragState={projectDragState}
              pressedProjectId={pressedProjectId}
              canReorder={canReorderProjects}
              rowRefs={projectRowRefs}
              onPointerDown={handleProjectPointerDown}
              onOpen={(projectId) => {
                if (performance.now() < suppressProjectClickUntilRef.current) {
                  return;
                }
                goToProject(projectId);
              }}
              onProjectAction={runProjectAction}
              onReorder={reorderProject}
              onNewProject={openCreateProjectModal}
            />
          </>
        )}
      </div>

      {draggedProject && projectDragState ? (
        <div
          className="project-task-drag-preview"
          style={{
            width: projectDragState.width,
            minHeight: projectDragState.height,
            transform: getSharedTableDragOverlayTransform(projectDragState),
          }}
        >
          <div className="project-task-name-cell">
            <ProjectIcon
              icon={draggedProject.icon}
              color={draggedProject.color}
              className="ajour-sidebar-icon"
            />
            <span className="project-task-name">
              {getProjectDisplayName(draggedProject)}
            </span>
            {draggedProject.code ? <Chip>{draggedProject.code}</Chip> : null}
          </div>
        </div>
      ) : null}

      {/* The task composer opens as a modal dialog, centered in the window
          at every width: no side panel for a form (forms council round 8),
          and no card placed beside the row. */}
      {taskEditorForm ? (
        <Dialog
          open
          disablePointerDismissal
          onOpenChange={(open) => !open && setTaskEditor(null)}
        >
          <DialogContent
            className="max-w-xl narrow:w-[calc(100%-1rem)] narrow:max-w-[calc(100%-1rem)]"
            showCloseButton={false}
          >
            {taskEditorForm}
          </DialogContent>
        </Dialog>
      ) : null}

      {shortcutRequest ? (
        <PinnedSlotDialog
          taskName={shortcutRequest.task.name}
          taskId={shortcutRequest.task._id}
          slot={shortcutRequest.task.pinnedSlot}
          onChoose={(slot) => assignShortcut(shortcutRequest, slot)}
          onClose={() => setShortcutRequest(null)}
        />
      ) : null}

      {mergeProject && mergeTask ? (
        <MergeTaskDialog
          project={mergeProject}
          task={mergeTask}
          entryCount={mergeEntryCount}
          onClose={() => setMergeRequest(null)}
        />
      ) : null}

      {projectModalState &&
      (projectModalState.mode === "create" || editedProject) ? (
        <ProjectFormDialog
          project={editedProject}
          sourceLabel={
            editedProject
              ? getProjectSourceLabel(editedProject, state.projectSources)
              : undefined
          }
          onClose={closeProjectModal}
          onSubmit={handleProjectSubmit}
        />
      ) : null}
    </div>
  );
}
