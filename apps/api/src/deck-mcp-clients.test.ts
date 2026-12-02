import os from "node:os";
import path from "node:path";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import {
  DECK_CLIENT_DRAFT_COMMENT_TOOL,
  DECK_LIST_PULL_REQUESTS_TOOL,
  deckPullRequestKey,
} from "../../../packages/shared/deck.ts";
import type { DeckGuideRuntime } from "./deck-guide-builds.ts";
import { builtFrom } from "./test-support/deck-guides.ts";
import { InProcessPluginRuntime } from "./test-support/in-process-plugin-runtime.ts";
import { MemorySecretVault } from "./test-support/memory-secret-vault.ts";
import { apiRequest, startLocalApi } from "./test-support/local-api.ts";
import { openFakeWindow } from "./test-support/mcp-harness.ts";

/*
 * Deck's reads for any client the user approved (#981): the tools a coding
 * tool reviews a pull request with, outside Deck's own conversation. A
 * client names the pull request and the head it reads; Deck reads one it
 * doesn't hold yet into the content cache, as a preload would.
 */

const ICON = "<svg viewBox='0 0 16 16'><path d='M0 0h16v16H0z' /></svg>";
const HEAD = "a41c9e2f0d";
const BASE = "b52d0f3a11";
const REPOSITORY = "acme/billing-api";
const BASE_TEXT = "one\ntwo\nthree\n";
const HEAD_TEXT = "one\nTWO\nthree\n";

const pluginSource = `
export async function validateConnection({ config }) {
  return { normalizedConfig: config, connectionSummary: {} };
}
export async function getPullRequestContent() {
  return {
    headSha: ${JSON.stringify(HEAD)},
    baseSha: ${JSON.stringify(BASE)},
    files: [{ path: "src/api.ts", status: "modified", additions: 1, deletions: 1, binary: false }],
  };
}
export async function getFileContent(connection, request) {
  if (request.path !== "src/api.ts") return { kind: "missing" };
  return {
    kind: "text",
    content: request.sha === ${JSON.stringify(HEAD)} ? ${JSON.stringify(HEAD_TEXT)} : ${JSON.stringify(BASE_TEXT)},
  };
}
export async function getPullRequestConversation() {
  return {
    description: "",
    timeline: [],
    threads: [],
    viewedPaths: [],
    mergeMethods: ["merge"],
  };
}
`;

const guideRuntime: DeckGuideRuntime = {
  build: async (input) =>
    builtFrom(input, [
      {
        id: "g1",
        title: "Upper-case the second line",
        rationale: "The handler now shouts.",
        hunkIds: ["src/api.ts#0"],
      },
    ]),
  close: async () => {},
};

const stops: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

async function createCodeHostPlugin(parent: string) {
  const directory = path.join(parent, "github");
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, "plugin.json"),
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
    "utf8",
  );
  await writeFile(path.join(directory, "plugin.mjs"), pluginSource, "utf8");
  return directory;
}

