import { describe, expect, it } from "vitest";
import {
  parseBacklogItemCards,
  resolveSubitemsOpen,
} from "@/lib/backlog-item-cards";

describe("parseBacklogItemCards", () => {
  it("starts with Time entries closed, Subitems unchosen and the source section, Handoffs and Needs you open", () => {
    expect(parseBacklogItemCards(null)).toEqual({
      subitemsOpen: undefined,
      timeEntriesOpen: false,
      sourceOpen: true,
      handoffsOpen: true,
      needsYouOpen: true,
      agentsOpen: true,
    });
  });

  it("keeps the cards the user opened or closed", () => {
    expect(
      parseBacklogItemCards('{"subitemsOpen":true,"timeEntriesOpen":false}'),
    ).toEqual({
      subitemsOpen: true,
      timeEntriesOpen: false,
      sourceOpen: true,
      handoffsOpen: true,
      needsYouOpen: true,
      agentsOpen: true,
    });
    expect(parseBacklogItemCards('{"subitemsOpen":false}')).toEqual({
      subitemsOpen: false,
      timeEntriesOpen: false,
      sourceOpen: true,
      handoffsOpen: true,
      needsYouOpen: true,
      agentsOpen: true,
    });
    expect(parseBacklogItemCards('{"sourceOpen":false}')).toEqual({
      subitemsOpen: undefined,
      timeEntriesOpen: false,
      sourceOpen: false,
      handoffsOpen: true,
      needsYouOpen: true,
      agentsOpen: true,
    });
    expect(parseBacklogItemCards('{"handoffsOpen":false}')).toMatchObject({
      handoffsOpen: false,
    });
    expect(parseBacklogItemCards('{"needsYouOpen":false}')).toMatchObject({
      needsYouOpen: false,
    });
    expect(parseBacklogItemCards('{"agentsOpen":false}')).toMatchObject({
      agentsOpen: false,
    });
  });

  it("treats a broken saved value as unchosen", () => {
    expect(parseBacklogItemCards('{"timeEntriesOpen":"yes"}')).toEqual({
      subitemsOpen: undefined,
      timeEntriesOpen: false,
      sourceOpen: true,
      handoffsOpen: true,
      needsYouOpen: true,
      agentsOpen: true,
    });
    for (const broken of ["not json", "null", "[true]", '"open"']) {
      expect(parseBacklogItemCards(broken)).toEqual({
        subitemsOpen: undefined,
        timeEntriesOpen: false,
        sourceOpen: true,
        handoffsOpen: true,
        needsYouOpen: true,
        agentsOpen: true,
      });
    }
  });
});

describe("resolveSubitemsOpen", () => {
  it("opens a short list of subitems until the user chooses", () => {
    expect(resolveSubitemsOpen(undefined, 0)).toBe(false);
    expect(resolveSubitemsOpen(undefined, 1)).toBe(true);
    expect(resolveSubitemsOpen(undefined, 3)).toBe(true);
    expect(resolveSubitemsOpen(undefined, 4)).toBe(false);
  });

  it("keeps the user's choice", () => {
    expect(resolveSubitemsOpen(false, 2)).toBe(false);
    expect(resolveSubitemsOpen(true, 9)).toBe(true);
  });
});
