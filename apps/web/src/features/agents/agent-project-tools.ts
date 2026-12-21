import {
  writeToolInputSchemas,
  type WriteToolInput,
} from "@ajour/shared/agent-tools";
import {
  formatEntryCount,
  getProjectActions,
} from "@/domain/actions/object-actions";
import {
  toAgentProject,
  type AgentProject,
} from "@/domain/agents/agent-read-model";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import { HEX_COLOR_ERROR, normalizeHexColor } from "@/domain/hex-color";
import {
  getLocalProjectDisplayName,
  type LocalAppState,
  type LocalProject,
  type LocalTimeSyncTarget,
} from "@/domain/local-state";
import {
  setPluginProperty,
  type PluginProperties,
  type PropertyPlugins,
} from "@/domain/projects/plugin-properties";
import {
  isProjectIconName,
  PROJECT_ICON_NAMES,
} from "@/domain/projects/project-icon";
import { normalizeProjectCode } from "@/domain/projects/project-names";
import {
  formatRestoreRefusal,
  isManagedProject,
  type TimeSyncTargetConnection,
} from "@/domain/projects/project-transitions";
import {
  getProjectSourceLabel,
  sourceNameOf,
} from "@/domain/projects/source-link";
import { listTimeSyncTargetChoices } from "@/domain/projects/time-sync";
import {
  assertAllowed,
  type AgentWriteOutcome,
} from "@/features/agents/agent-write-tools";
import {
  createProjectFormFields,
  getProjectFormValues,
  getProjectPatch,
  setProjectFormName,
  type ProjectFormFields,
} from "@/features/projects/project-form";
import { getPluginsOverview, isPluginApiMissing } from "@/lib/app-api";
import { localStore } from "@/lib/local-store";
import {
  activeTimeSyncConnections,
  type ActiveTimeSyncConnection,
} from "@/lib/time-sync";

/**
 * The project tools (#1164): the Projects page's New project, Archive,
 * Restore and drag, and the Properties card's in-place edits. Each runs the
 * store action the UI runs, inside `runWithUndo`, so every one returns an
 * Undo, also where the app has none, such as creating a project (ADR 0042).
 */
export const PROJECT_WRITE_TOOLS = [
  "create_project",
  "edit_project",
  "archive_project",
  "restore_project",
  "reorder_projects",
] as const;

export type ProjectWriteTool = (typeof PROJECT_WRITE_TOOLS)[number];

export function isProjectWriteTool(tool: string): tool is ProjectWriteTool {
  return (PROJECT_WRITE_TOOLS as readonly string[]).includes(tool);
}

/** What a project tool reads from the local API before it writes. */
export interface ProjectToolContext {
  /**
   * The plugins that add project and task properties, as list_projects
   * reads them, or undefined when Ajour couldn't read them in time.
   */
  propertyPlugins: PropertyPlugins | undefined;
  /** Read only for an edit that names a time sync target or connection. */
  timeSyncConnections?: readonly ActiveTimeSyncConnection[];
}

/**
 * Reads what the call needs from the local API, before the write: a write
 * after an `await` would lose the agent's attribution (see
 * `runAgentToolCall`). `loadPropertyPlugins` is the runner's own read, with
 * its deadline.
 */
export async function loadProjectToolContext(
  tool: ProjectWriteTool,
  rawInput: unknown,
  loadPropertyPlugins: () => Promise<PropertyPlugins | undefined>,
): Promise<ProjectToolContext> {
  // A new project has no task to name, and a reorder lists no project.
  if (tool === "create_project" || tool === "reorder_projects") {
    return { propertyPlugins: undefined };
  }
  const propertyPlugins = await loadPropertyPlugins();
  if (tool !== "edit_project") return { propertyPlugins };
  const input = writeToolInputSchemas.edit_project.parse(rawInput);
  if (!input.timeSyncTarget && input.stopTimeSyncTo === undefined) {
    return { propertyPlugins };
  }
  return {
    propertyPlugins,
    timeSyncConnections: await readTimeSyncConnections(),
  };
}

