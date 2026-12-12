import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import type {
  AgentCliId,
  AgentRunnerSettings,
  AgentTurn,
  AgentTurnBlocker,
  ChatPermission,
  AgentTurnEvent,
  CoreAgentTask,
  CoreTaskRunRequest,
  DeckAgentTask,
  ScheduledStart,
  ScheduledStartAdmission,
  ScheduledStartRefusal,
  TimesheetChatContext,
  TimesheetChatRequest,
} from "../../../../packages/shared/agent-runs.ts";
import type { McpClientCreateResponse } from "../../../../packages/shared/agent-tools.ts";
import type { AjourCatalog } from "../../../../packages/wide-events/catalog.ts";
import {
  errorIdentity,
  type Unit,
} from "../../../../packages/wide-events/index.ts";
import type { ApiEvents } from "../events.ts";
import type {
  McpClientPullRequestBinding,
  McpClientTimesheetChatBinding,
} from "../storage.ts";
import type {
  AgentCliAdapter,
  ConversationAdapter,
  ConversationCodec,
  ConversationEvent,
  BrowserServerSpec,
  ConversationInput,
  TurnImage,
} from "./adapter.ts";
import { defaultReadVersion } from "./cli-path.ts";
import type { AgentBrowser } from "./playwright-mcp.ts";
import { startCliProcess, type CliProcess } from "./cli-process.ts";
import { AgentRunError, childEnv, versionOnly } from "./launch.ts";
import {
  buildConversationPrompt,
  buildTaskChatPrompt,
  buildTimesheetChatPrompt,
  buildTurnPrompt,
} from "./prompts.ts";
import {
  TurnSlotAbortedError,
  type TurnLease,
  type TurnSlot,
} from "./turn-slot.ts";

/**
 * The agent's conversations (#778): one at a time, about one pull request or
 * one of the agent panel's timesheet chats. A task chat's conversation,
 * which a plugin task's run begins (#1015), stays open beside it while the
 * run goes, so another chat never stops the run. Its turns run one after another,
 * each holding the app's one agent slot only while it runs, and stream their
 * text to the window. A turn for another pull request or chat replaces the
 * conversation, and so does idleness; coming back continues the provider's
 * conversation. A new head keeps a pull request's: the next turn rebinds its
 * tools to that head and tells the agent. See #643, ADR 0021, ADR 0025 and
 * docs/research/agent-sessions-for-deck.md.
 */

/** A conversation with no turn for this long closes. Provisional (#643). */
export const DEFAULT_CONVERSATION_IDLE_MS = 5 * 60_000;
/** A running turn whose CLI prints nothing for this long fails, as a stalled run does. */
export const DEFAULT_TURN_STALL_MS = 10 * 60_000;
/** How long an interrupted turn has to end before its process is ended. */
const INTERRUPT_GRACE_MS = 5000;
/** Pull requests and chats whose provider conversation Ajour remembers, to resume it. */
const REMEMBERED_SESSIONS = 20;

/** A conversation's work folder, in the temp root. */
const WORK_FOLDER_PREFIX = "conversation-";
/** Holds the ID of the process that made the work folder. */
const OWNER_FILE = "ajour.pid";

/** Whether a process with this ID still runs. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // No such process. Any other failure, such as no permission to signal
    // it, means it exists.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

const SCHEDULED_REFUSALS: Record<ScheduledStartRefusal, string> = {
  disabled: "That scheduled task was turned off.",
  changed: "That scheduled task changed since its run was claimed.",
  gone: "That scheduled task no longer exists.",
};

export interface AgentConversationsOptions {
  slot: TurnSlot;
  storage: {
    getAgentRunnerSettings(): Promise<AgentRunnerSettings>;
    createMcpClient(
      name: string,
      scope:
        | { pullRequest: McpClientPullRequestBinding }
        | { timesheetChat: McpClientTimesheetChatBinding },
    ): Promise<McpClientCreateResponse>;
    /** Binds a conversation's client to the pull request's new head. */
    rebindMcpClient(
      clientId: string,
      binding: McpClientPullRequestBinding,
    ): Promise<boolean>;
    revokeMcpClient(clientId: string): Promise<boolean>;
    /**
     * Whether a scheduled run's claim still holds, the reason when not, and
     * what the task's record allows the run, such as the browser.
     */
    admitScheduledStart(
      start: ScheduledStart,
      message: string,
    ): Promise<ScheduledStartAdmission>;
    /**
     * Whether the scheduled task's record has "Use the browser" on now:
     * false once it is removed. Read at each later turn of its chat.
     */
    scheduledTaskBrowser(taskId: string): Promise<boolean>;
  };
  /**
   * The browser a scheduled task's chat gets when its record has "Use the
   * browser" on (#1025): Playwright MCP, as a plugin task's run has it. On
   * Ajour's Chrome window, the chat shares the one Chrome Ajour keeps with
   * plugin runs (ADR 0032). Without it, no chat gets the browser.
   */
  browser?: AgentBrowser & { chromeInstalled: () => Promise<boolean> };
  adapters: AgentCliAdapter[];
  findExecutable: (name: string, pathValue: string) => Promise<string | null>;
  readVersion?: (
    executable: string,
    pathValue: string,
  ) => Promise<string | { refused: string } | undefined>;
  loginShellPath: () => Promise<string>;
  tempRoot: string;
  ajourMcpUrl: string;
  events: ApiEvents;
  /** Sends a turn's events to the window. */
  publish: (event: AgentTurnEvent) => void;
  /**
   * Whether the user still allows the pull request's repository with this
   * agent, for what a turn of `task` sends. Asked before each turn is
   * sent, so nothing reaches an agent the user took the repository back
   * from (#791), and a regroup's description and tickets reach only the
   * agent the turn goes to, whichever was picked when it was asked for.
   * Never asked for a timesheet chat's turn, which needs no Deck consent.
   */
  admits: (
    pullRequest: string,
    cli: AgentCliId,
    task: DeckAgentTask,
  ) => Promise<boolean>;
  /**
   * Why a turn the CLI ended as done failed all the same, or undefined:
   * a guide turn that saved no guide (#794).
   */
  doneFailure?: (turn: {
    id: string;
    task: CoreAgentTask;
  }) => string | undefined;
  idleMs?: number;
  killGraceMs?: number;
  interruptGraceMs?: number;
  /** How long a running turn's CLI may print nothing before the turn fails. */
  stallMs?: number;
}

type ConversationUnit = Unit<AjourCatalog, "agent.conversation">;
type TurnUnit = Unit<AjourCatalog, "agent.turn">;
type CloseReason = "replaced" | "idle" | "shutdown" | "failed" | "revoked";
type LaunchStep =
  | "find_executable"
  | "rebind_client"
  | "create_client"
  | "create_work_folder"
  | "build_invocation"
  | "write_files"
  | "spawn";
export type TurnStopReason =
  | "user"
  | "replaced"
  | "shutdown"
  | "interrupt_timeout"
  | "stalled"
  | "revoked"
  /** It gave back what its task asks for, so Ajour ended it: it counts as done. */
  | "completed";

/** How a turn ended, for the window and its event. */
type TurnEnding =
  | { outcome: "done" }
  | { outcome: "cancelled" }
  | {
      outcome: "failed";
      /** For the window. Never logged. */
      message: string;
      reason:
        | "cli_failed"
        | "cli_exited"
        | "mcp_failed"
        | "stalled"
        /** Done, but it gave back nothing its task asks for, such as a guide. */
        | "no_result";
    }
  | { outcome: "failed"; message: string; launchFailure: LaunchFailure }
  | {
      outcome: "failed";
      message: string;
      /** The repository isn't allowed with the conversation's agent now. */
      reason: "repository_not_allowed";
    };

