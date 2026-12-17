import {
  getPriorityLevelName,
  NO_PRIORITY_NAME,
  PRIORITY_LEVELS,
  type PriorityLevel,
} from "@/domain/backlog/priority";
import {
  NO_SPEC_WITH_REFUSAL,
  type ProcessReading,
} from "@/domain/backlog/process-profiles";
import {
  getWorkItemHierarchy,
  isSubitem,
} from "@/domain/backlog/work-item-hierarchy";
import { isDoneWorkflowState } from "@/domain/backlog/workflow-states";
import {
  getLocalProjectDisplayName,
  type BacklogSortMode,
  type LocalAppState,
  type LocalWorkItem,
} from "@/domain/local-state";

/**
 * What the Backlog page shows and how, from "Display" and "Filters" under
 * "Backlog" in docs/agents/ux-spec.md. The ordering is the persisted
 * `backlogSortMode`, which the sidebar shares; the rest is saved per device.
 */
export type BacklogLayout = "list" | "board";
export type BacklogGrouping =
  "state" | "priority" | "project" | "spec" | "none";
export type BacklogSwimlanes = "none" | "project";
export type BacklogDoneWindow = "week" | "all" | "none";
export type BacklogProperty =
  "id" | "priority" | "project" | "estimate" | "sourceState" | "with";

export interface BacklogViewSettings {
  layout: BacklogLayout;
  grouping: BacklogGrouping;
  swimlanes: BacklogSwimlanes;
  doneWindow: BacklogDoneWindow;
  showSettled: boolean;
  showSubitems: boolean;
  properties: Record<BacklogProperty, boolean>;
}

export const DEFAULT_BACKLOG_VIEW_SETTINGS: BacklogViewSettings = {
  layout: "list",
  grouping: "state",
  swimlanes: "none",
  doneWindow: "week",
  showSettled: true,
  showSubitems: true,
  properties: {
    id: true,
    priority: true,
    project: true,
    estimate: true,
    sourceState: false,
    with: true,
  },
};

/**
 * The grouping the page shows. The board has no None or Spec columns, and
 * the list under With: You (`byWait`) is one list, longest waiting first.
 */
export function getShownBacklogGrouping(
  grouping: BacklogGrouping,
  board: boolean,
  byWait = false,
): BacklogGrouping {
  if (byWait && !board) return "none";
  return board && (grouping === "none" || grouping === "spec")
    ? "state"
    : grouping;
}

export const BACKLOG_ORDERINGS: readonly {
  value: BacklogSortMode;
  label: string;
}[] = [
  { value: "custom", label: "Custom" },
  { value: "priority_asc", label: "Priority" },
  { value: "created", label: "Created" },
  { value: "remaining", label: "Remaining estimate" },
  { value: "title", label: "Title" },
];

export type BacklogFilterField =
  | "state"
  | "priority"
  | "project"
  | "task"
  | "sourceProject"
  | "connection"
  | "type"
  | "hasEstimate"
  | "running"
  | "with";

/**
 * One filter chip. Values are ids, "1" to "4" or "" for priority, "yes" or
 * "no" for flags, and you, agent, someoneElse or nobody for With.
 */
export interface BacklogFilter {
  field: BacklogFilterField;
  value: string;
}

/**
 * The State filter value that selects archived items, whatever their workflow
 * state, the done window or the reason they were archived. The colon keeps it
 * apart from workflow state ids.
 */
export const ARCHIVED_STATE_FILTER = ":archived";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export interface BacklogViewContext {
  now: number;
  /** The item the running entry is on, if any. */
  runningWorkItemId?: string;
  /**
   * Who has each item, from the process reading, for the With filter.
   * Without it, or for an item outside every spec, With matches nothing.
   */
  withOf?: (workItem: LocalWorkItem) => string | undefined;
  /**
   * Whether an item is the user's own work, from the process reading
   * (#1154). When given, the page leaves out everyone else's items that a
   * spec's tree brought in, except a settled item, which keeps its place on
   * the Settled shelf even after a settle handed it to the agent.
   */
  isUsers?: (workItem: LocalWorkItem) => boolean;
}

