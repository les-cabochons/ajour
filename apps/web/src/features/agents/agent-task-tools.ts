import {
  writeToolInputSchemas,
  type WriteToolInput,
} from "@ajour/shared/agent-tools";
import {
  getProjectActions,
  getTaskActions,
} from "@/domain/actions/object-actions";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import {
  getLocalProjectDisplayName,
  PINNED_TASK_SLOTS,
  type LocalAppState,
  type LocalProject,
  type LocalProjectTask,
  type LocalTaskTimeSyncOverride,
  type PinnedTaskSlot,
} from "@/domain/local-state";
import {
  applyCommitsAsChoice,
  getTaskNameField,
  setPluginPropertyDraft,
  type TaskPropertyPlugin,
} from "@/domain/projects/plugin-properties";
import {
  findProjectTaskByImportName,
  getTaskRestoreRefusal,
  isSourceTask,
  withTaskTimeSyncOverride,
  type ProjectTaskPatch,
} from "@/domain/projects/project-transitions";
import {
  getProjectSourceLabel,
  sourceNameOf,
} from "@/domain/projects/source-link";
import {
  describeTaskMerge,
  getTaskMergeRefusal,
  TASK_MERGE_REFUSALS,
} from "@/domain/projects/task-merge";
import { formatTaskImportName } from "@/domain/projects/task-import";
import { listTimeSyncTargetChoices } from "@/domain/projects/time-sync";
import {
  assertAllowed,
  type AgentWriteOutcome,
} from "@/features/agents/agent-write-tools";
import { getPluginsOverview } from "@/lib/app-api";
import { localStore } from "@/lib/local-store";
import { listPropertyPlugins } from "@/lib/plugin-project-properties";
import {
  activeTimeSyncConnections,
  type ActiveTimeSyncConnection,
} from "@/lib/time-sync";
import { withinDeadline } from "@/lib/within-deadline";

/**
 * The task tools (#1165): what the Projects page does to a task, for an
 * agent. Each runs the store action its menu or editor runs, checks the
 * task's action set, and refuses with the UI's reason. Every write returns
 * an Undo, also where the UI has none, such as Restore (ADR 0042).
 */

export const TASK_WRITE_TOOLS = [
  "create_task",
  "edit_task",
  "archive_tasks",
  "restore_tasks",
  "merge_task",
  "reorder_tasks",
] as const;
export type TaskWriteTool = (typeof TASK_WRITE_TOOLS)[number];

export function isTaskWriteTool(tool: string): tool is TaskWriteTool {
  return (TASK_WRITE_TOOLS as readonly string[]).includes(tool);
}

/** What edit_task reads from the plugins, loaded before the write. */
export interface TaskToolContext {
  /** The active plugins' task fields. Undefined when Ajour couldn't read them. */
  taskPlugins?: readonly TaskPropertyPlugin[];
  /** The active time sync connections. Undefined when Ajour couldn't read them. */
  timeSyncConnections?: readonly ActiveTimeSyncConnection[];
}

/**
 * How long edit_task waits for the plugins: well inside the bridge's
 * 10-second timeout, as the reads that name tasks do.
 */
const PLUGINS_DEADLINE_MS = 2_000;

const MINUTE = 60_000;

/**
 * Reads the plugins an edit_task call needs: their task fields for
 * `commitsAs` and `properties`, the time sync connections for `timeSync`.
 * Any other call needs none.
 */
export async function loadTaskToolContext(
  tool: TaskWriteTool,
  rawInput: unknown,
): Promise<TaskToolContext> {
  if (tool !== "edit_task") return {};
  const parsed = writeToolInputSchemas.edit_task.safeParse(rawInput);
  // The write parses it again and refuses with the reason.
  if (!parsed.success) return {};
  const input = parsed.data;
  const [plugins, overview] = await Promise.all([
    input.commitsAs || input.properties
      ? withinDeadline(listPropertyPlugins(), PLUGINS_DEADLINE_MS)
      : undefined,
    input.timeSync
      ? withinDeadline(getPluginsOverview(), PLUGINS_DEADLINE_MS)
      : undefined,
  ]);
  return {
    ...(plugins ? { taskPlugins: plugins.tasks } : {}),
    ...(overview
      ? { timeSyncConnections: activeTimeSyncConnections(overview) }
      : {}),
  };
}

