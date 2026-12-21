import { z } from "zod";
import {
  backlogCommentBodySchema,
  backlogReactionSchema,
} from "./backlog-comments.ts";
import {
  BACKLOG_CREATE_DESCRIPTION_MAX,
  backlogCreateItemRequestSchema,
} from "./backlog-create.ts";
import {
  processStateBucketSchema,
  processWithSchema,
} from "./process-profiles.ts";
import {
  WORKTREE_CLEAN_UP_DELAYS,
  worktreeStartInSchema,
} from "./worktrees.ts";

/**
 * Contracts between the local API's MCP endpoint and the renderer that runs
 * Ajour's data tools. See docs/specs/2026-10-14-ajour-mcp-design.md.
 */

const ISO_DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

/** A real local calendar date, such as 2026-10-14. 2026-02-29 is refused. */
export const isoDateSchema = z
  .string()
  .regex(ISO_DATE_SHAPE, "Use a date such as 2026-10-14.")
  .refine(isRealCalendarDate, "That day does not exist in the calendar.");

/**
 * True when the date survives a parse and format round trip in UTC. A value
 * that is not shaped like a date passes: the regex above already reports it.
 */
function isRealCalendarDate(value: string) {
  if (!ISO_DATE_SHAPE.test(value)) return true;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)
  );
}

/**
 * What a data tool answers when no Ajour window holds the bridge, and when the
 * window did not answer in time. Clients such as the terminal read them as
 * "Ajour is not reachable", not as a refusal.
 */
export const BRIDGE_UNAVAILABLE_MESSAGE =
  "Open the Ajour window to use this tool.";
export const BRIDGE_TIMEOUT_MESSAGE = "Ajour did not answer in time.";
/** How long the local API waits for the window's answer to a tool call. */
export const BRIDGE_CALL_TIMEOUT_MS = 10_000;
/**
 * The tools whose answer may take longer, by how long the API waits for it:
 * `refresh_work_items` reads up to 50 items and their spec trees from their
 * trackers, one sync per connection, after any sync of the same items that
 * runs already (#1087). `run_scheduled_task` answers once the run's chat
 * started, after Ajour captured the desktop app's window the task reads,
 * which can wait 20 seconds for the app to start (ADR 0031).
 * `sync_connection` runs each sync Sync now runs on the connection, one
 * after the other, each waiting on its plugin (#1171). `send_held_change`
 * waits for the tracker, and an estimate's send is a sync of its item.
 */
export const BRIDGE_CALL_TIMEOUTS_MS: Readonly<Record<string, number>> = {
  refresh_work_items: 60_000,
  run_scheduled_task: 60_000,
  sync_connection: 120_000,
  send_held_change: 60_000,
  // The calendar tools may wait for the calendar plugin to read a week,
  // which it may take up to 30 seconds to do (#1167).
  list_calendar_suggestions: 40_000,
  accept_calendar_suggestions: 40_000,
  dismiss_calendar_suggestions: 40_000,
  hide_calendar_meeting: 40_000,
  forget_calendar_meeting: 40_000,
};

/**
 * Whether the call creates an item in a tracker (#1091): `create_spec`, and
 * `create_work_item` with `source`. Such a call goes at once, so one that
 * timed out may still have created it.
 */
export function isTrackerCreate(tool: string, input: unknown): boolean {
  if (tool === "create_spec") return true;
  const source = (input as { source?: unknown } | null)?.source;
  return tool === "create_work_item" && source !== undefined && source !== null;
}

/** An agent client as Settings lists it. The token is never part of it. */
export const mcpClientSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  createdAt: z.number(),
  lastUsedAt: z.number().optional(),
});
export type McpClient = z.infer<typeof mcpClientSchema>;

export const mcpSettingsSchema = z.object({
  enabled: z.boolean(),
  clients: z.array(mcpClientSchema),
});
export type McpSettings = z.infer<typeof mcpSettingsSchema>;

export const mcpSettingsUpdateSchema = z.object({ enabled: z.boolean() });

export const mcpClientCreateRequestSchema = z.object({
  name: z.string().trim().min(1).max(80),
});

/** The only place the token appears. Ajour keeps its hash. */
export const mcpClientCreateResponseSchema = z.object({
  client: mcpClientSchema,
  token: z.string().min(1),
});
export type McpClientCreateResponse = z.infer<
  typeof mcpClientCreateResponseSchema
>;

/** `ok` is false when the call had already timed out in the API. */
export const mcpBridgeResultAckSchema = z.object({ ok: z.boolean() });

/** The agent client behind a tool call, as the renderer and the panel see it. */
export const agentClientRefSchema = z.object({
  id: z.string(),
  name: z.string(),
});
export type AgentClientRef = z.infer<typeof agentClientRefSchema>;

/** A data tool call the API sends to the renderer. */
export const bridgeToolCallSchema = z.object({
  requestId: z.string().min(1),
  tool: z.string().min(1),
  input: z.unknown(),
  client: agentClientRefSchema,
  /**
   * The local API's tool call span, so the renderer's run of the call joins
   * its trace. Absent from an older API.
   */
  traceparent: z.string().optional(),
  /**
   * Set when the window must claim the call before it acts, such as a
   * draft comment of Deck's chat (#796): the local API decides, at the
   * claim, whether the call may still run. Absent from an older API.
   */
  claim: z.object({ turnId: z.string().min(1) }).optional(),
  /**
   * The conversation turn the call is part of, for a timesheet chat's
   * client: the window shows the call's write in that chat. Absent from an
   * older API and for every other client.
   */
  turn: z
    .object({ turnId: z.string().min(1), conversationId: z.string().min(1) })
    .optional(),
});
export type BridgeToolCall = z.infer<typeof bridgeToolCallSchema>;

/**
 * How long the local API waits for the window's answer to a call it
 * claimed: the window acts at once, so only a crash takes this long.
 */
export const BRIDGE_CLAIMED_CALL_TIMEOUT_MS = 60_000;

/** Why the local API refused the window's claim of a call. */
export const bridgeClaimRefusalReasons = [
  /** The API no longer waits for the call: it timed out, or was answered. */
  "call_not_waiting",
  /** The window already claimed the call. */
  "call_already_claimed",
  /** The claim named another turn than the call's. */
  "claim_turn_mismatch",
  /** The call's turn no longer runs, as after Stop. */
  "chat_turn_ended",
  /** The user no longer allows the repository with the turn's agent. */
  "consent_revoked",
] as const;
export type BridgeClaimRefusalReason =
  (typeof bridgeClaimRefusalReasons)[number];

/** The window asks to act on a call the API sent with `claim`. */
export const bridgeClaimRequestSchema = z.object({
  requestId: z.string().min(1),
  turnId: z.string().min(1),
});
export type BridgeClaimRequest = z.infer<typeof bridgeClaimRequestSchema>;

export const bridgeClaimResponseSchema = z.discriminatedUnion("granted", [
  z.object({ granted: z.literal(true) }),
  z.object({
    granted: z.literal(false),
    reason: z.enum(bridgeClaimRefusalReasons),
  }),
]);
export type BridgeClaimResponse = z.infer<typeof bridgeClaimResponseSchema>;

/**
 * What the renderer posts back. A refusal carries a sentence for the agent.
 * `failed` marks an unexpected exception in the renderer, which the API logs
 * as an error instead of a refusal.
 */
export const bridgeToolResultSchema = z.discriminatedUnion("ok", [
  z.object({
    requestId: z.string().min(1),
    ok: z.literal(true),
    output: z.unknown(),
    /** Set by write tools, for the activity list. Never a note. */
    activity: z
      .object({
        action: z.string(),
        objectId: z.string(),
        objectTitle: z.string(),
      })
      .optional(),
  }),
  z.object({
    requestId: z.string().min(1),
    ok: z.literal(false),
    error: z.string(),
    failed: z.literal(true).optional(),
  }),
]);
export type BridgeToolResult = z.infer<typeof bridgeToolResultSchema>;

/**
 * get_week_lines (#533): the Commit page's Workday lines, grouped as its
 * Group by control groups them. `weekOf` is any date in the week.
 */
export const weekLinesGroupBySchema = z.enum(["day-task", "day", "task"]);
const weekLinesInputSchema = z.object({
  weekOf: isoDateSchema,
  groupBy: weekLinesGroupBySchema.default("day-task"),
  /** Optional inclusive bounds within the week, applied before grouping. */
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
});

// Reads for the terminal (#532): day targets, pinned slots, commit-as names
// and short entry ids.

/** 4 to 32 lowercase hex characters: the start of an entry's short id. */
const shortIdPrefixSchema = z
  .string()
  .regex(
    /^[0-9a-f]{4,32}$/,
    "Use 4 to 32 lowercase hex characters, such as 3f2a9c1.",
  );

const terminalReadToolInputSchemas = {
  /** Every entry whose short id starts with `idPrefix`, on any day. */
  find_entries: z.object({ idPrefix: shortIdPrefixSchema }),
  /** The saved entry used most recently, on any day: what `last` names. */
  get_last_saved_entry: z.object({}),
} as const;

/**
 * The entry's short id: its UUID without dashes, or its whole id when it has
 * none. See entry-short-id.ts. Absent from an older Ajour.
 */
const shortIdShape = { shortId: z.string().optional() };

/** A day's target from Settings › General, in decimal hours. */
export const agentDayTargetSchema = z.object({
  date: z.string(),
  hours: z.number(),
});

/**
 * What a task's time commits as: its own name, another task's (`name`, the
 * name a plugin maps it to under the Commit page's Names choice), nothing
 * yet while it is Not known yet, or nothing ever when it or its project is
 * Local only. `unknown`: Ajour could not read its plugins in time, and the
 * task holds a plugin value that may rename it, so neither its own name nor
 * a mapped one is certain. Show it as unknown, never as its own name.
 */
export const agentCommitsAsSchema = z.object({
  kind: z.enum(["own", "task", "not-known-yet", "local-only", "unknown"]),
  name: z.string().optional(),
});
export type AgentCommitsAs = z.infer<typeof agentCommitsAsSchema>;

/**
 * A task's pinned slot, as list_projects gives it: 1 to 9 is that number
 * key, 10 is the key 0.
 */
const pinnedSlotNumberSchema = z.number().int().min(1).max(10);
export const agentProjectTaskSchema = z.object({
  taskId: z.string(),
  name: z.string(),
  /** The number key 1 to 9 is that slot; 0 is slot 10. Absent when unpinned. */
  pinnedSlot: pinnedSlotNumberSchema.optional(),
  commitsAs: agentCommitsAsSchema.optional(),
  /** Only with list_projects' `includeArchived`: Restore the task first. */
  archived: z.literal(true).optional(),
});

/** How a project's entries round: the step first, then the minimum. */
export const agentTimeRoundingSchema = z.object({
  /** `off` keeps the exact time, to the second. */
  mode: z.enum(["off", "nearest", "up", "down"]),
  stepMinutes: z.union([
    z.literal(1),
    z.literal(5),
    z.literal(10),
    z.literal(15),
  ]),
  /** 0 is no minimum. */
  minimumMinutes: z.union([
    z.literal(0),
    z.literal(5),
    z.literal(10),
    z.literal(15),
    z.literal(30),
    z.literal(60),
  ]),
});

export const agentProjectSchema = z.object({
  projectId: z.string(),
  /** The short name Ajour shows, the same as `displayName`. */
  name: z.string(),
  code: z.string().optional(),
  /** The name the external timesheet knows. */
  fullName: z.string().optional(),
  displayName: z.string().optional(),
  /** Its time never goes to the external timesheet. */
  localOnly: z.boolean().optional(),
  /** The user starred it. */
  favorite: z.literal(true).optional(),
  /** Its own rounding. Absent while it rounds as Settings › Time says. */
  rounding: agentTimeRoundingSchema.optional(),
  /** Only with list_projects' `includeArchived`: Restore the project first. */
  archived: z.literal(true).optional(),
  tasks: z.array(agentProjectTaskSchema),
});

/** A project's name, as an agent gives it. The project form sets no limit. */
const projectNameSchema = z.string().trim().min(1).max(500);

/** The longest plugin property value, as the Properties card keeps it. */
const PLUGIN_PROPERTY_VALUE_MAX = 240;

/**
 * A backlog item as a work item tool names it: Ajour's id, or the reference
 * its tracker shows, such as `AB#4123`, `owner/repo#12`, `PROJ-12` or the
 * item's URL. A reference Ajour hasn't synced yet is refreshed once on its
 * connection before the tool refuses.
 */
export const workItemReferenceShape = {
  item: z
    // Callers from before #1068 sent `workItemId`, which the schema strips.
    .string({
      required_error:
        "Required. Name the backlog item with `item`: replace `workItemId` with `item`.",
    })
    .trim()
    .min(1)
    .max(2_000)
    .describe(
      "The backlog item: Ajour's workItemId, or its tracker's reference, such as AB#4123, owner/repo#12, PROJ-12 or its URL. With a number alone, give `connection` when two connections could hold it.",
    ),
  connection: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "The connection the item is on, by its id or its name, for a number alone or a reference that two connections hold.",
    ),
};