/** The With: You filter, as the sidebar's Needs you heading applies it. */
export const WITH_YOU_FILTER: BacklogFilter = { field: "with", value: "you" };

/**
 * Whether the filters ask for exactly the items with the user, as the
 * sidebar's Needs you heading applies them (#1081): the With filter is on
 * with You alone. The list then orders by wait, longest first, and rows
 * show why.
 */
export function filtersWithYou(filters: readonly BacklogFilter[]) {
  const withValues = filters.filter((filter) => filter.field === "with");
  return (
    withValues.length === 1 && withValues[0]!.value === WITH_YOU_FILTER.value
  );
}

function hasEstimate(workItem: LocalWorkItem) {
  return (
    workItem.originalEstimateHours !== undefined ||
    workItem.remainingEstimateHours !== undefined ||
    workItem.completedEstimateHours !== undefined
  );
}

function matchesFilter(
  workItem: LocalWorkItem,
  filter: BacklogFilter,
  context: BacklogViewContext,
  workflowStateIds: ReadonlySet<string>,
  taskIdsByProject: ReadonlyMap<string, ReadonlySet<string>>,
) {
  switch (filter.field) {
    case "state":
      if (filter.value === ARCHIVED_STATE_FILTER)
        return workItem.status === "archived";
      return (
        (workItem.workflowStateId &&
        workflowStateIds.has(workItem.workflowStateId)
          ? workItem.workflowStateId
          : "") === filter.value
      );
    case "priority":
      return String(workItem.priority ?? "") === filter.value;
    case "project":
      return (
        (workItem.projectId && taskIdsByProject.has(workItem.projectId)
          ? workItem.projectId
          : "") === filter.value
      );
    case "task":
      return (
        (workItem.projectId &&
        workItem.taskId &&
        taskIdsByProject.get(workItem.projectId)?.has(workItem.taskId)
          ? workItem.taskId
          : "") === filter.value
      );
    case "sourceProject":
      return (workItem.sourceProjectName ?? "") === filter.value;
    case "connection":
      return (workItem.sourceConnectionId ?? "") === filter.value;
    case "type":
      return (workItem.sourceWorkItemType ?? "") === filter.value;
    case "hasEstimate":
      return hasEstimate(workItem) === (filter.value === "yes");
    case "running":
      return (
        (workItem._id === context.runningWorkItemId) ===
        (filter.value === "yes")
      );
    case "with":
      return context.withOf?.(workItem) === filter.value;
  }
}

/** Whether the State filter asks for archived items, which makes the page the archive. */
export function showsArchiveFilter(filters: readonly BacklogFilter[]) {
  return filters.some(
    (filter) =>
      filter.field === "state" && filter.value === ARCHIVED_STATE_FILTER,
  );
}

/**
 * What a new item takes from the filters on, so it lands where the user is
 * looking: each of state, priority, project and task filtered to exactly one
 * value the item can start with. Values are the filter's, so "" means No
 * state, No priority or No project. A done state, the Archived state, an
 * archived project and a task outside the filtered project are left out, and
 * a task brings its project. Filters a new item can't take, such as Running,
 * are ignored; the item may still be hidden (`getFilterFieldsHiding`).
 */
