import { normalizeTimeRoundingRule } from "@/domain/time/time-rounding";
import {
  isPinnedTaskSlot,
  type LocalProject,
  type LocalProjectDraft,
  type LocalProjectSource,
  type LocalProjectTask,
  type LocalProjectTaskDraft,
  type LocalTaskTimeSyncOverride,
  type LocalTaskTimeSyncOverrides,
  type LocalTimeSyncTarget,
  type LocalTimeSyncTargets,
  type PinnedTaskSlot,
} from "@/domain/local-state";
import {
  normalizeLocalOnly,
  normalizeTaskCommitAs,
} from "@/domain/projects/commit-target";
import { normalizeProjectIcon } from "@/domain/projects/project-icon";
import {
  formatTaskImportName,
  normalizeTaskImportName,
} from "@/domain/projects/task-import";
import { normalizePluginProperties } from "@/domain/projects/plugin-properties";
import {
  normalizeArchiveMark,
  getProjectSourceLabel,
  normalizeProjectSourceBudget,
  normalizeProjectSourceLink,
  normalizeSourceText,
  normalizeTaskSourceLink,
  sourceNameOf,
} from "@/domain/projects/source-link";
import {
  normalizeProjectTeamLink,
  normalizeTaskTeamLink,
} from "@/domain/projects/team-link";
import {
  getTaskBudgetMs,
  normalizeProjectTaskAdjustmentMs,
  normalizeProjectTaskBudgetMs,
  sameBudgetMs,
} from "@/domain/projects/task-budget";

/** The color a new project starts with. */
export const DEFAULT_PROJECT_COLOR = "#1f7667";

export interface ProjectFactories {
  createId: (prefix: string) => string;
  now: () => number;
}

export type ProjectPatch = Partial<Omit<LocalProject, "_id">>;

/** A task edit. `pinnedSlot` moves the slot from any task that holds it. */
export type ProjectTaskPatch = Partial<
  Pick<
    LocalProjectTask,
    | "name"
    | "billable"
    | "budgetMs"
    | "adjustmentMs"
    | "pinnedSlot"
    | "pluginProperties"
    | "commitAs"
    | "timeSyncTargets"
  >
>;

export function createProjectTask(
  task: LocalProjectTaskDraft,
  factories: ProjectFactories,
): LocalProjectTask {
  const createdAt = factories.now();
  const status = task.status ?? "active";
  const pluginProperties = normalizePluginProperties(task.pluginProperties);
  const commitAs = normalizeTaskCommitAs(task.commitAs);
  const timeSyncTargets = normalizeTaskTimeSyncTargets(task.timeSyncTargets);

  return {
    _id: factories.createId("task"),
    name: task.name,
    status,
    createdAt,
    archivedAt: status === "archived" ? createdAt : undefined,
    billable: task.billable ?? true,
    budgetMs: normalizeProjectTaskBudgetMs(task.budgetMs),
    adjustmentMs: normalizeProjectTaskAdjustmentMs(task.adjustmentMs),
    ...(pluginProperties ? { pluginProperties } : {}),
    ...(commitAs ? { commitAs } : {}),
    ...(timeSyncTargets ? { timeSyncTargets } : {}),
  };
}

export function createProject(
  project: LocalProjectDraft,
  factories: ProjectFactories,
): LocalProject {
  const name = project.name.trim();
  const displayName = project.displayName?.trim() || name;

  return {
    ...project,
    name,
    displayName,
    _id: factories.createId("project"),
    icon: normalizeProjectIcon(project.icon),
    status: project.status ?? "active",
    tasks: (project.tasks ?? []).map((task) =>
      createProjectTask(task, factories),
    ),
  };
}

