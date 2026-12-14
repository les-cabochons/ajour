import { describe, expect, it } from "vitest";
import type { ProcessProfile } from "@ajour/shared";
import type { Handoff } from "@ajour/shared/handoffs";
import {
  readProcess,
  type ProcessConnection,
} from "@/domain/backlog/process-profiles";
import { threadQuestionOf } from "@/domain/handoffs/handoff-process";
import type { LocalWorkItem } from "@/domain/local-state";

/**
 * Handing off a spec (#1088): what a hand off of an item takes from its
 * process (the level, the profile's prompt, the spec's open items in
 * blocking order, and whether its spec's thread is live), and the thread's
 * question as the reason a spec waits on the user.
 */

const featurePbiTask: ProcessProfile = {
  id: "feature-pbi-task",
  name: "Feature → PBI → Task",
  spec: { itemTypes: ["Feature"] },
  levels: { subitemTypes: ["Task"] },
  with: [{ when: { labels: ["ready-for-human"] }, with: "you" }],
  reasonMarker: "Needs you:",
  stateBuckets: { Done: "done", Removed: "dropped" },
  handoffPrompts: {
    spec: "/implement-spec {{item.url}}",
    item: "/implement {{item.url}}",
  },
};

function synced(
  sourceId: string,
  extra: Partial<LocalWorkItem> = {},
): LocalWorkItem {
  return {
    _id: `ado-1-${sourceId}`,
    title: `Item ${sourceId}`,
    status: "active",
    source: "azure_devops",
    sourceConnectionId: "ado-1",
    sourceId,
    sourceUrl: `https://dev.azure.com/fabrikam/_workitems/edit/${sourceId}`,
    sourceProjectName: "Fabrikam",
    sourceWorkItemType: "Product Backlog Item",
    parentSourceId: "100",
    createdAt: 0,
    ...extra,
  } as LocalWorkItem;
}

function ado(profile: ProcessProfile = featurePbiTask): ProcessConnection {
  return {
    connectionId: "ado-1",
    available: [profile],
    settings: { profileIds: [profile.id] },
  };
}

/** A Feature whose PBIs block one another: 103 waits on 101, 102 is done. */
function tree() {
  const feature = synced("100", {
    sourceWorkItemType: "Feature",
    parentSourceId: undefined,
  });
  const last = synced("103", { blockedBy: ["101"] });
  const first = synced("101");
  const done = synced("102", { sourceStatusLabel: "Done" });
  const dropped = synced("104", { sourceStatusLabel: "Removed" });
  const task = synced("105", {
    sourceWorkItemType: "Task",
    parentSourceId: "101",
  });
  return {
    feature,
    first,
    last,
    task,
    items: [feature, last, first, done, dropped, task],
  };
}