/** The most specs list_specs gives at once. */
export const MAX_SPECS_PER_PAGE = 200;
/** The most rows of a spec's tree get_spec gives at once. */
export const MAX_SPEC_ROWS_PER_PAGE = 200;
/** The most items one refresh_work_items call names (#1087). */
export const MAX_REFRESHED_ITEMS = 50;
/** The most items one reorder_work_items call orders (#1168). */
export const MAX_REORDERED_ITEMS = 200;
/** The most blockers a read lists for one item; `blockerCount` has them all. */
export const MAX_LISTED_BLOCKERS = 20;
/** The most specs inside a spec's tree that get_spec names. */
export const MAX_SPECS_INSIDE = 50;

/** Input schemas of the read tools, by MCP tool name. */
export const readToolInputSchemas = {
  get_running_timer: z.object({}),
  list_time_entries: z.object({ from: isoDateSchema, to: isoDateSchema }),
  /** `includeArchived` lists archived projects and tasks too, marked as such. */
  list_projects: z.object({ includeArchived: z.boolean().optional() }),
  list_work_items: z.object({
    filter: z
      .enum(["sidebar", "active", "settled", "archived", "all"])
      .default("sidebar"),
    workflowStateId: z.string().optional(),
    projectId: z.string().optional(),
    text: z.string().optional(),
    limit: z.number().int().min(1).max(200).default(50),
  }),
  get_work_item: z.object(workItemReferenceShape),
  /**
   * The specs the turned-on process profiles read (#1084), in the stored
   * items' order, archived ones left out. `cursor` is a nextCursor.
   */
  list_specs: z.object({
    limit: z.number().int().min(1).max(MAX_SPECS_PER_PAGE).default(50),
    cursor: z.string().min(1).max(400).optional(),
  }),
  /**
   * A spec's tree in blocking order (#1084): `item` is the spec, or any item
   * in it, which reads its spec. `cursor` is a nextCursor.
   */
  get_spec: z.object({
    ...workItemReferenceShape,
    limit: z.number().int().min(1).max(MAX_SPEC_ROWS_PER_PAGE).default(100),
    cursor: z.string().min(1).max(400).optional(),
  }),
  /** Needs Read on the item's connection. */
  list_work_item_comments: z.object({
    ...workItemReferenceShape,
    limit: z.number().int().min(1).max(50).default(20),
    /** An earlierCursor from a previous answer, for the comments before it. */
    cursor: z.string().min(1).max(2_000).optional(),
  }),
  get_week_changes: z.object({
    weekOf: isoDateSchema,
    onlyChecked: z.boolean().default(true),
  }),
  get_week_status: z.object({ weekOf: isoDateSchema }),
  get_week_lines: weekLinesInputSchema,
  /**
   * The calendar suggestions of the Day and Week pages for a range of at
   * most 31 days. `includeHidden` adds the ones the Settings filters hide,
   * as Show hidden does on the Day page.
   */
  list_calendar_suggestions: z.object({
    from: isoDateSchema,
    to: isoDateSchema,
    includeHidden: z.boolean().default(false),
  }),
  ...terminalReadToolInputSchemas,
} as const;
export type ReadToolName = keyof typeof readToolInputSchemas;
export type ReadToolInput<Name extends ReadToolName> = z.infer<
  (typeof readToolInputSchemas)[Name]
>;

const minutesSchema = z
  .number()
  .int()
  .min(1)
  .max(24 * 60);
const noteSchema = z.string().max(2000);

/**
 * 1 Urgent to 4 Low. Null clears it to No priority, which Ajour refuses for
 * a synced item whose source has a priority.
 */
const priorityInputSchema = z
  .union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)])
  .nullable();
/** 1 Urgent to 4 Low, with no way to clear it. */
const priorityLevelInputSchema = priorityInputSchema.unwrap();
/** Hours, as the item editor takes them. Null clears the estimate. */
const estimateInputSchema = z.number().min(0).max(1000).nullable();
const workItemReferenceInput = z.object(workItemReferenceShape);
/**
 * Markdown. A mention is `[@Name](mention:<id>)`, with an author id. It reaches
 * the tracker as written, because leading spaces make a code block: only a
 * body with no text is refused.
 */
const commentBodySchema = backlogCommentBodySchema;
/** A comment's id in its source, as list_work_item_comments gives it. */
const commentIdSchema = z.string().min(1).max(400);
/** A state name in the item's source, such as "In QA". */
const sourceStateInputSchema = z.string().trim().min(1).max(120);
/** A label or tag name, as its tracker shows it. */
const labelNameSchema = z.string().trim().min(1).max(400);
/** Where a created item goes in its tracker: `owner/repo`, a project. */
const sourceProjectSchema = z.string().trim().min(1).max(400);
const connectionReferenceSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .describe(
    "The connection to create it on, by its id or its name, when two connections could hold the source project.",
  );
const createWithSchema = z
  .enum(["agent", "you", "nobody"])
  .describe(
    "Who has it once created, by its process profile's change, such as the ready-for-agent label for agent.",
  );
const createTypeSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .describe(
    "The tracker's item type, in place of the one its process profile gives, such as Bug.",
  );
/**
 * The items that block another, as work item tools name an item: Ajour's
 * id, or its tracker's reference or URL (#1093).
 */
const blockerReferencesSchema = z
  .array(z.string().trim().min(1).max(2_000))
  .max(100);

/**
 * Why `create_work_item` refuses an `area` or `iteration`, creating nothing:
 * an item under a parent takes its parent's placement, one at the top the
 * project's root, and one only in Ajour has none (#1092).
 */
export const CREATE_WORK_ITEM_PLACEMENT_REFUSAL =
  "create_work_item doesn't take area or iteration: an item under a parent takes its parent's, and one at the top goes in the project's root. Leave out area and iteration, or give them to create_spec.";

const taskNameInputSchema = z.string().trim().min(1).max(400);
const taskIdsInputSchema = z.array(z.string().min(1)).min(1).max(200);
/** The task editor's hour fields allow up to 100,000 hours. */
const TASK_HOURS_LIMIT = 100_000;

/**
 * The task tools (#1165), as the Projects page's task actions. Each refuses
 * the whole call, changing nothing, when one of its changes can't happen.
 */
const taskWriteToolInputSchemas = {
  /**
   * A task of this name in the project, as typing it in a task picker gives:
   * the active task of that name, else an archived one restored, else a new
   * one. Names compare without case, accents or extra spaces.
   */
  create_task: z.object({
    projectId: z.string().min(1),
    name: taskNameInputSchema,
  }),
  /**
   * The task editor's fields, Assign shortcut… and the star. Only the fields
   * given change. A slot another task holds moves to this one.
   */
  edit_task: z.object({
    taskId: z.string().min(1),
    name: taskNameInputSchema.optional(),
    billable: z.boolean().optional(),
    /** Null clears it. */
    budgetHours: z.number().min(0).max(TASK_HOURS_LIMIT).nullable().optional(),
    /** Added to the hours worked, below 0 to take some off. Null clears it. */
    adjustmentHours: z
      .number()
      .min(-TASK_HOURS_LIMIT)
      .max(TASK_HOURS_LIMIT)
      .nullable()
      .optional(),
    commitsAs: z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("own") }),
        z.object({ kind: z.literal("task"), name: taskNameInputSchema }),
        z.object({ kind: z.literal("not-known-yet") }),
        z.object({ kind: z.literal("local-only") }),
      ])
      .optional(),
    /** Plugin task fields, by their section and field label or id. */
    properties: z
      .array(
        z.object({
          section: z.string().trim().min(1).max(200),
          field: z.string().trim().min(1).max(200),
          /** Empty gives the field its default back. */
          value: z.string().max(400),
        }),
      )
      .min(1)
      .max(20)
      .optional(),
    /** Where its time goes, per time sync connection, by its id or name. */
    timeSync: z
      .array(
        z.object({
          connection: z.string().trim().min(1).max(200),
          sendTo: z.union([
            z.enum(["same-as-project", "dont-send"]),
            z.object({ taskId: z.string().min(1) }),
          ]),
        }),
      )
      .min(1)
      .max(20)
      .optional(),
    favorite: z.boolean().optional(),
    /** Null clears it. */
    pinnedSlot: pinnedSlotNumberSchema.nullable().optional(),
  }),
  /** Archive stops and saves a running entry on one of them. */
  archive_tasks: z.object({ taskIds: taskIdsInputSchema }),
  restore_tasks: z.object({ taskIds: taskIdsInputSchema }),
  /** Merge into…, on a managed project's tasks. */
  merge_task: z.object({
    taskId: z.string().min(1),
    intoTaskId: z.string().min(1),
  }),
  /** Every active task of the project once, in the new order. */
  reorder_tasks: z.object({
    projectId: z.string().min(1),
    taskIds: z.array(z.string().min(1)).min(1).max(500),
  }),
} as const;

