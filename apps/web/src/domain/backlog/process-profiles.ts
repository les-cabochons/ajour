import {
  backlogPersonSchema,
  normalizeSourceStatusKey,
  processProfileSchema,
  storedProcessProfileSchema,
  type BacklogPerson,
  type BacklogSourceItem,
  type BacklogSpecTrees,
  type PluginsOverview,
  type ProcessProfile,
  type ProcessStateBucket,
  type SpecTreeRule,
  type ProcessWith,
  type ProcessWithChange,
} from "@ajour/shared";
import { listTemplateSlots } from "@ajour/shared/agent-task-templates";
import type { HandoffLevel } from "@ajour/shared/handoff-templates";
import { sourceIdentityKey } from "@ajour/shared/source-identity";
import type {
  ProcessProfileCopy,
  ProcessSettings,
} from "@/domain/backlog/process-settings";
import {
  getWorkItemHierarchy,
  isSubitem,
  type WorkItemHierarchy,
} from "@/domain/backlog/work-item-hierarchy";
import type { AgentCreatedTop } from "@/domain/backlog/agent-created-items";
import { assignedAfterWrite } from "@/domain/backlog/assignees";
import type {
  LocalAppState,
  LocalWorkflowState,
  LocalWorkItem,
} from "@/domain/local-state";

export type { ProcessProfileCopy, ProcessSettings };

/**
 * The process profile module (ADR 0035, spec #1067). It is the one place
 * that answers what a turned-on process profile says about the backlog.
 * Everything here is pure: list, board, sidebar, peek, spec page and MCP
 * tools all ask `readProcess`, and never apply a profile's rules
 * themselves.
 *
 * It answers which profiles are on where, the user's copies of the
 * plugin's profiles included (#1089), and, from the stored items, which
 * items are specs, backlog items and subitems and each item's spec at any
 * depth (#1075), who has each item and how many items under a parent
 * wait on the user (#1079), each spec's Spec progress (#1078) and its
 * blocking order, Start / Then / Last (#1080). The later parts of the spec
 * (Needs you's reasons, With changes and create-as) extend the reading
 * `readProcess` returns.
 */

/** Starts every copy's id; a plugin's profile ids can't hold a colon. */
export const COPY_ID_PREFIX = "copy:";

export function isCopyId(profileId: string) {
  return profileId.startsWith(COPY_ID_PREFIX);
}

/** A record without a prototype, so any project name is a plain key. */
function emptyRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

/**
 * Label names compare without case, as both trackers compare them and as
 * the backlog's writes do (`labelKey`), so a rule's `ready-for-human`
 * reads an item's `Ready-For-Human`.
 */
function hasLabel(labels: readonly string[] | undefined, name: string) {
  const wanted = name.toLowerCase();
  return labels?.some((label) => label.toLowerCase() === wanted) ?? false;
}

/** Tracker ids compare without case: Azure DevOps writes them as typed. */
function sameAccount(left: string, right: string) {
  return left.toLowerCase() === right.toLowerCase();
}

/**
 * Who the item is assigned to, as a With rule reads it. An item assigned to
 * several people (#1082) is the user's when they are one of them, else an
 * agent's when an agent account is.
 */
function assigneeFactOf(
  item: LocalWorkItem,
  connection: ProcessConnection | undefined,
): ProcessAssigneeFact {
  const { assignee } = item;
  if (assignee === undefined) return "unknown";
  if (assignee === null) return "nobody";
  const people = [assignee, ...(item.otherAssignees ?? [])];
  const me = connection?.me;
  if (me !== undefined && people.some((person) => sameAccount(person.id, me))) {
    return "me";
  }
  if (
    people.some((person) =>
      connection?.settings?.agentAccounts?.some((account) =>
        sameAccount(account.id, person.id),
      ),
    )
  ) {
    return "agent";
  }
  return me === undefined ? "unknown" : "someoneElse";
}

/**
 * Done or dropped: by the profile's bucket for the item's source state,
 * else archived, as a sync archives an item its source calls done.
 */
/** Whether a bucket holds nothing more to do: done, or dropped. */
function isFinished(bucket: ProcessStateBucket | undefined) {
  return bucket === "done" || bucket === "dropped";
}

function isDoneUnder(profile: ProcessProfile, item: LocalWorkItem) {
  const bucket =
    item.sourceStatusLabel !== undefined
      ? profile.stateBuckets?.[item.sourceStatusLabel]
      : undefined;
  return bucket !== undefined ? isFinished(bucket) : item.status === "archived";
}

/** What a profile's With rules read of an item. */
function withFactsOf(
  profile: ProcessProfile,
  item: LocalWorkItem,
  connection: ProcessConnection | undefined,
): ProcessWithFacts {
  return {
    labels: (item.labels ?? []).map((label) => label.name),
    state: item.sourceStatusLabel ?? "",
    assignee: assigneeFactOf(item, connection),
    ...(item.sourceWorkItemType !== undefined
      ? { itemType: item.sourceWorkItemType }
      : {}),
    done: isDoneUnder(profile, item),
  };
}

/** A source project's own list, or undefined when it follows the connection's. */
export function projectOverride(
  settings: ProcessSettings | undefined,
  sourceProjectName: string,
): string[] | undefined {
  const projects = settings?.projects;
  return projects && Object.hasOwn(projects, sourceProjectName)
    ? projects[sourceProjectName]
    : undefined;
}

/** What one connection brings to the reading. */
export interface ProcessConnection {
  connectionId: string;
  /** The profiles the connection's plugin ships. */
  available: readonly ProcessProfile[];
  /** Undefined until the user turns a profile on: none is on at first. */
  settings?: ProcessSettings;
  /**
   * The user's own account, as the plugin's assignee id, from the
   * connection's last sync. Undefined while the plugin hasn't said: then an
   * item assigned to a person who isn't an agent account matches neither
   * `assignee: me` nor `assignee: someoneElse`.
   */
  me?: string;
  /** The user's own account as a person, to assign it in a hand-back. */
  viewer?: BacklogPerson;
  /** The plugin's name, such as "GitHub", for the reasons the user reads. */
  toolName?: string;
  /**
   * What the connection's plugin writes to its tracker. Undefined while the
   * plugin isn't loaded: then a hand-back that writes anything refuses.
   */
  writes?: ProcessWrites;
}

/** What a plugin writes to its tracker, from its manifest's flags. */
export interface ProcessWrites {
  /** A source state: `connector.settle`. */
  state: boolean;
  /** Labels added and removed: `connector.labels.write`. */
  labels: boolean;
  /** An assignee: `connector.assign`. */
  assignee: boolean;
}

/** What a hand-back writes to the tracker, only what would change. */
export interface ProcessHandBackChange {
  addLabels?: string[];
  removeLabels?: string[];
  /** Done by the profile's bucket for it: done or dropped. */
  state?: { name: string; done: boolean };
  /** The person to assign, or null to unassign the item. */
  assignee?: BacklogPerson | null;
}

/**
 * Settle's hand-back (#1082): the change to write, or why the item can't
 * be handed back, which the user reads while the settle itself stands.
 */
export type ProcessHandBack =
  | { kind: "handBack"; change: ProcessHandBackChange }
  | { kind: "refused"; reason: string };

/** Why an item in no spec can't be put with anyone. */
export const NO_SPEC_WITH_REFUSAL =
  "This item is in no spec, so no process profile says who has it.";

/**
 * What putting an item with agent, you or nobody writes (#1085), only what
 * would change, or why it can't be put there.
 */
export type ProcessWithWrite =
  | { kind: "write"; change: ProcessHandBackChange }
  | { kind: "refused"; reason: string };

/** What the settle itself changes, which a hand-back never overrides. */
export interface ProcessSettleChoice {
  state?: { name: string; done: boolean };
  assignee?: BacklogPerson | null;
  /**
   * The plugin's settle states, when loaded: whether a state the profile
   * doesn't bucket is done, as `planWithChange`'s `stateDone` reads it.
   */
  states?: readonly { name: string; done: boolean }[];
}

/** Where an item sits: its connection and its source project. */
export interface ProcessItemRef {
  sourceConnectionId?: string;
  sourceProjectName?: string;
}

/** A source state's bucket, and whether a project's own list gave it. */
export interface SourceStateBucket {
  bucket: ProcessStateBucket;
  projectOwn: boolean;
}

/** A spec and the profile that reads it. */
export interface ProcessSpec {
  spec: LocalWorkItem;
  /** The first profile on the spec's list whose spec rule matches it. */
  profile: ProcessProfile;
  /** The profile's name for the spec in the list, such as "Map". */
  label?: string;
}

/** Spec → Backlog item → Subitem. The UI never says ticket or task. */
export type ProcessLevel = "spec" | "item" | "subitem";

/** Who has an item in a spec, and what decided it (ADR 0033). */
export interface ProcessWithReading {
  with: ProcessWith;
  /** A live handoff on the item, else the profile's rules. */
  by: "handoff" | "rules";
  /**
   * With someone else: the person the item is assigned to, when that is
   * neither the user nor an agent account. The list names them.
   */
  person?: BacklogPerson;
}

/** How far along a spec is: a state bucket, never dropped. */
export type SpecProgressState = Exclude<ProcessStateBucket, "dropped">;

/**
 * A spec's Spec progress (#1078), from the state buckets of its backlog
 * items, beside the spec's own source state, which it never replaces.
 */
export interface SpecProgress {
  progress: SpecProgressState;
  /** The items done, out of `total`, the items that aren't dropped. */
  done: number;
  total: number;
  /**
   * Whether the spec's own source state sits in another bucket, such as a
   * Feature left in New while its items are in progress. A dropped spec
   * never disagrees.
   */
  disagrees: boolean;
  /**
   * The source state that would agree, the profile's first state in the
   * progress's bucket, for a one-click move. Nothing moves on its own.
   */
  moveTo?: string;
}

/**
 * Where an item stands in its spec's blocking order (#1080): Start can start
 * now, Last ends the longest wait, Then is every other item that waits.
 * Done and dropped items block nothing and stand apart.
 */
export type BlockingTier = "start" | "then" | "last" | "done";

/** One of the items that block an item, as Ajour can read it. */
export interface BlockerReading {
  /** The blocker's source id, in the blocked item's connection. */
  sourceId: string;
  /** The blocker among the backlog items. */
  item?: LocalWorkItem;
  /** The blocker as the last sync saw it, when it isn't a backlog item. */
  sourceItem?: BacklogSourceItem;
  /**
   * Whether it is done or dropped, so it holds nothing. Undefined when no
   * sync returned it: it might be open, so the item waits on it.
   */
  done: boolean | undefined;
}

/** An item's place in its spec's blocking order, among its siblings. */
export interface BlockingReading {
  tier: BlockingTier;
  /**
   * The steps of waiting before it can start: 0 for Start, one more than
   * its slowest open blocker among its siblings, at least 1 while any other
   * blocker is open or unknown. Undefined for a done item.
   */
  level?: number;
  /** Every blocker, done ones included, in the tracker's order. */
  blockers: BlockerReading[];
  /**
   * Whether it is in a cycle of open items that block each other, which
   * the tracker's links allow. Such items wait, after their other blockers.
   */
  cycle: boolean;
  /**
   * In a cycle, one of the items in it that this one waits on directly.
   * Undefined outside a cycle, and for an item that blocks only itself.
   */
  cycleWith?: LocalWorkItem;
}

