import { describe, expect, it } from "vitest";
import type { LocalAppState } from "@/domain/local-state";
import {
  acceptRemoteEstimateValue,
  addWorkItem,
  deleteWorkItem,
  dismissEstimateIssue,
  keepLocalEstimateConflict,
  normalizePersistedWorkItem,
  updateWorkItem,
} from "@/domain/backlog/work-item-transitions";
import {
  archiveBacklogItem,
  failSourceWrite,
} from "@/domain/backlog/backlog-item-lifecycle";

function createState(overrides: Partial<LocalAppState> = {}): LocalAppState {
  return {
    user: {
      _id: "local-user",
      name: "Local User",
      email: "local@example.com",
    },
    projects: [],
    rules: [],
    segments: [],
    dismissedSegmentIds: [],
    editedBlocks: [],
    importedBrowserDrafts: [],
    timers: [],
    timesheetEntries: [],
    timesheetImportDrafts: [],
    commitPromptedWeeks: [],
    timesheetTombstones: [],
    lockedWeeks: [],
    workItems: [],
    workflowStates: [],
    workflowStateMappings: [],
    workflowStateWriteRules: [],
    backlogSortMode: "custom",
    capture: {
      urlMode: "sanitized_path",
      titleMode: "normalized",
      blockedDomains: [],
      sensitiveDomains: [],
      maxPathSegments: 4,
    },
    userPreferences: {
      themeMode: "system",
      updateTrack: "stable",
      projectDataShapeId: "default",
      weeklyTimeViewStyle: "grid",
      weeklyCapacityTargets: {
        monday: 8,
        tuesday: 8,
        wednesday: 8,
        thursday: 8,
        friday: 8,
        saturday: 0,
        sunday: 0,
      },
      warnWhenOverCapacity: true,
      warnWhenSubmittingUnderCapacity: true,
      closeParentSubitems: "ask",
    },
    updatedAt: 0,
    ...overrides,
  };
}

function createFactories() {
  let nextId = 1;

  return {
    createId: () => `work-item-${nextId++}`,
    now: () => 100,
  };
}

