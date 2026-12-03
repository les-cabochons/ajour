import { useSyncExternalStore } from "react";
import {
  DECK_FILTER_FIELDS,
  DECK_SECTION_TITLES,
  type DeckFilter,
  type DeckSectionId,
} from "@/domain/deck/deck-list";
import { recordDeviceSettingChange } from "@/lib/preference-events";
import { createSearchBoxState } from "@/lib/search-box-state";

/**
 * Deck's list on this device: its filters and the sections the user folded.
 * Like Backlog's view, they live outside the local app state, so they are
 * never exported. The search is the page's own and is never saved.
 */
export interface DeckViewPreferences {
  filters: DeckFilter[];
  folded: DeckSectionId[];
}

export const DECK_VIEW_STORAGE_KEY = "ajour.deck-view";

const DEFAULT_VIEW: DeckViewPreferences = { filters: [], folded: [] };

/** Unknown or broken values fall back to the defaults, field by field. */
export function parseDeckView(value: string | null): DeckViewPreferences {
  try {
    const parsed = value
      ? (JSON.parse(value) as Partial<DeckViewPreferences>)
      : {};
    return {
      filters: Array.isArray(parsed.filters)
        ? parsed.filters.filter(
            (filter): filter is DeckFilter =>
              typeof filter?.value === "string" &&
              Object.hasOwn(DECK_FILTER_FIELDS, filter.field),
          )
        : [],
      folded: Array.isArray(parsed.folded)
        ? parsed.folded.filter((id): id is DeckSectionId =>
            Object.hasOwn(DECK_SECTION_TITLES, id),
          )
        : [],
    };
  } catch {
    return DEFAULT_VIEW;
  }
}

function read(): DeckViewPreferences {
  try {
    return parseDeckView(window.localStorage.getItem(DECK_VIEW_STORAGE_KEY));
  } catch {
    // Storage can be unavailable under restrictive privacy settings.
    return DEFAULT_VIEW;
  }
}

let current: DeckViewPreferences | undefined;
const listeners = new Set<() => void>();

function get() {
  current ??= read();
  return current;
}

/** Changes the filters or folded sections and saves them for this device. */
export function updateDeckView(patch: Partial<DeckViewPreferences>) {
  const before = get();
  current = { ...before, ...patch };
  // The filters' values are names and stay out of the event (ADR 0011).
  recordDeviceSettingChange(
    "deck_view",
    { filters: before.filters.length, folded: before.folded.join(",") },
    { filters: current.filters.length, folded: current.folded.join(",") },
    ["folded"],
  );
  try {
    window.localStorage.setItem(DECK_VIEW_STORAGE_KEY, JSON.stringify(current));
  } catch {
    // The view then only lasts for this session.
  }
  listeners.forEach((listener) => listener());
}

export function useDeckView() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get,
    () => DEFAULT_VIEW,
  );
}

/** Forgets the view read from storage, so a test starts from it again. */
export function resetDeckViewForTests() {
  current = undefined;
}

/** Deck's search box, see `lib/search-box-state.ts`. */
const deckSearch = createSearchBoxState();

export const updateDeckSearch = deckSearch.update;
export const useDeckSearch = deckSearch.use;