/** Input schemas of the write tools, by MCP tool name. */
export const writeToolInputSchemas = {
  /** Without a workItemId or projectId, an empty entry, as S starts one. */
  start_timer: z.object({
    workItemId: z.string().optional(),
    projectId: z.string().optional(),
    taskId: z.string().optional(),
    note: noteSchema.optional(),
    /** Counts on from this time, for a late start. */
    countedMinutes: z
      .number()
      .int()
      .min(0)
      .max(24 * 60)
      .optional(),
  }),
  stop_timer: z.object({}),
  edit_running_entry: z.object({
    projectId: z.string().optional(),
    taskId: z.string().optional(),
    note: noteSchema.optional(),
    countedMinutes: z
      .number()
      .int()
      .min(0)
      .max(24 * 60)
      .optional(),
  }),
  create_entry: z.object({
    date: isoDateSchema,
    projectId: z.string(),
    taskId: z.string().optional(),
    workItemId: z.string().optional(),
    note: noteSchema.optional(),
    minutes: minutesSchema,
  }),
  /**
   * Adds several saved entries in one action with one Undo, each as
   * create_entry would, such as a week filled from a calendar. Ajour
   * refuses the whole call, adding nothing, when one of them can't be added.
   */
  create_entries: z.object({
    entries: z
      .array(
        z.object({
          date: isoDateSchema,
          projectId: z.string(),
          taskId: z.string().optional(),
          workItemId: z.string().optional(),
          note: noteSchema.optional(),
          minutes: minutesSchema,
        }),
      )
      .min(1)
      .max(200),
  }),
  /**
   * A new `date` moves the entry to that day in the same write, as the
   * side panel saves a changed date with the other fields.
   */
  edit_entry: z.object({
    entryId: z.string(),
    date: isoDateSchema.optional(),
    projectId: z.string().optional(),
    taskId: z.string().optional(),
    note: noteSchema.optional(),
    minutes: minutesSchema.optional(),
  }),
  /**
   * Changes several saved entries in one action with one Undo, each as
   * edit_entry would. Ajour refuses the whole call, changing nothing, when
   * one of them can't change.
   */
  edit_entries: z.object({
    changes: z
      .array(
        z.object({
          entryId: z.string(),
          date: isoDateSchema.optional(),
          projectId: z.string().optional(),
          taskId: z.string().optional(),
          note: noteSchema.optional(),
          minutes: minutesSchema.optional(),
        }),
      )
      .min(1)
      .max(500),
  }),
  move_entry: z.object({ entryId: z.string(), date: isoDateSchema }),
  duplicate_entry: z.object({
    entryId: z.string(),
    date: isoDateSchema.optional(),
  }),
  /**
   * Moves or copies several saved entries to one day in one action with one
   * Undo, as Move N entries to…, Duplicate N entries to…, cut and paste and
   * a drag do. They land in the order of `entryIds`, at the end of the day,
   * or in front of `beforeEntryId`, an entry already on `date`. Ajour
   * refuses the whole call, changing nothing, when one of them can't go.
   */
  relocate_entries: z.object({
    entryIds: z.array(z.string().min(1)).min(1).max(500),
    date: isoDateSchema,
    mode: z.enum(["move", "duplicate"]),
    beforeEntryId: z.string().min(1).optional(),
  }),
  /**
   * Sets the order of a day's saved entries, top first, as a drag or Move
   * up and Move down does. `entryIds` lists every entry of the day once.
   */
  reorder_entries: z.object({
    date: isoDateSchema,
    entryIds: z.array(z.string().min(1)).min(1).max(500),
  }),
  /**
   * The changes the external timesheet saved, each with the version
   * get_week_changes gave. Ajour refuses the whole call when any of them
   * changed since.
   */
  mark_entries_committed: z.object({
    changes: z
      .array(z.object({ entryId: z.string(), version: z.string() }))
      .min(1)
      .max(500),
  }),
  /**
   * Committed entries the external timesheet must get again, as Mark as not
   * committed does, such as after their project's timesheet link changed.
   * Ajour refuses the whole call, marking nothing, when one of them isn't
   * committed or is in a submitted week.
   */
  mark_entries_not_committed: z.object({
    entryIds: z.array(z.string().min(1)).min(1).max(500),
  }),
  /** `version` is the one get_week_status returned. A different one refuses. */
  submit_week: z.object({ weekOf: isoDateSchema, version: z.string() }),
  /** Any date in the submitted week, as the Commit page's Reopen week. */
  reopen_week: z.object({ weekOf: isoDateSchema }),
  /**
   * Adds calendar suggestions as entries in one action with one Undo, as
   * Add, Choose project… and the Calendar panel's Add checked do. Without
   * `projectId`, a suggestion goes on its remembered project and task.
   * `remember` keeps the project and task for every occurrence of a
   * recurring meeting, as Choose project… does. Ajour refuses the whole
   * call, adding nothing, when one of them can't be added.
   */
  accept_calendar_suggestions: z.object({
    suggestions: z
      .array(
        z.object({
          suggestionId: z.string().min(1),
          projectId: z.string().optional(),
          taskId: z.string().optional(),
          remember: z.boolean().default(false),
        }),
      )
      .min(1)
      .max(100),
  }),
  /** Dismisses these occurrences, as Dismiss does. Other occurrences stay. */
  dismiss_calendar_suggestions: z.object({
    suggestionIds: z.array(z.string().min(1)).min(1).max(100),
  }),
  /** Hides every occurrence of the suggestion's recurring meeting. */
  hide_calendar_meeting: z.object({ suggestionId: z.string().min(1) }),
  /** Forgets the project remembered for the suggestion's recurring meeting. */
  forget_calendar_meeting: z.object({ suggestionId: z.string().min(1) }),
  /** Deletes every listed entry in one action, or none of them. */
  delete_entries: z.object({
    entryIds: z.array(z.string().min(1)).min(1).max(500),
  }),
  discard_timer: z.object({}),
  /**
   * Continue on a saved entry: today's resumes with its saved time, another
   * day's starts a new running entry today with its task and note.
   */
  continue_entry: z.object({ entryId: z.string().min(1) }),
  /** The `undoToken` a write tool returned. */
  undo: z.object({ undoToken: z.string().min(1) }),
  /**
   * A manual item, as before, or, with `source`, an item created in a
   * tracker at once, with no Undo (#1091): `true` puts it in its parent's
   * tracker, one level below its parent, and a source project reference
   * puts it at the top there. With `source`, only the title, description,
   * parent, `with` and `type` apply. `area` and `iteration` are listed only
   * so that they reach Ajour, which refuses them, rather than being dropped
   * on the way and the item landing somewhere the agent didn't ask (#1092).
   */
  create_work_item: z.object({
    title: z.string().trim().min(1).max(500),
    description: z.string().max(BACKLOG_CREATE_DESCRIPTION_MAX).optional(),
    projectId: z.string().optional(),
    taskId: z.string().optional(),
    priority: priorityInputSchema.optional(),
    workflowStateId: z.string().optional(),
    parentWorkItemId: z
      .string()
      .trim()
      .min(1)
      .max(2_000)
      .optional()
      .describe(
        "The parent: Ajour's workItemId, or its tracker's reference, such as AB#4123, owner/repo#12 or its URL.",
      ),
    remainingEstimateHours: z.number().min(0).max(1000).optional(),
    source: z
      .union([z.literal(true), sourceProjectSchema])
      .optional()
      .describe(
        "Create it in a tracker: true for its parent's tracker, or a source project, such as owner/repo on GitHub or a project's name on Azure DevOps, for an item at the top there. Leave it out for an item only in Ajour.",
      ),
    connection: connectionReferenceSchema.optional(),
    with: createWithSchema.optional(),
    type: createTypeSchema.optional(),
    blocked_by: blockerReferencesSchema
      .min(1)
      .optional()
      .describe(
        "With source, the items that block the new one, linked in the same create: Ajour's workItemIds or their tracker references, on the same connection.",
      ),
    area: z
      .unknown()
      .optional()
      .describe(
        "Refused: create_work_item doesn't take an area. Give it to create_spec.",
      ),
    iteration: z
      .unknown()
      .optional()
      .describe(
        "Refused: create_work_item doesn't take an iteration. Give it to create_spec.",
      ),
  }),
  /**
   * Creates a spec in a tracker at once, with no Undo (#1091), as its
   * process profile's spec type and labels.
   */
  create_spec: z.object({
    in: sourceProjectSchema.describe(
      "The source project to create it in, such as owner/repo on GitHub or a project's name on Azure DevOps.",
    ),
    connection: connectionReferenceSchema.optional(),
    title: z.string().trim().min(1).max(500),
    /** Markdown. */
    description: z.string().max(BACKLOG_CREATE_DESCRIPTION_MAX),
    with: createWithSchema.optional(),
    process: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .optional()
      .describe(
        "The process profile to follow, by its name or id, such as Wayfinder, when not the first one on for the project.",
      ),
    type: createTypeSchema.optional(),
    area: backlogCreateItemRequestSchema.shape.area.describe(
      "Azure DevOps only: the area path, such as Payments or Mercury\\Payments. Absent: the project's root area.",
    ),
    iteration: backlogCreateItemRequestSchema.shape.iteration.describe(
      "Azure DevOps only: the iteration path, such as Sprint 13. Absent: no iteration.",
    ),
  }),
  edit_work_item: z.object({
    ...workItemReferenceShape,
    title: z.string().trim().min(1).max(500).optional(),
    description: z.string().max(10_000).optional(),
    priority: priorityInputSchema.optional(),
    remainingEstimateHours: estimateInputSchema.optional(),
    /** The estimate before work started, as the editor's "estimated". */
    originalEstimateHours: estimateInputSchema.optional(),
    /** The hours already worked on it, as the editor's "completed". */
    completedEstimateHours: estimateInputSchema.optional(),
    projectId: z.string().nullable().optional(),
    taskId: z.string().nullable().optional(),
  }),
  move_work_item: z.object({
    ...workItemReferenceShape,
    workflowStateId: z.string(),
    includeSubitems: z.boolean().optional(),
    /** Read only when Ajour must pick among the item's source states. */
    sourceState: sourceStateInputSchema.optional(),
  }),
  settle_work_item: z.object({
    ...workItemReferenceShape,
    includeSubitems: z.boolean().optional(),
    /** For a synced item: the source state it settles in. */
    sourceState: sourceStateInputSchema.optional(),
    /**
     * For a synced item, as the Settle dialog's Priority: 1 Urgent to 4
     * Low, written with the settle.
     */
    priority: priorityLevelInputSchema.optional(),
    /**
     * For a synced item, as the Settle dialog's Assignee: who has it after
     * the settle, as `assign_work_item`'s `person` names them, "me" for the
     * user, or null for no one.
     */
    assigneeId: z.string().trim().min(1).max(400).nullable().optional(),
    /**
     * Whether the settle hands the item back to an agent when it is with the
     * user under a process profile (#1082), as the Settle dialog's chip.
     * On unless false.
     */
    handBack: z.boolean().optional(),
    /** Posted after the settle. Needs Read and write on the item's connection. */
    comment: commentBodySchema.optional(),
  }),
  /** Needs Read and write on the item's connection. */
  post_work_item_comment: z.object({
    ...workItemReferenceShape,
    body: commentBodySchema,
  }),
  /**
   * Replaces the text of one of the user's own comments, as its Edit does.
   * Needs Read and write on the item's connection.
   */
  edit_work_item_comment: z.object({
    ...workItemReferenceShape,
    /** A commentId from list_work_item_comments. */
    commentId: commentIdSchema,
    body: commentBodySchema,
  }),
  /**
   * Adds the user's reaction to a comment, or takes it back with `on:
   * false`. Needs Read and write on the item's connection.
   */
  react_to_work_item_comment: z.object({
    ...workItemReferenceShape,
    /** A commentId from list_work_item_comments. */
    commentId: commentIdSchema,
    reaction: backlogReactionSchema,
    on: z.boolean(),
  }),
  /**
   * Puts the item with an agent, the user or nobody, by writing what its
   * spec's process profile says to (#1085). Needs a profile on and Read
   * and write on the item's connection. `with: "you"` needs a `reason`,
   * and only it takes one.
   */
  set_work_item_with: z.object({
    ...workItemReferenceShape,
    with: z.enum(["agent", "you", "nobody"]),
    /**
     * Why the user has it, posted as a comment that starts with the
     * profile's reason marker, such as "Needs you:".
     */
    reason: commentBodySchema.optional(),
  }),
  /**
   * Assigns the item in its tracker (#1085): `person` is a person's id, email
   * or name as the tracker knows them, "me" for the user, or null for no one.
   */
  assign_work_item: z.object({
    ...workItemReferenceShape,
    person: z.string().trim().min(1).max(400).nullable(),
  }),
  /**
   * Adds and removes the item's labels in its tracker, by name (#1085): at
   * least one, and never the same name both ways.
   */
  set_work_item_labels: z.object({
    ...workItemReferenceShape,
    add: z.array(labelNameSchema).max(100).default([]),
    remove: z.array(labelNameSchema).max(100).default([]),
  }),
  /**
   * Brings items up to date from their trackers now (#1087), after an edit
   * made there directly, such as with `az boards` or `gh`. A spec brings
   * its whole tree.
   */
  refresh_work_items: z.object({
    items: z
      .array(workItemReferenceShape.item)
      .min(1)
      .max(MAX_REFRESHED_ITEMS)
      .describe(
        "The backlog items: Ajour's workItemIds, or their trackers' references, such as AB#4123, owner/repo#12 or a URL. A spec refreshes with its whole tree.",
      ),
    connection: workItemReferenceShape.connection,
  }),
  /**
   * Links and unlinks the items that block this one in its tracker
   * (#1093): at least one, on the same connection.
   */
  set_blockers: z.object({
    ...workItemReferenceShape,
    add: blockerReferencesSchema.default([]),
    remove: blockerReferencesSchema.default([]),
  }),
  unsettle_work_item: workItemReferenceInput,
  snooze_work_item: z.object({
    ...workItemReferenceShape,
    until: z.string().datetime({ offset: true }),
    /**
     * Posted right after the snooze, as the comment editor's Comment and
     * snooze does. Needs Read and write on the item's connection.
     */
    comment: commentBodySchema.optional(),
  }),
  unsnooze_work_item: workItemReferenceInput,
  archive_work_item: workItemReferenceInput,
  restore_work_item: workItemReferenceInput,
  // Projects, as the Projects page and its Properties card (#1164).
  /**
   * `name` is the short name Ajour shows, and `fullName` the name the
   * external timesheet knows, the same as `name` when left out. `icon` is a
   * preset icon's name. Ajour refuses a code, color or icon the project form
   * refuses.
   */
  create_project: z.object({
    name: projectNameSchema,
    fullName: projectNameSchema.optional(),
    code: z.string().max(100).optional(),
    color: z.string().max(20).optional(),
    icon: z.string().max(40).optional(),
    localOnly: z.boolean().optional(),
  }),
  /**
   * Changes only the fields given, in one action with one Undo. On a
   * project its source manages, the full name and code are the source's.
   */
  edit_project: z.object({
    projectId: z.string().min(1),
    name: projectNameSchema.optional(),
    fullName: projectNameSchema.optional(),
    /** Null or "" removes the code. */
    code: z.string().max(100).nullable().optional(),
    color: z.string().max(20).optional(),
    icon: z.string().max(40).optional(),
    localOnly: z.boolean().optional(),
    favorite: z.boolean().optional(),
    /** Null rounds as Settings › Time says again. */
    rounding: agentTimeRoundingSchema.nullable().optional(),
    /** Plugin project properties. A blank value puts the field's default back. */
    properties: z
      .array(
        z.object({
          pluginId: z.string().min(1).max(200),
          fieldId: z.string().min(1).max(200),
          value: z.string().max(PLUGIN_PROPERTY_VALUE_MAX),
        }),
      )
      .min(1)
      .max(20)
      .optional(),
    /**
     * Where the project's time goes for the time sync connection that
     * manages the target's project: one of its active tasks.
     */
    timeSyncTarget: z
      .object({ projectId: z.string().min(1), taskId: z.string().min(1) })
      .optional(),
    /** A time sync connection, by its id or its name, that gets none of its time. */
    stopTimeSyncTo: z.string().trim().min(1).max(200).optional(),
  }),
  /** Stops and saves a running entry on the project, as Archive does. */
  archive_project: z.object({ projectId: z.string().min(1) }),
  /** Refused for a project its source archived. */
  restore_project: z.object({ projectId: z.string().min(1) }),
  /** Every active project, once, in the order the Projects page lists them. */
  reorder_projects: z.object({
    projectIds: z.array(z.string().min(1)).min(1).max(500),
  }),
  ...taskWriteToolInputSchemas,
  /** Deletes the item and its subitems from Ajour, with one Undo (#1168). */
  delete_work_item: workItemReferenceInput,
  pin_work_item: workItemReferenceInput,
  unpin_work_item: workItemReferenceInput,
  /**
   * Puts the items in this order among the places they hold in the
   * backlog, as a drag does (#1168). Items a drag couldn't order together
   * are refused.
   */
  reorder_work_items: z.object({
    items: z
      .array(workItemReferenceShape.item)
      .min(2)
      .max(MAX_REORDERED_ITEMS)
      .describe(
        "The backlog items in their new order: Ajour's workItemIds, or their trackers' references, such as AB#4123, owner/repo#12 or a URL.",
      ),
    connection: workItemReferenceShape.connection,
  }),
  /**
   * Changes only a synced item's state in its source, to another state its
   * workflow state stands for, as Change source state… does (#1168).
   */
  set_source_state: z.object({
    ...workItemReferenceShape,
    sourceState: sourceStateInputSchema,
  }),
} as const;
export type WriteToolName = keyof typeof writeToolInputSchemas;
export type WriteToolInput<Name extends WriteToolName> = z.infer<
  (typeof writeToolInputSchemas)[Name]
