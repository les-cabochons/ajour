import { useEffect, useMemo, useRef, useState } from "react";
import { RiAddLine, RiRefreshLine as Refresh } from "@remixicon/react";
import { MessagePanel } from "@/components/app-surface";
import { ExpandingSearch } from "@/components/expanding-search";
import {
  colorFilterOption,
  FilterMenu,
  type FilterMenuOption,
} from "@/components/filter-menu";
import { ListTooltip } from "@/components/list-tooltip";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import {
  createDeckSearch,
  DECK_FILTER_FIELDS,
  deckFilterOptions,
  matchesDeckFilters,
  type DeckFilterField,
} from "@/domain/deck/deck-list";
import {
  addDeckSection,
  changeDeckSection,
  deleteDeckSection,
  moveDeckSection,
} from "@/domain/deck/deck-section-edits";
import {
  DEFAULT_DECK_SECTIONS,
  evaluateDeckSections,
  type DeckSectionDefinition,
} from "@/domain/deck/deck-sections";
import { deckStackIndex, deckStackOf } from "@/domain/deck/stacks";
import { selectVisiblePullRequests } from "@/domain/pull-requests/pull-request-lifecycle";
import { BacklogShelf } from "@/features/backlog/backlog-shelf";
import { keepUndo, offerUndo } from "@/features/feedback/undo-toast";
import { useCodeHostConnections } from "@/lib/code-host-connections";
import {
  updateDeckSearch,
  updateDeckView,
  useDeckSearch,
  useDeckView,
} from "@/lib/deck-view";
import { useIsNarrowView } from "@/lib/use-narrow-view";
import { useDeckSections, useLocalState } from "@/lib/local-hooks";
import { syncCodeHostConnection } from "@/lib/app-api";
import { localStore } from "@/lib/local-store";
import { useNow } from "@/lib/use-now";
import {
  DeckPageMenu,
  DeckSectionActions,
  DeckSectionEditor,
} from "./deck-section-editor";
import { PullRequestListHeader, PullRequestRow } from "./pull-request-row";
import { reviewKeyOf } from "./review-start";
import { useHandoffs } from "@/lib/handoffs";
import { PullRequestReview } from "./pull-request-review";

/**
 * Deck: the pull requests the user authored or was asked to review, and one
 * pull request's review page at `/deck/$itemId` (`PullRequestReview`). The view is called Deck; what it lists are pull requests.
 */
