import { describe, expect, it } from "vitest";
import type { PluginOverviewGroup } from "@ajour/shared";
import { agentAccessLabel } from "./agent-access-label";

/** A backlog plugin's overview group, with the connector parts given. */
function group(connector: Record<string, unknown>): PluginOverviewGroup {
  const plugin = {
    id: "tracker",
    version: "1.0.0",
    apiVersion: 3 as const,
    displayName: "Tracker",
    iconSvg: "<svg/>",
    entrypoint: "index.js",
    connectionFields: [],
    capabilities: { connector },
  };
  return { plugin, enabled: true, connections: [] } as PluginOverviewGroup;
}

const all = {
  comments: {},
  description: { write: true },
  settle: true,
  title: { write: true },
};

describe("the connection row's Agent access line", () => {
  it.each([
    [
      all,
      "readWrite",
      "Agents read and write comments and descriptions, and change items",
    ],
    [
      { comments: {}, settle: true },
      "readWrite",
      "Agents read and write comments, and change items",
    ],
    [{ comments: {} }, "readWrite", "Agents read and write comments"],
    [{ settle: true }, "readWrite", "Agents change items"],
    [
      { description: { write: true } },
      "readWrite",
      "Agents change descriptions",
    ],
    [
      { comments: {}, description: { write: true } },
      "readWrite",
      "Agents read and write comments and descriptions",
    ],
    [
      { description: { write: true }, settle: true },
      "readWrite",
      "Agents change descriptions and items",
    ],
    [all, "read", "Agents read comments"],
    [{ settle: true }, "read", null],
    [all, "none", null],
  ] as const)(
    "names what agents may do for %o with %s",
    (connector, agentAccess, label) => {
      expect(agentAccessLabel(group(connector), { agentAccess })).toBe(label);
    },
  );
});