>;

/** A staged backlog item's id from list_held_changes (#1171). */
const stagedItemIdsSchema = z
  .array(z.string().min(1).max(200))
  .min(1)
  .max(200)
  .describe("The staged items' ids, from list_held_changes.");

/**
 * The kinds of change Sync review holds (#395): an item's settle or move,
 * an estimate, a description, and a comment, its edit and its delete.
 */
const heldChangeKinds = [
  "settle",
  "estimate",
  "description",
  "comment",
  "commentEdit",
  "commentDelete",
] as const;

/** An estimate field, as the work item tools name it. */
const estimateFieldSchema = z.enum([
  "originalEstimateHours",
  "remainingEstimateHours",
  "completedEstimateHours",
]);

/*
 * The preferences an agent reads and changes (#1170): what Settings changes
 * outside the trust settings, grouped by the Settings page that shows it.
 * This list is the whole of what update_preferences takes: every group is
 * strict, so a trust setting or a name Ajour doesn't know is refused and
 * the call changes nothing. A new preference stays out until it is added
 * here, with the code its Settings control runs.
 */

/** Why update_preferences refuses a field: it isn't one of these. */
export const NOT_AN_AGENT_PREFERENCE =
  "update_preferences changes only the preferences get_preferences lists, so Ajour changed nothing. These stay with the user in Ajour's Settings: the trust settings (who may use the MCP server, what agents may do on a connection, plugins and their approvals, Settings › Agents, Deck's consents and clones, review bots and the review policy, the vault), the update track, Update and restart, the ajour command, the log's sensitive fields and Ask before opening description links.";

/**
 * A strict group: a field it doesn't list is refused, as a trust setting
 * is, and the refusal names it.
 */
function preferenceGroup<Shape extends z.ZodRawShape>(shape: Shape) {
  return z
    .object(shape, {
      errorMap: (issue, context) =>
        issue.code === "unrecognized_keys"
          ? {
              message: `${issue.keys.join(", ")} ${issue.keys.length === 1 ? "isn't a preference" : "aren't preferences"} Ajour lets an agent change. ${NOT_AN_AGENT_PREFERENCE}`,
            }
          : { message: context.defaultError },
    })
    .strict();
}

const literals = <const Values extends readonly [number, ...number[]]>(
  values: Values,
) =>
  z.union(
    values.map((value) => z.literal(value)) as unknown as [
      z.ZodLiteral<Values[number]>,
      z.ZodLiteral<Values[number]>,
      ...z.ZodLiteral<Values[number]>[],
    ],
  );

export const AGENT_WEEKDAYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;

/** A weekday's target, in hours, as Settings › Time takes it: 0 to 24. */
const weekdayHoursSchema = z.number().min(0).max(24);
const roundingModeSchema = z.enum(["off", "nearest", "up", "down"]);
const roundingStepSchema = literals([1, 5, 10, 15]);
const roundingMinimumSchema = literals([0, 5, 10, 15, 30, 60]);
/** Settings › Storage's size limits, as the page names them. */
export const AGENT_CACHE_SIZE_LIMITS = [
  "250 MB",
  "500 MB",
  "1 GB",
  "2 GB",
  "5 GB",
  "10 GB",
] as const;
export const AGENT_REVIEW_CLONES_SIZE_LIMITS = [
  "5 GB",
  "10 GB",
  "20 GB",
  "50 GB",
] as const;
/** Settings › Diagnostics' Keep logs for, in days. */
export const AGENT_LOG_RETENTION_DAYS = [1, 7, 30, 90] as const;
const cleanUpDaysSchema = literals(WORKTREE_CLEAN_UP_DELAYS);

/** One clean-up rule of Settings › Worktrees, as update_preferences takes it. */
const cleanUpRuleUpdateSchema = preferenceGroup({
  enabled: z.boolean().optional(),
  days: cleanUpDaysSchema.optional(),
});

/**
 * update_preferences' input: only the preferences to change. What it
 * leaves out stays.
 */
export const updatePreferencesInputSchema = preferenceGroup({
  time: preferenceGroup({
    weekdayHours: preferenceGroup(
      Object.fromEntries(
        AGENT_WEEKDAYS.map((day) => [day, weekdayHoursSchema.optional()]),
      ) as Record<
        (typeof AGENT_WEEKDAYS)[number],
        z.ZodOptional<typeof weekdayHoursSchema>
      >,
    ).optional(),
    hideNonWorkingDays: z.boolean().optional(),
    overCapacityWarning: z.boolean().optional(),
    underTargetSubmitWarning: z.boolean().optional(),
    paceTolerancePercent: z.number().int().min(0).max(100).optional(),
    rounding: preferenceGroup({
      mode: roundingModeSchema.optional(),
      stepMinutes: roundingStepSchema.optional(),
      minimumMinutes: roundingMinimumSchema.optional(),
      roundTypedHours: z.boolean().optional(),
    }).optional(),
  }).optional(),
  calendar: preferenceGroup({
    hideAllDay: z.boolean().optional(),
    hideDeclined: z.boolean().optional(),
    hideFree: z.boolean().optional(),
    hideUnanswered: z.boolean().optional(),
    hideShorterThanMinutes: z.number().int().min(0).max(480).optional(),
    refreshMinutes: z.number().int().min(1).max(1440).optional(),
    /**
     * Remembered meetings to remove, by their `id` from get_preferences,
     * as Remove does: a hidden meeting shows again, and a remembered
     * project is chosen again next time.
     */
    removeRememberedMeetings: z
      .array(z.string().min(1).max(200))
      .min(1)
      .max(100)
      .optional(),
  }).optional(),
  backlog: preferenceGroup({
    closeParentSubitems: z.enum(["ask", "include", "leave"]).optional(),
  }).optional(),
  general: preferenceGroup({
    changesEndSnoozeEarly: z.boolean().optional(),
    keepRunning: z.boolean().optional(),
    /** A `value` of get_preferences' `terminalApps`. */
    terminalApp: z.string().min(1).max(200).optional(),
  }).optional(),
  appearance: preferenceGroup({
    colorMode: z.enum(["system", "light", "dark"]).optional(),
    sidebarDensity: z.enum(["comfortable", "compact"]).optional(),
    sidebarGrouping: z.enum(["list", "project"]).optional(),
  }).optional(),
  storage: preferenceGroup({
    cacheSizeLimit: z.enum(AGENT_CACHE_SIZE_LIMITS).optional(),
    reviewClonesSizeLimit: z.enum(AGENT_REVIEW_CLONES_SIZE_LIMITS).optional(),
  }).optional(),
  worktrees: preferenceGroup({
    startIn: worktreeStartInSchema.optional(),
    removeFinished: cleanUpRuleUpdateSchema.optional(),
    removeUnused: cleanUpRuleUpdateSchema.optional(),
  }).optional(),
  diagnostics: preferenceGroup({
    writeEventsToLocalFile: z.boolean().optional(),
    keepLogsForDays: literals(AGENT_LOG_RETENTION_DAYS).optional(),
  }).optional(),
});
export type UpdatePreferencesInput = z.infer<
  typeof updatePreferencesInputSchema
>;

/** A workflow state by its `id` from get_preferences, or by its name. */
const workflowStateRefSchema = z.string().trim().min(1).max(200);
/** A color as Settings › Workflow's picker saves it, such as #2563eb. */
const workflowStateColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, "Use a color such as #2563eb.");

/*
 * App control tools (ADR 0042): what the user does to Ajour itself rather
 * than to their data, such as Run now on a scheduled task, Sync review
 * (#1171), and their preferences and workflow states (#1170), and later
 * hand-offs. A timesheet chat and an MCP client the user created list them,
 * as they list the data tools. A plugin's agent task never does:
 * `agentTaskMcpToolNames` leaves this group out, so its manifest can't
 * declare one, as ADR 0030 keeps create_scheduled_task from it, since a
 * plugin's task could otherwise run a lasting prompt or change what Ajour
 * does for every agent. A new tool that acts on Ajour rather than on
 * entries, weeks, projects, tasks, the backlog or comments goes here, in
 * the read group when it only reads. The window runs these; the local API's
 * own writes
 * (`apiWriteToolInputSchemas`, such as edit_scheduled_task) are app control
 * tools too, and stay out of `agentTaskMcpToolNames` the same way.
 */

/**
 * App control tools that read: the window answers them as it answers a
 * read tool, with no Undo.
 */
export const appControlReadToolInputSchemas = {
  /** Settings' preferences outside the trust settings, and the workflow. */
  get_preferences: z.object({}),
  /** Sync review's held changes, conflicts and staged items (#1171). */
  list_held_changes: z.object({}),
} as const;

/** App control tools that change Ajour: each returns an `undoToken`. */
export const appControlWriteToolInputSchemas = {
  /** A task's id from list_scheduled_tasks: Run now, as Settings does. */
  run_scheduled_task: z.object({ id: z.string().min(1).max(64) }),
  /** Sync now on a connection of Settings › Plugins (#1171). */
  sync_connection: z.object({
    connection: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .describe(
        "The connection, by its id or its name, as Settings › Plugins lists it.",
      ),
  }),
  /** Send on a held change of Sync review (#1171). */
  send_held_change: z.object({
    id: z
      .string()
      .min(1)
      .max(300)
      .describe("The held change's id, from list_held_changes."),
  }),
  /** Keep mine or Take source on a description conflict (#1171). */
  resolve_description_conflict: z.object({
    ...workItemReferenceShape,
    keep: z.enum(["mine", "source"]),
  }),
  /** Keep local, Accept remote or Dismiss on an estimate issue (#1171). */
  resolve_estimate_conflict: z.object({
    ...workItemReferenceShape,
    field: estimateFieldSchema,
    choice: z.enum(["keepLocal", "acceptRemote", "dismiss"]),
  }),
  /** Sync selected to backlog, for these staged items alone (#1171). */
  import_staged_items: z.object({ ids: stagedItemIdsSchema }),
  /** Dismiss selected, for these staged items (#1171). */
  dismiss_staged_items: z.object({ ids: stagedItemIdsSchema }),
  update_preferences: updatePreferencesInputSchema,
  /** Settings › Workflow's Add state: a new state at the end of the board. */
  add_workflow_state: z.object({
    name: z.string().trim().min(1).max(200),
    color: workflowStateColorSchema.optional(),
  }),
  /** A row of Settings › Workflow: its name, its color and its Done switch. */
  rename_workflow_state: z.object({
    state: workflowStateRefSchema,
    name: z.string().trim().min(1).max(200).optional(),
    color: workflowStateColorSchema.optional(),
    done: z.boolean().optional(),
  }),
  /** Move up and Move down, to the board position asked for, 1 first. */
  move_workflow_state: z.object({
    state: workflowStateRefSchema,
    position: z.number().int().min(1).max(100),
  }),
  /** Remove, and where the dialog moves the state's items. */
  delete_workflow_state: z.object({
    state: workflowStateRefSchema,
    moveItemsTo: workflowStateRefSchema.optional(),
  }),
} as const;

export const appControlToolInputSchemas = {
  ...appControlReadToolInputSchemas,
  ...appControlWriteToolInputSchemas,
} as const;
export type AppControlToolName = keyof typeof appControlToolInputSchemas;
export type AppControlReadToolName =
  keyof typeof appControlReadToolInputSchemas;
export type AppControlWriteToolName =
  keyof typeof appControlWriteToolInputSchemas;

/** The tools the window runs: data reads and writes, and app control. */
export type WindowToolName = ReadToolName | WriteToolName | AppControlToolName;

/** The project and task an entry or item is on, with their names. */
const agentProjectRefShape = {
  projectId: z.string().optional(),
  projectName: z.string().optional(),
  /** The project's short code, such as "AJR", when it has one. */
  projectCode: z.string().optional(),
  taskId: z.string().optional(),
  taskName: z.string().optional(),
};

