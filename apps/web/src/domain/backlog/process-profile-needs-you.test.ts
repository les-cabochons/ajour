import { describe, expect, it } from "vitest";
import type { ProcessProfile } from "@ajour/shared";
import {
  readProcess,
  type ProcessConnection,
} from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";

/**
 * Needs you (#1081): exactly the items in a spec that are with the user,
 * and why: the newest tracker comment that starts with the profile's
 * marker, or Review for an item in a review state.
 */

const featurePbiTask: ProcessProfile = {
  id: "feature-pbi-task",
  name: "Feature → PBI → Task",
  spec: { itemTypes: ["Feature"] },
  levels: { subitemTypes: ["Task"] },
  with: [
    { when: { labels: ["ready-for-human"] }, with: "you" },
    { when: { labels: ["ready-for-agent"] }, with: "agent" },
  ],
  reasonMarker: "Needs you:",
  stateBuckets: {
    "To Do": "notStarted",
    "In Review": "inReview",
    Done: "done",
  },
};

function synced(
  sourceId: string,
  extra: Partial<LocalWorkItem> = {},
): LocalWorkItem {
  return {
    _id: `ado-${sourceId}`,
    title: `Item ${sourceId}`,
    status: "active",
    source: "azure_devops",
    sourceConnectionId: "ado-1",
    sourceId,
    sourceProjectName: "Fabrikam",
    sourceStatusLabel: "To Do",
    createdAt: 0,
    ...extra,
  } as LocalWorkItem;
}

const human = [{ name: "ready-for-human" }];

const ado: ProcessConnection = {
  connectionId: "ado-1",
  available: [featurePbiTask],
  settings: { profileIds: ["feature-pbi-task"] },
};

/** A Feature with two PBIs; the second has a Task under it. */
function tree() {
  const feature = synced("100", { sourceWorkItemType: "Feature" });
  const first = synced("101", {
    sourceWorkItemType: "Product Backlog Item",
    parentSourceId: "100",
    labels: human,
  });
  const second = synced("102", {
    sourceWorkItemType: "Product Backlog Item",
    parentSourceId: "100",
  });
  const task = synced("103", {
    sourceWorkItemType: "Task",
    parentSourceId: "102",
    labels: human,
  });
  return {
    feature,
    first,
    second,
    task,
    items: [feature, first, second, task],
  };
}

describe("what needs the user", () => {
  it("lists exactly the items with the user, subitems included, never their parents", () => {
    const { first, task, items } = tree();
    const process = readProcess({ connections: [ado], items });
    expect(process.needsYou()).toEqual([first, task]);
  });

  it("leaves out done, archived and manual items, and items outside every spec", () => {
    const { feature, first, items } = tree();
    const done = synced("104", {
      parentSourceId: "100",
      labels: human,
      sourceStatusLabel: "Done",
    });
    const archived = synced("105", {
      parentSourceId: "100",
      labels: human,
      status: "archived",
    });
    const manual = {
      ...synced("106", { labels: human }),
      source: "manual",
      parentWorkItemId: feature._id,
    } as LocalWorkItem;
    const loose = synced("200", { labels: human });
    const process = readProcess({
      connections: [ado],
      items: [...items, done, archived, manual, loose],
    });
    expect(process.needsYou()).not.toContain(done);
    expect(process.needsYou()).not.toContain(archived);
    expect(process.needsYou()).not.toContain(manual);
    expect(process.needsYou()).not.toContain(loose);
    expect(process.needsYou()).toContain(first);
  });

  it("reads done and dropped as Spec progress does, whatever the state's case", () => {
    const { feature, first, items } = tree();
    const dropping = {
      ...ado,
      available: [
        {
          ...featurePbiTask,
          stateBuckets: { ...featurePbiTask.stateBuckets, Removed: "dropped" },
        } satisfies ProcessProfile,
      ],
    };
    const removed = synced("104", {
      parentSourceId: "100",
      labels: human,
      sourceStatusLabel: "removed",
    });
    const process = readProcess({
      connections: [dropping],
      items: [...items, removed],
    });
    expect(process.needsYou()).toEqual([first, items[3]]);
    expect(process.needYouCount(feature)).toBe(2);
  });

  it("lists a spec whose handoff waits on the user", () => {
    const { feature, items } = tree();
    const process = readProcess({
      connections: [ado],
      items,
      handoffs: new Map([[feature._id, "needs-you"]]),
    });
    expect(process.needsYou()[0]).toBe(feature);
  });

  it("drops an item as soon as its With changes", () => {
    const { first, items } = tree();
    const handedBack = { ...first, labels: [{ name: "ready-for-agent" }] };
    const process = readProcess({
      connections: [ado],
      items: items.map((item) => (item === first ? handedBack : item)),
    });
    expect(process.needsYou()).not.toContain(handedBack);
  });

  it("lists nothing while no profile is on", () => {
    const { items } = tree();
    const off = { ...ado, settings: undefined };
    expect(readProcess({ connections: [off], items }).needsYou()).toEqual([]);
  });
});

