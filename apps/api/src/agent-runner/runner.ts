import { randomUUID } from "node:crypto";
import type {
  AgentClientRef,
  AgentSession,
  AgentSessionOutcome,
  McpClientCreateResponse,
} from "../../../../packages/shared/agent-tools.ts";
import type {
  AgentCliId,
  AgentCliStatus,
  AgentRun,
  AgentRunStarted,
  ChatPermission,
  AgentRunnerOverview,
  AgentRunnerSettings,
  AgentTaskStatus,
  AgentTurn,
  AgentTurnEvent,
  CoreAgentTask,
  DeckAgentTask,
  PluginTaskRunRequest,
  ScheduledStart,
  ScheduledStartAdmission,
} from "../../../../packages/shared/agent-runs.ts";
import {
  agentTaskSettingFields,
  type AgentTask,
  type PluginFieldValues,
  type SecretFieldSummary,
} from "../../../../packages/shared/plugins.ts";
import {
  fillTemplate,
  listTemplateSlots,
} from "../../../../packages/shared/agent-task-templates.ts";
import type { AjourCatalog } from "../../../../packages/wide-events/catalog.ts";
import {
  errorIdentity,
  type Unit,
} from "../../../../packages/wide-events/index.ts";
import {
  SESSION_EVENT_OUTCOMES,
  type AgentSessions,
} from "../agent-sessions.ts";
import type { ApiEvents } from "../events.ts";
import type { AgentCliAdapter } from "./adapter.ts";
import type { AgentBrowser } from "./playwright-mcp.ts";
import { spawnRefusalMessage } from "../process-spawn/index.ts";
import { defaultReadVersion } from "./cli-path.ts";
import { DEFAULT_KILL_GRACE_MS } from "./cli-process.ts";
import { buildPrompt } from "./prompts.ts";
import { editableValues } from "../connection-credentials.ts";
import { AgentRunError, versionOnly } from "./launch.ts";
import {
  AgentConversations,
  type ConversationTurnRequest,
  type TaskTurnEnding,
  type TurnOptions,
} from "./conversations.ts";
import type {
  McpClientPullRequestBinding,
  McpClientTimesheetChatBinding,
} from "../storage.ts";
import { TurnSlot } from "./turn-slot.ts";

export { AgentRunError, DEFAULT_KILL_GRACE_MS };

/**
 * Runs one plugin agent task at a time, as the first turn of its task chat,
 * a chat Ajour starts in the agent panel (#1015): the chat's client with the
 * session tools, a session the runner begins, and the browser. Core tasks
 * run as turns of a pull request's or a timesheet chat's conversation
 * (conversations.ts). A run's turn and every other turn share one slot, so
 * one of them runs at a time across the app. See
 * docs/specs/2026-10-15-ajour-agent-runner-design.md.
 */

const STALL_LIMIT_MS = 10 * 60_000;
/** How long a run's turn may keep going after its session ended before tick ends it. */
const ENDED_GRACE_MS = 2 * 60_000;
const ALL_CLIS: {
  id: AgentCliStatus["id"];
  label: string;
  executableName: string;
}[] = [
  { id: "claude-code", label: "Claude Code", executableName: "claude" },
  { id: "codex", label: "Codex", executableName: "codex" },
  { id: "opencode", label: "OpenCode", executableName: "opencode" },
];

interface RunnerStorage {
  getMcpSettings(): Promise<{ enabled: boolean }>;
  /** Starting a plugin task turns MCP on (#1015). */
  setMcpEnabled(enabled: boolean): Promise<void>;
  getAgentRunnerSettings(): Promise<AgentRunnerSettings>;
  getAgentTaskValues(pluginId: string): Promise<PluginFieldValues>;
  /** The plugin's secret settings the vault holds, with their states. Never a value. */
  getAgentTaskSecretFields?(pluginId: string): Promise<SecretFieldSummary[]>;
  /**
   * `pullRequest` binds a conversation's client to one pull request, and
   * `timesheetChat` to one of the agent panel's chats.
   */
  createMcpClient(
    name: string,
    scope?:
      | { pullRequest: McpClientPullRequestBinding }
      | { timesheetChat: McpClientTimesheetChatBinding },
  ): Promise<McpClientCreateResponse>;
  /** Binds a conversation's client to its pull request's new head. */
  rebindMcpClient(
    clientId: string,
    binding: McpClientPullRequestBinding,
  ): Promise<boolean>;
  revokeMcpClient(clientId: string): Promise<boolean>;
  admitScheduledStart(
    start: ScheduledStart,
    message: string,
  ): Promise<ScheduledStartAdmission>;
  scheduledTaskBrowser(taskId: string): Promise<boolean>;
}

