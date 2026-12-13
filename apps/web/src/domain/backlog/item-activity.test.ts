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
  type ActivityMcpWrite,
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
  const write = (
    overrides: Partial<ActivityMcpWrite> = {},
  ): ActivityMcpWrite => ({
    changes: ["state"],
    values: { state: { from: "Active", to: "Resolved" } },
    at: at("2026-12-12T10:00:00Z"),
    client: "Claude Code",
    ...overrides,
  });

  it("marks the user's change that an MCP write of the same field and value made, with its agent", () => {
    const rows = readItemActivity(answer(moved), [write()]);

    expect(rows).toEqual([
      { change: moved, viaMcp: { client: "Claude Code" } },
    ]);
  });

  it("leaves someone else's change, another field's, another value's, and one out of the write's time unmarked", () => {
    expect(
      readItemActivity(answer({ ...moved, actor: ana }), [write()]),
    ).toEqual([{ change: { ...moved, actor: ana } }]);
    expect(
      readItemActivity(answer({ ...moved, kind: "assignee" }), [write()]),
    ).toEqual([{ change: { ...moved, kind: "assignee" } }]);
    expect(
      readItemActivity(answer({ ...moved, to: "Closed" }), [write()]),
    ).toEqual([{ change: { ...moved, to: "Closed" } }]);
    expect(
      readItemActivity(answer({ ...moved, from: "New" }), [write()]),
    ).toEqual([{ change: { ...moved, from: "New" } }]);
    expect(
      readItemActivity(answer(moved), [
        write({ at: at(moved.at) - MCP_WRITE_MATCH_MS - 1 }),
      ]),
    ).toEqual([{ change: moved }]);
    expect(
      readItemActivity(answer(moved), [write({ changes: ["comment"] })]),
    ).toEqual([{ change: moved }]);
  });

  it("marks nothing for a write whose values Ajour didn't record", () => {
    expect(
      readItemActivity(answer(moved), [write({ values: undefined })]),
    ).toEqual([{ change: moved }]);
  });

  it("doesn't give the agent a manual change that came between its write and Ajour's record of it", () => {
    // The agent moves New to Active at 10:00:00, the user moves it back at
    // 10:00:03, and Ajour records the agent's write when the tracker answers
    // at 10:00:04.
    const agents: BacklogActivityChange = {
      ...moved,
      id: "6",
      at: "2026-12-12T10:00:00Z",
      from: "New",
      to: "Active",
    };
    const users = {
      ...agents,
      id: "7",
      at: "2026-12-12T10:00:03Z",
      from: "Active",
      to: "New",
    };
    const rows = readItemActivity(answer(users, agents), [
      write({
        values: { state: { from: "New", to: "Active" } },
        at: at("2026-12-12T10:00:04Z"),
        client: "Codex",
      }),
    ]);

    expect(rows).toEqual([
      { change: users },
      { change: agents, viaMcp: { client: "Codex" } },
    ]);
  });

  it("doesn't give the agent a later manual change when Ajour's clock runs fast", () => {
    // Ajour's clock is 80 seconds ahead of the tracker's.
    const agents: BacklogActivityChange = {
      ...moved,
      id: "6",
      at: "2026-12-12T10:00:00Z",
      from: "New",
      to: "Active",
    };
    const users = {
      ...agents,
      id: "7",
      at: "2026-12-12T10:01:00Z",
      from: "Active",
      to: "Resolved",
    };
    const rows = readItemActivity(answer(users, agents), [
      write({
        values: { state: { from: "New", to: "Active" } },
        at: at("2026-12-12T10:01:20Z"),
        client: "Codex",
      }),
    ]);

    expect(rows.map((row) => row.viaMcp?.client)).toEqual([undefined, "Codex"]);
  });

  it("marks none when more than one change could be the write's", () => {
    // The agent moved New to Active, and so did the user, a moment later.
    const agents: BacklogActivityChange = {
      ...moved,
      id: "6",
      at: "2026-12-12T10:00:00Z",
      from: "New",
      to: "Active",
    };
    const back = {
      ...agents,
      id: "7",
      at: "2026-12-12T10:00:20Z",
      from: "Active",
      to: "New",
    };
    const again = { ...agents, id: "8", at: "2026-12-12T10:00:40Z" };
    const rows = readItemActivity(answer(again, back, agents), [
      write({
        values: { state: { from: "New", to: "Active" } },
        at: at("2026-12-12T10:00:30Z"),
        client: "Codex",
      }),
    ]);

    expect(rows.every((row) => row.viaMcp === undefined)).toBe(true);
  });

  it("marks none when two writes could have made the same change", () => {
    const rows = readItemActivity(answer(moved), [
      write({ client: "Codex" }),
      write({ at: at("2026-12-12T10:00:40Z"), client: "Claude Code" }),
    ]);

    expect(rows).toEqual([{ change: moved }]);
  });

  it("matches on the tracker's revision first, whatever the clocks say", () => {
    const agents: BacklogActivityChange = {
      ...moved,
      id: "6:state",
      revision: "6",
      at: "2026-12-12T10:00:00Z",
      from: "New",
      to: "Active",
    };
    const again = {
      ...agents,
      id: "8:state",
      revision: "8",
      at: "2026-12-12T10:00:40Z",
    };
    const rows = readItemActivity(answer(again, agents), [
      write({
        values: { state: { from: "New", to: "Active" } },
        revision: "6",
        at: at("2026-12-12T11:30:00Z"),
        client: "Codex",
      }),
    ]);

    expect(rows.map((row) => row.viaMcp?.client)).toEqual([undefined, "Codex"]);
  });

  it("marks none when the change at the write's revision has other values", () => {
    const rows = readItemActivity(
      answer({ ...moved, revision: "6", to: "Closed" }),
      [write({ revision: "6" })],
    );

    expect(rows[0]?.viaMcp).toBeUndefined();
  });

  it("marks none when the write's revision isn't among the changes read", () => {
    const rows = readItemActivity(answer({ ...moved, revision: "7" }), [
      write({ revision: "6" }),
    ]);

    expect(rows[0]?.viaMcp).toBeUndefined();
  });

  it("marks both events the tracker recorded for one reassignment at the same moment", () => {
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
        values: { assignee: { from: "Ana", to: "Bo" } },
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

  it("doesn't mark a manual unassign at another revision beside the write's assignment", () => {
    // The user unassigned Ana at revision 9; the agent assigned Bo at
    // revision 10, at the same moment, while Ajour still showed Ana.
    const unassigned: BacklogActivityChange = {
      id: "9:assignee",
      kind: "assignee",
      at: "2026-12-12T10:00:30Z",
      actor: me,
      from: "Ana",
      revision: "9",
    };
    const assigned = {
      ...unassigned,
      id: "10:assignee",
      from: undefined,
      to: "Bo",
      revision: "10",
    };
    const rows = readItemActivity(answer(assigned, unassigned), [
      {
        changes: ["assignee"],
        values: { assignee: { from: "Ana", to: "Bo" } },
        revision: "10",
        at: at("2026-12-12T10:00:31Z"),
        client: "Codex",
      },
    ]);

    expect(rows.map((row) => row.viaMcp?.client)).toEqual(["Codex", undefined]);
  });

  it("marks no Unassigned beside the write's assignment when two could be its pair", () => {
    const unassigned: BacklogActivityChange = {
      id: "9",
      kind: "assignee",
      at: "2026-12-12T10:00:30Z",
      actor: me,
      from: "Ana",
    };
    const assigned = { ...unassigned, id: "10", from: undefined, to: "Bo" };
    const again = { ...unassigned, id: "11" };
    const rows = readItemActivity(answer(assigned, unassigned, again), [
      {
        changes: ["assignee"],
        values: { assignee: { from: "Ana", to: "Bo" } },
        at: at("2026-12-12T10:00:31Z"),
        client: "Codex",
      },
    ]);

    expect(rows.map((row) => row.viaMcp?.client)).toEqual([
      "Codex",
      undefined,
      undefined,
    ]);
  });

  it("matches an unassign by its empty value", () => {
    const unassigned: BacklogActivityChange = {
      id: "9",
      kind: "assignee",
      at: "2026-12-12T10:00:30Z",
      actor: me,
      from: "Ana",
    };
    const rows = readItemActivity(answer(unassigned), [
      {
        changes: ["assignee"],
        values: { assignee: { from: "Ana", to: null } },
        at: at("2026-12-12T10:00:31Z"),
        client: "Codex",
      },
    ]);

    expect(rows[0]?.viaMcp).toEqual({ client: "Codex" });
  });

  it("marks one change per field of a write that changed both", () => {
    const assigned = {
      ...moved,
      id: "8",
      kind: "assignee" as const,
      from: undefined,
      to: "Me",
    };
    const rows = readItemActivity(answer(assigned, moved), [
      write({
        changes: ["state", "assignee"],
        values: {
          state: { from: "Active", to: "Resolved" },
          assignee: { from: null, to: "Me" },
        },
        at: at("2026-12-12T10:00:10Z"),
        client: "Codex",
      }),
    ]);

    expect(rows.map((row) => row.viaMcp?.client)).toEqual(["Codex", "Codex"]);
  });

  it("matches on field and value alone when the tracker names no viewer or no author", () => {
    expect(
      readItemActivity({ changes: [{ ...moved, actor: ana }] }, [write()])[0]
        ?.viaMcp,
    ).toEqual({ client: "Claude Code" });
    expect(
      readItemActivity(answer({ ...moved, actor: undefined }), [write()])[0]
        ?.viaMcp,
    ).toEqual({ client: "Claude Code" });
  });
});

describe("an item Ajour's MCP server created (#1091)", () => {
  const created: BacklogActivityChange = {
    id: "created",
    kind: "created",
    at: "2026-12-12T10:00:02Z",
    actor: me,
  };
  const creation: ActivityMcpWrite = {
    changes: ["created"],
    at: at("2026-12-12T10:00:05Z"),
    client: "Claude Code",
  };

  it("reads its creation as the agent's, via Ajour MCP", () => {
    const rows = readItemActivity(answer(moved, created), [creation]);

    expect(rows).toEqual([
      { change: moved },
      { change: created, viaMcp: { client: "Claude Code" } },
    ]);
    expect(activityAuthor(rows[1]!)).toBe("Claude Code via Ajour MCP");
  });

  it("leaves a creation by someone else, or long before the write, as the tracker names it", () => {
    expect(
      readItemActivity(answer({ ...created, actor: ana }), [creation]),
    ).toEqual([{ change: { ...created, actor: ana } }]);
    const earlier = { ...created, at: "2026-12-11T10:00:00Z" };
    expect(readItemActivity(answer(earlier), [creation])).toEqual([
      { change: earlier },
    ]);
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
