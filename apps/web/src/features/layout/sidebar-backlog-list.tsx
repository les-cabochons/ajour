import { getSourceToolName } from "@/domain/backlog/source-tool-name";
import { useSourceToolPlugins } from "@/features/backlog/open-in-source-link";
import { readBacklogItemActionOptions } from "@/features/backlog/backlog-item-action-options";
import {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  getHandOffActionTools,
  getHandoffToolsChoiceNow,
} from "@/lib/handoff-tools";
import { isHandoffStarting } from "@/features/backlog/handoff-request";
import { useIsUsersWork } from "@/features/backlog/use-process-reading";
import { getWorkflowStateFills } from "@/domain/backlog/workflow-state-fill";
import { stateDotStyle } from "@/features/backlog/state-dot";
import { hasWorkItemSyncIssue } from "@/domain/local-state";
import { SyncConflictButton } from "@/features/backlog/sync-conflicts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  RiArrowDownSLine as ChevronDown,
  RiArrowGoBackLine as UndoIcon,
  RiCheckLine as SettleIcon,
  RiCornerDownRightLine as ParentIcon,
  RiPlayFill as PlayIcon,
  RiPushpinLine as PinIcon,
  RiStopLine as StopIcon,
  RiTimeLine as SnoozeIcon,
} from "@remixicon/react";
import { ObjectContextMenu } from "@/components/object-actions-menu";
import { TooltipButton } from "@/components/tooltip-button";
import { Value } from "@/components/ui/value";
import {
  getBacklogItemActions,
  type BacklogItemActionId,
} from "@/domain/actions/object-actions";
import {
  getPriorityRefusal,
  groupSidebarBacklogItemsByLevel,
  groupSidebarBacklogItemsByProject,
  patchBacklogItem,
  isBacklogItemReturned,
  isBacklogItemSnoozed,
  selectSidebarBacklogItems,
  selectSidebarBacklogItemsAfterReorder,
  splitSidebarBacklogItems,
} from "@/domain/backlog/backlog-item-lifecycle";
import { isBacklogReorderPeer } from "@/domain/backlog/backlog-view";
import {
  getPriorityLevelName,
  type PriorityLevel,
} from "@/domain/backlog/priority";
import {
  getParentWorkItem,
  getWorkItemHierarchy,
} from "@/domain/backlog/work-item-hierarchy";
import type { SidebarMatcher } from "@/domain/backlog/sidebar-filter";
import {
  getLocalProjectDisplayName,
  type BacklogSortMode,
  type LocalAppState,
  type LocalProject,
  type LocalWorkItem,
  type LocalWorkflowState,
} from "@/domain/local-state";
import { formatCompactDuration } from "@/domain/time/duration";
import { BacklogItemHoverCard } from "@/features/backlog/backlog-item-hover-card";
import { settleOpensDialog } from "@/features/backlog/settle-dialog";
import { runBacklogItemAction } from "@/features/backlog/backlog-item-actions";
import { getBacklogItemOriginFor } from "@/features/backlog/backlog-item-search";
import { patchBacklogItemWithUndo } from "@/features/backlog/backlog-item-surface";
import {
  getBacklogDragShifts,
  useBacklogDrag,
  type BacklogDropTarget,
  type BacklogReorderPeer,
} from "@/features/backlog/use-backlog-drag";
import { offerUndo } from "@/features/feedback/undo-toast";
import { formatSnoozeTime } from "@/features/backlog/snooze-presets";
import {
  WorkItemIcon,
  resolveWorkItemIcon,
  useWorkItemIconData,
} from "@/features/backlog/work-item-icons";
import {
  BACKLOG_ITEM_ACTION_KEYS,
  BACKLOG_ITEM_ROW_KEYS,
  OPEN_BACKLOG_ITEM_ACTION,
  OPEN_PARENT_ACTION,
  handleItemKeyDown,
} from "@/lib/item-keys";
import { useLocalState } from "@/lib/local-hooks";
import { localStore } from "@/lib/local-store";
import { withEventAttribution } from "@/lib/wide-events";
import { ProjectIcon } from "@/lib/project-icons";
import {
  formatAriaKeyShortcuts,
  getShortcut,
  getShortcutPlatform,
  type ShortcutActionId,
} from "@/lib/shortcuts";
import { openModifiedSourceClick } from "@/lib/source-navigation";
import { updateSidebarLayout, useSidebarLayout } from "@/lib/sidebar-layout";
import { useHoverOrFocusWithin } from "@/lib/use-hover-or-focus-within";
import { useNow } from "@/lib/use-now";
import {
  getSharedTableDragOverlayTransform,
  getSharedTableStepOrder,
} from "@/lib/table-drag";
import { cn } from "@/lib/utils";
import { getOtherSourceStates } from "@/features/backlog/backlog-item-moves";

const SETTLED_PAGE_SIZE = 20;

type IconData = ReturnType<typeof useWorkItemIconData>;

/**
 * Drag lanes for the sidebar's two parts, pinned items and the rest. The
 * drag hook reads the lane from the part before "/", and allows drops within
 * a lane only, so a row never moves between them. Under Priority ordering
 * the rest is one block per level, keyed `others/<level>`.
 */
const PINNED_BLOCK = "pinned/items";
const OTHERS_BLOCK = "others/items";

/**
 * The Settle zone below the list while a row drags, like T3 Code's Settled
 * zone. Both lanes drop on it, and a drop settles the row as E does.
 */
const SETTLE_ZONE = "settle/zone";

/** A run of rows a drag moves within, and drops on as a whole. */
interface SidebarBlock {
  key: string;
  workItems: LocalWorkItem[];
  /**
   * Under Priority ordering, the level of the block's rows. A drag shows its
   * label, and a row dropped there takes the level.
   */
  level?: { priority: PriorityLevel | undefined };
  /**
   * Under the By project grouping, the project section the block sits in:
   * the project's id, or "none" for the items without one.
   */
  section?: string;
}

/** The section of the items without a project, under the By project grouping. */
const NO_PROJECT_SECTION = "none";

/** The blocks of each project section, in order, under the By project grouping. */
function groupSections(blocks: readonly SidebarBlock[]) {
  const sections: { section: string; blocks: SidebarBlock[] }[] = [];
  for (const block of blocks) {
    const last = sections.at(-1);
    if (last && last.section === block.section) last.blocks.push(block);
    else sections.push({ section: block.section!, blocks: [block] });
  }
  return sections;
}