interface RunnerPlugins {
  listPlugins(): Promise<
    {
      id: string;
      apiVersion: number;
      displayName: string;
      capabilities: {
        // A task's declared MCP tools don't narrow its task chat's.
        agentTask?: { tasks: AgentTask[] };
      };
    }[]
  >;
  isPluginEnabled(pluginId: string): Promise<boolean>;
  readAgentTaskPrompt(pluginId: string, taskId: string): Promise<string>;
}

export interface AgentRunnerOptions {
  storage: RunnerStorage;
  sessions: AgentSessions;
  plugins: RunnerPlugins;
  adapters: AgentCliAdapter[];
  findExecutable: (name: string, pathValue: string) => Promise<string | null>;
  /** Runs `<cli> --version` with the login shell PATH. */
  readVersion?: (
    executable: string,
    pathValue: string,
  ) => Promise<string | { refused: string } | undefined>;
  loginShellPath: () => Promise<string>;
  chromeInstalled: () => Promise<boolean>;
  /**
   * The browser a run and a browser chat get (ADR 0032): the server for the
   * browser mode, and Ajour's Chrome window, which a client reaches only
   * while Ajour allows it, from its run's or chat's start to its end.
   */
  browser: AgentBrowser;
  tempRoot: string;
  ajourMcpUrl: string;
  /** Where each run's one `agent.run` event goes. */
  events: ApiEvents;
  now?: () => number;
  /** Time between SIGTERM and SIGKILL of a conversation's CLI. Tests shorten it. Defaults to 5 seconds. */
  killGraceMs?: number;
  /** Where each conversation turn's events go: the window's event stream. */
  publishTurnEvent?: (event: AgentTurnEvent) => void;
  /**
   * Whether the user allows a pull request's repository with an agent, for
   * what a turn of `task` sends, asked before each turn is sent to it.
   * Without it, no pull request turn is sent. A timesheet chat's turn needs
   * no consent.
   */
  admitsTurn?: (
    pullRequest: string,
    cli: AgentCliId,
    task: DeckAgentTask,
  ) => Promise<boolean>;
  /**
   * Why a turn its CLI ended as done failed all the same, such as a guide
   * turn that saved no guide (#794). Undefined lets it end done.
   */
  turnDoneFailure?: (turn: {
    id: string;
    task: CoreAgentTask;
  }) => string | undefined;
  /** How long a conversation with no turn stays open. Defaults to 5 minutes. */
  conversationIdleMs?: number;
  /** How long an interrupted turn has before its process is ended. Defaults to 5 seconds. */
  interruptGraceMs?: number;
  /** How long a running turn's CLI may print nothing before the turn fails. Defaults to 10 minutes. */
  turnStallMs?: number;
}

/** The steps of a launch, in order. agent.run names the one that failed. */
type LaunchStep =
  "read_prompt" | "create_client" | "begin_session" | "start_turn";

/** What ends a run. A failure here never stops the others. */
type CleanupStep = "end_session" | "withdraw_browser" | "revoke_client";

interface StepFailure<Step extends string> {
  step: Step;
  error: unknown;
}

type StopReason = "user" | "stalled" | "mcp" | "shutdown" | "ended";

/**
 * A run's one `agent.run` event. A start opens it with its run ID before its
 * first launch step, so a launch that fails before the client and the
 * session exist still emits it, with no client or session ID.
 */
type RunEvent = Unit<AjourCatalog, "agent.run">;

interface ActiveRun {
  run: AgentRun;
  event: RunEvent;
  client: AgentClientRef;
  /** Why the runner itself stopped the run's turn. */
  stopReason?: StopReason;
  stalledSince?: number;
  /** When tick first saw the session ended while the turn still went. */
  endedSince?: number;
  /** Set by the first finalize() call, which later calls return. */
  finalized?: Promise<void>;
}

