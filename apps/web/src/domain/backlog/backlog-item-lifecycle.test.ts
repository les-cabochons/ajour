import { DEFAULT_PROJECT_ICON } from "@/domain/projects/project-icon";
import { describe, expect, it } from "vitest";
import type { LocalAppState, LocalWorkItem } from "@/domain/local-state";
import {
  applyWorkflowStateLifecycle,
  archiveBacklogItem,
  changeBacklogItemPriority,
  changeBacklogItemSourceState,
  completeSourceWrite,
  dropReplyWrite,
  failSourceWrite,
  getPriorityRefusal,
  sourceWriteListOverLimit,
  hasSourceWriteInUndoWindow,
  isBacklogItemReturned,
  isBacklogItemSnoozed,
  markBacklogItemOpened,
  markSourceWriteSent,
  moveBacklogItemToState,
  patchBacklogItem,
  pinBacklogItem,
  readySourceWritesNow,
  releaseReplyWrite,
  renameBacklogItemInSource,
  restoreBacklogItem,
  selectSidebarBacklogItems,
  selectSidebarBacklogItemsAfterReorder,
  splitSidebarBacklogItems,
  groupSidebarBacklogItemsByLevel,
  groupSidebarBacklogItemsByProject,
  selectUpNextBacklogItem,
  settleBacklogItem,
  snoozeBacklogItem,
  unpinBacklogItem,
  unsettleBacklogItem,
  unsnoozeBacklogItem,
  writeBacklogItemToSource,
} from "@/domain/backlog/backlog-item-lifecycle";
import { updateWorkflowState } from "@/domain/backlog/workflow-states";
import {
  holdSourceWrite,
  releaseHeldSourceWrite,
} from "@/domain/backlog/held-edits";
import { reorderWorkItems } from "@/domain/backlog/work-item-transitions";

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
      // These tests count milliseconds, so the time stays exact.
      timeRounding: {
        mode: "off",
        stepMinutes: 1,
        minimumMinutes: 0,
        roundTypedHours: true,
      },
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

function item(
  id: string,
  overrides: Partial<LocalWorkItem> = {},
): LocalWorkItem {
  return {
    _id: id,
    title: `Item ${id}`,
    status: "active",
    source: "manual",
    createdAt: 1,
    ...overrides,
  };
}

function synced(
  id: string,
  overrides: Partial<LocalWorkItem> = {},
): LocalWorkItem {
  return item(id, {
    source: "azure_devops",
    sourceId: `source-${id}`,
    sourceConnectionId: "connection-1",
    sourceStatusKey: "active",
    sourceStatusLabel: "Active",
    ...overrides,
  });
}

const factories = {
  createId: (prefix: string) => `${prefix}-1`,
  now: () => 1_000,
};

function find(state: LocalAppState, id: string) {
  return state.workItems.find((workItem) => workItem._id === id);
}

describe("settle ids", () => {
  it("gives each settle an id that an archive keeps and a return to active clears", () => {
    let next = 0;
    const counting = {
      createId: (prefix: string) => `${prefix}-${++next}`,
      now: () => 1_000,
    };
    const settled = settleBacklogItem(
      createState({ workItems: [synced("a")] }),
      "a",
      counting,
    );
    expect(find(settled, "a")?.status).toBe("settled");
    const firstId = find(settled, "a")?.settleId;
    expect(firstId).toMatch(/^settle-/);

    const archived = archiveBacklogItem(settled, "a", counting);
    expect(find(archived, "a")).toMatchObject({
      status: "archived",
      settleId: firstId,
    });

    const unsettled = unsettleBacklogItem(settled, "a");
    expect(find(unsettled, "a")?.settleId).toBeUndefined();
    const again = settleBacklogItem(unsettled, "a", counting);
    expect(find(again, "a")?.settleId).not.toBe(firstId);
  });

  it("settles a settled item again only when asked, with a new id and time, leaving its subitems as they are (#1083)", () => {
    let next = 0;
    let time = 1_000;
    const counting = {
      createId: (prefix: string) => `${prefix}-${++next}`,
      now: () => time,
    };
    const settled = settleBacklogItem(
      createState({
        workItems: [synced("a"), synced("b", { parentSourceId: "source-a" })],
      }),
      "a",
      counting,
    );
    const firstId = find(settled, "a")?.settleId;
    time = 2_000;

    // Settle refuses a settled item, as before.
    expect(settleBacklogItem(settled, "a", counting)).toBe(settled);

    const again = settleBacklogItem(settled, "a", counting, undefined, {
      again: true,
      includeSubitems: true,
    });
    expect(find(again, "a")).toMatchObject({
      status: "settled",
      settledAt: 2_000,
    });
    expect(find(again, "a")?.settleId).not.toBe(firstId);
    expect(find(again, "b")?.status).toBe("active");

    // An archived item stays as it is.
    const archived = archiveBacklogItem(settled, "a", counting);
    expect(
      settleBacklogItem(archived, "a", counting, undefined, { again: true }),
    ).toBe(archived);
  });
});

describe("settling a settled item again with a reply (#1083)", () => {
  let next = 0;
  let time = 1_000;
  const counting = {
    createId: (prefix: string) => `${prefix}-${++next}`,
    now: () => time,
  };
  const handBack = {
    addLabels: ["ready-for-agent"],
    removeLabels: ["ready-for-human"],
  };
  const withTheUser = [{ name: "ready-for-human" }];

  /** An item settled once, whose write landed, then settled again. */
  function settledTwice(options: { replyId?: string } = {}) {
    next = 0;
    time = 1_000;
    const first = settleBacklogItem(
      createState({ workItems: [synced("a", { labels: withTheUser })] }),
      "a",
      counting,
    );
    time = 2_000;
    return {
      first,
      again: settleBacklogItem(first, "a", counting, handBack, {
        again: true,
        ...options,
      }),
    };
  }

  it("puts the earlier settle back when its write fails, not the item to active", () => {
    const { first, again } = settledTwice();
    expect(find(again, "a")?.settleId).not.toBe(find(first, "a")?.settleId);

    expect(find(failSourceWrite(again, "a"), "a")).toMatchObject({
      status: "settled",
      settleId: find(first, "a")?.settleId,
      settledAt: 1_000,
      labels: withTheUser,
    });
  });

  it("takes a subitem out of the settle that carried it, and a failed write puts it back", () => {
    next = 0;
    const carried = settleBacklogItem(
      createState({
        workItems: [
          synced("p"),
          synced("s", { parentSourceId: "source-p", labels: withTheUser }),
        ],
      }),
      "p",
      counting,
      undefined,
      { includeSubitems: true },
    );
    expect(find(carried, "s")?.settledWithParentId).toBe("p");

    const replied = settleBacklogItem(carried, "s", counting, handBack, {
      again: true,
    });
    expect(find(replied, "s")?.settledWithParentId).toBeUndefined();
    // Unsettling the parent leaves the subitem in its own settle.
    expect(find(unsettleBacklogItem(replied, "p"), "s")?.status).toBe(
      "settled",
    );
    expect(find(failSourceWrite(replied, "s"), "s")).toMatchObject({
      status: "settled",
      settledWithParentId: "p",
    });
  });

  it("puts a carried subitem's settle back whole when a priority write still waits", () => {
    next = 0;
    time = 1_000;
    const carried = settleBacklogItem(
      createState({
        workItems: [
          synced("p"),
          synced("s", { parentSourceId: "source-p", labels: withTheUser }),
        ],
      }),
      "p",
      counting,
      undefined,
      { includeSubitems: true },
    );
    const earlier = find(carried, "s")!;
    // A priority change, not sent yet, records only part of the settle.
    const prioritized = changeBacklogItemPriority(carried, "s", 1, {
      writesToSource: true,
      now: 1_500,
    });
    time = 2_000;
    const replied = settleBacklogItem(prioritized, "s", counting, handBack, {
      again: true,
      replyId: "reply-1",
    });

    expect(find(dropReplyWrite(replied, "s", "reply-1"), "s")).toMatchObject({
      status: "settled",
      settleId: earlier.settleId,
      settledAt: earlier.settledAt,
      settledWithParentId: "p",
      labels: withTheUser,
      pendingSourceWrite: undefined,
    });
  });

  it("holds the hand-back until its reply lands, through later changes", () => {
    const { again } = settledTwice({ replyId: "reply-1" });
    expect(find(again, "a")?.pendingSourceWrite?.afterReply).toBe("reply-1");
    const assigned = writeBacklogItemToSource(
      again,
      "a",
      { assignee: { id: "bot", displayName: "Bot" } },
      3_000,
    );
    expect(find(assigned, "a")?.pendingSourceWrite?.afterReply).toBe("reply-1");

    // Another reply's landing doesn't release it.
    expect(releaseReplyWrite(again, "a", "reply-2")).toBe(again);
    const released = releaseReplyWrite(again, "a", "reply-1");
    expect(find(released, "a")?.pendingSourceWrite).toMatchObject({
      addLabels: ["ready-for-agent"],
    });
    expect(find(released, "a")?.pendingSourceWrite?.afterReply).toBeUndefined();
  });

  it("drops the hand-back when its reply didn't go: the earlier settle while it stands, else only the values", () => {
    const { first, again } = settledTwice({ replyId: "reply-1" });
    expect(dropReplyWrite(again, "a", "reply-2")).toBe(again);

    expect(find(dropReplyWrite(again, "a", "reply-1"), "a")).toMatchObject({
      status: "settled",
      settleId: find(first, "a")?.settleId,
      labels: withTheUser,
      pendingSourceWrite: undefined,
    });

    // The user unsettled the item meanwhile: it stays active.
    const unsettled = unsettleBacklogItem(again, "a");
    expect(find(dropReplyWrite(unsettled, "a", "reply-1"), "a")).toMatchObject({
      status: "active",
      settleId: undefined,
      labels: withTheUser,
      pendingSourceWrite: undefined,
    });
  });
});

describe("enabling Done on an occupied workflow state", () => {
  it.each(["archived", "settled", "active"] as const)(
    "closes a reactivated or legacy %s item without a workflow change",
    (status) => {
      const previous = createState({
        workflowStates: [
          { _id: "todo", name: "To do", color: "#64748b", createdAt: 1 },
          {
            _id: "done",
            name: "Done",
            color: "#059669",
            done: true,
            createdAt: 1,
          },
        ],
        workItems: [
          item("a", {
            status,
            workflowStateId: "done",
            workflowStateIdBeforeClose:
              status === "archived" ? "todo" : undefined,
          }),
        ],
      });
      const next = {
        ...previous,
        workItems: [
          {
            ...previous.workItems[0]!,
            status: "active" as const,
            returnedAt: 500,
          },
        ],
      };
      const closed = applyWorkflowStateLifecycle(previous, next, factories);
      expect(find(closed, "a")).toMatchObject({
        status: "archived",
        workflowStateId: "done",
        archivedAt: 1000,
      });
      expect(find(restoreBacklogItem(closed, "a"), "a")).toMatchObject({
        status: "active",
        workflowStateId: status === "archived" ? "todo" : undefined,
      });
    },
  );
  it.each(["active", "settled"] as const)(
    "closes %s items, saves their running entry and preserves other items",
    (status) => {
      const state = createState({
        workflowStates: [
          { _id: "doing", name: "Doing", color: "#d97706", createdAt: 1 },
          { _id: "todo", name: "To do", color: "#64748b", createdAt: 1 },
          {
            _id: "done",
            name: "Done",
            color: "#059669",
            done: true,
            createdAt: 1,
          },
        ],
        workItems: [
          synced("a", {
            workflowStateId: "doing",
            status,
            settledAt: status === "settled" ? 200 : undefined,
          }),
          item("other", { workflowStateId: "todo" }),
          item("archived", {
            status: "archived",
            archivedAt: 100,
            workflowStateId: "done",
            workflowStateIdBeforeClose: "doing",
          }),
        ],
        timers: [
          {
            _id: "timer-a",
            workItemId: "a",
            startedAt: 400,
            accumulatedDurationMs: 0,
            localDate: "2026-10-12",
          },
        ],
      });
      const changed = updateWorkflowState(state, "doing", {
        name: "Doing",
        done: true,
      });
      const closed = applyWorkflowStateLifecycle(state, changed, factories);
      expect(find(closed, "a")).toMatchObject({
        status: "archived",
        archivedAt: 1000,
        workflowStateId: "doing",
        workflowStateIdBeforeClose: undefined,
        settledAt: undefined,
      });
      expect(closed.timers).toEqual([]);
      expect(closed.timesheetEntries).toEqual([
        expect.objectContaining({ workItemId: "a", durationMs: 600 }),
      ]);
      expect(find(closed, "other")).toBe(state.workItems[1]);
      expect(find(closed, "archived")).toBe(state.workItems[2]);
      expect(find(restoreBacklogItem(closed, "a"), "a")).toMatchObject({
        status: "active",
        workflowStateId: undefined,
      });
      expect(
        find(restoreBacklogItem(closed, "archived"), "archived"),
      ).toMatchObject({
        status: "active",
        workflowStateId: undefined,
        workflowStateIdBeforeClose: undefined,
      });
      expect(applyWorkflowStateLifecycle(closed, closed, factories)).toBe(
        closed,
      );
    },
  );
});

