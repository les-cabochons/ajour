import { z } from "zod";
import {
  agentTaskPlacementSchema,
  pluginFieldSchema,
  pluginFieldValuesSchema,
  removeSecretsSchema,
  secretExpirySchema,
  secretFieldSummarySchema,
} from "./plugins.ts";
import { isoDateSchema } from "./agent-tools.ts";

/**
 * Contracts for the agent runner: Settings › Agents, the agent tasks
 * plugins declare, and runs. See
 * docs/specs/2026-10-15-ajour-agent-runner-design.md.
 */

export const agentCliIdSchema = z.enum(["claude-code", "codex", "opencode"]);
export type AgentCliId = z.infer<typeof agentCliIdSchema>;

/** Ajour's own Chrome profile, or the user's Chrome through Playwright's extension. */
export const agentBrowserModeSchema = z.enum(["ajour-chrome", "my-chrome"]);
export type AgentBrowserMode = z.infer<typeof agentBrowserModeSchema>;

/**
 * What a chat's agent may do with Ajour's own tools (#1039): read only,
 * ask the user before each write or task start, or act at once with
 * receipts and Undo. Outside clients keep their own permission modes.
 */
export const chatPermissionSchema = z.enum(["read", "ask", "full"]);
export type ChatPermission = z.infer<typeof chatPermissionSchema>;

export const agentRunnerSettingsSchema = z.object({
  cli: agentCliIdSchema.nullable(),
  browserMode: agentBrowserModeSchema,
  /** Empty means the CLI's default model. */
  model: z.string().trim().max(120),
  /** The permission mode a new chat starts in (#1039). */
  permission: chatPermissionSchema.default("full"),
});
export type AgentRunnerSettings = z.infer<typeof agentRunnerSettingsSchema>;

export const agentRunnerSettingsUpdateSchema =
  agentRunnerSettingsSchema.partial();

/** A secret setting left empty keeps its saved value, as a connection's does. */
export const agentTaskSettingsUpdateSchema = z.object({
  values: pluginFieldValuesSchema,
  removeSecrets: removeSecretsSchema.optional(),
  secretExpiry: secretExpirySchema.optional(),
});

export const agentCliStatusSchema = z.object({
  id: agentCliIdSchema,
  label: z.string(),
  /** False when Ajour has no adapter for it yet. */
  supported: z.boolean(),
  installed: z.boolean(),
  version: z.string().optional(),
  refusalReason: z.string().optional(),
  /**
   * Whether Ajour can send it a timesheet chat message's images. Absent
   * from an older API, and false for a CLI Ajour has no adapter for.
   */
  images: z.boolean().optional(),
});
export type AgentCliStatus = z.infer<typeof agentCliStatusSchema>;

export const agentTaskStatusSchema = z.object({
  pluginId: z.string(),
  pluginName: z.string(),
  taskId: z.string(),
  label: z.string(),
  placement: agentTaskPlacementSchema,
  estimateMinutes: z.number().int(),
  settings: z.array(pluginFieldSchema),
  values: pluginFieldValuesSchema,
  /** The plugin's secret settings the vault holds, never a value. */
  secretFields: z.array(secretFieldSummarySchema).optional(),
  weekLink: z.string().optional(),
  /** Why the task has no week link, when its template uses a secret setting. */
  weekLinkRefusal: z.string().optional(),
  /** Why the task cannot run now, such as "Fill in Workday timesheet URL". Empty when ready. */
  blockers: z.array(z.string()),
});
export type AgentTaskStatus = z.infer<typeof agentTaskStatusSchema>;

/** A chat id, as the window makes it up: 1 to 64 letters, digits, - or _. */
export const chatIdSchema = z
  .string()
  .regex(
    /^[A-Za-z0-9_-]{1,64}$/,
    "A chat id is 1 to 64 letters, digits, - or _.",
  );

/**
 * A plugin task's run: the first turn of its task chat, a chat Ajour starts
 * in the agent panel (#1015). `chat` is that chat, `turnId` its first turn.
 */
