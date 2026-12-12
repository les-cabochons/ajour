import { PropertyRow } from "@/components/property-list";
import { FieldWarning } from "@/components/ui/field";
import {
  SearchableSelect,
  type SearchableSelectOption,
} from "@/components/ui/searchable-select";
import {
  getLocalProjectDisplayName,
  type LocalProject,
  type LocalProjectTask,
  type LocalTimeSyncTarget,
} from "@/domain/local-state";
import { getTimeSyncTarget } from "@/domain/projects/project-transitions";
import {
  listTimeSyncTargetChoices,
  resolveTimeSyncTarget,
  type ResolvedTimeSyncTarget,
} from "@/domain/projects/time-sync";
import { offerUndo } from "@/features/feedback/undo-toast";
import { localStore } from "@/lib/local-store";
import type { ActiveTimeSyncConnection } from "@/lib/time-sync";

/*
 * Time sync targets on the project page's Properties card (#1099): where a
 * project's time goes for each active time sync connection that doesn't
 * manage it. Don't send by default; a pick saves at once, with Undo.
 */

/** The list is wider than the value column, for long project and task names. */
const TARGET_LIST_WIDTH = 320;

const DONT_SEND = "Don't send";

/** The picker's value for a target. "" is Don't send. */
function encodeTarget(target: LocalTimeSyncTarget) {
  return JSON.stringify([target.projectRemoteId, target.taskRemoteId]);
}

function decodeTarget(value: string): LocalTimeSyncTarget | undefined {
  if (!value) return undefined;
  const [projectRemoteId, taskRemoteId] = JSON.parse(value) as string[];
  return projectRemoteId && taskRemoteId
    ? { projectRemoteId, taskRemoteId }
    : undefined;
}

/** "ACME · Development": the project's display name, then the task's. */
function describeChoice(project: LocalProject, task: LocalProjectTask) {
  return `${getLocalProjectDisplayName(project)} · ${task.name}`;
}

/** Why a target sends nothing, under its value. */
function describeUnavailable(
  resolved: ResolvedTimeSyncTarget,
  pluginName: string,
) {
  if (resolved.kind === "sent") return null;
  switch (resolved.reason) {
    case "gone":
      return `This task is no longer in ${pluginName}, so nothing is sent. Pick another.`;
    case "localOnly":
      return "This task is Local only, so nothing is sent. Pick another.";
    case "notKnownYet":
      return "This task is Not known yet, so nothing is sent. Pick another.";
  }
}

/**
 * The row's label: "Time entries to Example planner", with the connection's
 * label when the plugin has more than one, so two rows never read the same.
 */
function rowLabel(
  connection: ActiveTimeSyncConnection,
  connections: readonly ActiveTimeSyncConnection[],
) {
  const shared = connections.some(
    (other) =>
      other.pluginId === connection.pluginId &&
      other.connectionId !== connection.connectionId,
  );
  return shared
    ? `Time entries to ${connection.pluginName} · ${connection.label}`
    : `Time entries to ${connection.pluginName}`;
}

/**
 * One row per active time sync connection that doesn't manage the project:
 * Don't send, then the connection's managed projects and the tasks it can
 * send, grouped by project. A target that sends nothing says why under it.
 */
export function TimeSyncTargetRows({
  project,
  projects,
  connections,
  readOnly,
}: {
  project: LocalProject;
  projects: readonly LocalProject[];
  connections: readonly ActiveTimeSyncConnection[];
  readOnly: boolean;
}) {
  return connections
    .filter(
      (connection) =>
        project.source?.pluginId !== connection.pluginId ||
        project.source.connectionId !== connection.connectionId,
    )
    .map((connection) => (
      <TimeSyncTargetRow
        key={`${connection.pluginId}\u0000${connection.connectionId}`}
        label={rowLabel(connection, connections)}
        project={project}
        projects={projects}
        connection={connection}
        readOnly={readOnly}
      />
    ));
}

function TimeSyncTargetRow({
  label,
  project,
  projects,
  connection,
  readOnly,
}: {
  label: string;
  project: LocalProject;
  projects: readonly LocalProject[];
  connection: ActiveTimeSyncConnection;
  readOnly: boolean;
}) {
  const target = getTimeSyncTarget(project, connection);
  const resolved = target
    ? resolveTimeSyncTarget(projects, target, connection)
    : undefined;
  const choices = listTimeSyncTargetChoices(projects, connection);
  const options: SearchableSelectOption[] = choices.map((choice) => {
    const projectName = getLocalProjectDisplayName(choice.project);
    return {
      value: encodeTarget(choice.target),
      label: describeChoice(choice.project, choice.task),
      group: projectName,
      keywords: [
        projectName,
        choice.project.name,
        choice.project.code ?? "",
        choice.task.name,
      ],
    };
  });
  // A target that sends nothing stays the value, so the row shows it.
  const currentLabel =
    resolved?.kind === "sent" ||
    (resolved?.kind === "unavailable" && resolved.reason !== "gone")
      ? describeChoice(resolved.project, resolved.task)
      : target
        ? "Task no longer there"
        : DONT_SEND;
  if (target && resolved?.kind === "unavailable") {
    options.unshift({ value: encodeTarget(target), label: currentLabel });
  }
  const warning = resolved
    ? describeUnavailable(resolved, connection.pluginName)
    : null;

  const save = (value: string) => {
    const next = decodeTarget(value);
    const picked = next
      ? choices.find(
          (choice) => encodeTarget(choice.target) === encodeTarget(next),
        )
      : undefined;
    offerUndo(
      localStore.setProjectTimeSyncTarget(project._id, connection, next),
      {
        title: picked
          ? `Time entries go to ${describeChoice(picked.project, picked.task)}`
          : `Time entries not sent to ${connection.pluginName}`,
        subject: "project",
      },
    );
  };

  return (
    // The label wraps, so the card's other values keep their width.
    <PropertyRow label={label} className="max-w-28 py-1 leading-tight">
      <div className="flex w-full min-w-0 flex-col items-start gap-1">
        {readOnly ? (
          <span>{currentLabel}</span>
        ) : (
          <SearchableSelect
            value={target ? encodeTarget(target) : ""}
            options={options}
            placeholder={DONT_SEND}
            emptyMessage="No tasks to send to"
            ariaLabel={label}
            className="w-full min-w-0"
            clearLabel={DONT_SEND}
            popoverMinWidth={TARGET_LIST_WIDTH}
            onChange={(value) => {
              if (value === (target ? encodeTarget(target) : "")) return;
              save(value);
            }}
          />
        )}
        <FieldWarning>{warning}</FieldWarning>
      </div>
    </PropertyRow>
  );
}