export const agentRunningTimerSchema = z.object({
  ...agentProjectRefShape,
  commitsAs: agentCommitsAsSchema.pick({ kind: true }).optional(),
  timerId: z.string(),
  /** The continued entry's short id, else the running entry's own. */
  ...shortIdShape,
  date: z.string(),
  countedMinutes: z.number(),
  /** The same count to the second, for a clock that shows seconds. */
  countedSeconds: z.number().optional(),
  /**
   * When the clock last started counting, as an ISO time: the start, or the
   * last resume, Continue or counted-time correction.
   */
  runningSince: z.string().optional(),
  note: z.string().optional(),
  workItemId: z.string().optional(),
  workItemTitle: z.string().optional(),
});
export type AgentRunningTimer = z.infer<typeof agentRunningTimerSchema>;

export const agentTimeEntrySchema = z.object({
  ...agentProjectRefShape,
  commitsAs: agentCommitsAsSchema.pick({ kind: true }).optional(),
  entryId: z.string(),
  ...shortIdShape,
  date: z.string(),
  /**
   * Committed when the external timesheet holds the entry as it is now.
   * Running when the running entry continues this saved entry.
   */
  state: z.enum(["saved", "committed", "running"]),
  minutes: z.number(),
  /**
   * The same time in seconds, with their fraction. Totals add it and round
   * to the minute once, as Ajour's own totals do. Missing from an older Ajour.
   */
  seconds: z.number().optional(),
  /** When Stop or an edit last saved the entry, as an ISO time. */
  savedAt: z.string().optional(),
  note: z.string().optional(),
  workItemId: z.string().optional(),
});
export type AgentTimeEntry = z.infer<typeof agentTimeEntrySchema>;

/** Why a Settings filter hides a calendar suggestion. */
export const calendarHiddenReasonSchema = z.enum([
  "allDay",
  "declined",
  "free",
  "unanswered",
  "short",
]);

/**
 * A calendar event the Day and Week pages suggest adding as an entry. The
 * project and task are the ones Ajour remembers for its meeting, if any.
 */
export const agentCalendarSuggestionSchema = z.object({
  /** Pass it to the calendar write tools. It starts with the day. */
  suggestionId: z.string(),
  date: z.string(),
  /** Local start and end on the 24-hour clock, such as "09:30". Absent all day. */
  start: z.string().optional(),
  end: z.string().optional(),
  /** The entry's time once added, before rounding. */
  minutes: z.number(),
  /** "Busy" when the calendar hides the title. The entry then gets no note. */
  title: z.string(),
  allDay: z.boolean(),
  /** A recurring meeting: remember and hide_calendar_meeting cover every occurrence. */
  recurring: z.boolean(),
  /** Ajour remembers a project for this meeting: forget_calendar_meeting removes it. */
  remembered: z.boolean(),
  /** The calendar connection it comes from, such as "Work calendar". */
  calendar: z.string(),
  /** Set when a Settings filter hides it, only with `includeHidden`. */
  hiddenBy: calendarHiddenReasonSchema.optional(),
  ...agentProjectRefShape,
});
export type AgentCalendarSuggestion = z.infer<
  typeof agentCalendarSuggestionSchema
>;

export const agentWorkItemSchema = z.object({
  ...agentProjectRefShape,
  workItemId: z.string(),
  title: z.string(),
  status: z.enum(["active", "settled", "archived"]),
  workflowState: z.string().optional(),
  workflowStateId: z.string().optional(),
  /** 1 Urgent to 4 Low. Null is No priority. */
  priority: z.number().nullable(),
  remainingEstimateHours: z.number().optional(),
  originalEstimateHours: z.number().optional(),
  completedEstimateHours: z.number().optional(),
  parentWorkItemId: z.string().optional(),
  source: z.string(),
  sourceProjectName: z.string().optional(),
  /**
   * A synced item's id as its tracker shows it, such as "4123",
   * "acme/api#12" or "PAY-12". Absent for a manual item, and for a synced
   * one until its next sync when an older Ajour synced it.
   */
  externalId: z.string().optional(),
  /** The item's page in its tracker, when its plugin gives one. */
  sourceUrl: z.string().optional(),
  snoozedUntil: z.string().optional(),
  /** True when the user pinned it to the top of the sidebar. */
  pinned: z.literal(true).optional(),
});
export type AgentWorkItem = z.infer<typeof agentWorkItemSchema>;

/**
 * Who has an item in a spec (ADR 0033): a live handoff first, then its
 * spec's profile's rules. `person` names someone else.
 */
export const agentWithSchema = z.object({
  with: processWithSchema,
  by: z.enum(["handoff", "rules"]),
  person: z.object({ id: z.string(), name: z.string() }).optional(),
});
export type AgentWith = z.infer<typeof agentWithSchema>;

/** A spec's Spec progress, from its backlog items' state buckets. */
export const agentSpecProgressSchema = z.object({
  progress: processStateBucketSchema.exclude(["dropped"]),
  /** Items done, out of `total`, the items not dropped. */
  done: z.number(),
  total: z.number(),
  /** Whether the spec's own source state sits in another bucket. */
  disagrees: z.boolean(),
  /** The source state that would agree. Nothing moves on its own. */
  moveTo: z.string().optional(),
});

/** One item that blocks another, as Ajour can read it. */
export const agentBlockerSchema = z.object({
  /** Its id as the tracker shows it, else its source id. */
  reference: z.string(),
  /** Set when it is a backlog item. */
  workItemId: z.string().optional(),
  title: z.string().optional(),
  sourceUrl: z.string().optional(),
  /** Done or dropped, so it holds nothing; null when no sync returned it. */
  done: z.boolean().nullable(),
});

/**
 * Where an item stands in its spec's blocking order, among its siblings:
 * Start can start now, Last ends the longest wait, Then is every other
 * item that waits; done items block nothing.
 */
export const agentBlockingSchema = z.object({
  tier: z.enum(["start", "then", "last", "done"]),
  /** Steps of waiting before it can start: 0 for Start. Absent when done. */
  waitSteps: z.number().optional(),
  /** In a cycle of open items that block each other. */
  cycle: z.boolean(),
  /** In a cycle, an item in it that this one waits on directly. */
  cycleWith: z.string().optional(),
  /** At most MAX_LISTED_BLOCKERS, done ones included, in the tracker's order. */
  blockers: z.array(agentBlockerSchema),
  blockerCount: z.number(),
});

/** A spec as the reads name it. */
const agentSpecRefShape = {
  workItemId: z.string(),
  title: z.string(),
  /** The profile's name for specs, such as "Map", when it gives one. */
  label: z.string().optional(),
  /** The process profile that reads it. */
  profile: z.string(),
};

/**
 * A list_specs entry: the spec, its own source state beside its Spec
 * progress, who has it, and how many items in its tree are with the user.
 */
export const agentSpecSchema = z.object({
  ...agentSpecRefShape,
  status: agentWorkItemSchema.shape.status,
  sourceState: z.string().optional(),
  workflowState: z.string().optional(),
  externalId: z.string().optional(),
  sourceUrl: z.string().optional(),
  sourceProjectName: z.string().optional(),
  /** Absent while the spec has no backlog items. */
  specProgress: agentSpecProgressSchema.optional(),
  with: agentWithSchema.optional(),
  /** Items in its tree with the user: its "n need you". */
  needYou: z.number(),
});

/** One row of get_spec's tree: an item or a subitem, depth first. */
export const agentSpecRowSchema = z.object({
  workItemId: z.string(),
  title: z.string(),
  /** Backlog item (depth 1) or Subitem (deeper). */
  level: z.enum(["item", "subitem"]),
  depth: z.number(),
  /** Its parent in the tree: the spec, or the item it is a subitem of. */
  parentWorkItemId: z.string(),
  status: agentWorkItemSchema.shape.status,
  sourceState: z.string().optional(),
  workflowState: z.string().optional(),
  externalId: z.string().optional(),
  sourceUrl: z.string().optional(),
  with: agentWithSchema.optional(),
  needYou: z.number(),
  blocking: agentBlockingSchema.optional(),
});

/**
 * A synced item's labels and assignees as its tracker has them, for the
 * writes that change them (#1085). Each is absent when the item's plugin
 * doesn't send it; an empty list is none.
 */
export const agentTrackerFieldsShape = {
  labels: z.array(z.string()).optional(),
  /** The one Ajour shows first, then the others. */
  assignees: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
};

/**
 * What get_work_item adds from the process profiles (#1084). `noProcess`
 * says, as the Backlog page does, that no profile is on for the item;
 * `pluginsUnread` that Ajour couldn't tell.
 */
const agentWorkItemProcessShape = {
  spec: z
    .object({
      ...agentSpecRefShape,
      /** Where the item sits: the spec itself, a Backlog item or a Subitem. */
      level: z.enum(["spec", "item", "subitem"]),
    })
    .optional(),
  with: agentWithSchema.optional(),
  /** Items under it with the user, at any depth. */
  needYou: z.number().optional(),
  blocking: agentBlockingSchema.optional(),
  noProcess: z.string().optional(),
  /**
   * Set instead of the fields above when Ajour couldn't read the plugins in
   * time, so it can't tell which process profiles are on: try again.
   */
  pluginsUnread: z.string().optional(),
};

/** One side of a change: the entry as it is now, or as it was committed. */
export const agentChangeValuesSchema = z.object({
  date: z.string(),
  /** The project's short display name. */
  projectName: z.string().optional(),
  projectCode: z.string().optional(),
  /** The project's full name. */
  projectFullName: z.string().optional(),
  /**
   * Properties that active plugins add to the project, keyed by plugin ID
   * then field ID, with defaults filled in.
   */
  projectProperties: z.record(z.record(z.string())).optional(),
  taskName: z.string().optional(),
  /**
   * Properties that active plugins add to the task, keyed by plugin ID then
   * field ID, with defaults filled in. A field that defaults to the task's
   * name holds the name the plugin's tool knows the task by.
   */
  taskProperties: z.record(z.record(z.string())).optional(),
  hours: z.number(),
  note: z.string().optional(),
});
export type AgentChangeValues = z.infer<typeof agentChangeValuesSchema>;

/** Ajour's pace check of a week, in decimal hours. */
const weekPaceSchema = z.object({
  loggedHours: z.number(),
  targetHours: z.number(),
  /** The targets of the week's days up to today. */
  expectedHours: z.number(),
  status: z.enum(["on-pace", "under", "over"]),
});

/**
 * get_week_lines (#533): the Commit page's lines, in decimal hours rounded
 * as the page copies them, and the time it keeps out of them beside them.
 */
const agentWeekLineSchema = z.object({
  projectId: z.string().optional(),
  /** The project's full name, as the external timesheet knows it. */
  projectName: z.string().optional(),
  projectCode: z.string().optional(),
  taskId: z.string().optional(),
  /** The name the task commits as: a plugin's mapped name, else its own. */
  taskName: z.string().optional(),
  hours: z.number(),
  /** The entries' notes merged with " | ". Empty when there are none. */
  comments: z.string(),
  entryIds: z.array(z.string()),
});
const weekLinesOutputSchema = z.object({
  /** The week's Monday. */
  weekOf: z.string(),
  groupBy: weekLinesGroupBySchema,
  /** Submitted: its entries are read-only until the user reopens it. */
  locked: z.boolean(),
  /** A section per day with lines, or one without a date when grouping by task. */
  sections: z.array(
    z.object({
      localDate: z.string().optional(),
      lines: z.array(agentWeekLineSchema),
    }),
  ),
  /**
   * Local only time, which never goes: per task, or per Local only project
   * without its tasks. Projects are named as the lines name theirs.
   */
  notSent: z.object({
    hours: z.number(),
    items: z.array(
      z.object({
        projectId: z.string(),
        projectName: z.string(),
        projectCode: z.string().optional(),
        taskId: z.string().optional(),
        taskName: z.string().optional(),
        hours: z.number(),
      }),
    ),
  }),
  /** Time on Not known yet tasks, which waits for what they commit as. */
  waiting: z.object({
    hours: z.number(),
    tasks: z.array(
      z.object({
        projectId: z.string(),
        taskId: z.string(),
        taskName: z.string(),
        hours: z.number(),
      }),
    ),
  }),
  /**
   * Time on non-working days, days with no capacity in Settings › General.
   * It stays out of the lines until the user moves it to a working day or
   * deletes it. A day with only empty entries lists 0 hours.
   */
  nonWorkingDays: z.object({
    hours: z.number(),
    days: z.array(z.object({ date: z.string(), hours: z.number() })),
  }),
  /**
   * The running entry when it runs in the week, with only the time it has
   * not saved yet, so the lines and it add up to the week's time once.
   */
  running: z
    .object({
      ...agentProjectRefShape,
      timerId: z.string(),
      date: z.string(),
      /**
       * Counted minutes not in any saved entry yet. When it continues
       * today's saved entry, whose saved time a line holds, only the time
       * since; never below 0.
       */
      unsavedMinutes: z.number(),
      /** The saved entry it continues, if any. */
      entryId: z.string().optional(),
    })
    .nullable(),
});