describe("settling a backlog item", () => {
  it("archives a manual item", () => {
    const state = createState({ workItems: [item("a")] });

    const next = settleBacklogItem(state, "a", factories);

    expect(find(next, "a")).toMatchObject({
      status: "archived",
      archivedAt: 1_000,
    });
  });

  it("settles a synced item and remembers its source state and priority", () => {
    const state = createState({
      workItems: [synced("a", { importedPriority: 2, priority: 2 })],
    });

    const next = settleBacklogItem(state, "a", factories);

    expect(find(next, "a")).toMatchObject({
      status: "settled",
      settledAt: 1_000,
      settledSourceStatusKey: "active",
      settledImportedPriority: 2,
    });
  });

  it("carries its active subitems only when asked", () => {
    const state = createState({
      workItems: [
        synced("parent"),
        synced("follows", {
          parentSourceId: "source-parent",
        }),
        synced("own", {
          parentSourceId: "source-parent",
          priority: 1,
        }),
      ],
    });

    const alone = settleBacklogItem(state, "parent", factories);
    expect(find(alone, "follows")?.status).toBe("active");
    expect(find(alone, "own")?.status).toBe("active");

    const next = settleBacklogItem(state, "parent", factories, undefined, {
      includeSubitems: true,
    });
    expect(find(next, "follows")).toMatchObject({
      status: "settled",
      settledWithParentId: "parent",
    });
    expect(find(next, "own")).toMatchObject({
      status: "settled",
      settledWithParentId: "parent",
    });
  });

  it("stops and saves the running entry on the item", () => {
    const state = createState({
      workItems: [item("a")],
      timers: [
        {
          _id: "timer-1",
          startedAt: 400,
          localDate: "2026-10-11",
          workItemId: "a",
          accumulatedDurationMs: 0,
        },
      ],
    });

    const next = settleBacklogItem(state, "a", factories);

    expect(next.timers).toEqual([]);
    expect(next.timesheetEntries).toEqual([
      expect.objectContaining({ workItemId: "a", durationMs: 600 }),
    ]);
  });
});

describe("settling with a change to the source", () => {
  const state = () =>
    createState({
      workflowStates: [
        {
          _id: "done",
          name: "Done",
          done: true,
          color: "#000000",
          createdAt: 1,
        },
      ],
      workflowStateMappings: [
        {
          source: "azure_devops",
          connectionId: "connection-1",
          sourceStatusKey: "closed",
          workflowStateId: "done",
        },
      ],
      workItems: [
        synced("parent", { importedPriority: 2, priority: 2 }),
        synced("follows", {
          parentSourceId: "source-parent",
        }),
      ],
    });

  it("shows the new state and priority at once and keeps a pending write", () => {
    const next = settleBacklogItem(state(), "parent", factories, {
      state: { name: "Waiting for client", done: false },
      priority: 1,
    });

    expect(find(next, "parent")).toMatchObject({
      status: "settled",
      sourceStatusKey: "waiting for client",
      sourceStatusLabel: "Waiting for client",
      importedPriority: 1,
      priority: 1,
      settledSourceStatusKey: "waiting for client",
      settledImportedPriority: 1,
      pendingSourceWrite: {
        state: "Waiting for client",
        priority: 1,
        previous: {
          sourceStatusKey: "active",
          sourceStatusLabel: "Active",
          importedPriority: 2,
          priority: 2,
        },
      },
    });
  });

  it("keeps only the fields that changed, and nothing to write stays local", () => {
    const onlyPriority = settleBacklogItem(state(), "parent", factories, {
      state: { name: "ACTIVE", done: false },
      priority: 3,
    });
    expect(find(onlyPriority, "parent")?.pendingSourceWrite).toMatchObject({
      state: undefined,
      priority: 3,
    });

    const unchanged = settleBacklogItem(state(), "parent", factories, {
      state: { name: "Active", done: false },
      priority: 2,
    });
    expect(find(unchanged, "parent")).toMatchObject({ status: "settled" });
    expect(find(unchanged, "parent")?.pendingSourceWrite).toBeUndefined();
  });

  it("keeps a local priority the user set, while writing the new one to the source", () => {
    const next = settleBacklogItem(
      createState({
        workItems: [synced("a", { importedPriority: 2, priority: 4 })],
      }),
      "a",
      factories,
      { priority: 1 },
    );

    expect(find(next, "a")).toMatchObject({ importedPriority: 1, priority: 4 });
  });

  it("archives the item and its carried subitems when the state is done", () => {
    const next = settleBacklogItem(
      state(),
      "parent",
      factories,
      { state: { name: "Closed", done: true } },
      { includeSubitems: true },
    );

    expect(find(next, "parent")).toMatchObject({
      status: "archived",
      sourceStatusLabel: "Closed",
      pendingSourceWrite: { state: "Closed" },
    });
    expect(find(next, "follows")?.status).toBe("archived");
  });

  it("ignores the change on a manual item", () => {
    const next = settleBacklogItem(
      createState({ workItems: [item("a")] }),
      "a",
      factories,
      { priority: 1 },
    );

    expect(find(next, "a")?.pendingSourceWrite).toBeUndefined();
  });

  it.each([
    { sourceDone: false, mappedState: "done", expectedStatus: "archived" },
    { sourceDone: true, mappedState: "review", expectedStatus: "settled" },
    { sourceDone: true, mappedState: undefined, expectedStatus: "settled" },
  ])(
    "uses mapping $mappedState rather than source Done $connectorDone for Settle",
    ({ sourceDone, mappedState, expectedStatus }) => {
      const before = createState({
        workflowStates: [
          { _id: "doing", name: "Doing", color: "#000000", createdAt: 1 },
          { _id: "review", name: "Review", color: "#000000", createdAt: 1 },
          {
            _id: "done",
            name: "Done",
            done: true,
            color: "#000000",
            createdAt: 1,
          },
        ],
        workflowStateMappings: mappedState
          ? [
              {
                source: "azure_devops",
                connectionId: "connection-1",
                sourceStatusKey: "resolved",
                workflowStateId: mappedState,
              },
            ]
          : [],
        workItems: [
          synced("a", {
            workflowStateId: "doing",
            importedWorkflowStateId: "doing",
          }),
          item("child", { parentWorkItemId: "a", workflowStateId: "review" }),
        ],
      });
      const next = settleBacklogItem(
        before,
        "a",
        factories,
        { state: { name: "Resolved", done: sourceDone } },
        { includeSubitems: true },
      );
      expect(find(next, "a")).toMatchObject({
        status: expectedStatus,
        workflowStateId: mappedState,
        importedWorkflowStateId: mappedState,
      });
      expect(find(next, "child")?.status).toBe(expectedStatus);
      if (expectedStatus === "archived")
        expect(find(next, "a")?.workflowStateIdBeforeClose).toBe("doing");
      const failed = failSourceWrite(next, "a");
      expect(find(failed, "a")).toMatchObject({
        status: "active",
        workflowStateId: "doing",
        importedWorkflowStateId: "doing",
        sourceStatusKey: "active",
      });
      expect(find(failed, "child")).toMatchObject({
        status: "active",
        workflowStateId: "review",
      });
    },
  );
});

describe("settling with a new assignee", () => {
  const alex = { id: "alex@contoso.com", displayName: "Alex Trépanier" };
  const ana = { id: "ana@contoso.com", displayName: "Ana Silva" };
  const bo = { id: "bo@contoso.com", displayName: "Bo Chen" };
  const state = () =>
    createState({
      workItems: [
        synced("a", { importedPriority: 2, priority: 2, assignee: alex }),
        synced("sub", {
          parentSourceId: "source-a",
          assignee: bo,
        }),
      ],
    });

  it("shows the new assignee at once and writes it alone, leaving carried subitems theirs", () => {
    const next = settleBacklogItem(
      state(),
      "a",
      factories,
      { assignee: ana },
      { includeSubitems: true },
    );

    expect(find(next, "a")).toMatchObject({
      status: "settled",
      assignee: ana,
      settledAssigneeId: "ana@contoso.com",
      pendingSourceWrite: { assignee: ana, previous: { assignee: alex } },
    });
    expect(find(next, "a")?.pendingSourceWrite?.state).toBeUndefined();
    expect(find(next, "sub")).toMatchObject({
      status: "settled",
      assignee: bo,
      settledAssigneeId: "bo@contoso.com",
    });
    expect(find(next, "sub")?.pendingSourceWrite).toBeUndefined();
  });

  it("writes nothing for the current assignee, and null to unassign", () => {
    const same = settleBacklogItem(state(), "a", factories, {
      assignee: { ...alex },
    });
    expect(find(same, "a")?.status).toBe("settled");
    expect(find(same, "a")?.pendingSourceWrite).toBeUndefined();

    const unassigned = settleBacklogItem(state(), "a", factories, {
      assignee: null,
    });
    expect(find(unassigned, "a")).toMatchObject({
      assignee: null,
      settledAssigneeId: null,
      pendingSourceWrite: { assignee: null, previous: { assignee: alex } },
    });
  });

  it("keeps the other assignees: an unassign shows and records the first of them, and a chosen one is listed once (#1082)", () => {
    const sam = { id: "sam@contoso.com", displayName: "Sam Lee" };
    const shared = () =>
      createState({
        workItems: [synced("a", { assignee: alex, otherAssignees: [sam, bo] })],
      });

    const unassigned = settleBacklogItem(shared(), "a", factories, {
      assignee: null,
    });
    expect(find(unassigned, "a")).toMatchObject({
      assignee: sam,
      otherAssignees: [bo],
      settledAssigneeId: sam.id,
      pendingSourceWrite: { assignee: null },
    });

    const chosen = settleBacklogItem(shared(), "a", factories, {
      assignee: sam,
    });
    expect(find(chosen, "a")).toMatchObject({
      assignee: sam,
      otherAssignees: [bo],
      settledAssigneeId: sam.id,
      pendingSourceWrite: { assignee: sam },
    });

    const replaced = settleBacklogItem(shared(), "a", factories, {
      assignee: ana,
    });
    expect(find(replaced, "a")).toMatchObject({
      assignee: ana,
      otherAssignees: [sam, bo],
      settledAssigneeId: ana.id,
    });

    // A failed write puts every assignee back.
    for (const settled of [unassigned, chosen]) {
      expect(find(failSourceWrite(settled, "a"), "a")).toMatchObject({
        status: "active",
        assignee: alex,
        otherAssignees: [sam, bo],
      });
    }
  });

  it("puts the previous assignee back when the write fails, after a restart too", () => {
    const settled = settleBacklogItem(state(), "a", factories, {
      state: { name: "Waiting", done: false },
      assignee: ana,
    });
    const reloaded: LocalAppState = JSON.parse(JSON.stringify(settled));

    for (const before of [settled, reloaded]) {
      expect(find(failSourceWrite(before, "a"), "a")).toMatchObject({
        status: "active",
        assignee: alex,
        sourceStatusLabel: "Active",
        settledAssigneeId: undefined,
      });
    }
  });

  it("keeps a waiting assignee in the write when the priority changes, and a held one stays held", () => {
    const settled = settleBacklogItem(state(), "a", factories, {
      assignee: ana,
    });
    const changed = changeBacklogItemPriority(settled, "a", 1, {
      writesToSource: true,
      now: 2_000,
    });
    expect(find(changed, "a")?.pendingSourceWrite).toMatchObject({
      priority: 1,
      assignee: ana,
      previous: { assignee: alex, importedPriority: 2 },
    });

    const held = changeBacklogItemPriority(
      holdSourceWrite(settled, "a", 1_500),
      "a",
      1,
      { writesToSource: true, now: 2_000 },
    );
    expect(find(held, "a")?.pendingSourceWrite).toMatchObject({
      priority: 1,
      assignee: ana,
      heldAt: 1_500,
    });
  });

  it("keeps a waiting assignee when the item moves to another source state", () => {
    const settled = settleBacklogItem(state(), "a", factories, {
      assignee: ana,
    });

    expect(
      find(changeBacklogItemSourceState(settled, "a", "Resolved", 2_000), "a")
        ?.pendingSourceWrite,
    ).toMatchObject({ state: "Resolved", assignee: ana });
  });

  it("recovers to the assignee a sent write landed when the newer write fails", () => {
    const sent = settleBacklogItem(state(), "a", factories, {
      assignee: ana,
    });
    const newer = changeBacklogItemPriority(sent, "a", 1, {
      writesToSource: true,
      now: 2_000,
    });
    const landed = completeSourceWrite(newer, "a", sent.workItems);

    expect(find(landed, "a")?.pendingSourceWrite).toMatchObject({
      priority: 1,
      previous: { assignee: ana },
    });
    expect(find(failSourceWrite(landed, "a"), "a")?.assignee).toEqual(ana);
  });
});

