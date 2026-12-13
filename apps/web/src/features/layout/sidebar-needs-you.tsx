import {
  memo,
  useCallback,
  useMemo,
  useState,
  type KeyboardEvent,
} from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { RiArrowDownSLine as ChevronDown } from "@remixicon/react";
import { TooltipButton } from "@/components/tooltip-button";
import {
  WITH_YOU_FILTER,
  orderBacklogItems,
} from "@/domain/backlog/backlog-view";
import { orderByWait, waitLabel } from "@/domain/backlog/needs-you";
import type { SidebarMatcher } from "@/domain/backlog/sidebar-filter";
import { getParentWorkItem } from "@/domain/backlog/work-item-hierarchy";
import type { LocalWorkItem } from "@/domain/local-state";
import { getBacklogItemOriginFor } from "@/features/backlog/backlog-item-search";
import { useNeedsYou } from "@/features/backlog/use-process-reading";
import {
  WorkItemIcon,
  resolveWorkItemIcon,
  useWorkItemIconData,
} from "@/features/backlog/work-item-icons";
import { updateBacklogSearch } from "@/lib/backlog-search";
import { updateBacklogView } from "@/lib/backlog-view-settings";
import { useWatchBacklog } from "@/lib/backlog-watch";
import {
  BACKLOG_ITEM_ROW_KEYS,
  OPEN_BACKLOG_ITEM_ACTION,
  OPEN_PARENT_ACTION,
  handleItemKeyDown,
} from "@/lib/item-keys";
import { useLocalStateField } from "@/lib/local-hooks";
import { localStore } from "@/lib/local-store";
import {
  updateSidebarLayout,
  useSidebarLayoutField,
} from "@/lib/sidebar-layout";
import { openModifiedSourceClick } from "@/lib/source-navigation";
import { useNow } from "@/lib/use-now";

/** Rows shown before "Show more", as in Settled. */
const PAGE_SIZE = 20;

type IconData = ReturnType<typeof useWorkItemIconData>;

/** Rows on screen keep their items fresh, at the 1-minute tier (#1073). */
function WatchesBacklog() {
  useWatchBacklog();
  return null;
}

/**
 * One item with the user: its type icon, its title and how long it has
 * waited. No menu, tooltip or hover control: the row opens the item, so a
 * long section costs a plain row each on every page (`just ui-perf`). Its
 * keys are the work list's: ↑ and ↓ move between rows, Enter opens the
 * item and Shift+Enter its parent.
 */
const NeedsYouRow = memo(function NeedsYouRow({
  item,
  age,
  selected,
  iconData,
  onOpen,
}: {
  item: LocalWorkItem;
  age: string | undefined;
  selected: boolean;
  iconData: IconData;
  onOpen: (item: LocalWorkItem) => void;
}) {
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    // The parent is looked up at the key press, so a row re-renders for its
    // own item only.
    const parent = getParentWorkItem(item, localStore.snapshot().workItems);
    handleItemKeyDown(event, {
      actions: [
        OPEN_BACKLOG_ITEM_ACTION,
        ...(parent ? [OPEN_PARENT_ACTION] : []),
      ],
      keys: BACKLOG_ITEM_ROW_KEYS,
      onAction: (actionId) =>
        onOpen(actionId === "open-parent" && parent ? parent : item),
    });
  }
  return (
    <div
      role="link"
      tabIndex={0}
      data-focus-column="0"
      data-needs-you-item-id={item._id}
      aria-current={selected ? "page" : undefined}
      className={
        "sidebar-needs-you-row flex h-7 shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 text-sm outline-none hover:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring" +
        (selected ? " bg-foreground/[0.07]" : "")
      }
      onClick={(event) => {
        if (!openModifiedSourceClick(event, item.sourceUrl)) onOpen(item);
      }}
      onKeyDown={onKeyDown}
    >
      <WorkItemIcon icon={resolveWorkItemIcon(item, iconData)} />
      <span data-row-title className="min-w-0 flex-1 truncate">
        {item.title}
      </span>
      {age ? (
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {age}
        </span>
      ) : null}
    </div>
  );
});

