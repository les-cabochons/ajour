import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { ProjectPropertyField } from "@ajour/shared";
import {
  RiArchiveLine as ArchiveIcon,
  RiDownloadLine as Download,
  RiInboxUnarchiveLine as RestoreIcon,
} from "@remixicon/react";
import {
  PropertyAction,
  PropertyActions,
  PropertyList,
  PropertyRow,
  PropertySection,
} from "@/components/property-list";
import { Button } from "@/components/ui/button";
import { ColorField } from "@/components/ui/color-field";
import { FieldWarning } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { OptionSelect, type SelectOption } from "@/components/ui/option-select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  getLocalProjectDisplayName,
  type LocalProject,
  type TimeRoundingRule,
} from "@/domain/local-state";
import {
  formatProjectDates,
  getProjectEndedOn,
} from "@/domain/projects/project-dates";
import { isManagedProject } from "@/domain/projects/project-transitions";
import type { ProjectBudgetFormat } from "@ajour/shared";
import {
  isMonthlyFormat,
  PROJECT_BUDGET_AMOUNT_LABELS,
  PROJECT_BUDGET_FORMAT_LABELS,
  projectBudgetFigures,
  projectBudgetFormat,
  projectBudgetPatch,
  type ProjectBudgetChange,
} from "@/domain/projects/project-budget";
import {
  formatCompactDuration,
  PLANNED_HOURS_LIMIT,
  readDurationInput,
} from "@/domain/time/duration";
import {
  getDuplicateProjectNameWarning,
  normalizeProjectCode,
  PROJECT_NAME_ERROR,
} from "@/domain/projects/project-names";
import {
  getTaskNameField,
  PLUGIN_PROPERTY_MAX_LENGTH,
  resolvePluginProperties,
  setPluginProperty,
  type ProjectPropertyPlugin,
} from "@/domain/projects/plugin-properties";
import { offerUndo } from "@/features/feedback/undo-toast";
import {
  getProjectPatch,
  setProjectFormName,
  type ProjectFormFields,
} from "@/features/projects/project-form";
import { ProjectIconField } from "@/features/projects/project-icon-field";
import {
  LockedValue,
  OpenInSourceAction,
  SourceValueControl,
} from "@/features/projects/project-source-ui";
import { useTaskPropertyPlugins } from "@/features/projects/commits-as";
import {
  TimeRoundingMinimumSelect,
  TimeRoundingSelect,
} from "@/features/time/time-rounding-fields";
import {
  describeTimeRoundingStep,
  formatTimeRoundingMinimum,
  getTimeRounding,
} from "@/domain/time/time-rounding";
import {
  ProjectTeamAction,
  ProjectTeamRow,
} from "@/features/projects/project-team-ui";
import { localStore } from "@/lib/local-store";
import { useLocalState, useUserPreferences } from "@/lib/local-hooks";
import { useTodayIsoDate } from "@/lib/use-now";
import { listProjectPropertyPlugins } from "@/lib/plugin-project-properties";
import { subscribePluginsOverview } from "@/lib/app-api";
import {
  listTeamConnections,
  teamConnectionsOf,
  type TeamConnectionChoice,
} from "@/lib/team-sync";
import { PROJECT_ICON_PRESETS, ProjectIcon } from "@/lib/project-icons";
import { cn } from "@/lib/utils";
import { PickerChevron } from "@/components/picker-chevron";
import { RiPencilLine, RiRefreshLine } from "@remixicon/react";

/*
 * The project page edits in place, like the backlog item page: each field
 * saves on Enter, when focus leaves it, or when a picker changes, with the
 * Undo toast. Escape puts the saved value back. An archived project is
 * read-only until Restore.
 */

/** The color and icon pickers read as values until hovered, aligned with the text rows. */
const PICKER_CLASS_NAME =
  "-ml-[calc(0.625rem+1px)] h-(--control-height) w-[calc(100%+0.625rem+1px)] justify-start border-transparent bg-transparent shadow-none hover:border-(--field-border) hover:bg-(--field-bg)";

/** Saves one in-place edit with Undo. Invalid or unchanged edits save nothing. */
function patchProject(
  project: LocalProject,
  change: (fields: ProjectFormFields) => ProjectFormFields,
  title: string,
) {
  const values = getProjectPatch(project, change);
  if (!values) return;
  offerUndo(localStore.updateProjectWithUndo(project._id, values), {
    title,
    subject: "project",
  });
}

