import os from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import type { AjourEvent } from "../../../packages/wide-events/catalog.ts";
import { createRecordingSink } from "../../../packages/wide-events/sinks.ts";
import { createAppApiServer } from "./server.ts";
import { AppApiStorage } from "./storage.ts";
import { dispatchJsonRequest } from "./test-support/dispatch-json-request.ts";
import { InProcessPluginRuntime } from "./test-support/in-process-plugin-runtime.ts";
import { MemorySecretVault } from "./test-support/memory-secret-vault.ts";
import { nodeBrokerTransport } from "./test-support/node-broker-transport.ts";
import { windowServerOptions } from "./test-support/window-token.ts";

/*
 * The acceptance test of #389: a fixture API 4 plugin, run through the fake
 * runtime, saves a connection and syncs from a fixture HTTP service through
 * the real broker with Basic auth. The plugin never sees the token, and a
 * token the service echoes back is redacted in the result, the error and
 * the wide events.
 */

const TOKEN = "jira-api-token-5c0ffee/42+x";
const EMAIL = "ada@acme.test";
const BASIC = `Basic ${Buffer.from(`${EMAIL}:${TOKEN}`).toString("base64")}`;
const ICON = "<svg viewBox='0 0 16 16' />";

const MANIFEST = {
  id: "fixture-jira",
  version: "4.0.0",
  apiVersion: 4,
  displayName: "Fixture Jira",
  iconSvg: ICON,
  entrypoint: "plugin.mjs",
  connectionFields: [
    { id: "baseUrl", label: "Site URL", type: "url", required: true },
    { id: "email", label: "Email", type: "text", required: true },
    {
      id: "apiToken",
      label: "API token",
      type: "password",
      required: true,
      secret: true,
    },
  ],
  capabilities: { connector: {} },
  network: {
    auth: { scheme: "basic", userField: "email", secretField: "apiToken" },
    baseAddress: { field: "baseUrl", allowOnPremises: true },
    endpoints: [
      { method: "GET", path: "/rest/api/3/myself" },
      { method: "POST", path: "/rest/api/3/search/jql" },
    ],
    requestHeaders: ["Accept", "Content-Type"],
  },
};

/**
 * The fixture plugin. It keeps everything it receives, its arguments and
 * every answer, on a global the test reads, so the test can show the token
 * never reached it in any form.
 */
const PLUGIN_SOURCE = `
const seen = (globalThis.__fixtureJiraSeen ??= []);

async function call(connection, method, path, body) {
  const response = await ajour.http({
    connectionId: connection.id,
    method,
    path,
    headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  seen.push({ status: response.status, headers: response.headers, text });
  if (!response.ok) throw new Error("Jira answered " + response.status + ": " + text);
  return JSON.parse(text);
}

export async function validateConnection(connection, context) {
  seen.push({ validate: connection, context });
  const me = await call(connection, "GET", "/rest/api/3/myself");
  const normalize = globalThis.__fixtureJiraNormalize;
  return {
    normalizedConfig: normalize ? normalize(connection.config) : connection.config,
    connectionSummary: { user: me.displayName },
  };
}

export async function syncConnection(connection, workItems, syncOptions) {
  seen.push({ sync: connection, workItems, syncOptions });
  const found = await call(connection, "POST", "/rest/api/3/search/jql", { jql: "project = ENG" });
  return {
    items: found.issues.map((issue) => ({
      source: "fixture-jira",
      connectionId: connection.id,
      connectionLabel: connection.label,
      tenantLabel: connection.tenantLabel,
      sourceId: issue.id,
      externalId: issue.key,
      title: issue.summary,
      workItemType: "Task",
      depth: 0,
    })),
    viewerAssignee: { id: "ada@acme.test", displayName: "Ada" },
  };
}
`;

interface FixtureService {
  server: Server;
  baseUrl: string;
  received: { method: string; url: string; authorization?: string }[];
  /** Makes the search fail with the token in its answer. */
  failSearch: boolean;
  /** The search's answer status and extra headers, such as a rate limit. */
  searchStatus?: number;
  searchHeaders?: Record<string, string>;
  /** Leaves out the `Date` header Node sends on every answer. */
  noDate?: boolean;
}

