import {
  AGENT_WEEKDAYS,
  appControlReadToolInputSchemas,
  appControlWriteToolInputSchemas,
  type AgentPreferences,
  type UpdatePreferencesInput,
} from "@ajour/shared/agent-tools";
import type {
  WorktreeCleanUpRule,
  WorktreeCleanUpRuleName,
} from "@ajour/shared/worktrees";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import { toAgentWorkflowState } from "@/features/agents/agent-workflow-state-tools";
import type { AgentWriteOutcome } from "@/features/agents/agent-write-tools";
import {
  CAP_CHOICES,
  CLONE_CAP_CHOICES,
  capLabel,
  cloneCapLabel,
} from "@/features/settings/storage-size-limits";
import {
  getLocalProjectDisplayName,
  type LocalAppState,
  type UserPreferences,
} from "@/domain/local-state";
import { recordsEqual } from "@/domain/records-equal";
import { normalizeCalendarSuggestionSettings } from "@/domain/time/calendar-suggestions";
import { getTimeRounding } from "@/domain/time/time-rounding";
import { getPaceTolerancePercent } from "@/domain/time/week-pace";
import {
  getDeckCacheStorage,
  getWorktreeSettings,
  saveDeckCacheCap,
  saveDeckReviewClonesCap,
  saveWorktreeSettings,
} from "@/lib/app-api";
import { localStore } from "@/lib/local-store";
import { getSidebarLayout, updateSidebarLayout } from "@/lib/sidebar-layout";
import { traceCarrier } from "@/lib/wide-events";
import { withinDeadline } from "@/lib/within-deadline";
import { publishDefaultStartIn } from "@/lib/worktrees";
import { showErrorToast } from "@/components/ui/toast";

/*
 * get_preferences and update_preferences (#1170), app control tools (ADR
 * 0042). They read and change what Settings changes outside the trust
 * settings, each value through the code its Settings control runs:
 *
 * - the window's own preferences (Time, Calendar, Backlog, General's
 *   snooze switch, Appearance's color mode) through
 *   `localStore.setUserPreferences`, and Remembered meetings' Remove
 *   through `forgetCalendarEventRule`;
 * - the sidebar's density and grouping, kept on this device, through
 *   `updateSidebarLayout`;
 * - Storage's size limits and Worktrees' settings, which the local API
 *   keeps, through its own saves;
 * - Keep running, the terminal app and the local log file, which the
 *   desktop app keeps, over its bridge (IPC).
 *
 * The call's input schema is the whole list of what it may change: a
 * trust setting or an unknown field is refused before anything changes.
 * One Undo puts every value back, the outside ones through the same saves,
 * unless the user changed that value since.
 */

/** How long get_preferences waits for a value kept outside the window. */
const OUTSIDE_READ_DEADLINE_MS = 3_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

const ONLY_DESKTOP = "only in Ajour's desktop app";

/** The desktop app's bridge, or undefined in the browser. */
function desktop() {
  return typeof window === "undefined" ? undefined : window.ajourDesktop;
}

/** Whether this window may set the terminal app: Settings shows it on macOS and Windows. */
function hasTerminalApps() {
  const bridge = desktop();
  return (
    !!bridge?.getTerminalApp &&
    !!bridge.setTerminalApp &&
    ["win32", "darwin"].includes(bridge.runtime?.platform ?? "")
  );
}

function hoursOf(durationMs: number) {
  return Math.round((durationMs / HOUR_MS) * 100) / 100;
}

// ---------------------------------------------------------------- reading