/** What a section's items have left, for its header's subtotal. */
function sumRemainingMs(blocks: readonly SidebarBlock[]) {
  return blocks.reduce(
    (sum, block) =>
      sum +
      block.workItems.reduce(
        (blockSum, workItem) =>
          blockSum + Math.max(0, workItem.remainingEstimateHours ?? 0),
        0,
      ) *
        3_600_000,
    0,
  );
}

function isPriorityOrdering(
  sortMode: BacklogSortMode,
): sortMode is "priority_asc" | "priority_desc" {
  return sortMode === "priority_asc" || sortMode === "priority_desc";
}

/**
 * A row's place in a drag: "source" for the dragged row, which leaves its
 * slot while the preview follows the pointer, or the pixels a row moves to
 * make room where the dragged row would land.
 */
type RowDragState = "source" | number;

/** The class and style that draw a row's drag state. Rows move without transitions. */
function rowDragProps(dragState: RowDragState | undefined) {
  if (dragState === "source") return { className: "invisible" };
  return dragState
    ? { style: { transform: `translate3d(0, ${dragState}px, 0)` } }
    : {};
}

/**
 * The sidebar's blocks for the listed rows: pinned items, then the rest, or
 * under Priority ordering one block per level, empty levels included. Under
 * the By project grouping (`hasProject` given), each project's pinned items
 * and the rest are blocks of their own, each its own drag lane, so a row
 * never changes project by a drop, and the levels don't show.
 */
function getSidebarBlocks(
  listed: readonly LocalWorkItem[],
  sortMode: BacklogSortMode,
  hasProject?: (projectId: string) => boolean,
): SidebarBlock[] {
  if (hasProject) {
    return groupSidebarBacklogItemsByProject(listed, hasProject).flatMap(
      ({ projectId, pinned, others }) => {
        const section = projectId ?? NO_PROJECT_SECTION;
        // The lane is the key's part before "/", which an id must not end.
        const lane = encodeURIComponent(section);
        return [
          { key: `pinned~${lane}/items`, workItems: pinned, section },
          { key: `project~${lane}/items`, workItems: others, section },
        ].filter((block) => block.workItems.length > 0);
      },
    );
  }
  const { pinned, others } = splitSidebarBacklogItems(listed);
  const pinnedBlock = { key: PINNED_BLOCK, workItems: pinned };
  if (!isPriorityOrdering(sortMode)) {
    return [pinnedBlock, { key: OTHERS_BLOCK, workItems: others }];
  }
  return [
    pinnedBlock,
    ...groupSidebarBacklogItemsByLevel(others, sortMode).map(
      ({ priority, items }) => ({
        key: `others/${priority ?? "none"}`,
        workItems: items,
        level: { priority },
      }),
    ),
  ];
}

/**
 * The level a row dropped on `block` takes, or undefined when the drop keeps
 * its level: the block has no level, or holds the row already.
 */
function getDroppedLevel(block: SidebarBlock | undefined, itemId: string) {
  return block?.level && !block.workItems.some(({ _id }) => _id === itemId)
    ? block.level
    : undefined;
}

function findBlock(targets: readonly BacklogDropTarget[], itemId: string) {
  return targets.find((target) => target.itemIds.includes(itemId));
}

function offerReorderUndo(orderedIds: string[]) {
  offerUndo(localStore.reorderWorkItemsWithUndo(orderedIds), {
    title: "Backlog item reordered",
    subject: "backlog item",
  });
}

/** The list's reorder state that rows read when a key or a press asks. */
interface RowReorder {
  targets: readonly BacklogDropTarget[];
  canReorder: BacklogReorderPeer;
  drag: ReturnType<typeof useBacklogDrag>;
}

/**
 * What a row can do: actions, keys, navigation and reordering for one backlog
 * item. The rows are memoized, so this is one object for the life of the list
 * that reads the latest list, time and drag when a row asks.
 */
function useBacklogItemRow(
  state: LocalAppState,
  now: number,
  reorder: RowReorder,
  plugins: ReturnType<typeof useSourceToolPlugins>,
) {
  const navigate = useNavigate();
  const router = useRouter();
  const latest = useRef({ state, now, reorder, plugins });
  latest.current = { state, now, reorder, plugins };

  return useMemo(() => {
    // The item page remembers the page it was opened from, so Time or
    // Projects stays selected and its back link returns there.
    function from() {
      return getBacklogItemOriginFor(router.state.location);
    }

    function open(workItem: LocalWorkItem) {
      void navigate({
        to: "/backlog/$itemId",
        params: { itemId: workItem._id },
        search: { from: from() },
      });
    }

    function actionsFor(workItem: LocalWorkItem) {
      const { state, now, plugins } = latest.current;
      return getBacklogItemActions(
        workItem,
        readBacklogItemActionOptions(
          workItem,
          state,
          now,
          {
            settleOpensDialog: settleOpensDialog(workItem),
            otherSourceStateCount: getOtherSourceStates(workItem).length,
            handoffTools: getHandOffActionTools(),
            chooseHandoffTools: Boolean(getHandoffToolsChoiceNow()),
            handoffStarting: isHandoffStarting(workItem._id),
          },
          plugins,
        ),
      );
    }

    function run(
      workItem: LocalWorkItem,
      actionId: BacklogItemActionId,
      options?: { askToSettle?: boolean },
    ) {
      const action = actionsFor(workItem).find((item) => item.id === actionId);
      if (!action || action.disabledReason) return;

      // Edit and Add subitem open the editor on the item's page.
      runBacklogItemAction(
        workItem,
        actionId,
        (hosted) =>
          navigate({
            to: "/backlog/$itemId",
            params: { itemId: workItem._id },
            search: { action: hosted, from: from() },
          }),
        options,
      );
    }

    function canReorder(workItem: LocalWorkItem) {
      return latest.current.reorder.canReorder(workItem._id, workItem._id);
    }

    /**
     * Move up (-1) or Move down (1) among the item's peers in its block, with
     * Undo. A block holds one level under Priority ordering, or pinned rows
     * whose peers share the level, so a key never changes a priority.
     */
    function step(workItem: LocalWorkItem, direction: -1 | 1) {
      const { targets, canReorder } = latest.current.reorder;
      const block = findBlock(targets, workItem._id);
      const next =
        block &&
        getSharedTableStepOrder(
          block.itemIds.filter((id) => canReorder(id, workItem._id)),
          workItem._id,
          direction,
        );
      if (next) offerReorderUndo(next.order);
    }

    function pointerDown(
      workItem: LocalWorkItem,
      event: PointerEvent<HTMLElement>,
    ) {
      const { drag, targets } = latest.current.reorder;
      const key = findBlock(targets, workItem._id)?.key;
      if (!key || !drag.canDrag(workItem._id, key)) return;
      // The drag measures the block's rows. They are read here, once per
      // press, rather than tracked by a ref on every row of a long list.
      drag.rowRefs.current.clear();
      const block = event.currentTarget.closest("[data-reorder-block]");
      block
        ?.querySelectorAll<HTMLElement>("[data-backlog-item-id]")
        .forEach((row) =>
          drag.rowRefs.current.set(row.dataset.backlogItemId!, row),
        );
      drag.pointerDown(workItem._id, key, event);
    }

    /** False right after a drag, so its release does not open the row. */
    function clickAllowed() {
      return latest.current.reorder.drag.clickAllowed();
    }

    return {
      open,
      actionsFor,
      run,
      canReorder,
      step,
      pointerDown,
      clickAllowed,
    };
  }, [navigate, router]);
}