export function getNewItemFilterPreset(
  state: Pick<LocalAppState, "workflowStates" | "projects">,
  filters: readonly BacklogFilter[],
): {
  workflowStateId?: string;
  priority?: string;
  projectId?: string;
  taskId?: string;
} {
  const only = (field: BacklogFilterField) => {
    const values = filters.filter((filter) => filter.field === field);
    return values.length === 1 ? values[0]!.value : undefined;
  };
  const preset: ReturnType<typeof getNewItemFilterPreset> = {};

  const stateId = only("state");
  if (
    stateId === "" ||
    (stateId !== undefined &&
      state.workflowStates.some((candidate) => candidate._id === stateId) &&
      !isDoneWorkflowState(state.workflowStates, stateId))
  ) {
    preset.workflowStateId = stateId;
  }

  const priority = only("priority");
  if (
    priority === "" ||
    PRIORITY_LEVELS.some(({ level }) => String(level) === priority)
  ) {
    preset.priority = priority;
  }

  const activeProjects = state.projects.filter(
    (project) => project.status === "active",
  );
  const projectId = only("project");
  if (
    projectId === "" ||
    activeProjects.some((project) => project._id === projectId)
  ) {
    preset.projectId = projectId;
  }

  const taskId = only("task");
  const taskProject = taskId
    ? activeProjects.find((project) =>
        project.tasks.some(
          (task) => task._id === taskId && task.status === "active",
        ),
      )
    : undefined;
  if (
    taskId &&
    taskProject &&
    (preset.projectId === undefined || preset.projectId === taskProject._id)
  ) {
    preset.projectId = taskProject._id;
    preset.taskId = taskId;
  }
  return preset;
}

/**
 * The filter fields that hide the item `itemId`, in the order they were
 * added, so a page can offer to remove just those. Each field's filters are
 * judged alone, so a display setting that hides the item (see
 * `getDisplaySettingsHiding`) never blames a filter that matches it. Empty
 * when the filters show it.
 */
export function getFilterFieldsHiding(
  state: Pick<LocalAppState, "workItems" | "workflowStates" | "projects">,
  filters: readonly BacklogFilter[],
  context: BacklogViewContext,
  itemId: string,
): BacklogFilterField[] {
  const workItem = state.workItems.find(
    (candidate) => candidate._id === itemId,
  );
  if (!workItem) return [];
  const workflowStateIds = new Set(
    state.workflowStates.map((workflowState) => workflowState._id),
  );
  const taskIdsByProject = new Map(
    state.projects.map((project) => [
      project._id,
      new Set(project.tasks.map((task) => task._id)),
    ]),
  );
  const fields = [...new Set(filters.map((filter) => filter.field))];
  return fields.filter(
    (field) =>
      !filters.some(
        (filter) =>
          filter.field === field &&
          matchesFilter(
            workItem,
            filter,
            context,
            workflowStateIds,
            taskIdsByProject,
          ),
      ),
  );
}

/**
 * The Display settings that hide `workItem` whatever the filters say: Show
 * subitems off hides a subitem, and Show settled off hides a settled item.
 * Turning them on shows the item.
 */
export function getDisplaySettingsHiding(
  settings: Pick<BacklogViewSettings, "showSubitems" | "showSettled">,
  workItem: LocalWorkItem,
): ("showSubitems" | "showSettled")[] {
  const hiding: ("showSubitems" | "showSettled")[] = [];
  if (!settings.showSubitems && isSubitem(workItem)) {
    hiding.push("showSubitems");
  }
  if (!settings.showSettled && workItem.status === "settled") {
    hiding.push("showSettled");
  }
  return hiding;
}

/**
 * The items the page shows. Archived items show only in a done state and
 * within the done window, unless the Archived state filter asks for all of
 * them; items archived for leaving the sync show only under that filter.
 * With `context.isUsers`, only the user's own work shows (#1154).
 * Filters of different fields must all match; filters of one field match any.
 */