export const agentRunSchema = z.object({
  id: z.string(),
  pluginId: z.string(),
  taskId: z.string(),
  weekOf: isoDateSchema,
  sessionId: z.string(),
  startedAt: z.number(),
  chat: chatIdSchema,
  turnId: z.string(),
  conversationId: z.string(),
  /**
   * The MCP client the user added that started it with start_agent_task
   * (#1038), which its task chat names. Absent when the user started it, by
   * a click or from one of Ajour's own chats.
   */
  startedBy: z.object({ clientId: z.string(), name: z.string() }).optional(),
  /**
   * Its task chat's permission mode (#1039): the asking chat's when a chat
   * started it, the default in Settings › Agents otherwise.
   */
  permission: chatPermissionSchema.optional(),
});
export type AgentRun = z.infer<typeof agentRunSchema>;

/** A run's start: the run, and whether starting it turned MCP on. */
export const agentRunStartedSchema = agentRunSchema.extend({
  mcpTurnedOn: z.boolean().optional(),
});
export type AgentRunStarted = z.infer<typeof agentRunStartedSchema>;

/**
 * A task chat an agent started with start_agent_task (#1038), on the
 * window's event stream: the window adds it to Recent without opening it,
 * and follows its turn. `startedBy` names the client that started it, when
 * it isn't one of Ajour's own chats.
 */
export const taskChatStartedSchema = z.object({
  run: agentRunSchema,
  label: z.string(),
  startedBy: z.string().optional(),
  mcpTurnedOn: z.boolean().optional(),
});
export type TaskChatStarted = z.infer<typeof taskChatStartedSchema>;

export const agentRunnerOverviewSchema = z.object({
  settings: agentRunnerSettingsSchema,
  clis: z.array(agentCliStatusSchema),
  tasks: z.array(agentTaskStatusSchema),
  currentRun: agentRunSchema.nullable(),
});
export type AgentRunnerOverview = z.infer<typeof agentRunnerOverviewSchema>;

/** A task a plugin declares, run for one week. */
export const pluginTaskRunRequestSchema = z.object({
  pluginId: z.string().min(1),
  taskId: z.string().min(1),
  weekOf: isoDateSchema,
  /**
   * The task chat's id, which the window makes up so it can show the chat
   * at once. Ajour makes one up when it is absent.
   */
  chat: chatIdSchema.optional(),
});
export type PluginTaskRunRequest = z.infer<typeof pluginTaskRunRequestSchema>;

/**
 * Ajour's own agent tasks. Deck's are about one pull request at one head and
 * run as turns of the pull request's conversation, without the timesheet
 * rules. `timesheet.chat` is a turn of one of the agent panel's chats, about
 * the user's own timesheet.
 */
export const coreAgentTaskSchema = z.enum([
  "deck.guide",
  "deck.ask",
  "deck.chat",
  // The review bot's guard model (#997 review): reads what a bot wrote, writes nothing.
  "deck.guard",
  "timesheet.chat",
]);
export type CoreAgentTask = z.infer<typeof coreAgentTaskSchema>;

/** The core tasks about one pull request at one head. */
export const deckAgentTaskSchema = coreAgentTaskSchema.exclude([
  "timesheet.chat",
]);
export type DeckAgentTask = z.infer<typeof deckAgentTaskSchema>;

/** The longest message one turn carries, such as a typed question. */
export const AGENT_TURN_MESSAGE_MAX = 8000;

export const coreTaskRunRequestSchema = z.object({
  task: deckAgentTaskSchema,
  /** The pull request's Ajour ID. */
  pullRequest: z.string().trim().min(1).max(512),
  /** The head commit the turn is about. */
  head: z.string().regex(/^[0-9a-f]{7,64}$/i, "A head is a commit ID."),
  /** The user's own words, such as a typed question or a chat message. */
  message: z.string().trim().min(1).max(AGENT_TURN_MESSAGE_MAX).optional(),
});
export type CoreTaskRunRequest = z.infer<typeof coreTaskRunRequestSchema>;

/** The most entries a timesheet chat message names as the user's selection. */
export const TIMESHEET_CHAT_SELECTION_MAX = 500;

/**
 * What the page showed when the user sent a timesheet chat message, so
 * "these" and "this week" mean what the user sees. Ids only: the agent
 * reads the entries through its tools.
 */