/** How the runner ends a session that is still open when its run ends. */
interface SessionEnding {
  outcome: AgentSessionOutcome;
  summary: string;
  /** For the activity's error list. Never logged. */
  error?: string;
}

/** A task as the runner sees it: what Settings shows, and what a run needs. */
interface RunnerTask {
  status: AgentTaskStatus;
  /** Its settings marked secret, which never reach the agent. */
  secretSettings: readonly { id: string; label: string }[];
}

export class AgentRunner {
  private readonly options: AgentRunnerOptions;
  private active: ActiveRun | null = null;
  /**
   * Set synchronously when a start begins and cleared when it settles, so two
   * quick starts cannot both pass the one-run check before the first has a
   * process.
   */
  private starting: Promise<AgentRunStarted> | null = null;
  private readonly slot = new TurnSlot();
  private readonly conversations: AgentConversations;
  /** Aborted when Ajour quits, so a run waiting for the slot gives up. */
  private readonly stopping = new AbortController();

  constructor(options: AgentRunnerOptions) {
    this.options = options;
    this.conversations = new AgentConversations({
      slot: this.slot,
      storage: options.storage,
      adapters: options.adapters,
      findExecutable: options.findExecutable,
      ...(options.readVersion ? { readVersion: options.readVersion } : {}),
      loginShellPath: options.loginShellPath,
      tempRoot: options.tempRoot,
      ajourMcpUrl: options.ajourMcpUrl,
      browser: { chromeInstalled: options.chromeInstalled, ...options.browser },
      events: options.events,
      publish: options.publishTurnEvent ?? (() => undefined),
      admits: options.admitsTurn ?? (async () => false),
      ...(options.turnDoneFailure
        ? { doneFailure: options.turnDoneFailure }
        : {}),
      ...(options.conversationIdleMs === undefined
        ? {}
        : { idleMs: options.conversationIdleMs }),
      ...(options.killGraceMs === undefined
        ? {}
        : { killGraceMs: options.killGraceMs }),
      ...(options.interruptGraceMs === undefined
        ? {}
        : { interruptGraceMs: options.interruptGraceMs }),
      ...(options.turnStallMs === undefined
        ? {}
        : { stallMs: options.turnStallMs }),
    });
  }

  /**
   * Starts a turn of a core task in its pull request's or its timesheet
   * chat's conversation. It runs, or waits for the slot; its events go to
   * `publishTurnEvent`.
   */
  startTurn(
    request: ConversationTurnRequest,
    options?: TurnOptions,
  ): Promise<AgentTurn> {
    return this.conversations.startTurn(request, options);
  }

  /**
   * The turn running in the conversation whose client is `clientId`, as a
   * call of its tools reads it (#794), or undefined between turns and once
   * it is being stopped.
   */
  runningTurnOf(clientId: string) {
    return this.conversations.runningTurnOf(clientId);
  }

  /**
   * Ends a running turn that gave back what its task asks for (#794): it
   * ends done. False when it isn't running.
   */
  completeTurn(turnId: string): boolean {
    return this.conversations.completeTurn(turnId);
  }

  /** Whether a turn of the timesheet chat runs or waits. */
  chatTurnGoing(chat: string): boolean {
    return this.conversations.chatTurnGoing(chat);
  }

  /**
   * Whether the client holds the agent slot now, so it may drive the
   * browser: the running plugin run's, or the chat whose turn runs.
   */
  drivesBrowser(clientId: string): boolean {
    const { active } = this;
    if (active && !active.finalized && active.client.id === clientId) {
      return true;
    }
    return this.conversations.runningTurnOf(clientId) !== undefined;
  }

  /** Whether a scheduled run's turn would find the agent free now. */
  agentIdle(): boolean {
    return this.conversations.idle();
  }

  cancelTurn(turnId: string): boolean {
    return this.conversations.cancelTurn(turnId);
  }

  /**
   * Closes the conversation about a pull request `pullRequest` matches,
   * stopping its turns, as revoking its repository does. False when none.
   */
  closeConversationWhere(pullRequest: (key: string) => boolean): boolean {
    return this.conversations.closeWhere(pullRequest);
  }

  private now() {
    return this.options.now?.() ?? Date.now();
  }

  /** The run that is going, or null. Cheap: no CLI detection. */
  currentRun(): AgentRun | null {
    return this.active?.run ?? null;
  }

