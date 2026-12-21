import { describe, expect, it } from "vitest";
import { lockedWeekMessage } from "@/domain/time/locked-weeks";
import {
  addTimeEntryClipboardActions,
  getCalendarSuggestionActions,
  getCommitLineActions,
  getBacklogItemActions,
  getObjectActionSections,
  getProjectActions,
  getTaskActions,
  getTaskSelectionActions,
  formatEntryCount,
  getTimeEntryActions,
  getTimeEntryActionState,
  getTimeEntrySelectionActions,
  markLockedActions,
  type ObjectAction,
} from "@/domain/actions/object-actions";

function ids(actions: ObjectAction[]) {
  return actions.map((action) => action.id);
}

function lockedIds(actions: ObjectAction[]) {
  return actions.filter((action) => action.locked).map((action) => action.id);
}

function disabledReasons(actions: ObjectAction[]) {
  return Object.fromEntries(
    actions
      .filter((action) => action.disabledReason)
      .map((action) => [action.id, action.disabledReason]),
  );
}

describe("time entry actions", () => {
  it("lists the saved entry set in spec order with Delete last", () => {
    const actions = getTimeEntryActions("saved");

    expect(ids(actions)).toEqual([
      "edit",
      "continue",
      "duplicate",
      "duplicate-to",
      "move-to",
      "delete",
    ]);
    expect(actions.every((action) => !action.disabledReason)).toBe(true);
    expect(actions.at(-1)).toMatchObject({ id: "delete", destructive: true });
  });

  it("swaps Continue for Stop and Delete for Discard on a running entry", () => {
    const actions = getTimeEntryActions("running");

    expect(ids(actions)).toEqual([
      "edit",
      "stop",
      "duplicate",
      "duplicate-to",
      "move-to",
      "discard",
    ]);
  });

  it("keeps relocation actions listed but disabled while running", () => {
    const disabled = getTimeEntryActions("running").filter(
      (action) => action.disabledReason,
    );

    expect(disabled.map((action) => action.id)).toEqual([
      "duplicate",
      "duplicate-to",
      "move-to",
    ]);
    expect(disabled[0]?.disabledReason).toBe("Stop the running entry first");
  });

  it("gives a saved entry every action, without hints", () => {
    const actions = getTimeEntryActions("saved");

    expect(actions.every((action) => !action.disabledReason)).toBe(true);
    expect(actions.filter((action) => action.hint)).toEqual([]);
  });

  it("disables Edit, Continue and relocation inside an editor with an invalid draft", () => {
    const actions = getTimeEntryActions("saved", {
      isEditing: true,
      invalidDraftReason: "Enter a valid duration first",
    });

    expect(actions.find((action) => action.id === "edit")?.disabledReason).toBe(
      "Already editing",
    );
    expect(
      actions.find((action) => action.id === "duplicate")?.disabledReason,
    ).toBe("Enter a valid duration first");
    // Continue saves the draft first, so it needs a valid draft too.
    expect(
      actions.find((action) => action.id === "continue")?.disabledReason,
    ).toBe("Enter a valid duration first");
    expect(
      actions.find((action) => action.id === "delete")?.disabledReason,
    ).toBeUndefined();
  });

  it("adds Mark as not committed before Delete on a committed entry", () => {
    expect(ids(getTimeEntryActions("committed"))).toEqual([
      "edit",
      "continue",
      "duplicate",
      "duplicate-to",
      "move-to",
      "mark-not-committed",
      "delete",
    ]);
  });

  it("disables what would change an entry of a submitted week, with the reason", () => {
    const reason = lockedWeekMessage("2026-10-05");
    const actions = getTimeEntryActions("committed", { lockedReason: reason });

    expect(actions.map((action) => [action.id, action.disabledReason])).toEqual(
      [
        ["edit", undefined],
        ["continue", undefined],
        ["duplicate", reason],
        ["duplicate-to", undefined],
        ["move-to", reason],
        ["mark-not-committed", reason],
        ["delete", reason],
      ],
    );
    expect(lockedIds(actions)).toEqual([
      "duplicate",
      "move-to",
      "mark-not-committed",
      "delete",
    ]);
  });

  it("derives the action state from the running and committed flags", () => {
    expect(getTimeEntryActionState({ isRunning: true })).toBe("running");
    expect(getTimeEntryActionState({ isCommitted: true })).toBe("committed");
    expect(getTimeEntryActionState({})).toBe("saved");
  });
});