/** A spec's backlog items by tier, each in blocking order. */
export interface BlockingOrder {
  start: LocalWorkItem[];
  then: LocalWorkItem[];
  last: LocalWorkItem[];
  done: LocalWorkItem[];
}

/** A tracker comment, as much as a reason needs. */
export interface NeedYouComment {
  body: string;
  /** ISO 8601. */
  createdAt: string;
}

/**
 * Why an item needs the user: a review it sits in, or what the agent asked
 * in its marked comment, and when.
 */
export type NeedYouReason =
  | { kind: "review" }
  | { kind: "asked"; text: string; at: string }
  /** The question of the handoff thread that waits on the user (#1088). */
  | { kind: "thread"; text: string };

/**
 * The question a handoff thread waiting on the user asks (#1088), and when
 * the thread began the turn that ended in this wait: a marked comment from
 * before then answers an earlier ask, never this one.
 */
export interface ThreadQuestion {
  text: string;
  /**
   * When the thread last went to working before its latest Needs you, else
   * its start, ms: the agent posts its marked comment before it stops.
   */
  since: number;
}

/**
 * What a hand off of an item takes from its process (#1088): its level,
 * the profile's prompt for that level, a spec's open items in blocking
 * order, and its spec's live thread, which a hand off of the item names.
 */
export interface ProcessHandoff {
  level: HandoffLevel;
  /** The profile's `handoffPrompts` entry for the level, when it has one. */
  prompt?: string;
  /** A spec's items that aren't done or dropped: Start, Then, Last. */
  openItems?: readonly LocalWorkItem[];
  /** For an item, its spec's thread while one works or waits on the user. */
  specThread?: { spec: LocalWorkItem; mark: "working" | "needs-you" };
}

export interface ProcessReading {
  /** Whether the connection turns any profile on, for any source project. */
  isOn(connectionId: string): boolean;
  /** The profiles on for an item's source project, in the user's order. */
  profilesFor(ref: ProcessItemRef): readonly ProcessProfile[];
  /**
   * The item's spec: itself when it is one, else its nearest ancestor that
   * is one. Undefined for an item outside every spec, and for every item
   * while no profile is on.
   */
  specOf(item: LocalWorkItem): ProcessSpec | undefined;
  /** Where the item sits in its spec's tree; undefined outside every spec. */
  levelOf(item: LocalWorkItem): ProcessLevel | undefined;
  /**
   * How far below its spec the item sits, through its parent links: 0 for
   * the spec, 1 for its children. Undefined outside every spec.
   */
  depthOf(item: LocalWorkItem): number | undefined;
  /**
   * Who has the item: a live handoff first (Working is the agent, Needs you
   * the user), then its spec's profile's With rules, else no one. A spec's
   * handoff marks only the spec. Undefined outside every spec.
   */
  withOf(item: LocalWorkItem): ProcessWithReading | undefined;
  /**
   * How many items under the item, at any depth, are with the user: a
   * parent's "n need you", and a spec's for its whole tree. The item's own
   * With doesn't count.
   */
  needYouCount(item: LocalWorkItem): number;
  /**
   * The items with the user, Needs you (#1081): open synced items in a
   * spec whose With is You, a spec included, in the order of the stored
   * items. An item leaves as soon as its With changes. Empty while no
   * profile is on.
   */
  needsYou(): readonly LocalWorkItem[];
  /**
   * Why an item needs the user: Review while it sits in a review state,
   * else the newest of `comments` that starts with its profile's reason
   * marker, the text after the marker as written, its spacing folded to
   * one line. Undefined for an item that doesn't need the user, and while
   * no marked comment is known: pass the comments the tracker returned,
   * fetched only for items with the user (ADR 0008).
   */
  reasonOf(
    item: LocalWorkItem,
    comments?: readonly NeedYouComment[],
    /**
     * The question its handoff thread asks (`threadQuestionOf`): the
     * reason, when a thread is why the item is with the user and no marked
     * comment written since the thread began the turn that ended in its
     * wait says why (#1088).
     */
    threadQuestion?: ThreadQuestion,
  ): NeedYouReason | undefined;
  /**
   * What a hand off of the item takes from its process (#1088); undefined
   * outside every spec.
   */
  handoffOf(item: LocalWorkItem): ProcessHandoff | undefined;
  /**
   * Whether `reasonOf` needs the item's comments: it needs the user, isn't
   * in review, and its profile has a reason marker. Only these are worth a
   * comment read; a marked comment comes before a thread's question.
   */
  reasonNeedsComments(item: LocalWorkItem): boolean;
  /**
   * A spec's Spec progress; undefined for an item that isn't a spec and for
   * a spec with no backlog items.
   */
  specProgressOf(spec: LocalWorkItem): SpecProgress | undefined;
  /**
   * The bucket of a source state where an item sits: the first profile on
   * its source project's list that names the state. `projectOwn` says the
   * list is the project's own override rather than the connection's.
   * Settings › Workflow fills only unmapped states with it.
   */
  stateBucketOf(
    ref: ProcessItemRef,
    sourceState: string,
  ): SourceStateBucket | undefined;
  /**
   * What Settle hands back to the agent (#1082): for an item with the user,
   * its spec's profile's agent change, keeping the settle's own state and
   * assignee. Refused, with a reason, when the plugin can't write what it
   * needs, when Ajour can't name the assignee, or when the profile's rules
   * wouldn't then put the item with an agent. Undefined, and Settle as
   * before, for an item that isn't with the user, outside every spec, or
   * whose profile declares no With changes.
   */
  handBackOf(
    item: LocalWorkItem,
    settle?: ProcessSettleChoice,
  ): ProcessHandBack | undefined;
  /**
   * What to write to the tracker to put the item with `target` (#1085):
   * its spec's profile's change for it, only what would change. Refused,
   * with a reason, for an item in no spec, a profile with no such change,
   * a plugin that can't write what it needs, an assignee Ajour can't name,
   * or when the profile's rules wouldn't then put the item with `target`.
   * Settle's hand-back is the agent change, with the settle laid over it.
   */
  withChangeOf(
    item: LocalWorkItem,
    target: ProcessWithTarget,
    settle?: ProcessSettleChoice,
  ): ProcessWithWrite;
  /**
   * An item's place in blocking order among its siblings, the items with
   * the same parent in its spec: a spec's items among themselves, each
   * item's subitems among themselves. Undefined for a spec, and outside
   * every spec.
   */
  blockingOf(item: LocalWorkItem): BlockingReading | undefined;
  /**
   * A spec's backlog items (its children) as Start / Then / Last and done,
   * each tier by level, then in the order of the stored items. Undefined
   * for an item that isn't a spec. Items gone from the sync are left out.
   */
  blockingOrderOf(spec: LocalWorkItem): BlockingOrder | undefined;
  /**
   * An item's subitems in its spec in blocking order: Start, Then by level,
   * Last, then the done ones, ties in the order of the stored items. Empty
   * for a spec (see blockingOrderOf) and outside every spec. A spec inside
   * the spec heads its own order and is not among them.
   */
  subitemsInOrderOf(item: LocalWorkItem): readonly LocalWorkItem[];
  /**
   * What an agent's create writes (#1091): the profile's "create as" type
   * and labels for the new item's level, with the With change laid over
   * them. A spec follows the first profile on its source project's list,
   * or the one `process` names; a child is its parent's level plus one in
   * its parent's spec, and an issue at the top of a tree is the spec of a
   * child created under it; an item at the top follows the first profile's
   * items. Refused, with a reason, for a spec its profile wouldn't read as
   * one, a With its rules wouldn't give the new item, an assignee Ajour
   * can't name, or, with no profile, a spec, `with`, or an item without
   * `type`.
   */
  createPlanOf(request: ProcessCreateRequest): ProcessCreatePlan;
  /**
   * Whether the item is the user's own work, as Backlog's everyday
   * groupings list it (#1154). With a profile on, a spec's whole tree joins
   * Backlog whoever has its items (ADR 0036); those groupings keep to the
   * items assigned to the user or With them, and Group: Spec shows the
   * rest. True for a manual item, for an item of a connection with no
   * profile on, and whenever Ajour can't tell: the connection hasn't said
   * who the user is, or the plugin doesn't send the assignee.
   */
  isUsers(item: LocalWorkItem): boolean;
}

/** What an agent asks to create (#1091). */
export interface ProcessCreateRequest {
  /** A spec (`create_spec`), or an item (`create_work_item`). */
  as: "spec" | "item";
  /** Its connection and source project: the parent's for a child. */
  where: ProcessItemRef;
  /** The item it goes under, for a child. */
  parent?: LocalWorkItem;
  /** A profile's name or id, for a spec that follows another than the first. */
  process?: string;
  /** Who has it once created, by the profile's With change. */
  with?: ProcessWithTarget;
  /** The tracker's item type, in place of the profile's. */
  type?: string;
}

/** What to create, or why Ajour won't. Only the keys that apply are set. */
export type ProcessCreatePlan =
  | {
      kind: "create";
      /** The profile that decided it; absent with no profile on. */
      profile?: ProcessProfile;
      /** Its level in its spec; absent for an item outside every spec. */
      level?: ProcessLevel;
      itemType?: string;
      labels: string[];
      assignee?: BacklogPerson;
      state?: string;
    }
  | { kind: "refused"; reason: string };

/** "a Bug", "an Epic". */
function withArticle(noun: string) {
  return `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;
}

/**
 * Why the profile wouldn't read a new spec with this type and these labels
 * as a spec, or undefined when it would. A tree top is one once it has a
 * child, which the agent creates next.
 */
function specRuleRefusal(
  profile: ProcessProfile,
  itemType: string | undefined,
  labels: readonly string[],
) {
  const { itemTypes, labels: specLabels } = profile.spec;
  const another = "Leave out type, or name another process.";
  if (itemTypes && (itemType === undefined || !itemTypes.includes(itemType))) {
    return `${profile.name} reads a spec from its type (${itemTypes.join(", ")}), so ${itemType === undefined ? "an item without a type" : withArticle(itemType)} wouldn't be a spec. ${another}`;
  }
  if (specLabels && !labels.some((label) => hasLabel(specLabels, label))) {
    return `${profile.name} reads a spec from its label (${specLabels.join(", ")}), which the new item wouldn't have. Name another process.`;
  }
  return undefined;
}

const NONE: readonly ProcessProfile[] = [];
const NO_ITEMS: readonly LocalWorkItem[] = [];

function copiesOf(settings: ProcessSettings | undefined) {
  return (settings?.copies ?? []).map((copy) => copy.profile);
}

/**
 * Whether a profile's spec rule matches an item: its source type, one of
 * its labels, or the top of a tree with children in Backlog. An item with a
 * parent link is never the top, even when its parent isn't in Backlog.
 */
function matchesSpecRule(
  profile: ProcessProfile,
  item: LocalWorkItem,
  hierarchy: WorkItemHierarchy,
) {
  const { itemTypes, labels, treeTop } = profile.spec;
  if (itemTypes) {
    return (
      item.sourceWorkItemType !== undefined &&
      itemTypes.includes(item.sourceWorkItemType)
    );
  }
  if (labels) {
    return (item.labels ?? []).some((label) => hasLabel(labels, label.name));
  }
  return (
    treeTop === true &&
    !isSubitem(item) &&
    hierarchy.subitemsOf(item).length > 0
  );
}

/**
 * A level by depth below the spec: its children are items, deeper ones
 * subitems. A level that lists types and leaves out the item's hands it to
 * the other level when that one lists it.
 */