describe("what a hand off takes from the process", () => {
  it("hands off a spec with the profile's spec prompt and its open items in blocking order", () => {
    const { feature, first, last, items } = tree();
    const process = readProcess({ connections: [ado()], items });
    expect(process.handoffOf(feature)).toEqual({
      level: "spec",
      prompt: "/implement-spec {{item.url}}",
      openItems: [first, last],
    });
  });

  it("hands off a backlog item or a subitem with the profile's item prompt", () => {
    const { first, task, items } = tree();
    const process = readProcess({ connections: [ado()], items });
    expect(process.handoffOf(first)).toEqual({
      level: "item",
      prompt: "/implement {{item.url}}",
    });
    expect(process.handoffOf(task)).toMatchObject({
      level: "item",
      prompt: "/implement {{item.url}}",
    });
  });

  it("gives a local subitem with no tracker link no profile prompt, which would name nothing", () => {
    const { first, items } = tree();
    const local = {
      _id: "local-1",
      title: "Write the migration",
      status: "active",
      source: "manual",
      parentWorkItemId: first._id,
      createdAt: 0,
    } as LocalWorkItem;
    const process = readProcess({
      connections: [ado()],
      items: [...items, local],
    });
    expect(process.handoffOf(local)).toEqual({ level: "item" });
  });

  it("gives the profile's prompt to a subitem only when its parent has the key {{item.parent.key}} names", () => {
    const { first, task, items } = tree();
    const byParent = {
      ...featurePbiTask,
      handoffPrompts: {
        ...featurePbiTask.handoffPrompts,
        item: "/implement {{item.url}} under {{item.parent.key}}",
      },
    } as ProcessProfile;
    const keyed = { ...first, sourceExternalId: "101" };
    const withParent = (parent: LocalWorkItem) =>
      readProcess({
        connections: [ado(byParent)],
        items: items.map((item) => (item === first ? parent : item)),
      });
    expect(withParent(keyed).handoffOf(task)).toEqual({
      level: "item",
      prompt: "/implement {{item.url}} under {{item.parent.key}}",
    });
    // Its parent has no key, so the slot would fill empty.
    expect(
      withParent({ ...first, sourceExternalId: "  " }).handoffOf(task),
    ).toEqual({ level: "item" });
    // A local subitem under a keyed parent has what a parent-only prompt
    // names.
    const parentOnly = {
      ...featurePbiTask,
      handoffPrompts: { item: "/implement under {{item.parent.key}}" },
    } as ProcessProfile;
    const local = {
      _id: "local-1",
      title: "Write the migration",
      status: "active",
      source: "manual",
      parentWorkItemId: first._id,
      createdAt: 0,
    } as LocalWorkItem;
    const under = (parent: LocalWorkItem) =>
      readProcess({
        connections: [ado(parentOnly)],
        items: [
          ...items.map((item) => (item === first ? parent : item)),
          local,
        ],
      }).handoffOf(local);
    expect(under(keyed)).toEqual({
      level: "item",
      prompt: "/implement under {{item.parent.key}}",
    });
    expect(under(first)).toEqual({ level: "item" });
  });

  it("gives the profile's prompt only when the item has what its tracker slots name", () => {
    const { feature, first, items } = tree();
    // A key but no link: `{{item.url}}` would fill empty.
    const unlinked = {
      ...first,
      sourceUrl: undefined,
      sourceExternalId: "101",
    };
    const unlinkedSpec = {
      ...feature,
      sourceUrl: "  ",
      sourceExternalId: "100",
    };
    const swap = (from: LocalWorkItem, to: LocalWorkItem) =>
      items.map((item) => (item === from ? to : item));
    expect(
      readProcess({
        connections: [ado()],
        items: swap(first, unlinked),
      }).handoffOf(unlinked),
    ).toEqual({ level: "item" });
    expect(
      readProcess({
        connections: [ado()],
        items: swap(feature, unlinkedSpec),
      }).handoffOf(unlinkedSpec),
    ).not.toHaveProperty("prompt");
    // A prompt that names the item by its key takes the key alone.
    const byKey = {
      ...featurePbiTask,
      handoffPrompts: { item: "/implement {{item.key}}" },
    };
    expect(
      readProcess({
        connections: [ado(byKey)],
        items: swap(first, unlinked),
      }).handoffOf(unlinked),
    ).toEqual({ level: "item", prompt: "/implement {{item.key}}" });
    // A link but no key: `{{item.key}}` would fill empty.
    const keyless = { ...first, sourceExternalId: undefined };
    expect(
      readProcess({
        connections: [ado(byKey)],
        items: swap(first, keyless),
      }).handoffOf(keyless),
    ).toEqual({ level: "item" });
  });

  it("gives no prompt where the profile has none, and nothing outside every spec", () => {
    const { feature, first, items } = tree();
    const bare = { ...featurePbiTask, handoffPrompts: undefined };
    const process = readProcess({ connections: [ado(bare)], items });
    expect(process.handoffOf(feature)).toEqual({
      level: "spec",
      openItems: [first, items[1]],
    });
    const loose = synced("200", {
      sourceWorkItemType: "Bug",
      parentSourceId: undefined,
    });
    expect(
      readProcess({ connections: [ado()], items: [loose] }).handoffOf(loose),
    ).toBeUndefined();
  });

  it("says when the item's spec has a live thread, but not for the spec itself", () => {
    const { feature, first, items } = tree();
    const working = readProcess({
      connections: [ado()],
      items,
      handoffs: new Map([[feature._id, "working" as const]]),
    });
    expect(working.handoffOf(first)).toMatchObject({
      specThread: { spec: feature, mark: "working" },
    });
    expect(working.handoffOf(feature)).not.toHaveProperty("specThread");
    const waiting = readProcess({
      connections: [ado()],
      items,
      handoffs: new Map([[feature._id, "needs-you" as const]]),
    });
    expect(waiting.handoffOf(first)?.specThread?.mark).toBe("needs-you");
  });
});