describe("time entry selection actions", () => {
  it("names each selection action with its count and leaves out single-entry actions", () => {
    const actions = getTimeEntrySelectionActions({ saved: 3, committed: 2 });

    expect(actions.map((action) => action.label)).toEqual([
      "Duplicate 3 entries",
      "Duplicate 3 entries to…",
      "Move 3 entries to…",
      "Mark 2 entries as not committed",
      "Delete 3 entries",
    ]);
    expect(ids(actions)).not.toContain("edit");
    expect(ids(actions)).not.toContain("continue");
    expect(actions.at(-1)?.destructive).toBe(true);
    expect(disabledReasons(actions)).toEqual({});
  });

  it("lists Mark as not committed only when a committed entry is selected", () => {
    expect(
      ids(getTimeEntrySelectionActions({ saved: 2, committed: 0 })),
    ).toEqual(["duplicate", "duplicate-to", "move-to", "delete"]);
    expect(
      getTimeEntrySelectionActions({ saved: 2, committed: 1 }).find(
        (action) => action.id === "mark-not-committed",
      )?.label,
    ).toBe("Mark 1 entry as not committed");
  });

  it("disables the actions when only the running entry is selected", () => {
    expect(
      disabledReasons(getTimeEntrySelectionActions({ saved: 0, committed: 0 })),
    ).toEqual({
      duplicate: "Stop the running entry first",
      "duplicate-to": "Stop the running entry first",
      "move-to": "Stop the running entry first",
      delete: "Stop the running entry first",
    });
  });

  it("disables the selection's actions on a submitted week, except Duplicate to…", () => {
    const reason = lockedWeekMessage("2026-10-05");

    const actions = getTimeEntrySelectionActions({
      saved: 2,
      committed: 2,
      lockedReason: reason,
    });

    expect(actions.map((action) => [action.id, action.disabledReason])).toEqual(
      [
        ["duplicate", reason],
        ["duplicate-to", undefined],
        ["move-to", reason],
        ["mark-not-committed", reason],
        ["delete", reason],
      ],
    );
    expect(lockedIds(actions)).toEqual([
      "duplicate",
      "move-to",
      "mark-not-committed",
      "delete",
    ]);
  });

  it("lists Mark as not committed on a Commit page line with a committed entry", () => {
    expect(
      getCommitLineActions({ entries: 1, committed: 1 }).map(
        (action) => action.label,
      ),
    ).toEqual(["Mark as not committed"]);
    // A line of several entries names how many it marks, as a selection does.
    expect(
      getCommitLineActions({ entries: 3, committed: 2 }).map(
        (action) => action.label,
      ),
    ).toEqual(["Mark 2 entries as not committed"]);
    expect(
      getCommitLineActions({ entries: 3, committed: 1 }).map(
        (action) => action.label,
      ),
    ).toEqual(["Mark 1 entry as not committed"]);
  });

  it("lists nothing on a Commit page line without a committed entry", () => {
    expect(getCommitLineActions({ entries: 2, committed: 0 })).toEqual([]);
  });

  it("greys a Commit page line's action on a submitted week", () => {
    const reason = lockedWeekMessage("2026-10-05");

    const actions = getCommitLineActions({
      entries: 2,
      committed: 2,
      lockedReason: reason,
    });

    expect(disabledReasons(actions)).toEqual({
      "mark-not-committed": reason,
    });
    expect(lockedIds(actions)).toEqual(["mark-not-committed"]);
  });

  it("marks only the actions the submitted week disables as locked", () => {
    const reason = lockedWeekMessage("2026-10-05");

    expect(
      markLockedActions<ObjectAction>(
        [
          { id: "paste", label: "Paste", disabledReason: reason },
          {
            id: "delete-row",
            label: "Delete row",
            disabledReason: "Stop the running entry first",
          },
          { id: "open", label: "Open" },
        ],
        reason,
      ).map((action) => [action.id, action.locked]),
    ).toEqual([
      ["paste", true],
      ["delete-row", undefined],
      ["open", undefined],
    ]);
  });

  it("counts entries in words", () => {
    expect(formatEntryCount(1)).toBe("1 entry");
    expect(formatEntryCount(4)).toBe("4 entries");
  });
});

