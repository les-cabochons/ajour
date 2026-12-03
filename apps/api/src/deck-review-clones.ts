import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { DeckReviewClone } from "../../../packages/shared/deck.ts";
import { fetchableHostOf } from "./clone-identity.ts";
import {
  defaultNativeGit,
  quietGit,
  type DeckCloneEntry,
  type DeckCloneRepository,
  type DeckGit,
  type DeckReviewCloneOutcome,
} from "./deck-clones.ts";
import type { Git } from "./git-process.ts";

/*
 * Ajour's own clones for reviews (#1005, ADR 0029). When the user picked no
 * clone of a pull request's repository, a review clones it into Ajour's data
 * folder, a partial clone with the user's Git sign-in as ADR 0023's fetch
 * runs, then reads it like a clone of the user's: Deck fetches the head
 * into it and checks out a worktree of its own. The clone stays for the
 * next review of the repository, until it has gone unused for 14 days or
 * the review clones' own size limit needs room, the least recently used
 * first. Being Ajour's, it is deleted outright, never one a review is
 * reading or one that still lists a worktree.
 *
 * No path, address or git output reaches a reason or an event (ADR 0011).
 */

/** A clone unused this long goes at the next start or clone. */
export const REVIEW_CLONE_UNUSED_MS = 14 * 24 * 60 * 60 * 1000;

/** A repository's clone can be large: longer than a fetch. */
const DEFAULT_CLONE_MS = 600_000;
const LOCAL_MS = 15_000;

export interface DeckReviewClonesOptions {
  /** The folder the clones go in, in Ajour's data folder. */
  folder: string;
  storage: {
    getDeckReviewClones(): Promise<DeckReviewClone[]>;
    saveDeckReviewClone(clone: DeckReviewClone): Promise<void>;
    forgetDeckReviewClone(repository: DeckCloneRepository): Promise<void>;
    getDeckReviewClonesCapBytes(): Promise<number>;
  };
  /** Git on this computer, run in `cwd`; undefined without git. */
  nativeGit?: (cwd: string) => Promise<Git | undefined>;
  /**
   * The addresses Ajour clones from: HTTPS and SSH addresses of a code host,
   * never a folder, `file://`, `http://` or `git://` one. Tests allow theirs.
   */
  addressAllowed?: (address: string) => boolean;
  cloneTimeoutMs?: number;
  now?: () => number;
  /**
   * Removes the clone's worktrees no review reads now, so a clone whose
   * pull request Deck still caches can go (#1005): Deck's clones module.
   */
  releaseWorktrees?: (clone: DeckReviewClone) => Promise<void>;
  /** A clone was made, deleted, or couldn't be made: never a path or name. */
  onEvent?: (event: DeckReviewCloneEvent) => void;
}

/** What `deck.review_clone` records. */
export type DeckReviewCloneEvent =
  | {
      outcome: "cloned" | "reused";
      sizeBytes: number;
      durationMs: number;
    }
  | { outcome: "evicted"; sizeBytes: number }
  | {
      outcome: "failed";
      failure: DeckReviewCloneOutcome;
      durationMs?: number;
    };

/** A clone a review reads, until `done`. */
export interface HeldReviewClone {
  clone: DeckReviewClone;
  /**
   * The review read it: its size is measured again, with what the fetch and
   * the checkout added. `fits` is false when it alone passes the limit.
   */
  done(): Promise<{ fits: boolean }>;
}

const sameRepository = (
  left: DeckCloneRepository,
  right: DeckCloneRepository,
) =>
  left.pluginId === right.pluginId &&
  left.connectionId === right.connectionId &&
  left.repository.toLowerCase() === right.repository.toLowerCase();

const keyOf = (repository: DeckCloneRepository) =>
  JSON.stringify([
    repository.pluginId,
    repository.connectionId,
    repository.repository.toLowerCase(),
  ]);

/** The clone's folder name: a hash, so no repository is in a path. */
const folderNameOf = (repository: DeckCloneRepository) =>
  createHash("sha256").update(keyOf(repository)).digest("hex").slice(0, 24);

