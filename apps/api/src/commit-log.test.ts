import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RepositoryFolder } from "../../../packages/shared/repository-folders.ts";
import {
  CommitRangeRefused,
  gitForFolder,
  listCommits,
  type CommitGit,
} from "./commit-log.ts";
import { WslGit } from "./git-process.ts";

/*
 * `list_commits`' reading of git (#1024): the range, the author, the cap
 * on one folder's walk, a folder git can't read, and a WSL folder's git.
 */

const run = promisify(execFile);
const EMAIL = "me@example.com";

const folderAt = (
  folderPath: string,
  name = "app",
  projectId = "p1",
): RepositoryFolder => ({ id: `f-${name}`, projectId, name, path: folderPath });

describe("list_commits' git reading", () => {
  const roots: string[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const root of roots.splice(0)) {
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  const git = (cwd: string, args: string[], env: Record<string, string> = {}) =>
    run("git", args, { cwd, env: { ...process.env, ...env } });

  async function repository(email = EMAIL) {
    const root = await mkdtemp(path.join(os.tmpdir(), "ajour-commit-log-"));
    roots.push(root);
    await git(root, ["init", "-q", "-b", "main"]);
    if (email) await git(root, ["config", "user.email", email]);
    return root;
  }

  const commit = (cwd: string, email: string, at: string, subject: string) =>
    git(
      cwd,
      [
        "-c",
        `user.email=${email}`,
        "-c",
        "user.name=Someone",
        "commit",
        "--allow-empty",
        "-q",
        "-m",
        subject,
      ],
      { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
    );

  it("keeps the commits authored in the range, and only the user's", async () => {
    const root = await repository();
    await commit(root, EMAIL, "2026-03-01T12:00:00", "before");
    await commit(root, EMAIL, "2026-03-10T09:00:00", "first day");
    await commit(root, "other@example.com", "2026-03-10T10:00:00", "theirs");
    await commit(root, EMAIL, "2026-03-11T17:00:00", "last day");
    await commit(root, EMAIL, "2026-03-12T08:00:00", "after");

    const answer = await listCommits([folderAt(root)], {
      from: "2026-03-10",
      to: "2026-03-11",
    });

    expect(answer.commits.map((entry) => entry.subject)).toEqual([
      "last day",
      "first day",
    ]);
    expect(answer.commits[0]).toMatchObject({
      folder: "app",
      projectId: "p1",
      branch: "main",
    });
    expect(answer).toMatchObject({ truncated: false, errors: [] });
  });

  it("says it's truncated when newer commits fill the folder's cap before the range", async () => {
    const root = await repository();
    await commit(root, EMAIL, "2026-03-10T09:00:00", "in range");
    for (let day = 1; day <= 5; day++) {
      await commit(root, EMAIL, `2026-04-0${day}T09:00:00`, `later ${day}`);
    }

    const answer = await listCommits(
      [folderAt(root)],
      { from: "2026-03-10", to: "2026-03-10" },
      { perFolderMax: 3 },
    );

    expect(answer.commits).toEqual([]);
    expect(answer.truncated).toBe(true);
  });

  it("finds a commit authored after git says it was committed", async () => {
    const root = await repository();
    await git(
      root,
      [
        "-c",
        `user.email=${EMAIL}`,
        "-c",
        "user.name=Someone",
        "commit",
        "--allow-empty",
        "-q",
        "-m",
        "skewed clock",
      ],
      {
        GIT_AUTHOR_DATE: "2026-03-10T09:00:00",
        GIT_COMMITTER_DATE: "2026-03-09T09:00:00",
      },
    );

    const answer = await listCommits([folderAt(root)], {
      from: "2026-03-10",
      to: "2026-03-10",
    });

    expect(answer.commits.map((entry) => entry.subject)).toEqual([
      "skewed clock",
    ]);
    expect(answer.truncated).toBe(false);
  });

  it("finds a commit on the day it was authored, though it was rebased days later", async () => {
    const root = await repository();
    await git(
      root,
      [
        "-c",
        `user.email=${EMAIL}`,
        "-c",
        "user.name=Someone",
        "commit",
        "--allow-empty",
        "-q",
        "-m",
        "written early",
      ],
      {
        GIT_AUTHOR_DATE: "2026-03-10T09:00:00",
        GIT_COMMITTER_DATE: "2026-03-20T09:00:00",
      },
    );

    const answer = await listCommits([folderAt(root)], {
      from: "2026-03-10",
      to: "2026-03-10",
    });

    expect(answer.commits.map((entry) => entry.subject)).toEqual([
      "written early",
    ]);
    expect(answer.truncated).toBe(false);
  });

  it("says it's truncated when a folder holds more commits than the cap in the range", async () => {
    const root = await repository();
    for (let hour = 8; hour <= 12; hour++) {
      await commit(
        root,
        EMAIL,
        `2026-03-10T${String(hour).padStart(2, "0")}:00:00`,
        `work ${hour}`,
      );
    }

    const answer = await listCommits(
      [folderAt(root)],
      { from: "2026-03-10", to: "2026-03-10" },
      { perFolderMax: 3 },
    );

    expect(answer.commits).toHaveLength(3);
    expect(answer.truncated).toBe(true);
  });

  it("reports each folder git can't read, and answers with the others", async () => {
    const root = await repository();
    await commit(root, EMAIL, "2026-03-10T09:00:00", "fine");
    const noEmail = await repository();
    const plain = await mkdtemp(path.join(os.tmpdir(), "ajour-not-git-"));
    roots.push(plain);
    const gone = path.join(plain, "missing");

    const answer = await listCommits(
      [
        folderAt(root, "good"),
        folderAt(noEmail, "anon", "p2"),
        folderAt(plain, "plain", "p3"),
        folderAt(gone, "gone", "p4"),
      ],
      { from: "2026-03-10", to: "2026-03-10" },
      {
        // `anon` has no user.email, whatever this computer's git config says.
        gitFor: async (folder, wsl) =>
          folder.name === "anon"
            ? {
                // A repository, whose `git config` finds no email.
                run: async (args: readonly string[]) => ({
                  code: args[0] === "rev-parse" ? 0 : 1,
                  stdout: args[0] === "rev-parse" ? ".git" : "",
                  stderr: "",
                  timedOut: false,
                }),
              }
            : gitForFolder(folder, wsl),
      },
    );

    expect(answer.commits.map((entry) => entry.subject)).toEqual(["fine"]);
    expect(
      answer.errors.map((entry) => [entry.folder, entry.projectId]),
    ).toEqual([
      ["anon", "p2"],
      ["plain", "p3"],
      ["gone", "p4"],
    ]);
    expect(answer.errors.map((entry) => entry.reason)).toEqual([
      expect.stringMatching(/no user\.email/),
      "This folder isn't a git repository.",
      "This folder no longer exists.",
    ]);
  });

  it("refuses a range that ends before it starts or is too long", async () => {
    await expect(
      listCommits([], { from: "2026-03-10", to: "2026-03-09" }),
    ).rejects.toBeInstanceOf(CommitRangeRefused);
    await expect(
      listCommits([], { from: "2026-01-01", to: "2026-06-01" }),
    ).rejects.toBeInstanceOf(CommitRangeRefused);
  });

  it("reads a WSL folder through git in its distribution, not by its Windows path", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      const calls: string[][] = [];
      const wslGit = {
        run: vi.fn(async (args: readonly string[]) => {
          calls.push([...args]);
          return args[0] === "config"
            ? { code: 0, stdout: `${EMAIL}\n`, stderr: "", timedOut: false }
            : { code: 0, stdout: "", stderr: "", timedOut: false };
        }),
      } satisfies CommitGit;
      const made: unknown[] = [];
      const gitFor = vi.fn(async (_folder, wsl) => {
        made.push(wsl);
        return wslGit;
      });

      const answer = await listCommits(
        [folderAt(String.raw`\\wsl.localhost\Ubuntu\home\me\repo`)],
        { from: "2026-03-10", to: "2026-03-10" },
        { gitFor },
      );

      // The folder wasn't looked up on Windows, and git got the distribution.
      expect(answer.errors).toEqual([]);
      expect(made).toEqual([{ distro: "Ubuntu", path: "/home/me/repo" }]);
      expect(calls.map((args) => args[0])).toEqual([
        "rev-parse",
        "config",
        "log",
      ]);
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });

  it("makes a WslGit for a WSL folder", async () => {
    const made = await gitForFolder(folderAt("x"), {
      distro: "Ubuntu",
      path: "/home/me/repo",
    });

    expect(made).toBeInstanceOf(WslGit);
  });
});