describe("settling with label changes, a hand-back (#1082)", () => {
  const human = { name: "ready-for-human", color: "0e8a16" };
  const bug = { name: "bug", color: "d73a4a" };
  const state = () =>
    createState({
      workItems: [
        synced("a", { importedPriority: 2, priority: 2, labels: [human, bug] }),
      ],
    });
  const handBack = {
    addLabels: ["ready-for-agent"],
    removeLabels: ["ready-for-human"],
  };

  it("shows the new labels at once and writes only those, after the Undo window", () => {
    const next = settleBacklogItem(state(), "a", factories, handBack);

    expect(find(next, "a")).toMatchObject({
      status: "settled",
      labels: [bug, { name: "ready-for-agent" }],
      pendingSourceWrite: {
        readyAt: 9_000,
        addLabels: ["ready-for-agent"],
        removeLabels: ["ready-for-human"],
        previous: { labels: [human, bug] },
      },
    });
    expect(find(next, "a")?.pendingSourceWrite?.state).toBeUndefined();
  });

  it("writes no label the item already has or lacks, and nothing when none changes", () => {
    const next = settleBacklogItem(state(), "a", factories, {
      addLabels: ["bug", "ready-for-agent"],
      removeLabels: ["needs-info", "ready-for-human"],
    });
    expect(find(next, "a")?.pendingSourceWrite).toMatchObject({
      addLabels: ["ready-for-agent"],
      removeLabels: ["ready-for-human"],
    });

    const same = settleBacklogItem(state(), "a", factories, {
      addLabels: ["bug"],
      removeLabels: ["needs-info"],
    });
    expect(find(same, "a")?.status).toBe("settled");
    expect(find(same, "a")?.pendingSourceWrite).toBeUndefined();
  });

  it("puts the labels back when the write fails, after a restart too", () => {
    const settled = settleBacklogItem(state(), "a", factories, handBack);
    const reloaded: LocalAppState = JSON.parse(JSON.stringify(settled));

    for (const before of [settled, reloaded]) {
      expect(find(failSourceWrite(before, "a"), "a")).toMatchObject({
        status: "active",
        labels: [human, bug],
      });
    }
  });

  it("keeps waiting labels when the priority changes or the item moves, and held ones stay held", () => {
    const settled = settleBacklogItem(state(), "a", factories, handBack);
    const changed = changeBacklogItemPriority(settled, "a", 1, {
      writesToSource: true,
      now: 2_000,
    });
    expect(find(changed, "a")?.pendingSourceWrite).toMatchObject({
      priority: 1,
      ...handBack,
      previous: { labels: [human, bug] },
    });
    expect(
      find(changeBacklogItemSourceState(settled, "a", "Resolved", 2_000), "a")
        ?.pendingSourceWrite,
    ).toMatchObject({ state: "Resolved", ...handBack });

    const held = changeBacklogItemPriority(
      holdSourceWrite(settled, "a", 1_500),
      "a",
      1,
      { writesToSource: true, now: 2_000 },
    );
    expect(find(held, "a")?.pendingSourceWrite).toMatchObject({
      priority: 1,
      ...handBack,
      heldAt: 1_500,
    });
  });

  it("recovers to the labels a sent write landed when the newer write fails", () => {
    const sent = settleBacklogItem(state(), "a", factories, handBack);
    const newer = changeBacklogItemPriority(sent, "a", 1, {
      writesToSource: true,
      now: 2_000,
    });
    const landed = completeSourceWrite(newer, "a", sent.workItems);

    expect(find(landed, "a")?.pendingSourceWrite).toMatchObject({
      priority: 1,
      previous: { labels: [bug, { name: "ready-for-agent" }] },
    });
    expect(find(failSourceWrite(landed, "a"), "a")?.labels).toEqual([
      bug,
      { name: "ready-for-agent" },
    ]);
  });
});

describe("an agent writing who has an item to its source (#1085)", () => {
  const human = { name: "ready-for-human", color: "0e8a16" };
  const alex = { id: "alex", displayName: "Alex" };
  const sam = { id: "sam", displayName: "Sam" };
  const state = () =>
    createState({
      workflowStates: [
        {
          _id: "doing",
          name: "Doing",
          color: "#000000",
          createdAt: 1,
        },
        {
          _id: "review",
          name: "In review",
          color: "#000000",
          createdAt: 1,
        },
      ],
      workflowStateMappings: [
        {
          source: "azure_devops",
          connectionId: "connection-1",
          sourceStatusKey: "ready for review",
          workflowStateId: "review",
        },
      ],
      workItems: [
        synced("a", {
          labels: [human],
          assignee: alex,
          workflowStateId: "doing",
          importedWorkflowStateId: "doing",
        }),
        synced("done", { status: "archived", labels: [human] }),
        item("manual", { labels: [human] }),
      ],
    });

  it("shows the new values at once and keeps a pending write after the Undo window, without settling", () => {
    const next = writeBacklogItemToSource(
      state(),
      "a",
      {
        addLabels: ["ready-for-agent"],
        removeLabels: ["ready-for-human"],
        assignee: sam,
      },
      1_000,
    );

    expect(find(next, "a")).toMatchObject({
      status: "active",
      labels: [{ name: "ready-for-agent" }],
      assignee: sam,
      pendingSourceWrite: {
        readyAt: 9_000,
        addLabels: ["ready-for-agent"],
        removeLabels: ["ready-for-human"],
        assignee: sam,
        previous: { labels: [human], assignee: alex },
      },
    });
  });

  it("takes a new source state's mapping as the imported state and stays in its workflow state", () => {
    const next = writeBacklogItemToSource(
      state(),
      "a",
      { state: { name: "Ready for review", done: false } },
      1_000,
    );

    expect(find(next, "a")).toMatchObject({
      status: "active",
      sourceStatusKey: "ready for review",
      sourceStatusLabel: "Ready for review",
      importedWorkflowStateId: "review",
      workflowStateId: "doing",
      pendingSourceWrite: { state: "Ready for review" },
    });
  });

  it("changes nothing when the source already has every value", () => {
    const before = state();
    const next = writeBacklogItemToSource(
      before,
      "a",
      { addLabels: ["ready-for-human"], assignee: alex },
      1_000,
    );

    expect(find(next, "a")).toEqual(find(before, "a"));
  });

  it("changes nothing on a done item or one only in Ajour", () => {
    const before = state();
    const change = { removeLabels: ["ready-for-human"] };

    const done = writeBacklogItemToSource(before, "done", change, 1_000);
    const manual = writeBacklogItemToSource(before, "manual", change, 1_000);

    expect(find(done, "done")).toEqual(find(before, "done"));
    expect(find(manual, "manual")).toEqual(find(before, "manual"));
  });
});