function levelAtDepth(
  profile: ProcessProfile,
  item: LocalWorkItem,
  depth: number,
): ProcessLevel {
  const { itemTypes, subitemTypes } = profile.levels ?? {};
  const type = item.sourceWorkItemType;
  const lists = (types: readonly string[] | undefined) =>
    type !== undefined && types !== undefined && types.includes(type);
  const leavesOut = (types: readonly string[] | undefined) =>
    types !== undefined && (type === undefined || !types.includes(type));
  if (depth === 1) {
    return leavesOut(itemTypes) && lists(subitemTypes) ? "subitem" : "item";
  }
  return leavesOut(subitemTypes) && lists(itemTypes) ? "item" : "subitem";
}

/** Each profile's state buckets by normalized source state, read once. */
const bucketsByKey = new WeakMap<
  ProcessProfile,
  ReadonlyMap<string, ProcessStateBucket>
>();

/** The bucket a profile names for a source state, whatever its case. */
export function namedStateBucket(
  profile: ProcessProfile,
  sourceState: string | undefined,
): ProcessStateBucket | undefined {
  if (!sourceState || !profile.stateBuckets) return undefined;
  let byKey = bucketsByKey.get(profile);
  if (!byKey) {
    const map = new Map<string, ProcessStateBucket>();
    for (const [name, bucket] of Object.entries(profile.stateBuckets)) {
      const key = normalizeSourceStatusKey(name);
      if (!map.has(key)) map.set(key, bucket);
    }
    bucketsByKey.set(profile, map);
    byKey = map;
  }
  return byKey.get(normalizeSourceStatusKey(sourceState));
}

/** The profile's first source state in a bucket, in the order it names them. */
function firstStateIn(profile: ProcessProfile, bucket: ProcessStateBucket) {
  return Object.entries(profile.stateBuckets ?? {}).find(
    ([, named]) => named === bucket,
  )?.[0];
}

/**
 * Where Spec progress lands from its items' buckets (dropped ones left
 * out): not started while none has started, done when all are done, in
 * review when every remaining one is in review, else in progress.
 */
function progressFrom(buckets: readonly ProcessStateBucket[]) {
  const counted = buckets.filter((bucket) => bucket !== "dropped");
  const done = counted.filter((bucket) => bucket === "done").length;
  const remaining = counted.filter((bucket) => bucket !== "done");
  const progress: SpecProgressState =
    remaining.length === 0
      ? "done"
      : counted.every((bucket) => bucket === "notStarted")
        ? "notStarted"
        : remaining.every((bucket) => bucket === "inReview")
          ? "inReview"
          : "inProgress";
  return { progress, done, total: counted.length };
}

/**
 * The tracker slots a hand off fills, and whether the item has what each
 * names: `{{item.url}}` its link, `{{item.key}}` its key, and
 * `{{item.parent.key}}` its parent's key. A local item has no link or key
 * of its own, and a hand off sends its parent's tracker key alone.
 */
const TRACKER_SLOTS: Record<
  string,
  (item: LocalWorkItem, parent: LocalWorkItem | undefined) => boolean
> = {
  "item.url": (item) =>
    item.source !== "manual" && Boolean(item.sourceUrl?.trim()),
  "item.key": (item) =>
    item.source !== "manual" && Boolean(item.sourceExternalId?.trim()),
  "item.parent.key": (_, parent) => Boolean(parent?.sourceExternalId?.trim()),
};

/**
 * The profile's prompt, when a hand off of the item fills every tracker
 * slot it uses: `/implement {{item.url}}` names nothing for an item with
 * a key but no link, or a local subitem, and `{{item.parent.key}}` nothing
 * for a subitem whose parent has no key, which keep the Item prompt.
 */
function fillablePrompt(
  prompt: string | undefined,
  item: LocalWorkItem,
  parentOf: (item: LocalWorkItem) => LocalWorkItem | undefined,
): string | undefined {
  if (!prompt) return undefined;
  const fills = listTemplateSlots(prompt).every(
    (slot) =>
      !(slot in TRACKER_SLOTS) ||
      TRACKER_SLOTS[slot]!(
        item,
        slot === "item.parent.key" ? parentOf(item) : undefined,
      ),
  );
  return fills ? prompt : undefined;
}