type RowApi = ReturnType<typeof useBacklogItemRow>;
type RowActionList = ReturnType<RowApi["actionsFor"]>;

const platform = getShortcutPlatform();

/**
 * A row's hover action: Start entry, Snooze… or Settle. It has no tooltip; the
 * icons are familiar and a tooltip on every hover would cover the list.
 * `label` is the accessible name and `shortcut` its key, as on `TooltipButton`.
 * It takes no Tab stop: the focused row's keys (S, B, E) do the same, so a
 * row is one stop and the page's work is a few Tabs away (usability testing,
 * 2026-11-06).
 */
function RowActionButton({
  label,
  shortcut,
  ...props
}: ComponentProps<"button"> & { label: string; shortcut?: ShortcutActionId }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      aria-keyshortcuts={
        shortcut
          ? formatAriaKeyShortcuts(getShortcut(shortcut), platform)
          : undefined
      }
      {...props}
    />
  );
}

/** Row icon buttons: hover only darkens the icon, with no background. */
const iconButton =
  "flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground";

/**
 * Hover and focus swap the type icon for the settle circle, which mounts only
 * while the row is `revealed`. Shift asks first.
 */
function LeadingIcon({
  workItem,
  iconData,
  rows,
  revealed,
}: {
  workItem: LocalWorkItem;
  iconData: IconData;
  rows: RowApi;
  revealed: boolean;
}) {
  return (
    <span
      className="relative flex size-4 shrink-0 items-center justify-center"
      onClick={(event) => event.stopPropagation()}
    >
      <span className="flex group-focus-within:hidden group-hover:hidden">
        <WorkItemIcon icon={resolveWorkItemIcon(workItem, iconData)} />
      </span>
      {revealed ? (
        <RowActionButton
          label="Settle"
          shortcut="item.settle"
          className="hidden size-4 rounded-full border-[1.5px] border-foreground/50 group-focus-within:flex group-hover:flex hover:border-foreground"
          onClick={(event) =>
            rows.run(workItem, "settle", { askToSettle: event.shiftKey })
          }
        />
      ) : null}
    </span>
  );
}

/**
 * Start entry, or Stop on the item whose entry is running. The Compact row
 * shows it among its hover actions; the Comfortable row shows it on its own,
 * centered at the row's end.
 */
function StartButton({
  workItem,
  actions,
  rows,
  className,
}: {
  workItem: LocalWorkItem;
  actions: RowActionList;
  rows: RowApi;
  className?: string;
}) {
  if (actions.some((action) => action.id === "stop-entry")) {
    return (
      <RowActionButton
        label="Stop"
        shortcut="entry.stop-or-start"
        className={cn(iconButton, className)}
        onClick={() => rows.run(workItem, "stop-entry")}
      >
        <StopIcon className="size-3.5" />
      </RowActionButton>
    );
  }

  const disabledReason = actions.find(
    (action) => action.id === "start-entry",
  )?.disabledReason;
  return (
    <RowActionButton
      label="Start entry"
      shortcut="entry.stop-or-start"
      aria-description={disabledReason}
      aria-disabled={Boolean(disabledReason)}
      className={cn(iconButton, "aria-disabled:opacity-50", className)}
      onClick={() => {
        if (!disabledReason) rows.run(workItem, "start-entry");
      }}
    >
      <PlayIcon className="size-3.5" />
    </RowActionButton>
  );
}

/**
 * Start entry (unless `showStart` is off), Snooze… and, with `showSettle`, a
 * labeled Settle button. They replace the row's end on hover and focus. Right-click
 * opens the full action set, so the rows have no "…" button.
 * `buttonClassName` resizes the icon buttons to fit the line they sit on.
 */
function RowActions({
  workItem,
  actions,
  rows,
  showStart = true,
  showSettle = false,
  buttonClassName,
  className,
}: {
  workItem: LocalWorkItem;
  actions: RowActionList;
  rows: RowApi;
  showStart?: boolean;
  showSettle?: boolean;
  buttonClassName?: string;
  className?: string;
}) {
  return (
    <div
      className={cn("items-center gap-0.5", className)}
      onClick={(event) => event.stopPropagation()}
    >
      {showStart ? (
        <StartButton
          workItem={workItem}
          actions={actions}
          rows={rows}
          className={buttonClassName}
        />
      ) : null}
      <RowActionButton
        label="Snooze…"
        shortcut="item.snooze"
        className={cn(iconButton, buttonClassName)}
        onClick={() => rows.run(workItem, "snooze")}
      >
        <SnoozeIcon className="size-3.5" />
      </RowActionButton>
      {showSettle ? (
        <RowActionButton
          label="Settle"
          shortcut="item.settle"
          className="flex h-5 shrink-0 items-center gap-1 rounded-sm px-1 text-xs text-muted-foreground hover:text-foreground"
          onClick={(event) =>
            rows.run(workItem, "settle", { askToSettle: event.shiftKey })
          }
        >
          <SettleIcon className="size-3.5" />
          Settle
        </RowActionButton>
      ) : null}
    </div>
  );
}