describe("an agent writing blocking links to its source (#1093)", () => {
  const state = () =>
    createState({
      workItems: [
        synced("a", { blockedBy: ["b"] }),
        synced("b"),
        synced("c"),
        synced("unread"),
      ],
    });

  it("shows the links at once and keeps a pending write of them", () => {
    const next = writeBacklogItemToSource(
      state(),
      "a",
      { addBlockedBy: ["c", "c"], removeBlockedBy: ["b"] },
      1_000,
    );

    expect(find(next, "a")).toMatchObject({
      blockedBy: ["c"],
      pendingSourceWrite: {
        readyAt: 9_000,
        addBlockedBy: ["c"],
        removeBlockedBy: ["b"],
        previous: { blockedBy: ["b"] },
      },
    });
  });

  it("writes every link asked, even one Ajour's copy already shows, so the tracker decides", () => {
    // Ajour's copy can lag the tracker: after a write the tracker took in
    // part, or a change made in the tracker itself.
    const next = writeBacklogItemToSource(
      state(),
      "a",
      { addBlockedBy: ["b"], removeBlockedBy: ["c"] },
      1_000,
    );

    expect(find(next, "a")).toMatchObject({
      blockedBy: ["b"],
      pendingSourceWrite: { addBlockedBy: ["b"], removeBlockedBy: ["c"] },
    });
  });

  it("writes every link asked of an item whose links Ajour never read", () => {
    const next = writeBacklogItemToSource(
      state(),
      "unread",
      { addBlockedBy: ["b"], removeBlockedBy: ["c"] },
      1_000,
    );

    expect(find(next, "unread")?.blockedBy).toBeUndefined();
    expect(find(next, "unread")?.pendingSourceWrite).toMatchObject({
      addBlockedBy: ["b"],
      removeBlockedBy: ["c"],
    });
  });

  it("joins a later change by the last intent for each link, and a failed write puts the links back", () => {
    const first = writeBacklogItemToSource(
      state(),
      "a",
      { addBlockedBy: ["c"] },
      1_000,
    );
    const joined = writeBacklogItemToSource(
      first,
      "a",
      { removeBlockedBy: ["c", "b"] },
      2_000,
    );

    // c's last intent is an unlink: it goes, and the tracker skips it if c
    // was never linked.
    expect(find(joined, "a")).toMatchObject({
      blockedBy: [],
      pendingSourceWrite: {
        removeBlockedBy: ["c", "b"],
        previous: { blockedBy: ["b"] },
      },
    });
    expect(find(joined, "a")?.pendingSourceWrite?.addBlockedBy).toBeUndefined();
    expect(find(failSourceWrite(joined, "a"), "a")?.blockedBy).toEqual(["b"]);
  });

  it("sends the unlink of a link the item had when the agent adds it again and takes it back", () => {
    // b already blocks a, maybe in the tracker only: the add would change
    // nothing, but the unlink must still reach the tracker.
    const added = writeBacklogItemToSource(
      state(),
      "a",
      { addBlockedBy: ["b"] },
      1_000,
    );
    const next = writeBacklogItemToSource(
      added,
      "a",
      { removeBlockedBy: ["b"] },
      2_000,
    );

    expect(find(next, "a")).toMatchObject({
      blockedBy: [],
      pendingSourceWrite: { removeBlockedBy: ["b"] },
    });
    expect(find(next, "a")?.pendingSourceWrite?.addBlockedBy).toBeUndefined();
  });

  describe("while a blocker write is on its way to the source", () => {
    /** a's write linking c, sent: the source hasn't answered yet. */
    const sending = () => {
      const written = writeBacklogItemToSource(
        state(),
        "a",
        { addBlockedBy: ["c"] },
        1_000,
      );
      return { sent: written, next: markSourceWriteSent(written, "a") };
    };

    it("queues an unlink of the link on its way as the next write, so the link doesn't come back", () => {
      const { sent, next } = sending();
      const unlinked = writeBacklogItemToSource(
        next,
        "a",
        { removeBlockedBy: ["c"] },
        2_000,
      );

      expect(find(unlinked, "a")).toMatchObject({
        blockedBy: ["b"],
        pendingSourceWrite: { removeBlockedBy: ["c"] },
      });
      // The link lands, and the unlink still goes after it.
      const landed = completeSourceWrite(unlinked, "a", sent.workItems);
      expect(find(landed, "a")?.pendingSourceWrite).toMatchObject({
        removeBlockedBy: ["c"],
      });
      expect(
        find(landed, "a")?.pendingSourceWrite?.addBlockedBy,
      ).toBeUndefined();
    });

    it("keeps the link on its way in the saved write with a later link until the tracker takes it, so a restart sends both", () => {
      const { sent, next } = sending();
      const linked = writeBacklogItemToSource(
        next,
        "a",
        { addBlockedBy: ["unread"] },
        2_000,
      );

      // Ajour quits before the tracker answers: the saved write has both.
      expect(find(linked, "a")?.pendingSourceWrite).toMatchObject({
        addBlockedBy: ["c", "unread"],
      });
      // The tracker takes c: only the later link is left to send.
      const landed = completeSourceWrite(linked, "a", sent.workItems);
      expect(find(landed, "a")).toMatchObject({
        blockedBy: ["b", "c", "unread"],
        pendingSourceWrite: { addBlockedBy: ["unread"] },
      });
    });

    it("finishes once the tracker takes a link the agent asked for again while it was on its way", () => {
      const { sent, next } = sending();
      const again = writeBacklogItemToSource(
        next,
        "a",
        { addBlockedBy: ["c"] },
        2_000,
      );

      const landed = completeSourceWrite(again, "a", sent.workItems);
      expect(find(landed, "a")).toMatchObject({
        blockedBy: ["b", "c"],
        pendingSourceWrite: undefined,
      });
    });

    it("saves no mark of what is on its way, so a reload sends every intent again", () => {
      const { sent, next } = sending();

      expect(find(next, "a")?.pendingSourceWrite).toEqual(
        find(sent, "a")?.pendingSourceWrite,
      );
    });

    it("refuses a change that would take the links on their way and the new ones past the limit", () => {
      const many = Array.from({ length: 100 }, (_, index) => `x${index}`);
      const sent = markSourceWriteSent(
        writeBacklogItemToSource(state(), "a", { addBlockedBy: many }, 1_000),
        "a",
      );

      expect(
        sourceWriteListOverLimit(find(sent, "a")!, { addBlockedBy: ["y"] }),
      ).toBe("blockers");
      expect(
        find(
          writeBacklogItemToSource(sent, "a", { addBlockedBy: ["y"] }, 2_000),
          "a",
        ),
      ).toEqual(find(sent, "a"));
    });
  });

  describe("past the limit of 100 links a write sends", () => {
    const many = (count: number, prefix: string) =>
      Array.from({ length: count }, (_, index) => `${prefix}${index}`);

    it("refuses a change that would take a held write past the limit, keeping the hold", () => {
      const held = holdSourceWrite(
        writeBacklogItemToSource(
          state(),
          "a",
          { removeBlockedBy: many(100, "x") },
          1_000,
        ),
        "a",
        1_500,
      );

      expect(
        sourceWriteListOverLimit(find(held, "a")!, {
          removeBlockedBy: ["y"],
        }),
      ).toBe("blockers");
      const next = writeBacklogItemToSource(
        held,
        "a",
        { removeBlockedBy: ["y"] },
        2_000,
      );
      expect(find(next, "a")).toEqual(find(held, "a"));
      // Taking one back keeps it within the limit.
      expect(
        sourceWriteListOverLimit(find(held, "a")!, {
          addBlockedBy: ["x0"],
        }),
      ).toBeUndefined();
    });

    it("refuses labels past the limit the same way", () => {
      const written = writeBacklogItemToSource(
        state(),
        "a",
        { addLabels: many(100, "label-") },
        1_000,
      );

      expect(
        sourceWriteListOverLimit(find(written, "a")!, {
          addLabels: ["one-more"],
        }),
      ).toBe("labels");
    });
  });

  it("sends a remove of a link Ajour's copy lost after a write the tracker took in part", () => {
    // The tracker linked c and refused another link in the same call, so
    // Ajour put back the links it showed before: none of c.
    const written = writeBacklogItemToSource(
      state(),
      "a",
      { addBlockedBy: ["c"] },
      1_000,
    );
    const failed = failSourceWrite(written, "a");
    expect(find(failed, "a")?.blockedBy).toEqual(["b"]);

    const next = writeBacklogItemToSource(
      failed,
      "a",
      { removeBlockedBy: ["c"] },
      2_000,
    );

    expect(find(next, "a")).toMatchObject({
      blockedBy: ["b"],
      pendingSourceWrite: { removeBlockedBy: ["c"] },
    });
  });

  describe("while a blocker write is held for Sync review", () => {
    const held = () =>
      holdSourceWrite(
        writeBacklogItemToSource(state(), "a", { addBlockedBy: ["c"] }, 1_000),
        "a",
        1_500,
      );

    it("keeps the hold when a new change keeps a held link", () => {
      // The user turned editing on but hasn't approved c in Sync review:
      // the agent's next link goes with c, held, not as an approval of c.
      const next = writeBacklogItemToSource(
        held(),
        "a",
        { addBlockedBy: ["unread"] },
        2_000,
      );

      expect(find(next, "a")).toMatchObject({
        blockedBy: ["b", "c", "unread"],
        pendingSourceWrite: {
          heldAt: 1_500,
          addBlockedBy: ["c", "unread"],
          previous: { blockedBy: ["b"] },
        },
      });
    });

    it("keeps the hold when a new change unlinks another blocker", () => {
      const next = writeBacklogItemToSource(
        held(),
        "a",
        { removeBlockedBy: ["b"] },
        2_000,
      );

      expect(find(next, "a")?.pendingSourceWrite).toMatchObject({
        heldAt: 1_500,
        addBlockedBy: ["c"],
        removeBlockedBy: ["b"],
      });
    });

    it("keeps the hold when a new change links a held link again", () => {
      const next = writeBacklogItemToSource(
        held(),
        "a",
        { addBlockedBy: ["c"] },
        2_000,
      );

      expect(find(next, "a")?.pendingSourceWrite).toMatchObject({
        heldAt: 1_500,
        addBlockedBy: ["c"],
      });
    });

    it("lifts the hold when the change takes every held link back, sending its unlinks", () => {
      const next = writeBacklogItemToSource(
        held(),
        "a",
        { removeBlockedBy: ["c"], addBlockedBy: ["unread"] },
        2_000,
      );

      const write = find(next, "a")?.pendingSourceWrite;
      expect(write).toMatchObject({
        addBlockedBy: ["unread"],
        removeBlockedBy: ["c"],
      });
      expect(write?.heldAt).toBeUndefined();
    });

    it("sends the unlink when the change takes its only held link back, so approving never links it", () => {
      const next = writeBacklogItemToSource(
        held(),
        "a",
        { removeBlockedBy: ["c"] },
        2_000,
      );

      expect(find(next, "a")).toMatchObject({
        blockedBy: ["b"],
        pendingSourceWrite: { removeBlockedBy: ["c"] },
      });
      const approved = find(releaseHeldSourceWrite(next, "a"), "a");
      expect(approved?.pendingSourceWrite?.addBlockedBy).toBeUndefined();
      expect(approved?.pendingSourceWrite?.removeBlockedBy).toEqual(["c"]);
    });

    it("keeps the unlink of a link the item had when a held add of it is taken back", () => {
      // b already blocks a. Editing is off: the agent links b, then unlinks it.
      const heldAdd = holdSourceWrite(
        writeBacklogItemToSource(state(), "a", { addBlockedBy: ["b"] }, 1_000),
        "a",
        1_500,
      );
      const next = writeBacklogItemToSource(
        heldAdd,
        "a",
        { removeBlockedBy: ["b"] },
        2_000,
      );

      expect(find(next, "a")).toMatchObject({
        blockedBy: [],
        pendingSourceWrite: { removeBlockedBy: ["b"] },
      });
    });

    it("keeps a held state when the change takes the held link back", () => {
      const withState = holdSourceWrite(
        writeBacklogItemToSource(
          state(),
          "a",
          { addBlockedBy: ["c"], state: { name: "Done", done: true } },
          1_000,
        ),
        "a",
        1_500,
      );
      const next = writeBacklogItemToSource(
        withState,
        "a",
        { removeBlockedBy: ["c"] },
        2_000,
      );

      const write = find(next, "a")?.pendingSourceWrite;
      expect(write).toMatchObject({
        heldAt: 1_500,
        state: "Done",
        removeBlockedBy: ["c"],
      });
      expect(write?.addBlockedBy).toBeUndefined();
      expect(find(next, "a")?.blockedBy).toEqual(["b"]);
    });
  });

  it("sends the last label change the agent made, not the label it took back", () => {
    const added = writeBacklogItemToSource(
      state(),
      "a",
      { addLabels: ["bug"] },
      1_000,
    );
    const next = writeBacklogItemToSource(
      added,
      "a",
      { removeLabels: ["bug"] },
      2_000,
    );

    expect(find(next, "a")?.pendingSourceWrite).toMatchObject({
      removeLabels: ["bug"],
    });
    expect(find(next, "a")?.pendingSourceWrite?.addLabels).toBeUndefined();
  });

  describe("label names, which both trackers compare without case", () => {
    const labelled = () =>
      createState({
        workItems: [synced("a", { labels: [{ name: "Bug" }] }), synced("u")],
      });

    it("writes nothing to add a label the item has in another case, and removes it in any case", () => {
      expect(
        writeBacklogItemToSource(
          labelled(),
          "a",
          { addLabels: ["bug"] },
          1_000,
        ),
      ).toEqual(labelled());

      const removed = writeBacklogItemToSource(
        labelled(),
        "a",
        { removeLabels: ["BUG"] },
        1_000,
      );
      expect(find(removed, "a")).toMatchObject({
        labels: [],
        pendingSourceWrite: { removeLabels: ["BUG"] },
      });
    });

    it("joins a later change to the same label in another case by the last intent", () => {
      const added = writeBacklogItemToSource(
        labelled(),
        "u",
        { addLabels: ["Docs"] },
        1_000,
      );

      const again = writeBacklogItemToSource(
        added,
        "u",
        { addLabels: ["docs"] },
        2_000,
      );
      expect(find(again, "u")?.pendingSourceWrite?.addLabels).toEqual(["Docs"]);

      const takenBack = writeBacklogItemToSource(
        added,
        "u",
        { removeLabels: ["DOCS"] },
        2_000,
      );
      expect(find(takenBack, "u")?.pendingSourceWrite).toMatchObject({
        removeLabels: ["DOCS"],
      });
      expect(
        find(takenBack, "u")?.pendingSourceWrite?.addLabels,
      ).toBeUndefined();
    });

    it("lifts a hold when the change takes the held label back in another case", () => {
      const held = holdSourceWrite(
        writeBacklogItemToSource(
          labelled(),
          "u",
          { addLabels: ["Docs"] },
          1_000,
        ),
        "u",
        1_500,
      );

      const write = find(
        writeBacklogItemToSource(held, "u", { removeLabels: ["docs"] }, 2_000),
        "u",
      )?.pendingSourceWrite;
      expect(write).toMatchObject({ removeLabels: ["docs"] });
      expect(write?.heldAt).toBeUndefined();
      expect(write?.addLabels).toBeUndefined();
    });

    it("finishes once the tracker takes a label asked for again in another case while it was on its way", () => {
      const written = writeBacklogItemToSource(
        labelled(),
        "u",
        { addLabels: ["Docs"] },
        1_000,
      );
      const again = writeBacklogItemToSource(
        markSourceWriteSent(written, "u"),
        "u",
        { addLabels: ["docs"] },
        2_000,
      );

      expect(
        find(completeSourceWrite(again, "u", written.workItems), "u")
          ?.pendingSourceWrite,
      ).toBeUndefined();
    });
  });

  describe("while a label write is held for Sync review", () => {
    const held = () =>
      holdSourceWrite(
        writeBacklogItemToSource(state(), "a", { addLabels: ["bug"] }, 1_000),
        "a",
        1_500,
      );

    it("keeps the hold when a new change adds another label", () => {
      const next = writeBacklogItemToSource(
        held(),
        "a",
        { addLabels: ["docs"] },
        2_000,
      );

      expect(find(next, "a")?.pendingSourceWrite).toMatchObject({
        heldAt: 1_500,
        addLabels: ["bug", "docs"],
      });
    });

    it("lifts the hold when the change takes the held label back, sending its removal", () => {
      const next = writeBacklogItemToSource(
        held(),
        "a",
        { removeLabels: ["bug"] },
        2_000,
      );

      const write = find(next, "a")?.pendingSourceWrite;
      expect(write).toMatchObject({ removeLabels: ["bug"] });
      expect(write?.heldAt).toBeUndefined();
      expect(write?.addLabels).toBeUndefined();
    });
  });

  it("queues a label change made while a label write is on its way as the next write", () => {
    const written = writeBacklogItemToSource(
      state(),
      "a",
      { addLabels: ["bug"] },
      1_000,
    );
    const next = writeBacklogItemToSource(
      markSourceWriteSent(written, "a"),
      "a",
      { removeLabels: ["bug"] },
      2_000,
    );

    expect(find(next, "a")?.pendingSourceWrite).toMatchObject({
      removeLabels: ["bug"],
    });
    expect(
      find(completeSourceWrite(next, "a", written.workItems), "a")
        ?.pendingSourceWrite,
    ).toMatchObject({ removeLabels: ["bug"] });
  });

  it("finishes the write once the source has the links", () => {
    const written = writeBacklogItemToSource(
      state(),
      "a",
      { addBlockedBy: ["c"] },
      1_000,
    );

    expect(
      find(completeSourceWrite(written, "a", written.workItems), "a"),
    ).toMatchObject({ blockedBy: ["b", "c"], pendingSourceWrite: undefined });
  });
});