/** Settings' preferences kept in the window's own state, and the workflow. */
function readLocalPreferences(
  state: LocalAppState,
): Omit<AgentPreferences, "storage" | "worktrees" | "diagnostics" | "unread"> {
  const preferences = state.userPreferences;
  const rounding = getTimeRounding(preferences);
  const calendar = normalizeCalendarSuggestionSettings(
    preferences.calendarSuggestions,
  );
  const sidebar = getSidebarLayout();
  return {
    time: {
      weekdayHours: Object.fromEntries(
        AGENT_WEEKDAYS.map((day) => [
          day,
          hoursOf(preferences.weeklyCapacityTargets[day]),
        ]),
      ) as AgentPreferences["time"]["weekdayHours"],
      hideNonWorkingDays: preferences.hideNonWorkingDays === true,
      overCapacityWarning: preferences.warnWhenOverCapacity,
      underTargetSubmitWarning: preferences.warnWhenSubmittingUnderCapacity,
      paceTolerancePercent: getPaceTolerancePercent(preferences),
      rounding: {
        mode: rounding.mode,
        stepMinutes: rounding.stepMinutes,
        minimumMinutes: rounding.minimumMinutes,
        roundTypedHours: rounding.roundTypedHours,
      },
    },
    calendar: {
      hideAllDay: calendar.hideAllDay,
      hideDeclined: calendar.hideDeclined,
      hideFree: calendar.hideFree,
      hideUnanswered: calendar.hideUnanswered,
      hideShorterThanMinutes: calendar.minimumMinutes,
      refreshMinutes: calendar.refreshMinutes,
      rememberedMeetings: [...(state.calendarEventRules ?? [])]
        .sort((left, right) => left.label.localeCompare(right.label))
        .map((rule) => {
          const project = state.projects.find(
            (candidate) => candidate._id === rule.projectId,
          );
          const task = project?.tasks.find(
            (candidate) => candidate._id === rule.taskId,
          );
          return {
            id: rule._id,
            title: rule.label,
            hidden: rule.action === "hide",
            ...(project
              ? {
                  projectId: project._id,
                  projectName: getLocalProjectDisplayName(project),
                  ...(project.code ? { projectCode: project.code } : {}),
                }
              : {}),
            ...(task ? { taskId: task._id, taskName: task.name } : {}),
          };
        }),
    },
    backlog: { closeParentSubitems: preferences.closeParentSubitems },
    general: {
      changesEndSnoozeEarly: preferences.changesEndSnoozeEarly === true,
    },
    appearance: {
      colorMode: preferences.themeMode,
      sidebarDensity: sidebar.density,
      sidebarGrouping: sidebar.grouping,
    },
    workflow: {
      states: state.workflowStates.map((status, index) =>
        toAgentWorkflowState(state, status, index),
      ),
    },
  };
}

/** What the desktop app keeps, or why Ajour couldn't read it. */
async function readDesktopPreferences(unread: string[]) {
  const bridge = desktop();
  const general: Partial<AgentPreferences["general"]> = {};
  if (bridge?.getWindowSettings) {
    const settings = await withinDeadline(
      bridge.getWindowSettings(),
      OUTSIDE_READ_DEADLINE_MS,
    );
    if (settings) general.keepRunning = settings.keepRunning;
    else unread.push("general.keepRunning: the desktop app didn't answer.");
  } else {
    unread.push(`general.keepRunning: ${ONLY_DESKTOP}.`);
  }
  if (hasTerminalApps()) {
    const apps = await withinDeadline(
      bridge!.getTerminalApp!(),
      OUTSIDE_READ_DEADLINE_MS,
    );
    if (apps) {
      general.terminalApp = apps.value ?? null;
      general.terminalApps = apps.choices.map(({ value, label }) => ({
        value,
        label,
      }));
    } else {
      unread.push("general.terminalApp: the desktop app didn't answer.");
    }
  } else {
    unread.push(`general.terminalApp: ${ONLY_DESKTOP}, on macOS and Windows.`);
  }
  let diagnostics: AgentPreferences["diagnostics"];
  if (bridge?.getLogsStatus) {
    const status = await withinDeadline(
      bridge.getLogsStatus(traceCarrier()),
      OUTSIDE_READ_DEADLINE_MS,
    );
    if (status) {
      diagnostics = {
        writeEventsToLocalFile: status.settings.enabled,
        keepLogsForDays: status.settings.retention_days,
      };
    } else {
      unread.push("diagnostics: the desktop app didn't answer.");
    }
  } else {
    unread.push(`diagnostics: ${ONLY_DESKTOP}.`);
  }
  return { general, diagnostics };
}