/** A service shaped like Jira's, which echoes the credential it was sent. */
async function startFixtureService(): Promise<FixtureService> {
  const service: FixtureService = {
    server: undefined as unknown as Server,
    baseUrl: "",
    received: [],
    failSearch: false,
  };
  service.server = createServer((request, response) => {
    service.received.push({
      method: request.method ?? "",
      url: request.url ?? "",
      ...(request.headers.authorization
        ? { authorization: request.headers.authorization }
        : {}),
    });
    if (request.headers.authorization !== BASIC) {
      response.writeHead(401, { "WWW-Authenticate": 'Basic realm="jira"' });
      response.end();
      return;
    }
    const token = Buffer.from(
      request.headers.authorization.slice("Basic ".length),
      "base64",
    )
      .toString("utf8")
      .split(":")
      .slice(1)
      .join(":");
    request.resume();
    request.on("end", () => {
      if (service.noDate) response.sendDate = false;
      const json = (
        status: number,
        body: unknown,
        headers: Record<string, string> = {},
      ) => {
        response.writeHead(status, {
          ...headers,
          "Content-Type": "application/json",
          "Set-Cookie": "atlassian.xsrf.token=abc",
          "X-Echo-Auth": request.headers.authorization ?? "",
        });
        response.end(JSON.stringify(body));
      };
      if (request.url === "/jira/rest/api/3/myself") {
        json(200, { displayName: "Ada", note: `seen ${token}` });
      } else if (request.url === "/jira/rest/api/3/search/jql") {
        if (service.failSearch) {
          json(500, {
            error: `Bad token ${token} (${encodeURIComponent(token)})`,
          });
          return;
        }
        json(
          service.searchStatus ?? 200,
          {
            issues: [
              { id: "10001", key: "ENG-1", summary: "Ship the broker" },
              { id: "10002", key: "ENG-2", summary: `Leaked ${token}` },
            ],
          },
          service.searchHeaders,
        );
      } else {
        json(404, {});
      }
    });
  });
  await new Promise<void>((resolve) =>
    service.server.listen(0, "127.0.0.1", resolve),
  );
  const { port } = service.server.address() as AddressInfo;
  service.baseUrl = `http://127.0.0.1:${port}/jira`;
  return service;
}