/**
 * A line of text that turns into a field on click. Enter or blur saves,
 * Escape cancels. `renderValue` draws the resting text, such as the title.
 * While `value` is empty, the field and its resting text show `placeholder`,
 * which says what to type or where an empty value comes from, never a value
 * (styles/projects.css). A non-empty `defaultValue`, the value the field
 * falls back to, is named in the accessible label only. `validate` refuses a value
 * with a sentence: the field stays open with the typed text and says why
 * under it. `warn` says something about the typed text that doesn't block
 * saving, such as a name another project has.
 */
function InlineText({
  value,
  defaultValue,
  label,
  placeholder,
  readOnly,
  className,
  inputClassName,
  maxLength,
  validate,
  warn,
  onSave,
  renderValue,
}: {
  value: string;
  /** The value an empty field falls back to, such as a plugin property's default. */
  defaultValue?: string;
  /** The field's accessible name, such as "Code". */
  label: string;
  /** Shown while the value is empty: what to type, such as "Add", or where an empty value comes from, such as "Same as full name". */
  placeholder: string;
  readOnly: boolean;
  className?: string;
  inputClassName?: string;
  /** Longest text the field accepts while editing. */
  maxLength?: number;
  validate?: (value: string) => string | null;
  warn?: (value: string) => string | null;
  onSave: (value: string) => void;
  renderValue?: (props: {
    className: string;
    onClick?: () => void;
  }) => ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  // Enter saves and unmounts the input, whose blur then must not save twice.
  const closedRef = useRef(false);

  function close(save: boolean, next: string) {
    if (closedRef.current) return;
    if (save) {
      const refusal = validate?.(next) ?? null;
      if (refusal) {
        setError(refusal);
        return;
      }
    }
    closedRef.current = true;
    setError(null);
    if (save) onSave(next);
    setEditing(false);
  }

  if (!editing || readOnly) {
    const targetClassName = cn(!readOnly && "project-inline-target", className);
    const open = readOnly
      ? undefined
      : () => {
          closedRef.current = false;
          setDraft(value);
          setError(null);
          setEditing(true);
        };
    if (renderValue) {
      return renderValue({ className: targetClassName, onClick: open });
    }
    const showsDefault = !value && Boolean(defaultValue);
    return (
      <button
        type="button"
        aria-label={
          showsDefault
            ? `Edit ${label.toLowerCase()}, default ${defaultValue}`
            : `Edit ${label.toLowerCase()}, ${value || "empty"}`
        }
        disabled={readOnly}
        className={cn(
          "-mx-1 flex w-full min-w-0 items-center gap-1 px-1 text-left disabled:cursor-default",
          !value && "text-muted-foreground",
          targetClassName,
        )}
        onClick={open}
      >
        <span
          className="min-w-0 truncate"
          data-placeholder={value ? undefined : ""}
        >
          {value || placeholder}
        </span>
        {/* A pencil says the value edits in place (council round 10). */}
        {readOnly ? null : (
          <RiPencilLine
            aria-hidden
            className="ml-auto size-3 shrink-0 text-muted-foreground"
          />
        )}
      </button>
    );
  }

  const warning = error ? null : (warn?.(draft) ?? null);
  return (
    <span className="flex w-full min-w-0 flex-col gap-1">
      <Input
        autoFocus
        aria-label={label}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        value={draft}
        maxLength={maxLength}
        placeholder={placeholder}
        className={cn("-mx-1 h-7 px-1", inputClassName)}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => {
          setDraft(event.currentTarget.value);
          if (error) setError(null);
        }}
        onBlur={(event) => close(true, event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") {
            event.preventDefault();
            close(true, event.currentTarget.value);
          } else if (event.key === "Escape") {
            event.preventDefault();
            close(false, value);
          }
        }}
      />
      {error ? (
        <span id={errorId} role="alert" className="field-error">
          {error}
        </span>
      ) : null}
      <FieldWarning>{warning}</FieldWarning>
    </span>
  );
}