/** What the local API keeps: Storage's limits and Worktrees' settings. */
async function readApiPreferences(unread: string[]) {
  const [storage, worktrees] = await Promise.all([
    withinDeadline(getDeckCacheStorage(), OUTSIDE_READ_DEADLINE_MS),
    withinDeadline(getWorktreeSettings(), OUTSIDE_READ_DEADLINE_MS),
  ]);
  if (!storage) unread.push("storage: Ajour's local API didn't answer.");
  if (!worktrees) unread.push("worktrees: Ajour's local API didn't answer.");
  return {
    storage: storage
      ? {
          cacheSizeLimit: capLabel(storage.capBytes),
          reviewClonesSizeLimit: cloneCapLabel(storage.reviewClones.capBytes),
        }
      : undefined,
    worktrees: worktrees
      ? {
          startIn: worktrees.startIn,
          removeFinished: worktrees.cleanUp.finished,
          removeUnused: worktrees.cleanUp.unused,
        }
      : undefined,
  };
}

/** get_preferences: every preference update_preferences may change. */
export async function getPreferencesTool(
  rawInput: unknown,
): Promise<AgentPreferences> {
  appControlReadToolInputSchemas.get_preferences.parse(rawInput);
  const local = readLocalPreferences(localStore.snapshot());
  const unread: string[] = [];
  const [desktopValues, apiValues] = await Promise.all([
    readDesktopPreferences(unread),
    readApiPreferences(unread),
  ]);
  return {
    ...local,
    general: { ...local.general, ...desktopValues.general },
    ...(apiValues.storage ? { storage: apiValues.storage } : {}),
    ...(apiValues.worktrees ? { worktrees: apiValues.worktrees } : {}),
    ...(desktopValues.diagnostics
      ? { diagnostics: desktopValues.diagnostics }
      : {}),
    ...(unread.length > 0 ? { unread: unread.sort() } : {}),
  };
}

// --------------------------------------------------------------- changing

/** Sets `value` at `path` in the call's `changed` answer. */
function markChanged(
  changed: Record<string, unknown>,
  path: readonly string[],
  value: unknown,
) {
  let level = changed;
  for (const key of path.slice(0, -1)) {
    level = (level[key] ??= {}) as Record<string, unknown>;
  }
  level[path.at(-1)!] = value;
}

/**
 * The window's own preferences the call asks for, as one patch of
 * `setUserPreferences`, with what it changes. A value already set changes
 * nothing.
 */
function planLocalPreferences(
  input: UpdatePreferencesInput,
  preferences: UserPreferences,
  changed: Record<string, unknown>,
) {
  const patch: Partial<UserPreferences> = {};
  /** Adds a value to the patch when it differs from what is set. */
  const set = <Value>(
    path: readonly string[],
    wanted: Value | undefined,
    current: Value,
    apply: (value: Value) => void,
  ) => {
    if (wanted === undefined || recordsEqual(wanted, current)) return;
    apply(wanted);
    markChanged(changed, path, wanted);
  };

  const { time, calendar, backlog, general, appearance } = input;
  // Settings › Time, as its fields save them.
  const weekdayHours = time?.weekdayHours ?? {};
  let targets = preferences.weeklyCapacityTargets;
  for (const day of AGENT_WEEKDAYS) {
    const hours = weekdayHours[day];
    if (hours === undefined) continue;
    // To the minute, as the field reads "7:30".
    const durationMs = Math.round(hours * 60) * MINUTE_MS;
    if (durationMs === targets[day]) continue;
    targets = { ...targets, [day]: durationMs };
    patch.weeklyCapacityTargets = targets;
    markChanged(changed, ["time", "weekdayHours", day], hoursOf(durationMs));
  }
  set(
    ["time", "hideNonWorkingDays"],
    time?.hideNonWorkingDays,
    preferences.hideNonWorkingDays === true,
    (value) => (patch.hideNonWorkingDays = value),
  );
  set(
    ["time", "overCapacityWarning"],
    time?.overCapacityWarning,
    preferences.warnWhenOverCapacity,
    (value) => (patch.warnWhenOverCapacity = value),
  );
  set(
    ["time", "underTargetSubmitWarning"],
    time?.underTargetSubmitWarning,
    preferences.warnWhenSubmittingUnderCapacity,
    (value) => (patch.warnWhenSubmittingUnderCapacity = value),
  );
  set(
    ["time", "paceTolerancePercent"],
    time?.paceTolerancePercent,
    getPaceTolerancePercent(preferences),
    (value) => (patch.paceTolerancePercent = value),
  );
  let rounding = getTimeRounding(preferences);
  for (const key of [
    "mode",
    "stepMinutes",
    "minimumMinutes",
    "roundTypedHours",
  ] as const) {
    set(
      ["time", "rounding", key],
      time?.rounding?.[key],
      rounding[key],
      (value) => {
        rounding = { ...rounding, [key]: value };
        patch.timeRounding = rounding;
      },
    );
  }

  // Settings › Calendar's Suggestions, normalized as the page saves them.
  const filters = normalizeCalendarSuggestionSettings(
    preferences.calendarSuggestions,
  );
  let suggestions = filters;
  const calendarFields = [
    ["hideAllDay", "hideAllDay"],
    ["hideDeclined", "hideDeclined"],
    ["hideFree", "hideFree"],
    ["hideUnanswered", "hideUnanswered"],
    ["hideShorterThanMinutes", "minimumMinutes"],
    ["refreshMinutes", "refreshMinutes"],
  ] as const;
  for (const [field, key] of calendarFields) {
    set(["calendar", field], calendar?.[field], filters[key], (value) => {
      suggestions = { ...suggestions, [key]: value };
      patch.calendarSuggestions =
        normalizeCalendarSuggestionSettings(suggestions);
    });
  }

  set(
    ["backlog", "closeParentSubitems"],
    backlog?.closeParentSubitems,
    preferences.closeParentSubitems,
    (value) => (patch.closeParentSubitems = value),
  );
  set(
    ["general", "changesEndSnoozeEarly"],
    general?.changesEndSnoozeEarly,
    preferences.changesEndSnoozeEarly === true,
    (value) => (patch.changesEndSnoozeEarly = value),
  );
  set(
    ["appearance", "colorMode"],
    appearance?.colorMode,
    preferences.themeMode,
    (value) => (patch.themeMode = value),
  );
  return patch;
}

