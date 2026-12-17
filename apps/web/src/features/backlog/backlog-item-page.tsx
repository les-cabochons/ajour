import { useSourceToolPlugins } from "@/features/backlog/open-in-source-link";
import { readBacklogItemActionOptions } from "@/features/backlog/backlog-item-action-options";
import { getCompletedEstimateShare } from "@/domain/backlog/work-item-estimates";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  RiAddLine as AddIcon,
  RiArrowGoBackLine as UnsettleIcon,
  RiCheckboxCircleLine as SettleIcon,
  RiPlayFill as PlayIcon,
  RiStopLine as StopIcon,
  RiTimeLine as SnoozeIcon,
} from "@remixicon/react";
import { PageHeader, type PageBreadcrumbItem } from "@/components/page-header";
import { ObjectActionItems } from "@/components/object-actions-menu";
import { SplitButton } from "@/components/split-button";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Figure, FigureRow, Value } from "@/components/ui/value";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  getBacklogItemActions,
  type BacklogItemActionId,
} from "@/domain/actions/object-actions";
import { isBacklogItemSnoozed } from "@/domain/backlog/backlog-item-lifecycle";
import { getDirectChildWorkItems } from "@/domain/backlog/work-item-hierarchy";
import { getLocalProjectDisplayName } from "@/domain/local-state";
import { formatClockDuration } from "@/domain/time/duration";
import { settleOpensDialog } from "@/features/backlog/settle-dialog";
import { runBacklogItemAction } from "@/features/backlog/backlog-item-actions";
import {
  EstimateFigure,
  InlineTitle,
  DescriptionSection,
} from "@/features/backlog/backlog-item-inline-edit";
import { BacklogItemLifecycleLine } from "@/features/backlog/backlog-item-lifecycle-line";
import { BacklogItemProperties } from "@/features/backlog/backlog-item-properties";
import { ESTIMATE_FIGURES } from "@/features/backlog/backlog-estimates";
import { getBacklogItemBackLink } from "@/features/backlog/backlog-item-search";
import { getWorkItemEntryValues } from "@/features/backlog/work-item-timer-comment";
import { openNewEntryEditor } from "@/features/time/new-entry-request";
import {
  captureReturnNotice,
  getVisitNotice,
  type BacklogItemReturnNotice,
} from "@/features/backlog/backlog-item-notice";
import {
  WorkItemIcon,
  resolveWorkItemIcon,
  useWorkItemIconData,
} from "@/features/backlog/work-item-icons";
import { pickNextItemId } from "@/domain/backlog/next-item";
import { useActionRequest } from "@/lib/action-request";
import { BACKLOG_ITEM_ACTION_KEYS, handleItemKeyDown } from "@/lib/item-keys";
import { useLocalState } from "@/lib/local-hooks";
import { localStore } from "@/lib/local-store";
import { useSourceItems } from "@/lib/source-items";
import { resolveParentReference } from "@/domain/backlog/work-item-references";
import { WorkItemReferenceLink } from "@/features/backlog/work-item-reference";
import { ProjectIcon } from "@/lib/project-icons";
import { getSidebarBacklogItemIds } from "@/lib/sidebar-order";
import { useNow } from "@/lib/use-now";
import {
  BacklogItemComments,
  useCommentSource,
} from "@/features/backlog/backlog-item-comments";
import { getOtherSourceStates } from "@/features/backlog/backlog-item-moves";
import {
  HandoffsCard,
  SubitemsCard,
  TimeEntriesCard,
} from "@/features/backlog/backlog-item-side-cards";
import { HandoffButton } from "@/features/backlog/handoff-button";
import {
  BacklogSpecItems,
  specItemCount,
} from "@/features/backlog/backlog-spec-items";
import { SPEC_PROGRESS_WORDS } from "@/features/backlog/backlog-spec-group";
import { useProcessReading } from "@/features/backlog/use-process-reading";
import { useWaitingSince } from "@/lib/needs-you-since";
import { NeedsYouCard } from "@/features/backlog/needs-you-card";
import {
  NeedsYouReply,
  useNeedsYouReplyShown,
} from "@/features/backlog/reply-and-hand-back";
import { AgentsCard } from "@/features/backlog/agents-card";
import { useWatchBacklog } from "@/lib/backlog-watch";
import { useHandoffMarks } from "@/lib/handoffs";
import { useItemHandoffs } from "@/features/backlog/use-item-handoffs";
import { useBacklogItemRefreshOnOpen } from "@/features/backlog/use-backlog-refresh-on-open";
import { getHandoffItemKeys } from "@/domain/handoffs/handoffs";
import {
  updateBacklogItemCards,
  useBacklogItemCards,
  resolveSubitemsOpen,
} from "@/lib/backlog-item-cards";

