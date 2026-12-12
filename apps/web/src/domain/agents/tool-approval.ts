import type { ToolApproval } from "@ajour/shared/agent-runs";
import {
  getLocalProjectDisplayName,
  type LocalAppState,
} from "@/domain/local-state";
import { formatCompactDuration } from "@/domain/time/duration";
import { formatShortLocalDate, getWeekOf } from "@/domain/time/local-date";

/*
 * The question an Ask chat's card asks before a write runs (#1040), such
 * as "Add 1h30 to Acme · Design on Nov 24?". It reads the call's input with
 * what this window knows, so the card names projects, entries and work items
 * the way the timesheet shows them. A call it can't read better still asks,
 * by the tool's name.
 */

const MINUTE = 60_000;

/** What the card's question may name, from this window's store. */
export interface ApprovalNames {
  projects: LocalAppState["projects"];
  timesheetEntries: LocalAppState["timesheetEntries"];
  workItems: LocalAppState["workItems"];
  /** The agent tasks Ajour offers, for start_agent_task. */
  agentTasks: readonly { pluginId: string; taskId: string; label: string }[];
  /** The current year, which short dates leave out. */
  year: number;
}

type Input = Record<string, unknown>;

const text = (value: unknown) =>
  typeof value === "string" && value ? value : undefined;

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

function day(names: ApprovalNames, value: unknown) {
  const date = text(value);
  return date ? formatShortLocalDate(date, names.year) : undefined;
}

/** "Acme · Design", or the project alone; undefined when unknown here. */
function taskLabel(
  names: ApprovalNames,
  projectId: string | undefined,
  taskId: string | undefined,
) {
  const project = names.projects.find((item) => item._id === projectId);
  if (!project) return undefined;
  const name = getLocalProjectDisplayName(project);
  const task = project.tasks.find((item) => item._id === taskId);
  return task ? `${name} · ${task.name}` : name;
}

function projectLabel(names: ApprovalNames, input: Input) {
  return taskLabel(names, text(input.projectId), text(input.taskId));
}

function workItemTitle(names: ApprovalNames, value: unknown) {
  const id = text(value);
  const item = id && names.workItems.find((candidate) => candidate._id === id);
  return item ? `“${item.title}”` : undefined;
}

/** "the Acme · Design entry of Nov 24", or "an entry" when unknown here. */
function entryPhrase(names: ApprovalNames, value: unknown) {
  const id = text(value);
  const entry =
    id && names.timesheetEntries.find((candidate) => candidate._id === id);
  if (!entry) return "an entry";
  const label = taskLabel(names, entry.projectId, entry.taskId);
  const date = formatShortLocalDate(entry.localDate, names.year);
  return label ? `the ${label} entry of ${date}` : `the entry of ${date}`;
}

function entriesPhrase(names: ApprovalNames, ids: unknown) {
  const list = Array.isArray(ids) ? ids : [];
  return list.length === 1
    ? entryPhrase(names, list[0])
    : plural(list.length, "entry", "entries");
}

function minutesOf(value: unknown) {
  return typeof value === "number" ? value : 0;
}

function addEntries(names: ApprovalNames, list: readonly Input[]) {
  const total = formatCompactDuration(
    list.reduce((sum, entry) => sum + minutesOf(entry.minutes), 0) * MINUTE,
  );
  const projects = new Set(list.map((entry) => text(entry.projectId)));
  const where =
    projects.size === 1
      ? (projectLabel(names, { projectId: list[0]!.projectId }) ?? "a project")
      : plural(projects.size, "project");
  return `Add ${plural(list.length, "entry", "entries")}, ${total}, to ${where}?`;
}

function startAgentTask(names: ApprovalNames, input: Input) {
  const task = names.agentTasks.find(
    (candidate) =>
      candidate.pluginId === input.pluginId &&
      candidate.taskId === input.taskId,
  );
  if (!task) return `Start the agent task ${text(input.taskId) ?? ""}?`;
  const weekOf = text(input.weekOf);
  const week = weekOf
    ? `the week of ${formatShortLocalDate(getWeekOf(weekOf), names.year)}`
    : "this week";
  return `Start ${task.label} for ${week}?`;
}

/** The card's question for `approval`'s call, ending in a question mark. */
export function describeToolApproval(
  approval: Pick<ToolApproval, "tool" | "input">,
  names: ApprovalNames,
): string {
  const { tool, input } = approval;
  const item = () => workItemTitle(names, input.workItemId) ?? "an item";
  switch (tool) {
    case "start_timer": {
      const on =
        workItemTitle(names, input.workItemId) ?? projectLabel(names, input);
      return on ? `Start a timer on ${on}?` : "Start an empty timer?";
    }
    case "stop_timer":
      return "Stop the running timer?";
    case "discard_timer":
      return "Discard the running timer and its time?";
    case "edit_running_entry":
      return "Change the running entry?";
    case "continue_entry":
      return `Continue ${entryPhrase(names, input.entryId)}?`;
    case "create_entry": {
      const minutes = formatCompactDuration(minutesOf(input.minutes) * MINUTE);
      const to = projectLabel(names, input) ?? "a project";
      return `Add ${minutes} to ${to} on ${day(names, input.date) ?? "a day"}?`;
    }
    case "create_entries": {
      const list = Array.isArray(input.entries)
        ? (input.entries as Input[])
        : [];
      return list.length > 0 ? addEntries(names, list) : "Add entries?";
    }
    case "edit_entry":
      return `Change ${entryPhrase(names, input.entryId)}?`;
    case "edit_entries": {
      const changes = Array.isArray(input.changes)
        ? (input.changes as Input[])
        : [];
      return `Change ${entriesPhrase(
        names,
        changes.map((change) => change.entryId),
      )}?`;
    }
    case "move_entry":
      return `Move ${entryPhrase(names, input.entryId)} to ${
        day(names, input.date) ?? "another day"
      }?`;
    case "duplicate_entry": {
      const to = day(names, input.date);
      return `Copy ${entryPhrase(names, input.entryId)}${to ? ` to ${to}` : ""}?`;
    }
    case "delete_entries":
      return `Delete ${entriesPhrase(names, input.entryIds)}?`;
    case "mark_entries_committed": {
      const changes = Array.isArray(input.changes) ? input.changes : [];
      return `Mark ${plural(changes.length, "entry", "entries")} as saved in the external timesheet?`;
    }
    case "submit_week":
      return `Submit the week of ${day(names, input.weekOf) ?? "this week"}?`;
    case "undo":
      return "Undo the agent's change?";
    case "create_work_item":
      return `Create the item “${text(input.title) ?? ""}”?`;
    case "edit_work_item":
      return `Change ${item()}?`;
    case "move_work_item":
      return `Move ${item()} to another state?`;
    case "settle_work_item":
      return `Settle ${item()}?`;
    case "unsettle_work_item":
      return `Reopen ${item()}?`;
    case "post_work_item_comment":
      return `Comment on ${item()}?`;
    case "snooze_work_item":
      return `Snooze ${item()}?`;
    case "unsnooze_work_item":
      return `Wake ${item()}?`;
    case "archive_work_item":
      return `Archive ${item()}?`;
    case "restore_work_item":
      return `Restore ${item()}?`;
    case "create_scheduled_task":
      return `Schedule “${text(input.name) ?? ""}”?`;
    case "delete_scheduled_task":
      return "Delete a scheduled task?";
    case "start_agent_task":
      return startAgentTask(names, input);
    default:
      return `Run ${tool}?`;
  }
}
