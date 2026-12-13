import {
  normalizeSourceStatusKey,
  type BacklogPerson,
  type BacklogSettleState,
} from "@ajour/shared";
import type { BacklogSettleChange } from "@/domain/backlog/backlog-item-lifecycle";
import type { ProcessHandBackChange } from "@/domain/backlog/process-profiles";
import type { PriorityLevel } from "@/domain/backlog/priority";
import { parsePriorityInput } from "@/features/backlog/backlog-task-editor";

export interface SettleStateGroup {
  category: string;
  states: BacklogSettleState[];
}

/**
 * The Undo toast's title for a settle: what it did besides settling, then
 * "settled" or "archived", such as "Commented, assigned to Ana Silva and
 * settled". `assignee` is the new one, null when unassigned, or undefined
 * when the settle kept it. `handedBack` when it applied the profile's
 * hand-back (#1082).
 */
export function settleToastTitle({
  archived,
  commented,
  assignee,
  handedBack = false,
}: {
  archived: boolean;
  commented: boolean;
  assignee?: BacklogPerson | null;
  handedBack?: boolean;
}) {
  const outcome = archived ? "archived" : "settled";
  const done = [
    commented ? "commented" : undefined,
    handedBack ? "handed back" : undefined,
    assignee === undefined
      ? undefined
      : assignee === null
        ? "unassigned"
        : `assigned to ${assignee.displayName}`,
  ].filter((part): part is string => part !== undefined);
  if (done.length === 0) return `Backlog item ${outcome}`;
  const title = `${done.join(", ")} and ${outcome}`;
  return title.charAt(0).toUpperCase() + title.slice(1);
}

/** Names in a sentence: "a", "a and b", "a, b and c". */
function listed(names: readonly string[]) {
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * What a hand-back writes, as the settle dialog's Hand back chip tells it:
 * "Adds ready-for-agent and removes ready-for-human".
 */
export function describeHandBack(
  change: ProcessHandBackChange,
  item: AssignedItem = {},
) {
  const replaced = item.otherAssignees?.length ? item.assignee : undefined;
  const parts = [
    change.addLabels?.length ? `adds ${listed(change.addLabels)}` : undefined,
    change.removeLabels?.length
      ? `removes ${listed(change.removeLabels)}`
      : undefined,
    change.state ? `moves to ${change.state.name}` : undefined,
    change.assignee === undefined
      ? undefined
      : change.assignee === null
        ? replaced
          ? `unassigns ${replaced.displayName}`
          : "unassigns it"
        : replaced
          ? `assigns ${change.assignee.displayName} in place of ${replaced.displayName}`
          : `assigns ${change.assignee.displayName}`,
  ].filter((part): part is string => part !== undefined);
  if (parts.length === 0) return "Nothing to change in the source";
  const text = listed(parts);
  const stays =
    change.assignee !== undefined
      ? staysAssigned(item, change.assignee)
      : undefined;
  return (
    text.charAt(0).toUpperCase() + text.slice(1) + (stays ? `. ${stays}` : "")
  );
}

/** Who an item is assigned to, as the settle dialog tells it. */
export interface AssignedItem {
  assignee?: BacklogPerson | null;
  otherAssignees?: readonly BacklogPerson[];
}

/**
 * "Sam stays assigned", for an item's other assignees, which a settle keeps,
 * leaving out the one it assigns.
 */
function staysAssigned(item: AssignedItem, chosen: BacklogPerson | null) {
  const others = (item.otherAssignees ?? []).filter(
    (person) => person.id !== chosen?.id,
  );
  if (others.length === 0) return undefined;
  return `${listed(others.map((person) => person.displayName))} ${
    others.length === 1 ? "stays" : "stay"
  } assigned`;
}

/**
 * What choosing an assignee in the settle dialog does to an item assigned
 * to several people (#1082): it replaces the one Ajour shows, and the
 * others stay. Undefined when the item has no other assignee, or the
 * choice changes nothing.
 */
export function describeAssigneeChange(
  item: AssignedItem,
  chosen: BacklogPerson | null | undefined,
) {
  if (!item.otherAssignees?.length || chosen === undefined || !item.assignee) {
    return undefined;
  }
  if (chosen?.id === item.assignee.id) return undefined;
  const replaced = item.assignee.displayName;
  const stays = staysAssigned(item, chosen);
  const change =
    chosen === null
      ? `Unassigns ${replaced}.`
      : `Assigns ${chosen.displayName} in place of ${replaced}.`;
  return stays ? `${change} ${stays}.` : change;
}

/** Groups states by category, in the order the plugin listed them. */
export function groupSettleStates(
  states: BacklogSettleState[],
): SettleStateGroup[] {
  const groups: SettleStateGroup[] = [];
  for (const state of states) {
    const group = groups.find(
      (candidate) => candidate.category === state.category,
    );
    if (group) {
      group.states.push(state);
    } else {
      groups.push({ category: state.category, states: [state] });
    }
  }
  return groups;
}

export function findSettleState(
  states: BacklogSettleState[],
  name: string | undefined,
) {
  if (!name?.trim()) return undefined;
  const key = normalizeSourceStatusKey(name);
  return states.find((state) => normalizeSourceStatusKey(state.name) === key);
}

export function isSettleStateDraftValid(
  states: BacklogSettleState[],
  stateName: string,
  sourceStatusLabel: string | undefined,
) {
  return (
    Boolean(findSettleState(states, stateName)) ||
    normalizeSourceStatusKey(stateName) ===
      normalizeSourceStatusKey(sourceStatusLabel ?? "")
  );
}

/**
 * Turns the settle dialog's fields into a change. A level other than the
 * one the item shows is passed on, and the domain writes it only when it
 * differs from the source's, so the source's own level takes back a level
 * still waiting. The plugin picks the source value. Returns null for an
 * unsupported changed state, an invalid level, or a priority clear, which
 * plugins cannot write.
 */
export function buildSettleChange(
  states: BacklogSettleState[],
  stateName: string,
  priorityInput: string,
  current: {
    sourceStatusLabel?: string;
    importedPriority?: PriorityLevel;
    /** Null when no one has the item; absent when the plugin hasn't said. */
    assignee?: BacklogPerson | null;
  },
  /** The picked person, null for Unassigned, or undefined to keep the item's. */
  assignee?: BacklogPerson | null,
): BacklogSettleChange | null {
  if (!isSettleStateDraftValid(states, stateName, current.sourceStatusLabel))
    return null;
  const level = parsePriorityInput(priorityInput);
  if (level === null) {
    return null;
  }
  if (level === undefined && current.importedPriority !== undefined) {
    return null;
  }

  const state = findSettleState(states, stateName);
  const reassigned =
    assignee !== undefined &&
    (current.assignee === undefined ||
      (current.assignee?.id ?? null) !== (assignee?.id ?? null));
  return {
    state: state ? { name: state.name, done: state.done } : undefined,
    priority: level !== current.importedPriority ? level : undefined,
    ...(reassigned ? { assignee } : {}),
  };
}
