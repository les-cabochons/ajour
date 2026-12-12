import { describe, expect, it } from "vitest";
import type { ProcessProfile } from "@ajour/shared";
import {
  readProcess,
  type ProcessConnection,
} from "@/domain/backlog/process-profiles";
import type { LocalWorkflowState, LocalWorkItem } from "@/domain/local-state";

/**
 * Spec progress (#1078): what a spec's backlog items say about how far
 * along it is, by the profile's state buckets, and whether the spec's own
 * source state disagrees.
 */

const featurePbiTask: ProcessProfile = {
  id: "feature-pbi-task",
  name: "Feature → PBI → Task",
  spec: { itemTypes: ["Feature"] },
  levels: { subitemTypes: ["Task"] },
  with: [],
  stateBuckets: {
    New: "notStarted",
    Approved: "notStarted",
    Active: "inProgress",
    Committed: "inProgress",
    "In Review": "inReview",
    Done: "done",
    Closed: "done",
    Removed: "dropped",
  },
};

const workflow: LocalWorkflowState[] = [
  { _id: "todo", name: "To do", color: "#64748b", createdAt: 0 },
  { _id: "doing", name: "In progress", color: "#d97706", createdAt: 0 },
  { _id: "review", name: "In review", color: "#7c3aed", createdAt: 0 },
  { _id: "done", name: "Done", color: "#059669", done: true, createdAt: 0 },
];

let nextId = 200;
function feature(state: string): LocalWorkItem {
  return {
    _id: "ado-1-100",
    title: "Invoice export",
    status: "active",
    source: "azure_devops",
    sourceConnectionId: "ado-1",
    sourceId: "100",
    sourceProjectName: "Billing",
    sourceWorkItemType: "Feature",
    sourceStatusLabel: state,
    sourceStatusKey: state.toLowerCase(),
    createdAt: 0,
  } as LocalWorkItem;
}

function child(
  state: string | undefined,
  extra: Partial<LocalWorkItem> = {},
): LocalWorkItem {
  const sourceId = String((nextId += 1));
  return {
    _id: `ado-1-${sourceId}`,
    title: `Item ${sourceId}`,
    status: "active",
    source: "azure_devops",
    sourceConnectionId: "ado-1",
    sourceId,
    sourceProjectName: "Billing",
    sourceWorkItemType: "Product Backlog Item",
    parentSourceId: "100",
    ...(state
      ? { sourceStatusLabel: state, sourceStatusKey: state.toLowerCase() }
      : {}),
    createdAt: 0,
    ...extra,
  } as LocalWorkItem;
}

const connections: ProcessConnection[] = [
  {
    connectionId: "ado-1",
    available: [featurePbiTask],
    settings: { profileIds: ["feature-pbi-task"] },
  },
];

function progressOf(spec: LocalWorkItem, items: LocalWorkItem[]) {
  return readProcess({
    connections,
    items: [spec, ...items],
    workflowStates: workflow,
  }).specProgressOf(spec);
}

