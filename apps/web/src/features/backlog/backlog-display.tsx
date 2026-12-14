import {
  RiListCheck,
  RiLayoutColumnLine,
  RiEqualizerLine,
} from "@remixicon/react";
import type { ReactNode } from "react";
import { FilterMenu } from "@/components/filter-menu";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { OptionSelect } from "@/components/ui/option-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  ARCHIVED_STATE_FILTER,
  BACKLOG_ORDERINGS,
  getShownBacklogGrouping,
  type BacklogFilterField,
  type BacklogProperty,
} from "@/domain/backlog/backlog-view";
import { PRIORITY_LEVELS } from "@/domain/backlog/priority";
import {
  getLocalProjectDisplayName,
  type BacklogSortMode,
  type LocalAppState,
} from "@/domain/local-state";
import {
  updateBacklogView,
  type BacklogViewPreferences,
} from "@/lib/backlog-view-settings";
import { updateBacklogSearch } from "@/lib/backlog-search";
import { localStore } from "@/lib/local-store";

function Option({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="w-40">{children}</span>
    </div>
  );
}

/** A 28px select for the popover's options. */
export function BacklogLayoutToggle({
  view,
}: {
  view: BacklogViewPreferences;
}) {
  return (
    <ToggleGroup
      value={[view.layout]}
      onValueChange={(values) => {
        const layout = values[0];
        if (layout === "list" || layout === "board")
          updateBacklogView({ layout });
      }}
      aria-label="Backlog layout"
    >
      <ToggleGroupItem value="list" aria-label="List layout">
        <RiListCheck className="size-4" />
      </ToggleGroupItem>
      <ToggleGroupItem value="board" aria-label="Board layout">
        <RiLayoutColumnLine className="size-4" />
      </ToggleGroupItem>
    </ToggleGroup>
  );
}
export function BacklogDisplay({
  view,
  ordering,
  narrow,
  byWait = false,
  className,
}: {
  view: BacklogViewPreferences;
  ordering: BacklogSortMode;
  narrow: boolean;
  /** With: You is on: the list is one list, longest waiting first. */
  byWait?: boolean;
  className?: string;
}) {
  const listByWait = byWait && (narrow || view.layout === "list");
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" className={className} />}>
        <RiEqualizerLine className="size-4" />
        Display
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-80 gap-3 rounded-lg"
        aria-label="Backlog display options"
      >
        {!narrow && (
          <Option label="Layout">
            <BacklogLayoutToggle view={view} />
          </Option>
        )}
        <Option label="Grouping">
          {listByWait ? (
            <span className="text-sm text-muted-foreground">
              None while With: You is on
            </span>
          ) : (
            <OptionSelect<BacklogViewPreferences["grouping"]>
              label="Grouping"
              value={getShownBacklogGrouping(
                view.grouping,
                !narrow && view.layout === "board",
              )}
              onChange={(grouping) => updateBacklogView({ grouping })}
              options={[
                { value: "state", label: "Workflow state" },
                { value: "priority", label: "Priority" },
                { value: "project", label: "Project" },
                // The board has no Spec columns: Swimlanes: Spec is later.
                ...(narrow || view.layout === "list"
                  ? [
                      { value: "spec" as const, label: "Spec" },
                      { value: "none" as const, label: "None" },
                    ]
                  : []),
              ]}
            />
          )}
        </Option>
        {!narrow && view.layout === "board" && view.grouping !== "project" && (
          <Option label="Swimlanes">
            <OptionSelect<"none" | "project">
              label="Swimlanes"
              value={view.swimlanes}
              onChange={(swimlanes) => updateBacklogView({ swimlanes })}
              options={[
                { value: "none", label: "None" },
                { value: "project", label: "Project" },
              ]}
            />
          </Option>
        )}
        <Option label="Ordering">
          <OptionSelect<BacklogSortMode>
            label="Ordering"
            value={ordering}
            onChange={(mode) => localStore.setBacklogSortMode(mode)}
            options={[
              ...BACKLOG_ORDERINGS.map((o) => ({
                value: o.value as BacklogSortMode,
                label: o.label,
              })),
              ...(ordering === "priority_desc"
                ? [
                    {
                      value: "priority_desc" as BacklogSortMode,
                      label: "Priority descending",
                    },
                  ]
                : []),
            ]}
          />
        </Option>
        <Option label="Done items">
          <OptionSelect<BacklogViewPreferences["doneWindow"]>
            label="Done items"
            value={view.doneWindow}
            onChange={(doneWindow) => updateBacklogView({ doneWindow })}
            options={[
              { value: "week", label: "Past week" },
              { value: "all", label: "All" },
              { value: "none", label: "None" },
            ]}
          />
        </Option>
        <div className="flex flex-col gap-3 border-t pt-3">
          {(
            [
              ["showSettled", "Show settled items"],
              ["showSubitems", "Show subitems"],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={view[key]}
                onCheckedChange={(checked) =>
                  updateBacklogView({ [key]: checked })
                }
              />
              {label}
            </label>
          ))}
        </div>
        <fieldset className="border-t pt-3">
          <legend className="text-xs text-muted-foreground">
            Display properties
          </legend>
          <div className="mt-2 grid grid-cols-2 gap-3">
            {(
              Object.entries({
                id: "ID",
                priority: "Priority",
                project: "Project",
                estimate: "Estimate",
                sourceState: "Source state",
                with: "With",
              }) as [BacklogProperty, string][]
            ).map(([key, label]) => (
              <label key={key} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={view.properties[key]}
                  onCheckedChange={(checked) =>
                    updateBacklogView({
                      properties: { ...view.properties, [key]: checked },
                    })
                  }
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
      </PopoverContent>
    </Popover>
  );
}
const FIELDS: Record<BacklogFilterField, string> = {
  state: "State",
  priority: "Priority",
  project: "Project",
  task: "Task",
  sourceProject: "Source project",
  connection: "Connection",
  type: "Type",
  hasEstimate: "Has estimate",
  running: "Running",
  with: "With",
};
// The menu lists the fields it is given; a chip names only a field on,
// and a With filter on brings the With field back.
const FIELDS_WITHOUT_WITH = Object.fromEntries(
  Object.entries(FIELDS).filter(([field]) => field !== "with"),
) as Record<BacklogFilterField, string>;
/** The With filter's values, in the With column's words. */
const WITH_OPTIONS = [
  { value: "you", label: "You" },
  { value: "agent", label: "Agent" },
  { value: "someoneElse", label: "Someone else" },
  { value: "nobody", label: "No one" },
];
export function getBacklogFilterOptions(
  state: LocalAppState,
  field: BacklogFilterField,
) {
  const unique = (values: { value: string; label: string }[]) => [
    ...new Map(values.map((option) => [option.value, option])).values(),
  ];
  switch (field) {
    case "state":
      return [
        { value: "", label: "No state" },
        ...state.workflowStates.map((s) => ({ value: s._id, label: s.name })),
        { value: ARCHIVED_STATE_FILTER, label: "Archived" },
      ];
    case "priority":
      return [
        { value: "", label: "No priority" },
        ...PRIORITY_LEVELS.map((p) => ({
          value: String(p.level),
          label: p.name,
        })),
      ];
    case "project":
      return [
        { value: "", label: "No project" },
        ...state.projects.map((p) => ({
          value: p._id,
          label: getLocalProjectDisplayName(p),
        })),
      ];
    case "task":
      return [
        { value: "", label: "No task" },
        ...state.projects.flatMap((p) =>
          p.tasks.map((t) => ({
            value: t._id,
            label: `${getLocalProjectDisplayName(p)} / ${t.name}`,
          })),
        ),
      ];
    case "sourceProject":
      return unique(
        state.workItems
          .filter((i) => i.sourceProjectName)
          .map((i) => ({
            value: i.sourceProjectName!,
            label: i.sourceProjectName!,
          })),
      );
    case "connection":
      return unique(
        state.workItems
          .filter((i) => i.sourceConnectionId)
          .map((i) => ({
            value: i.sourceConnectionId!,
            label: i.sourceConnectionLabel ?? i.sourceConnectionId!,
          })),
      );
    case "type":
      return unique(
        state.workItems
          .filter((i) => i.sourceWorkItemType)
          .map((i) => ({
            value: i.sourceWorkItemType!,
            label: i.sourceWorkItemType!,
          })),
      );
    case "with":
      return WITH_OPTIONS;
    default:
      return [
        { value: "yes", label: "Yes" },
        { value: "no", label: "No" },
      ];
  }
}
/**
 * Backlog's Filter button and the chips of its filters on, see `FilterMenu`.
 * `part` splits them: the desktop top bar holds the button and the filter
 * row the chips. The With field is offered while a process is on
 * (`withField`), and stays while a With filter is, so its chip can go.
 */
export function BacklogFilters({
  state,
  view,
  part = "all",
  withField = false,
}: {
  state: LocalAppState;
  view: BacklogViewPreferences;
  part?: "all" | "button" | "chips";
  withField?: boolean;
}) {
  const offersWith =
    withField || view.filters.some((filter) => filter.field === "with");
  return (
    <FilterMenu
      fields={offersWith ? FIELDS : FIELDS_WITHOUT_WITH}
      filters={view.filters}
      options={(field) => getBacklogFilterOptions(state, field)}
      onChange={(filters) => updateBacklogView({ filters })}
      onSearch={(query) => updateBacklogSearch({ open: true, query })}
      label="Add backlog filter"
      part={part}
    />
  );
}