export const timesheetChatContextSchema = z.object({
  /** The entries selected on the page, when any. */
  selectedEntryIds: z
    .array(z.string().min(1).max(200))
    .max(TIMESHEET_CHAT_SELECTION_MAX)
    .optional(),
  /** The Monday of the week the page shows. */
  weekOf: isoDateSchema.optional(),
  /** The user's today, as the window reads it. */
  today: isoDateSchema.optional(),
});
export type TimesheetChatContext = z.infer<typeof timesheetChatContextSchema>;

/** The most images one timesheet chat message carries. */
export const TIMESHEET_CHAT_IMAGES_MAX = 4;
/**
 * The longest one image is, as base64 characters: about 2.2 MB of image.
 * The window scales a larger one down before it sends it.
 */
export const TIMESHEET_CHAT_IMAGE_BASE64_MAX = 3_000_000;
/** The longest edge, in pixels, the window scales an image down to. */
export const TIMESHEET_CHAT_IMAGE_EDGE_MAX = 1568;

/**
 * An image the user pasted or dropped into a timesheet chat message, such
 * as a screenshot of their calendar. It goes to the agent with the message
 * and nowhere else: Ajour keeps it for the turn only, and no event or log
 * holds it.
 */
export const timesheetChatImageSchema = z.object({
  mediaType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
  /** The image's bytes as base64, with no `data:` prefix. */
  data: z
    .string()
    .min(1)
    .max(TIMESHEET_CHAT_IMAGE_BASE64_MAX)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, "An image is base64."),
});
export type TimesheetChatImage = z.infer<typeof timesheetChatImageSchema>;