/** The task with this id, in whichever project holds it. */
function requireTask(state: LocalAppState, taskId: string) {
  for (const project of state.projects) {
    const task = project.tasks.find((candidate) => candidate._id === taskId);
    if (task) return { project, task };
  }
  throw new AgentToolRefusal(
    `No task has the id ${taskId}. Call list_projects.`,
  );
}

function requireProject(state: LocalAppState, projectId: string) {
  const project = state.projects.find(
    (candidate) => candidate._id === projectId,
  );
  if (!project) {
    throw new AgentToolRefusal(
      `No project has the id ${projectId}. Call list_projects.`,
    );
  }
  return project;
}

/** "Acme · Build", as the Undo toast and the activity list name a task. */
function taskTitle(project: LocalProject, task: { name: string }) {
  return `${getLocalProjectDisplayName(project)} · ${task.name}`;
}

/** The slot as list_projects numbers it: key 0 is slot 10. */
function slotNumber(slot: PinnedTaskSlot) {
  return PINNED_TASK_SLOTS.indexOf(slot) + 1;
}

/** Each listed task once, in the order given. */
function requireTasks(state: LocalAppState, taskIds: readonly string[]) {
  return [...new Set(taskIds)].map((taskId) => requireTask(state, taskId));
}

export function runTaskWriteTool(
  tool: TaskWriteTool,
  rawInput: unknown,
  context: TaskToolContext,
): AgentWriteOutcome {
  const state = localStore.snapshot();
  switch (tool) {
    case "create_task":
      return createTask(
        state,
        writeToolInputSchemas.create_task.parse(rawInput),
      );
    case "edit_task":
      return editTask(
        state,
        writeToolInputSchemas.edit_task.parse(rawInput),
        context,
      );
    case "archive_tasks":
      return archiveTasks(
        state,
        writeToolInputSchemas.archive_tasks.parse(rawInput),
      );
    case "restore_tasks":
      return restoreTasks(
        state,
        writeToolInputSchemas.restore_tasks.parse(rawInput),
      );
    case "merge_task":
      return mergeTask(state, writeToolInputSchemas.merge_task.parse(rawInput));
    case "reorder_tasks":
      return reorderTasks(
        state,
        writeToolInputSchemas.reorder_tasks.parse(rawInput),
      );
  }
}

/**
 * As typing a name in a task picker: the active task of the name, an
 * archived one restored, or a new one. An archived task its source closed
 * stays archived.
 */
function createTask(
  state: LocalAppState,
  input: WriteToolInput<"create_task">,
): AgentWriteOutcome {
  const project = requireProject(state, input.projectId);
  assertAllowed(getProjectActions(project), "new-task");
  const found = findProjectTaskByImportName(
    project,
    formatTaskImportName(input.name),
  );
  const { result, undoToken } = localStore.createOrRestoreProjectTaskWithUndo(
    project._id,
    { name: input.name },
  );
  if (result.outcome === "refused") {
    throw new AgentToolRefusal(
      `Can't restore ${found?.name ?? input.name}. ${result.refusal}`,
    );
  }
  const task = requireTask(localStore.snapshot(), result.taskId).task;
  return {
    output: {
      taskId: task._id,
      name: task.name,
      projectId: project._id,
      outcome: result.outcome,
    },
    undoToken,
    action:
      result.outcome === "created"
        ? "Created the task"
        : result.outcome === "restored"
          ? "Restored the task"
          : "Found the task, which already existed",
    objectId: task._id,
    objectTitle: taskTitle(project, task),
    undoSubject: "project",
  };
}

