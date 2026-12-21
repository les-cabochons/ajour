import { z } from "zod";
import { AGENT_TURN_MESSAGE_MAX, chatIdSchema } from "./agent-runs.ts";

/*
 * Scheduled tasks (#1020): a prompt Ajour runs at a time of day, on chosen
 * days, in a time zone. The local API keeps them in its state file and
 * records each occurrence once; the window decides when one is due
 * (`apps/web/src/domain/agents/scheduled-tasks.ts`) and runs it as a
 * timesheet chat. A time that passed while Ajour was closed is recorded as
 * skipped, unless the task runs missed times (#1158), and then it runs late.
 * See ADR 0030 and ADR 0041. This file holds what the API and the window
 * both read: the schemas and their limits.
 */

/** The longest name, as Settings shows it on the row and the chat's title. */
export const SCHEDULED_TASK_NAME_MAX = 80;
/** The longest prompt: one agent turn's message. */
export const SCHEDULED_TASK_PROMPT_MAX = AGENT_TURN_MESSAGE_MAX;
/** The most scheduled tasks the local API keeps. */
export const SCHEDULED_TASKS_MAX = 50;
/** The longest summary or reason a run records, such as "6 entries". */
export const SCHEDULED_RUN_NOTE_MAX = 200;
/** The longest window or app match a desktop app capture keeps. */
export const SCHEDULED_CAPTURE_MATCH_MAX = 120;
/** The longest path of the app a capture starts. */
export const SCHEDULED_CAPTURE_LAUNCH_MAX = 1024;
/** The most missed times one task runs late, and the most days it looks back. */
export const SCHEDULED_CATCH_UP_MAX = 30;

const isTimeZone = (value: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

/** "HH:mm", on the 24-hour clock. */
export const scheduledTaskTimeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "A time is HH:mm, from 00:00 to 23:59.");

/** Days of the week, 0 for Sunday to 6 for Saturday, as `Date.getDay`. */
export const scheduledTaskDaysSchema = z
  .array(z.number().int().min(0).max(6))
  .min(1, "Pick at least one day.")
  .max(7)
  .transform((days) => [...new Set(days)].sort((a, b) => a - b));

/** An IANA time zone, such as "America/Montreal". */
export const scheduledTaskTimeZoneSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isTimeZone, "Unknown time zone.");

const noteSchema = z.string().trim().min(1).max(SCHEDULED_RUN_NOTE_MAX);

/** How a run of a scheduled task went. `running` is a claim not yet ended. */
export const scheduledRunOutcomeSchema = z.enum([
  "running",
  "done",
  "failed",
  "skipped",
  "stopped",
]);
export type ScheduledRunOutcome = z.infer<typeof scheduledRunOutcomeSchema>;

/** A scheduled task's last run: the occurrence it claimed, and how it went. */
export const scheduledRunSchema = z.object({
  /** The instant the run was for, as ISO 8601: the time it was due, or Run now's. */
  occurrence: z.string().datetime(),
  /** When the local API recorded its claim or its end. */
  at: z.number(),
  /**
   * When the local API recorded its claim (#1158), which tells a late run,
   * a missed time run after Ajour opened, from one claimed on time. Older
   * records have none: their claim came with their time.
   */
  claimedAt: z.number().optional(),
  outcome: scheduledRunOutcomeSchema,
  /** The timesheet chat it runs in. */
  chat: chatIdSchema.optional(),
  /** What it did, such as "6 entries". */
  summary: noteSchema.optional(),
  /** Why it failed or was skipped, such as "Ajour was closed". */
  reason: noteSchema.optional(),
});
export type ScheduledRun = z.infer<typeof scheduledRunSchema>;

/**
 * The most key presses a capture makes before it reads the window, and
 * again after it (#1046).
 */
export const SCHEDULED_KEYS_MAX = 5;

/** The modifiers a press may hold, in the order its one form names them. */
const KEY_MODIFIERS = ["Ctrl", "Alt", "Shift", "Cmd"] as const;
type KeyModifier = (typeof KEY_MODIFIERS)[number];