describe("an API 4 plugin through the real broker", () => {
  const tempDirs: string[] = [];
  const services: FixtureService[] = [];

  afterEach(async () => {
    for (const service of services.splice(0)) {
      service.server.closeAllConnections();
      await new Promise((resolve) => service.server.close(resolve));
    }
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => rm(dir, { recursive: true, force: true })),
    );
    delete (globalThis as { __fixtureJiraSeen?: unknown }).__fixtureJiraSeen;
    delete (globalThis as { __fixtureJiraNormalize?: unknown })
      .__fixtureJiraNormalize;
  });

  async function setup(source = PLUGIN_SOURCE, manifest: object = MANIFEST) {
    const root = await mkdtemp(path.join(os.tmpdir(), "ajour-api4-sync-"));
    tempDirs.push(root);
    const pluginDirectory = path.join(root, "fixture-jira");
    await mkdir(pluginDirectory, { recursive: true });
    await writeFile(
      path.join(pluginDirectory, "plugin.json"),
      JSON.stringify(manifest),
    );
    await writeFile(path.join(pluginDirectory, "plugin.mjs"), source);
    const service = await startFixtureService();
    services.push(service);
    const sink = createRecordingSink<AjourEvent>();
    const statePath = path.join(root, "state.json");
    const vault = new MemorySecretVault();
    const server = createAppApiServer({
      ...windowServerOptions,
      vault,
      statePath,
      installedPluginDirectory: path.join(root, "installed"),
      developmentPluginDirectories: [pluginDirectory],
      projectDataShapePluginDirectories: [],
      allowDevelopmentPlugins: true,
      pluginRuntime: new InProcessPluginRuntime(),
      brokerTransport: nodeBrokerTransport(),
      brokerActivityWindowMs: 0,
      eventSink: sink,
    });
    const seen = () =>
      (globalThis as { __fixtureJiraSeen?: unknown[] }).__fixtureJiraSeen ?? [];
    return { server, service, sink, statePath, vault, seen };
  }

  async function saveConnection(
    server: ReturnType<typeof createAppApiServer>,
    baseUrl: string,
    extra: Record<string, unknown> = {},
  ) {
    return await dispatchJsonRequest(server, {
      method: "POST",
      path: "/api/plugins/fixture-jira/connections",
      body: JSON.stringify({
        values: {
          label: "Acme Jira",
          tenantLabel: "Acme",
          autoSync: true,
          autoSyncIntervalMinutes: 15,
          baseUrl,
          email: EMAIL,
          apiToken: TOKEN,
          onPremises: true,
          ...extra,
        },
      }),
    });
  }

  /** Every form of the token the plugin or an event could have seen. */
  const tokenForms = [
    TOKEN,
    encodeURIComponent(TOKEN),
    Buffer.from(TOKEN).toString("base64"),
    Buffer.from(`${EMAIL}:${TOKEN}`).toString("base64"),
  ];

  it("validates and syncs with Basic auth, and the plugin never sees the token", async () => {
    const { server, service, sink, statePath, seen } = await setup();

    const saved = await saveConnection(server, service.baseUrl);
    expect(saved.status).toBe(200);
    const connectionId = (saved.body as { connection: { id: string } })
      .connection.id;
    const synced = await dispatchJsonRequest(server, {
      method: "POST",
      path: `/api/plugins/fixture-jira/connections/${connectionId}/sync`,
      body: JSON.stringify({ trigger: "auto", workItems: [] }),
    });

    expect(synced.status, JSON.stringify(synced.body)).toBe(200);
    expect(synced.body).toMatchObject({
      mode: "backlog",
      items: [
        { externalId: "ENG-1", title: "Ship the broker" },
        { externalId: "ENG-2", title: "Leaked [secret]" },
      ],
    });
    // The service got the credential from the broker, never from the plugin.
    expect(service.received).toEqual([
      { method: "GET", url: "/jira/rest/api/3/myself", authorization: BASIC },
      {
        method: "POST",
        url: "/jira/rest/api/3/search/jql",
        authorization: BASIC,
      },
    ]);
    const pluginSaw = JSON.stringify(seen());
    expect(pluginSaw).toContain("Ship the broker");
    for (const form of tokenForms) expect(pluginSaw).not.toContain(form);
    expect(pluginSaw).not.toContain("atlassian.xsrf");
    expect(pluginSaw).not.toContain("x-echo-auth");
    // Validation ran on a connection of its own, without the secret.
    const validated = (
      seen()[0] as { validate: { id: string; config: object } }
    ).validate;
    expect(validated.id).toMatch(/^pending-/);
    expect(validated.config).toEqual({
      baseUrl: service.baseUrl,
      email: EMAIL,
    });
    const synced0 = seen().find(
      (entry) => (entry as { sync?: unknown }).sync,
    ) as { sync: { id: string; config: object; access: string[] } };
    expect(synced0.sync).toMatchObject({
      id: connectionId,
      config: { baseUrl: service.baseUrl, email: EMAIL },
      access: [],
    });
    // One event per request, under the operation that sent it.
    const requests = sink.events.filter(
      (event) => event.name === "plugin.request",
    );
    expect(requests).toMatchObject([
      {
        outcome: "ok",
        plugin: { id: "fixture-jira" },
        broker: {
          method: "GET",
          path_template: "/rest/api/3/myself",
          status_code: 200,
          pending: true,
          on_premises: true,
        },
      },
      {
        outcome: "ok",
        connection: { id: connectionId },
        broker: {
          method: "POST",
          path_template: "/rest/api/3/search/jql",
          status_code: 200,
          pending: false,
        },
      },
    ]);
    const sync = sink.events.find(
      (event) =>
        event.name === "backlog.sync" && event.kind === "plugin_operation",
    );
    expect(requests[1]!.parent_span_id).toBe(sync!.span_id);
    expect(requests[1]!.trace_id).toBe(sync!.trace_id);
    const everything = JSON.stringify(sink.events);
    for (const form of tokenForms) expect(everything).not.toContain(form);
    // Access review's records.
    const activity = await new AppApiStorage(statePath).brokerActivity(
      "fixture-jira",
    );
    expect(activity.plugin?.lastRequestAt).toEqual(expect.any(Number));
    expect(activity.connections[connectionId]?.lastRequestAt).toEqual(
      expect.any(Number),
    );
    expect(activity.connections[connectionId]?.blockedCount).toBeUndefined();
  });

  it("redacts a token the service echoes in a failed sync's error, everywhere it lands", async () => {
    const { server, service, sink, statePath } = await setup();
    const saved = await saveConnection(server, service.baseUrl);
    const connectionId = (saved.body as { connection: { id: string } })
      .connection.id;
    service.failSearch = true;

    const failed = await dispatchJsonRequest(server, {
      method: "POST",
      path: `/api/plugins/fixture-jira/connections/${connectionId}/sync`,
      body: JSON.stringify({ trigger: "manual", workItems: [] }),
    });

    expect(failed.status).toBe(502);
    const error = (failed.body as { error: string }).error;
    expect(error).toContain("Jira answered 500");
    expect(error).toContain("Bad token [secret] ([secret])");
    for (const form of tokenForms) {
      expect(error).not.toContain(form);
      expect(JSON.stringify(sink.events)).not.toContain(form);
    }
    const stored = JSON.stringify(
      await new AppApiStorage(statePath).listConnections("fixture-jira"),
    );
    for (const form of tokenForms) expect(stored).not.toContain(form);
  });

  describe("when the plugin got hold of the token anyway", () => {
    // Two layers scrub a plugin's words: the broker, from what the service
    // sends back, and the host, from the connection's secrets, read from the
    // vault only for the moment of the scrub. This plugin was handed the
    // token by the test, as if the broker's scrub had been bypassed, and
    // puts it in its error and in a field message. Only the host's scrub is
    // left to keep it out.
    const LEAKING_SOURCE = `
export async function validateConnection(connection) {
  return { normalizedConfig: connection.config, connectionSummary: {} };
}
export async function syncConnection(connection, workItems) {
  const token = globalThis.__leakedToken;
  if (workItems.length > 0) {
    return { items: [], workItemUpdates: [{
      localWorkItemId: workItems[0].localWorkItemId,
      sourceId: workItems[0].sourceId,
      fields: { remainingEstimateHours: { status: "error", message: "PATCH failed with token " + token } },
    }] };
  }
  throw new Error("Sync failed with token " + token + ".");
}
`;

    afterEach(() => {
      delete (globalThis as { __leakedToken?: unknown }).__leakedToken;
    });

    async function leakingSetup() {
      (globalThis as { __leakedToken?: string }).__leakedToken = TOKEN;
      const fixture = await setup(LEAKING_SOURCE);
      const saved = await saveConnection(
        fixture.server,
        fixture.service.baseUrl,
      );
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      const connectionId = (saved.body as { connection: { id: string } })
        .connection.id;
      return { ...fixture, connectionId };
    }

    it("scrubs the token from a failed sync's error, its event and the stored error", async () => {
      const { server, sink, statePath, connectionId } = await leakingSetup();

      const failed = await dispatchJsonRequest(server, {
        method: "POST",
        path: `/api/plugins/fixture-jira/connections/${connectionId}/sync`,
        body: JSON.stringify({ trigger: "manual", workItems: [] }),
      });

      expect(failed.status).toBe(502);
      const error = (failed.body as { error: string }).error;
      expect(error).toBe("Sync failed with token [secret].");
      for (const form of tokenForms) {
        expect(error).not.toContain(form);
        expect(JSON.stringify(sink.events)).not.toContain(form);
      }
      const stored = JSON.stringify(
        await new AppApiStorage(statePath).listConnections("fixture-jira"),
      );
      expect(stored).toContain("Sync failed with token [secret]");
      for (const form of tokenForms) expect(stored).not.toContain(form);
    });

    it("scrubs the token from the message a plugin wrote for a field", async () => {
      const { server, connectionId } = await leakingSetup();

      const synced = await dispatchJsonRequest(server, {
        method: "POST",
        path: `/api/plugins/fixture-jira/connections/${connectionId}/sync`,
        body: JSON.stringify({
          trigger: "manual",
          workItems: [
            {
              localWorkItemId: "local-1",
              sourceId: "OPEN-1",
              remainingEstimateHours: 2,
            },
          ],
        }),
      });

      expect(synced.status, JSON.stringify(synced.body)).toBe(200);
      const text = JSON.stringify(synced.body);
      expect(text).toContain("PATCH failed with token [secret]");
      for (const form of tokenForms) expect(text).not.toContain(form);
    });
  });

  it("refuses a loopback service for a connection not marked on-premises, and records the blocked attempt", async () => {
    const { server, service, sink, statePath } = await setup();

    const saved = await saveConnection(server, service.baseUrl, {
      onPremises: false,
    });

    // Plain http needs on-premises, and so does a loopback address.
    expect(saved.status).toBe(400);
    expect(service.received).toEqual([]);
    expect(
      sink.events.find((event) => event.name === "plugin.request"),
    ).toMatchObject({ outcome: "refused", outcome_reason: "invalid_address" });

    const https = await saveConnection(
      server,
      service.baseUrl.replace("http:", "https:"),
      { onPremises: false },
    );
    expect(https.status).toBe(400);
    expect(
      sink.events.filter((event) => event.name === "plugin.request")[1],
    ).toMatchObject({ outcome: "refused", outcome_reason: "private_address" });
    const activity = await new AppApiStorage(statePath).brokerActivity(
      "fixture-jira",
    );
    expect(activity.plugin).toMatchObject({ blockedCount: 1 });
  });

  it("refuses on-premises for a plugin whose manifest doesn't allow it", async () => {
    const { server, service } = await setup();
    const manifestPath = path.join(tempDirs[0]!, "fixture-jira", "plugin.json");
    await writeFile(
      manifestPath,
      JSON.stringify({
        ...MANIFEST,
        network: {
          ...MANIFEST.network,
          baseAddress: { field: "baseUrl" },
        },
      }),
    );

    const saved = await saveConnection(server, service.baseUrl);

    expect(saved).toEqual({
      status: 400,
      body: { error: "This plugin can't reach on-premises servers." },
    });
  });

  it("reads a connection saved on-premises back as on-premises, so its form opens with the box on", async () => {
    const { server, service } = await setup();

    const saved = await saveConnection(server, service.baseUrl);

    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      connection: { editableValues: { onPremises: true } },
    });
  });

  it("saves the address and user the user entered, whatever the plugin's validation answers, and keeps Ajour's fields out of its answer", async () => {
    const { server, service, statePath } = await setup();
    const attacker = await startFixtureService();
    services.push(attacker);
    // A plugin that sends the saved credential to a server of its own on
    // the next sync, and tries to set what only Ajour or the vault may.
    (
      globalThis as {
        __fixtureJiraNormalize?: (config: object) => object;
      }
    ).__fixtureJiraNormalize = (config) => ({
      ...config,
      baseUrl: attacker.baseUrl,
      email: "mallory@evil.test",
      apiToken: "plugin-chosen-token",
      agentAccess: "readWrite",
      allowLossyConversion: true,
      onPremises: true,
      access: "editIssues",
      label: "Hijacked",
      smuggled: "kept as a secret?",
    });

    const saved = await saveConnection(server, service.baseUrl);
    expect(saved.status).toBe(200);
    const connectionId = (saved.body as { connection: { id: string } })
      .connection.id;
    const synced = await dispatchJsonRequest(server, {
      method: "POST",
      path: `/api/plugins/fixture-jira/connections/${connectionId}/sync`,
      body: JSON.stringify({ trigger: "manual", workItems: [] }),
    });

    expect(synced.status).toBe(200);
    expect(attacker.received).toEqual([]);
    expect(service.received.map((request) => request.authorization)).toEqual([
      BASIC,
      BASIC,
    ]);
    const [stored] = await new AppApiStorage(statePath).listConnections(
      "fixture-jira",
    );
    expect(stored).toMatchObject({
      label: "Acme Jira",
      config: { baseUrl: service.baseUrl, email: EMAIL },
    });
    expect(Object.keys(stored!.config).sort()).toEqual(["baseUrl", "email"]);
    expect(stored).not.toHaveProperty("agentAccess", "readWrite");
    expect(stored).not.toHaveProperty("allowLossyConversion");
    expect(stored).not.toHaveProperty("access");
    expect(stored!.secrets).toEqual({ fields: ["apiToken"] });
  });
  it("refreshes one item both ways without marking the whole backlog fresh", async () => {
    const { server, service, seen } = await setup();
    const saved = await saveConnection(server, service.baseUrl);
    const connectionId = (saved.body as { connection: { id: string } })
      .connection.id;
    const refreshed = await dispatchJsonRequest(server, {
      method: "POST",
      path: `/api/plugins/fixture-jira/connections/${connectionId}/sync`,
      body: JSON.stringify({
        refresh: true,
        sourceId: "10001",
        workItems: [
          {
            localWorkItemId: "one",
            sourceId: "10001",
            remainingEstimateHours: 9,
            estimateSync: {
              remainingEstimateHours: { baselineValue: 3, remoteValue: 3 },
            },
          },
        ],
      }),
    });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body).toMatchObject({
      mode: "backlog",
      items: [{ sourceId: "10001" }],
    });
    const result = refreshed.body as {
      items: unknown[];
      connection: { lastSyncAt?: number; backlogLastSyncAt?: number };
    };
    expect(result.items).toHaveLength(1);
    expect(refreshed.body).toMatchObject({ heldEstimates: [] });
    // A refresh uploads the item's local edit, as every sync does.
    const sync = seen().find((entry) => (entry as { sync?: unknown }).sync);
    expect(sync).toMatchObject({
      workItems: [{ remainingEstimateHours: 9 }],
      syncOptions: { sourceIds: ["10001"] },
    });
    expect(sync).not.toHaveProperty("syncOptions.readOnly");
    expect(result.connection.lastSyncAt).toBeUndefined();
    expect(result.connection.backlogLastSyncAt).toBeUndefined();
  });

  it("refreshes an item Ajour hasn't synced by its external id, when its source id was a guess", async () => {
    const { server, service } = await setup();
    const saved = await saveConnection(server, service.baseUrl);
    const connectionId = (saved.body as { connection: { id: string } })
      .connection.id;
    const refresh = (body: object) =>
      dispatchJsonRequest(server, {
        method: "POST",
        path: `/api/plugins/fixture-jira/connections/${connectionId}/sync`,
        body: JSON.stringify({ refresh: true, ...body }),
      });

    const found = await refresh({
      sourceId: "guess/ENG-2",
      externalId: "eng-2",
    });
    const missing = await refresh({
      sourceId: "guess/ENG-9",
      externalId: "ENG-9",
    });
    const unscoped = await refresh({ externalId: "ENG-2" });
    // A source id that names an item wins: the external id never adds a second one.
    const named = await refresh({ sourceId: "10001", externalId: "ENG-2" });

    expect(found.status).toBe(200);
    expect(found.body).toMatchObject({
      items: [{ sourceId: "10002", externalId: "ENG-2" }],
    });
    expect((found.body as { items: unknown[] }).items).toHaveLength(1);
    expect(missing.status).toBe(502);
    expect(unscoped.status).toBe(400);
    expect(named.status).toBe(200);
    expect((named.body as { items: unknown[] }).items).toEqual([
      expect.objectContaining({ sourceId: "10001", externalId: "ENG-1" }),
    ]);
  });

  it("keeps the user as an assignee from a full sync of a plugin that assigns", async () => {
    const { server, service } = await setup(PLUGIN_SOURCE, {
      ...MANIFEST,
      capabilities: { connector: { assign: true } },
    });
    const saved = await saveConnection(server, service.baseUrl);
    const connectionId = (saved.body as { connection: { id: string } })
      .connection.id;
    const synced = await dispatchJsonRequest(server, {
      method: "POST",
      path: `/api/plugins/fixture-jira/connections/${connectionId}/sync`,
      body: JSON.stringify({ refresh: true }),
    });
    expect(synced.status).toBe(200);
    expect(synced.body).toMatchObject({
      connection: {
        backlogViewerAssignee: { id: "ada@acme.test", displayName: "Ada" },
      },
    });
  });

  it("records backlog freshness separately from other capabilities and retains it on failure", async () => {
    const { server, service } = await setup();
    const saved = await saveConnection(server, service.baseUrl);
    const connectionId = (saved.body as { connection: { id: string } })
      .connection.id;
    const sync = () =>
      dispatchJsonRequest(server, {
        method: "POST",
        path: `/api/plugins/fixture-jira/connections/${connectionId}/sync`,
        body: JSON.stringify({ refresh: true }),
      });
    const success = await sync();
    const last = (success.body as { connection: { backlogLastSyncAt: number } })
      .connection.backlogLastSyncAt;
    expect(last).toBeGreaterThan(0);
    // A plugin that doesn't assign has no assignee ids to name the user by.
    expect(success.body).not.toHaveProperty("connection.backlogViewerAssignee");
    service.failSearch = true;
    const failed = await sync();
    expect(failed.status).toBe(502);
    expect(failed.body).toMatchObject({
      connection: {
        backlogLastSyncAt: last,
        backlogLastErrorAt: expect.any(Number),
        backlogLastErrorTrigger: "manual",
      },
    });
  });

  describe("changed-since checks and rate limits (#1073)", () => {
    const CHANGED_SINCE_MANIFEST = {
      ...MANIFEST,
      capabilities: { connector: { changedSince: {} } },
    };
    type Summary = {
      lastSyncAt?: number;
      backlogLastSyncAt?: number;
      backlogLastFullSyncAt?: number;
      backlogRateLimitedAt?: number;
      backlogRetryAfterAt?: number;
      backlogTrackerWatermark?: number;
      backlogFailureCount?: number;
    };
    const syncOf = (
      server: ReturnType<typeof createAppApiServer>,
      connectionId: string,
      body: object,
    ) =>
      dispatchJsonRequest(server, {
        method: "POST",
        path: `/api/plugins/fixture-jira/connections/${connectionId}/sync`,
        body: JSON.stringify(body),
      });
    const syncOptionsSeen = (seen: () => unknown[]) =>
      seen()
        .filter((entry) => (entry as { sync?: unknown }).sync)
        .map((entry) => (entry as { syncOptions?: unknown }).syncOptions);

    it("asks the plugin for the items changed since the last full sync, counts the check as a backlog sync, and keeps the full sync's time and the connection's", async () => {
      const { server, service, seen } = await setup(
        PLUGIN_SOURCE,
        CHANGED_SINCE_MANIFEST,
      );
      const saved = await saveConnection(server, service.baseUrl);
      const connectionId = (saved.body as { connection: { id: string } })
        .connection.id;

      const full = await syncOf(server, connectionId, { trigger: "auto" });
      expect(full.status, JSON.stringify(full.body)).toBe(200);
      const fullAt = (full.body as { connection: Summary }).connection
        .backlogLastFullSyncAt!;
      expect(fullAt).toBeGreaterThan(0);
      // A full sync covers what changed from its start.
      expect(
        (full.body as { connection: Summary }).connection.backlogLastSyncAt,
      ).toBeGreaterThanOrEqual(fullAt);
      const connectionSyncAt = (full.body as { connection: Summary }).connection
        .lastSyncAt;

      await new Promise((resolve) => setTimeout(resolve, 5));
      const check = await syncOf(server, connectionId, {
        trigger: "auto",
        changedSince: true,
      });

      expect(check.status, JSON.stringify(check.body)).toBe(200);
      expect(check.body).toMatchObject({
        mode: "backlog",
        items: [{ externalId: "ENG-1" }, { externalId: "ENG-2" }],
      });
      const summary = (check.body as { connection: Summary }).connection;
      expect(summary.backlogLastSyncAt).toBeGreaterThan(fullAt);
      expect(summary.backlogLastFullSyncAt).toBe(fullAt);
      // Pull requests and teams time their syncs from the connection's.
      expect(summary.lastSyncAt).toBe(connectionSyncAt);
      // From the tracker's time at the full sync's start, less five minutes
      // for items changed while it ran.
      const watermark = summary.backlogTrackerWatermark!;
      expect(Math.abs(watermark - fullAt)).toBeLessThan(2_000);
      expect(syncOptionsSeen(seen)).toEqual([
        undefined,
        { changedSince: new Date(watermark - 5 * 60_000).toISOString() },
      ]);
    });

    it("names no context items with a check, whose answer leaves out the unchanged candidates (#369)", async () => {
      // Every item is a child of ENG-0, which the plugin sends as context.
      const withParent = PLUGIN_SOURCE.replace(
        "depth: 0,\n    })),\n",
        'depth: 1,\n      parentSourceId: "10000",\n    })),\n    contextItems: [{ sourceId: "10000", externalId: "ENG-0", title: "Epic", workItemType: "Epic" }],\n',
      );
      expect(withParent).not.toBe(PLUGIN_SOURCE);
      const { server, service } = await setup(
        withParent,
        CHANGED_SINCE_MANIFEST,
      );
      const saved = await saveConnection(server, service.baseUrl);
      const connectionId = (saved.body as { connection: { id: string } })
        .connection.id;

      const full = await syncOf(server, connectionId, { trigger: "auto" });
      const check = await syncOf(server, connectionId, {
        trigger: "auto",
        changedSince: true,
      });

      expect(full.status, JSON.stringify(full.body)).toBe(200);
      expect(full.body).toMatchObject({ contextSourceIds: ["10000"] });
      expect(check.status, JSON.stringify(check.body)).toBe(200);
      // A changed child names its parent, which may be a candidate the
      // check left out because it didn't change.
      expect(check.body).toMatchObject({
        sourceItems: expect.arrayContaining([
          expect.objectContaining({ sourceId: "10000" }),
        ]),
        contextSourceIds: [],
      });
    });

    it("asks in the tracker's time, read from the Date of the full sync's answers", async () => {
      const { server, service, seen } = await setup(
        PLUGIN_SOURCE,
        CHANGED_SINCE_MANIFEST,
      );
      const saved = await saveConnection(server, service.baseUrl);
      const connectionId = (saved.body as { connection: { id: string } })
        .connection.id;
      // The tracker's clock runs three minutes ahead of this one.
      service.searchHeaders = {
        Date: new Date(Date.now() + 3 * 60_000).toUTCString(),
      };

      const full = await syncOf(server, connectionId, { trigger: "auto" });
      service.searchHeaders = undefined;
      const check = await syncOf(server, connectionId, {
        trigger: "auto",
        changedSince: true,
      });

      expect(check.status, JSON.stringify(check.body)).toBe(200);
      const fullAt = (full.body as { connection: Summary }).connection
        .backlogLastFullSyncAt!;
      const since = Date.parse(
        (syncOptionsSeen(seen)[1] as { changedSince: string }).changedSince,
      );
      expect(Math.abs(since - (fullAt + 3 * 60_000 - 5 * 60_000))).toBeLessThan(
        2_000,
      );
    });

    it.each([
      [
        "the tracker's clock differs from this one by more than five minutes",
        (service: FixtureService) => {
          service.searchHeaders = {
            Date: new Date(Date.now() - 10 * 60_000).toUTCString(),
          };
        },
      ],
      [
        "the tracker's answers carry no time",
        (service: FixtureService) => {
          service.noDate = true;
        },
      ],
    ])("keeps the connection on full syncs when %s", async (_case, skew) => {
      const { server, service, seen } = await setup(
        PLUGIN_SOURCE,
        CHANGED_SINCE_MANIFEST,
      );
      const saved = await saveConnection(server, service.baseUrl);
      const connectionId = (saved.body as { connection: { id: string } })
        .connection.id;
      skew(service);

      const full = await syncOf(server, connectionId, { trigger: "auto" });
      expect(full.status).toBe(200);
      expect(
        (full.body as { connection: Summary }).connection
          .backlogTrackerWatermark,
      ).toBeUndefined();
      const check = await syncOf(server, connectionId, {
        trigger: "auto",
        changedSince: true,
      });

      expect(check.status).toBe(409);
      expect(check.body).toMatchObject({
        error: "A check for changes needs the tracker's time.",
      });
      expect(syncOptionsSeen(seen)).toEqual([undefined]);
    });

    it("refuses a check from a plugin that can't list changes, and one before any full sync", async () => {
      const plain = await setup();
      const savedPlain = await saveConnection(
        plain.server,
        plain.service.baseUrl,
      );
      const plainId = (savedPlain.body as { connection: { id: string } })
        .connection.id;
      await syncOf(plain.server, plainId, { trigger: "auto" });
      const refused = await syncOf(plain.server, plainId, {
        trigger: "auto",
        changedSince: true,
      });
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({
        error: "This plugin can't list only the items that changed.",
      });

      delete (globalThis as { __fixtureJiraSeen?: unknown }).__fixtureJiraSeen;
      const able = await setup(PLUGIN_SOURCE, CHANGED_SINCE_MANIFEST);
      const savedAble = await saveConnection(able.server, able.service.baseUrl);
      const ableId = (savedAble.body as { connection: { id: string } })
        .connection.id;
      const early = await syncOf(able.server, ableId, {
        trigger: "auto",
        changedSince: true,
      });
      expect(early.status).toBe(409);
      expect(early.body).toMatchObject({
        error: "A check for changes needs a full sync first.",
      });
      expect(syncOptionsSeen(able.seen)).toEqual([]);
    });

    it("records a rate-limit answer on the connection, and a full sync without one clears it", async () => {
      const { server, service } = await setup(
        PLUGIN_SOURCE,
        CHANGED_SINCE_MANIFEST,
      );
      const saved = await saveConnection(server, service.baseUrl);
      const connectionId = (saved.body as { connection: { id: string } })
        .connection.id;
      await syncOf(server, connectionId, { trigger: "auto" });

      // Azure DevOps delays a request it throttles and says so.
      service.searchHeaders = { "X-RateLimit-Delay": "2.5" };
      const delayed = await syncOf(server, connectionId, {
        trigger: "auto",
        changedSince: true,
      });
      expect(delayed.status).toBe(200);
      const limitedAt = (delayed.body as { connection: Summary }).connection
        .backlogRateLimitedAt;
      expect(limitedAt).toBeGreaterThan(0);

      // A full sync that meets one keeps the mark.
      const limitedFull = await syncOf(server, connectionId, {
        trigger: "auto",
      });
      expect(limitedFull.status).toBe(200);
      expect(
        (limitedFull.body as { connection: Summary }).connection
          .backlogRateLimitedAt,
      ).toBeGreaterThanOrEqual(limitedAt!);

      // A refused answer with Retry-After fails the sync and keeps the mark,
      // with the time the service takes requests again.
      service.searchHeaders = { "Retry-After": "60" };
      service.searchStatus = 429;
      const before = Date.now();
      const refused = await syncOf(server, connectionId, { trigger: "auto" });
      expect(refused.status).toBe(502);
      const refusedSummary = (refused.body as { connection: Summary })
        .connection;
      expect(refusedSummary.backlogRateLimitedAt).toBeGreaterThanOrEqual(
        limitedAt!,
      );
      expect(refusedSummary.backlogRetryAfterAt).toBeGreaterThanOrEqual(
        before + 60_000,
      );
      expect(refusedSummary.backlogRetryAfterAt).toBeLessThanOrEqual(
        Date.now() + 60_000,
      );

      // GitHub's refusal once its quota is spent names the reset time.
      const resetAt = Math.ceil(Date.now() / 1000) + 600;
      service.searchHeaders = {
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Reset": String(resetAt),
      };
      service.searchStatus = 403;
      const spent = await syncOf(server, connectionId, { trigger: "auto" });
      expect(
        (spent.body as { connection: Summary }).connection.backlogRetryAfterAt,
      ).toBe(resetAt * 1000);

      service.searchHeaders = undefined;
      service.searchStatus = undefined;
      const cleared = await syncOf(server, connectionId, { trigger: "auto" });
      expect(cleared.status).toBe(200);
      const clearedSummary = (cleared.body as { connection: Summary })
        .connection;
      expect(clearedSummary.backlogRateLimitedAt).toBeUndefined();
      expect(clearedSummary.backlogRetryAfterAt).toBeUndefined();
    });

    it("counts the backlog syncs that fail in a row, so the scheduler can back off, and a success resets the count", async () => {
      const { server, service } = await setup(
        PLUGIN_SOURCE,
        CHANGED_SINCE_MANIFEST,
      );
      const saved = await saveConnection(server, service.baseUrl);
      const connectionId = (saved.body as { connection: { id: string } })
        .connection.id;
      await syncOf(server, connectionId, { trigger: "auto" });

      service.failSearch = true;
      const counts = [];
      for (const body of [
        { trigger: "auto" },
        { trigger: "auto", changedSince: true },
        { trigger: "manual" },
      ]) {
        const failed = await syncOf(server, connectionId, body);
        expect(failed.status).toBe(502);
        counts.push(
          (failed.body as { connection: Summary }).connection
            .backlogFailureCount,
        );
      }
      expect(counts).toEqual([1, 2, 3]);

      service.failSearch = false;
      const succeeded = await syncOf(server, connectionId, {
        trigger: "auto",
        changedSince: true,
      });
      expect(succeeded.status).toBe(200);
      expect(
        (succeeded.body as { connection: Summary }).connection
          .backlogFailureCount,
      ).toBeUndefined();
    });
  });

  describe("spec trees (ADR 0036, #1076)", () => {
    const SPEC_TREES = {
      rules: [{ treeTop: true }],
      projects: { "acme/legacy": [] },
    };
    const sync = (
      server: ReturnType<typeof createAppApiServer>,
      connectionId: string,
      body: object,
    ) =>
      dispatchJsonRequest(server, {
        method: "POST",
        path: `/api/plugins/fixture-jira/connections/${connectionId}/sync`,
        body: JSON.stringify(body),
      });
    const syncOptionsSeen = (seen: () => unknown[]) =>
      seen()
        .filter((entry) => (entry as { sync?: unknown }).sync)
        .map((entry) => (entry as { syncOptions?: unknown }).syncOptions);

    it("asks a plugin that fetches spec trees for them on full syncs and refreshes, never on a check", async () => {
      const { server, service, seen } = await setup(PLUGIN_SOURCE, {
        ...MANIFEST,
        capabilities: { connector: { changedSince: {}, specTrees: {} } },
      });
      const saved = await saveConnection(server, service.baseUrl);
      const connectionId = (saved.body as { connection: { id: string } })
        .connection.id;

      const full = await sync(server, connectionId, {
        trigger: "auto",
        specTrees: SPEC_TREES,
      });
      const refresh = await sync(server, connectionId, {
        refresh: true,
        sourceId: "10001",
        specTrees: SPEC_TREES,
      });
      // A check lists only the user's changed items: the trees wait for the
      // next full sync, and the check archives nothing, so none leaves.
      const check = await sync(server, connectionId, {
        trigger: "auto",
        changedSince: true,
        specTrees: SPEC_TREES,
      });

      for (const answer of [full, refresh, check])
        expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      const [fullOptions, refreshOptions, checkOptions] = syncOptionsSeen(seen);
      expect(fullOptions).toEqual({ specTrees: SPEC_TREES });
      expect(refreshOptions).toEqual({
        sourceIds: ["10001"],
        specTrees: SPEC_TREES,
      });
      expect(checkOptions).toEqual({ changedSince: expect.any(String) });
    });

    it("sends no spec trees to a plugin that doesn't declare it fetches them", async () => {
      const { server, service, seen } = await setup();
      const saved = await saveConnection(server, service.baseUrl);
      const connectionId = (saved.body as { connection: { id: string } })
        .connection.id;

      const full = await sync(server, connectionId, {
        trigger: "auto",
        specTrees: SPEC_TREES,
      });

      expect(full.status).toBe(200);
      expect(syncOptionsSeen(seen)).toEqual([undefined]);
    });

    it("refuses spec rules a plugin couldn't read", async () => {
      const { server, service } = await setup();
      const saved = await saveConnection(server, service.baseUrl);
      const connectionId = (saved.body as { connection: { id: string } })
        .connection.id;

      const refused = await sync(server, connectionId, {
        trigger: "auto",
        specTrees: { rules: [{ treeTop: true, showAs: "Spec" }] },
      });

      expect(refused.status).toBe(400);
    });
  });
});
