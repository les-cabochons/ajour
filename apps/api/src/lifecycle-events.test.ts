import { ProcessBroker } from "./process-broker.ts";
import { AppApiStorage } from "./storage.ts";
import { STATE_VERSION } from "./state-migrations.ts";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AjourEvent } from "../../../packages/wide-events/catalog.ts";
import { createRecordingSink } from "../../../packages/wide-events/sinks.ts";
import { startAppApiServer, stopAppApiServer } from "./server.ts";
import {
  TEST_WINDOW_ORIGIN,
  windowServerOptions,
  windowTokenHeader,
} from "./test-support/window-token.ts";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function tempRoot() {
  const root = await mkdtemp(path.join(os.tmpdir(), "ajour-lifecycle-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function start(
  root: string,
  options: Parameters<typeof startAppApiServer>[0] = {},
) {
  const sink = createRecordingSink<AjourEvent>();
  const server = await startAppApiServer({
    port: 0,
    statePath: path.join(root, "state.json"),
    installedPluginDirectory: path.join(root, "installed"),
    allowDevelopmentPlugins: false,
    projectDataShapePluginDirectories: [],
    ...windowServerOptions,
    eventSink: sink,
    ...options,
  });
  let stopped = false;
  cleanups.push(async () => {
    if (!stopped) await stopAppApiServer(server);
  });
  return {
    server,
    port: (server.address() as AddressInfo).port,
    events: sink.events,
    stop: async () => {
      stopped = true;
      await stopAppApiServer(server);
    },
  };
}

const named = (events: AjourEvent[], name: string) =>
  events.filter((event) => event.name === name);

describe("local API lifecycle events", () => {
  it("records the start with its port and how long listening took", async () => {
    const { events, port } = await start(await tempRoot());

    expect(named(events, "api.start")).toEqual([
      expect.objectContaining({
        kind: "lifecycle",
        trigger: "boot",
        outcome: "ok",
        api: { port, listen_ms: expect.any(Number) },
      }),
    ]);
  });

  it("records a start that fails because the port is in use", async () => {
    const root = await tempRoot();
    const { port } = await start(root);
    const sink = createRecordingSink<AjourEvent>();

    await expect(
      startAppApiServer({
        port,
        statePath: path.join(root, "other.json"),
        installedPluginDirectory: path.join(root, "installed"),
        projectDataShapePluginDirectories: [],
        eventSink: sink,
      }),
    ).rejects.toThrow();

    expect(named(sink.events, "api.start")).toEqual([
      expect.objectContaining({
        outcome: "error",
        outcome_reason: "port_in_use",
        api: expect.objectContaining({ port }),
        error: expect.objectContaining({ code: "EADDRINUSE" }),
      }),
    ]);
  });

  it("records the stop with the time each phase took", async () => {
    const { events, port, stop } = await start(await tempRoot());

    await stop();

    expect(named(events, "api.stop")).toEqual([
      expect.objectContaining({
        kind: "lifecycle",
        outcome: "ok",
        api: {
          port,
          agent_runner_ms: expect.any(Number),
          // Ajour's Chrome window closes after the agent runner (ADR 0032).
          browser_ms: expect.any(Number),
          drain_ms: expect.any(Number),
          plugins_ms: expect.any(Number),
          close_ms: expect.any(Number),
          plugin_operations_running: 0,
        },
      }),
    ]);
  });

  it("records the first state load, with the versions it migrated between", async () => {
    const root = await tempRoot();
    await writeFile(
      path.join(root, "state.json"),
      JSON.stringify({ version: 2, stagedImports: [] }),
    );
    const { events, port } = await start(root);

    await fetch(`http://127.0.0.1:${port}/api/plugins`, {
      headers: { ...windowTokenHeader, Origin: TEST_WINDOW_ORIGIN },
    });
    await fetch(`http://127.0.0.1:${port}/api/plugins`, {
      headers: { ...windowTokenHeader, Origin: TEST_WINDOW_ORIGIN },
    });

    const loads = named(events, "storage.load");
    expect(loads).toEqual([
      expect.objectContaining({
        kind: "lifecycle",
        outcome: "ok",
        storage: {
          found: true,
          bytes: expect.any(Number),
          version_from: 2,
          version_to: STATE_VERSION,
        },
      }),
    ]);
    const request = events.find((event) => event.name === "plugin.list");
    expect(loads[0]).toMatchObject({ trace_id: request?.trace_id });
  });

  it("records a corrupt state file as an unreadable load, without its text", async () => {
    const root = await tempRoot();
    await writeFile(
      path.join(root, "state.json"),
      '{"connections": [{"config": {"token": "tok_state_canary_7d"}}',
    );
    const { events, port } = await start(root);

    const response = await fetch(`http://127.0.0.1:${port}/api/plugins`, {
      headers: { ...windowTokenHeader, Origin: TEST_WINDOW_ORIGIN },
    });

    expect(response.status).toBe(400);
    expect(named(events, "storage.load")).toEqual([
      expect.objectContaining({
        outcome: "error",
        outcome_reason: "unreadable",
        storage: expect.objectContaining({ found: true, unreadable: true }),
        error: expect.objectContaining({
          type: "StateFileError",
          code: "unreadable",
        }),
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain("tok_state_canary_7d");
  });

  it("keeps a corrupt state file's text out of the request that read it, and its answer", async () => {
    const root = await tempRoot();
    // The parser quotes the start of a file like this one in its message.
    await writeFile(path.join(root, "state.json"), "CANARY_SECRET_TOKEN");
    const { events, port } = await start(root);

    const response = await fetch(`http://127.0.0.1:${port}/api/plugins`, {
      headers: { ...windowTokenHeader, Origin: TEST_WINDOW_ORIGIN },
    });
    const body = await response.text();

    expect(response.status).toBe(400);
    const request = events.find((event) => event.name === "plugin.list");
    expect(request).toMatchObject({
      outcome: "error",
      error: {
        type: "StateFileError",
        code: "unreadable",
        message: "The state file can't be read.",
      },
    });
    expect(JSON.stringify(events)).not.toContain("CANARY");
    expect(body).not.toContain("CANARY");
  });

  it("loads the defaults from a state file that holds null", async () => {
    const root = await tempRoot();
    await writeFile(path.join(root, "state.json"), "null");
    const { events, port } = await start(root);

    const response = await fetch(`http://127.0.0.1:${port}/api/plugins`, {
      headers: { ...windowTokenHeader, Origin: TEST_WINDOW_ORIGIN },
    });

    expect(response.status).toBe(200);
    expect(named(events, "storage.load")).toEqual([
      expect.objectContaining({
        outcome: "ok",
        storage: expect.objectContaining({
          found: true,
          version_to: STATE_VERSION,
        }),
      }),
    ]);
  });

  it.each([
    ["a string root", JSON.stringify("Lunch with Ana")],
    ["a number root", "4242424242"],
    ["an array root", JSON.stringify(["Lunch with Ana"])],
    [
      "a nested number",
      JSON.stringify({ connections: [], dismissedImportKeys: 4242424242 }),
    ],
    [
      "a nested value migration chokes on",
      JSON.stringify({ stagedImports: { note: "Lunch with Ana" } }),
    ],
  ])(
    "records a state file with %s as unreadable, without its text",
    async (_, contents) => {
      const root = await tempRoot();
      await writeFile(path.join(root, "state.json"), contents);
      const { events, port } = await start(root);

      const response = await fetch(`http://127.0.0.1:${port}/api/plugins`, {
        headers: { ...windowTokenHeader, Origin: TEST_WINDOW_ORIGIN },
      });
      const body = await response.text();

      expect(response.status).toBe(400);
      expect(named(events, "storage.load")).toEqual([
        expect.objectContaining({
          outcome: "error",
          outcome_reason: "unreadable",
          storage: expect.objectContaining({ found: true, unreadable: true }),
          error: {
            type: "StateFileError",
            code: "unreadable",
            message: "The state file can't be read.",
          },
        }),
      ]);
      expect(
        events.find((event) => event.name === "plugin.list")?.error,
      ).toEqual({
        type: "StateFileError",
        code: "unreadable",
        message: "The state file can't be read.",
      });
      expect(JSON.stringify(events)).not.toContain("Ana");
      expect(JSON.stringify(events)).not.toContain("4242424242");
      expect(body).not.toContain("Ana");
    },
  );
});

/** What Node does before it handles a crash: tell the monitor listeners. */
function emitCrash(error: Error, origin: string) {
  (process as NodeJS.EventEmitter).emit(
    "uncaughtExceptionMonitor",
    error,
    origin,
  );
}

describe("local API crash events", () => {
  it("records an uncaught exception and an unhandled rejection, scrubbed", async () => {
    const root = await tempRoot();
    const { events } = await start(root, { reportProcessCrashes: true });

    emitCrash(
      new TypeError(`Cannot read ${path.join(root, "secret-file.txt")}`),
      "uncaughtException",
    );
    emitCrash(
      new Error("Rejected at https://example.com/private?token=abc"),
      "unhandledRejection",
    );

    expect(named(events, "app.error")).toEqual([
      expect.objectContaining({
        kind: "crash",
        outcome: "error",
        crash: { origin: "uncaught_exception", handled_by: "none" },
        error: expect.objectContaining({
          type: "TypeError",
          message: `Cannot read [user data]${path.sep}secret-file.txt`,
        }),
      }),
      expect.objectContaining({
        crash: { origin: "unhandled_rejection", handled_by: "none" },
        error: expect.objectContaining({ message: "Rejected at [url]" }),
      }),
    ]);
  });

  it("watches no process crashes unless asked, and stops watching at stop", async () => {
    const quiet = await start(await tempRoot());
    const watching = await start(await tempRoot(), {
      reportProcessCrashes: true,
    });
    await watching.stop();

    emitCrash(new Error("After stop"), "uncaughtException");

    expect(named(quiet.events, "app.error")).toEqual([]);
    expect(named(watching.events, "app.error")).toEqual([]);
  });
});

it("Given broker shutdown still settling, API waits before flushing and waits for the flush", async () => {
  const { stop } = await start(await tempRoot());
  let releaseBroker!: () => void, releaseWrite!: () => void;
  const brokerGate = new Promise<void>((r) => (releaseBroker = r));
  const writeGate = new Promise<void>((r) => (releaseWrite = r));
  const shutdown = vi
    .spyOn(ProcessBroker.prototype, "shutdown")
    .mockImplementation(() => brokerGate);
  const flush = vi
    .spyOn(AppApiStorage.prototype, "flushBrokerActivity")
    .mockImplementation(() => writeGate);
  let done = false;
  const stopping = stop().then(() => {
    done = true;
  });
  try {
    await vi.waitFor(() => expect(shutdown).toHaveBeenCalled());
    expect(flush).not.toHaveBeenCalled();
    releaseBroker();
    await vi.waitFor(() => expect(flush).toHaveBeenCalled());
    expect(done).toBe(false);
  } finally {
    releaseBroker();
    releaseWrite();
    await stopping;
    shutdown.mockRestore();
    flush.mockRestore();
  }
});
