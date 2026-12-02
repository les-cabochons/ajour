import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deckPullRequestKey } from "../../../packages/shared/deck.ts";
import { DECK_REVIEW_PROJECT_ID } from "../../../packages/shared/handoffs.ts";
import type { DeckGuideRuntime } from "./deck-guide-builds.ts";
import {
  addRepositoryFolderForServer,
  resolveFolderForServer,
  startAppApiServer,
  stopAppApiServer,
} from "./server.ts";
import {
  deckCloneFixture,
  type DeckCloneFixture,
} from "./test-support/deck-clone-fixture.ts";
import { useHermeticGit } from "./test-support/handoff-worktree-harness.ts";
import { InProcessPluginRuntime } from "./test-support/in-process-plugin-runtime.ts";
import { apiRequest, TEST_ORIGIN } from "./test-support/local-api.ts";
import { builtFrom } from "./test-support/deck-guides.ts";
import { MemorySecretVault } from "./test-support/memory-secret-vault.ts";
import { TEST_WINDOW_TOKEN } from "./test-support/window-token.ts";

/*
 * Handing off a review (#984): the local API starts a handoff tool on a
 * pull request, in Deck's worktree at its head in the user's clone, with
 * the Review prompt, and keeps the thread with the pull request.
 */

const ICON = "<svg viewBox='0 0 16 16'><path d='M0 0h16v16H0z' /></svg>";
const REPOSITORY = "acme/api";

const guideRuntime: DeckGuideRuntime = {
  build: async (input) =>
    builtFrom(input, [
      {
        id: "g1",
        title: "The answer changes",
        rationale: "It is 42 now.",
        hunkIds: ["app.ts#0"],
      },
    ]),
  close: async () => {},
};

let fixture: DeckCloneFixture;
let restoreGit: () => Promise<void>;
const stops: (() => Promise<void> | void)[] = [];

beforeEach(async () => {
  restoreGit = await useHermeticGit();
  fixture = await deckCloneFixture();
});

afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  await fixture.remove();
  await restoreGit();
});

async function createPlugins(parent: string, report: string) {
  const github = path.join(parent, "github");
  await mkdir(github, { recursive: true });
  await writeFile(
    path.join(github, "plugin.json"),
    JSON.stringify({
      id: "github",
      version: "1.0.0",
      apiVersion: 4,
      displayName: "GitHub",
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
        { id: "baseUrl", label: "GitHub URL", type: "url", required: true },
      ],
    }),
  );
  await writeFile(
    path.join(github, "plugin.mjs"),
    `
export async function validateConnection({ config }) {
  return { normalizedConfig: config, connectionSummary: {} };
}
export async function getPullRequestContent() {
  return {
    headSha: ${JSON.stringify(fixture.head)},
    baseSha: ${JSON.stringify(fixture.base)},
    files: [{ path: "app.ts", status: "modified", additions: 1, deletions: 1, binary: false }],
  };
}
export async function getFileContent(connection, request) {
  return {
    kind: "text",
    content: request.sha === ${JSON.stringify(fixture.head)}
      ? "export const answer = 42;\\n"
      : "export const answer = 1;\\n",
  };
}
export async function getPullRequestConversation() {
  return { description: "Fixes the answer.", timeline: [], threads: [], viewedPaths: [], mergeMethods: ["merge"] };
}
`,
  );
  const tools = path.join(parent, "tools");
  await mkdir(tools, { recursive: true });
  await writeFile(
    path.join(tools, "plugin.json"),
    JSON.stringify({
      id: "tools",
      version: "1.0.0",
      apiVersion: 4,
      displayName: "Tools",
      description: "Test tools",
      iconSvg: ICON,
      entrypoint: "plugin.mjs",
      connectionFields: [],
      capabilities: {
        handoff: {
          reviewPromptTemplate:
            "Review {{pr.ref}} at {{pr.head}}: {{pr.title}}\n{{pr.description}}",
          tools: [
            { id: "claude", label: "Claude Code", iconSvg: ICON, settings: [] },
            {
              id: "own",
              label: "Own",
              iconSvg: ICON,
              settings: [],
              ownWorktree: true,
            },
          ],
        },
      },
    }),
  );
  await writeFile(
    path.join(tools, "plugin.mjs"),
    `
import { appendFileSync } from "node:fs";
export function detectTools() { return { tools: [{ id: "claude", available: true }, { id: "own", available: true }] }; }
export function startHandoff(request) {
  appendFileSync(${JSON.stringify(report)}, JSON.stringify(request) + "\\n");
  return { threadId: "thread-1", native: {}, link: "https://example.test/thread-1" };
}
export function readHandoffStates(request) {
  return request.handoffs.map((h) => ({ id: h.id, state: "working", native: {} }));
}
`,
  );
  return [github, tools];
}