  /** Settings › Agents and the Commit page read this. */
  async overview(): Promise<AgentRunnerOverview> {
    const settings = await this.options.storage.getAgentRunnerSettings();
    const clis = await this.detectClis();
    return {
      settings,
      clis,
      tasks: (await this.listTasks(settings, clis, "hidden")).map(
        (task) => task.status,
      ),
      currentRun: this.active?.run ?? null,
    };
  }

  /** The agent Settings › Agents picks, as Settings shows it, or null for none. */
  async selectedCli(): Promise<AgentCliStatus | null> {
    const { cli } = await this.options.storage.getAgentRunnerSettings();
    if (!cli) return null;
    return (await this.detectClis([cli])).find(({ id }) => id === cli) ?? null;
  }

  private async detectClis(
    only?: AgentCliStatus["id"][],
  ): Promise<AgentCliStatus[]> {
    const pathValue = await this.options.loginShellPath();
    const readVersion = this.options.readVersion ?? defaultReadVersion;
    return await Promise.all(
      ALL_CLIS.filter((cli) => !only || only.includes(cli.id)).map(
        async (cli) => {
          const adapter = this.options.adapters.find(
            (candidate) => candidate.id === cli.id,
          );
          const executable = await this.options.findExecutable(
            cli.executableName,
            pathValue,
          );
          const output = executable
            ? await readVersion(executable, pathValue)
            : undefined;
          const refusalReason =
            output && executable && typeof output !== "string"
              ? spawnRefusalMessage(output.refused, cli.label, executable)
              : undefined;
          const version =
            typeof output === "string" && output
              ? (adapter?.parseVersion(output) ?? output.trim())
              : undefined;
          return {
            id: cli.id,
            label: cli.label,
            supported: adapter !== undefined,
            installed: executable !== null,
            images: adapter?.conversation.images !== undefined,
            ...(version ? { version } : {}),
            ...(refusalReason ? { refusalReason } : {}),
          };
        },
      ),
    );
  }

  /**
   * The tasks of every enabled plugin with their values. `secrets` says
   * whether the values hold the settings marked secret: a run needs them, an
   * answer to the client never holds them.
   */
  private async listTasks(
    settings: AgentRunnerSettings,
    clis: AgentCliStatus[],
    secrets: "hidden" | "included",
  ): Promise<RunnerTask[]> {
    const tasks: RunnerTask[] = [];
    const cli = clis.find((candidate) => candidate.id === settings.cli);
    for (const plugin of await this.options.plugins.listPlugins()) {
      if (!(await this.options.plugins.isPluginEnabled(plugin.id))) continue;
      // The plugin's tasks share their settings by ID, and the first task
      // that declares a setting gives its label and default, as on the form.
      const pluginTasks = plugin.capabilities.agentTask?.tasks ?? [];
      const sharedFields = new Map(
        agentTaskSettingFields(pluginTasks).map((field) => [field.id, field]),
      );
      const saved = await this.options.storage.getAgentTaskValues(plugin.id);
      const secretFields =
        await this.options.storage.getAgentTaskSecretFields?.(plugin.id);
      for (const task of pluginTasks) {
        // Each task still decides which settings it requires.
        const fields = task.settings.map((field) => ({
          ...(sharedFields.get(field.id) ?? field),
          required: field.required,
        }));
        // A setting the user never saved falls back to its manifest default.
        const values = {
          ...Object.fromEntries(
            fields.flatMap((field) =>
              field.defaultValue === undefined
                ? []
                : [[field.id, field.defaultValue]],
            ),
          ),
          ...saved,
        };
        // MCP off is no blocker: starting the task turns it on (#1015).
        const blockers = [
          ...(cli?.supported && cli.installed
            ? []
            : ["Pick an installed agent in Settings › Agents"]),
          ...fields
            .filter(
              (field) =>
                field.required &&
                (values[field.id] === undefined || values[field.id] === ""),
            )
            .map(
              (field) =>
                `Fill in ${field.label} in Settings > Plugins > ${plugin.displayName}`,
            ),
        ];
        const secretSettings = fields.filter(
          (field, index) => field.secret || task.settings[index]!.secret,
        );
        // The user opens the week link with a click, and its host is the
        // plugin's to choose, so a secret setting never fills it.
        const linkSlots = new Set(
          task.weekLink ? listTemplateSlots(task.weekLink) : [],
        );
        const secretInLink = secretSettings.find((field) =>
          linkSlots.has(`settings.${field.id}`),
        );
        tasks.push({
          status: {
            pluginId: plugin.id,
            pluginName: plugin.displayName,
            taskId: task.id,
            label: task.label,
            placement: task.placement,
            estimateMinutes: task.estimateMinutes,
            settings: task.settings,
            values:
              secrets === "included"
                ? values
                : editableValues([...sharedFields.values()], values),
            ...(secretFields?.length ? { secretFields } : {}),
            ...(task.weekLink && !secretInLink
              ? { weekLink: task.weekLink }
              : {}),
            ...(secretInLink
              ? {
                  weekLinkRefusal: `The week link uses the secret setting ${secretInLink.label}. Ajour never puts a secret in a link.`,
                }
              : {}),
            blockers,
          },
          secretSettings,
        });
      }
    }
    return tasks;
  }

