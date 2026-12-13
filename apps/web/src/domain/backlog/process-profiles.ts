import {
  backlogPersonSchema,
  normalizeSourceStatusKey,
  processProfileSchema,
  type BacklogPerson,
  type BacklogSpecTrees,
  type PluginsOverview,
  type ProcessProfile,
  type ProcessStateBucket,
  type SpecTreeRule,
  type ProcessWith,
  type ProcessWithChange,
} from "@ajour/shared";
import type {
  ProcessProfileCopy,
  ProcessSettings,
} from "@/domain/backlog/process-settings";
import {
  getWorkItemHierarchy,
  isSubitem,
  type WorkItemHierarchy,
} from "@/domain/backlog/work-item-hierarchy";
import type { LocalWorkflowState, LocalWorkItem } from "@/domain/local-state";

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
 * wait on the user (#1079), and each spec's Spec progress (#1078). The
 * later parts of the spec (Needs you's reasons, blocking order, With
 * changes and create-as) extend the reading `readProcess` returns.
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
function isDoneUnder(profile: ProcessProfile, item: LocalWorkItem) {
  const bucket =
    item.sourceStatusLabel !== undefined
      ? profile.stateBuckets?.[item.sourceStatusLabel]
      : undefined;
  return bucket !== undefined
    ? bucket === "done" || bucket === "dropped"
    : item.status === "archived";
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
    return (item.labels ?? []).some((label) => labels.includes(label.name));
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
        const waits =
          item.status !== "archived" &&
          item.source !== "manual" &&
          withOf(item)?.with === "you" &&
          !isDoneUnder(spec.profile, item);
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
    const { profile } = placeOf(item)!.spec;
    const change = profile.withChanges?.agent;
    if (!change) return undefined;
    const connection = connections.get(item.sourceConnectionId ?? "");
    const tool = connection?.toolName ?? "This connection's plugin";
    const writes = connection?.writes;
    const refused = (reason: string): ProcessHandBack => ({
      kind: "refused",
      reason,
    });

    const known = item.labels?.map((label) => label.name);
    const addLabels = (change.addLabels ?? []).filter(
      (name) => !known?.includes(name),
    );
    const removeLabels = (change.removeLabels ?? []).filter(
      (name) => known === undefined || known.includes(name),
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
      ...(settle.assignee !== undefined ? { assignee: settle.assignee } : {}),
    };
    const facts = withFactsOf(profile, settled, connection);
    const {
      state: changeState,
      assignee: changeAssignee,
      ...labelChange
    } = change;
    const profileChange: ProcessWithChange = {
      ...labelChange,
      ...(chosenState === undefined && changeState !== undefined
        ? { state: changeState }
        : {}),
      assignee: settle.assignee === undefined ? changeAssignee : "unchanged",
    };
    const stateDone: ProcessStateDone | undefined = settle.states
      ? (name) => settle.states!.find((state) => state.name === name)?.done
      : undefined;
    const plan = planWithChange(
      {
        ...profile,
        withChanges: { ...profile.withChanges!, agent: profileChange },
      },
      facts,
      "agent",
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

    const before = facts.assignee;
    let assignee: BacklogPerson | null | undefined;
    if (profileChange.assignee === "me" && before !== "me") {
      if (!connection?.viewer) {
        return refused(
          `Ajour doesn't know your ${connection?.toolName ?? "tracker"} account yet. It learns it on the next full sync.`,
        );
      }
      assignee = connection.viewer;
    } else if (profileChange.assignee === "agent" && before !== "agent") {
      const account = connection?.settings?.agentAccounts?.[0];
      if (!account) {
        return refused(
          "Choose an agent account for this connection in Settings, so Ajour knows whom to assign.",
        );
      }
      assignee = account;
    } else if (
      profileChange.assignee === "unassigned" &&
      item.assignee !== null
    ) {
      assignee = null;
    }
    if (assignee !== undefined) {
      if (!writes?.assignee) return refused(`${tool} can't write assignees.`);
      written.assignee = assignee;
    }

    if (plan.kind === "refused") return plan;
    return { kind: "handBack", change: written };
  }

  return {
    withOf,
    handBackOf,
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
    isOn(connectionId) {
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
    },
    profilesFor,
  };
}

/** A profile's spec rule as the plugin reads it: `showAs` stays here. */
function specTreeRule({ spec }: ProcessProfile): SpecTreeRule {
  if (spec.itemTypes) return { itemTypes: [...spec.itemTypes] };
  if (spec.labels) return { labels: [...spec.labels] };
  return { treeTop: true };
}

/**
 * The spec trees a full sync of the connection asks its plugin for (ADR
 * 0036): the spec rules of the profiles on, the connection's and each
 * source project's own, once each in the user's order. Undefined while no
 * profile is on, so the sync stays the user's own items.
 */
export function specTreeScopeOf(
  connection: ProcessConnection,
): BacklogSpecTrees | undefined {
  const process = readProcess({ connections: [connection] });
  if (!process.isOn(connection.connectionId)) return undefined;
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
  const base = processProfileSchema.safeParse(value.base);
  const profile = processProfileSchema.safeParse({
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
    if (when.labels && !when.labels.some((l) => item.labels.includes(l))) {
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

const WITH_WORDS: Record<ProcessWith, string> = {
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
    (label) => !change.removeLabels?.includes(label),
  );
  const labels = [
    ...kept,
    ...(change.addLabels ?? []).filter((label) => !kept.includes(label)),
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
      ? bucket === "done" || bucket === "dropped"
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