/** The claim a scheduled run's start carries, as the window made it. */
export const scheduledStartSchema = z
  .object({
    taskId: z.string().min(1).max(64),
    /** The claimed occurrence, as ISO 8601. */
    occurrence: z.string().datetime(),
    kind: z.enum(["scheduled", "now"]),
    /** The task's `activeFrom` the claim read; a `now` claim names none. */
    activeFrom: z.number().optional(),
    /**
     * The desktop app whose window the window captured for this start, as
     * its claim read the task (#1025): one the task no longer reads refuses
     * the start as changed. The shape of `scheduledTaskCaptureSchema`,
     * which this file can't import.
     */
    capture: z
      .object({
        window: z.string().max(120),
        app: z.string().max(120).optional(),
        launch: z.string().max(1024).optional(),
        /** The keys it pressed first (#1046), in their one form. */
        keys: z.array(z.string().max(40)).max(5).optional(),
        /** The keys it presses once the capture is over (#1046). */
        keysAfter: z.array(z.string().max(40)).max(5).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type ScheduledStart = z.infer<typeof scheduledStartSchema>;

/** Why the local API refused to start a scheduled run for good. */
export type ScheduledStartRefusal = "disabled" | "changed" | "gone";

/**
 * The local API's answer to a scheduled run's start: refused for good, or
 * admitted with what the task's record allows the run, read there and never
 * from the window: whether it gets the browser (#1025).
 */
export type ScheduledStartAdmission =
  | { refusal: ScheduledStartRefusal; browser?: undefined }
  | { refusal?: undefined; browser: boolean };

/**
 * One message of an agent panel chat about the user's timesheet. Each chat
 * is its own conversation, keyed by `chat`, which the window makes up.
 */
export const timesheetChatRequestSchema = z.object({
  task: z.literal("timesheet.chat"),
  chat: chatIdSchema,
  message: z.string().trim().min(1).max(AGENT_TURN_MESSAGE_MAX),
  context: timesheetChatContextSchema.optional(),
  /**
   * Set when the window shows earlier answers in this chat. When Ajour
   * holds no conversation to resume for it, as after a restart, the agent
   * starts over and the turn says so. Absent from an older window.
   */
  continues: z.boolean().optional(),
  /** The chat's permission mode; Full access from an older window. */
  permission: chatPermissionSchema.optional(),
  /** Images sent with the message. Absent from an older window. */
  images: z
    .array(timesheetChatImageSchema)
    .max(TIMESHEET_CHAT_IMAGES_MAX)
    .optional(),
  /**
   * Set by a scheduled task's run (#1021): refused with 409 while another
   * turn or an agent run goes, instead of replacing its conversation, so a
   * run Ajour starts never stops the user's. The window tries again later.
   */
  whenIdle: z.literal(true).optional(),
  /**
   * Set with `whenIdle` by a scheduled task's run (#1021): the run's claim.
   * The local API admits the turn only while the task still is what that
   * claim read (`admitScheduledStart`), on every try, and refuses a final
   * 409 with a `reason` otherwise.
   */
  scheduled: scheduledStartSchema.optional(),
});
export type TimesheetChatRequest = z.infer<typeof timesheetChatRequestSchema>;

/** A plugin task's run, or a turn of a core task. */
export const agentRunStartRequestSchema = z.union([
  timesheetChatRequestSchema,
  coreTaskRunRequestSchema,
  pluginTaskRunRequestSchema,
]);
export type AgentRunStartRequest = z.infer<typeof agentRunStartRequestSchema>;

/**
 * One turn of a conversation, as its start answers: running, or waiting for
 * the one active turn the app allows. A Deck turn names its pull request and
 * head; a timesheet chat's turn names its chat.
 */
export const agentTurnSchema = z.object({
  id: z.string(),
  conversationId: z.string(),
  task: coreAgentTaskSchema,
  pullRequest: z.string().optional(),
  head: z.string().optional(),
  chat: z.string().optional(),
  state: z.enum(["waiting", "running"]),
});
export type AgentTurn = z.infer<typeof agentTurnSchema>;

/** What a waiting turn waits for: a plugin task's agent run, or another turn. */
export const agentTurnBlockerSchema = z.enum(["agent-run", "turn"]);
export type AgentTurnBlocker = z.infer<typeof agentTurnBlockerSchema>;

/** One entry as a timesheet chat's write found it, and as it left it. */
export const timesheetChatEntryStateSchema = z.object({
  date: isoDateSchema,
  note: z.string(),
  /** "Project / Task", or the project alone. */
  label: z.string(),
  minutes: z.number(),
});
export type TimesheetChatEntryState = z.infer<
  typeof timesheetChatEntryStateSchema
>;

/** Absent `before` is a new entry; absent `after` a deleted one. */
export const timesheetChatEntryChangeSchema = z.object({
  entryId: z.string().min(1),
  before: timesheetChatEntryStateSchema.optional(),
  after: timesheetChatEntryStateSchema.optional(),
});
export type TimesheetChatEntryChange = z.infer<
  typeof timesheetChatEntryChangeSchema
>;

/** The longest action line: a writer shortens what it names to fit. */
export const AGENT_TURN_ACTION_TEXT_MAX = 500;

/**
 * A write a chat turn made in the user's name (#796, ADR 0024): one action
 * line in the chat, saying what it did, with where it shows and, for what
 * it posted, what Delete removes.
 */
export const agentTurnActionSchema = z.object({
  /** Unique across the app's turns. */
  id: z.string().min(1),
  kind: z.enum([
    "draft_comment",
    "comment",
    "reply",
    "resolve",
    "reopen",
    "review",
    "title",
    "draft",
    "ready",
    "regroup",
    "timesheet",
    /**
     * A timesheet chat's scheduled task write (#1023), which the local API
     * made and answers Undo for, by `undoToken`.
     */
    "scheduled_task",
    /**
     * A plugin's agent task the chat started with start_agent_task
     * (#1038), whose task chat `taskChat` names: the line opens it.
     */
    "task_started",
  ]),
  /** The line as the chat shows it, such as "Commented on src/api.ts:12". */
  text: z.string().min(1).max(AGENT_TURN_ACTION_TEXT_MAX),
  /** Where it shows on the code host, when the code host says. */
  url: z.string().url().max(2_000).optional(),
  /** Where it sits in the diff, for a comment on lines: the line links there. */
  at: z
    .object({
      path: z.string().min(1).max(1_000),
      side: z.enum(["base", "head"]),
      line: z.number().int().positive(),
    })
    .optional(),
  /**
   * The title and draft state the code host holds after a title edit or a
   * draft toggle, which the page then shows.
   */
  edited: z
    .object({ title: z.string().min(1).max(1_000), draft: z.boolean() })
    .optional(),
  /**
   * A timesheet chat's write (`timesheet`): the entries it changed, each as
   * it was and as it is, and the Undo token of its one action. The window
   * makes these lines itself, from the tool calls it ran for the turn.
   */
  entries: z.array(timesheetChatEntryChangeSchema).max(500).optional(),
  /** How many entries the write changed in all, when `entries` holds fewer. */
  entryCount: z.number().int().nonnegative().optional(),
  undoToken: z.string().min(1).optional(),
  /** The task chat a `task_started` line opens. */
  taskChat: z
    .object({ chat: chatIdSchema, label: z.string(), weekOf: isoDateSchema })
    .optional(),
  /** What Delete removes: a comment or reply it posted, or a draft comment it added. */
  posted: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("comment"), commentId: z.string().min(1) }),
      z.object({
        kind: z.literal("draft_comment"),
        draftId: z.string().min(1),
      }),
    ])
    .optional(),
});
export type AgentTurnAction = z.infer<typeof agentTurnActionSchema>;