  /**
   * Starts a plugin task's run, as the first turn of its task chat. A second
   * one is refused. Its turn waits for the slot while another turn runs.
   * Starting it turns MCP on, and the answer says so. `signal` aborts a
   * start the request that asked for it no longer wants. `startedBy` is the
   * MCP client the user added that started it with start_agent_task (#1038).
   * `permission` is its task chat's mode: the asking chat's when a chat
   * started it, the default in Settings › Agents otherwise (#1039).
   */
  async start(
    request: PluginTaskRunRequest,
    {
      signal,
      startedBy,
      permission,
    }: {
      signal?: AbortSignal;
      startedBy?: AgentRun["startedBy"];
      permission?: ChatPermission;
    } = {},
  ): Promise<AgentRunStarted> {
    if (this.active || this.starting) {
      throw new AgentRunError(
        "An agent task is already running. Stop it first.",
        409,
      );
    }
    // No await between the check and this line: `starting` is set in the
    // same tick, so a second start is refused while this one launches.
    const attempt = this.launch(request, signal, startedBy, permission);
    this.starting = attempt;
    try {
      return await attempt;
    } finally {
      if (this.starting === attempt) this.starting = null;
    }
  }

  /** What a run needs, or the reason it can't start now. */
  private async prepareRun(request: PluginTaskRunRequest) {
    const settings = await this.options.storage.getAgentRunnerSettings();
    const clis = await this.detectClis();
    const found = (await this.listTasks(settings, clis, "included")).find(
      (candidate) =>
        candidate.status.pluginId === request.pluginId &&
        candidate.status.taskId === request.taskId,
    );
    if (!found)
      throw new AgentRunError("This agent task is not available.", 404);
    const status = found.status;
    if (status.blockers.length > 0)
      throw new AgentRunError(`${status.blockers[0]}.`, 400);
    if (
      settings.browserMode === "ajour-chrome" &&
      !(await this.options.chromeInstalled())
    ) {
      throw new AgentRunError("Install Google Chrome to run agent tasks.", 400);
    }
    const adapter = this.options.adapters.find(
      (candidate) => candidate.id === settings.cli,
    )!;
    const cliStatus = clis.find((candidate) => candidate.id === settings.cli)!;
    return { settings, found, status, adapter, cliStatus };
  }