const MODIFIER_ALIASES: Readonly<Record<string, KeyModifier>> = {
  ctrl: "Ctrl",
  control: "Ctrl",
  ctl: "Ctrl",
  alt: "Alt",
  option: "Alt",
  opt: "Alt",
  shift: "Shift",
  cmd: "Cmd",
  command: "Cmd",
  meta: "Cmd",
  "⌘": "Cmd",
};

/** The named keys a press may end with, by what a user may type. */
const NAMED_KEYS: Readonly<Record<string, string>> = {
  up: "Up",
  arrowup: "Up",
  uparrow: "Up",
  down: "Down",
  arrowdown: "Down",
  downarrow: "Down",
  left: "Left",
  arrowleft: "Left",
  leftarrow: "Left",
  right: "Right",
  arrowright: "Right",
  rightarrow: "Right",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pgup: "PageUp",
  pagedown: "PageDown",
  pagedn: "PageDown",
  pgdn: "PageDown",
  pgdown: "PageDown",
  tab: "Tab",
  escape: "Escape",
  esc: "Escape",
};

/**
 * Keys never pressed. The user chooses the others, and what they do in
 * their app is theirs: Alt+S sends a draft in classic Outlook.
 */
const REFUSED_KEYS = new Set(["enter", "return", "delete", "del", "backspace"]);

const REFUSED_KEY_MESSAGE = "Ajour never presses Enter, Delete or Backspace.";

const unreadable = (press: string) =>
  `Ajour can't press "${press}". Press a letter, a digit, F1–F12, an arrow, Home, End, Page Up, Page Down, Tab or Escape, with Ctrl, Alt or Shift.`;

/** One press in its one form, such as "Ctrl+Shift+A", or why not. */
function readKeyPress(press: string): { press: string } | { error: string } {
  const modifiers = new Set<KeyModifier>();
  let key: string | undefined;
  for (const part of press.split("+")) {
    const name = part.toLowerCase();
    const modifier = MODIFIER_ALIASES[name];
    if (modifier) {
      modifiers.add(modifier);
      continue;
    }
    if (REFUSED_KEYS.has(name)) return { error: REFUSED_KEY_MESSAGE };
    const named = /^[a-z0-9]$/.test(name)
      ? name.toUpperCase()
      : /^f([1-9]|1[0-2])$/.test(name)
        ? name.toUpperCase()
        : NAMED_KEYS[name];
    if (!named || key !== undefined) return { error: unreadable(press) };
    key = named;
  }
  if (key === undefined) return { error: unreadable(press) };
  return {
    press: [...KEY_MODIFIERS.filter((one) => modifiers.has(one)), key].join(
      "+",
    ),
  };
}

/**
 * The keys a task presses in the app's window before reading it, or after
 * it (#1046), as typed in Settings: presses apart by commas or spaces, each a key with
 * optional modifiers, "Ctrl+2, Tab". Answers each in its one form
 * ("Ctrl+2"), or the first reason one can't be pressed. `mac: false`
 * refuses Cmd, which only macOS has; left out, Cmd is read.
 */
export function parseScheduledKeys(
  text: string,
  options: { mac?: boolean } = {},
): { keys: string[] } | { error: string } {
  const presses = text
    .replace(/\s*\+\s*/g, "+")
    .replace(/\b(page|pg)\s+(up|down|dn)\b/gi, "$1$2")
    .replace(/\b(up|down|left|right)\s+arrow\b/gi, "$1arrow")
    .replace(/\barrow\s+(up|down|left|right)\b/gi, "arrow$1")
    .split(/[\s,]+/)
    .filter(Boolean);
  if (presses.length > SCHEDULED_KEYS_MAX) {
    return { error: `At most ${SCHEDULED_KEYS_MAX} presses.` };
  }
  const keys: string[] = [];
  for (const press of presses) {
    const read = readKeyPress(press);
    if ("error" in read) return read;
    if (options.mac === false && read.press.split("+").includes("Cmd")) {
      return { error: "Cmd is a macOS key: use Ctrl." };
    }
    keys.push(read.press);
  }
  return { keys };
}