/**
 * A chat's call that waits for the user in Ask (#1040): the tool and its
 * input, which the window turns into the card's question, and when it
 * stops waiting.
 */
export const toolApprovalSchema = z.object({
  id: z.string().min(1),
  tool: z.string().min(1),
  input: z.record(z.string(), z.unknown()),
  /** Epoch ms after which the call is refused as unanswered. */
  expiresAt: z.number(),
});
export type ToolApproval = z.infer<typeof toolApprovalSchema>;

/** How a held call ended: the user's answer, the wait running out, or Stop. */
export const toolApprovalOutcomeSchema = z.enum([
  "allowed",
  "denied",
  "expired",
  "withdrawn",
]);
export type ToolApprovalOutcome = z.infer<typeof toolApprovalOutcomeSchema>;

/** The card's answer to a held call (#1040). */
export const toolApprovalAnswerSchema = z.object({
  answer: z.enum(["allow", "deny"]),
});
export type ToolApprovalAnswer = z.infer<
  typeof toolApprovalAnswerSchema
>["answer"];

/**
 * The `agent-turn` events on the window's event stream, in order for each
 * turn: `waiting` (only when it waits), `started`, any number of `text` and
 * `action`, then one `ended`. `text` carries the next piece of the answer,
 * never all of it; `action` a write a chat turn made (#796).
 * `conversation-closed` says the pull request's conversation went away.
 */
export const agentTurnEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("waiting"),
    turnId: z.string(),
    conversationId: z.string(),
    waitingFor: agentTurnBlockerSchema,
  }),
  z.object({
    type: z.literal("started"),
    turnId: z.string(),
    conversationId: z.string(),
  }),
  z.object({
    type: z.literal("text"),
    turnId: z.string(),
    conversationId: z.string(),
    /** 0 for a turn's first piece, then 1, 2 and so on. */
    index: z.number().int().nonnegative(),
    text: z.string(),
  }),
  z.object({
    type: z.literal("action"),
    turnId: z.string(),
    conversationId: z.string(),
    action: agentTurnActionSchema,
  }),
  /** A chat's call in Ask waits for the user's Allow or Deny (#1040). */
  z.object({
    type: z.literal("approval"),
    turnId: z.string(),
    conversationId: z.string(),
    approval: toolApprovalSchema,
  }),
  z.object({
    type: z.literal("approval-settled"),
    turnId: z.string(),
    conversationId: z.string(),
    id: z.string(),
    outcome: toolApprovalOutcomeSchema,
  }),
  z.object({
    type: z.literal("ended"),
    turnId: z.string(),
    conversationId: z.string(),
    outcome: z.enum(["done", "cancelled", "failed"]),
    /** Why a failed turn failed. */
    error: z.string().optional(),
    /**
     * The provider couldn't resume the conversation, so the turn started a
     * new one: the agent no longer knows the earlier turns.
     */
    historyLost: z.literal(true).optional(),
  }),
  z.object({
    type: z.literal("conversation-closed"),
    conversationId: z.string(),
    reason: z.enum(["replaced", "idle", "shutdown", "failed", "revoked"]),
  }),
]);
export type AgentTurnEvent = z.infer<typeof agentTurnEventSchema>;