export function readProcess(input: {
  connections: readonly ProcessConnection[];
  /** The stored backlog items specs and levels are read from. */
  items?: readonly LocalWorkItem[];
  /**
   * Each item's live handoff mark by work item id, as `getHandoffMarks`
   * reads them.
   * The type is spelled out: handoffs.ts reaches local-state, which reads
   * this module.
   */
  handoffs?: ReadonlyMap<string, "working" | "needs-you">;
  /**
   * The workflow, for a source state no profile names, read by the
   * workflow state the source state maps to, else the item's own: an item
   * in a done state (or, without a mapping, closed) is done, one in a later
   * open state than the first is in progress, and any other not started.
   */
  workflowStates?: readonly LocalWorkflowState[];
  /**
   * The source items, as the last syncs saw them: a blocker that isn't a
   * backlog item is read from them, else Ajour can't tell it is done.
   */
  sourceItems?: readonly BacklogSourceItem[];
}): ProcessReading {
  const connections = new Map(
    input.connections.map((connection) => [
      connection.connectionId,
      connection,
    ]),
  );
  const resolved = new Map<string, readonly ProcessProfile[]>();

  function profilesFor({
    sourceConnectionId,
    sourceProjectName,
  }: ProcessItemRef) {
    const connection = sourceConnectionId
      ? connections.get(sourceConnectionId)
      : undefined;
    if (!connection?.settings) return NONE;
    const key = `${sourceConnectionId}\u0000${sourceProjectName ?? ""}`;
    const cached = resolved.get(key);
    if (cached) return cached;
    const { settings } = connection;
    const ids =
      (sourceProjectName !== undefined
        ? projectOverride(settings, sourceProjectName)
        : undefined) ?? settings.profileIds;
    const byId = new Map(
      [...connection.available, ...copiesOf(settings)].map((entry) => [
        entry.id,
        entry,
      ]),
    );
    const profiles = ids.flatMap((id) => {
      const entry = byId.get(id);
      return entry ? [entry] : [];
    });
    resolved.set(key, profiles);
    return profiles;
  }

  const items = input.items ?? NO_ITEMS;
  const anyOn = input.connections.some((connection) => connection.settings);
  let hierarchy: WorkItemHierarchy | undefined;
  const hierarchyOf = () => (hierarchy ??= getWorkItemHierarchy(items));
  /** The spec an item is by its own profiles, or null when it is none. */
  const ownSpecs = new Map<LocalWorkItem, ProcessSpec | null>();
  function ownSpec(item: LocalWorkItem) {
    const cached = ownSpecs.get(item);
    if (cached !== undefined) return cached;
    const profile = profilesFor(item).find((entry) =>
      matchesSpecRule(entry, item, hierarchyOf()),
    );
    const spec: ProcessSpec | null = profile
      ? {
          spec: item,
          profile,
          ...(profile.spec.showAs ? { label: profile.spec.showAs } : {}),
        }
      : null;
    ownSpecs.set(item, spec);
    return spec;
  }
  type Place = { spec: ProcessSpec; depth: number } | null;
  const places = new Map<LocalWorkItem, Place>();
  /**
   * The item's spec and depth, from its nearest parent already read: one
   * walk up to a known item, a spec or the top, then each item on the way
   * takes its parent's place one deeper. Every item is read once, so a deep
   * tree costs a walk per item, not one per item and ancestor. Manual
   * subitems read their parents' spec too. A cycle in the parent links
   * holds no spec.
   */
  function placeOf(item: LocalWorkItem): Place {
    const cached = places.get(item);
    if (cached !== undefined) return cached;
    if (!anyOn) {
      places.set(item, null);
      return null;
    }
    const walked: LocalWorkItem[] = [];
    const onWalk = new Set<LocalWorkItem>();
    let above: Place = null;
    for (
      let at: LocalWorkItem | undefined = item;
      at && !onWalk.has(at);
      at = hierarchyOf().parentOf(at)
    ) {
      const known = places.get(at);
      if (known !== undefined) {
        above = known;
        break;
      }
      const own = ownSpec(at);
      if (own) {
        above = { spec: own, depth: 0 };
        places.set(at, above);
        break;
      }
      walked.push(at);
      onWalk.add(at);
    }
    for (let index = walked.length - 1; index >= 0; index -= 1) {
      above = above && { spec: above.spec, depth: above.depth + 1 };
      places.set(walked[index]!, above);
    }
    return places.get(item)!;
  }

  const withs = new Map<LocalWorkItem, ProcessWithReading | null>();
  function withOf(item: LocalWorkItem): ProcessWithReading | undefined {
    const cached = withs.get(item);
    if (cached !== undefined) return cached ?? undefined;
    // A manual item in a spec has no process to read: no With, not even
    // from a handoff, whose row says Needs you itself.
    const place = item.source === "manual" ? null : placeOf(item);
    let reading: ProcessWithReading | null = null;
    if (place) {
      const mark = input.handoffs?.get(item._id);
      if (mark) {
        reading = { with: mark === "working" ? "agent" : "you", by: "handoff" };
      } else {
        const connection = connections.get(item.sourceConnectionId ?? "");
        const facts = withFactsOf(place.spec.profile, item, connection);
        const { assignee } = facts;
        const result = withUnderRules(place.spec.profile, facts);
        reading = {
          with: result,
          by: "rules",
          ...(result === "someoneElse" &&
          item.assignee &&
          (assignee === "someoneElse" || assignee === "unknown")
            ? { person: item.assignee }
            : {}),
        };
      }
    }
    withs.set(item, reading);
    return reading ?? undefined;
  }

  /**
   * Whether the item needs the user: in a spec, With You, and still open.
   * A done, dropped or archived item waits on no one, whatever its With,
   * nor does a manual one, which has no With. Done reads as blocking order
   * and Spec progress read it.
   */
  function waitsOnYou(item: LocalWorkItem) {
    if (item.status === "archived" || item.source === "manual") return false;
    const place = placeOf(item);
    return (
      place !== null &&
      withOf(item)?.with === "you" &&
      !isDoneInSpec(place.spec, item)
    );
  }
  let needingYou: readonly LocalWorkItem[] | undefined;

  /**
   * Open items with the user under each item in a spec, up to the spec, in
   * one pass over the items: deepest first, each adds its own and what is
   * under it to its parent while the parent is in the same spec, so a spec
   * inside another's tree counts for itself only. A done, dropped or
   * archived item waits on no one, whatever it's With, nor does a manual
   * one, which has no With.
   */
  let needYou: Map<LocalWorkItem, number> | undefined;
  function needYouCounts() {
    if (needYou) return needYou;
    needYou = new Map();
    if (!anyOn) return needYou;
    const byDepth: LocalWorkItem[][] = [];
    for (const item of items) {
      const place = placeOf(item);
      if (!place || place.depth === 0) continue;
      (byDepth[place.depth] ??= []).push(item);
    }
    for (let depth = byDepth.length - 1; depth > 0; depth -= 1) {
      for (const item of byDepth[depth] ?? NO_ITEMS) {
        const { spec } = placeOf(item)!;
        const parent = hierarchyOf().parentOf(item);
        if (!parent || placeOf(parent)?.spec !== spec) continue;
        const waits = waitsOnYou(item);
        const under = needYou.get(item) ?? 0;
        const total = under + (waits ? 1 : 0);
        if (total > 0) needYou.set(parent, (needYou.get(parent) ?? 0) + total);
      }
    }
    return needYou;
  }

  const workflowStates = new Map(
    (input.workflowStates ?? []).map((state) => [state._id, state]),
  );
  const firstOpenStateId = input.workflowStates?.find(
    (state) => !state.done,
  )?._id;
  /** An item's bucket under its spec's profile. */
  function bucketOf(profile: ProcessProfile, item: LocalWorkItem) {
    const named = namedStateBucket(profile, item.sourceStatusLabel);
    if (named) return named;
    // The source state's mapping, so a move made in Ajour alone doesn't count.
    const imported = item.importedWorkflowStateId
      ? workflowStates.get(item.importedWorkflowStateId)
      : undefined;
    const workflowState =
      imported ??
      (item.workflowStateId
        ? workflowStates.get(item.workflowStateId)
        : undefined);
    if (
      imported
        ? imported.done
        : item.status === "archived" || workflowState?.done
    )
      return "done";
    return workflowState && workflowState._id !== firstOpenStateId
      ? "inProgress"
      : "notStarted";
  }
  let itemsBySpec: Map<LocalWorkItem, LocalWorkItem[]> | undefined;
  /**
   * Each spec's synced backlog items, those gone from the sync left out.
   * Spec progress compares with the spec's state in the source, so an item
   * added in Ajour under the spec, which the source doesn't have, never
   * counts.
   */
  function specItems(spec: LocalWorkItem) {
    if (!itemsBySpec) {
      itemsBySpec = new Map();
      for (const item of items) {
        if (item.source === "manual" || item.archivedByMissingSync) continue;
        const place = placeOf(item);
        if (!place || place.depth === 0) continue;
        if (levelAtDepth(place.spec.profile, item, place.depth) !== "item") {
          continue;
        }
        const list = itemsBySpec.get(place.spec.spec);
        if (list) list.push(item);
        else itemsBySpec.set(place.spec.spec, [item]);
      }
    }
    return itemsBySpec.get(spec) ?? NO_ITEMS;
  }
  const progresses = new Map<LocalWorkItem, SpecProgress | null>();
  function specProgressOf(spec: LocalWorkItem): SpecProgress | undefined {
    const cached = progresses.get(spec);
    if (cached !== undefined) return cached ?? undefined;
    const place = placeOf(spec);
    const members = place?.depth === 0 ? specItems(spec) : NO_ITEMS;
    let result: SpecProgress | null = null;
    if (place && members.length > 0) {
      const { profile } = place.spec;
      const counts = progressFrom(
        members.map((item) => bucketOf(profile, item)),
      );
      const own = bucketOf(profile, spec);
      const disagrees = own !== "dropped" && own !== counts.progress;
      const moveTo = disagrees
        ? firstStateIn(profile, counts.progress)
        : undefined;
      result = { ...counts, disagrees, ...(moveTo ? { moveTo } : {}) };
    }
    progresses.set(spec, result);
    return result ?? undefined;
  }

  function handBackOf(
    item: LocalWorkItem,
    settle: ProcessSettleChoice = {},
  ): ProcessHandBack | undefined {
    if (withOf(item)?.with !== "you") return undefined;
    if (!placeOf(item)!.spec.profile.withChanges?.agent) return undefined;
    const plan = withChangeOf(item, "agent", settle);
    return plan.kind === "write"
      ? { kind: "handBack", change: plan.change }
      : plan;
  }

  function withChangeOf(
    item: LocalWorkItem,
    target: ProcessWithTarget,
    settle: ProcessSettleChoice = {},
  ): ProcessWithWrite {
    const place = placeOf(item);
    if (!place) {
      return {
        kind: "refused",
        reason: NO_SPEC_WITH_REFUSAL,
      };
    }
    const { profile } = place.spec;
    const change = profile.withChanges?.[target];
    if (!change) {
      return {
        kind: "refused",
        reason: `${profile.name} doesn't say how to put an item with ${WITH_WORDS[target]}.`,
      };
    }
    const connection = connections.get(item.sourceConnectionId ?? "");
    const tool = connection?.toolName ?? "This connection's plugin";
    const writes = connection?.writes;
    const refused = (reason: string): ProcessWithWrite => ({
      kind: "refused",
      reason,
    });

    const known = item.labels?.map((label) => label.name);
    const addLabels = (change.addLabels ?? []).filter(
      (name) => known === undefined || !hasLabel(known, name),
    );
    const removeLabels = (change.removeLabels ?? []).filter(
      (name) => known === undefined || hasLabel(known, name),
    );
    const written: ProcessHandBackChange = {
      ...(addLabels.length > 0 ? { addLabels } : {}),
      ...(removeLabels.length > 0 ? { removeLabels } : {}),
    };
    if (written.addLabels || written.removeLabels) {
      if (!writes?.labels) return refused(`${tool} can't write labels.`);
    }

    // The settle's own state and assignee are the user's choice: they stay,
    // laid over the item before the profile's change. A state the item
    // already has chooses nothing: the settle dialog starts on it, so
    // leaving it as it is lets the profile's state through.
    const chosenState =
      settle.state &&
      normalizeSourceStatusKey(settle.state.name) !==
        normalizeSourceStatusKey(item.sourceStatusLabel ?? "")
        ? settle.state
        : undefined;
    const settled: LocalWorkItem = {
      ...item,
      ...(chosenState
        ? {
            sourceStatusLabel: chosenState.name,
            status: chosenState.done ? "archived" : "active",
          }
        : {}),
      ...(settle.assignee !== undefined
        ? assignedAfterWrite(item, settle.assignee)
        : {}),
    };
    const facts = withFactsOf(profile, settled, connection);
    const {
      state: changeState,
      assignee: changeAssignee,
      ...labelChange
    } = change;
    const wanted = settle.assignee === undefined ? changeAssignee : "unchanged";

    // The person the hand-back assigns, or why it can't name one.
    const before = facts.assignee;
    let assignee: BacklogPerson | null | undefined;
    let assigneeRefusal: string | undefined;
    if (wanted === "me" && before !== "me") {
      if (connection?.viewer) assignee = connection.viewer;
      else {
        assigneeRefusal = `Ajour doesn't know your ${connection?.toolName ?? "tracker"} account yet. It learns it on the next full sync.`;
      }
    } else if (wanted === "agent" && before !== "agent") {
      const account = connection?.settings?.agentAccounts?.[0];
      if (account) assignee = account;
      else {
        assigneeRefusal =
          "Choose an agent account for this connection in Settings, so Ajour knows whom to assign.";
      }
    } else if (wanted === "unassigned" && settled.assignee !== null) {
      assignee = null;
    }

    // The rules read the item with the assignee it will then have: an
    // unassign that leaves other assignees leaves the first of them.
    const profileChange: ProcessWithChange = {
      ...labelChange,
      ...(chosenState === undefined && changeState !== undefined
        ? { state: changeState }
        : {}),
      assignee: "unchanged",
    };
    const stateDone: ProcessStateDone | undefined = settle.states
      ? (name) => settle.states!.find((state) => state.name === name)?.done
      : undefined;
    const plan = planWithChange(
      {
        ...profile,
        withChanges: { ...profile.withChanges!, [target]: profileChange },
      },
      {
        ...facts,
        assignee:
          assignee === undefined
            ? before
            : assigneeFactOf(
                { ...settled, ...assignedAfterWrite(settled, assignee) },
                connection,
              ),
      },
      target,
      stateDone,
    );

    if (
      profileChange.state !== undefined &&
      normalizeSourceStatusKey(profileChange.state) !==
        normalizeSourceStatusKey(item.sourceStatusLabel ?? "")
    ) {
      if (!writes?.state) return refused(`${tool} can't write states.`);
      written.state = {
        name: profileChange.state,
        done: plan.kind === "write" ? plan.after.done : false,
      };
    }

    if (assigneeRefusal) return refused(assigneeRefusal);
    if (assignee !== undefined) {
      if (!writes?.assignee) return refused(`${tool} can't write assignees.`);
      written.assignee = assignee;
    }

    if (plan.kind === "refused") return plan;
    return { kind: "write", change: written };
  }

  let byIdentity: Map<string, LocalWorkItem> | undefined;
  let sourceByIdentity: Map<string, BacklogSourceItem> | undefined;
  /** A blocker of the item, by source id in the item's connection. */
  function readBlocker(
    item: LocalWorkItem,
    spec: ProcessSpec,
    sourceId: string,
  ): BlockerReading {
    if (!byIdentity) {
      byIdentity = new Map();
      for (const entry of items) {
        if (entry.sourceId === undefined || entry.source === "manual") continue;
        const key = sourceIdentityKey({
          source: entry.source,
          connectionId: entry.sourceConnectionId,
          sourceId: entry.sourceId,
        });
        if (!byIdentity.has(key)) byIdentity.set(key, entry);
      }
      sourceByIdentity = new Map();
      for (const entry of input.sourceItems ?? []) {
        const key = sourceIdentityKey(entry);
        if (!sourceByIdentity.has(key)) sourceByIdentity.set(key, entry);
      }
    }
    const key = sourceIdentityKey({
      source: item.source,
      connectionId: item.sourceConnectionId,
      sourceId,
    });
    const sourceItem = sourceByIdentity!.get(key);
    const stored = byIdentity.get(key);
    // An item gone from the sync keeps the state it was archived with; the
    // plugin's fresh copy of it, when it sends one, is newer.
    const blocker =
      stored?.archivedByMissingSync && sourceItem ? undefined : stored;
    if (blocker) {
      const place = placeOf(blocker);
      const bucket = bucketOf((place?.spec ?? spec).profile, blocker);
      return {
        sourceId,
        item: blocker,
        done: isFinished(bucket),
      };
    }
    return {
      sourceId,
      ...(sourceItem ? { sourceItem } : {}),
      done: sourceItem?.stateDone,
    };
  }

  /** Whether an item stands among the done ones: done or dropped. */
  function isDoneInSpec(spec: ProcessSpec, item: LocalWorkItem) {
    return isFinished(bucketOf(spec.profile, item));
  }

  /** Each item's children in its spec, gone ones left out, in stored order. */
  let childrenInSpec: Map<LocalWorkItem, LocalWorkItem[]> | undefined;
  function siblingsUnder(parent: LocalWorkItem) {
    if (!childrenInSpec) {
      childrenInSpec = new Map();
      for (const item of items) {
        if (item.archivedByMissingSync) continue;
        const place = placeOf(item);
        if (!place || place.depth === 0) continue;
        const above = hierarchyOf().parentOf(item);
        if (!above) continue;
        const list = childrenInSpec.get(above);
        if (list) list.push(item);
        else childrenInSpec.set(above, [item]);
      }
    }
    return childrenInSpec.get(parent) ?? NO_ITEMS;
  }

  const blockings = new Map<LocalWorkItem, BlockingReading>();
  /**
   * Reads blocking order for one parent's children: open blockers among
   * them are edges, any other open or unknown blocker a wait of one step.
   * Items that block each other form one component (Tarjan's), which waits
   * at least a step; components are leveled blockers first, so a cycle in
   * the tracker's links can't loop.
   */
  function readSiblings(spec: ProcessSpec, siblings: readonly LocalWorkItem[]) {
    const open: LocalWorkItem[] = [];
    const blockersOf = new Map<LocalWorkItem, BlockerReading[]>();
    for (const item of siblings) {
      const blockers = (item.source === "manual" ? [] : (item.blockedBy ?? []))
        .filter((id, index, list) => list.indexOf(id) === index)
        .map((id) => readBlocker(item, spec, id));
      blockersOf.set(item, blockers);
      if (isDoneInSpec(spec, item)) {
        blockings.set(item, { tier: "done", blockers, cycle: false });
      } else {
        open.push(item);
      }
    }
    const isOpenSibling = new Set(open);
    const edges = new Map<LocalWorkItem, LocalWorkItem[]>();
    const waitsOutside = new Set<LocalWorkItem>();
    for (const item of open) {
      const inside: LocalWorkItem[] = [];
      for (const blocker of blockersOf.get(item)!) {
        if (blocker.done === true) continue;
        if (blocker.item && isOpenSibling.has(blocker.item)) {
          inside.push(blocker.item);
        } else {
          waitsOutside.add(item);
        }
      }
      edges.set(item, inside);
    }
    // Tarjan's strongly connected components, iterative.
    const index = new Map<LocalWorkItem, number>();
    const low = new Map<LocalWorkItem, number>();
    const onStack = new Set<LocalWorkItem>();
    const stack: LocalWorkItem[] = [];
    const componentOf = new Map<LocalWorkItem, LocalWorkItem[]>();
    const components: LocalWorkItem[][] = [];
    let counter = 0;
    for (const root of open) {
      if (index.has(root)) continue;
      const frames: { item: LocalWorkItem; next: number }[] = [
        { item: root, next: 0 },
      ];
      index.set(root, counter);
      low.set(root, counter);
      counter += 1;
      stack.push(root);
      onStack.add(root);
      while (frames.length > 0) {
        const frame = frames[frames.length - 1]!;
        const targets = edges.get(frame.item)!;
        if (frame.next < targets.length) {
          const target = targets[frame.next]!;
          frame.next += 1;
          if (!index.has(target)) {
            index.set(target, counter);
            low.set(target, counter);
            counter += 1;
            stack.push(target);
            onStack.add(target);
            frames.push({ item: target, next: 0 });
          } else if (onStack.has(target)) {
            low.set(
              frame.item,
              Math.min(low.get(frame.item)!, index.get(target)!),
            );
          }
          continue;
        }
        frames.pop();
        const parent = frames[frames.length - 1];
        if (parent) {
          low.set(
            parent.item,
            Math.min(low.get(parent.item)!, low.get(frame.item)!),
          );
        }
        if (low.get(frame.item) === index.get(frame.item)) {
          const component: LocalWorkItem[] = [];
          let member: LocalWorkItem;
          do {
            member = stack.pop()!;
            onStack.delete(member);
            component.push(member);
            componentOf.set(member, component);
          } while (member !== frame.item);
          components.push(component);
        }
      }
    }
    // Tarjan emits a component after every component it reaches: blockers first.
    const levels = new Map<LocalWorkItem[], number>();
    const cycles = new Set<LocalWorkItem[]>();
    let deepest = 0;
    for (const component of components) {
      const cycle =
        component.length > 1 ||
        edges.get(component[0]!)!.includes(component[0]!);
      if (cycle) cycles.add(component);
      let level =
        cycle || component.some((item) => waitsOutside.has(item)) ? 1 : 0;
      for (const item of component) {
        for (const target of edges.get(item)!) {
          const other = componentOf.get(target)!;
          if (other !== component) {
            level = Math.max(level, levels.get(other)! + 1);
          }
        }
      }
      levels.set(component, level);
      deepest = Math.max(deepest, level);
    }
    for (const item of open) {
      const component = componentOf.get(item)!;
      const level = levels.get(component)!;
      const blockers = blockersOf.get(item)!;
      const cycleWith = cycles.has(component)
        ? edges
            .get(item)!
            .find(
              (target) =>
                target !== item && componentOf.get(target) === component,
            )
        : undefined;
      blockings.set(item, {
        tier: level === 0 ? "start" : level === deepest ? "last" : "then",
        level,
        blockers,
        cycle: cycles.has(component),
        ...(cycleWith ? { cycleWith } : {}),
      });
    }
  }

  function blockingOf(item: LocalWorkItem): BlockingReading | undefined {
    const cached = blockings.get(item);
    if (cached) return cached;
    const place = placeOf(item);
    if (!place || place.depth === 0 || item.archivedByMissingSync) {
      return undefined;
    }
    const parent = hierarchyOf().parentOf(item);
    if (!parent) return undefined;
    readSiblings(place.spec, siblingsUnder(parent));
    return blockings.get(item);
  }

  /** One parent's children by tier, Then by level, ties in stored order. */
  function orderUnder(parent: LocalWorkItem): BlockingOrder {
    const children = siblingsUnder(parent);
    const position = new Map(children.map((item, at) => [item, at]));
    const byLevel = (left: LocalWorkItem, right: LocalWorkItem) =>
      (blockingOf(left)?.level ?? 0) - (blockingOf(right)?.level ?? 0) ||
      position.get(left)! - position.get(right)!;
    const order: BlockingOrder = { start: [], then: [], last: [], done: [] };
    for (const item of children) {
      const reading = blockingOf(item);
      if (reading) order[reading.tier].push(item);
    }
    order.then.sort(byLevel);
    return order;
  }

  const orders = new Map<LocalWorkItem, BlockingOrder | null>();
  function blockingOrderOf(spec: LocalWorkItem): BlockingOrder | undefined {
    const cached = orders.get(spec);
    if (cached !== undefined) return cached ?? undefined;
    const order = placeOf(spec)?.depth === 0 ? orderUnder(spec) : null;
    orders.set(spec, order);
    return order ?? undefined;
  }

  function subitemsInOrderOf(item: LocalWorkItem): readonly LocalWorkItem[] {
    const place = placeOf(item);
    if (!place || place.depth === 0) return NO_ITEMS;
    const { start, then, last, done } = orderUnder(item);
    return [...start, ...then, ...last, ...done];
  }

  /**
   * The question of the thread that put the item with the user, on one
   * line. Undefined when a thread isn't why the item is with the user, or it
   * asks nothing.
   */
  function threadAsks(
    item: LocalWorkItem,
    threadQuestion: ThreadQuestion | undefined,
  ): ThreadQuestion | undefined {
    const text = threadQuestion?.text.replace(/\s+/g, " ").trim();
    return text && withOf(item)?.by === "handoff"
      ? { text, since: threadQuestion!.since }
      : undefined;
  }

  function reasonOf(
    item: LocalWorkItem,
    comments?: readonly NeedYouComment[],
    threadQuestion?: ThreadQuestion,
  ): NeedYouReason | undefined {
    if (!waitsOnYou(item)) return undefined;
    const { profile } = placeOf(item)!.spec;
    if (bucketOf(profile, item) === "inReview") return { kind: "review" };
    // The agent's marked comment of the current wait first (#1081), else
    // its thread's question (#1088). While a thread asks, only a comment
    // written since it began the turn that ended in this wait is of this
    // wait: an older one is an ask the user may have answered before the
    // thread asked again.
    const question = threadAsks(item, threadQuestion);
    const asked = markedReason(profile.reasonMarker, comments, question?.since);
    if (asked) return asked;
    return question ? { kind: "thread", text: question.text } : undefined;
  }

  function markedReason(
    marker: string | undefined,
    comments: readonly NeedYouComment[] | undefined,
    /** Comments from before this time, ms, give no reason. */
    since?: number,
  ): NeedYouReason | undefined {
    if (!marker || !comments) return undefined;
    let newest: { text: string; at: string; time: number } | undefined;
    for (const comment of comments) {
      const body = comment.body.trimStart();
      if (!body.startsWith(marker)) continue;
      const text = body.slice(marker.length).replace(/\s+/g, " ").trim();
      if (!text) continue;
      const time = Date.parse(comment.createdAt);
      // An unreadable time can't show it is of the thread's wait.
      if (since !== undefined && !(time >= since)) continue;
      // Comments come oldest first, so a tie or an unreadable time goes to
      // the later one.
      if (!newest || !(time < newest.time)) {
        newest = { text, at: comment.createdAt, time };
      }
    }
    return newest
      ? { kind: "asked", text: newest.text, at: newest.at }
      : undefined;
  }

  const parentOf = (item: LocalWorkItem) =>
    hierarchyOf().parentOf(item) ?? undefined;

  function handoffOf(item: LocalWorkItem): ProcessHandoff | undefined {
    const place = placeOf(item);
    if (!place) return undefined;
    const { spec, profile } = place.spec;
    // A profile's prompt names the item in the tracker, such as
    // `/implement {{item.url}}`: an item without what it names keeps the
    // user's Item prompt instead.
    const prompts = profile.handoffPrompts;
    if (place.depth === 0) {
      const order = blockingOrderOf(item);
      const prompt = fillablePrompt(prompts?.spec, item, parentOf);
      return {
        level: "spec",
        ...(prompt ? { prompt } : {}),
        openItems: order ? [...order.start, ...order.then, ...order.last] : [],
      };
    }
    const prompt = fillablePrompt(prompts?.item, item, parentOf);
    const mark = input.handoffs?.get(spec._id);
    return {
      level: "item",
      ...(prompt ? { prompt } : {}),
      ...(mark ? { specThread: { spec, mark } } : {}),
    };
  }

  function createPlanOf(request: ProcessCreateRequest): ProcessCreatePlan {
    const refused = (reason: string): ProcessCreatePlan => ({
      kind: "refused",
      reason,
    });
    const { parent } = request;
    const where = parent ?? request.where;
    const project = where.sourceProjectName ?? "its project";
    const connection = connections.get(where.sourceConnectionId ?? "");
    const profiles = profilesFor(where);

    let profile: ProcessProfile | undefined;
    let level: ProcessLevel | undefined;
    if (request.as === "spec") {
      if (profiles.length === 0) {
        return refused(
          `No process is on for ${project}, so Ajour can't tell what a spec is there. Turn on a process for this connection.`,
        );
      }
      if (request.process !== undefined) {
        const wanted = request.process.trim().toLowerCase();
        profile = profiles.find(
          (entry) =>
            entry.id.toLowerCase() === wanted ||
            entry.name.toLowerCase() === wanted,
        );
        if (!profile) {
          return refused(
            `No process named "${request.process}" is on for ${project}. Name one of: ${profiles.map((entry) => entry.name).join(", ")}.`,
          );
        }
      } else profile = profiles[0];
      level = "spec";
    } else if (parent) {
      const place = placeOf(parent);
      if (place) {
        profile = place.spec.profile;
        level = place.depth === 0 ? "item" : "subitem";
      } else if (!isSubitem(parent)) {
        // A tree top is a spec once it has a child: this one.
        profile = profiles.find((entry) => entry.spec.treeTop === true);
        if (profile) level = "item";
      }
    } else profile = profiles[0];

    if (!profile) {
      const why =
        parent && profiles.length > 0
          ? "The parent is in no spec, so no process profile says what to create under it"
          : `No process is on for ${project}, so Ajour can't tell what to create it as`;
      if (request.with) {
        return refused(
          `${parent && profiles.length > 0 ? "The parent is in no spec" : `No process is on for ${project}`}, so no process profile says how to put the item with ${WITH_WORDS[request.with]}.`,
        );
      }
      if (request.type === undefined) {
        return refused(
          `${why}. Give a type, such as Issue on GitHub or Task on Azure DevOps.`,
        );
      }
      return { kind: "create", itemType: request.type, labels: [] };
    }

    const createAs = profile.createAs?.[level ?? "item"];
    const itemType = request.type ?? createAs?.itemType;
    let labels = [...(createAs?.labels ?? [])];
    let assignee: BacklogPerson | undefined;
    let state: string | undefined;
    if (request.with) {
      // A new item has no state, no assignee and isn't done.
      const plan = planWithChange(
        profile,
        {
          labels,
          state: "",
          assignee: "nobody",
          ...(itemType !== undefined ? { itemType } : {}),
          done: false,
        },
        request.with,
      );
      if (plan.kind === "refused") return refused(plan.reason);
      labels = [...plan.after.labels];
      state = plan.change.state;
      if (plan.change.assignee === "me") {
        if (!connection?.viewer) {
          return refused(
            `Ajour doesn't know your ${connection?.toolName ?? "tracker"} account yet. It learns it on the next full sync.`,
          );
        }
        assignee = connection.viewer;
      } else if (plan.change.assignee === "agent") {
        assignee = connection?.settings?.agentAccounts?.[0];
        if (!assignee) {
          return refused(
            "Choose an agent account for this connection in Settings, so Ajour knows whom to assign.",
          );
        }
      }
    }
    if (level === "spec") {
      const notSpec = specRuleRefusal(profile, itemType, labels);
      if (notSpec) return refused(notSpec);
    }
    return {
      kind: "create",
      profile,
      ...(level ? { level } : {}),
      ...(itemType !== undefined ? { itemType } : {}),
      labels,
      ...(assignee ? { assignee } : {}),
      ...(state !== undefined ? { state } : {}),
    };
  }

  function isOn(connectionId: string) {
    const connection = connections.get(connectionId);
    if (!connection?.settings) return false;
    const { profileIds, projects = {} } = connection.settings;
    const shipped = new Set(
      [...connection.available, ...copiesOf(connection.settings)].map(
        (entry) => entry.id,
      ),
    );
    return [profileIds, ...Object.values(projects)]
      .flat()
      .some((id) => shipped.has(id));
  }

  return {
    createPlanOf,
    blockingOf,
    blockingOrderOf,
    subitemsInOrderOf,
    withOf,
    handBackOf,
    needsYou() {
      needingYou ??= anyOn ? items.filter(waitsOnYou) : NO_ITEMS;
      return needingYou;
    },
    reasonOf,
    handoffOf,
    reasonNeedsComments(item) {
      if (!waitsOnYou(item)) return false;
      const { profile } = placeOf(item)!.spec;
      return (
        Boolean(profile.reasonMarker) && bucketOf(profile, item) !== "inReview"
      );
    },
    withChangeOf,
    needYouCount(item) {
      return placeOf(item) ? (needYouCounts().get(item) ?? 0) : 0;
    },
    specOf(item) {
      return placeOf(item)?.spec;
    },
    specProgressOf,
    stateBucketOf(ref, sourceState) {
      for (const profile of profilesFor(ref)) {
        const bucket = namedStateBucket(profile, sourceState);
        if (bucket) {
          const settings = ref.sourceConnectionId
            ? connections.get(ref.sourceConnectionId)?.settings
            : undefined;
          const projectOwn =
            ref.sourceProjectName !== undefined &&
            projectOverride(settings, ref.sourceProjectName) !== undefined;
          return { bucket, projectOwn };
        }
      }
      return undefined;
    },
    levelOf(item) {
      const place = placeOf(item);
      if (!place) return undefined;
      return place.depth === 0
        ? "spec"
        : levelAtDepth(place.spec.profile, item, place.depth);
    },
    depthOf(item) {
      return placeOf(item)?.depth;
    },
    isOn,
    profilesFor,
    isUsers(item) {
      if (item.source === "manual") return true;
      const connectionId = item.sourceConnectionId;
      if (!connectionId || !isOn(connectionId)) return true;
      const connection = connections.get(connectionId);
      if (connection?.me === undefined) return true;
      const assignee = assigneeFactOf(item, connection);
      return (
        assignee === "me" ||
        assignee === "unknown" ||
        withOf(item)?.with === "you"
      );
    },
  };
}

