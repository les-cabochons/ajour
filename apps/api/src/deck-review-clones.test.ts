import {
  access,
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  DeckClone,
  DeckReviewClone,
} from "../../../packages/shared/deck.ts";
import { createDeckClones, type DeckCloneEntry } from "./deck-clones.ts";
import {
  createDeckReviewClones,
  REVIEW_CLONE_UNUSED_MS,
  type DeckReviewCloneEvent,
} from "./deck-review-clones.ts";
import {
  deckCloneFixture,
  type DeckCloneFixture,
} from "./test-support/deck-clone-fixture.ts";
import { useHermeticGit } from "./test-support/handoff-worktree-harness.ts";

/*
 * Ajour's own clones for reviews (#1005) against real git: a review of a
 * repository the user picked no clone of clones it into Ajour's folder,
 * the next review reuses it, and it goes once unused or past its own size
 * limit, never while a review reads it.
 */

const repository = {
  pluginId: "github",
  connectionId: "c1",
  repository: "acme/api",
};

let fixture: DeckCloneFixture;
let restoreGit: () => Promise<void>;
let userClones: DeckClone[];
let reviewClones: DeckReviewClone[];
let capBytes: number;
let clock: number;
/** Whether a review thread works in the worktrees now. */
let reading: boolean;
let events: DeckReviewCloneEvent[];

const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );

function setUp({
  addressAllowed = () => true,
}: { addressAllowed?: (address: string) => boolean } = {}) {
  const folder = path.join(fixture.root, "ajour data", "deck-repos");
  // Deck's clones module releases the idle worktrees, as the server wires it.
  let deck: { releaseIdle(clone: DeckClone): Promise<void> } | undefined;
  const ajours = createDeckReviewClones({
    folder,
    addressAllowed,
    now: () => clock,
    releaseWorktrees: (clone) => deck!.releaseIdle(clone),
    onEvent: (event) => events.push(event),
    storage: {
      getDeckReviewClones: async () => reviewClones,
      saveDeckReviewClone: async (clone) => {
        reviewClones = [
          ...reviewClones.filter(
            (other) => other.repository !== clone.repository,
          ),
          clone,
        ];
      },
      forgetDeckReviewClone: async (gone) => {
        reviewClones = reviewClones.filter(
          (other) => other.repository !== gone.repository,
        );
      },
      getDeckReviewClonesCapBytes: async () => capBytes,
    },
  });
  const clones = createDeckClones({
    storage: {
      getDeckClones: async () => userClones,
      saveDeckClone: async (clone) => {
        userClones = [clone];
      },
      forgetDeckClone: async () => true,
    },
    worktreesFolder: fixture.worktrees,
    reviewClones: ajours,
    inUse: async () => reading,
  });
  deck = clones;
  return { ajours, clones, folder };
}

const entry = (overrides: Partial<DeckCloneEntry> = {}): DeckCloneEntry => ({
  key: JSON.stringify(["github", "c1", "acme/api", 17, fixture.head]),
  ...repository,
  number: 17,
  head: fixture.head,
  clone: { repositoryIdentity: { cloneUrls: [fixture.host] } },
  ...overrides,
});

beforeEach(async () => {
  restoreGit = await useHermeticGit();
  fixture = await deckCloneFixture();
  userClones = [];
  reviewClones = [];
  capBytes = 10 * 1024 ** 3;
  clock = 1_000_000;
  reading = false;
  events = [];
}, 60_000);

afterEach(async () => {
  await fixture.remove();
  await restoreGit();
}, 60_000);