async function startReviewApi() {
  const root = await mkdtemp(path.join(os.tmpdir(), "ajour-deck-review-"));
  stops.push(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const report = path.join(root, "starts.jsonl");
  const server = await startAppApiServer({
    port: 0,
    statePath: path.join(root, "data", "state.json"),
    installedPluginDirectory: path.join(root, "installed"),
    projectDataShapePluginDirectories: [],
    allowedOrigins: [TEST_ORIGIN],
    windowToken: TEST_WINDOW_TOKEN,
    eventSink: { emit: () => undefined },
    pluginRuntime: new InProcessPluginRuntime(),
    vault: new MemorySecretVault(),
    allowDevelopmentPlugins: true,
    developmentPluginDirectories: await createPlugins(root, report),
    deckGuideRuntime: guideRuntime,
  });
  stops.push(() => stopAppApiServer(server));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const created = await apiRequest(baseUrl, "/api/plugins/github/connections", {
    values: {
      label: "Work",
      tenantLabel: "acme",
      baseUrl: "https://github.com",
    },
  });
  const connectionId = created.body.connection.id as string;
  for (const toolId of ["claude", "own"])
    await apiRequest(baseUrl, "/api/plugins/tools/handoffs/tools", {
      toolId,
      enabled: true,
    });
  const deck = `/api/deck/github/connections/${connectionId}`;
  const clone = { repositoryIdentity: { cloneUrls: [fixture.host] } };
  const pullRequest = deckPullRequestKey({
    pluginId: "github",
    connectionId,
    repository: REPOSITORY,
    number: 17,
  });
  return {
    baseUrl,
    server,
    pullRequest,
    async chooseClone() {
      const folder = await addRepositoryFolderForServer(
        server,
        "p1",
        fixture.clone,
      );
      const chosen = await apiRequest(baseUrl, `${deck}/clone`, {
        repository: REPOSITORY,
        clone,
        folderId: folder.id,
      });
      expect(chosen.status).toBe(200);
    },
    review(body: Record<string, unknown> = {}) {
      return apiRequest(baseUrl, "/api/deck/review-handoffs", {
        pluginId: "tools",
        toolId: "claude",
        pullRequest,
        head: fixture.head,
        facts: {
          title: "Answer 42",
          url: "https://github.com/acme/api/pull/17",
          author: "bob",
          branch: "feature/login",
          base: "main",
        },
        clone,
        ...body,
      });
    },
    async starts() {
      return (await readFile(report, "utf8").catch(() => ""))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, any>);
    },
  };
}

