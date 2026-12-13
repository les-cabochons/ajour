// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginsOverview } from "@ajour/shared";
import type { ProcessReading } from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";

const KEY = "ajour.needs-you-since";

/** A reading whose items with the user are `ids`. */
function readingWith(...ids: string[]): ProcessReading {
  const items = ids.map((_id) => ({ _id }) as LocalWorkItem);
  return { needsYou: () => items } as unknown as ProcessReading;
}

/** Fresh modules, so the handoff list and the overview start unknown. */
async function load() {
  vi.resetModules();
  const [{ useRecordNeedsYou }, appApi, handoffs, since] = await Promise.all([
    import("./use-process-reading"),
    import("@/lib/app-api"),
    import("@/lib/handoffs"),
    import("@/lib/needs-you-since"),
  ]);
  return { useRecordNeedsYou, appApi, handoffs, since };
}

describe("recording when items started waiting on the user", () => {
  beforeEach(() => {
    // jsdom under some Node versions has no localStorage of its own.
    const values = new Map([[KEY, JSON.stringify({ spec: 1000 })]]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("waits for the handoff list, which can put a spec with the user", async () => {
    const { useRecordNeedsYou, appApi, handoffs, since } = await load();
    appApi.cachePluginsOverview({} as PluginsOverview);

    // Before the bridge's first handoff snapshot, the spec a handoff
    // waits on doesn't read as with the user yet.
    const { rerender } = renderHook(
      ({ process }) => useRecordNeedsYou(process),
      { initialProps: { process: readingWith() } },
    );
    expect(since.getWaitingSince()).toEqual({ spec: 1000 });

    handoffs.setHandoffs([]);
    rerender({ process: readingWith("spec") });
    expect(since.getWaitingSince()).toEqual({ spec: 1000 });
  });

  it("waits for the plugins overview too", async () => {
    const { useRecordNeedsYou, handoffs, since } = await load();
    handoffs.setHandoffs([]);

    renderHook(() => useRecordNeedsYou(readingWith()));

    expect(since.getWaitingSince()).toEqual({ spec: 1000 });
  });

  it("records once both are known", async () => {
    const { useRecordNeedsYou, appApi, handoffs, since } = await load();
    appApi.cachePluginsOverview({} as PluginsOverview);
    handoffs.setHandoffs([]);

    renderHook(() => useRecordNeedsYou(readingWith("other"), true));

    expect(Object.keys(since.getWaitingSince())).toEqual(["other"]);
  });
});