function Markers({
  workItem,
  isRunning,
  isReturned,
}: {
  workItem: LocalWorkItem;
  isRunning: boolean;
  isReturned: boolean;
}) {
  return (
    <>
      {workItem.pinnedAt !== undefined ? (
        <PinIcon
          className="size-3.5 shrink-0 text-muted-foreground"
          role="img"
          aria-label="Pinned"
        />
      ) : null}
      {isRunning ? (
        <span
          className="relative flex size-2 shrink-0"
          role="img"
          aria-label="Running entry"
        >
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-[var(--success)] opacity-60 motion-reduce:hidden" />
          <span className="relative inline-flex size-2 rounded-full bg-[var(--success)]" />
        </span>
      ) : null}
      {isReturned ? (
        <TooltipButton
          label="Returned. Click to clear"
          aria-label={`Clear the returned mark on ${workItem.title}`}
          className="flex size-4 shrink-0 items-center justify-center"
          onClick={(event) => {
            event.stopPropagation();
            localStore.markWorkItemOpened(workItem._id);
          }}
        >
          <span className="size-2 rounded-full bg-foreground" />
        </TooltipButton>
      ) : null}
    </>
  );
}

interface ItemRowProps {
  workItem: LocalWorkItem;
  /** The subitem's parent, when it is in the workspace. */
  parent?: LocalWorkItem;
  /**
   * Its subitems at every depth, which its Delete label counts: a prop, so the
   * memoized row draws its menu again when the count changes.
   */
  subitemCount: number;
  /**
   * The tool its Open in names, a prop for the same reason: the menu names
   * it again once the plugins are known.
   */
  sourceToolName: string;
  project?: LocalProject;
  workflowState?: LocalWorkflowState;
  /** How full the state's mark is drawn, from `getWorkflowStateFills`. */
  workflowStateFill?: number;
  isActive: boolean;
  isRunning: boolean;
  isReturned: boolean;
  iconData: IconData;
  rows: RowApi;
  /**
   * The row's part in a drag: hidden while dragged, or moved to make room.
   * Only the rows involved change, so the other rows stay memoized.
   */
  dragState?: RowDragState;
  /**
   * Under the By project grouping the section names the project, so a
   * Comfortable row's second line shows the workflow state's name instead.
   */
  inProjectSection?: boolean;
}

/**
 * Click, modified click, keys, drag and the context menu, shared by the item
 * rows. Under Custom and Priority ordering, dragging a row or Alt+Up and
 * Alt+Down move it.
 */
function useItemRowHandlers({ workItem, parent, rows }: ItemRowProps) {
  const actions = rows.actionsFor(workItem);
  return {
    actions,
    onClick: (event: MouseEvent<HTMLElement>) => {
      if (!rows.clickAllowed()) return;
      if (!openModifiedSourceClick(event, workItem.sourceUrl))
        rows.open(workItem);
    },
    onPointerDown: (event: PointerEvent<HTMLElement>) =>
      rows.pointerDown(workItem, event),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) =>
      handleItemKeyDown(event, {
        actions: [
          ...actions,
          OPEN_BACKLOG_ITEM_ACTION,
          ...(parent ? [OPEN_PARENT_ACTION] : []),
        ],
        keys: BACKLOG_ITEM_ROW_KEYS,
        onAction: (actionId, { shortcutId }) => {
          if (actionId === "open") rows.open(workItem);
          else if (actionId === "open-parent") {
            if (parent) rows.open(parent);
          } else
            rows.run(workItem, actionId, {
              askToSettle: shortcutId === "item.settle-ask",
            });
        },
        onReorder: rows.canReorder(workItem)
          ? (direction) => rows.step(workItem, direction)
          : undefined,
      }),
  };
}

/**
 * The arrow at the end of a subitem's state line. It opens the parent and its
 * tooltip names it. Like the other hover controls, the button and its tooltip
 * mount only while the row is `revealed`; until then it is a plain icon.
 */
function ParentLink({
  parent,
  rows,
  revealed,
}: {
  parent: LocalWorkItem;
  rows: RowApi;
  revealed: boolean;
}) {
  // The parent's name, not a bare arrow, so the mark says what it links to
  // (council round 12). The row gives it only the space left over, so the
  // name gives way first and the project or state never truncates for it.
  const className =
    "flex min-w-0 max-w-full items-center gap-1 rounded-sm text-[var(--text-tertiary)]";
  const icon = (
    <>
      <ParentIcon aria-hidden className="size-3 shrink-0" />
      <span className="min-w-0 truncate">{parent.title}</span>
    </>
  );
  if (!revealed) {
    return <span className={className}>{icon}</span>;
  }
  return (
    <TooltipButton
      label={parent.title}
      shortcut="item.open-parent"
      aria-label={`Open parent: ${parent.title}`}
      // No Tab stop, like the row's other hover controls. Shift+Enter on the
      // focused row is its keyboard route.
      tabIndex={-1}
      className={cn(className, "hover:text-foreground")}
      onClick={(event) => {
        event.stopPropagation();
        rows.open(parent);
      }}
    >
      {icon}
    </TooltipButton>
  );
}

/**
 * The Comfortable row, a ledger line: the workflow state's glyph leads, then
 * the title with the markers and the remaining estimate in one mono column at
 * the end, and under the title the project's icon and name, then an arrow to
 * the parent on a subitem. Rows are ruled by hairlines, edge to edge, with no
 * card. Hover and focus show Start entry, Snooze… and Settle at the end of
 * the project line, so the title and the estimate stay in view. Like the
 * compact row, it re-renders for its own props only and mounts its hover
 * controls while hovered or focused.
 */