describe("work item transitions", () => {
  it("keeps retired built-in connector work as manual local data", () => {
    const workItem = normalizePersistedWorkItem(
      {
        _id: "legacy-item",
        title: "Imported meeting task",
        status: "active",
        source: "outlook",
        sourceId: "event-1",
        sourceExternalId: "event-1",
        sourceConnectionId: "legacy-connection",
        sourceConnectionLabel: "Calendar",
        parentSourceId: "legacy-parent",
        keepWhenMissingFromSync: true,
        createdAt: 1,
      },
      () => 100,
    );

    expect(workItem).toMatchObject({
      _id: "legacy-item",
      title: "Imported meeting task",
      source: "manual",
      keepWhenMissingFromSync: false,
      archivedByMissingSync: false,
    });
    expect(workItem.sourceId).toBeUndefined();
    expect(workItem.sourceExternalId).toBeUndefined();
    expect(workItem.sourceConnectionId).toBeUndefined();
    expect(workItem.sourceConnectionLabel).toBeUndefined();
    expect(workItem.parentSourceId).toBeUndefined();
  });

  it("reads a stored note as the description", () => {
    const stored = {
      _id: "item",
      title: "Item",
      source: "manual",
      note: "Context",
      createdAt: 1,
    };
    const workItem = normalizePersistedWorkItem(stored, () => 100);

    expect(workItem.description).toBe("Context");
    expect(workItem).not.toHaveProperty("note");
  });

  it("keeps a synced item's description sync state and drops a malformed one", () => {
    const kept = normalizePersistedWorkItem(
      {
        _id: "item",
        title: "Item",
        source: "azure_devops",
        sourceId: "https://dev.azure.com/contoso/Portal/_workitems/edit/1",
        description: "Mine",
        descriptionSync: {
          baseline: "Old",
          remote: "Theirs",
          lost: ["underline", 4],
          conflict: { detectedAt: 5, localText: "Mine", remoteText: "Theirs" },
          stray: true,
        },
        createdAt: 1,
      } as never,
      () => 100,
    );
    expect(kept.descriptionSync).toEqual({
      baseline: "Old",
      remote: "Theirs",
      lost: ["underline"],
      conflict: { detectedAt: 5, localText: "Mine", remoteText: "Theirs" },
    });

    const dropped = normalizePersistedWorkItem(
      {
        _id: "item",
        title: "Item",
        source: "azure_devops",
        descriptionSync: { baseline: "A" },
        createdAt: 1,
      } as never,
      () => 100,
    );
    expect(dropped.descriptionSync).toBeUndefined();

    const manual = normalizePersistedWorkItem(
      {
        _id: "item",
        title: "Item",
        source: "manual",
        descriptionSync: { remote: "A" },
        createdAt: 1,
      } as never,
      () => 100,
    );
    expect(manual.descriptionSync).toBeUndefined();
  });

  it("keeps the description when a stored item has both fields", () => {
    const workItem = normalizePersistedWorkItem(
      {
        _id: "item",
        title: "Item",
        source: "manual",
        description: "Current",
        note: "Old",
        createdAt: 1,
      },
      () => 100,
    );

    expect(workItem.description).toBe("Current");
  });

  it("creates a subtask that follows its parent mapping", () => {
    const factories = createFactories();
    const parent = addWorkItem(
      createState(),
      {
        title: "Parent",
        projectId: "project-1",
        taskId: "task-1",
      },
      factories,
    );
    const child = addWorkItem(
      parent.state,
      {
        title: "Child",
        parentWorkItemId: parent.result,
      },
      factories,
    );

    expect(child.state.workItems[0]).not.toHaveProperty("hierarchyLevel");
    expect(child.state.workItems[0]).toMatchObject({
      _id: child.result,
      parentWorkItemId: parent.result,
      projectId: "project-1",
      taskId: "task-1",
      inheritsParentMapping: true,
      priority: undefined,
    });
  });

  it("propagates parent mapping changes only to inheriting children", () => {
    const factories = createFactories();
    const parent = addWorkItem(
      createState(),
      {
        title: "Parent",
        projectId: "project-1",
        taskId: "task-1",
      },
      factories,
    );
    const inheritedChild = addWorkItem(
      parent.state,
      {
        title: "Inherited child",
        parentWorkItemId: parent.result,
      },
      factories,
    );
    const independentChild = addWorkItem(
      inheritedChild.state,
      {
        title: "Independent child",
        parentWorkItemId: parent.result,
        projectId: "project-2",
        taskId: "task-2",
      },
      factories,
    );
    const updated = updateWorkItem(independentChild.state, parent.result, {
      projectId: "project-3",
      taskId: "task-3",
    });

    expect(
      updated.workItems.find((item) => item._id === inheritedChild.result),
    ).toMatchObject({
      projectId: "project-3",
      taskId: "task-3",
      inheritsParentMapping: true,
    });
    expect(
      updated.workItems.find((item) => item._id === independentChild.result),
    ).toMatchObject({
      projectId: "project-2",
      taskId: "task-2",
      inheritsParentMapping: false,
    });
  });

  it("honors an explicit independent mapping when mapping fields also change", () => {
    const factories = createFactories();
    const parent = addWorkItem(
      createState(),
      { title: "Parent", projectId: "project-1", taskId: "task-1" },
      factories,
    );
    const child = addWorkItem(
      parent.state,
      { title: "Child", parentWorkItemId: parent.result },
      factories,
    );
    const updated = updateWorkItem(child.state, child.result, {
      projectId: "project-2",
      taskId: "task-2",
      inheritsParentMapping: false,
    });

    expect(updated.workItems[0]).toMatchObject({
      projectId: "project-2",
      taskId: "task-2",
      inheritsParentMapping: false,
    });
  });

  it("rejects an empty edited title", () => {
    const created = addWorkItem(
      createState(),
      { title: "Task" },
      createFactories(),
    );

    expect(() =>
      updateWorkItem(created.state, created.result, { title: "  " }),
    ).toThrow("Work item title is required.");
  });

  it("nests a subitem under a subitem, and an item that has subitems under another", () => {
    const factories = createFactories();
    const top = addWorkItem(createState(), { title: "Top" }, factories);
    const child = addWorkItem(
      top.state,
      { title: "Child", parentWorkItemId: top.result },
      factories,
    );
    const grandchild = addWorkItem(
      child.state,
      { title: "Grandchild", parentWorkItemId: child.result },
      factories,
    );
    const otherTop = addWorkItem(
      grandchild.state,
      { title: "Other top" },
      factories,
    );

    const moved = updateWorkItem(otherTop.state, top.result, {
      parentWorkItemId: otherTop.result,
    });

    const byTitle = (title: string) =>
      moved.workItems.find((item) => item.title === title)!;
    expect(byTitle("Grandchild").parentWorkItemId).toBe(child.result);
    expect(byTitle("Child").parentWorkItemId).toBe(top.result);
    expect(byTitle("Top").parentWorkItemId).toBe(otherTop.result);
  });

  it("refuses to nest an item under one of its own descendants", () => {
    const factories = createFactories();
    const top = addWorkItem(createState(), { title: "Top" }, factories);
    const child = addWorkItem(
      top.state,
      { title: "Child", parentWorkItemId: top.result },
      factories,
    );
    const grandchild = addWorkItem(
      child.state,
      { title: "Grandchild", parentWorkItemId: child.result },
      factories,
    );

    expect(() =>
      updateWorkItem(grandchild.state, top.result, {
        parentWorkItemId: grandchild.result,
      }),
    ).toThrow("An item cannot be nested under one of its own subitems.");
  });

  it("passes a top item's new mapping down to inheriting items three levels deep", () => {
    const factories = createFactories();
    const top = addWorkItem(
      createState(),
      { title: "Top", projectId: "project-1", taskId: "task-1" },
      factories,
    );
    const child = addWorkItem(
      top.state,
      { title: "Child", parentWorkItemId: top.result },
      factories,
    );
    const grandchild = addWorkItem(
      child.state,
      { title: "Grandchild", parentWorkItemId: child.result },
      factories,
    );
    const own = addWorkItem(
      grandchild.state,
      {
        title: "Own",
        parentWorkItemId: child.result,
        projectId: "project-2",
        taskId: "task-2",
      },
      factories,
    );

    const changed = updateWorkItem(own.state, top.result, {
      projectId: "project-3",
      taskId: "task-3",
    });

    const mapping = (title: string) => {
      const item = changed.workItems.find(
        (candidate) => candidate.title === title,
      )!;
      return [item.projectId, item.taskId];
    };
    expect(mapping("Grandchild")).toEqual(["project-3", "task-3"]);
    expect(mapping("Child")).toEqual(["project-3", "task-3"]);
    expect(mapping("Own")).toEqual(["project-2", "task-2"]);
  });

  it("gives a subtree nested under a mapped item that item's mapping at every inheriting level", () => {
    const factories = createFactories();
    const mapped = addWorkItem(
      createState(),
      { title: "Mapped", projectId: "project-1", taskId: "task-1" },
      factories,
    );
    const top = addWorkItem(mapped.state, { title: "Top" }, factories);
    const child = addWorkItem(
      top.state,
      { title: "Child", parentWorkItemId: top.result },
      factories,
    );
    const grandchild = addWorkItem(
      child.state,
      { title: "Grandchild", parentWorkItemId: child.result },
      factories,
    );
    const own = addWorkItem(
      grandchild.state,
      {
        title: "Own",
        parentWorkItemId: child.result,
        projectId: "project-2",
        taskId: "task-2",
      },
      factories,
    );

    const nested = updateWorkItem(own.state, top.result, {
      parentWorkItemId: mapped.result,
    });

    const mapping = (title: string) => {
      const item = nested.workItems.find(
        (candidate) => candidate.title === title,
      )!;
      return [item.projectId, item.taskId];
    };
    expect(mapping("Top")).toEqual(["project-1", "task-1"]);
    expect(mapping("Child")).toEqual(["project-1", "task-1"]);
    expect(mapping("Grandchild")).toEqual(["project-1", "task-1"]);
    expect(mapping("Own")).toEqual(["project-2", "task-2"]);
  });

  it("archives deterministically and deletes a task with its subitems at every depth", () => {
    const factories = createFactories();
    const parent = addWorkItem(createState(), { title: "Parent" }, factories);
    const child = addWorkItem(
      parent.state,
      {
        title: "Child",
        parentWorkItemId: parent.result,
      },
      factories,
    );
    const grandchild = addWorkItem(
      child.state,
      { title: "Grandchild", parentWorkItemId: child.result },
      factories,
    );
    const archived = archiveBacklogItem(grandchild.state, parent.result, {
      createId: factories.createId,
      now: () => 500,
    });
    const deleted = deleteWorkItem(archived, parent.result);

    expect(
      archived.workItems.find((item) => item._id === parent.result),
    ).toMatchObject({
      status: "archived",
      archivedAt: 500,
    });
    expect(deleted.workItems).toEqual([]);
  });

  it("drops a stored hierarchy level when it loads", () => {
    const workItem = normalizePersistedWorkItem(
      {
        _id: "stored",
        title: "Stored subitem",
        status: "active",
        source: "azure_devops",
        sourceId: "8",
        sourceConnectionId: "ado-a",
        parentSourceId: "7",
        hierarchyLevel: 1,
        createdAt: 1,
      } as Parameters<typeof normalizePersistedWorkItem>[0],
      () => 100,
    );

    expect(workItem).not.toHaveProperty("hierarchyLevel");
    expect(workItem.parentSourceId).toBe("7");
  });

  describe("two connections holding the same source ids", () => {
    const synced = (
      _id: string,
      connection: string,
      overrides: Partial<LocalAppState["workItems"][number]> = {},
    ): LocalAppState["workItems"][number] => ({
      _id,
      title: _id,
      status: "active",
      source: "azure_devops",
      sourceConnectionId: connection,
      createdAt: 1,
      ...overrides,
    });
    const state = () =>
      createState({
        workItems: [
          synced("parent-a", "ado-a", {
            sourceId: "7",
            projectId: "project-1",
            taskId: "task-1",
          }),
          synced("child-a", "ado-a", {
            sourceId: "8",
            parentSourceId: "7",
            projectId: "project-1",
            taskId: "task-1",
            inheritsParentMapping: true,
          }),
          synced("grandchild-a", "ado-a", {
            parentWorkItemId: "child-a",
            projectId: "project-1",
            taskId: "task-1",
            inheritsParentMapping: true,
          }),
          synced("parent-b", "ado-b", {
            sourceId: "7",
            projectId: "project-1",
            taskId: "task-1",
          }),
          synced("child-b", "ado-b", {
            sourceId: "8",
            parentSourceId: "7",
            projectId: "project-1",
            taskId: "task-1",
            inheritsParentMapping: true,
          }),
        ],
      });

    it("deletes an item's subitems at every depth and only in its connection", () => {
      expect(
        deleteWorkItem(state(), "parent-a").workItems.map((item) => item._id),
      ).toEqual(["parent-b", "child-b"]);
    });

    it("passes a mapping change down to inheriting subitems only in its connection", () => {
      const updated = updateWorkItem(state(), "parent-a", {
        projectId: "project-2",
        taskId: "task-2",
      });
      const mapping = (id: string) => {
        const item = updated.workItems.find(
          (candidate) => candidate._id === id,
        );
        return [item?.projectId, item?.taskId];
      };

      expect(mapping("child-a")).toEqual(["project-2", "task-2"]);
      expect(mapping("grandchild-a")).toEqual(["project-2", "task-2"]);
      expect(mapping("child-b")).toEqual(["project-1", "task-1"]);
    });
  });

  it("resolves and dismisses estimate conflicts without persistence concerns", () => {
    const factories = createFactories();
    const created = addWorkItem(
      createState(),
      {
        title: "Estimated task",
        remainingEstimateHours: 4,
      },
      factories,
    );
    const withConflict = {
      ...created.state,
      workItems: created.state.workItems.map((workItem) => ({
        ...workItem,
        estimateSync: {
          remainingEstimateHours: {
            baselineValue: 5,
            remoteValue: 6,
            conflict: {
              detectedAt: 200,
              localValue: 4,
              remoteValue: 6,
              baselineValue: 5,
            },
          },
        },
      })),
    };
    const kept = keepLocalEstimateConflict(
      withConflict,
      created.result,
      "remainingEstimateHours",
    );
    const accepted = acceptRemoteEstimateValue(
      withConflict,
      created.result,
      "remainingEstimateHours",
    );
    const dismissed = dismissEstimateIssue(
      withConflict,
      created.result,
      "remainingEstimateHours",
    );

    expect(
      kept.workItems[0]?.estimateSync?.remainingEstimateHours,
    ).toMatchObject({
      resolution: "keep_local",
    });
    expect(accepted.workItems[0]).toMatchObject({
      remainingEstimateHours: 6,
      estimateSync: {
        remainingEstimateHours: {
          baselineValue: 6,
          remoteValue: 6,
          conflict: undefined,
        },
      },
    });
    expect(
      dismissed.workItems[0]?.estimateSync?.remainingEstimateHours,
    ).toMatchObject({
      baselineValue: 5,
      conflict: undefined,
    });
  });

  it("does not erase an estimate when no remote field state exists", () => {
    const created = addWorkItem(
      createState(),
      { title: "Estimated task", remainingEstimateHours: 4 },
      createFactories(),
    );
    const accepted = acceptRemoteEstimateValue(
      created.state,
      created.result,
      "remainingEstimateHours",
    );

    expect(accepted.workItems[0]?.remainingEstimateHours).toBe(4);
  });
});
