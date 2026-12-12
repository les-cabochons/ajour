import fs from "node:fs/promises";
import {
  LIST_COMMITS_MAX,
  LIST_COMMITS_RANGE_DAYS,
  type AgentCommit,
  type ApiToolOutput,
} from "../../../packages/shared/api-agent-tools.ts";
import type { RepositoryFolder } from "../../../packages/shared/repository-folders.ts";
import {
  defaultNativeGit,
  GitFailure,
  wslFolderOf,
  WslGit,
  type GitResult,
} from "./git-process.ts";

/*
 * `list_commits` (#1024): the user's own commits across the repository
 * folders, for a range of local dates, so an agent can turn a day's work
 * into entries without a shell. Ajour runs git itself (ADR 0022): an
 * argument list, no shell, a deadline on each call. Each folder's commits
 * are the ones its own `user.email` authored, on its local branches; a
 * folder Ajour can't read is reported with why, and the others still
 * answer.
 */

/** Why a range is refused, as a sentence for the agent. */
export class CommitRangeRefused extends Error {}

/** Git as list_commits runs it in one folder. */
export interface CommitGit {
  run(args: readonly string[], timeoutMs: number): Promise<GitResult>;
}

export interface ListCommitsOptions {
  /**
   * Git for a folder, or undefined when git isn't installed. `wsl` is the
   * WSL distribution and folder its path names, when it names one.
   */
  gitFor?: (
    folder: RepositoryFolder,
    wsl: WslFolder | undefined,
  ) => Promise<CommitGit | undefined>;
  /** Whether a native folder exists; WSL folders are left to git. */
  folderExists?: (path: string) => Promise<boolean>;
  timeoutMs?: number;
  /** The most commits read from one folder; PER_FOLDER_MAX by default. */
  perFolderMax?: number;
}

/** A call on refs, as ADR 0022 times it. */
const GIT_TIMEOUT_MS = 15_000;
/** Commits read from one folder at most, within the range's walk. */
const PER_FOLDER_MAX = 2_000;
/** Folders read at the same time. */
const CONCURRENT_FOLDERS = 4;
const DAY_MS = 86_400_000;
/** Between a commit's fields, and after each commit, in git's output. */
const FIELD = "\x1f";
const RECORD = "\x1e";

type WslFolder = NonNullable<ReturnType<typeof wslFolderOf>>;

/** Git for a repository folder: in its WSL distribution, or this computer's. */
export async function gitForFolder(
  folder: RepositoryFolder,
  wsl: WslFolder | undefined,
): Promise<CommitGit | undefined> {
  if (wsl) return new WslGit(wsl.distro, wsl.path);
  return defaultNativeGit(folder.path);
}

async function nativeFolderExists(folderPath: string) {
  try {
    return (await fs.stat(folderPath)).isDirectory();
  } catch {
    return false;
  }
}

/** The local midnight a local date starts at. */
function startOf(date: string): number {
  const [year, month, day] = date.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  return new Date(year, month - 1, day).getTime();
}

/** The local instants from `from`'s start to the end of `to`. */
export function commitRange(from: string, to: string) {
  if (to < from) {
    throw new CommitRangeRefused("`to` must be on or after `from`.");
  }
  const start = startOf(from);
  const [year, month, day] = to.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const end = new Date(year, month - 1, day + 1).getTime();
  if (Math.round((end - start) / DAY_MS) > LIST_COMMITS_RANGE_DAYS) {
    throw new CommitRangeRefused(
      `Ask for at most ${LIST_COMMITS_RANGE_DAYS} days at a time.`,
    );
  }
  return { start, end };
}

/** What a failed git call says to the agent, without a path. */
function failureReason(result: GitResult | GitFailure): string {
  if (result instanceof GitFailure) {
    return result.reason === "timeout"
      ? "Git took too long to answer."
      : "Ajour couldn't run git in this folder.";
  }
  if (result.timedOut) return "Git took too long to answer.";
  if (/not a git repository/i.test(result.stderr)) {
    return "This folder isn't a git repository.";
  }
  if (/cannot change to|no such file/i.test(result.stderr)) {
    return "This folder no longer exists.";
  }
  return "Git couldn't read this folder's history.";
}

type FolderAnswer =
  /** `truncated` when the folder had more commits than Ajour reads from one. */
  { commits: AgentCommit[]; truncated: boolean } | { error: string };