/**
 * A value kept outside the window's state. `apply` saves it through the
 * code its Settings control runs and answers how to put back the one it
 * found, or undefined when that one was already the value asked for.
 */
interface OutsideChange {
  /** The value as a refusal names it, such as "Keep running". */
  label: string;
  path: readonly string[];
  /** The value the answer says it now holds. */
  answer: unknown;
  apply: () => Promise<(() => Promise<void>) | undefined>;
}

/**
 * An outside value: `next` is the value to save from the one read. Undo
 * saves the value it found only while the value is still the one it saved.
 */
function outsideChange<Value>(
  label: string,
  path: readonly string[],
  answer: unknown,
  read: () => Promise<Value>,
  next: (current: Value) => Value,
  write: (value: Value) => Promise<unknown>,
): OutsideChange {
  return {
    label,
    path,
    answer,
    apply: async () => {
      const before = await read();
      const after = next(before);
      if (recordsEqual(before, after)) return undefined;
      await write(after);
      return async () => {
        if (recordsEqual(await read(), after)) await write(before);
      };
    },
  };
}

/** Refuses a value the desktop app keeps when this window has no desktop app. */
function requireDesktop<Method>(method: Method | undefined, label: string) {
  if (!method) {
    throw new AgentToolRefusal(
      `${label} is a setting of Ajour's desktop app, so Ajour changed nothing.`,
    );
  }
  return method;
}

/** The sizes the page offers, by label. */
function bytesOf(
  choices: readonly { value: number; label: string }[],
  label: string,
) {
  return choices.find((choice) => choice.label === label)!.value;
}

/**
 * The values the call asks for that live outside the window's state, in
 * the order they're saved. Checks what it can before anything is saved.
 */
