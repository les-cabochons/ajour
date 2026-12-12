import { webcrypto } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_DECK_SECTIONS,
  type DeckSectionDefinition,
} from "@/domain/deck/deck-sections";

/*
 * Deck's sections in the local data (#1033): absent means the defaults,
 * each change is undoable, and they come back after a restart.
 */

const STORAGE_KEY = "ajour.local-state.v2";

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("crypto", {
    getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
    randomUUID: () => `uuid-${Math.random().toString(16).slice(2)}`,
  });
  const storage = new Map<string, string>();
  const localStorage = {
    get length() {
      return storage.size;
    },
    key: (index: number) => [...storage.keys()][index] ?? null,
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
    clear: () => storage.clear(),
  };
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
    localStorage,
    sessionStorage: localStorage,
  });
});

const renamed: DeckSectionDefinition[] = DEFAULT_DECK_SECTIONS.map((section) =>
  section.id === "drafts" ? { ...section, name: "Not ready" } : section,
);

// Each test loads the local store afresh, which takes seconds on a busy
// machine running the whole suite.
describe("Deck sections in the local data", { timeout: 20_000 }, () => {
  it("starts without sections, meaning the defaults", async () => {
    const { localStore } = await import("./local-store");
    expect(localStore.snapshot().deckSections).toBeUndefined();
  });

  it("changes the sections with Undo, and Undo of a reset puts them back", async () => {
    const { localStore } = await import("./local-store");

    const token = localStore.setDeckSections(renamed);
    expect(localStore.snapshot().deckSections).toEqual(renamed);
    expect(localStore.undo(token!)).toBe("restored");
    expect(localStore.snapshot().deckSections).toBeUndefined();

    localStore.setDeckSections(renamed);
    const reset = localStore.setDeckSections(undefined);
    expect(localStore.snapshot().deckSections).toBeUndefined();
    expect(localStore.undo(reset!)).toBe("restored");
    expect(localStore.snapshot().deckSections).toEqual(renamed);
  });

  it("refuses an Undo once the sections changed again", async () => {
    const { localStore } = await import("./local-store");
    const token = localStore.setDeckSections(renamed);
    localStore.setDeckSections(DEFAULT_DECK_SECTIONS.slice(1));
    expect(localStore.undo(token!)).toBe("stale");
  });

  it("changes nothing, and offers no Undo, for the same sections", async () => {
    const { localStore } = await import("./local-store");
    localStore.setDeckSections(renamed);
    expect(localStore.setDeckSections(structuredClone(renamed))).toBeNull();
  });

  it("keeps the sections through a restart", async () => {
    const { localStore } = await import("./local-store");
    localStore.setDeckSections(renamed);

    vi.resetModules();
    const reloaded = (await import("./local-store")).localStore;
    expect(reloaded.snapshot().deckSections).toEqual(renamed);
  });

  it("keeps one section's new sort through a restart, and the others' own", async () => {
    const { localStore } = await import("./local-store");
    const { changeDeckSection } =
      await import("@/domain/deck/deck-section-edits");
    localStore.setDeckSections(
      changeDeckSection(DEFAULT_DECK_SECTIONS, "approved", {
        sort: { field: "title", direction: "asc" },
      }),
    );

    vi.resetModules();
    const reloaded = (await import("./local-store")).localStore;
    const sorts = Object.fromEntries(
      reloaded
        .snapshot()
        .deckSections!.map((section) => [section.id, section.sort]),
    );
    expect(sorts).toMatchObject({
      review: { field: "waited", direction: "desc" },
      approved: { field: "title", direction: "asc" },
      snoozed: { field: "returns", direction: "asc" },
      closed: { field: "closed", direction: "desc" },
    });
  });

  it("keeps a newer Ajour's sections as stored, through an edit and a restart", async () => {
    const newer = {
      id: "mine",
      name: "Mine",
      groups: [
        [
          { field: "author", negate: false, values: ["you"] },
          { field: "owner", negate: true, values: ["you"] },
          { field: "ci", negate: true, values: ["skipped"] },
        ],
      ],
      sort: { field: "updated", direction: "desc" },
      badge: true,
      pinned: true,
    };
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ deckSections: [newer] }),
    );
    const { localStore } = await import("./local-store");
    expect(localStore.snapshot().deckSections).toEqual([newer]);

    const { addDeckSection } = await import("@/domain/deck/deck-section-edits");
    localStore.setDeckSections(
      addDeckSection(localStore.snapshot().deckSections!, "later"),
    );
    vi.resetModules();
    const reloaded = (await import("./local-store")).localStore;
    expect(reloaded.snapshot().deckSections![0]).toEqual(newer);
  });
});
