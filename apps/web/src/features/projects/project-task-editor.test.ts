import { describe, expect, it } from "vitest";
import {
  commitProjectTaskDraft,
  createProjectTaskEditorFields,
  evaluateProjectTaskEditor,
  isBudgetChangedFromSource,
} from "./project-task-editor";
import {
  describeTaskConflicts,
  getTaskDraftConflicts,
  reconcileTaskDraft,
} from "./project-task-draft";
import { withTaskTimeSyncOverride } from "@/domain/projects/project-transitions";

const HOUR = 3_600_000;

describe("project task editor", () => {
  it("starts a new task blank and billable", () => {
    expect(createProjectTaskEditorFields()).toEqual({
      name: "",
      billable: true,
      budget: "",
      adjustment: "",
    });
  });

  it("seeds a saved task, treating a missing billable flag as billable", () => {
    expect(
      createProjectTaskEditorFields({
        name: "Build",
        budgetMs: 12.5 * HOUR,
        adjustmentMs: -1.5 * HOUR,
      }),
    ).toEqual({
      name: "Build",
      billable: true,
      budget: "12:30",
      adjustment: "-1:30",
    });
  });

  it("keeps the exact saved budget when only the name changes", () => {
    // 75 seconds over 10 hours shows as "10:01" and would round if re-parsed.
    const original = { name: "Build", budgetMs: 10 * HOUR + 75_000 };
    const fields = {
      ...createProjectTaskEditorFields(original),
      name: "Build v2",
    };

    expect(evaluateProjectTaskEditor(fields, original).values).toEqual({
      name: "Build v2",
      billable: true,
      budgetMs: 10 * HOUR + 75_000,
      adjustmentMs: undefined,
    });
  });

  it("clears the budget and adjustment when their fields are emptied", () => {
    const original = { name: "Build", budgetMs: HOUR, adjustmentMs: HOUR };
    const fields = {
      ...createProjectTaskEditorFields(original),
      budget: " ",
      adjustment: "",
    };

    expect(evaluateProjectTaskEditor(fields, original).values).toMatchObject({
      budgetMs: undefined,
      adjustmentMs: undefined,
    });
  });

  it("parses a signed adjustment", () => {
    const fields = {
      ...createProjectTaskEditorFields(),
      name: "Build",
      adjustment: "-0:45",
    };

    expect(evaluateProjectTaskEditor(fields).values?.adjustmentMs).toBe(
      -45 * 60_000,
    );
  });

  it("reports invalid fields and blocks Save", () => {
    const editor = evaluateProjectTaskEditor({
      name: "  ",
      billable: true,
      budget: "-2",
      adjustment: "soon",
      pinnedSlot: undefined,
      pluginProperties: undefined,
      commitAs: undefined,
      timeSyncTargets: undefined,
    });

    expect(editor).toMatchObject({
      values: null,
      canSave: false,
      nameError: "Enter a task name.",
      budgetError: "Enter hours, such as 1:30, 1.5 or 1h30",
      adjustmentError: "Enter hours, such as 1:30, 1.5 or 1h30",
    });
  });

  it("saves a Commits as change of a saved task", () => {
    const original = { name: "Temp migration" };
    const fields = {
      ...createProjectTaskEditorFields(original),
      commitAs: "waiting" as const,
    };
    const editor = evaluateProjectTaskEditor(fields, original);
    expect(editor.hasChanges).toBe(true);
    expect(editor.values?.commitAs).toBe("waiting");
  });

  it("blocks Save and a task switch while Another task… waits for a task", () => {
    const original = { name: "Temp migration", commitAs: "waiting" as const };
    const choosing = {
      ...createProjectTaskEditorFields(original),
      choosingAnotherTask: { pluginId: "workday-agent", fieldId: "task" },
    };
    const editor = evaluateProjectTaskEditor(choosing, original);
    expect(editor).toMatchObject({
      values: null,
      canSave: false,
      commitsAsError: "Pick the task it commits as.",
    });
    expect(commitProjectTaskDraft(editor, "switch")).toEqual({
      kind: "invalid",
      error: "Pick the task it commits as.",
    });

    // Picking a task clears the wait; the draft saves the mapping.
    const picked = evaluateProjectTaskEditor(
      {
        ...choosing,
        commitAs: undefined,
        pluginProperties: { "workday-agent": { task: "07 Run" } },
        choosingAnotherTask: undefined,
      },
      original,
    );
    expect(picked.canSave).toBe(true);
    expect(picked.values).toMatchObject({
      commitAs: undefined,
      pluginProperties: { "workday-agent": { task: "07 Run" } },
    });
  });

  it("disables Save on a saved task until something changes", () => {
    const original = { name: "Build", billable: false };
    const fields = createProjectTaskEditorFields(original);

    expect(evaluateProjectTaskEditor(fields, original).canSave).toBe(false);
    expect(
      evaluateProjectTaskEditor({ ...fields, billable: true }, original)
        .canSave,
    ).toBe(true);
  });

  it("saves a plugin task property and keeps other plugins' values", () => {
    const original = {
      name: "Knowledge transfer",
      pluginProperties: { jira: { key: "KT" } },
    };
    const fields = {
      ...createProjectTaskEditorFields(original),
      pluginProperties: {
        jira: { key: "KT" },
        "workday-agent": { task: "07 Run" },
      },
    };
    const editor = evaluateProjectTaskEditor(fields, original);

    expect(editor.canSave).toBe(true);
    expect(editor.values?.pluginProperties).toEqual({
      jira: { key: "KT" },
      "workday-agent": { task: "07 Run" },
    });
  });

  it("trims a typed property on save, and counts trailing spaces as no change", () => {
    const original = { name: "Build" };
    const typing = {
      ...createProjectTaskEditorFields(original),
      pluginProperties: { finance: { center: "Cost center " } },
    };
    expect(
      evaluateProjectTaskEditor(typing, original).values?.pluginProperties,
    ).toEqual({ finance: { center: "Cost center" } });

    const saved = {
      name: "Build",
      pluginProperties: { finance: { center: "X" } },
    };
    const spaced = {
      ...createProjectTaskEditorFields(saved),
      pluginProperties: { finance: { center: "X " } },
    };
    expect(evaluateProjectTaskEditor(spaced, saved).hasChanges).toBe(false);
  });

  it("counts a property put back as it was as no change", () => {
    const original = {
      name: "Knowledge transfer",
      pluginProperties: { "workday-agent": { task: "07 Run", code: "X" } },
    };
    const fields = {
      ...createProjectTaskEditorFields(original),
      // The same values, in another key order, as after clearing and retyping.
      pluginProperties: { "workday-agent": { code: "X", task: "07 Run" } },
    };

    expect(evaluateProjectTaskEditor(fields, original).hasChanges).toBe(false);
  });

  describe("commit", () => {
    it("writes nothing for an unchanged saved task", () => {
      const original = { name: "Build" };
      const editor = evaluateProjectTaskEditor(
        createProjectTaskEditorFields(original),
        original,
      );

      expect(commitProjectTaskDraft(editor, "save")).toEqual({
        kind: "unchanged",
      });
    });

    it("drops an untouched new task when switching, but asks for a name on Save", () => {
      const editor = evaluateProjectTaskEditor(createProjectTaskEditorFields());

      expect(commitProjectTaskDraft(editor, "switch")).toEqual({
        kind: "unchanged",
      });
      expect(commitProjectTaskDraft(editor, "save")).toEqual({
        kind: "invalid",
        error: "Enter a task name.",
      });
    });

    it("saves valid changes when switching", () => {
      const original = { name: "Build" };
      const editor = evaluateProjectTaskEditor(
        { ...createProjectTaskEditorFields(original), name: " Ship " },
        original,
      );

      expect(commitProjectTaskDraft(editor, "switch")).toEqual({
        kind: "save",
        values: {
          name: "Ship",
          billable: true,
          budgetMs: undefined,
          adjustmentMs: undefined,
        },
      });
    });

    it("reads common formats and refuses more than 100,000 hours", () => {
      const original = { name: "Build" };
      const fields = createProjectTaskEditorFields(original);
      expect(
        evaluateProjectTaskEditor(
          { ...fields, budget: "1h30", adjustment: "-2h" },
          original,
        ),
      ).toMatchObject({
        budgetError: null,
        adjustmentError: null,
        values: { budgetMs: 90 * 60_000, adjustmentMs: -2 * 3_600_000 },
      });
      expect(
        evaluateProjectTaskEditor(
          { ...fields, budget: "99999999", adjustment: "-100001" },
          original,
        ),
      ).toMatchObject({
        values: null,
        budgetError: "Enter at most 100,000 hours",
        adjustmentError: "Enter at most 100,000 hours",
      });
    });

    it("blocks a switch while a changed field is invalid", () => {
      const original = { name: "Build" };
      const editor = evaluateProjectTaskEditor(
        { ...createProjectTaskEditorFields(original), budget: "abc" },
        original,
      );

      expect(commitProjectTaskDraft(editor, "switch")).toEqual({
        kind: "invalid",
        error: "Enter hours, such as 1:30, 1.5 or 1h30",
      });
    });
  });
});

