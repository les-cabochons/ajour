import { isValidLocalDate } from "@/domain/time/local-date";
import {
  formatDurationHoursInput,
  NEGATIVE_ENTRY_OFF_ERROR,
  readEntryDurationInput,
} from "@/domain/time/duration";

export interface TimeEntryEditorFields {
  projectId: string;
  taskId: string;
  note: string;
  durationHours: string;
  /** The entry's date, `YYYY-MM-DD`. The running entry hides it: it is always today. */
  localDate: string;
}

/** Project, task, and note as stored on an entry. Empty draft fields become `undefined`. */
export interface TimeEntryMetadata {
  projectId?: string;
  taskId?: string;
  note?: string;
}

/** The saved values a draft is compared against and written back to. */
export interface TimeEntryValues extends TimeEntryMetadata {
  durationMs: number;
  localDate: string;
}

/**
 * What leaving a draft writes. `unchanged` writes nothing, `save` writes `values`,
 * and `invalid` keeps the editor open with `error` shown.
 */
export type TimeEntryDraftCommit =
  | { kind: "unchanged" }
  | { kind: "save"; values: TimeEntryValues }
  | { kind: "invalid"; error: string };

/**
 * Why the draft is being left. `save` is the Save button or its keys. `switch` is the
 * side panel loading another entry, where an empty new entry is simply dropped.
 */
export type TimeEntryDraftCommitReason = "save" | "switch";

/** What a draft means right now: command values, validation, and the actions it allows. */
export interface TimeEntryEditorState {
  /** The draft creates an entry instead of editing a saved one. */
  isNew: boolean;
  metadata: TimeEntryMetadata;
  /** Values to save, or `null` while the duration does not parse. */
  values: TimeEntryValues | null;
  /** Parsed duration. `0` only when the caller allows an empty duration. */
  durationMs: number | null;
  hasChanges: boolean;
  /** The draft has something typed, beyond what a new entry opened with. */
  hasContent: boolean;
  canSave: boolean;
  /**
   * A new entry with no hours. It can only start: the main button says Start,
   * and Enter presses it. Ajour never saves a 0h entry.
   */
  isTimerMode: boolean;
  durationError: string | null;
  dateError: string | null;
  /** Values for moving or duplicating to `localDate`, or `null` when the draft cannot be saved. */
  relocationValues(localDate: string): TimeEntryValues | null;
}

/** Shown under Hours, and as the blocked Save reason, for a new entry with no hours. */
export const START_OR_ENTER_HOURS_HINT = "Enter hours, or press Start";
/** Shown under Hours when Enter would start a new entry over a running one. */
export const START_STOPS_RUNNING_HINT =
  "Enter hours, or press Start. Start stops the running entry.";
const NON_POSITIVE_DURATION_ERROR = "Enter a positive duration";
/** Negative entries are on, but the running entry counts up from what it shows. */
export const RUNNING_ENTRY_NEGATIVE_ERROR =
  "A running entry can't go below 0:00. Stop it, then add a negative entry.";

/** Seeds the draft shared by every entry editor host. */
export function createTimeEntryEditorFields(
  localDate: string,
  entry?: Partial<Omit<TimeEntryValues, "localDate">>,
): TimeEntryEditorFields {
  return {
    projectId: entry?.projectId ?? "",
    taskId: entry?.taskId ?? "",
    note: entry?.note ?? "",
    durationHours:
      entry?.durationMs === undefined
        ? ""
        : formatDurationHoursInput(entry.durationMs),
    localDate,
  };
}

/**
 * Resolves draft values without changing precise saved values merely by opening an editor.
 * `allowEmptyDuration` lets a new entry leave Hours empty to Start it. `isRunning`
 * accepts 0h, because the running entry keeps counting from the time it shows.
 * `prefill` is what a new entry opened with, such as a Week Grid cell's task; a
 * switch drops a new entry left as it opened. `lockReasonFor` blocks a draft on
 * a day of a submitted week.
 */