/** The active time sync connections, as the Properties card lists them. */
async function readTimeSyncConnections() {
  try {
    return activeTimeSyncConnections(await getPluginsOverview());
  } catch (error) {
    // The web build has no local API, so no time sync either.
    if (isPluginApiMissing(error)) return [];
    throw new AgentToolRefusal(
      "Ajour couldn't read the time sync connections. Try again.",
    );
  }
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

/** The project as list_projects lists it now, archived or not. */
function listedProject(projectId: string, context: ProjectToolContext) {
  const state = localStore.snapshot();
  return toAgentProject(
    state,
    requireProject(state, projectId),
    context.propertyPlugins,
    { includeArchived: true },
  );
}

type FormInput = Pick<
  WriteToolInput<"edit_project">,
  "name" | "fullName" | "code" | "color" | "icon"
>;

/**
 * Applies the agent's names, code, color and icon to the project form's
 * fields, as the form and the Properties card do. A code, color or icon the
 * form refuses throws its refusal, before anything is written.
 */
function applyFormInput(
  fields: ProjectFormFields,
  input: FormInput,
): ProjectFormFields {
  let next = fields;
  // The full name first: the display name follows it unless given too.
  if (input.fullName !== undefined) {
    next = setProjectFormName(next, input.fullName);
  }
  if (input.name !== undefined) next = { ...next, displayName: input.name };
  if (input.code !== undefined) {
    const code = normalizeProjectCode(input.code ?? "");
    if (!code.ok) throw new AgentToolRefusal(code.error);
    next = { ...next, code: input.code ?? "" };
  }
  if (input.color !== undefined) {
    const color = normalizeHexColor(input.color);
    if (!color) throw new AgentToolRefusal(HEX_COLOR_ERROR);
    next = { ...next, color };
  }
  if (input.icon !== undefined) {
    if (!isProjectIconName(input.icon)) {
      throw new AgentToolRefusal(
        `No project icon is named ${input.icon}. Use one of: ${PROJECT_ICON_NAMES.join(", ")}.`,
      );
    }
    next = { ...next, icon: { kind: "preset", name: input.icon } };
  }
  return next;
}

/**
 * The project's plugin properties with the agent's values, as the
 * Properties card sets them one at a time. Refuses a property no active
 * plugin adds, naming the ones Ajour has.
 */
function applyProperties(
  project: LocalProject,
  properties: NonNullable<WriteToolInput<"edit_project">["properties"]>,
  propertyPlugins: PropertyPlugins | undefined,
): PluginProperties | undefined {
  if (!propertyPlugins) {
    throw new AgentToolRefusal(
      "Ajour couldn't read the plugins' project properties. Try again.",
    );
  }
  let pluginProperties = project.pluginProperties;
  for (const { pluginId, fieldId, value } of properties) {
    const plugin = propertyPlugins.projects.find(
      (candidate) => candidate.pluginId === pluginId,
    );
    if (!plugin?.capability.fields.some((field) => field.id === fieldId)) {
      const known = propertyPlugins.projects.flatMap((candidate) =>
        candidate.capability.fields.map(
          (field) =>
            `${candidate.pluginId}'s ${field.id} (${candidate.capability.section} › ${field.label})`,
        ),
      );
      throw new AgentToolRefusal(
        `No plugin project property is ${pluginId}'s ${fieldId}. ${
          known.length > 0
            ? `Ajour has: ${known.join(", ")}.`
            : "No active plugin adds project properties."
        }`,
      );
    }
    pluginProperties = setPluginProperty(
      { pluginProperties },
      pluginId,
      fieldId,
      value,
    );
  }
  return pluginProperties;
}

function describeConnections(connections: readonly ActiveTimeSyncConnection[]) {
  const listed = connections.map(
    (connection) =>
      `${connection.label} (${connection.pluginName}, ${connection.connectionId})`,
  );
  return `Time sync connections: ${listed.length > 0 ? listed.join(", ") : "none"}.`;
}

/** Whether the connection's project source manages the project. */
function manages(
  connection: TimeSyncTargetConnection,
  project: Pick<LocalProject, "source">,
) {
  return (
    project.source?.pluginId === connection.pluginId &&
    project.source.connectionId === connection.connectionId
  );
}

interface TimeSyncChange {
  connection: TimeSyncTargetConnection;
  /** Undefined is Don't send. */
  target: LocalTimeSyncTarget | undefined;
}

/**
 * The time sync target the agent named, as the Properties card's picker
 * offers it: an active task its source knows, on an active project an
 * active time sync connection manages, other than this project's own.
 */
function resolveTimeSyncTarget(
  state: LocalAppState,
  project: LocalProject,
  { projectId, taskId }: { projectId: string; taskId: string },
  connections: readonly ActiveTimeSyncConnection[],
): TimeSyncChange {
  const targetProject = state.projects.find(
    (candidate) => candidate._id === projectId,
  );
  const connection = connections.find(
    (candidate) =>
      targetProject !== undefined &&
      manages(candidate, targetProject) &&
      !manages(candidate, project),
  );
  const choice = connection
    ? listTimeSyncTargetChoices(state.projects, connection).find(
        (candidate) =>
          candidate.project._id === projectId && candidate.task._id === taskId,
      )
    : undefined;
  if (!connection || !choice) {
    throw new AgentToolRefusal(
      `${getLocalProjectDisplayName(project)}'s time can't go to that task: pick an active task of a project a time sync connection manages. ${describeConnections(connections)}`,
    );
  }
  return { connection, target: choice.target };
}

/**
 * The connection `stopTimeSyncTo` names: its id, its name, or its plugin's
 * name when the plugin has that one connection. Case is ignored.
 */
function resolveStoppedConnection(
  name: string,
  connections: readonly ActiveTimeSyncConnection[],
): TimeSyncChange {
  const key = name.toLocaleLowerCase();
  const byPlugin = connections.filter(
    (connection) => connection.pluginName.toLocaleLowerCase() === key,
  );
  const connection =
    connections.find(
      (candidate) =>
        candidate.connectionId === name ||
        candidate.label.toLocaleLowerCase() === key,
    ) ?? (byPlugin.length === 1 ? byPlugin[0] : undefined);
  if (!connection) {
    throw new AgentToolRefusal(
      `No time sync connection is named ${name}. ${describeConnections(connections)}`,
    );
  }
  return { connection, target: undefined };
}

function createProject(
  rawInput: unknown,
  context: ProjectToolContext,
): AgentWriteOutcome {
  const input = writeToolInputSchemas.create_project.parse(rawInput);
  const values = getProjectFormValues(
    applyFormInput(createProjectFormFields(), {
      ...input,
      fullName: input.fullName ?? input.name,
    }),
  );
  // Unreachable: the schema requires a name and applyFormInput checked the rest.
  if (!values) throw new AgentToolRefusal("Ajour couldn't read the project.");
  const { result: projectId, undoToken } = localStore.runWithUndo(() => {
    const created = localStore.addProject(values);
    // The Properties card's Local only, which the New project form lacks.
    if (input.localOnly) {
      localStore.updateProjectWithUndo(created, { localOnly: true });
    }
    return created;
  });
  const project = listedProject(projectId, context);
  return {
    output: project,
    undoToken,
    action: "Created a project",
    objectId: projectId,
    objectTitle: project.name,
    undoSubject: "project",
  };
}

function editProject(
  rawInput: unknown,
  context: ProjectToolContext,
): AgentWriteOutcome {
  const input = writeToolInputSchemas.edit_project.parse(rawInput);
  const { projectId, ...changes } = input;
  const state = localStore.snapshot();
  const project = requireProject(state, projectId);
  if (Object.values(changes).every((value) => value === undefined)) {
    throw new AgentToolRefusal(
      "Name at least one field of the project to change.",
    );
  }
  // An archived project is read-only until Restore, as on its page.
  assertAllowed(getProjectActions(project), "edit");
  const name = getLocalProjectDisplayName(project);
  if (
    isManagedProject(project) &&
    (input.fullName !== undefined || input.code !== undefined)
  ) {
    const source = sourceNameOf(
      getProjectSourceLabel(project, state.projectSources),
      true,
    );
    throw new AgentToolRefusal(
      `${source} manages ${name}'s full name and code, so Ajour can't change them.`,
    );
  }

  // Every input is checked before any write, so a refusal writes nothing.
  const formValues = getProjectPatch(project, (fields) =>
    applyFormInput(fields, input),
  );
  const pluginProperties = input.properties
    ? applyProperties(project, input.properties, context.propertyPlugins)
    : project.pluginProperties;
  const connections = context.timeSyncConnections ?? [];
  const timeSyncChanges = [
    ...(input.timeSyncTarget
      ? [
          resolveTimeSyncTarget(
            state,
            project,
            input.timeSyncTarget,
            connections,
          ),
        ]
      : []),
    ...(input.stopTimeSyncTo !== undefined
      ? [resolveStoppedConnection(input.stopTimeSyncTo, connections)]
      : []),
  ];
  const patch = {
    ...formValues,
    ...(input.localOnly !== undefined &&
    input.localOnly !== Boolean(project.localOnly)
      ? { localOnly: input.localOnly || undefined }
      : {}),
    ...(pluginProperties !== project.pluginProperties
      ? { pluginProperties }
      : {}),
  };

  let reroundedEntries = 0;
  const { undoToken } = localStore.runWithUndo(() => {
    if (Object.keys(patch).length > 0) {
      localStore.updateProjectWithUndo(projectId, patch);
    }
    if (input.rounding !== undefined) {
      const before = new Map(
        localStore
          .snapshot()
          .timesheetEntries.map((entry) => [entry._id, entry.durationMs]),
      );
      localStore.setProjectTimeRounding(projectId, input.rounding ?? undefined);
      // The entries whose shown time changed.
      reroundedEntries = localStore
        .snapshot()
        .timesheetEntries.filter(
          (entry) => before.get(entry._id) !== entry.durationMs,
        ).length;
    }
    if (
      input.favorite !== undefined &&
      input.favorite !== (project.favoritedAt !== undefined)
    ) {
      localStore.setProjectFavorite(projectId, input.favorite);
    }
    for (const { connection, target } of timeSyncChanges) {
      localStore.setProjectTimeSyncTarget(projectId, connection, target);
    }
  });

  const edited: AgentProject = listedProject(projectId, context);
  return {
    output: {
      ...edited,
      ...(input.rounding !== undefined ? { reroundedEntries } : {}),
    },
    undoToken,
    action:
      reroundedEntries > 0
        ? `Edited the project. Re-rounded ${formatEntryCount(reroundedEntries)}`
        : "Edited the project",
    objectId: projectId,
    objectTitle: edited.name,
    undoSubject: "project",
  };
}

function archiveProject(
  rawInput: unknown,
  context: ProjectToolContext,
): AgentWriteOutcome {
  const { projectId } = writeToolInputSchemas.archive_project.parse(rawInput);
  const project = requireProject(localStore.snapshot(), projectId);
  const name = getLocalProjectDisplayName(project);
  if (project.status === "archived") {
    throw new AgentToolRefusal(`${name} is already archived.`);
  }
  assertAllowed(getProjectActions(project), "archive");
  // It stops and saves a running entry on the project, as Archive does.
  const archived = localStore.archiveProject(projectId);
  const { savedRunningEntry } = archived.result;
  return {
    output: { ...listedProject(projectId, context), savedRunningEntry },
    undoToken: archived.undoToken,
    action: savedRunningEntry
      ? "Archived the project and saved its running entry"
      : "Archived the project",
    objectId: projectId,
    objectTitle: name,
    undoSubject: "project",
  };
}

function restoreProject(
  rawInput: unknown,
  context: ProjectToolContext,
): AgentWriteOutcome {
  const { projectId } = writeToolInputSchemas.restore_project.parse(rawInput);
  const project = requireProject(localStore.snapshot(), projectId);
  const name = getLocalProjectDisplayName(project);
  if (project.status !== "archived") {
    throw new AgentToolRefusal(`${name} isn't archived.`);
  }
  assertAllowed(getProjectActions(project), "restore");
  const { result: refusal, undoToken } = localStore.runWithUndo(() =>
    localStore.unarchiveProject(projectId),
  );
  // A project its source archived stays archived, with Restore's toast.
  if (refusal) throw new AgentToolRefusal(formatRestoreRefusal(refusal));
  return {
    output: listedProject(projectId, context),
    undoToken,
    action: "Restored the project",
    objectId: projectId,
    objectTitle: name,
    undoSubject: "project",
  };
}

/**
 * The Projects page's drag: the agent names every active project once, so
 * no project's place is a guess. Archived projects have no order to change.
 */
function reorderProjects(rawInput: unknown): AgentWriteOutcome {
  const { projectIds } = writeToolInputSchemas.reorder_projects.parse(rawInput);
  const state = localStore.snapshot();
  const seen = new Set<string>();
  for (const projectId of projectIds) {
    const project = requireProject(state, projectId);
    if (project.status === "archived") {
      throw new AgentToolRefusal(
        `${getLocalProjectDisplayName(project)} is archived, so it has no place in the order. Leave it out.`,
      );
    }
    if (seen.has(projectId)) {
      throw new AgentToolRefusal(
        `Name every active project once, in the new order. Named twice: ${projectId}.`,
      );
    }
    seen.add(projectId);
  }
  const activeIds = () =>
    localStore
      .snapshot()
      .projects.filter((project) => project.status === "active")
      .map((project) => project._id);
  const leftOut = activeIds().filter((projectId) => !seen.has(projectId));
  if (leftOut.length > 0) {
    throw new AgentToolRefusal(
      `Name every active project once, in the new order. Left out: ${leftOut.join(", ")}.`,
    );
  }
  const { undoToken } = localStore.runWithUndo(() =>
    localStore.reorderProjects(projectIds),
  );
  return {
    output: { projectIds: activeIds() },
    undoToken,
    action: "Reordered the projects",
    objectId: projectIds[0]!,
    objectTitle: `${projectIds.length} projects`,
    undoSubject: "project",
  };
}

/** Runs a project tool. Synchronous, so its writes keep the agent's attribution. */
export function runProjectWriteTool(
  tool: ProjectWriteTool,
  rawInput: unknown,
  context: ProjectToolContext,
): AgentWriteOutcome {
  switch (tool) {
    case "create_project":
      return createProject(rawInput, context);
    case "edit_project":
      return editProject(rawInput, context);
    case "archive_project":
      return archiveProject(rawInput, context);
    case "restore_project":
      return restoreProject(rawInput, context);
    case "reorder_projects":
      return reorderProjects(rawInput);
  }
}
