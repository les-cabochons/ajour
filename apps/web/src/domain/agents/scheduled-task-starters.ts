import type { ScheduledTaskCapture } from "@ajour/shared/scheduled-tasks";
import { DAILY_COMMITS_STARTER } from "./scheduled-tasks";

/*
 * The starters Settings › Scheduled tasks offers while it has no task
 * (#1024, #1025): each fills the Add dialog with a name, a prompt and what
 * the run reads, which the user can change before saving. The commits
 * starter reads today's git commits; the meeting starters read today's
 * meetings, map them to projects, skip time already entered and add the
 * rest in one create_entries call.
 */

/** What a starter fills the Add dialog with; the rest keeps its default. */
export interface ScheduledTaskDraft {
  name: string;
  prompt: string;
  time?: string;
  days?: readonly number[];
  browser?: boolean;
  capture?: ScheduledTaskCapture;
}

export interface ScheduledTaskStarter {
  id: string;
  /** The starter's button, as the user's request. */
  label: string;
  draft: ScheduledTaskDraft;
}

/** How either starter turns today's meetings into entries, once read. */
const MEETINGS_TO_ENTRIES = `Then:
1. Keep only the meetings I attend today. Skip all-day events, declined or cancelled meetings, focus time, lunch and anything that looks private.
2. Read today's entries with list_time_entries, and skip each meeting whose time an entry already covers.
3. Read my projects and tasks with list_projects, and the entries of the last two weeks with list_time_entries. Give each meeting the project and task an entry with the same or a similar note had before, or the one its title clearly names.
4. Add every matched meeting at once with one create_entries call, from its start to its end, with its title as the note.
5. Leave out a meeting you can't place with confidence, and add nothing when there's no meeting left.
End with one short paragraph: what you added and today's total, and what you left out and why.`;

/** The browser starter's prompt: the user's web calendar, read only. */
export const CALENDAR_STARTER_PROMPT = `Open my calendar in the browser: Outlook on the web (https://outlook.office.com/calendar) or Google Calendar (https://calendar.google.com), whichever I'm signed in to. Read today's events in the day view. Only read: don't accept, decline, create or change anything there. If I'm not signed in, stop and say so.
${MEETINGS_TO_ENTRIES}`;

/** The desktop app starter's prompt: the attached capture of Outlook. */
export const OUTLOOK_STARTER_PROMPT = `The attached image is a screenshot of my Outlook calendar, taken just now. Read today's meetings from it: their titles and their start and end times. If it doesn't show today's calendar, or you can't read it, say so and add nothing.
${MEETINGS_TO_ENTRIES}`;

export const SCHEDULED_TASK_STARTERS: readonly ScheduledTaskStarter[] = [
  {
    id: "commits",
    label: "Turn today's commits into entries",
    draft: DAILY_COMMITS_STARTER,
  },
  {
    id: "calendar",
    label: "Add today's meetings from my calendar",
    draft: {
      name: "Today's meetings",
      prompt: CALENDAR_STARTER_PROMPT,
      browser: true,
    },
  },
  {
    id: "outlook",
    label: "Add today's meetings from Outlook",
    draft: {
      name: "Outlook meetings",
      prompt: OUTLOOK_STARTER_PROMPT,
      capture: { window: "Calendar", app: "Outlook" },
    },
  },
];