interface LaunchFailure {
  step: LaunchStep;
  error: unknown;
}

interface Turn {
  id: string;
  task: CoreAgentTask;
  message?: string;
  /** What a plugin task's run sends as it is, in place of a built turn prompt. */
  prompt?: string;
  /** Who it holds the app's one agent slot as: a plugin task's run, or a turn. */
  holder: AgentTurnBlocker;
  /**
   * Whether a quiet CLI fails it. A plugin task's run waits on the user's
   * answers for long: its agent session's stall stops it instead.
   */
  stalls: boolean;
  /** Hears how it ended, for a plugin task's run. */
  onEnded?: (ending: TaskTurnEnding) => void;
  /** A plugin task's turn: called once it took the slot. */
  onStarted?: () => void;
  /**
   * The head a pull request turn is about. The conversation rebinds to it
   * when it starts. A timesheet chat's turn has none.
   */
  head?: string;
  /** What the page showed with a timesheet chat message. */
  chatContext?: TimesheetChatContext;
  /**
   * A timesheet chat turn's permission mode (#1039): its message's, or its
   * run's. Full access when a message names none.
   */
  permission?: ChatPermission;
  /**
   * The images a timesheet chat message carries, held for the turn only:
   * a resend after a lost history sends them again, and its end drops them.
   */
  images?: readonly TurnImage[];
  /** The folder its images were written to, for a CLI that reads them as files. */
  imageFolder?: string;
  /** The head the conversation was bound to before this turn, when it changed. */
  headChangedFrom?: string;
  /** The worktree of the user's clone the turn may read, when one is prepared (#795). */
  readRoot?: string;
  unit: TurnUnit;
  /** Aborts the wait for the slot. */
  wait: AbortController;
  waitedFrom: number;
  started: boolean;
  textPieces: number;
  toolCalls: number;
  interrupting: boolean;
  interruptTimer?: NodeJS.Timeout;
  /** Fails the turn when its CLI goes quiet for too long. */
  stallTimer?: NodeJS.Timeout;
  /** The process the turn was last sent to. Only that process's ending ends it. */
  process?: ConversationProcess;
  stopReason?: TurnStopReason;
  /**
   * The CLI's own ending, which counts once its process finished: a
   * per-turn process's, or one that may need the turn sent again.
   */
  reported?: TurnEnding;
  /** Set when a resume failed and the turn started a new provider conversation. */
  historyLost: boolean;
  /** The turn's latest send, which a turn's end waits for. */
  sending?: Promise<void>;
  finish: (ending: TurnEnding) => void;
  ended: Promise<TurnEnding>;
  settled: boolean;
}

interface ConversationProcess {
  proc: CliProcess;
  codec: ConversationCodec;
  resumed: boolean;
  /** Whether it named its provider session, so a resume worked. */
  namedSession: boolean;
  /**
   * Set once Ajour ends it. Its turn ends when it finished, and the next
   * turn waits for that, then starts a new process.
   */
  ending: boolean;
  /**
   * Set when Ajour ended it for another reason than a failed resume, such
   * as a cancel or a failed MCP server: one that named no session yet may
   * still have found it, so the conversation keeps it.
   */
  stoppedByAjour: boolean;
  /** The folder its own read-only file tools read, when it was given one. */
  readRoot?: string;
}

/** What a turn brings besides its request, from Ajour itself, never from the window. */
export interface TurnOptions {
  /**
   * The worktree of the user's clone at the turn's head, which the CLI may
   * read with its read-only file tools (#795). Ignored by a CLI that can't.
   */
  readRoot?: string;
  /**
   * Called with the turn's ID as it is queued, before it can be sent to
   * its CLI: what a caller keeps about the turn is there for its first
   * tool call (#796).
   */
  queued?: (turnId: string) => void;
  /**
   * A plugin task's run, which begins its task chat (#1015): the turn opens
   * the chat's conversation with the run's client and browser, sends
   * `prompt` as it is, and holds the slot as the agent run. Its CLI may go
   * quiet while the agent waits for an answer: the run's agent session
   * stalls instead. `ended` hears how the turn ended.
   */
  taskRun?: {
    client: { id: string; token: string };
    /** The browser its agent drives, as the conversation's Playwright MCP. */
    browser: BrowserServerSpec;
    prompt: string;
    /** Its task chat's permission mode (#1039). */
    permission: ChatPermission;
    /** The turn took the slot and is sent to its agent. */
    started?: () => void;
    ended: (ending: TaskTurnEnding) => void;
  };
}

/** How a plugin task's turn ended, for its run. */
export interface TaskTurnEnding {
  outcome: "done" | "cancelled" | "failed";
  /** Why it failed, for the run's session. */
  message?: string;
  /** What failed, for the run's event: `launch` when its process couldn't start. */
  failure?:
    | "cli_failed"
    | "cli_exited"
    | "mcp_failed"
    | "stalled"
    | "no_result"
    | "repository_not_allowed"
    | "launch";
  stopReason?: TurnStopReason;
  toolCalls: number;
}

/**
 * What a conversation is about: a pull request, its tools bound to one head
 * at a time, or one of the agent panel's timesheet chats.
 */
type ConversationSubject =
  | { kind: "pull-request"; binding: McpClientPullRequestBinding }
  | { kind: "timesheet-chat"; binding: McpClientTimesheetChatBinding };

/** A conversation turn's request: a Deck task's, or a timesheet chat message. */
export type ConversationTurnRequest = CoreTaskRunRequest | TimesheetChatRequest;

/**
 * The turn running in a conversation, as a call of its client's tools reads
 * it: a pull request turn with its pull request and head, or a timesheet
 * chat's with its chat.
 */
export type RunningConversationTurn =
  | {
      id: string;
      task: DeckAgentTask;
      conversationId: string;
      pullRequest: string;
      head: string;
      chat?: undefined;
    }
  | {
      id: string;
      task: "timesheet.chat";
      conversationId: string;
      chat: string;
      /** What its agent may do with Ajour's own tools (#1039). */
      permission: ChatPermission;
      pullRequest?: undefined;
      head?: undefined;
    };

/** A file name's extension for each image type a timesheet chat sends. */
const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

/** Why a turn with images is refused on an agent that can't read them. */
export function noImagesMessage(label: string) {
  return `${label} can't read images. Pick another agent in Settings › Agents, or send the message without the image.`;
}

/** A timesheet chat conversation's key, which no pull request's key can be. */
function timesheetChatKey(chat: string) {
  return `timesheet:${chat}`;
}

