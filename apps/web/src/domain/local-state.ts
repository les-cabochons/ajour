import type {
  ActivityBlockRecord,
  ActivitySegmentRecord,
  AssignmentSource,
  BacklogLabel,
  BacklogPerson,
  BucketEvidenceItem,
  CaptureSettings,
  ProjectSourceBudget,
  ProjectSourceMe,
  ProjectSourceProject,
  BacklogSource,
  ImportedDraftStatus,
  RuleRecord,
  TeamProject,
  TeamProjectFields,
  TeamSettings,
  TeamTaskFields,
  TimeSyncEntryValues,
} from "@ajour/shared";
import type { ProcessSettings } from "@/domain/backlog/process-settings";
import type { AgentCreatedSourceIds } from "@/domain/backlog/agent-created-items";
import type { PriorityLevel } from "@/domain/backlog/priority";
import type { LocalProjectIcon } from "@/domain/projects/project-icon";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import type { ReviewPolicyRule } from "@/domain/deck/review-policy";
import type { ReviewBotRepository } from "@/domain/deck/review-bot";
import type { DeckDraftReview } from "@/domain/deck/draft-review";
import type { DeckViewedMarks } from "@/domain/deck/viewed-marks";
import type { DeckSectionDefinition } from "@/domain/deck/deck-sections";

export interface LocalProject {
  _id: string;
  name: string;
  displayName?: string;
  code?: string;
  /**
   * Overrides of plugin project properties, keyed by plugin ID then field
   * ID. A missing value means the field's default. See plugin-properties.ts.
   */
  pluginProperties?: Record<string, Record<string, string>>;
  /**
   * The project's time never goes to the timesheet tool, whatever its tasks
   * say. Personal, like plugin properties. See commit-target.ts.
   */
  localOnly?: boolean;
  /**
   * How this project's entries round, in place of the user's rule. Personal,
   * like `localOnly`: team sync and source sync never send or change it.
   * See domain/time/time-rounding.ts.
   */
  timeRounding?: TimeRoundingRule;
  /**
   * Where the project's time goes for each time sync connection that
   * doesn't manage it, keyed by plugin ID then connection ID. No target
   * means Don't send. Personal, like `localOnly`: team sync and source sync
   * never send or change it. See time-sync.ts and ADR 0039.
   */
  timeSyncTargets?: LocalTimeSyncTargets;
  color: string;
  icon: LocalProjectIcon;
  status: "active" | "archived";
  tasks: LocalProjectTask[];
  /** When the user starred the project. Personal, like pinned slots. See getFavorites. */
  favoritedAt?: number;
  /** Present on a shared project: the team it belongs to. See team-sync.ts. */
  team?: LocalProjectTeamLink;
  /**
   * Present on a managed project: the project source it follows. A project
   * is managed or shared, never both. See source-sync.ts and ADR 0016.
   */
  source?: LocalProjectSourceLink;
  /** The client, as the project source names it. Source-owned. */
  client?: string;
  /** The project's first day, `YYYY-MM-DD`, from its source. Source-owned. */
  startsOn?: string;
  /** The project's last day, `YYYY-MM-DD`, from its source. Source-owned. */
  endsOn?: string;
  /** The budget as the project source counts it at `asOf`. Source-owned. */
  budget?: LocalProjectSourceBudget;
  /** A project source sync archived it because the snapshot lacked it. */
  archivedByMissingSync?: true;
  /** A project source sync archived it because the source marked it complete. */
  archivedBySource?: true;
}

/**
 * A time sync target: a project the connection manages and one of its
 * tasks, both by their remote ids, so it survives a source sync of either
 * project.
 */
export interface LocalTimeSyncTarget {
  projectRemoteId: string;
  taskRemoteId: string;
}

/** Time sync targets keyed by plugin ID, then connection ID. */
export type LocalTimeSyncTargets = Record<
  string,
  Record<string, LocalTimeSyncTarget>
>;

/**
 * A task's override of its project's time sync target (#1100): Don't send,
 * or another project and task the connection manages.
 */
export type LocalTaskTimeSyncOverride = LocalTimeSyncTarget | "dontSend";

/**
 * A task's time sync overrides keyed by plugin ID, then connection ID. No
 * override for a connection means Same as project.
 */
export type LocalTaskTimeSyncOverrides = Record<
  string,
  Record<string, LocalTaskTimeSyncOverride>
>;

/** A managed project's link to its project source. */
export interface LocalProjectSourceLink {
  pluginId: string;
  connectionId: string;
  /** The project's ID in the source: a sync links it by this once linked. */
  remoteId: string;
  /** Where "Open in <source>" goes. */
  url?: string;
  /** When the last sync that carried the project applied. */
  syncedAt: number;
}

/** The source's budget figures and the time they are from. */
export type LocalProjectSourceBudget = ProjectSourceBudget & {
  /** When the source's figures are from: the snapshot's `asOf`. */
  asOf: string;
};

/** A managed project's task as its source knows it. */
export interface LocalTaskSourceLink {
  remoteId: string;
  /** How the source groups the task, such as a phase. */
  group?: string;
  /** Whether the source assigns the task to the user. */
  assigned: boolean;
  /** The user's hours on the task as the source counts them, when it can. */
  myHours?: number;
  /**
   * The hours everyone used on the task as the source counts them, as of the
   * connection's `asOf`. See `sourceTaskUsage` in domain/projects/project-budget.ts.
   */
  workedHours?: number;
}

/**
 * What a project source connection keeps between syncs, so the UI names the
 * source and its figures' time without repeating them on every project.
 */
export interface LocalProjectSource {
  pluginId: string;
  /** What Ajour calls the source, such as in "From <label>". */
  label: string;
  /** The source's home. */
  url?: string;
  /** When the source's figures are from. */
  asOf: string;
  /** Whether the source can give the user's hours, and why not. */
  me?: ProjectSourceMe;
  /** When the last snapshot applied. */
  syncedAt: number;
  /**
   * Source projects that only match a local project by name. Each waits in
   * Sync review for the user to link it or add it as new, and later syncs
   * keep it current meanwhile.
   */
  held: ProjectSourceProject[];
}

