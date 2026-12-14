import { useCallback, useSyncExternalStore } from "react";
import type { ActivityBlockRecord } from "@ajour/shared";
import {
  DEFAULT_DECK_SECTIONS,
  type DeckSectionDefinition,
} from "@/domain/deck/deck-sections";
import type { ImportedBrowserDraft } from "@/domain/local-state";
import { localStore } from "@/lib/local-store";

export function useLocalState() {
  return useSyncExternalStore(
    localStore.subscribe,
    localStore.snapshot,
    localStore.snapshot,
  );
}

/**
 * One field of the local app state. Unlike `useLocalState`, it re-renders
 * only when that field changes, so a component mounted on every page, such
 * as the sidebar's Needs you section, costs nothing on other writes.
 */
export function useLocalStateField<
  Key extends keyof ReturnType<typeof localStore.snapshot>,
>(key: Key): ReturnType<typeof localStore.snapshot>[Key] {
  const read = () => localStore.snapshot()[key];
  return useSyncExternalStore(localStore.subscribe, read, read);
}

export function useLocalTeam() {
  const state = useLocalState();
  return state.team
    ? { team: state.team, membership: { role: "owner" } }
    : null;
}

export function useLocalProjects() {
  return useLocalState().projects.filter(
    (project) => project.status === "active",
  );
}

/**
 * The saved entries and the running timers. Unlike `useLocalState`, it
 * re-renders only when one of the two changes, so many mounted pickers stay
 * cheap.
 */
export function useLocalTimeRecords() {
  const timesheetEntries = useSyncExternalStore(
    localStore.subscribe,
    () => localStore.snapshot().timesheetEntries,
    () => localStore.snapshot().timesheetEntries,
  );
  const timers = useSyncExternalStore(
    localStore.subscribe,
    () => localStore.snapshot().timers,
    () => localStore.snapshot().timers,
  );
  return { timesheetEntries, timers };
}

/**
 * What the review bot's runner reads (#987, #988): the pull requests, the
 * draft reviews, the bot's repositories and the review policy. Unlike
 * `useLocalState`, it re-renders only when one of them changes, so the
 * runner, mounted in the shell, costs nothing on other writes.
 */
export function useReviewBotState() {
  const read =
    <Key extends keyof ReturnType<typeof localStore.snapshot>>(key: Key) =>
    () =>
      localStore.snapshot()[key];
  const pullRequests = useSyncExternalStore(
    localStore.subscribe,
    read("pullRequests"),
    read("pullRequests"),
  );
  const deckDraftReviews = useSyncExternalStore(
    localStore.subscribe,
    read("deckDraftReviews"),
    read("deckDraftReviews"),
  );
  const deckReviewBots = useSyncExternalStore(
    localStore.subscribe,
    read("deckReviewBots"),
    read("deckReviewBots"),
  );
  const deckReviewPolicy = useSyncExternalStore(
    localStore.subscribe,
    read("deckReviewPolicy"),
    read("deckReviewPolicy"),
  );
  return { pullRequests, deckDraftReviews, deckReviewBots, deckReviewPolicy };
}

/**
 * Deck's sections, top to bottom: the user's, or the defaults while they
 * changed none (#1033). Re-renders only when they change. Deck's list, its
 * badge and the sidebar read them through this hook.
 */
export function useDeckSections(): readonly DeckSectionDefinition[] {
  const stored = useSyncExternalStore(
    localStore.subscribe,
    () => localStore.snapshot().deckSections,
    () => localStore.snapshot().deckSections,
  );
  return stored ?? DEFAULT_DECK_SECTIONS;
}

export function useLocalWorkItems() {
  return useLocalState().workItems;
}

export function useExtensionBridgeStatus() {
  return useLocalState().extensionBridgeStatus;
}

export function useUserPreferences() {
  return useLocalState().userPreferences;
}

export function useLocalTimeline(localDate: string) {
  useLocalState();
  return localStore.getTimeline(localDate);
}

export function useLocalTimelineActions() {
  return {
    assignBlock: useCallback(
      (block: ActivityBlockRecord, projectId: string) => {
        localStore.upsertEditedBlock({
          ...block,
          projectId,
          assignmentSource: "manual",
          status: "edited",
          locked: true,
        });
      },
      [],
    ),
    renameBlock: useCallback((block: ActivityBlockRecord, label: string) => {
      localStore.upsertEditedBlock({
        ...block,
        display: { ...block.display, label },
      });
    }, []),
    updateNote: useCallback((block: ActivityBlockRecord, note: string) => {
      localStore.upsertEditedBlock({
        ...block,
        note,
      });
    }, []),
    assignImportedBrowserDraft: useCallback(
      (draft: ImportedBrowserDraft, projectId: string) => {
        localStore.updateImportedBrowserDraft(draft._id, {
          projectId,
          status: projectId ? "assigned" : "draft",
          assignmentSource: projectId ? "manual" : "none",
          explanation: projectId
            ? "Assigned manually from the imported browser bucket."
            : "Assignment cleared. This bucket remains local until reviewed.",
        });
      },
      [],
    ),
    updateImportedBrowserDraftNote: useCallback(
      (draft: ImportedBrowserDraft, note: string) => {
        localStore.updateImportedBrowserDraft(draft._id, { note });
      },
      [],
    ),
    dismissBlock: localStore.dismissBlock,
    dismissImportedBrowserDraft:
      localStore.dismissImportedBrowserDraft.bind(localStore),
    commitBlock: localStore.commitBlock,
    commitImportedBrowserDraft:
      localStore.commitImportedBrowserDraft.bind(localStore),
    saveRuleFromBlock: localStore.saveRuleFromBlock,
    saveRuleFromImportedBrowserDraft:
      localStore.saveRuleFromImportedBrowserDraft.bind(localStore),
  };
}