describe("renaming a synced item in its source (#1094)", () => {
  const state = () =>
    createState({
      workItems: [synced("a", { title: "Source title", importedPriority: 2 })],
    });
  const rename = (from: LocalAppState, title: string) =>
    renameBacklogItemInSource(from, "a", title, {
      now: 2_000,
      undoWindow: false,
    });

  it("shows the new title at once and writes it, and a failed write puts the source's back", () => {
    const renamed = rename(state(), "Agent title");

    expect(find(renamed, "a")).toMatchObject({
      title: "Agent title",
      pendingSourceWrite: {
        title: "Agent title",
        readyAt: 2_000,
        previous: { title: "Source title" },
      },
    });
    expect(find(failSourceWrite(renamed, "a"), "a")).toMatchObject({
      title: "Source title",
      pendingSourceWrite: undefined,
    });
  });

  it("keeps the first source title through a second rename, and writes nothing once back at it", () => {
    const twice = rename(rename(state(), "First"), "Second");
    expect(find(twice, "a")?.pendingSourceWrite).toMatchObject({
      title: "Second",
      previous: { title: "Source title" },
    });

    const back = rename(twice, "Source title");
    expect(find(back, "a")).toMatchObject({
      title: "Source title",
      pendingSourceWrite: undefined,
    });
  });

  it("writes the source's title back while a sent rename may still land", () => {
    // Sync review sends a held rename to B; while it runs, an agent asks
    // for the source's title A again.
    const held = holdSourceWrite(rename(state(), "B"), "a", 1_500);
    const sent = markSourceWriteSent(releaseHeldSourceWrite(held, "a"), "a");
    const back = rename(sent, "Source title");
    expect(find(back, "a")).toMatchObject({
      title: "Source title",
      pendingSourceWrite: { title: "Source title" },
    });

    // The rename to B landed: the write back to A still goes, and a failure
    // of it puts back B, which the source has now.
    const landed = completeSourceWrite(back, "a", sent.workItems);
    expect(find(landed, "a")?.pendingSourceWrite).toMatchObject({
      title: "Source title",
      previous: { title: "B" },
    });
    expect(find(failSourceWrite(landed, "a"), "a")?.title).toBe("B");

    // A rename the source refused set nothing, so going back writes nothing.
    const refused = holdSourceWrite(sent, "a", 2_000);
    expect(
      find(rename(refused, "Source title"), "a")?.pendingSourceWrite,
    ).toBeUndefined();
  });

  it("keeps a held title, still held, when a priority change or a move joins its write", () => {
    const held = holdSourceWrite(rename(state(), "Agent title"), "a", 1_500);

    const reprioritized = changeBacklogItemPriority(held, "a", 1, {
      writesToSource: true,
      now: 3_000,
    });
    expect(find(reprioritized, "a")?.pendingSourceWrite).toMatchObject({
      title: "Agent title",
      priority: 1,
      heldAt: 1_500,
    });

    const moved = changeBacklogItemSourceState(held, "a", "Resolved", 3_000);
    expect(find(moved, "a")?.pendingSourceWrite).toMatchObject({
      title: "Agent title",
      state: "Resolved",
      heldAt: 1_500,
    });
  });

  it("keeps a waiting title when a settle takes the level back to the source's", () => {
    const reprioritized = changeBacklogItemPriority(
      rename(state(), "Agent title"),
      "a",
      1,
      { writesToSource: true, now: 2_000 },
    );
    const settled = settleBacklogItem(reprioritized, "a", factories, {
      priority: 2,
    });

    expect(find(settled, "a")).toMatchObject({
      status: "settled",
      title: "Agent title",
      pendingSourceWrite: { title: "Agent title" },
    });
  });

  it("goes again once an agent renames a write held for its title alone", () => {
    const held = holdSourceWrite(rename(state(), "First"), "a", 1_500);
    const again = rename(held, "Second");

    expect(find(again, "a")?.pendingSourceWrite).toMatchObject({
      title: "Second",
      previous: { title: "Source title" },
    });
    expect(find(again, "a")?.pendingSourceWrite?.heldAt).toBeUndefined();
  });

  it("joins a priority write still waiting, and a patch writes both", () => {
    const patched = patchBacklogItem(
      state(),
      "a",
      { title: "Agent title", priority: 1 },
      { writesToSource: true, writesTitleToSource: true, now: 2_000 },
    );
    expect(find(patched, "a")).toMatchObject({
      title: "Agent title",
      priority: 1,
      pendingSourceWrite: { title: "Agent title", priority: 1 },
    });

    const localOnly = patchBacklogItem(
      state(),
      "a",
      { title: "Local title" },
      { writesToSource: true, now: 2_000 },
    );
    expect(find(localOnly, "a")).toMatchObject({ title: "Local title" });
    expect(find(localOnly, "a")?.pendingSourceWrite).toBeUndefined();
  });
});

describe("sending a settle's write", () => {
  it.each([false, true])(
    "restores No state after persisting a settle mapped to Done=%s",
    (done) => {
      const state = createState({
        workItems: [synced("a")],
        workflowStates: [
          {
            _id: "destination",
            name: "Destination",
            done,
            color: "#000000",
            createdAt: 1,
          },
        ],
        workflowStateMappings: [
          {
            source: "azure_devops",
            connectionId: "connection-1",
            sourceStatusKey: "resolved",
            workflowStateId: "destination",
          },
        ],
      });
      const next = settleBacklogItem(state, "a", factories, {
        state: { name: "Resolved", done: !done },
      });
      const reloaded: LocalAppState = JSON.parse(JSON.stringify(next));
      expect(find(reloaded, "a")?.workflowStateId).toBe("destination");
      expect(
        find(reloaded, "a")?.pendingSourceWrite?.previous,
      ).not.toHaveProperty("workflowStateId");
      expect(find(failSourceWrite(reloaded, "a"), "a")).toMatchObject({
        status: "active",
        workflowStateId: undefined,
        importedWorkflowStateId: undefined,
        sourceStatusKey: "active",
      });
    },
  );
  const settled = () =>
    settleBacklogItem(
      createState({
        workItems: [
          synced("parent", { importedPriority: 2, priority: 2 }),
          synced("follows", {
            parentSourceId: "source-parent",
          }),
        ],
      }),
      "parent",
      factories,
      { state: { name: "Waiting", done: false }, priority: 1 },
      { includeSubitems: true },
    );

  it("keeps the settle's values once the write is sent", () => {
    const next = completeSourceWrite(settled(), "parent");

    expect(find(next, "parent")).toMatchObject({
      status: "settled",
      sourceStatusLabel: "Waiting",
      importedPriority: 1,
    });
    expect(find(next, "parent")?.pendingSourceWrite).toBeUndefined();
  });

  it("puts the item and its carried subitems back to active with their old values when the write fails", () => {
    const next = failSourceWrite(settled(), "parent");

    expect(find(next, "parent")).toMatchObject({
      status: "active",
      sourceStatusKey: "active",
      sourceStatusLabel: "Active",
      importedPriority: 2,
      priority: 2,
      settledAt: undefined,
    });
    expect(find(next, "parent")?.pendingSourceWrite).toBeUndefined();
    expect(find(next, "follows")?.status).toBe("active");
  });

  it("brings back an item a done state archived when the write fails", () => {
    const archived = settleBacklogItem(
      createState({ workItems: [synced("a")] }),
      "a",
      factories,
      { state: { name: "Closed", done: true } },
    );

    expect(find(failSourceWrite(archived, "a"), "a")).toMatchObject({
      status: "active",
      archivedAt: undefined,
      sourceStatusLabel: "Active",
    });
  });

  it("changes nothing for an item without a pending write", () => {
    const state = createState({ workItems: [synced("a")] });

    expect(completeSourceWrite(state, "a")).toBe(state);
    expect(failSourceWrite(state, "a")).toBe(state);
  });
});

describe("settling a snoozed item", () => {
  it("drops the snooze, so the item never comes back as returned", () => {
    const snoozed = snoozeBacklogItem(
      createState({ workItems: [synced("a")] }),
      "a",
      5_000,
    );

    const next = unsettleBacklogItem(
      settleBacklogItem(snoozed, "a", factories),
      "a",
    );

    expect(isBacklogItemReturned(find(next, "a")!, 6_000)).toBe(false);
  });
});

describe("archiving a settled backlog item", () => {
  it("archives the subitems its settle carried, and Restore brings them back", () => {
    const settled = settleBacklogItem(
      createState({
        workItems: [
          synced("parent"),
          synced("follows", {
            parentSourceId: "source-parent",
          }),
        ],
      }),
      "parent",
      factories,
      undefined,
      { includeSubitems: true },
    );

    const archived = archiveBacklogItem(settled, "parent", factories);

    expect(find(archived, "follows")?.status).toBe("archived");
    expect(
      find(restoreBacklogItem(archived, "parent"), "follows")?.status,
    ).toBe("active");
  });
});

describe("unsettling and restoring a backlog item", () => {
  it("puts a settled item and the subitems it carried back to active", () => {
    const settled = settleBacklogItem(
      createState({
        workItems: [
          synced("parent"),
          synced("follows", {
            parentSourceId: "source-parent",
          }),
        ],
      }),
      "parent",
      factories,
      undefined,
      { includeSubitems: true },
    );

    const next = unsettleBacklogItem(settled, "parent");

    expect(find(next, "parent")).toMatchObject({ status: "active" });
    expect(find(next, "parent")?.settledAt).toBeUndefined();
    expect(find(next, "follows")).toMatchObject({ status: "active" });
    expect(find(next, "follows")?.settledWithParentId).toBeUndefined();
  });

  it("restores an archived manual item with the subitems it carried", () => {
    const archived = settleBacklogItem(
      createState({
        workItems: [
          item("parent"),
          item("child", { parentWorkItemId: "parent" }),
        ],
      }),
      "parent",
      factories,
      undefined,
      { includeSubitems: true },
    );

    const next = restoreBacklogItem(archived, "parent");

    expect(find(next, "parent")).toMatchObject({ status: "active" });
    expect(find(next, "parent")?.archivedAt).toBeUndefined();
    expect(find(next, "child")).toMatchObject({ status: "active" });
  });
});

describe("snoozing a backlog item", () => {
  it("hides the item until the chosen time, then marks it returned until opened", () => {
    const snoozed = snoozeBacklogItem(
      createState({ workItems: [item("a")] }),
      "a",
      5_000,
    );
    const snoozedItem = find(snoozed, "a")!;

    expect(isBacklogItemSnoozed(snoozedItem, 4_999)).toBe(true);
    expect(isBacklogItemReturned(snoozedItem, 4_999)).toBe(false);
    expect(isBacklogItemSnoozed(snoozedItem, 5_000)).toBe(false);
    expect(isBacklogItemReturned(snoozedItem, 5_000)).toBe(true);

    const opened = markBacklogItemOpened(snoozed, "a", 5_000);

    expect(isBacklogItemReturned(find(opened, "a")!, 5_000)).toBe(false);
  });

  it("keeps a future snooze when the item is opened", () => {
    const snoozed = snoozeBacklogItem(
      createState({ workItems: [item("a")] }),
      "a",
      5_000,
    );

    const opened = markBacklogItemOpened(snoozed, "a", 1_000);

    expect(isBacklogItemSnoozed(find(opened, "a")!, 1_000)).toBe(true);
  });

  it("ends a snooze early without marking the item returned", () => {
    const snoozed = snoozeBacklogItem(
      createState({ workItems: [item("a")] }),
      "a",
      5_000,
    );

    const next = unsnoozeBacklogItem(snoozed, "a");

    expect(isBacklogItemSnoozed(find(next, "a")!, 1_000)).toBe(false);
    expect(isBacklogItemReturned(find(next, "a")!, 6_000)).toBe(false);
  });
});

describe("pinning a backlog item", () => {
  it("pins an active item and unpins it", () => {
    const pinned = pinBacklogItem(
      createState({ workItems: [item("a")] }),
      "a",
      2_000,
    );
    expect(find(pinned, "a")!.pinnedAt).toBe(2_000);

    const unpinned = unpinBacklogItem(pinned, "a");
    expect(find(unpinned, "a")!.pinnedAt).toBeUndefined();
  });

  it("does not pin an item that is not active", () => {
    const state = createState({
      workItems: [synced("settled", { status: "settled" })],
    });

    expect(pinBacklogItem(state, "settled", 2_000)).toEqual(state);
  });
});