/**
 * What a time sync connection keeps between rounds (#692, ADR 0018). None of
 * it is part of Undo. Turning Time entries off or removing the connection
 * drops it; the other system keeps its entries. See
 * domain/projects/time-sync.ts.
 */
export interface LocalTimeSync {
  pluginId: string;
  /** The Monday of the week Time entries went on. Ajour never sends an older entry. */
  startWeek: string;
  /**
   * When Ajour started syncing the connection. A round that began before a
   * stop and a new start applies nothing.
   */
  startedAt: number;
  /** The synced copies, by sync key. See `LocalSyncedCopy`. */
  copies: Record<string, LocalSyncedCopy>;
  /**
   * Changes the other system refused, by sync key. Ajour sends the entry
   * again only once its change differs from the one refused.
   */
  refusals: Record<string, LocalTimeSyncRefusal>;
  /**
   * The other system's entries Ajour can't take, from the last round's
   * listing, for Sync review (#694). Each round lists them again, so one
   * that changes or goes there leaves this list too.
   */
  held: LocalTimeSyncHold[];
  /**
   * The sync keys of entries in a submitted week that the other system
   * edited or deleted (#696). Their next upsert sends Ajour's values back,
   * and counts as put back instead of sent.
   */
  puttingBack: string[];
  /**
   * Creates Ajour sent without getting the entry back, by sync key, with the
   * day sent (#838): the change failed, or the whole round did, so the other
   * system may hold the entry. While the entry takes part, its next create
   * finds it there by its client reference. Once it no longer does, Ajour
   * sends a delete without a remote id, which finds it the same way. Ajour
   * forgets a create once a change for it syncs, or its day leaves the
   * window.
   */
  unconfirmed?: Record<string, string>;
  /** What the last round that reached the plugin did. */
  lastRound?: LocalTimeSyncRound;
  /** Why the last round failed, until a round goes through. */
  error?: { at: number; message: string };
}

/**
 * A synced copy: the values of one entry that Ajour and the other system
 * last agreed on. It is not the committed copy. A synced copy whose entry
 * is gone is the delete's tombstone until the delete is synced.
 */
export interface LocalSyncedCopy {
  /** The entry's id in the other system. */
  remoteId: string;
  /** The values both sides last agreed on, in whole minutes, without the note. */
  agreed: TimeSyncEntryValues;
  /** When the other system last changed the entry, as it last said. */
  remoteUpdatedAt: string;
  /**
   * When Ajour first saw the entry differ from `agreed`. Cleared once both
   * sides agree again. The later of it and `remoteUpdatedAt` wins a conflict.
   */
  changedAt?: number;
  /**
   * Ajour's values that lost to a later change there which Ajour holds, such
   * as a move to a project the connection doesn't manage (#835). Ajour
   * doesn't send them, since they would overwrite that change, while the
   * entry keeps them. A new change in Ajour, or taking the change there,
   * drops them.
   */
  heldBack?: TimeSyncEntryValues;
  /**
   * The other system stopped listing the entry in the round whose change for
   * it failed or was refused, as when Continue's restart deleted it there
   * before the start failed, or a round that sent a Continue failed as a
   * whole. Ajour sends the entry again, even with the agreed values, and
   * never reads it missing there as deleted. A listing that shows the entry
   * drops it, and so does a change that syncs, which replaces the copy.
   */
  droppedThere?: true;
}

/** A change the other system refused, with its message for the user. */
export interface LocalTimeSyncRefusal {
  message: string;
  /** The values refused, or "delete" for a refused delete. */
  change: TimeSyncEntryValues | "delete";
  at: number;
}

/**
 * Why Ajour holds an entry of the other system instead of taking it:
 * `unmanagedProject`, its project isn't one this connection manages;
 * `localOnlyProject` and `localOnlyTask`, it would land on time the user
 * keeps local, which never takes part; `submittedWeek`, its day is in a
 * submitted week, until the user reopens it (#696); `startedBeforeToday`,
 * it runs there since a day before today, while Ajour's running entry is
 * always on today (#695). Ajour takes that one once it stops.
 */
export type TimeSyncHoldReason =
  | "unmanagedProject"
  | "localOnlyProject"
  | "localOnlyTask"
  | "submittedWeek"
  | "startedBeforeToday";

/** An entry of the other system that Ajour holds, as it was listed. */
export interface LocalTimeSyncHold {
  remoteId: string;
  localDate: string;
  minutes: number;
  /** The project's id in the other system, which Sync review shows as its code. */
  projectRemoteId: string;
  taskName: string;
  reason: TimeSyncHoldReason;
}

/** What one round did, in counts, for the connection's status line. */
export interface LocalTimeSyncRound {
  /**
   * When the round ran. A later round that changes nothing keeps it, so a
   * full round that finds nothing writes nothing, as a check does.
   */
  at: number;
  /** Changes the other system took, besides the put-backs. */
  synced: number;
  /**
   * Upserts that sent Ajour's values back over an edit or a delete there in
   * a submitted week (#696).
   */
  putBack: number;
  /** Entries Ajour took from the other system: added, edited or deleted. */
  received: number;
  refused: number;
  /** Changes that failed, and are sent again next round. */
  failed: number;
  /** The message of the first failed change. */
  failedMessage?: string;
}

/**
 * A shared project's link to its team connection. A project the team has not
 * assigned an ID yet is new to the team; once it has one, `synced` holds its
 * team-owned fields as last synced, and a field that differs is a local change.
 */
export type LocalProjectTeamLink =
  | { connectionId: string; remoteId?: undefined; synced?: undefined }
  | { connectionId: string; remoteId: string; synced: TeamProjectFields };

/**
 * A task of a shared project that the team knows. A task of a shared project
 * without one is new to the team.
 */
export interface LocalTaskTeamLink {
  remoteId: string;
  synced: TeamTaskFields;
}

/** What a team connection keeps between syncs. */
export interface LocalTeamConnection {
  /** Where the next sync starts. Absent before the first one. */
  cursor?: string;
  /**
   * The team the links and cursor belong to, from the connection's settings.
   * When the connection names another team, they no longer apply.
   */
  identity?: string;
  /** Team projects the user unshared on this machine. Ajour ignores them. */
  unsharedRemoteIds: string[];
  /**
   * Projects unshared before the team gave them an ID. A round may still be
   * on its way, so the ID it brings joins `unsharedRemoteIds`.
   */
  unsharedLocalIds: string[];
  /**
   * Team projects that arrived while a local project has their name. Each
   * waits for the user to link it to a local project or add it separately,
   * and later syncs keep it current meanwhile.
   */
  heldArrivals: TeamProject[];
}

