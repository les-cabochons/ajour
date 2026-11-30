import type { AgentTaskStatus } from "@ajour/shared/agent-runs";
import {
  getLocalProjectDisplayName,
  type LocalProject,
  type LocalTimesheetEntry,
  type WeeklyCapacityTargets,
} from "@/domain/local-state";
import {
  formatClockDuration,
  formatCompactDuration,
} from "@/domain/time/duration";
import { formatShortLocalDate, getWeekDates } from "@/domain/time/local-date";
import { getDayTargetMs } from "@/domain/time/week-pace";
import { isNonWorkingDay } from "@/domain/time/working-days";
import { calendarPrompt } from "./chat-images";
import { describeTaskEstimate } from "./chat-slash-menu";

/*
 * The agent panel's home: the shown week's saved total against its target,
 * a line of what the week still needs, and the requests that would fix it,
 * each found from the week's own entries so that every line is true. A
 * request fills the composer; a plugin's agent task starts its run.
 */

export type ChatSuggestion =
  | {
      kind: "prompt";
      id: "calendar" | "notes" | "fill" | "tidy";
      title: string;
      detail: string;
      /** The request the composer gets. */
      prompt: string;
    }
  | {
      kind: "task";
      id: string;
      title: string;
      detail: string;
      task: AgentTaskStatus;
      /** Why the task can't start now, as its button would say. */
      disabledReason?: string;
    };

export interface WeekBrief {
  weekOf: string;
  /** Saved time in the week: a running entry counts once it is saved. */
  totalMs: number;
  /** The week's capacity target, 0 when Settings › General sets none. */
  targetMs: number;
  /** What the week still needs, each true, in the order they are joined. */
  findings: string[];
  suggestions: ChatSuggestion[];
}

export interface WeekBriefInput {
  weekOf: string;
  today: string;
  entries: readonly Pick<
    LocalTimesheetEntry,
    "_id" | "localDate" | "durationMs" | "note" | "projectId" | "taskId"
  >[];
  projects: readonly Pick<
    LocalProject,
    "_id" | "name" | "displayName" | "tasks"
  >[];
  capacityTargets: WeeklyCapacityTargets;
  /** The week was submitted, so its entries can't change. */
  submitted: boolean;
  /** The plugins' agent tasks. */
  tasks: readonly AgentTaskStatus[];
  /** Why no task can start now, such as a run already going. */
  tasksBlocked?: string;
}

/** The most rows the home suggests. */
export const SUGGESTIONS_MAX = 6;

const WEEKDAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

const plural = (count: number, one: string, many: string) =>
  count === 1 ? `1 ${one}` : `${count} ${many}`;