export function selectBacklogViewItems(
  state: Pick<LocalAppState, "workItems" | "workflowStates" | "projects">,
  settings: BacklogViewSettings,
  filters: readonly BacklogFilter[],
  context: BacklogViewContext,
): LocalWorkItem[] {
  const workflowStateIds = new Set(
    state.workflowStates.map((state) => state._id),
  );
  const taskIdsByProject = new Map(
    state.projects.map((project) => [
      project._id,
      new Set(project.tasks.map((task) => task._id)),
    ]),
  );
  const filtersByField = new Map<BacklogFilterField, BacklogFilter[]>();
  for (const filter of filters) {
    filtersByField.set(filter.field, [
      ...(filtersByField.get(filter.field) ?? []),
      filter,
    ]);
  }

  const showsArchive = showsArchiveFilter(filters);

  return state.workItems.filter((workItem) => {
    if (workItem.status === "archived" && !showsArchive) {
      if (
        settings.doneWindow === "none" ||
        workItem.archivedByMissingSync ||
        !isDoneWorkflowState(state.workflowStates, workItem.workflowStateId)
      ) {
        return false;
      }
      if (
        settings.doneWindow === "week" &&
        (workItem.archivedAt ?? 0) < context.now - WEEK_MS
      ) {
        return false;
      }
    }
    if (!settings.showSettled && workItem.status === "settled") return false;
    if (!settings.showSubitems && isSubitem(workItem)) return false;
    if (
      context.isUsers &&
      workItem.status !== "settled" &&
      !context.isUsers(workItem)
    ) {
      return false;
    }

    for (const group of filtersByField.values()) {
      if (
        !group.some((filter) =>
          matchesFilter(
            workItem,
            filter,
            context,
            workflowStateIds,
            taskIdsByProject,
          ),
        )
      ) {
        return false;
      }
    }
    return true;
  });
}

/**
 * Splits the shown items between the groups and the two shelves below them.
 * Settled items leave their group for the Settled shelf, latest settled
 * first, and archived items for the Done shelf, latest archived first, so the
 * groups hold only the work on the user's plate in every grouping. With
 * `doneInGroups`, as on the board grouped by state, archived items stay in
 * their done state's column instead and the Done shelf is empty. With
 * `settledInGroups`, as under With: You (#1081), settled items keep their
 * place in the list's order, by wait, and the Settled shelf is empty. Under
 * the Archived state filter the page is the archive, so the groups keep
 * every item and both shelves are empty. "Shelves" under "Backlog" in
 * docs/agents/ux-spec.md.
 */
export function splitBacklogShelves(
  items: readonly LocalWorkItem[],
  filters: readonly BacklogFilter[],
  {
    doneInGroups = false,
    settledInGroups = false,
  }: { doneInGroups?: boolean; settledInGroups?: boolean } = {},
): {
  /** The items that stay in the groups and columns. */
  grouped: LocalWorkItem[];
  settled: LocalWorkItem[];
  done: LocalWorkItem[];
} {
  if (showsArchiveFilter(filters))
    return { grouped: [...items], settled: [], done: [] };
  const grouped: LocalWorkItem[] = [];
  const settled: LocalWorkItem[] = [];
  const done: LocalWorkItem[] = [];
  for (const workItem of items) {
    if (workItem.status === "archived")
      (doneInGroups ? grouped : done).push(workItem);
    else if (workItem.status === "settled" && !settledInGroups)
      settled.push(workItem);
    else grouped.push(workItem);
  }
  // Array.prototype.sort is stable, so equal dates keep the page's order.
  settled.sort((left, right) => (right.settledAt ?? 0) - (left.settledAt ?? 0));
  done.sort((left, right) => (right.archivedAt ?? 0) - (left.archivedAt ?? 0));
  return { grouped, settled, done };
}

/** Orders items by the persisted ordering. Ties keep the custom order. */
export function orderBacklogItems(
  items: readonly LocalWorkItem[],
  allItems: readonly LocalWorkItem[],
  ordering: BacklogSortMode,
): LocalWorkItem[] {
  const customIndex = new Map(
    allItems.map((workItem, index) => [workItem._id, index]),
  );
  const custom = (left: LocalWorkItem, right: LocalWorkItem) =>
    (customIndex.get(left._id) ?? 0) - (customIndex.get(right._id) ?? 0);
  const missingLast = (value: number | undefined) =>
    value ?? Number.MAX_SAFE_INTEGER;

  return [...items].sort((left, right) => {
    switch (ordering) {
      case "priority_asc":
        return (
          missingLast(left.priority) - missingLast(right.priority) ||
          custom(left, right)
        );
      case "priority_desc":
        return (
          missingLast(right.priority) - missingLast(left.priority) ||
          custom(left, right)
        );
      case "created":
        return right.createdAt - left.createdAt || custom(left, right);
      case "remaining":
        return (
          missingLast(left.remainingEstimateHours) -
            missingLast(right.remainingEstimateHours) || custom(left, right)
        );
      case "title":
        return (
          left.title.localeCompare(right.title, undefined, {
            sensitivity: "base",
          }) || custom(left, right)
        );
      default:
        return custom(left, right);
    }
  });
}