export interface LocalProjectTask {
  _id: string;
  name: string;
  status: "active" | "archived";
  createdAt: number;
  archivedAt?: number;
  billable?: boolean;
  /** The task's budget. On a task its project source knows, the source writes it. */
  budgetMs?: number;
  /**
   * The user's own budget for a task its project source knows, which wins
   * over the source's `budgetMs` (#816). 0 means no budget. Personal, like
   * the adjustment. Read a task's budget through `getTaskBudgetMs`.
   */
  budgetOverrideMs?: number;
  adjustmentMs?: number;
  /** The number key that opens or starts this pinned task. One task holds a slot at most. */
  pinnedSlot?: PinnedTaskSlot;
  /** When the user starred the task. Personal, like the pinned slot. See getFavorites. */
  favoritedAt?: number;
  /**
   * Overrides of plugin task properties, keyed by plugin ID then field ID.
   * Personal, like project ones. See plugin-properties.ts.
   */
  pluginProperties?: Record<string, Record<string, string>>;
  /**
   * What the task's time commits as when it is not its own name or the name
   * a plugin maps it to. Personal, like plugin properties. See commit-target.ts.
   */
  commitAs?: TaskCommitAs;
  /**
   * Overrides of the project's time sync target, keyed by plugin ID then
   * connection ID. No override means Same as project. Personal, like the
   * project's targets: team sync and source sync never send or change it.
   * See time-sync.ts and ADR 0039.
   */
  timeSyncTargets?: LocalTaskTimeSyncOverrides;
  team?: LocalTaskTeamLink;
  /** Present on a task of a managed project that the source knows. */
  source?: LocalTaskSourceLink;
  /** A project source sync archived it because the snapshot lacked it. */
  archivedByMissingSync?: true;
  /** A project source sync archived it because the source closed it. */
  archivedBySource?: true;
}

/**
 * A task whose time does not commit under a name: `waiting` is Not known yet,
 * a temporary task waiting for its timesheet task, and `local` is Local only.
 */
export type TaskCommitAs = "waiting" | "local";

/** The ten pinned task slots, in keyboard order: 1 to 9, then 0. */
export const PINNED_TASK_SLOTS = [
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "0",
] as const;

export type PinnedTaskSlot = (typeof PINNED_TASK_SLOTS)[number];

export function isPinnedTaskSlot(value: unknown): value is PinnedTaskSlot {
  return (
    typeof value === "string" &&
    (PINNED_TASK_SLOTS as readonly string[]).includes(value)
  );
}

export type LocalWorkItemEstimateFieldKey =
  "originalEstimateHours" | "remainingEstimateHours" | "completedEstimateHours";

export interface LocalWorkItemEstimateFieldConflict {
  detectedAt: number;
  localValue?: number;
  remoteValue?: number;
  baselineValue?: number;
}

export interface LocalWorkItemEstimateFieldError {
  detectedAt: number;
  message: string;
}

export interface LocalWorkItemEstimateFieldState {
  baselineValue?: number;
  remoteValue?: number;
  resolution?: "keep_local";
  conflict?: LocalWorkItemEstimateFieldConflict;
  error?: LocalWorkItemEstimateFieldError;
  /**
   * A change the connection couldn't upload because editing work items was
   * off: kept here, and sent only once the user approves it in Sync review.
   */
  held?: { at: number };
}

export interface LocalWorkItemEstimateSyncState {
  originalEstimateHours?: LocalWorkItemEstimateFieldState;
  remainingEstimateHours?: LocalWorkItemEstimateFieldState;
  completedEstimateHours?: LocalWorkItemEstimateFieldState;
}

/**
 * A synced description's state, beside the estimates' (ADR 0009). Ajour keeps
 * the text both sides last agreed on, so it can tell which side changed.
 */
export interface LocalWorkItemDescriptionSync {
  /** The text both sides last agreed on; absent until they first agree. */
  baseline?: string;
  /** The source's text at the last sync. */
  remote: string;
  /** What the plugin's conversion to Markdown dropped. */
  lost?: string[];
  /** The source's text was longer than Ajour stores. */
  cut?: boolean;
  /** Both sides changed since they last agreed. */
  conflict?: { detectedAt: number; localText: string; remoteText: string };
  /** Why the last save could not write the local text to the source. */
  writeError?: { at: number; message: string };
  /**
   * The connection refused the save because editing work items was off: the
   * local text waits here until the user approves it in Sync review.
   */
  held?: { at: number };
}

export interface LocalProjectDraft {
  name: string;
  displayName?: string;
  code?: string;
  color: string;
  icon?: LocalProjectIcon;
  status?: "active" | "archived";
  tasks?: LocalProjectTaskDraft[];
}

export interface LocalProjectTaskDraft {
  name: string;
  status?: "active" | "archived";
  billable?: boolean;
  budgetMs?: number;
  adjustmentMs?: number;
  /** Only `addProjectTask` reads it, so the slot stays unique. */
  pinnedSlot?: PinnedTaskSlot;
  pluginProperties?: Record<string, Record<string, string>>;
  commitAs?: TaskCommitAs;
  timeSyncTargets?: LocalTaskTimeSyncOverrides;
}

export interface LocalTeam {
  _id: string;
  name: string;
  slug: string;
  settings: TeamSettings;
}

/**
 * The running entry. Its counted time is `accumulatedDurationMs` plus the time since
 * `startedAt`. `entryId` links the saved entry it resumed, if any.
 */
export interface LocalTimer {
  _id: string;
  startedAt: number;
  localDate: string;
  workItemId?: string;
  projectId?: string;
  taskId?: string;
  note?: string;
  accumulatedDurationMs: number;
  entryId?: string;
  /**
   * The time sync key, when it is not `_id`: a Continue on today's entry
   * keeps that entry's key. See `entrySyncKey` in domain/time/timesheet-entry.ts.
   */
  syncKey?: string;
  /**
   * The other system's id for a running entry a time sync took from there
   * (#695). The entry it saves as keeps it, as `LocalTimesheetEntry`'s
   * `timeSyncRemoteId` says.
   */
  timeSyncRemoteId?: string;
}