const ComfortableItemRow = memo(function ComfortableItemRow(
  props: ItemRowProps,
) {
  const { workItem, parent, project, workflowState, isActive, rows } = props;
  const remainingHours = workItem.remainingEstimateHours;
  const { actions, onClick, onPointerDown, onKeyDown } =
    useItemRowHandlers(props);
  const reveal = useHoverOrFocusWithin();
  const drag = rowDragProps(props.dragState);

  return (
    <ObjectContextMenu
      actions={actions}
      keys={BACKLOG_ITEM_ACTION_KEYS}
      onAction={(actionId) => rows.run(workItem, actionId)}
      render={
        <div
          role="link"
          tabIndex={0}
          data-focus-column="0"
          data-backlog-item-id={workItem._id}
          aria-current={isActive ? "page" : undefined}
          {...reveal.props}
          className={cn(
            // -mx-2 and px-4 run the row and its hairline to the sidebar's
            // edges, past the list's own padding.
            "group relative -mx-2 flex h-14 shrink-0 cursor-pointer items-start gap-2 border-b border-[var(--border-row)] px-4 pt-[9px] outline-none hover:bg-foreground/[0.04] focus-visible:bg-foreground/[0.04] focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
            isActive && "bg-foreground/[0.07]",
            drag.className,
          )}
          style={drag.style}
          onClick={onClick}
          onPointerDown={onPointerDown}
          onKeyDown={onKeyDown}
        />
      }
    >
      {/* The state's glyph, on the title's line. An item without a state
          keeps the slot, so every title starts at the same edge. */}
      <span className="flex h-5 w-3.5 shrink-0 items-center">
        {workflowState ? (
          <span
            role="img"
            aria-label={workflowState.name}
            title={workflowState.name}
            className="backlog-state-dot"
            style={stateDotStyle(workflowState.color, props.workflowStateFill)}
          />
        ) : null}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex h-5 min-w-0 items-center gap-2">
          <span
            data-row-title
            className={cn(
              "min-w-0 flex-1 truncate text-sm leading-5 font-medium",
              props.isReturned && "font-semibold",
            )}
          >
            {workItem.title}
          </span>
          {/* A sync conflict stays in view on hover, so it can be clicked. */}
          {hasWorkItemSyncIssue(workItem) ? (
            <SyncConflictButton item={workItem} />
          ) : null}
          <span className="flex shrink-0 items-center gap-1.5">
            <Markers
              workItem={workItem}
              isRunning={props.isRunning}
              isReturned={props.isReturned}
            />
            {remainingHours !== undefined ? (
              <Value>{formatCompactDuration(remainingHours * 3_600_000)}</Value>
            ) : null}
          </span>
        </span>
        <span className="flex h-5 min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {props.inProjectSection ? (
            workflowState ? (
              <span className="max-w-[60%] min-w-0 shrink truncate">
                {workflowState.name}
              </span>
            ) : null
          ) : (
            <>
              {project ? (
                <ProjectIcon
                  icon={project.icon}
                  color={project.color}
                  className="ajour-sidebar-icon shrink-0"
                />
              ) : null}
              {/* The parent's name gives way first; under the hover actions
                  the project's name gives way too, so they stay in the row. */}
              <span className="max-w-[60%] min-w-0 shrink truncate">
                {project ? getLocalProjectDisplayName(project) : "No project"}
              </span>
            </>
          )}
          {parent ? (
            // The space left over, never less than the arrow, so the link
            // stays in reach beside the hover actions. Empty space in it
            // still opens the row.
            <span className="flex min-w-3 flex-1 basis-0">
              <ParentLink
                parent={parent}
                rows={rows}
                revealed={reveal.active}
              />
            </span>
          ) : null}
          {reveal.active ? (
            <RowActions
              workItem={workItem}
              actions={actions}
              rows={rows}
              showSettle
              buttonClassName="size-5"
              className="ml-auto hidden shrink-0 group-focus-within:flex group-hover:flex"
            />
          ) : null}
        </span>
      </span>
    </ObjectContextMenu>
  );
});

/**
 * The Compact row, one line: the type icon, the title, then the markers. A
 * subitem shows its parent after its title. A row re-renders for its own
 * props only, and its hover controls mount while it is hovered or focused: a
 * set of action buttons for every row is most of the cost of a long list.
 */
const BacklogItemRow = memo(function BacklogItemRow(props: ItemRowProps) {
  const { workItem, parent, isActive, iconData, rows } = props;
  const parentTitle = parent?.title;
  const { actions, onClick, onPointerDown, onKeyDown } =
    useItemRowHandlers(props);
  const reveal = useHoverOrFocusWithin();
  const drag = rowDragProps(props.dragState);

  return (
    <ObjectContextMenu
      actions={actions}
      keys={BACKLOG_ITEM_ACTION_KEYS}
      onAction={(actionId) => rows.run(workItem, actionId)}
      render={
        <div
          role="link"
          tabIndex={0}
          data-focus-column="0"
          data-backlog-item-id={workItem._id}
          aria-current={isActive ? "page" : undefined}
          {...reveal.props}
          className={cn(
            "group flex h-[26px] shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 text-sm outline-none hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring",
            isActive && "bg-foreground/[0.07]",
            drag.className,
          )}
          style={drag.style}
          onClick={onClick}
          onPointerDown={onPointerDown}
          onKeyDown={onKeyDown}
        />
      }
    >
      <LeadingIcon
        workItem={workItem}
        iconData={iconData}
        rows={rows}
        revealed={reveal.active}
      />
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          props.isReturned && "font-semibold",
        )}
      >
        <span data-row-title>{workItem.title}</span>
        {parentTitle ? (
          <span className="font-normal text-muted-foreground">
            {" "}
            · {parentTitle}
          </span>
        ) : null}
      </span>
      {/* A sync conflict stays in view on hover, so it can be clicked. */}
      {hasWorkItemSyncIssue(workItem) ? (
        <SyncConflictButton item={workItem} />
      ) : null}
      <span className="flex shrink-0 items-center gap-1.5 group-focus-within:hidden group-hover:hidden">
        <Markers
          workItem={workItem}
          isRunning={props.isRunning}
          isReturned={props.isReturned}
        />
      </span>
      {reveal.active ? (
        <RowActions
          workItem={workItem}
          actions={actions}
          rows={rows}
          className="hidden group-focus-within:flex group-hover:flex"
        />
      ) : null}
    </ObjectContextMenu>
  );
});

/**
 * A priority level's label above its rows, shown while a row drags under
 * Priority ordering, like T3 Code's sections. The level under the pointer,
 * where the row would land, takes the accent. It moves with the rows, by
 * `shift` pixels, when the dragged row leaves or enters the rows above it.
 */
function LevelLabel({
  label,
  active,
  shift,
}: {
  label: string;
  active: boolean;
  shift?: number;
}) {
  return (
    <div
      data-level-label
      data-active={active || undefined}
      className={cn(
        "flex h-6 shrink-0 items-center gap-2 px-2 text-xs font-medium text-muted-foreground",
        active && "text-primary",
      )}
      style={shift ? { transform: `translate3d(0, ${shift}px, 0)` } : undefined}
    >
      {label}
      <span className={cn("h-px flex-1 bg-border", active && "bg-primary")} />
    </div>
  );
}

/**
 * A project's section header under the By project grouping, ruled like a
 * ledger subtotal: the project's icon and name, then the section's remaining
 * estimate in the rows' estimate column. Clicking it collapses the section;
 * its chevron shows on hover and focus, and stays while collapsed.
 */