/**
 * Whether an item heads its rows: a top-level item, or, grouped by spec, one
 * of a spec's own items, whose subitems sit below it.
 */
function headsItsRows(workItem: LocalWorkItem, bySpec?: ProcessReading) {
  const depth = bySpec?.depthOf(workItem);
  return depth === undefined ? !isSubitem(workItem) : depth === 1;
}

/**
 * Whether a drag or Alt+Up and Alt+Down can move `item` past `peer` in the
 * custom order. Custom moves top-level items, since a subitem sits below its
 * parent; grouped by spec (`bySpec`), it moves a spec's own items too.
 * Priority moves an item among the items of its level, subitems included,
 * so a move never changes a priority. The other orderings sort by a field,
 * so nothing moves. Pass the item as its own peer to ask whether it moves
 * at all.
 */
export function isBacklogReorderPeer(
  ordering: BacklogSortMode,
  item: LocalWorkItem,
  peer: LocalWorkItem,
  options: { bySpec?: ProcessReading } = {},
): boolean {
  switch (ordering) {
    case "custom":
      return (
        headsItsRows(item, options.bySpec) && headsItsRows(peer, options.bySpec)
      );
    case "priority_asc":
    case "priority_desc":
      return item.priority === peer.priority;
    default:
      return false;
  }
}

/** One group of rows, or one board column. */
export type BacklogGroup =
  | {
      kind: "state";
      key: string;
      label: string;
      /** Missing for "No state". */
      workflowStateId?: string;
      color?: string;
      done: boolean;
      items: LocalWorkItem[];
    }
  | {
      kind: "priority";
      key: string;
      label: string;
      priority?: PriorityLevel;
      items: LocalWorkItem[];
    }
  | {
      kind: "project";
      key: string;
      label: string;
      projectId?: string;
      archived: boolean;
      items: LocalWorkItem[];
    }
  | {
      kind: "spec";
      key: string;
      label: string;
      /** Missing for "No spec". */
      spec?: LocalWorkItem;
      /** The profile's name for the spec, such as "Map". */
      showAs?: string;
      items: LocalWorkItem[];
      /**
       * Each row's indent under the spec: 0 for an item, one more for each
       * shown row it sits below. A hidden parent adds none.
       */
      depths: ReadonlyMap<string, number>;
    }
  | { kind: "all"; key: string; label: string; items: LocalWorkItem[] };

/** What grouping by spec reads: the process reading and every stored item. */
export interface BacklogSpecGrouping {
  process: ProcessReading;
  workItems: readonly LocalWorkItem[];
}

/** Reads no spec: grouping by spec without a reading puts all under No spec. */
const NO_PROCESS: ProcessReading = {
  isOn: () => false,
  profilesFor: () => [],
  specOf: () => undefined,
  levelOf: () => undefined,
  depthOf: () => undefined,
  withOf: () => undefined,
  needYouCount: () => 0,
  needsYou: () => [],
  reasonOf: () => undefined,
  handoffOf: () => undefined,
  reasonNeedsComments: () => false,
  specProgressOf: () => undefined,
  stateBucketOf: () => undefined,
  handBackOf: () => undefined,
  withChangeOf: () => ({
    kind: "refused",
    reason: NO_SPEC_WITH_REFUSAL,
  }),
  blockingOf: () => undefined,
  blockingOrderOf: () => undefined,
  subitemsInOrderOf: () => [],
  createPlanOf: () => ({
    kind: "refused",
    reason: "No process is on, so Ajour can't tell what to create.",
  }),
  isUsers: () => true,
};

const NO_DEPTHS: ReadonlyMap<string, number> = new Map();