/** What starting a running entry needs. It has no date: a running entry always starts today. */
export interface LocalTimerDraft {
  workItemId?: string;
  projectId?: string;
  taskId?: string;
  note?: string;
  accumulatedDurationMs?: number;
  entryId?: string;
  /** The time sync key of the entry it resumes. See `LocalTimer.syncKey`. */
  syncKey?: string;
  /** The other system's id of the running entry it is. See `LocalTimer.timeSyncRemoteId`. */
  timeSyncRemoteId?: string;
}

/**
 * An entry as it was last committed: the copy the external timesheet holds.
 * See docs/specs/2026-10-15-commit-week-design.md.
 */
export interface LocalTimesheetEntryCommit {
  /** When the copy was saved. */
  at: number;
  localDate: string;
  projectId?: string;
  taskId?: string;
  note?: string;
  durationMs: number;
  /**
   * Set when the user marked the entry as not committed because the external
   * timesheet changed since. The copy still finds the external entry, but the
   * entry shows as updated until the next commit saves a fresh copy.
   */
  stale?: true;
  /**
   * The commit acknowledged local time (#481): the entry was on a Local only
   * task or project, so the external timesheet holds nothing for this copy.
   */
  local?: true;
}

/**
 * A committed entry the user deleted since. It stays until the deletion is
 * committed, so the external timesheet can delete its copy too.
 */
export interface LocalTimesheetTombstone {
  entryId: string;
  commit: LocalTimesheetEntryCommit;
}

/**
 * A submitted week: its entries are read-only, for agents too, until the user
 * reopens it. See docs/specs/2026-10-15-commit-week-design.md.
 */
export interface LocalLockedWeek {
  /** The week's Monday, `YYYY-MM-DD`. */
  weekOf: string;
  /** When the week was submitted. */
  lockedAt: number;
}

export interface LocalTimesheetEntry {
  _id: string;
  localDate: string;
  workItemId?: string;
  projectId?: string;
  taskId?: string;
  label: string;
  note?: string;
  /**
   * The entry's time, rounded by its rule: what every list, total, commit
   * and sync reads. See domain/time/time-rounding.ts.
   */
  durationMs: number;
  /**
   * The time as it was counted or typed, to the millisecond, when rounding
   * changed it. Missing means `durationMs` is exact. Never shown: a rule
   * change re-rounds from it, and Continue counts on from it.
   */
  exactDurationMs?: number;
  /**
   * The entry's last time was typed or came from outside Ajour's timer,
   * such as an agent, an import or a time sync, so Round typed hours too
   * decides whether it rounds.
   */
  durationTyped?: true;
  sourceBlockIds: string[];
  /**
   * When the entry was saved, such as from a running entry. The Day view
   * orders entries by it. Unrelated to `commit`.
   */
  committedAt: number;
  /**
   * When Stop or an edit last saved the entry. `committedAt` keeps the first
   * save, which holds the entry's place in the Day view, so this is the
   * latest use of its task. See domain/projects/recent-tasks.ts.
   */
  usedAt?: number;
  /** The entry as it was last committed. Undefined until its first commit. */
  commit?: LocalTimesheetEntryCommit;
  /**
   * The time sync key, when it is not `_id`. An entry saved from a running
   * entry keeps the running entry's key, so the other system sees a stop,
   * not a delete and a new entry. It never changes after that. See
   * `entrySyncKey` in domain/time/timesheet-entry.ts.
   */
  syncKey?: string;
  /**
   * The other system's id for an entry a time sync took from there (#694),
   * or saved from a running entry it took there (#695).
   * It outlives the synced copy, so turning Time entries off and on updates
   * that entry instead of adding another. Its project belongs to one
   * connection, so one id is enough.
   */
  timeSyncRemoteId?: string;
}

export interface LocalTimesheetImportDraft {
  _id: string;
  localDate: string;
  projectName: string;
  taskName: string;
  note?: string;
  durationMs: number;
  potentialConflict: boolean;
  conflictEntryIds: string[];
  importedAt: number;
  /** Why the row waits: its project source archived the project or task. */
  refusal?: string;
}

/**
 * What the user decided about one calendar event occurrence (ADR 0005). Ajour
 * keeps no title or time span here: the occurrence key and its day are enough
 * to hide it on the next fetch.
 */
export interface LocalCalendarDecision {
  _id: string;
  pluginId: string;
  connectionId: string;
  /** `calendarOccurrenceKey` of the event: its id and start. */
  occurrenceKey: string;
  /** The occurrence's day, which retention counts from. */
  localDate: string;
  decision: "added" | "dismissed";
  /** The entry an added occurrence became. Deleting it suggests the event again. */
  entryId?: string;
  decidedAt: number;
}

/**
 * An event rule: what Ajour remembers about one recurring calendar event. The
 * UI says "remembered meeting" and "hidden meeting", never rule.
 */
export interface LocalCalendarEventRule {
  _id: string;
  pluginId: string;
  connectionId: string;
  seriesId: string;
  /** The event's title when the rule was made, so Settings can name it. */
  label: string;
  action: "assign" | "hide";
  projectId?: string;
  taskId?: string;
  createdAt: number;
}

/** Which calendar events the Time view suggests, and how often it refreshes. */
export interface CalendarSuggestionSettings {
  hideAllDay: boolean;
  hideDeclined: boolean;
  /** Events marked free, such as reminders. */
  hideFree: boolean;
  /** Events the user has not answered. Unknown replies are not hidden. */
  hideUnanswered: boolean;
  /** Shorter events are hidden. 0 hides none. */
  minimumMinutes: number;
  refreshMinutes: number;
}

/** Which way an entry's time rounds. Off keeps it to the second. */
export type TimeRoundingMode = "off" | "nearest" | "up" | "down";

/** How an entry's time rounds: the step first, then the minimum. See GLOSSARY.md, Rounding. */
export interface TimeRoundingRule {
  mode: TimeRoundingMode;
  /** 1, 5, 10 or 15. */
  stepMinutes: number;
  /** 0, 5, 10, 15, 30 or 60. 0 is no minimum. */
  minimumMinutes: number;
}

