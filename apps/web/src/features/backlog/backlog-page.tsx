import { useBacklogRefreshOnOpen } from "./use-backlog-refresh-on-open";
import {
  EMPTY_ENTRY_SELECTION,
  selectEntryOnClick,
  type EntrySelection,
} from "@/domain/time/entry-selection";
import {
  useNewBacklogItemPageHost,
  type NewBacklogItemPreset,
} from "@/features/backlog/new-backlog-item-dialog";
import {
  isUnmappedRising,
  readUnmappedSeen,
  writeUnmappedSeen,
} from "@/lib/backlog-unmapped-seen";
import { getWorkflowStateFills } from "@/domain/backlog/workflow-state-fill";
import { stateDotStyle } from "@/features/backlog/state-dot";
import { BacklogRefresh } from "./backlog-refresh";
import { BacklogSearch } from "./backlog-search";
import { offerToShowHiddenNewItem } from "./hidden-new-item";
import { createWorkItemSearch } from "@/domain/backlog/work-item-search";
import { useBacklogSearch } from "@/lib/backlog-search";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { setOpenDraftGuard } from "@/lib/open-draft";
import {
  RiAddLine,
  RiErrorWarningLine,
  RiArrowDownSLine,
  RiArrowRightSLine,
} from "@remixicon/react";
import { useNavigate } from "@tanstack/react-router";
import {
  SettingsLink,
  useOpenSettings,
} from "@/features/settings/settings-link";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { SidePanel } from "@/components/side-panel";
import { TooltipButton } from "@/components/tooltip-button";
import {
  getBacklogSurfaceActions,
  BacklogItemSurface,
  patchBacklogItemWithUndo,
} from "@/features/backlog/backlog-item-surface";
import {
  BacklogDisplay,
  BacklogFilters,
  BacklogLayoutToggle,
} from "@/features/backlog/backlog-display";
import { BacklogShelf } from "@/features/backlog/backlog-shelf";
import { BacklogPeek } from "@/features/backlog/backlog-peek";
import {
  captureReturnNotice,
  type BacklogItemReturnNotice,
} from "@/features/backlog/backlog-item-notice";
import {
  BacklogItemEditorForm,
  type BacklogItemEditorFormHandle,
} from "@/features/backlog/backlog-item-editor-form";
import {
  createBacklogTaskEditorSeed,
  type BacklogTaskEditorFields,
  type BacklogTaskEditorTarget,
} from "@/features/backlog/backlog-task-editor";
import { useWorkItemIconData } from "@/features/backlog/work-item-icons";
import {
  GroupFoldButton,
  hasSpecMove,
  SpecHeading,
  SpecProgressHint,
  TurnOnProcessNotice,
} from "@/features/backlog/backlog-spec-group";
import { useProcessReading } from "@/features/backlog/use-process-reading";
import { useWaitingSince } from "@/lib/needs-you-since";
import { useNeedYouReasonLines } from "@/features/backlog/needs-you-reasons";
import { needYouRowLine, orderByWait } from "@/domain/backlog/needs-you";
import { useHandoffMarks } from "@/lib/handoffs";
import { useWatchBacklog } from "@/lib/backlog-watch";
import { moveBacklogItemWithUndo } from "@/features/backlog/backlog-item-moves";
import { runBacklogItemAction } from "@/features/backlog/backlog-item-actions";
import {
  getBacklogDropMark,
  useBacklogDrag,
} from "@/features/backlog/use-backlog-drag";
import {
  ARCHIVED_STATE_FILTER,
  filtersWithYou,
  getNewItemFilterPreset,
  getShownBacklogGrouping,
  groupBacklogItems,
  isBacklogReorderPeer,
  orderBacklogItems,
  selectBacklogViewItems,
  showsArchiveFilter,
  splitBacklogShelves,
  type BacklogGroup,
} from "@/domain/backlog/backlog-view";
import { getPriorityLevelName } from "@/domain/backlog/priority";
import { isSubitem } from "@/domain/backlog/work-item-hierarchy";
import { PriorityIcon } from "@/features/backlog/priority-icon";
import type { BacklogItemActionId } from "@/domain/actions/object-actions";
import type { LocalAppState, LocalWorkItem } from "@/domain/local-state";
import { useLocalState } from "@/lib/local-hooks";
import { localStore } from "@/lib/local-store";
import { withEventAttribution } from "@/lib/wide-events";
import {
  readBacklogView,
  updateBacklogView,
  useBacklogView,
} from "@/lib/backlog-view-settings";
import { useNow } from "@/lib/use-now";
import { useIsNarrowView } from "@/lib/use-narrow-view";
import { offersReply } from "@/features/backlog/reply-hand-back";
import { useActionRequest } from "@/lib/action-request";
import {
  BACKLOG_ITEM_ROW_KEYS,
  FOCUS_KEY_ATTRIBUTE,
  captureItemFocus,
  handleItemKeyDown,
  OPEN_BACKLOG_ITEM_ACTION,
} from "@/lib/item-keys";
import { getSharedTableStepOrder } from "@/lib/table-drag";
import {
  ITEM_SHORTCUTS,
  resolveShortcut,
  getShortcutPlatform,
} from "@/lib/shortcuts";
import { offerUndo } from "@/features/feedback/undo-toast";
import { focusWhenLost } from "@/lib/focus-return";
import { cn } from "@/lib/utils";

function canUseProjectGroup(
  group: BacklogGroup | undefined,
  state: Pick<LocalAppState, "projects">,
) {
  return (
    group?.kind !== "project" ||
    group.projectId === undefined ||
    (!group.archived &&
      state.projects.some(
        (project) =>
          project._id === group.projectId && project.status === "active",
      ))
  );
}

/** The peek's name, which its side panel carries. */
const PEEK_LABEL = "Backlog item peek";

type EditorRequest =
  | { kind: "edit"; itemId: string }
  | {
      kind: "create";
      parentId?: string;
      preset?: Partial<BacklogTaskEditorFields>;
    };
/** Rows deeper than this keep its indent, so a deep tree's titles still fit. */
const MAX_INDENTED_DEPTH = 8;
const NO_ITEMS: readonly LocalWorkItem[] = [];