async function planOutsideChanges(
  input: UpdatePreferencesInput,
): Promise<OutsideChange[]> {
  const changes: OutsideChange[] = [];
  const { appearance, general, storage, worktrees, diagnostics } = input;

  // Settings › Appearance's Sidebar: this device's storage.
  for (const key of ["sidebarDensity", "sidebarGrouping"] as const) {
    const wanted = appearance?.[key];
    if (wanted === undefined) continue;
    const field = key === "sidebarDensity" ? "density" : "grouping";
    changes.push(
      outsideChange(
        key === "sidebarDensity"
          ? "The sidebar's density"
          : "The sidebar's grouping",
        ["appearance", key],
        wanted,
        async () => getSidebarLayout()[field],
        () => wanted,
        async (value) => updateSidebarLayout({ [field]: value }),
      ),
    );
  }

  // Settings › General: the desktop app keeps these.
  const bridge = desktop();
  if (general?.keepRunning !== undefined) {
    const wanted = general.keepRunning;
    const label = "Keep running";
    const read = requireDesktop(bridge?.getWindowSettings, label);
    const write = requireDesktop(bridge?.configureWindowSettings, label);
    changes.push(
      outsideChange(
        label,
        ["general", "keepRunning"],
        wanted,
        async () => (await read()).keepRunning,
        () => wanted,
        (keepRunning) => write({ keepRunning }),
      ),
    );
  }
  if (general?.terminalApp !== undefined) {
    const wanted = general.terminalApp;
    const label = "The terminal app";
    if (!hasTerminalApps()) {
      throw new AgentToolRefusal(
        `${label} is a setting of Ajour's desktop app on macOS and Windows, so Ajour changed nothing.`,
      );
    }
    const apps = await bridge!.getTerminalApp!();
    if (!apps.choices.some((choice) => choice.value === wanted)) {
      throw new AgentToolRefusal(
        `No installed terminal app is ${wanted}, so Ajour changed nothing. Name one of: ${apps.choices.map((choice) => choice.value).join(", ")}.`,
      );
    }
    changes.push(
      outsideChange(
        label,
        ["general", "terminalApp"],
        wanted,
        async () => (await bridge!.getTerminalApp!()).value ?? null,
        () => wanted,
        // Settings has no empty choice: one found empty stays as it is.
        async (value) => (value ? bridge!.setTerminalApp!(value) : undefined),
      ),
    );
  }

  // Settings › Diagnostics' local log file: the desktop app keeps it.
  for (const [field, key] of [
    ["writeEventsToLocalFile", "enabled"],
    ["keepLogsForDays", "retention_days"],
  ] as const) {
    const wanted = diagnostics?.[field];
    if (wanted === undefined) continue;
    const label = "The local log file";
    const read = requireDesktop(bridge?.getLogsStatus, label);
    const write = requireDesktop(bridge?.configureLogs, label);
    changes.push(
      outsideChange(
        label,
        ["diagnostics", field],
        wanted,
        async () => (await read(traceCarrier())).settings[key],
        () => wanted,
        (value) => write({ [key]: value }, traceCarrier()),
      ),
    );
  }

  // Settings › Storage: the local API keeps the size limits.
  if (storage?.cacheSizeLimit !== undefined) {
    const capBytes = bytesOf(CAP_CHOICES, storage.cacheSizeLimit);
    changes.push(
      outsideChange(
        "The cache's size limit",
        ["storage", "cacheSizeLimit"],
        storage.cacheSizeLimit,
        async () => (await getDeckCacheStorage()).capBytes,
        () => capBytes,
        saveDeckCacheCap,
      ),
    );
  }
  if (storage?.reviewClonesSizeLimit !== undefined) {
    const capBytes = bytesOf(CLONE_CAP_CHOICES, storage.reviewClonesSizeLimit);
    changes.push(
      outsideChange(
        "The review clones' size limit",
        ["storage", "reviewClonesSizeLimit"],
        storage.reviewClonesSizeLimit,
        async () => (await getDeckCacheStorage()).reviewClones.capBytes,
        () => capBytes,
        saveDeckReviewClonesCap,
      ),
    );
  }

  // Settings › Worktrees: the local API keeps them. A project page open
  // under Settings hears of a new default Start in, as the page does.
  if (worktrees?.startIn !== undefined) {
    const wanted = worktrees.startIn;
    changes.push(
      outsideChange(
        "Where hand offs start",
        ["worktrees", "startIn"],
        wanted,
        async () => (await getWorktreeSettings()).startIn,
        () => wanted,
        async (startIn) =>
          publishDefaultStartIn(
            (await saveWorktreeSettings({ startIn })).startIn,
          ),
      ),
    );
  }
  for (const [field, name] of [
    ["removeFinished", "finished"],
    ["removeUnused", "unused"],
  ] as const satisfies readonly [string, WorktreeCleanUpRuleName][]) {
    const wanted = worktrees?.[field];
    if (wanted === undefined) continue;
    changes.push(
      outsideChange<WorktreeCleanUpRule>(
        "A worktree clean-up rule",
        ["worktrees", field],
        wanted,
        async () => (await getWorktreeSettings()).cleanUp[name],
        (rule) => ({ ...rule, ...wanted }),
        (rule) => saveWorktreeSettings({ cleanUp: { [name]: rule } }),
      ),
    );
  }
  return changes;
}