/** The project's display name. Click it to rename; empty falls back to the full name. */
export function ProjectTitle({
  project,
  readOnly,
}: {
  project: LocalProject;
  readOnly: boolean;
}) {
  const displayName = getLocalProjectDisplayName(project);
  return (
    <InlineText
      value={displayName}
      label="Display name"
      placeholder="Same as full name"
      readOnly={readOnly}
      inputClassName="project-detail-title h-auto py-0.5"
      onSave={(value) =>
        patchProject(
          project,
          (fields) => ({ ...fields, displayName: value }),
          "Project renamed",
        )
      }
      // The heading holds a button so Tab and Enter reach the rename too.
      renderValue={({ className, onClick }) => (
        <h1 className="project-detail-title">
          {onClick ? (
            <button
              type="button"
              className={cn("max-w-full text-left", className)}
              onClick={onClick}
            >
              {displayName}
            </button>
          ) : (
            displayName
          )}
        </h1>
      )}
    />
  );
}

/** Saves one plugin property with Undo. Unchanged values save nothing. */
function patchPluginProperty(
  project: LocalProject,
  plugin: ProjectPropertyPlugin,
  field: ProjectPropertyField,
  value: string,
) {
  const current = resolvePluginProperties(project, plugin).find(
    (property) => property.field.id === field.id,
  );
  if (value.trim() === (current && !current.isDefault ? current.value : ""))
    return;
  const pluginProperties = setPluginProperty(
    project,
    plugin.pluginId,
    field.id,
    value,
  );
  offerUndo(
    localStore.updateProjectWithUndo(project._id, { pluginProperties }),
    { title: `${field.label} changed`, subject: "project" },
  );
}

/**
 * What an empty plugin property says: the Ajour field it falls back to, as
 * the task editor's "Same name", or "Add" when it has none. Never the
 * fallback's value, which would read as a saved one.
 */
function getPluginPropertyPlaceholder(field: ProjectPropertyField) {
  if (field.defaultFrom === "fullName") return "Same as full name";
  if (field.defaultFrom === "code") return "Same as code";
  return "Add";
}

const LOCAL_ONLY_OPTIONS: SelectOption<"commits" | "local">[] = [
  { value: "commits", label: "Commits" },
  { value: "local", label: "Local only" },
];

/** Gives the project its own rounding, or the user's again, with Undo. */
function setProjectRounding(
  project: LocalProject,
  rule: TimeRoundingRule | undefined,
) {
  offerUndo(localStore.setProjectTimeRounding(project._id, rule), {
    title: rule ? "Project rounding changed" : "Project rounds as in Settings",
    subject: "project",
  });
}

/**
 * Rounding and Minimum (#977): the project's own rule, or "Same as
 * Settings" while it follows the user's. A minimum picked while it follows
 * gives it its own rule, with the user's step.
 */
function ProjectRoundingRows({
  project,
  readOnly,
}: {
  project: LocalProject;
  readOnly: boolean;
}) {
  const preferences = useUserPreferences();
  const userRule = getTimeRounding(preferences);
  const own = project.timeRounding;
  const rule = own ?? userRule;
  return (
    <>
      <PropertyRow label="Rounding">
        {readOnly ? (
          own ? (
            describeTimeRoundingStep(own)
          ) : (
            `Same as Settings · ${describeTimeRoundingStep(userRule)}`
          )
        ) : (
          <TimeRoundingSelect
            label="Rounding"
            inline
            className={PICKER_CLASS_NAME}
            rule={own}
            inheritLabel={`Same as Settings · ${describeTimeRoundingStep(userRule)}`}
            onChange={(next) =>
              setProjectRounding(
                project,
                next && {
                  ...next,
                  minimumMinutes: rule.minimumMinutes,
                },
              )
            }
          />
        )}
      </PropertyRow>
      <PropertyRow label="Minimum">
        {readOnly ? (
          formatTimeRoundingMinimum(rule.minimumMinutes)
        ) : (
          <TimeRoundingMinimumSelect
            label="Minimum per entry"
            className={PICKER_CLASS_NAME}
            minimumMinutes={rule.minimumMinutes}
            onChange={(minimumMinutes) =>
              setProjectRounding(project, {
                mode: rule.mode,
                stepMinutes: rule.stepMinutes,
                minimumMinutes,
              })
            }
          />
        )}
      </PropertyRow>
    </>
  );
}