/** The editor's fields the call changes, as `updateProjectTask` takes them. */
function readTaskPatch(
  state: LocalAppState,
  project: LocalProject,
  task: LocalProjectTask,
  input: WriteToolInput<"edit_task">,
  context: TaskToolContext,
): ProjectTaskPatch {
  const patch: ProjectTaskPatch = {};
  if (
    isSourceTask(task) &&
    ((input.name !== undefined && input.name !== task.name) ||
      (input.billable !== undefined &&
        input.billable !== (task.billable ?? true)))
  ) {
    const label = getProjectSourceLabel(project, state.projectSources);
    throw new AgentToolRefusal(
      `${sourceNameOf(label, true)} sets this task's name and billable.`,
    );
  }
  if (input.name !== undefined) patch.name = input.name;
  if (input.billable !== undefined) patch.billable = input.billable;
  // The editor keeps hours to the minute.
  const toMs = (hours: number) => Math.round(hours * 60) * MINUTE;
  if (input.budgetHours !== undefined) {
    patch.budgetMs =
      input.budgetHours === null ? undefined : toMs(input.budgetHours);
  }
  if (input.adjustmentHours !== undefined) {
    patch.adjustmentMs =
      input.adjustmentHours === null ? undefined : toMs(input.adjustmentHours);
  }

  if (input.properties || input.commitsAs) {
    const plugins = context.taskPlugins;
    if (!plugins) {
      throw new AgentToolRefusal(
        "Ajour couldn't read the plugins' task fields. Try again.",
      );
    }
    let owner = { pluginProperties: task.pluginProperties };
    for (const property of input.properties ?? []) {
      const { plugin, field } = findTaskField(plugins, property);
      owner = {
        pluginProperties: setPluginPropertyDraft(
          owner,
          plugin.pluginId,
          field.id,
          property.value.trim(),
        ),
      };
    }
    patch.pluginProperties = owner.pluginProperties;
    if (input.commitsAs) {
      Object.assign(
        patch,
        readCommitsAs(project, task, input.commitsAs, plugins, owner),
      );
    }
  }

  if (input.timeSync) {
    patch.timeSyncTargets = readTimeSync(state, project, task, input.timeSync, {
      connections: context.timeSyncConnections,
    });
  }
  return patch;
}

/** Matches a section or field by its id or its label, ignoring case. */
function sameName(value: string, ...names: string[]) {
  const key = value.trim().toLowerCase();
  return names.some((name) => name.toLowerCase() === key);
}

function findTaskField(
  plugins: readonly TaskPropertyPlugin[],
  property: { section: string; field: string },
) {
  const plugin = plugins.find((candidate) =>
    sameName(
      property.section,
      candidate.pluginId,
      candidate.capability.section,
    ),
  );
  if (!plugin) {
    const sections = plugins.map((item) => item.capability.section);
    throw new AgentToolRefusal(
      sections.length > 0
        ? `No plugin adds the task section ${property.section}. The sections: ${sections.join(", ")}.`
        : "No plugin adds task fields.",
    );
  }
  const field = plugin.capability.fields.find((candidate) =>
    sameName(property.field, candidate.id, candidate.label),
  );
  if (!field) {
    const fields = plugin.capability.fields
      .map((item) => `${item.label} (${item.id})`)
      .join(", ");
    throw new AgentToolRefusal(
      `${plugin.capability.section} has no task field ${property.field}. Its fields: ${fields}.`,
    );
  }
  return { plugin, field };
}

/**
 * The editor's Commits as, from the first plugin with a field that defaults
 * to the task's name, as the created task's Change does. Another task is an
 * active task of the same project.
 */
function readCommitsAs(
  project: LocalProject,
  task: LocalProjectTask,
  commitsAs: NonNullable<WriteToolInput<"edit_task">["commitsAs"]>,
  plugins: readonly TaskPropertyPlugin[],
  owner: Pick<LocalProjectTask, "pluginProperties">,
): Pick<ProjectTaskPatch, "commitAs" | "pluginProperties"> {
  if (project.localOnly) {
    throw new AgentToolRefusal(
      "The project is local only, so this task is never committed.",
    );
  }
  const plugin = plugins.find((candidate) => getTaskNameField(candidate));
  if (commitsAs.kind !== "task") {
    const commitAs =
      commitsAs.kind === "not-known-yet"
        ? "waiting"
        : commitsAs.kind === "local-only"
          ? "local"
          : undefined;
    return plugin
      ? applyCommitsAsChoice(owner, plugin, commitAs ?? "own")
      : { commitAs, pluginProperties: owner.pluginProperties };
  }
  if (!plugin) {
    throw new AgentToolRefusal(
      "No plugin maps a task to another task's name, so this task commits as its own name.",
    );
  }
  const target = findProjectTaskByImportName(project, commitsAs.name);
  if (!target || target.status !== "active" || target._id === task._id) {
    throw new AgentToolRefusal(
      `${getLocalProjectDisplayName(project)} has no active task named ${commitsAs.name}. Create it with create_task first.`,
    );
  }
  return applyCommitsAsChoice(owner, plugin, "another", target.name);
}

