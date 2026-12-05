import os from "node:os";
import path from "node:path";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildDiff,
  parseDiff,
  type FileContents,
} from "../../../packages/review-deck/diff.ts";
import type { GuideJobConcern } from "../../../packages/review-deck/guide-job.ts";
import type { DeckGuideRuntime } from "./deck-guide-builds.ts";
import { builtFrom } from "./test-support/deck-guides.ts";
import { DECK_GUIDE_HUNK_LIMIT } from "./deck-service.ts";
import { InProcessPluginRuntime } from "./test-support/in-process-plugin-runtime.ts";
import { MemorySecretVault } from "./test-support/memory-secret-vault.ts";
import {
  apiRequest,
  startLocalApi,
  TEST_ORIGIN,
} from "./test-support/local-api.ts";
import { windowTokenHeader } from "./test-support/window-token.ts";

/*
 * Deck's service in the local API (#779): opening a pull request fetches both
 * versions of each changed file through the code host plugin and builds the
 * diff with Review Deck's vendored `buildDiff`, never with the host's patch.
 * The pull request on screen is kept in memory. The code host here is a fake
 * GitHub plugin, run in process, whose files are below.
 */

const ICON = "<svg viewBox='0 0 16 16'><path d='M0 0h16v16H0z' /></svg>";

const lines = (count: number, label = "line") =>
  Array.from({ length: count }, (_, index) => `${label} ${index + 1}\n`).join(
    "",
  );

/** One hunk as a patch of its file: the file's header, the `@@` line, its lines. */
const patch = (header: string[], hunk: string, body: string[]) =>
  [...header, hunk, ...body, ""].join("\n");

/** The file versions the fake code host holds: `sha:path`. */
const API_BASE = lines(20);
const API_HEAD = API_BASE.replace("line 2\n", "line two\n").replace(
  "line 18\n",
  "line eighteen\n",
);
const FILES: Record<string, string | "binary"> = {
  "base:src/api.ts": API_BASE,
  "head:src/api.ts": API_HEAD,
  "head:src/new.ts": "export const a = 1;\n",
  "base:src/old.ts": "export const b = 2;\n",
  "base:src/before.ts": "export const c = 3;\n",
  "head:src/moved.ts": "export const c = 3;\n",
  "base:assets/logo.png": "binary",
  "head:assets/logo.png": "binary",
  "base:src/broken.ts": "x\n",
};

/**
 * Pull request 30, whose summary every rule has a line in: a migration, a
 * TODO, debug output, a skipped test, a test per concern, code without one,
 * and docs. Its paths are `[base, head]`.
 */
const SUMMARY_FILES: Record<string, [string | null, string | null]> = {
  "db/migrations/0042_users.sql": [null, "CREATE TABLE users (id int);\n"],
  "src/retry.ts": [
    "export const retry = 1;\n",
    "// TODO: stop on 410\nconsole.log(attempt);\nexport const retry = 2;\n",
  ],
  "src/retry.test.ts": [
    'it("retries", () => {});\n',
    'it("retries", () => {});\nit.skip("stops on 410", () => {});\n',
  ],
  "src/billing.ts": ["export const a = 1;\n", "export const a = 2;\n"],
  "README.md": ["# Api\n", "# Api\n\nRetries stop on 410.\n"],
};
for (const [file, [base, head]] of Object.entries(SUMMARY_FILES)) {
  if (base !== null) FILES[`base:${file}`] = base;
  if (head !== null) FILES[`head:${file}`] = head;
}
const SUMMARY_CHANGED_FILES = Object.entries(SUMMARY_FILES).map(
  ([file, [base]]) => ({
    path: file,
    status: base === null ? "added" : "modified",
  }),
);

/** The pull request's files, in the order the host lists them, which is not path order. */
const CHANGED_FILES = [
  { path: "src/new.ts", status: "added" },
  { path: "src/api.ts", status: "modified" },
  { path: "src/old.ts", status: "removed" },
  { path: "assets/logo.png", status: "modified", binary: true },
  { path: "src/moved.ts", previousPath: "src/before.ts", status: "renamed" },
];

const pluginSource = `
const FILES = ${JSON.stringify(FILES)};
const CHANGED_FILES = ${JSON.stringify(CHANGED_FILES)};
const SUMMARY_CHANGED_FILES = ${JSON.stringify(SUMMARY_CHANGED_FILES)};
export async function validateConnection({ config }) {
  return { normalizedConfig: config, connectionSummary: {} };
}
// So many hunks, 100 a file, so no file nears the diff's time budget on a slow runner.
function hugeFiles(hunks) {
  const files = [];
  for (let left = hunks, index = 0; left > 0; left -= 100, index += 1) {
    files.push({ path: "huge" + hunks + "/" + index + "-" + Math.min(left, 100) + ".ts", status: "modified" });
  }
  return files;
}
export async function getPullRequestContent(connection, request) {
  if (request.number === 404) throw new Error("GitHub request failed (404): Not Found.");
  if (request.number === 12) {
    globalThis.deckListGate.started += 1;
    await globalThis.deckListGate.opened;
  }
  const files =
    request.number === 12 ? [{ path: "src/new.ts", status: "added" }]
    : request.number === 13
      ? [{ path: "slow/a.ts", status: "added" }, { path: "slow/b.ts", status: "added" }]
    : request.number === 14 ? [{ path: "slow/a.ts", status: "added" }]
    : request.number === 9 ? [{ path: "src/broken.ts", status: "modified" }]
    : request.number === 8 ? [{ path: "src/new.ts", status: "added" }]
    : request.number === 11 ? [{ path: "src/gone.ts", status: "modified" }]
    : request.number === 10
      ? Array.from({ length: 20 }, (_, index) => ({ path: "slow/" + index + ".ts", status: "added" }))
    : request.number >= 20 && request.number < 30
      ? [{ path: "pr" + request.number + "/a.ts", status: "added" }]
    : request.number === 30 ? SUMMARY_CHANGED_FILES
    : request.number === 40 ? hugeFiles(1000)
    : request.number === 41 ? hugeFiles(1001)
    : request.number === 42
      ? [{ path: "rewritten/lock.json", status: "modified" }, { path: "src/api.ts", status: "modified" }]
    : request.number === 43 ? [{ path: "huge500/0-500.ts", status: "modified" }]
    : request.number === 45
      ? [{ path: "many/0.ts", status: "modified" }, { path: "many/unread.ts", status: "modified" }]
    : request.number === 44
      ? Array.from({ length: 50 }, (_, index) => ({ path: "many/" + index + ".ts", status: "modified" }))
    : CHANGED_FILES;
  return {
    headSha: globalThis.deckHeads?.[request.number] ?? "head",
    baseSha: "base",
    // The host's patch is never used: this one would cut other hunks.
    files: files.map((file) => ({ additions: 1, deletions: 1, binary: false, patch: "@@ -1 +1 @@\\n-nothing\\n+like this", ...file })),
  };
}
export async function getLinkedTickets(connection, request) {
  if (request.number === 31 && !globalThis.deckTicketsBack) throw new Error("GitHub request failed (502).");
  if (request.number === 31) return { tickets: [{ number: 5, title: "Back again", body: "", url: "https://github.com/acme/api/issues/5", state: "Open" }] };
  if (request.number !== 30) return { tickets: [] };
  return {
    tickets: [
      {
        number: 482,
        repository: "acme/api",
        title: "Retries never stop on 410",
        body: "The ticket's own words.",
        url: "https://github.com/acme/api/issues/482",
        state: "Open",
      },
      {
        number: 12,
        repository: "acme/web",
        title: "Show the retries",
        body: "",
        url: "https://github.com/acme/web/issues/12",
        state: "Closed",
      },
    ],
  };
}
export async function syncPullRequests() {
  return { viewer: { login: "octocat", isBot: false }, pullRequests: globalThis.deckSynced ?? [] };
}
export async function getFileContent(connection, request) {
  if (request.path === "src/broken.ts") throw new Error("GitHub request failed (500).");
  if (request.path.startsWith("slow/")) {
    globalThis.deckSlowReads = (globalThis.deckSlowReads ?? 0) + 1;
    await globalThis.deckTestGate;
    return { kind: "text", content: "slow\\n" };
  }
  if (request.path.startsWith("huge")) {
    // One changed line in every 8, far enough apart for a hunk each.
    const hunks = Number(request.path.slice(request.path.lastIndexOf("-") + 1, -".ts".length));
    const lines = Array.from({ length: hunks * 8 }, (_, index) =>
      request.sha === "head" && index % 8 === 0 ? "changed " + index : "line " + index);
    return { kind: "text", content: lines.join("\\n") + "\\n" };
  }
  if (request.path.startsWith("rewritten/")) {
    // A lockfile regenerated: 4,000 of its 4,200 lines replaced, 133 KB.
    const lines = Array.from({ length: 4200 }, (_, index) =>
      '  "' + (request.sha === "head" && index >= 100 && index < 4100 ? "b" : "a") + "-" + index + '": "value number ' + index + '",');
    return { kind: "text", content: lines.join("\\n") + "\\n" };
  }
  if (request.path.startsWith("many/")) {
    return { kind: "text", content: request.sha + " " + request.path + "\\n" };
  }
  if (request.path.startsWith("pr")) {
    return { kind: "text", content: "export const value = 1;\\n" };
  }
  const content = FILES[request.sha + ":" + request.path];
  if (content === undefined) return { kind: "missing" };
  if (content === "binary") return { kind: "binary" };
  return { kind: "text", content };
}
`;

/** The code host a test plugin stands for: its id, its name, its address field and a repository of it. */
interface TestCodeHost {
  id: string;
  displayName: string;
  urlField: string;
  url: string;
  repository: string;
}

const GITHUB: TestCodeHost = {
  id: "github",
  displayName: "GitHub",
  urlField: "baseUrl",
  url: "https://github.com",
  repository: "acme/api",
};

async function createCodeHostPlugin(
  parent: string,
  source = pluginSource,
  host = GITHUB,
) {
  const directory = path.join(parent, host.id);
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, "plugin.json"),
    JSON.stringify({
      id: host.id,
      version: "1.0.0",
      apiVersion: 4,
      displayName: host.displayName,
      description: "Test code host.",
      iconSvg: ICON,
      entrypoint: "plugin.mjs",
      capabilities: { codeHost: {} },
      connectionFields: [
        {
          id: "label",
          label: "Connection label",
          type: "text",
          required: true,
        },
        { id: "tenantLabel", label: "Account", type: "text", required: true },
        {
          id: host.urlField,
          label: `${host.displayName} URL`,
          type: "url",
          required: true,
        },
      ],
    }),
    "utf8",
  );
  await writeFile(path.join(directory, "plugin.mjs"), source, "utf8");
  return directory;
}

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