describe("the sidebar's backlog items", () => {
  const ids = (items: LocalWorkItem[]) => items.map((workItem) => workItem._id);

  it("lists active top-level items in custom order, with subitems that have their own priority below their parent", () => {
    const state = createState({
      backlogSortMode: "custom",
      workItems: [
        item("first"),
        item("follows", { parentWorkItemId: "first" }),
        item("own", {
          parentWorkItemId: "first",
          priority: 1,
        }),
        item("snoozed", { snoozedUntil: 9_000 }),
        synced("settled", { status: "settled" }),
        item("archived", { status: "archived" }),
        item("second"),
      ],
    });

    expect(ids(selectSidebarBacklogItems(state, 1_000))).toEqual([
      "first",
      "own",
      "second",
    ]);
  });

  it("leaves out the items of archived projects", () => {
    const project = (_id: string, status: "active" | "archived") => ({
      _id,
      name: _id,
      color: "#2563eb",
      icon: DEFAULT_PROJECT_ICON,
      status,
      tasks: [],
    });
    const state = createState({
      projects: [project("atlas", "archived"), project("beta", "active")],
      workItems: [
        item("atlas-item", { projectId: "atlas" }),
        item("beta-item", { projectId: "beta" }),
        item("loose"),
      ],
    });

    expect(ids(selectSidebarBacklogItems(state, 1_000))).toEqual([
      "beta-item",
      "loose",
    ]);
  });

  it("puts a subitem with its own priority in its parent's place when the parent is not listed", () => {
    const state = createState({
      backlogSortMode: "custom",
      workItems: [
        item("first"),
        item("parent", { snoozedUntil: 9_000 }),
        item("own", {
          parentWorkItemId: "parent",
          priority: 3,
        }),
        item("last"),
      ],
    });

    expect(ids(selectSidebarBacklogItems(state, 1_000))).toEqual([
      "first",
      "own",
      "last",
    ]);
  });

  it("keeps a subitem's subitems below it in custom order, at any depth", () => {
    const state = createState({
      backlogSortMode: "custom",
      workItems: [
        item("top"),
        item("grandchild", { parentWorkItemId: "child", priority: 2 }),
        item("other"),
        item("child", { parentWorkItemId: "top", priority: 2 }),
        item("hidden-child", { parentWorkItemId: "other" }),
        item("deep", { parentWorkItemId: "hidden-child", priority: 2 }),
      ],
    });

    // A subitem follows its parent, and takes the place of a parent that is
    // not listed, here below "other".
    expect(ids(selectSidebarBacklogItems(state, 1_000))).toEqual([
      "top",
      "child",
      "grandchild",
      "other",
      "deep",
    ]);
  });

  it("orders a 3,000-item chain in custom order in one pass", () => {
    const chain = Array.from({ length: 3_000 }, (_, index) =>
      item(`item-${index}`, {
        parentWorkItemId: index ? `item-${index - 1}` : undefined,
        priority: index ? 2 : undefined,
      }),
    );
    // Listed newest first, so the order comes from the hierarchy, not the list.
    const state = createState({
      backlogSortMode: "custom",
      workItems: [...chain].reverse(),
    });

    const started = performance.now();
    const listed = selectSidebarBacklogItems(state, 1_000);
    const elapsed = performance.now() - started;

    expect(ids(listed)).toEqual(chain.map((workItem) => workItem._id));
    // An ancestor path per item takes seconds here; one pass, milliseconds.
    expect(elapsed).toBeLessThan(250);
  });

  it("lists items in a parent cycle once each in custom order", () => {
    const state = createState({
      backlogSortMode: "custom",
      workItems: [
        item("top"),
        item("loop-a", { parentWorkItemId: "loop-b", priority: 2 }),
        item("loop-b", { parentWorkItemId: "loop-a", priority: 2 }),
        item("below", { parentWorkItemId: "loop-b", priority: 2 }),
      ],
    });

    expect(ids(selectSidebarBacklogItems(state, 1_000))).toEqual([
      "top",
      "loop-a",
      "loop-b",
      "below",
    ]);
  });

  it("mixes subitems with their own priority among top-level items in priority order", () => {
    const state = createState({
      backlogSortMode: "priority_asc",
      workItems: [
        item("none"),
        item("p2", { priority: 2 }),
        item("p3", { priority: 3 }),
        item("sub-p1", {
          parentWorkItemId: "p3",
          priority: 1,
        }),
      ],
    });

    expect(ids(selectSidebarBacklogItems(state, 1_000))).toEqual([
      "sub-p1",
      "p2",
      "p3",
      "none",
    ]);
  });

  it("puts pinned items first, in list order, and skips them for Up next", () => {
    const state = createState({
      backlogSortMode: "priority_asc",
      workItems: [
        item("p1", { priority: 1 }),
        item("p3-pinned", { priority: 3, pinnedAt: 5 }),
        item("p2", { priority: 2 }),
        item("p4-pinned", { priority: 4, pinnedAt: 1 }),
      ],
    });
    const listed = selectSidebarBacklogItems(state, 1_000);

    expect(ids(listed)).toEqual(["p3-pinned", "p4-pinned", "p1", "p2"]);
    expect(selectUpNextBacklogItem(listed)?._id).toBe("p1");
  });

  it("has no Up next when every listed item is pinned", () => {
    const listed = [item("a", { pinnedAt: 1 })];

    expect(selectUpNextBacklogItem(listed)).toBeUndefined();
  });

  it("splits the list into pinned items and the rest, each in list order", () => {
    const { pinned, others } = splitSidebarBacklogItems([
      item("a"),
      item("pinned-1", { pinnedAt: 5 }),
      item("b"),
      item("pinned-2", { pinnedAt: 1 }),
    ]);

    expect(ids(pinned)).toEqual(["pinned-1", "pinned-2"]);
    expect(ids(others)).toEqual(["a", "b"]);
  });

  it("lists what a reorder would show, each subitem at its parent's new place", () => {
    const state = createState({
      backlogSortMode: "custom",
      workItems: [
        item("a"),
        item("a-sub", {
          parentWorkItemId: "a",
          priority: 2,
        }),
        item("pinned", { pinnedAt: 1 }),
        item("b"),
        item("pinned-sub", {
          parentWorkItemId: "pinned",
          priority: 2,
        }),
      ],
    });

    // "a" takes its subitem along, and the pinned parent's subitem keeps
    // its parent's place, between "b" and "a" now.
    expect(
      ids(selectSidebarBacklogItemsAfterReorder(state, 1_000, ["b", "a"])),
    ).toEqual(["pinned", "b", "pinned-sub", "a", "a-sub"]);
  });

  it("groups the list by level for a drag under Priority ordering", () => {
    const listed = [
      item("urgent", { priority: 1 }),
      item("high-1", { priority: 2 }),
      item("high-2", { priority: 2 }),
      item("none"),
    ];
    const levels = (sortMode: "priority_asc" | "priority_desc") =>
      groupSidebarBacklogItemsByLevel(listed, sortMode).map(
        ({ priority, items }) => [priority, ids(items)],
      );

    // Every level shows, empty ones included, with its items in list order.
    expect(levels("priority_asc")).toEqual([
      [1, ["urgent"]],
      [2, ["high-1", "high-2"]],
      [3, []],
      [4, []],
      [undefined, ["none"]],
    ]);
    expect(levels("priority_desc").map(([priority]) => priority)).toEqual([
      undefined,
      4,
      3,
      2,
      1,
    ]);
  });

  it("groups the list by project, in the order of each project's first item", () => {
    const listed = [
      item("harbor-pinned", { projectId: "harbor", pinnedAt: 1 }),
      item("loose"),
      item("atlas-1", { projectId: "atlas" }),
      item("harbor-1", { projectId: "harbor" }),
      item("gone", { projectId: "deleted" }),
      item("atlas-2", { projectId: "atlas" }),
    ];
    const groups = groupSidebarBacklogItemsByProject(
      listed,
      (projectId) => projectId !== "deleted",
    ).map(({ projectId, pinned, others }) => [
      projectId,
      ids(pinned),
      ids(others),
    ]);

    // A pinned item leads its project; items without a known project, as
    // when the project is gone, come last together.
    expect(groups).toEqual([
      ["harbor", ["harbor-pinned"], ["harbor-1"]],
      ["atlas", [], ["atlas-1", "atlas-2"]],
      [undefined, [], ["loose", "gone"]],
    ]);
  });
});

describe("moving a backlog item between workflow states", () => {
  const workflowStates: LocalAppState["workflowStates"] = [
    { _id: "todo", name: "To do", color: "#64748b", createdAt: 1 },
    { _id: "doing", name: "In progress", color: "#d97706", createdAt: 1 },
    { _id: "done", name: "Done", color: "#059669", done: true, createdAt: 1 },
    {
      _id: "canceled",
      name: "Canceled",
      color: "#dc2626",
      done: true,
      createdAt: 1,
    },
  ];
  const withItems = (
    workItems: LocalWorkItem[],
    extra: Partial<LocalAppState> = {},
  ) => createState({ workflowStates, workItems, ...extra });

  it("changes only the state between states that aren't done", () => {
    const next = moveBacklogItemToState(
      withItems([synced("a", { status: "settled", workflowStateId: "todo" })]),
      "a",
      "doing",
      factories,
    );

    expect(find(next, "a")).toMatchObject({
      status: "settled",
      workflowStateId: "doing",
    });
  });

  it("closes an item moved into a done state and remembers where it was", () => {
    const next = moveBacklogItemToState(
      withItems(
        [item("a", { workflowStateId: "doing", snoozedUntil: 5_000 })],
        {
          timers: [
            {
              _id: "timer-1",
              startedAt: 400,
              localDate: "2026-10-11",
              workItemId: "a",
              accumulatedDurationMs: 0,
            },
          ],
        },
      ),
      "a",
      "done",
      factories,
    );

    expect(find(next, "a")).toMatchObject({
      status: "archived",
      archivedAt: 1_000,
      workflowStateId: "done",
      workflowStateIdBeforeClose: "doing",
    });
    expect(find(next, "a")?.snoozedUntil).toBeUndefined();
    expect(next.timers).toEqual([]);
  });

  it("closes open subitems only when asked, and reopens them with the parent", () => {
    const state = withItems([
      synced("parent", { workflowStateId: "doing" }),
      synced("open", {
        parentSourceId: "source-parent",
        workflowStateId: "todo",
      }),
      synced("waiting", {
        parentSourceId: "source-parent",
        status: "settled",
        workflowStateId: "doing",
        settledAt: 200,
        settledSourceStatusKey: "waiting",
      }),
      synced("already-closed", {
        parentSourceId: "source-parent",
        status: "archived",
        workflowStateId: "done",
        archivedAt: 100,
      }),
    ]);

    const alone = moveBacklogItemToState(state, "parent", "done", factories);
    expect(find(alone, "open")?.status).toBe("active");

    const closed = moveBacklogItemToState(state, "parent", "done", factories, {
      includeSubitems: true,
    });
    expect(find(closed, "open")).toMatchObject({
      status: "archived",
      workflowStateId: "done",
      settledWithParentId: "parent",
    });
    expect(find(closed, "waiting")).toBe(find(state, "waiting"));
    expect(find(closed, "already-closed")).toBe(find(state, "already-closed"));

    const reopened = moveBacklogItemToState(
      closed,
      "parent",
      "todo",
      factories,
    );
    expect(find(reopened, "parent")).toMatchObject({
      status: "active",
      workflowStateId: "todo",
    });
    expect(find(reopened, "open")).toMatchObject({
      status: "active",
      workflowStateId: "todo",
    });
    expect(find(reopened, "waiting")).toMatchObject({
      status: "settled",
      workflowStateId: "doing",
      settledAt: 200,
      settledSourceStatusKey: "waiting",
    });
    expect(find(reopened, "already-closed")).toBe(
      find(state, "already-closed"),
    );
  });

  it("moves an archived item between done states without reopening it", () => {
    const next = moveBacklogItemToState(
      withItems([item("a", { status: "archived", workflowStateId: "done" })]),
      "a",
      "canceled",
      factories,
    );

    expect(find(next, "a")).toMatchObject({
      status: "archived",
      workflowStateId: "canceled",
    });
  });

  it("reopens a done item when its workflow state is cleared", () => {
    const next = moveBacklogItemToState(
      withItems([item("a", { status: "archived", workflowStateId: "done" })]),
      "a",
      undefined,
      factories,
    );
    expect(find(next, "a")?.status).toBe("active");
    expect(find(next, "a")?.workflowStateId).toBeUndefined();
  });

  it("archives into the first done state, and Restore puts the item back", () => {
    const archived = archiveBacklogItem(
      withItems([item("a", { workflowStateId: "doing" })]),
      "a",
      factories,
    );
    expect(find(archived, "a")).toMatchObject({
      status: "archived",
      workflowStateId: "done",
    });

    expect(find(restoreBacklogItem(archived, "a"), "a")).toMatchObject({
      status: "active",
      workflowStateId: "doing",
    });
  });

  it("closes a settle into a done source state in the state it maps to", () => {
    const next = settleBacklogItem(
      withItems([synced("a", { workflowStateId: "doing" })], {
        workflowStateMappings: [
          {
            source: "azure_devops",
            connectionId: "connection-1",
            sourceStatusKey: "removed",
            workflowStateId: "canceled",
          },
        ],
      }),
      "a",
      factories,
      { state: { name: "Removed", done: true } },
    );

    expect(find(next, "a")).toMatchObject({
      status: "archived",
      workflowStateId: "canceled",
      archivedSourceStatusKey: "removed",
    });
  });
});

