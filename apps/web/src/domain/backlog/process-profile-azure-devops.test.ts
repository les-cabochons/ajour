import { describe, expect, it } from "vitest";
import {
  processProfilesCapabilitySchema,
  type BacklogPerson,
} from "@ajour/shared";
import azureDevOpsPlugin from "../../../../desktop/fixtures/ajour-plugins-azure-devops-process-profiles-plugin.json";
import {
  planWithChange,
  readProcess,
  type ProcessAssignee,
  type ProcessConnection,
  type ProcessWithTarget,
} from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";

/**
 * The Azure DevOps plugin's "Feature → PBI → Task" profile (#1090), as the
 * plugin ships it: read from the plugin.json the desktop catalog test
 * installs, a copy of the plugins commit its entry was built from. The tree
 * below has the shape the example spec tree showed (#1071): a Feature, its
 * PBIs, and Tasks under them that carry the triage tags, every tagged Task
 * assigned to the user because agents work under the user's identity.
 * Names, people and ids are invented.
 */

const [featurePbiTask, ...others] = processProfilesCapabilitySchema.parse(
  azureDevOpsPlugin.capabilities.connector.processProfiles,
);
const profile = featurePbiTask!;

const me: BacklogPerson = { id: "robin@example.test", displayName: "Robin" };
const kai: BacklogPerson = { id: "kai@example.test", displayName: "Kai" };
const runner: BacklogPerson = {
  id: "runner@example.test",
  displayName: "Runner",
};

const tagged = (...names: string[]) => names.map((name) => ({ name }));

function workItem(
  sourceId: string,
  sourceWorkItemType: string,
  extra: Partial<LocalWorkItem> = {},
): LocalWorkItem {
  return {
    _id: `ado-${sourceId}`,
    title: `${sourceWorkItemType} ${sourceId}`,
    status: "active",
    source: "azure_devops",
    sourceConnectionId: "ado-1",
    sourceId,
    sourceProjectName: "Garden",
    sourceWorkItemType,
    assignee: null,
    labels: [],
    createdAt: 0,
    ...extra,
  } as LocalWorkItem;
}

const task = (
  sourceId: string,
  parentSourceId: string,
  extra: Partial<LocalWorkItem> = {},
) =>
  workItem(sourceId, "Task", {
    parentSourceId,
    sourceStatusLabel: "To Do",
    ...extra,
  });

/** A Feature with four PBIs, and Tasks under the first two. */
function exampleTree() {
  const epic = workItem("10", "Epic", { sourceStatusLabel: "In Progress" });
  const feature = workItem("100", "Feature", {
    parentSourceId: "10",
    sourceStatusLabel: "In Progress",
    assignee: me,
  });
  const pbi = (
    sourceId: string,
    sourceStatusLabel: string,
    extra: Partial<LocalWorkItem> = {},
  ) =>
    workItem(sourceId, "Product Backlog Item", {
      parentSourceId: "100",
      sourceStatusLabel,
      // A project's own flow tag, which the profile ignores.
      labels: tagged("release-train"),
      ...extra,
    });
  const pbis = {
    started: pbi("101", "Committed"),
    fresh: pbi("102", "New", { assignee: me }),
    done: pbi("103", "Done", { status: "archived" }),
    removed: pbi("104", "Removed", { status: "archived" }),
  };
  const tasks = {
    forAgent: task("201", "101", {
      labels: tagged("ready-for-agent", "release-train"),
      assignee: me,
    }),
    forYou: task("202", "101", {
      labels: tagged("ready-for-human", "release-train"),
      assignee: me,
    }),
    agentDone: task("203", "101", {
      labels: tagged("ready-for-agent"),
      assignee: me,
      sourceStatusLabel: "Done",
      status: "archived",
    }),
    untagged: task("204", "101"),
    yoursUntagged: task("205", "102", {
      sourceStatusLabel: "In Progress",
      assignee: me,
    }),
    runnerHas: task("206", "102", { assignee: runner }),
    kaiHas: task("207", "102", { assignee: kai }),
    removedForYou: task("208", "102", {
      labels: tagged("ready-for-human"),
      assignee: me,
      sourceStatusLabel: "Removed",
      status: "archived",
    }),
  };
  const items = [
    epic,
    feature,
    ...Object.values(pbis),
    ...Object.values(tasks),
  ];
  return { epic, feature, pbis, tasks, items };
}