/** The user's rounding: the rule, and whether typed hours follow it. */
export interface TimeRoundingSettings extends TimeRoundingRule {
  /**
   * Hours typed in an entry, and those from agents, imports, calendar
   * suggestions and time sync, round too. Off, they stay as given.
   */
  roundTypedHours: boolean;
}

/** The Backlog page's ordering, which the sidebar shares. */
export type BacklogSortMode =
  | "custom"
  | "priority_asc"
  | "priority_desc"
  | "created"
  | "remaining"
  | "title";

export type ThemeMode = "system" | "dark" | "light";
export type UpdateTrack = "stable" | "nightly";
export type WeeklyTimeViewStyle = "grid" | "days";
/** The Time page's view: one day, or the week as a Grid or Days columns. */
export type TimeView = "day" | "week";

export interface WeeklyCapacityTargets {
  monday: number;
  tuesday: number;
  wednesday: number;
  thursday: number;
  friday: number;
  saturday: number;
  sunday: number;
}

/** What closing or settling a parent does with its open subitems. */
export type CloseParentSubitems = "ask" | "include" | "leave";

export interface UserPreferences {
  themeMode: ThemeMode;
  updateTrack: UpdateTrack;
  projectDataShapeId: string;
  weeklyTimeViewStyle: WeeklyTimeViewStyle;
  /** The view the user last picked. A Time link without a view opens it. Default "day". */
  timeView?: TimeView;
  weeklyCapacityTargets: WeeklyCapacityTargets;
  /** Hide zero-capacity days in the Time page's day strip and Week layouts. */
  hideNonWorkingDays?: boolean;
  warnWhenOverCapacity: boolean;
  warnWhenSubmittingUnderCapacity: boolean;
  changesEndSnoozeEarly?: boolean;
  closeParentSubitems: CloseParentSubitems;
  /** Ask before a link in a description or its frontmatter opens. Default true. */
  askBeforeOpeningDescriptionLinks?: boolean;
  /** How far the week may run ahead of or behind its targets before an agent asks. Default 20. */
  paceTolerancePercent?: number;
  /**
   * Whose project names the Commit page's lines show: "ajour" or a plugin ID.
   * Undefined, or a plugin that is not active, shows Ajour's names.
   */
  commitLinesNameSource?: string;
  calendarSuggestions?: CalendarSuggestionSettings;
  /** How entries' time rounds. Missing is the nearest minute. See domain/time/time-rounding.ts. */
  timeRounding?: TimeRoundingSettings;
}

/** One step of the user's workflow. The workflow's order is the array order. */
export interface LocalWorkflowState {
  _id: string;
  name: string;
  color: string;
  /** Moving an item into a done state closes it: it becomes archived. */
  done?: boolean;
  createdAt: number;
}

/**
 * Maps one source state to a workflow state. A mapping without a source
 * project applies to every source project of the connection that has none of
 * its own.
 */
export interface LocalWorkflowStateMapping {
  source: BacklogSource;
  connectionId: string;
  sourceProjectName?: string;
  sourceStatusKey: string;
  /** The source state as the tool names it, which a write sends back. */
  sourceStatusLabel?: string;
  workflowStateId: string | null;
}

/** What moving a synced item into a workflow state writes to its source. */
export type LocalWorkflowStateWrite =
  | { kind: "state"; sourceStatusLabel: string }
  | { kind: "ask" }
  | { kind: "none" };

/**
 * The write for one workflow state of a source project, or of every source
 * project of the connection when `sourceProjectName` is missing. Without a
 * rule, a move writes the first source state mapped to the workflow state.
 */
export interface LocalWorkflowStateWriteRule {
  source: BacklogSource;
  connectionId: string;
  sourceProjectName?: string;
  workflowStateId: string;
  write: LocalWorkflowStateWrite;
}