/** Bytes on disk under `folder`, links not followed. */
async function sizeOf(folder: string): Promise<number> {
  let total = 0;
  const pending = [folder];
  while (pending.length) {
    const next = pending.pop()!;
    let entries;
    try {
      entries = await fs.readdir(next, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const file = path.join(next, entry.name);
      if (entry.isDirectory()) pending.push(file);
      else if (entry.isFile()) {
        total += await fs.lstat(file).then(
          (stat) => stat.size,
          () => 0,
        );
      }
    }
  }
  return total;
}

export function createDeckReviewClones(options: DeckReviewClonesOptions) {
  const nativeGit = options.nativeGit ?? defaultNativeGit;
  const addressAllowed =
    options.addressAllowed ??
    ((address: string) => fetchableHostOf(address) !== undefined);
  const cloneMs = options.cloneTimeoutMs ?? DEFAULT_CLONE_MS;
  const now = options.now ?? Date.now;
  const hooksFolder = path.join(options.folder, ".no-hooks");
  /** Reviews reading each clone now, by repository key. */
  const holds = new Map<string, number>();
  /** Clones and removals run one at a time: they share the size limit. */
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };

  async function gitIn(folder: string, signal?: AbortSignal) {
    const git = await nativeGit(folder);
    if (!git) return undefined;
    await fs.mkdir(hooksFolder, { recursive: true });
    return quietGit(git, hooksFolder, signal);
  }

  const hold = (key: string) => holds.set(key, (holds.get(key) ?? 0) + 1);
  const unhold = (key: string) => {
    const left = (holds.get(key) ?? 1) - 1;
    if (left > 0) holds.set(key, left);
    else holds.delete(key);
  };

  /** A real folder, not a link or junction (Node reads a junction as a link). */
  const plain = async (folder: string) => {
    const stat = await fs.lstat(folder).catch(() => undefined);
    return stat !== undefined && stat.isDirectory() && !stat.isSymbolicLink();
  };

  /** The clones' folder, made if missing: refused when it is a link or junction. */
  async function plainRoot() {
    await fs.mkdir(options.folder, { recursive: true }).catch(() => undefined);
    return plain(options.folder);
  }

  /**
   * The folder is Ajour's to delete: a direct child of the clones' folder,
   * itself a real folder, named like one, and not a link or junction.
   */
  async function ownFolder(clone: DeckReviewClone) {
    const parent = path.resolve(options.folder);
    const folder = path.resolve(clone.path);
    if (path.dirname(folder) !== parent) return false;
    if (path.basename(folder) !== folderNameOf(clone)) return false;
    if (!(await plain(parent))) return false;
    const stat = await fs.lstat(folder).catch(() => undefined);
    return stat === undefined || (stat.isDirectory() && !stat.isSymbolicLink());
  }

  /**
   * Whether the clone still lists a worktree, after git dropped those whose
   * folders are gone: a review reads it, or Deck kept one. It stays.
   */
  async function listsWorktrees(clone: DeckReviewClone) {
    try {
      const git = await gitIn(clone.path);
      if (!git) return true;
      await git.run(["worktree", "prune"], LOCAL_MS);
      const listed = await git.read(
        ["worktree", "list", "--porcelain"],
        LOCAL_MS,
      );
      return (
        listed.split("\n").filter((line) => line.startsWith("worktree "))
          .length > 1
      );
    } catch {
      return true;
    }
  }

  /**
   * Deletes a clone of Ajour's; false when it stays. `ownHold`: the caller
   * holds it itself, and only that hold may be on it.
   */
  async function remove(
    clone: DeckReviewClone,
    ownHold = false,
  ): Promise<boolean> {
    const key = keyOf(clone);
    if ((holds.get(key) ?? 0) > (ownHold ? 1 : 0)) return false;
    if (!(await ownFolder(clone))) return false;
    const present = await fs.lstat(clone.path).then(
      () => true,
      () => false,
    );
    // Its worktrees no review reads go first, then git must list none.
    if (present) await options.releaseWorktrees?.(clone).catch(() => undefined);
    if (present && (await listsWorktrees(clone))) return false;
    if (present) {
      try {
        await fs.rm(clone.path, {
          recursive: true,
          force: true,
          maxRetries: 3,
        });
      } catch {
        return false;
      }
    }
    await options.storage.forgetDeckReviewClone(clone);
    options.onEvent?.({ outcome: "evicted", sizeBytes: clone.sizeBytes });
    return true;
  }

  /**
   * Clones unused for 14 days go, then the least recently used until the
   * rest fits under the limit with `room` more. Answers how many went.
   */
  async function evictNow(room = 0, keep?: string): Promise<number> {
    const cap = await options.storage.getDeckReviewClonesCapBytes();
    const clones = [...(await options.storage.getDeckReviewClones())].sort(
      (a, b) => a.usedAt - b.usedAt,
    );
    let total = clones.reduce((sum, clone) => sum + clone.sizeBytes, 0);
    let removed = 0;
    for (const clone of clones) {
      if (keyOf(clone) === keep) continue;
      const stale = now() - clone.usedAt > REVIEW_CLONE_UNUSED_MS;
      if (!stale && total + room <= cap) continue;
      if (await remove(clone)) {
        total -= clone.sizeBytes;
        removed += 1;
      }
    }
    return removed;
  }

  /**
   * A clone of the repository Ajour already has, if its git still opens;
   * none when there is none, or the broken one went; `busy` when a broken
   * one can't go now, as while another review holds it: nothing is cloned
   * over it.
   */
  async function existing(
    repository: DeckCloneRepository,
  ): Promise<DeckReviewClone | undefined | "busy"> {
    const clone = (await options.storage.getDeckReviewClones()).find((other) =>
      sameRepository(other, repository),
    );
    if (!clone) return undefined;
    try {
      const git = await gitIn(clone.path);
      if (
        git &&
        (await git.run(["rev-parse", "--git-dir"], LOCAL_MS)).code === 0
      )
        return clone;
    } catch {
      // Gone: cloned again.
    }
    return (await remove(clone, true)) ? undefined : "busy";
  }

  /** Clones the repository into its folder, from the first address that works. */
  async function cloneNew(
    entry: DeckCloneEntry,
    signal?: AbortSignal,
  ): Promise<DeckReviewClone | DeckReviewCloneOutcome> {
    const addresses =
      entry.clone.repositoryIdentity.cloneUrls.filter(addressAllowed);
    if (!addresses.length) return "no_clone_address";
    // Nothing is cloned or deleted under a linked folder.
    if (!(await plainRoot())) return "clone_failed";
    const folder = path.join(options.folder, folderNameOf(entry));
    const git = await gitIn(options.folder, signal);
    if (!git) return "no_git";
    /** What an earlier try left there: a real folder of Ajour's own name. */
    const clearDestination = async () => {
      const stat = await fs.lstat(folder).catch(() => undefined);
      if (!stat) return true;
      if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
      await fs.rm(folder, { recursive: true, force: true, maxRetries: 3 });
      return true;
    };
    let outcome: DeckReviewCloneOutcome = "clone_failed";
    for (const address of addresses) {
      if (signal?.aborted) return "cancelled";
      if (!(await clearDestination())) return "clone_failed";
      // Git rejects when stopped or when it can't run: the attempt's folder goes.
      const result = await git
        .run(
          [
            "clone",
            "--quiet",
            "--filter=blob:none",
            "--no-checkout",
            "--no-tags",
            "--no-recurse-submodules",
            "--origin",
            "origin",
            // The clone's own settings: no hooks, no maintenance or gc.
            "--config",
            `core.hooksPath=${hooksFolder}`,
            "--config",
            "gc.auto=0",
            "--config",
            "maintenance.auto=false",
            "--config",
            "fetch.recurseSubmodules=false",
            "--config",
            "remote.origin.tagOpt=--no-tags",
            "--",
            address,
            folder,
          ],
          cloneMs,
        )
        .catch(() => undefined);
      if (!result) {
        await clearDestination().catch(() => undefined);
        return signal?.aborted ? "cancelled" : "clone_failed";
      }
      if (result.code === 0 && !result.timedOut) {
        const sizeBytes = await sizeOf(folder);
        const clone: DeckReviewClone = {
          pluginId: entry.pluginId,
          connectionId: entry.connectionId,
          repository: entry.repository,
          environment: { kind: "native" },
          path: folder,
          remote: "origin",
          chosenAt: now(),
          usedAt: now(),
          sizeBytes,
        };
        return clone;
      }
      outcome = result.timedOut ? "clone_timeout" : "clone_failed";
    }
    await clearDestination().catch(() => undefined);
    return signal?.aborted ? "cancelled" : outcome;
  }

  return {
    folder: options.folder,

    /** Ajour's clones, for Deck's sweep at start and its leftovers. */
    list: () => options.storage.getDeckReviewClones(),

    /**
     * The repository's clone of Ajour's, cloned now when it has none, held
     * until `done` so no eviction takes it while a review reads it.
     */
    ensure(
      entry: DeckCloneEntry,
      signal?: AbortSignal,
    ): Promise<
      | { held: HeldReviewClone; cloned: boolean }
      | { failure: DeckReviewCloneOutcome }
    > {
      const key = keyOf(entry);
      hold(key);
      let released = false;
      const done = async (): Promise<{ fits: boolean }> => {
        if (released) return { fits: true };
        released = true;
        // What the fetch and checkout added counts from now. The hold stays
        // until then, so no Clear or eviction waits on this review.
        return serial(async () => {
          const clone = (await options.storage.getDeckReviewClones()).find(
            (other) => sameRepository(other, entry),
          );
          if (!clone) return { fits: true };
          const sizeBytes = await sizeOf(clone.path);
          await options.storage.saveDeckReviewClone({ ...clone, sizeBytes });
          if (sizeBytes > (await options.storage.getDeckReviewClonesCapBytes()))
            return { fits: false };
          await evictNow(0, key);
          return { fits: true };
        })
          .catch(() => ({ fits: true }))
          .finally(() => unhold(key));
      };
      const startedAt = now();
      return serial(async () => {
        const found = await existing(entry);
        if (found === "busy") {
          options.onEvent?.({
            outcome: "failed",
            failure: "clone_failed",
            durationMs: now() - startedAt,
          });
          return { failure: "clone_failed" as const };
        }
        if (found) {
          const used = { ...found, usedAt: now() };
          await options.storage.saveDeckReviewClone(used);
          options.onEvent?.({
            outcome: "reused",
            sizeBytes: used.sizeBytes,
            durationMs: now() - startedAt,
          });
          return { held: { clone: used, done }, cloned: false };
        }
        await evictNow(0, key);
        const made = await cloneNew(entry, signal);
        const failed = (failure: DeckReviewCloneOutcome) => {
          options.onEvent?.({
            outcome: "failed",
            failure,
            durationMs: now() - startedAt,
          });
          return { failure };
        };
        if (typeof made === "string") return failed(made);
        const cap = await options.storage.getDeckReviewClonesCapBytes();
        if (made.sizeBytes > cap) {
          await fs
            .rm(made.path, { recursive: true, force: true, maxRetries: 3 })
            .catch(() => undefined);
          return failed("clone_too_large");
        }
        await options.storage.saveDeckReviewClone(made);
        options.onEvent?.({
          outcome: "cloned",
          sizeBytes: made.sizeBytes,
          durationMs: now() - startedAt,
        });
        // Room for it: older clones go now.
        await evictNow(0, key);
        return { held: { clone: made, done }, cloned: true };
      }).then(
        (answer) => {
          if ("failure" in answer) unhold(key);
          return answer;
        },
        (error: unknown) => {
          unhold(key);
          throw error;
        },
      );
    },

    /** At start, and when the limit drops: what is unused or too much goes. */
    evict: () => serial(() => evictNow()),

    /**
     * A clone that alone passed the limit once checked out (#1005): it goes
     * at once, once Deck released its worktree.
     */
    discard: (repository: DeckCloneRepository) =>
      serial(async () => {
        const clone = (await options.storage.getDeckReviewClones()).find(
          (other) => sameRepository(other, repository),
        );
        if (clone && (await remove(clone))) {
          options.onEvent?.({ outcome: "failed", failure: "clone_too_large" });
        }
      }),

    /** Settings › Storage's Clear: every clone no review reads goes. */
    clear: () =>
      serial(async () => {
        let removed = 0;
        for (const clone of await options.storage.getDeckReviewClones()) {
          if (await remove(clone)) removed += 1;
        }
        return removed;
      }),

    /** How many clones, their size on disk as last measured, and the limit. */
    async usage() {
      const [clones, capBytes] = await Promise.all([
        options.storage.getDeckReviewClones(),
        options.storage.getDeckReviewClonesCapBytes(),
      ]);
      return {
        count: clones.length,
        sizeBytes: clones.reduce((sum, clone) => sum + clone.sizeBytes, 0),
        capBytes,
      };
    },
  };
}

export type DeckReviewClones = ReturnType<typeof createDeckReviewClones>;
