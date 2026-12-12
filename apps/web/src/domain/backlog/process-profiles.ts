import type {
  ProcessProfile,
  ProcessWith,
  ProcessWithChange,
} from "@ajour/shared";

/**
 * The process profile module (ADR 0035, spec #1067). It is the one place
 * that answers what a turned-on process profile says about the backlog.
 * Everything here is pure: list, board, sidebar, peek, spec page and MCP
 * tools all ask `readProcess`, and never apply a profile's rules
 * themselves.
 *
 * This first part answers which profiles are on where. The later parts of
 * the spec (levels and specs, With, Needs you, Spec progress, blocking
 * order, With changes and create-as) extend the reading `readProcess`
 * returns.
 */

/**
 * The profiles a connection turns on, by id, in order: the first whose spec
 * rule matches an item makes it a spec. A source project can override the
 * list, the same scope as the workflow-state mappings; an empty override
 * turns every profile off there.
 */
export interface ProcessSettings {
  profileIds: string[];
  /**
   * Source project name → its own ordered list. A project can be named
   * like an object's member (`constructor`, `__proto__`): read it with
   * `projectOverride`, and build it with the functions here, which keep the
   * record free of a prototype.
   */
  projects?: Record<string, string[]>;
}

/** A record without a prototype, so any project name is a plain key. */
function emptyRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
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
}

/** Where an item sits: its connection and its source project. */
export interface ProcessItemRef {
  sourceConnectionId?: string;
  sourceProjectName?: string;
}

export interface ProcessReading {
  /** Whether the connection turns any profile on, for any source project. */
  isOn(connectionId: string): boolean;
  /** The profiles on for an item's source project, in the user's order. */
  profilesFor(ref: ProcessItemRef): readonly ProcessProfile[];
}

const NONE: readonly ProcessProfile[] = [];

export function readProcess(input: {
  connections: readonly ProcessConnection[];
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
      connection.available.map((entry) => [entry.id, entry]),
    );
    const profiles = ids.flatMap((id) => {
      const entry = byId.get(id);
      return entry ? [entry] : [];
    });
    resolved.set(key, profiles);
    return profiles;
  }

  return {
    isOn(connectionId) {
      const connection = connections.get(connectionId);
      if (!connection?.settings) return false;
      const { profileIds, projects = {} } = connection.settings;
      const shipped = new Set(connection.available.map((entry) => entry.id));
      return [profileIds, ...Object.values(projects)]
        .flat()
        .some((id) => shipped.has(id));
    },
    profilesFor,
  };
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
  if (settings.profileIds.length === 0 && !hasProjects) return undefined;
  return {
    profileIds: settings.profileIds,
    ...(hasProjects ? { projects } : {}),
  };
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

function readIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return uniqueIds(
    value.filter((id): id is string => typeof id === "string" && id !== ""),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
    });
    if (settings) result[connectionId] = settings;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/** Who an item is assigned to, as a With rule reads it. */
export type ProcessAssignee = "me" | "agent" | "someoneElse" | "nobody";

/** What a profile's With rules read of an item. */
export interface ProcessWithFacts {
  labels: readonly string[];
  state: string;
  assignee: ProcessAssignee;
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
  const assignee: ProcessAssignee =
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