export interface LocalWorkItem {
  _id: string;
  title: string;
  /**
   * Active items are on the user's plate. Settled items wait on someone else
   * (synced items only). Archived items are done. See GLOSSARY.md.
   */
  status: "active" | "settled" | "archived";
  source: "manual" | BacklogSource;
  sourceId?: string;
  sourceConnectionId?: string;
  sourceConnectionLabel?: string;
  /** When the source snapshot applied to this item was fetched. */
  sourceSyncedAt?: number;
  /** Link to the item in its source tool, when the plugin provides one. `sourceId` is an opaque identity, not a URL. */
  sourceUrl?: string;
  /**
   * The item's id as its source tool shows it, such as "1234", "PAY-12" or
   * "acme/api#12": the plugin's `externalId`. Items synced before it was
   * kept get it at their next sync.
   */
  sourceExternalId?: string;
  sourceProjectName?: string;
  sourceWorkItemType?: string;
  /** A manual subitem's parent. Ajour derives the depth from the links. */
  parentWorkItemId?: string;
  /** A synced subitem's parent, by source id within its source and connection. */
  parentSourceId?: string;
  /** Ajour's level. A synced item follows its source value until the user sets one. */
  priority?: PriorityLevel;
  /** The level the source reports. The plugin maps its own values to levels. */
  importedPriority?: PriorityLevel;
  workflowStateId?: string;
  importedWorkflowStateId?: string;
  sourceStatusKey?: string;
  sourceStatusLabel?: string;
  projectId?: string;
  taskId?: string;
  inheritsParentMapping?: boolean;
  /** Markdown that explains the item. A synced item's comes from its source tool. */
  description?: string;
  originalEstimateHours?: number;
  remainingEstimateHours?: number;
  remainingEstimateOverrunHours?: number;
  completedEstimateHours?: number;
  estimateSync?: LocalWorkItemEstimateSyncState;
  descriptionSync?: LocalWorkItemDescriptionSync;
  keepWhenMissingFromSync?: boolean;
  archivedByMissingSync?: boolean;
  /**
   * Hides the item from the sidebar until this time. Once the time has passed,
   * the item is returned until the user opens it or ends the snooze.
   */
  snoozedUntil?: number;
  /** Set when a sync brings a settled item back. Cleared when the user opens it. */
  returnedAt?: number;
  /**
   * Set when a comment brought the item back, with the same `at` as
   * `returnedAt`, so its notice can name the person. Never the comment text.
   */
  returnedByComment?: { author: string; at: number };
  /**
   * When the user pinned the item to the top of the sidebar list. Local: a
   * sync keeps it and never writes it to the source.
   */
  pinnedAt?: number;
  settledAt?: number;
  /**
   * Which settle the item is in: new at each settle, kept when a settled item
   * is archived, cleared when the item is active again. A comment queued with
   * a settle goes only while its item is still in that settle.
   */
  settleId?: string;
  /**
   * The parent whose settle or close carried this subitem along, so they come
   * back together.
   */
  settledWithParentId?: string;
  /** The workflow state the item had before it moved into a done state. */
  workflowStateIdBeforeClose?: string;
  /** The source state key when the item was archived, to notice a reopen in the source. */
  archivedSourceStatusKey?: string;
  /** The source state key when the item was settled, to notice changes made in the source since. */
  settledSourceStatusKey?: string;
  /** The imported priority when the item was settled, to notice changes made in the source since. */
  settledImportedPriority?: PriorityLevel;
  /**
   * Who the source assigns the item to, from a plugin with `connector.assign`:
   * null when no one has it, absent when the plugin doesn't say. The id is
   * the plugin's own. See ADR 0017.
   */
  assignee?: BacklogPerson | null;
  /**
   * The item's other assignees, from a tracker that assigns several people
   * (#1082): `assignee` is the one Ajour shows and a settle replaces, and
   * these stay. Absent when there are none, or the plugin doesn't say.
   */
  otherAssignees?: BacklogPerson[];
  /**
   * The assignee's id when the item was settled, or null when it had none, to
   * notice a reassignment in the source since. Absent when the settle didn't
   * know the assignee, which then never returns the item.
   */
  settledAssigneeId?: string | null;
  /**
   * The item's labels in its source (GitHub labels, Azure DevOps tags), from
   * a plugin with `connector.labels`: empty when it has none, absent when
   * the plugin doesn't say. They always follow the source.
   */
  labels?: BacklogLabel[];
  /**
   * The source ids of the items that block this one in its source (Azure
   * DevOps Predecessor links, GitHub issue dependencies), in the same
   * connection, from a plugin with `connector.blockers`: empty when nothing
   * blocks it, absent when the plugin never said. They follow the source; a
   * sync that didn't read them keeps them. The process reading turns them
   * into blocking order (#1080).
   */
  blockedBy?: string[];
  /**
   * A settle's change waiting to be written to the source tool. It is sent when
   * the Undo toast closes, or at the next launch. See ADR 0001.
   */
  pendingSourceWrite?: LocalPendingSourceWrite;
  /**
   * The `sourceWriteGeneration` the source's last write of this item
   * brought. A sync that started at a lower one may have read the item
   * before the write, so its answer keeps the values the write set, as a
   * pending write's are kept.
   */
  landedSourceWriteGeneration?: number;
  createdAt: number;
  archivedAt?: number;
}

/**
 * How settling applies a fixed change to the items of one source project,
 * without the settle dialog. Only Apply rules are stored: Ask is the default.
 */
export interface LocalSettleRule {
  source: string;
  connectionId: string;
  sourceProjectName: string;
  state?: { name: string; done: boolean };
  priority?: PriorityLevel;
}

export type LocalWorkItemMoveSnapshot = Pick<
  LocalWorkItem,
  | "status"
  | "workflowStateId"
  | "workflowStateIdBeforeClose"
  | "archivedAt"
  | "archivedByMissingSync"
  | "archivedSourceStatusKey"
  | "settledAt"
  | "settleId"
  | "settledWithParentId"
  | "settledSourceStatusKey"
  | "settledImportedPriority"
  | "settledAssigneeId"
  | "returnedAt"
  | "snoozedUntil"
>;

/** Only the fields the settle changed. */
export interface LocalPendingSourceWrite {
  readyAt?: number;
  state?: string;
  priority?: PriorityLevel;
  /**
   * The person a settle assigns the item to, or null to unassign it. Only its
   * id is sent; the name shows in Sync review.
   */
  assignee?: BacklogPerson | null;
  /**
   * The item's new title, written by a plugin with `connector.title.write`.
   * Only an agent's title edit writes one (#1094); the user's stay local.
   */
  title?: string;
  /**
   * Labels a settle's hand-back adds and removes by name, written by a
   * plugin with `connector.labels.write` (#1082). The item's other labels
   * stay as the source has them.
   */
  addLabels?: string[];
  removeLabels?: string[];
  /**
   * Blockers an agent links and unlinks by source id, in the same
   * connection, written by a plugin with `connector.blockers.write`
   * (#1093). The item's other links stay as the source has them.
   */
  addBlockedBy?: string[];
  removeBlockedBy?: string[];
  /**
   * When the connection refused the write because editing work items was
   * off. A held write stays, with the item as the user left it, and goes
   * only once the user approves it in Sync review.
   */
  heldAt?: number;
  /**
   * The id of the reply that goes first (#1083): Reply and hand back posts
   * its reply, then the hand-back. The write waits until the reply lands,
   * and doesn't go when it can't (ADR 0008).
   */
  afterReply?: string;
  /**
   * The settle whose hand-back this held write is, once its reply landed on
   * its own from Sync review (#1083). When that settle ends before the user
   * sends the write, the write is dropped, not sent.
   */
  handBackOf?: string;
  /**
   * The level of a request the queue sent for this item and the source has
   * not answered yet. The source may already have it, so a level back at the
   * source's still needs a write. The writes that replace this one keep it
   * until the source answers or the queue sends again. It is stored, so a
   * request on its way when Ajour quit still counts at the next launch.
   */
  priorityInFlight?: PriorityLevel;
  /**
   * The title of a request the queue sent for this item and the source has
   * not answered yet, kept like `priorityInFlight`: a title back at the
   * source's still needs a write while it may land.
   */
  titleInFlight?: string;
  /** The item's source values before the settle, put back if the write fails. */
  previous: {
    sourceStatusKey?: string;
    sourceStatusLabel?: string;
    importedPriority?: PriorityLevel;
    priority?: PriorityLevel;
    /** The item's assignee, put back when a write that assigns fails. */
    assignee?: BacklogPerson | null;
    /** The item's other assignees (#1082), put back with it. */
    otherAssignees?: BacklogPerson[];
    /** The item's title, put back when a write that renames it fails. */
    title?: string;
    /** The item's labels, put back when a write that changes them fails. */
    labels?: BacklogLabel[];
    /** The item's blockers, put back when a write that changes them fails. */
    blockedBy?: string[];
    /** Set by a move, which a failed write undoes. */
    workflowStateId?: string;
    importedWorkflowStateId?: string;
    /** A drag's changed order. Restore it only while that order is unchanged. */
    workItemOrder?: { before: string[]; after: string[] };
    carriedChildren?: Array<{
      id: string;
      before: LocalWorkItemMoveSnapshot;
      after: LocalWorkItemMoveSnapshot;
    }>;
    lifecycle?: Pick<
      LocalWorkItem,
      | "status"
      | "settledAt"
      | "settleId"
      | "archivedAt"
      | "archivedByMissingSync"
      | "archivedSourceStatusKey"
      | "settledSourceStatusKey"
      | "settledImportedPriority"
      | "settledAssigneeId"
      | "workflowStateIdBeforeClose"
      | "settledWithParentId"
      | "returnedAt"
      | "snoozedUntil"
    >;
  };
}