describe("project actions", () => {
  it("lists Edit, New task, Add to favorites and a destructive Archive last on an active project", () => {
    const actions = getProjectActions({ status: "active" });

    expect(ids(actions)).toEqual(["edit", "new-task", "favorite", "archive"]);
    expect(disabledReasons(actions)).toEqual({});
    expect(actions.at(-1)).toMatchObject({ id: "archive", destructive: true });
  });

  it("swaps Archive for Restore and blocks the rest on an archived project", () => {
    const actions = getProjectActions({ status: "archived" });

    expect(ids(actions)).toEqual(["edit", "new-task", "favorite", "restore"]);
    expect(disabledReasons(actions)).toEqual({
      edit: "Restore the project first",
      "new-task": "Restore the project first",
      favorite: "Restore the project first",
    });
    expect(actions.at(-1)?.destructive).toBeUndefined();
  });

  it("swaps Add to favorites for Remove from favorites once starred", () => {
    const actions = getProjectActions({ status: "active", favoritedAt: 1 });

    expect(actions[2]).toMatchObject({
      id: "unfavorite",
      label: "Remove from favorites",
    });
  });
});

describe("task actions", () => {
  const active = { status: "active" } as const;
  const archived = { status: "archived" } as const;

  it("lists the active task set with Archive last", () => {
    const actions = getTaskActions(active, active);

    expect(ids(actions)).toEqual([
      "start-entry",
      "new-entry",
      "edit",
      "assign-shortcut",
      "favorite",
      "archive",
    ]);
    expect(disabledReasons(actions)).toEqual({});
    expect(actions.at(-1)?.destructive).toBe(true);
  });

  it("swaps Add to favorites for Remove from favorites once starred", () => {
    const actions = getTaskActions(active, { ...active, favoritedAt: 1 });

    expect(actions[4]).toMatchObject({
      id: "unfavorite",
      label: "Remove from favorites",
    });
  });

  it("keeps Restore available on an archived task and blocks the work actions", () => {
    const actions = getTaskActions(active, archived);

    expect(ids(actions)).toEqual([
      "start-entry",
      "new-entry",
      "edit",
      "assign-shortcut",
      "favorite",
      "restore",
    ]);
    expect(disabledReasons(actions)).toEqual({
      "start-entry": "Restore the task first",
      "new-entry": "Restore the task first",
      edit: "Restore the task first",
      "assign-shortcut": "Restore the task first",
      favorite: "Restore the task first",
    });
  });

  it("blocks every action, Restore included, in an archived project", () => {
    expect(disabledReasons(getTaskActions(archived, active))).toEqual({
      "start-entry": "Restore the project first",
      "new-entry": "Restore the project first",
      edit: "Restore the project first",
      "assign-shortcut": "Restore the project first",
      favorite: "Restore the project first",
      archive: "Restore the project first",
    });
    expect(
      getTaskActions(archived, archived).find(
        (action) => action.id === "restore",
      )?.disabledReason,
    ).toBe("Restore the project first");
  });
});