interface Conversation {
  id: string;
  /**
   * Its pull request, or `timesheet:<chat>`. A new head keeps a pull
   * request's conversation.
   */
  key: string;
  /**
   * The pull request, the head its tools are bound to now, and its agent; or
   * its chat and agent.
   */
  subject: ConversationSubject;
  adapter: AgentCliAdapter;
  protocol: ConversationAdapter;
  model: string;
  /**
   * The Playwright MCP server its processes get: a task chat's (#1015), or
   * a chat that a scheduled task with "Use the browser" on started (#1025).
   */
  browser?: BrowserServerSpec;
  /** The browser mode `browser` was made for: a change replaces the chat. */
  browserMode?: AgentRunnerSettings["browserMode"];
  /**
   * A plugin task's run opened it (#1015): it keeps the run's browser and
   * client while it stays open, after the run too.
   */
  taskChat?: true;
  unit: ConversationUnit;
  /** Its turns, first the running one or the one that waits for the slot. */
  turns: Turn[];
  client?: { id: string; token: string };
  workDirectory?: string;
  process?: ConversationProcess;
  providerSession?: string;
  idleTimer?: NodeJS.Timeout;
  /** Runs its turns while it has any. */
  draining?: Promise<void>;
  closing?: Promise<void>;
  turnCount: number;
  launchCount: number;
  resumeCount: number;
  headChangeCount: number;
}

export class AgentConversations {
  private readonly options: AgentConversationsOptions;
  private conversation: Conversation | null = null;
  /**
   * A task chat's conversation while its plugin task's run goes, or a turn
   * queued behind it does: no other chat replaces it (#1015).
   */
  private pinned: Conversation | null = null;
  /** Conversations being closed, so shutdown waits for them. */
  private readonly closing = new Set<Promise<void>>();
  /** The turns still going, by ID. */
  private readonly turns = new Map<
    string,
    { conversation: Conversation; turn: Turn }
  >();
  /**
   * The provider's conversation per pull request or chat, newest last, with
   * the head a pull request's was last about.
   */
  private readonly sessions = new Map<
    string,
    { cli: AgentCliId; id: string; head?: string }
  >();
  /**
   * The scheduled task that started each chat, by chat key, newest last.
   * A later turn the user adds gets the browser only while that task's
   * record has it on, read again at the turn's admission. In memory: after
   * a restart, those turns have no browser.
   */
  private readonly scheduledChats = new Map<string, string>();
  private stopping = false;

  constructor(options: AgentConversationsOptions) {
    this.options = options;
    void this.removeLeftoverFolders().catch(() => undefined);
  }