export type PersistedLocalWorkItem = Omit<
  LocalWorkItem,
  | "status"
  | "archivedAt"
  | "priority"
  | "importedPriority"
  | "settledImportedPriority"
  | "pendingSourceWrite"
> & {
  /** Any whole number before priority had levels. */
  priority?: number;
  /** A raw source value before plugins sent levels. */
  importedPriority?: number;
  settledImportedPriority?: number;
  pendingSourceWrite?: Omit<
    LocalPendingSourceWrite,
    "priority" | "previous"
  > & {
    priority?: number;
    previous: Omit<
      LocalPendingSourceWrite["previous"],
      "priority" | "importedPriority"
    > & {
      priority?: number;
      importedPriority?: number;
    };
  };
  status?: LocalWorkItem["status"] | "open" | "done";
  archivedAt?: number;
  completedAt?: number;
  /** The depth, stored before Ajour derived it from the parent links. */
  hierarchyLevel?: unknown;
  /** Workflow states were called backlog statuses before. */
  backlogStatusId?: string;
  importedBacklogStatusId?: string;
  /** The description was called the note before. */
  note?: string;
};

export interface LocalWorkItemDraft {
  title: string;
  description?: string;
  projectId?: string;
  taskId?: string;
  inheritsParentMapping?: boolean;
  parentWorkItemId?: string;
  priority?: PriorityLevel;
  workflowStateId?: string;
  originalEstimateHours?: number;
  remainingEstimateHours?: number;
  completedEstimateHours?: number;
}

export interface ImportedBrowserDraft {
  _id: string;
  bucketKey: string;
  localDate: string;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  dominantDomain: string;
  dominantPathname: string;
  dominantTitle: string;
  dominantLabel: string;
  dominantSubtitle: string;
  dominantFingerprint: string;
  evidence: BucketEvidenceItem[];
  dismissed: boolean;
  status: ImportedDraftStatus;
  projectId?: string;
  note?: string;
  importedAt: number;
  source: "extension_bridge";
  confidence: number;
  isMixed: boolean;
  assignmentSource: AssignmentSource;
  explanation?: string;
  manuallyEdited: boolean;
}

export interface ExtensionBridgeStatus {
  available: boolean;
  paused: boolean;
  segmentCount?: number;
  lastReadAt?: number;
  lastError?: string;
}

export interface LocalAppState {
  user: {
    _id: string;
    name: string;
    email: string;
  };
  team?: LocalTeam;
  projects: LocalProject[];
  rules: RuleRecord[];
  segments: ActivitySegmentRecord[];
  dismissedSegmentIds: string[];
  editedBlocks: ActivityBlockRecord[];
  importedBrowserDrafts: ImportedBrowserDraft[];
  timers: LocalTimer[];
  timesheetEntries: LocalTimesheetEntry[];
  /** Committed entries deleted since. See `LocalTimesheetTombstone`. */
  timesheetTombstones: LocalTimesheetTombstone[];
  /** Submitted weeks, in week order. See `LocalLockedWeek`. */
  lockedWeeks: LocalLockedWeek[];
  timesheetImportDrafts: LocalTimesheetImportDraft[];
  /**
   * The Mondays of the weeks Ajour already asked to commit when they reached
   * their target. See `domain/time/week-target-prompt.ts`. Undo leaves it.
   */
  commitPromptedWeeks: string[];
  workItems: LocalWorkItem[];
  /**
   * How many item writes the source has taken: one more each time one
   * lands, never less, so a sync can tell the writes that landed after it
   * started without trusting the computer's clock. Absent means none.
   */
  sourceWriteGeneration?: number;
  pullRequests?: LocalPullRequest[];
  /**
   * Deck's draft reviews, one per pull request with comments in it. Kept
   * apart from the pull requests, so a sync that closes or drops one keeps
   * its draft. See `domain/deck/draft-review.ts`.
   */
  deckDraftReviews?: DeckDraftReview[];
  /**
   * The review policy (#986): the ordered rules that gate what the review
   * bot sends. Kept on this computer. See `domain/deck/review-policy.ts`.
   */
  deckReviewPolicy?: ReviewPolicyRule[];
  /** The repositories the review bot runs in (#987), kept on this computer. */
  deckReviewBots?: ReviewBotRepository[];
  /**
   * Deck's viewed marks, one entry per pull request with hunks marked
   * viewed, dropped once the pull request leaves the list. See
   * `domain/deck/viewed-marks.ts`.
   */
  deckViewedMarks?: DeckViewedMarks[];
  /**
   * Deck's sections, top to bottom (#1033); absent means the defaults, so
   * a reset stores nothing. See `domain/deck/deck-sections.ts`. Which ones
   * are folded stays per device, in `lib/deck-view.ts`.
   */
  deckSections?: DeckSectionDefinition[];
  /** Decisions about calendar event occurrences. See ADR 0005. */
  calendarDecisions?: LocalCalendarDecision[];
  /** Remembered and hidden meetings. */
  calendarEventRules?: LocalCalendarEventRule[];
  workflowStates: LocalWorkflowState[];
  workflowStateMappings: LocalWorkflowStateMapping[];
  workflowStateWriteRules: LocalWorkflowStateWriteRule[];
  backlogSortMode: BacklogSortMode;
  /** Apply rules by source project. A source project without one asks. */
  settleRules?: LocalSettleRule[];
  /** Sync state by team connection ID. */
  teamConnections?: Record<string, LocalTeamConnection>;
  /** What each project source connection keeps, by connection ID. */
  projectSources?: Record<string, LocalProjectSource>;
  /** What each time sync connection keeps, by connection ID. */
  timeSyncs?: Record<string, LocalTimeSync>;
  /**
   * The process profiles each backlog connection turns on, by connection
   * ID (ADR 0035). Absent for a connection with none on, which is how
   * every connection starts. See `domain/backlog/process-profiles.ts`.
   */
  processProfiles?: Record<string, ProcessSettings>;
  /**
   * The tree tops agents created in each backlog connection's tracker
   * through Ajour's MCP server, with the profile that created each, oldest
   * first, by connection ID (#1091). Full syncs send them with the spec
   * trees while their profile applies, so they stay. See
   * `domain/backlog/agent-created-items.ts`.
   */
  agentCreatedSourceIds?: AgentCreatedSourceIds;
  /**
   * Shared projects the last action changed while its Undo is open, so a team
   * sync in any window waits for them. The acting window clears it when the
   * Undo window closes; `until` covers a window that closes first.
   */
  teamPushHold?: { projectIds: string[]; until: number };
  capture: CaptureSettings;
  lastExtensionImportAt?: number;
  extensionBridgeStatus?: ExtensionBridgeStatus;
  userPreferences: UserPreferences;
  desktopBootstrapAppliedAt?: number;
  /**
   * Changes with every write. It is saved inside the state, so the state and
   * its revision always go together; see `writeState` in lib/local-store.ts.
   */
  revision?: string;
  updatedAt: number;
}