/** The saved presses as the field shows them: "Ctrl+2, Tab". */
export function formatScheduledKeys(keys: readonly string[]): string {
  return keys.join(", ");
}

/** One press, saved in its one form: "ctrl+2" is kept as "Ctrl+2". */
export const scheduledKeyPressSchema = z
  .string()
  .max(40)
  .transform((value, context) => {
    const read = parseScheduledKeys(value);
    if ("error" in read || read.keys.length !== 1) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "error" in read ? read.error : unreadable(value.trim()),
      });
      return z.NEVER;
    }
    return read.keys[0]!;
  });

/**
 * The desktop app a run reads (#1025): at run time Ajour brings up the
 * window whose title holds `window` (and whose app is `app`, when set),
 * captures that window only, and sends the capture as the first message's
 * image. The agent reads the capture; it never clicks or types in the app.
 */
export const scheduledTaskCaptureSchema = z
  .object({
    /** Words the window's title holds, such as "Calendar". */
    window: z
      .string()
      .trim()
      .min(1, "Say which window to read.")
      .max(SCHEDULED_CAPTURE_MATCH_MAX),
    /**
     * The app that shows it, such as "Outlook": its program's name, or
     * words its title holds.
     */
    app: z.string().trim().min(1).max(SCHEDULED_CAPTURE_MATCH_MAX).optional(),
    /**
     * The app to start when no window matches, as the user picked it in
     * the system's file dialog: a Windows .exe or .lnk, a macOS .app.
     */
    launch: z.string().min(1).max(SCHEDULED_CAPTURE_LAUNCH_MAX).optional(),
    /**
     * Keys Ajour presses in the app's window before it reads it (#1046),
     * such as "Ctrl+2" for Outlook's calendar. Only Settings sets them, as
     * only Settings sets the window.
     */
    keys: z
      .array(scheduledKeyPressSchema)
      .min(1)
      .max(SCHEDULED_KEYS_MAX)
      .optional(),
    /**
     * Keys Ajour presses in the same window once the capture is over
     * (#1046), to put the app back, such as "Ctrl+1" for Outlook's mail.
     * The same rules as `keys`, and only Settings sets them.
     */
    keysAfter: z
      .array(scheduledKeyPressSchema)
      .min(1)
      .max(SCHEDULED_KEYS_MAX)
      .optional(),
  })
  .strict();
export type ScheduledTaskCapture = z.infer<typeof scheduledTaskCaptureSchema>;

/**
 * Whether two captures read the same window: an edit of the window's words,
 * the app, the app to start or the keys it presses, before or after,
 * makes a run's claim stale, as a prompt's does.
 */
export function sameScheduledCapture(
  left: Partial<ScheduledTaskCapture> | undefined,
  right: Partial<ScheduledTaskCapture> | undefined,
): boolean {
  if (!left || !right) return !left && !right;
  return (
    left.window === right.window &&
    left.app === right.app &&
    left.launch === right.launch &&
    (left.keys ?? []).join(" ") === (right.keys ?? []).join(" ") &&
    (left.keysAfter ?? []).join(" ") === (right.keysAfter ?? []).join(" ")
  );
}

/**
 * "Run missed times" (#1158): when Ajour was closed at the task's times, it
 * runs the latest `runs` of them once it opens, oldest first, one after the
 * other, among those of the last `days` days. Without it, a missed time is
 * skipped.
 */
export const scheduledTaskCatchUpSchema = z
  .object({
    runs: z
      .number()
      .int("Use a whole number.")
      .min(1, "Run at least 1 missed time.")
      .max(
        SCHEDULED_CATCH_UP_MAX,
        `Run at most ${SCHEDULED_CATCH_UP_MAX} missed times.`,
      ),
    days: z
      .number()
      .int("Use a whole number.")
      .min(1, "Look back at least 1 day.")
      .max(
        SCHEDULED_CATCH_UP_MAX,
        `Look back at most ${SCHEDULED_CATCH_UP_MAX} days.`,
      ),
  })
  .strict();
