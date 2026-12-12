// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginsOverview } from "@ajour/shared";
import { cachePluginsOverview } from "@/lib/app-api";
import type { ActiveTimeSyncConnection } from "@/lib/time-sync";
import { useActiveTimeSyncConnections } from "@/lib/use-active-time-sync-connections";

afterEach(cleanup);

/** The overview with Example planner's connection, Time entries on or off. */
function overview(timeEntries: boolean) {
  return {
    pluginsEnabled: true,
    connectionGroups: [
      {
        plugin: {
          id: "example-planner",
          displayName: "Example planner",
          capabilities: { projectSource: {}, timeSync: {} },
        },
        enabled: true,
        inactiveCapabilities: timeEntries ? [] : ["timeSync"],
        connections: [{ id: "planner", label: "Work" }],
      },
    ],
  } as unknown as PluginsOverview;
}

/** Renders the hook, and records the list each render returns. */
function renderConnections() {
  const seen: (readonly ActiveTimeSyncConnection[])[] = [];
  function Connections({ tick }: { tick: number }) {
    seen.push(useActiveTimeSyncConnections());
    return <p>{tick}</p>;
  }
  const view = render(<Connections tick={0} />);
  return {
    seen,
    rerender: (tick: number) => view.rerender(<Connections tick={tick} />),
  };
}

describe("the active time sync connections", () => {
  it("reads the cached overview at once, keeps the same list across renders, and follows the overview", () => {
    cachePluginsOverview(overview(true));

    const { seen, rerender } = renderConnections();
    expect(seen[0]).toEqual([
      {
        pluginId: "example-planner",
        connectionId: "planner",
        label: "Work",
        pluginName: "Example planner",
      },
    ]);

    rerender(1);
    expect(seen.at(-1)).toBe(seen[0]);

    act(() => {
      cachePluginsOverview(overview(false));
    });
    expect(seen.at(-1)).toEqual([]);
  });
});