/**
 * The task's time sync overrides after the call: per connection that
 * doesn't manage its project, Same as project, Don't send, or a task of a
 * project the connection manages (#1100).
 */
function readTimeSync(
  state: LocalAppState,
  project: LocalProject,
  task: LocalProjectTask,
  changes: NonNullable<WriteToolInput<"edit_task">["timeSync"]>,
  {
    connections,
  }: { connections: readonly ActiveTimeSyncConnection[] | undefined },
) {
  if (!connections) {
    throw new AgentToolRefusal(
      "Ajour couldn't read the time sync connections. Try again.",
    );
  }
  let overrides = task.timeSyncTargets;
  for (const change of changes) {
    const connection = connections.find((candidate) =>
      sameName(change.connection, candidate.connectionId, candidate.label),
    );
    if (!connection) {
      const names = connections.map((candidate) => candidate.label);
      throw new AgentToolRefusal(
        names.length > 0
          ? `No active time sync connection is named ${change.connection}. Ajour's are: ${names.join(", ")}.`
          : "Ajour has no active time sync connection.",
      );
    }
    if (
      project.source?.pluginId === connection.pluginId &&
      project.source.connectionId === connection.connectionId
    ) {
      throw new AgentToolRefusal(
        `${connection.label} manages ${getLocalProjectDisplayName(project)}, so its tasks' time goes there as themselves.`,
      );
    }
    let override: LocalTaskTimeSyncOverride | undefined;
    if (change.sendTo === "dont-send") override = "dontSend";
    else if (change.sendTo !== "same-as-project") {
      const { taskId } = change.sendTo;
      const choice = listTimeSyncTargetChoices(state.projects, connection).find(
        (candidate) => candidate.task._id === taskId,
      );
      if (!choice) {
        throw new AgentToolRefusal(
          `${connection.label} can't send time to the task ${taskId}. Pick an active task of a project ${connection.label} manages, from list_projects.`,
        );
      }
      override = choice.target;
    }
    overrides = withTaskTimeSyncOverride(overrides, connection, override);
  }
  return overrides;
}

/**
 * The task editor's Save, Assign shortcut… and the star, in one action
 * with one Undo. The store actions have none of their own, but Remove from
 * favorites.
 */