/** A row of a spec's tree, or a hidden parent that places its subitems. */
interface SpecTreeNode {
  workItem: LocalWorkItem;
  shown: boolean;
  /** Its place in the list; a hidden parent's is its first shown subitem's. */
  place: number;
  children: SpecTreeNode[];
}

/**
 * Groups by spec (#1075): one group per spec, headed by the spec, in the
 * order its first row or the spec itself comes in the list, then "No spec".
 * The spec's own row leaves the list for its header. Under a spec, each item
 * comes with its subitems below it at any depth, siblings in blocking order
 * (#1080), then in the list's order; a hidden parent takes the place of its
 * first shown subitem. A spec shown with none of its items shown keeps its
 * header.
 *
 * Each spec's tree is built once: a row climbs its parent links only until
 * it meets the tree, so a deep tree costs one step per item.
 */
function groupBySpec(
  items: readonly LocalWorkItem[],
  { process, workItems }: BacklogSpecGrouping,
): BacklogGroup[] {
  const hierarchy = getWorkItemHierarchy(workItems);
  const position = new Map(items.map((workItem, index) => [workItem, index]));
  const nodes = new Map<LocalWorkItem, SpecTreeNode>();
  const bySpec = new Map<
    LocalWorkItem,
    { showAs?: string; roots: SpecTreeNode[] }
  >();
  const noSpec: LocalWorkItem[] = [];
  for (const workItem of items) {
    const found = process.specOf(workItem);
    if (!found) {
      noSpec.push(workItem);
      continue;
    }
    let entry = bySpec.get(found.spec);
    if (!entry) {
      entry = { showAs: found.label, roots: [] };
      bySpec.set(found.spec, entry);
    }
    if (found.spec === workItem) continue;
    let child: SpecTreeNode | undefined;
    const climbed = new Set<LocalWorkItem>();
    for (
      let at: LocalWorkItem | undefined = workItem;
      ;
      at = hierarchy.parentOf(at)
    ) {
      // The spec, or a broken chain, takes the climbed rows as its own items.
      if (!at || at === found.spec || climbed.has(at)) {
        if (child) entry.roots.push(child);
        break;
      }
      climbed.add(at);
      const met = nodes.get(at);
      const node: SpecTreeNode = met ?? {
        workItem: at,
        shown: position.has(at),
        place: position.get(at) ?? Infinity,
        children: [],
      };
      if (at === workItem) {
        node.shown = true;
        node.place = position.get(workItem)!;
      }
      if (child) node.children.push(child);
      if (met) break;
      nodes.set(at, node);
      child = node;
    }
  }
  /** Blocking order first: the steps an item waits, done ones last. */
  const rank = (node: SpecTreeNode) => {
    const reading = process.blockingOf(node.workItem);
    return reading?.tier === "done" ? Infinity : (reading?.level ?? 0);
  };
  const inOrder = (left: SpecTreeNode, right: SpecTreeNode) =>
    rank(left) - rank(right) || left.place - right.place;
  const groups: BacklogGroup[] = [...bySpec].map(([spec, entry]) => {
    // A hidden parent's place is its first shown subitem's: children first.
    const placing: { node: SpecTreeNode; placed: boolean }[] = entry.roots.map(
      (node) => ({ node, placed: false }),
    );
    for (let next = placing.pop(); next; next = placing.pop()) {
      const { node } = next;
      if (!next.placed) {
        placing.push({ node, placed: true });
        for (const child of node.children) {
          placing.push({ node: child, placed: false });
        }
        continue;
      }
      node.children.sort(inOrder);
      if (!node.shown) {
        node.place = node.children.reduce(
          (first, child) => Math.min(first, child.place),
          Infinity,
        );
      }
    }
    entry.roots.sort(inOrder);
    const rows: LocalWorkItem[] = [];
    const depths = new Map<string, number>();
    const walk: { node: SpecTreeNode; depth: number }[] = entry.roots
      .map((node) => ({ node, depth: 0 }))
      .reverse();
    for (let next = walk.pop(); next; next = walk.pop()) {
      const { node, depth } = next;
      if (node.shown) {
        rows.push(node.workItem);
        depths.set(node.workItem._id, depth);
      }
      // Only shown rows indent their subitems: below a hidden parent, a
      // subitem sits at the parent's depth, so it never reads as the
      // subitem of the row shown above it.
      const below = node.shown ? depth + 1 : depth;
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        walk.push({ node: node.children[index]!, depth: below });
      }
    }
    return {
      kind: "spec" as const,
      key: `spec:${spec._id}`,
      label: spec.title,
      spec,
      ...(entry.showAs ? { showAs: entry.showAs } : {}),
      items: rows,
      depths,
    };
  });
  groups.push({
    kind: "spec",
    key: "spec:none",
    label: "No spec",
    items: noSpec,
    depths: NO_DEPTHS,
  });
  return groups;
}