function SidebarProjectHeader({
  project,
  label,
  remainingMs,
  open,
  onToggle,
}: {
  project?: LocalProject;
  label: string;
  remainingMs: number;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="group/section -mx-2 flex h-[38px] shrink-0 items-end gap-1.5 border-b border-border px-4 pb-2 text-left text-xs font-medium outline-none hover:bg-foreground/[0.03] focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {project ? (
        <ProjectIcon
          icon={project.icon}
          color={project.color}
          className="ajour-sidebar-icon mb-px shrink-0"
        />
      ) : null}
      <span className="min-w-0 truncate">{label}</span>
      <ChevronDown
        aria-hidden
        className={cn(
          "mb-px size-3.5 shrink-0 text-muted-foreground",
          open
            ? "opacity-0 group-hover/section:opacity-100 group-focus-visible/section:opacity-100"
            : "-rotate-90",
        )}
      />
      {remainingMs > 0 ? (
        <Value className="ml-auto">{formatCompactDuration(remainingMs)}</Value>
      ) : null}
    </button>
  );
}

/** A collapsible section label: "Backlog 11", "Snoozed 3", "Settled". */
export function SidebarSectionHeader({
  label,
  count,
  open,
  onToggle,
}: {
  label: string;
  count?: number;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="flex w-full shrink-0 items-center gap-1 rounded-md px-2 pt-3 pb-1 text-left text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
    >
      <ChevronDown
        className={cn(
          "size-3.5 transition-transform motion-reduce:transition-none",
          !open && "-rotate-90",
        )}
      />
      {label}
      {count !== undefined ? (
        <span className="font-normal tabular-nums">{count}</span>
      ) : null}
    </button>
  );
}

const OffListRow = memo(function OffListRow({
  workItem,
  detail,
  restoreLabel,
  restoreAction,
  iconData,
  rows,
}: {
  workItem: LocalWorkItem;
  detail?: string;
  restoreLabel: string;
  restoreAction: BacklogItemActionId;
  iconData: IconData;
  rows: RowApi;
}) {
  const reveal = useHoverOrFocusWithin();

  return (
    <div
      role="link"
      tabIndex={0}
      data-focus-column="0"
      data-backlog-item-id={workItem._id}
      className="group flex h-7 shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 text-sm text-muted-foreground outline-none hover:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring"
      {...reveal.props}
      onClick={(event) => {
        if (!openModifiedSourceClick(event, workItem.sourceUrl))
          rows.open(workItem);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target === event.currentTarget) {
          rows.open(workItem);
        }
      }}
    >
      <WorkItemIcon
        icon={resolveWorkItemIcon(workItem, iconData)}
        className="opacity-70"
      />
      <span data-row-title className="min-w-0 flex-1 truncate">
        {workItem.title}
      </span>
      {/* A sync conflict stays in view on hover, so it can be clicked. */}
      {hasWorkItemSyncIssue(workItem) ? (
        <SyncConflictButton item={workItem} />
      ) : null}
      {detail ? (
        <span className="shrink-0 text-xs group-focus-within:hidden group-hover:hidden">
          {detail}
        </span>
      ) : null}
      {reveal.active ? (
        <span
          className="hidden group-focus-within:flex group-hover:flex"
          onClick={(event) => event.stopPropagation()}
        >
          <TooltipButton
            label={restoreLabel}
            className={iconButton}
            onClick={() => rows.run(workItem, restoreAction)}
          >
            <UndoIcon className="size-3.5" />
          </TooltipButton>
        </span>
      ) : null}
    </div>
  );
});

/**
 * The work list in the expanded app sidebar, from "Backlog sidebar" in
 * docs/agents/ux-spec.md: the active items in the Backlog page's order with no
 * header, pinned items first, `children` (the Needs you and Pull requests
 * sections), then
 * the collapsible Snoozed and Settled sections. Every section keeps only the
 * rows `matcher` accepts, and its count follows. Empty sections are not shown.
 * While a row drags, the Settle zone shows below the list.
 */