export function DeckPage({ itemId }: { itemId?: string }) {
  const state = useLocalState();
  const { overview, groups } = useCodeHostConnections();
  // The pull requests the review bot reviewed (#987), read once for the list.
  const handoffs = useHandoffs();
  const botReviewed = useMemo(
    () =>
      new Set(
        handoffs.flatMap((record) =>
          record.pullRequest?.bot ? [record.pullRequest.key] : [],
        ),
      ),
    [handoffs],
  );
  const now = useNow();
  const pullRequests = state.pullRequests;
  const items = useMemo(
    () => selectVisiblePullRequests(pullRequests ?? [], overview, now),
    [pullRequests, overview, now],
  );
  const item = itemId ? items.find((entry) => entry._id === itemId) : undefined;
  // Stacks are found once per change of the list, never per render (#788).
  const stack = useMemo(
    () => (item ? deckStackOf(item, items) : undefined),
    [item, items],
  );
  const stackRows = useMemo(
    () => (itemId ? undefined : deckStackIndex(items)),
    [itemId, items],
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const narrow = useIsNarrowView();
  const view = useDeckView();
  const { query } = useDeckSearch();
  const search = useMemo(() => createDeckSearch(query), [query]);
  const shown = useMemo(() => {
    if (itemId) return [];
    return items.filter(
      (entry) =>
        matchesDeckFilters(entry, view.filters) && search.matches(entry),
    );
  }, [itemId, items, search, view.filters]);
  // Each field's values and counts, once per change of the list, not per
  // chip and render.
  const filterOptions = useMemo(
    () =>
      Object.fromEntries(
        (Object.keys(DECK_FILTER_FIELDS) as DeckFilterField[]).map((field) => [
          field,
          itemId ? [] : deckFilterOptions(items, field).map(colorFilterOption),
        ]),
      ) as Record<DeckFilterField, FilterMenuOption[]>,
    [itemId, items],
  );
  // Every section shows, an empty one with its count of 0; a stack's
  // layers in one section follow each other.
  const definitions = useDeckSections();
  const sections = useMemo(
    () =>
      itemId
        ? []
        : evaluateDeckSections(shown, definitions, {
            now,
            stacks: stackRows,
          }),
    [itemId, shown, definitions, now, stackRows],
  );
  const [editingId, setEditingId] = useState<string>();
  const editing = definitions.find((section) => section.id === editingId);
  /**
   * Saves the sections. A change in the editor is undone with Cmd+Z; a
   * delete or a reset offers its Undo toast. A section gone takes its fold
   * on this device with it.
   */
  function saveSections(
    next: readonly DeckSectionDefinition[] | undefined,
    toast?: string,
  ) {
    const token = localStore.setDeckSections(next);
    const label = { title: toast ?? "Edited a section", subject: "sections" };
    if (toast) offerUndo(token, label);
    else keepUndo(token, label);
    const kept = new Set((next ?? DEFAULT_DECK_SECTIONS).map((s) => s.id));
    if (view.folded.some((id) => !kept.has(id)))
      updateDeckView({ folded: view.folded.filter((id) => kept.has(id)) });
  }
  function deleteSection(id: string) {
    if (editingId === id) setEditingId(undefined);
    saveSections(deleteDeckSection(definitions, id), "Deleted section");
  }
  const visibleItemId = item?._id;
  useEffect(() => {
    if (visibleItemId)
      localStore.changePullRequest(visibleItemId, { type: "open" });
  }, [visibleItemId]);
  async function refresh() {
    if (syncing) return;
    setSyncing(true);
    setError(null);
    const results = await Promise.allSettled(
      groups.flatMap((group) =>
        group.connections.map((connection) =>
          syncCodeHostConnection(group.plugin.id, connection.id),
        ),
      ),
    );
    const failures = results.filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failures.length)
      setError(
        failures
          .map((failure) =>
            failure.reason instanceof Error
              ? failure.reason.message
              : "Unable to sync pull requests.",
          )
          .join(" "),
      );
    setSyncing(false);
  }
  const connectionCount = groups.reduce(
    (count, group) => count + group.connections.length,
    0,
  );
  const hasConnection = connectionCount > 0;
  const narrowed = view.filters.length > 0 || search.active;
  const onPlate = sections.some(
    (section) => section.badge && section.items.length > 0,
  );
  const syncButton = (
    <Button
      variant="outline"
      disabled={syncing || !hasConnection}
      onClick={() => void refresh()}
    >
      <Refresh
        data-icon="inline-start"
        className={syncing ? "animate-spin" : ""}
      />
      {syncing ? "Syncing…" : "Sync"}
    </Button>
  );
  const pageMenu = (
    <DeckPageMenu onReset={() => saveSections(undefined, "Reset sections")} />
  );
  const filters = (part: "all" | "button" | "chips") => (
    <FilterMenu
      fields={DECK_FILTER_FIELDS}
      filters={view.filters}
      options={(field) => filterOptions[field]}
      onChange={(next) => updateDeckView({ filters: next })}
      onSearch={(text) => updateDeckSearch({ open: true, query: text })}
      label="Add Deck filter"
      part={part}
    />
  );
  if (!groups.length)
    return (
      <div className="p-4 desktop:p-6">
        <MessagePanel>
          Activate a code host plugin in Settings to use Deck.
        </MessagePanel>
      </div>
    );
  if (itemId)
    return !item ? (
      <div className="backlog-item-page">
        <PageHeader backLink={{ label: "Deck", to: "/deck" }} />
        <MessagePanel>
          This pull request is no longer in the local list.
        </MessagePanel>
      </div>
    ) : (
      // Another pull request starts with its drawer closed, its own viewed
      // marks, no ask, no composer open and an empty chat. The review page
      // lays itself out, beside its chat panel.
      <PullRequestReview
        key={item._id}
        pullRequest={item}
        now={now}
        stack={stack}
      />
    );
  return (
    <div className="backlog-page-stack">
      <div className="backlog-page-main backlog-workspace-main">
        {/* The narrow view keeps the title, Deck's one heading, and moves
            Search, Filter and Sync to the toolbar row under it. */}
        <PageHeader
          title="Deck"
          meta={items.length}
          actions={
            narrow ? undefined : (
              <>
                <DeckSearch />
                {filters("button")}
                {syncButton}
                {pageMenu}
              </>
            )
          }
        />
        {narrow ? (
          <div className="backlog-workspace-filterbar">
            <DeckSearch />
            {filters("all")}
            {syncButton}
            {pageMenu}
          </div>
        ) : view.filters.length > 0 ? (
          <div className="backlog-workspace-filterbar">{filters("chips")}</div>
        ) : null}
        {error ? <MessagePanel role="alert">{error}</MessagePanel> : null}
        {!hasConnection ? (
          <MessagePanel>
            Add a code host connection in Plugins settings to sync pull
            requests.
          </MessagePanel>
        ) : null}
        <div
          ref={scrollRef}
          className="backlog-workspace-scroll deck-list-scroll"
          data-focus-scope
        >
          <ListTooltip scope={scrollRef} />
          {/* Inside the scroller, so the scrollbar narrows it as it narrows
              the rows; each row describes itself to a screen reader. */}
          <PullRequestListHeader />
          {narrowed && !shown.length ? (
            <div className="deck-list-empty">
              <p>No matching pull requests</p>
              <p>Change the search or the filters to see more pull requests.</p>
            </div>
          ) : !narrowed && !onPlate ? (
            <p className="deck-list-empty">
              No pull requests need your attention.
            </p>
          ) : null}
          {sections.map((section, index) => (
            <BacklogShelf
              key={section.id}
              label={section.name}
              count={section.items.length}
              empty="No pull requests"
              action={
                <DeckSectionActions
                  name={section.name}
                  sort={definitions[index]!.sort}
                  first={index === 0}
                  last={index === sections.length - 1}
                  onSort={(sort) =>
                    saveSections(
                      changeDeckSection(definitions, section.id, { sort }),
                    )
                  }
                  onEdit={() => setEditingId(section.id)}
                  onMove={(by) =>
                    saveSections(moveDeckSection(definitions, section.id, by))
                  }
                  onDelete={() => deleteSection(section.id)}
                />
              }
              open={!view.folded.includes(section.id)}
              onToggle={() =>
                updateDeckView({
                  folded: view.folded.includes(section.id)
                    ? view.folded.filter((id) => id !== section.id)
                    : [...view.folded, section.id],
                })
              }
            >
              {section.items.map((entry) => (
                <div key={entry._id} role="listitem">
                  <PullRequestRow
                    item={entry}
                    now={now}
                    stack={stackRows?.get(entry._id)}
                    botReviewed={botReviewed.has(reviewKeyOf(entry))}
                    showConnection={connectionCount > 1}
                    alwaysLive={narrow}
                  />
                </div>
              ))}
            </BacklogShelf>
          ))}
          <Button
            variant="ghost"
            size="sm"
            className="deck-add-section"
            onClick={() => {
              const id = `section_${crypto.randomUUID()}`;
              saveSections(addDeckSection(definitions, id));
              setEditingId(id);
            }}
          >
            <RiAddLine data-icon="inline-start" />
            Add section
          </Button>
        </div>
      </div>
      <DeckSectionEditor
        section={editing}
        items={items}
        onOpenChange={(open) => {
          if (!open) setEditingId(undefined);
        }}
        onChange={(patch) =>
          editing &&
          saveSections(changeDeckSection(definitions, editing.id, patch))
        }
        onDelete={() => editing && deleteSection(editing.id)}
      />
    </div>
  );
}

/** Deck's Search, the expanding box Backlog has, before Filter. */
function DeckSearch() {
  const state = useDeckSearch();
  return (
    <ExpandingSearch
      state={state}
      onChange={updateDeckSearch}
      label="Search pull requests"
      className="w-44 narrow:w-auto narrow:flex-1"
    />
  );
}