describe("a selection of several tasks", () => {
  const project = { status: "active" } as const;
  const active = { status: "active" } as const;
  const starred = { status: "active", favoritedAt: 1 } as const;
  const archived = { status: "archived" } as const;

  it("offers the favorite and archive actions every task shares, with the count", () => {
    const actions = getTaskSelectionActions(project, [active, active, active]);

    expect(actions.map(({ id, label }) => ({ id, label }))).toEqual([
      { id: "favorite", label: "Add 3 tasks to favorites" },
      { id: "archive", label: "Archive 3 tasks" },
    ]);
    expect(actions.at(-1)?.destructive).toBe(true);
  });

  it("leaves out an action one of the tasks does not offer", () => {
    expect(ids(getTaskSelectionActions(project, [active, starred]))).toEqual([
      "archive",
    ]);
    expect(ids(getTaskSelectionActions(project, [starred, starred]))).toEqual([
      "unfavorite",
      "archive",
    ]);
  });

  it("offers Restore on archived tasks, whose other actions are disabled", () => {
    expect(
      getTaskSelectionActions(project, [archived, archived]).map(
        ({ id, label }) => ({ id, label }),
      ),
    ).toEqual([{ id: "restore", label: "Restore 2 tasks" }]);
  });

  it("offers nothing in an archived project, nor the actions of one task", () => {
    expect(
      getTaskSelectionActions({ status: "archived" }, [active, active]),
    ).toEqual([]);
    expect(
      ids(getTaskSelectionActions(project, [active, active])),
    ).not.toContain("edit");
  });
});

describe("task actions in a managed project", () => {
  const managed = {
    status: "active",
    source: { pluginId: "p", connectionId: "c", remoteId: "acme", syncedAt: 1 },
  } as const;

  it("offers Merge into… before Archive, on active and archived tasks", () => {
    expect(ids(getTaskActions(managed, { status: "active" }))).toEqual([
      "start-entry",
      "new-entry",
      "edit",
      "assign-shortcut",
      "favorite",
      "merge-into",
      "archive",
    ]);
    expect(
      getTaskActions(managed, { status: "archived" }).find(
        (action) => action.id === "merge-into",
      ),
    ).toMatchObject({ label: "Merge into…", disabledReason: undefined });
  });

  it("does not offer Merge into… on a Local only task or in a Local only project", () => {
    const hidden = (project: object, task: object) =>
      ids(
        getTaskActions(
          { ...managed, ...project },
          { status: "active", ...task },
        ),
      );

    expect(hidden({}, { commitAs: "local" })).not.toContain("merge-into");
    expect(hidden({ localOnly: true }, {})).not.toContain("merge-into");
    expect(hidden({}, {})).toContain("merge-into");
  });

  it("blocks Merge into… in an archived project", () => {
    expect(
      disabledReasons(
        getTaskActions({ ...managed, status: "archived" }, managed),
      ),
    ).toMatchObject({ "merge-into": "Restore the project first" });
  });
});

