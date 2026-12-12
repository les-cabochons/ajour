import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MCP_WRITE_MAX_AGE_MS,
  MCP_WRITES_PER_ITEM,
  MCP_WRITES_STORAGE_KEY,
  mcpWritesOf,
  recordMcpWrite,
  type McpWrite,
} from "@/lib/mcp-writes";

function installStorage() {
  const storage = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
    },
  });
}

const write = (itemId: string, at: number): McpWrite => ({
  itemId,
  pluginId: "azure_devops",
  connectionId: "ado-1",
  sourceId: `src-${itemId}`,
  changes: ["state"],
  client: "Claude Code",
  at,
});

describe("Ajour's record of its MCP writes", () => {
  beforeEach(() => {
    installStorage();
    // The clock starts at the first write's time, so nothing has aged yet.
    vi.useFakeTimers({ now: 0 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("lists an item's writes newest first, and no other item's", () => {
    recordMcpWrite(write("a", 1_000));
    recordMcpWrite({ ...write("a", 3_000), changes: ["comment"] });
    recordMcpWrite(write("b", 2_000));

    expect(mcpWritesOf("a").map((entry) => [entry.at, entry.changes])).toEqual([
      [3_000, ["comment"]],
      [1_000, ["state"]],
    ]);
  });

  it("keeps what a write set and the tracker's revision for it, and drops a stored write whose values are malformed", () => {
    const set: McpWrite = {
      ...write("a", 1_000),
      changes: ["state", "assignee"],
      values: {
        state: { from: "Active", to: "Resolved" },
        assignee: { from: null, to: "Ana" },
      },
      revision: "7",
    };
    recordMcpWrite(set);

    expect(mcpWritesOf("a")).toEqual([set]);

    window.localStorage.setItem(
      MCP_WRITES_STORAGE_KEY,
      JSON.stringify([
        { ...set, values: { state: { to: 3 } } },
        { ...set, revision: 7 },
      ]),
    );
    expect(mcpWritesOf("a")).toEqual([]);
  });

  it("keeps the newest writes of each item, up to its limit", () => {
    for (let at = 1; at <= MCP_WRITES_PER_ITEM + 5; at += 1) {
      recordMcpWrite(write("a", at));
    }
    recordMcpWrite(write("b", 1));

    const kept = mcpWritesOf("a");
    expect(kept).toHaveLength(MCP_WRITES_PER_ITEM);
    expect(kept.at(-1)?.at).toBe(6);
    expect(mcpWritesOf("b")).toHaveLength(1);
  });

  it("forgets writes older than its age limit", () => {
    recordMcpWrite(write("a", 1_000));
    recordMcpWrite(write("b", 1_000 + MCP_WRITE_MAX_AGE_MS + 1));

    expect(mcpWritesOf("a")).toEqual([]);
    expect(mcpWritesOf("b")).toHaveLength(1);
  });

  it("forgets writes past their age when read, with no newer write since", () => {
    vi.setSystemTime(1_000);
    recordMcpWrite(write("a", 1_000));
    vi.setSystemTime(1_000 + MCP_WRITE_MAX_AGE_MS + 1);

    expect(mcpWritesOf("a")).toEqual([]);
    expect(window.localStorage.getItem(MCP_WRITES_STORAGE_KEY)).toBe("[]");
  });
});