/**
 * Groups ordered items. Every workflow state, priority level and active
 * project gets a group, so the board has a column to drop on, and "No state",
 * "No priority" and "No project" collect the rest. `keepEmpty` keeps groups
 * without items; the list drops them, except "No state" which never shows
 * empty anyway.
 */
export function groupBacklogItems(
  state: Pick<LocalAppState, "workflowStates" | "projects">,
  items: readonly LocalWorkItem[],
  grouping: BacklogGrouping,
  options: { keepEmpty: boolean; specs?: BacklogSpecGrouping },
): BacklogGroup[] {
  const groups: BacklogGroup[] = (() => {
    switch (grouping) {
      case "spec":
        if (options.specs) return groupBySpec(items, options.specs);
        return groupBySpec(items, {
          process: NO_PROCESS,
          workItems: items,
        });
      case "state": {
        const known = new Set(state.workflowStates.map((s) => s._id));
        return [
          {
            kind: "state" as const,
            key: "state:none",
            label: "No state",
            done: false,
            items: items.filter(
              (workItem) =>
                !workItem.workflowStateId ||
                !known.has(workItem.workflowStateId),
            ),
          },
          ...state.workflowStates.map((workflowState) => ({
            kind: "state" as const,
            key: `state:${workflowState._id}`,
            label: workflowState.name,
            workflowStateId: workflowState._id,
            color: workflowState.color,
            done: workflowState.done === true,
            items: items.filter(
              (workItem) => workItem.workflowStateId === workflowState._id,
            ),
          })),
        ];
      }
      case "priority":
        return [
          ...PRIORITY_LEVELS.map(({ level }) => ({
            kind: "priority" as const,
            key: `priority:${level}`,
            label: getPriorityLevelName(level),
            priority: level,
            items: items.filter((workItem) => workItem.priority === level),
          })),
          {
            kind: "priority" as const,
            key: "priority:none",
            label: NO_PRIORITY_NAME,
            items: items.filter((workItem) => workItem.priority === undefined),
          },
        ];
      case "project": {
        const projects = state.projects.filter(
          (project) =>
            project.status === "active" ||
            items.some((workItem) => workItem.projectId === project._id),
        );
        const known = new Set(projects.map((project) => project._id));
        return [
          ...projects.map((project) => ({
            kind: "project" as const,
            key: `project:${project._id}`,
            label: getLocalProjectDisplayName(project),
            projectId: project._id,
            archived: project.status === "archived",
            items: items.filter(
              (workItem) => workItem.projectId === project._id,
            ),
          })),
          {
            kind: "project" as const,
            key: "project:none",
            label: "No project",
            archived: false,
            items: items.filter(
              (workItem) =>
                !workItem.projectId || !known.has(workItem.projectId),
            ),
          },
        ];
      }
      default:
        return [
          {
            kind: "all" as const,
            key: "all",
            label: "All items",
            items: [...items],
          },
        ];
    }
  })();

  return groups.filter(
    (group) =>
      group.items.length > 0 ||
      (group.kind === "spec" && group.spec !== undefined) ||
      (options.keepEmpty &&
        !(group.kind === "state" && !group.workflowStateId)),
  );
}
