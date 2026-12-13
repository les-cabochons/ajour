import { describe, expect, it } from "vitest";
import type { PluginsOverview, ProcessProfile } from "@ajour/shared";
import {
  normalizeProcessSettings,
  processConnectionsOf,
  readProcess,
  setAgentAccounts,
  setTurnedOnProfiles,
  type ProcessConnection,
} from "@/domain/backlog/process-profiles";
import type { HandoffMark } from "@/domain/handoffs/handoffs";
import type { LocalWorkItem } from "@/domain/local-state";

/**
 * Who has each item (ADR 0033, #1079): a live handoff first, then the
 * profile's With rules in order, else no one; items outside every spec
 * have no With. And how many items under a parent or a spec are with the
 * user.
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
};

const featurePbiTask: ProcessProfile = {
  id: "feature-pbi-task",
  name: "Feature → PBI → Task",
  spec: { itemTypes: ["Feature"] },
  levels: { subitemTypes: ["Task"] },
  with: [
    { when: { labels: ["ready-for-human"] }, with: "you" },
    { when: { labels: ["ready-for-agent"] }, with: "agent" },
    {
      when: { itemTypes: ["Task"], assignee: "me", done: false },
      with: "you",
    },
    { when: { assignee: "agent" }, with: "agent" },
    { when: { states: ["Blocked"] }, with: "someoneElse" },
  ],
  stateBuckets: { Done: "done" },
};

const me = { id: "alex@example.com", displayName: "Alex" };
const bot = { id: "bot@example.com", displayName: "Build bot" };
const sam = { id: "sam@example.com", displayName: "Sam" };

function synced(
  connectionId: string,
  sourceId: string,
  extra: Partial<LocalWorkItem> = {},
): LocalWorkItem {
  return {
    _id: `${connectionId}-${sourceId}`,
    title: `Item ${sourceId}`,
    status: "active",
    source: connectionId.startsWith("ado") ? "azure_devops" : "github",
    sourceConnectionId: connectionId,
    sourceId,
    sourceProjectName: "acme/site",
    createdAt: 0,
    ...extra,
  } as LocalWorkItem;
}

const labelled = (...names: string[]) => names.map((name) => ({ name }));

function ado(extra: Partial<ProcessConnection> = {}): ProcessConnection {
  return {
    connectionId: "ado-1",
    available: [featurePbiTask],
    settings: { profileIds: ["feature-pbi-task"], agentAccounts: [bot] },
    me: me.id,
    ...extra,
  };
}

/** A Feature with a PBI under it and a Task under that. */
function adoTree(task: Partial<LocalWorkItem> = {}) {
  const feature = synced("ado-1", "100", { sourceWorkItemType: "Feature" });
  const pbi = synced("ado-1", "101", {
    sourceWorkItemType: "Product Backlog Item",
    parentSourceId: "100",
  });
  const subitem = synced("ado-1", "102", {
    sourceWorkItemType: "Task",
    parentSourceId: "101",
    sourceStatusLabel: "To Do",
    ...task,
  });
  return { feature, pbi, subitem, items: [feature, pbi, subitem] };
}