export function evaluateTimeEntryEditor(
  fields: TimeEntryEditorFields,
  options: {
    original?: TimeEntryValues;
    allowEmptyDuration?: boolean;
    isRunning?: boolean;
    /**
     * The user's Negative entries setting: hours may start with "-" to save
     * a negative entry, a correction. Never for the running entry.
     */
    allowNegative?: boolean;
    prefill?: TimeEntryEditorFields;
    /**
     * Why entries on a day cannot change, from `getDateLockReason`. A draft on
     * such a day shows it under Date and cannot be saved.
     */
    lockReasonFor?: (localDate: string) => string | undefined;
  } = {},
): TimeEntryEditorState {
  const { original, isRunning = false, prefill } = options;
  const allowNegative = options.allowNegative === true && !isRunning;
  const unchangedDuration =
    original !== undefined &&
    fields.durationHours === formatDurationHoursInput(original.durationMs);
  // An entry saved before the 24:00 limit keeps its hours until they are retyped.
  const typedDuration =
    unchangedDuration ||
    (options.allowEmptyDuration && !fields.durationHours.trim())
      ? null
      : readEntryDurationInput(fields.durationHours, { allowNegative });
  const durationMs = unchangedDuration
    ? original.durationMs
    : typedDuration === null
      ? 0
      : typedDuration.ok
        ? typedDuration.durationMs
        : null;
  const metadata: TimeEntryMetadata = {
    projectId: fields.projectId || undefined,
    taskId: fields.taskId || undefined,
    note:
      original && fields.note === (original.note ?? "")
        ? original.note
        : fields.note.trim() || undefined,
  };
  const values =
    durationMs === null
      ? null
      : { ...metadata, durationMs, localDate: fields.localDate };
  const hasChanges =
    !original ||
    metadata.projectId !== original.projectId ||
    metadata.taskId !== original.taskId ||
    metadata.note !== original.note ||
    durationMs !== original.durationMs ||
    fields.localDate !== original.localDate;
  const dateError = !isValidLocalDate(fields.localDate)
    ? "Enter a date"
    : (options.lockReasonFor?.(fields.localDate) ?? null);
  // Unchanged hours save as they are: a short time rounded to 0:00 keeps
  // its note and task editable.
  const canSave =
    durationMs !== null &&
    (durationMs > 0 ||
      (allowNegative && durationMs < 0) ||
      unchangedDuration ||
      (isRunning && durationMs === 0)) &&
    dateError === null;
  return {
    isNew: !original,
    metadata,
    values,
    durationMs,
    hasChanges,
    hasContent: prefill
      ? fields.projectId !== prefill.projectId ||
        fields.taskId !== prefill.taskId ||
        fields.note.trim() !== prefill.note.trim() ||
        fields.durationHours.trim() !== prefill.durationHours.trim() ||
        fields.localDate !== prefill.localDate
      : Boolean(
          fields.projectId ||
          fields.taskId ||
          fields.note.trim() ||
          fields.durationHours.trim(),
        ),
    canSave,
    isTimerMode: !original && durationMs === 0,
    durationError:
      typedDuration && !typedDuration.ok
        ? isRunning &&
          options.allowNegative === true &&
          typedDuration.error === NEGATIVE_ENTRY_OFF_ERROR
          ? RUNNING_ENTRY_NEGATIVE_ERROR
          : typedDuration.error
        : original && !isRunning && !unchangedDuration && durationMs === 0
          ? NON_POSITIVE_DURATION_ERROR
          : null,
    dateError,
    relocationValues: (localDate) =>
      canSave && values ? { ...values, localDate } : null,
  };
}

/**
 * The editor's one main button, which Enter and Cmd/Ctrl+Enter also press.
 * Start and Continue count on today whatever date the form shows, so on another
 * day both read "Start today".
 */
export type TimeEntryPrimaryAction =
  | { kind: "start"; label: "Start" | "Start today" }
  | { kind: "create"; label: "Create entry" }
  | { kind: "continue"; label: "Continue" | "Start" | "Start today" }
  | { kind: "save"; label: "Save" };

/**
 * Picks the main button from the draft: a new entry starts until it has hours,
 * then creates; a saved entry continues until any field changes, then saves.
 * The running entry always saves; Stop ends it.
 */
export function getTimeEntryPrimaryAction(
  editor: TimeEntryEditorState,
  context: { isRunning: boolean; localDate: string; today: string },
): TimeEntryPrimaryAction {
  const onAnotherDay = context.localDate !== context.today;
  if (context.isRunning) {
    return { kind: "save", label: "Save" };
  }
  if (editor.isNew) {
    return editor.isTimerMode
      ? { kind: "start", label: onAnotherDay ? "Start today" : "Start" }
      : { kind: "create", label: "Create entry" };
  }
  if (editor.hasChanges) {
    return { kind: "save", label: "Save" };
  }
  // A negative entry, a correction, is left as is: a new entry starts.
  const negative = editor.durationMs !== null && editor.durationMs < 0;
  return {
    kind: "continue",
    label: onAnotherDay ? "Start today" : negative ? "Start" : "Continue",
  };
}

/**
 * Decides what Save, or switching to another entry, does with a draft. An unchanged
 * saved entry writes nothing. A valid draft is saved. Anything else blocks with an error,
 * except an untouched new entry, which a switch drops.
 */
export function commitTimeEntryDraft(
  editor: TimeEntryEditorState,
  reason: TimeEntryDraftCommitReason,
): TimeEntryDraftCommit {
  if (!editor.isNew && !editor.hasChanges) {
    return { kind: "unchanged" };
  }

  if (editor.isNew && !editor.hasContent && reason === "switch") {
    return { kind: "unchanged" };
  }

  if (editor.canSave && editor.values) {
    return { kind: "save", values: editor.values };
  }

  return {
    kind: "invalid",
    error:
      editor.durationError ??
      editor.dateError ??
      (editor.isNew ? START_OR_ENTER_HOURS_HINT : NON_POSITIVE_DURATION_ERROR),
  };
}

/**
 * Whether Enter in Hours or Note presses the main button. It does, whatever
 * the button reads, except Start over another running entry: a note typed
 * before the hours would stop that entry by accident. The Start button and
 * Cmd/Ctrl+Enter still start.
 */
export function enterPressesPrimaryAction(
  primary: TimeEntryPrimaryAction,
  context: { isAnotherEntryRunning: boolean },
) {
  return !(primary.kind === "start" && context.isAnotherEntryRunning);
}