export function SidebarBacklogList({
  pathname,
  matcher,
  children,
}: {
  pathname: string;
  matcher: SidebarMatcher;
  children?: ReactNode;
}) {
  const state = useLocalState();
  const now = useNow();
  const layout = useSidebarLayout();
  const iconData = useWorkItemIconData(state.projects);
  const [settledShown, setSettledShown] = useState(SETTLED_PAGE_SIZE);
  const listRef = useRef<HTMLDivElement>(null);
  const activeItemId = pathname.startsWith("/backlog/")
    ? decodeURIComponent(pathname.slice("/backlog/".length))
    : undefined;
  const runningWorkItemId = state.timers[0]?.workItemId;
  // A spec's whole tree joins Backlog, whoever has its items (ADR 0036); the
  // list and Snoozed keep to the user's own work, as Backlog's everyday
  // groupings do (#1154). Settled keeps every item the user settled.
  const isUsers = useIsUsersWork();

  const { listed, snoozed, settled } = useMemo(() => {
    return {
      listed: selectSidebarBacklogItems(state, now).filter(
        (workItem) => isUsers(workItem) && matcher.workItem(workItem),
      ),
      snoozed: state.workItems
        .filter(
          (workItem) =>
            isBacklogItemSnoozed(workItem, now) &&
            isUsers(workItem) &&
            matcher.workItem(workItem),
        )
        .sort((left, right) => left.snoozedUntil! - right.snoozedUntil!),
      // Subitems settled along with their parent show on the parent's page.
      settled: state.workItems
        .filter(
          (workItem) =>
            workItem.status === "settled" &&
            !workItem.settledWithParentId &&
            matcher.workItem(workItem),
        )
        .sort((left, right) => (right.settledAt ?? 0) - (left.settledAt ?? 0)),
    };
  }, [state, now, matcher, isUsers]);

  const sortMode = state.backlogSortMode;
  const grouped = layout.grouping === "project";
  // Apart from the list above so the clock does not rebuild them every minute.
  const projectById = useMemo(
    () => new Map(state.projects.map((project) => [project._id, project])),
    [state.projects],
  );
  const hasProject = useMemo(
    () =>
      grouped ? (projectId: string) => projectById.has(projectId) : undefined,
    [grouped, projectById],
  );
  const blocks = useMemo(
    () => getSidebarBlocks(listed, sortMode, hasProject),
    [listed, sortMode, hasProject],
  );
  const targets = useMemo(
    (): BacklogDropTarget[] => [
      ...blocks.map((block) => ({
        key: block.key,
        itemIds: block.workItems.map((workItem) => workItem._id),
      })),
      { key: SETTLE_ZONE, itemIds: [], anyLane: true },
    ],
    [blocks],
  );
  // Keyed on the work items, not the list, so the clock's tick that rebuilds
  // the list does not cancel a drag in progress.
  const workItemById = useMemo(
    () => new Map(state.workItems.map((workItem) => [workItem._id, workItem])),
    [state.workItems],
  );
  // Custom moves top-level items. Priority moves an item among its level's
  // items, subitems included. A row dropped among another level's rows takes
  // that level, so it moves among them; a pinned row keeps its level, and so
  // does every row under the By project grouping, which shows no levels.
  const canReorder = useCallback(
    (itemId: string, draggedId: string) => {
      const workItem = workItemById.get(itemId);
      const dragged = workItemById.get(draggedId);
      if (!workItem || !dragged) return false;
      const landed =
        isPriorityOrdering(sortMode) &&
        dragged.pinnedAt === undefined &&
        !grouped
          ? { ...dragged, priority: workItem.priority }
          : dragged;
      return isBacklogReorderPeer(sortMode, landed, workItem);
    },
    [sortMode, workItemById, grouped],
  );
  const drag = useBacklogDrag({
    targets,
    canReorder,
    disabled: sortMode !== "custom" && !isPriorityOrdering(sortMode),
    // A synced item whose source has a priority can't take No priority.
    accepts: (itemId, key) => {
      const level = blocks.find((block) => block.key === key)?.level;
      const workItem = workItemById.get(itemId);
      return (
        !level ||
        !workItem ||
        getPriorityRefusal(workItem, level.priority) === undefined
      );
    },
    // The level labels push the rows down as the drag starts. The By project
    // grouping shows none.
    holdOrigin: !grouped,
    // The labels move with the gap, and the levels with them. Read at a
    // pointer move, from the shifts this render draws below.
    targetShift: (key) => shifts.targets.get(key) ?? 0,
    // A long list scrolls under the Settle zone below it.
    viewport: listRef,
    onDrop: (itemId, key, order, { shiftKey }) => {
      const workItem = workItemById.get(itemId);
      if (workItem && key === SETTLE_ZONE) {
        // The settle dialog, the subitem prompt and the Undo toast follow
        // the item's Settle action, as with E, and Shift asks first, as
        // Shift+E does.
        withEventAttribution({ surface: "drag" }, () =>
          rows.run(workItem, "settle", { askToSettle: shiftKey }),
        );
        return;
      }
      const block = blocks.find((candidate) => candidate.key === key);
      if (!workItem || !block) return;
      withEventAttribution({ surface: "drag" }, () => {
        const level = getDroppedLevel(block, itemId);
        if (!level) {
          if (order) offerReorderUndo(order);
          return;
        }
        // Another level: one Undo puts back both the level and the place.
        const { priority } = level;
        patchBacklogItemWithUndo(
          workItem,
          { priority },
          `Priority changed to ${getPriorityLevelName(priority)}`,
          order ?? undefined,
        );
      });
    },
  });
  const dragging = drag.drag;
  // The rows, and under Priority ordering the level labels, make room where
  // the dragged row would land, as the list would read after the drop: a
  // subitem whose parent is pinned or filtered out stays at its parent's
  // place, and pinned rows of other levels keep theirs. Computed once per
  // drop place, not per move.
  const dragItemId = dragging?.itemId;
  const dragOriginKey = dragging?.originKey;
  const dragTargetKey = dragging?.targetKey;
  const dragIndex = dragging?.index;
  const shifts = useMemo(() => {
    if (dragItemId === undefined || dragOriginKey === undefined)
      return { rows: new Map<string, number>(), targets: new Map() };
    const landRows = (key: string, order: string[]) => {
      const level = getDroppedLevel(
        blocks.find((block) => block.key === key),
        dragItemId,
      );
      // A drop in another level gives the row that level, then its place.
      const dropped = level
        ? patchBacklogItem(
            state,
            dragItemId,
            { priority: level.priority },
            { now, writesToSource: false },
          )
        : state;
      return (
        getSidebarBlocks(
          selectSidebarBacklogItemsAfterReorder(dropped, now, order).filter(
            (workItem) => isUsers(workItem) && matcher.workItem(workItem),
          ),
          sortMode,
          hasProject,
        )
          .find((block) => block.key === key)
          ?.workItems.map((workItem) => workItem._id) ?? []
      );
    };
    return getBacklogDragShifts(
      {
        itemId: dragItemId,
        originKey: dragOriginKey,
        targetKey: dragTargetKey ?? null,
        index: dragIndex ?? 0,
      },
      targets,
      canReorder,
      landRows,
    );
  }, [
    dragItemId,
    dragOriginKey,
    dragTargetKey,
    dragIndex,
    blocks,
    targets,
    canReorder,
    state,
    now,
    matcher,
    isUsers,
    sortMode,
    hasProject,
  ]);
  const rowDragState = (itemId: string): RowDragState | undefined => {
    if (!dragging) return undefined;
    if (itemId === dragging.itemId) return "source";
    const shift = shifts.rows.get(itemId);
    return shift ? shift * dragging.height : undefined;
  };
  // Level labels show while a row of the levels drags, not a pinned one.
  const showLevels = Boolean(
    dragging && dragging.originKey !== PINNED_BLOCK && !grouped,
  );
  const plugins = useSourceToolPlugins();
  const rows = useBacklogItemRow(
    state,
    now,
    { targets, canReorder, drag },
    plugins,
  );

  const workflowStateById = useMemo(
    () => new Map(state.workflowStates.map((status) => [status._id, status])),
    [state.workflowStates],
  );
  const workflowStateFills = useMemo(
    () => getWorkflowStateFills(state.workflowStates),
    [state.workflowStates],
  );

  const parentOf = (workItem: LocalWorkItem) =>
    getParentWorkItem(workItem, state.workItems);
  const rowProps = (workItem: LocalWorkItem): ItemRowProps => ({
    workItem,
    parent: parentOf(workItem),
    // One pass counts every row's subitems per work item list.
    subitemCount: getWorkItemHierarchy(state.workItems).descendantCountOf(
      workItem,
    ),
    sourceToolName: getSourceToolName(workItem, plugins),
    project: workItem.projectId
      ? projectById.get(workItem.projectId)
      : undefined,
    workflowState: workItem.workflowStateId
      ? workflowStateById.get(workItem.workflowStateId)
      : undefined,
    workflowStateFill: workItem.workflowStateId
      ? workflowStateFills.get(workItem.workflowStateId)
      : undefined,
    isActive: activeItemId === workItem._id,
    isRunning: runningWorkItemId === workItem._id,
    isReturned: isBacklogItemReturned(workItem, now),
    iconData,
    rows,
    inProjectSection: grouped,
  });
  const ItemRow =
    layout.density === "comfortable" ? ComfortableItemRow : BacklogItemRow;
  const draggedItem = dragging && workItemById.get(dragging.itemId);

  /** A drag lane: blocks a row moves within, under one `data-reorder-block`. */
  const renderLane = (lane: SidebarBlock[]) => (
    <div
      key={lane[0]?.key ?? "empty"}
      data-reorder-block
      className="flex flex-col"
    >
      {lane.map((block) => (
        <div
          key={block.key}
          ref={(element) => {
            if (element) drag.groupRefs.current.set(block.key, element);
            else drag.groupRefs.current.delete(block.key);
          }}
          data-drop-target={block.key}
          className="flex flex-col"
        >
          {showLevels && block.level ? (
            <LevelLabel
              label={getPriorityLevelName(block.level.priority)}
              active={dragging?.targetKey === block.key}
              shift={
                (shifts.targets.get(block.key) ?? 0) * (dragging?.height ?? 0)
              }
            />
          ) : null}
          {block.workItems.map((workItem) => (
            <ItemRow
              key={workItem._id}
              {...rowProps(workItem)}
              dragState={rowDragState(workItem._id)}
            />
          ))}
        </div>
      ))}
    </div>
  );

  let settledRows: ReactNode = null;
  if (layout.settledOpen) {
    settledRows = (
      <>
        {settled.slice(0, settledShown).map((workItem) => (
          <OffListRow
            key={workItem._id}
            workItem={workItem}
            detail={
              layout.density === "comfortable"
                ? workItem.sourceStatusLabel
                : undefined
            }
            restoreLabel="Unsettle"
            restoreAction="unsettle"
            iconData={iconData}
            rows={rows}
          />
        ))}
        {settled.length > settledShown ? (
          <button
            type="button"
            className="px-2 py-1 text-left text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setSettledShown(settledShown + SETTLED_PAGE_SIZE)}
          >
            Show more
          </button>
        ) : null}
      </>
    );
  }

  return (
    <>
      <div
        ref={listRef}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-2 scrollbar-on-hover"
        aria-label="Backlog items"
        data-focus-scope
      >
        {/*
        The backlog items have no header, like T3 Code's thread list. Pinned
        items and the rest are separate lanes, so a drag stays in its own.
        Under Priority ordering the rest is one block per level. Under the
        By project grouping, each project is a section with a header, and its
        pinned items and the rest are lanes of their own.
      */}
        <div className={cn("flex shrink-0 flex-col", !grouped && "pt-2")}>
          {grouped
            ? groupSections(blocks).map(({ section, blocks: lanes }) => {
                const project = projectById.get(section);
                const label = project
                  ? getLocalProjectDisplayName(project)
                  : "No project";
                const open = !layout.collapsedProjects.includes(section);
                return (
                  <section
                    key={section}
                    aria-label={label}
                    data-project-section=""
                    className="flex flex-col"
                  >
                    <SidebarProjectHeader
                      project={project}
                      label={label}
                      remainingMs={sumRemainingMs(lanes)}
                      open={open}
                      onToggle={() =>
                        updateSidebarLayout({
                          collapsedProjects: open
                            ? [...layout.collapsedProjects, section]
                            : layout.collapsedProjects.filter(
                                (collapsed) => collapsed !== section,
                              ),
                        })
                      }
                    />
                    {open ? lanes.map((block) => renderLane([block])) : null}
                  </section>
                );
              })
            : [
                blocks.filter((block) => block.key === PINNED_BLOCK),
                blocks.filter((block) => block.key !== PINNED_BLOCK),
              ].map(renderLane)}
          {listed.length === 0 ? (
            <p className="px-2 pt-1 pb-1 text-xs text-muted-foreground">
              {matcher.active ? "No matching items." : "Nothing on your plate."}
            </p>
          ) : null}
        </div>

        {children}

        {/* A section with nothing in it is not shown. */}
        {snoozed.length > 0 ? (
          <>
            <SidebarSectionHeader
              label="Snoozed"
              count={snoozed.length}
              open={layout.snoozedOpen}
              onToggle={() =>
                updateSidebarLayout({ snoozedOpen: !layout.snoozedOpen })
              }
            />
            {layout.snoozedOpen
              ? snoozed.map((workItem) => (
                  <OffListRow
                    key={workItem._id}
                    workItem={workItem}
                    detail={formatSnoozeTime(workItem.snoozedUntil!, now)}
                    restoreLabel="Unsnooze"
                    restoreAction="unsnooze"
                    iconData={iconData}
                    rows={rows}
                  />
                ))
              : null}
          </>
        ) : null}

        {settled.length > 0 ? (
          <>
            <SidebarSectionHeader
              label="Settled"
              // Unfiltered, the count would be every settled item ever.
              count={matcher.active ? settled.length : undefined}
              open={layout.settledOpen}
              onToggle={() =>
                updateSidebarLayout({ settledOpen: !layout.settledOpen })
              }
            />
            {settledRows}
          </>
        ) : null}

        <BacklogItemHoverCard
          container={listRef}
          state={state}
          now={now}
          iconData={iconData}
        />

        {/*
        The dragged row itself follows the pointer, as the list shows it. It
        is inert: the row in the list stays the one to focus and click.
      */}
        {dragging && draggedItem ? (
          <div
            className="sidebar-drag-preview"
            inert
            style={{
              width: dragging.width,
              transform: getSharedTableDragOverlayTransform({
                originLeft: dragging.originLeft,
                minTop: 0,
                pointerY: dragging.y,
                offsetY: dragging.offsetY,
              }),
            }}
          >
            <ItemRow {...rowProps(draggedItem)} />
          </div>
        ) : null}
      </div>

      {/*
      Below the list, not in it, so it is in reach without scrolling, and the
      list shrinks from the bottom instead of moving its rows.
    */}
      {dragging ? (
        <div
          ref={(element) => {
            if (element) drag.groupRefs.current.set(SETTLE_ZONE, element);
            else drag.groupRefs.current.delete(SETTLE_ZONE);
          }}
          data-drop-target={SETTLE_ZONE}
          data-active={dragging.targetKey === SETTLE_ZONE || undefined}
          className={cn(
            "mx-2 mb-2 flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-md border border-dashed border-border text-sm text-muted-foreground",
            dragging.targetKey === SETTLE_ZONE &&
              "border-primary bg-primary/5 text-primary",
          )}
        >
          <SettleIcon className="size-3.5" />
          Settle
        </div>
      ) : null}
    </>
  );
}