  private async launch(
    request: PluginTaskRunRequest,
    signal: AbortSignal | undefined,
    startedBy: AgentRun["startedBy"],
    asked: ChatPermission | undefined,
  ): Promise<AgentRunStarted> {
    const { settings, found, status, adapter, cliStatus } =
      await this.prepareRun(request);
    const permission = asked ?? settings.permission;
    if (this.stopping.signal.aborted) {
      throw new AgentRunError("Ajour is quitting.", 409);
    }
    if (signal?.aborted) {
      throw new AgentRunError("The agent task's start was cancelled.", 409);
    }
    // Every declared field has a slot: an unset optional one fills as "".
    const settingValues = Object.fromEntries(
      status.settings.map((field) => [
        `settings.${field.id}`,
        String(status.values[field.id] ?? ""),
      ]),
    );
    const weekLink = status.weekLink
      ? safeHttpsUrl(
          fillTemplate(status.weekLink, {
            ...settingValues,
            weekOf: request.weekOf,
            sessionId: "",
          }),
        )
      : undefined;

    // From here on the start has a run ID, so a launch that fails still logs
    // its agent.run, with the step that failed. The run outlives the request
    // that starts it, so its event is its own.
    const runId = randomUUID();
    const chat = request.chat ?? randomUUID();
    const event: RunEvent = this.options.events.start("agent.run", {
      kind: "job",
      trigger: "user",
      detached: true,
    });
    event.set({
      agent: {
        run_id: runId,
        task_id: request.taskId,
        cli: adapter.id,
        cli_version: versionOnly(cliStatus.version),
        browser_mode: settings.browserMode,
      },
      plugin: { id: request.pluginId },
    });
    let step: LaunchStep = "read_prompt";
    let client: AgentClientRef | undefined;
    let session: AgentSession | undefined;
    try {
      const taskPrompt = await this.options.plugins.readAgentTaskPrompt(
        request.pluginId,
        request.taskId,
      );
      // The prompt goes to the CLI, and the agent's model at its provider,
      // so a secret setting never fills it.
      const promptSlots = new Set(listTemplateSlots(taskPrompt));
      const secretInPrompt = found.secretSettings.find((field) =>
        promptSlots.has(`settings.${field.id}`),
      );
      if (secretInPrompt) {
        throw new AgentRunError(
          `The task's prompt uses the secret setting ${secretInPrompt.label}. Ajour never gives a secret to an agent.`,
          400,
        );
      }

      step = "create_client";
      // The task chat's client: the user's tools, as a timesheet chat's,
      // and the session tools for the run's session. Named as a chat's, so
      // the window shows its writes once, as receipts in the chat.
      const created = await this.options.storage.createMcpClient(
        `${adapter.label}, timesheet chat`,
        { timesheetChat: { chat, cli: adapter.id, run: runId } },
      );
      client = { id: created.client.id, name: created.client.name };
      event.set({ agent: { client_id: client.id } });
      // Ajour's Chrome window, shared with any chat that has it: the run
      // reaches it with its own token until it ends.
      if (settings.browserMode === "ajour-chrome") {
        this.options.browser.allow(client.id, { run: runId });
      }

      step = "begin_session";
      const runClient = client;
      // Inside the run's event, so the session's event is its child span.
      session = event.enter(() =>
        this.options.sessions.begin(
          runClient,
          {
            title: `${status.label}, week of ${request.weekOf}`,
            estimateMinutes: status.estimateMinutes,
          },
          {
            runId,
            ...(weekLink
              ? {
                  link: {
                    label: `Open the week in ${status.pluginName}`,
                    url: weekLink,
                  },
                }
              : {}),
          },
        ),
      );
      event.set({ agent: { session_id: session.id } });

      step = "start_turn";
      const prompt = buildPrompt({
        taskPrompt,
        values: {
          // Without the secret ones, so none can fill the prompt.
          ...Object.fromEntries(
            Object.entries(settingValues).filter(
              ([slot]) =>
                !found.secretSettings.some(
                  (field) => slot === `settings.${field.id}`,
                ),
            ),
          ),
          weekOf: request.weekOf,
          sessionId: session.id,
        },
      });
      // The turn can't end before this start answers, but its ending waits
      // here for the run all the same.
      const ending: { run?: ActiveRun; early?: TaskTurnEnding } = {};
      // Its time runs once its turn took the slot, not while it waits for
      // another turn.
      const sessionId = session.id;
      this.options.sessions.hold(sessionId);
      const turn = await this.conversations.startTurn(
        { task: "timesheet.chat", chat, message: status.label },
        {
          taskRun: {
            client: { id: created.client.id, token: created.token },
            browser: this.options.browser.server(settings.browserMode),
            prompt,
            permission,
            started: () => this.options.sessions.release(sessionId),
            ended: (turnEnding) => {
              if (ending.run) void this.finalize(ending.run, turnEnding);
              else ending.early = turnEnding;
            },
          },
        },
      );
      event.set({
        agent: { turn_id: turn.id, conversation_id: turn.conversationId },
      });
      const run: AgentRun = {
        id: runId,
        pluginId: request.pluginId,
        taskId: request.taskId,
        weekOf: request.weekOf,
        sessionId: session.id,
        startedAt: this.now(),
        chat,
        turnId: turn.id,
        conversationId: turn.conversationId,
        ...(startedBy ? { startedBy } : {}),
        permission,
      };
      const active: ActiveRun = { run, event, client };
      this.active = active;
      ending.run = active;
      if (ending.early) void this.finalize(active, ending.early);
      // Its chat's client reaches the user's data with MCP off too, but the
      // user chose to have MCP on for agent tasks.
      const mcpTurnedOn = !(await this.options.storage.getMcpSettings())
        .enabled;
      if (mcpTurnedOn) await this.options.storage.setMcpEnabled(true);
      return { ...run, ...(mcpTurnedOn ? { mcpTurnedOn: true } : {}) };
    } catch (error) {
      if (this.active?.run.id === runId) {
        // Only turning MCP on failed: the run goes on.
        return this.active.run;
      }
      const cleanupFailures = client
        ? await this.cleanUp(
            client,
            session && {
              sessionId: session.id,
              outcome: "failed",
              summary: "Ajour could not start the agent.",
            },
          )
        : [];
      endRunEvent(event, {
        outcome: "failed",
        toolCalls: 0,
        launchFailure: { step, error },
        cleanupFailures,
      });
      throw error;
    }
  }