async function readFolder(
  folder: RepositoryFolder,
  range: { start: number; end: number },
  options: Required<ListCommitsOptions>,
): Promise<FolderAnswer> {
  const wsl =
    process.platform === "win32" ? wslFolderOf(folder.path) : undefined;
  if (!wsl && !(await options.folderExists(folder.path))) {
    return { error: "This folder no longer exists." };
  }
  let git: CommitGit | undefined;
  try {
    git = await options.gitFor(folder, wsl);
  } catch {
    return { error: "Ajour couldn't run git in this folder." };
  }
  if (!git) return { error: "Git isn't installed on this computer." };
  try {
    // A repository first: outside one, `git config` still reads the user's
    // global email, or finds none, and either would hide what's wrong.
    const repository = await git.run(
      ["rev-parse", "--git-dir"],
      options.timeoutMs,
    );
    if (repository.timedOut || repository.code !== 0) {
      return { error: failureReason(repository) };
    }
    const email = await git.run(
      ["config", "--get", "user.email"],
      options.timeoutMs,
    );
    if (email.timedOut || (email.code !== 0 && email.code !== 1)) {
      return { error: failureReason(email) };
    }
    const user = email.stdout.trim();
    if (email.code === 1 || !user) {
      return {
        error:
          "Git has no user.email for this folder, so Ajour can't tell the user's commits.",
      };
    }
    // Local branches only: the user's own work, without remote copies,
    // tags or stash entries. Neither `--since` nor `--until`: both read the
    // committer date, and a commit belongs to the day it was authored, which
    // a rebase or an amend moves away from, either way, and a skewed clock
    // can put after it. So the walk goes from now, newest first, up to the
    // folder's cap, and the author dates are checked below. When the cap
    // ends the walk, the answer says it is truncated.
    const log = await git.run(
      [
        "log",
        "--branches",
        "--source",
        "--no-merges",
        "--fixed-strings",
        "--regexp-ignore-case",
        `--author=${user}`,
        `--max-count=${options.perFolderMax}`,
        `--format=%H${FIELD}%aI${FIELD}%ae${FIELD}%S${FIELD}%s${RECORD}`,
      ],
      options.timeoutMs,
    );
    if (log.timedOut || log.code !== 0) {
      // A repository without a commit yet has no branch to log.
      if (/does not have any commits/i.test(log.stderr)) {
        return { commits: [], truncated: false };
      }
      return { error: failureReason(log) };
    }
    const commits: AgentCommit[] = [];
    const records = log.stdout.split(RECORD).filter((record) => record.trim());
    for (const record of records) {
      const [hash, authoredAt, authorEmail, source, ...subject] = record
        .replace(/^\s+/, "")
        .split(FIELD);
      if (!hash || !authoredAt) continue;
      if (authorEmail?.toLowerCase() !== user.toLowerCase()) continue;
      const at = Date.parse(authoredAt);
      if (!(at >= range.start && at < range.end)) continue;
      const branch = source?.replace(/^refs\/heads\//, "");
      commits.push({
        hash,
        authoredAt,
        subject: subject.join(FIELD).trim(),
        ...(branch && !branch.startsWith("refs/") ? { branch } : {}),
        folder: folder.name,
        projectId: folder.projectId,
      });
    }
    return { commits, truncated: records.length >= options.perFolderMax };
  } catch (error) {
    if (error instanceof GitFailure) return { error: failureReason(error) };
    throw error;
  }
}

/** Runs `work` on each item, at most `limit` at a time, in order. */
async function mapLimited<Item, Result>(
  items: readonly Item[],
  limit: number,
  work: (item: Item) => Promise<Result>,
): Promise<Result[]> {
  const results: Result[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]!);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}

/**
 * The user's commits from `from` to `to`, local dates both included,
 * across `folders`: newest first, at most LIST_COMMITS_MAX, each once
 * though two folders share a repository. Throws `CommitRangeRefused` for a
 * range it won't read.
 */
export async function listCommits(
  folders: readonly RepositoryFolder[],
  input: { from: string; to: string },
  options: ListCommitsOptions = {},
): Promise<ApiToolOutput<"list_commits"> & { folderCount: number }> {
  const range = commitRange(input.from, input.to);
  const settings: Required<ListCommitsOptions> = {
    gitFor: options.gitFor ?? gitForFolder,
    folderExists: options.folderExists ?? nativeFolderExists,
    timeoutMs: options.timeoutMs ?? GIT_TIMEOUT_MS,
    perFolderMax: options.perFolderMax ?? PER_FOLDER_MAX,
  };
  const answers = await mapLimited(folders, CONCURRENT_FOLDERS, (folder) =>
    readFolder(folder, range, settings),
  );
  const seen = new Set<string>();
  const commits: AgentCommit[] = [];
  const errors: ApiToolOutput<"list_commits">["errors"] = [];
  let folderTruncated = false;
  answers.forEach((answer, index) => {
    const folder = folders[index]!;
    if ("error" in answer) {
      errors.push({
        folder: folder.name,
        projectId: folder.projectId,
        reason: answer.error,
      });
      return;
    }
    folderTruncated ||= answer.truncated;
    for (const commit of answer.commits) {
      if (seen.has(commit.hash)) continue;
      seen.add(commit.hash);
      commits.push(commit);
    }
  });
  commits.sort(
    (left, right) => Date.parse(right.authoredAt) - Date.parse(left.authoredAt),
  );
  return {
    commits: commits.slice(0, LIST_COMMITS_MAX),
    truncated: folderTruncated || commits.length > LIST_COMMITS_MAX,
    errors,
    folderCount: folders.length,
  };
}