describe("writing a move to the source", () => {
  const workflowStates: LocalAppState["workflowStates"] = [
    { _id: "doing", name: "In progress", color: "#d97706", createdAt: 1 },
    { _id: "review", name: "In review", color: "#7c3aed", createdAt: 1 },
    { _id: "done", name: "Done", color: "#059669", done: true, createdAt: 1 },
  ];
  const workflowStateMappings: LocalAppState["workflowStateMappings"] = [
    {
      source: "azure_devops",
      connectionId: "connection-1",
      sourceStatusKey: "active",
      workflowStateId: "doing",
    },
    {
      source: "azure_devops",
      connectionId: "connection-1",
      sourceStatusKey: "resolved",
      sourceStatusLabel: "Resolved",
      workflowStateId: "review",
    },
    {
      source: "azure_devops",
      connectionId: "connection-1",
      sourceStatusKey: "in qa",
      sourceStatusLabel: "In QA",
      workflowStateId: "review",
    },
    {
      source: "azure_devops",
      connectionId: "connection-1",
      sourceStatusKey: "closed",
      sourceStatusLabel: "Closed",
      workflowStateId: "done",
    },
  ];
  const state = () =>
    createState({
      workflowStates,
      workflowStateMappings,
      workItems: [
        synced("a", {
          workflowStateId: "doing",
          importedWorkflowStateId: "doing",
        }),
      ],
    });

  it("shows the new source state at once and keeps a write for later", () => {
    const next = moveBacklogItemToState(state(), "a", "review", factories, {
      sourceWrites: { a: "Resolved" },
    });

    expect(find(next, "a")).toMatchObject({
      workflowStateId: "review",
      importedWorkflowStateId: "review",
      sourceStatusLabel: "Resolved",
      pendingSourceWrite: {
        state: "Resolved",
        previous: { sourceStatusKey: "active", workflowStateId: "doing" },
      },
    });
  });

  const orderedState = () => ({
    ...state(),
    workItems: [
      ...state().workItems,
      item("untouched"),
      item("b"),
      item("c"),
      item("d"),
      item("e"),
    ],
  });
  const ids = (value: LocalAppState) => value.workItems.map((item) => item._id);
  const dragToReview = (before = orderedState()) =>
    moveBacklogItemToState(before, "a", "review", factories, {
      sourceWrites: { a: "Resolved" },
      orderedIds: ["b", "c", "a"],
    });

  it.each(["review", "done"])(
    "restores the persisted drag order and lifecycle after a failed move into %s",
    (destination) => {
      const before = orderedState();
      const moved = moveBacklogItemToState(
        before,
        "a",
        destination,
        factories,
        {
          sourceWrites: { a: destination === "done" ? "Closed" : "Resolved" },
          orderedIds: ["b", "c", "a"],
        },
      );
      expect(ids(moved)).toEqual(["b", "untouched", "c", "a", "d", "e"]);
      const reloaded: LocalAppState = JSON.parse(JSON.stringify(moved));
      const failed = failSourceWrite(reloaded, "a");
      expect(ids(failed)).toEqual(ids(before));
      expect(find(failed, "a")).toMatchObject({
        workflowStateId: "doing",
        status: "active",
        sourceStatusKey: "active",
      });
      expect(find(failed, "a")?.pendingSourceWrite).toBeUndefined();
    },
  );

  it("restores the drag without undoing unrelated reorders, inserted items or notes", () => {
    const moved = dragToReview();
    moved.workItems.splice(2, 0, item("new"));
    const edited = reorderWorkItems(moved, ["e", "d"]);
    const a = find(edited, "a")!;
    a.description = "Keep this note";
    const failed = failSourceWrite(edited, "a");
    expect(ids(failed)).toEqual(["a", "untouched", "new", "b", "c", "e", "d"]);
    expect(find(failed, "a")?.description).toBe("Keep this note");
  });

  it("preserves a later explicit reorder of the dragged range", () => {
    const edited = reorderWorkItems(dragToReview(), ["c", "a", "b"]);
    const failed = failSourceWrite(edited, "a");
    expect(ids(failed)).toEqual(ids(edited));
    expect(find(failed, "a")?.workflowStateId).toBe("doing");
  });

  it("recovers the original order after two coalesced drags", () => {
    const before = orderedState();
    const first = dragToReview(before);
    const second = moveBacklogItemToState(first, "a", "done", factories, {
      sourceWrites: { a: "Closed" },
      orderedIds: ["d", "a"],
    });
    expect(ids(second)).toEqual(["b", "untouched", "c", "d", "a", "e"]);
    const failed = failSourceWrite(second, "a");
    expect(ids(failed)).toEqual(ids(before));
    expect(find(failed, "a")?.workflowStateId).toBe("doing");
  });

  it("advances drag recovery to an older successful write's order", () => {
    const first = dragToReview();
    const second = moveBacklogItemToState(
      first,
      "a",
      "done",
      {
        ...factories,
        now: () => 2000,
      },
      {
        sourceWrites: { a: "Closed" },
        orderedIds: ["d", "a"],
      },
    );
    const acknowledged = completeSourceWrite(second, "a", first.workItems);
    expect(ids(acknowledged)).toEqual(ids(second));
    const failed = failSourceWrite(acknowledged, "a");
    expect(ids(failed)).toEqual(ids(first));
    expect(find(failed, "a")).toMatchObject({
      status: "active",
      workflowStateId: "review",
      sourceStatusKey: "resolved",
    });
  });

  it("keeps the dropped order after a successful source write", () => {
    const moved = dragToReview();
    const completed = completeSourceWrite(moved, "a", moved.workItems);
    expect(ids(completed)).toEqual(ids(moved));
    expect(find(completed, "a")?.pendingSourceWrite).toBeUndefined();
  });

  it.each(["doing", undefined])(
    "retains workflow %s when a move extends a priority-only write",
    (workflowStateId) => {
      const before = state();
      before.workItems[0] = {
        ...before.workItems[0]!,
        workflowStateId,
        importedWorkflowStateId: workflowStateId,
        priority: 2,
        importedPriority: 2,
      };
      const priority = settleBacklogItem(before, "a", factories, {
        priority: 1,
      });
      expect(
        find(priority, "a")?.pendingSourceWrite?.previous,
      ).not.toHaveProperty("workflowStateId");
      const moved = moveBacklogItemToState(priority, "a", "review", factories, {
        sourceWrites: { a: "Resolved" },
      });
      const reloaded: LocalAppState = JSON.parse(JSON.stringify(moved));
      expect(find(failSourceWrite(reloaded, "a"), "a")).toMatchObject({
        workflowStateId,
        importedWorkflowStateId: workflowStateId,
        importedPriority: 2,
        priority: 2,
        sourceStatusKey: "active",
      });
    },
  );

  it.each([
    "child succeeds first",
    "parent fails first",
    "child fails first",
    "both fail, parent first",
  ])("recovers independent parent and child source writes when %s", (order) => {
    const before = state();
    before.workItems.push(
      synced("child", {
        parentWorkItemId: "a",
        workflowStateId: "doing",
        importedWorkflowStateId: "doing",
      }),
    );
    const closed = moveBacklogItemToState(before, "a", "done", factories, {
      includeSubitems: true,
      sourceWrites: { a: "Closed", child: "Closed" },
    });
    const sent = closed.workItems;
    let next: LocalAppState;
    if (order === "child succeeds first") {
      const confirmed = completeSourceWrite(closed, "child", sent);
      next = failSourceWrite(JSON.parse(JSON.stringify(confirmed)), "a");
    } else if (order === "parent fails first") {
      next = completeSourceWrite(failSourceWrite(closed, "a"), "child", sent);
    } else if (order === "child fails first") {
      next = failSourceWrite(failSourceWrite(closed, "child"), "a");
    } else {
      next = failSourceWrite(failSourceWrite(closed, "a"), "child");
    }
    const succeeded =
      order === "child succeeds first" || order === "parent fails first";
    expect(find(next, "a")).toMatchObject({
      status: "active",
      workflowStateId: "doing",
      pendingSourceWrite: undefined,
    });
    expect(find(next, "child")).toMatchObject({
      status: succeeded ? "archived" : "active",
      workflowStateId: succeeded ? "done" : "doing",
      sourceStatusLabel: succeeded ? "Closed" : "Active",
      settledWithParentId: undefined,
    });
    expect(find(next, "child")?.pendingSourceWrite).toBeUndefined();
  });

  it("puts a closed item back where it was when the write fails", () => {
    const closed = moveBacklogItemToState(state(), "a", "done", factories, {
      sourceWrites: { a: "Closed" },
    });
    expect(find(closed, "a")).toMatchObject({
      status: "archived",
      archivedSourceStatusKey: "closed",
    });

    expect(find(failSourceWrite(closed, "a"), "a")).toMatchObject({
      status: "active",
      workflowStateId: "doing",
      sourceStatusKey: "active",
    });
  });

  it("preserves a settled lifecycle when a move write fails", () => {
    const before = state();
    before.workItems[0] = {
      ...before.workItems[0]!,
      status: "settled",
      settledAt: 100,
      settledSourceStatusKey: "active",
    };
    const moved = moveBacklogItemToState(before, "a", "review", factories, {
      sourceWrites: { a: "Resolved" },
    });
    expect(find(failSourceWrite(moved, "a"), "a")).toMatchObject({
      status: "settled",
      settledAt: 100,
      workflowStateId: "doing",
    });
  });

  it.each([
    { snoozedUntil: 9000, returnedAt: undefined },
    { snoozedUntil: undefined, returnedAt: 500 },
  ])(
    "restores parent and carried-child visibility markers $snoozedUntil/$returnedAt after a failed close",
    (markers) => {
      const before = state();
      before.workItems[0] = { ...before.workItems[0]!, ...markers };
      before.workItems.push(
        item("child", {
          parentWorkItemId: "a",
          workflowStateId: "doing",
          ...markers,
        }),
      );
      const closed = moveBacklogItemToState(before, "a", "done", factories, {
        includeSubitems: true,
        sourceWrites: { a: "Closed" },
      });
      for (const id of ["a", "child"]) {
        expect(find(closed, id)).toMatchObject({
          status: "archived",
          snoozedUntil: undefined,
          returnedAt: undefined,
        });
      }
      const restored = failSourceWrite(closed, "a");
      for (const id of ["a", "child"]) {
        expect(find(restored, id)).toMatchObject({
          status: "active",
          workflowStateId: "doing",
          ...markers,
        });
      }
      expect(isBacklogItemSnoozed(find(restored, "a")!, 1000)).toBe(
        markers.snoozedUntil !== undefined,
      );
      expect(isBacklogItemReturned(find(restored, "child")!, 1000)).toBe(
        markers.returnedAt !== undefined,
      );
    },
  );

  it("preserves a carried child's independent snooze during failed-close recovery", () => {
    const before = state();
    before.workItems.push(
      item("child", { parentWorkItemId: "a", workflowStateId: "doing" }),
    );
    const closed = moveBacklogItemToState(before, "a", "done", factories, {
      includeSubitems: true,
      sourceWrites: { a: "Closed" },
    });
    const changed = {
      ...closed,
      workItems: closed.workItems.map((child) =>
        child._id === "child" ? { ...child, snoozedUntil: 9000 } : child,
      ),
    };
    expect(find(failSourceWrite(changed, "a"), "child")).toMatchObject({
      status: "archived",
      snoozedUntil: 9000,
    });
  });

  it("reopens carried subitems when a parent's closing move write fails", () => {
    const before = state();
    before.workItems.push(
      item("child", { parentWorkItemId: "a", workflowStateId: "doing" }),
    );
    const closed = moveBacklogItemToState(before, "a", "done", factories, {
      includeSubitems: true,
      sourceWrites: { a: "Closed" },
    });
    expect(find(closed, "child")?.status).toBe("archived");
    expect(find(failSourceWrite(closed, "a"), "child")).toMatchObject({
      status: "active",
      workflowStateId: "doing",
    });
  });

  it("restores carried children when the parent's reopen write fails", () => {
    const before = state();
    before.workItems.push(
      item("child", { parentWorkItemId: "a", workflowStateId: "doing" }),
    );
    const closed = completeSourceWrite(
      moveBacklogItemToState(before, "a", "done", factories, {
        includeSubitems: true,
        sourceWrites: { a: "Closed" },
      }),
      "a",
    );
    const reopened = moveBacklogItemToState(closed, "a", "doing", factories, {
      sourceWrites: { a: "Active" },
    });
    expect(find(reopened, "child")?.status).toBe("active");
    const edited = {
      ...reopened,
      workItems: reopened.workItems.map((child) =>
        child._id === "child" ? { ...child, note: "Keep this edit" } : child,
      ),
    };
    const failed = failSourceWrite(edited, "a");
    expect(find(failed, "a")?.status).toBe("archived");
    expect(find(failed, "child")).toMatchObject({
      status: "archived",
      workflowStateId: "done",
      settledWithParentId: "a",
      note: "Keep this edit",
    });
  });

  it("changes the source state and leaves the item in its workflow state", () => {
    const inReview = moveBacklogItemToState(state(), "a", "review", factories, {
      sourceWrites: { a: "Resolved" },
    });
    const next = changeBacklogItemSourceState(
      completeSourceWrite(inReview, "a"),
      "a",
      "In QA",
    );

    expect(find(next, "a")).toMatchObject({
      workflowStateId: "review",
      sourceStatusLabel: "In QA",
      pendingSourceWrite: { state: "In QA" },
    });
  });
});

