import { describe, expect, it } from "vitest";
import { NEGATIVE_ENTRY_OFF_ERROR } from "@/domain/time/duration";
import { lockedWeekMessage } from "@/domain/time/locked-weeks";
import {
  commitTimeEntryDraft,
  createTimeEntryEditorFields,
  enterPressesPrimaryAction,
  RUNNING_ENTRY_NEGATIVE_ERROR,
  evaluateTimeEntryEditor,
  getTimeEntryPrimaryAction,
} from "./time-entry-editor";

const DAY = "2026-10-05";

describe("time-entry editor", () => {
  it("preserves exact saved duration and note when changing only the project", () => {
    const original = {
      localDate: DAY,
      projectId: "project-1",
      note: "  original note  ",
      durationMs: 75_123,
    };
    const fields = {
      ...createTimeEntryEditorFields(DAY, original),
      projectId: "project-2",
    };
    expect(evaluateTimeEntryEditor(fields, { original }).values).toEqual({
      projectId: "project-2",
      taskId: undefined,
      note: original.note,
      durationMs: 75_123,
      localDate: DAY,
    });
    expect(
      evaluateTimeEntryEditor(createTimeEntryEditorFields(DAY, original), {
        original,
      }).hasChanges,
    ).toBe(false);
  });

  it("preserves a positive subminute entry even when its display rounds to zero", () => {
    const original = { durationMs: 12_345, localDate: DAY };
    const result = evaluateTimeEntryEditor(
      { ...createTimeEntryEditorFields(DAY, original), note: "edited" },
      { original },
    );
    expect(result.values).toMatchObject({ durationMs: 12_345, note: "edited" });
    expect(result.canSave).toBe(true);
    expect(result.isTimerMode).toBe(false);
  });

  it("saves a note on an entry whose short time rounded to 0:00", () => {
    const original = { durationMs: 0, localDate: DAY };
    const result = evaluateTimeEntryEditor(
      { ...createTimeEntryEditorFields(DAY, original), note: "Call" },
      { original },
    );
    expect(result.values).toMatchObject({ durationMs: 0, note: "Call" });
    expect(result.canSave).toBe(true);
    expect(result.durationError).toBeNull();
  });

  it("prepares changed values for save, duplicate, and move through the same seam", () => {
    const original = {
      localDate: DAY,
      projectId: "project-1",
      taskId: "task-1",
      durationMs: 75_123,
    };
    const result = evaluateTimeEntryEditor(
      {
        ...createTimeEntryEditorFields(DAY, original),
        taskId: "",
        note: "  updated  ",
        durationHours: "1,5",
      },
      { original },
    );
    expect(result.values).toEqual({
      projectId: "project-1",
      taskId: undefined,
      note: "updated",
      durationMs: 5_400_000,
      localDate: DAY,
    });
    expect(result.canSave).toBe(true);
    expect(result.hasChanges).toBe(true);
    expect(result.relocationValues("2026-10-12")).toEqual({
      ...result.values,
      localDate: "2026-10-12",
    });
  });

  it("refuses to move or duplicate a draft that cannot be saved", () => {
    const original = { durationMs: 75_123, localDate: DAY };
    const fields = createTimeEntryEditorFields(DAY, original);
    expect(
      evaluateTimeEntryEditor(
        { ...fields, durationHours: "invalid" },
        { original },
      ).relocationValues("2026-10-12"),
    ).toBeNull();
    expect(
      evaluateTimeEntryEditor(
        { ...fields, durationHours: "0" },
        { original },
      ).relocationValues("2026-10-12"),
    ).toBeNull();
  });

  it("rejects invalid duration and retains the caller's empty-duration policy", () => {
    const fields = {
      ...createTimeEntryEditorFields(DAY),
      note: "draft",
      durationHours: "invalid",
    };
    expect(
      evaluateTimeEntryEditor(fields, { allowEmptyDuration: true }),
    ).toMatchObject({
      values: null,
      canSave: false,
      isTimerMode: false,
      durationError: "Enter hours, such as 1:30, 1.5 or 1h30",
    });
    fields.durationHours = "";
    expect(evaluateTimeEntryEditor(fields).values).toBeNull();
    expect(
      evaluateTimeEntryEditor(fields, { allowEmptyDuration: true }),
    ).toMatchObject({
      values: { note: "draft", durationMs: 0 },
      canSave: false,
      isTimerMode: true,
      hasContent: true,
    });
  });

  it("refuses more than 24:00 typed, and keeps a longer saved entry as it is", () => {
    const fields = { ...createTimeEntryEditorFields(DAY), durationHours: "90" };
    expect(evaluateTimeEntryEditor(fields)).toMatchObject({
      values: null,
      canSave: false,
      durationError: "An entry can be at most 24:00",
    });
    expect(
      evaluateTimeEntryEditor({ ...fields, durationHours: "24:00" }),
    ).toMatchObject({ canSave: true, durationError: null });

    const original = { localDate: DAY, durationMs: 30 * 3_600_000 };
    const saved = createTimeEntryEditorFields(DAY, original);
    expect(
      evaluateTimeEntryEditor({ ...saved, note: "kept" }, { original }),
    ).toMatchObject({ canSave: true, durationError: null });
    expect(
      evaluateTimeEntryEditor(
        { ...saved, durationHours: "30:01" },
        { original },
      ),
    ).toMatchObject({
      canSave: false,
      durationError: "An entry can be at most 24:00",
    });
  });

  describe("leaving a draft", () => {
    const original = {
      localDate: DAY,
      projectId: "project-1",
      note: "note",
      durationMs: 75_123,
    };

    it("writes nothing for an unchanged saved entry, on save or switch", () => {
      const editor = evaluateTimeEntryEditor(
        createTimeEntryEditorFields(DAY, original),
        { original },
      );
      expect(commitTimeEntryDraft(editor, "save")).toEqual({
        kind: "unchanged",
      });
      expect(commitTimeEntryDraft(editor, "switch")).toEqual({
        kind: "unchanged",
      });
    });

    it("saves a valid edited draft before switching", () => {
      const editor = evaluateTimeEntryEditor(
        { ...createTimeEntryEditorFields(DAY, original), note: "changed" },
        { original },
      );
      expect(commitTimeEntryDraft(editor, "switch")).toEqual({
        kind: "save",
        values: {
          projectId: "project-1",
          note: "changed",
          durationMs: 75_123,
          localDate: DAY,
        },
      });
    });

    it("blocks the switch when an edited draft is invalid", () => {
      const fields = createTimeEntryEditorFields(DAY, original);
      expect(
        commitTimeEntryDraft(
          evaluateTimeEntryEditor(
            { ...fields, durationHours: "abc" },
            { original },
          ),
          "switch",
        ),
      ).toEqual({
        kind: "invalid",
        error: "Enter hours, such as 1:30, 1.5 or 1h30",
      });
      expect(
        commitTimeEntryDraft(
          evaluateTimeEntryEditor(
            { ...fields, durationHours: "0" },
            { original },
          ),
          "switch",
        ),
      ).toEqual({ kind: "invalid", error: "Enter a positive duration" });
    });

    it("drops an untouched new entry on switch but asks for hours on save", () => {
      const editor = evaluateTimeEntryEditor(createTimeEntryEditorFields(DAY), {
        allowEmptyDuration: true,
      });
      expect(commitTimeEntryDraft(editor, "switch")).toEqual({
        kind: "unchanged",
      });
      expect(commitTimeEntryDraft(editor, "save")).toEqual({
        kind: "invalid",
        error: "Enter hours, or press Start",
      });
    });

    it("blocks the switch for a new entry with content but no hours", () => {
      const editor = evaluateTimeEntryEditor(
        { ...createTimeEntryEditorFields(DAY), note: "draft" },
        { allowEmptyDuration: true },
      );
      expect(commitTimeEntryDraft(editor, "switch")).toEqual({
        kind: "invalid",
        error: "Enter hours, or press Start",
      });
    });

    it("drops a prefilled new entry on switch until the user changes it", () => {
      const prefill = createTimeEntryEditorFields(DAY, {
        projectId: "project-1",
        taskId: "task-1",
      });
      const untouched = evaluateTimeEntryEditor(prefill, {
        allowEmptyDuration: true,
        prefill,
      });
      expect(commitTimeEntryDraft(untouched, "switch")).toEqual({
        kind: "unchanged",
      });

      const withNote = evaluateTimeEntryEditor(
        { ...prefill, note: "draft" },
        { allowEmptyDuration: true, prefill },
      );
      expect(commitTimeEntryDraft(withNote, "switch")).toEqual({
        kind: "invalid",
        error: "Enter hours, or press Start",
      });
    });

    it("saves a new entry with hours", () => {
      const editor = evaluateTimeEntryEditor(
        { ...createTimeEntryEditorFields(DAY), durationHours: "1:30" },
        { allowEmptyDuration: true },
      );
      expect(commitTimeEntryDraft(editor, "save")).toEqual({
        kind: "save",
        values: {
          projectId: undefined,
          taskId: undefined,
          note: undefined,
          durationMs: 5_400_000,
          localDate: DAY,
        },
      });
    });
  });

  describe("date and running rules", () => {
    const original = { localDate: DAY, note: "note", durationMs: 75_123 };

    it("saves a changed date as a change", () => {
      const editor = evaluateTimeEntryEditor(
        {
          ...createTimeEntryEditorFields(DAY, original),
          localDate: "2026-10-06",
        },
        { original },
      );
      expect(commitTimeEntryDraft(editor, "save")).toEqual({
        kind: "save",
        values: { note: "note", durationMs: 75_123, localDate: "2026-10-06" },
      });
    });

    it("blocks a cleared date", () => {
      const editor = evaluateTimeEntryEditor(
        { ...createTimeEntryEditorFields(DAY, original), localDate: "" },
        { original },
      );
      expect(commitTimeEntryDraft(editor, "save")).toEqual({
        kind: "invalid",
        error: "Enter a date",
      });
    });

    it("blocks a date that is not a calendar day", () => {
      const editor = evaluateTimeEntryEditor(
        {
          ...createTimeEntryEditorFields(DAY, original),
          localDate: "2026-02-30",
        },
        { original },
      );
      expect(editor.dateError).toBe("Enter a date");
      expect(commitTimeEntryDraft(editor, "save")).toEqual({
        kind: "invalid",
        error: "Enter a date",
      });
    });

    it("never offers Save for a new entry with 0h", () => {
      const editor = evaluateTimeEntryEditor(
        { ...createTimeEntryEditorFields(DAY), durationHours: "0" },
        { allowEmptyDuration: true },
      );
      expect(editor).toMatchObject({ canSave: false, isTimerMode: true });
    });

    it("lets the running entry keep a 0h count", () => {
      const running = { localDate: DAY, durationMs: 0 };
      const editor = evaluateTimeEntryEditor(
        { ...createTimeEntryEditorFields(DAY, running), note: "renamed" },
        { original: running, isRunning: true },
      );
      expect(editor).toMatchObject({
        canSave: true,
        isTimerMode: false,
        durationError: null,
      });
    });
  });
  describe("submitted weeks", () => {
    const reason = lockedWeekMessage("2026-10-05");
    const lockReasonFor = (localDate: string) =>
      localDate >= "2026-10-05" && localDate <= "2026-10-11"
        ? reason
        : undefined;

    it("blocks a new entry on a day of a submitted week, with the reason under Date", () => {
      const editor = evaluateTimeEntryEditor(
        { ...createTimeEntryEditorFields(DAY), durationHours: "1:00" },
        { allowEmptyDuration: true, lockReasonFor },
      );

      expect(editor.dateError).toBe(reason);
      expect(editor.canSave).toBe(false);
      expect(commitTimeEntryDraft(editor, "save")).toEqual({
        kind: "invalid",
        error: reason,
      });
    });

    it("refuses to move an entry into a submitted week", () => {
      const original = { localDate: "2026-10-13", durationMs: 3_600_000 };
      const editor = evaluateTimeEntryEditor(
        {
          ...createTimeEntryEditorFields("2026-10-13", original),
          localDate: DAY,
        },
        { original, lockReasonFor },
      );

      expect(editor.canSave).toBe(false);
      expect(editor.dateError).toBe(reason);
    });

    it("leaves an untouched entry of a submitted week alone when switching", () => {
      const original = { localDate: DAY, durationMs: 3_600_000 };
      const editor = evaluateTimeEntryEditor(
        createTimeEntryEditorFields(DAY, original),
        { original, lockReasonFor },
      );

      expect(commitTimeEntryDraft(editor, "switch")).toEqual({
        kind: "unchanged",
      });
    });
  });

  describe("the main button", () => {
    const TODAY = "2026-10-07";
    const saved = { localDate: DAY, durationMs: 3_600_000, note: "Standup" };

    function primaryFor(
      fields: ReturnType<typeof createTimeEntryEditorFields>,
      options: { original?: typeof saved; isRunning?: boolean } = {},
    ) {
      const editor = evaluateTimeEntryEditor(fields, {
        original: options.original,
        allowEmptyDuration: !options.original,
        isRunning: options.isRunning,
      });
      return getTimeEntryPrimaryAction(editor, {
        isRunning: options.isRunning ?? false,
        localDate: fields.localDate,
        today: TODAY,
      });
    }

    it("reads Start on a negative entry, which a new entry follows instead of continuing it", () => {
      const correction = { ...saved, localDate: TODAY, durationMs: -1_800_000 };
      expect(
        primaryFor(createTimeEntryEditorFields(TODAY, correction), {
          original: correction,
        }),
      ).toEqual({ kind: "continue", label: "Start" });
    });

    it("starts a new entry with no hours, and says it starts today from another day", () => {
      expect(primaryFor(createTimeEntryEditorFields(TODAY))).toEqual({
        kind: "start",
        label: "Start",
      });
      expect(primaryFor(createTimeEntryEditorFields(DAY))).toEqual({
        kind: "start",
        label: "Start today",
      });
    });

    it("creates a new entry once it has hours", () => {
      const fields = {
        ...createTimeEntryEditorFields(DAY),
        durationHours: "1:30",
      };

      expect(primaryFor(fields)).toEqual({
        kind: "create",
        label: "Create entry",
      });
    });

    it("continues an untouched saved entry, today or from another day", () => {
      const todays = { ...saved, localDate: TODAY };

      expect(
        primaryFor(createTimeEntryEditorFields(TODAY, todays), {
          original: todays,
        }),
      ).toEqual({ kind: "continue", label: "Continue" });
      expect(
        primaryFor(createTimeEntryEditorFields(DAY, saved), {
          original: saved,
        }),
      ).toEqual({ kind: "continue", label: "Start today" });
    });

    it("saves a saved entry after any edit, not only to its hours", () => {
      const fields = createTimeEntryEditorFields(DAY, saved);

      expect(
        primaryFor({ ...fields, durationHours: "2:00" }, { original: saved }),
      ).toEqual({ kind: "save", label: "Save" });
      expect(
        primaryFor({ ...fields, note: "Retro" }, { original: saved }),
      ).toEqual({ kind: "save", label: "Save" });
    });

    it("saves the running entry, which Stop ends", () => {
      const running = { ...saved, localDate: TODAY };

      expect(
        primaryFor(createTimeEntryEditorFields(TODAY, running), {
          original: running,
          isRunning: true,
        }),
      ).toEqual({ kind: "save", label: "Save" });
    });
  });

  describe("Enter", () => {
    const start = { kind: "start", label: "Start" } as const;
    const create = { kind: "create", label: "Create entry" } as const;

    it("presses Start when nothing else runs", () => {
      expect(
        enterPressesPrimaryAction(start, { isAnotherEntryRunning: false }),
      ).toBe(true);
    });

    it("does not press Start over another running entry", () => {
      expect(
        enterPressesPrimaryAction(start, { isAnotherEntryRunning: true }),
      ).toBe(false);
    });

    it("still creates an entry with hours while another runs", () => {
      expect(
        enterPressesPrimaryAction(create, { isAnotherEntryRunning: true }),
      ).toBe(true);
    });
  });
});