/**
 * The collapsible Needs you section of the sidebar work list (#1081): the
 * items with the user, longest waiting first, each with how long it has
 * waited. The chevron folds it; the heading applies the With: You filter
 * to Backlog. Shown while `matcher` accepts any. It reads only the items,
 * the ordering, the process and the handoffs, so a store write that changes
 * none of them renders nothing, and it is memoized against the sidebar's
 * own renders.
 */
export const SidebarNeedsYou = memo(function SidebarNeedsYou({
  pathname,
  matcher,
}: {
  pathname: string;
  matcher: SidebarMatcher;
}) {
  const { items, since } = useNeedsYou();
  const expanded = useSidebarLayoutField("needsYouOpen");
  const now = useNow(60_000);
  const projects = useLocalStateField("projects");
  const iconData = useWorkItemIconData(projects);
  const navigate = useNavigate();
  const router = useRouter();
  const [shown, setShown] = useState(PAGE_SIZE);
  const sortMode = useLocalStateField("backlogSortMode");
  const workItems = useLocalStateField("workItems");
  // Equal waits, as from one pass, keep Backlog's ordering, as the page
  // its heading opens lists them.
  const listed = useMemo(() => {
    const shown = items.filter((item) => matcher.workItem(item));
    return shown.length > 1
      ? orderByWait(
          orderBacklogItems(shown, workItems, sortMode),
          (id) => since[id],
        )
      : shown;
  }, [items, matcher, since, workItems, sortMode]);
  const open = useCallback(
    (item: LocalWorkItem) =>
      void navigate({
        to: "/backlog/$itemId",
        params: { itemId: item._id },
        search: { from: getBacklogItemOriginFor(router.state.location) },
      }),
    [navigate, router],
  );
  if (listed.length === 0) return null;

  return (
    <section
      aria-label="Backlog items that need you"
      className="flex shrink-0 flex-col"
    >
      <div className="flex w-full shrink-0 items-center gap-0.5 px-2 pt-3 pb-1 text-xs font-medium text-muted-foreground">
        <TooltipButton
          aria-expanded={expanded}
          label={expanded ? "Collapse Needs you" : "Expand Needs you"}
          side="right"
          className="-ml-1 flex size-4 items-center justify-center rounded-sm outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
          onClick={() => updateSidebarLayout({ needsYouOpen: !expanded })}
        >
          <ChevronDown
            className={
              "size-3.5 transition-transform motion-reduce:transition-none" +
              (expanded ? "" : " -rotate-90")
            }
          />
        </TooltipButton>
        <button
          type="button"
          className="flex min-w-0 items-center gap-1 rounded-sm outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
          title="Show the items with you in Backlog, longest waiting first"
          onClick={() => {
            // The list, where rows say why, with every row the section
            // lists: a subitem or a settled item stays in view whatever
            // Display hid, and no search left from earlier narrows it.
            updateBacklogView({
              filters: [WITH_YOU_FILTER],
              layout: "list",
              showSubitems: true,
              showSettled: true,
            });
            updateBacklogSearch({ open: false, query: "" });
            void navigate({ to: "/backlog" });
          }}
        >
          Needs you
          <span className="font-normal tabular-nums">{listed.length}</span>
        </button>
      </div>
      {expanded ? (
        <>
          <WatchesBacklog />
          {listed.slice(0, shown).map((item) => (
            <NeedsYouRow
              key={item._id}
              item={item}
              age={waitLabel(since[item._id], now)}
              selected={pathname === `/backlog/${item._id}`}
              iconData={iconData}
              onOpen={open}
            />
          ))}
          {listed.length > shown ? (
            <button
              type="button"
              className="px-2 py-1 text-left text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setShown(shown + PAGE_SIZE)}
            >
              Show more
            </button>
          ) : null}
        </>
      ) : null}
    </section>
  );
});