  /**
   * Removes the work folders an Ajour that crashed left in the temp root:
   * a turn's images may still sit in one (ADR 0025). A folder names the
   * process that made it, and only one whose process is gone is removed,
   * so another running Ajour keeps its own.
   */
  private async removeLeftoverFolders() {
    const { tempRoot } = this.options;
    for (const entry of await readdir(tempRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith(WORK_FOLDER_PREFIX)) {
        continue;
      }
      const folder = path.join(tempRoot, entry.name);
      const owner = Number(
        await readFile(path.join(folder, OWNER_FILE), "utf8").catch(() => ""),
      );
      if (!Number.isInteger(owner) || owner <= 0 || processAlive(owner)) {
        continue;
      }
      await rm(folder, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * Starts a turn in the pull request's or the chat's conversation, opening
   * it, or replacing another one, as needed. Answers at once: the turn runs,
   * or waits for the slot, and its events stream to the window.
   */
  async startTurn(
    request: ConversationTurnRequest,
    options: TurnOptions = {},
  ): Promise<AgentTurn> {
    if (this.stopping) {
      throw new AgentRunError("Ajour is quitting.", 409);
    }
    const settings = await this.options.storage.getAgentRunnerSettings();
    const adapter = this.options.adapters.find(
      (candidate) => candidate.id === settings.cli,
    );
    if (!adapter) {
      throw new AgentRunError(
        "Pick an installed agent in Settings › Agents.",
        400,
      );
    }
    // Refused rather than sent without them: the user asked about them.
    if (
      request.task === "timesheet.chat" &&
      (request.images?.length ?? 0) > 0 &&
      !adapter.conversation.images
    ) {
      throw new AgentRunError(noImagesMessage(adapter.label), 400);
    }
    const pathValue = await this.options.loginShellPath();
    if (
      !(await this.options.findExecutable(adapter.executableName, pathValue))
    ) {
      throw new AgentRunError(`${adapter.label} is not installed.`, 400);
    }
    // The scheduled task that started this chat, which the browser follows.
    const scheduledTask =
      request.task !== "timesheet.chat"
        ? undefined
        : (request.scheduled?.taskId ??
          this.scheduledChats.get(timesheetChatKey(request.chat)));
    // Read before the admission, which must stay the last await.
    const chromeMissing =
      scheduledTask !== undefined &&
      settings.browserMode === "ajour-chrome" &&
      this.options.browser !== undefined &&
      !(await this.options.browser.chromeInstalled());
    // A chat gets the browser only when its scheduled task's record says so
    // at this turn's admission, never on the window's word.
    let browser = false;
    // The last await: the claim is checked in the step that admits the turn,
    // on every try, so a task edited meanwhile never runs its old prompt.
    if (request.task === "timesheet.chat" && request.scheduled) {
      const admission = await this.options.storage.admitScheduledStart(
        request.scheduled,
        request.message,
      );
      if (admission.refusal) {
        throw new AgentRunError(
          SCHEDULED_REFUSALS[admission.refusal],
          409,
          admission.refusal,
        );
      }
      browser = admission.browser;
    } else if (scheduledTask !== undefined) {
      browser = await this.options.storage.scheduledTaskBrowser(scheduledTask);
    }
    browser &&= this.options.browser !== undefined;
    if (browser && chromeMissing) {
      throw new AgentRunError("Install Google Chrome to use the browser.", 400);
    }
    if (this.stopping) {
      throw new AgentRunError("Ajour is quitting.", 409);
    }
    // A scheduled run waits for the agent instead of replacing the
    // conversation of a turn that goes, or queueing behind a run (#1022).
    if (request.task === "timesheet.chat" && request.whenIdle && !this.idle()) {
      throw new AgentRunError("Another agent turn or run is going.", 409);
    }

    const { taskRun } = options;
    if (taskRun && this.pinned) {
      throw new AgentRunError(
        "An agent task is already running. Stop it first.",
        409,
      );
    }
    // No await from here on: the conversation and its turn queue change in
    // one go, so two starts can't both open a conversation.
    const subject: ConversationSubject =
      request.task === "timesheet.chat"
        ? {
            kind: "timesheet-chat",
            binding: { chat: request.chat, cli: adapter.id },
          }
        : {
            kind: "pull-request",
            binding: {
              pullRequest: request.pullRequest,
              head: request.head,
              cli: adapter.id,
            },
          };
    const key =
      request.task === "timesheet.chat"
        ? timesheetChatKey(request.chat)
        : request.pullRequest;
    const pinned = this.pinned?.key === key ? this.pinned : null;
    if (
      pinned &&
      (taskRun ||
        pinned.adapter.id !== adapter.id ||
        pinned.model !== settings.model)
    ) {
      throw new AgentRunError(
        "The agent task in this chat is still running. Wait for it to finish, or stop it.",
        409,
      );
    }
    // A plugin task's run opens its chat's own conversation and leaves the
    // current one open: its turn waits for the slot behind whatever runs
    // there.
    let conversation = pinned ?? (taskRun ? null : this.conversation);
    // A task chat keeps its run's browser while its conversation is open.
    const keepsBrowser =
      conversation?.key === key && conversation.taskChat === true;
    // Another pull request or chat, CLI, model or browser replaces it; a
    // new head doesn't.
    if (
      conversation &&
      !pinned &&
      (conversation.key !== key ||
        conversation.adapter.id !== adapter.id ||
        conversation.model !== settings.model ||
        (!keepsBrowser &&
          ((conversation.browser !== undefined) !== browser ||
            (browser && conversation.browserMode !== settings.browserMode))))
    ) {
      this.close(conversation, "replaced");
      conversation = null;
    }
    if (taskRun && this.conversation?.key === key) {
      this.close(this.conversation, "replaced");
    }
    if (scheduledTask !== undefined) {
      this.scheduledChats.delete(key);
      this.scheduledChats.set(key, scheduledTask);
      if (this.scheduledChats.size > REMEMBERED_SESSIONS) {
        this.scheduledChats.delete(this.scheduledChats.keys().next().value!);
      }
    }
    conversation ??= this.open(
      key,
      subject,
      adapter,
      adapter.conversation,
      settings,
      browser,
      taskRun,
    );

    const free = conversation.turns.length === 0 && this.options.slot.isFree();
    const turn = this.addTurn(conversation, request, options);
    options.queued?.(turn.id);
    if (conversation.turns[0] === turn) {
      // Takes the slot in this tick when it is free.
      conversation.draining = this.runTurns(conversation);
    } else {
      this.publishWaiting(conversation, turn, "turn");
    }
    return {
      id: turn.id,
      conversationId: conversation.id,
      task: request.task,
      ...(request.task === "timesheet.chat"
        ? { chat: request.chat }
        : { pullRequest: request.pullRequest, head: request.head }),
      state: free ? "running" : "waiting",
    };
  }

  /**
   * Stops a turn: a waiting one at once, a running one by asking the CLI to
   * interrupt it, then by ending its process. False when it isn't going.
   * `reason` is the user's Stop unless a plugin task's run says otherwise:
   * a session that stalled fails the turn, and one the agent ended
   * completes it.
   */
  cancelTurn(
    turnId: string,
    reason: Extract<TurnStopReason, "user" | "stalled" | "completed"> = "user",
  ): boolean {
    const found = this.turns.get(turnId);
    if (!found) return false;
    this.stopTurn(found.conversation, found.turn, reason);
    return true;
  }

  /** The open conversations: the current one, and a task chat's beside it. */
  private openConversations(): Conversation[] {
    return [this.conversation, this.pinned].filter(
      (conversation, index, all): conversation is Conversation =>
        conversation !== null && all.indexOf(conversation) === index,
    );
  }

  /**
   * Whether the agent is free for a scheduled run's turn (`whenIdle`): no
   * turn runs or waits, and no agent task holds the slot. A run that reads
   * a desktop app asks it before capturing, so a busy agent never brings
   * the app's window up on each try; the start's own check stays the
   * authority.
   */
  idle(): boolean {
    return (
      !this.stopping &&
      this.openConversations().every(
        (conversation) => conversation.turns.length === 0,
      ) &&
      this.options.slot.isFree()
    );
  }

  /**
   * Whether a turn of the timesheet chat is running or waiting for the
   * agent: what a scheduled run's window asks when its reply's end got lost.
   */
  chatTurnGoing(chat: string): boolean {
    return this.openConversations().some(
      (conversation) =>
        !conversation.closing &&
        conversation.subject.kind === "timesheet-chat" &&
        conversation.subject.binding.chat === chat &&
        conversation.turns.length > 0,
    );
  }

  /**
   * The turn running now in the conversation whose client is `clientId`,
   * once it is sent to its CLI: what a call of that client's tools is part
   * of. Undefined between turns, once the turn is being stopped, and for
   * any other client.
   */
  runningTurnOf(clientId: string): RunningConversationTurn | undefined {
    const conversation = this.openConversations().find(
      (candidate) => candidate.client?.id === clientId,
    );
    if (!conversation || conversation.closing) return undefined;
    const turn = conversation.turns[0];
    if (!turn?.started || turn.settled || !turn.process) return undefined;
    // A turn being stopped, by the user or a stall, runs only until its
    // CLI ends: its calls aren't part of it any more. A completed one still
    // is, so a guide turn's late call hears its guide is saved.
    if (turn.stopReason && turn.stopReason !== "completed") return undefined;
    const { subject } = conversation;
    if (subject.kind === "timesheet-chat") {
      if (turn.task !== "timesheet.chat") return undefined;
      return {
        id: turn.id,
        task: turn.task,
        conversationId: conversation.id,
        chat: subject.binding.chat,
        permission: turn.permission ?? "full",
      };
    }
    if (turn.task === "timesheet.chat") return undefined;
    return {
      id: turn.id,
      task: turn.task,
      pullRequest: subject.binding.pullRequest,
      head: subject.binding.head,
      conversationId: conversation.id,
    };
  }

  /**
   * Ends a running turn that gave back what its task asks for, such as a
   * guide turn whose guide is saved (#794): the CLI is interrupted, as Stop
   * does, and the turn ends done. False when it isn't running.
   */
  completeTurn(turnId: string): boolean {
    const found = this.turns.get(turnId);
    if (!found?.turn.started || found.turn.settled) return false;
    this.stopTurn(found.conversation, found.turn, "completed");
    return true;
  }

  /**
   * Closes the conversation when its pull request is one of `pullRequest`'s:
   * its running turn and those queued behind it stop, and its client is
   * revoked. Revoking a repository does this (#791). A timesheet chat's
   * conversation is never one.
   */
  closeWhere(pullRequest: (key: string) => boolean): boolean {
    const { conversation } = this;
    if (
      !conversation ||
      conversation.subject.kind !== "pull-request" ||
      !pullRequest(conversation.key)
    ) {
      return false;
    }
    this.close(conversation, "revoked");
    return true;
  }

  /** Ajour is quitting: every turn stops and the conversation closes. */
  async shutdown() {
    this.stopping = true;
    for (const conversation of this.openConversations()) {
      this.close(conversation, "shutdown");
    }
    await Promise.all([...this.closing]);
  }

  private open(
    key: string,
    subject: ConversationSubject,
    adapter: AgentCliAdapter,
    protocol: ConversationAdapter,
    settings: AgentRunnerSettings,
    browser = false,
    taskRun?: TurnOptions["taskRun"],
  ): Conversation {
    const id = randomUUID();
    const unit = this.options.events.start("agent.conversation", {
      kind: "job",
      trigger: "user",
      detached: true,
    });
    unit.set({
      agent: {
        conversation_id: id,
        cli: adapter.id,
        conversation_mode: protocol.mode,
        ...(browser || taskRun ? { browser_mode: settings.browserMode } : {}),
      },
    });
    const remembered = this.sessions.get(key);
    const resumes = remembered?.cli === adapter.id;
    const conversation: Conversation = {
      id,
      key,
      // A resumed conversation starts at the head it was about, so its
      // first turn rebinds it and tells the agent when the head moved.
      subject:
        resumes &&
        subject.kind === "pull-request" &&
        remembered.head !== undefined
          ? {
              kind: "pull-request",
              binding: { ...subject.binding, head: remembered.head },
            }
          : subject,
      adapter,
      protocol,
      model: settings.model,
      ...(taskRun
        ? {
            taskChat: true as const,
            browserMode: settings.browserMode,
            browser: taskRun.browser,
            // The run's own client, whose session tools act on its session.
            client: { id: taskRun.client.id, token: taskRun.client.token },
          }
        : browser && this.options.browser
          ? {
              browserMode: settings.browserMode,
              browser: this.options.browser.server(settings.browserMode),
            }
          : {}),
      unit,
      turns: [],
      ...(resumes ? { providerSession: remembered.id } : {}),
      turnCount: 0,
      launchCount: 0,
      resumeCount: 0,
      headChangeCount: 0,
    };
    if (taskRun) {
      unit.set({ agent: { client_id: taskRun.client.id } });
      this.pinned = conversation;
    } else {
      this.conversation = conversation;
    }
    return conversation;
  }

  private addTurn(
    conversation: Conversation,
    request: ConversationTurnRequest,
    options: TurnOptions,
  ) {
    clearTimeout(conversation.idleTimer);
    const id = randomUUID();
    const unit = conversation.unit.enter(() =>
      this.options.events.start("agent.turn", {
        kind: "job",
        trigger: "user",
        detached: true,
      }),
    );
    unit.set({
      agent: {
        turn_id: id,
        conversation_id: conversation.id,
        task: request.task,
        cli: conversation.adapter.id,
        // How many, never what they show.
        ...(request.task === "timesheet.chat" && request.images?.length
          ? { image_count: request.images.length }
          : {}),
      },
    });
    // The window shows earlier answers of this chat, but Ajour holds no
    // conversation to resume for it, as after a restart or once other
    // chats took its place: the agent starts over, and the turn says so.
    const startsOver =
      request.task === "timesheet.chat" &&
      request.continues === true &&
      conversation.providerSession === undefined &&
      conversation.turnCount === 0;
    if (startsOver) unit.set({ agent: { history_lost: true } });
    let finish!: (ending: TurnEnding) => void;
    const ended = new Promise<TurnEnding>((resolve) => {
      finish = resolve;
    });
    const { taskRun } = options;
    const turn: Turn = {
      id,
      task: request.task,
      ...(request.message === undefined ? {} : { message: request.message }),
      ...(taskRun
        ? {
            prompt: taskRun.prompt,
            onEnded: taskRun.ended,
            ...(taskRun.started ? { onStarted: taskRun.started } : {}),
          }
        : {}),
      holder: taskRun ? "agent-run" : "turn",
      stalls: !taskRun,
      ...(request.task === "timesheet.chat"
        ? {
            ...(request.context ? { chatContext: request.context } : {}),
            ...(request.images?.length ? { images: request.images } : {}),
            permission: taskRun?.permission ?? request.permission ?? "full",
          }
        : { head: request.head }),
      ...(options.readRoot && conversation.protocol.readsFiles
        ? { readRoot: options.readRoot }
        : {}),
      unit,
      wait: new AbortController(),
      waitedFrom: Date.now(),
      started: false,
      textPieces: 0,
      toolCalls: 0,
      interrupting: false,
      historyLost: startsOver,
      ended,
      settled: false,
      finish: (ending) => {
        if (turn.settled) return;
        turn.settled = true;
        clearTimeout(turn.interruptTimer);
        clearTimeout(turn.stallTimer);
        finish(ending);
      },
    };
    conversation.turns.push(turn);
    conversation.turnCount += 1;
    this.turns.set(id, { conversation, turn });
    return turn;
  }

  /** Runs the conversation's turns one at a time, while it has any. */
  private async runTurns(conversation: Conversation) {
    while (conversation.turns.length > 0) {
      const turn = conversation.turns[0]!;
      await this.runTurn(conversation, turn);
      if (conversation.turns[0] === turn) conversation.turns.shift();
      this.turns.delete(turn.id);
    }
    if (conversation.closing) return;
    if (this.pinned === conversation) {
      // The run is over: the task chat is a chat like the others. It stays
      // open unless another conversation took the agent meanwhile.
      this.pinned = null;
      if (this.conversation) {
        this.close(conversation, "replaced");
        return;
      }
      this.conversation = conversation;
    }
    if (this.conversation === conversation) {
      this.scheduleIdleClose(conversation);
    }
  }

  private async runTurn(conversation: Conversation, turn: Turn) {
    let lease: TurnLease | undefined;
    if (!turn.settled) {
      try {
        lease = await this.options.slot.acquire(turn.holder, {
          signal: turn.wait.signal,
          onWait: (blockedBy) =>
            this.publishWaiting(conversation, turn, blockedBy),
        });
      } catch (error) {
        if (!(error instanceof TurnSlotAbortedError)) throw error;
      }
    }
    turn.unit.set({ agent: { wait_ms: Date.now() - turn.waitedFrom } });
    if (lease && !turn.settled) {
      turn.started = true;
      try {
        turn.onStarted?.();
      } catch {
        // The run's own start handles its failures.
      }
      this.options.publish({
        type: "started",
        turnId: turn.id,
        conversationId: conversation.id,
      });
      this.watchStall(conversation, turn);
      turn.sending = this.send(conversation, turn);
    }
    const ending = await turn.ended;
    // A turn stopped while its process started ends once it has, so a close
    // never misses that process.
    await turn.sending;
    lease?.release();
    this.endTurn(conversation, turn, ending);
  }

  private publishWaiting(
    conversation: Conversation,
    turn: Turn,
    waitingFor: AgentTurnBlocker,
  ) {
    turn.unit.set({ agent: { waited_for: waitingFor } });
    this.options.publish({
      type: "waiting",
      turnId: turn.id,
      conversationId: conversation.id,
      waitingFor,
    });
  }

  /** (Re)starts the running turn's stall timer: its CLI said something. */
  private watchStall(conversation: Conversation, turn: Turn) {
    clearTimeout(turn.stallTimer);
    if (turn.settled || !turn.stalls) return;
    turn.stallTimer = setTimeout(() => {
      if (turn.settled) return;
      turn.stopReason = "stalled";
      const cli = conversation.process;
      // Its process's ending ends it. Not yet sent, it ends now.
      if (cli && turn.process === cli) {
        this.terminate(cli);
      } else {
        turn.finish(STALLED);
      }
    }, this.options.stallMs ?? DEFAULT_TURN_STALL_MS);
    turn.stallTimer.unref();
  }

  /**
   * Whether the user still allows the pull request's repository with the
   * conversation's agent. Not allowed, the turn fails and the conversation
   * closes, so no turn queued behind it is sent either. A timesheet chat's
   * turn needs no Deck consent: it reaches what a client the user creates
   * does (ADR 0025).
   */
  private async admitted(conversation: Conversation, turn: Turn) {
    if (turn.task === "timesheet.chat") return true;
    if (
      await this.options.admits(
        conversation.key,
        conversation.adapter.id,
        turn.task,
      )
    ) {
      return true;
    }
    turn.finish({
      outcome: "failed",
      // The page shows it, and nothing there names the agent.
      message:
        turn.task === "deck.guide"
          ? "Ajour may no longer send this pull request's description and linked tickets to the agent. Regroup again to allow it."
          : "Ajour may no longer send this repository's code. Ask again to allow it.",
      reason: "repository_not_allowed",
    });
    return false;
  }

  /**
   * Sends the turn to the conversation's process, starting one if needed,
   * once the repository is still allowed with its agent. A turn about a new
   * head first rebinds the conversation's tools to it.
   */
  private async send(conversation: Conversation, turn: Turn) {
    let step: LaunchStep = "find_executable";
    try {
      if (!(await this.admitted(conversation, turn)) || turn.settled) return;
      const { subject } = conversation;
      if (
        subject.kind === "pull-request" &&
        turn.head !== undefined &&
        turn.head !== subject.binding.head
      ) {
        step = "rebind_client";
        await this.rebind(conversation, subject, turn.head, turn);
      }
      const running = conversation.process;
      if (running && !running.ending && running.readRoot !== turn.readRoot) {
        // Its file tools read another worktree, or none: the turn goes to a
        // new process, which continues the conversation with the turn's.
        this.terminate(running);
      }
      const dying = conversation.process;
      if (dying?.ending) {
        // An earlier turn's process that Ajour ended. The turn goes to a new
        // one, which starts once that one finished.
        await dying.proc.finished;
        if (conversation.process === dying) conversation.process = undefined;
        if (turn.settled) return;
      }
      if (!conversation.process) {
        step = "find_executable";
        const launched = await this.launch(
          conversation,
          (next) => {
            step = next;
          },
          turn,
        );
        // The turn was stopped while the process started. A closing
        // conversation ends it, and so does a per-turn process, which would
        // wait for its turn forever.
        if (turn.settled || conversation.closing) {
          if (
            conversation.closing ||
            conversation.protocol.mode === "per-turn"
          ) {
            this.terminate(launched);
          }
          return;
        }
        turn.unit.set({ agent: { resumed: launched.resumed } });
      }
      // Asked again right before the turn goes: the process may have taken
      // a while to start.
      if (!(await this.admitted(conversation, turn))) return;
      const { process: cli } = conversation;
      if (!cli || turn.settled || conversation.closing) return;
      turn.process = cli;
      const refusal = turn.images?.length
        ? cli.codec.refusesImages?.()
        : undefined;
      if (refusal) {
        turn.finish({
          outcome: "failed",
          message: refusal,
          reason: "cli_failed",
        });
        return;
      }
      cli.proc.write(
        cli.codec.sendTurn(
          turn.prompt ??
            buildTurnPrompt(turn.task, turn.message, {
              ...(turn.headChangedFrom && turn.head
                ? { headChange: { from: turn.headChangedFrom, to: turn.head } }
                : {}),
              ...(turn.historyLost ? { historyLost: true } : {}),
              ...(turn.readRoot ? { readRoot: turn.readRoot } : {}),
              ...(turn.task === "timesheet.chat"
                ? {
                    chat: turn.chatContext ?? {},
                    imageCount: turn.images?.length ?? 0,
                  }
                : {}),
            }),
          conversation.protocol.images === "message" ? turn.images : undefined,
        ),
      );
      if (conversation.protocol.mode === "per-turn") cli.proc.endInput();
    } catch (error) {
      turn.finish({
        outcome: "failed",
        message:
          error instanceof AgentRunError
            ? error.message
            : "Ajour could not start the agent.",
        launchFailure: { step, error },
      });
    }
  }

  /** Binds a pull request's conversation, and its client, to the turn's head. */
  private async rebind(
    conversation: Conversation,
    subject: Extract<ConversationSubject, { kind: "pull-request" }>,
    head: string,
    turn: Turn,
  ) {
    const binding = { ...subject.binding, head };
    turn.headChangedFrom = subject.binding.head;
    // The binding changes first: a client created later gets the new head.
    conversation.subject = { kind: "pull-request", binding };
    conversation.headChangeCount += 1;
    const remembered = this.sessions.get(conversation.key);
    if (remembered) remembered.head = binding.head;
    turn.unit.set({ agent: { head_changed: true } });
    if (conversation.client) {
      await this.options.storage.rebindMcpClient(
        conversation.client.id,
        binding,
      );
    }
  }

  /**
   * Starts the conversation's process for `turn`, and its client and folder
   * the first time. A CLI that reads a turn's images as files gets them in
   * a folder of the turn's own.
   */
  private async launch(
    conversation: Conversation,
    reached: (step: LaunchStep) => void,
    turn: Turn,
  ): Promise<ConversationProcess> {
    const { readRoot } = turn;
    const { adapter, protocol } = conversation;
    const pathValue = await this.options.loginShellPath();
    const executable = await this.options.findExecutable(
      adapter.executableName,
      pathValue,
    );
    if (!executable) {
      throw new AgentRunError(`${adapter.label} is not installed.`, 400);
    }
    if (conversation.launchCount === 0) {
      // For the conversation's event only, so the first turn doesn't wait.
      void (this.options.readVersion ?? defaultReadVersion)(
        executable,
        pathValue,
      )
        .then((version) =>
          conversation.unit.set({
            agent: {
              cli_version: versionOnly(
                typeof version === "string"
                  ? (adapter.parseVersion(version) ?? version.trim())
                  : undefined,
              ),
            },
          }),
        )
        .catch(() => undefined);
    }
    const { subject } = conversation;
    if (!conversation.client) {
      reached("create_client");
      const created = await this.options.storage.createMcpClient(
        subject.kind === "pull-request"
          ? `${adapter.label}, pull request conversation`
          : `${adapter.label}, timesheet chat`,
        subject.kind === "pull-request"
          ? { pullRequest: subject.binding }
          : { timesheetChat: subject.binding },
      );
      conversation.client = { id: created.client.id, token: created.token };
      conversation.unit.set({ agent: { client_id: created.client.id } });
      // Ajour's Chrome window, shared with plugin runs: the chat reaches it
      // with its own token until it closes.
      // Its sessions continue on the chat's page, the one its last answer
      // used, even once the chat was closed and opened again (#1048).
      if (conversation.browserMode === "ajour-chrome") {
        this.options.browser?.allow(created.client.id, {
          chat: conversation.key,
        });
      }
    }
    if (!conversation.workDirectory) {
      reached("create_work_folder");
      conversation.workDirectory = await mkdtemp(
        path.join(this.options.tempRoot, WORK_FOLDER_PREFIX),
      );
      // Says whose folder it is, for the sweep after a crash.
      await writeFile(
        path.join(conversation.workDirectory, OWNER_FILE),
        String(process.pid),
      );
    }

    let imageFiles: string[] | undefined;
    if (turn.images?.length && protocol.images === "files") {
      reached("write_files");
      const folder = path.join(conversation.workDirectory, `images-${turn.id}`);
      turn.imageFolder = folder;
      await mkdir(folder, { recursive: true });
      imageFiles = [];
      for (const [index, image] of turn.images.entries()) {
        const file = path.join(
          folder,
          `${index + 1}.${IMAGE_EXTENSIONS[image.mediaType] ?? "png"}`,
        );
        await writeFile(file, Buffer.from(image.data, "base64"), {
          mode: 0o600,
        });
        imageFiles.push(file);
      }
    }

    reached("build_invocation");
    const resume = conversation.providerSession;
    const input: ConversationInput = {
      executable,
      workDirectory: conversation.workDirectory,
      prompt:
        subject.kind === "pull-request"
          ? buildConversationPrompt(subject.binding)
          : conversation.taskChat
            ? buildTaskChatPrompt()
            : buildTimesheetChatPrompt({
                browser: Boolean(conversation.browser),
              }),
      ajourMcpUrl: this.options.ajourMcpUrl,
      ...(conversation.browser ? { playwright: conversation.browser } : {}),
      model: conversation.model,
      baseEnv: { ...childEnv(process.env), PATH: pathValue },
      token: conversation.client.token,
      ...(resume ? { resume } : {}),
      ...(readRoot ? { readRoot } : {}),
      ...(imageFiles ? { imageFiles } : {}),
    };
    const invocation = protocol.buildInvocation(input);

    reached("write_files");
    for (const [name, content] of Object.entries(invocation.files)) {
      await writeFile(path.join(conversation.workDirectory, name), content, {
        mode: 0o600,
      });
    }

    reached("spawn");
    let cli: ConversationProcess | undefined;
    const proc = startCliProcess({
      invocation,
      label: adapter.label,
      cwd: conversation.workDirectory,
      stdin: "pipe",
      ...(this.options.killGraceMs === undefined
        ? {}
        : { killGraceMs: this.options.killGraceMs }),
      onLine: (line) => {
        if (cli) this.onLine(conversation, cli, line);
      },
      // Progress and retries on stderr show the CLI is still at work. Some
      // CLIs report a failure only there.
      onErrorLine: (line) => {
        if (cli) this.onErrorLine(conversation, cli, line);
      },
    });
    cli = {
      proc,
      codec: protocol.createCodec(input),
      resumed: resume !== undefined,
      namedSession: false,
      ending: false,
      stoppedByAjour: false,
      ...(readRoot ? { readRoot } : {}),
    };
    const started = cli;
    conversation.launchCount += 1;
    if (cli.resumed) conversation.resumeCount += 1;
    conversation.process = cli;
    // It ends when it closes, or a grace period after it exited or was
    // ended: what it started can hold its output open (#341).
    void proc.finished.then(({ code }) =>
      this.onClose(conversation, started, code),
    );
    proc.write(cli.codec.open());
    return cli;
  }

  private onLine(
    conversation: Conversation,
    cli: ConversationProcess,
    line: string,
  ) {
    const { events, reply } = cli.codec.read(line);
    cli.proc.write(reply);
    this.onActivity(conversation, cli);
    for (const event of events) this.onEvent(conversation, cli, event);
  }

  private onErrorLine(
    conversation: Conversation,
    cli: ConversationProcess,
    line: string,
  ) {
    this.onActivity(conversation, cli);
    if (!cli.codec.readError) return;
    const { events, reply } = cli.codec.readError(line);
    cli.proc.write(reply);
    for (const event of events) this.onEvent(conversation, cli, event);
  }

  /** The CLI printed something, on either stream: its turn isn't stalled. */
  private onActivity(conversation: Conversation, cli: ConversationProcess) {
    const turn = this.runningOn(conversation, cli);
    if (turn) this.watchStall(conversation, turn);
  }

  /** The conversation's running turn, when it was sent to `cli`. */
  private runningOn(conversation: Conversation, cli: ConversationProcess) {
    const turn = conversation.turns[0];
    return turn?.started && !turn.settled && turn.process === cli
      ? turn
      : undefined;
  }

  private onEvent(
    conversation: Conversation,
    cli: ConversationProcess,
    event: ConversationEvent,
  ) {
    const running = this.runningOn(conversation, cli);
    switch (event.kind) {
      case "session":
        cli.namedSession = true;
        conversation.providerSession = event.id;
        this.rememberSession(conversation, event.id);
        return;
      case "text":
        if (!running) return;
        this.options.publish({
          type: "text",
          turnId: running.id,
          conversationId: conversation.id,
          index: running.textPieces,
          text: event.text,
        });
        running.textPieces += 1;
        return;
      case "tool-call":
        if (running) running.toolCalls += 1;
        return;
      case "mcp-failed":
      case "cli-failed":
        // Ended first, so the turn ends once the process finished.
        this.terminate(cli);
        if (running) {
          this.reportEnding(
            conversation,
            cli,
            running,
            event.kind === "mcp-failed"
              ? {
                  outcome: "failed",
                  message: `The ${event.server} MCP server did not start.`,
                  reason: "mcp_failed",
                }
              : {
                  outcome: "failed",
                  message: event.message,
                  reason: "cli_failed",
                },
          );
        }
        return;
      case "turn-done":
      case "turn-interrupted":
      case "turn-failed":
        if (!running) return;
        this.reportEnding(
          conversation,
          cli,
          running,
          event.kind === "turn-done"
            ? { outcome: "done" }
            : event.kind === "turn-interrupted"
              ? { outcome: "cancelled" }
              : {
                  outcome: "failed",
                  message: event.message,
                  reason: "cli_failed",
                },
        );
        return;
    }
  }

  /**
   * A resumed process that never named its session found no conversation to
   * resume, unless Ajour ended it before it could.
   */
  private resumeFailed(cli: ConversationProcess) {
    return cli.resumed && !cli.namedSession && !cli.stoppedByAjour;
  }

  /**
   * A warm process's turn ends with its own ending. A per-turn process's
   * ending counts once it finished, so the next turn never starts a second
   * process on the same conversation. So does a failed resume's, whose turn
   * is sent again to a new conversation, and an ended process's, so the next
   * turn never goes to a process on its way out.
   */
  private reportEnding(
    conversation: Conversation,
    cli: ConversationProcess,
    turn: Turn,
    ending: TurnEnding,
  ) {
    if (
      conversation.protocol.mode === "warm" &&
      !this.resumeFailed(cli) &&
      !cli.ending
    ) {
      turn.finish(ending);
      return;
    }
    turn.reported ??= ending;
    if (this.resumeFailed(cli)) this.terminate(cli, { resumeFailed: true });
  }

  private onClose(
    conversation: Conversation,
    cli: ConversationProcess,
    code: number | null,
  ) {
    if (conversation.process === cli) conversation.process = undefined;
    const resumeFailed = this.resumeFailed(cli);
    // A resume that never named a session didn't work: start fresh.
    if (resumeFailed) {
      conversation.providerSession = undefined;
      this.sessions.delete(conversation.key);
    }
    // Only the turn this process ran: a later turn waits for a new one.
    const turn = this.runningOn(conversation, cli);
    if (!turn) return;
    turn.unit.set({ agent: { exit_code: code } });
    if (
      resumeFailed &&
      turn.reported?.outcome !== "done" &&
      turn.textPieces === 0 &&
      !turn.historyLost &&
      !turn.interrupting &&
      !turn.stopReason &&
      !conversation.closing
    ) {
      // The provider has no conversation to resume, such as after its own
      // sessions were cleared. The turn starts a new one, once, and says the
      // earlier turns are gone.
      turn.historyLost = true;
      turn.reported = undefined;
      turn.unit.set({ agent: { history_lost: true } });
      turn.sending = this.send(conversation, turn);
      return;
    }
    if (turn.stopReason === "stalled") {
      turn.finish(STALLED);
    } else if (turn.reported) {
      turn.finish(turn.reported);
    } else if (turn.interrupting || turn.stopReason) {
      turn.finish({ outcome: "cancelled" });
    } else if (code === 0 && conversation.protocol.mode === "per-turn") {
      turn.finish({ outcome: "done" });
    } else {
      const output = cli.proc.errorLines.at(-1);
      turn.finish({
        outcome: "failed",
        message: output
          ? `${conversation.adapter.label} stopped: ${output}`
          : `${conversation.adapter.label} exited with code ${code ?? "unknown"}.`,
        reason: "cli_exited",
      });
    }
  }

  private rememberSession(conversation: Conversation, id: string) {
    this.sessions.delete(conversation.key);
    const { subject } = conversation;
    this.sessions.set(conversation.key, {
      cli: conversation.adapter.id,
      id,
      ...(subject.kind === "pull-request"
        ? { head: subject.binding.head }
        : {}),
    });
    if (this.sessions.size > REMEMBERED_SESSIONS) {
      this.sessions.delete(this.sessions.keys().next().value!);
    }
  }

  private stopTurn(
    conversation: Conversation,
    turn: Turn,
    reason: TurnStopReason,
  ) {
    if (turn.settled) return;
    turn.stopReason ??= reason;
    if (!turn.started) {
      // It waits: for the slot, or behind another turn. It ends now, so a
      // second cancel finds nothing.
      turn.wait.abort();
      turn.finish({ outcome: "cancelled" });
      this.turns.delete(turn.id);
      const index = conversation.turns.indexOf(turn);
      if (index > 0) {
        // Behind another turn, so nothing runs it: it ends here.
        conversation.turns.splice(index, 1);
        this.endTurn(conversation, turn, { outcome: "cancelled" });
      }
      // The first one waits for the slot, and its run ends it at once.
      return;
    }
    const cli = conversation.process;
    if (!cli || turn.process !== cli) {
      // It isn't sent yet, and send() checks before it writes.
      turn.finish({ outcome: "cancelled" });
      return;
    }
    if (turn.interrupting) return;
    turn.interrupting = true;
    const lines = cli.codec.interrupt();
    // Only the user's Stop, and a turn that is done, keep a warm process.
    if (lines.length === 0 || (reason !== "user" && reason !== "completed")) {
      this.terminate(cli);
      return;
    }
    cli.proc.write(lines);
    turn.interruptTimer = setTimeout(() => {
      // A completed turn stays completed: it is done whatever ends it.
      if (turn.stopReason !== "completed")
        turn.stopReason = "interrupt_timeout";
      this.terminate(cli);
    }, this.options.interruptGraceMs ?? INTERRUPT_GRACE_MS);
    turn.interruptTimer.unref();
  }

  private endTurn(
    conversation: Conversation,
    turn: Turn,
    reported: TurnEnding,
  ) {
    this.turns.delete(turn.id);
    // Its images go with it: nothing keeps them past the turn.
    turn.images = undefined;
    if (turn.imageFolder) {
      void rm(turn.imageFolder, {
        recursive: true,
        force: true,
        maxRetries: 3,
      }).catch(() => undefined);
    }
    // Ended by Ajour once its task's result was in: done, however it stopped.
    const done: TurnEnding =
      turn.stopReason === "completed" && reported.outcome === "cancelled"
        ? { outcome: "done" }
        : reported;
    const failure =
      done.outcome === "done"
        ? this.options.doneFailure?.({ id: turn.id, task: turn.task })
        : undefined;
    const ending: TurnEnding = failure
      ? { outcome: "failed", message: failure, reason: "no_result" }
      : done;
    const { unit } = turn;
    unit.set({
      agent: {
        text_piece_count: turn.textPieces,
        tool_call_count: turn.toolCalls,
        ...(turn.stopReason ? { stop_reason: turn.stopReason } : {}),
      },
    });
    this.options.publish({
      type: "ended",
      turnId: turn.id,
      conversationId: conversation.id,
      outcome: ending.outcome,
      ...(ending.outcome === "failed" ? { error: ending.message } : {}),
      ...(turn.historyLost ? { historyLost: true } : {}),
    });
    try {
      turn.onEnded?.({
        outcome: ending.outcome,
        ...(ending.outcome === "failed"
          ? {
              message: ending.message,
              failure: "launchFailure" in ending ? "launch" : ending.reason,
            }
          : {}),
        ...(turn.stopReason ? { stopReason: turn.stopReason } : {}),
        toolCalls: turn.toolCalls,
      });
    } catch {
      // The run's own ending handles its failures.
    }
    if (ending.outcome === "done") {
      unit.end("ok");
    } else if (ending.outcome === "cancelled") {
      unit.end("cancelled");
    } else if ("launchFailure" in ending) {
      unit.set({ launch: { failed_step: ending.launchFailure.step } });
      unit.fail(ending.launchFailure.error);
      unit.end();
      // A conversation that can't start its process can't go on.
      if (!conversation.closing) this.close(conversation, "failed");
    } else if (ending.reason === "repository_not_allowed") {
      unit.end("refused", ending.reason);
      // Nor can one whose repository its agent may no longer read.
      if (!conversation.closing) this.close(conversation, "revoked");
    } else {
      unit.end("error", ending.reason);
    }
  }

  private scheduleIdleClose(conversation: Conversation) {
    clearTimeout(conversation.idleTimer);
    conversation.idleTimer = setTimeout(() => {
      if (conversation.turns.length === 0) this.close(conversation, "idle");
    }, this.options.idleMs ?? DEFAULT_CONVERSATION_IDLE_MS);
    conversation.idleTimer.unref();
  }

  /**
   * Closes the conversation once: its turns stop, its process ends, its
   * client is revoked and its folder removed. Its provider conversation is
   * remembered, so coming back resumes it.
   */
  private close(conversation: Conversation, reason: CloseReason) {
    if (conversation.closing) return;
    clearTimeout(conversation.idleTimer);
    if (this.conversation === conversation) this.conversation = null;
    if (this.pinned === conversation) this.pinned = null;
    const stopReason: TurnStopReason =
      reason === "shutdown"
        ? "shutdown"
        : reason === "revoked"
          ? "revoked"
          : "replaced";
    for (const turn of [...conversation.turns]) {
      this.stopTurn(conversation, turn, stopReason);
    }
    const closing = this.finishClose(conversation, reason);
    conversation.closing = closing;
    this.closing.add(closing);
    void closing.finally(() => this.closing.delete(closing));
  }

  private async finishClose(conversation: Conversation, reason: CloseReason) {
    const endProcess = async () => {
      const cli = conversation.process;
      if (!cli) return;
      this.terminate(cli);
      // Comes a second after the kill grace period at the latest.
      await cli.proc.finished;
    };
    await endProcess();
    // A process that never closed ends its turn here.
    for (const turn of conversation.turns) {
      turn.finish({ outcome: "cancelled" });
    }
    await conversation.draining;
    // A process that a stopped turn was still starting.
    await endProcess();
    const failures: {
      step: "withdraw_browser" | "revoke_client" | "remove_work_folder";
      error: unknown;
    }[] = [];
    if (conversation.client) {
      // Its own step, so a withdraw that failed never keeps the client.
      try {
        await this.options.browser?.withdraw(conversation.client.id);
      } catch (error) {
        failures.push({ step: "withdraw_browser", error });
      }
      try {
        await this.options.storage.revokeMcpClient(conversation.client.id);
      } catch (error) {
        failures.push({ step: "revoke_client", error });
      }
    }
    if (conversation.workDirectory) {
      try {
        await rm(conversation.workDirectory, {
          recursive: true,
          force: true,
          maxRetries: 3,
        });
      } catch (error) {
        failures.push({ step: "remove_work_folder", error });
      }
    }
    this.options.publish({
      type: "conversation-closed",
      conversationId: conversation.id,
      reason,
    });
    const [first] = failures;
    conversation.unit.set({
      agent: {
        turn_count: conversation.turnCount,
        launch_count: conversation.launchCount,
        resume_count: conversation.resumeCount,
        head_change_count: conversation.headChangeCount,
        close_reason: reason,
      },
      cleanup: {
        outcome: first ? "failed" : "ok",
        failed_steps: failures.map((failure) => failure.step),
        ...(first ? { error: errorIdentity(first.error) } : {}),
      },
    });
    conversation.unit.end(reason === "failed" ? "error" : "ok");
  }

  private terminate(
    cli: ConversationProcess,
    { resumeFailed = false }: { resumeFailed?: boolean } = {},
  ) {
    cli.ending = true;
    if (!resumeFailed) cli.stoppedByAjour = true;
    cli.proc.terminate();
  }
}

const STALLED: TurnEnding = {
  outcome: "failed",
  message: "The agent stopped answering.",
  reason: "stalled",
};