const BUDGET_FORMAT_OPTIONS: SelectOption<ProjectBudgetFormat | "none">[] = [
  { value: "none", label: "None" },
  { value: "perTask", label: PROJECT_BUDGET_FORMAT_LABELS.perTask },
  { value: "monthly", label: PROJECT_BUDGET_FORMAT_LABELS.monthly },
  { value: "fixed", label: PROJECT_BUDGET_FORMAT_LABELS.fixed },
];

/** Changes the project's budget with Undo. A change that changes nothing saves nothing. */
function changeProjectBudget(
  project: LocalProject,
  change: ProjectBudgetChange,
  today: string,
  title: string,
) {
  const patch = projectBudgetPatch(project, change, today);
  const unchanged = (Object.keys(patch) as (keyof typeof patch)[]).every(
    (key) => JSON.stringify(patch[key]) === JSON.stringify(project[key]),
  );
  if (unchanged) return;
  offerUndo(localStore.updateProjectWithUndo(project._id, patch), {
    title,
    subject: "project",
  });
}

/** Typed hours, or the sentence that refuses them. Empty is none. */
function readBudgetHours(text: string, signed: boolean) {
  if (text.trim() === "") return { ok: true as const, durationMs: undefined };
  return readDurationInput(text, PLANNED_HOURS_LIMIT, { signed });
}

/** "+1h30" or "-2h": an adjustment as the figures show it. */
function formatSignedHours(durationMs: number) {
  return `${durationMs < 0 ? "-" : "+"}${formatCompactDuration(Math.abs(durationMs))}`;
}

/**
 * Budget, its hours and the adjustment. The format is the source's on a
 * managed project that gives one, locked; else the user picks it. The hours
 * are the month's for a monthly or per task budget and the whole for a fixed
 * one. On a managed project the source's hours show with a link until the
 * user types their own, then a revert, as on a task (#816). The adjustment
 * adds to the used hours, in the budget's month for a monthly or per task one.
 */