describe("Ajour's own clone for a review", { timeout: 60_000 }, () => {
  it("clones the repository when the user picked none, reads the head there, and reuses it", async () => {
    const { clones, folder } = setUp();
    const read = await clones.prepare(entry(), undefined, { orAjours: true });
    expect(read).toMatchObject({ state: "read", ajours: { cloned: true } });
    expect(reviewClones).toHaveLength(1);
    expect(reviewClones[0]!.sizeBytes).toBeGreaterThan(0);
    expect(path.dirname(reviewClones[0]!.path)).toBe(folder);
    // Its event holds its size and time, never a path or name.
    expect(events).toEqual([
      { outcome: "cloned", sizeBytes: expect.any(Number), durationMs: 0 },
    ]);
    expect(Object.keys(events[0]!)).toEqual([
      "outcome",
      "sizeBytes",
      "durationMs",
    ]);

    // Another review of the repository reads the same clone.
    const second = await clones.prepare(
      entry({ key: "another entry" }),
      undefined,
      { orAjours: true },
    );
    expect(second).toMatchObject({ state: "read", ajours: { cloned: false } });
    expect(events.map((event) => event.outcome)).toEqual(["cloned", "reused"]);
    expect(await readdir(folder)).toHaveLength(2); // the clone and .no-hooks

    // An ask never clones: it reads only a clone the user picked.
    expect(await clones.prepare(entry({ key: "an ask" }))).toEqual({
      state: "not_chosen",
    });
  });

  it("reads the user's clone first", async () => {
    const { clones } = setUp();
    await clones.choose(
      repository,
      { repositoryIdentity: { cloneUrls: [fixture.host] } },
      fixture.clone,
    );
    const read = await clones.prepare(entry(), undefined, { orAjours: true });
    expect(read.state).toBe("read");
    expect(read).not.toHaveProperty("ajours");
    expect(reviewClones).toEqual([]);
  });

  it("reads the clone the user chose since, not Ajour's worktree of the same head", async () => {
    const { clones, ajours: ajours_ } = setUp();
    const ajours = await clones.prepare(entry(), undefined, { orAjours: true });
    await clones.choose(
      repository,
      { repositoryIdentity: { cloneUrls: [fixture.host] } },
      fixture.clone,
    );
    const yours = await clones.prepare(entry(), undefined, { orAjours: true });
    expect(yours.state).toBe("read");
    expect(yours).not.toHaveProperty("ajours");
    expect((yours as { root: string }).root).not.toBe(
      (ajours as { root: string }).root,
    );

    // Ajour's clone, whose worktree no entry reads now, can go.
    expect(await ajours_.clear()).toBe(1);
  });

  it("clones nothing, and deletes nothing, under a clones folder that is a link", async () => {
    const elsewhere = path.join(fixture.root, "elsewhere");
    await mkdir(path.join(elsewhere, "keep me"), { recursive: true });
    await writeFile(path.join(elsewhere, "keep me", "file.txt"), "mine\n");
    const { ajours, folder } = setUp();
    await mkdir(path.dirname(folder), { recursive: true });
    await symlink(elsewhere, folder, "junction");

    expect(await ajours.ensure(entry())).toEqual({ failure: "clone_failed" });
    expect(
      await readFile(path.join(elsewhere, "keep me", "file.txt"), "utf8"),
    ).toBe("mine\n");
    expect(reviewClones).toEqual([]);
  });

  it("clones only a code host's HTTPS or SSH address", async () => {
    const { ajours } = setUp();
    const fresh = createDeckReviewClones({
      folder: ajours.folder,
      storage: {
        getDeckReviewClones: async () => reviewClones,
        saveDeckReviewClone: async () => undefined,
        forgetDeckReviewClone: async () => undefined,
        getDeckReviewClonesCapBytes: async () => capBytes,
      },
    });
    expect(await fresh.ensure(entry())).toEqual({
      failure: "no_clone_address",
    });
    expect(
      await fresh.ensure(
        entry({
          clone: {
            repositoryIdentity: {
              cloneUrls: [`file://${fixture.host}`, "git://example.test/a"],
            },
          },
        }),
      ),
    ).toEqual({ failure: "no_clone_address" });
  });

  it("never clones over a clone another review holds, even when its git doesn't answer", async () => {
    const { ajours } = setUp();
    const first = await ajours.ensure(entry());
    if (!("held" in first)) throw new Error("Not cloned.");
    const made = first.held.clone;
    // Its git can't open it now, while the first review holds it.
    await rm(path.join(made.path, ".git", "HEAD"));

    expect(await ajours.ensure(entry({ key: "second" }))).toEqual({
      failure: "clone_failed",
    });
    expect(await exists(path.join(made.path, ".git"))).toBe(true);
    await first.held.done();
  });

  it("deletes a clone larger than its own limit, and says so", async () => {
    capBytes = 1;
    const { clones, folder } = setUp();
    const read = await clones.prepare(entry(), undefined, { orAjours: true });
    expect(read).toMatchObject({
      state: "unavailable",
      failure: "clone_too_large",
    });
    expect(reviewClones).toEqual([]);
    expect(
      (await readdir(folder)).filter((name) => !name.startsWith(".")),
    ).toEqual([]);
  });

  it("deletes a clone unused for 14 days, but never one a review still reads", async () => {
    const { clones, ajours } = setUp();
    await clones.prepare(entry(), undefined, { orAjours: true });
    const made = reviewClones[0]!;
    clock += REVIEW_CLONE_UNUSED_MS + 1;

    // A review thread works in its worktree: it stays.
    reading = true;
    expect(await ajours.evict()).toBe(0);
    expect(await exists(made.path)).toBe(true);

    // The thread ended. Deck still caches the pull request, but its idle
    // worktree goes first, then the clone.
    reading = false;
    expect(await ajours.evict()).toBe(1);
    expect(await exists(made.path)).toBe(false);
    expect(reviewClones).toEqual([]);
    expect(events.at(-1)).toEqual({
      outcome: "evicted",
      sizeBytes: made.sizeBytes,
    });
  });

  it("deletes the least recently used first when the limit needs room, and Clear deletes the rest", async () => {
    const { clones, ajours } = setUp();
    await clones.prepare(entry(), undefined, { orAjours: true });
    await clones.release(entry().key);
    const first = reviewClones[0]!;
    clock += 1_000;
    const other = { ...repository, repository: "acme/web" };
    await clones.prepare(entry({ ...other, key: "web entry" }), undefined, {
      orAjours: true,
    });
    await clones.release("web entry");
    expect(reviewClones).toHaveLength(2);

    // Room for one only: the older goes.
    capBytes = Math.max(...reviewClones.map((clone) => clone.sizeBytes));
    expect(await ajours.evict()).toBe(1);
    expect(reviewClones.map((clone) => clone.repository)).toEqual(["acme/web"]);
    expect(await exists(first.path)).toBe(false);

    expect(await ajours.clear()).toBe(1);
    expect(reviewClones).toEqual([]);
    expect(await ajours.usage()).toEqual({
      count: 0,
      sizeBytes: 0,
      capBytes,
    });
  });
});