/** A reaction on a comment: how many people gave it, and whether the user did. */
const agentCommentReactionSchema = z.object({
  reaction: backlogReactionSchema,
  count: z.number(),
  byUser: z.boolean(),
});

/** Output schemas of the read tools, by MCP tool name. */
const readToolOutputSchemas = {
  get_running_timer: z.object({ running: agentRunningTimerSchema.nullable() }),
  list_time_entries: z.object({
    entries: z.array(agentTimeEntrySchema),
    running: agentRunningTimerSchema.nullable(),
    /** One per day of the range, oldest first. Absent from an older Ajour. */
    targets: z.array(agentDayTargetSchema).optional(),
  }),
  list_projects: z.object({ projects: z.array(agentProjectSchema) }),
  list_work_items: z.object({ workItems: z.array(agentWorkItemSchema) }),
  get_work_item: agentWorkItemSchema.extend({
    description: z.string().optional(),
    ...agentTrackerFieldsShape,
    subitems: z.array(
      z.object({
        workItemId: z.string(),
        title: z.string(),
        status: agentWorkItemSchema.shape.status,
      }),
    ),
    ...agentWorkItemProcessShape,
  }),
  list_specs: z.object({
    specs: z.array(agentSpecSchema),
    /** Every spec, across pages. */
    total: z.number(),
    /** Pass it back as `cursor` for the next page; opaque. */
    nextCursor: z.string().optional(),
    /** Set when no process profile is on, so no item is a spec. */
    noProcess: z.string().optional(),
    /**
     * Set, with no specs, when Ajour couldn't read the plugins in time to
     * tell which process profiles are on: try again.
     */
    pluginsUnread: z.string().optional(),
  }),
  get_spec: z.object({
    spec: agentSpecSchema,
    /**
     * Its tree depth first: each Backlog item in blocking order (Start,
     * Then, Last, then done), followed by its subitems in theirs.
     */
    rows: z.array(agentSpecRowSchema),
    /** Every row, across pages. */
    total: z.number(),
    nextCursor: z.string().optional(),
    /**
     * Specs inside this spec's tree, which head their own: call get_spec.
     * At most MAX_SPECS_INSIDE; `specsInsideCount` counts them all.
     */
    specsInside: z.array(z.object(agentSpecRefShape)),
    specsInsideCount: z.number(),
  }),
  list_work_item_comments: z.object({
    /** Oldest first: the newest `limit` comments before the cursor. */
    comments: z.array(
      z.object({
        commentId: z.string(),
        author: z.object({ id: z.string(), name: z.string() }),
        /** Whether the user wrote it. */
        byUser: z.boolean(),
        /** Markdown. */
        body: z.string(),
        createdAt: z.string(),
        updatedAt: z.string().optional(),
        reactions: z.array(agentCommentReactionSchema).optional(),
      }),
    ),
    total: z.number().optional(),
    earlierCursor: z.string().optional(),
  }),
  get_week_changes: z.object({
    changes: z.array(
      z.object({
        change: z.enum(["added", "updated", "deleted"]),
        entryId: z.string(),
        /** "ajour:" and 8 hex characters. Never changes for the entry. */
        externalId: z.string(),
        /**
         * "v:" and 8 hex characters. Changes with any compared value of the
         * entry or its committed copy. Pass it to mark_entries_committed.
         */
        version: z.string(),
        /** False when the user unchecked it on the Commit page. */
        checked: z.boolean(),
        /** Missing for a deleted entry. */
        current: agentChangeValuesSchema.optional(),
        /** For updated and deleted entries: what the external timesheet holds. */
        committed: agentChangeValuesSchema.optional(),
      }),
    ),
  }),
  get_week_status: z.object({
    /** The week's Monday. */
    weekOf: z.string(),
    /** Pass it to submit_week. It changes with the committed entries and their exact durations, the change count or the lock. */
    version: z.string(),
    /** Submitted: its entries are read-only until the user reopens it. */
    locked: z.boolean(),
    /** Changes not committed yet. submit_week refuses until it is 0. */
    uncommittedChanges: z.number(),
    /** What the external timesheet holds each day, Monday first, from the committed copies. */
    committedHoursByDay: z.array(
      z.object({ date: z.string(), hours: z.number() }),
    ),
    /** Each committed entry of the week as the external timesheet holds it, deleted ones included until their deletion is committed. */
    committedEntries: z.array(
      z.object({
        entryId: z.string(),
        externalId: z.string(),
        committed: agentChangeValuesSchema,
      }),
    ),
    /** Ask the user before submitting a week whose status is not "on-pace". */
    pace: weekPaceSchema,
  }),
  get_week_lines: weekLinesOutputSchema,
  // Reads for the terminal (#532).
  /** The running entry is in `running` when its short id or its timer's matches. */
  find_entries: z.object({
    entries: z.array(agentTimeEntrySchema),
    running: agentRunningTimerSchema.nullable(),
  }),
  /** Null when no entry is saved, the running one aside. */
  get_last_saved_entry: z.object({ entry: agentTimeEntrySchema.nullable() }),
  list_calendar_suggestions: z.object({
    /** Oldest first, as the pages list them. */
    suggestions: z.array(agentCalendarSuggestionSchema),
    /** How many the Settings filters hide and the list leaves out. */
    hidden: z.number(),
    /** A calendar Ajour couldn't read, with why. Its last events still count. */
    errors: z.array(z.object({ calendar: z.string(), message: z.string() })),
  }),
} as const satisfies Record<ReadToolName, z.AnyZodObject>;

/** One backlog item of a tracker write, and the tracker it was for. */
const trackerWriteItemSchema = z.object({
  workItemId: z.string(),
  /** Such as "Azure DevOps". */
  tracker: z.string(),
});

/**
 * Where an agent's tracker write went (ADR 0034). It goes at once, with no
 * Undo: written, held for Sync review because editing work items is off on
 * its connection (the tracker is unchanged), or failed. A write to several
 * items, such as a move that carries subitems, is `partial` when the tracker
 * took some of them and not others. `message` says it as a sentence, such as
 * "Written to Azure DevOps.". Absent when the write changed only Ajour.
 */
export const trackerWriteSchema = z.object({
  outcome: z.enum(["written", "partial", "held", "failed"]),
  message: z.string(),
  /**
   * For a write to several items: those the tracker took, those held for
   * Sync review, and those it didn't take, each with its tracker.
   */
  written: z.array(trackerWriteItemSchema).optional(),
  held: z.array(trackerWriteItemSchema).optional(),
  notWritten: z.array(trackerWriteItemSchema).optional(),
});
export type TrackerWrite = z.infer<typeof trackerWriteSchema>;

/** What a comment tool's write returns: the item, and where the write went. */
const agentCommentWriteResultSchema = z.object({
  workItemId: z.string(),
  externalId: agentWorkItemSchema.shape.externalId,
  sourceUrl: agentWorkItemSchema.shape.sourceUrl,
  trackerWrite: trackerWriteSchema,
});

/**
 * What the tools that change who has an item return (#1085): the item after
 * the write, with who has it now (`with`), and where the write and the
 * reason's comment went (`trackerWrite`). No `trackerWrite` when the tracker
 * already had every value and no reason went.
 */
const agentWithWriteResultSchema = agentWorkItemSchema.extend({
  ...agentTrackerFieldsShape,
  with: agentWithSchema.optional(),
  trackerWrite: trackerWriteSchema.optional(),
});

/**
 * What a refresh says of each item it was named (#1087), in the order
 * asked: the item, whether it refreshed the item alone or a spec with its
 * tree, and `failed` with the reason when the item couldn't refresh.
 */
const agentRefreshedItemSchema = agentWorkItemSchema
  .pick({
    workItemId: true,
    title: true,
    externalId: true,
    sourceUrl: true,
  })
  .partial()
  .extend({
    /** The reference as the call gave it. */
    item: z.string(),
    /** `spec` refreshed the spec and every open item of its tree. */
    scope: z.enum(["item", "spec"]).optional(),
    /** For a spec: the open items of its tree read with it. */
    treeItemCount: z.number().optional(),
    /**
     * `partial`: a spec that refreshed while some items of its tree didn't,
     * `notRefreshedCount` of them, with the reasons in `message`.
     */
    outcome: z.enum(["refreshed", "partial", "failed"]),
    /** For a partial spec: the items of its tree that didn't refresh. */
    notRefreshedCount: z.number().optional(),
    /** Why it, or some of its tree, couldn't refresh. */
    message: z.string().optional(),
  });

/**
 * What a create returns (#1091): the item as the other tools give it. A
 * create in a tracker adds where it went (`trackerWrite`, partial when a
 * step after the create failed) and what's `missing`, and, in a spec, who
 * has it. Ajour's `workItemId`, its status and priority are absent when
 * the item isn't in the backlog yet: name it by its `externalId` later.
 */
const agentCreatedItemSchema = agentWorkItemSchema.partial().extend({
  ...agentTrackerFieldsShape,
  with: agentWithSchema.optional(),
  trackerWrite: trackerWriteSchema.optional(),
  /** The steps after the create that failed. Never create it again. */
  missing: z.array(z.string()).optional(),
});

/** A task the task tools name, with its project. */
const agentTaskRefSchema = z.object({
  taskId: z.string(),
  name: z.string(),
  projectId: z.string(),
  projectName: z.string(),
});

/** What the task tools (#1165) return, besides the Undo token. */
const taskWriteToolResultSchemas = {
  create_task: z.object({
    taskId: z.string(),
    name: z.string(),
    projectId: z.string(),
    /** `existing`: the project had an active task of that name. Nothing changed. */
    outcome: z.enum(["created", "restored", "existing"]),
  }),
  edit_task: z.object({
    taskId: z.string(),
    name: z.string(),
    projectId: z.string(),
    favorite: z.boolean(),
    /** 1 to 9 is that number key, 10 is the key 0. Absent when it has none. */
    pinnedSlot: pinnedSlotNumberSchema.optional(),
    /** The task that held the slot before, and lost it. */
    slotTakenFrom: agentTaskRefSchema.optional(),
  }),
  archive_tasks: z.object({
    archived: z.number(),
    /** A running entry on one of them stopped and was saved. */
    savedRunningEntry: z.boolean(),
  }),
  restore_tasks: z.object({ restored: z.number() }),
  merge_task: z.object({
    intoTaskId: z.string(),
    movedEntries: z.number(),
    /** Entries in submitted weeks, which stay on the merged task. */
    keptEntries: z.number(),
    movedRunningEntry: z.boolean(),
  }),
  /** The project's active tasks, in their new order. */
  reorder_tasks: z.object({
    projectId: z.string(),
    taskIds: z.array(z.string()),
  }),
} as const;

/**
 * What each write tool returns, by MCP tool name, before Ajour adds the
 * write's `undoToken`.
 */