/** A profile's spec rule as the plugin reads it: `showAs` stays here. */
function specTreeRule({ spec }: ProcessProfile): SpecTreeRule {
  if (spec.itemTypes) return { itemTypes: [...spec.itemTypes] };
  if (spec.labels) return { labels: [...spec.labels] };
  return { treeTop: true };
}

/**
 * The plugin profile a profile id stands for: a copy's `from` (#1089), else
 * the id. A spec an agent created under a copy stays while the profile it
 * copies applies, and the other way round.
 */
export function profileOriginOf(
  settings: ProcessSettings | undefined,
  profileId: string,
) {
  return (
    settings?.copies?.find((copy) => copy.profile.id === profileId)?.from ??
    profileId
  );
}

/**
 * The connection's per-project key for a source project, matched without
 * case: an agent may spell a repository or project otherwise than the
 * user's override does, and trackers name them without case. The name as
 * given when no override names it.
 */
function projectKeyOf(
  settings: ProcessSettings | undefined,
  sourceProject: string,
) {
  const projects = settings?.projects;
  if (!projects || Object.hasOwn(projects, sourceProject)) return sourceProject;
  const lower = sourceProject.toLowerCase();
  return (
    Object.keys(projects).find((name) => name.toLowerCase() === lower) ??
    sourceProject
  );
}