describe("Spec progress", () => {
  it("is not started while no item has started", () => {
    expect(
      progressOf(feature("New"), [child("New"), child("Approved")]),
    ).toMatchObject({ progress: "notStarted", done: 0, total: 2 });
  });

  it("is in progress once one item has started", () => {
    expect(
      progressOf(feature("Active"), [
        child("Done"),
        child("Active"),
        child("New"),
      ]),
    ).toMatchObject({ progress: "inProgress", done: 1, total: 3 });
  });

  it("is in progress when some items are done and the rest not started", () => {
    expect(
      progressOf(feature("Active"), [child("Done"), child("New")]),
    ).toMatchObject({ progress: "inProgress", done: 1, total: 2 });
  });

  it("is in review when every remaining item is in review", () => {
    expect(
      progressOf(feature("Active"), [
        child("Done"),
        child("In Review"),
        child("In Review"),
      ]),
    ).toMatchObject({ progress: "inReview", done: 1, total: 3 });
  });

  it("is done when every item is done or dropped, and dropped items don't count", () => {
    expect(
      progressOf(feature("Closed"), [
        child("Done"),
        child("Closed", { status: "archived" }),
        child("Removed"),
      ]),
    ).toMatchObject({ progress: "done", done: 2, total: 2 });
  });

  it("is done with every item dropped, with nothing left to count", () => {
    expect(
      progressOf(feature("Active"), [child("Removed"), child("Removed")]),
    ).toMatchObject({ progress: "done", done: 0, total: 0 });
  });

  it("counts the spec's items, not their subitems", () => {
    const pbi = child("Active");
    const task = child("New", {
      sourceWorkItemType: "Task",
      parentSourceId: pbi.sourceId,
    });
    expect(progressOf(feature("Active"), [pbi, task])).toMatchObject({
      progress: "inProgress",
      done: 0,
      total: 1,
    });
  });

  it("leaves out items gone from the sync", () => {
    expect(
      progressOf(feature("New"), [
        child("New"),
        child("Active", { status: "archived", archivedByMissingSync: true }),
      ]),
    ).toMatchObject({ progress: "notStarted", total: 1 });
  });

  it("counts only synced items: one added in Ajour under the spec isn't in the source", () => {
    const spec = feature("Active");
    const manual = {
      _id: "manual-1",
      title: "Write the release note",
      status: "active",
      source: "manual",
      parentWorkItemId: spec._id,
      workflowStateId: "doing",
      createdAt: 0,
    } as LocalWorkItem;
    const reading = readProcess({
      connections,
      items: [spec, manual, child("Done")],
      workflowStates: workflow,
    });
    expect(reading.levelOf(manual)).toBe("item");
    expect(reading.specProgressOf(spec)).toMatchObject({
      progress: "done",
      done: 1,
      total: 1,
    });
    expect(progressOf(spec, [manual])).toBeUndefined();
  });

  it("reads a state the profile doesn't name by its workflow state: done, first open state, or a later one", () => {
    expect(
      progressOf(feature("New"), [
        child("Blocked", { workflowStateId: "todo" }),
        child("Waiting"),
      ]),
    ).toMatchObject({ progress: "notStarted" });
    expect(
      progressOf(feature("New"), [
        child("Blocked", { workflowStateId: "doing" }),
      ]),
    ).toMatchObject({ progress: "inProgress" });
    expect(
      progressOf(feature("New"), [
        child("Resolved", { workflowStateId: "done", status: "archived" }),
      ]),
    ).toMatchObject({ progress: "done", done: 1, total: 1 });
  });

  it("reads such a state by its source state's mapping first, so a move in Ajour alone doesn't count", () => {
    // In progress in the source, moved back to To do in Ajour.
    expect(
      progressOf(feature("New"), [
        child("Blocked", {
          workflowStateId: "todo",
          importedWorkflowStateId: "doing",
        }),
      ]),
    ).toMatchObject({ progress: "inProgress" });
    // Still To do in the source, closed in Ajour while the write waits.
    expect(
      progressOf(feature("New"), [
        child("Waiting", {
          workflowStateId: "done",
          status: "archived",
          importedWorkflowStateId: "todo",
        }),
      ]),
    ).toMatchObject({ progress: "notStarted", done: 0 });
    // Done in the source.
    expect(
      progressOf(feature("New"), [
        child("Resolved", {
          workflowStateId: "todo",
          importedWorkflowStateId: "done",
        }),
      ]),
    ).toMatchObject({ progress: "done", done: 1 });
  });

  it("is undefined for a spec with no items, an item that isn't a spec, and while no profile is on", () => {
    const spec = feature("New");
    const item = child("New");
    expect(progressOf(spec, [])).toBeUndefined();
    expect(
      readProcess({ connections, items: [spec, item] }).specProgressOf(item),
    ).toBeUndefined();
    expect(
      readProcess({
        connections: [{ connectionId: "ado-1", available: [featurePbiTask] }],
        items: [spec, item],
      }).specProgressOf(spec),
    ).toBeUndefined();
  });
});