function ProjectBudgetRows({
  project,
  sourceLabel,
  readOnly,
  today,
}: {
  project: LocalProject;
  sourceLabel: string | undefined;
  readOnly: boolean;
  today: string;
}) {
  const sourceId = useId();
  const format = projectBudgetFormat(project);
  const sourceBudget = project.source ? project.budget : undefined;
  const sourceFormat = sourceBudget?.format;
  // A money budget is the source's status only: no hours to type over it.
  const moneyOnly = sourceBudget?.unit === "money";
  const figures = projectBudgetFigures(project, [], today);
  const budgetMs = figures?.budgetMs;
  const perMonth = format !== undefined && isMonthlyFormat(format);
  const budgetText =
    budgetMs === undefined ? "" : formatCompactDuration(budgetMs);
  const adjustmentMs = figures?.adjustmentMs ?? 0;
  return (
    <>
      <PropertyRow label="Budget">
        {sourceFormat ? (
          <LockedValue label={sourceLabel}>
            {PROJECT_BUDGET_FORMAT_LABELS[sourceFormat]}
          </LockedValue>
        ) : readOnly ? (
          format ? (
            PROJECT_BUDGET_FORMAT_LABELS[format]
          ) : (
            "None"
          )
        ) : (
          <OptionSelect
            label="Budget format"
            className={PICKER_CLASS_NAME}
            value={format ?? "none"}
            options={BUDGET_FORMAT_OPTIONS}
            onChange={(next) =>
              changeProjectBudget(
                project,
                { format: next === "none" ? null : next },
                today,
                next === "none" ? "Budget removed" : "Budget format changed",
              )
            }
          />
        )}
      </PropertyRow>
      {format && !moneyOnly ? (
        <>
          <PropertyRow label={PROJECT_BUDGET_AMOUNT_LABELS[format]}>
            <span className="flex w-full min-w-0 items-center gap-1">
              <InlineText
                value={budgetText}
                label={`${PROJECT_BUDGET_AMOUNT_LABELS[format]} hours`}
                placeholder="0h"
                readOnly={readOnly}
                renderValue={
                  perMonth && budgetText
                    ? ({ className, onClick }) => (
                        <button
                          type="button"
                          aria-label={`Edit ${PROJECT_BUDGET_AMOUNT_LABELS[format].toLowerCase()} hours, ${budgetText} a month`}
                          aria-describedby={sourceBudget ? sourceId : undefined}
                          disabled={readOnly}
                          className={cn(
                            "-mx-1 flex w-full min-w-0 items-center gap-1 px-1 text-left disabled:cursor-default",
                            className,
                          )}
                          onClick={onClick}
                        >
                          <span className="min-w-0 truncate">
                            {budgetText}
                            <span className="text-muted-foreground">
                              {" "}
                              a month
                            </span>
                          </span>
                          {readOnly ? null : (
                            <RiPencilLine
                              aria-hidden
                              className="ml-auto size-3 shrink-0 text-muted-foreground"
                            />
                          )}
                        </button>
                      )
                    : undefined
                }
                validate={(text) => {
                  const typed = readBudgetHours(text, false);
                  return typed.ok ? null : typed.error;
                }}
                onSave={(text) => {
                  const typed = readBudgetHours(text, false);
                  if (!typed.ok) return;
                  changeProjectBudget(
                    project,
                    { budget: { budgetMs: typed.durationMs } },
                    today,
                    "Project budget changed",
                  );
                }}
              />
              {sourceBudget && !readOnly ? (
                <SourceValueControl
                  label={sourceLabel}
                  id={sourceId}
                  sourceValue={
                    figures?.sourceBudgetMs === undefined
                      ? "no budget"
                      : formatCompactDuration(figures.sourceBudgetMs)
                  }
                  changed={project.budgetMs !== undefined}
                  onRevert={() =>
                    changeProjectBudget(
                      project,
                      { budget: { budgetMs: figures?.sourceBudgetMs } },
                      today,
                      "Project budget reverted",
                    )
                  }
                />
              ) : null}
            </span>
          </PropertyRow>
          <PropertyRow label="Adjustment">
            <InlineText
              value={adjustmentMs ? formatSignedHours(adjustmentMs) : ""}
              label="Adjustment"
              placeholder="0h"
              readOnly={readOnly}
              validate={(text) => {
                const typed = readBudgetHours(text, true);
                return typed.ok ? null : typed.error;
              }}
              onSave={(text) => {
                const typed = readBudgetHours(text, true);
                if (!typed.ok) return;
                changeProjectBudget(
                  project,
                  { adjustment: { adjustmentMs: typed.durationMs } },
                  today,
                  "Budget adjustment changed",
                );
              }}
            />
          </PropertyRow>
        </>
      ) : null}
    </>
  );
}

/** Makes the project Local only, or commit again, with Undo. */
function setLocalOnly(project: LocalProject, localOnly: boolean) {
  if (Boolean(project.localOnly) === localOnly) return;
  offerUndo(
    localStore.updateProjectWithUndo(project._id, {
      localOnly: localOnly || undefined,
    }),
    {
      title: localOnly ? "Project set to local only" : "Project set to commit",
      subject: "project",
    },
  );
}

/**
 * The properties one plugin adds, under its section title. Collapsed on
 * each visit; the title toggles it.
 */
function PluginPropertySection({
  project,
  plugin,
  readOnly,
}: {
  project: LocalProject;
  plugin: ProjectPropertyPlugin;
  readOnly: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <PropertySection
      title={plugin.capability.section}
      open={open}
      onOpenChange={setOpen}
    >
      <PropertyList>
        {resolvePluginProperties(project, plugin).map((property) => (
          <PropertyRow key={property.field.id} label={property.field.label}>
            <InlineText
              value={property.isDefault ? "" : property.value}
              defaultValue={property.defaultValue}
              label={property.field.label}
              placeholder={getPluginPropertyPlaceholder(property.field)}
              readOnly={readOnly}
              maxLength={PLUGIN_PROPERTY_MAX_LENGTH}
              onSave={(value) =>
                patchPluginProperty(project, plugin, property.field, value)
              }
            />
          </PropertyRow>
        ))}
      </PropertyList>
    </PropertySection>
  );
}

/**
 * The project page's Properties card: full name, code, color and icon change
 * in place. On a managed project, the full name, code, client and dates are
 * its source's, locked, the client and dates only when the source gave them,
 * and Open in <source> leads the actions. A muted line says when a managed
 * project past its last day ended. Each active
 * plugin that adds project properties gets a collapsed section below them.
 * Import tasks… and Archive or Restore sit at its bottom, in place of the
 * "…" menu the page had.
 */
