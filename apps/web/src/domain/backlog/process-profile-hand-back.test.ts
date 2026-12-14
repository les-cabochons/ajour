import { describe, expect, it } from "vitest";
import type { PluginsOverview, ProcessProfile } from "@ajour/shared";
import gitHubPlugin from "../../../../desktop/fixtures/ajour-plugins-github-process-profiles-plugin.json";
import {
  processConnectionsOf,
  readProcess,
  type ProcessConnection,
} from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";

/**
 * Settle hands an item back (#1082): Settle on an item that is with the
 * user applies its spec's profile's agent change, the hand-back. The
 * module says what to write, or why it can't, and never changes Settle
 * itself.
 */

const skills: ProcessProfile = {
  id: "matt-pocock-skills",
  name: "Matt Pocock skills",
  spec: { treeTop: true },
  with: [
    { when: { labels: ["ready-for-human"] }, with: "you" },
    { when: { labels: ["needs-info"] }, with: "someoneElse" },
    { when: { labels: ["ready-for-agent"] }, with: "agent" },
    { when: { assignee: "agent" }, with: "agent" },
  ],
  withChanges: {
    you: {
      addLabels: ["ready-for-human"],
      removeLabels: ["ready-for-agent", "needs-info"],
      assignee: "me",
    },
    agent: {
      addLabels: ["ready-for-agent"],
      removeLabels: ["ready-for-human", "needs-info"],
      assignee: "unchanged",
    },
    nobody: {
      removeLabels: ["ready-for-agent", "ready-for-human", "needs-info"],
      assignee: "unassigned",
    },
  },
};

const me = { id: "alex", displayName: "Alex" };
const bot = { id: "build-bot", displayName: "Build bot" };
const sam = { id: "sam", displayName: "Sam" };

const labelled = (...names: string[]) => names.map((name) => ({ name }));

function issue(
  sourceId: string,
  extra: Partial<LocalWorkItem> = {},
): LocalWorkItem {
  return {
    _id: `gh-${sourceId}`,
    title: `Issue ${sourceId}`,
    status: "active",
    source: "github",
    sourceConnectionId: "gh-1",
    sourceId,
    sourceProjectName: "acme/site",
    sourceStatusLabel: "Open",
    createdAt: 0,
    ...extra,
  } as LocalWorkItem;
}

/** A spec with one item under it. */
function tree(item: Partial<LocalWorkItem> = {}) {
  const spec = issue("1");
  const child = issue("2", { parentSourceId: "1", ...item });
  return { spec, child, items: [spec, child] };
}

function github(extra: Partial<ProcessConnection> = {}): ProcessConnection {
  return {
    connectionId: "gh-1",
    available: [skills],
    settings: { profileIds: [skills.id], agentAccounts: [bot] },
    me: me.id,
    viewer: me,
    toolName: "GitHub",
    writes: { state: true, labels: true, assignee: true },
    ...extra,
  };
}

function handBackOf(
  connection: ProcessConnection,
  item: Partial<LocalWorkItem>,
  settle?: Parameters<ReturnType<typeof readProcess>["handBackOf"]>[1],
) {
  const { child, items } = tree(item);
  return readProcess({ connections: [connection], items }).handBackOf(
    child,
    settle,
  );
}

