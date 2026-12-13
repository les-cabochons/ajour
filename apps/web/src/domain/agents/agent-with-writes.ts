import type { BacklogPerson } from "@ajour/shared";
import type { ProcessHandBackChange } from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";

/**
 * The rules behind the tools that change who has a backlog item (#1085):
 * the reason's comment, whether a change writes anything, what a sync may
 * change under a planned write, and which person a name means.
 */

/**
 * The reason's comment: it starts with the profile's marker once, so Needs
 * you reads it back, with no spaces before a marker the reason already
 * starts with. A profile with no marker posts the reason as written.
 */
export function markedReason(marker: string | undefined, reason: string) {
  if (!marker) return reason;
  const trimmed = reason.trimStart();
  return trimmed.startsWith(marker) ? trimmed : `${marker} ${reason}`;
}

/** Whether the change writes anything to the tracker. */
export function writesAnything(change: ProcessHandBackChange) {
  return (
    change.addLabels !== undefined ||
    change.removeLabels !== undefined ||
    change.state !== undefined ||
    change.assignee !== undefined
  );
}

/**
 * What a planned write reads of an item, which a sync may change before the
 * write goes: the same key means the plan still holds.
 */
export const trackerFieldsKey = (item: LocalWorkItem) =>
  JSON.stringify([
    item.labels,
    item.assignee,
    item.otherAssignees,
    item.sourceStatusLabel,
    item.status,
  ]);

/** Whether a person is named `wanted`: their id, email or name, any case. */
function isNamed(person: BacklogPerson, wanted: string) {
  const key = wanted.trim().toLowerCase();
  return [person.id, person.email, person.displayName].some(
    (value) => value !== undefined && value.toLowerCase() === key,
  );
}

/** The people exactly named `wanted`, each once by id. */
export function peopleNamed(
  people: readonly BacklogPerson[],
  wanted: string,
): BacklogPerson[] {
  const exact = people.filter((person) => isNamed(person, wanted));
  return exact.filter(
    (person, index) =>
      exact.findIndex((other) => other.id === person.id) === index,
  );
}
