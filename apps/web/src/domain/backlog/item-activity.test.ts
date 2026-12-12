import type {
  BacklogActivityChange,
  BacklogItemActivityResult,
  PluginsOverview,
} from "@ajour/shared";
import { describe, expect, it } from "vitest";
import {
  activityAuthor,
  activitySourceOf,
  describeActivityChange,
  MCP_WRITE_MATCH_MS,
  readItemActivity,
} from "@/domain/backlog/item-activity";

/*
 * The peek's Activity (#1086): the tracker's record of an item's state and
 * assignee changes, with the ones Ajour's MCP server wrote marked from
 * Ajour's own record, since the tracker names the user whose credentials
 * the agent wrote with.
 */

const me = { id: "me", displayName: "Me" };
const ana = { id: "ana", displayName: "Ana" };
const at = (iso: string) => Date.parse(iso);

function answer(
  ...changes: BacklogActivityChange[]
): BacklogItemActivityResult {
  return { viewer: me, changes };
}

const moved: BacklogActivityChange = {
  id: "7",
  kind: "state",
  at: "2026-12-12T10:00:30Z",
  actor: me,
  from: "Active",
  to: "Resolved",
};

describe("which changes came through Ajour's MCP server", () => {
  it("marks the user's change that an MCP write of the same field made, with its agent", () => {
    const rows = readItemActivity(answer(moved), [
      {
        changes: ["state"],
        at: at("2026-12-12T10:00:00Z"),
        client: "Claude Code",
      },
    ]);

    expect(rows).toEqual([
      { change: moved, viaMcp: { client: "Claude Code" } },
    ]);
  });

  it("leaves someone else's change, another field's, and one out of the write's time unmarked", () => {
    const write = {
      changes: ["state"],
      at: at("2026-12-12T10:00:00Z"),
      client: "Claude Code",
    };

    expect(readItemActivity(answer({ ...moved, actor: ana }), [write])).toEqual(
      [{ change: { ...moved, actor: ana } }],
    );
    expect(
      readItemActivity(answer({ ...moved, kind: "assignee" }), [write]),
    ).toEqual([{ change: { ...moved, kind: "assignee" } }]);
    expect(
      readItemActivity(answer(moved), [
        { ...write, at: at(moved.at) - MCP_WRITE_MATCH_MS - 1 },
      ]),
    ).toEqual([{ change: moved }]);
    expect(
      readItemActivity(answer(moved), [{ ...write, changes: ["comment"] }]),
    ).toEqual([{ change: moved }]);
  });

  it("gives each write the nearest change only", () => {
    const earlier = { ...moved, id: "6", at: "2026-12-12T09:59:00Z" };
    const rows = readItemActivity(answer(moved, earlier), [
      { changes: ["state"], at: at("2026-12-12T10:00:20Z"), client: "Codex" },
    ]);

    expect(rows).toEqual([
      { change: moved, viaMcp: { client: "Codex" } },
      { change: earlier },
    ]);
  });

  it("marks every change the tracker recorded for one write at the same moment", () => {
    // GitHub records a reassignment as Unassigned then Assigned, at once.
    const unassigned: BacklogActivityChange = {
      id: "9",
      kind: "assignee",
      at: "2026-12-12T10:00:30Z",
      actor: me,
      from: "Ana",
    };
    const assigned = { ...unassigned, id: "10", from: undefined, to: "Bo" };
    const anaEarlier = { ...unassigned, id: "8", at: "2026-12-12T10:00:00Z" };
    const rows = readItemActivity(answer(assigned, unassigned, anaEarlier), [
      {
        changes: ["assignee"],
        at: at("2026-12-12T10:00:31Z"),
        client: "Codex",
      },
    ]);

    expect(rows.map((row) => row.viaMcp?.client)).toEqual([
      "Codex",
      "Codex",
      undefined,
    ]);
  });

  it("marks one change per field of a write that changed both", () => {
    const assigned = { ...moved, id: "8", kind: "assignee" as const, to: "Me" };
    const rows = readItemActivity(answer(assigned, moved), [
      {
        changes: ["state", "assignee"],
        at: at("2026-12-12T10:00:10Z"),
        client: "Codex",
      },
    ]);

    expect(rows.map((row) => row.viaMcp?.client)).toEqual(["Codex", "Codex"]);
  });

  it("matches on time and field alone when the tracker names no viewer or no author", () => {
    const write = {
      changes: ["state"],
      at: at("2026-12-12T10:00:00Z"),
      client: "Codex",
    };

    expect(
      readItemActivity({ changes: [{ ...moved, actor: ana }] }, [write])[0]
        ?.viaMcp,
    ).toEqual({ client: "Codex" });
    expect(
      readItemActivity(answer({ ...moved, actor: undefined }), [write])[0]
        ?.viaMcp,
    ).toEqual({ client: "Codex" });
  });
});

describe("how a change reads", () => {
  it.each([
    [{ kind: "created" }, "Created"],
    [
      { kind: "state", from: "Active", to: "Resolved" },
      "Moved from Active to Resolved",
    ],
    [{ kind: "state", to: "Open" }, "Moved to Open"],
    [{ kind: "assignee", to: "Ana" }, "Assigned to Ana"],
    [{ kind: "assignee", from: "Ana", to: "Bo" }, "Reassigned from Ana to Bo"],
    [{ kind: "assignee", from: "Ana" }, "Unassigned Ana"],
  ] as const)("%j reads %j", (change, text) => {
    expect(describeActivityChange({ id: "1", at: moved.at, ...change })).toBe(
      text,
    );
  });

  it("names the agent for an MCP change, else who made it in the tracker", () => {
    expect(activityAuthor({ change: moved, viaMcp: { client: "Codex" } })).toBe(
      "Codex via Ajour MCP",
    );
    expect(activityAuthor({ change: { ...moved, actor: ana } })).toBe("Ana");
    expect(activityAuthor({ change: { ...moved, actor: undefined } })).toBe(
      undefined,
    );
  });
});

describe("which items have Activity", () => {
  const plugin = {
    id: "github",
    capabilities: { connector: { activity: {} } },
  };
  const overview = (connector: Record<string, unknown> = { activity: {} }) =>
    ({
      pluginsEnabled: true,
      plugins: [],
      connectionGroups: [
        {
          plugin: { ...plugin, capabilities: { connector } },
          enabled: true,
          connections: [{ id: "github-1", access: [] }],
        },
      ],
    }) as unknown as PluginsOverview;
  const issue = {
    source: "github",
    sourceId: "https://github.com/acme/api/issues/7",
    sourceConnectionId: "github-1",
  };

  it("a synced item whose plugin reads activity", () => {
    expect(activitySourceOf(issue, overview())).toEqual({
      pluginId: "github",
      connectionId: "github-1",
      sourceId: issue.sourceId,
    });
  });

  it("not a manual item, one whose plugin doesn't read it, or one whose connection is gone", () => {
    expect(
      activitySourceOf({ ...issue, source: "manual" }, overview()),
    ).toBeUndefined();
    expect(activitySourceOf(issue, overview({}))).toBeUndefined();
    expect(
      activitySourceOf({ ...issue, sourceConnectionId: "gone" }, overview()),
    ).toBeUndefined();
    expect(activitySourceOf(issue, undefined)).toBeUndefined();
  });
});