/**
 * The backlog item page at /backlog/$itemId, from "Backlog item page" in
 * docs/agents/ux-spec.md. The top bar holds the breadcrumb and the item's
 * actions; the page holds the back link, the title with its type and parent,
 * the estimate figures and progress, then the description beside the
 * properties card and the folding Subitems and Time entries cards.
 * Every field edits in place, so the page has no editor panel and no "…" menu.
 * A spec's page (#1080) leads with its Spec progress, and the description
 * shares the main column with the Items tab: its items as Start / Then /
 * Last.
 *
 * The page itself is the focused object, so E settles, B snoozes and Enter
 * renames as soon as it opens.
 */
/** The tabs of a spec's page. */
type SpecTab = "overview" | "items";

export function BacklogItemPage({ itemId }: { itemId: string }) {
  const state = useLocalState();
  const sourceItems = useSourceItems();
  const navigate = useNavigate();
  // The page the item was opened from, such as a Time day, which the back
  // link and the item links below keep.
  const { from } = useSearch({ from: "/app/backlog/$itemId" });
  const backLink = getBacklogItemBackLink(from);
  const now = useNow();
  const iconData = useWorkItemIconData(state.projects);
  const focusRef = useRef<HTMLDivElement>(null);
  // The item on screen, so a settle or snooze that ends once the user left
  // its page opens nothing.
  const shownItemRef = useRef<string | undefined>(itemId);
  useEffect(() => {
    shownItemRef.current = itemId;
    return () => {
      shownItemRef.current = undefined;
    };
  }, [itemId]);
  const [editingTitle, setEditingTitle] = useState(false);
  // Set when the sidebar or a narrow row asked to reply (#1083).
  const [replyFocus, setReplyFocus] = useState<number | undefined>();
  const [addingSubitem, setAddingSubitem] = useState(false);
  // The item whose visit last closed the inline fields.
  const visitedItemRef = useRef<string | undefined>(undefined);
  // The split Start entry button, which New entry… anchors its popover to.
  const splitRef = useRef<HTMLSpanElement>(null);
  const workItem = state.workItems.find((item) => item._id === itemId);
  const commentSource = useCommentSource(workItem);
  const cards = useBacklogItemCards();
  const handoffMarks = useHandoffMarks();
  const { process } = useProcessReading(state, handoffMarks);
  const waitingSince = useWaitingSince();
  const [specTab, setSpecTab] = useState<SpecTab>("overview");
  const handoffs = useItemHandoffs(
    itemId,
    workItem?.projectId,
    workItem && getHandoffItemKeys(workItem),
  );

  /**
   * Edit and Add subitem have no panel here: they open the inline fields. Add
   * subitem opens the Subitems card while its name field is open.
   */
  function runHosted(action: "edit" | "add-subitem") {
    if (action === "edit") {
      setEditingTitle(true);
    } else {
      setAddingSubitem(true);
    }
  }

  const [returnNotice, setReturnNotice] =
    useState<BacklogItemReturnNotice | null>(null);
  // Opening the item clears its Returned mark; the page keeps saying why it
  // came back until the user leaves.
  useEffect(() => {
    const opened = localStore
      .snapshot()
      .workItems.find((workItem) => workItem._id === itemId);
    const captured = opened ? captureReturnNotice(opened, Date.now()) : null;
    // A second run for the same item, as in StrictMode, finds the mark cleared.
    setReturnNotice(
      (previous) => captured ?? (previous?.itemId === itemId ? previous : null),
    );
    localStore.markWorkItemOpened(itemId);
    // A new visit closes the inline fields. A second run for the same item,
    // as in StrictMode, keeps the field an `?action=` request just opened.
    if (visitedItemRef.current !== itemId) {
      visitedItemRef.current = itemId;
      setEditingTitle(false);
      setAddingSubitem(false);
      setReplyFocus(undefined);
      setSpecTab("overview");
    }
    focusRef.current?.focus({ preventScroll: true });
  }, [itemId]);
  // Each visit syncs a synced item both ways, so the page shows the
  // source's values and the item's estimate changes go out.
  useBacklogItemRefreshOnOpen(itemId);

  // The sidebar and the command palette ask for Edit and Add subitem with
  // `?action=`. Only enabled actions of the item run: Edit renames the item,
  // Add subitem opens the Subitems card on its name field.
  useActionRequest(({ action }) => {
    // Reply focuses the Needs you reply, which shows only while the item
    // is with the user.
    if (action === "reply-hand-back") {
      setReplyFocus(Date.now());
      return;
    }
    if (action !== "edit" && action !== "add-subitem") return;
    const currentState = localStore.snapshot();
    const current = currentState.workItems.find(
      (candidate) => candidate._id === itemId,
    );
    if (!current) return;
    const requested = getBacklogItemActions(
      current,
      readBacklogItemActionOptions(current, currentState, Date.now(), {
        otherSourceStateCount: getOtherSourceStates(current).length,
      }),
    ).find((candidate) => candidate.id === action);
    if (requested && !requested.disabledReason) {
      runHosted(action);
    }
  });

  const subitems = useMemo(
    () => (workItem ? getDirectChildWorkItems(workItem, state.workItems) : []),
    [workItem, state.workItems],
  );
  const plugins = useSourceToolPlugins();
  const entries = useMemo(
    () =>
      state.timesheetEntries
        .filter((entry) => entry.workItemId === itemId)
        .sort((left, right) => right.localDate.localeCompare(left.localDate)),
    [state.timesheetEntries, itemId],
  );
  const replyHoldsDraft = useNeedsYouReplyShown(workItem);

  if (!workItem) {
    return (
      <div className="backlog-item-page">
        <PageHeader backLink={backLink} />
        <Empty align="start" className="px-0">
          <EmptyHeader>
            <EmptyTitle>This backlog item no longer exists</EmptyTitle>
            <EmptyDescription>
              <Link to="/backlog">Go to the backlog</Link>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  const item = workItem;
  const isSpec = process.levelOf(item) === "spec";
  const specProgress = isSpec ? process.specProgressOf(item) : undefined;
  const isSnoozed = isBacklogItemSnoozed(item, now);
  // An archived item is read-only until Restore, like its Edit action.
  const readOnly = item.status === "archived";
  // The Needs you reply holds the draft: the comment editor leaves it there.
  const replyShown = replyHoldsDraft && !readOnly;
  const actions = getBacklogItemActions(
    item,
    readBacklogItemActionOptions(
      item,
      state,
      now,
      {
        settleOpensDialog: settleOpensDialog(item),
        otherSourceStateCount: getOtherSourceStates(item).length,
      },
      plugins,
    ),
  );
  const startAction = actions.find((action) => action.id === "start-entry");
  /** The split Start entry button's menu: what each way of logging time does. */
  const timeActions = actions
    .filter(
      (action) =>
        action.id === "start-entry" ||
        action.id === "stop-entry" ||
        action.id === "new-entry",
    )
    .map((action) => ({
      ...action,
      hint:
        action.id === "new-entry"
          ? "Log time without the clock"
          : action.id === "stop-entry"
            ? "Stop the clock on this item"
            : "Start the clock on this item now",
    }));
  const parent = resolveParentReference(item, state.workItems, sourceItems);
  const project = state.projects.find((entry) => entry._id === item.projectId);
  // The item's project, or Backlog without one, whichever page it was opened
  // from: the back link already returns there.
  const breadcrumb: PageBreadcrumbItem[] = [
    project
      ? {
          label: getLocalProjectDisplayName(project),
          icon: (
            <ProjectIcon
              icon={project.icon}
              color={project.color}
              className="ajour-sidebar-icon shrink-0"
            />
          ),
          to: "/projects/$projectId",
          params: { projectId: project._id },
        }
      : { label: "Backlog", to: "/backlog" },
    { label: item.title },
  ];
  const loggedMs = entries.reduce((sum, entry) => sum + entry.durationMs, 0);
  const progress = getCompletedEstimateShare(item);
  const notice = getVisitNotice(item, now, returnNotice);

  /**
   * Captures the sidebar's list as a settle or snooze of this item starts,
   * and returns what opens the next row once it is made (#488): the row after
   * it, else the one before it, else the Backlog page. Undo stays where the
   * user is.
   */
  function prepareOpenNext() {
    const currentId = item._id;
    const { isUsers } = process;
    const before = getSidebarBacklogItemIds(
      localStore.snapshot(),
      Date.now(),
      isUsers,
    );
    return () => {
      if (shownItemRef.current !== currentId) return;
      const next = pickNextItemId(
        before,
        getSidebarBacklogItemIds(localStore.snapshot(), Date.now(), isUsers),
        currentId,
      );
      if (next) {
        void navigate({
          to: "/backlog/$itemId",
          params: { itemId: next },
          search: from ? { from } : {},
        });
      } else {
        void navigate({ to: "/backlog" });
      }
    };
  }

  function runAction(
    actionId: BacklogItemActionId,
    options?: { askToSettle?: boolean },
  ) {
    const action = actions.find((candidate) => candidate.id === actionId);
    if (!action || action.disabledReason) return;

    if (actionId === "delete") {
      void navigate({ to: backLink.to, search: backLink.search as never });
    }
    runBacklogItemAction(
      localStore
        .snapshot()
        .workItems.find((current) => current._id === item._id) ?? item,
      actionId,
      runHosted,
      {
        ...options,
        onSettledOrSnoozed:
          actionId === "settle" || actionId === "snooze"
            ? prepareOpenNext()
            : undefined,
      },
    );
  }

  /** New entry on this item, in the titlebar's popover anchored to `button`. */
  function openNewEntry(button: HTMLElement) {
    openNewEntryEditor(
      { kind: "backlog-item", workItemId: item._id },
      getWorkItemEntryValues(item),
      button,
    );
  }

  // The header keeps the ways to work on the item. The moves that change
  // its lifecycle head the properties card (`BacklogItemLifecycleLine`,
  // #827). In the narrow view that card sits under the description and the
  // comments, so the header keeps them too, under the title.
  const headerButtons =
    item.status === "archived" ? (
      <span className="hidden narrow:contents">
        <Button variant="outline" onClick={() => runAction("restore")}>
          Restore
        </Button>
      </span>
    ) : item.status === "settled" ? (
      <span className="hidden narrow:contents">
        <Button variant="outline" onClick={() => runAction("unsettle")}>
          <UnsettleIcon data-icon="inline-start" /> Unsettle
        </Button>
      </span>
    ) : isSnoozed ? (
      <span className="hidden narrow:contents">
        <Button variant="outline" onClick={() => runAction("unsnooze")}>
          Unsnooze
        </Button>
      </span>
    ) : (
      <>
        {/* Start entry (Stop while the item's entry runs) is split: its arrow
            offers New entry…, which logs time without the clock (#513). */}
        <SplitButton
          ref={splitRef}
          variant={startAction ? "default" : "outline"}
          onClick={() => runAction(startAction ? "start-entry" : "stop-entry")}
          disabled={Boolean(startAction?.disabledReason)}
          title={startAction?.disabledReason}
          menuLabel="Other ways to log time"
          menuClassName="min-w-64"
          menu={
            <ObjectActionItems
              surface="button"
              actions={timeActions}
              keys={BACKLOG_ITEM_ACTION_KEYS}
              onAction={(actionId) => {
                if (actionId === "new-entry" && splitRef.current) {
                  openNewEntry(splitRef.current);
                } else {
                  runAction(actionId);
                }
              }}
            />
          }
        >
          {startAction ? (
            <>
              <PlayIcon data-icon="inline-start" /> Start entry
            </>
          ) : (
            <>
              <StopIcon data-icon="inline-start" /> Stop
            </>
          )}
        </SplitButton>
        {/* Absent without a handoff tool, as in the web build. */}
        <HandoffButton item={item} />
        <span className="hidden narrow:contents">
          <Button variant="ghost" onClick={() => runAction("snooze")}>
            <SnoozeIcon data-icon="inline-start" /> Snooze
          </Button>
          <Button
            variant="ghost"
            onClick={(event) =>
              runAction("settle", { askToSettle: event.shiftKey })
            }
          >
            <SettleIcon data-icon="inline-start" /> Settle
          </Button>
        </span>
      </>
    );
  // The description and comments: a spec's Overview tab, any other item's
  // main column.
  const overview = (
    <>
      <DescriptionSection item={item} readOnly={readOnly} />
      {commentSource ? (
        <BacklogItemComments
          itemId={item._id}
          source={commentSource}
          prepareOpenNext={prepareOpenNext}
          draftInReply={replyShown}
        />
      ) : null}
    </>
  );

  return (
    <div className="backlog-page-stack">
      <div className="backlog-page-main overflow-y-auto">
        <div
          ref={focusRef}
          tabIndex={-1}
          data-focus-column="0"
          data-backlog-item-id={item._id}
          className="backlog-item-page"
          aria-label={item.title}
          onKeyDown={(event) =>
            handleItemKeyDown(event, {
              actions,
              keys: BACKLOG_ITEM_ACTION_KEYS,
              onAction: (actionId, { shortcutId }) =>
                runAction(actionId, {
                  askToSettle: shortcutId === "item.settle-ask",
                }),
            })
          }
        >
          <PageHeader breadcrumb={breadcrumb} backLink={backLink} />

          <header className="backlog-item-page-header">
            <WorkItemIcon
              icon={resolveWorkItemIcon(item, iconData)}
              className="mt-1.5"
            />
            <div className="min-w-0 flex-1">
              <InlineTitle
                item={item}
                editing={editingTitle}
                readOnly={readOnly}
                onEditingChange={setEditingTitle}
              />
              <div className="backlog-item-page-meta">
                {/* Plain text: the breadcrumb and the properties already name
                    the project, and a chip here only tagged (council round 9).
                    The source state, project and link sit in the properties'
                    source section. */}
                {item.sourceWorkItemType ? (
                  <span>{item.sourceWorkItemType}</span>
                ) : item.source === "manual" ? (
                  <span>Manual item</span>
                ) : null}
                {parent ? (
                  <WorkItemReferenceLink
                    reference={parent}
                    parent
                    from={from}
                  />
                ) : null}
              </div>
            </div>
            {/* The item's actions sit beside its title, the content they act
                on, as on every page that edits in place (council round 3). */}
            <div
              role="group"
              aria-label="Item actions"
              className="backlog-item-page-actions"
            >
              {headerButtons}
              {!readOnly && (item.status === "settled" || isSnoozed) ? (
                <Button
                  variant="ghost"
                  onClick={(event) => openNewEntry(event.currentTarget)}
                >
                  <AddIcon data-icon="inline-start" /> New entry
                </Button>
              ) : null}
            </div>
          </header>

          {notice ? (
            <p className="text-xs text-muted-foreground">{notice}</p>
          ) : null}
          {readOnly ? null : (
            <NeedsYouReply item={item} focusRequest={replyFocus} />
          )}

          <div className="backlog-item-page-columns">
            {/* The key resets the description editor and the comment drafts
                when another item opens. It sits on the column, not on each
                child: siblings sharing a key leave the old item's description
                on the page. */}
            <div key={item._id} className="flex min-w-0 flex-col gap-6">
              {/* The figures open the main column, so the side cards start
                  level with them (council round 7). */}
              {/* The estimates and their bar form one group; logged time, a
                  clock and not part of the bar, sits beside it behind a
                  hairline (council rounds 11 and 12). */}
              <FigureRow className="items-end">
                {/* A spec leads with its Spec progress, the page's one 28px
                    number; Remaining then reads as the others do. Lifted as
                    Logged is, so its value shares the estimates' baseline. */}
                {specProgress ? (
                  <Figure
                    label={`Spec progress · ${SPEC_PROGRESS_WORDS[specProgress.progress]}`}
                    size="figure"
                    className="mb-[13px]"
                  >
                    {specProgress.done} of {specProgress.total}
                  </Figure>
                ) : null}
                <div className="flex w-fit max-w-full flex-col gap-2.5">
                  {/* Remaining leads, first and the page's one 28px
                      number: it is what the dock shows as "43m left"
                      (council rounds 14 and 23). */}
                  {/* Values share a baseline, as on the project page. */}
                  <FigureRow className="items-end">
                    {ESTIMATE_FIGURES.map((figure) => (
                      <EstimateFigure
                        key={figure.key}
                        item={item}
                        field={figure.key}
                        label={figure.label}
                        size={
                          figure.key === "remainingEstimateHours" &&
                          !specProgress
                            ? "figure"
                            : undefined
                        }
                        conflict={Boolean(
                          item.estimateSync?.[figure.key]?.conflict,
                        )}
                        readOnly={readOnly}
                      />
                    ))}
                  </FigureRow>
                  <div
                    className="backlog-item-progress"
                    role="progressbar"
                    aria-label="Completed of the original estimate"
                    aria-valuenow={Math.round(progress * 100)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <div style={{ width: `${progress * 100}%` }} />
                  </div>
                </div>
                {/* Lifted by the estimates' bar and its gap, so its value
                    shares their baseline. */}
                <Figure
                  label="Logged in Ajour"
                  className="backlog-item-logged mb-[13px] border-l border-border pl-8"
                >
                  {formatClockDuration(loggedMs)}
                </Figure>
              </FigureRow>
              {isSpec ? (
                <Tabs
                  value={specTab}
                  onValueChange={(value) => setSpecTab(value as SpecTab)}
                  className="min-w-0"
                >
                  <WatchesBacklog />
                  <TabsList
                    variant="line"
                    className="h-auto w-full justify-start gap-4 rounded-none border-b border-border bg-transparent p-0"
                  >
                    <TabsTrigger value="overview" className="flex-none px-0">
                      Overview
                    </TabsTrigger>
                    <TabsTrigger value="items" className="flex-none px-0">
                      Items{" "}
                      <Value tone="muted">
                        {specItemCount(process.blockingOrderOf(item))}
                      </Value>
                    </TabsTrigger>
                  </TabsList>
                  <TabsContent
                    value="overview"
                    className="mt-3 flex min-w-0 flex-col"
                  >
                    {overview}
                  </TabsContent>
                  <TabsContent value="items" className="mt-3 min-w-0">
                    <BacklogSpecItems
                      spec={item}
                      process={process}
                      workflowStates={state.workflowStates}
                      from={from}
                    />
                  </TabsContent>
                </Tabs>
              ) : (
                <div className="flex min-w-0 flex-col">{overview}</div>
              )}
            </div>
            <div className="backlog-item-side-cards">
              <section
                className="backlog-item-card backlog-item-properties-card"
                aria-label="Properties"
              >
                {/* The item's lifecycle and the moves that change it, then
                    the properties, which leave the Lifecycle row to it. */}
                <BacklogItemLifecycleLine
                  item={item}
                  isSnoozed={isSnoozed}
                  actions={actions}
                  onAction={runAction}
                />
                {/* A synced item's source rows and its refresh are the
                    properties' source section (#653). */}
                <BacklogItemProperties
                  item={item}
                  state={state}
                  lifecycleRow={false}
                />
              </section>
              {/* What in the spec waits on the user (#1081). */}
              {isSpec ? (
                <NeedsYouCard
                  spec={item}
                  process={process}
                  since={waitingSince}
                  now={now}
                  from={from}
                  open={cards.needsYouOpen}
                  onOpenChange={(needsYouOpen) =>
                    updateBacklogItemCards({ needsYouOpen })
                  }
                />
              ) : null}
              {/* Which handoff threads work on the spec (#1088). */}
              {isSpec ? (
                <AgentsCard
                  spec={item}
                  process={process}
                  workItems={state.workItems}
                  now={now}
                  from={from}
                  open={cards.agentsOpen}
                  onOpenChange={(agentsOpen) =>
                    updateBacklogItemCards({ agentsOpen })
                  }
                />
              ) : null}
              {/* Every item takes subitems, at any depth (ADR 0037). */}
              <SubitemsCard
                parent={item}
                subitems={subitems}
                workflowStates={state.workflowStates}
                iconData={iconData}
                from={from}
                open={resolveSubitemsOpen(cards.subitemsOpen, subitems.length)}
                onOpenChange={(subitemsOpen) =>
                  updateBacklogItemCards({ subitemsOpen })
                }
                readOnly={readOnly}
                adding={addingSubitem}
                onAdd={() => runHosted("add-subitem")}
                onAddingClose={(escaped) => {
                  setAddingSubitem(false);
                  // Escape gives the keys back to the page, as on the title.
                  if (escaped) focusRef.current?.focus({ preventScroll: true });
                }}
              />
              {handoffs.shown ? (
                <HandoffsCard
                  itemId={itemId}
                  item={item}
                  handoffs={handoffs.records}
                  tools={handoffs.tools}
                  offers={handoffs.offers}
                  pending={handoffs.pending}
                  worktrees={handoffs.worktrees}
                  folders={handoffs.folders}
                  onWorktreesChanged={handoffs.reloadWorktrees}
                  onLink={handoffs.link}
                  onDismiss={handoffs.dismiss}
                  now={now}
                  open={cards.handoffsOpen}
                  onOpenChange={(handoffsOpen) =>
                    updateBacklogItemCards({ handoffsOpen })
                  }
                />
              ) : null}
              <TimeEntriesCard
                entries={entries}
                loggedMs={loggedMs}
                open={cards.timeEntriesOpen}
                onOpenChange={(timeEntriesOpen) =>
                  updateBacklogItemCards({ timeEntriesOpen })
                }
                onAdd={readOnly ? undefined : openNewEntry}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** A spec page shows backlog items, so it keeps them fresh (#1073). */
function WatchesBacklog() {
  useWatchBacklog();
  return null;
}
