import { webcrypto } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AjourEvent } from "@ajour/wide-events/catalog.ts";

/*
 * The process profiles each connection turns on (#1074), in the local
 * data: none at first, and they come back after a restart.
 */

const STORAGE_KEY = "ajour.local-state.v2";

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("crypto", {
    getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
    randomUUID: () => `uuid-${Math.random().toString(16).slice(2)}`,
  });
  const storage = new Map<string, string>();
  const localStorage = {
    get length() {
      return storage.size;
    },
    key: (index: number) => [...storage.keys()][index] ?? null,
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
    clear: () => storage.clear(),
  };
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
    localStorage,
    sessionStorage: localStorage,
  });
});

// Each test loads the local store afresh, which takes seconds on a busy
// machine running the whole suite.
describe("process settings in the local data", { timeout: 20_000 }, () => {
  it("turns no profile on at first", async () => {
    const { localStore } = await import("./local-store");
    expect(localStore.snapshot().processProfiles).toBeUndefined();
  });

  it("keeps a connection's turned-on profiles after a restart", async () => {
    const { localStore } = await import("./local-store");
    localStore.setProcessSettings("github-1", {
      profileIds: ["wayfinder", "matt-pocock-skills"],
      projects: { "acme/site": [] },
    });
    localStore.setProcessSettings("github-2", { profileIds: ["wayfinder"] });

    vi.resetModules();
    const reloaded = (await import("./local-store")).localStore;
    expect(reloaded.snapshot().processProfiles).toEqual({
      "github-1": {
        profileIds: ["wayfinder", "matt-pocock-skills"],
        projects: { "acme/site": [] },
      },
      "github-2": { profileIds: ["wayfinder"] },
    });
  });

  it("forgets a connection once nothing is on", async () => {
    const { localStore } = await import("./local-store");
    localStore.setProcessSettings("github-1", { profileIds: ["wayfinder"] });
    localStore.setProcessSettings("github-1", undefined);
    expect(localStore.snapshot().processProfiles).toBeUndefined();
  });

  it("reads stored settings it can, and drops the rest", async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        processProfiles: {
          "github-1": { profileIds: ["wayfinder", 4] },
          "github-2": "nonsense",
        },
      }),
    );
    const { localStore } = await import("./local-store");
    expect(localStore.snapshot().processProfiles).toEqual({
      "github-1": { profileIds: ["wayfinder"] },
    });
  });

  it("keeps the user's edited copy of a profile after a restart", async () => {
    const { localStore } = await import("./local-store");
    const { copyProfile } = await import("@/domain/backlog/process-profiles");
    const wayfinder = {
      id: "wayfinder",
      name: "Wayfinder",
      spec: { labels: ["wayfinder:map"] },
      with: [],
    };
    const { settings } = copyProfile(
      { profileIds: ["wayfinder"] },
      [wayfinder],
      "wayfinder",
    );
    const edited = {
      ...settings,
      copies: settings.copies!.map((copy) => ({
        ...copy,
        profile: { ...copy.profile, name: "Our Wayfinder" },
      })),
    };
    localStore.setProcessSettings("github-1", edited);

    vi.resetModules();
    const reloaded = (await import("./local-store")).localStore;
    expect(reloaded.snapshot().processProfiles).toEqual({
      "github-1": edited,
    });
  });

  it("counts the connection's profiles, overrides and copies on its event", async () => {
    const { createRecordingSink } = await import("@ajour/wide-events/sinks.ts");
    const sink = createRecordingSink<AjourEvent>();
    const { replaceEventSink } = await import("@/lib/wide-events");
    replaceEventSink(sink);
    const { localStore } = await import("./local-store");
    const { copyProfile } = await import("@/domain/backlog/process-profiles");
    const wayfinder = {
      id: "wayfinder",
      name: "Wayfinder",
      spec: { labels: ["wayfinder:map"] },
      with: [],
    };
    const { settings } = copyProfile(
      { profileIds: ["wayfinder", "other"], projects: { "acme/site": [] } },
      [wayfinder],
      "wayfinder",
    );
    sink.events.length = 0;

    localStore.setProcessSettings("github-1", settings);

    expect(sink.events).toMatchObject([
      {
        name: "backlog.process_profiles_update",
        kind: "command",
        outcome: "ok",
        connection: { id: "github-1" },
        backlog: {
          process_profile_count: 2,
          process_override_count: 1,
          process_copy_count: 1,
        },
      },
    ]);
  });
});