function editTask(
  state: LocalAppState,
  input: WriteToolInput<"edit_task">,
  context: TaskToolContext,
): AgentWriteOutcome {
  const { project, task } = requireTask(state, input.taskId);
  const { taskId: _taskId, favorite, pinnedSlot, ...fields } = input;
  const editsFields = Object.values(fields).some(
    (value) => value !== undefined,
  );
  if (!editsFields && favorite === undefined && pinnedSlot === undefined) {
    throw new AgentToolRefusal("Give at least one field to change.");
  }
  const actions = getTaskActions(project, task);
  if (editsFields) assertAllowed(actions, "edit");
  if (pinnedSlot !== undefined) assertAllowed(actions, "assign-shortcut");
  const starred = task.favoritedAt !== undefined;
  const star = favorite !== undefined && favorite !== starred;
  if (star) assertAllowed(actions, favorite ? "favorite" : "unfavorite");

  const patch = editsFields
    ? readTaskPatch(state, project, task, input, context)
    : {};
  const slot =
    pinnedSlot === undefined
      ? undefined
      : pinnedSlot === null
        ? null
        : PINNED_TASK_SLOTS[pinnedSlot - 1]!;
  const moveSlot =
    slot !== undefined && (slot ?? undefined) !== task.pinnedSlot;
  // A slot belongs to one task, in any project: Assign shortcut… moves it.
  const holder = slot
    ? state.projects.flatMap((candidate) =>
        candidate.tasks
          .filter((other) => other.pinnedSlot === slot && other !== task)
          .map((other) => ({ project: candidate, task: other })),
      )[0]
    : undefined;

  const { undoToken } = localStore.runWithUndo(() => {
    if (Object.keys(patch).length > 0) {
      localStore.updateProjectTask(project._id, task._id, patch);
    }
    if (moveSlot) {
      localStore.setProjectTaskPinnedSlot(
        project._id,
        task._id,
        slot ?? undefined,
      );
    }
    if (star)
      localStore.setProjectTaskFavorite(project._id, task._id, favorite);
  });

  const after = requireTask(localStore.snapshot(), task._id).task;
  const taken = moveSlot && holder ? holder : undefined;
  return {
    output: {
      taskId: after._id,
      name: after.name,
      projectId: project._id,
      favorite: after.favoritedAt !== undefined,
      ...(after.pinnedSlot ? { pinnedSlot: slotNumber(after.pinnedSlot) } : {}),
      ...(taken
        ? {
            slotTakenFrom: {
              taskId: taken.task._id,
              name: taken.task.name,
              projectId: taken.project._id,
              projectName: getLocalProjectDisplayName(taken.project),
            },
          }
        : {}),
    },
    undoToken,
    action: taken
      ? `Edited the task. Shortcut ${slot} moved from ${taken.task.name}`
      : "Edited the task",
    objectId: after._id,
    objectTitle: taskTitle(project, after),
    undoSubject: "project",
  };
}

/** Said after Archive when the running entry was on what it archived. */
const RUNNING_ENTRY_SAVED = "Its running entry stopped and was saved";

/** Archive, as the menu and a selection's Archive N tasks run it, with one Undo. */
function archiveTasks(
  state: LocalAppState,
  input: WriteToolInput<"archive_tasks">,
): AgentWriteOutcome {
  const tasks = requireTasks(state, input.taskIds);
  // Every task is checked before any write, so a refusal archives nothing.
  for (const { project, task } of tasks) {
    if (task.status === "archived") {
      throw new AgentToolRefusal(`The task ${task.name} is already archived.`);
    }
    assertAllowed(getTaskActions(project, task), "archive");
  }
  const { result: saved, undoToken } = localStore.runWithUndo(() =>
    tasks
      .map(
        ({ project, task }) =>
          localStore.archiveProjectTask(project._id, task._id).result
            .savedRunningEntry,
      )
      .some(Boolean),
  );
  const first = tasks[0]!;
  const archived =
    tasks.length === 1 ? "Archived the task" : `Archived ${tasks.length} tasks`;
  return {
    output: { archived: tasks.length, savedRunningEntry: saved },
    undoToken,
    action: saved ? `${archived}. ${RUNNING_ENTRY_SAVED}` : archived,
    objectId: first.task._id,
    objectTitle:
      tasks.length === 1
        ? taskTitle(first.project, first.task)
        : `${tasks.length} tasks`,
    undoSubject: "project",
  };
}

/**
 * Restore, as the menu runs it, with an Undo the menu doesn't have. A task
 * its source closed or left out stays archived.
 */