describe("a review handoff", () => {
  it(
    "starts the tool in Deck's worktree at the head, with the Review prompt, and keeps the thread with the pull request",
    { timeout: 60_000 },
    async () => {
      const api = await startReviewApi();
      await api.chooseClone();

      const started = await api.review();

      expect(started.status).toBe(200);
      expect(started.body).toMatchObject({
        toolId: "claude",
        projectId: DECK_REVIEW_PROJECT_ID,
        pullRequest: { key: api.pullRequest, head: fixture.head },
        title: "[api#17] Answer 42",
        state: "working",
      });
      const [start] = await api.starts();
      expect(start).toMatchObject({
        tool: "claude",
        folder: { id: started.body.folderId, name: "pr-17" },
        item: { key: "api#17", url: "https://github.com/acme/api/pull/17" },
        prompt: `Review api#17 at ${fixture.head}: Answer 42\nFixes the answer.`,
      });
      // The broker starts the tool in the worktree, which holds the head.
      const folder = await resolveFolderForServer(
        api.server,
        started.body.folderId,
        DECK_REVIEW_PROJECT_ID,
      );
      expect(await readFile(path.join(folder, "app.ts"), "utf8")).toBe(
        "export const answer = 42;\n",
      );
      const listed = await apiRequest(api.baseUrl, "/api/handoffs");
      expect(
        (listed.body as { pullRequest?: { key: string } }[]).filter(
          (handoff) => handoff.pullRequest?.key === api.pullRequest,
        ),
      ).toHaveLength(1);
    },
  );

  it(
    "asks for the clone first, and starts a tool that makes its own worktree in Deck's, with no branch",
    { timeout: 60_000 },
    async () => {
      const api = await startReviewApi();

      const noClone = await api.review();
      expect(noClone.status).toBe(409);
      expect(noClone.body).toMatchObject({
        error: "Choose your clone of api first.",
        cloneNotChosen: true,
      });

      expect(await api.starts()).toEqual([]);

      await api.chooseClone();
      const own = await api.review({ toolId: "own" });
      expect(own.status).toBe(200);
      const [start] = await api.starts();
      expect(start).toMatchObject({ tool: "own", folder: { name: "pr-17" } });
      expect(start).not.toHaveProperty("branch");
      expect(start).not.toHaveProperty("source");
    },
  );

  it(
    "asks a bot's tool for its verdict, records it for that run only, and keeps what Ajour sent (#988)",
    { timeout: 60_000 },
    async () => {
      const api = await startReviewApi();
      await api.chooseClone();
      const started = await api.review({ bot: true });
      expect(started.status).toBe(200);
      const id = started.body.id as string;
      const [start] = await api.starts();
      expect(start!.prompt).toContain(
        `propose_verdict tool once, with review "${id}"`,
      );

      await apiRequest(api.baseUrl, "/api/mcp/settings", { enabled: true });
      const client = await apiRequest(api.baseUrl, "/api/mcp/clients", {
        name: "Claude Code",
      });
      const agent = new Client({ name: "test-agent", version: "1.0.0" });
      await agent.connect(
        new StreamableHTTPClientTransport(new URL(`${api.baseUrl}/mcp/ajour`), {
          requestInit: {
            headers: { Authorization: `Bearer ${client.body.token as string}` },
          },
        }),
      );
      stops.push(() => agent.close());

      const proposed = await agent.callTool({
        name: "propose_verdict",
        arguments: { review: id, verdict: "approve", summary: "Looks right." },
      });
      expect(proposed.isError).toBeFalsy();
      const other = await agent.callTool({
        name: "propose_verdict",
        arguments: { review: "not-a-run", verdict: "approve" },
      });
      expect(other.isError).toBe(true);
      // The agent's name signs what is sent, unread by the guard: a name,
      // never free text (#997 review).
      const smuggled = await agent.callTool({
        name: "propose_verdict",
        arguments: {
          review: id,
          verdict: "approve",
          agent: "Claude\nghp_abcdefghijklmnopqrstuvwxyz0123456789",
        },
      });
      expect(smuggled.isError).toBe(true);

      // A draft comment names a running bot run of this pull request and head, or none.
      const strayDraft = await agent.callTool({
        name: "add_draft_comment",
        arguments: {
          pullRequest: api.pullRequest,
          head: fixture.head,
          path: "app.ts",
          side: "head",
          line: 1,
          body: "Not this run's.",
          review: "not-a-run",
        },
      });
      expect(strayDraft.isError).toBe(true);
      expect((strayDraft.content as { text: string }[])[0]?.text).toContain(
        "no running review bot review of that id",
      );

      const result = await apiRequest(
        api.baseUrl,
        `/api/deck/review-handoffs/${id}/result`,
        { outcome: "commented", reasons: ["Touches Migrations"] },
      );
      expect(result.status).toBe(200);
      expect(result.body.pullRequest).toMatchObject({
        bot: true,
        proposal: { verdict: "approve", summary: "Looks right." },
        result: { outcome: "commented", reasons: ["Touches Migrations"] },
      });
    },
  );
});
