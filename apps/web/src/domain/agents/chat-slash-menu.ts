import type { AgentTaskStatus } from "@ajour/shared/agent-runs";
import { calendarPrompt } from "./chat-images";

/** Where a starter's request names the shown week, as "the week of Nov 23". */
export const WEEK_TOKEN = "{week}";

/*
 * The composer's slash menu (the agent panel): "/" at the start of an
 * empty composer lists the chat's starters, which put an editable request
 * in the composer, then each plugin's agent tasks, which start their run.
 * What follows the slash narrows the list by the command or a word of its
 * name.
 */

export interface ChatStarter {
  kind: "starter";
  command: string;
  label: string;
  /** The request the composer gets, for the user to finish or send. */
  prompt: string;
}

export interface ChatTaskItem {
  kind: "task";
  command: string;
  label: string;
  task: AgentTaskStatus;
}

export type SlashMenuItem = ChatStarter | ChatTaskItem;

export const CHAT_STARTERS: readonly ChatStarter[] = [
  {
    kind: "starter",
    command: "/rename",
    label: "Rename entries",
    prompt: "Rename these entries to ",
  },
  {
    kind: "starter",
    command: "/move",
    label: "Move entries to a project",
    prompt: "Move these entries to ",
  },
  {
    kind: "starter",
    command: "/split",
    label: "Split an entry",
    prompt: "Split this entry into ",
  },
  {
    kind: "starter",
    command: "/gaps",
    label: "Fill the week's gaps",
    prompt:
      "Find the days of this week that are short of their target and suggest entries to fill them from my backlog and the week's other entries. Ask me before adding anything.",
  },
  {
    kind: "starter",
    command: "/calendar",
    label: "Fill the week from a calendar screenshot",
    prompt: calendarPrompt(WEEK_TOKEN),
  },
  {
    kind: "starter",
    command: "/schedule",
    label: "Schedule a task",
    prompt: "Every weekday at 18:00, ",
  },
  {
    kind: "starter",
    command: "/notes",
    label: "Write missing notes",
    prompt:
      "Write a note for each entry of this week that has none, from what I worked on. Show me the notes before you save them.",
  },
];

/** The slash and what follows it, while the composer holds only that. */
export function slashQuery(draft: string): string | undefined {
  const match = /^\/([^\s/]*)$/.exec(draft);
  return match ? match[1]!.toLowerCase() : undefined;
}

/** "Enter in Workday" as `/enter-in-workday`. */
function taskCommand(label: string) {
  const slug = label
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return `/${slug || "task"}`;
}

function matches(item: { command: string; label: string }, query: string) {
  if (!query) return true;
  if (item.command.slice(1).startsWith(query)) return true;
  return item.label
    .toLowerCase()
    .split(/\s+/)
    .some((word) => word.startsWith(query));
}

/** The menu for `query`: the starters, then the plugin tasks, each matching. */
export function slashMenuItems(
  query: string,
  tasks: readonly AgentTaskStatus[],
): { starters: ChatStarter[]; tasks: ChatTaskItem[] } {
  const seen = new Set(CHAT_STARTERS.map((starter) => starter.command));
  const taskItems = tasks.map((task): ChatTaskItem => {
    let command = taskCommand(task.label);
    for (let suffix = 2; seen.has(command); suffix += 1) {
      command = `${taskCommand(task.label)}-${suffix}`;
    }
    seen.add(command);
    return { kind: "task", command, label: task.label, task };
  });
  return {
    starters: CHAT_STARTERS.filter((starter) => matches(starter, query)),
    tasks: taskItems.filter((item) => matches(item, query)),
  };
}

/** About how long a plugin task takes, as its row says. */
export function describeTaskEstimate(minutes: number): string {
  if (minutes <= 0) return "";
  if (minutes < 60) return `about ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `about ${hours} h` : `about ${hours} h ${rest} min`;
}