export function normalizeProject(
  project: LocalProject,
  now: () => number,
): LocalProject {
  const name = project.name.trim();
  const displayName = project.displayName?.trim() || name;
  let hydrationTimestamp: number | undefined;
  const getHydrationTimestamp = () => (hydrationTimestamp ??= now());
  const team = normalizeProjectTeamLink(project.team);
  // A project is managed or shared, never both: the team link wins.
  const source = team ? undefined : normalizeProjectSourceLink(project.source);

  return {
    ...project,
    name,
    displayName,
    icon: normalizeProjectIcon(project.icon),
    pluginProperties: normalizePluginProperties(project.pluginProperties),
    localOnly: normalizeLocalOnly(project.localOnly),
    timeSyncTargets: normalizeTimeSyncTargets(project.timeSyncTargets),
    timeRounding:
      project.timeRounding === undefined
        ? undefined
        : normalizeTimeRoundingRule(project.timeRounding),
    favoritedAt: normalizeFavoritedAt(project.favoritedAt),
    team,
    source,
    client: normalizeSourceText(project.client),
    startsOn: normalizeSourceText(project.startsOn),
    endsOn: normalizeSourceText(project.endsOn),
    budget: normalizeProjectSourceBudget(project.budget),
    archivedByMissingSync: normalizeArchiveMark(project.archivedByMissingSync),
    archivedBySource: normalizeArchiveMark(project.archivedBySource),
    status:
      project.status === "archived" || project.status === "active"
        ? project.status
        : "active",
    tasks: (project.tasks ?? []).map((task) => {
      const createdAt = task.createdAt ?? getHydrationTimestamp();
      const status = task.status === "archived" ? "archived" : "active";
      // Only a managed project can have tasks its source knows.
      const taskSource = source
        ? normalizeTaskSourceLink(task.source)
        : undefined;

      return {
        ...task,
        status,
        createdAt,
        archivedAt:
          status === "archived" ? (task.archivedAt ?? createdAt) : undefined,
        billable: task.billable ?? true,
        // Only a task its source knows keeps a budget override; on any other
        // the overridden budget becomes its own.
        ...(taskSource
          ? {
              budgetMs: normalizeProjectTaskBudgetMs(task.budgetMs),
              budgetOverrideMs: normalizeBudgetOverrideMs(
                task.budgetOverrideMs,
              ),
            }
          : { budgetMs: getTaskBudgetMs(task), budgetOverrideMs: undefined }),
        adjustmentMs: normalizeProjectTaskAdjustmentMs(task.adjustmentMs),
        pinnedSlot: isPinnedTaskSlot(task.pinnedSlot)
          ? task.pinnedSlot
          : undefined,
        favoritedAt: normalizeFavoritedAt(task.favoritedAt),
        pluginProperties: normalizePluginProperties(task.pluginProperties),
        commitAs: normalizeTaskCommitAs(task.commitAs),
        timeSyncTargets: normalizeTaskTimeSyncTargets(task.timeSyncTargets),
        // Only a project the team knows can have tasks the team knows.
        team: team?.remoteId ? normalizeTaskTeamLink(task.team) : undefined,
        source: taskSource,
        archivedByMissingSync: normalizeArchiveMark(task.archivedByMissingSync),
        archivedBySource: normalizeArchiveMark(task.archivedBySource),
      };
    }),
  };
}