function restoreTasks(
  state: LocalAppState,
  input: WriteToolInput<"restore_tasks">,
): AgentWriteOutcome {
  const tasks = requireTasks(state, input.taskIds);
  for (const { project, task } of tasks) {
    if (task.status === "active") {
      throw new AgentToolRefusal(`The task ${task.name} isn't archived.`);
    }
    assertAllowed(getTaskActions(project, task), "restore");
    const refusal = getTaskRestoreRefusal(project, task, state.projectSources);
    if (refusal) {
      throw new AgentToolRefusal(`Can't restore ${task.name}. ${refusal}`);
    }
  }
  const { result: refusal, undoToken } = localStore.runWithUndo(() =>
    tasks
      .map(({ project, task }) =>
        localStore.unarchiveProjectTask(project._id, task._id),
      )
      .find((reason) => reason !== undefined),
  );
  // The check above reads the same state, so the store refuses nothing.
  if (refusal)
    throw new Error(`The store refused a checked restore: ${refusal}`);
  const first = tasks[0]!;
  return {
    output: { restored: tasks.length },
    undoToken,
    action:
      tasks.length === 1
        ? "Restored the task"
        : `Restored ${tasks.length} tasks`,
    objectId: first.task._id,
    objectTitle:
      tasks.length === 1
        ? taskTitle(first.project, first.task)
        : `${tasks.length} tasks`,
    undoSubject: "project",
  };
}

/**
 * Merge into… (#507): moves the task's entries and running entry to another
 * task of its managed project, keeps entries in submitted weeks, and
 * archives it.
 */
function mergeTask(
  state: LocalAppState,
  input: WriteToolInput<"merge_task">,
): AgentWriteOutcome {
  const { project, task } = requireTask(state, input.taskId);
  const into = requireTask(state, input.intoTaskId).task;
  const reason = getTaskMergeRefusal(
    state.projects,
    project._id,
    task._id,
    into._id,
  );
  if (reason) {
    throw new AgentToolRefusal(`Can't merge. ${TASK_MERGE_REFUSALS[reason]}`);
  }
  const actions = getTaskActions(project, task);
  // The menu leaves Merge into… out for a Local only task.
  if (!actions.some((action) => action.id === "merge-into")) {
    throw new AgentToolRefusal(
      `Can't merge. ${task.name} is Local only, so its time never reaches your timesheet.`,
    );
  }
  assertAllowed(actions, "merge-into");
  const { result, undoToken } = localStore.mergeTask(
    project._id,
    task._id,
    into._id,
  );
  // The check above reads the same state, so the store refuses nothing.
  if (result.kind === "refused") {
    throw new AgentToolRefusal(
      `Can't merge. ${TASK_MERGE_REFUSALS[result.reason]}`,
    );
  }
  return {
    output: {
      intoTaskId: into._id,
      movedEntries: result.movedEntryCount,
      keptEntries: result.keptEntryCount,
      movedRunningEntry: result.movedTimerCount > 0,
    },
    undoToken,
    action: describeTaskMerge(result, into.name),
    objectId: task._id,
    objectTitle: taskTitle(project, task),
    undoSubject: "project",
  };
}

/**
 * The project's active tasks in a new order, as dragging them does, one
 * move at a time, with one Undo the drag doesn't have.
 */
function reorderTasks(
  state: LocalAppState,
  input: WriteToolInput<"reorder_tasks">,
): AgentWriteOutcome {
  const project = requireProject(state, input.projectId);
  const projectName = getLocalProjectDisplayName(project);
  // An archived project can't change, as its Edit says.
  assertAllowed(getProjectActions(project), "edit");
  const active = project.tasks.filter((task) => task.status === "active");
  const taskIds = [...new Set(input.taskIds)];
  for (const taskId of taskIds) {
    if (!active.some((task) => task._id === taskId)) {
      throw new AgentToolRefusal(
        `${projectName} has no active task with the id ${taskId}. Call list_projects.`,
      );
    }
  }
  if (taskIds.length !== active.length) {
    throw new AgentToolRefusal(
      `List every active task of ${projectName} once, in the new order: it has ${active.length}.`,
    );
  }
  const activeOrder = () =>
    requireProject(localStore.snapshot(), project._id)
      .tasks.filter((task) => task.status === "active")
      .map((task) => task._id);
  const { undoToken } = localStore.runWithUndo(() => {
    taskIds.forEach((taskId, index) => {
      if (activeOrder()[index] !== taskId) {
        localStore.reorderProjectTask(project._id, taskId, index);
      }
    });
  });
  return {
    output: { projectId: project._id, taskIds: activeOrder() },
    undoToken,
    action: "Reordered the tasks",
    objectId: project._id,
    objectTitle: projectName,
    undoSubject: "project",
  };
}