/** Saves the outside values in order; on a failure, puts back those saved. */
async function applyOutsideChanges(
  changes: readonly OutsideChange[],
  changed: Record<string, unknown>,
) {
  const restores: (() => Promise<void>)[] = [];
  for (const change of changes) {
    try {
      const restore = await change.apply();
      if (!restore) continue;
      restores.push(restore);
      markChanged(changed, change.path, change.answer);
    } catch (error) {
      await restoreAll(restores);
      if (error instanceof AgentToolRefusal) throw error;
      throw new AgentToolRefusal(
        `Ajour couldn't save ${change.label.charAt(0).toLowerCase()}${change.label.slice(1)}, so it changed nothing.`,
      );
    }
  }
  return restores;
}

/** Puts back outside values, newest first. One that fails leaves the others. */
async function restoreAll(restores: readonly (() => Promise<void>)[]) {
  let failed = false;
  for (const restore of [...restores].reverse()) {
    await restore().catch(() => {
      failed = true;
    });
  }
  return !failed;
}

/** How many values `changed` holds, for the toast. */
function countChanged(changed: unknown): number {
  if (Array.isArray(changed)) return changed.length;
  if (typeof changed !== "object" || changed === null) return 1;
  return Object.values(changed).reduce<number>(
    (sum, value) => sum + countChanged(value),
    0,
  );
}

/**
 * update_preferences: checks the whole call first, then saves the values
 * kept outside the window, then the window's own in one store action, so
 * a refusal changes nothing. Returns the write, which the runner runs as
 * the agent's once the outside values are saved.
 */
export async function prepareUpdatePreferences(
  rawInput: unknown,
): Promise<() => AgentWriteOutcome> {
  const input =
    appControlWriteToolInputSchemas.update_preferences.parse(rawInput);
  if (countChanged(input) === 0) {
    throw new AgentToolRefusal(
      "Name at least one preference to change. get_preferences lists them.",
    );
  }
  const changed: Record<string, unknown> = {};
  const state = localStore.snapshot();
  const patch = planLocalPreferences(input, state.userPreferences, changed);
  // Settings › Calendar's Remembered meetings: Remove.
  const meetingIds = input.calendar?.removeRememberedMeetings ?? [];
  for (const id of meetingIds) {
    if (!(state.calendarEventRules ?? []).some((rule) => rule._id === id)) {
      throw new AgentToolRefusal(
        `Ajour remembers no meeting with the id ${id}, so it changed nothing. get_preferences lists them under calendar.rememberedMeetings.`,
      );
    }
  }
  if (meetingIds.length > 0) {
    markChanged(changed, ["calendar", "removeRememberedMeetings"], meetingIds);
  }

  const restores = await applyOutsideChanges(
    await planOutsideChanges(input),
    changed,
  );
  const restoreOutside =
    restores.length > 0
      ? () =>
          void restoreAll(restores).then((restored) => {
            if (!restored) {
              showErrorToast({
                title: "Couldn't undo every setting",
                description:
                  "Ajour's desktop app or local API didn't answer. Check Settings.",
              });
            }
          })
      : undefined;

  return () => {
    let undoToken: string | null;
    try {
      ({ undoToken } = localStore.runWithUndo(
        () => {
          if (Object.keys(patch).length > 0) {
            localStore.setUserPreferences(patch);
          }
          for (const id of meetingIds) localStore.forgetCalendarEventRule(id);
        },
        { restoreOutside },
      ));
    } catch (error) {
      // The window refused its own change: the outside values go back too.
      void restoreAll(restores);
      throw error;
    }
    const count = countChanged(changed);
    return {
      output: {
        changed: changed as UpdatePreferencesInput,
      },
      undoToken,
      action:
        count === 0
          ? "Preferences already set"
          : count === 1
            ? "Changed a preference"
            : `Changed ${count} preferences`,
      objectId: "preferences",
      objectTitle: "Settings",
      undoSubject: "preference",
    };
  };
}