describe("changing a backlog item's priority", () => {
  const writes = { writesToSource: true, now: 1_000 };
  const state = () =>
    createState({
      workflowStates: [
        { _id: "doing", name: "In progress", color: "#d97706", createdAt: 1 },
        { _id: "review", name: "In review", color: "#7c3aed", createdAt: 1 },
      ],
      workflowStateMappings: [
        {
          source: "azure_devops",
          connectionId: "connection-1",
          sourceStatusKey: "resolved",
          sourceStatusLabel: "Resolved",
          workflowStateId: "review",
        },
      ],
      workItems: [
        synced("a", {
          priority: 2,
          importedPriority: 2,
          workflowStateId: "doing",
          importedWorkflowStateId: "doing",
        }),
      ],
    });

  it("writes a changed level to the source after the Undo window", () => {
    const next = changeBacklogItemPriority(state(), "a", 3, writes);

    expect(find(next, "a")).toMatchObject({
      priority: 3,
      importedPriority: 3,
      pendingSourceWrite: {
        readyAt: 9_000,
        state: undefined,
        priority: 3,
        previous: { priority: 2, importedPriority: 2 },
      },
    });
  });

  it("writes at once when the change has no Undo, as the editor's save", () => {
    const next = changeBacklogItemPriority(state(), "a", 3, {
      ...writes,
      undoWindow: false,
    });

    expect(find(next, "a")?.pendingSourceWrite?.readyAt).toBe(1_000);
  });

  it("drops the write when the level goes back to the source's", () => {
    const changed = changeBacklogItemPriority(state(), "a", 3, writes);
    const back = changeBacklogItemPriority(changed, "a", 2, writes);

    expect(find(back, "a")).toMatchObject({ priority: 2, importedPriority: 2 });
    expect(find(back, "a")?.pendingSourceWrite).toBeUndefined();
  });

  it("keeps a move's pending state, and the move keeps a pending priority", () => {
    const moved = moveBacklogItemToState(state(), "a", "review", factories, {
      sourceWrites: { a: "Resolved" },
    });
    const changed = changeBacklogItemPriority(moved, "a", 3, writes);
    expect(find(changed, "a")?.pendingSourceWrite).toMatchObject({
      state: "Resolved",
      priority: 3,
      previous: { sourceStatusKey: "active", workflowStateId: "doing" },
    });
    // Back to the source's level: the move's state still goes.
    expect(
      find(changeBacklogItemPriority(changed, "a", 2, writes), "a")
        ?.pendingSourceWrite,
    ).toMatchObject({ state: "Resolved", priority: undefined });

    const prioritized = changeBacklogItemPriority(state(), "a", 1, writes);
    const thenMoved = moveBacklogItemToState(
      prioritized,
      "a",
      "review",
      factories,
      { sourceWrites: { a: "Resolved" } },
    );
    expect(find(thenMoved, "a")?.pendingSourceWrite).toMatchObject({
      state: "Resolved",
      priority: 1,
      previous: { importedPriority: 2, workflowStateId: "doing" },
    });
  });

  it("keeps a pending priority when a settle writes a state", () => {
    const changed = changeBacklogItemPriority(state(), "a", 3, writes);
    const settled = settleBacklogItem(changed, "a", factories, {
      state: { name: "Waiting", done: false },
      priority: 3,
    });

    expect(find(settled, "a")).toMatchObject({
      status: "settled",
      settledImportedPriority: 3,
      pendingSourceWrite: {
        state: "Waiting",
        priority: 3,
        previous: { importedPriority: 2, workflowStateId: "doing" },
      },
    });
  });

  it("refuses No priority on a synced item whose source has a priority", () => {
    expect(changeBacklogItemPriority(state(), "a", undefined, writes)).toEqual(
      state(),
    );
    expect(getPriorityRefusal(find(state(), "a")!, undefined)).toBeDefined();
    expect(getPriorityRefusal(find(state(), "a")!, 4)).toBeUndefined();

    const manual = createState({ workItems: [item("m", { priority: 2 })] });
    expect(getPriorityRefusal(item("m", { priority: 2 }), undefined)).toBe(
      undefined,
    );
    expect(
      find(changeBacklogItemPriority(manual, "m", undefined, writes), "m")
        ?.priority,
    ).toBeUndefined();

    // A source without a priority takes No priority back.
    const unset = createState({ workItems: [synced("u")] });
    const raised = changeBacklogItemPriority(unset, "u", 2, writes);
    const cleared = changeBacklogItemPriority(raised, "u", undefined, writes);
    expect(find(cleared, "u")).toMatchObject({
      priority: undefined,
      importedPriority: undefined,
      pendingSourceWrite: undefined,
    });
  });

  it("routes a patch's priority through the same write, and refuses the whole patch with No priority", () => {
    const patched = patchBacklogItem(
      state(),
      "a",
      { priority: 3, title: "Renamed" },
      writes,
    );
    expect(find(patched, "a")).toMatchObject({
      title: "Renamed",
      priority: 3,
      pendingSourceWrite: { priority: 3 },
    });

    expect(
      patchBacklogItem(
        state(),
        "a",
        { priority: undefined, title: "Renamed" },
        writes,
      ),
    ).toEqual(state());
  });

  it("keeps the change in Ajour when the plugin can't write", () => {
    const next = changeBacklogItemPriority(state(), "a", 3, {
      ...writes,
      writesToSource: false,
    });

    expect(find(next, "a")).toMatchObject({ priority: 3, importedPriority: 2 });
    expect(find(next, "a")?.pendingSourceWrite).toBeUndefined();
  });

  it("follows the source again once the write is sent", () => {
    const sent = completeSourceWrite(
      changeBacklogItemPriority(state(), "a", 3, writes),
      "a",
    );

    expect(find(sent, "a")).toMatchObject({ priority: 3, importedPriority: 3 });
    expect(find(sent, "a")?.pendingSourceWrite).toBeUndefined();
  });

  it("puts the previous priority back when the write fails, and leaves the item where it is", () => {
    const failed = failSourceWrite(
      changeBacklogItemPriority(state(), "a", 3, writes),
      "a",
    );
    expect(find(failed, "a")).toMatchObject({
      status: "active",
      priority: 2,
      importedPriority: 2,
      workflowStateId: "doing",
    });
    expect(find(failed, "a")?.pendingSourceWrite).toBeUndefined();

    // A settled item stays settled, with the priority it was settled with.
    const settled = settleBacklogItem(state(), "a", factories);
    const failedSettled = failSourceWrite(
      changeBacklogItemPriority(settled, "a", 1, writes),
      "a",
    );
    expect(find(failedSettled, "a")).toMatchObject({
      status: "settled",
      priority: 2,
      importedPriority: 2,
      settledImportedPriority: 2,
    });
  });

  it("keeps a settled item settled after its write, so the next sync doesn't return it", () => {
    const settled = settleBacklogItem(state(), "a", factories);
    const changed = changeBacklogItemPriority(settled, "a", 1, writes);

    expect(find(changed, "a")).toMatchObject({
      status: "settled",
      importedPriority: 1,
      settledImportedPriority: 1,
    });
  });

  it("keeps a held priority held when a move joins it, and lets a move replace a held write without one", () => {
    const held = holdSourceWrite(
      changeBacklogItemPriority(state(), "a", 3, writes),
      "a",
      2_000,
    );
    const moved = moveBacklogItemToState(held, "a", "review", factories, {
      sourceWrites: { a: "Resolved" },
    });
    expect(find(moved, "a")?.pendingSourceWrite).toMatchObject({
      heldAt: 2_000,
      state: "Resolved",
      priority: 3,
    });

    const heldMove = holdSourceWrite(
      moveBacklogItemToState(state(), "a", "review", factories, {
        sourceWrites: { a: "Resolved" },
      }),
      "a",
      2_000,
    );
    const movedBack = moveBacklogItemToState(
      heldMove,
      "a",
      "doing",
      factories,
      {
        sourceWrites: { a: "Active" },
      },
    );
    expect(find(movedBack, "a")?.pendingSourceWrite).toMatchObject({
      state: "Active",
    });
    expect(find(movedBack, "a")?.pendingSourceWrite?.heldAt).toBeUndefined();
  });

  it("keeps a held priority held when a settle joins it", () => {
    const held = holdSourceWrite(
      changeBacklogItemPriority(state(), "a", 3, writes),
      "a",
      2_000,
    );
    const settled = settleBacklogItem(held, "a", factories, {
      state: { name: "Resolved", done: false },
    });

    expect(find(settled, "a")?.pendingSourceWrite).toMatchObject({
      heldAt: 2_000,
      state: "Resolved",
      priority: 3,
    });
  });

  it("writes the source's level back while a sent request may still set another", () => {
    const sent = markSourceWriteSent(
      changeBacklogItemPriority(state(), "a", 3, writes),
      "a",
    );
    const back = changeBacklogItemPriority(sent, "a", 2, writes);
    expect(find(back, "a")).toMatchObject({
      priority: 2,
      importedPriority: 2,
      pendingSourceWrite: { readyAt: 9_000, priority: 2 },
    });

    // The sent level landed: the follow-up still goes, and a failure of it
    // puts back the level the source has now.
    const landed = completeSourceWrite(back, "a", sent.workItems);
    expect(find(landed, "a")?.pendingSourceWrite).toMatchObject({
      priority: 2,
      previous: { importedPriority: 3 },
    });
    expect(
      find(changeBacklogItemPriority(landed, "a", 3, writes), "a")
        ?.pendingSourceWrite,
    ).toBeUndefined();

    // A request the source refused set nothing.
    const refused = holdSourceWrite(sent, "a", 2_000);
    expect(
      find(changeBacklogItemPriority(refused, "a", 2, writes), "a")
        ?.pendingSourceWrite,
    ).toBeUndefined();
  });

  it("refuses No priority while a sent request may set a level on a source without one", () => {
    const unset = createState({ workItems: [synced("u")] });
    const sent = markSourceWriteSent(
      changeBacklogItemPriority(unset, "u", 2, writes),
      "u",
    );

    expect(getPriorityRefusal(find(sent, "u")!, undefined)).toBeDefined();
  });

  it("puts a settled item back as it was when a move joined its priority write and the write fails", () => {
    const withDone = {
      ...state(),
      workflowStates: [
        ...state().workflowStates,
        {
          _id: "done",
          name: "Done",
          color: "#059669",
          done: true,
          createdAt: 1,
        },
      ],
    };
    const settled = settleBacklogItem(withDone, "a", factories);
    const changed = changeBacklogItemPriority(settled, "a", 3, writes);
    // The move closes the item, which clears what its settle remembered.
    const moved = moveBacklogItemToState(changed, "a", "done", factories, {
      sourceWrites: { a: "Closed" },
    });
    expect(find(moved, "a")?.status).toBe("archived");
    const failed = failSourceWrite(moved, "a");

    expect(find(failed, "a")).toMatchObject({
      status: "settled",
      settledAt: 1_000,
      settleId: "settle-1",
      settledSourceStatusKey: "active",
      settledImportedPriority: 2,
      priority: 2,
      importedPriority: 2,
      sourceStatusKey: "active",
      workflowStateId: "doing",
      importedWorkflowStateId: "doing",
    });
  });

  it("removes a pending priority when a settle picks the source's level", () => {
    const changed = changeBacklogItemPriority(state(), "a", 3, writes);
    const settled = settleBacklogItem(changed, "a", factories, { priority: 2 });
    expect(find(settled, "a")).toMatchObject({
      status: "settled",
      priority: 2,
      importedPriority: 2,
      settledImportedPriority: 2,
    });
    expect(find(settled, "a")?.pendingSourceWrite).toBeUndefined();

    // With a new state, only the state goes.
    const withState = settleBacklogItem(changed, "a", factories, {
      state: { name: "Resolved", done: false },
      priority: 2,
    });
    expect(find(withState, "a")).toMatchObject({
      importedPriority: 2,
      pendingSourceWrite: { state: "Resolved", priority: undefined },
    });

    // A sent level may still land, so the source's level goes after it.
    const sent = markSourceWriteSent(changed, "a");
    expect(
      find(settleBacklogItem(sent, "a", factories, { priority: 2 }), "a")
        ?.pendingSourceWrite,
    ).toMatchObject({ priority: 2 });
  });

  it("keeps a moved item's workflow state when a settle changes only its priority", () => {
    const moved = moveBacklogItemToState(state(), "a", "review", factories, {
      sourceWrites: { a: "Resolved" },
    });
    const settled = settleBacklogItem(moved, "a", factories, { priority: 3 });

    expect(find(settled, "a")).toMatchObject({
      status: "settled",
      workflowStateId: "review",
      importedWorkflowStateId: "review",
      pendingSourceWrite: { state: "Resolved", priority: 3 },
    });
  });
});

describe("settled assignee baseline", () => {
  it.each([
    { assignee: { id: "ana", displayName: "Ana" }, expected: "ana" },
    { assignee: null, expected: null },
    { assignee: undefined, expected: undefined },
  ])(
    "records the known assignee at settle and clears it at unsettle: %j",
    ({ assignee, expected }) => {
      const settled = settleBacklogItem(
        createState({ workItems: [synced("a", { assignee })] }),
        "a",
        factories,
      );
      expect(find(settled, "a")?.settledAssigneeId).toBe(expected);
      expect(
        find(unsettleBacklogItem(settled, "a"), "a")?.settledAssigneeId,
      ).toBeUndefined();
    },
  );
});

describe("an agent's tracker write at once (ADR 0034)", () => {
  const previous = { sourceStatusKey: "active", sourceStatusLabel: "Active" };
  const waiting = (readyAt: number, heldAt?: number) => ({
    pendingSourceWrite: {
      state: "Closed",
      readyAt,
      previous,
      ...(heldAt !== undefined ? { heldAt } : {}),
    },
  });

  it("makes the named items' writes go now, leaving held writes and other items alone", () => {
    const state = createState({
      workItems: [
        synced("a", waiting(9_000)),
        synced("held", waiting(9_000, 500)),
        synced("other", waiting(9_000)),
      ],
    });

    const next = readySourceWritesNow(state, ["a", "held"], 1_000);

    expect(find(next, "a")?.pendingSourceWrite?.readyAt).toBe(1_000);
    expect(find(next, "held")?.pendingSourceWrite).toMatchObject({
      readyAt: 9_000,
      heldAt: 500,
    });
    expect(find(next, "other")?.pendingSourceWrite?.readyAt).toBe(9_000);
  });

  it("returns the same state when no write waits", () => {
    const state = createState({
      workItems: [synced("a", waiting(500)), synced("b")],
    });

    expect(readySourceWritesNow(state, ["a", "b"], 1_000)).toBe(state);
  });

  it("finds a write in its Undo window on the item or an open subitem it would carry", () => {
    const state = createState({
      workItems: [
        synced("parent"),
        synced("child", { parentWorkItemId: "parent", ...waiting(9_000) }),
        synced("ready", waiting(500)),
        synced("held", waiting(9_000, 500)),
      ],
    });

    expect(hasSourceWriteInUndoWindow(state, "parent", 1_000)).toBe(true);
    expect(hasSourceWriteInUndoWindow(state, "child", 1_000)).toBe(true);
    // A write past its window, or one held for review, waits for nothing.
    expect(hasSourceWriteInUndoWindow(state, "ready", 1_000)).toBe(false);
    expect(hasSourceWriteInUndoWindow(state, "held", 1_000)).toBe(false);
    expect(hasSourceWriteInUndoWindow(state, "missing", 1_000)).toBe(false);
  });
});