describe("the disagreement with the spec's source state", () => {
  it("agrees when the spec's state is in the progress's bucket", () => {
    expect(progressOf(feature("Committed"), [child("Active")])).toMatchObject({
      disagrees: false,
    });
    expect(
      progressOf(feature("Committed"), [child("Active")])?.moveTo,
    ).toBeUndefined();
  });

  it("disagrees with a spec left in New while its items are in progress, and offers the profile's first in-progress state", () => {
    expect(progressOf(feature("New"), [child("Active")])).toMatchObject({
      progress: "inProgress",
      disagrees: true,
      moveTo: "Active",
    });
  });

  it("offers the first done state when every item is done", () => {
    expect(progressOf(feature("Active"), [child("Done")])).toMatchObject({
      progress: "done",
      disagrees: true,
      moveTo: "Done",
    });
  });

  it("disagrees with a spec closed while an item is still open", () => {
    expect(progressOf(feature("Closed"), [child("New")])).toMatchObject({
      disagrees: true,
      moveTo: "New",
    });
  });

  it("never disagrees with a dropped spec", () => {
    expect(progressOf(feature("Removed"), [child("Active")])).toMatchObject({
      disagrees: false,
    });
  });

  it("disagrees without a move when the profile names no state for the progress", () => {
    const github: ProcessProfile = {
      id: "matt-pocock-skills",
      name: "Matt Pocock skills",
      spec: { treeTop: true },
      with: [],
      stateBuckets: { Open: "notStarted", Closed: "done" },
    };
    const spec = {
      ...feature("Open"),
      source: "github",
      sourceWorkItemType: "Issue",
    } as LocalWorkItem;
    const items = [
      { ...child("Closed"), source: "github", sourceWorkItemType: "Issue" },
      { ...child("Open"), source: "github", sourceWorkItemType: "Issue" },
    ] as LocalWorkItem[];
    const progress = readProcess({
      connections: [
        {
          connectionId: "ado-1",
          available: [github],
          settings: { profileIds: ["matt-pocock-skills"] },
        },
      ],
      items: [spec, ...items],
    }).specProgressOf(spec);
    expect(progress).toMatchObject({ progress: "inProgress", disagrees: true });
    expect(progress?.moveTo).toBeUndefined();
  });

  it("matches the profile's state names whatever their case", () => {
    expect(progressOf(feature("new"), [child("ACTIVE")])).toMatchObject({
      progress: "inProgress",
      disagrees: true,
      moveTo: "Active",
    });
  });
});

describe("a source state's bucket for the mappings", () => {
  const custom: ProcessProfile = {
    ...featurePbiTask,
    id: "custom",
    name: "Custom",
    stateBuckets: { Active: "inReview", Doing: "inProgress" },
  };
  const process = readProcess({
    connections: [
      {
        connectionId: "ado-1",
        available: [custom, featurePbiTask],
        settings: {
          profileIds: ["feature-pbi-task"],
          projects: { Payroll: ["custom", "feature-pbi-task"] },
        },
      },
    ],
  });

  it("is the first turned-on profile's for the source project that names the state", () => {
    const billing = {
      sourceConnectionId: "ado-1",
      sourceProjectName: "Billing",
    };
    const payroll = {
      sourceConnectionId: "ado-1",
      sourceProjectName: "Payroll",
    };
    // Billing follows the connection's list; Payroll has its own.
    expect(process.stateBucketOf(billing, "active")).toEqual({
      bucket: "inProgress",
      projectOwn: false,
    });
    expect(process.stateBucketOf(payroll, "Active")).toEqual({
      bucket: "inReview",
      projectOwn: true,
    });
    expect(process.stateBucketOf(payroll, "Removed")).toEqual({
      bucket: "dropped",
      projectOwn: true,
    });
    expect(process.stateBucketOf(billing, "Doing")).toBeUndefined();
    expect(
      process.stateBucketOf({ sourceConnectionId: "other" }, "Active"),
    ).toBeUndefined();
  });
});