export function ProjectPropertiesCard({
  project,
  sourceLabel,
  isImporting,
  onImport,
  onArchive,
  onRestore,
  sourceSyncing = false,
  onSyncSource,
}: {
  project: LocalProject;
  /** What the user calls the project's source, for a managed project. */
  sourceLabel?: string;
  isImporting: boolean;
  /** A sync of the managed project's source is running from Sync now. */
  sourceSyncing?: boolean;
  /** Sync now, for a managed project: syncs its source (#686). */
  onSyncSource?: () => void;
  /** Opens the Excel file picker. */
  onImport: () => void;
  onArchive: () => void;
  onRestore: () => void;
}) {
  const isArchived = project.status === "archived";
  const managed = isManagedProject(project);
  const { projects } = useLocalState();
  const sourceUrl = project.source?.url;
  const today = useTodayIsoDate();
  const currentYear = Number(today.slice(0, 4));
  const dates = managed ? formatProjectDates(project, currentYear) : undefined;
  const endedOn = managed
    ? getProjectEndedOn(project, today, currentYear)
    : undefined;
  const [plugins, setPlugins] = useState<ProjectPropertyPlugin[]>([]);
  // The first plugin that commits tasks under a name, such as Workday, names
  // the Local only row.
  const committingPlugin = useTaskPropertyPlugins().find((plugin) =>
    getTaskNameField(plugin),
  );
  const [teams, setTeams] = useState<TeamConnectionChoice[]>([]);
  useEffect(() => {
    let active = true;
    // A failed overview shows no plugin sections and no team actions; the
    // rest of the card works.
    void listProjectPropertyPlugins()
      .then((next) => active && setPlugins(next))
      // The overview call's own event records the failure.
      .catch(() => undefined);
    void listTeamConnections()
      .then((next) => active && setTeams(next))
      .catch(() => undefined);
    // A team connection removed, added or turned off elsewhere shows here.
    const unsubscribe = subscribePluginsOverview((overview) => {
      if (active) setTeams(teamConnectionsOf(overview));
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  const iconLabel =
    project.icon.kind === "upload"
      ? "Uploaded favicon"
      : (PROJECT_ICON_PRESETS.find((preset) => {
          const { icon } = project;
          return icon.kind === "preset" && preset.name === icon.name;
        })?.label ?? "Preset");

  return (
    <section className="project-properties-card" aria-label="Properties">
      <PropertyList>
        <PropertyRow label="Full name">
          {managed ? (
            <LockedValue label={sourceLabel}>{project.name}</LockedValue>
          ) : (
            <InlineText
              value={project.name}
              label="Full name"
              placeholder="Full name"
              readOnly={isArchived}
              validate={(value) => (value.trim() ? null : PROJECT_NAME_ERROR)}
              warn={(value) =>
                getDuplicateProjectNameWarning(projects, value, project._id)
              }
              onSave={(value) =>
                patchProject(
                  project,
                  (fields) => setProjectFormName(fields, value),
                  "Project renamed",
                )
              }
            />
          )}
        </PropertyRow>
        <PropertyRow label="Code">
          {managed ? (
            <LockedValue label={sourceLabel} muted={!project.code}>
              {project.code || "None"}
            </LockedValue>
          ) : (
            <InlineText
              value={project.code ?? ""}
              label="Code"
              placeholder="Add"
              readOnly={isArchived}
              validate={(value) => {
                const code = normalizeProjectCode(value);
                return code.ok ? null : code.error;
              }}
              onSave={(value) =>
                patchProject(
                  project,
                  (fields) => ({ ...fields, code: value }),
                  "Project code changed",
                )
              }
            />
          )}
        </PropertyRow>
        {managed && project.client ? (
          <PropertyRow label="Client">
            <LockedValue label={sourceLabel}>{project.client}</LockedValue>
          </PropertyRow>
        ) : null}
        {dates ? (
          <PropertyRow label="Dates">
            <LockedValue label={sourceLabel}>{dates}</LockedValue>
          </PropertyRow>
        ) : null}
        <ProjectBudgetRows
          project={project}
          sourceLabel={sourceLabel}
          readOnly={isArchived}
          today={today}
        />
        <PropertyRow label="Color">
          {isArchived ? (
            <ColorSwatch color={project.color} />
          ) : (
            <ColorField
              label="Project color"
              className={PICKER_CLASS_NAME}
              trailing={<PickerChevron />}
              value={project.color}
              onChange={(color) =>
                patchProject(
                  project,
                  (fields) => ({ ...fields, color }),
                  "Project color changed",
                )
              }
            />
          )}
        </PropertyRow>
        <PropertyRow label="Icon">
          {isArchived ? (
            <>
              <ProjectIcon
                icon={project.icon}
                color={project.color}
                className="size-4"
              />
              {iconLabel}
            </>
          ) : (
            <Popover>
              <PopoverTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    className={PICKER_CLASS_NAME}
                    aria-label={`Project icon: ${iconLabel}`}
                  />
                }
              >
                <ProjectIcon
                  icon={project.icon}
                  color={project.color}
                  className="size-4"
                />
                {iconLabel}
                <PickerChevron />
              </PopoverTrigger>
              <PopoverContent align="end" className="w-80">
                <ProjectIconField
                  icon={project.icon}
                  color={project.color}
                  onChange={(icon) =>
                    patchProject(
                      project,
                      (fields) => ({ ...fields, icon }),
                      "Project icon changed",
                    )
                  }
                />
              </PopoverContent>
            </Popover>
          )}
        </PropertyRow>
        <ProjectRoundingRows project={project} readOnly={isArchived} />
        <PropertyRow label="Status">
          {isArchived ? "Archived" : "Active"}
        </PropertyRow>
        {committingPlugin ? (
          <PropertyRow label={committingPlugin.capability.section}>
            {isArchived ? (
              project.localOnly ? (
                "Local only"
              ) : (
                "Commits"
              )
            ) : (
              <OptionSelect
                label={`${committingPlugin.capability.section}: commits or local only`}
                className={PICKER_CLASS_NAME}
                value={project.localOnly ? "local" : "commits"}
                options={LOCAL_ONLY_OPTIONS}
                onChange={(next) => setLocalOnly(project, next === "local")}
              />
            )}
          </PropertyRow>
        ) : null}
        <ProjectTeamRow project={project} teams={teams} />
      </PropertyList>
      {endedOn ? (
        <p className="text-xs text-muted-foreground">Ended on {endedOn}</p>
      ) : null}
      {plugins.map((plugin) => (
        <PluginPropertySection
          key={plugin.pluginId}
          project={project}
          plugin={plugin}
          readOnly={isArchived}
        />
      ))}
      <PropertyActions>
        {sourceUrl ? (
          <OpenInSourceAction url={sourceUrl} label={sourceLabel} />
        ) : null}
        {managed && onSyncSource ? (
          <PropertyAction disabled={sourceSyncing} onClick={onSyncSource}>
            <RiRefreshLine aria-hidden="true" />
            {sourceSyncing ? "Syncing…" : "Sync now"}
          </PropertyAction>
        ) : null}
        {/* A managed project's tasks come from its source. */}
        {managed ? null : (
          <PropertyAction
            disabled={isArchived || isImporting}
            title={isArchived ? "Restore the project first" : undefined}
            onClick={onImport}
          >
            <Download aria-hidden="true" />
            {isImporting ? "Importing tasks…" : "Import tasks…"}
          </PropertyAction>
        )}
        <ProjectTeamAction
          project={project}
          teams={teams}
          disabled={isArchived && !project.team}
        />
        {isArchived ? (
          <PropertyAction onClick={onRestore}>
            <RestoreIcon aria-hidden="true" />
            Restore
          </PropertyAction>
        ) : (
          <PropertyAction onClick={onArchive}>
            <ArchiveIcon aria-hidden="true" />
            Archive
          </PropertyAction>
        )}
      </PropertyActions>
    </section>
  );
}

/** A read-only color, for an archived project. */
function ColorSwatch({ color }: { color: string }) {
  return (
    <>
      <span
        aria-hidden="true"
        className="color-field-swatch"
        style={{ background: color }}
      />
      <span className="font-mono text-xs">{color}</span>
    </>
  );
}