async function startDeck(
  source?: string,
  deckGuideRuntime?: DeckGuideRuntime,
  deckGuideTimeoutMs?: number,
  host = GITHUB,
) {
  const root = await mkdtemp(path.join(os.tmpdir(), "ajour-deck-"));
  stops.push(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const pluginDirectory = await createCodeHostPlugin(root, source, host);
  /** Without the plugin, its connections stay in the state file, as after an uninstall that kept them. */
  const launch = async (withPlugin = true) => {
    const started = await startLocalApi({
      pluginRuntime: new InProcessPluginRuntime(),
      vault: new MemorySecretVault(),
      allowDevelopmentPlugins: true,
      developmentPluginDirectories: withPlugin ? [pluginDirectory] : [],
      deckGuideRuntime,
      deckGuideTimeoutMs,
      // The state file, and the content cache beside it, outlive a restart.
      statePath: path.join(root, "state.json"),
    });
    let stopped = false;
    const stop = async () => {
      if (stopped) return;
      stopped = true;
      await started.stop();
    };
    stops.unshift(stop);
    return { ...started, stop };
  };
  let api = await launch();
  const created = await apiRequest(
    api.baseUrl,
    `/api/plugins/${host.id}/connections`,
    {
      values: {
        label: "Work",
        tenantLabel: "acme",
        autoSync: true,
        autoSyncIntervalMinutes: 5,
        [host.urlField]: host.url,
      },
    },
  );
  expect(created.status).toBe(200);
  const connectionId = created.body.connection.id as string;
  const open = (number = 7, headSha?: string) =>
    apiRequest(
      api.baseUrl,
      `/api/deck/${host.id}/connections/${connectionId}/open`,
      { repository: host.repository, number, ...(headSha ? { headSha } : {}) },
    );
  const fileReads = () =>
    api.events.filter(
      (event) =>
        event.name === "pull_request.load_file" &&
        event.kind === "plugin_operation",
    ).length;
  const fileLists = () =>
    api.events.filter(
      (event) =>
        event.name === "pull_request.load" && event.kind === "plugin_operation",
    ).length;
  const preload = (...numbers: number[]) =>
    apiRequest(
      api.baseUrl,
      `/api/deck/${host.id}/connections/${connectionId}/preload`,
      {
        pullRequests: numbers.map((number) => ({
          repository: host.repository,
          number,
        })),
      },
    );
  const storage = async () =>
    (await apiRequest(api.baseUrl, "/api/deck/storage")).body as {
      sizeBytes: number;
      capBytes: number;
      entryCount: number;
      pendingRemovalCount: number;
      keptCloneFolderCount: number;
    };
  return {
    get api() {
      return api;
    },
    root,
    connectionId,
    open,
    preload,
    fileReads,
    fileLists,
    storage,
    setCap: (capBytes: number) =>
      apiRequest(api.baseUrl, "/api/deck/storage", { capBytes }),
    clearCache: () => apiRequest(api.baseUrl, "/api/deck/storage/clear", {}),
    sync: (pullRequests: { number: number; state: string }[]) => {
      const holder = globalThis as { deckSynced?: unknown };
      holder.deckSynced = pullRequests.map(({ number, state }) =>
        fact(number, state),
      );
      stops.push(async () => {
        delete holder.deckSynced;
      });
      return apiRequest(
        api.baseUrl,
        `/api/code-hosts/github/connections/${connectionId}/syncPullRequests`,
        { tracked: [] },
      );
    },
    deleteConnection: () =>
      fetch(`${api.baseUrl}/api/plugins/github/connections/${connectionId}`, {
        method: "DELETE",
        headers: { ...windowTokenHeader, Origin: TEST_ORIGIN },
      }),
    /** Stops the API and starts another on the same state file and cache. */
    async restart(withPlugin = true) {
      await api.stop();
      api = await launch(withPlugin);
    },
  };
}

/** A pull request as a sync reports it, in `state`. */
const fact = (number: number, state: string) => ({
  id: `PR_${number}`,
  repository: "acme/api",
  number,
  url: `https://github.com/acme/api/pull/${number}`,
  title: "A change",
  author: { login: "someone", isBot: false },
  state,
  draft: false,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_100_000,
  ...(state === "open" ? {} : { closedAt: 1_700_000_200_000 }),
  viewerIsAuthor: false,
  headSha: "head",
  lastPushedAt: 1_700_000_050_000,
  reviewRequests: [],
  reviews: [],
  comments: [],
  checks: "none",
  mergeability: "unknown",
});

/** Moves a pull request's head in the fake code host, as a push does. */
function push(number: number, headSha: string) {
  const holder = globalThis as { deckHeads?: Record<number, string> };
  holder.deckHeads = { ...holder.deckHeads, [number]: headSha };
  stops.push(async () => {
    delete holder.deckHeads;
  });
}

/** How many hunks an opened pull request's files have. */
const hunkCount = (files: { hunks: unknown[] }[]) =>
  files.reduce((count, file) => count + file.hunks.length, 0);

/**
 * Builds guides in process instead of the worker thread: one concern per
 * pull request, titled with its folder, such as `pr20`. `hold` keeps a
 * pull request's build running until its release is called. `started` and
 * `built` list the builds in the order they started and ended.
 */
function heldGuides() {
  const started: string[] = [];
  const built: string[] = [];
  const holds = new Map<string, Promise<void>>();
  const runtime: DeckGuideRuntime = {
    async build(input, signal) {
      const name = [...input.new.keys(), ...input.old.keys()][0]!.split(
        "/",
      )[0]!;
      started.push(name);
      await Promise.race([
        holds.get(name),
        new Promise((_, reject) =>
          signal.addEventListener("abort", () =>
            reject(new Error("Cancelled.")),
          ),
        ),
      ]);
      built.push(name);
      return builtFrom(input, [
        {
          id: "g1",
          title: name,
          rationale: "",
          hunkIds: parseDiff(input.diff).flatMap((file) =>
            file.hunks.map((hunk) => hunk.id),
          ),
        },
      ]);
    },
    close: async () => {},
  };
  const hold = (name: string) => {
    let release!: () => void;
    holds.set(
      name,
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    stops.push(async () => release());
    return release;
  };
  return { runtime, hold, started, built };
}

/**
 * Review Deck's pipeline, loaded at run time: importing it by name would
 * type-check the vendored code with the API's stricter settings
 * (packages/review-deck/VENDORED.md).
 */
type Pipeline = {
  runPipeline(
    input: {
      title: string;
      description: string;
      diff: string;
      files: { get(path: string, side: "old" | "new"): Promise<string | null> };
    },
    config: unknown,
    deps: unknown,
  ): Promise<{ groups: GuideJobConcern[] }>;
  mergeConfig(): unknown;
  createPipelineDeps(): Promise<unknown>;
};
const pipelineEntry = "../../../packages/review-deck/pipeline.ts";
const loadPipeline = () =>
  import(new URL(pipelineEntry, import.meta.url).href) as Promise<Pipeline>;

/** Holds the file reads of the `slow/` files until `release` runs. */
function holdSlowReads() {
  let release!: () => void;
  (globalThis as { deckTestGate?: Promise<void> }).deckTestGate = new Promise(
    (resolve) => {
      release = resolve;
    },
  );
  stops.push(async () => {
    release();
    delete (globalThis as { deckTestGate?: Promise<void> }).deckTestGate;
    delete (globalThis as { deckSlowReads?: number }).deckSlowReads;
  });
  return release;
}

/** The `slow/` file reads started so far. */
const slowReadsStarted = () =>
  (globalThis as { deckSlowReads?: number }).deckSlowReads ?? 0;

/** Holds pull request 12's file list until `release` runs, counting the lists started. */
function holdListing() {
  let release!: () => void;
  const gate = {
    started: 0,
    opened: new Promise<void>((resolve) => {
      release = resolve;
    }),
  };
  (globalThis as { deckListGate?: typeof gate }).deckListGate = gate;
  stops.push(async () => {
    release();
    delete (globalThis as { deckListGate?: typeof gate }).deckListGate;
  });
  return { release, started: () => gate.started };
}

/** The file reads the plugin host ran that ended with `outcome`. */
const readsOf = (
  events: { name: string; kind: string; outcome?: string }[],
  outcome: string,
) =>
  events.filter(
    (event) =>
      event.name === "pull_request.load_file" &&
      event.kind === "plugin_operation" &&
      event.outcome === outcome,
  ).length;

describe("opening a pull request in Deck", () => {
  it("returns every file in path order, with the hunks Review Deck cuts from both versions", async () => {
    const { open } = await startDeck();

    const opened = await open();

    expect(opened.body.error).toBeUndefined();
    expect(opened.status).toBe(200);
    expect(opened.body).toEqual({
      headSha: "head",
      baseSha: "base",
      // The guide's own tests are below.
      guide: expect.objectContaining({ madeWith: "code" }),
      files: [
        {
          path: "assets/logo.png",
          status: "modified",
          binary: true,
          hunks: [
            expect.objectContaining({ id: "assets/logo.png#0", header: "" }),
          ],
        },
        {
          path: "src/api.ts",
          status: "modified",
          binary: false,
          hunks: [
            {
              id: "src/api.ts#0",
              header: "@@ -1,5 +1,5 @@",
              oldStart: 1,
              oldLines: 5,
              newStart: 1,
              newLines: 5,
              patch: patch(
                [
                  "diff --git a/src/api.ts b/src/api.ts",
                  "--- a/src/api.ts",
                  "+++ b/src/api.ts",
                ],
                "@@ -1,5 +1,5 @@",
                [
                  " line 1",
                  "-line 2",
                  "+line two",
                  " line 3",
                  " line 4",
                  " line 5",
                ],
              ),
            },
            {
              id: "src/api.ts#1",
              header: "@@ -15,6 +15,6 @@",
              oldStart: 15,
              oldLines: 6,
              newStart: 15,
              newLines: 6,
              patch: patch(
                [
                  "diff --git a/src/api.ts b/src/api.ts",
                  "--- a/src/api.ts",
                  "+++ b/src/api.ts",
                ],
                "@@ -15,6 +15,6 @@",
                [
                  " line 15",
                  " line 16",
                  " line 17",
                  "-line 18",
                  "+line eighteen",
                  " line 19",
                  " line 20",
                ],
              ),
            },
          ],
        },
        {
          path: "src/moved.ts",
          previousPath: "src/before.ts",
          status: "renamed",
          binary: false,
          hunks: [
            expect.objectContaining({ id: "src/moved.ts#0", header: "" }),
          ],
        },
        {
          path: "src/new.ts",
          status: "added",
          binary: false,
          hunks: [
            expect.objectContaining({
              id: "src/new.ts#0",
              header: "@@ -1,0 +1,1 @@",
              patch: patch(
                [
                  "diff --git a/src/new.ts b/src/new.ts",
                  "new file mode 100644",
                  "--- /dev/null",
                  "+++ b/src/new.ts",
                ],
                "@@ -1,0 +1,1 @@",
                ["+export const a = 1;"],
              ),
            }),
          ],
        },
        {
          path: "src/old.ts",
          status: "deleted",
          binary: false,
          hunks: [
            expect.objectContaining({
              id: "src/old.ts#0",
              header: "@@ -1,1 +1,0 @@",
              patch: patch(
                [
                  "diff --git a/src/old.ts b/src/old.ts",
                  "deleted file mode 100644",
                  "--- a/src/old.ts",
                  "+++ /dev/null",
                ],
                "@@ -1,1 +1,0 @@",
                ["-export const b = 2;"],
              ),
            }),
          ],
        },
      ],
    });
  });

  it("gives the hunk ids and headers buildDiff gives for the same contents", async () => {
    const { open } = await startDeck();
    const text = (key: string) => {
      const content = FILES[key];
      return content === undefined || content === "binary" ? null : content;
    };
    const changes = [
      { path: "src/api.ts", changeType: "edit" as const },
      { path: "src/new.ts", changeType: "add" as const },
      { path: "src/old.ts", changeType: "delete" as const },
      {
        path: "src/moved.ts",
        originalPath: "src/before.ts",
        changeType: "rename" as const,
      },
      { path: "assets/logo.png", changeType: "edit" as const },
    ];
    const contents = new Map<string, FileContents>(
      changes.map((change) => [
        change.path,
        {
          old: text(
            `base:${"originalPath" in change ? change.originalPath : change.path}`,
          ),
          new: text(`head:${change.path}`),
          binary: change.path === "assets/logo.png",
          tooLarge: false,
        },
      ]),
    );
    const expected = parseDiff(buildDiff(changes, contents)).flatMap((file) =>
      file.hunks.map((hunk) => [hunk.id, hunk.header]),
    );

    const opened = await open();

    const served = (
      opened.body.files as { hunks: { id: string; header: string }[] }[]
    ).flatMap((file) => file.hunks.map((hunk) => [hunk.id, hunk.header]));
    expect(served.sort()).toEqual(expected.sort());
  });

  it("shows a file whose diff would take too long as too large to diff, without stalling the API, and opens the rest", async () => {
    // Diffed on the main thread with no budget, this lockfile blocked the
    // API for seconds and gave one hunk of 8,000 lines.
    const { api, open } = await startDeck();
    let longestStall = 0;
    let last = performance.now();
    const ticks = setInterval(() => {
      const now = performance.now();
      longestStall = Math.max(longestStall, now - last);
      last = now;
    }, 5);

    const started = performance.now();
    const opened = await open(42);
    const took = performance.now() - started;
    clearInterval(ticks);

    expect(opened.status).toBe(200);
    const [lockfile, other] = opened.body.files as Record<string, unknown>[];
    expect(lockfile).toEqual({
      path: "rewritten/lock.json",
      status: "modified",
      binary: false,
      tooLarge: { oldLines: 4_200, newLines: 4_200 },
      hunks: [
        expect.objectContaining({
          id: "rewritten/lock.json#0",
          header: "",
          oldLines: 0,
          newLines: 0,
        }),
      ],
    });
    expect(other).toMatchObject({ path: "src/api.ts" });
    expect(other).not.toHaveProperty("tooLarge");
    expect((other!.hunks as unknown[]).length).toBe(2);
    // Its guide is built from the rest.
    expect(opened.body.guide).toMatchObject({ madeWith: "code" });
    // The diff is written in a worker: the API's own thread never waits on
    // it. The margins are a slow CI runner's.
    expect(longestStall).toBeLessThan(250);
    expect(took).toBeLessThan(3_000);
    expect(
      api.events.find(
        (event) => event.name === "deck.open" && event.kind === "request",
      ),
    ).toMatchObject({ outcome: "ok", deck: { file_count: 2, hunk_count: 3 } });
  });

  it("shows the hunks of a long file with many scattered changes", async () => {
    const { open } = await startDeck();

    const opened = await open(43);

    expect(opened.status).toBe(200);
    const [file] = opened.body.files as Record<string, unknown>[];
    expect(file).not.toHaveProperty("tooLarge");
    expect(file!.hunks as unknown[]).toHaveLength(500);
  });

  it("keeps the pull request on screen, and reads no file again of one opened before, from the content cache", async () => {
    const { open, fileReads } = await startDeck();

    await open();
    // Both versions of the modified, binary and renamed files, one of the
    // added and deleted ones.
    expect(fileReads()).toBe(8);

    expect((await open()).status).toBe(200);
    expect(fileReads()).toBe(8);

    expect((await open(8)).status).toBe(200);
    expect(fileReads()).toBe(9);
    await open();
    expect(fileReads()).toBe(9);
  });

  it("answers the plugin's error when a file can't be read, and names it on the event", async () => {
    const { api, open } = await startDeck();

    const opened = await open(9);

    expect(opened).toEqual({
      status: 502,
      body: { error: "GitHub request failed (500)." },
    });
    expect(
      api.events.find(
        (event) => event.name === "deck.open" && event.kind === "request",
      ),
    ).toMatchObject({ outcome: "error" });
  });

  it("answers the plugin's error when the pull request can't be read", async () => {
    const { open } = await startDeck();

    await expect(open(404)).resolves.toEqual({
      status: 502,
      body: { error: "GitHub request failed (404): Not Found." },
    });
  });

  it("counts the files and hunks on the event, never a path", async () => {
    const { api, open } = await startDeck();

    await open();
    await open();

    const opens = api.events.filter(
      (event) => event.name === "deck.open" && event.kind === "request",
    );
    expect(opens).toHaveLength(2);
    expect(opens[0]).toMatchObject({
      outcome: "ok",
      deck: { file_count: 5, hunk_count: 6, file_read_count: 8, kept: false },
    });
    expect(opens[1]).toMatchObject({
      deck: { file_count: 5, hunk_count: 6, file_read_count: 0, kept: true },
    });
    expect(JSON.stringify(opens)).not.toContain("src/api.ts");
  });

  it("stops building a pull request's diff once another one opens, and answers that it was replaced", async () => {
    const { api, open } = await startDeck();
    const fileLists = () =>
      api.events.filter(
        (event) =>
          event.name === "pull_request.load" &&
          event.kind === "plugin_operation",
      ).length;
    let release!: () => void;
    (globalThis as { deckTestGate?: Promise<void> }).deckTestGate = new Promise(
      (resolve) => {
        release = resolve;
      },
    );
    try {
      // Pull request 10's 20 files are read 3 at a time, and the first
      // three wait. Pull request 7 opens while they do.
      const slow = open(10);
      await expect.poll(fileLists).toBe(1);
      const fast = open(7);
      await expect.poll(fileLists).toBe(2);
      release();

      await expect(slow).resolves.toEqual({
        status: 409,
        body: { error: "Another pull request opened in Deck." },
      });
      expect((await fast).status).toBe(200);
      // The three reads already running finished; none of the other 17 started.
      expect(readsOf(api.events, "ok")).toBe(3 + 8);
      expect(
        api.events.find(
          (event) =>
            event.name === "deck.open" &&
            event.kind === "request" &&
            (event as { outcome_reason?: string }).outcome_reason ===
              "replaced",
        ),
      ).toMatchObject({ outcome: "refused" });
    } finally {
      release();
      delete (globalThis as { deckTestGate?: Promise<void> }).deckTestGate;
    }
  });

  it("answers the pull request opened last, even when an earlier one's file list comes back after it", async () => {
    const { api, open } = await startDeck();
    const fileLists = () =>
      api.events.filter(
        (event) =>
          event.name === "pull_request.load" &&
          event.kind === "plugin_operation",
      ).length;
    const releaseReads = holdSlowReads();
    const listing = holdListing();

    // Pull request 12's file list waits. Pull request 10 opens meanwhile,
    // lists its files and starts reading them.
    const earlier = open(12);
    await expect.poll(listing.started).toBe(1);
    const later = open(10);
    await expect.poll(fileLists).toBe(1);
    listing.release();

    await expect(earlier).resolves.toEqual({
      status: 409,
      body: { error: "Another pull request opened in Deck." },
    });
    releaseReads();
    expect((await later).status).toBe(200);
  });

  it("answers that it was replaced when another pull request opens during its last file reads", async () => {
    const { api, open } = await startDeck();
    const fileLists = () =>
      api.events.filter(
        (event) =>
          event.name === "pull_request.load" &&
          event.kind === "plugin_operation",
      ).length;
    const release = holdSlowReads();

    // Pull request 13's two files are read in one batch, and both wait.
    const replaced = open(13);
    await expect.poll(fileLists).toBe(1);
    const next = open(8);
    await expect.poll(fileLists).toBe(2);
    release();

    await expect(replaced).resolves.toEqual({
      status: 409,
      body: { error: "Another pull request opened in Deck." },
    });
    expect((await next).status).toBe(200);
  });

  it("waits to list the files while the plugin runs as many operations as it may", async () => {
    const { open } = await startDeck();
    const listing = holdListing();

    // Four file lists of pull request 12 take the plugin's four slots.
    const held = [open(12), open(12), open(12), open(12)];
    await expect.poll(listing.started).toBe(4);
    const next = open(7);
    await new Promise((resolve) => setTimeout(resolve, 100));
    listing.release();

    expect((await next).status).toBe(200);
    for (const opened of await Promise.all(held)) {
      expect(opened.status).toBe(409);
    }
  });

  it("fails rather than show a file added in full when a version the file list names is missing", async () => {
    const { open } = await startDeck();

    await expect(open(11)).resolves.toEqual({
      status: 502,
      body: {
        error:
          "The code host has no version of a changed file at a commit the pull request names.",
      },
    });
  });

  it("says to update the plugin when it doesn't read a pull request's changes", async () => {
    const { api, open } = await startDeck(
      pluginSource.replace(/export async function getFileContent[\s\S]*$/, ""),
    );

    await expect(open()).resolves.toEqual({
      status: 404,
      body: {
        error:
          "Update the GitHub plugin in Settings › Plugins to review pull requests in Deck.",
        reason: "not_supported",
      },
    });
    expect(
      api.events.find(
        (event) => event.name === "deck.open" && event.kind === "request",
      ),
    ).toMatchObject({ outcome: "refused", outcome_reason: "not_supported" });
  });

  it("refuses a pull request of a connection that does not exist", async () => {
    const { api } = await startDeck();

    const opened = await apiRequest(
      api.baseUrl,
      "/api/deck/github/connections/missing/open",
      { repository: "acme/api", number: 7 },
    );

    expect(opened).toEqual({
      status: 404,
      body: { error: "Connection not found." },
    });
  });
});

/**
 * The test plugin with `getFileContents` (#1008): each batch's versions
 * read as `getFileContent` reads them, and a path with "unread" in it
 * left for Deck to read alone.
 */
const batchedPluginSource = `${pluginSource}
export async function getFileContents(connection, request) {
  (globalThis.deckBatches ??= []).push(request.files.length);
  return {
    files: await Promise.all(request.files.map((file) =>
      file.path.includes("unread")
        ? { kind: "unread" }
        : getFileContent(connection, { repository: request.repository, ...file }))),
  };
}
`;

describe("reading a pull request's files in batches (#1008)", () => {
  const batchReads = (api: { events: { name: string; kind: string }[] }) =>
    api.events.filter(
      (event) =>
        event.name === "pull_request.load_files" &&
        event.kind === "plugin_operation",
    ).length;
  afterEach(() => {
    delete (globalThis as { deckBatches?: number[] }).deckBatches;
  });

  it("opens the same diff as one read per file, in one run of the plugin", async () => {
    const one = await startDeck();
    const batched = await startDeck(batchedPluginSource);

    const expected = await one.open();
    const opened = await batched.open();

    expect(opened.status).toBe(200);
    expect(opened.body).toEqual(expected.body);
    expect(batchReads(batched.api)).toBe(1);
    expect(batched.fileReads()).toBe(0);
    expect((globalThis as { deckBatches?: number[] }).deckBatches).toEqual([8]);
  });

  it("asks for at most 40 versions a run", async () => {
    const { api, open, fileReads } = await startDeck(batchedPluginSource);

    const opened = await open(44);

    expect(opened.status).toBe(200);
    expect(opened.body.files).toHaveLength(50);
    expect(
      [...((globalThis as { deckBatches?: number[] }).deckBatches ?? [])].sort(
        (a, b) => a - b,
      ),
    ).toEqual([20, 40, 40]);
    expect(batchReads(api)).toBe(3);
    expect(fileReads()).toBe(0);
  });

  it("reads alone a version the batch left unread", async () => {
    // Both versions of many/unread.ts come back unread, and many/0.ts's read.
    const { open, fileReads } = await startDeck(batchedPluginSource);

    const opened = await open(45);

    expect(opened.status).toBe(200);
    expect(
      opened.body.files.map((file: { path: string }) => file.path),
    ).toEqual(["many/0.ts", "many/unread.ts"]);
    expect(fileReads()).toBe(2);
  });

  it("reads one file at a time from a plugin without batches, and asks it for a batch once", async () => {
    const { api, open, fileReads } = await startDeck();

    expect((await open()).status).toBe(200);
    expect((await open(8)).status).toBe(200);

    expect(batchReads(api)).toBe(1);
    expect(fileReads()).toBe(9);
  });

  it("fails the open with the plugin's error when a batch fails", async () => {
    const { open, fileReads } = await startDeck(batchedPluginSource);

    await expect(open(9)).resolves.toMatchObject({
      status: 502,
      body: { error: "GitHub request failed (500)." },
    });
    expect(fileReads()).toBe(0);
  });
});

describe("the checks of a pull request in Deck", () => {
  const withChecks = `${pluginSource}
export async function getChecks(connection, request) {
  return {
    checks: [
      { name: "build", state: "success", url: "https://ci.example.test/build" },
      { name: "test", state: "pending" },
    ],
  };
}
`;
  const readChecks = (baseUrl: string, connectionId: string) =>
    apiRequest(
      baseUrl,
      `/api/code-hosts/github/connections/${connectionId}/getChecks`,
      { repository: "acme/api", number: 7 },
    );

  it("reads each check's name, state and url through the code host plugin", async () => {
    const { api, connectionId } = await startDeck(withChecks);

    await expect(readChecks(api.baseUrl, connectionId)).resolves.toEqual({
      status: 200,
      body: {
        checks: [
          {
            name: "build",
            state: "success",
            url: "https://ci.example.test/build",
          },
          { name: "test", state: "pending" },
        ],
      },
    });
    expect(
      api.events.find(
        (event) =>
          event.name === "pull_request.load_checks" && event.kind === "request",
      ),
    ).toMatchObject({ outcome: "ok", pull_request: { check_count: 2 } });
  });

  it("says to update the plugin when it has no getChecks", async () => {
    const { api, connectionId } = await startDeck();

    await expect(readChecks(api.baseUrl, connectionId)).resolves.toEqual({
      status: 404,
      body: {
        error:
          "Update the GitHub plugin in Settings › Plugins to see a pull request's checks in Deck.",
        reason: "not_supported",
      },
    });
    expect(
      api.events.find(
        (event) =>
          event.name === "pull_request.load_checks" && event.kind === "request",
      ),
    ).toMatchObject({ outcome: "refused", outcome_reason: "not_supported" });
  });
});

describe("writes that name their submission (#784)", () => {
  /*
   * A code host whose lookup and post race, as GitHub's do: a try finds what
   * an earlier one posted only on a retry, and posts after a pause. Two
   * windows retrying the same saved draft would both find nothing and both
   * post, unless the local API runs them one at a time.
   */
  const withWrites = `${pluginSource}
async function write(kind, request) {
  const host = (globalThis.deckWrites ??= { posted: [], seen: [] });
  host.seen.push({ kind, submissionId: request.submissionId, firstTriedAt: request.firstTriedAt });
  const found =
    request.firstTriedAt !== undefined &&
    host.posted.find((post) => post.kind === kind && post.submissionId === request.submissionId);
  const id = found ? found.id : String(host.posted.length + 1);
  if (!found) {
    await globalThis.deckWriteGate;
    host.posted.push({ kind, submissionId: request.submissionId, id });
  }
  return kind === "review" ? { reviewId: id } : { commentId: id };
}
export async function submitReview(connection, request) { return write("review", request); }
export async function postComment(connection, request) { return write("comment", request); }
export async function replyToThread(connection, request) { return write("reply", request); }
`;
  const requests = {
    submitReview: (submissionId: string, firstTriedAt?: number) => ({
      repository: "acme/api",
      number: 7,
      headSha: "head",
      verdict: "approve",
      comments: [],
      submissionId,
      ...(firstTriedAt === undefined ? {} : { firstTriedAt }),
    }),
    postComment: (submissionId: string, firstTriedAt?: number) => ({
      repository: "acme/api",
      number: 7,
      body: "Why 410 only?",
      submissionId,
      ...(firstTriedAt === undefined ? {} : { firstTriedAt }),
    }),
    // A reply is named like a comment (#785).
    replyToThread: (submissionId: string, firstTriedAt?: number) => ({
      repository: "acme/api",
      number: 7,
      threadId: "thread-1",
      body: "Agreed.",
      submissionId,
      ...(firstTriedAt === undefined ? {} : { firstTriedAt }),
    }),
  };
  const host = () =>
    (
      globalThis as {
        deckWrites?: {
          posted: unknown[];
          seen: { submissionId: string; firstTriedAt?: number }[];
        };
      }
    ).deckWrites ?? { posted: [], seen: [] };
  /** Holds every post until `open`. */
  function gate() {
    let open!: () => void;
    (globalThis as { deckWriteGate?: Promise<void> }).deckWriteGate =
      new Promise<void>((resolve) => (open = resolve));
    return open;
  }
  /** Until the plugin saw `count` tries, or a moment passed without them. */
  async function seen(count: number) {
    for (let wait = 0; wait < 30 && host().seen.length < count; wait += 1)
      await new Promise((resolve) => setTimeout(resolve, 10));
  }
  afterEach(() => {
    delete (globalThis as { deckWrites?: unknown }).deckWrites;
    delete (globalThis as { deckWriteGate?: unknown }).deckWriteGate;
  });

  it.each(["submitReview", "postComment", "replyToThread"] as const)(
    "%s: two windows retrying the same saved draft post it once",
    async (operation) => {
      const { api, connectionId } = await startDeck(withWrites);
      const open = gate();
      const send = () =>
        apiRequest(
          api.baseUrl,
          `/api/code-hosts/github/connections/${connectionId}/${operation}`,
          requests[operation]("review_submission_1", 1_000),
        );

      const answers = Promise.all([send(), send()]);
      await seen(2);
      open();

      const id = operation === "submitReview" ? "reviewId" : "commentId";
      expect(await answers).toEqual([
        { status: 200, body: { [id]: "1" } },
        { status: 200, body: { [id]: "1" } },
      ]);
      expect(host().posted).toHaveLength(1);
    },
  );

  it("tells a try that waited behind another of its submission when that one was tried", async () => {
    const { api, connectionId } = await startDeck(withWrites);
    const open = gate();
    const send = () =>
      apiRequest(
        api.baseUrl,
        `/api/code-hosts/github/connections/${connectionId}/submitReview`,
        // Two first tries of one name: neither has a time of its own.
        requests.submitReview("review_submission_1"),
      );

    const before = Date.now();
    const answers = Promise.all([send(), send()]);
    await seen(2);
    open();
    await answers;

    expect(host().posted).toHaveLength(1);
    const [first, second] = host().seen;
    expect(first!.firstTriedAt).toBeUndefined();
    expect(second!.firstTriedAt).toBeGreaterThanOrEqual(before);
  });

  it("passes on a review whose vote the code host withheld for new commits", async () => {
    const { api, connectionId } = await startDeck(`${pluginSource}
export async function submitReview() {
  return { reviewId: "1", voteWithheld: { reason: "new_commits" } };
}
`);
    expect(
      await apiRequest(
        api.baseUrl,
        `/api/code-hosts/github/connections/${connectionId}/submitReview`,
        requests.submitReview("review_submission_1"),
      ),
    ).toEqual({
      status: 200,
      body: { reviewId: "1", voteWithheld: { reason: "new_commits" } },
    });
  });

  it("runs writes of different submissions side by side", async () => {
    const { api, connectionId } = await startDeck(withWrites);
    const open = gate();
    const send = (submissionId: string) =>
      apiRequest(
        api.baseUrl,
        `/api/code-hosts/github/connections/${connectionId}/submitReview`,
        requests.submitReview(submissionId, 1_000),
      );

    const answers = Promise.all([send("first"), send("second")]);
    await seen(2);
    // Both reached the plugin before either posted.
    expect(host().seen).toHaveLength(2);
    open();
    await answers;
    expect(host().posted).toHaveLength(2);
  });
});

describe("merges (#786)", () => {
  /*
   * A code host whose check and merge race: a merge first reads whether the
   * pull request merged, as a retry after a lost answer must, then merges
   * after a pause. Two windows merging at once would both find it open and
   * both merge, unless the local API runs them one at a time.
   */
  const withMerge = `${pluginSource}
export async function mergePullRequest(connection, request) {
  const host = (globalThis.deckMerges ??= { merges: [], tries: 0 });
  host.tries += 1;
  const done = host.merges.find((merge) => merge.number === request.number);
  if (done) return { mergeCommitSha: done.sha };
  await globalThis.deckMergeGate;
  const sha = "merge" + (host.merges.length + 1);
  host.merges.push({ number: request.number, sha });
  return { mergeCommitSha: sha };
}
`;
  const host = () =>
    (globalThis as { deckMerges?: { merges: unknown[]; tries: number } })
      .deckMerges ?? { merges: [], tries: 0 };
  afterEach(() => {
    delete (globalThis as { deckMerges?: unknown }).deckMerges;
    delete (globalThis as { deckMergeGate?: unknown }).deckMergeGate;
  });
  const merge = (baseUrl: string, connectionId: string, number = 7) =>
    apiRequest(
      baseUrl,
      `/api/code-hosts/github/connections/${connectionId}/mergePullRequest`,
      { repository: "acme/api", number, method: "squash", headSha: "head" },
    );

  it("merges a pull request once when two windows merge it at the same time", async () => {
    const { api, connectionId } = await startDeck(withMerge);
    let open!: () => void;
    (globalThis as { deckMergeGate?: Promise<void> }).deckMergeGate =
      new Promise<void>((resolve) => (open = resolve));

    const answers = Promise.all([
      merge(api.baseUrl, connectionId),
      merge(api.baseUrl, connectionId),
    ]);
    // Until both reached the plugin, or a moment passed without the second.
    for (let wait = 0; wait < 30 && host().tries < 2; wait += 1)
      await new Promise((resolve) => setTimeout(resolve, 10));
    open();

    expect(await answers).toEqual([
      { status: 200, body: { mergeCommitSha: "merge1" } },
      { status: 200, body: { mergeCommitSha: "merge1" } },
    ]);
    expect(host().merges).toHaveLength(1);
    expect(
      api.events.find(
        (event) =>
          event.name === "pull_request.merge" && event.kind === "request",
      ),
    ).toMatchObject({
      outcome: "ok",
      pull_request: { merge_method: "squash" },
    });
  });

  it("merges different pull requests side by side", async () => {
    const { api, connectionId } = await startDeck(withMerge);
    let open!: () => void;
    (globalThis as { deckMergeGate?: Promise<void> }).deckMergeGate =
      new Promise<void>((resolve) => (open = resolve));

    const answers = Promise.all([
      merge(api.baseUrl, connectionId, 7),
      merge(api.baseUrl, connectionId, 8),
    ]);
    for (let wait = 0; wait < 30 && host().tries < 2; wait += 1)
      await new Promise((resolve) => setTimeout(resolve, 10));
    // Both reached the plugin before either merged.
    expect(host().tries).toBe(2);
    open();
    await answers;
    expect(host().merges).toHaveLength(2);
  });
});

describe("deleting a comment (#796)", () => {
  const withDelete = `${pluginSource}
export async function deleteComment(connection, request) {
  (globalThis.deckDeletes ??= []).push(request.commentId);
  return { deleted: true };
}
`;
  afterEach(() => {
    delete (globalThis as { deckDeletes?: unknown }).deckDeletes;
  });
  const remove = (baseUrl: string, connectionId: string) =>
    apiRequest(
      baseUrl,
      `/api/code-hosts/github/connections/${connectionId}/deleteComment`,
      { repository: "acme/api", number: 7, commentId: "c-9" },
    );

  it("deletes the comment through the plugin, at once", async () => {
    const { api, connectionId } = await startDeck(withDelete);

    await expect(remove(api.baseUrl, connectionId)).resolves.toEqual({
      status: 200,
      body: { deleted: true },
    });
    expect((globalThis as { deckDeletes?: string[] }).deckDeletes).toEqual([
      "c-9",
    ]);
    expect(
      api.events.find(
        (event) =>
          event.name === "pull_request.delete_comment" &&
          event.kind === "request",
      ),
    ).toMatchObject({ outcome: "ok" });
  });

  it("says to update the plugin when it has no deleteComment", async () => {
    const { api, connectionId } = await startDeck();

    await expect(remove(api.baseUrl, connectionId)).resolves.toEqual({
      status: 404,
      body: {
        error:
          "Update the GitHub plugin in Settings › Plugins to delete comments from Deck.",
        reason: "not_supported",
      },
    });
  });
});

describe("the guide of a pull request opened in Deck", () => {
  it("is built by Review Deck's pipeline from the same diff, its concerns in reading order", async () => {
    const { api, open } = await startDeck();
    const text = (key: string) => {
      const content = FILES[key];
      return content === undefined || content === "binary" ? null : content;
    };
    const changes = [
      { path: "assets/logo.png", changeType: "edit" as const },
      { path: "src/api.ts", changeType: "edit" as const },
      {
        path: "src/moved.ts",
        originalPath: "src/before.ts",
        changeType: "rename" as const,
      },
      { path: "src/new.ts", changeType: "add" as const },
      { path: "src/old.ts", changeType: "delete" as const },
    ];
    const contents = new Map<string, FileContents>(
      changes.map((change) => [
        change.path,
        {
          old: text(
            `base:${"originalPath" in change ? change.originalPath : change.path}`,
          ),
          new: text(`head:${change.path}`),
          binary: change.path === "assets/logo.png",
          tooLarge: false,
        },
      ]),
    );
    const versions = (side: "base" | "head") =>
      new Map(
        Object.entries(FILES).flatMap(([key, content]) =>
          key.startsWith(`${side}:`) && content !== "binary"
            ? [[key.slice(side.length + 1), content] as const]
            : [],
        ),
      );
    const [old, head] = [versions("base"), versions("head")];
    const { runPipeline, mergeConfig, createPipelineDeps } =
      await loadPipeline();
    const expected = await runPipeline(
      {
        title: "",
        description: "",
        diff: buildDiff(changes, contents),
        files: {
          get: async (file, side) =>
            (side === "old" ? old : head).get(file) ?? null,
        },
      },
      mergeConfig(),
      await createPipelineDeps(),
    );

    const opened = await open();

    expect(opened.status).toBe(200);
    expect(opened.body.guide).toEqual({
      madeWith: "code",
      // No rule finds a kind in these files.
      concerns: expected.groups.map((group) => ({
        id: group.id,
        title: group.title,
        rationale: group.rationale,
        hunkIds: group.hunkIds,
        kinds: [],
      })),
      summary: expect.objectContaining({ problem: null, tickets: [] }),
    });
    // Every hunk is in one concern.
    const hunkIds = (opened.body.files as { hunks: { id: string }[] }[])
      .flatMap((file) => file.hunks.map((hunk) => hunk.id))
      .sort();
    expect(
      (opened.body.guide.concerns as { hunkIds: string[] }[])
        .flatMap((concern) => concern.hunkIds)
        .sort(),
    ).toEqual(hunkIds);
    expect(
      api.events.find((event) => event.name === "deck.guide_build"),
    ).toMatchObject({
      kind: "job",
      outcome: "ok",
      deck: { priority: "open", concern_count: expected.groups.length },
    });
    expect(
      api.events.find(
        (event) => event.name === "deck.open" && event.kind === "request",
      ),
    ).toMatchObject({
      deck: { concern_count: expected.groups.length, guide_built: true },
    });
    // The guide's titles and paths are content: no event carries them.
    expect(JSON.stringify(api.events)).not.toContain("api.ts");
  });

  it("builds an opened pull request before the preloads, stopping the one running, which runs again after", async () => {
    const guides = heldGuides();
    const { api, open, preload } = await startDeck(undefined, guides.runtime);
    const releasePreload = guides.hold("pr20");

    // Pull request 20's build runs and holds; 21 and 22 wait behind it.
    await expect(preload(20, 21, 22)).resolves.toEqual({
      status: 202,
      body: { queued: 3 },
    });
    expect(guides.started).toEqual(["pr20"]);

    const answer = await open(23);

    expect(answer.status).toBe(200);
    expect(answer.body.guide.concerns[0].title).toBe("pr23");
    expect(guides.built).toEqual(["pr23"]);
    releasePreload();
    await expect.poll(() => guides.built.length).toBe(4);
    expect(guides.started).toEqual(["pr20", "pr23", "pr20", "pr21", "pr22"]);
    expect(guides.built).toEqual(["pr23", "pr20", "pr21", "pr22"]);
    expect(
      api.events
        .filter((event) => event.name === "deck.guide_build")
        .map((event) => ({
          outcome: event.outcome,
          reason: (event as { outcome_reason?: string }).outcome_reason,
          priority: (event as { deck?: { priority?: string } }).deck?.priority,
        })),
    ).toEqual([
      { outcome: "cancelled", reason: "preempted", priority: "preload" },
      { outcome: "ok", reason: undefined, priority: "open" },
      { outcome: "ok", reason: undefined, priority: "preload" },
      { outcome: "ok", reason: undefined, priority: "preload" },
      { outcome: "ok", reason: undefined, priority: "preload" },
    ]);
    expect(
      api.events.find(
        (event) => event.name === "deck.preload" && event.kind === "request",
      ),
    ).toMatchObject({
      outcome: "ok",
      deck: {
        pull_request_count: 3,
        queued_count: 3,
        file_read_count: 3,
        failed_count: 0,
      },
    });
  });

  it("moves a preloaded pull request's waiting build ahead when it opens, and reads none of its files again", async () => {
    const guides = heldGuides();
    const { api, open, preload, fileReads } = await startDeck(
      undefined,
      guides.runtime,
    );
    const releasePreload = guides.hold("pr20");
    await preload(20, 21, 22);
    expect(fileReads()).toBe(3);

    const answer = await open(22);

    expect(answer.status).toBe(200);
    expect(answer.body.guide.concerns[0].title).toBe("pr22");
    expect(fileReads()).toBe(3);
    releasePreload();
    await expect.poll(() => guides.built.length).toBe(3);
    expect(guides.built).toEqual(["pr22", "pr20", "pr21"]);
    expect(
      api.events.find(
        (event) => event.name === "deck.open" && event.kind === "request",
      ),
    ).toMatchObject({ deck: { cached: true, file_read_count: 0 } });
  });

  it("skips a pull request a preload can't read, and fails only when none could be read", async () => {
    const guides = heldGuides();
    const { api, preload } = await startDeck(undefined, guides.runtime);

    await expect(preload(404, 20)).resolves.toEqual({
      status: 202,
      body: { queued: 1 },
    });
    await expect(preload(404)).resolves.toEqual({
      status: 502,
      body: { error: "GitHub request failed (404): Not Found." },
    });
    expect(
      api.events.find(
        (event) => event.name === "deck.preload" && event.kind === "request",
      ),
    ).toMatchObject({ deck: { queued_count: 1, failed_count: 1 } });
  });

  it("shows the diff without a guide when the build takes too long, and builds it again on the next open", async () => {
    let calls = 0;
    const { api, open, fileReads } = await startDeck(
      undefined,
      {
        build: (input, signal) => {
          calls += 1;
          if (calls > 1) {
            return Promise.resolve(
              builtFrom(input, [
                {
                  id: "g1",
                  title: "Built",
                  rationale: "",
                  hunkIds: parseDiff(input.diff).flatMap((file) =>
                    file.hunks.map((hunk) => hunk.id),
                  ),
                },
              ]),
            );
          }
          return new Promise((_, reject) =>
            signal.addEventListener("abort", () =>
              reject(new Error("Stopped.")),
            ),
          );
        },
        close: async () => {},
      },
      100,
    );

    const first = await open(20);
    expect(first.status).toBe(200);
    expect(first.body.guide).toBeNull();
    expect(
      api.events.find((event) => event.name === "deck.guide_build"),
    ).toMatchObject({ outcome: "timeout" });

    // A failed guide isn't kept: the next open builds it again, from the
    // files the content cache kept.
    const second = await open(20);
    expect(second.body.guide.concerns[0].title).toBe("Built");
    expect(fileReads()).toBe(1);
  });

  it("cuts a title or rationale longer than the guide allows, keeping the guide", async () => {
    const { open } = await startDeck(undefined, {
      build: async (input) =>
        builtFrom(input, [
          {
            id: "g1",
            title: "t".repeat(600),
            rationale: "r".repeat(2_500),
            hunkIds: parseDiff(input.diff).flatMap((file) =>
              file.hunks.map((hunk) => hunk.id),
            ),
          },
        ]),
      close: async () => {},
    });

    const opened = await open(20);

    expect(opened.body.guide.concerns[0].title).toHaveLength(500);
    expect(opened.body.guide.concerns[0].rationale).toHaveLength(2_000);
  });

  it("doesn't read a pull request kept at its head again, on screen or preloaded", async () => {
    const guides = heldGuides();
    const { open, preload, fileReads } = await startDeck(
      undefined,
      guides.runtime,
    );
    await open(20);
    await preload(21);
    expect(fileReads()).toBe(2);

    await expect(preload(20, 21)).resolves.toEqual({
      status: 202,
      body: { queued: 0 },
    });
    expect(fileReads()).toBe(2);
  });

  it("builds the guide of a pull request with as many hunks as the limit", async () => {
    const guides = heldGuides();
    const { open } = await startDeck(undefined, guides.runtime);

    const opened = await open(40);

    expect(opened.status).toBe(200);
    expect(hunkCount(opened.body.files)).toBe(DECK_GUIDE_HUNK_LIMIT);
    expect(guides.started).toEqual(["huge1000"]);
    expect(opened.body.guide.concerns[0].title).toBe("huge1000");
    expect(opened.body.guideSkipped).toBeUndefined();
  });

  it("builds no guide above the limit, and says why, so the page shows the files A–Z", async () => {
    const guides = heldGuides();
    const { api, open, fileReads } = await startDeck(undefined, guides.runtime);

    const opened = await open(41);

    expect(opened.status).toBe(200);
    expect(hunkCount(opened.body.files)).toBe(DECK_GUIDE_HUNK_LIMIT + 1);
    expect(opened.body.guide).toBeNull();
    expect(opened.body.guideSkipped).toEqual({
      reason: "too_many_hunks",
      hunkLimit: DECK_GUIDE_HUNK_LIMIT,
    });
    // Neither syntax parsing nor scoring ran: no build started.
    expect(guides.started).toEqual([]);
    expect(api.events.some((event) => event.name === "deck.guide_build")).toBe(
      false,
    );
    expect(
      api.events.find(
        (event) => event.name === "deck.open" && event.kind === "request",
      ),
    ).toMatchObject({
      deck: {
        hunk_count: DECK_GUIDE_HUNK_LIMIT + 1,
        guide_built: false,
        guide_skipped: true,
      },
    });

    // It isn't a failed guide: the diff stays kept for the next open.
    const again = await open(41);
    expect(again.body.guideSkipped).toEqual(opened.body.guideSkipped);
    // Both versions of its 11 files, once.
    expect(fileReads()).toBe(22);
  });

  it("queues no guide build for a preload above the limit, and opens it at once", async () => {
    const guides = heldGuides();
    const { api, open, preload, fileReads } = await startDeck(
      undefined,
      guides.runtime,
    );

    await expect(preload(41)).resolves.toEqual({
      status: 202,
      body: { queued: 0 },
    });
    expect(guides.started).toEqual([]);
    expect(
      api.events.find(
        (event) => event.name === "deck.preload" && event.kind === "request",
      ),
    ).toMatchObject({ deck: { queued_count: 0, guide_skipped_count: 1 } });

    // Opened from the content cache, it gets no build either.
    const opened = await open(41);
    expect(opened.body.guide).toBeNull();
    expect(opened.body.guideSkipped).toMatchObject({
      reason: "too_many_hunks",
    });
    expect(fileReads()).toBe(22);
    expect(guides.started).toEqual([]);

    // Preloaded again, it is cached without a guide, which it never gets:
    // nothing is read or queued.
    await open(40);
    const [started, read] = [guides.started.length, fileReads()];
    await expect(preload(41)).resolves.toEqual({
      status: 202,
      body: { queued: 0 },
    });
    expect(guides.started).toHaveLength(started);
    expect(fileReads()).toBe(read);
  });

  it("still answers the diff when the pipeline fails, without a guide", async () => {
    const { api, open } = await startDeck(undefined, {
      build: async () => {
        throw new Error("The pipeline broke.");
      },
      close: async () => {},
    });

    const opened = await open();

    expect(opened.status).toBe(200);
    expect(opened.body.files).toHaveLength(5);
    expect(opened.body.guide).toBeNull();
    expect(
      api.events.find((event) => event.name === "deck.guide_build"),
    ).toMatchObject({ outcome: "error" });
    expect(
      api.events.find(
        (event) => event.name === "deck.open" && event.kind === "request",
      ),
    ).toMatchObject({ outcome: "ok", deck: { guide_built: false } });
  });

  it("answers with the diff before the guide when the page asks so, and gives the guide once built (#1008)", async () => {
    const guides = heldGuides();
    const deck = await startDeck(undefined, guides.runtime);
    const release = guides.hold("pr20");
    // The guide is read at a head, which is a commit ID.
    push(20, "abc1234");
    const path = `/api/deck/github/connections/${deck.connectionId}`;
    const ref = { repository: "acme/api", number: 20 };

    const opened = await apiRequest(deck.api.baseUrl, `${path}/open`, {
      ...ref,
      guideLater: true,
    });

    expect(opened.status).toBe(200);
    expect(opened.body).toMatchObject({ guide: null, guidePending: true });
    expect(opened.body.files).toHaveLength(1);
    expect(
      deck.api.events.find(
        (event) => event.name === "deck.open" && event.kind === "request",
      ),
    ).toMatchObject({ deck: { guide_built: false, guide_pending: true } });
    const guide = apiRequest(deck.api.baseUrl, `${path}/guide`, {
      ...ref,
      head: opened.body.headSha,
    });
    release();
    await expect(guide).resolves.toMatchObject({
      status: 200,
      body: { guide: { madeWith: "code" } },
    });

    // Built, the next open answers it at once.
    const again = await apiRequest(deck.api.baseUrl, `${path}/open`, {
      ...ref,
      guideLater: true,
    });
    expect(again.body.guidePending).toBeUndefined();
    expect(again.body.guide).toMatchObject({ madeWith: "code" });
  });

  it("stops the guide build of a pull request replaced on screen", async () => {
    const guides = heldGuides();
    const { api, open } = await startDeck(undefined, guides.runtime);
    guides.hold("pr20");

    const first = open(20);
    // An older plugin is asked for a batch first, one more run.
    await expect
      .poll(() => guides.started, { timeout: 5_000 })
      .toEqual(["pr20"]);
    const second = await open(21);

    await expect(first).resolves.toEqual({
      status: 409,
      body: { error: "Another pull request opened in Deck." },
    });
    expect(second.status).toBe(200);
    expect(guides.built).toEqual(["pr21"]);
    expect(
      api.events.find((event) => event.name === "deck.guide_build"),
    ).toMatchObject({ outcome: "cancelled", outcome_reason: "replaced" });
  });
});

describe("the content cache", () => {
  it("opens a preloaded pull request at the head its sync saw, without calling the plugin", async () => {
    const guides = heldGuides();
    const deck = await startDeck(undefined, guides.runtime);
    await expect(deck.preload(20)).resolves.toEqual({
      status: 202,
      body: { queued: 1 },
    });
    await expect.poll(() => guides.built).toEqual(["pr20"]);
    const before = [deck.fileLists(), deck.fileReads()];

    const opened = await deck.open(20, "head");

    expect(opened.status).toBe(200);
    expect(opened.body.headSha).toBe("head");
    expect(opened.body.guide.concerns[0].title).toBe("pr20");
    expect([deck.fileLists(), deck.fileReads()]).toEqual(before);
    // Its guide came from the cache too.
    expect(guides.built).toEqual(["pr20"]);
    expect(
      deck.api.events.find(
        (event) => event.name === "deck.open" && event.kind === "request",
      ),
    ).toMatchObject({
      deck: { cached: true, listed: false, file_read_count: 0 },
    });
  });

  it("asks the plugin for a head it doesn't hold", async () => {
    const guides = heldGuides();
    const deck = await startDeck(undefined, guides.runtime);
    await deck.open(20);
    await deck.open(21);

    push(20, "pushed");
    const reopened = await deck.open(20, "pushed");

    expect(reopened.body.headSha).toBe("pushed");
    expect(deck.fileLists()).toBe(3);
  });

  it("doesn't ask the plugin again when a sync preloads a pull request it holds at that head", async () => {
    const guides = heldGuides();
    const deck = await startDeck(undefined, guides.runtime);
    await deck.open(20);
    await deck.open(21);
    const lists = deck.fileLists();

    const preloaded = await apiRequest(
      deck.api.baseUrl,
      `/api/deck/github/connections/${deck.connectionId}/preload`,
      {
        pullRequests: [{ repository: "acme/api", number: 20, headSha: "head" }],
      },
    );

    expect(preloaded).toEqual({ status: 202, body: { queued: 0 } });
    expect(deck.fileLists()).toBe(lists);
  });

  it("keeps what it read across a restart", async () => {
    const guides = heldGuides();
    const deck = await startDeck(undefined, guides.runtime);
    await deck.open(7);

    await deck.restart();
    const opened = await deck.open(7, "head");

    expect(opened.status).toBe(200);
    expect(opened.body.files).toHaveLength(5);
    expect([deck.fileLists(), deck.fileReads()]).toEqual([0, 0]);
  });

  it("makes a new entry for a new head, and keeps the old one", async () => {
    const guides = heldGuides();
    const deck = await startDeck(undefined, guides.runtime);
    await deck.open(24);

    push(24, "pushed");
    const pushed = await deck.open(24);

    expect(pushed.body.headSha).toBe("pushed");
    expect(deck.fileReads()).toBe(2);
    expect(await deck.storage()).toMatchObject({ entryCount: 2 });
    const older = await deck.open(24, "head");
    expect(older.body.headSha).toBe("head");
    expect(deck.fileReads()).toBe(2);
  });

  it("evicts closed pull requests first, then the least recently used, never the one on screen", async () => {
    const guides = heldGuides();
    const deck = await startDeck(undefined, guides.runtime);
    // Three pull requests of the same size; 22 is on screen.
    for (const number of [20, 21, 22]) await deck.open(number);
    const { sizeBytes, entryCount } = await deck.storage();
    expect(entryCount).toBe(3);
    const size = sizeBytes / 3;
    expect((await deck.sync([{ number: 21, state: "merged" }])).status).toBe(
      200,
    );

    // Room for two and a half: the merged one goes, not 20, used longer ago.
    const capped = await deck.setCap(Math.floor(size * 2.5));
    expect(capped.status).toBe(200);
    expect(capped.body).toMatchObject({ entryCount: 2 });

    // Opening 21 again reads it, and pushes out 20, the least recently used.
    let lists = deck.fileLists();
    await deck.open(21, "head");
    expect(deck.fileLists()).toBe(lists + 1);
    lists = deck.fileLists();
    await deck.open(22, "head");
    expect(deck.fileLists()).toBe(lists);
    await deck.open(20, "head");
    expect(deck.fileLists()).toBe(lists + 1);
  });

  it("never evicts the pull request on screen, even under a cap it alone passes", async () => {
    const guides = heldGuides();
    const deck = await startDeck(undefined, guides.runtime);
    await deck.open(20);

    await deck.setCap(1);
    await deck.preload(21);
    await deck.open(20, "head");

    expect(await deck.storage()).toMatchObject({ entryCount: 1 });
    expect(deck.fileLists()).toBe(2);
  });

  it("never evicts the pull request on screen when its guide failed, and builds the guide again when it opens", async () => {
    let calls = 0;
    const deck = await startDeck(undefined, {
      build: async (input) => {
        calls += 1;
        if (calls === 1) throw new Error("The pipeline broke.");
        return builtFrom(input, [
          {
            id: "g1",
            title: "Built",
            rationale: "",
            hunkIds: parseDiff(input.diff).flatMap((file) =>
              file.hunks.map((hunk) => hunk.id),
            ),
          },
        ]);
      },
      close: async () => {},
    });
    expect((await deck.open(20)).body.guide).toBeNull();

    await deck.setCap(1);

    expect(await deck.storage()).toMatchObject({ entryCount: 1 });
    const again = await deck.open(20, "head");
    expect(again.body.guide.concerns[0].title).toBe("Built");
    expect(deck.fileLists()).toBe(1);
    expect(deck.fileReads()).toBe(1);
  });

  it("drops an entry whose files are cut short, and reads the pull request again", async () => {
    const guides = heldGuides();
    const deck = await startDeck(undefined, guides.runtime);
    await deck.open(7);
    await deck.open(8);
    await deck.storage();
    const cache = path.join(deck.root, "deck-cache");
    for (const name of await readdir(cache)) {
      const file = path.join(cache, name);
      const text = await readFile(file, "utf8");
      await writeFile(file, text.slice(0, Math.floor(text.length / 2)));
    }

    const opened = await deck.open(7, "head");

    expect(opened.status).toBe(200);
    expect(opened.body.files).toHaveLength(5);
    expect(deck.fileReads()).toBe(8 + 1 + 8);
    // It is cached again, whole.
    await deck.open(20);
    await deck.open(7, "head");
    expect(deck.fileReads()).toBe(8 + 1 + 8 + 1);
  });

  it("shows its size and cap, saves the cap, and clears, in Settings › Storage", async () => {
    const guides = heldGuides();
    const deck = await startDeck(undefined, guides.runtime);
    expect(await deck.storage()).toEqual({
      sizeBytes: 0,
      capBytes: 1024 ** 3,
      entryCount: 0,
      pendingRemovalCount: 0,
      keptCloneFolderCount: 0,
      // Ajour's own review clones keep a limit of their own (#1005).
      reviewClones: { count: 0, sizeBytes: 0, capBytes: 10 * 1024 ** 3 },
    });
    await deck.open(7);
    const used = await deck.storage();
    expect(used.entryCount).toBe(1);
    expect(used.sizeBytes).toBeGreaterThan(0);

    await expect(deck.setCap(0)).resolves.toMatchObject({ status: 400 });
    const saved = await deck.setCap(250 * 1024 ** 2);
    expect(saved).toEqual({
      status: 200,
      body: { ...used, capBytes: 250 * 1024 ** 2 },
    });
    await deck.restart();
    expect(await deck.storage()).toEqual(saved.body);

    const cleared = await deck.clearCache();
    expect(cleared).toEqual({
      status: 200,
      body: {
        sizeBytes: 0,
        capBytes: 250 * 1024 ** 2,
        entryCount: 0,
        pendingRemovalCount: 0,
        keptCloneFolderCount: 0,
        reviewClones: { count: 0, sizeBytes: 0, capBytes: 10 * 1024 ** 3 },
      },
    });
    await deck.open(7, "head");
    expect(deck.fileReads()).toBe(8);
    expect(
      deck.api.events.find((event) => event.name === "deck.storage_clear"),
    ).toMatchObject({ outcome: "ok", deck: { removed_count: 1 } });
    // No event names the cache's folder.
    expect(JSON.stringify(deck.api.events)).not.toContain("deck-cache");
  });

  it("says when Clear cache leaves a file Windows holds, and removes it at the next clear", async () => {
    const guides = heldGuides();
    const deck = await startDeck(undefined, guides.runtime);
    await deck.open(7);
    // Once written.
    await deck.storage();
    // A folder in its place can't be deleted as a file, as a file another
    // program holds without delete sharing.
    const cache = path.join(deck.root, "deck-cache");
    const content = (await readdir(cache)).find((name) =>
      name.endsWith(".content.json"),
    )!;
    const text = await readFile(path.join(cache, content), "utf8");
    await rm(path.join(cache, content));
    await mkdir(path.join(cache, content, "held"), { recursive: true });

    const cleared = await deck.clearCache();

    // Its guide was deleted; its contents count until they are.
    expect(cleared.body).toMatchObject({
      sizeBytes: Buffer.byteLength(text),
      entryCount: 1,
      pendingRemovalCount: 1,
    });
    expect(
      deck.api.events.find((event) => event.name === "deck.storage_clear"),
    ).toMatchObject({ outcome: "ok", deck: { removed_count: 0 } });
    // It isn't read from the cache again.
    await deck.open(20);
    await deck.open(7, "head");
    expect(deck.fileReads()).toBe(8 + 1 + 8);

    await rm(path.join(cache, content), { recursive: true });
    await writeFile(path.join(cache, content), text, "utf8");
    expect((await deck.clearCache()).body).toMatchObject({
      sizeBytes: 0,
      entryCount: 0,
      pendingRemovalCount: 0,
    });
  });

  it("removes a deleted connection's pull requests from the cache", async () => {
    const guides = heldGuides();
    const deck = await startDeck(undefined, guides.runtime);
    await deck.open(7);

    const deleted = await deck.deleteConnection();

    expect(deleted.status).toBe(200);
    await expect.poll(async () => (await deck.storage()).entryCount).toBe(0);
  });

  it("caches nothing of a preload whose last file read ends after its connection was deleted", async () => {
    const guides = heldGuides();
    const deck = await startDeck(undefined, guides.runtime);
    const release = holdSlowReads();
    const preloaded = deck.preload(14);
    await expect.poll(slowReadsStarted).toBe(1);

    expect((await deck.deleteConnection()).status).toBe(200);
    release();
    await preloaded;

    expect(await deck.storage()).toMatchObject({ sizeBytes: 0, entryCount: 0 });
    expect(guides.started).toEqual([]);
  });

  it("caches nothing of an open whose last file read ends after its connection was deleted", async () => {
    const guides = heldGuides();
    const deck = await startDeck(undefined, guides.runtime);
    const release = holdSlowReads();
    const opened = deck.open(14);
    await expect.poll(slowReadsStarted).toBe(1);

    expect((await deck.deleteConnection()).status).toBe(200);
    release();
    const answer = await opened;

    expect(answer.status).toBe(409);
    expect(answer.body).toEqual({
      error: "This connection was removed.",
      reason: "connection_removed",
    });
    expect(await deck.storage()).toMatchObject({ sizeBytes: 0, entryCount: 0 });
    // Its reads and its guide build stopped with the connection.
    expect(guides.built).toEqual([]);
  });

  it("reads and shows nothing of an open whose file list comes back after its connection was deleted", async () => {
    const guides = heldGuides();
    const deck = await startDeck(undefined, guides.runtime);
    const listing = holdListing();
    const opened = deck.open(12);
    await expect.poll(listing.started).toBe(1);

    expect((await deck.deleteConnection()).status).toBe(200);
    listing.release();
    const answer = await opened;

    expect(answer.status).toBe(409);
    expect(answer.body).toMatchObject({ reason: "connection_removed" });
    expect(deck.fileReads()).toBe(0);
    expect(guides.started).toEqual([]);
    expect(await deck.storage()).toMatchObject({ sizeBytes: 0, entryCount: 0 });
  });

  it("stops the rest of a preload once its connection is deleted during a read", async () => {
    const guides = heldGuides();
    const deck = await startDeck(undefined, guides.runtime);
    const release = holdSlowReads();
    const preloaded = deck.preload(14, 20);
    await expect.poll(slowReadsStarted).toBe(1);

    expect((await deck.deleteConnection()).status).toBe(200);
    release();
    const answer = await preloaded;

    expect(answer.status).toBe(409);
    expect(answer.body).toMatchObject({ reason: "connection_removed" });
    // Pull request 20 was never read.
    expect(deck.fileLists()).toBe(1);
    expect(deck.fileReads()).toBe(1);
    expect(guides.started).toEqual([]);
    expect(await deck.storage()).toMatchObject({ sizeBytes: 0, entryCount: 0 });
    expect(await readdir(path.join(deck.root, "deck-cache"))).toEqual([]);
  });

  it("caches no guide that finishes building after its connection was deleted", async () => {
    const guides = heldGuides();
    const deck = await startDeck(undefined, guides.runtime);
    const release = guides.hold("pr20");
    await deck.preload(20);
    await expect.poll(() => guides.started).toEqual(["pr20"]);

    expect((await deck.deleteConnection()).status).toBe(200);
    await expect.poll(async () => (await deck.storage()).entryCount).toBe(0);
    release();
    await expect
      .poll(() =>
        deck.api.events.some((event) => event.name === "deck.guide_build"),
      )
      .toBe(true);

    expect(await deck.storage()).toMatchObject({ sizeBytes: 0, entryCount: 0 });
    expect(await readdir(path.join(deck.root, "deck-cache"))).toEqual([]);
  });

  it("removes a removed plugin's pull requests from the cache with its connections", async () => {
    const guides = heldGuides();
    const deck = await startDeck(undefined, guides.runtime);
    await deck.open(7);
    // The plugin is gone, its connections and their cached pull requests stay.
    await deck.restart(false);
    expect(await deck.storage()).toMatchObject({ entryCount: 1 });

    const removed = await fetch(`${deck.api.baseUrl}/api/plugins/github/data`, {
      method: "DELETE",
      headers: { ...windowTokenHeader, Origin: TEST_ORIGIN },
    });

    expect(removed.status).toBe(200);
    await expect.poll(async () => (await deck.storage()).entryCount).toBe(0);
    expect(await readdir(path.join(deck.root, "deck-cache"))).toEqual([]);
  });
});

/*
 * An Azure DevOps pull request (#780). The fake plugin answers what the Azure
 * DevOps plugin 2.4.0 answers for the changes below
 * (les-cabochons/ajour-plugins, plugins/azure-devops): the latest iteration's
 * changes against its common commit, and each file read by commit and path.
 * Review Deck reads the same changes in the Azure DevOps web page, and each
 * file by its blob id. Both must cut the same hunks.
 */

const AZURE_DEVOPS: TestCodeHost = {
  id: "azure_devops",
  displayName: "Azure DevOps",
  urlField: "organizationUrl",
  url: "https://dev.azure.com/contoso",
  repository: "Mercury/api",
};

/** The latest iteration's head, and the common commit it is compared with. */
const AZURE_HEAD = "9f1c2e7b4a0d3c5e8f6a1b2c3d4e5f60718293a4";
const AZURE_BASE = "2b7e151628aed2a6abf7158809cf4f3c762e7160";

const AZURE_LIMITS = lines(40);
const AZURE_BLOBS: Record<string, string> = {
  "4b825dc642cb6eb9a060e54bf8d69288fbee4904": AZURE_LIMITS,
  "8ab686eafeb1f44702738c8b0f24f2567c36da6d": AZURE_LIMITS.replace(
    "line 2\n",
    "line two\n",
  ).replace("line 39\n", "line thirty-nine\n"),
  e69de29bb2d1d6434b8b29ae775ad8c2e48c5391: "export const added = true;\n",
  "3b18e512dba79e4c8300dd08aeb37f8e728b8dad": "export const removed = true;\n",
  d670460b4b4aece5915caf5c68d12f560a9fe3e4:
    "export const moved = 1;\nexport const kept = 2;\n",
  "1f7391f92b6a3792204e07e99f71f643cc35e7e1":
    "export const moved = 3;\nexport const kept = 2;\n",
  f572d396fae9206628714fb2ce00f72e94f2258f: "# Read me\n",
  "5d308e1d060b0c387d452cf4747f89ecb9935851":
    "\u0089PNG\r\n\u001a\n\u0000\u0000",
  a8a940627d132695a9769df883f85992f0ff4a43: "\u0089PNG\r\n\u001a\n\u0000\u0001",
};

/** A change as Azure DevOps lists it: only the blob ids of the sides it has. */
interface AzureChange {
  changeTrackingId: number;
  item: {
    objectId?: string;
    originalObjectId?: string;
    gitObjectType: string;
    path: string;
    isFolder?: boolean;
  };
  changeType: string;
  originalPath?: string;
}

/** As `iterations/3/changes?$compareTo=0` lists them: `changeType` is a list of flags. */
const AZURE_CHANGES: AzureChange[] = [
  {
    changeTrackingId: 1,
    item: { gitObjectType: "tree", path: "/src", isFolder: true },
    changeType: "edit",
  },
  {
    changeTrackingId: 2,
    item: {
      objectId: "8ab686eafeb1f44702738c8b0f24f2567c36da6d",
      originalObjectId: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
      gitObjectType: "blob",
      path: "/src/limits.ts",
    },
    changeType: "edit",
  },
  {
    changeTrackingId: 3,
    item: {
      objectId: "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391",
      gitObjectType: "blob",
      path: "/src/new.ts",
    },
    changeType: "add",
  },
  {
    changeTrackingId: 4,
    item: {
      originalObjectId: "3b18e512dba79e4c8300dd08aeb37f8e728b8dad",
      gitObjectType: "blob",
      path: "/src/old.ts",
    },
    changeType: "delete",
  },
  {
    changeTrackingId: 5,
    item: {
      objectId: "1f7391f92b6a3792204e07e99f71f643cc35e7e1",
      originalObjectId: "d670460b4b4aece5915caf5c68d12f560a9fe3e4",
      gitObjectType: "blob",
      path: "/src/after.ts",
    },
    changeType: "edit, rename",
    originalPath: "/src/before.ts",
  },
  {
    changeTrackingId: 6,
    item: {
      objectId: "f572d396fae9206628714fb2ce00f72e94f2258f",
      originalObjectId: "f572d396fae9206628714fb2ce00f72e94f2258f",
      gitObjectType: "blob",
      path: "/docs/guide.md",
    },
    changeType: "rename",
    originalPath: "/docs/read me.md",
  },
  {
    changeTrackingId: 7,
    item: {
      objectId: "a8a940627d132695a9769df883f85992f0ff4a43",
      originalObjectId: "5d308e1d060b0c387d452cf4747f89ecb9935851",
      gitObjectType: "blob",
      path: "/assets/logo.png",
    },
    changeType: "edit",
  },
];

/**
 * What the plugin answers for those changes: no folder, no line counted,
 * nothing guessed binary. The plugin's own test of the same changes is
 * "lists the latest iteration's changes against its common commit" in
 * les-cabochons/ajour-plugins `plugins/azure-devops/tests/pull-request-content.test.ts`.
 */
const AZURE_CONTENT = {
  headSha: AZURE_HEAD,
  baseSha: AZURE_BASE,
  files: [
    { path: "src/limits.ts", status: "modified" },
    { path: "src/new.ts", status: "added" },
    { path: "src/old.ts", status: "removed" },
    { path: "src/after.ts", previousPath: "src/before.ts", status: "renamed" },
    {
      path: "docs/guide.md",
      previousPath: "docs/read me.md",
      status: "renamed",
    },
    { path: "assets/logo.png", status: "modified" },
  ].map((file) => ({ ...file, additions: 0, deletions: 0, binary: false })),
};

/** The files the plugin reads through items, by `commit:path`: each change's blobs where they are. */
const AZURE_FILES = Object.fromEntries(
  AZURE_CHANGES.flatMap((change) => {
    const { objectId, originalObjectId } = change.item;
    const path = change.item.path.slice(1);
    const basePath = change.originalPath?.slice(1) ?? path;
    return [
      ...(originalObjectId
        ? [[`${AZURE_BASE}:${basePath}`, AZURE_BLOBS[originalObjectId]!]]
        : []),
      ...(objectId ? [[`${AZURE_HEAD}:${path}`, AZURE_BLOBS[objectId]!]] : []),
    ];
  }),
);

const azureDevOpsSource = `
const CONTENT = ${JSON.stringify(AZURE_CONTENT)};
const FILES = ${JSON.stringify(AZURE_FILES)};
export async function validateConnection({ config }) {
  return { normalizedConfig: config, connectionSummary: {} };
}
export async function getPullRequestContent(connection, request) {
  if (request.repository !== ${JSON.stringify(AZURE_DEVOPS.repository)} || request.number !== 12) throw new Error("Azure DevOps could not find the pull request.");
  return CONTENT;
}
export async function getFileContent(connection, request) {
  const text = FILES[request.sha + ":" + request.path];
  if (text === undefined) return { kind: "missing" };
  if (text.includes("\\u0000")) return { kind: "binary" };
  return { kind: "text", content: text };
}
`;

/**
 * The hunks Review Deck cuts from the same changes in the Azure DevOps web
 * page (review-deck `extension/src/data/adoSource.ts` and
 * `review/engine.ts`): folders left out, an addition or deletion first,
 * then a rename, else an edit; each side read by its blob id, and a file
 * with a NUL on either side binary.
 */
function reviewDeckHunks() {
  const ADD = 1;
  const RENAME = 8;
  const DELETE = 16;
  const FLAGS: Record<string, number> = {
    add: ADD,
    edit: 2,
    rename: RENAME,
    delete: DELETE,
  };
  const changes = AZURE_CHANGES.filter((change) => !change.item.isFolder).map(
    (change) => {
      const flags = change.changeType
        .split(", ")
        .reduce((all, flag) => all | FLAGS[flag]!, 0);
      const changeType =
        flags & ADD
          ? ("add" as const)
          : flags & DELETE
            ? ("delete" as const)
            : flags & RENAME
              ? ("rename" as const)
              : ("edit" as const);
      const { item } = change;
      return {
        path: change.item.path.replace(/^\//, ""),
        originalPath: change.originalPath?.replace(/^\//, ""),
        changeType,
        oldObjectId: changeType === "add" ? undefined : item.originalObjectId,
        newObjectId: changeType === "delete" ? undefined : item.objectId,
      };
    },
  );
  const contents = new Map<string, FileContents>(
    changes.map((change) => {
      const old = change.oldObjectId ? AZURE_BLOBS[change.oldObjectId]! : null;
      const next = change.newObjectId ? AZURE_BLOBS[change.newObjectId]! : null;
      const binary = [old, next].some((text) => text?.includes("\u0000"));
      return [change.path, { old, new: next, binary, tooLarge: false }];
    }),
  );
  return parseDiff(buildDiff(changes, contents)).flatMap((file) =>
    file.hunks.map((hunk) => [hunk.id, hunk.header]),
  );
}

const startAzureDevOpsDeck = () =>
  startDeck(azureDevOpsSource, undefined, undefined, AZURE_DEVOPS);

describe("opening an Azure DevOps pull request in Deck", () => {
  it("gives the hunk ids Review Deck gives for the same iteration pair", async () => {
    const { open } = await startAzureDevOpsDeck();

    const opened = await open(12);

    expect(opened.status).toBe(200);
    const served = (
      opened.body.files as { hunks: { id: string; header: string }[] }[]
    ).flatMap((file) => file.hunks.map((hunk) => [hunk.id, hunk.header]));
    expect(served.sort()).toEqual(reviewDeckHunks().sort());
    // A binary file and a file renamed without changes keep one hunk, with no header.
    expect(served.sort()).toEqual([
      ["assets/logo.png#0", ""],
      ["docs/guide.md#0", ""],
      ["src/after.ts#0", "@@ -1,2 +1,2 @@"],
      ["src/limits.ts#0", "@@ -1,5 +1,5 @@"],
      ["src/limits.ts#1", "@@ -36,5 +36,5 @@"],
      ["src/new.ts#0", "@@ -1,0 +1,1 @@"],
      ["src/old.ts#0", "@@ -1,1 +1,0 @@"],
    ]);
  });

  it("shows every file in path order, a rename at its previous path and a binary file without its lines", async () => {
    const { open, fileReads } = await startAzureDevOpsDeck();

    const opened = await open(12);

    expect(opened.body).toMatchObject({
      headSha: AZURE_HEAD,
      baseSha: AZURE_BASE,
    });
    expect(
      (
        opened.body.files as {
          path: string;
          previousPath?: string;
          status: string;
          binary: boolean;
          hunks: unknown[];
        }[]
      ).map((file) => [
        file.path,
        file.previousPath ?? null,
        file.status,
        file.binary,
        file.hunks.length,
      ]),
    ).toEqual([
      ["assets/logo.png", null, "modified", true, 1],
      ["docs/guide.md", "docs/read me.md", "renamed", false, 1],
      ["src/after.ts", "src/before.ts", "renamed", false, 1],
      ["src/limits.ts", null, "modified", false, 2],
      ["src/new.ts", null, "added", false, 1],
      ["src/old.ts", null, "deleted", false, 1],
    ]);
    // Both versions of the edited, renamed and binary files, one of the added and deleted ones.
    expect(fileReads()).toBe(10);
  });
});

/** Builds one concern per file, in the diff's path order, in process. */
const concernPerFile: DeckGuideRuntime = {
  async build(input) {
    return builtFrom(
      input,
      parseDiff(input.diff).map((file, index) => ({
        id: `g${index + 1}`,
        title: file.path,
        rationale: "",
        hunkIds: file.hunks.map((hunk) => hunk.id),
      })),
    );
  },
  close: async () => {},
};

describe("the summary of a pull request opened in Deck", () => {
  it("comes with the guide: the linked ticket, the kinds, risks, tests and leftovers, each line with its hunks", async () => {
    const { api, open } = await startDeck(undefined, concernPerFile);

    const opened = await open(30);

    expect(opened.status).toBe(200);
    const { concerns, summary } = opened.body.guide;
    // README.md, the migration, billing, the test, retry: path order.
    expect(
      concerns.map((concern: { kinds: string[] }) => concern.kinds),
    ).toEqual([["docs"], [], [], ["tests"], []]);
    expect(summary).toEqual({
      problem: {
        text: "Retries never stop on 410",
        source: "ticket",
        ticket: {
          number: 482,
          repository: "acme/api",
          title: "Retries never stop on 410",
          url: "https://github.com/acme/api/issues/482",
          state: "Open",
        },
      },
      tickets: [
        expect.objectContaining({ number: 482 }),
        {
          number: 12,
          repository: "acme/web",
          title: "Show the retries",
          url: "https://github.com/acme/web/issues/12",
          state: "Closed",
        },
      ],
      kinds: ["tests", "docs"],
      breaking: [],
      risks: [
        {
          id: "risk:migrations",
          text: "Migrations: db/migrations/0042_users.sql",
          hunkIds: ["db/migrations/0042_users.sql#0"],
        },
      ],
      tests: [
        {
          id: "tests:g4",
          text: "Tested in src/retry.test.ts",
          hunkIds: ["src/retry.test.ts#0"],
          concernId: "g4",
        },
      ],
      untested: [
        {
          id: "untested:g3",
          text: "No test for src/billing.ts",
          hunkIds: ["src/billing.ts#0"],
          concernId: "g3",
        },
      ],
      leftovers: [
        {
          id: "leftover:0",
          text: 'Skipped test in src/retry.test.ts:2: it.skip("stops on 410", () => {});',
          hunkIds: ["src/retry.test.ts#0"],
        },
        {
          id: "leftover:1",
          text: "TODO in src/retry.ts:1: // TODO: stop on 410",
          hunkIds: ["src/retry.ts#0"],
        },
        {
          id: "leftover:2",
          text: "Debug output in src/retry.ts:2: console.log(attempt);",
          hunkIds: ["src/retry.ts#0"],
        },
      ],
    });
    // Every line's hunks are the diff's.
    const hunkIds = new Set(
      (opened.body.files as { hunks: { id: string }[] }[]).flatMap((file) =>
        file.hunks.map((hunk) => hunk.id),
      ),
    );
    const lines = [
      ...summary.risks,
      ...summary.tests,
      ...summary.untested,
      ...summary.leftovers,
    ] as { hunkIds: string[] }[];
    expect(
      lines.flatMap((line) => line.hunkIds).every((id) => hunkIds.has(id)),
    ).toBe(true);
    // The ticket's text is read for the agent later, never sent to the page.
    expect(JSON.stringify(opened.body)).not.toContain(
      "The ticket's own words.",
    );
    expect(
      api.events.find(
        (event) =>
          event.name === "pull_request.load_tickets" &&
          event.kind === "plugin_operation",
      ),
    ).toMatchObject({ outcome: "ok" });
    expect(JSON.stringify(api.events)).not.toContain("Retries never stop");
  });

  it("has no problem line when no ticket is linked", async () => {
    const { open } = await startDeck(undefined, concernPerFile);

    const opened = await open(7);

    expect(opened.body.guide.summary).toMatchObject({
      problem: null,
      tickets: [],
    });
  });

  it("reads the linked tickets through the code host route too, counting them on its event", async () => {
    const { api, connectionId } = await startDeck();

    const read = await apiRequest(
      api.baseUrl,
      `/api/code-hosts/github/connections/${connectionId}/getLinkedTickets`,
      { repository: "acme/api", number: 30 },
    );

    expect(read.status).toBe(200);
    expect(
      read.body.tickets.map((ticket: { number: number }) => ticket.number),
    ).toEqual([482, 12]);
    expect(
      api.events.find(
        (event) =>
          event.name === "pull_request.load_tickets" &&
          event.kind === "request",
      ),
    ).toMatchObject({ outcome: "ok", pull_request: { ticket_count: 2 } });
  });

  it("says the tickets couldn't be read when the code host fails or doesn't offer them, and keeps the guide", async () => {
    const failing = await startDeck(undefined, concernPerFile);
    const failed = await failing.open(31);
    expect(failed.status).toBe(200);
    expect(failed.body.guide.summary).toMatchObject({
      problem: null,
      tickets: null,
    });
    expect(failed.body.guide.concerns.length).toBeGreaterThan(0);

    const older = await startDeck(
      pluginSource.replace(
        "export async function getLinkedTickets",
        "async function notExported",
      ),
      concernPerFile,
    );
    const opened = await older.open(30);
    expect(opened.status).toBe(200);
    expect(opened.body.guide.summary).toMatchObject({
      problem: null,
      tickets: null,
      risks: [expect.objectContaining({ id: "risk:migrations" })],
    });
  });
});

describe("linked tickets that couldn't be read", () => {
  afterEach(() => {
    delete (globalThis as { deckTicketsBack?: boolean }).deckTicketsBack;
  });

  it("are read again when the pull request opens again, on screen or from the content cache, without building its guide again", async () => {
    const guides = heldGuides();
    const { open } = await startDeck(undefined, guides.runtime);
    const failed = await open(31);
    expect(failed.body.guide.summary.tickets).toBeNull();

    (globalThis as { deckTicketsBack?: boolean }).deckTicketsBack = true;
    const again = await open(31);
    expect(again.body.guide.summary.problem?.text).toBe("Back again");

    // From the content cache, after another pull request took the screen.
    await open(20);
    const cached = await open(31);
    expect(cached.body.guide.summary.problem?.text).toBe("Back again");
    expect(guides.built.filter((name) => name !== "pr20")).toHaveLength(1);
  });
});