export const writeToolResultSchemas = {
  start_timer: z.object({
    running: agentRunningTimerSchema,
    /** The entry a Switch saved, when one was running. */
    saved: agentTimeEntrySchema.optional(),
  }),
  stop_timer: z.object({
    stopped: z.literal(true),
    countedMinutes: z.number(),
    /** The saved entry. Absent from an older Ajour. */
    entry: agentTimeEntrySchema.optional(),
  }),
  edit_running_entry: z.object({ running: agentRunningTimerSchema }),
  create_entry: agentTimeEntrySchema,
  /** The new entries, in the order asked. */
  create_entries: z.object({ entries: z.array(agentTimeEntrySchema) }),
  edit_entry: agentTimeEntrySchema,
  /** The entries as they are after the change, in the order asked. */
  edit_entries: z.object({ entries: z.array(agentTimeEntrySchema) }),
  move_entry: agentTimeEntrySchema,
  duplicate_entry: agentTimeEntrySchema,
  /**
   * The entries that landed, in the order asked: the moved entries, or the
   * new copies.
   */
  relocate_entries: z.object({ entries: z.array(agentTimeEntrySchema) }),
  /** The day's entry ids in their new order, top first. */
  reorder_entries: z.object({
    date: z.string(),
    entryIds: z.array(z.string()),
  }),
  /** How many of the listed changes Ajour committed. */
  mark_entries_committed: z.object({ committed: z.number() }),
  /** How many entries the Commit page now lists as updated. */
  mark_entries_not_committed: z.object({ marked: z.number() }),
  submit_week: z.object({ weekOf: z.string(), locked: z.literal(true) }),
  /** The reopened week's Monday. */
  reopen_week: z.object({ weekOf: z.string(), locked: z.literal(false) }),
  accept_calendar_suggestions: z.object({
    /** The new entries, in the order asked. */
    entries: z.array(agentTimeEntrySchema),
    /** How many meetings now have their project remembered. A one-off event has none. */
    remembered: z.number(),
  }),
  dismiss_calendar_suggestions: z.object({ dismissed: z.number() }),
  /** The hidden meeting's title. */
  hide_calendar_meeting: z.object({
    meeting: z.string(),
    hidden: z.literal(true),
  }),
  /** The meeting whose project Ajour no longer fills in. */
  forget_calendar_meeting: z.object({
    meeting: z.string(),
    remembered: z.literal(false),
  }),
  /** How many entries Ajour deleted. */
  delete_entries: z.object({ deleted: z.number() }),
  /** The counted minutes the discard dropped. A continued entry keeps its saved time. */
  discard_timer: z.object({ discardedMinutes: z.number() }),
  continue_entry: z.object({
    running: agentRunningTimerSchema,
    /** The entry a Switch saved, when another one was running. */
    saved: agentTimeEntrySchema.optional(),
  }),
  /** The undone action, as its Undo toast names it, such as "Deleted 2 entries". */
  undo: z.object({ undone: z.string() }),
  create_work_item: agentCreatedItemSchema,
  create_spec: agentCreatedItemSchema,
  edit_work_item: agentWorkItemSchema.extend({
    trackerWrite: trackerWriteSchema.optional(),
    /**
     * For a synced description written to its source: written, merged with
     * the source's change, already there, in conflict for the user to
     * resolve, held for Sync review, or failed. The text is saved in Ajour
     * in every case.
     */
    descriptionSave: z
      .object({
        outcome: z.enum([
          "written",
          "merged",
          "unchanged",
          "conflict",
          "held",
          "failed",
        ]),
        message: z.string().optional(),
      })
      .optional(),
  }),
  move_work_item: agentWorkItemSchema.extend({
    trackerWrite: trackerWriteSchema.optional(),
  }),
  settle_work_item: agentWorkItemSchema.extend({
    trackerWrite: trackerWriteSchema.optional(),
    /**
     * Present when the item was with the user under a process profile:
     * handed back to an agent with the settle (#1082), or refused, with the
     * reason, while the settle stands.
     */
    handBack: z
      .object({
        outcome: z.enum(["handedBack", "refused"]),
        reason: z.string().optional(),
      })
      .optional(),
  }),
  /** The comment goes to the item's tracker at once. */
  post_work_item_comment: agentCommentWriteResultSchema,
  /** The edit goes to the item's tracker at once. */
  edit_work_item_comment: agentCommentWriteResultSchema.extend({
    commentId: z.string(),
  }),
  /** The reaction goes to the item's tracker at once. */
  react_to_work_item_comment: agentCommentWriteResultSchema.extend({
    commentId: z.string(),
    /** The comment's reactions after the change. */
    reactions: z.array(agentCommentReactionSchema),
  }),
  set_work_item_with: agentWithWriteResultSchema,
  assign_work_item: agentWithWriteResultSchema,
  set_work_item_labels: agentWithWriteResultSchema,
  refresh_work_items: z.object({ items: z.array(agentRefreshedItemSchema) }),
  set_blockers: agentWithWriteResultSchema.extend({
    /** The items that block it now, in the tracker's order. */
    blockedBy: z.array(agentBlockerSchema.omit({ done: true })).optional(),
  }),
  unsettle_work_item: agentWorkItemSchema,
  /** `trackerWrite` says where the comment went, when one was given. */
  snooze_work_item: agentWorkItemSchema.extend({
    trackerWrite: trackerWriteSchema.optional(),
  }),
  unsnooze_work_item: agentWorkItemSchema,
  archive_work_item: agentWorkItemSchema,
  restore_work_item: agentWorkItemSchema,
  /** The new project, as list_projects lists it. */
  create_project: agentProjectSchema,
  edit_project: agentProjectSchema.extend({
    /** Entries of the weeks not submitted that a rounding change re-rounded. */
    reroundedEntries: z.number().optional(),
  }),
  archive_project: agentProjectSchema.extend({
    /** It stopped and saved the running entry on the project. */
    savedRunningEntry: z.boolean(),
  }),
  restore_project: agentProjectSchema,
  /** The active projects' ids, in their new order. */
  reorder_projects: z.object({ projectIds: z.array(z.string()) }),
  ...taskWriteToolResultSchemas,
  /** How many items Ajour deleted: the item and its subitems. */
  delete_work_item: z.object({ workItemId: z.string(), deleted: z.number() }),
  pin_work_item: agentWorkItemSchema,
  unpin_work_item: agentWorkItemSchema,
  /** How many items are now in the order given. */
  reorder_work_items: z.object({ reordered: z.number() }),
  set_source_state: agentWorkItemSchema.extend({
    trackerWrite: trackerWriteSchema.optional(),
  }),
} as const satisfies Record<WriteToolName, z.AnyZodObject>;
export type WriteToolResult<Name extends WriteToolName> = z.infer<
  (typeof writeToolResultSchemas)[Name]
>;

/** The Undo token every write tool returns. */
const undoTokenShape = {
  /**
   * Pass it to undo to take the write back while its Undo toast shows.
   * Null when the write changed nothing Ajour can undo, and for a write to
   * the item's tracker, which goes at once (ADR 0034).
   */
  undoToken: z.string().nullable(),
};

/**
 * Typed per tool, so a caller such as the CLI reads each write's own
 * fields along with its token.
 */
type ShapeOf<Schema> = Schema extends z.ZodObject<infer Shape> ? Shape : never;

const writeToolOutputSchemas = Object.fromEntries(
  Object.entries(writeToolResultSchemas).map(([name, schema]) => [
    name,
    schema.extend(undoTokenShape),
  ]),
) as {
  [Name in WriteToolName]: z.ZodObject<
    ShapeOf<(typeof writeToolResultSchemas)[Name]> & typeof undoTokenShape
  >;
};

/** A workflow state as Settings › Workflow shows it, at its board `position`, 1 first. */
const agentWorkflowStateSchema = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
  /** Moving an item into a done state closes it. */
  done: z.boolean(),
  position: z.number().int(),
  /** Backlog items in it, archived ones included. */
  itemCount: z.number().int(),
});

const cleanUpRuleSchema = z.object({
  enabled: z.boolean(),
  days: z.number().int(),
});

/**
 * The preferences as get_preferences reads them, by Settings page (#1170).
 * A group or value kept outside the window's own state, by the desktop app
 * or the local API, is missing when Ajour couldn't read it: `unread` says
 * why.
 */
const agentPreferencesSchema = z.object({
  time: z.object({
    /** Each weekday's target, in hours. */
    weekdayHours: z.object(
      Object.fromEntries(AGENT_WEEKDAYS.map((day) => [day, z.number()])) as {
        [Day in (typeof AGENT_WEEKDAYS)[number]]: z.ZodNumber;
      },
    ),
    hideNonWorkingDays: z.boolean(),
    overCapacityWarning: z.boolean(),
    underTargetSubmitWarning: z.boolean(),
    paceTolerancePercent: z.number(),
    rounding: z.object({
      mode: roundingModeSchema,
      stepMinutes: z.number(),
      minimumMinutes: z.number(),
      roundTypedHours: z.boolean(),
    }),
  }),
  calendar: z.object({
    hideAllDay: z.boolean(),
    hideDeclined: z.boolean(),
    hideFree: z.boolean(),
    hideUnanswered: z.boolean(),
    hideShorterThanMinutes: z.number(),
    refreshMinutes: z.number(),
    /** Recurring meetings Ajour fills in with a project, or hides. */
    rememberedMeetings: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        hidden: z.boolean(),
        ...agentProjectRefShape,
      }),
    ),
  }),
  backlog: z.object({
    closeParentSubitems: z.enum(["ask", "include", "leave"]),
  }),
  general: z.object({
    changesEndSnoozeEarly: z.boolean(),
    keepRunning: z.boolean().optional(),
    terminalApp: z.string().nullable().optional(),
    /** The installed terminals `terminalApp` may name. */
    terminalApps: z
      .array(z.object({ value: z.string(), label: z.string() }))
      .optional(),
  }),
  appearance: z.object({
    colorMode: z.enum(["system", "light", "dark"]),
    sidebarDensity: z.enum(["comfortable", "compact"]),
    sidebarGrouping: z.enum(["list", "project"]),
  }),
  storage: z
    .object({
      cacheSizeLimit: z.string(),
      reviewClonesSizeLimit: z.string(),
    })
    .optional(),
  worktrees: z
    .object({
      startIn: worktreeStartInSchema,
      removeFinished: cleanUpRuleSchema,
      removeUnused: cleanUpRuleSchema,
    })
    .optional(),
  diagnostics: z
    .object({
      writeEventsToLocalFile: z.boolean(),
      keepLogsForDays: z.number(),
    })
    .optional(),
  /** Settings › Workflow: the states in board order. */
  workflow: z.object({ states: z.array(agentWorkflowStateSchema) }),
  /** What Ajour couldn't read, and why. */
  unread: z.array(z.string()).optional(),
});
export type AgentPreferences = z.infer<typeof agentPreferencesSchema>;

/**
 * What each app control write returns, by MCP tool name, before Ajour adds
 * its `undoToken`, as it does to a write's.
 */
export const appControlToolResultSchemas = {
  /** The run Run now started: it has no Undo. */
  run_scheduled_task: z.object({
    id: z.string(),
    name: z.string(),
    /** The run's own chat in Ajour's agent panel. */
    chatId: z.string(),
    /**
     * `started`: its chat runs now. `waiting`: it starts once the agent is
     * free, such as when the chat reply that asked for it ends, and fails
     * as busy after 30 minutes. `ended`: it ended before its chat started,
     * such as when Ajour couldn't read its app's window, with `reason`.
     */
    run: z.enum(["started", "waiting", "ended"]),
    reason: z.string().optional(),
  }),
  /**
   * Each sync Sync now ran on the connection (#1171), in order: its
   * `backlog`, its team's projects (`team`), the projects it manages
   * (`projects`) and its pull requests (`pullRequests`). It has no Undo.
   */
  sync_connection: z.object({
    connectionId: z.string(),
    connection: z.string(),
    syncs: z.array(
      z.object({
        kind: z.enum(["backlog", "team", "projects", "pullRequests"]),
        outcome: z.enum(["synced", "failed"]),
        /** What Settings › Plugins says after it, or why it failed. */
        message: z.string(),
      }),
    ),
  }),
  /**
   * What came of sending a held change (#1171), with no Undo: `sent` went
   * to the tracker, `held` is still held with why, and `conflict` met a
   * change in the tracker, which Sync review now lists as a conflict.
   */
  send_held_change: z.object({
    id: z.string(),
    kind: z.enum(heldChangeKinds),
    workItemId: z.string(),
    title: z.string().optional(),
    outcome: z.enum(["sent", "held", "conflict", "failed"]),
    message: z.string(),
  }),
  /**
   * The item after the conflict ended (#1171). Keep mine's write went to
   * the tracker at once, as `trackerWrite` says, with no Undo (ADR 0034);
   * Take source stays in Ajour, with Undo.
   */
  resolve_description_conflict: z.object({
    workItemId: z.string(),
    title: z.string(),
    /** The description in Ajour now. */
    description: z.string(),
    trackerWrite: trackerWriteSchema.optional(),
  }),
  /** The field after the issue ended (#1171), with Undo. */
  resolve_estimate_conflict: z.object({
    workItemId: z.string(),
    title: z.string(),
    field: estimateFieldSchema,
    /** The field's value in Ajour now, in hours. Null is empty. */
    value: z.number().nullable(),
  }),
  /**
   * The backlog items the staged items became or updated (#1171). Undo
   * takes them back out, and the next sync stages them again.
   */
  import_staged_items: z.object({
    importedCount: z.number(),
    updatedCount: z.number(),
    workItems: z.array(
      agentWorkItemSchema.pick({
        workItemId: true,
        title: true,
        externalId: true,
      }),
    ),
  }),
  /**
   * How many staged items left Sync review (#1171). Undo is the user's,
   * in Ajour's toast: a sync no longer stages them.
   */
  dismiss_staged_items: z.object({ dismissedCount: z.number() }),
  /** What the call changed, as it is now. A value already set is left out. */
  update_preferences: z.object({ changed: updatePreferencesInputSchema }),
  add_workflow_state: agentWorkflowStateSchema,
  rename_workflow_state: agentWorkflowStateSchema,
  move_workflow_state: agentWorkflowStateSchema,
  delete_workflow_state: z.object({
    id: z.string(),
    name: z.string(),
    /** The items that were in it. */
    itemCount: z.number().int(),
    /** Where they went; without it, they have no workflow state now. */
    movedTo: z.object({ id: z.string(), name: z.string() }).optional(),
  }),
} as const satisfies Record<AppControlWriteToolName, z.AnyZodObject>;
export type AppControlToolResult<Name extends AppControlWriteToolName> =
  z.infer<(typeof appControlToolResultSchemas)[Name]>;