describe("backlog item actions", () => {
  const manualItem = { status: "active", source: "manual" } as const;
  const syncedItem = {
    status: "active",
    source: "jira",
    sourceUrl: "https://example.atlassian.net/browse/ENG-42",
  } as const;

  it("lists a manual root item with Snooze and Settle, without Open in source or Archive", () => {
    const actions = getBacklogItemActions(manualItem, {
      subitemCount: 0,
      isRunning: false,
    });

    expect(ids(actions)).toEqual([
      "start-entry",
      "new-entry",
      "edit",
      "add-subitem",
      "snooze",
      "pin",
      "settle",
      "delete",
    ]);
    expect(disabledReasons(actions)).toEqual({});
    expect(actions.at(-1)?.destructive).toBe(true);
  });

  it("lists Reply and hand back… after Settle or Unsettle while the item needs the user", () => {
    const options = { subitemCount: 0, isRunning: false, needsYou: true };
    expect(ids(getBacklogItemActions(syncedItem, options)).slice(6, 8)).toEqual(
      ["settle", "reply-hand-back"],
    );
    expect(
      ids(
        getBacklogItemActions({ ...syncedItem, status: "settled" }, options),
      ).slice(6, 8),
    ).toEqual(["unsettle", "reply-hand-back"]);
    expect(
      getBacklogItemActions(syncedItem, options).find(
        (action) => action.id === "reply-hand-back",
      )?.label,
    ).toBe("Reply and hand back…");
    expect(
      ids(
        getBacklogItemActions({ ...syncedItem, status: "archived" }, options),
      ),
    ).not.toContain("reply-hand-back");
    expect(
      ids(getBacklogItemActions(syncedItem, { ...options, needsYou: false })),
    ).not.toContain("reply-hand-back");
  });

  it("lists Hand off to <tool> per tool after triage, each with why it can't", () => {
    const handoffTools = [
      { key: "agent-handoff:t3", label: "T3 Code" },
      {
        key: "agent-handoff:claude",
        label: "Claude Code",
        disabledReason: "claude isn't on PATH.",
      },
    ];
    const options = {
      subitemCount: 0,
      isRunning: false,
      handoffTools,
    };
    const actions = getBacklogItemActions(
      { ...syncedItem, projectId: "p" },
      options,
    );
    expect(ids(actions).slice(6, 9)).toEqual([
      "settle",
      "hand-off:agent-handoff:t3",
      "hand-off:agent-handoff:claude",
    ]);
    expect(
      actions
        .filter((action) => action.group === "hand-off")
        .map((a) => a.label),
    ).toEqual(["Hand off to T3 Code", "Hand off to Claude Code"]);
    expect(disabledReasons(actions)).toEqual({
      "hand-off:agent-handoff:claude": "claude isn't on PATH.",
    });
    // A hand off works in the item's project's folder.
    expect(
      disabledReasons(getBacklogItemActions(syncedItem, options)),
    ).toMatchObject({
      "hand-off:agent-handoff:t3": "Add the item to a project first",
    });
    expect(
      disabledReasons(
        getBacklogItemActions(
          { ...syncedItem, projectId: "p", status: "archived" },
          options,
        ),
      ),
    ).toMatchObject({ "hand-off:agent-handoff:t3": "Restore the item first" });
    // One hand off per item at a time.
    expect(
      disabledReasons(
        getBacklogItemActions(
          { ...syncedItem, projectId: "p" },
          { ...options, handoffStarting: true },
        ),
      ),
    ).toEqual({
      "hand-off:agent-handoff:t3": "A hand off of this item is starting",
      "hand-off:agent-handoff:claude": "A hand off of this item is starting",
    });
    expect(
      ids(getBacklogItemActions(syncedItem, { ...options, handoffTools: [] })),
    ).not.toContain("hand-off:agent-handoff:t3");
  });

  it("lists Choose your tools in the hand-off slot while no tool is on", () => {
    const options = {
      subitemCount: 0,
      isRunning: false,
      handoffTools: [],
      chooseHandoffTools: true,
    };
    const actions = getBacklogItemActions(
      { ...syncedItem, projectId: "p" },
      options,
    );
    expect(ids(actions).slice(6, 8)).toEqual([
      "settle",
      "choose-handoff-tools",
    ]);
    expect(actions[7]).toMatchObject({
      label: "Choose your tools",
      group: "hand-off",
      hint: "Pick the coding tools Ajour hands off to",
    });
    // Choosing tools needs neither a project nor an active item.
    expect(
      disabledReasons(
        getBacklogItemActions({ ...syncedItem, status: "archived" }, options),
      )["choose-handoff-tools"],
    ).toBeUndefined();
    // A tool that is on takes its place.
    expect(
      ids(
        getBacklogItemActions(syncedItem, {
          ...options,
          handoffTools: [{ key: "agent-handoff:t3", label: "T3 Code" }],
        }),
      ),
    ).not.toContain("choose-handoff-tools");
  });

  it("lists Archive before Delete for a synced item, both destructive", () => {
    const actions = getBacklogItemActions(syncedItem, {
      subitemCount: 0,
      isRunning: false,
    });

    expect(ids(actions).slice(-4)).toEqual([
      "settle",
      "open-in-source",
      "archive",
      "delete",
    ]);
    expect(actions.slice(-2).every((action) => action.destructive)).toBe(true);
  });

  it("swaps Start entry for Stop on the running item and retains manual entry and archive rules", () => {
    const options = { subitemCount: 0, isRunning: true };
    const running = getBacklogItemActions(manualItem, options);
    expect(ids(running)[0]).toBe("stop-entry");
    expect(ids(running)).not.toContain("start-entry");
    expect(running[0]?.disabledReason).toBeUndefined();
    expect(
      running.find((action) => action.id === "new-entry")?.disabledReason,
    ).toBeUndefined();
    expect(
      getBacklogItemActions(
        { ...manualItem, status: "archived" },
        { ...options, isRunning: false },
      ).find((action) => action.id === "start-entry")?.disabledReason,
    ).toBe("Restore the item first");
    expect(
      getBacklogItemActions(manualItem, { ...options, isRunning: false }).find(
        (action) => action.id === "start-entry",
      )?.disabledReason,
    ).toBeUndefined();
  });

  it("labels Settle with an ellipsis when it opens the settle dialog", () => {
    const label = (settleOpensDialog: boolean) =>
      getBacklogItemActions(syncedItem, {
        subitemCount: 0,
        isRunning: false,
        settleOpensDialog,
      }).find((action) => action.id === "settle")?.label;

    expect(label(true)).toBe("Settle…");
    expect(label(false)).toBe("Settle");
  });

  it("swaps Snooze for Unsnooze on a snoozed item", () => {
    const actions = getBacklogItemActions(manualItem, {
      subitemCount: 0,
      isRunning: false,
      isSnoozed: true,
    });

    expect(ids(actions)).toContain("unsnooze");
    expect(ids(actions)).not.toContain("snooze");
  });

  it("swaps Pin for Unpin on a pinned item", () => {
    const actions = getBacklogItemActions(
      { ...manualItem, pinnedAt: 1 },
      { subitemCount: 0, isRunning: false },
    );

    expect(ids(actions)).toContain("unpin");
    expect(ids(actions)).not.toContain("pin");
  });

  it("swaps Settle for Unsettle and blocks Snooze and Pin on a settled item", () => {
    const actions = getBacklogItemActions(
      { ...syncedItem, status: "settled" },
      { subitemCount: 0, isRunning: false },
    );

    expect(ids(actions)).toContain("unsettle");
    expect(disabledReasons(actions)).toEqual({
      snooze: "Unsettle the item first",
      pin: "Unsettle the item first",
    });
  });

  it("lists Open in source only when the plugin gave a source URL", () => {
    // An opaque source id such as ENG-42 is not a link.
    const opaqueSourceItem = {
      status: "active",
      source: "jira",
      sourceId: "ENG-42",
    } as const;
    expect(
      ids(
        getBacklogItemActions(syncedItem, {
          subitemCount: 0,
          isRunning: false,
        }),
      ),
    ).toContain("open-in-source");
    expect(
      ids(
        getBacklogItemActions(opaqueSourceItem, {
          subitemCount: 0,
          isRunning: false,
        }),
      ),
    ).not.toContain("open-in-source");
  });

  it("states the subitem count in the Delete label", () => {
    const deleteLabel = (subitemCount: number) =>
      getBacklogItemActions(manualItem, {
        subitemCount,
        isRunning: false,
      }).at(-1)?.label;

    expect(deleteLabel(0)).toBe("Delete");
    expect(deleteLabel(1)).toBe("Delete (and 1 subitem)");
    expect(deleteLabel(3)).toBe("Delete (and 3 subitems)");
  });

  it("puts Restore in the Settle slot and blocks the work actions on an archived item", () => {
    const actions = getBacklogItemActions(
      { ...syncedItem, status: "archived" },
      { subitemCount: 2, isRunning: false },
    );

    expect(ids(actions)).toEqual([
      "start-entry",
      "new-entry",
      "edit",
      "add-subitem",
      "snooze",
      "pin",
      "restore",
      "open-in-source",
      "archive",
      "delete",
    ]);
    expect(disabledReasons(actions)).toEqual({
      "start-entry": "Restore the item first",
      "new-entry": "Restore the item first",
      edit: "Restore the item first",
      "add-subitem": "Restore the item first",
      snooze: "Restore the item first",
      pin: "Restore the item first",
      archive: "The item is archived",
    });
    expect(actions.find((action) => action.id === "restore")?.destructive).toBe(
      undefined,
    );
  });

  it("disables Edit inside the item's editor", () => {
    const actions = getBacklogItemActions(manualItem, {
      subitemCount: 0,
      isRunning: false,
      isEditing: true,
    });

    expect(disabledReasons(actions)).toEqual({ edit: "Already editing" });
  });
});