function azureDevOps(
  extra: Partial<ProcessConnection> = {},
): ProcessConnection {
  return {
    connectionId: "ado-1",
    available: [profile],
    settings: { profileIds: [profile.id], agentAccounts: [runner] },
    me: me.id,
    viewer: me,
    toolName: "Azure DevOps",
    writes: { state: true, labels: true, assignee: true },
    ...extra,
  };
}

function read(items: LocalWorkItem[], connection = azureDevOps()) {
  return readProcess({ connections: [connection], items });
}

describe("the Azure DevOps plugin's Feature → PBI → Task profile", () => {
  it("is the one profile the plugin ships", () => {
    expect(others).toEqual([]);
    expect([profile.id, profile.name]).toEqual([
      "feature-pbi-task",
      "Feature → PBI → Task",
    ]);
  });

  it("makes a Feature the spec, and nothing above it", () => {
    const { epic, feature, pbis, tasks, items } = exampleTree();
    const process = read(items);
    expect(process.specOf(feature)).toEqual({ spec: feature, profile });
    for (const item of [...Object.values(pbis), ...Object.values(tasks)]) {
      expect(process.specOf(item)?.spec).toBe(feature);
    }
    // The Epic above the Feature belongs to no spec.
    expect(process.specOf(epic)).toBeUndefined();
    expect(process.withOf(epic)).toBeUndefined();
  });

  it("counts as the user's own work only what is assigned to them or with them (#1154)", () => {
    const { epic, feature, pbis, tasks, items } = exampleTree();
    const process = read(items);
    // Assigned to the user, or with them by the triage tags.
    expect(process.isUsers(feature)).toBe(true);
    expect(process.isUsers(pbis.fresh)).toBe(true);
    expect(process.isUsers(tasks.forYou)).toBe(true);
    expect(process.isUsers(tasks.forAgent)).toBe(true);
    // Brought in by the spec's tree: a teammate's, an agent's, no one's.
    expect(process.isUsers(pbis.started)).toBe(false);
    expect(process.isUsers(tasks.kaiHas)).toBe(false);
    expect(process.isUsers(tasks.runnerHas)).toBe(false);
    expect(process.isUsers(tasks.untagged)).toBe(false);
    // Outside every spec, the connection's own sync brought it.
    expect(process.isUsers(epic)).toBe(true);
    // A manual subitem is always the user's.
    const manual = {
      ...task("299", "101"),
      source: "manual",
      sourceConnectionId: undefined,
    } as LocalWorkItem;
    expect(process.isUsers(manual)).toBe(true);
  });

  it("counts every item as the user's while Ajour can't tell who the user is, or no profile is on (#1154)", () => {
    const { pbis, items } = exampleTree();
    expect(
      read(items, azureDevOps({ me: undefined })).isUsers(pbis.started),
    ).toBe(true);
    expect(
      read(items, azureDevOps({ settings: { profileIds: [] } })).isUsers(
        pbis.started,
      ),
    ).toBe(true);
    // A plugin that doesn't send the assignee says nothing either way.
    const unknown = { ...pbis.started, assignee: undefined } as LocalWorkItem;
    expect(read([...items, unknown]).isUsers(unknown)).toBe(true);
  });

  it("makes any child of the Feature a backlog item, and what is under those subitems", () => {
    const { feature, pbis, tasks, items } = exampleTree();
    // A Task right under the Feature is a backlog item; a Bug under a PBI a subitem.
    const lone = task("209", "100");
    const bug = workItem("210", "Bug", { parentSourceId: "101" });
    const process = read([...items, lone, bug]);
    expect(process.levelOf(feature)).toBe("spec");
    expect(process.levelOf(pbis.started)).toBe("item");
    expect(process.levelOf(lone)).toBe("item");
    expect(process.levelOf(tasks.forAgent)).toBe("subitem");
    expect(process.levelOf(bug)).toBe("subitem");
  });

  it("reads who has each work item from the triage tags first, then a Task's assignee", () => {
    const { feature, pbis, tasks, items } = exampleTree();
    const process = read(items);
    const withOf = (item: LocalWorkItem) => process.withOf(item)?.with;
    expect(withOf(tasks.forAgent)).toBe("agent");
    expect(withOf(tasks.forYou)).toBe("you");
    expect(withOf(tasks.untagged)).toBe("nobody");
    expect(withOf(tasks.yoursUntagged)).toBe("you");
    expect(withOf(tasks.runnerHas)).toBe("agent");
    // Someone else's untagged Task: no rule names them, so nobody.
    expect(withOf(tasks.kaiHas)).toBe("nobody");
    // ready-for-agent outlives Done, and a removed Task waits on no one.
    expect(withOf(tasks.agentDone)).toBe("nobody");
    expect(withOf(tasks.removedForYou)).toBe("nobody");
    // PBIs carry no triage tag: nobody, even assigned to the user.
    expect(withOf(pbis.started)).toBe("nobody");
    expect(withOf(pbis.fresh)).toBe("nobody");
    expect(withOf(feature)).toBe("nobody");
  });

  it("counts a PBI's \"n need you\" from its Tasks, and the spec's from all of them", () => {
    const { feature, pbis, items } = exampleTree();
    const process = read(items);
    expect(process.needYouCount(pbis.started)).toBe(1);
    expect(process.needYouCount(pbis.fresh)).toBe(1);
    expect(process.needYouCount(feature)).toBe(2);
  });

  it("counts Spec progress by the PBIs' states, not the Tasks'", () => {
    const { feature, items } = exampleTree();
    // Committed is in progress, New not started, Done done, Removed dropped.
    expect(read(items).specProgressOf(feature)).toEqual({
      progress: "inProgress",
      done: 1,
      total: 3,
      disagrees: false,
    });
    // A Feature left in New disagrees, and In Progress is the move.
    const leftNew = { ...feature, sourceStatusLabel: "New" };
    const withLeftNew = items.map((item) =>
      item === feature ? leftNew : item,
    );
    expect(read(withLeftNew).specProgressOf(leftNew)).toMatchObject({
      progress: "inProgress",
      disagrees: true,
      moveTo: "In Progress",
    });
  });

  it("offers Done when every PBI is done or removed", () => {
    const feature = workItem("100", "Feature", {
      sourceStatusLabel: "In Progress",
    });
    const items = [
      feature,
      workItem("101", "Product Backlog Item", {
        parentSourceId: "100",
        sourceStatusLabel: "Done",
        status: "archived",
      }),
      workItem("102", "Product Backlog Item", {
        parentSourceId: "100",
        sourceStatusLabel: "Removed",
        status: "archived",
      }),
    ];
    expect(read(items).specProgressOf(feature)).toEqual({
      progress: "done",
      done: 1,
      total: 1,
      disagrees: true,
      moveTo: "Done",
    });
  });

  it("shows a spec in review when every remaining PBI is Resolved", () => {
    const feature = workItem("100", "Feature", { sourceStatusLabel: "Active" });
    const pbi = (sourceId: string, sourceStatusLabel: string) =>
      workItem(sourceId, "Product Backlog Item", {
        parentSourceId: "100",
        sourceStatusLabel,
      });
    const items = [
      feature,
      pbi("101", "Resolved"),
      pbi("102", "Resolved"),
      { ...pbi("103", "Closed"), status: "archived" as const },
    ];
    expect(read(items).specProgressOf(feature)).toEqual({
      progress: "inReview",
      done: 1,
      total: 3,
      disagrees: true,
      moveTo: "Resolved",
    });
  });

  it("buckets the Scrum states and leaves the others to their state category", () => {
    const process = read(exampleTree().items);
    const ref = { sourceConnectionId: "ado-1", sourceProjectName: "Garden" };
    const bucket = (state: string) => process.stateBucketOf(ref, state)?.bucket;
    expect(
      [
        "New",
        "Approved",
        "Committed",
        "In Progress",
        "Resolved",
        "Done",
        "Closed",
        "Removed",
      ].map(bucket),
    ).toEqual([
      "notStarted",
      "notStarted",
      "inProgress",
      "inProgress",
      "inReview",
      "done",
      "done",
      "dropped",
    ]);
    // Task's To Do and a process's own states fall back to their category.
    expect(bucket("To Do")).toBeUndefined();
    expect(bucket("Ready to test")).toBeUndefined();
  });

  it("creates a spec, its items and their subitems as types its own rules read back", () => {
    const { createAs } = profile;
    expect(createAs).toEqual({
      spec: { itemType: "Feature" },
      item: { itemType: "Product Backlog Item" },
      subitem: { itemType: "Task" },
    });
    // No triage tag on creation: the With change on creation adds it.
    const spec = workItem("300", createAs!.spec!.itemType!);
    const item = workItem("301", createAs!.item!.itemType!, {
      parentSourceId: "300",
    });
    const subitem = workItem("302", createAs!.subitem!.itemType!, {
      parentSourceId: "301",
    });
    const process = read([spec, item, subitem]);
    expect(
      [spec, item, subitem].map((entry) => process.levelOf(entry)),
    ).toEqual(["spec", "item", "subitem"]);
    expect(process.withOf(subitem)?.with).toBe("nobody");
  });

  describe("its With changes", () => {
    const tagSets = [
      [],
      ["ready-for-human"],
      ["ready-for-agent"],
      ["ready-for-human", "ready-for-agent"],
      ["release-train"],
    ];
    const assignees: readonly ProcessAssignee[] = [
      "me",
      "agent",
      "someoneElse",
      "nobody",
    ];
    const facts = (done: boolean) =>
      ["Task", "Product Backlog Item"].flatMap((itemType) =>
        tagSets.flatMap((labels) =>
          assignees.map((assignee) => ({
            labels,
            state: done ? "Done" : "To Do",
            assignee,
            itemType,
            done,
          })),
        ),
      );

    it.each<ProcessWithTarget>(["you", "agent", "nobody"])(
      "put every open work item with %s",
      (target) => {
        const missed = facts(false)
          .map((item) => ({
            item,
            plan: planWithChange(profile, item, target),
          }))
          .filter(({ plan }) => plan.kind !== "write");
        expect(missed).toEqual([]);
      },
    );

    it("write the tags each With needs, and clear the other", () => {
      const forAgent = {
        labels: ["ready-for-agent", "release-train"],
        state: "To Do",
        assignee: "me" as const,
        itemType: "Task",
        done: false,
      };
      expect(planWithChange(profile, forAgent, "you")).toMatchObject({
        kind: "write",
        after: { labels: ["release-train", "ready-for-human"], assignee: "me" },
      });
      // Nobody clears both tags and the assignee: a Task left assigned to
      // the user would be with the user.
      expect(planWithChange(profile, forAgent, "nobody")).toMatchObject({
        kind: "write",
        after: { labels: ["release-train"], assignee: "nobody" },
      });
      const forYou = { ...forAgent, labels: ["ready-for-human"] };
      expect(planWithChange(profile, forYou, "agent")).toMatchObject({
        kind: "write",
        after: { labels: ["ready-for-agent"], assignee: "me" },
      });
    });

    it("refuse to put a done work item with you or an agent, and put it with nobody", () => {
      for (const item of facts(true)) {
        expect(planWithChange(profile, item, "nobody").kind).toBe("write");
        for (const target of ["you", "agent"] as const) {
          expect(planWithChange(profile, item, target)).toEqual({
            kind: "refused",
            reason: `Feature → PBI → Task can't put this item with ${target === "you" ? "you" : "an agent"}: its rules would leave it with nobody.`,
          });
        }
      }
    });
  });

  describe("Settle's hand-back", () => {
    it("tags a Task with you ready-for-agent and keeps you assigned", () => {
      const { tasks, items } = exampleTree();
      expect(read(items).handBackOf(tasks.forYou)).toEqual({
        kind: "handBack",
        change: {
          addLabels: ["ready-for-agent"],
          removeLabels: ["ready-for-human"],
        },
      });
      // An untagged Task of yours only gains the tag.
      expect(read(items).handBackOf(tasks.yoursUntagged)).toEqual({
        kind: "handBack",
        change: { addLabels: ["ready-for-agent"] },
      });
    });

    it("hands back nothing for a work item that isn't with you", () => {
      const { pbis, tasks, items } = exampleTree();
      const process = read(items);
      for (const item of [tasks.forAgent, tasks.untagged, pbis.started]) {
        expect(process.handBackOf(item)).toBeUndefined();
      }
    });

    it("says why when the settle finishes the Task, or the plugin can't write tags", () => {
      const { tasks, items } = exampleTree();
      expect(
        read(items).handBackOf(tasks.forYou, {
          state: { name: "Done", done: true },
        }),
      ).toEqual({
        kind: "refused",
        reason:
          "Feature → PBI → Task can't put this item with an agent: its rules would leave it with nobody.",
      });
      expect(
        read(
          items,
          azureDevOps({
            writes: { state: true, labels: false, assignee: true },
          }),
        ).handBackOf(tasks.forYou),
      ).toEqual({
        kind: "refused",
        reason: "Azure DevOps can't write labels.",
      });
    });
  });
});
