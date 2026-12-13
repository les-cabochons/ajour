import { describe, expect, it } from "vitest";
import type { ProcessProfile } from "@ajour/shared";
import {
  readProcess,
  type ProcessConnection,
} from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";

/**
 * An agent puts an item with an agent, the user or nobody (#1085): the
 * module says what to write to the tracker, from the item's spec's
 * profile, or why it can't, as `set_work_item_with` relays it.
 */

const skills: ProcessProfile = {
  id: "matt-pocock-skills",
  name: "Matt Pocock skills",
  spec: { treeTop: true },
  with: [
    { when: { labels: ["research"] }, with: "agent" },
    { when: { labels: ["ready-for-human"] }, with: "you" },
    { when: { labels: ["ready-for-agent"] }, with: "agent" },
  ],
  withChanges: {
    you: {
      addLabels: ["ready-for-human"],
      removeLabels: ["ready-for-agent"],
      assignee: "me",
    },
    agent: {
      addLabels: ["ready-for-agent"],
      removeLabels: ["ready-for-human"],
      assignee: "unchanged",
    },
    nobody: {
      removeLabels: ["ready-for-agent", "ready-for-human"],
      assignee: "unassigned",
    },
  },
  reasonMarker: "Needs you:",
};

const me = { id: "alex", displayName: "Alex" };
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

function github(extra: Partial<ProcessConnection> = {}): ProcessConnection {
  return {
    connectionId: "gh-1",
    available: [skills],
    settings: { profileIds: [skills.id] },
    me: me.id,
    viewer: me,
    toolName: "GitHub",
    writes: { state: true, labels: true, assignee: true },
    ...extra,
  };
}

/** The write that puts a spec's one item with `target`. */
function withChangeOf(
  target: "agent" | "you" | "nobody",
  item: Partial<LocalWorkItem>,
  connection = github(),
) {
  const spec = issue("1");
  const child = issue("2", { parentSourceId: "1", ...item });
  return readProcess({
    connections: [connection],
    items: [spec, child],
  }).withChangeOf(child, target);
}

describe("what putting an item with someone writes", () => {
  it("writes each profile change, only what would change", () => {
    const item = { labels: labelled("ready-for-agent", "bug"), assignee: sam };

    expect(withChangeOf("you", item)).toEqual({
      kind: "write",
      change: {
        addLabels: ["ready-for-human"],
        removeLabels: ["ready-for-agent"],
        assignee: me,
      },
    });
    expect(withChangeOf("nobody", item)).toEqual({
      kind: "write",
      change: { removeLabels: ["ready-for-agent"], assignee: null },
    });
    expect(
      withChangeOf("agent", { labels: labelled("ready-for-human") }),
    ).toEqual({
      kind: "write",
      change: {
        addLabels: ["ready-for-agent"],
        removeLabels: ["ready-for-human"],
      },
    });
  });

  it("writes nothing for an item that already has what the change writes", () => {
    expect(
      withChangeOf("agent", { labels: labelled("ready-for-agent") }),
    ).toEqual({ kind: "write", change: {} });
  });

  it("refuses an item outside every spec, and every item with no profile on, with a reason", () => {
    const lone = issue("9", { labels: labelled("ready-for-agent") });
    expect(
      readProcess({ connections: [github()], items: [lone] }).withChangeOf(
        lone,
        "you",
      ),
    ).toEqual({
      kind: "refused",
      reason: "This item is in no spec, so no process profile says who has it.",
    });
    expect(
      withChangeOf("you", {}, github({ settings: undefined })),
    ).toMatchObject({ kind: "refused" });
  });

  it("refuses when the profile's rules would leave the item with someone else", () => {
    expect(withChangeOf("you", { labels: labelled("research") })).toEqual({
      kind: "refused",
      reason:
        "Matt Pocock skills can't put this item with you: its rules would leave it with an agent.",
    });
  });

  it("refuses what the plugin can't write, naming it", () => {
    expect(
      withChangeOf(
        "agent",
        { labels: labelled("ready-for-human") },
        github({ writes: { state: true, labels: false, assignee: true } }),
      ),
    ).toEqual({ kind: "refused", reason: "GitHub can't write labels." });
    expect(
      withChangeOf(
        "nobody",
        { assignee: sam },
        github({ writes: { state: true, labels: true, assignee: false } }),
      ),
    ).toEqual({ kind: "refused", reason: "GitHub can't write assignees." });
  });

  it("refuses a profile that doesn't say how to put an item with someone", () => {
    const { nobody: _none, ...changes } = skills.withChanges!;
    const partial = { ...skills, withChanges: changes } as ProcessProfile;
    expect(
      withChangeOf("nobody", {}, github({ available: [partial] })),
    ).toEqual({
      kind: "refused",
      reason: "Matt Pocock skills doesn't say how to put an item with nobody.",
    });
  });
});