  /**
   * Ends the run exactly once, when its turn ended. A later call gets the
   * same promise.
   */
  private finalize(active: ActiveRun, ending: TaskTurnEnding): Promise<void> {
    active.finalized ??= this.endRun(active, ending).catch(() => {
      // endRun() handles its own failures. This keeps a bug in it from
      // becoming an unhandled rejection, which would crash the API.
    });
    return active.finalized;
  }

  /**
   * Ends the session and emits the run's one agent.run event. The task
   * chat's conversation keeps its client, and revokes it when it closes.
   */
  private async endRun(active: ActiveRun, ending: TaskTurnEnding) {
    const session = this.options.sessions.get(active.run.sessionId);
    const open = session?.state === "active" || session?.state === "stalled";
    // A session the agent ended itself keeps its outcome.
    const sessionEnding = open ? describeEnding(active, ending) : undefined;
    const outcome =
      sessionEnding?.outcome ??
      (session?.state as AgentSessionOutcome | undefined);
    const stopReason =
      active.stopReason ??
      (ending.failure === "mcp_failed"
        ? "mcp"
        : ending.stopReason === "user" || ending.stopReason === "shutdown"
          ? ending.stopReason
          : undefined);
    const cleanupFailures = sessionEnding
      ? this.endSession(active.client, {
          sessionId: active.run.sessionId,
          ...sessionEnding,
        })
      : [];
    if (this.active === active) this.active = null;
    endRunEvent(active.event, {
      outcome,
      stopReason,
      toolCalls: ending.toolCalls,
      cleanupFailures,
      // Its CLI never started: the turn's launch failed.
      ...(ending.failure === "launch"
        ? {
            launchFailure: {
              step: "start_turn" as const,
              error: new Error(
                ending.message ?? "Ajour could not start the agent.",
              ),
            },
          }
        : {}),
    });
  }

  /** Ends the session, recording its error, and says whether that failed. */
  private endSession(
    client: AgentClientRef,
    ending: SessionEnding & { sessionId: string },
  ): StepFailure<CleanupStep>[] {
    try {
      if (ending.error) {
        this.options.sessions.recordError(ending.error, client);
      }
      this.options.sessions.end(client, {
        sessionId: ending.sessionId,
        outcome: ending.outcome,
        summary: ending.summary,
      });
      return [];
    } catch (error) {
      return [{ step: "end_session", error }];
    }
  }

  /**
   * A launch that failed before its turn took the client: ends the session
   * when given its ending, and revokes the client, each whatever the other
   * did. Returns every step that failed.
   */
  private async cleanUp(
    client: AgentClientRef,
    ending?: SessionEnding & { sessionId: string },
  ): Promise<StepFailure<CleanupStep>[]> {
    const failures = ending ? this.endSession(client, ending) : [];
    // Its own step, so a withdraw that failed never keeps the client.
    try {
      await this.options.browser.withdraw(client.id);
    } catch (error) {
      failures.push({ step: "withdraw_browser", error });
    }
    try {
      await this.options.storage.revokeMcpClient(client.id);
    } catch (error) {
      failures.push({ step: "revoke_client", error });
    }
    return failures;
  }