describe("a spec's thread waiting on the user", () => {
  it("puts the spec in Needs you with its marker comment first, else the thread's question", () => {
    const { feature, first, items } = tree();
    const process = readProcess({
      connections: [ado()],
      items,
      handoffs: new Map([[feature._id, "needs-you" as const]]),
    });
    expect(process.needsYou()).toEqual([feature]);
    const comments = [
      { body: "Needs you: A4 or Letter?", createdAt: "2026-12-01T00:00:00Z" },
    ];
    const approve = (since: string) => ({
      text: "Approve running pnpm install?",
      since: Date.parse(since),
    });
    // The agent's marked comment of the current wait comes first (#1081).
    expect(
      process.reasonOf(feature, comments, approve("2026-11-30T00:00:00Z")),
    ).toMatchObject({ kind: "asked", text: "A4 or Letter?" });
    // Without one, the thread's question says why.
    expect(
      process.reasonOf(feature, [], approve("2026-11-30T00:00:00Z")),
    ).toEqual({ kind: "thread", text: "Approve running pnpm install?" });
    expect(process.reasonOf(feature, comments)).toMatchObject({
      kind: "asked",
      text: "A4 or Letter?",
    });
    // An item With You by its rules, not a thread, ignores a question.
    const human = { ...first, labels: [{ name: "ready-for-human" }] };
    const byRules = readProcess({
      connections: [ado()],
      items: items.map((item) => (item === first ? human : item)),
    });
    expect(
      byRules.reasonOf(human, [], { text: "Stale question", since: 0 }),
    ).toBeUndefined();
  });

  it("gives the thread's new question over a marked comment from before the thread waited", () => {
    const { feature, items } = tree();
    const process = readProcess({
      connections: [ado()],
      items,
      handoffs: new Map([[feature._id, "needs-you" as const]]),
    });
    // The user answered the agent's earlier marked question; the thread
    // worked, then asked something new, with no comment.
    const answered = [
      { body: "Needs you: A4 or Letter?", createdAt: "2026-12-01T09:00:00Z" },
      { body: "Letter.", createdAt: "2026-12-01T09:05:00Z" },
    ];
    const asks = {
      text: "Approve running pnpm install?",
      since: Date.parse("2026-12-01T10:00:00Z"),
    };
    expect(process.reasonOf(feature, answered, asks)).toEqual({
      kind: "thread",
      text: "Approve running pnpm install?",
    });
    // A marked comment written while the thread waits still comes first.
    expect(
      process.reasonOf(
        feature,
        [
          ...answered,
          {
            body: "Needs you: Which printer?",
            createdAt: "2026-12-01T10:01:00Z",
          },
        ],
        asks,
      ),
    ).toMatchObject({ kind: "asked", text: "Which printer?" });
  });

  it("counts a marked comment written in the turn that ended in the wait, not one from an earlier wait", () => {
    const { feature, items } = tree();
    const process = readProcess({
      connections: [ado()],
      items,
      handoffs: new Map([[feature._id, "needs-you" as const]]),
    });
    const at = (time: string) => Date.parse(time);
    // An earlier wait at 09:00, answered; the thread went back to working
    // at 09:30, posted its marked comment at 09:59 and stopped; Ajour saw
    // the new wait at 10:00.
    const question = threadQuestionOf({
      id: "thread",
      workItemId: feature._id,
      state: "needs-you",
      native: { label: "Approve running pnpm install?" },
      startedAt: at("2026-12-01T08:00:00Z"),
      changedAt: at("2026-12-01T10:00:00Z"),
      history: [
        { state: "needs-you", at: at("2026-12-01T09:00:00Z") },
        { state: "working", at: at("2026-12-01T09:30:00Z") },
        { state: "needs-you", at: at("2026-12-01T10:00:00Z") },
      ],
    } as unknown as Handoff);
    const earlier = {
      body: "Needs you: A4 or Letter?",
      createdAt: "2026-12-01T08:59:00Z",
    };
    const current = {
      body: "Needs you: Which printer?",
      createdAt: "2026-12-01T09:59:00Z",
    };
    expect(process.reasonOf(feature, [earlier, current], question)).toEqual({
      kind: "asked",
      text: "Which printer?",
      at: current.createdAt,
    });
    expect(process.reasonOf(feature, [earlier], question)).toEqual({
      kind: "thread",
      text: "Approve running pnpm install?",
    });
  });

  it("keeps a review's line over the thread's question", () => {
    const { feature, items } = tree();
    const reviewing = {
      ...featurePbiTask,
      stateBuckets: { ...featurePbiTask.stateBuckets, Review: "inReview" },
    } as ProcessProfile;
    const inReview = { ...feature, sourceStatusLabel: "Review" };
    const process = readProcess({
      connections: [ado(reviewing)],
      items: items.map((item) => (item === feature ? inReview : item)),
      handoffs: new Map([[feature._id, "needs-you" as const]]),
    });
    expect(
      process.reasonOf(inReview, [], { text: "Approve?", since: 0 }),
    ).toEqual({
      kind: "review",
    });
  });

  it("reads the comments even while its thread asks, as the marker comes first", () => {
    const { feature, items } = tree();
    const process = readProcess({
      connections: [ado()],
      items,
      handoffs: new Map([[feature._id, "needs-you" as const]]),
    });
    expect(process.reasonNeedsComments(feature)).toBe(true);
  });
});