/**
 * Whether the profile that created a kept tree top still applies to its
 * source project (#1091): it is on there and the connection's plugin still
 * ships it, the rule the sync's `created` follows. Past the kept limit,
 * those it no longer applies to leave before one it does.
 */
export function createdTopApplies(
  connection: ProcessConnection,
  top: AgentCreatedTop,
) {
  return appliesIn(readProcess({ connections: [connection] }), connection, top);
}

function appliesIn(
  process: ProcessReading,
  connection: ProcessConnection,
  top: AgentCreatedTop,
) {
  return process
    .profilesFor({
      sourceConnectionId: connection.connectionId,
      sourceProjectName: projectKeyOf(connection.settings, top.sourceProject),
    })
    .some(
      (profile) =>
        profileOriginOf(connection.settings, profile.id) === top.profileId,
    );
}

/**
 * The spec trees a full sync of the connection asks its plugin for (ADR
 * 0036): the spec rules of the profiles on, the connection's and each
 * source project's own, once each in the user's order, and the tree tops
 * agents created on it (`created`, #1091) whose profile still applies to
 * their source project, which stay whatever the rules say. Undefined while
 * no profile is on, so the sync stays the user's own items.
 */
export function specTreeScopeOf(
  connection: ProcessConnection,
  created: readonly AgentCreatedTop[] = [],
): BacklogSpecTrees | undefined {
  const process = readProcess({ connections: [connection] });
  if (!process.isOn(connection.connectionId)) return undefined;
  const createdSourceIds = created.flatMap((top) =>
    appliesIn(process, connection, top) ? [top.sourceId] : [],
  );
  const rulesOf = (sourceProjectName?: string) => {
    const seen = new Set<string>();
    return process
      .profilesFor({
        sourceConnectionId: connection.connectionId,
        sourceProjectName,
      })
      .map(specTreeRule)
      .filter((rule) => {
        const key = JSON.stringify(rule);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  };
  const names = Object.keys(connection.settings?.projects ?? {});
  return {
    rules: rulesOf(),
    ...(names.length > 0
      ? {
          projects: Object.fromEntries(
            names.map((name) => [name, rulesOf(name)]),
          ),
        }
      : {}),
    ...(createdSourceIds.length > 0 ? { created: createdSourceIds } : {}),
  };
}

/** A connection whose plugin ships process profiles, for a link to its Process section. */
export interface ProcessOffer {
  pluginId: string;
  connectionId: string;
  connectionLabel: string;
}

/**
 * What the reading needs from the plugins overview and the stored settings:
 * each connection's shipped profiles and its settings. A connection with
 * settings the overview doesn't list (it isn't loaded yet) still reads its
 * copies. Also the connections whose plugin ships any profile.
 */
export function processConnectionsOf(
  overview: Pick<PluginsOverview, "connectionGroups"> | null | undefined,
  settings: Readonly<Record<string, ProcessSettings>> | undefined,
): { connections: ProcessConnection[]; offers: ProcessOffer[] } {
  const connections: ProcessConnection[] = [];
  const offers: ProcessOffer[] = [];
  const listed = new Set<string>();
  for (const group of overview?.connectionGroups ?? []) {
    const available = group.plugin.capabilities.connector?.processProfiles;
    if (!available?.length) continue;
    for (const connection of group.connections) {
      listed.add(connection.id);
      offers.push({
        pluginId: group.plugin.id,
        connectionId: connection.id,
        connectionLabel: connection.label,
      });
      const own = settings?.[connection.id];
      const viewer = connection.backlogViewerAssignee;
      const connector = group.plugin.capabilities.connector;
      connections.push({
        connectionId: connection.id,
        available,
        ...(own ? { settings: own } : {}),
        ...(viewer !== undefined ? { me: viewer.id, viewer } : {}),
        toolName: group.plugin.displayName,
        writes: {
          state: Boolean(connector?.settle),
          // Labels and an assignee ride the settle write.
          labels: Boolean(connector?.settle && connector.labels?.write),
          assignee: Boolean(connector?.settle && connector.assign),
        },
      });
    }
  }
  for (const [connectionId, own] of Object.entries(settings ?? {})) {
    if (!listed.has(connectionId)) {
      connections.push({ connectionId, available: [], settings: own });
    }
  }
  return { connections, offers };
}

/** Whether any of the connections turns any profile on in the reading. */
export function anyProcessOn(
  connections: readonly ProcessConnection[],
  reading: Pick<ProcessReading, "isOn">,
) {
  return connections.some((connection) =>
    reading.isOn(connection.connectionId),
  );
}

/**
 * Whether the settings turn on a plugin's profile anywhere, in a
 * connection's list or a source project's. Without the plugins overview the
 * reading doesn't hold that profile, so it would read it as off: only the
 * copies, kept in the settings, read without the plugins.
 */
export function settingsNameShippedProfile(
  settings: Readonly<Record<string, ProcessSettings>> | undefined,
) {
  return Object.values(settings ?? {}).some((own) =>
    [own.profileIds, ...Object.values(own.projects ?? {})].some((ids) =>
      ids.some((id) => !isCopyId(id)),
    ),
  );
}

/**
 * The source projects of a connection's synced items, which can each
 * follow their own list, sorted by name.
 */
export function overridableSourceProjects(
  items: readonly ProcessItemRef[],
  connectionId: string,
): string[] {
  const names = new Set<string>();
  for (const item of items) {
    if (item.sourceConnectionId === connectionId && item.sourceProjectName) {
      names.add(item.sourceProjectName);
    }
  }
  return [...names].sort((left, right) => left.localeCompare(right));
}

/** Whose list an edit changes: the connection's, or one source project's. */
export interface ProcessScope {
  sourceProjectName?: string;
}

function uniqueIds(ids: readonly string[]) {
  return [...new Set(ids)];
}

function compact(settings: ProcessSettings): ProcessSettings | undefined {
  const projects = settings.projects ?? emptyRecord<string[]>();
  const hasProjects = Object.keys(projects).length > 0;
  const copies = settings.copies ?? [];
  const agentAccounts = settings.agentAccounts ?? [];
  if (
    settings.profileIds.length === 0 &&
    !hasProjects &&
    copies.length === 0 &&
    agentAccounts.length === 0
  ) {
    return undefined;
  }
  return {
    profileIds: settings.profileIds,
    ...(hasProjects ? { projects } : {}),
    ...(copies.length > 0 ? { copies } : {}),
    ...(agentAccounts.length > 0 ? { agentAccounts } : {}),
  };
}

/** The agents' accounts the user named on a connection, or none. */
export function agentAccountsOf(
  state: Pick<LocalAppState, "processProfiles">,
  connectionId: string | undefined,
): readonly BacklogPerson[] {
  if (!connectionId) return [];
  return state.processProfiles?.[connectionId]?.agentAccounts ?? [];
}

/**
 * Sets the connection's agent accounts, each once by id. None left, with
 * nothing else stored, stores nothing.
 */
export function setAgentAccounts(
  current: ProcessSettings | undefined,
  accounts: readonly BacklogPerson[],
): ProcessSettings | undefined {
  const unique = accounts.filter(
    (account, index) =>
      accounts.findIndex((other) => sameAccount(other.id, account.id)) ===
      index,
  );
  return compact({
    ...(current ?? { profileIds: [] }),
    agentAccounts: unique.map((account) => ({ ...account })),
  });
}

/**
 * Sets the ordered list of a scope. For a source project, undefined removes
 * its override, so it follows the connection's list again. Undefined comes
 * back once nothing is on and no override is left.
 */
export function setTurnedOnProfiles(
  settings: ProcessSettings | undefined,
  scope: ProcessScope,
  profileIds: readonly string[] | undefined,
): ProcessSettings | undefined {
  const current: ProcessSettings = settings ?? { profileIds: [] };
  if (scope.sourceProjectName === undefined) {
    return compact({ ...current, profileIds: uniqueIds(profileIds ?? []) });
  }
  const projects = Object.assign(emptyRecord<string[]>(), current.projects);
  if (profileIds === undefined) {
    delete projects[scope.sourceProjectName];
  } else {
    projects[scope.sourceProjectName] = uniqueIds(profileIds);
  }
  return compact({ ...current, projects });
}

/** A scope's list with one profile turned on, at the end, or off. */
export function turnProfile(
  profileIds: readonly string[],
  profileId: string,
  on: boolean,
): string[] {
  const rest = profileIds.filter((id) => id !== profileId);
  return on ? [...rest, profileId] : rest;
}

/**
 * A scope's list with one profile swapped with the next shipped profile up
 * (-1) or down (1). Ids the plugin no longer ships keep their place, so a
 * profile it ships again comes back where the user left it.
 */
export function moveTurnedOnProfile(
  profileIds: readonly string[],
  shipped: ReadonlySet<string>,
  profileId: string,
  step: -1 | 1,
): string[] {
  const shown = profileIds.filter((id) => shipped.has(id));
  const other = shown[shown.indexOf(profileId) + step];
  if (other === undefined || !shown.includes(profileId)) return [...profileIds];
  return profileIds.map((id) =>
    id === profileId ? other : id === other ? profileId : id,
  );
}

/** Every list of the settings, the connection's and each override, mapped. */
function mapLists(
  settings: ProcessSettings,
  map: (ids: readonly string[]) => string[],
): ProcessSettings {
  const projects = emptyRecord<string[]>();
  for (const [name, ids] of Object.entries(settings.projects ?? {})) {
    projects[name] = map(ids);
  }
  return {
    ...settings,
    profileIds: map(settings.profileIds),
    ...(settings.projects ? { projects } : {}),
  };
}

/**
 * A copy id no copy and no list holds: a list can still name a copy that
 * was dropped, and a new copy must not turn on there by taking its id.
 */
function freshCopyId(settings: ProcessSettings | undefined, from: string) {
  const taken = new Set([
    ...(settings?.copies ?? []).map((copy) => copy.profile.id),
    ...(settings?.profileIds ?? []),
    ...Object.values(settings?.projects ?? {}).flat(),
  ]);
  for (let n = 1; ; n += 1) {
    const id = `${COPY_ID_PREFIX}${from}${n === 1 ? "" : `-${n}`}`;
    if (!taken.has(id)) return id;
  }
}

/**
 * Copies a plugin's profile to edit it. The copy takes the profile's place
 * wherever it is on, so the user's version is the one that reads the
 * backlog; the plugin's profile stays listed, off there.
 */
export function copyProfile(
  settings: ProcessSettings | undefined,
  available: readonly ProcessProfile[],
  from: string,
): { settings: ProcessSettings; copyId: string } {
  const base = available.find((entry) => entry.id === from);
  if (!base) throw new Error(`The plugin ships no profile ${from}.`);
  const copyId = freshCopyId(settings, from);
  const current: ProcessSettings = settings ?? { profileIds: [] };
  const swapped = mapLists(current, (ids) =>
    ids.map((id) => (id === from ? copyId : id)),
  );
  return {
    settings: {
      ...swapped,
      copies: [
        ...(current.copies ?? []),
        { from, base, profile: { ...base, id: copyId } },
      ],
    },
    copyId,
  };
}

/**
 * What the Process section lists: the plugin's profiles in its order, each
 * followed by the user's copies of it, then copies of profiles the plugin
 * no longer ships.
 */
export function listedProfiles(
  available: readonly ProcessProfile[],
  settings: ProcessSettings | undefined,
): ProcessProfile[] {
  const copies = settings?.copies ?? [];
  const shipped = new Set(available.map((entry) => entry.id));
  return [
    ...available.flatMap((entry) => [
      entry,
      ...copies
        .filter((copy) => copy.from === entry.id)
        .map((copy) => copy.profile),
    ]),
    ...copies
      .filter((copy) => !shipped.has(copy.from))
      .map((copy) => copy.profile),
  ];
}

/** The parts of a profile the editor shows apart from its rules. */
const NAMED_KEYS = new Set(["id", "name", "description"]);

/** A profile's rules, everything but its id, name and description, as JSON. */
export function profileRulesText(profile: ProcessProfile): string {
  const rules = Object.fromEntries(
    Object.entries(profile).filter(([key]) => !NAMED_KEYS.has(key)),
  );
  return JSON.stringify(rules, null, 2);
}

/** What the copy editor holds. */
export interface ProcessCopyEdit {
  name: string;
  description: string;
  /** The rules as JSON, as `profileRulesText` writes them. */
  rules: string;
}

/** What keeps an edit from saving, and the editor's field it's about. */
export interface ProcessCopyProblem {
  field: keyof ProcessCopyEdit;
  message: string;
}

export type ProcessCopyEditResult =
  | { kind: "saved"; settings: ProcessSettings }
  | { kind: "invalid"; problems: ProcessCopyProblem[] };

/**
 * Saves the user's edit of a copy. The copy must still be a profile a
 * plugin could ship, so it is read with the manifest's own shape; each
 * problem names where it is.
 */
export function editCopy(
  settings: ProcessSettings,
  copyId: string,
  edit: ProcessCopyEdit,
): ProcessCopyEditResult {
  const copy = findCopy(settings, copyId);
  const problems: ProcessCopyProblem[] = [];
  const name = edit.name.trim();
  const description = edit.description.trim();
  if (name === "") {
    problems.push({ field: "name", message: "Give the profile a name." });
  }
  let rules: unknown;
  try {
    rules = JSON.parse(edit.rules);
  } catch (error) {
    problems.push({
      field: "rules",
      message: `Not valid JSON (${error instanceof Error ? error.message : String(error)}).`,
    });
  }
  if (problems.length > 0) return { kind: "invalid", problems };
  if (!isRecord(rules)) {
    return {
      kind: "invalid",
      problems: [{ field: "rules", message: "Write one JSON object." }],
    };
  }
  const parsed = processProfileSchema.safeParse({
    ...rules,
    // The plugin's id stands in for the copy's, which the shape refuses.
    id: copy.from,
    name,
    ...(description ? { description } : {}),
  });
  if (!parsed.success) {
    return {
      kind: "invalid",
      problems: parsed.error.issues.map((issue): ProcessCopyProblem => {
        const [top] = issue.path;
        if (top === "name" || top === "description") {
          return { field: top, message: issue.message };
        }
        return {
          field: "rules",
          message: `${issue.path.length > 0 ? issue.path.join(".") : "Rules"}: ${issue.message}`,
        };
      }),
    };
  }
  return {
    kind: "saved",
    settings: replaceCopy(settings, copy, {
      ...copy,
      profile: { ...parsed.data, id: copyId },
    }),
  };
}

function findCopy(settings: ProcessSettings, copyId: string) {
  const copy = settings.copies?.find((entry) => entry.profile.id === copyId);
  if (!copy) throw new Error(`No copy ${copyId}.`);
  return copy;
}

function replaceCopy(
  settings: ProcessSettings,
  copy: ProcessProfileCopy,
  next: ProcessProfileCopy,
): ProcessSettings {
  return {
    ...settings,
    copies: (settings.copies ?? []).map((entry) =>
      entry === copy ? next : entry,
    ),
  };
}

/** JSON with keys in order and undefined left out, to compare profiles. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, part: unknown) =>
    isRecord(part)
      ? Object.fromEntries(
          Object.keys(part)
            .sort()
            .map((key) => [key, part[key]]),
        )
      : part,
  );
}

/**
 * A profile with the manifest's defaults filled in, as a stored copy reads
 * after a restart, so a default alone never counts as a change.
 */
function withDefaults(profile: ProcessProfile): ProcessProfile {
  const parsed = processProfileSchema.safeParse(profile);
  return parsed.success ? parsed.data : profile;
}

function sameProfile(left: ProcessProfile, right: ProcessProfile) {
  return (
    canonicalJson(withDefaults(left)) === canonicalJson(withDefaults(right))
  );
}

/** Where a copy stands against the plugin's profile it came from. */
export type ProcessCopyStatus =
  | { kind: "unchanged"; plugin: ProcessProfile }
  /** The plugin's version changed since the user copied, reset or kept it. */
  | { kind: "pluginChanged"; was: ProcessProfile; plugin: ProcessProfile }
  /** The plugin no longer ships it: nothing to reset to. */
  | { kind: "gone" };

export function copyStatus(
  settings: ProcessSettings,
  copyId: string,
  available: readonly ProcessProfile[],
): ProcessCopyStatus {
  const copy = findCopy(settings, copyId);
  const plugin = available.find((entry) => entry.id === copy.from);
  if (!plugin) return { kind: "gone" };
  return sameProfile(plugin, copy.base)
    ? { kind: "unchanged", plugin }
    : { kind: "pluginChanged", was: copy.base, plugin };
}

/** The copies whose plugin version changed, for the connection's row. */
export function copiesThePluginChanged(
  settings: ProcessSettings | undefined,
  available: readonly ProcessProfile[],
): ProcessProfile[] {
  if (!settings) return [];
  return (settings.copies ?? [])
    .filter(
      (copy) =>
        copyStatus(settings, copy.profile.id, available).kind ===
        "pluginChanged",
    )
    .map((copy) => copy.profile);
}

function shippedFrom(
  copy: ProcessProfileCopy,
  available: readonly ProcessProfile[],
) {
  const plugin = available.find((entry) => entry.id === copy.from);
  if (!plugin) throw new Error(`The plugin ships no profile ${copy.from}.`);
  return plugin;
}

/** Reset: the copy becomes the plugin's version again, and stays on. */
export function resetCopy(
  settings: ProcessSettings,
  copyId: string,
  available: readonly ProcessProfile[],
): ProcessSettings {
  const copy = findCopy(settings, copyId);
  const plugin = shippedFrom(copy, available);
  return replaceCopy(settings, copy, {
    ...copy,
    base: plugin,
    profile: { ...plugin, id: copyId },
  });
}

/** Keeps the user's copy as it is, taking the plugin's version as seen. */
export function keepCopy(
  settings: ProcessSettings,
  copyId: string,
  available: readonly ProcessProfile[],
): ProcessSettings {
  const copy = findCopy(settings, copyId);
  return replaceCopy(settings, copy, {
    ...copy,
    base: shippedFrom(copy, available),
  });
}

/**
 * Deletes a copy. The plugin's profile takes its place wherever the copy
 * was on, unless it is on there already, where only the copy goes and the
 * profile keeps its place, or the plugin no longer ships it.
 */
export function deleteCopy(
  settings: ProcessSettings,
  copyId: string,
  available: readonly ProcessProfile[],
): ProcessSettings | undefined {
  const copy = findCopy(settings, copyId);
  // A retired id put back would turn on by itself if the plugin shipped it again.
  const shipped = available.some((entry) => entry.id === copy.from);
  const swapped = mapLists(settings, (ids) =>
    uniqueIds(
      shipped && !ids.includes(copy.from)
        ? ids.map((id) => (id === copyId ? copy.from : id))
        : ids.filter((id) => id !== copyId),
    ),
  );
  return compact({
    ...swapped,
    copies: (settings.copies ?? []).filter((entry) => entry !== copy),
  });
}

/** One line of a comparison between two versions of a profile. */
export interface ProcessCompareLine {
  kind: "same" | "added" | "removed";
  text: string;
}

const PROFILE_KEYS = Object.keys(processProfileSchema.shape);

/** A profile as the comparison shows it: JSON in the manifest's order, no id. */
function compareText(profile: ProcessProfile): string[] {
  const entries = Object.entries(profile).filter(([key]) => key !== "id");
  entries.sort(
    ([left], [right]) =>
      PROFILE_KEYS.indexOf(left) - PROFILE_KEYS.indexOf(right),
  );
  return JSON.stringify(Object.fromEntries(entries), null, 2).split("\n");
}

/**
 * The lines one version of a profile adds and removes from another, between
 * the lines both share. A line that only gains or loses its trailing comma
 * counts as unchanged. Profiles are short, so a plain longest common
 * subsequence does.
 */
export function compareProfiles(
  before: ProcessProfile,
  after: ProcessProfile,
): ProcessCompareLine[] {
  const left = compareText(withDefaults(before));
  const right = compareText(withDefaults(after));
  const key = (line: string) => line.replace(/,$/, "");
  // common[i][j]: the longest common run of left[i..] and right[j..].
  const common = Array.from({ length: left.length + 1 }, () =>
    new Array<number>(right.length + 1).fill(0),
  );
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      common[i]![j] =
        key(left[i]!) === key(right[j]!)
          ? common[i + 1]![j + 1]! + 1
          : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
    }
  }
  const lines: ProcessCompareLine[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (
      i < left.length &&
      j < right.length &&
      key(left[i]!) === key(right[j]!)
    ) {
      lines.push({ kind: "same", text: right[j]! });
      i += 1;
      j += 1;
    } else if (
      j < right.length &&
      (i === left.length || common[i]![j + 1]! > common[i + 1]![j]!)
    ) {
      lines.push({ kind: "added", text: right[j]! });
      j += 1;
    } else {
      lines.push({ kind: "removed", text: left[i]! });
      i += 1;
    }
  }
  return lines;
}