describe("a task's time sync overrides (#1100)", () => {
  const chronops = { pluginId: "chronops", connectionId: "c1" };
  const review = { projectRemoteId: "ACME-SUP", taskRemoteId: "1004" };
  /** An override of a connection the editor doesn't show, kept as it is. */
  const inactive = { planner: { p1: "dontSend" as const } };

  it("seeds the task's overrides and saves one changed, keeping the others", () => {
    const original = { name: "Writing", timeSyncTargets: inactive };
    const fields = createProjectTaskEditorFields(original);
    expect(fields.timeSyncTargets).toEqual(inactive);

    const editor = evaluateProjectTaskEditor(
      {
        ...fields,
        timeSyncTargets: withTaskTimeSyncOverride(
          fields.timeSyncTargets,
          chronops,
          review,
        ),
      },
      original,
    );

    expect(editor.hasChanges).toBe(true);
    expect(editor.values?.timeSyncTargets).toEqual({
      ...inactive,
      chronops: { c1: review },
    });
  });

  it("counts an override put back as no change, and Same as project drops it", () => {
    const original = {
      name: "Writing",
      timeSyncTargets: { chronops: { c1: review } },
    };
    const fields = createProjectTaskEditorFields(original);
    const putBack = withTaskTimeSyncOverride(
      withTaskTimeSyncOverride(fields.timeSyncTargets, chronops, "dontSend"),
      chronops,
      { taskRemoteId: "1004", projectRemoteId: "ACME-SUP" },
    );
    expect(
      evaluateProjectTaskEditor(
        { ...fields, timeSyncTargets: putBack },
        original,
      ).hasChanges,
    ).toBe(false);

    const same = evaluateProjectTaskEditor(
      {
        ...fields,
        timeSyncTargets: withTaskTimeSyncOverride(
          fields.timeSyncTargets,
          chronops,
          undefined,
        ),
      },
      original,
    );
    expect(same.hasChanges).toBe(true);
    expect(same.values?.timeSyncTargets).toBeUndefined();
  });

  it("creates a new task with its override", () => {
    const fields = createProjectTaskEditorFields();
    const editor = evaluateProjectTaskEditor({
      ...fields,
      name: "Writing",
      timeSyncTargets: withTaskTimeSyncOverride(
        undefined,
        chronops,
        "dontSend",
      ),
    });

    expect(commitProjectTaskDraft(editor, "save")).toMatchObject({
      kind: "save",
      values: { timeSyncTargets: { chronops: { c1: "dontSend" } } },
    });
  });

  it("takes an override changed elsewhere into a kept draft, and asks when both changed it", () => {
    const original = { name: "Writing" };
    const base = createProjectTaskEditorFields(original);
    const now = createProjectTaskEditorFields({
      ...original,
      timeSyncTargets: { chronops: { c1: review } },
    });

    // The draft changed only the name: it takes the override.
    const renamed = reconcileTaskDraft(
      { fields: { ...base, name: "Essays" }, base },
      now,
    );
    expect(renamed.fields).toMatchObject({
      name: "Essays",
      timeSyncTargets: { chronops: { c1: review } },
    });

    // Both changed it: the draft keeps its own, in conflict.
    const draft = {
      fields: {
        ...base,
        timeSyncTargets: { chronops: { c1: "dontSend" as const } },
      },
      base,
    };
    const conflicts = getTaskDraftConflicts(draft, now);
    expect(conflicts).toEqual([["timeSyncTargets"]]);
    expect(
      describeTaskConflicts(conflicts, draft.fields, now, {
        describeTimeSyncTargets: (overrides) =>
          overrides?.chronops?.c1 === "dontSend" ? "Don't send" : "Code review",
      }),
    ).toEqual([
      {
        id: "timeSyncTargets",
        label: "Time entries sent to",
        theirs: "Code review",
        mine: "Don't send",
      },
    ]);
  });
});

describe("a budget its project source sets", () => {
  it("seeds the budget the task reads, the user's override included", () => {
    expect(
      createProjectTaskEditorFields({
        name: "Login",
        budgetMs: 8 * HOUR,
        budgetOverrideMs: 12 * HOUR,
      }).budget,
    ).toBe("12:00");
    // An override of 0 is no budget.
    expect(
      createProjectTaskEditorFields({
        name: "Login",
        budgetMs: 8 * HOUR,
        budgetOverrideMs: 0,
      }).budget,
    ).toBe("");
  });

  it("tells a typed budget apart from the source's, to the minute", () => {
    expect(isBudgetChangedFromSource("8", 8 * HOUR)).toBe(false);
    expect(isBudgetChangedFromSource("8:00", 8 * HOUR + 20_000)).toBe(false);
    expect(isBudgetChangedFromSource("12", 8 * HOUR)).toBe(true);
    expect(isBudgetChangedFromSource("", 8 * HOUR)).toBe(true);
    expect(isBudgetChangedFromSource("", undefined)).toBe(false);
    expect(isBudgetChangedFromSource("abc", 8 * HOUR)).toBe(true);
  });
});