describe("who has an item", () => {
  it("reads the profile's rules in order: the first match wins", () => {
    const { subitem, items } = adoTree({
      labels: labelled("ready-for-agent", "ready-for-human"),
      assignee: bot,
    });
    const process = readProcess({ connections: [ado()], items });
    expect(process.withOf(subitem)).toEqual({ with: "you", by: "rules" });
  });

  it("reads labels, then state, assignee and item type", () => {
    const { subitem, pbi, items } = adoTree({ assignee: me });
    const process = readProcess({ connections: [ado()], items });
    // A Task assigned to me and not done is mine; a PBI assigned to me isn't.
    expect(process.withOf(subitem)?.with).toBe("you");
    const assignedPbi = { ...pbi, assignee: me };
    const withPbi = readProcess({
      connections: [ado()],
      items: [items[0]!, assignedPbi, subitem],
    });
    expect(withPbi.withOf(assignedPbi)?.with).toBe("nobody");
  });

  it("reads done from the profile's state bucket, else the archive", () => {
    const done = adoTree({ assignee: me, sourceStatusLabel: "Done" });
    expect(
      readProcess({ connections: [ado()], items: done.items }).withOf(
        done.subitem,
      )?.with,
    ).toBe("nobody");
    const archived = adoTree({ assignee: me, status: "archived" });
    expect(
      readProcess({ connections: [ado()], items: archived.items }).withOf(
        archived.subitem,
      )?.with,
    ).toBe("nobody");
  });

  it("gives an item assigned to an agent account to the agent", () => {
    const { subitem, items } = adoTree({ assignee: bot });
    const process = readProcess({ connections: [ado()], items });
    expect(process.withOf(subitem)).toEqual({ with: "agent", by: "rules" });
  });

  it("reads every assignee of an item with several: the user first, then an agent account", () => {
    const shared = adoTree({ assignee: sam, otherAssignees: [me] });
    expect(
      readProcess({ connections: [ado()], items: shared.items }).withOf(
        shared.subitem,
      )?.with,
    ).toBe("you");
    const withBot = adoTree({ assignee: sam, otherAssignees: [bot] });
    expect(
      readProcess({ connections: [ado()], items: withBot.items }).withOf(
        withBot.subitem,
      )?.with,
    ).toBe("agent");
    const both = adoTree({ assignee: bot, otherAssignees: [me] });
    expect(
      readProcess({ connections: [ado()], items: both.items }).withOf(
        both.subitem,
      )?.with,
    ).toBe("you");
  });

  it("matches tracker accounts whatever their case", () => {
    const { subitem, items } = adoTree({
      assignee: { id: "BOT@Example.com", displayName: "Build bot" },
    });
    const process = readProcess({ connections: [ado()], items });
    expect(process.withOf(subitem)?.with).toBe("agent");
  });

  it("names the person who has an item with someone else", () => {
    const { subitem, items } = adoTree({
      sourceStatusLabel: "Blocked",
      assignee: sam,
    });
    const process = readProcess({ connections: [ado()], items });
    expect(process.withOf(subitem)).toEqual({
      with: "someoneElse",
      by: "rules",
      person: sam,
    });
  });

  it("names no one when someone else has an item assigned to the user or to no one", () => {
    const { subitem, items } = adoTree({
      sourceStatusLabel: "Blocked",
      sourceWorkItemType: "Product Backlog Item",
      assignee: me,
    });
    expect(
      readProcess({ connections: [ado()], items }).withOf(subitem),
    ).toEqual({ with: "someoneElse", by: "rules" });
    const nobody = adoTree({ sourceStatusLabel: "Blocked", assignee: null });
    expect(
      readProcess({ connections: [ado()], items: nobody.items }).withOf(
        nobody.subitem,
      ),
    ).toEqual({ with: "someoneElse", by: "rules" });
  });

  it("can't tell the user's items while the tracker hasn't said who the user is", () => {
    const { subitem, items } = adoTree({ assignee: me });
    const process = readProcess({
      connections: [ado({ me: undefined })],
      items,
    });
    // Neither "me" nor "someone else" matches, and no other rule does.
    expect(process.withOf(subitem)?.with).toBe("nobody");
  });

  it("gives no one an item no rule matches", () => {
    const { pbi, items } = adoTree();
    const process = readProcess({ connections: [ado()], items });
    expect(process.withOf(pbi)).toEqual({ with: "nobody", by: "rules" });
  });

  it("lets a live handoff decide first: Working is the agent, Needs you is the user", () => {
    const { pbi, subitem, items } = adoTree({
      labels: labelled("ready-for-human"),
    });
    const handoffs = new Map<string, HandoffMark>([
      [subitem._id, "working"],
      [pbi._id, "needs-you"],
    ]);
    const process = readProcess({ connections: [ado()], items, handoffs });
    expect(process.withOf(subitem)).toEqual({ with: "agent", by: "handoff" });
    expect(process.withOf(pbi)).toEqual({ with: "you", by: "handoff" });
  });

  it("marks only the spec with the spec's handoff: its items keep their rules", () => {
    const { feature, pbi, items } = adoTree();
    const process = readProcess({
      connections: [ado()],
      items,
      handoffs: new Map([[feature._id, "working" as const]]),
    });
    expect(process.withOf(feature)?.with).toBe("agent");
    expect(process.withOf(pbi)?.with).toBe("nobody");
  });

  it("gives no With to an item outside every spec, even with a handoff", () => {
    const loose = synced("ado-1", "200", {
      sourceWorkItemType: "Bug",
      labels: labelled("ready-for-human"),
    });
    const manual = {
      _id: "manual-1",
      title: "Call the bank",
      status: "active",
      source: "manual",
      createdAt: 0,
    } as LocalWorkItem;
    const process = readProcess({
      connections: [ado()],
      items: [loose, manual],
      handoffs: new Map([[loose._id, "needs-you" as const]]),
    });
    expect(process.withOf(loose)).toBeUndefined();
    expect(process.withOf(manual)).toBeUndefined();
  });

  it("gives no With to a manual item in a spec: only a process speaks there", () => {
    const { feature, pbi, items } = adoTree();
    const manual = {
      _id: "manual-child",
      title: "Call the bank",
      status: "active",
      source: "manual",
      parentWorkItemId: pbi._id,
      createdAt: 0,
    } as LocalWorkItem;
    const mineWhileOpen: ProcessProfile = {
      ...featurePbiTask,
      with: [{ when: { done: false }, with: "you" }],
    };
    const process = readProcess({
      connections: [ado({ available: [mineWhileOpen] })],
      items: [...items, manual],
      handoffs: new Map([[manual._id, "needs-you" as const]]),
    });
    expect(process.specOf(manual)?.spec).toBe(feature);
    expect(process.withOf(manual)).toBeUndefined();
    // The synced items still read the rule; the manual one counts for no one.
    expect(process.withOf(items[2]!)?.with).toBe("you");
    expect(process.needYouCount(pbi)).toBe(1);
    expect(process.needYouCount(feature)).toBe(2);
  });

  it("gives no With to any item while no profile is on", () => {
    const { subitem, items } = adoTree({ labels: labelled("ready-for-human") });
    const process = readProcess({
      connections: [{ ...ado(), settings: { profileIds: [] } }],
      items,
    });
    expect(process.withOf(subitem)).toBeUndefined();
    expect(process.needYouCount(items[0]!)).toBe(0);
  });

  it("reads With with each spec's own profile", () => {
    const spec = synced("github-1", "1");
    const ticket = synced("github-1", "2", {
      parentSourceId: "1",
      labels: labelled("needs-info"),
      assignee: { id: "sam", displayName: "sam" },
    });
    const process = readProcess({
      connections: [
        {
          connectionId: "github-1",
          available: [skills],
          settings: { profileIds: ["matt-pocock-skills"] },
          me: "alex",
        },
      ],
      items: [spec, ticket],
    });
    expect(process.withOf(ticket)).toEqual({
      with: "someoneElse",
      by: "rules",
      person: { id: "sam", displayName: "sam" },
    });
  });
});