export type ScheduledTaskCatchUp = z.infer<typeof scheduledTaskCatchUpSchema>;

/** What Run missed times starts with: the latest missed time, of the last 7 days. */
export const DEFAULT_CATCH_UP: ScheduledTaskCatchUp = { runs: 1, days: 7 };

/** Whether two tasks run the same missed times. */
export function sameScheduledCatchUp(
  left: ScheduledTaskCatchUp | undefined,
  right: ScheduledTaskCatchUp | undefined,
): boolean {
  return left?.runs === right?.runs && left?.days === right?.days;
}

export const scheduledTaskSchema = z.object({
  id: z.string().min(1).max(64),
  name: z
    .string()
    .trim()
    .min(1, "Give the task a name.")
    .max(SCHEDULED_TASK_NAME_MAX),
  prompt: z
    .string()
    .trim()
    .min(1, "Write the prompt Ajour sends.")
    .max(SCHEDULED_TASK_PROMPT_MAX),
  time: scheduledTaskTimeSchema,
  days: scheduledTaskDaysSchema,
  timeZone: scheduledTaskTimeZoneSchema,
  enabled: z.boolean(),
  /**
   * "Use the browser" (#1025): its runs get the Playwright MCP server, as a
   * plugin's agent task does, so the agent can open the user's web pages.
   */
  browser: z.boolean(),
  /** "Read a desktop app" (#1025): the window each run captures. */
  capture: scheduledTaskCaptureSchema.optional(),
  /** "Run missed times" (#1158); without it a missed time is skipped. */
  catchUp: scheduledTaskCatchUpSchema.optional(),
  /** "settings", or the name of the agent client that added it (#1023). */
  createdBy: z.string().trim().min(1).max(SCHEDULED_TASK_NAME_MAX),
  createdAt: z.number(),
  /**
   * The instant its times count from: when it was added, turned on, or its
   * time, days, time zone or missed times changed. A time before it is
   * neither run nor skipped, so turning a task on never records a skip for
   * the day before.
   */
  activeFrom: z.number(),
  lastRun: scheduledRunSchema.optional(),
});
export type ScheduledTask = z.infer<typeof scheduledTaskSchema>;

/** A new scheduled task, as Settings sends it. */
export const scheduledTaskInputSchema = z
  .object({
    name: scheduledTaskSchema.shape.name,
    prompt: scheduledTaskSchema.shape.prompt,
    time: scheduledTaskTimeSchema,
    days: scheduledTaskDaysSchema,
    timeZone: scheduledTaskTimeZoneSchema,
    enabled: z.boolean().optional(),
    browser: z.boolean().optional(),
    /** The window to read; null reads none, as a change that removes it. */
    capture: scheduledTaskCaptureSchema.nullable().optional(),
    /** The missed times to run; null skips them, as a change that removes it. */
    catchUp: scheduledTaskCatchUpSchema.nullable().optional(),
  })
  .strict();
export type ScheduledTaskInput = z.input<typeof scheduledTaskInputSchema>;
/** A new scheduled task as the API parsed it. */
export type ScheduledTaskCreate = z.output<typeof scheduledTaskInputSchema>;

/** A change to a scheduled task: only what it names. */
export const scheduledTaskUpdateSchema = scheduledTaskInputSchema
  .partial()
  .strict()
  .refine((update) => Object.keys(update).length > 0, "Nothing to change.");
export type ScheduledTaskUpdate = z.input<typeof scheduledTaskUpdateSchema>;
/** A change to a scheduled task as the API parsed it. */
export type ScheduledTaskChange = z.output<typeof scheduledTaskUpdateSchema>;

/**
 * A window claims an occurrence before it runs it, or records it as
 * skipped. The local API records it only once: a second claim of the same
 * or an earlier occurrence, or any claim while a run still goes, is refused.
 */