export interface TimelineMutationResult {
  blocks: ActivityBlockRecord[];
  browserDrafts: ImportedBrowserDraft[];
  trackedMs: number;
  committedMs: number;
  extensionBridgeStatus?: ExtensionBridgeStatus;
}

/**
 * Whether the source took a write of the item after a sync started at the
 * `sourceWriteGeneration` `sinceGeneration`, whose answer may then predate it.
 */
export function landedSince(
  item: Pick<LocalWorkItem, "landedSourceWriteGeneration">,
  sinceGeneration: number | undefined,
) {
  return (
    sinceGeneration !== undefined &&
    (item.landedSourceWriteGeneration ?? 0) > sinceGeneration
  );
}

/**
 * The items whose source values a sync keeps: those with a write waiting,
 * the subitems it carries, and, for a sync that started at the
 * `sourceWriteGeneration` `sinceGeneration`, those whose write the source
 * took since, which its answer may predate. With them go the items they
 * depend on: the parent whose settle carried one, at any depth, so a sync
 * archives no parent, as done or as missing, with a subitem it must keep.
 */
export function getPendingSourceWriteItemIds(
  state: Pick<LocalAppState, "workItems">,
  sinceGeneration?: number,
) {
  const ids = new Set<string>();
  const settledWithParentIds = new Map<string, string>();
  for (const item of state.workItems) {
    if (item.settledWithParentId) {
      settledWithParentIds.set(item._id, item.settledWithParentId);
    }
    if (landedSince(item, sinceGeneration)) ids.add(item._id);
    if (!item.pendingSourceWrite) continue;
    ids.add(item._id);
    for (const child of item.pendingSourceWrite.previous.carriedChildren ??
      []) {
      ids.add(child.id);
    }
  }
  // A Set visits what is added while it is iterated, so a parent's own
  // parent joins too.
  for (const id of ids) {
    const parentId = settledWithParentIds.get(id);
    if (parentId) ids.add(parentId);
  }
  return ids;
}

export function getWorkItemEstimateFieldState(
  workItem: LocalWorkItem,
  fieldKey: LocalWorkItemEstimateFieldKey,
) {
  return workItem.estimateSync?.[fieldKey];
}

/**
 * Whether a sync left something on the item for the user to resolve in Sync
 * review: an estimate's conflict or error, or a description's conflict.
 */
export function hasWorkItemSyncIssue(workItem: LocalWorkItem) {
  return (
    hasWorkItemEstimateSyncIssue(workItem) ||
    Boolean(workItem.descriptionSync?.conflict)
  );
}

export function hasWorkItemEstimateSyncIssue(workItem: LocalWorkItem) {
  return (
    [
      "originalEstimateHours",
      "remainingEstimateHours",
      "completedEstimateHours",
    ] as const
  ).some((fieldKey) => {
    const fieldState = getWorkItemEstimateFieldState(workItem, fieldKey);
    return Boolean(fieldState?.conflict || fieldState?.error);
  });
}

/** Whether a description link asks before it opens. On unless turned off. */
export function asksBeforeOpeningDescriptionLinks(
  preferences: Pick<UserPreferences, "askBeforeOpeningDescriptionLinks">,
) {
  return preferences.askBeforeOpeningDescriptionLinks !== false;
}

/**
 * Whether a time entry, the running entry or a backlog item points at the
 * task, so removing it would leave them on a task that no longer exists.
 */
export function isProjectTaskInUse(
  state: Pick<LocalAppState, "timesheetEntries" | "timers" | "workItems">,
  taskId: string,
  /** A backlog item whose own mapping the caller takes back with the task. */
  exceptWorkItemId?: string,
): boolean {
  return (
    state.timesheetEntries.some((entry) => entry.taskId === taskId) ||
    state.timers.some((timer) => timer.taskId === taskId) ||
    state.workItems.some(
      (item) => item.taskId === taskId && item._id !== exceptWorkItemId,
    )
  );
}

export function getLocalProjectDisplayName(
  project: Pick<LocalProject, "name" | "displayName">,
) {
  return project.displayName?.trim() || project.name;
}