describe("calendar suggestion actions", () => {
  const byId = (
    suggestion: Parameters<typeof getCalendarSuggestionActions>[0],
  ) =>
    Object.fromEntries(
      getCalendarSuggestionActions(suggestion).map((action) => [
        action.id,
        action.disabledReason ?? "enabled",
      ]),
    );

  it("lists Add · Choose project… · Dismiss · Hide · Forget, in that order", () => {
    expect(
      getCalendarSuggestionActions({}).map((action) => action.label),
    ).toEqual([
      "Add",
      "Choose project…",
      "Dismiss",
      "Hide this meeting",
      "Forget this meeting",
    ]);
  });

  it("asks for a project before Add and keeps meeting actions to recurring meetings", () => {
    expect(byId({})).toEqual({
      add: "Choose a project first",
      "choose-project": "enabled",
      dismiss: "enabled",
      "hide-meeting": "Only for recurring meetings",
      "forget-meeting": "Only for recurring meetings",
    });
    expect(byId({ projectId: "p", seriesId: "s" })).toMatchObject({
      add: "enabled",
      "hide-meeting": "enabled",
      "forget-meeting": "Nothing remembered yet",
    });
    expect(
      byId({ projectId: "p", seriesId: "s", ruleId: "r" })["forget-meeting"],
    ).toBe("enabled");
  });

  it("never says rule in its labels", () => {
    expect(
      getCalendarSuggestionActions({ seriesId: "s", ruleId: "r" })
        .flatMap((action) => [action.label, action.disabledReason ?? ""])
        .join(" "),
    ).not.toMatch(/rule|series|occurrence/i);
  });
});