/** A comparison line, or a run of unchanged lines folded away. */
export type ProcessCompareRow =
  ProcessCompareLine | { kind: "folded"; count: number };

/**
 * A comparison with only `context` unchanged lines kept on each side of a
 * change, so a change deep in a long profile shows at once.
 */
export function foldUnchanged(
  lines: readonly ProcessCompareLine[],
  context = 3,
): ProcessCompareRow[] {
  const near = lines.map(() => false);
  lines.forEach((line, index) => {
    if (line.kind === "same") return;
    for (
      let at = Math.max(0, index - context);
      at <= Math.min(lines.length - 1, index + context);
      at += 1
    ) {
      near[at] = true;
    }
  });
  const rows: ProcessCompareRow[] = [];
  lines.forEach((line, index) => {
    if (near[index]) {
      rows.push(line);
      return;
    }
    const last = rows.at(-1);
    if (last?.kind === "folded") last.count += 1;
    else rows.push({ kind: "folded", count: 1 });
  });
  return rows;
}

function readIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return uniqueIds(
    value.filter((id): id is string => typeof id === "string" && id !== ""),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A stored copy, or undefined when it isn't one this Ajour can read. */
function readCopy(value: unknown): ProcessProfileCopy | undefined {
  if (!isRecord(value) || typeof value.from !== "string") return undefined;
  if (!isRecord(value.profile)) return undefined;
  const copyId = value.profile.id;
  if (typeof copyId !== "string" || !isCopyId(copyId)) return undefined;
  const base = storedProcessProfileSchema.safeParse(value.base);
  const profile = storedProcessProfileSchema.safeParse({
    ...value.profile,
    id: value.from,
  });
  if (!base.success || !profile.success || base.data.id !== value.from) {
    return undefined;
  }
  return {
    from: value.from,
    base: base.data,
    profile: { ...profile.data, id: copyId },
  };
}

function readPeople(value: unknown): BacklogPerson[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    const person = backlogPersonSchema.safeParse(raw);
    return person.success ? [person.data] : [];
  });
}