  /**
   * The user pressed Stop on the run's card. False when that run is not
   * going. Stop in its chat stops the same turn.
   */
  stop(runId: string): boolean {
    const active = this.active;
    if (!active || active.run.id !== runId) return false;
    if (active.finalized) return true;
    active.stopReason ??= "user";
    this.conversations.cancelTurn(active.run.turnId, "user");
    return true;
  }

  /**
   * Fails a run whose session stayed stalled for 10 minutes, and completes
   * one whose turn kept going 2 minutes after its session ended. Runs with
   * the stall timer.
   */
  tick() {
    const active = this.active;
    if (!active || active.stopReason || active.finalized) return;
    const session = this.options.sessions.get(active.run.sessionId);
    const open = session?.state === "active" || session?.state === "stalled";
    if (session && !open) {
      // The agent ended the session but its turn goes on: Ajour ends the
      // turn after a grace period, as done.
      active.stalledSince = undefined;
      active.endedSince ??= this.now();
      if (this.now() - active.endedSince >= ENDED_GRACE_MS) {
        active.stopReason = "ended";
        this.conversations.cancelTurn(active.run.turnId, "completed");
      }
      return;
    }
    active.endedSince = undefined;
    if (session?.state !== "stalled") {
      active.stalledSince = undefined;
      return;
    }
    active.stalledSince ??= this.now();
    if (this.now() - active.stalledSince >= STALL_LIMIT_MS) {
      active.stopReason = "stalled";
      this.conversations.cancelTurn(active.run.turnId, "stalled");
    }
  }

  /**
   * Ajour is quitting: wait for a start in progress, then close the
   * conversations, which stops the run's turn and so ends the run.
   */
  async shutdown() {
    this.stopping.abort();
    if (this.starting) await this.starting.catch(() => undefined);
    const active = this.active;
    if (active && !active.finalized) active.stopReason ??= "shutdown";
    await this.conversations.shutdown();
    await active?.finalized;
  }
}

function describeEnding(
  active: ActiveRun,
  ending: TaskTurnEnding,
): SessionEnding {
  if (active.stopReason === "stalled") {
    return { outcome: "failed", summary: "The agent stopped answering." };
  }
  if (active.stopReason === "shutdown") {
    return { outcome: "cancelled", summary: "Ajour quit during the run." };
  }
  switch (ending.outcome) {
    case "done":
      return { outcome: "done", summary: "The agent finished." };
    case "cancelled":
      return ending.stopReason === "shutdown"
        ? { outcome: "cancelled", summary: "Ajour quit during the run." }
        : { outcome: "cancelled", summary: "Stopped by the user." };
    case "failed": {
      const summary = ending.message ?? "The agent failed.";
      return { outcome: "failed", summary, error: summary };
    }
  }
}

/** How a run ended, for its agent.run event. */
interface RunEnding {
  outcome: AgentSessionOutcome | undefined;
  stopReason?: StopReason;
  toolCalls: number;
  launchFailure?: StepFailure<LaunchStep>;
  cleanupFailures: StepFailure<CleanupStep>[];
}

/**
 * Ends the run's one wide event, however it ended. A launch failure is the
 * event's error, its message scrubbed. A cleanup step's error gives its type
 * and code only.
 */
function endRunEvent(event: RunEvent, ending: RunEnding) {
  const [firstCleanupFailure] = ending.cleanupFailures;
  event.set({
    agent: {
      stop_reason: ending.stopReason,
      tool_call_count: ending.toolCalls,
    },
    cleanup: {
      outcome: firstCleanupFailure ? "failed" : "ok",
      failed_steps: ending.cleanupFailures.map((failure) => failure.step),
      ...(firstCleanupFailure
        ? { error: errorIdentity(firstCleanupFailure.error) }
        : {}),
    },
  });
  if (ending.launchFailure) {
    event.set({ launch: { failed_step: ending.launchFailure.step } });
    event.fail(ending.launchFailure.error);
    event.end();
    return;
  }
  // A session that is gone tells nothing, so the run counts as failed.
  event.end(ending.outcome ? SESSION_EVENT_OUTCOMES[ending.outcome] : "error");
}

function safeHttpsUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}