/** "Thu and Fri", "Mon, Wed and Fri". */
function joinWords(words: readonly string[]) {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

function labelOf(
  projects: WeekBriefInput["projects"],
  entry: Pick<LocalTimesheetEntry, "projectId" | "taskId">,
) {
  const project = projects.find((item) => item._id === entry.projectId);
  if (!project) return "";
  const task = project.tasks.find((item) => item._id === entry.taskId);
  const name = getLocalProjectDisplayName(project);
  return task ? `${name} / ${task.name}` : name;
}

/** A note as its spelling-blind key: "Daily stand-up" and "daily standup" meet. */
const noteKey = (note: string) =>
  note.toLowerCase().replace(/[^\p{Letter}\p{Number}]+/gu, "");

/** The most common of `values`, the first one on a tie. */
function mostCommon(values: readonly string[]) {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best = values[0]!;
  for (const [value, count] of counts) {
    if (count > counts.get(best)!) best = value;
  }
  return best;
}

/** Notes spelled more than one way in the week, the largest group first. */
function untidyNotes(
  entries: WeekBriefInput["entries"],
  projects: WeekBriefInput["projects"],
) {
  const groups = new Map<string, WeekBriefInput["entries"][number][]>();
  for (const entry of entries) {
    const note = entry.note?.trim();
    if (!note) continue;
    const key = noteKey(note);
    if (!key) continue;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return [...groups.values()]
    .map((group) => {
      const spellings = group.map((entry) => entry.note!.trim());
      return {
        count: group.length,
        spellings: [...new Set(spellings)],
        name: mostCommon(spellings),
        projects: new Set(group.map((entry) => entry.projectId ?? "")).size,
        labels: new Set(group.map((entry) => labelOf(projects, entry))),
      };
    })
    .filter((group) => group.spellings.length > 1)
    .sort((left, right) => right.count - left.count);
}

/** The week's total, target, findings and suggestions. */
export function briefWeek(input: WeekBriefInput): WeekBrief {
  const weekDates = getWeekDates(input.weekOf);
  const inWeek = new Set(weekDates);
  const entries = input.entries.filter((entry) => inWeek.has(entry.localDate));
  const currentYear = Number(input.today.slice(0, 4));
  const byDate = new Map(weekDates.map((date) => [date, 0]));
  for (const entry of entries) {
    byDate.set(
      entry.localDate,
      byDate.get(entry.localDate)! + entry.durationMs,
    );
  }
  const totalMs = [...byDate.values()].reduce((sum, ms) => sum + ms, 0);
  const targetMs = weekDates.reduce(
    (sum, date) => sum + getDayTargetMs(input.capacityTargets, date),
    0,
  );

  const workingDays = weekDates.filter(
    (date) =>
      !isNonWorkingDay(input.capacityTargets, date) &&
      getDayTargetMs(input.capacityTargets, date) > 0,
  );
  // A day counts as short once it is over: today can still fill up.
  const shortDays = workingDays
    .filter((date) => date < input.today)
    .map((date) => ({
      date,
      name: WEEKDAY_NAMES[weekDates.indexOf(date)]!,
      loggedMs: byDate.get(date)!,
      targetMs: getDayTargetMs(input.capacityTargets, date),
    }))
    .filter((day) => day.loggedMs < day.targetMs);
  const unnoted = entries.filter((entry) => !entry.note?.trim());
  const untidy = untidyNotes(entries, input.projects);
  const weekDone = workingDays.length > 0 && workingDays.at(-1)! <= input.today;

  const findings: string[] = [];
  if (!input.submitted) {
    if (shortDays.length === 1) {
      const [day] = shortDays;
      findings.push(
        `${day!.name} is ${formatCompactDuration(day!.targetMs - day!.loggedMs)} short`,
      );
    } else if (shortDays.length > 1) {
      findings.push(`${shortDays.length} days are short`);
    }
    if (unnoted.length > 0) {
      findings.push(
        unnoted.length === 1
          ? "1 entry has no note"
          : `${unnoted.length} entries have no note`,
      );
    }
    if (weekDone && totalMs > 0) findings.push("not submitted yet");
  }
  if (findings[0]) {
    findings[0] = findings[0][0]!.toUpperCase() + findings[0].slice(1);
  }

  const weekName = `the week of ${formatShortLocalDate(input.weekOf, currentYear)}`;
  const suggestions: ChatSuggestion[] = [];
  if (!input.submitted) {
    suggestions.push({
      kind: "prompt",
      id: "calendar",
      title: "Fill the week from your calendar",
      detail: "Paste a screenshot",
      prompt: calendarPrompt(weekName),
    });
  }
  if (!input.submitted && unnoted.length > 0) {
    const days = [
      ...new Set(
        unnoted
          .map((entry) => entry.localDate)
          .sort()
          .map((date) => WEEKDAY_NAMES[weekDates.indexOf(date)]!.slice(0, 3)),
      ),
    ];
    const labels = new Set(
      unnoted.map((entry) => labelOf(input.projects, entry)),
    );
    const [label] = labels;
    suggestions.push({
      kind: "prompt",
      id: "notes",
      title: `Write notes for ${plural(unnoted.length, "entry", "entries")}`,
      detail: [joinWords(days), labels.size === 1 && label ? label : ""]
        .filter(Boolean)
        .join(", "),
      prompt: `Write a note for each entry of ${weekName} that has none, from what I worked on. Show me the notes before you save them.`,
    });
  }
  if (!input.submitted && untidy[0]) {
    const group = untidy[0];
    suggestions.push({
      kind: "prompt",
      id: "tidy",
      title: `Tidy the “${group.name}” entries`,
      detail: [
        `${group.count} named ${group.spellings.length} ways`,
        group.projects > 1 ? `on ${group.projects} projects` : "",
      ]
        .filter(Boolean)
        .join(", "),
      prompt: `Give the entries of ${weekName} named ${joinWords(group.spellings.map((spelling) => `“${spelling}”`))} one name, “${group.name}”.${group.labels.size > 1 ? " Ask me whether they should all go to one project and task." : ""}`,
    });
  }
  const lastShort = shortDays.at(-1);
  if (!input.submitted && lastShort) {
    const missing = formatCompactDuration(
      lastShort.targetMs - lastShort.loggedMs,
    );
    suggestions.push({
      kind: "prompt",
      id: "fill",
      title: `Fill ${lastShort.name}'s ${missing}`,
      detail: `${formatClockDuration(lastShort.loggedMs)} of ${formatClockDuration(lastShort.targetMs)} logged`,
      prompt: `${lastShort.name}, ${formatShortLocalDate(lastShort.date, currentYear)} is ${missing} short of its target. Suggest entries to fill it from my backlog and the week's other entries, and add them once I agree.`,
    });
  }
  for (const task of input.tasks) {
    const blocker = input.tasksBlocked ?? task.blockers[0];
    suggestions.push({
      kind: "task",
      id: `${task.pluginId}/${task.taskId}`,
      title: task.label,
      detail:
        blocker ??
        [
          `${task.pluginName} plugin`,
          describeTaskEstimate(task.estimateMinutes),
        ]
          .filter(Boolean)
          .join(" · "),
      task,
      ...(blocker ? { disabledReason: blocker } : {}),
    });
  }

  return {
    weekOf: input.weekOf,
    totalMs,
    targetMs,
    findings,
    suggestions: suggestions.slice(0, SUGGESTIONS_MAX),
  };
}