function readCopies(value: unknown): ProcessProfileCopy[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap((raw) => {
    const copy = readCopy(raw);
    if (!copy || seen.has(copy.profile.id)) return [];
    seen.add(copy.profile.id);
    return [copy];
  });
}

/**
 * The stored settings by connection id, keeping what can be read. A
 * connection with nothing on is left out.
 */
export function normalizeProcessSettings(
  value: unknown,
): Record<string, ProcessSettings> | undefined {
  if (!isRecord(value)) return undefined;
  const result = emptyRecord<ProcessSettings>();
  for (const [connectionId, raw] of Object.entries(value)) {
    if (!isRecord(raw)) continue;
    const projects = emptyRecord<string[]>();
    if (isRecord(raw.projects)) {
      for (const [name, ids] of Object.entries(raw.projects)) {
        const read = readIds(ids);
        if (read) projects[name] = read;
      }
    }
    const settings = compact({
      profileIds: readIds(raw.profileIds) ?? [],
      projects,
      copies: readCopies(raw.copies),
      agentAccounts: readPeople(raw.agentAccounts),
    });
    if (settings) result[connectionId] = settings;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/** Who an item is assigned to, as a With rule reads it. */
export type ProcessAssignee = "me" | "agent" | "someoneElse" | "nobody";

/**
 * What the item tells of its assignee: `unknown` when the plugin doesn't
 * send assignees, or when the item is assigned to a person while the
 * user's own account isn't known. No rule's assignee matches it.
 */
export type ProcessAssigneeFact = ProcessAssignee | "unknown";

/** What a profile's With rules read of an item. */
export interface ProcessWithFacts {
  labels: readonly string[];
  state: string;
  assignee: ProcessAssigneeFact;
  itemType?: string;
  /** Done or dropped, from the state bucket or the plugin's state category. */
  done: boolean;
}

/** The With a change asks for: the keys of a profile's `withChanges`. */
export type ProcessWithTarget = keyof NonNullable<
  ProcessProfile["withChanges"]
>;

/**
 * Who has an item under one profile's With rules (ADR 0033): rules in
 * order, every condition given must hold, first match wins, no match is
 * nobody.
 */
export function withUnderRules(
  profile: ProcessProfile,
  item: ProcessWithFacts,
): ProcessWith {
  const rule = profile.with.find(({ when }) => {
    if (when.labels && !when.labels.some((l) => hasLabel(item.labels, l))) {
      return false;
    }
    if (when.states && !when.states.includes(item.state)) return false;
    if (when.assignee && when.assignee !== item.assignee) return false;
    if (
      when.itemTypes &&
      (item.itemType === undefined || !when.itemTypes.includes(item.itemType))
    ) {
      return false;
    }
    if (when.done !== undefined && when.done !== item.done) return false;
    return true;
  });
  return rule?.with ?? "nobody";
}

export type ProcessWithPlan =
  | {
      kind: "write";
      /** What to write to the tracker. */
      change: ProcessWithChange;
      /** The item as it will read once the change is written. */
      after: ProcessWithFacts;
    }
  | { kind: "refused"; reason: string };

/** How a sentence names who has an item: "put it with an agent". */
export const WITH_WORDS: Record<ProcessWith, string> = {
  you: "you",
  agent: "an agent",
  someoneElse: "someone else",
  nobody: "nobody",
};

/**
 * Whether a source state is done or dropped by the plugin's state category,
 * or undefined when the plugin doesn't say.
 */
export type ProcessStateDone = (state: string) => boolean | undefined;

function applyWithChange(
  profile: ProcessProfile,
  item: ProcessWithFacts,
  change: ProcessWithChange,
  stateDone: ProcessStateDone | undefined,
): ProcessWithFacts {
  const kept = item.labels.filter(
    (label) => !hasLabel(change.removeLabels, label),
  );
  const labels = [
    ...kept,
    ...(change.addLabels ?? []).filter((label) => !hasLabel(kept, label)),
  ];
  const assignee: ProcessAssigneeFact =
    change.assignee === "unassigned"
      ? "nobody"
      : change.assignee === "unchanged" || change.assignee === undefined
        ? item.assignee
        : change.assignee;
  if (change.state === undefined) return { ...item, labels, assignee };
  const bucket = profile.stateBuckets?.[change.state];
  const done =
    bucket !== undefined
      ? isFinished(bucket)
      : (stateDone?.(change.state) ?? item.done);
  return { ...item, labels, assignee, state: change.state, done };
}

/**
 * Putting an item with agent, you or nobody under one profile. The
 * profile's change is applied in memory and With read again with the same
 * profile's rules: when it gives the asked With, the change comes back to
 * write; otherwise the change is refused with a reason, because a profile
 * can decide who has an item by what it is (a Wayfinder research item is
 * an agent's whoever claims it). A state the profile doesn't bucket falls
 * back to the plugin's state category, through `stateDone`; only a state
 * neither knows keeps the item's done-ness.
 */
export function planWithChange(
  profile: ProcessProfile,
  item: ProcessWithFacts,
  target: ProcessWithTarget,
  stateDone?: ProcessStateDone,
): ProcessWithPlan {
  const change = profile.withChanges?.[target];
  if (!change) {
    return {
      kind: "refused",
      reason: `${profile.name} doesn't say how to put an item with ${WITH_WORDS[target]}.`,
    };
  }
  const after = applyWithChange(profile, item, change, stateDone);
  const result = withUnderRules(profile, after);
  if (result !== target) {
    return {
      kind: "refused",
      reason: `${profile.name} can't put this item with ${WITH_WORDS[target]}: its rules would leave it with ${WITH_WORDS[result]}.`,
    };
  }
  return { kind: "write", change, after };
}