/** The API with the fake GitHub plugin, a connection, and a client the user created. */
async function startClientApi() {
  const root = await mkdtemp(path.join(os.tmpdir(), "ajour-deck-client-"));
  stops.push(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const api = await startLocalApi({
    pluginRuntime: new InProcessPluginRuntime(),
    vault: new MemorySecretVault(),
    allowDevelopmentPlugins: true,
    developmentPluginDirectories: [await createCodeHostPlugin(root)],
    deckGuideRuntime: guideRuntime,
  });
  stops.push(api.stop);
  const created = await apiRequest(
    api.baseUrl,
    "/api/plugins/github/connections",
    {
      values: {
        label: "Work",
        tenantLabel: "acme",
        baseUrl: "https://github.com",
      },
    },
  );
  expect(created.status).toBe(200);
  const connectionId = created.body.connection.id as string;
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
  const pullRequest = deckPullRequestKey({
    pluginId: "github",
    connectionId,
    repository: REPOSITORY,
    number: 482,
  });
  return {
    ...api,
    agent,
    pullRequest,
    window: {
      baseUrl: api.baseUrl,
      windowRequest: (pathname: string, body?: unknown) =>
        apiRequest(api.baseUrl, pathname, body),
      stop: async () => {},
    },
  };
}

/** A fake Ajour window whose Deck lists the pull request, and adds draft comments. */
async function openListingWindow(
  api: Awaited<ReturnType<typeof startClientApi>>,
) {
  const window = await openFakeWindow(api.window, (call) =>
    call.tool === DECK_LIST_PULL_REQUESTS_TOOL
      ? {
          requestId: call.requestId,
          ok: true,
          output: {
            pullRequests: [
              {
                id: api.pullRequest,
                repository: REPOSITORY,
                number: 482,
                title: "Retry",
                url: "https://github.com/acme/billing-api/pull/482",
                author: "bob",
                authoredByYou: false,
                state: "open",
                isDraft: false,
                head: HEAD,
                group: "active",
              },
            ],
          },
        }
      : call.tool === DECK_CLIENT_DRAFT_COMMENT_TOOL
        ? {
            requestId: call.requestId,
            ok: true,
            output: { draftId: "draft-1", alreadyInDraft: false },
          }
        : undefined,
  );
  stops.push(window.close);
  return window;
}

const structured = (result: Awaited<ReturnType<Client["callTool"]>>) =>
  result.structuredContent as Record<string, any>;
const text = (result: Awaited<ReturnType<Client["callTool"]>>) =>
  (result.content as { text: string }[])[0]?.text ?? "";

describe("Deck's reads for a client the user created", () => {
  it(
    "lists the pull request tools and reads one Deck lists but hasn't opened, by its id and head",
    { timeout: 20_000 },
    async () => {
      const api = await startClientApi();
      await openListingWindow(api);

      const { tools } = await api.agent.listTools();
      const names = tools.map((tool) => tool.name);
      expect(names).toEqual(
        expect.arrayContaining([
          "list_pull_requests",
          "read_pull_request",
          "read_hunks",
          "read_file",
          "read_threads",
          "read_guide",
        ]),
      );

      const read = await api.agent.callTool({
        name: "read_pull_request",
        arguments: { pullRequest: api.pullRequest, head: HEAD },
      });
      expect(read.isError).toBeFalsy();
      expect(structured(read)).toMatchObject({
        pullRequest: api.pullRequest,
        head: HEAD,
        base: BASE,
        files: [
          {
            path: "src/api.ts",
            status: "modified",
            hunkIds: ["src/api.ts#0"],
          },
        ],
      });

      const hunks = await api.agent.callTool({
        name: "read_hunks",
        arguments: {
          pullRequest: api.pullRequest,
          head: HEAD,
          ids: ["src/api.ts#0"],
        },
      });
      expect(structured(hunks).hunks).toEqual([
        {
          id: "src/api.ts#0",
          path: "src/api.ts",
          patch: expect.stringContaining("+TWO"),
        },
      ]);

      const file = await api.agent.callTool({
        name: "read_file",
        arguments: {
          pullRequest: api.pullRequest,
          head: HEAD,
          path: "src/api.ts",
          side: "head",
        },
      });
      expect(structured(file).content).toBe(HEAD_TEXT);

      // A pull request of the connection that Deck doesn't list is out of reach.
      const unlisted = await api.agent.callTool({
        name: "read_pull_request",
        arguments: {
          pullRequest: api.pullRequest.replace("482", "483"),
          head: HEAD,
        },
      });
      expect(unlisted.isError).toBe(true);
    },
  );

  it(
    "refuses a head the pull request no longer has, and a pull request Deck doesn't know",
    { timeout: 20_000 },
    async () => {
      const api = await startClientApi();

      const stale = await api.agent.callTool({
        name: "read_hunks",
        arguments: {
          pullRequest: api.pullRequest,
          head: "0000000",
          ids: ["src/api.ts#0"],
        },
      });
      expect(stale.isError).toBe(true);
      expect(text(stale)).toContain("list_pull_requests");

      const unknown = await api.agent.callTool({
        name: "read_pull_request",
        arguments: { pullRequest: "billing-api#482", head: HEAD },
      });
      expect(unknown.isError).toBe(true);
      expect(text(unknown)).toContain("list_pull_requests");
    },
  );

  it(
    "lists the pull requests the Ajour window lists, with the client's filters",
    { timeout: 20_000 },
    async () => {
      const api = await startClientApi();
      const listed = {
        pullRequests: [
          {
            id: api.pullRequest,
            repository: REPOSITORY,
            number: 482,
            title: "Retry failed syncs per user",
            url: "https://github.com/acme/billing-api/pull/482",
            author: "bob",
            authoredByYou: false,
            state: "open",
            isDraft: false,
            head: HEAD,
            baseBranch: "main",
            headBranch: "feature/retry",
            group: "active",
            reason: "Review requested",
          },
        ],
      };
      const window = await openFakeWindow(api.window, (call) =>
        call.tool === DECK_LIST_PULL_REQUESTS_TOOL
          ? { requestId: call.requestId, ok: true, output: listed }
          : undefined,
      );
      stops.push(window.close);

      const result = await api.agent.callTool({
        name: "list_pull_requests",
        arguments: { needsMe: true },
      });

      expect(result.isError).toBeFalsy();
      expect(structured(result)).toEqual(listed);
      expect(window.calls).toEqual([
        expect.objectContaining({
          tool: DECK_LIST_PULL_REQUESTS_TOOL,
          input: { needsMe: true },
        }),
      ]);
    },
  );

  it(
    "adds a draft comment through the window, on lines the diff shows, with their text (#982)",
    { timeout: 20_000 },
    async () => {
      const api = await startClientApi();
      const window = await openListingWindow(api);

      const added = await api.agent.callTool({
        name: "add_draft_comment",
        arguments: {
          pullRequest: api.pullRequest,
          head: HEAD,
          path: "src/api.ts",
          side: "head",
          line: 2,
          body: "Why upper case?",
        },
      });
      expect(added.isError).toBeFalsy();
      expect(structured(added)).toEqual({
        draftId: "draft-1",
        alreadyInDraft: false,
      });
      const drafts = () =>
        window.calls.filter(
          (call) => call.tool === DECK_CLIENT_DRAFT_COMMENT_TOOL,
        );
      expect(drafts()).toEqual([
        expect.objectContaining({
          tool: DECK_CLIENT_DRAFT_COMMENT_TOOL,
          client: expect.objectContaining({ name: "Claude Code" }),
          input: {
            pluginId: "github",
            connectionId: expect.any(String),
            repository: REPOSITORY,
            number: 482,
            headSha: HEAD,
            anchor: { path: "src/api.ts", side: "head", line: 2 },
            body: "Why upper case?",
            lineText: "TWO",
          },
        }),
      ]);

      const offDiff = await api.agent.callTool({
        name: "add_draft_comment",
        arguments: {
          pullRequest: api.pullRequest,
          head: HEAD,
          path: "src/api.ts",
          side: "head",
          line: 40,
          body: "Nowhere.",
        },
      });
      expect(offDiff.isError).toBe(true);
      expect(text(offDiff)).toContain("read_hunks");
      expect(drafts()).toHaveLength(1);
    },
  );

  it(
    "answers the review policy's facts of a pull request at a head (#986)",
    { timeout: 20_000 },
    async () => {
      const api = await startClientApi();
      const facts = await apiRequest(api.baseUrl, "/api/deck/review-facts", {
        pullRequest: api.pullRequest,
        head: HEAD,
      });
      expect(facts.status).toBe(200);
      expect(facts.body).toMatchObject({
        paths: ["src/api.ts"],
        changedLines: 2,
      });

      const stale = await apiRequest(api.baseUrl, "/api/deck/review-facts", {
        pullRequest: api.pullRequest,
        head: "0000000",
      });
      expect(stale.status).toBe(409);
    },
  );

  it(
    "records the review bot's routes: the code host's head, the guard and a send (#988, #997)",
    { timeout: 20_000 },
    async () => {
      const api = await startClientApi();
      const named = (name: string) =>
        api.events.find((event) => event.name === name);

      const head = await apiRequest(api.baseUrl, "/api/deck/review-head", {
        pullRequest: api.pullRequest,
      });
      expect(head.body).toEqual({ head: HEAD });
      expect(named("deck.review_head")).toMatchObject({ outcome: "ok" });

      const guarded = await apiRequest(api.baseUrl, "/api/deck/review-guard", {
        pullRequest: api.pullRequest,
        head: HEAD,
        texts: ["Use ghp_abcdefghijklmnopqrstuvwxyz0123456789 here."],
        origin: "https://github.com",
      });
      expect(guarded.body).toEqual({
        ok: false,
        reasons: expect.arrayContaining([
          "It holds what looks like a GitHub token.",
        ]),
      });
      expect(named("review_bot.guard")).toMatchObject({
        outcome: "refused",
        outcome_reason: "flagged",
      });
      // The event never holds what the bot wrote.
      expect(JSON.stringify(named("review_bot.guard"))).not.toContain("ghp_");

      const sent = await apiRequest(
        api.baseUrl,
        "/api/deck/review-handoffs/not-a-run/result",
        { outcome: "commented" },
      );
      expect(sent.status).toBe(404);
      expect(named("review_bot.send")).toMatchObject({
        outcome: "refused",
        outcome_reason: "not_found",
      });
    },
  );
});
