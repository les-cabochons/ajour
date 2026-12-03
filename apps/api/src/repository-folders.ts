import { DECK_REVIEW_PROJECT_ID } from "../../../packages/shared/handoffs.ts";
import fs from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { WORKTREES_FOLDER } from "../../../packages/shared/worktrees.ts";
import type { AppApiStorage } from "./storage.ts";

/** Where a repository folder holds the worktree of that name (#857). */
export function worktreePathIn(repositoryPath: string, name: string): string {
  return path.join(repositoryPath, ...WORKTREES_FOLDER, name);
}

/**
 * Host-owned folder ids are the only paths the process broker accepts: a
 * repository folder's, or the id of a worktree Ajour made inside one.
 */
export class FolderResolver {
  private readonly storage: AppApiStorage;
  private readonly protectedFolders: Readonly<Record<string, string>>;
  private readonly reviewFolder?: (id: string) => Promise<string | undefined>;
  constructor(
    storage: AppApiStorage,
    protectedFolders: Readonly<Record<string, string>>,
    /**
     * A review handoff's folder (#984): the Deck worktree at the pull
     * request's head, for a caller of `DECK_REVIEW_PROJECT_ID` only.
     */
    reviewFolder?: (id: string) => Promise<string | undefined>,
  ) {
    this.storage = storage;
    this.protectedFolders = protectedFolders;
    this.reviewFolder = reviewFolder;
  }

  private async checked(folder: string): Promise<string> {
    const host = folder
      .replaceAll("/", "\\")
      .match(/^\\\\([^\\]+)\\/)?.[1]
      ?.toLowerCase();
    if (
      host &&
      [
        "localhost",
        "127.0.0.1",
        "::1",
        "[::1]",
        hostname().toLowerCase(),
        ".",
        "?",
      ].includes(host)
    )
      throw new Error(
        "Ajour cannot use local UNC or device paths as repository folders.",
      );
    if (!path.isAbsolute(folder)) throw new Error("Choose an absolute folder.");
    let canonical: string;
    try {
      canonical = await fs.realpath(folder);
      if (!(await fs.stat(canonical, { bigint: true })).isDirectory())
        throw Object.assign(new Error(), { code: "ENOTDIR" });
      const contains = (parent: string, child: string) => {
        const relative = path.relative(parent, child);
        return (
          relative === "" ||
          (relative !== ".." &&
            !relative.startsWith(`..${path.sep}`) &&
            !path.isAbsolute(relative))
        );
      };
      const ancestors = async (start: string) => {
        const identities = [];
        for (let current = start; ; current = path.dirname(current)) {
          const identity = await fs
            .stat(current, { bigint: true })
            .catch((error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT" || error.code === "ENOTDIR")
                return undefined;
              throw error;
            });
          if (identity) identities.push(identity);
          if (path.dirname(current) === current) break;
        }
        return identities;
      };
      const chosenParents = await ancestors(canonical);
      const chosen = chosenParents[0]!;
      const same = (a: typeof chosen, b: typeof chosen) =>
        a.ino !== 0n && a.dev === b.dev && a.ino === b.ino;
      for (const protectedPath of Object.values(this.protectedFolders)) {
        const root = await fs
          .realpath(protectedPath)
          .catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT" || error.code === "ENOTDIR")
              return path.resolve(protectedPath);
            throw error;
          });
        const protectedParents = await ancestors(root);
        const rootIdentity = await fs
          .stat(root, { bigint: true })
          .catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT" || error.code === "ENOTDIR")
              return undefined;
            throw error;
          });
        if (
          contains(root, canonical) ||
          contains(canonical, root) ||
          (rootIdentity &&
            chosenParents.some((identity) => same(identity, rootIdentity))) ||
          protectedParents.some((identity) => same(chosen, identity))
        )
          throw new Error(
            "Ajour's data and install folders and their parents cannot be repository folders.",
          );
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR")
        throw Object.assign(
          new Error("This repository folder is no longer available."),
          { code: "folder_unavailable" },
        );
      if (code === "EACCES" || code === "EPERM")
        throw Object.assign(
          new Error("This repository folder cannot be accessed."),
          { code: "folder_access_denied" },
        );
      if (code)
        throw Object.assign(
          new Error("Could not access this repository folder."),
          { code: "folder_access_failed" },
        );
      throw error;
    }
    return canonical;
  }

  async addFromChooser(projectId: string, chosenPath: string) {
    if (!projectId.trim() || projectId.length > 200)
      throw new Error("Choose a project.");
    const canonical = await this.checked(chosenPath);
    return this.storage.addRepositoryFolder(
      projectId,
      canonical,
      path.basename(canonical) || canonical,
    );
  }

  async resolve(id: string, projectId?: string): Promise<string> {
    if (projectId !== undefined && !projectId.trim())
      throw new Error("Choose a project.");
    if (projectId === DECK_REVIEW_PROJECT_ID) {
      const root = await this.reviewFolder?.(id);
      if (!root) throw new Error("This pull request's worktree is gone.");
      return root;
    }
    const folder = (await this.storage.listRepositoryFolders(projectId)).find(
      (folder) => folder.id === id,
    );
    if (!folder) return this.resolveWorktree(id, projectId);
    // Recheck junctions and symlinks at use, not just when the user chooses.
    return this.checked(folder.path);
  }

  /**
   * A worktree's own id resolves to its folder (#860), for its project
   * only: a caller without a project gets none. The folder must be a real
   * directory under its repository folder's `.ajour/worktrees`, so a link
   * put in its place leads nowhere else.
   */
  private async resolveWorktree(
    id: string,
    projectId?: string,
  ): Promise<string> {
    const gone = () =>
      new Error("This repository folder is no longer available.");
    const worktree =
      projectId === undefined
        ? undefined
        : (await this.storage.listWorktrees()).find(
            (worktree) =>
              worktree.id === id && worktree.projectId === projectId,
          );
    if (!worktree) throw gone();
    const repository = (
      await this.storage.listRepositoryFolders(worktree.projectId)
    ).find((folder) => folder.id === worktree.repositoryFolderId);
    if (!repository) throw gone();
    const root = await this.checked(repository.path);
    const expected = worktreePathIn(root, worktree.name);
    const real = await fs.realpath(expected).catch(() => undefined);
    if (
      !real ||
      path.relative(expected, real) !== "" ||
      !(await fs.stat(real)).isDirectory()
    )
      throw Object.assign(gone(), { code: "folder_unavailable" });
    return real;
  }
}