const appControlToolOutputSchemas = Object.fromEntries(
  Object.entries(appControlToolResultSchemas).map(([name, schema]) => [
    name,
    schema.extend(undoTokenShape),
  ]),
) as {
  [Name in AppControlWriteToolName]: z.ZodObject<
    ShapeOf<(typeof appControlToolResultSchemas)[Name]> & typeof undoTokenShape
  >;
};

/** A held change of Sync review, as list_held_changes gives it (#1171). */
const agentHeldChangeSchema = z.object({
  /** What send_held_change takes. */
  id: z.string(),
  kind: z.enum(heldChangeKinds),
  /** What the change is, as Sync review labels it, such as "Description". */
  label: z.string(),
  workItemId: z.string(),
  /** Absent when the item is no longer in the backlog. */
  title: z.string().optional(),
  externalId: z.string().optional(),
  connectionId: z.string(),
  connection: z.string(),
  /** The change as it would be sent. */
  detail: z.string(),
  /** Why it can't be sent now, as Sync review says. Absent when it can. */
  blocked: z.string().optional(),
});

/** A description that changed on both sides since they last agreed. */
const agentDescriptionConflictSchema = z.object({
  workItemId: z.string(),
  title: z.string(),
  externalId: z.string().optional(),
  /** The text in Ajour now. */
  mine: z.string(),
  /** The text in the item's tracker. */
  source: z.string(),
  /** Why keep "mine" can't write it, as Sync review then hides Keep mine. */
  keepMineBlocked: z.string().optional(),
});

/** An estimate that conflicts with its tracker, or whose upload failed. */
const agentEstimateIssueSchema = z.object({
  workItemId: z.string(),
  title: z.string(),
  externalId: z.string().optional(),
  field: estimateFieldSchema,
  /** Both sides changed it since the last sync, in hours. Null is empty. */
  conflict: z
    .object({
      local: z.number().nullable(),
      remote: z.number().nullable(),
      lastSynced: z.number().nullable(),
    })
    .optional(),
  /** Why its upload failed: only `dismiss` ends such an issue. */
  error: z.string().optional(),
});

/** A backlog item a sync staged for review, not in the backlog yet. */
const agentStagedItemSchema = z.object({
  /** What import_staged_items and dismiss_staged_items take. */
  id: z.string(),
  title: z.string(),
  externalId: z.string(),
  type: z.string(),
  connectionId: z.string(),
  connection: z.string(),
  projectName: z.string().optional(),
  state: z.string().optional(),
  assignedTo: z.string().optional(),
  /** The backlog item an import updates, when it has one. */
  updatesWorkItemId: z.string().optional(),
});

/** What each app control read returns, by MCP tool name: no `undoToken`. */
export const appControlReadToolOutputSchemas = {
  get_preferences: agentPreferencesSchema,
  list_held_changes: z.object({
    heldChanges: z.array(agentHeldChangeSchema),
    descriptionConflicts: z.array(agentDescriptionConflictSchema),
    estimateIssues: z.array(agentEstimateIssueSchema),
    stagedItems: z.array(agentStagedItemSchema),
    /** Why staged items couldn't be read, such as with no local API. */
    stagedItemsUnavailable: z.string().optional(),
  }),
} as const satisfies Record<AppControlReadToolName, z.AnyZodObject>;

/**
 * Output schemas of the tools the window runs, by MCP tool name: the read
 * and write tools and the app control tools. The API checks each renderer
 * result against its schema before the agent sees it.
 */
export const dataToolOutputSchemas = {
  ...readToolOutputSchemas,
  ...writeToolOutputSchemas,
  ...appControlReadToolOutputSchemas,
  ...appControlToolOutputSchemas,
} as const satisfies Record<WindowToolName, z.AnyZodObject>;
export type DataToolOutput<Name extends WindowToolName> = z.infer<
  (typeof dataToolOutputSchemas)[Name]
>;

/** How an agent session ended. */
export const agentSessionOutcomeSchema = z.enum([
  "done",
  "failed",
  "cancelled",
]);
export type AgentSessionOutcome = z.infer<typeof agentSessionOutcomeSchema>;

export const agentSessionMessageSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("update"), at: z.number(), text: z.string() }),
  z.object({
    kind: z.literal("question"),
    at: z.number(),
    questionId: z.string(),
    text: z.string(),
    choices: z.array(z.string()).optional(),
  }),
  z.object({
    kind: z.literal("answer"),
    at: z.number(),
    questionId: z.string(),
    text: z.string(),
  }),
  z.object({
    kind: z.literal("end"),
    at: z.number(),
    outcome: agentSessionOutcomeSchema,
    summary: z.string(),
  }),
]);
export type AgentSessionMessage = z.infer<typeof agentSessionMessageSchema>;

/** A stretch of work an agent announced. See the glossary's "Agent session". */
export const agentSessionSchema = z.object({
  id: z.string(),
  client: agentClientRefSchema,
  title: z.string(),
  state: z.enum(["active", "stalled", ...agentSessionOutcomeSchema.options]),
  startedAt: z.number(),
  /** Unset while a question pauses the session, and once it ends. */
  deadlineAt: z.number().optional(),
  pausedRemainingMs: z.number().optional(),
  endedAt: z.number().optional(),
  messages: z.array(agentSessionMessageSchema),
  /** Set when Ajour's runner started the agent. The panel offers Stop. */
  runId: z.string().optional(),
  /** One link the panel shows once the session ends. */
  link: z.object({ label: z.string(), url: z.string().url() }).optional(),
});
export type AgentSession = z.infer<typeof agentSessionSchema>;

const agentQuestionBaseShape = {
  id: z.string(),
  client: agentClientRefSchema,
  sessionId: z.string().optional(),
  text: z.string(),
  choices: z.array(z.string()).optional(),
  askedAt: z.number(),
};

/** A question waiting for the user, as the indicator and panel show it. */
export const openAgentQuestionSchema = z.object({
  ...agentQuestionBaseShape,
  status: z.literal("open"),
});
export type OpenAgentQuestion = z.infer<typeof openAgentQuestionSchema>;

/**
 * A question an agent asked. Ending its session withdraws it while it is
 * still open.
 */
export const agentQuestionSchema = z.discriminatedUnion("status", [
  openAgentQuestionSchema,
  z.object({
    ...agentQuestionBaseShape,
    status: z.literal("answered"),
    answer: z.string(),
    answeredAt: z.number(),
  }),
  z.object({ ...agentQuestionBaseShape, status: z.literal("withdrawn") }),
]);
export type AgentQuestion = z.infer<typeof agentQuestionSchema>;

const agentActivityBaseShape = {
  at: z.number(),
  client: agentClientRefSchema,
  sessionId: z.string().optional(),
  tool: z.string(),
};

/**
 * One agent write, done or refused. Never a note or a tool input. A write
 * that failed with an exception is an AgentError instead.
 */
export const agentActivitySchema = z.discriminatedUnion("outcome", [
  z.object({
    ...agentActivityBaseShape,
    outcome: z.literal("ok"),
    action: z.string(),
    objectId: z.string(),
    objectTitle: z.string(),
  }),
  z.object({
    ...agentActivityBaseShape,
    outcome: z.literal("refused"),
    /** Ajour's sentence to the agent, such as "Restore the item first". */
    reason: z.string(),
  }),
]);
export type AgentActivity = z.infer<typeof agentActivitySchema>;

export const agentErrorSchema = z.object({
  at: z.number(),
  client: agentClientRefSchema.optional(),
  message: z.string(),
});
export type AgentError = z.infer<typeof agentErrorSchema>;

/** Everything the agent indicator and panel show, newest first. */
export const agentsSnapshotSchema = z.object({
  sessions: z.array(agentSessionSchema),
  openQuestions: z.array(openAgentQuestionSchema),
  activity: z.array(agentActivitySchema),
  errors: z.array(agentErrorSchema),
  /** When the user last opened the panel. Older errors and failures are seen. */
  seenAt: z.number(),
});
export type AgentsSnapshot = z.infer<typeof agentsSnapshotSchema>;

export const sessionToolInputSchemas = {
  begin_session: z.object({
    title: z.string().trim().min(1).max(200),
    estimateMinutes: z
      .number()
      .int()
      .min(1)
      .max(24 * 60),
  }),
  update_session: z.object({
    sessionId: z.string(),
    message: z.string().trim().min(1).max(2000),
    extraMinutes: z
      .number()
      .int()
      .min(1)
      .max(24 * 60)
      .optional(),
  }),
  end_session: z.object({
    sessionId: z.string(),
    outcome: agentSessionOutcomeSchema,
    summary: z.string().trim().min(1).max(4000),
  }),
  ask: z.object({
    question: z.string().trim().min(1).max(2000),
    choices: z
      .array(z.string().trim().min(1).max(200))
      .min(2)
      .max(6)
      .optional(),
    sessionId: z.string().optional(),
  }),
  wait_for_answer: z.object({ questionId: z.string() }),
} as const;
export type SessionToolName = keyof typeof sessionToolInputSchemas;

/** Output schemas of the session tools, which run in the API. */
export const sessionToolOutputSchemas = {
  begin_session: z.object({ sessionId: z.string(), deadline: z.string() }),
  update_session: z.object({
    state: agentSessionSchema.shape.state,
    deadline: z.string().nullable(),
  }),
  end_session: z.object({ ended: z.literal(true) }),
  ask: z.object({ questionId: z.string() }),
  /** MCP output schemas are objects, so this is not a union. */
  wait_for_answer: z.object({
    status: z.enum(["answered", "waiting", "withdrawn"]),
    /** Set when the status is answered. */
    answer: z.string().optional(),
  }),
} as const satisfies Record<SessionToolName, z.AnyZodObject>;
export type SessionToolOutput<Name extends SessionToolName> = z.infer<
  (typeof sessionToolOutputSchemas)[Name]
>;

/**
 * The local log tools: reads of the local log file (ADR 0014), the events
 * Settings › Diagnostics shows. They run in the API, which asks main's query
 * service, and only a client the user created has them: an agent task's
 * client never does. Values keep the log's own formats, so an invalid one is
 * refused with the query service's reason.
 */
export const logToolInputSchemas = {
  find_log_events: z.object({
    from: z
      .string()
      .describe("The earliest start, in UTC, such as 2026-11-18T19:55:00Z.")
      .optional(),
    to: z
      .string()
      .describe("The latest start, in UTC, such as 2026-11-18T20:55:00Z.")
      .optional(),
    outcome: z
      .enum([
        "problems",
        "ok",
        "noop",
        "refused",
        "cancelled",
        "timeout",
        "error",
      ])
      .describe("`problems` keeps every event that didn't end ok or noop.")
      .optional(),
    name: z
      .string()
      .describe("An event name, such as handoff.start.")
      .optional(),
    namePrefix: z
      .string()
      .describe("The start of event names, such as handoff.")
      .optional(),
    outcomeReason: z
      .string()
      .describe("An outcome_reason, such as plugin_error.")
      .optional(),
    pluginId: z.string().optional(),
    traceId: z.string().optional(),
    runtime: z.enum(["renderer", "api", "main"]).optional(),
    limit: z.number().int().min(1).max(200).optional(),
    cursor: z
      .string()
      .describe("The nextCursor of the previous page.")
      .optional(),
  }),
  get_log_trace: z.object({
    traceId: z.string().describe("An event's trace_id, 32 hex characters."),
  }),
} as const;
export type LogToolName = keyof typeof logToolInputSchemas;

/** One event of the local log file, exactly as it is stored. */
const logEventSchema = z.record(z.unknown());

/** Output schemas of the local log tools. */
export const logToolOutputSchemas = {
  find_log_events: z.object({
    /** Whether Ajour writes the file now. When off, only older events show. */
    logging: z.enum(["on", "off"]),
    /** Newest first. */
    events: z.array(logEventSchema),
    matchCount: z.number(),
    nextCursor: z.string().nullable(),
  }),
  get_log_trace: z.object({
    traceId: z.string(),
    eventCount: z.number(),
    /** The deepest span that didn't end ok or noop: usually the cause. */
    deepestFailureSpanId: z.string().nullable(),
    /** The trace's tree, depth first, oldest root first. */
    spans: z.array(
      z.object({
        depth: z.number(),
        deepestFailure: z.boolean(),
        /** Its parent span is not in the file, such as one a quit cut off. */
        missingParent: z.boolean(),
        event: logEventSchema,
      }),
    ),
    /** True when the trace has more spans than the tool returns. */
    truncated: z.boolean(),
  }),
} as const satisfies Record<LogToolName, z.AnyZodObject>;
export type LogToolOutput<Name extends LogToolName> = z.infer<
  (typeof logToolOutputSchemas)[Name]
>;

export const agentAnswerRequestSchema = z.object({
  text: z.string().trim().min(1).max(4000),
});