describe("why an item needs the user", () => {
  const comment = (body: string, createdAt: string) => ({ body, createdAt });

  it("is the newest comment that starts with the profile's marker, as written", () => {
    const { first, items } = tree();
    const process = readProcess({ connections: [ado], items });
    expect(
      process.reasonOf(first, [
        comment("Needs you: which paper size?", "2026-12-01T10:00:00Z"),
        comment(
          "Needs you:  I need the staging SMTP host\nand an app password.",
          "2026-12-02T10:00:00Z",
        ),
        comment("Thanks, on it.", "2026-12-03T10:00:00Z"),
      ]),
    ).toEqual({
      kind: "asked",
      text: "I need the staging SMTP host and an app password.",
      at: "2026-12-02T10:00:00Z",
    });
  });

  it("is Review for an item in a review state, comments or not", () => {
    const { first, items } = tree();
    const inReview = { ...first, sourceStatusLabel: "In Review" };
    const process = readProcess({
      connections: [ado],
      items: items.map((item) => (item === first ? inReview : item)),
    });
    expect(process.reasonOf(inReview)).toEqual({ kind: "review" });
    expect(
      process.reasonOf(inReview, [comment("Needs you: look", "2026-12-01")]),
    ).toEqual({ kind: "review" });
  });

  it("is unknown without a marked comment, or while the comments aren't read", () => {
    const { first, items } = tree();
    const process = readProcess({ connections: [ado], items });
    expect(process.reasonOf(first)).toBeUndefined();
    expect(
      process.reasonOf(first, [comment("Please have a look", "2026-12-01")]),
    ).toBeUndefined();
    // A marker in the middle isn't the agent's ask.
    expect(
      process.reasonOf(first, [comment("FYI Needs you: no", "2026-12-01")]),
    ).toBeUndefined();
  });

  it("needs a marker from the profile to read comments", () => {
    const { first, items } = tree();
    const unmarked = { ...featurePbiTask, reasonMarker: undefined };
    const process = readProcess({
      connections: [{ ...ado, available: [unmarked] }],
      items,
    });
    expect(
      process.reasonOf(first, [comment("Needs you: look", "2026-12-01")]),
    ).toBeUndefined();
  });

  it("asks for comments only where a marked one can give the reason", () => {
    const { first, second, items } = tree();
    const inReview = { ...first, sourceStatusLabel: "In Review" };
    const marked = readProcess({ connections: [ado], items });
    expect(marked.reasonNeedsComments(first)).toBe(true);
    expect(marked.reasonNeedsComments(second)).toBe(false);
    const reviewing = readProcess({
      connections: [ado],
      items: items.map((item) => (item === first ? inReview : item)),
    });
    expect(reviewing.reasonNeedsComments(inReview)).toBe(false);
    const unmarked = readProcess({
      connections: [
        { ...ado, available: [{ ...featurePbiTask, reasonMarker: undefined }] },
      ],
      items,
    });
    expect(unmarked.reasonNeedsComments(first)).toBe(false);
  });

  it("is nothing for an item that doesn't need the user", () => {
    const { second, items } = tree();
    const process = readProcess({ connections: [ado], items });
    expect(
      process.reasonOf(second, [comment("Needs you: look", "2026-12-01")]),
    ).toBeUndefined();
  });
});