describe("how many items wait on the user", () => {
  it("counts a parent's items with the user at any depth, never itself", () => {
    const { feature, pbi, subitem, items } = adoTree({
      labels: labelled("ready-for-human"),
    });
    const second = synced("ado-1", "103", {
      sourceWorkItemType: "Task",
      parentSourceId: "102",
      labels: labelled("ready-for-human"),
    });
    const process = readProcess({
      connections: [ado()],
      items: [...items, second],
      handoffs: new Map([[pbi._id, "needs-you" as const]]),
    });
    // The parent keeps its own With and counts what's under it.
    expect(process.withOf(pbi)?.with).toBe("you");
    expect(process.needYouCount(pbi)).toBe(2);
    expect(process.needYouCount(subitem)).toBe(1);
    expect(process.needYouCount(second)).toBe(0);
    // A spec counts its whole tree.
    expect(process.needYouCount(feature)).toBe(3);
  });

  it("leaves out a done item that is still with the user", () => {
    const { feature, pbi, items } = adoTree();
    const archived = synced("ado-1", "103", {
      sourceWorkItemType: "Task",
      parentSourceId: "102",
      labels: labelled("ready-for-human"),
      status: "archived",
    });
    const process = readProcess({
      connections: [ado()],
      items: [...items, archived],
    });
    // Its row still says who has it; it waits on no one.
    expect(process.withOf(archived)?.with).toBe("you");
    expect(process.needYouCount(pbi)).toBe(0);
    expect(process.needYouCount(feature)).toBe(0);
  });

  it("stops at the item's own spec: a spec inside another spec's tree counts for itself", () => {
    const outer = synced("ado-1", "400", { sourceWorkItemType: "Feature" });
    const pbi = synced("ado-1", "401", {
      sourceWorkItemType: "Product Backlog Item",
      parentSourceId: "400",
    });
    const inner = synced("ado-1", "402", {
      sourceWorkItemType: "Feature",
      parentSourceId: "401",
    });
    const task = synced("ado-1", "403", {
      sourceWorkItemType: "Task",
      parentSourceId: "402",
      labels: labelled("ready-for-human"),
    });
    const process = readProcess({
      connections: [ado()],
      items: [outer, pbi, inner, task],
    });
    expect(process.needYouCount(inner)).toBe(1);
    expect(process.needYouCount(pbi)).toBe(0);
    expect(process.needYouCount(outer)).toBe(0);
  });

  it("counts a deep tree in one pass", () => {
    const chain = Array.from({ length: 20_000 }, (_, index) =>
      synced("github-1", String(index + 1), {
        ...(index > 0 ? { parentSourceId: String(index) } : {}),
        labels: labelled("ready-for-human"),
      }),
    );
    const started = performance.now();
    const process = readProcess({
      connections: [
        {
          connectionId: "github-1",
          available: [skills],
          settings: { profileIds: ["matt-pocock-skills"] },
          me: "alex",
        },
      ],
      items: chain,
    });
    expect(process.needYouCount(chain[0]!)).toBe(19_999);
    expect(process.needYouCount(chain[10_000]!)).toBe(9_999);
    // Items × depth would be 2 × 10^8 visits, about a minute.
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("counts nothing for an item outside every spec", () => {
    const parent = synced("ado-1", "300", { sourceWorkItemType: "Bug" });
    const child = synced("ado-1", "301", {
      sourceWorkItemType: "Task",
      parentSourceId: "300",
      labels: labelled("ready-for-human"),
    });
    const process = readProcess({
      connections: [ado()],
      items: [parent, child],
    });
    expect(process.needYouCount(parent)).toBe(0);
  });
});

describe("agent accounts", () => {
  it("are kept per connection, without repeats, and cleared when empty", () => {
    const on = setTurnedOnProfiles(undefined, {}, ["feature-pbi-task"]);
    const withBot = setAgentAccounts(on, [bot, { ...bot }, sam]);
    expect(withBot?.agentAccounts).toEqual([bot, sam]);
    expect(setAgentAccounts(withBot, [])?.agentAccounts).toBeUndefined();
  });

  it("keep a connection's settings while no profile is on", () => {
    const settings = setAgentAccounts(undefined, [bot]);
    expect(settings).toEqual({ profileIds: [], agentAccounts: [bot] });
    expect(setTurnedOnProfiles(settings, {}, ["x"])?.agentAccounts).toEqual([
      bot,
    ]);
    expect(setAgentAccounts(settings, [])).toBeUndefined();
  });

  it("are read back from storage, dropping what isn't a person", () => {
    expect(
      normalizeProcessSettings({
        "ado-1": {
          profileIds: [],
          agentAccounts: [bot, { id: "" }, "bot", { displayName: "x" }],
        },
      }),
    ).toEqual({ "ado-1": { profileIds: [], agentAccounts: [bot] } });
  });
});

describe("the user's own account", () => {
  it("comes from the connection's last sync, as the plugin's assignee id", () => {
    const overview = {
      connectionGroups: [
        {
          plugin: {
            id: "azure_devops",
            displayName: "Azure DevOps",
            capabilities: {
              connector: {
                settle: true,
                assign: true,
                labels: {},
                processProfiles: [featurePbiTask],
              },
            },
          },
          connections: [
            { id: "ado-1", label: "Work", backlogViewerAssignee: me },
            { id: "ado-2", label: "Other" },
          ],
        },
      ],
    } as unknown as Pick<PluginsOverview, "connectionGroups">;
    const { connections } = processConnectionsOf(overview, {
      "ado-1": { profileIds: ["feature-pbi-task"] },
    });
    // What the plugin writes, for Settle's hand-back (#1082).
    const writes = { state: true, labels: false, assignee: true };
    expect(connections).toEqual([
      {
        connectionId: "ado-1",
        available: [featurePbiTask],
        settings: { profileIds: ["feature-pbi-task"] },
        me: me.id,
        viewer: me,
        toolName: "Azure DevOps",
        writes,
      },
      {
        connectionId: "ado-2",
        available: [featurePbiTask],
        toolName: "Azure DevOps",
        writes,
      },
    ]);
  });
});