export const scheduledRunClaimSchema = z
  .object({
    /**
     * `scheduled` for a time the window found due, or a missed one it
     * records as skipped; `now` for Run now. A scheduled claim names the
     * task's `activeFrom` the window read, and the local API refuses it
     * once the task is off or its times changed since.
     */
    kind: z.enum(["scheduled", "now"]),
    activeFrom: z.number().optional(),
    occurrence: z.string().datetime(),
    outcome: z.enum(["running", "skipped"]),
    chat: chatIdSchema.optional(),
    reason: noteSchema.optional(),
  })
  .strict();
export type ScheduledRunClaim = z.infer<typeof scheduledRunClaimSchema>;

/** How a claimed run ended, recorded only on the run it claimed. */
export const scheduledRunEndSchema = z
  .object({
    occurrence: z.string().datetime(),
    outcome: z.enum(["done", "failed", "stopped"]),
    chat: chatIdSchema.optional(),
    summary: noteSchema.optional(),
    reason: noteSchema.optional(),
  })
  .strict();
export type ScheduledRunEnd = z.infer<typeof scheduledRunEndSchema>;
/** How a run ended, before the occurrence it ended names. */
export type ScheduledRunEnding = Omit<ScheduledRunEnd, "occurrence">;

/** `createdBy` of a task added in Settings › Scheduled tasks. */
export const CREATED_IN_SETTINGS = "settings";
/** `createdBy` of a task Ajour's own timesheet chat added (#1023). */
export const CREATED_IN_CHAT = "chat";

/**
 * The agent client a task's row names, "Added by Claude Code", or
 * undefined for a task added in Settings or by Ajour's own chat.
 */
export function scheduledTaskAddedBy(
  task: Pick<ScheduledTask, "createdBy">,
): string | undefined {
  return task.createdBy === CREATED_IN_SETTINGS ||
    task.createdBy === CREATED_IN_CHAT
    ? undefined
    : task.createdBy;
}

/*
 * How a schedule reads, the same in Settings and in the agent tools'
 * answers and receipts: "Weekdays at 18:00". Plain words, never "rule".
 */

/** The days of the week, Monday first, by their number (0 is Sunday). */
export const WEEK_DAYS: readonly {
  day: number;
  short: string;
  name: string;
}[] = [
  { day: 1, short: "Mon", name: "Monday" },
  { day: 2, short: "Tue", name: "Tuesday" },
  { day: 3, short: "Wed", name: "Wednesday" },
  { day: 4, short: "Thu", name: "Thursday" },
  { day: 5, short: "Fri", name: "Friday" },
  { day: 6, short: "Sat", name: "Saturday" },
  { day: 0, short: "Sun", name: "Sunday" },
];

/** A new task runs on weekdays. */
export const DEFAULT_SCHEDULED_DAYS: readonly number[] = [1, 2, 3, 4, 5];

/** "18:00" as "18:00", and "09:05" as "9:05". */
export function describeScheduledTime(time: string): string {
  return time.replace(/^0(\d)/, "$1");
}

/** "Every day", "Weekdays", "Weekends", or the days: "Mon, Wed". */
export function describeScheduledDays(days: readonly number[]): string {
  const set = new Set(days);
  if (set.size === 7) return "Every day";
  const same = (list: readonly number[]) =>
    list.length === set.size && list.every((day) => set.has(day));
  if (same(DEFAULT_SCHEDULED_DAYS)) return "Weekdays";
  if (same([0, 6])) return "Weekends";
  return WEEK_DAYS.filter(({ day }) => set.has(day))
    .map(({ short }) => short)
    .join(", ");
}

/** "Weekdays at 18:00", "Every day at 9:00", "Mon, Wed at 9:00". */
export function describeSchedule(task: {
  time: string;
  days: readonly number[];
}): string {
  return `${describeScheduledDays(task.days)} at ${describeScheduledTime(task.time)}`;
}