export function BacklogPage() {
  useBacklogRefreshOnOpen();
  // While it's on screen, synced items check for changes every minute.
  useWatchBacklog();
  const state = useLocalState();
  const view = useBacklogView();
  const now = useNow();
  const narrow = useIsNarrowView();
  const navigate = useNavigate();
  const openSettings = useOpenSettings();
  const icons = useWorkItemIconData(state.projects);
  // One map for every row's handoff mark; rows subscribe to nothing.
  const handoffMarks = useHandoffMarks();
  const [peekId, setPeekId] = useState<string | null>(null);
  // The selected rows, as in a file explorer: a click selects one, Cmd or
  // Ctrl+click adds or removes one, Shift+click selects a range. A double
  // click opens the item (forms council round 8).
  const [selection, setSelection] = useState<EntrySelection>(
    EMPTY_ENTRY_SELECTION,
  );
  const [editor, setEditor] = useState<EditorRequest | null>(null);
  const [editorSerial, setEditorSerial] = useState(0);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const editorRef = useRef<BacklogItemEditorFormHandle>(null);
  const draft = useRef<BacklogTaskEditorFields | null>(null);
  const board = !narrow && view.layout === "board";
  const {
    process,
    offers: processOffers,
    anyOn: processOn,
  } = useProcessReading(state, handoffMarks);
  // Needs you (#1081): the With: You filter, as the sidebar's heading
  // applies it, lists by wait, longest first, in one list, and rows show
  // why and how long.
  const withYou = processOn && filtersWithYou(view.filters);
  const grouping = getShownBacklogGrouping(view.grouping, board, withYou);
  // Group: Spec reads specs from turned-on profiles; with none on, the list
  // says so and links to each connection's Process section.
  const processOff = grouping === "spec" && !processOn;
  // The With column speaks only where a process does (#1079).
  const showsWith = processOn && view.properties.with;
  // The page's search narrows the rows on top of the filters (#652).
  const { query } = useBacklogSearch();
  const search = useMemo(
    () => createWorkItemSearch(query, state.projects),
    [query, state.projects],
  );
  const since = useWaitingSince();
  // Waits matter only to that order: other views ignore their changes.
  const waitingSince = withYou ? since : undefined;
  const filtersWith = view.filters.some((filter) => filter.field === "with");
  // A spec's whole tree joins Backlog, whoever has its items (ADR 0036).
  // Group: Spec, the With filter and the archive show it all; every other
  // grouping lists only the user's own work (#1154).
  const onlyUsers =
    processOn &&
    grouping !== "spec" &&
    !filtersWith &&
    !showsArchiveFilter(view.filters);
  const items = useMemo(() => {
    const ordered = orderBacklogItems(
      selectBacklogViewItems(state, view, view.filters, {
        now,
        runningWorkItemId: state.timers[0]?.workItemId,
        // With is read only while a With filter asks for it.
        ...(filtersWith
          ? { withOf: (item: LocalWorkItem) => process.withOf(item)?.with }
          : {}),
        ...(onlyUsers ? { isUsers: process.isUsers } : {}),
      }).filter(search.matches),
      state.workItems,
      state.backlogSortMode,
    );
    return withYou ? orderByWait(ordered, (id) => waitingSince?.[id]) : ordered;
  }, [
    state,
    view,
    now,
    search,
    filtersWith,
    onlyUsers,
    withYou,
    process,
    waitingSince,
  ]);
  // Settled and archived items leave their groups for the shelves, so the
  // groups show only the work on the user's plate. On the board grouped by
  // state, the done columns keep the done window's items instead, and their
  // headers lead to the archive. Under With: You, a settled item still with
  // the user keeps its place by wait, as the sidebar's section lists it.
  const doneInColumns = board && grouping === "state";
  const shelf = useMemo(
    () =>
      splitBacklogShelves(items, view.filters, {
        doneInGroups: doneInColumns,
        settledInGroups: withYou,
      }),
    [items, view.filters, doneInColumns, withYou],
  );
  const inArchive = showsArchiveFilter(view.filters);
  // Each row with the user says why on a second line. Comments are fetched
  // only for the rows that show, and not for a review, which needs none,
  // nor on the board, whose cards show no reason (ADR 0008).
  const showsReasons = withYou && !board;
  const needingYou = useMemo(
    () => (showsReasons ? new Set(process.needsYou()) : undefined),
    [showsReasons, process],
  );
  // Rows with the user by their profile's rules offer Reply and hand
  // back… (#1083), which the peek answers, or the item page in the narrow
  // view. A live handoff's question is answered in its thread.
  const repliable = useMemo(
    () =>
      processOn
        ? new Set(
            process.needsYou().filter((item) => offersReply(process, item)),
          )
        : undefined,
    [processOn, process],
  );
  // The peek's reply takes the focus when a row's menu asked for it.
  const [replyRequest, setReplyRequest] = useState<{
    itemId: string;
    at: number;
  } | null>(null);
  // Under With: You the settled items list with the others: no shelf.
  const needingRows = useMemo(
    () =>
      needingYou
        ? shelf.grouped.filter((item) => needingYou.has(item))
        : NO_ITEMS,
    [needingYou, shelf.grouped],
  );
  const reasonLineOf = useNeedYouReasonLines(
    process,
    needingRows,
    showsReasons,
    since,
  );
  // The Done shelf stays while anything is archived, even with nothing done
  // in the window, so View archive stays in reach. The state board's done
  // columns carry View archive instead, and None hides the shelf.
  const showsDoneShelf =
    !inArchive &&
    !doneInColumns &&
    view.doneWindow !== "none" &&
    (shelf.done.length > 0 ||
      state.workItems.some((item) => item.status === "archived"));
  const lanes = useMemo(
    () =>
      board && view.swimlanes === "project" && grouping !== "project"
        ? groupBacklogItems(state, shelf.grouped, "project", {
            keepEmpty: false,
          })
        : [
            {
              kind: "all" as const,
              key: "workspace",
              label: "",
              items: shelf.grouped,
            },
          ],
    [state, shelf.grouped, board, view.swimlanes, grouping],
  );
  const specs = useMemo(
    () => ({ process, workItems: state.workItems }),
    [process, state.workItems],
  );
  const groupsByLane = lanes.map((lane) => ({
    lane,
    groups: groupBacklogItems(state, lane.items, grouping, {
      keepEmpty: board,
      specs,
    }),
  }));
  /** Folds a group, or with Alt every group of the lane, as Linear does. */
  function toggleGroup(
    lane: BacklogGroup,
    groups: readonly BacklogGroup[],
    key: string,
    everyGroup: boolean,
  ) {
    setCollapsed((current) => {
      const next = new Set(current);
      const fold = !current.has(key);
      const keys = everyGroup
        ? groups.map((group) => `${lane.key}/${group.key}`)
        : [key];
      for (const each of keys) {
        if (fold) next.add(each);
        else next.delete(each);
      }
      return next;
    });
  }
  const shownItemIds = [
    ...groupsByLane.flatMap(({ lane, groups }) =>
      collapsed.has(lane.key)
        ? []
        : groups.flatMap((group) =>
            // Only the list folds a group; the board shows every column.
            !board && collapsed.has(`${lane.key}/${group.key}`)
              ? []
              : group.items.map((item) => item._id),
          ),
    ),
    ...(view.settledShelfOpen ? shelf.settled.map((item) => item._id) : []),
    ...(view.doneShelfOpen ? shelf.done.map((item) => item._id) : []),
  ];
  const targets = groupsByLane.flatMap(({ lane, groups }) =>
    collapsed.has(lane.key) || !canUseProjectGroup(lane, state)
      ? []
      : groups
          .filter((group) => canUseProjectGroup(group, state))
          .map((group) => ({
            key: `${lane.key}/${group.key}`,
            itemIds: group.items.map((i) => i._id),
          })),
  );
  const peek = state.workItems.find((i) => i._id === peekId);
  const target: BacklogTaskEditorTarget | null =
    editor?.kind === "edit"
      ? (() => {
          const item = state.workItems.find((i) => i._id === editor.itemId);
          return item ? { kind: "edit", workItem: item } : null;
        })()
      : editor?.kind === "create"
        ? (() => {
            const parent = state.workItems.find(
              (i) => i._id === editor.parentId,
            );
            return editor.parentId && !parent
              ? null
              : { kind: "create", parent };
          })()
        : null;
  // Where focus goes when the composer closes: the row of the item it
  // created, else what had focus when it opened, else the edited item's row.
  // The composer unmounts as it closes, so nothing gives focus back on its
  // own. The peek hides while the composer is open, so an edit from its
  // Edit button returns to the Edit button of the peek shown again.
  const composerReturn = useRef<{
    itemIds: Set<string>;
    editedId?: string;
    origin: Element | null;
    fromPeek: boolean;
  } | null>(null);
  const closeEditor = useCallback(() => {
    setEditor(null);
    draft.current = null;
    const opened = composerReturn.current;
    composerReturn.current = null;
    if (!opened) return;
    const rowOf = (itemId: string | undefined) =>
      itemId
        ? document.querySelector<HTMLElement>(
            `.backlog-workspace [${FOCUS_KEY_ATTRIBUTE}="${CSS.escape(itemId)}"]`,
          )
        : null;
    focusWhenLost(() => {
      const created = localStore
        .snapshot()
        .workItems.find((item) => !opened.itemIds.has(item._id));
      if (created) return rowOf(created._id);
      if (opened.origin instanceof HTMLElement && opened.origin.isConnected)
        return opened.origin;
      const peekEdit = opened.fromPeek
        ? [
            ...document.querySelectorAll<HTMLElement>(
              `[aria-label="${PEEK_LABEL}"] button`,
            ),
          ].find((button) => button.textContent?.trim() === "Edit")
        : undefined;
      return peekEdit ?? rowOf(opened.editedId);
    });
  }, []);
  const closePeek = useCallback(() => setPeekId(null), []);
  const [peekReturnNotice, setPeekReturnNotice] =
    useState<BacklogItemReturnNotice | null>(null);
  function showPeek(itemId: string) {
    const opened = state.workItems.find((workItem) => workItem._id === itemId);
    setPeekReturnNotice(
      opened ? captureReturnNotice(opened, Date.now()) : null,
    );
    localStore.markWorkItemOpened(itemId);
    setPeekId(itemId);
  }
  useEffect(() => {
    if (
      editor &&
      (!target ||
        (target.kind === "edit" && target.workItem.status === "archived"))
    )
      closeEditor();
    if (peekId && !peek) setPeekId(null);
  }, [editor, target, peekId, peek, closeEditor]);
  async function leaveDraft() {
    return editorRef.current?.commitBeforeSwitch() ?? true;
  }
  // Leaving from elsewhere, as Sync review's toast does, saves the draft too.
  useEffect(
    () =>
      setOpenDraftGuard(
        async () => (await editorRef.current?.commitBeforeSwitch()) ?? true,
      ),
    [],
  );
  function showEditor(request: EditorRequest) {
    const active = document.activeElement;
    const opened = composerReturn.current;
    composerReturn.current = {
      itemIds: new Set(localStore.snapshot().workItems.map((item) => item._id)),
      editedId: request.kind === "edit" ? request.itemId : undefined,
      // A switch from another item keeps where the first one opened from.
      origin:
        opened?.origin ?? (active?.closest("[role=dialog]") ? null : active),
      fromPeek:
        opened?.fromPeek ??
        Boolean(active?.closest(`[aria-label="${PEEK_LABEL}"]`)),
    };
    draft.current = null;
    setEditor(request);
    setEditorSerial((n) => n + 1);
  }
  async function openEditor(request: EditorRequest) {
    if (await leaveDraft()) showEditor(request);
  }
  async function openPage(item: LocalWorkItem) {
    if (!(await leaveDraft())) return;
    void navigate({ to: "/backlog/$itemId", params: { itemId: item._id } });
  }
  async function select(item: LocalWorkItem, event?: React.MouseEvent) {
    if (!drag.clickAllowed()) return;
    if (narrow) {
      if (!(await leaveDraft())) return;
      closeEditor();
      void navigate({ to: "/backlog/$itemId", params: { itemId: item._id } });
      return;
    }
    setSelection((current) =>
      selectEntryOnClick(current, shownItemIds, item._id, {
        range: Boolean(event?.shiftKey),
        toggle: Boolean(event?.metaKey || event?.ctrlKey),
      }),
    );
  }
  /** The actions every selected item offers, run on each of them. */
  const BULK_ACTION_IDS = new Set<BacklogItemActionId>([
    "settle",
    "unsettle",
    "unsnooze",
    "pin",
    "unpin",
    "restore",
    "archive",
    "delete",
  ]);
  function selectionMenuFor(item: LocalWorkItem) {
    if (selection.ids.length < 2 || !selection.ids.includes(item._id))
      return undefined;
    const selectedItems = selection.ids
      .map((id) => state.workItems.find((candidate) => candidate._id === id))
      .filter((candidate): candidate is LocalWorkItem => Boolean(candidate));
    const shared = getBacklogSurfaceActions(item, state, now).filter(
      (candidate) =>
        BULK_ACTION_IDS.has(candidate.id) &&
        selectedItems.every((selected) =>
          getBacklogSurfaceActions(selected, state, now).some(
            (other) => other.id === candidate.id && !other.disabledReason,
          ),
        ),
    );
    const count = selectedItems.length;
    return {
      actions: shared.map((candidate) => ({
        ...candidate,
        label: `${candidate.label.replace(/…$/, "")} ${count} items`,
      })),
      onAction: async (id: BacklogItemActionId) => {
        for (const selected of selectedItems) await action(selected, id);
        setSelection(EMPTY_ENTRY_SELECTION);
      },
    };
  }
  async function action(
    item: LocalWorkItem,
    id: BacklogItemActionId,
    options?: { askToSettle?: boolean; onSettledOrSnoozed?: () => void },
  ) {
    if (!(await leaveDraft())) return;
    if (id === "reply-hand-back") {
      closeEditor();
      if (narrow) {
        void navigate({
          to: "/backlog/$itemId",
          params: { itemId: item._id },
          search: { action: "reply-hand-back" },
        });
        return;
      }
      if (peekId !== item._id) showPeek(item._id);
      setReplyRequest({ itemId: item._id, at: Date.now() });
      return;
    }
    runCommittedAction(item, id, options);
  }
  function runCommittedAction(
    item: LocalWorkItem,
    id: BacklogItemActionId,
    options?: { askToSettle?: boolean; onSettledOrSnoozed?: () => void },
  ) {
    const saved =
      localStore.snapshot().workItems.find((i) => i._id === item._id) ?? item;
    if (id === "new-entry") closeEditor();
    runBacklogItemAction(
      saved,
      id,
      (hosted) => {
        if (hosted === "edit") {
          showPeek(item._id);
          showEditor({ kind: "edit", itemId: item._id });
        } else showEditor({ kind: "create", parentId: item._id });
      },
      options,
    );
  }
  const workItemById = useMemo(
    () => new Map(state.workItems.map((workItem) => [workItem._id, workItem])),
    [state.workItems],
  );
  // Asked about the items of one group at a time. Grouped by priority, each
  // group is one level, and a drop in another group gives the item that
  // group's level, so the item moves among the items of the group it is in.
  const canReorderItem = useCallback(
    (itemId: string, draggedId: string) => {
      const item = workItemById.get(itemId);
      const dragged = workItemById.get(draggedId);
      // Longest waiting first is no order to move items in.
      if (!item || !dragged || withYou) return false;
      const landed =
        grouping === "priority"
          ? { ...dragged, priority: item.priority }
          : dragged;
      return isBacklogReorderPeer(state.backlogSortMode, landed, item, {
        bySpec: grouping === "spec" ? process : undefined,
      });
    },
    [grouping, process, state.backlogSortMode, workItemById, withYou],
  );
  function reorder(itemId: string, group: BacklogGroup, step: -1 | 1) {
    if (!canReorderItem(itemId, itemId)) return;
    const next = getSharedTableStepOrder(
      group.items
        .filter((item) => canReorderItem(item._id, itemId))
        .map((i) => i._id),
      itemId,
      step,
    );
    if (next)
      offerUndo(localStore.reorderWorkItemsWithUndo(next.order), {
        title: "Backlog item reordered",
        subject: "backlog item",
      });
  }
  async function drop(itemId: string, key: string, order: string[] | null) {
    const item = localStore.snapshot().workItems.find((i) => i._id === itemId);
    const found = groupsByLane
      .flatMap(({ lane, groups }) =>
        groups.map((group) => ({
          lane,
          group,
          key: `${lane.key}/${group.key}`,
        })),
      )
      .find((t) => t.key === key);
    if (!item || !found || !(await leaveDraft())) return;
    const current = localStore.snapshot();
    if (
      !canUseProjectGroup(found.group, current) ||
      !canUseProjectGroup(found.lane, current)
    )
      return;
    closeEditor();
    const committed = current.workItems.find((i) => i._id === itemId);
    if (!committed) return;
    const { group, lane } = found;
    // The drag's order was read before the drop. Keep only the peers the
    // saved items still allow, at the level the item has after the drop.
    const landed =
      group.kind === "priority"
        ? { ...committed, priority: group.priority }
        : committed;
    const currentById = new Map(current.workItems.map((i) => [i._id, i]));
    const isPeer = (id: string) => {
      const peer = id === itemId ? landed : currentById.get(id);
      return Boolean(
        peer &&
        isBacklogReorderPeer(current.backlogSortMode, landed, peer, {
          bySpec: group.kind === "spec" ? process : undefined,
        }),
      );
    };
    const orderedIds =
      order && isPeer(itemId) ? order.filter(isPeer) : undefined;
    // A swimlane is a display partition. Drops stay in the item's project;
    // project grouping is the explicit path for changing its project.
    if (lane.kind === "project" && lane.projectId !== committed.projectId)
      return;
    const sameGroup =
      group.kind === "state"
        ? committed.workflowStateId === group.workflowStateId
        : group.kind === "priority"
          ? committed.priority === group.priority
          : group.kind === "project"
            ? committed.projectId === group.projectId
            : group.kind === "spec"
              ? process.specOf(committed)?.spec === group.spec
              : true;
    // A drop never moves an item to another spec.
    if (!sameGroup && group.kind === "spec") return;
    if (sameGroup) {
      if (orderedIds)
        withEventAttribution({ surface: "drag" }, () =>
          offerUndo(localStore.reorderWorkItemsWithUndo(orderedIds), {
            title: "Backlog item reordered",
            subject: "backlog item",
          }),
        );
      return;
    }
    // Dragging a selected row moves the whole selection into the group.
    const others =
      selection.ids.length > 1 && selection.ids.includes(itemId)
        ? selection.ids
            .filter((id) => id !== itemId)
            .map((id) => current.workItems.find((i) => i._id === id))
            .filter((other): other is LocalWorkItem => Boolean(other))
        : [];
    if (group.kind === "state") {
      await withEventAttribution({ surface: "drag" }, () =>
        moveBacklogItemWithUndo(committed, group.workflowStateId, {
          orderedIds,
        }),
      );
      for (const other of others)
        await withEventAttribution({ surface: "drag" }, () =>
          moveBacklogItemWithUndo(other, group.workflowStateId),
        );
    }
    if (group.kind === "priority")
      for (const other of others)
        withEventAttribution({ surface: "drag" }, () =>
          patchBacklogItemWithUndo(
            other,
            { priority: group.priority },
            `Priority changed to ${getPriorityLevelName(group.priority)}`,
          ),
        );
    if (group.kind === "project")
      for (const other of others)
        withEventAttribution({ surface: "drag" }, () =>
          patchBacklogItemWithUndo(
            other,
            {
              projectId: group.projectId,
              taskId: undefined,
              ...(isSubitem(other) ? { inheritsParentMapping: false } : {}),
            },
            "Project changed",
          ),
        );
    if (group.kind === "priority")
      withEventAttribution({ surface: "drag" }, () =>
        patchBacklogItemWithUndo(
          committed,
          { priority: group.priority },
          `Priority changed to ${getPriorityLevelName(group.priority)}`,
          orderedIds,
        ),
      );
    if (group.kind === "project")
      withEventAttribution({ surface: "drag" }, () =>
        patchBacklogItemWithUndo(
          committed,
          {
            projectId: group.projectId,
            taskId: undefined,
            ...(isSubitem(committed) ? { inheritsParentMapping: false } : {}),
          },
          "Project changed",
          orderedIds,
        ),
      );
  }
  const drag = useBacklogDrag({
    targets,
    canReorder: canReorderItem,
    // Longest waiting first is no order to drag into, on the board too.
    disabled: narrow || withYou,
    // Grouped by spec, a drop never moves an item to another spec, so only
    // its own spec's group takes it.
    accepts: (itemId, key) => {
      const item = grouping === "spec" && workItemById.get(itemId);
      if (!item) return true;
      const spec = process.specOf(item)?.spec;
      return key.slice(key.indexOf("/") + 1) === `spec:${spec?._id ?? "none"}`;
    },
    onDrop: (itemId, key, order) => void drop(itemId, key, order),
  });
  // Subitems keep their slots on this page while the moved items trade
  // theirs. Under a spec, subitems move with their parent instead, so the
  // line goes past the last peer's subitems.
  const dropMark = getBacklogDropMark(
    drag.drag,
    targets,
    canReorderItem,
    grouping === "spec" ? "follow-peer" : "keep-slot",
  );
  async function add(group?: BacklogGroup, lane?: BacklogGroup) {
    if (!(await leaveDraft())) return;
    const current = localStore.snapshot();
    if (
      !canUseProjectGroup(group, current) ||
      !canUseProjectGroup(lane, current)
    )
      return;
    // The filters' values first, so the item lands in the list on screen;
    // the group or lane the user added from wins over them.
    const preset: Partial<BacklogTaskEditorFields> = getNewItemFilterPreset(
      current,
      view.filters,
    );
    if (group?.kind === "state")
      preset.workflowStateId = group.workflowStateId ?? "";
    if (group?.kind === "priority")
      preset.priority = group.priority ? String(group.priority) : "";
    if (group?.kind === "project") preset.projectId = group.projectId ?? "";
    if (lane?.kind === "project") preset.projectId = lane.projectId ?? "";
    showEditor({ kind: "create", preset });
  }
  // The sidebar's "+" opens this page's panel while the page is open.
  const showEditorRef = useRef(showEditor);
  showEditorRef.current = showEditor;
  const editorOpenRef = useRef(false);
  editorOpenRef.current = editor !== null;
  useNewBacklogItemPageHost(
    useCallback(({ projectId }: NewBacklogItemPreset) => {
      if (editorOpenRef.current) return false;
      showEditorRef.current({
        kind: "create",
        preset: {
          ...getNewItemFilterPreset(
            localStore.snapshot(),
            readBacklogView().filters,
          ),
          ...(projectId ? { projectId } : {}),
        },
      });
      return true;
    }, []),
  );
  useActionRequest(({ action: requested, target: itemId }) => {
    if (requested === "create") {
      add();
      return;
    }
    const item = state.workItems.find((i) => i._id === itemId);
    if (!item || !itemId) return;
    // The sidebar's Reply (#1083): the peek opens on the reply.
    if (requested === "reply-hand-back") {
      if (offersReply(process, item)) void action(item, "reply-hand-back");
      return;
    }
    if (requested === "move-up" || requested === "move-down") {
      const group = groupsByLane
        .flatMap((l) => l.groups)
        .find((g) => g.items.some((i) => i._id === itemId));
      if (group) reorder(itemId, group, requested === "move-up" ? -1 : 1);
      return;
    }
    const enabled = getBacklogSurfaceActions(item, state, now).find(
      (a) => a.id === requested && !a.disabledReason,
    );
    if (enabled) action(item, enabled.id);
  });
  /** `group` is null on a shelf, whose rows don't reorder. */
  async function itemKeys(
    item: LocalWorkItem,
    group: BacklogGroup | null,
    e: React.KeyboardEvent<HTMLElement>,
  ) {
    if (
      e.target !== e.currentTarget ||
      e.defaultPrevented ||
      e.nativeEvent.isComposing
    )
      return;
    if (e.key === "Escape" && selection.ids.length > 0) {
      e.preventDefault();
      setSelection(EMPTY_ENTRY_SELECTION);
      return;
    }
    const resolved = resolveShortcut(
      ITEM_SHORTCUTS,
      [],
      e.nativeEvent,
      getShortcutPlatform(),
    );
    if (resolved.kind === "action") {
      const id = resolved.shortcut.id;
      if (id === "item.peek") {
        e.preventDefault();
        if (narrow) openPage(item);
        else if (await leaveDraft()) {
          closeEditor();
          if (peekId === item._id) closePeek();
          else showPeek(item._id);
        }
        return;
      }
      if (id === "item.change-state" || id === "item.change-priority") {
        e.preventDefault();
        e.currentTarget
          .querySelector<HTMLElement>(
            id === "item.change-state"
              ? "[data-state-picker]"
              : "[data-priority-picker]",
          )
          ?.click();
        return;
      }
      if (id === "item.state-previous" || id === "item.state-next") {
        e.preventDefault();
        // The row moves to another group: focus follows it there.
        const restoreFocus = captureItemFocus(e.currentTarget);
        if (!(await leaveDraft())) return;
        closeEditor();
        const current = localStore.snapshot();
        const committed = current.workItems.find((i) => i._id === item._id);
        if (!committed) return;
        const index = current.workflowStates.findIndex(
          (s) => s._id === committed.workflowStateId,
        );
        const next =
          current.workflowStates[index + (id === "item.state-next" ? 1 : -1)];
        if (next) await moveBacklogItemWithUndo(committed, next._id);
        restoreFocus();
        return;
      }
    }
    handleItemKeyDown(e, {
      actions: [
        ...getBacklogSurfaceActions(item, state, now),
        OPEN_BACKLOG_ITEM_ACTION,
      ],
      keys: BACKLOG_ITEM_ROW_KEYS,
      onAction: (id, { shortcutId }) =>
        id === "open"
          ? openPage(item)
          : action(item, id, {
              askToSettle: shortcutId === "item.settle-ask",
              // Settled or snoozed from a dialog, the row leaves: focus
              // goes to the row that took its place once the dialog closes.
              onSettledOrSnoozed: captureItemFocus(e.currentTarget),
            }),
      onReorder:
        group && canReorderItem(item._id, item._id)
          ? (step) => reorder(item._id, group, step)
          : undefined,
    });
  }
  function editorForm(titleAs?: typeof DialogTitle) {
    if (!target) return null;
    const initial =
      draft.current ??
      (editor?.kind === "create"
        ? { ...createBacklogTaskEditorSeed(target), ...editor.preset }
        : undefined);
    return (
      <BacklogItemEditorForm
        key={editorSerial}
        ref={editorRef}
        target={target}
        titleAs={titleAs}
        surface={titleAs ? "dialog" : "editor"}
        initialFields={initial}
        onFieldsChange={(fields) => {
          draft.current = fields;
        }}
        onCreated={offerToShowHiddenNewItem}
        onClose={closeEditor}
        onAction={runCommittedAction}
        onOpenPage={
          target?.kind === "edit"
            ? async () => {
                if (!(await leaveDraft())) return;
                closeEditor();
                void navigate({
                  to: "/backlog/$itemId",
                  params: { itemId: target.workItem._id },
                });
              }
            : undefined
        }
      />
    );
  }
  const unmapped = new Set(
    state.workItems
      .filter(
        (i) =>
          i.sourceStatusKey &&
          !state.workflowStateMappings.some(
            (m) =>
              m.source === i.source &&
              m.connectionId === i.sourceConnectionId &&
              m.sourceStatusKey === i.sourceStatusKey &&
              (!m.sourceProjectName ||
                m.sourceProjectName === i.sourceProjectName),
          ),
      )
      .map(
        (i) =>
          `${i.source}:${i.sourceConnectionId}:${i.sourceProjectName}:${i.sourceStatusKey}`,
      ),
  ).size;
  // The count at the last visit, read once: amber only when it rose since.
  const [unmappedSeen] = useState(readUnmappedSeen);
  useEffect(() => {
    writeUnmappedSeen(unmapped);
  }, [unmapped]);
  const stateFills = useMemo(
    () => getWorkflowStateFills(state.workflowStates),
    [state.workflowStates],
  );
  const syncStatus = (
    <BacklogRefresh
      compact={narrow}
      hasSyncedItems={state.workItems.some((item) => item.source !== "manual")}
    />
  );
  const unmappedRising = isUnmappedRising(unmapped, unmappedSeen);
  const unmappedLink =
    unmapped > 0 ? (
      <SettingsLink
        page="workflow"
        className={cn("backlog-unmapped", unmappedRising && "is-rising")}
        aria-label={`${unmapped} unmapped source ${unmapped === 1 ? "state" : "states"}`}
        onClick={async (event) => {
          if (
            event.defaultPrevented ||
            event.button !== 0 ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.altKey
          )
            return;
          event.preventDefault();
          if (await leaveDraft()) void openSettings("workflow");
        }}
      >
        {/* A calm line carries no icon; the warning shows only while the
            count rises (council round 28). */}
        {unmappedRising ? <RiErrorWarningLine aria-hidden /> : null}
        <span>
          {unmapped} unmapped
          <span className="backlog-unmapped-words">
            {" "}
            source {unmapped === 1 ? "state" : "states"}
          </span>
        </span>
      </SettingsLink>
    ) : null;
  /**
   * One row or card. `place` is its group on the page; a shelf row has
   * none, so it is a list row that neither drags nor reorders.
   */
  function renderRow(
    item: LocalWorkItem,
    place: { group: BacklogGroup; key: string; column: number } | null,
  ) {
    const asCard = board && place !== null;
    // Under a spec, a subitem sits indented below its parent.
    const depth =
      place?.group.kind === "spec"
        ? (place.group.depths.get(item._id) ?? 0)
        : 0;
    return (
      <div
        key={item._id}
        data-depth={depth > 0 ? depth : undefined}
        style={
          depth > 0
            ? ({
                "--backlog-depth": Math.min(depth, MAX_INDENTED_DEPTH),
              } as React.CSSProperties)
            : undefined
        }
        ref={(el) => {
          if (el) drag.rowRefs.current.set(item._id, el);
          else drag.rowRefs.current.delete(item._id);
        }}
        className={cn(
          drag.drag?.itemId === item._id && "opacity-30",
          dropMark?.itemId === item._id &&
            (dropMark.edge === "before"
              ? "backlog-drop-before"
              : "backlog-drop-after"),
        )}
      >
        <BacklogItemSurface
          alwaysLive={narrow}
          item={item}
          state={state}
          view={view}
          icons={icons}
          handoffMark={handoffMarks.get(item._id)}
          withColumn={
            // A list row's column; board cards carry no properties row of it.
            showsWith && !asCard ? { reading: process.withOf(item) } : undefined
          }
          // The counts read the whole tree: only while With shows.
          needYou={showsWith ? process.needYouCount(item) : 0}
          reasonLine={
            needingYou?.has(item) && !asCard
              ? needYouRowLine(reasonLineOf(item), since[item._id], now)
              : undefined
          }
          offersReply={repliable?.has(item)}
          board={asCard}
          column={asCard ? place.column : 0}
          now={now}
          selected={item._id === peekId || selection.ids.includes(item._id)}
          selectionMenu={selectionMenuFor(item)}
          beforeChange={async () => {
            if (!(await leaveDraft())) return false;
            closeEditor();
            return true;
          }}
          onSelect={(event) => void select(item, event)}
          onOpen={() => openPage(item)}
          onAction={(id) => action(item, id)}
          onKeyDown={(e) => itemKeys(item, place?.group ?? null, e)}
          onPointerDown={
            place && drag.canDrag(item._id, place.key)
              ? (e) => drag.pointerDown(item._id, place.key, e)
              : undefined
          }
        />
      </div>
    );
  }
  /**
   * The archive is the page under the State filter's Archived value. View
   * archive clears every other filter, so it shows every archived item.
   */
  function openArchive() {
    updateBacklogView({
      filters: [{ field: "state", value: ARCHIVED_STATE_FILTER }],
    });
  }
  const dragged = state.workItems.find((i) => i._id === drag.drag?.itemId);
  return (
    <div
      className={cn(
        "backlog-page-stack backlog-workspace",
        (target || (!narrow && peek)) && !narrow && "has-side-panel",
      )}
    >
      <div className="backlog-page-main backlog-workspace-main">
        {/* Desktop: Filter, the sync status and the unmapped-states link sit
            in the top bar with the page's other actions, and the filter row
            shows only while filters are on (council round 10). The narrow
            view has no top-bar slot: Display joins Filter in one toolbar row
            over a status line. */}
        {narrow ? null : (
          <PageHeader
            title="Backlog"
            actions={
              <>
                {syncStatus}
                {unmappedLink}
                <BacklogSearch />
                <BacklogFilters
                  state={state}
                  view={view}
                  part="button"
                  withField={processOn}
                />
                <BacklogLayoutToggle view={view} />
                <BacklogDisplay
                  view={view}
                  ordering={state.backlogSortMode}
                  narrow={narrow}
                  byWait={withYou}
                />
              </>
            }
          />
        )}
        {narrow ? (
          <div className="backlog-workspace-filterbar">
            <BacklogSearch />
            <BacklogFilters state={state} view={view} withField={processOn} />
            <BacklogDisplay
              view={view}
              ordering={state.backlogSortMode}
              narrow={narrow}
              byWait={withYou}
              className="backlog-narrow-display"
            />
            <div className="backlog-workspace-status">
              {syncStatus}
              {unmappedLink}
            </div>
          </div>
        ) : view.filters.length > 0 ? (
          <div className="backlog-workspace-filterbar">
            <BacklogFilters
              state={state}
              view={view}
              part="chips"
              withField={processOn}
            />
          </div>
        ) : null}
        <div
          className={cn("backlog-workspace-scroll", board && "is-board")}
          data-focus-scope
        >
          {items.length === 0 && (
            <Empty align="start">
              <EmptyHeader>
                <EmptyTitle>
                  {view.filters.length || search.active
                    ? "No matching items"
                    : "Your backlog is empty"}
                </EmptyTitle>
                <EmptyDescription>
                  {search.active
                    ? "Change the search or the filters to see more items."
                    : view.filters.length
                      ? "Change the filters to see more items."
                      : "Create a backlog item or import items from a plugin."}
                </EmptyDescription>
              </EmptyHeader>
              {!view.filters.length && !search.active && (
                <EmptyContent>
                  <Button variant="outline" onClick={() => add()}>
                    New backlog item
                  </Button>
                </EmptyContent>
              )}
            </Empty>
          )}
          {processOff && <TurnOnProcessNotice offers={processOffers} />}
          {groupsByLane.map(({ lane, groups }) => (
            <section
              key={lane.key}
              className="backlog-swimlane"
              data-focus-scope
              aria-label={lane.label || "Backlog items"}
            >
              {lane.kind === "project" && (
                <button
                  className="backlog-swimlane-header"
                  aria-expanded={!collapsed.has(lane.key)}
                  onClick={() =>
                    setCollapsed((current) => {
                      const next = new Set(current);
                      if (!next.delete(lane.key)) next.add(lane.key);
                      return next;
                    })
                  }
                >
                  {collapsed.has(lane.key) ? (
                    <RiArrowRightSLine className="size-4" />
                  ) : (
                    <RiArrowDownSLine className="size-4" />
                  )}
                  {lane.label}
                  {lane.archived && <span>Archived</span>}
                  <span>{lane.items.length}</span>
                </button>
              )}
              {!collapsed.has(lane.key) && (
                <div
                  className={board ? "backlog-board" : "backlog-grouped-list"}
                  // Its rows' With column narrows the indent step (CSS).
                  data-with={!board && showsWith ? "" : undefined}
                >
                  {groups.map((group, column) => {
                    const key = `${lane.key}/${group.key}`;
                    return (
                      <section
                        key={group.key}
                        aria-label={group.label}
                        ref={(el) => {
                          if (el) drag.groupRefs.current.set(key, el);
                          else drag.groupRefs.current.delete(key);
                        }}
                        className={cn(
                          board ? "backlog-board-column" : "backlog-list-group",
                          drag.drag?.targetKey === key && "is-drop-target",
                        )}
                      >
                        {group.kind !== "all" && (
                          <div className="backlog-group-header">
                            {!board && (
                              <GroupFoldButton
                                label={group.label}
                                folded={collapsed.has(key)}
                                onToggle={(everyGroup) =>
                                  toggleGroup(lane, groups, key, everyGroup)
                                }
                              />
                            )}
                            {group.kind === "state" && (
                              <span
                                className="backlog-state-dot"
                                style={stateDotStyle(
                                  group.color,
                                  stateFills.get(group.workflowStateId ?? ""),
                                )}
                              />
                            )}
                            {group.kind === "priority" && (
                              <PriorityIcon
                                priority={group.priority}
                                decorative
                              />
                            )}
                            {group.kind === "spec" && group.spec ? (
                              <SpecHeading
                                spec={group.spec}
                                label={group.showAs}
                                progress={process.specProgressOf(group.spec)}
                                withReading={
                                  showsWith
                                    ? process.withOf(group.spec)
                                    : undefined
                                }
                                needYou={
                                  showsWith
                                    ? process.needYouCount(group.spec)
                                    : 0
                                }
                              />
                            ) : (
                              <h2>{group.label}</h2>
                            )}
                            {group.kind === "project" && group.archived && (
                              <span className="text-muted-foreground">
                                Archived
                              </span>
                            )}
                            <span className="backlog-group-count">
                              {group.items.length}
                            </span>
                            {group.kind === "spec" &&
                              group.spec &&
                              // Mounted only with a state to move to that
                              // maps to a workflow state: most headers
                              // agree and skip the hint's hook.
                              hasSpecMove(
                                state.workflowStateMappings,
                                group.spec,
                                process.specProgressOf(group.spec),
                              ) && (
                                <SpecProgressHint
                                  spec={group.spec}
                                  progress={process.specProgressOf(group.spec)}
                                />
                              )}
                            {doneInColumns &&
                              !inArchive &&
                              group.kind === "state" &&
                              group.done && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={openArchive}
                                >
                                  View archive
                                </Button>
                              )}
                            {!(group.kind === "state" && group.done) &&
                              !(group.kind === "spec" && group.spec) &&
                              canUseProjectGroup(group, state) &&
                              canUseProjectGroup(lane, state) && (
                                <TooltipButton
                                  label={`New item in ${group.label}`}
                                  render={
                                    <Button variant="ghost" size="icon-sm" />
                                  }
                                  onClick={() => add(group, lane)}
                                >
                                  <RiAddLine />
                                </TooltipButton>
                              )}
                          </div>
                        )}
                        <div
                          role="list"
                          className={board ? "backlog-column-items" : ""}
                        >
                          {(board || !collapsed.has(key)) &&
                            group.items.map((item) =>
                              renderRow(item, { group, key, column }),
                            )}
                          {board && group.items.length === 0 && (
                            <p className="backlog-column-empty">No items</p>
                          )}
                        </div>
                        {/* Grouped views add from each group header. An
                            ungrouped view has no header, so it ends with a
                            row that adds instead. */}
                        {group.kind === "all" &&
                          canUseProjectGroup(lane, state) && (
                            <button
                              type="button"
                              className="backlog-add-row"
                              onClick={() => add(group, lane)}
                            >
                              <RiAddLine aria-hidden />
                              New backlog item
                            </button>
                          )}
                      </section>
                    );
                  })}
                </div>
              )}
            </section>
          ))}
          {shelf.settled.length > 0 && (
            <BacklogShelf
              label="Settled"
              count={shelf.settled.length}
              open={view.settledShelfOpen}
              onToggle={() =>
                updateBacklogView({
                  settledShelfOpen: !view.settledShelfOpen,
                })
              }
            >
              {shelf.settled.map((item) => renderRow(item, null))}
            </BacklogShelf>
          )}
          {showsDoneShelf && (
            <BacklogShelf
              label={
                view.doneWindow === "week" ? "Done in the past week" : "Done"
              }
              count={shelf.done.length}
              open={view.doneShelfOpen}
              onToggle={() =>
                updateBacklogView({ doneShelfOpen: !view.doneShelfOpen })
              }
              action={
                <Button variant="ghost" size="sm" onClick={openArchive}>
                  View archive
                </Button>
              }
            >
              {shelf.done.map((item) => renderRow(item, null))}
            </BacklogShelf>
          )}
        </div>
      </div>
      {/* The peek reads an item beside the list; editing and creating open
          the composer dialog at every width, as Linear's new issue: no side
          panel for a form (forms council round 8). */}
      {!narrow && !target && peek && (
        <SidePanel
          contentKey={`peek:${peekId}`}
          widthKey="backlog"
          className="backlog-side-panel"
          aria-label={PEEK_LABEL}
        >
          <BacklogPeek
            item={peek}
            state={state}
            now={now}
            returnNotice={peekReturnNotice}
            onClose={closePeek}
            onOpen={() => openPage(peek)}
            onAction={(id) => action(peek, id)}
            onSelect={select}
            replyFocusRequest={
              replyRequest?.itemId === peek._id ? replyRequest.at : undefined
            }
          />
        </SidePanel>
      )}
      {target && (
        // A modal dialog, centered in the window at every width.
        <Dialog
          open
          disablePointerDismissal
          onOpenChange={(open) => {
            if (!open) closeEditor();
          }}
        >
          <DialogContent
            className="max-w-xl narrow:w-[calc(100%-1rem)] narrow:max-w-[calc(100%-1rem)]"
            showCloseButton={false}
          >
            {editorForm(DialogTitle)}
          </DialogContent>
        </Dialog>
      )}
      {drag.drag && dragged && (
        <div
          className="backlog-move-preview"
          aria-hidden="true"
          style={{
            width: drag.drag.width,
            minHeight: drag.drag.height,
            transform: `translate3d(${drag.drag.x - drag.drag.offsetX}px,${drag.drag.y - drag.drag.offsetY}px,0)`,
          }}
        >
          {dragged.title}
        </div>
      )}
    </div>
  );
}