describe("action sections", () => {
  function sectionIds(actions: ObjectAction[]) {
    return getObjectActionSections(actions).map(ids);
  }

  it("starts a section where the group changes and before the first destructive action", () => {
    expect(
      sectionIds([
        { id: "a", label: "A", group: "one" },
        { id: "b", label: "B", group: "one" },
        { id: "c", label: "C", group: "two" },
        { id: "d", label: "D", group: "two", destructive: true },
        { id: "e", label: "E", destructive: true },
      ]),
    ).toEqual([["a", "b"], ["c"], ["d", "e"]]);
  });

  it("keeps ungrouped actions together", () => {
    expect(
      sectionIds([
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ]),
    ).toEqual([["a", "b"]]);
    expect(sectionIds([])).toEqual([]);
  });

  it("separates a backlog item's tracking, editing, triage, source and removal", () => {
    expect(
      sectionIds(
        getBacklogItemActions(
          {
            status: "active",
            source: "jira",
            sourceUrl: "https://example.atlassian.net/browse/ENG-42",
          },
          {
            subitemCount: 0,
            isRunning: false,
            otherSourceStateCount: 1,
          },
        ),
      ),
    ).toEqual([
      ["start-entry", "new-entry"],
      ["edit", "add-subitem"],
      ["snooze", "pin", "settle"],
      ["change-source-state", "open-in-source"],
      ["archive", "delete"],
    ]);
  });

  it("separates a time entry's opening, placing and deleting", () => {
    expect(sectionIds(getTimeEntryActions("committed"))).toEqual([
      ["edit", "continue"],
      ["duplicate", "duplicate-to", "move-to", "mark-not-committed"],
      ["delete"],
    ]);
  });

  it("separates Restore from the work actions of an archived project or task", () => {
    expect(sectionIds(getProjectActions({ status: "archived" }))).toEqual([
      ["edit", "new-task", "favorite"],
      ["restore"],
    ]);
    expect(
      sectionIds(getTaskActions({ status: "active" }, { status: "archived" })),
    ).toEqual([
      ["start-entry", "new-entry"],
      ["edit", "assign-shortcut", "favorite"],
      ["restore"],
    ]);
  });
});

