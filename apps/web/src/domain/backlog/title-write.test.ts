import type { PluginsOverview } from "@ajour/shared";
import { describe, expect, it } from "vitest";
import {
  titleFollowsSource,
  titleWriteLimitOf,
} from "@/domain/backlog/title-write";

function overview(connector: object, inactive = false): PluginsOverview {
  const plugin = { id: "azure_devops", capabilities: { connector } };
  return {
    pluginsEnabled: true,
    plugins: [plugin],
    connectionGroups: [
      {
        plugin,
        enabled: true,
        inactiveCapabilities: inactive ? ["connector"] : undefined,
        connections: [{ id: "conn-1" }],
      },
    ],
  } as unknown as PluginsOverview;
}

const item = {
  source: "azure_devops",
  sourceId: "42",
  sourceConnectionId: "conn-1",
};
const writes = { settle: true, title: { write: true } };

describe("title writes (#1094)", () => {
  it("follows the source for a synced item only", () => {
    expect(titleFollowsSource(item)).toBe(true);
    expect(titleFollowsSource({ ...item, source: "manual" })).toBe(false);
    expect(titleFollowsSource({ ...item, sourceId: undefined })).toBe(false);
  });

  it("writes up to 240 characters, or the plugin's lower limit", () => {
    expect(titleWriteLimitOf(item, overview(writes))).toBe(240);
    expect(
      titleWriteLimitOf(
        item,
        overview({ settle: true, title: { write: true, maxLength: 1000 } }),
      ),
    ).toBe(240);
    expect(
      titleWriteLimitOf(
        item,
        overview({ settle: true, title: { write: true, maxLength: 80 } }),
      ),
    ).toBe(80);
  });

  it("writes none without the flag or settle, a gone connection, an inactive backlog or no overview", () => {
    expect(titleWriteLimitOf(item, overview({ settle: true }))).toBeUndefined();
    expect(
      titleWriteLimitOf(item, overview({ settle: true, title: {} })),
    ).toBeUndefined();
    expect(
      titleWriteLimitOf(item, overview({ title: { write: true } })),
    ).toBeUndefined();
    expect(
      titleWriteLimitOf(
        { ...item, sourceConnectionId: "conn-2" },
        overview(writes),
      ),
    ).toBeUndefined();
    expect(titleWriteLimitOf(item, overview(writes, true))).toBeUndefined();
    expect(titleWriteLimitOf(item, undefined)).toBeUndefined();
  });
});