function normalizeFavoritedAt(value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

export function addProject(
  projects: LocalProject[],
  draft: LocalProjectDraft,
  factories: ProjectFactories,
) {
  const project = createProject(draft, factories);

  return {
    projects: [...projects, project],
    result: project._id,
  };
}

/**
 * The fields a managed project's source owns. The user can't change them in
 * Ajour: every sync would put the source's value back (ADR 0016).
 */
const SOURCE_OWNED_PROJECT_FIELDS = [
  "name",
  "code",
  "client",
  "startsOn",
  "endsOn",
  "budget",
] as const satisfies readonly (keyof LocalProject)[];

/**
 * Whether the project follows a project source. Its source owns the full
 * name, code, client, dates and budget above, and each source task's name,
 * status, billable and budget; the user's own fields stay editable.
 */
export function isManagedProject<T extends Pick<LocalProject, "source">>(
  project: T,
): project is T & { source: NonNullable<T["source"]> } {
  return project.source !== undefined;
}

/**
 * Whether the task is one its project source knows. Its name, status, billable
 * and budget are the source's: every sync would put them back. Its adjustment,
 * pin and Commits as stay the user's.
 */
export function isSourceTask(task: Pick<LocalProjectTask, "source">) {
  return task.source !== undefined;
}

/** A stored budget override: whole milliseconds, 0 or more. */
function normalizeBudgetOverrideMs(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
}

/**
 * A source task's override for a budget the user typed: none when it reads
 * as the source's budget, to the minute, and 0 when the user cleared a
 * budget the source sets.
 */
function budgetOverrideFor(
  task: Pick<LocalProjectTask, "budgetMs">,
  typedMs: number | undefined,
) {
  const budgetMs = normalizeProjectTaskBudgetMs(typedMs);
  return sameBudgetMs(budgetMs, task.budgetMs) ? undefined : (budgetMs ?? 0);
}

/**
 * The task without its budget override, which becomes its own budget: for a
 * task its source no longer knows.
 */
export function withBudgetOverrideFolded<T extends LocalProjectTask>(
  task: T,
): T {
  if (task.budgetOverrideMs === undefined) return task;
  const { budgetOverrideMs: _override, ...rest } = task;
  return { ...rest, budgetMs: getTaskBudgetMs(task) } as T;
}

/**
 * The patch without what the project's source decides: the fields it owns,
 * and a restore of a project it archived (see `getProjectRestoreRefusal`).
 */
function withoutSourceDecidedChanges(
  project: LocalProject,
  patch: ProjectPatch,
) {
  const restoreRefused =
    patch.status === "active" &&
    getProjectRestoreRefusal(project, undefined) !== undefined;
  if (!isManagedProject(project) && !restoreRefused) return patch;
  const allowed = { ...patch };
  if (isManagedProject(project)) {
    for (const field of SOURCE_OWNED_PROJECT_FIELDS) delete allowed[field];
  }
  if (restoreRefused) delete allowed.status;
  return allowed;
}

/**
 * Changes a project. On a managed project, a change to a field its source
 * owns is left out, and so is a restore of a project its source archived.
 */
export function updateProject(
  projects: LocalProject[],
  projectId: string,
  requested: ProjectPatch,
) {
  return projects.map((project) => {
    if (project._id !== projectId) {
      return project;
    }

    const patch = withoutSourceDecidedChanges(project, requested);
    const nextProject = { ...project, ...patch };
    if (
      typeof patch.name === "string" &&
      !Object.prototype.hasOwnProperty.call(patch, "displayName") &&
      project.displayName === project.name
    ) {
      nextProject.displayName = patch.name;
    }
    // The user's archive or restore: no longer the project source's.
    if (patch.status !== undefined && patch.status !== project.status) {
      delete nextProject.archivedByMissingSync;
      delete nextProject.archivedBySource;
    }
    return nextProject;
  });
}

export function reorderProjects(
  projects: LocalProject[],
  orderedIds: string[],
) {
  if (orderedIds.length < 2) {
    return projects;
  }

  const nextIndexById = new Map(orderedIds.map((id, index) => [id, index]));
  const selectedProjects = projects.filter((project) =>
    nextIndexById.has(project._id),
  );

  if (selectedProjects.length !== orderedIds.length) {
    return projects;
  }

  const reorderedProjects = [...selectedProjects].sort(
    (left, right) =>
      nextIndexById.get(left._id)! - nextIndexById.get(right._id)!,
  );
  let cursor = 0;
  let changed = false;
  const nextProjects = projects.map((project) => {
    if (!nextIndexById.has(project._id)) {
      return project;
    }

    const nextProject = reorderedProjects[cursor++] ?? project;
    changed ||= nextProject._id !== project._id;
    return nextProject;
  });

  return changed ? nextProjects : projects;
}

/**
 * Appends a new task, with its billable flag, budget and adjustment, to a
 * project. A pinned slot in the draft moves from any task that holds it.
 */
export function addProjectTask(
  projects: LocalProject[],
  projectId: string,
  task: LocalProjectTaskDraft,
  factories: ProjectFactories,
) {
  const createdTask = createProjectTask(task, factories);
  const nextProjects = projects.map((project) =>
    project._id === projectId
      ? { ...project, tasks: [...project.tasks, createdTask] }
      : project,
  );

  return task.pinnedSlot
    ? setProjectTaskPinnedSlot(
        nextProjects,
        projectId,
        createdTask._id,
        task.pinnedSlot,
      )
    : nextProjects;
}

/**
 * The project's task with this name as task imports compare names: trimmed,
 * spaces collapsed, case and accents ignored. An active task wins over an
 * archived one of the same name.
 */
export function findProjectTaskByImportName(
  project: Pick<LocalProject, "tasks">,
  name: string,
): LocalProjectTask | undefined {
  const key = normalizeTaskImportName(name);
  const matches = project.tasks.filter(
    (task) => normalizeTaskImportName(task.name) === key,
  );
  return matches.find((task) => task.status === "active") ?? matches[0];
}

/** What `createOrRestoreProjectTask` did. */
export type CreateOrRestoreTaskOutcome = "existing" | "restored" | "created";

/** What `createOrRestoreProjectTask` gives: the task, or why it can't. */
export type CreateOrRestoreTaskResult =
  | {
      projects: LocalProject[];
      taskId: string;
      outcome: CreateOrRestoreTaskOutcome;
    }
  | {
      projects: LocalProject[];
      /** The archived task of the name is its project source's to restore. */
      outcome: "refused";
      /** Why, as a sentence for the user. */
      refusal: string;
    };

/**
 * Gives the project a task of this name for a picker or a timelog (#481):
 * the active task of that name, an archived one restored, or a new task with
 * the name as typed, trimmed and with spaces collapsed. Matching the way
 * imports do means a later import of the same task updates this one instead
 * of adding a twin. An archived task its project source closed or left out
 * is refused, as its Restore is (#637). Throws when the project is missing
 * or the name is blank.
 */
export function createOrRestoreProjectTask(
  projects: LocalProject[],
  projectId: string,
  draft: LocalProjectTaskDraft,
  factories: ProjectFactories,
  projectSources: Readonly<Record<string, LocalProjectSource>> | undefined,
): CreateOrRestoreTaskResult {
  const project = projects.find((candidate) => candidate._id === projectId);
  if (!project) throw new Error(`No project has the id ${projectId}.`);
  const name = formatTaskImportName(draft.name);
  if (!name) throw new Error("Enter a task name.");

  const found = findProjectTaskByImportName(project, name);
  if (found?.status === "active") {
    return { projects, taskId: found._id, outcome: "existing" };
  }
  const refusal = found
    ? getTaskRestoreRefusal(project, found, projectSources)
    : undefined;
  if (refusal) return { projects, outcome: "refused", refusal };
  if (found) {
    return {
      projects: setProjectTaskStatus(
        projects,
        projectId,
        found._id,
        "active",
        factories.now,
      ),
      taskId: found._id,
      outcome: "restored",
    };
  }
  const created = createProjectTask({ ...draft, name }, factories);
  return {
    projects: projects.map((candidate) =>
      candidate._id === projectId
        ? { ...candidate, tasks: [...candidate.tasks, created] }
        : candidate,
    ),
    taskId: created._id,
    outcome: "created",
  };
}

function moveItem<T>(items: T[], fromIndex: number, toIndex: number) {
  const nextItems = [...items];
  const [item] = nextItems.splice(fromIndex, 1);

  if (!item) {
    return items;
  }

  nextItems.splice(toIndex, 0, item);
  return nextItems;
}

export function reorderProjectTask(
  projects: LocalProject[],
  projectId: string,
  taskId: string,
  toIndex: number,
) {
  return projects.map((project) => {
    if (project._id !== projectId) {
      return project;
    }

    const activeTasks = project.tasks.filter(
      (task) => task.status === "active",
    );
    if (
      activeTasks.length < 2 ||
      !Number.isFinite(toIndex) ||
      !Number.isInteger(toIndex)
    ) {
      return project;
    }

    const sourceIndex = activeTasks.findIndex((task) => task._id === taskId);
    const targetIndex = Math.max(0, Math.min(toIndex, activeTasks.length - 1));

    if (sourceIndex === -1 || sourceIndex === targetIndex) {
      return project;
    }

    return {
      ...project,
      tasks: [
        ...moveItem(activeTasks, sourceIndex, targetIndex),
        ...project.tasks.filter((task) => task.status === "archived"),
      ],
    };
  });
}

export function updateProjectTask(
  projects: LocalProject[],
  projectId: string,
  taskId: string,
  patch: ProjectTaskPatch,
) {
  const nextProjects = projects.map((project) =>
    project._id === projectId
      ? {
          ...project,
          tasks: project.tasks.map((task) =>
            task._id === taskId
              ? {
                  ...task,
                  // A source task's name and billable follow its source. Its
                  // budget does too, unless the user types their own (#816).
                  name: isSourceTask(task)
                    ? task.name
                    : (patch.name ?? task.name),
                  billable:
                    "billable" in patch && !isSourceTask(task)
                      ? (patch.billable ?? true)
                      : (task.billable ?? true),
                  budgetMs:
                    "budgetMs" in patch && !isSourceTask(task)
                      ? normalizeProjectTaskBudgetMs(patch.budgetMs)
                      : task.budgetMs,
                  budgetOverrideMs:
                    "budgetMs" in patch && isSourceTask(task)
                      ? budgetOverrideFor(task, patch.budgetMs)
                      : task.budgetOverrideMs,
                  adjustmentMs:
                    "adjustmentMs" in patch
                      ? normalizeProjectTaskAdjustmentMs(patch.adjustmentMs)
                      : task.adjustmentMs,
                  pluginProperties:
                    "pluginProperties" in patch
                      ? normalizePluginProperties(patch.pluginProperties)
                      : task.pluginProperties,
                  commitAs:
                    "commitAs" in patch
                      ? normalizeTaskCommitAs(patch.commitAs)
                      : task.commitAs,
                  timeSyncTargets:
                    "timeSyncTargets" in patch
                      ? normalizeTaskTimeSyncTargets(patch.timeSyncTargets)
                      : task.timeSyncTargets,
                }
              : task,
          ),
        }
      : project,
  );

  return "pinnedSlot" in patch
    ? setProjectTaskPinnedSlot(
        nextProjects,
        projectId,
        taskId,
        patch.pinnedSlot,
      )
    : nextProjects;
}

export function setProjectTaskStatus(
  projects: LocalProject[],
  projectId: string,
  taskId: string,
  status: LocalProjectTask["status"],
  now: () => number,
) {
  return projects.map((project) =>
    project._id === projectId
      ? {
          ...project,
          tasks: project.tasks.map((task) =>
            task._id === taskId
              ? {
                  ...task,
                  status,
                  archivedAt:
                    status === "archived"
                      ? (task.archivedAt ?? now())
                      : undefined,
                  // The user's archive or restore: no longer the source's.
                  archivedByMissingSync: undefined,
                  archivedBySource: undefined,
                }
              : task,
          ),
        }
      : project,
  );
}

/** What a hand restore gives: the projects, or why it changed nothing. */
export interface RestoreResult {
  projects: LocalProject[];
  /** Set when the restore is refused, as a sentence for the user. */
  refusal?: string;
}

/**
 * Why the user can't restore this project by hand: its project source
 * archived it, so the next sync would archive it again (#505).
 */
export function getProjectRestoreRefusal(
  project: LocalProject,
  projectSources: Readonly<Record<string, LocalProjectSource>> | undefined,
): string | undefined {
  if (project.status !== "archived") return undefined;
  const label = getProjectSourceLabel(project, projectSources);
  if (project.archivedBySource) {
    return `${sourceNameOf(label, true)} marks this project complete.`;
  }
  if (project.archivedByMissingSync) {
    return `This project is no longer in ${sourceNameOf(label)}.`;
  }
  return undefined;
}

/** What a store command gives of a `CreateOrRestoreTaskResult`: no projects. */
export type CreateOrRestoreTaskGiven =
  CreateOrRestoreTaskResult extends infer Result
    ? Result extends unknown
      ? Omit<Result, "projects">
      : never
    : never;

/** The toast text for a refused restore, from a restore refusal. */
export function formatRestoreRefusal(refusal: string) {
  return `Can't restore. ${refusal}`;
}

/** Why the user can't restore this task by hand: its source archived it. */
export function getTaskRestoreRefusal(
  project: LocalProject,
  task: LocalProjectTask,
  projectSources: Readonly<Record<string, LocalProjectSource>> | undefined,
): string | undefined {
  if (task.status !== "archived") return undefined;
  const label = getProjectSourceLabel(project, projectSources);
  if (task.archivedBySource) {
    return `${sourceNameOf(label, true)} closed this task.`;
  }
  if (task.archivedByMissingSync) {
    return `This task is no longer in ${sourceNameOf(label)}.`;
  }
  return undefined;
}

/**
 * The user's Restore of an archived project. A project its source archived
 * stays archived: the source decides when it comes back.
 */
export function restoreProject(
  projects: LocalProject[],
  projectId: string,
  projectSources: Readonly<Record<string, LocalProjectSource>> | undefined,
): RestoreResult {
  const project = projects.find((candidate) => candidate._id === projectId);
  const refusal = project
    ? getProjectRestoreRefusal(project, projectSources)
    : undefined;
  if (refusal) return { projects, refusal };
  return { projects: updateProject(projects, projectId, { status: "active" }) };
}

/**
 * The user's Restore of an archived task. A task its source closed or left
 * out stays archived.
 */
export function restoreProjectTask(
  projects: LocalProject[],
  projectId: string,
  taskId: string,
  projectSources: Readonly<Record<string, LocalProjectSource>> | undefined,
  now: () => number,
): RestoreResult {
  const project = projects.find((candidate) => candidate._id === projectId);
  const task = project?.tasks.find((candidate) => candidate._id === taskId);
  const refusal =
    project && task
      ? getTaskRestoreRefusal(project, task, projectSources)
      : undefined;
  if (refusal) return { projects, refusal };
  return {
    projects: setProjectTaskStatus(projects, projectId, taskId, "active", now),
  };
}

/**
 * Gives a task a pinned slot, or clears it when `slot` is undefined. A slot
 * belongs to one task at most, so assigning a slot another task holds moves it:
 * that task loses it. The task's previous slot becomes free.
 */
export function setProjectTaskPinnedSlot(
  projects: LocalProject[],
  projectId: string,
  taskId: string,
  slot: PinnedTaskSlot | undefined,
) {
  return projects.map((project) => {
    const isTarget = (task: LocalProjectTask) =>
      project._id === projectId && task._id === taskId;
    const holdsSlot = (task: LocalProjectTask) =>
      slot !== undefined && task.pinnedSlot === slot;

    if (!project.tasks.some((task) => isTarget(task) || holdsSlot(task))) {
      return project;
    }

    return {
      ...project,
      tasks: project.tasks.map((task) => {
        if (isTarget(task)) {
          return { ...task, pinnedSlot: slot };
        }

        return holdsSlot(task) ? { ...task, pinnedSlot: undefined } : task;
      }),
    };
  });
}

/** A time sync connection, as a project's targets key it. */
export interface TimeSyncTargetConnection {
  pluginId: string;
  connectionId: string;
}

/**
 * The project's time sync target for the connection: where its time goes,
 * or undefined for Don't send (#1099).
 */
export function getTimeSyncTarget(
  project: Pick<LocalProject, "timeSyncTargets">,
  connection: TimeSyncTargetConnection,
): LocalTimeSyncTarget | undefined {
  const byConnection = ownValue(project.timeSyncTargets, connection.pluginId);
  return ownValue(byConnection, connection.connectionId);
}

function ownValue<T>(record: Record<string, T> | undefined, key: string) {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

/**
 * The task's override of its project's time sync target for the connection:
 * Don't send, another target, or undefined for Same as project (#1100).
 */
export function getTaskTimeSyncOverride(
  task: Pick<LocalProjectTask, "timeSyncTargets">,
  connection: TimeSyncTargetConnection,
): LocalTaskTimeSyncOverride | undefined {
  const byConnection = ownValue(task.timeSyncTargets, connection.pluginId);
  return ownValue(byConnection, connection.connectionId);
}

/**
 * Where an entry on the task goes for a connection that doesn't manage its
 * project, or undefined for nowhere: the task's override, else the
 * project's target (#1100). An override works when the project sends
 * nothing.
 */
export function getEntryTimeSyncTarget(
  project: Pick<LocalProject, "timeSyncTargets">,
  task: Pick<LocalProjectTask, "timeSyncTargets">,
  connection: TimeSyncTargetConnection,
): LocalTimeSyncTarget | undefined {
  const override = getTaskTimeSyncOverride(task, connection);
  if (override === "dontSend") return undefined;
  return override ?? getTimeSyncTarget(project, connection);
}

/**
 * Targets keyed by plugin then connection, with the connection's set to
 * `value`, or dropped for undefined. Undefined when none is left.
 */
function withConnectionValue<T>(
  targets: Record<string, Record<string, T>> | undefined,
  connection: TimeSyncTargetConnection,
  value: T | undefined,
): Record<string, Record<string, T>> | undefined {
  const { [connection.pluginId]: byConnection = {}, ...otherPlugins } =
    targets ?? {};
  const { [connection.connectionId]: _previous, ...otherConnections } =
    byConnection;
  const nextByConnection =
    value === undefined
      ? otherConnections
      : {
          ...otherConnections,
          [connection.connectionId]:
            typeof value === "object" ? { ...value } : value,
        };
  const next = Object.keys(nextByConnection).length
    ? { ...otherPlugins, [connection.pluginId]: nextByConnection }
    : otherPlugins;
  return Object.keys(next).length ? next : undefined;
}

/**
 * A task's overrides with the connection's set to `override`, or back to
 * Same as project with undefined. Undefined when none is left (#1100).
 */
export function withTaskTimeSyncOverride(
  overrides: LocalTaskTimeSyncOverrides | undefined,
  connection: TimeSyncTargetConnection,
  override: LocalTaskTimeSyncOverride | undefined,
): LocalTaskTimeSyncOverrides | undefined {
  return withConnectionValue(overrides, connection, override);
}

function withTimeSyncTarget(
  targets: LocalTimeSyncTargets | undefined,
  connection: TimeSyncTargetConnection,
  target: LocalTimeSyncTarget | undefined,
): LocalTimeSyncTargets | undefined {
  return withConnectionValue(targets, connection, target);
}

/**
 * Sets where the project's time goes for a time sync connection, or Don't
 * send with undefined (#1099). A project the connection manages has no
 * target: its own time goes as itself. Returns the projects unchanged when
 * nothing changes.
 */
export function setProjectTimeSyncTarget(
  projects: LocalProject[],
  projectId: string,
  connection: TimeSyncTargetConnection,
  target: LocalTimeSyncTarget | undefined,
): LocalProject[] {
  const project = projects.find((candidate) => candidate._id === projectId);
  if (!project) return projects;
  if (
    target &&
    project.source?.pluginId === connection.pluginId &&
    project.source.connectionId === connection.connectionId
  ) {
    return projects;
  }
  const current = getTimeSyncTarget(project, connection);
  if (
    current?.projectRemoteId === target?.projectRemoteId &&
    current?.taskRemoteId === target?.taskRemoteId
  ) {
    return projects;
  }
  const timeSyncTargets = withTimeSyncTarget(
    project.timeSyncTargets,
    connection,
    target,
  );
  return projects.map((candidate) => {
    if (candidate !== project) return candidate;
    const { timeSyncTargets: _previous, ...rest } = candidate;
    return timeSyncTargets ? { ...rest, timeSyncTargets } : rest;
  });
}

/** The record without the connection's value, or itself when it has none. */
function withoutConnection<
  T extends { timeSyncTargets?: Record<string, Record<string, unknown>> },
>(record: T, connection: TimeSyncTargetConnection): T {
  const byConnection = ownValue(record.timeSyncTargets, connection.pluginId);
  if (ownValue(byConnection, connection.connectionId) === undefined) {
    return record;
  }
  const timeSyncTargets = withConnectionValue(
    record.timeSyncTargets,
    connection,
    undefined,
  );
  const { timeSyncTargets: _previous, ...rest } = record;
  return (timeSyncTargets ? { ...rest, timeSyncTargets } : rest) as T;
}

/**
 * Drops every project's target and every task's override for a connection,
 * such as one just removed, whose projects are no longer managed so its
 * targets never resolve again.
 */
export function dropTimeSyncTargets(
  projects: LocalProject[],
  connection: TimeSyncTargetConnection,
): LocalProject[] {
  let changed = false;
  const next = projects.map((project) => {
    const tasks = project.tasks.map((task) =>
      withoutConnection(task, connection),
    );
    const tasksChanged = tasks.some(
      (task, index) => task !== project.tasks[index],
    );
    const dropped = withoutConnection(project, connection);
    if (dropped === project && !tasksChanged) return project;
    changed = true;
    return tasksChanged ? { ...dropped, tasks } : dropped;
  });
  return changed ? next : projects;
}

/** Stored targets, keeping only well-formed ones. Undefined when none. */
export function normalizeTimeSyncTargets(
  value: unknown,
): LocalTimeSyncTargets | undefined {
  return normalizeByConnection(value, readTimeSyncTarget);
}

/**
 * A task's stored overrides, keeping only well-formed ones: Don't send or a
 * target. Undefined when none (#1100).
 */
export function normalizeTaskTimeSyncTargets(
  value: unknown,
): LocalTaskTimeSyncOverrides | undefined {
  return normalizeByConnection(value, (override) =>
    override === "dontSend" ? "dontSend" : readTimeSyncTarget(override),
  );
}

function readTimeSyncTarget(value: unknown): LocalTimeSyncTarget | undefined {
  return isPlainRecord(value) &&
    isNonEmptyString(value.projectRemoteId) &&
    isNonEmptyString(value.taskRemoteId)
    ? {
        projectRemoteId: value.projectRemoteId,
        taskRemoteId: value.taskRemoteId,
      }
    : undefined;
}

function normalizeByConnection<T>(
  value: unknown,
  read: (value: unknown) => T | undefined,
): Record<string, Record<string, T>> | undefined {
  if (!isPlainRecord(value)) return undefined;
  let targets: Record<string, Record<string, T>> | undefined;
  for (const [pluginId, byConnection] of Object.entries(value)) {
    if (!pluginId || !isPlainRecord(byConnection)) continue;
    for (const [connectionId, stored] of Object.entries(byConnection)) {
      const normalized = connectionId ? read(stored) : undefined;
      if (normalized !== undefined) {
        targets = withConnectionValue(
          targets,
          { pluginId, connectionId },
          normalized,
        );
      }
    }
  }
  return targets;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * Stars a project at `favoritedAt`, or removes its star when undefined. A
 * project's star and its tasks' stars are independent.
 */
export function setProjectFavorite(
  projects: LocalProject[],
  projectId: string,
  favoritedAt: number | undefined,
) {
  return projects.map((project) =>
    project._id === projectId ? { ...project, favoritedAt } : project,
  );
}

/** Stars a task at `favoritedAt`, or removes its star when undefined. */
export function setProjectTaskFavorite(
  projects: LocalProject[],
  projectId: string,
  taskId: string,
  favoritedAt: number | undefined,
) {
  return projects.map((project) =>
    project._id === projectId
      ? {
          ...project,
          tasks: project.tasks.map((task) =>
            task._id === taskId ? { ...task, favoritedAt } : task,
          ),
        }
      : project,
  );
}

export type Favorite =
  | { kind: "project"; project: LocalProject; favoritedAt: number }
  | {
      kind: "task";
      project: LocalProject;
      task: LocalProjectTask;
      favoritedAt: number;
    };

/**
 * The starred projects and tasks, mixed, newest star first. An archived task,
 * or anything in an archived project, keeps its star but is left out until it
 * is restored.
 */
export function getFavorites(projects: readonly LocalProject[]): Favorite[] {
  const favorites: Favorite[] = [];

  for (const project of projects) {
    if (project.status !== "active") continue;
    if (project.favoritedAt !== undefined) {
      favorites.push({
        kind: "project",
        project,
        favoritedAt: project.favoritedAt,
      });
    }
    for (const task of project.tasks) {
      if (task.status === "active" && task.favoritedAt !== undefined) {
        favorites.push({
          kind: "task",
          project,
          task,
          favoritedAt: task.favoritedAt,
        });
      }
    }
  }

  return favorites.sort((a, b) => b.favoritedAt - a.favoritedAt);
}

export interface PinnedTask {
  project: LocalProject;
  task: LocalProjectTask;
}

/**
 * The task holding each pinned slot, archived or not. A slot no task holds is
 * missing from the map.
 */
export function getPinnedTasksBySlot(projects: LocalProject[]) {
  const pinnedTasks = new Map<PinnedTaskSlot, PinnedTask>();

  for (const project of projects) {
    for (const task of project.tasks) {
      if (task.pinnedSlot && !pinnedTasks.has(task.pinnedSlot)) {
        pinnedTasks.set(task.pinnedSlot, { project, task });
      }
    }
  }

  return pinnedTasks;
}

/**
 * The task a number key opens or starts. An archived task, or a task in an
 * archived project, keeps its slot, but the key does nothing until it is restored.
 */
export function findPinnedTask(
  projects: LocalProject[],
  slot: PinnedTaskSlot,
): PinnedTask | undefined {
  const pinnedTask = getPinnedTasksBySlot(projects).get(slot);

  return pinnedTask?.project.status === "active" &&
    pinnedTask.task.status === "active"
    ? pinnedTask
    : undefined;
}
