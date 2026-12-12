import { useEffect, useState } from "react";
import type { PluginsOverview } from "@ajour/shared";
import { PropertyRow } from "@/components/property-list";
import { FieldLegend, FieldSet, FieldWarning } from "@/components/ui/field";
import {
  SearchableSelect,
  type SearchableSelectOption,
} from "@/components/ui/searchable-select";
import {
  getLocalProjectDisplayName,
  type LocalProject,
  type LocalProjectTask,
  type LocalTaskTimeSyncOverrides,
  type LocalTimeSyncTarget,
} from "@/domain/local-state";
import {
  getTaskTimeSyncOverride,
  getTimeSyncTarget,
  withTaskTimeSyncOverride,
} from "@/domain/projects/project-transitions";
import {
  listTimeSyncTargetChoices,
  resolveTimeSyncTarget,
  type ResolvedTimeSyncTarget,
} from "@/domain/projects/time-sync";
import { offerUndo } from "@/features/feedback/undo-toast";
import { getPluginsOverview, subscribePluginsOverview } from "@/lib/app-api";
import { localStore } from "@/lib/local-store";
import {
  activeTimeSyncConnections,
  type ActiveTimeSyncConnection,
} from "@/lib/time-sync";

/*
 * Time sync targets on the project page's Properties card (#1099): where a
 * project's time goes for each active time sync connection that doesn't
 * manage it. Don't send by default; a pick saves at once, with Undo. The
 * task editor's field sets override it per task (#1100), with the same
 * choices, and save with the task.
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

/** The connections whose project source doesn't manage the project. */
function connectionsNotManaging(
  project: Pick<LocalProject, "source">,
  connections: readonly ActiveTimeSyncConnection[],
) {
  return connections.filter(
    (connection) =>
      project.source?.pluginId !== connection.pluginId ||
      project.source.connectionId !== connection.connectionId,
  );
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
  return connectionsNotManaging(project, connections).map((connection) => (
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

/**
 * What a target picker shows for the connection: its choices as options,
 * the target's label, or undefined without one, and why it sends nothing.
 * A target that sends nothing stays an option, so the picker shows it.
 */
function readTargetPicker(
  projects: readonly LocalProject[],
  connection: ActiveTimeSyncConnection,
  target: LocalTimeSyncTarget | undefined,
) {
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
  const targetLabel =
    resolved?.kind === "sent" ||
    (resolved?.kind === "unavailable" && resolved.reason !== "gone")
      ? describeChoice(resolved.project, resolved.task)
      : target
        ? "Task no longer there"
        : undefined;
  if (target && targetLabel && resolved?.kind === "unavailable") {
    options.unshift({ value: encodeTarget(target), label: targetLabel });
  }
  const warning = resolved
    ? describeUnavailable(resolved, connection.pluginName)
    : null;
  return { choices, options, targetLabel, warning };
}

/** The label of the choice the target names, for a toast. */
function describePicked(
  choices: ReturnType<typeof readTargetPicker>["choices"],
  target: LocalTimeSyncTarget,
) {
  const picked = choices.find(
    (choice) => encodeTarget(choice.target) === encodeTarget(target),
  );
  return picked ? describeChoice(picked.project, picked.task) : undefined;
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
  const { choices, options, targetLabel, warning } = readTargetPicker(
    projects,
    connection,
    target,
  );
  const currentLabel = targetLabel ?? DONT_SEND;

  const save = (value: string) => {
    const next = decodeTarget(value);
    const picked = next ? describePicked(choices, next) : undefined;
    offerUndo(
      localStore.setProjectTimeSyncTarget(project._id, connection, next),
      {
        title: picked
          ? `Time entries go to ${picked}`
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

/**
 * The active time sync connections, following the plugins overview, so a
 * connection turned on, off or removed elsewhere shows at once.
 */
export function useActiveTimeSyncConnections() {
  const [connections, setConnections] = useState<ActiveTimeSyncConnection[]>(
    [],
  );
  useEffect(() => {
    let active = true;
    const follow = (overview: PluginsOverview) => {
      if (active) setConnections(activeTimeSyncConnections(overview));
    };
    void getPluginsOverview()
      .then(follow)
      // The overview call's own event records the failure.
      .catch(() => undefined);
    const unsubscribe = subscribePluginsOverview(follow);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  return connections;
}

/** The task picker's value for Don't send. Encoded targets start with "[". */
const DONT_SEND_VALUE = "dontSend";

/** "Same as project (ACME · Development)", naming where the project's time goes. */
function sameAsProjectLabel(
  project: LocalProject,
  projects: readonly LocalProject[],
  connection: ActiveTimeSyncConnection,
) {
  const { targetLabel } = readTargetPicker(
    projects,
    connection,
    getTimeSyncTarget(project, connection),
  );
  return `Same as project (${targetLabel ?? DONT_SEND})`;
}

/**
 * The task editor's field set per active time sync connection that doesn't
 * manage the project (#1100): Same as project, naming the project's target,
 * Don't send, then the connection's projects and the tasks it can send. The
 * pick is part of the draft and saves with the task.
 */
export function TaskTimeSyncTargetFields({
  project,
  projects,
  connections,
  overrides,
  onChange,
}: {
  project: LocalProject;
  projects: readonly LocalProject[];
  connections: readonly ActiveTimeSyncConnection[];
  overrides: LocalTaskTimeSyncOverrides | undefined;
  onChange: (overrides: LocalTaskTimeSyncOverrides | undefined) => void;
}) {
  return connectionsNotManaging(project, connections).map((connection) => {
    const label = rowLabel(connection, connections);
    const override = getTaskTimeSyncOverride(
      { timeSyncTargets: overrides },
      connection,
    );
    const target = override === "dontSend" ? undefined : override;
    const { options, warning } = readTargetPicker(projects, connection, target);
    const sameAsProject = sameAsProjectLabel(project, projects, connection);
    const value =
      override === "dontSend"
        ? DONT_SEND_VALUE
        : override
          ? encodeTarget(override)
          : "";
    return (
      // A plain border on the fieldset would draw through its legend, as
      // the plugin sections' above.
      <div
        key={`${connection.pluginId}\u0000${connection.connectionId}`}
        className="border-t border-border pt-4"
      >
        <FieldSet className="gap-2">
          <FieldLegend
            variant="label"
            className="mb-0 text-xs text-muted-foreground"
          >
            {label}
          </FieldLegend>
          <SearchableSelect
            value={value}
            options={[{ value: DONT_SEND_VALUE, label: DONT_SEND }, ...options]}
            placeholder={sameAsProject}
            clearLabel={sameAsProject}
            emptyMessage="No tasks to send to"
            ariaLabel={label}
            popoverMinWidth={TARGET_LIST_WIDTH}
            onChange={(next) => {
              if (next === value) return;
              onChange(
                withTaskTimeSyncOverride(
                  overrides,
                  connection,
                  next === DONT_SEND_VALUE ? "dontSend" : decodeTarget(next),
                ),
              );
            }}
          />
          <FieldWarning>{warning}</FieldWarning>
        </FieldSet>
      </div>
    );
  });
}

/**
 * A task's overrides as a kept draft's conflict notice names them: each
 * active connection's pick, by its projects' names (#1100).
 */
export function describeTaskTimeSyncOverrides(
  overrides: LocalTaskTimeSyncOverrides | undefined,
  projects: readonly LocalProject[],
  connections: readonly ActiveTimeSyncConnection[],
) {
  return connections
    .map((connection) => {
      const override = getTaskTimeSyncOverride(
        { timeSyncTargets: overrides },
        connection,
      );
      const pick =
        override === "dontSend"
          ? DONT_SEND
          : override
            ? (readTargetPicker(projects, connection, override).targetLabel ??
              DONT_SEND)
            : "Same as project";
      return connections.length > 1
        ? `${connection.pluginName}: ${pick}`
        : pick;
    })
    .join(", ");
}