describe("what Settle hands back", () => {
  it("writes the agent change's labels for an item with the user", () => {
    expect(
      handBackOf(github(), { labels: labelled("ready-for-human", "bug") }),
    ).toEqual({
      kind: "handBack",
      change: {
        addLabels: ["ready-for-agent"],
        removeLabels: ["ready-for-human"],
      },
    });
  });

  it("reads and writes labels without case, as the trackers compare them", () => {
    // The rule says ready-for-human; the tracker kept the spelling typed.
    const { child, items } = tree({
      labels: labelled("Ready-For-Human", "bug"),
    });
    const process = readProcess({ connections: [github()], items });
    expect(process.withOf(child)?.with).toBe("you");
    expect(process.handBackOf(child)).toEqual({
      kind: "handBack",
      change: {
        addLabels: ["ready-for-agent"],
        removeLabels: ["ready-for-human"],
      },
    });
    // A label the item has in another case isn't added again.
    expect(
      handBackOf(github(), {
        labels: labelled("ready-for-human", "READY-FOR-AGENT"),
      }),
    ).toEqual({
      kind: "handBack",
      change: { removeLabels: ["ready-for-human"] },
    });
  });

  it("hands back nothing for an item that isn't with the user", () => {
    for (const labels of [
      labelled("ready-for-agent"),
      labelled("needs-info"),
      labelled("bug"),
    ]) {
      expect(handBackOf(github(), { labels })).toBeUndefined();
    }
  });

  it("leaves Settle as it is with no profile on, outside every spec, and for a profile without With changes", () => {
    const labels = labelled("ready-for-human");
    expect(
      handBackOf(github({ settings: undefined }), { labels }),
    ).toBeUndefined();
    const lone = issue("9", { labels });
    expect(
      readProcess({ connections: [github()], items: [lone] }).handBackOf(lone),
    ).toBeUndefined();
    const { withChanges: _none, ...plain } = skills;
    expect(
      handBackOf(github({ available: [plain] }), { labels }),
    ).toBeUndefined();
  });

  it("hands back an item a Needs you handoff put with the user", () => {
    const { child, items } = tree({ labels: labelled("bug") });
    const process = readProcess({
      connections: [github()],
      items,
      handoffs: new Map([[child._id, "needs-you"]]),
    });
    expect(process.handBackOf(child)).toEqual({
      kind: "handBack",
      change: { addLabels: ["ready-for-agent"] },
    });
  });

  it("refuses a label hand-back through a plugin that can't write labels, with a reason", () => {
    expect(
      handBackOf(
        github({ writes: { state: true, labels: false, assignee: true } }),
        { labels: labelled("ready-for-human") },
      ),
    ).toEqual({ kind: "refused", reason: "GitHub can't write labels." });
  });

  it("assigns the user, an agent account, or no one, as the change says", () => {
    const agentChange = (assignee: "me" | "agent" | "unassigned") =>
      github({
        available: [
          {
            ...skills,
            withChanges: {
              ...skills.withChanges!,
              agent: { ...skills.withChanges!.agent, assignee },
            },
          },
        ],
      });
    const item = { labels: labelled("ready-for-human"), assignee: sam };
    expect(handBackOf(agentChange("agent"), item)).toMatchObject({
      kind: "handBack",
      change: { assignee: bot },
    });
    expect(handBackOf(agentChange("unassigned"), item)).toMatchObject({
      kind: "handBack",
      change: { assignee: null },
    });
    // An item already with an agent account keeps it.
    expect(
      handBackOf(agentChange("agent"), { ...item, assignee: bot }),
    ).toEqual({
      kind: "handBack",
      change: {
        addLabels: ["ready-for-agent"],
        removeLabels: ["ready-for-human"],
      },
    });
  });

  it("reads an unassign on an item with other assignees as the first of them, as the source keeps them (#1082)", () => {
    // Handed back only to nobody: an unassign that leaves Sam can't.
    const unassigning = github({
      available: [
        {
          ...skills,
          with: [
            skills.with[0]!,
            {
              when: { labels: ["ready-for-agent"], assignee: "nobody" },
              with: "agent",
            },
          ],
          withChanges: {
            ...skills.withChanges!,
            agent: { ...skills.withChanges!.agent, assignee: "unassigned" },
          },
        },
      ],
    });
    const labels = labelled("ready-for-human");
    expect(handBackOf(unassigning, { labels, assignee: me })).toMatchObject({
      kind: "handBack",
      change: { assignee: null },
    });
    const refused = {
      kind: "refused",
      reason:
        "Matt Pocock skills can't put this item with an agent: its rules would leave it with nobody.",
    };
    expect(
      handBackOf(unassigning, { labels, assignee: me, otherAssignees: [sam] }),
    ).toEqual(refused);

    // The settle's own Unassigned reads the same.
    const keeping = github({
      available: [
        {
          ...skills,
          with: [
            skills.with[0]!,
            {
              when: { labels: ["ready-for-agent"], assignee: "nobody" },
              with: "agent",
            },
          ],
        },
      ],
    });
    expect(
      handBackOf(keeping, { labels, assignee: me }, { assignee: null }),
    ).toMatchObject({ kind: "handBack" });
    expect(
      handBackOf(
        keeping,
        { labels, assignee: me, otherAssignees: [sam] },
        { assignee: null },
      ),
    ).toEqual(refused);
  });

  it("refuses an assignee it can't name or write, with a reason", () => {
    const assigning = (
      assignee: "me" | "agent",
      extra: Partial<ProcessConnection> = {},
    ) =>
      github({
        available: [
          {
            ...skills,
            withChanges: {
              ...skills.withChanges!,
              agent: { ...skills.withChanges!.agent, assignee },
            },
          },
        ],
        ...extra,
      });
    const item = { labels: labelled("ready-for-human") };
    expect(
      handBackOf(
        assigning("agent", {
          settings: { profileIds: [skills.id] },
        }),
        item,
      ),
    ).toEqual({
      kind: "refused",
      reason:
        "Choose an agent account for this connection in Settings, so Ajour knows whom to assign.",
    });
    expect(
      handBackOf(assigning("me", { me: undefined, viewer: undefined }), item),
    ).toEqual({
      kind: "refused",
      reason:
        "Ajour doesn't know your GitHub account yet. It learns it on the next full sync.",
    });
    expect(
      handBackOf(
        assigning("me", {
          writes: { state: true, labels: true, assignee: false },
        }),
        item,
      ),
    ).toEqual({ kind: "refused", reason: "GitHub can't write assignees." });
  });

  it("keeps the user's own state and assignee from the settle over the change's", () => {
    const moving = github({
      available: [
        {
          ...skills,
          withChanges: {
            ...skills.withChanges!,
            agent: {
              ...skills.withChanges!.agent,
              state: "In progress",
              assignee: "agent",
            },
          },
        },
      ],
    });
    expect(
      handBackOf(
        moving,
        { labels: labelled("ready-for-human") },
        { state: { name: "Closed", done: true }, assignee: sam },
      ),
    ).toEqual({
      kind: "handBack",
      change: {
        addLabels: ["ready-for-agent"],
        removeLabels: ["ready-for-human"],
      },
    });
    expect(handBackOf(moving, { labels: labelled("ready-for-human") })).toEqual(
      {
        kind: "handBack",
        change: {
          addLabels: ["ready-for-agent"],
          removeLabels: ["ready-for-human"],
          state: { name: "In progress", done: false },
          assignee: bot,
        },
      },
    );
  });

  it("writes the change's state when the settle keeps the state the item has, as the dialog starts on it", () => {
    const moving = github({
      available: [
        {
          ...skills,
          withChanges: {
            ...skills.withChanges!,
            agent: { ...skills.withChanges!.agent, state: "In progress" },
          },
        },
      ],
    });
    expect(
      handBackOf(
        moving,
        { labels: labelled("ready-for-human") },
        { state: { name: "Open", done: false } },
      ),
    ).toEqual({
      kind: "handBack",
      change: {
        addLabels: ["ready-for-agent"],
        removeLabels: ["ready-for-human"],
        state: { name: "In progress", done: false },
      },
    });
  });

  it("reads a state the profile doesn't bucket as the plugin's settle states say", () => {
    // Resolved isn't in the profile's buckets: only the plugin knows it is done.
    const resolving = (agentRule: ProcessProfile["with"][number]) =>
      github({
        available: [
          {
            ...skills,
            with: [skills.with[0]!, agentRule],
            withChanges: {
              ...skills.withChanges!,
              agent: { ...skills.withChanges!.agent, state: "Resolved" },
            },
          },
        ],
      });
    const states = [
      { name: "Open", category: "Open", done: false },
      { name: "Resolved", category: "Closed", done: true },
    ];
    expect(
      handBackOf(
        resolving({ when: { labels: ["ready-for-agent"] }, with: "agent" }),
        { labels: labelled("ready-for-human") },
        { states },
      ),
    ).toEqual({
      kind: "handBack",
      change: {
        addLabels: ["ready-for-agent"],
        removeLabels: ["ready-for-human"],
        state: { name: "Resolved", done: true },
      },
    });
    // A rule for open items only: done by the plugin, the item leaves it.
    expect(
      handBackOf(
        resolving({
          when: { labels: ["ready-for-agent"], done: false },
          with: "agent",
        }),
        { labels: labelled("ready-for-human") },
        { states },
      ),
    ).toEqual({
      kind: "refused",
      reason:
        "Matt Pocock skills can't put this item with an agent: its rules would leave it with nobody.",
    });
  });

  it("refuses when the profile's rules wouldn't put the item with an agent afterwards", () => {
    // Wayfinder: a claimed grilling item is the user's whoever has it.
    const wayfinder: ProcessProfile = {
      id: "wayfinder",
      name: "Wayfinder",
      spec: { treeTop: true },
      with: [
        {
          when: { labels: ["wayfinder:grilling"], assignee: "me" },
          with: "you",
        },
        {
          when: { labels: ["wayfinder:research"], assignee: "me" },
          with: "agent",
        },
      ],
      withChanges: {
        you: { assignee: "me" },
        agent: { assignee: "me" },
        nobody: { assignee: "unassigned" },
      },
    };
    expect(
      handBackOf(
        github({
          available: [wayfinder],
          settings: { profileIds: ["wayfinder"] },
        }),
        { labels: labelled("wayfinder:grilling"), assignee: me },
      ),
    ).toEqual({
      kind: "refused",
      reason:
        "Wayfinder can't put this item with an agent: its rules would leave it with you.",
    });
  });

  it("hands back with the GitHub plugin's own Matt Pocock skills profile", () => {
    const overview = {
      connectionGroups: [
        {
          plugin: gitHubPlugin,
          connections: [
            {
              id: "gh-1",
              label: "GitHub",
              backlogViewerAssignee: me,
            },
          ],
        },
      ],
    } as unknown as Pick<PluginsOverview, "connectionGroups">;
    const { connections } = processConnectionsOf(overview, {
      "gh-1": { profileIds: ["matt-pocock-skills"] },
    });
    // That fixture's GitHub (0.19.0) reads labels but writes none.
    expect(
      handBackOf(connections[0]!, { labels: labelled("ready-for-human") }),
    ).toEqual({ kind: "refused", reason: "GitHub can't write labels." });
    const writing = {
      connectionGroups: [
        {
          ...overview.connectionGroups[0]!,
          plugin: {
            ...gitHubPlugin,
            capabilities: {
              ...gitHubPlugin.capabilities,
              connector: {
                ...gitHubPlugin.capabilities.connector,
                labels: { write: true },
              },
            },
          },
        },
      ],
    } as unknown as Pick<PluginsOverview, "connectionGroups">;
    expect(
      handBackOf(
        processConnectionsOf(writing, {
          "gh-1": { profileIds: ["matt-pocock-skills"] },
        }).connections[0]!,
        { labels: labelled("ready-for-human", "needs-info") },
      ),
    ).toEqual({
      kind: "handBack",
      change: {
        addLabels: ["ready-for-agent"],
        removeLabels: ["ready-for-human", "needs-info"],
      },
    });
  });
});