describe("negative entries in the entry editor", () => {
  it("saves a new negative entry while negative entries are on", () => {
    const fields = {
      ...createTimeEntryEditorFields(DAY),
      durationHours: "-1:30",
    };
    const result = evaluateTimeEntryEditor(fields, {
      allowEmptyDuration: true,
      allowNegative: true,
    });
    expect(result.canSave).toBe(true);
    expect(result.durationError).toBeNull();
    expect(result.isTimerMode).toBe(false);
    expect(result.values?.durationMs).toBe(-90 * 60_000);
  });

  it("changes a saved entry to negative hours while they are on", () => {
    const original = { durationMs: 60 * 60_000, localDate: DAY };
    const result = evaluateTimeEntryEditor(
      { ...createTimeEntryEditorFields(DAY, original), durationHours: "-0:15" },
      { original, allowNegative: true },
    );
    expect(result.canSave).toBe(true);
    expect(result.durationError).toBeNull();
    expect(result.values?.durationMs).toBe(-15 * 60_000);
  });

  it("refuses negative hours while they are off, and for the running entry", () => {
    const fields = {
      ...createTimeEntryEditorFields(DAY),
      durationHours: "-1:30",
    };
    const off = evaluateTimeEntryEditor(fields, { allowEmptyDuration: true });
    expect(off.canSave).toBe(false);
    expect(off.durationError).toBe(NEGATIVE_ENTRY_OFF_ERROR);
    const running = evaluateTimeEntryEditor(
      {
        ...createTimeEntryEditorFields(DAY, { durationMs: 0 }),
        durationHours: "-1:30",
      },
      {
        original: { durationMs: 0, localDate: DAY },
        isRunning: true,
        allowNegative: true,
      },
    );
    expect(running.canSave).toBe(false);
    // The setting is on, so the message doesn't send the user to Settings.
    expect(running.durationError).toBe(RUNNING_ENTRY_NEGATIVE_ERROR);
  });

  it("keeps a saved negative entry's hours when only its note changes", () => {
    const original = { durationMs: -30 * 60_000, localDate: DAY };
    const result = evaluateTimeEntryEditor(
      { ...createTimeEntryEditorFields(DAY, original), note: "Fix" },
      { original },
    );
    expect(result.canSave).toBe(true);
    expect(result.values?.durationMs).toBe(-30 * 60_000);
  });
});