describe("time entry clipboard actions", () => {
  it("adds Cut, Copy and Paste as their own section after Edit and Continue", () => {
    const actions = addTimeEntryClipboardActions(getTimeEntryActions("saved"), {
      saved: 1,
      selected: 1,
      canPaste: true,
    });

    expect(getObjectActionSections(actions).map(ids)).toEqual([
      ["edit", "continue"],
      ["cut", "copy", "paste"],
      ["duplicate", "duplicate-to", "move-to"],
      ["delete"],
    ]);
    expect(
      actions
        .filter((action) => action.clipboard)
        .map((action) => [action.label, action.clipboard]),
    ).toEqual([
      ["Cut", "cut"],
      ["Copy", "copy"],
      ["Paste", "paste"],
    ]);
    expect(disabledReasons(actions)).toEqual({});
  });

  it("puts them first on a selection's menu and names the count", () => {
    const actions = addTimeEntryClipboardActions(
      getTimeEntrySelectionActions({ saved: 2, committed: 0 }),
      { saved: 2, selected: 3, canPaste: true },
    );

    expect(actions.slice(0, 3).map((action) => action.label)).toEqual([
      "Cut 2 entries",
      "Copy 2 entries",
      "Paste",
    ]);
  });

  it("disables Cut and Paste on a submitted week and keeps Copy", () => {
    const actions = addTimeEntryClipboardActions(getTimeEntryActions("saved"), {
      saved: 1,
      selected: 1,
      canPaste: true,
      lockedReason: "Week of Oct 5 is submitted",
      pasteLockedReason: "Week of Oct 5 is submitted",
    });

    expect(disabledReasons(actions)).toMatchObject({
      cut: "Week of Oct 5 is submitted",
      paste: "Week of Oct 5 is submitted",
    });
    expect(disabledReasons(actions)).not.toHaveProperty("copy");
  });

  it("locks Cut for the entry's week and Paste for the day it lands on", () => {
    const actions = addTimeEntryClipboardActions(getTimeEntryActions("saved"), {
      saved: 1,
      selected: 1,
      canPaste: true,
      lockedReason: lockedWeekMessage("2026-10-05"),
      pasteLockedReason: lockedWeekMessage("2026-10-12"),
    });

    expect(lockedIds(actions)).toEqual(["cut", "paste"]);
  });

  it("disables Cut and Copy on the running entry and Paste until entries are copied", () => {
    const actions = addTimeEntryClipboardActions(
      getTimeEntryActions("running"),
      { saved: 0, selected: 1, canPaste: false },
    );

    expect(disabledReasons(actions)).toMatchObject({
      cut: "Stop the running entry first",
      copy: "Stop the running entry first",
      paste: "Copy or cut entries first",
    });
  });
});
