import {
  fillReviewPrompt,
  handoffTemplatesSchema,
  pluginHandoffTemplates,
} from "../../../packages/shared/handoff-templates.ts";
import {
  Handoffs,
  HandoffRefused,
  HandoffTemplateRefused,
  HandoffToolOff,
  HandoffMayHaveStarted,
} from "./handoffs.ts";
import {
  DECK_REVIEW_PROJECT_ID,
  deckReviewHandoffStartSchema,
  reviewBotResultRequestSchema,
  handoffMayRun,
  handoffStartRouteSchema,
  handoffToolConnectionsSchema,
  handoffToolSwitchSchema,
  enabledHandoffToolsOf,
} from "../../../packages/shared/handoffs.ts";
import {
  handoffAdoptRouteSchema,
  handoffThreadDismissalSchema,
  handoffThreadsRouteSchema,
} from "../../../packages/shared/handoff-threads.ts";

import { randomUUID as commandId } from "node:crypto";
import {
  commandModeSchema,
  commandAnswerSchema,
} from "../../../packages/shared/command-modes.ts";
import { CommandAsks } from "./command-asks.ts";
import { z } from "zod";
import {
  ProcessBroker,
  ProcessBrokerError,
  childEnvironment,
  type ProcessReason,
} from "./process-broker.ts";
import { ProcessLaunchRefused, launchTerminalIn } from "./process-launch.ts";
import {
  createSessionPackageGate,
  type SessionPackageGate,
} from "./session-package-gate.ts";
import { summarizePluginAccess } from "../../../packages/shared/plugin-access.ts";
import { FolderResolver } from "./repository-folders.ts";
import { WorktreeRefused, Worktrees } from "./worktrees.ts";
import { ScheduledTaskRefused } from "./scheduled-tasks.ts";
import { createApiAgentTools } from "./api-agent-tools.ts";
import {
  scheduledRunClaimSchema,
  scheduledRunEndSchema,
  scheduledTaskInputSchema,
  scheduledTaskUpdateSchema,
} from "../../../packages/shared/scheduled-tasks.ts";
import { handoffWorkFolder } from "./handoff-state.ts";
import {
  itemWorktreesRouteSchema,
  projectStartInUpdateSchema,
  worktreeCleanUpRouteSchema,
  worktreeDeleteRouteSchema,
  worktreeOpenRouteSchema,
  worktreeSettingsUpdateSchema,
  worktreeStatusRouteSchema,
  type WorktreeKeptReason,
  type WorktreeStatus,
} from "../../../packages/shared/worktrees.ts";
import { processRules } from "./process-rules.ts";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { createHash, randomUUID } from "node:crypto";
import type { Socket } from "node:net";
import { existsSync, readdirSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  agentTaskSettingFields,
  backlogSourceStatusListResponseSchema,
  backlogSourceStatusUpsertRequestSchema,
  backlogSourceStatusUpsertResponseSchema,
  pluginConnectionSaveRequestSchema,
  pluginConnectionSaveResponseSchema,
  pluginFieldValuesSchema,
  pluginActivationUpdateSchema,
  pluginSystemActivationUpdateSchema,
  unsignedPluginsActivationUpdateSchema,
  type PluginOrigin,
  pluginIdSchema,
  capabilityStartsOff,
  pluginHasCapability,
  pluginHasCodeHost,
  pluginHasCalendar,
  pluginHasTeam,
  pluginHasProjectSource,
  pluginHasSwitchableCapabilities,
  pluginHasTimeSync,
  pluginSwitchableCapabilities,
  switchableCapabilityLabels,
  switchableCapabilitySchema,
  type SwitchableCapability,
  pluginInstallResponseSchema,
  pluginUninstallResponseSchema,
  backlogItemTypesRequestSchema,
  backlogItemTypesResultSchema,
  backlogSettleStatesRequestSchema,
  backlogSettleStatesResultSchema,
  backlogSettleWriteRequestSchema,
  backlogSettleWriteResultSchema,
  backlogSearchAssigneesRequestSchema,
  backlogSearchAssigneesResultSchema,
  backlogReadDescriptionRequestSchema,
  backlogReadDescriptionResultSchema,
  backlogWriteDescriptionRequestSchema,
  backlogWriteDescriptionResultSchema,
  backlogSyncRequestSchema,
  backlogSyncResultSchema,
  backlogContextItemSchema,
  projectSourceSyncRouteRequestSchema,
  projectSourceSyncRouteResponseSchema,
  timeSyncRouteResponseSchema,
  type PluginField,
  type PluginFieldValues,
  type PluginConnectionSummary,
  type PluginManifest,
  type PluginValidationResult,
  type BacklogImportCandidate,
  type BacklogImportCandidateInput,
  type BacklogContextItem,
  type BacklogPluginSyncResult,
  type BacklogSyncRequest,
  type BacklogSourceItem,
  type BacklogSyncWorkItemUpdate,
  backlogImportCommitRequestSchema,
  backlogImportCommitResponseSchema,
  backlogImportDismissRequestSchema,
  backlogImportDismissResponseSchema,
  backlogImportListResponseSchema,
  backlogImportPushRequestSchema,
  backlogImportPushResponseSchema,
  backlogImportRestoreRequestSchema,
  backlogImportRestoreResponseSchema,
  backlogImportSelectionResponseSchema,
  backlogImportSelectionUpdateSchema,
  pluginsOverviewSchema,
  connectionSecretsRemoveRequestSchema,
  teamCreateRouteRequestSchema,
  AGENT_ACCESS_FIELD_ID,
  ALLOW_LOSSY_FIELD_ID,
  ON_PREMISES_FIELD_ID,
  SEND_NOTES_FIELD_ID,
  agentAccessAllows,
  agentAccessSchema,
  connectionAgentAccess,
  type AgentAccess,
  isSentAsContextParent,
} from "../../../packages/shared/plugins.ts";
import { sourceIdentityKey } from "../../../packages/shared/source-identity.ts";
import { timeSyncRequestSchema } from "../../../packages/shared/time-sync.ts";
import {
  codeHostOperationSchema,
  codeHostOperations,
  type CodeHostOperation,
  type CodeHostOperationRequest,
  type CodeHostOperationResult,
} from "../../../packages/shared/code-host.ts";
import {
  deckChangedLineCount,
  deckListPullRequestsOutputSchema,
  deckReviewFactsRequestSchema,
  deckReviewGuardRequestSchema,
  deckReviewHeadRequestSchema,
  DECK_LIST_PULL_REQUESTS_TOOL,
  DECK_CLIENT_DRAFT_COMMENT_TOOL,
  DECK_DRAFT_COMMENT_TOOL,
  deckClientDraftCommentOutputSchema,
  deckLineText,
  type DeckClientDraftCommentInput,
  type DeckClientDraftCommentOutput,
  type DeckProposeVerdictInput,
  deckAskRequestSchema,
  deckChatRequestSchema,
  deckDraftCommentResultSchema,
  deckCacheSettingsUpdateSchema,
  deckCloneChooseRequestSchema,
  deckCloneForgetRequestSchema,
  deckCloneSuggestionsRequestSchema,
  deckGuideRequestSchema,
  deckRegroupRequestSchema,
  deckPullRequestKey,
  deckConsentRequestSchema,
  deckConsentRevokeRequestSchema,
  deckCloneSourceSchema,
  type DeckClone,
  type DeckCloneSource,
  deckOpenRequestSchema,
  deckPreloadRequestSchema,
  deckSinceReviewRequestSchema,
  parseDeckPullRequestKey,
  repositoryName,
  type DeckCacheStorage,
  type DeckPullRequestSource,
} from "../../../packages/shared/deck.ts";
import {
  createDeckAgentReads,
  DeckReadRefused,
  type DeckReadBinding,
} from "./deck-agent-reads.ts";
import {
  createDeckChatWrites,
  DeckChatRefused,
  isChatPost,
} from "./deck-chat-writes.ts";
import {
  createDeckAsks,
  DeckAskStopped,
  DeckTurnRefused,
  NOT_HELD,
} from "./deck-asks.ts";
import {
  createDeckClones,
  DeckCloneRefused,
  type DeckCloneRepository,
  type DeckClones,
} from "./deck-clones.ts";
import {
  createDeckReviewClones,
  type DeckReviewClones,
} from "./deck-review-clones.ts";
import { createDeckGuideRuns } from "./deck-guide-runs.ts";
import { createDeckReviewGuard } from "./deck-review-guard.ts";
import {
  createDeckContentCache,
  deckCacheKeyString,
} from "./deck-content-cache.ts";
import {
  createGuideBuilds,
  createWorkerGuideRuntime,
  type DeckGuideRuntime,
} from "./deck-guide-builds.ts";
import {
  createDeckService,
  DeckBuildReplaced,
  DeckConnectionRemoved,
  DeckSinceReviewRefused,
  type DeckCodeHost,
} from "./deck-service.ts";
import {
  calendarOperationSchema,
  calendarOperations,
} from "../../../packages/shared/calendar.ts";
import {
  backlogCommentOperationAllowed,
  backlogCommentOperationSchema,
  backlogCommentOperations,
} from "../../../packages/shared/backlog-comments.ts";
import {
  backlogItemActivityRequestSchema,
  backlogItemActivityResultSchema,
} from "../../../packages/shared/backlog-activity.ts";
import {
  CREATE_ITEM_OPERATION,
  backlogCreateItemRequestSchema,
  backlogCreateItemResultSchema,
  placementRefusalOf,
} from "../../../packages/shared/backlog-create.ts";
import {
  catalog,
  type AjourCatalog,
  type FieldsOf,
} from "../../../packages/wide-events/catalog.ts";
import type { FailOptions, Unit } from "../../../packages/wide-events/index.ts";
import { teamSyncRequestSchema } from "../../../packages/shared/team-sync.ts";
import {
  projectDataShapeExportRequestSchema,
  projectDataShapeExportResponseSchema,
  projectDataShapeImportRequestSchema,
  projectDataShapeImportResponseSchema,
  projectDataShapeListResponseSchema,
  projectDataShapePluginIdSchema,
} from "../../../packages/shared/project-data-shapes.ts";
import {
  agentRunnerSettingsUpdateSchema,
  agentRunStartRequestSchema,
  agentTaskSettingsUpdateSchema,
} from "../../../packages/shared/agent-runs.ts";
import {
  agentAnswerRequestSchema,
  bridgeClaimRequestSchema,
  bridgeToolResultSchema,
  mcpClientCreateRequestSchema,
  mcpSettingsUpdateSchema,
  type AgentClientRef,
} from "../../../packages/shared/agent-tools.ts";
import { RESERVED_CONNECTION_FIELD_IDS } from "./connection-values.ts";
import {
  ConnectionPausedError,
  api4SavedConfig,
  connectionCredentials,
  connectionSecretValues,
  effectiveSecretFields,
  isEmptySecretValue,
  mergeSecretsForSave,
  pluginConnection,
  redactionFields,
  secretManifestOf,
  type SecretFieldDeclaration,
} from "./connection-credentials.ts";
import { secretAddressHoldsUserinfo } from "./broker-policy.ts";
import { handoffConnectionAddress } from "./handoff-connection-address.ts";
import {
  HandoffHooks,
  handoffHookUrl,
  hookPathId,
  MAX_HOOK_BODY_BYTES,
  type HandoffHookOptions,
} from "./handoff-hooks.ts";
import { VaultUnavailableError, type SecretVault } from "./secret-vault.ts";
import {
  BrokerRequestError,
  CredentialBroker,
  type BrokerConnection,
  type BrokerResolver,
  type BrokerTransport,
} from "./credential-broker.ts";
import {
  isPluginApi4Manifest,
  pluginNetworkFieldIds,
  type PluginApi4Manifest,
} from "../../../packages/shared/plugin-api-4.ts";
import { pluginRuntimeSettingsUpdateSchema } from "../../../packages/shared/plugin-lifecycle.ts";
import type { Sink } from "../../../packages/wide-events/sinks.ts";
import { AgentSessions } from "./agent-sessions.ts";
import {
  createApiEvents,
  watchProcessCrashes,
  type ApiEvents,
  type ApiLaunch,
} from "./events.ts";
import {
  BridgeCallError,
  McpBridge,
  type BridgeCallTurn,
  type BridgeClaim,
} from "./mcp-bridge.ts";
import { createMcpClient } from "./mcp-clients.ts";
import { handleMcpRequest, MAX_WAIT_FOR_ANSWER_MS } from "./mcp-server.ts";
import type { LocalLogReader } from "./local-log-reader.ts";
import { claudeCodeAdapter } from "./agent-runner/adapters/claude-code.ts";
import { codexAdapter } from "./agent-runner/adapters/codex.ts";
import { opencodeAdapter } from "./agent-runner/adapters/opencode.ts";
import type { AgentCliAdapter } from "./agent-runner/adapter.ts";
import { isChromeInstalled } from "./agent-runner/chrome.ts";
import {
  findExecutable,
  resolveLoginShellPath,
} from "./agent-runner/cli-path.ts";
import { browserServer } from "./agent-runner/playwright-mcp.ts";
import {
  AjourChrome,
  AjourChromeStoppedError,
  type ChromeLauncher,
} from "./agent-runner/ajour-chrome.ts";
import { BROWSER_MCP_PATH, BrowserMcp } from "./browser-mcp.ts";
import { AgentRunError, AgentRunner } from "./agent-runner/runner.ts";
import { PICK_AN_AGENT } from "./agent-runner/launch.ts";
import {
  capabilityOfMethod,
  PluginManager,
  type PluginAdmitted,
  type PluginMethod,
} from "./plugin-host.ts";
import { decideUpdateConsent, processConsentGate } from "./plugin-consent.ts";
import {
  PluginExportMissing,
  PluginOperationCancelled,
  PluginOperationRefused,
  PluginOperationFailure,
  type PluginFailureReason,
} from "./plugin-operation-lifetime.ts";
import {
  accessOffAnswer,
  accessOffMessage,
  ConnectionAccessOff,
  connectionAccessRefusal,
} from "./connection-access-gate.ts";
import {
  accessChoiceOfOperation,
  accessToStore,
  accessTurnedOff,
  connectionAccessChoicesOf,
  connectionAllowsOperation,
  ESTIMATE_PUSH_OPERATION,
  holdEstimatePushes,
  withoutHeldEstimateUpdates,
} from "../../../packages/shared/connection-access.ts";
import { ProjectDataShapePluginManager } from "./project-data-shape-host.ts";
import {
  DesktopRequiredPluginRuntime,
  type PluginRuntime,
} from "./plugin-runtime.ts";

import {
  connectionlessPluginErrorMessage,
  errorMessage,
  type ConnectionRedaction,
} from "./plugin-errors.ts";
import {
  InvalidPluginResultError,
  InvalidRequestError,
  readInput,
  RequestBodyInterrupted,
  withoutContent,
} from "./event-errors.ts";
import {
  decodeParams,
  matchRoute,
  ROUTES,
  serveWithEvent,
  type RouteContext,
  type RouteHandlers,
  type RouteId,
  type RouteParams,
  type Settlement,
} from "./routes.ts";
import {
  createWindowToken,
  holdsWindowToken,
  WINDOW_TOKEN_HEADER,
} from "./window-token.ts";
import {
  AppApiStorage,
  resolveStatePath,
  toImportCandidate,
  type OperationConnection,
  type RunnablePlugins,
  type StoredConnection,
} from "./storage.ts";
import type { PluginAccessView } from "../../../packages/shared/plugin-access-schemas.ts";

interface AppApiServerOptions {
  host?: string;
  port?: number;
  statePath?: string;
  protectedRepositoryFolders?: Readonly<Record<string, string>>;
  installedPluginDirectory?: string;
  developmentPluginDirectories?: string[];
  bundledPluginArchives?: string[];
  allowDevelopmentPlugins?: boolean;
  pluginRequestTimeoutMs?: number;
  /**
   * What runs plugin code, for both the plugin and the data-shape host. The
   * desktop app passes its sandboxed renderer runtime; while that can't
   * sandbox plugins, no plugin runs, and the overview says why. Tests pass
   * an in-process fake. The standalone API passes none and runs no plugin:
   * "Plugins need the desktop app".
   */
  pluginRuntime?: PluginRuntime;
  /**
   * Where the data shape host reads packages. By default, the development
   * plugin directories, when development plugins are allowed.
   */
  projectDataShapePluginDirectories?: string[];
  allowedOrigins?: string[];
  /**
   * The launch's window token. Every `/api` route but `/api/health` answers
   * only a request that carries it, as Electron main and vite's dev proxy add
   * it. Whoever starts the API generates it and keeps it in memory. Without
   * one, the API makes its own that nobody holds, so no caller reaches `/api`.
   */
  windowToken?: string;
  /** How long a data tool waits for the renderer. Tests shorten it. */
  mcpBridgeTimeoutMs?: number;
  /** Handoff hook limits and clock (#726). Tests shorten and move them. */
  handoffHooks?: Pick<
    HandoffHookOptions,
    "debounceMs" | "perHandoffLimit" | "globalLimit" | "windowMs" | "now"
  >;
  /**
   * Receives the API's wide events. Defaults to where AJOUR_WIDE_EVENTS sends
   * them: nowhere, or one JSON line each on stdout with `console`.
   */
  eventSink?: Sink;
  /** The launch the API runs in: its ID, the app version and the channel. */
  launch?: ApiLaunch;
  /**
   * Records the process's uncaught exceptions and unhandled rejections as
   * `app.error`, from start to stop. For a process the API owns, such as
   * the standalone API; off by default, since a host process reports its own.
   */
  reportProcessCrashes?: boolean;
  /** How long one wait_for_answer call holds. Tests shorten it. */
  mcpWaitForAnswerMs?: number;
  /**
   * What builds Deck's guides: by default a worker thread running Review
   * Deck's vendored pipeline (#782). Tests pass an in-process fake to hold
   * a build.
   */
  deckGuideRuntime?: DeckGuideRuntime;
  /** How long one guide build may run. Tests shorten it. */
  deckGuideTimeoutMs?: number;
  /**
   * The addresses Ajour clones a review's repository from (#1005): a code
   * host's HTTPS and SSH ones unless a test allows its local remote.
   */
  deckReviewCloneAddressAllowed?: (address: string) => boolean;
  /**
   * The local log file's reads, for the MCP log tools. The desktop app passes
   * main's query service; without one, as in the standalone API, MCP lists
   * no log tool.
   */
  localLogs?: LocalLogReader;
  /**
   * The PATH the agent runner finds the agent CLIs on. Defaults to the login
   * shell's PATH. Tests point it at a fake CLI.
   */
  agentCliPath?: string;
  /**
   * Where secrets live, encrypted by the operating system. The desktop app
   * passes a `FileSecretVault` with Electron's `safeStorage`; tests pass a
   * fake. Without one, as in the standalone API, the API holds no secrets:
   * it refuses secret fields, and connections that need one pause.
   */
  vault?: SecretVault;
  /**
   * The agent CLIs the runner can start. Defaults to Claude Code, Codex and
   * OpenCode. Tests replace them with the fake CLI.
   */
  agentCliAdapters?: AgentCliAdapter[];
  /** How long a pull request's conversation stays open with no turn. Tests shorten it. */
  agentConversationIdleMs?: number;
  /** How long an interrupted turn has before its process is ended. Tests shorten it. */
  agentInterruptGraceMs?: number;
  /** How long a running turn's CLI may print nothing before the turn fails. Tests shorten it. */
  agentTurnStallMs?: number;
  /** Time between SIGTERM and SIGKILL for an agent's CLI. Tests shorten it. */
  agentKillGraceMs?: number;
  /** Whether Google Chrome is installed. Tests answer it. */
  agentChromeInstalled?: () => Promise<boolean>;
  /** Starts Ajour's Chrome window (ADR 0032). Tests give a fake Chrome. */
  agentChromeLaunch?: ChromeLauncher;
  /** How long Ajour's Chrome window stays open unused. Tests shorten it. */
  agentChromeIdleMs?: number;
  /**
   * How the broker sends an API 4 plugin's requests. The desktop app passes
   * Electron's `net.request` on a session of the broker's own; tests pass a
   * fake. Without one, as in the standalone API, every request is refused:
   * plugins need the desktop app.
   */
  brokerTransport?: BrokerTransport;
  openExternal?: (url: string, declaredSchemes: string[]) => Promise<void>;
  terminal?: () => Promise<
    import("./process-launch.ts").TerminalChoice | undefined
  >;
  /**
   * Shows a folder in the operating system's file manager, for a
   * worktree's menu (#862). The desktop app passes Electron's
   * `shell.openPath`, and rejects when it fails. Without one, as in the
   * standalone API, that action is refused.
   */
  openFolder?: (folder: string) => Promise<void>;
  /** How the broker resolves a host, as its transport would. Node's `dns.lookup` by default. */
  brokerResolver?: BrokerResolver;
  /** The clock of the plugins' crash budget. Tests move it. */
  pluginClock?: () => number;
  /**
   * The clock of hand offs and of their worktrees: when a thread started
   * or changed, when a worktree was made, and what automatic clean up
   * counts its delays from (#864). Tests move it.
   */
  handoffClock?: () => number;
  /**
   * How long a stop gives running plugin operations to finish before it
   * cancels them: 5 s by default (#217).
   */
  pluginDrainMs?: number;
  /**
   * How long the broker's records for Access review gather in memory
   * between two writes of the state file: 30 s by default.
   */
  brokerActivityWindowMs?: number;
}

/** The vault file the desktop app keeps beside the state file. */
export { FileSecretVault } from "./secret-vault.ts";

/** The agent runner's stop, then the browser's, as `stopAgents` starts them. */
interface AgentsStopping {
  runner: Promise<void>;
  browser: Promise<void>;
}

interface AppApiRuntime {
  events: ApiEvents;
  /** The connections open now. */
  openSockets: Set<Socket>;
  /** The connections a stop closed, so their requests say `stopping`. */
  cutOffSockets: WeakSet<Socket>;
  port: number;
  /** Stops recording the process's crashes, when the API was asked to. */
  stopWatchingCrashes?: () => void;
  folderResolver: FolderResolver;
  deckClones: DeckClones;
  deckReviewClones: DeckReviewClones;
  /** The sweep of Deck's worktrees an earlier run left, once the API listens. */
  deckClonesSwept?: Promise<void>;
  storage: AppApiStorage;
  pluginManager: PluginManager;
  projectDataShapePluginManager: ProjectDataShapePluginManager;
  agentRunner: AgentRunner;
  /**
   * Stops the agent runner, then Ajour's Chrome window and its MCP endpoint
   * (ADR 0032) once no run or chat can reach them. The stop and the
   * server's close both call it: a second call gets the first's promises.
   */
  stopAgents: () => AgentsStopping;
  processBroker: ProcessBroker;
  /** The package each plugin with a process session has, kept between checks. */
  sessionPackages: SessionPackageGate;
  stopping: boolean;
  /** Finishes the content cache's writes under way, so a quit keeps them (#781). */
  flushDeckCache: () => Promise<void>;
  /** Removes a plugin's connections and data, and what Deck cached of them. */
  removePluginData: (pluginId: string) => Promise<void>;
  pluginDrainMs: number;
  /**
   * The requests being handled that run plugin operations: a stop lets
   * them finish within the drain.
   */
  inFlight: Set<Promise<unknown>>;
}

const appApiRuntimesByServer = new WeakMap<Server, AppApiRuntime>();
const MAX_JSON_BODY_BYTES = 16 * 1024 * 1024;
/** The refusal of an assignee search or write by a plugin without `assign`. */
const ASSIGNEES_UNSUPPORTED = "This plugin does not support assignees.";
const TITLES_UNSUPPORTED = "This plugin does not write titles.";
const LABELS_UNSUPPORTED = "This plugin does not write labels.";
const BLOCKERS_UNSUPPORTED = "This plugin does not write blocking links.";

/**
 * How far before the last full sync's watermark, in the tracker's time, a
 * changed-since check reaches, for items changed while that sync ran
 * (#1073). It also bounds how far the tracker's clock may differ from this
 * one. It stays the same between full syncs, so a plugin can answer from
 * its cache, such as GitHub's ETags.
 */
const CHANGED_SINCE_OVERLAP_MS = 5 * 60_000;

/** The last `Date` a connection's service answered with, and when (#1073). */
interface ServiceTimeSeen {
  at: number;
  serviceTime: number;
}

/**
 * A full sync's watermark in the tracker's time (#1073): its start, moved
 * by how far the tracker's clock was from this one on an answer during the
 * sync. None when no answer during the sync carried a time, or the clocks
 * differed by more than the overlap: the connection then gets full syncs.
 */
function trackerWatermarkOf(
  startedAt: number,
  seen: ServiceTimeSeen | undefined,
): number | undefined {
  if (!seen || seen.at < startedAt) return undefined;
  const skew = seen.serviceTime - seen.at;
  return Math.abs(skew) <= CHANGED_SINCE_OVERLAP_MS
    ? startedAt + skew
    : undefined;
}

/**
 * What an auto sync commits: the candidates the plugin leaves checked, and
 * never their parent (ADR 0037). A parent joins the backlog only as a
 * candidate of its own.
 */
function collectAutoSyncItems(
  items: BacklogImportCandidateInput[],
): BacklogImportCandidate[] {
  const pushedAt = Date.now();
  return items
    .filter((item) => item.selected !== false)
    .map((item) =>
      toImportCandidate(item, {
        id: `connector_${randomUUID()}`,
        selected: true,
        pushedAt: item.pushedAt ?? pushedAt,
      }),
    );
}

/**
 * The manifest a plugin call ran with. An update can land while a request
 * waits, so the plugin host hands over, at admission, the manifest of the
 * package it runs, and the call's error and result are redacted with that
 * package's secret fields. Until then no plugin code has run, and the
 * manifest the route read stands in. `secrets`, the fields the vault holds
 * for the call's connection, stay secret whatever the manifest says: the
 * admission gives the host those fields too, for the call's own event.
 */
function admittedCall(
  manifest: PluginManifest,
  secrets?: StoredConnection["secrets"],
) {
  const call = {
    manifest,
    admit: (admitted: PluginManifest): PluginAdmitted => {
      call.manifest = admitted;
      return redactionFields(admitted.connectionFields, secrets);
    },
    /** The credentials of `configs`, with the admitted package's secret fields. */
    credentials: (...configs: (PluginFieldValues | undefined)[]) =>
      connectionCredentials(
        redactionFields(call.manifest.connectionFields, secrets),
        ...configs,
      ),
  };
  return call;
}

/**
 * A sync's field updates with the connection's secrets redacted from each
 * message the plugin wrote, through one `redaction` for the whole sync. The
 * web stores a message as the field's sync error and shows it.
 */
function redactFieldUpdateMessages(
  updates: BacklogSyncWorkItemUpdate[],
  redaction: ConnectionRedaction,
): BacklogSyncWorkItemUpdate[] {
  return updates.map((update) => ({
    ...update,
    fields: Object.fromEntries(
      Object.entries(update.fields).map(([field, value]) => [
        field,
        value?.message === undefined
          ? value
          : { ...value, message: redaction.text(value.message) },
      ]),
    ) as BacklogSyncWorkItemUpdate["fields"],
  }));
}

/**
 * A plugin with `connector.assign` leaves `assignee` out for an unassigned
 * item, which Ajour records as null. An item from any other plugin carries
 * none, so Ajour never takes a guess for the plugin's id (ADR 0017).
 */
function withAssignees(
  plugin: PluginManifest,
  items: BacklogImportCandidateInput[],
): BacklogImportCandidateInput[] {
  const assigns = Boolean(plugin.capabilities.connector?.assign);
  return items.map(({ assignee, otherAssignees, ...item }) =>
    assigns
      ? {
          ...item,
          assignee: assignee ?? null,
          otherAssignees: assignee ? (otherAssignees ?? []) : [],
        }
      : item,
  );
}

/**
 * A plugin with `connector.labels` leaves `labels` out of an item without
 * any, which Ajour records as an empty list. Any other plugin's items carry
 * none, so a rule on labels never reads a source that can't say.
 */
function withLabels(
  plugin: PluginManifest,
  items: BacklogImportCandidateInput[],
): BacklogImportCandidateInput[] {
  const sendsLabels = plugin.capabilities.connector?.labels !== undefined;
  return items.map(({ labels, ...item }) =>
    sendsLabels ? { ...item, labels: labels ?? [] } : item,
  );
}

/**
 * Blocking links come only from a plugin with `connector.blockers`, as sent:
 * an item without `blockedBy` is one whose links the plugin didn't read, so
 * the web keeps what it has. Any other plugin's links are dropped.
 */
function withBlockers(
  plugin: PluginManifest,
  items: BacklogImportCandidateInput[],
): BacklogImportCandidateInput[] {
  if (plugin.capabilities.connector?.blockers !== undefined) return items;
  return items.map(({ blockedBy: _dropped, ...item }) => item);
}

/**
 * The fields a source item keeps of a candidate or a context item: the
 * context item schema's, so a field added there comes along.
 */
function sourceItemFields(item: BacklogContextItem): BacklogContextItem {
  return backlogContextItemSchema.parse(item);
}

/**
 * Splits a sync's answer into the candidates, which Ajour may stage, commit
 * or archive as done, and the source items the web keeps: every candidate
 * and context item, one per identity, the candidate winning. A candidate
 * marked not selectable is how an older plugin sends a context parent, so
 * it is read as a context item (#362), keeping its own source and
 * connection. A candidate of another connection is never a source item of
 * this one. Context items never reach done handling, the source states or
 * staging.
 */
function readSyncedItems(
  pluginId: string,
  connectionId: string,
  fetched: Pick<BacklogPluginSyncResult, "items" | "contextItems">,
  scope: { partial: boolean },
) {
  const candidates = fetched.items.filter(
    (item) => !isSentAsContextParent(item),
  );
  const sourceItems = new Map<string, BacklogSourceItem>();
  const add = (item: BacklogSourceItem) => {
    const key = sourceIdentityKey(item);
    if (!sourceItems.has(key)) sourceItems.set(key, item);
  };
  const ownCandidates = [
    ...candidates,
    ...fetched.items.filter(isSentAsContextParent),
  ].filter(
    (item) => item.source === pluginId && item.connectionId === connectionId,
  );
  for (const item of ownCandidates)
    add({
      source: item.source,
      connectionId: item.connectionId,
      ...sourceItemFields(item),
    });
  for (const item of fetched.contextItems)
    add({ source: pluginId, connectionId, ...sourceItemFields(item) });
  const candidateKeys = new Set(candidates.map(sourceIdentityKey));
  return {
    candidates,
    sourceItems: [...sourceItems.values()],
    /**
     * The source items that are not candidates: the context items. Only a
     * full sync's answer tells them apart. A one-item refresh and a
     * changed-since check (#1073) leave other candidates out, such as an
     * unchanged parent a changed child names as context, so they name none.
     */
    contextSourceIds: scope.partial
      ? []
      : [...sourceItems.values()]
          .filter((item) => !candidateKeys.has(sourceIdentityKey(item)))
          .map((item) => item.sourceId),
  };
}

/**
 * Whether a failed create may have made the item (#1091). "no" when the
 * create never reached the plugin's code (the host or the connection's
 * access refused it before the plugin started), or when the plugin threw a
 * plain error, which its contract keeps for a create that made nothing.
 * "unknown" when the plugin's error says `mayHaveStarted` (the hint a
 * hand-off start uses too), and for a timeout, a crash, a cancel (such as
 * access turned off while the create ran) or a result Ajour can't read.
 */
function createdBy(error: unknown): "no" | "unknown" {
  if (
    error instanceof PluginOperationRefused ||
    error instanceof ConnectionAccessOff
  ) {
    return "no";
  }
  if (
    error instanceof PluginOperationFailure &&
    error.reason === "plugin_error"
  ) {
    const hint = error.handoffRefusal;
    return hint && "mayHaveStarted" in hint ? "unknown" : "no";
  }
  return "unknown";
}

/**
 * What a sync asks the plugin for: one item or several named ones, the
 * changes since a time, or the whole scope. Spec trees (ADR 0036) go with a full sync or a refresh to
 * a plugin that fetches them, never with a check: a check lists only the
 * user's changed items and archives nothing, so it can't remove a tree.
 */
function syncOptionsOf(
  plugin: PluginManifest,
  payload: BacklogSyncRequest,
  changedSince: string | undefined,
) {
  if (changedSince) return { changedSince };
  const specTrees = plugin.capabilities.connector?.specTrees
    ? payload.specTrees
    : undefined;
  const sourceIds =
    payload.sourceIds ?? (payload.sourceId ? [payload.sourceId] : undefined);
  if (sourceIds) return { sourceIds, ...(specTrees && { specTrees }) };
  return specTrees && { specTrees };
}

/** Done items go back as `doneItems` so Ajour archives them, never to review. */
function splitDoneItems(items: BacklogImportCandidateInput[]) {
  return {
    openItems: items.filter((item) => !item.stateDone),
    doneItems: items
      .filter((item) => item.stateDone)
      .map((item) => ({
        source: item.source,
        connectionId: item.connectionId,
        sourceId: item.sourceId,
        state: item.state,
        ...(item.assignee !== undefined ? { assignee: item.assignee } : {}),
        ...(item.otherAssignees !== undefined
          ? { otherAssignees: item.otherAssignees }
          : {}),
        ...(item.labels !== undefined ? { labels: item.labels } : {}),
        ...(item.description ? { description: item.description } : {}),
      })),
  };
}

function collectSourceStatuses(items: BacklogImportCandidateInput[]) {
  return items
    .filter((item): item is BacklogImportCandidateInput & { state: string } =>
      Boolean(item.state?.trim()),
    )
    .map((item) => ({
      source: item.source,
      connectionId: item.connectionId,
      connectionLabel: item.connectionLabel,
      tenantLabel: item.tenantLabel,
      label: item.state.trim(),
    }));
}

function writeJson(
  response: ServerResponse,
  statusCode: number,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
) {
  const headers = {
    // The renderer sends `traceparent` on every call, so its request events
    // join the renderer's trace. The window token is added by Electron main
    // or the dev proxy.
    "Access-Control-Allow-Headers": `Content-Type, ${WINDOW_TOKEN_HEADER}, traceparent`,
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    ...extraHeaders,
  };

  if (body === undefined) {
    response.writeHead(statusCode, headers);
    response.end();
    return;
  }

  const payload = JSON.stringify(body);
  response.writeHead(statusCode, {
    ...headers,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  response.end(payload);
}

function isAllowedRequestOrigin(
  origin: string,
  allowedOrigins: ReadonlySet<string>,
) {
  return allowedOrigins.has(origin);
}

function configuredAllowedOrigins() {
  return (process.env.AJOUR_APP_API_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function isAllowedRequestHost(hostHeader: string) {
  try {
    const hostname = new URL(`http://${hostHeader}`).hostname;
    return (
      hostname === "127.0.0.1" ||
      hostname === "localhost" ||
      hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

/**
 * Reads a hook post's body and drops it, never parsing it. Reading stops
 * past `MAX_HOOK_BODY_BYTES`, and at a client that hung up.
 */
async function drainHookBody(
  request: IncomingMessage,
): Promise<"read" | "too_large" | "closed"> {
  const declared = Number(request.headers["content-length"]);
  if (Number.isFinite(declared) && declared > MAX_HOOK_BODY_BYTES)
    return "too_large";
  let totalBytes = 0;
  try {
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      totalBytes += Buffer.isBuffer(chunk)
        ? chunk.byteLength
        : Buffer.byteLength(chunk as string);
      if (totalBytes > MAX_HOOK_BODY_BYTES) return "too_large";
    }
  } catch {
    return "closed";
  }
  return "read";
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  // Leaving the loop early must not destroy the request: a body over the
  // limit still gets its answer, before the connection closes.
  try {
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buffer.byteLength;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        throw new InvalidRequestError(new BodyTooLargeError());
      }
      chunks.push(buffer);
    }
  } catch (error) {
    if (error instanceof InvalidRequestError) throw error;
    // The body stream itself failed, such as when its client hung up.
    throw new RequestBodyInterrupted(error);
  }

  if (chunks.length === 0) {
    return undefined;
  }

  const rawBody = Buffer.concat(chunks).toString("utf8").trim();
  if (!rawBody) {
    return undefined;
  }

  try {
    return JSON.parse(rawBody);
  } catch {
    // The parser's message can quote the body, which may hold the user's
    // text, so it never travels on.
    throw new InvalidRequestError(new InvalidJsonError());
  }
}

/** How long a connection that sent too large a body stays open after its answer. */
const BODY_TOO_LARGE_GRACE_MS = 1_000;

/** A JSON body over the limit. Ajour stops reading it and closes the connection. */
class BodyTooLargeError extends Error {
  readonly code = "body_too_large";

  constructor() {
    super(`JSON request body exceeds ${MAX_JSON_BODY_BYTES} bytes.`);
    this.name = "BodyTooLargeError";
  }
}

/**
 * Answers a request Ajour couldn't read with a 400. A body over the limit
 * isn't read further: the answer says the connection closes, and it closes
 * once the answer is out, so a client that keeps sending stops at once.
 */
function writeInvalidRequest(
  request: IncomingMessage,
  response: ServerResponse,
  error: InvalidRequestError,
) {
  if (!(error.cause instanceof BodyTooLargeError)) {
    writeJson(response, 400, { error: errorMessage(error) });
    return;
  }
  request.pause();
  const socket = request.socket;
  if (socket) {
    // The connection closes within the grace period of the limit being
    // crossed, whether or not the answer could go out: it may wait behind
    // another response on the same connection, such as the bridge stream.
    const deadline = setTimeout(
      () => socket.destroy(),
      BODY_TOO_LARGE_GRACE_MS,
    );
    deadline.unref();
    socket.once("close", () => clearTimeout(deadline));
    // Node closes a `Connection: close` socket as soon as the answer is
    // out. With the client's bytes still arriving, that close would reset
    // the connection and could drop the answer, so it ends the connection
    // instead and drops what still arrives until the deadline.
    socket.destroySoon = () => {
      socket.end();
      request.resume();
    };
  }
  writeJson(
    response,
    400,
    { error: errorMessage(error) },
    { Connection: "close" },
  );
}

/**
 * Answers a scheduled task route with what `answer` gives, or with the
 * refusal it threw (`ScheduledTaskRefused`), its status and reason.
 */
async function answerScheduledTask(
  response: ServerResponse,
  unit: Pick<
    Unit<
      AjourCatalog,
      | "scheduled_task.add"
      | "scheduled_task.update"
      | "scheduled_task.remove"
      | "scheduled_task.claim"
      | "scheduled_task.end"
      | "scheduled_task.undo"
    >,
    "refuse"
  >,
  answer: () => Promise<{ status: number; body: unknown }>,
) {
  try {
    const { status, body } = await answer();
    writeJson(response, status, body);
  } catch (error) {
    if (!(error instanceof ScheduledTaskRefused)) throw error;
    unit.refuse(error.reason);
    writeJson(response, error.status, { error: error.message });
  }
}

/** Reads a JSON body and checks it against the route's schema. */
async function readRequest<Value>(
  request: IncomingMessage,
  schema: { parse(value: unknown): Value },
): Promise<Value> {
  const body = await readJsonBody(request);
  return readInput(() => schema.parse(body));
}

/** A request body that isn't JSON. Its message is fixed, whatever the body held. */
class InvalidJsonError extends SyntaxError {
  readonly code = "invalid_json";

  constructor() {
    super("The request body is not valid JSON.");
    this.name = "SyntaxError";
  }
}

/**
 * The request's URL. A request line Node accepted can still fail to parse,
 * such as `//`, and then the request reaches no route.
 */
function requestUrlOf(request: IncomingMessage) {
  try {
    return new URL(request.url ?? "/", "http://127.0.0.1");
  } catch {
    return new URL("http://127.0.0.1/");
  }
}

/**
 * Records a failed plugin call on its route's event with the reason its
 * plugin operation ended with, so a request and its operation say the same:
 * a refusal or a cancellation, a timeout, a result that broke its contract
 * by its type and code, or the plugin's error scrubbed of the connection's
 * secrets. Every event a route that runs a plugin operation emits lists
 * these reasons in the catalog, or this fails to compile.
 */
/** Why a handoff didn't open, in the words of the setting that decides it. */
function handoffOpenRefusal(reason: ProcessReason) {
  switch (reason) {
    case "plugin_off":
      return "Turn the plugin on in Settings › Plugins to open its threads.";
    case "needs_consent":
      return "Review the plugin's access in Settings › Plugins first.";
    case "unsigned_processes_off":
      return "Unsigned plugins can't start processes. Turn that on in Settings › Plugins.";
    case "process_acceptance_required":
    case "package_unverified":
      return "Accept this plugin's processes in Settings › Plugins first.";
    case "undeclared":
      return "The plugin didn't declare this link.";
    case "executable_missing":
      return "The tool isn't installed on this computer.";
    case "folder_refused":
      return "This repository folder is no longer available.";
    case "user_denied":
    case "ask_timeout":
      return "The command was denied.";
    case "rate_limit":
      return "Too many links opened. Try again in a minute.";
    default:
      return "Couldn't open the thread.";
  }
}

/**
 * Answers a request about one worktree that the worktrees module refused
 * (#862). The refusal's message is Ajour's own and holds nothing git wrote,
 * so it goes to the window. The event gets the reason only.
 */
function answerWorktreeRefusal(
  unit: {
    refuse(
      reason:
        | "worktree_not_found"
        | "folder_unavailable"
        | "folder_changed"
        | "git_missing"
        | "not_repository"
        | "branch_in_use"
        | "worktree_present"
        | "worktree_changed",
    ): unknown;
    fail(
      error: unknown,
      options?: FailOptions<"timeout" | "git_failed">,
    ): unknown;
  },
  response: ServerResponse,
  error: unknown,
) {
  if (!(error instanceof WorktreeRefused)) throw error;
  switch (error.reason) {
    case "worktree_not_found":
    case "folder_unavailable":
    case "folder_changed":
    case "git_missing":
    case "not_repository":
    case "branch_in_use":
    case "worktree_present":
    case "worktree_changed":
      unit.refuse(error.reason);
      break;
    case "timeout":
      unit.fail(new Error("timeout"), {
        outcome: "timeout",
        reason: "timeout",
      });
      break;
    default:
      unit.fail(new Error("git_failed"), { reason: "git_failed" });
  }
  writeJson(response, error.reason === "worktree_not_found" ? 404 : 409, {
    error: error.message,
    // The window reads the delete's preview again (#857).
    ...(error.reason === "worktree_changed" ? { changed: true } : {}),
  });
}

function recordPluginFailure(
  unit: {
    refuse(reason?: PluginFailureReason): unknown;
    cancel(reason?: PluginFailureReason): unknown;
    fail(error: unknown, options?: FailOptions<PluginFailureReason>): unknown;
    count(counter: "secrets_rejected_mark_failed"): unknown;
  },
  error: unknown,
  secrets?: readonly string[],
) {
  if (error instanceof PluginOperationRefused) {
    unit.refuse(error.reason);
  } else if (error instanceof PluginOperationCancelled) {
    unit.cancel(error.reason);
  } else if (error instanceof PluginOperationFailure) {
    unit.fail(error, {
      ...(error.reason === "timeout" ? { outcome: "timeout" } : {}),
      reason: error.reason,
      ...(secrets ? { secrets } : {}),
    });
  } else if (error instanceof InvalidPluginResultError) {
    unit.fail(withoutContent(error), { reason: "invalid_result" });
  } else {
    unit.fail(withoutContent(error), secrets ? { secrets } : {});
  }
}

/**
 * A code host request's catalog fields: counts, a review's verdict and a
 * merge's method. Never a repository, a number, a path or a body.
 */
function codeHostRequestFields(
  request: CodeHostOperationRequest<CodeHostOperation>,
): FieldsOf<
  AjourCatalog,
  "pull_request.sync" | "pull_request.submit_review" | "pull_request.merge"
> {
  if ("tracked" in request) {
    return { pull_request: { tracked_count: request.tracked.length } };
  }
  if ("verdict" in request) {
    return {
      pull_request: {
        verdict: request.verdict,
        comment_count: request.comments.length,
      },
    };
  }
  if ("method" in request) {
    return { pull_request: { merge_method: request.method } };
  }
  return {};
}

/** A code host result's catalog fields: how many pull requests, files, threads, checks, tickets or versions. */
function codeHostResultFields(
  result: CodeHostOperationResult<CodeHostOperation>,
): FieldsOf<
  AjourCatalog,
  | "pull_request.sync"
  | "pull_request.load"
  | "pull_request.load_conversation"
  | "pull_request.load_checks"
  | "pull_request.load_tickets"
  | "pull_request.load_versions"
> {
  if ("pullRequests" in result && "viewer" in result) {
    return { pull_request: { received_count: result.pullRequests.length } };
  }
  if ("files" in result && "headSha" in result) {
    return { pull_request: { file_count: result.files.length } };
  }
  if ("threads" in result && "timeline" in result) {
    return { pull_request: { thread_count: result.threads.length } };
  }
  if ("checks" in result && Array.isArray(result.checks)) {
    return { pull_request: { check_count: result.checks.length } };
  }
  if ("tickets" in result) {
    return { pull_request: { ticket_count: result.tickets.length } };
  }
  if ("versions" in result) {
    return { pull_request: { version_count: result.versions.length } };
  }
  return {};
}

function parseBooleanValue(value: unknown, fieldId: string) {
  if (typeof value === "boolean") {
    return value;
  }

  throw new Error(`Plugin field "${fieldId}" must be a boolean.`);
}

function parseRequiredStringValue(value: unknown, fieldId: string) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Plugin field "${fieldId}" is required.`);
  }

  return value.trim();
}

function parseAutoSyncIntervalValue(value: unknown) {
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 1440
  ) {
    return value;
  }

  throw new Error(
    'Plugin field "autoSyncIntervalMinutes" must be an integer between 1 and 1440.',
  );
}

function parseConnectionValues(values: PluginFieldValues) {
  const parsedValues = pluginFieldValuesSchema.parse(values);
  const label = parseRequiredStringValue(parsedValues.label, "label");
  const tenantLabel = parseRequiredStringValue(
    parsedValues.tenantLabel,
    "tenantLabel",
  );
  const autoSync = parseBooleanValue(
    parsedValues.autoSync ?? false,
    "autoSync",
  );
  const autoSyncIntervalMinutes = parseAutoSyncIntervalValue(
    parsedValues.autoSyncIntervalMinutes ?? 15,
  );
  const pullRequestAutoSync =
    parsedValues.pullRequestAutoSync === undefined
      ? undefined
      : parseBooleanValue(
          parsedValues.pullRequestAutoSync,
          "pullRequestAutoSync",
        );
  const agentAccess = parseAgentAccessValue(
    parsedValues[AGENT_ACCESS_FIELD_ID],
  );
  // Undefined keeps the saved value.
  const allowLossyConversion =
    parsedValues[ALLOW_LOSSY_FIELD_ID] === undefined
      ? undefined
      : parseBooleanValue(
          parsedValues[ALLOW_LOSSY_FIELD_ID],
          ALLOW_LOSSY_FIELD_ID,
        );
  // Undefined keeps the saved value.
  const sendNotes =
    parsedValues[SEND_NOTES_FIELD_ID] === undefined
      ? undefined
      : parseBooleanValue(
          parsedValues[SEND_NOTES_FIELD_ID],
          SEND_NOTES_FIELD_ID,
        );

  // Undefined keeps the saved value.
  const onPremises =
    parsedValues[ON_PREMISES_FIELD_ID] === undefined
      ? undefined
      : parseBooleanValue(
          parsedValues[ON_PREMISES_FIELD_ID],
          ON_PREMISES_FIELD_ID,
        );

  const config = Object.fromEntries(
    Object.entries(parsedValues).filter(
      ([key]) => !RESERVED_CONNECTION_FIELD_IDS.has(key),
    ),
  );

  return {
    label,
    tenantLabel,
    autoSync,
    autoSyncIntervalMinutes,
    pullRequestAutoSync,
    agentAccess,
    allowLossyConversion,
    sendNotes,
    onPremises,
    config,
  };
}

/** The plugin's config without the fields Ajour owns, which it never received. */
function withoutReservedFields(config: PluginFieldValues): PluginFieldValues {
  return Object.fromEntries(
    Object.entries(config).filter(
      ([key]) => !RESERVED_CONNECTION_FIELD_IDS.has(key),
    ),
  );
}

/** Undefined keeps the saved value; a connection never saved with it has None. */
function parseAgentAccessValue(value: unknown): AgentAccess | undefined {
  if (value === undefined) return undefined;
  const parsed = agentAccessSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new Error(
    'Plugin field "agentAccess" must be "none", "read" or "readWrite".',
  );
}

function isHttpUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Keeps only the values for the task's declared settings fields and checks
 * each against its field. A required field may be saved empty: the runner
 * blocks a run until it is filled. Returns the error message when a value is bad.
 */
function parseAgentTaskValues(
  fields: readonly PluginField[],
  values: PluginFieldValues,
): { values: PluginFieldValues } | { error: string } {
  const kept: PluginFieldValues = {};
  for (const field of fields) {
    if (!Object.hasOwn(values, field.id)) continue;
    const value = values[field.id]!;
    if (field.type === "url" && value !== "") {
      if (!isHttpUrl(value)) {
        return { error: `${field.label} must be an http or https URL.` };
      }
    }
    kept[field.id] = value;
  }
  return { values: kept };
}

/**
 * Whether the plugin may run now: one answer for a call and for the list of
 * plugins the runtime keeps ready, so neither runs a plugin the other would
 * refuse. The check is the storage's: the plugin can run, the plugin system
 * and the plugin are on, it reaches no more than the user allowed (a plugin
 * held for consent stays off), and unsigned plugins are not deactivated
 * for it. Anything else that gates a plugin joins this check.
 */
function pluginMayRun(
  storage: AppApiStorage,
  pluginId: string,
  runnable: RunnablePlugins,
): Promise<boolean> {
  return storage.isPluginEnabled(pluginId, runnable);
}

/**
 * Why a capability cannot run now, and the reason its events record: the
 * plugin system or the plugin is off, the plugin reaches more than the user
 * allowed, or the user turned the capability off. Without a capability, as
 * for validating a connection, only the plugin itself is checked. Undefined
 * when it can run.
 */
async function inactiveCapability(
  storage: AppApiStorage,
  pluginId: string,
  capability: SwitchableCapability | undefined,
  runnable: RunnablePlugins,
  action: string,
): Promise<
  | {
      message: string;
      reason: "system_off" | "plugin_off" | "needs_consent" | "capability_off";
    }
  | undefined
> {
  if (!(await pluginMayRun(storage, pluginId, runnable))) {
    if (!(await storage.getPluginSystemEnabled())) {
      return {
        message: `Enable the plugin system before ${action}.`,
        reason: "system_off",
      };
    }
    // Unsigned plugins are deactivated: allowing access or switching it on
    // doesn't help until that is turned off.
    if (await storage.pluginBlockedAsUnsigned(pluginId)) {
      return {
        message: `Unsigned plugins are deactivated. Turn that off before ${action}.`,
        reason: "plugin_off",
      };
    }
    // The user turned it on, and an update since then reaches more.
    if (await storage.pluginNeedsConsent(pluginId, runnable)) {
      return {
        message: "Allow the new access first.",
        reason: "needs_consent",
      };
    }
    return {
      message: `Activate this plugin before ${action}.`,
      reason: "plugin_off",
    };
  }
  if (
    capability &&
    !(await storage.isPluginCapabilityEnabled(pluginId, capability, runnable))
  ) {
    return {
      message: `Turn on ${switchableCapabilityLabels[capability].toLowerCase()} for this plugin before ${action}.`,
      reason: "capability_off",
    };
  }
  return undefined;
}

/**
 * A plugin's own saved connection as the broker sends with it: its config
 * with the secrets the vault holds, read for this one request, and the
 * values to scrub. Undefined when the plugin has no connection with this id.
 * The broker applies the manifest's on-premises and access rules to it.
 */
async function brokerConnection(
  storage: AppApiStorage,
  pluginId: string,
  connectionId: string,
  manifest: PluginApi4Manifest,
): Promise<BrokerConnection | undefined> {
  let connection: StoredConnection | null;
  try {
    connection = await storage.connectionForBroker(
      pluginId,
      connectionId,
      secretManifestOf(manifest),
    );
  } catch (error) {
    if (error instanceof ConnectionPausedError) {
      throw new BrokerRequestError(
        "refused",
        "secret_unavailable",
        error.message,
      );
    }
    throw error;
  }
  if (!connection) return undefined;
  return {
    id: connection.id,
    values: connection.config,
    secrets: connectionCredentials(
      redactionFields(manifest.connectionFields, connection.secrets),
      connection.config,
    ).secrets,
    // The broker counts it only while the manifest allows it.
    onPremises: connection.onPremises === true,
    access: connection.access ?? [],
  };
}

/**
 * The credentials a failed call's error and messages are scrubbed with: the
 * secret values of the saved connection, read from the vault now, and the
 * ones in `configs`. Two layers keep a secret out of a plugin's words. The
 * broker scrubs what a service sends back, before the plugin sees it. This is
 * the host's own layer, for a plugin that put a secret in its error or a
 * message anyway, such as one handed the token by something other than the
 * broker. An operation's connection holds no secret (only the broker reads
 * them), so they are read here, for this one scrub, and let go with the
 * result. They are never stored, logged or put on an event except through
 * the scrubber. A vault that can't be read adds none: the broker's layer
 * still holds.
 */
async function scrubbingCredentials(
  storage: AppApiStorage,
  call: ReturnType<typeof admittedCall>,
  connection: { pluginId: string; id: string },
  ...configs: (PluginFieldValues | undefined)[]
) {
  let saved: PluginFieldValues | undefined;
  try {
    saved = (
      await storage.readConnectionSecrets(
        connection.pluginId,
        connection.id,
        secretManifestOf(call.manifest),
      )
    )?.connection.config;
  } catch {
    saved = undefined;
  }
  return call.credentials(...configs, saved);
}

/**
 * Records a failed plugin call on the request's event, and returns the
 * connection's credentials for the message the user sees. A 401 means the
 * service refused the connection's saved secrets: they are marked rejected,
 * which pauses the connection until the user replaces them. Only a 401
 * counts, and only when the failure carries it. A plugin error is a
 * message, so an API 3 plugin is detected only when its error names the
 * status (`PluginRunOutcome`); the broker will report every 401 it sees.
 * A secret saved after the call read its secrets isn't marked, since the
 * service refused an older one.
 * If marking fails, the failure is counted on the event and the call still ends
 * with the plugin's error.
 */
async function failedCall(
  storage: AppApiStorage,
  unit: Parameters<typeof recordPluginFailure>[0],
  error: unknown,
  call: ReturnType<typeof admittedCall>,
  connection: OperationConnection,
) {
  const credentials = await scrubbingCredentials(
    storage,
    call,
    connection,
    connection.config,
  );
  recordPluginFailure(unit, error, credentials.secrets);
  if (error instanceof PluginOperationFailure && error.httpStatus === 401) {
    // The plugin's answer and the connection's error matter more than the mark.
    try {
      await storage.markSecretsRejected(connection.pluginId, connection.id, {
        readAt: connection.secretsReadAt,
      });
    } catch {
      unit.count("secrets_rejected_mark_failed");
    }
  }
  return credentials;
}

/** The secret fields a form gave a value, which replaces the saved one. */
function givenSecrets(
  fields: readonly SecretFieldDeclaration[],
  submitted: PluginFieldValues,
) {
  return fields
    .filter((field) => field.secret && !isEmptySecretValue(submitted[field.id]))
    .map((field) => field.id);
}

/** Every installed plugin's secret fields, runnable or not, such as an API 3 package. */
async function installedSecretManifests(pluginManager: PluginManager) {
  const { plugins, unavailable } = await pluginManager.inspectPlugins();
  return [...plugins, ...unavailable.map((plugin) => plugin.manifest)].map(
    secretManifestOf,
  );
}

/** The plugins overview. `unit`, the overview's own request, gets its counts. */
async function getOverview(
  storage: AppApiStorage,
  pluginManager: PluginManager,
  unit?: Unit<AjourCatalog, "plugin.list">,
) {
  const startedAt = Date.now();
  const { plugins, unavailable, access, packages } =
    await pluginManager.inspectPlugins();
  unit?.set({
    plugin_list: {
      plugin_count: plugins.length,
      unavailable_count: unavailable.length,
      discovery_ms: Date.now() - startedAt,
    },
  });
  // A plugin back since its connections were sealed is split here, before
  // its form shows their settings.
  await storage.settleSecrets(
    [...plugins, ...unavailable.map((plugin) => plugin.manifest)].map(
      secretManifestOf,
    ),
  );
  const listed = await storage.getPluginsOverview(plugins, unavailable, access);
  const processGates = new Map(
    await Promise.all(
      plugins
        .filter((p) => isPluginApi4Manifest(p) && p.processes)
        .map(async (plugin) => {
          const identity = await pluginManager.processPackage(
            plugin.id,
            packages.get(plugin.id),
          );
          return [
            plugin.id,
            identity.packageVerificationFailed
              ? {
                  required: true,
                  accepted: false,
                  packageKey: "",
                  reason: "package_unverified" as const,
                }
              : await storage.getPluginProcessGate(
                  plugin.id,
                  identity.packageKey,
                  identity.development,
                ),
          ] as const;
        }),
    ),
  );
  const overview = {
    ...listed,
    connectionGroups: listed.connectionGroups.map((group) => {
      const suspended = pluginManager.suspension(group.plugin.id);
      const processGate = processGates.get(group.plugin.id);
      return {
        ...group,
        ...(suspended ? { suspended } : {}),
        ...(processGate ? { processGate } : {}),
      };
    }),
  };
  const sandbox = pluginManager.sandboxStatus();
  return pluginsOverviewSchema.parse(
    // Without a sandbox no plugin runs, so none counts as on and their
    // automatic syncs pause; their connections and data stay.
    sandbox?.state === "off"
      ? {
          ...overview,
          sandbox,
          connectionGroups: overview.connectionGroups.map((group) => ({
            ...group,
            enabled: false,
          })),
        }
      : { ...overview, ...(sandbox ? { sandbox } : {}) },
  );
}

/**
 * The installed plugin with `pluginId`, if any, and every installed plugin's
 * id. When the plugin is installed but can't run, such as one built for
 * another plugin API, `unavailableReason` says why.
 */
async function findPlugin(pluginManager: PluginManager, pluginId: string) {
  const { plugins, unavailable, access } = await pluginManager.inspectPlugins();
  return {
    plugin: plugins.find((candidate) => candidate.id === pluginId),
    runnable: runnablePlugins(plugins, access),
    unavailableReason: unavailable.find(
      (candidate) => candidate.manifest.id === pluginId,
    )?.reason,
  };
}

/**
 * Ends a request for a plugin whose package is installed but can't run, such
 * as one built for an older plugin API, with the reason, in the one status
 * every route gives it. Returns whether it did.
 */
function refuseUnavailablePlugin(
  response: ServerResponse,
  unit: { refuse(reason: "not_supported"): void },
  unavailableReason: string | undefined,
) {
  if (unavailableReason === undefined) return false;
  unit.refuse("not_supported");
  writeJson(response, 409, { error: unavailableReason });
  return true;
}

/**
 * What a route says when the plugin is older than what Deck asks of it:
 * every code host the official plugins serve offers it at their current
 * version, so the user's way forward is an update. The page links Settings
 * › Plugins beside it.
 */
function pluginUpdateMessage(displayName: string, what: string) {
  return `Update the ${displayName} plugin in Settings › Plugins to ${what}.`;
}

/** What an older plugin can't do yet, by code host operation, as a route says it. */
const outdatedPluginWhat: Partial<Record<CodeHostOperation, string>> = {
  getPullRequestConversation: "see a pull request's conversation in Deck",
  getChecks: "see a pull request's checks in Deck",
  getPullRequestVersions: "see a pull request's versions in Deck",
  getLinkedTickets: "see a pull request's linked tickets in Deck",
  deleteComment: "delete comments from Deck",
};

/** The plugins that can run, each with what it reaches now. */
function runnablePlugins(
  plugins: readonly PluginManifest[],
  access: ReadonlyMap<string, PluginAccessView>,
): RunnablePlugins {
  return new Map(
    plugins.map(
      (plugin) => [plugin.id, access.get(plugin.id)?.summary] as const,
    ),
  );
}

async function findConnectionSummary(
  storage: AppApiStorage,
  pluginManager: PluginManager,
  pluginId: string,
  connectionId: string,
) {
  const overview = await getOverview(storage, pluginManager);
  const summary = overview.connectionGroups
    .flatMap((group) => group.connections)
    .find(
      (connection) =>
        connection.pluginId === pluginId && connection.id === connectionId,
    );

  if (!summary) {
    throw new Error(`Plugin connection "${connectionId}" not found.`);
  }

  return {
    overview,
    summary,
  };
}

function defaultInstalledPluginDirectory(statePath?: string) {
  return statePath
    ? path.join(path.dirname(statePath), "plugins")
    : path.join(os.homedir(), ".ajour", "plugins");
}

function defaultDevelopmentPluginDirectories() {
  const configuredDirectories = process.env.AJOUR_DEV_PLUGIN_DIRS?.split(
    path.delimiter,
  )
    .map((directory) => directory.trim())
    .filter(Boolean);
  if (configuredDirectories?.length) {
    return configuredDirectories;
  }

  const repoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../..",
  );
  const pluginRoot = path.join(repoRoot, "plugins");
  if (!existsSync(pluginRoot)) {
    return [];
  }

  return readdirSync(pluginRoot, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        existsSync(path.join(pluginRoot, entry.name, "plugin.json")),
    )
    .map((entry) => path.join(pluginRoot, entry.name));
}

/**
 * Answers a Deck turn that couldn't start, an ask's or a regroup's: the
 * refusal the page reads, or the runner's. False for any other error.
 */
function answerRefusedDeckTurn(
  response: ServerResponse,
  refuse: (
    reason: DeckTurnRefused["eventReason"] | "already_running" | "blocked",
  ) => void,
  error: unknown,
): boolean {
  if (error instanceof DeckTurnRefused) {
    refuse(error.eventReason);
    writeJson(response, error.status, error.body);
    return true;
  }
  if (!(error instanceof AgentRunError)) return false;
  refuse(error.status === 409 ? "already_running" : "blocked");
  writeJson(response, error.status, { error: error.message });
  return true;
}

export function createAppApiServer(options: AppApiServerOptions = {}) {
  const host = options.host ?? process.env.AJOUR_APP_API_HOST ?? "127.0.0.1";
  const port = options.port ?? Number(process.env.AJOUR_APP_API_PORT ?? 8787);
  const statePath = resolveStatePath(options.statePath);
  const events = createApiEvents({
    sink: options.eventSink,
    launch: options.launch,
    userDataPath: path.dirname(statePath),
  });
  const storage = new AppApiStorage(statePath, {
    events,
    vault: options.vault,
    // Called only once the plugin manager below exists.
    manifests: async () => installedSecretManifests(pluginManager),
    ...(options.brokerActivityWindowMs !== undefined
      ? { brokerActivityWindowMs: options.brokerActivityWindowMs }
      : {}),
  });
  const allowDevelopmentPlugins =
    options.allowDevelopmentPlugins ??
    process.env.AJOUR_ALLOW_DEVELOPMENT_PLUGINS === "1";
  const pluginRuntime: PluginRuntime =
    options.pluginRuntime ?? new DesktopRequiredPluginRuntime();
  // A way out the sandbox closed counts as a blocked attempt, as the
  // broker's refusals do, for the plugin's Access review.
  pluginRuntime.attach?.({
    recordBlocked: (pluginId, at) =>
      storage.recordBrokerActivity(pluginId, undefined, "blocked_direct", at),
    // Called only once the plugin manager below exists.
    recordStopped: (pluginId, cause, at) =>
      pluginManager.recordStop(pluginId, cause, at),
  });
  /** By `pluginId` and `connectionId`; in memory, as it changes on each answer. */
  const serviceTimes = new Map<string, ServiceTimeSeen>();
  const serviceTimeKey = (pluginId: string, connectionId: string) =>
    JSON.stringify([pluginId, connectionId]);
  const broker: CredentialBroker = new CredentialBroker({
    ...(options.brokerTransport ? { transport: options.brokerTransport } : {}),
    ...(options.brokerResolver ? { resolver: options.brokerResolver } : {}),
    events,
    connections: {
      connection: (pluginId, connectionId, manifest) =>
        brokerConnection(storage, pluginId, connectionId, manifest),
      // As the operation gate, again at each request, so a plugin or a
      // capability turned off stops the requests still waiting. What the
      // package reaches was checked when the operation started; it can't
      // change while the operation runs.
      operationRefusal: async (pluginId, method) => {
        const capability = capabilityOfMethod(method as PluginMethod);
        // Validating a connection serves no capability, and the plugin
        // still has to be on.
        if (!capability && method !== "validateConnection") return undefined;
        const inactive = await inactiveCapability(
          storage,
          pluginId,
          capability,
          new Map([[pluginId, undefined]]),
          "it sends requests",
        );
        return inactive
          ? { reason: inactive.reason, message: inactive.message }
          : undefined;
      },
    },
    activity: {
      recordRequest: (pluginId, connectionId, at) =>
        storage.recordBrokerActivity(pluginId, connectionId, "request", at),
      recordBlocked: (pluginId, connectionId, at) =>
        storage.recordBrokerActivity(pluginId, connectionId, "blocked", at),
      recordRateLimited: (pluginId, connectionId, at, retryAfterAt) =>
        storage.recordBacklogRateLimit(
          pluginId,
          connectionId,
          at,
          retryAfterAt,
        ),
      recordServiceTime: (pluginId, connectionId, at, serviceTime) =>
        void serviceTimes.set(serviceTimeKey(pluginId, connectionId), {
          at,
          serviceTime,
        }),
    },
  });
  // The data shape host reads the same development directories as the
  // plugin host, so one list (Settings > Debug, AJOUR_DEV_PLUGIN_DIRS)
  // places every plugin package under development.
  const developmentPluginDirectories =
    options.developmentPluginDirectories ??
    (allowDevelopmentPlugins ? defaultDevelopmentPluginDirectories() : []);
  const protectedFolders = options.protectedRepositoryFolders ?? {
    userData: path.dirname(statePath),
    install: path.resolve(import.meta.dirname, "../.."),
  };
  /** Where Deck checks pull requests out at a head (#795), in the content cache. */
  const deckWorktreesFolder = path.join(
    storage.dataDirectory,
    "deck-cache",
    "worktrees",
  );
  /** Review folders whose handoff is starting, before its record is kept (#984). */
  const startingReviewFolders = new Map<string, string>();
  /**
   * A review handoff's folder (#984): the Deck worktree its record names,
   * only while it is a folder under Deck's worktrees, so a record can't
   * send a tool anywhere else.
   */
  async function reviewFolder(id: string): Promise<string | undefined> {
    const root =
      startingReviewFolders.get(id) ??
      (await storage.listHandoffs()).find(
        (handoff) =>
          handoff.projectId === DECK_REVIEW_PROJECT_ID &&
          handoff.folderId === id,
      )?.pullRequest?.root;
    if (!root) return undefined;
    const [real, worktrees] = await Promise.all([
      fs.realpath(root).catch(() => undefined),
      fs.realpath(deckWorktreesFolder).catch(() => undefined),
    ]);
    if (!real || !worktrees) return undefined;
    const relative = path.relative(worktrees, real);
    if (
      !relative ||
      relative.startsWith("..") ||
      path.isAbsolute(relative) ||
      !(await fs.stat(real).catch(() => undefined))?.isDirectory()
    ) {
      return undefined;
    }
    return real;
  }
  /** A review's folder name, such as `pr-482`, as its start names it. */
  const reviewFolderName = (pullRequest: string | undefined) => {
    const number = pullRequest
      ? parseDeckPullRequestKey(pullRequest)?.number
      : undefined;
    return number === undefined ? undefined : `pr-${number}`;
  };
  const folderResolver = new FolderResolver(
    storage,
    protectedFolders,
    reviewFolder,
  );
  const commandBridge = new McpBridge({
    onDetach: () => commandAsks.disconnect(),
    onAttach: () =>
      commandBridge.publish("command-ask", commandAsks.snapshot()),
  });
  const commandAsks = new CommandAsks({
    connected: () => commandBridge.connected,
    publish: (ask) => commandBridge.publish("command-ask", ask),
  });
  const commandIdentity = (caller: import("./broker-port.ts").BrokerCaller) =>
    JSON.stringify([
      caller.manifest.version,
      caller.packageKey,
      caller.development === true,
    ]);
  // A process session also ends when its plugin is suspended, or when
  // another package of it replaced the one that opened the session.
  const sessionPackages = createSessionPackageGate({
    suspended: (pluginId) => pluginManager.suspension(pluginId) !== undefined,
    find: async (pluginId) =>
      (await pluginManager.inspectPlugins()).packages.get(pluginId),
    processPackage: (pluginId, resolved) =>
      pluginManager.processPackage(pluginId, resolved),
  });
  const processBroker = new ProcessBroker({
    folders: folderResolver,
    review: processRules({
      repositoryFolders: async (projectId) =>
        (await storage.listRepositoryFolders(projectId)).map((f) => f.path),
      protectedRoots: Object.values(protectedFolders),
      home: os.homedir(),
    }),
    policy: (caller) =>
      storage.commandPolicy(
        caller.pluginId,
        commandIdentity(caller),
        caller.development === true,
      ),
    ask: (ask, signal) => commandAsks.ask(ask, signal),
    // A worktree shows under its own name, such as `aj-4821`, and a review's
    // under its pull request's, such as `pr-482` (#984).
    folderName: async (id) =>
      (await storage.listRepositoryFolders()).find((f) => f.id === id)?.name ??
      (await storage.listWorktrees()).find((w) => w.id === id)?.name ??
      reviewFolderName(
        (await storage.listHandoffs()).find(
          (handoff) =>
            handoff.projectId === DECK_REVIEW_PROJECT_ID &&
            handoff.folderId === id,
        )?.pullRequest?.key,
      ),
    // For access a worktree counts as its repository folder (#860).
    accessFolder: async (id, projectId) => {
      const worktree = (await storage.listWorktrees()).find(
        (w) => w.id === id && w.projectId === projectId,
      );
      if (!worktree) return undefined;
      const folder = (
        await storage.listRepositoryFolders(worktree.projectId)
      ).find((f) => f.id === worktree.repositoryFolderId);
      return folder && { id: folder.id, name: folder.name, path: folder.path };
    },
    remember: async (caller, command, approvedPolicy) => {
      const latest = await pluginManager.processPackage(caller.pluginId);
      const plugin = (await pluginManager.listPlugins()).find(
        (p) => p.id === caller.pluginId,
      );
      if (!plugin || !isPluginApi4Manifest(plugin)) return;
      const identity = commandIdentity({
        ...caller,
        ...latest,
        manifest: plugin,
      });
      if (identity !== approvedPolicy.identity) return;
      const saved = await storage.changeCommandPolicy(
        caller.pluginId,
        identity,
        caller.development === true,
        (current) => {
          if (
            current.identity !== approvedPolicy.identity ||
            current.signed !== approvedPolicy.signed
          )
            return current;
          return {
            ...current,
            approvals: [
              ...current.approvals.slice(-255),
              { ...command, id: commandId() },
            ],
          };
        },
        approvedPolicy,
      );
      if (
        saved.identity === approvedPolicy.identity &&
        saved.signed === approvedPolicy.signed &&
        saved.approvals.some(
          (a) =>
            a.executable === command.executable &&
            JSON.stringify(a.argv) === JSON.stringify(command.argv) &&
            a.cwdFolder === command.cwdFolder,
        )
      )
        commandAsks.approveMatching(caller.pluginId, command);
      commandBridge.publish("command-access", caller.pluginId);
    },
    // A `connection-url` argument: the handoff connection's base address,
    // refused while the connection is paused.
    connectionAddress: (caller) => handoffConnectionAddress(storage, caller),
    openExternal: options.openExternal,
    terminal: options.terminal,
    enabledGate: (caller) => processConsentGate(storage, caller, false),

    gate: (caller) => processConsentGate(storage, caller),
    sessionGate: (caller) => sessionPackages.check(caller),
    sessionsReleased: (pluginId) => sessionPackages.invalidate(pluginId),
    executableOverride: async (pluginId, executable) => {
      const { overrides } = await storage.getPluginProcessSettings(pluginId);
      return Object.hasOwn(overrides, executable)
        ? overrides[executable]
        : undefined;
    },
    record: (pluginId, at, refused, started) =>
      storage.recordPluginProcess(pluginId, at, refused, started),
    events,
  });
  const pluginManager: PluginManager = new PluginManager({
    broker,
    processBroker,
    installedPluginDirectory:
      options.installedPluginDirectory ??
      defaultInstalledPluginDirectory(options.statePath),
    developmentPluginDirectories,
    bundledPluginArchives: options.bundledPluginArchives,
    allowDevelopmentPlugins,
    requestTimeoutMs: options.pluginRequestTimeoutMs,
    runtime: pluginRuntime,
    events,
    // A data shape import or export is an operation of its package too.
    outsideOperations: () => projectDataShapePluginManager.activeOperationCount,
    // The host's own scrub of a plugin's error, besides the broker's. Read
    // from the vault when the event is scrubbed, and not kept.
    secretValues: async (pluginId, connectionId, manifest) => {
      const read = await storage.readConnectionSecrets(
        pluginId,
        connectionId,
        secretManifestOf(manifest),
      );
      if (!read) return [];
      return connectionSecretValues(
        redactionFields(manifest.connectionFields, read.connection.secrets),
        [read.connection.config],
      );
    },
    processOrigin: (pluginId) => storage.getPluginOrigin(pluginId),
    pluginState: async (pluginId, runnable) => ({
      on: await pluginMayRun(storage, pluginId, runnable),
      settings: await storage.getPluginRuntimeSettings(pluginId),
    }),
    ...(options.pluginClock ? { now: options.pluginClock } : {}),
    // The routes check activation before reading the request. This repeats
    // the check once the operation can be cancelled, so a capability turned
    // off meanwhile never runs. A package that reaches more than the user
    // allowed is off too.
    operationGate: async (
      pluginId,
      method,
      reaches,
      connectionId,
      manifest,
      request,
    ) => {
      const dataShape =
        method === "exportProjects" || method === "importProjects";
      const capability = dataShape ? undefined : capabilityOfMethod(method);
      // Validating a connection serves no capability, but it runs the
      // plugin with the connection's credential: not before the user has
      // allowed what the package reaches. A data shape's import and export
      // serve none either, and run its code the same way.
      if (!capability && method !== "validateConnection" && !dataShape) return;
      const inactive = await inactiveCapability(
        storage,
        pluginId,
        capability,
        new Map([[pluginId, reaches]]),
        "running it",
      );
      if (inactive) {
        throw new PluginOperationRefused(inactive.message, inactive.reason);
      }
      // The connection's access as saved now: a choice turned off while
      // the operation waited stops it here (#395).
      if (!connectionId || !manifest) return;
      const connection = await storage.getConnection(pluginId, connectionId);
      if (!connection) return;
      const refusal = connectionAccessRefusal(
        manifest,
        connection,
        method,
        request,
      );
      if (refusal) throw refusal;
    },
  });
  /**
   * Deck: the pull request on screen and the content cache on disk (#781),
   * their diffs built from both file versions and their guides by the
   * vendored pipeline.
   */
  const agentCliAdapters = options.agentCliAdapters ?? [
    claudeCodeAdapter,
    codexAdapter,
    opencodeAdapter,
  ];
  /** The repository folders of every project, which Deck suggests as clones. */
  const knownFolders = async () => {
    const seen = new Set<string>();
    return (await storage.listRepositoryFolders()).filter((folder) => {
      if (seen.has(folder.path)) return false;
      seen.add(folder.path);
      return true;
    });
  };
  /**
   * The user's local clones (#795, ADR 0023): each chosen once per
   * repository, read at a pull request's head through a worktree that goes
   * with its Deck entry. What an earlier run left goes at the first use.
   */
  /**
   * Ajour's own clones for reviews of repositories the user picked no clone
   * of (#1005, ADR 0029), in its data folder, under their own size limit.
   */
  const deckReviewClones = createDeckReviewClones({
    folder: path.join(storage.dataDirectory, "deck-repos"),
    storage,
    ...(options.deckReviewCloneAddressAllowed
      ? { addressAllowed: options.deckReviewCloneAddressAllowed }
      : {}),
    // Called only once the API runs, after `deckClones` exists.
    releaseWorktrees: (clone) => deckClones.releaseIdle(clone),
    onEvent: (event) =>
      events
        .start("deck.review_clone", {
          kind: "job",
          trigger: "system",
          detached: true,
        })
        .set({
          deck: {
            review_clone: event.outcome,
            ...("failure" in event ? { clone_failure: event.failure } : {}),
            ...("sizeBytes" in event ? { size_bytes: event.sizeBytes } : {}),
            ...("durationMs" in event && event.durationMs !== undefined
              ? { clone_ms: event.durationMs }
              : {}),
          },
        })
        .end(),
  });
  /** Worktrees a review handoff is starting in, before its record is kept (#1005). */
  const startingReviewRoots = new Map<string, number>();
  const deckClones = createDeckClones({
    storage,
    worktreesFolder: deckWorktreesFolder,
    reviewClones: deckReviewClones,
    // A review thread still at work keeps its worktree (#984), and one
    // that is starting (#1005).
    inUse: async (root) => {
      const same = (left: string, right: string) =>
        process.platform === "win32"
          ? path.resolve(left).toLowerCase() ===
            path.resolve(right).toLowerCase()
          : path.resolve(left) === path.resolve(right);
      if (
        [...startingReviewRoots.keys()].some((starting) => same(starting, root))
      )
        return true;
      return (await storage.listHandoffs()).some(
        (handoff) =>
          handoff.pullRequest !== undefined &&
          same(handoff.pullRequest.root, root) &&
          (handoff.state === "working" || handoff.state === "needs-you"),
      );
    },
    // An earlier run's worktrees of entries the cache still holds stay.
    liveEntries: async () =>
      (await deckService.cache.keys()).map((key) => ({
        key: deckCacheKeyString(key),
        pluginId: key.pluginId,
        connectionId: key.connectionId,
        repository: key.repository,
      })),
    // What cleanup leaves because it can't prove it Deck's, never a path.
    onKept: ({ reason, environment }) =>
      events
        .start("deck.clone_kept", {
          kind: "job",
          trigger: "system",
          detached: true,
        })
        .set({
          deck: { clone_kept: reason, clone_environment: environment },
        })
        .end(),
  });
  const deckGuides = createGuideBuilds({
    runtime: options.deckGuideRuntime ?? createWorkerGuideRuntime(),
    events,
    timeoutMs: options.deckGuideTimeoutMs,
  });
  const deckService = createDeckService({
    guides: deckGuides,
    cache: createDeckContentCache({
      directory: path.join(storage.dataDirectory, "deck-cache"),
      capBytes: () => storage.getDeckCacheCapBytes(),
      // A preload whose entry left the cache needn't build its guide.
      onRemoved: (key) => deckGuides.evict(deckCacheKeyString(key)),
      // The worktree of the user's clone goes with its entry (#795), an
      // earlier run's too.
      onLeft: (key) => {
        void deckClones
          .release(deckCacheKeyString(key), {
            pluginId: key.pluginId,
            connectionId: key.connectionId,
            repository: key.repository,
          })
          .catch(() => undefined);
      },
    }),
  });
  /**
   * Every path that removes connections goes through these, so Deck's
   * cached pull requests of them go too, with the reads and guide builds
   * still under way (#781).
   */
  const deleteConnection = async (pluginId: string, connectionId: string) => {
    const deleted = await storage.deleteConnection(pluginId, connectionId);
    if (deleted) void deckService.forgetConnection({ pluginId, connectionId });
    return deleted;
  };
  const removePluginData = async (pluginId: string) => {
    await storage.removePluginData(pluginId);
    void deckService.forgetConnection({ pluginId });
  };
  /** What Settings › Storage shows, and its event's fields. */
  const deckCacheStorage = async (unit: {
    set(fields: object): unknown;
  }): Promise<DeckCacheStorage> => {
    const [usage, capBytes, keptCloneFolderCount, reviewClones] =
      await Promise.all([
        deckService.cache.usage(),
        storage.getDeckCacheCapBytes(),
        deckClones.keptFolderCount(),
        deckReviewClones.usage(),
      ]);
    unit.set({
      deck: {
        size_bytes: usage.sizeBytes,
        cap_bytes: capBytes,
        entry_count: usage.entryCount,
        review_clone_count: reviewClones.count,
        review_clone_size_bytes: reviewClones.sizeBytes,
        review_clone_cap_bytes: reviewClones.capBytes,
      },
    });
    return { ...usage, capBytes, keptCloneFolderCount, reviewClones };
  };
  const projectDataShapePluginManager = new ProjectDataShapePluginManager({
    pluginDirectories:
      options.projectDataShapePluginDirectories ??
      (allowDevelopmentPlugins ? developmentPluginDirectories : []),
    requestTimeoutMs: options.pluginRequestTimeoutMs,
    runtime: pluginRuntime,
    pluginHost: pluginManager,
    events,
  });
  // "Always ready" plugins start with Ajour.
  void pluginManager.syncReadiness();
  const allowedOrigins = new Set(
    options.allowedOrigins ?? configuredAllowedOrigins(),
  );
  if (options.windowToken === "") {
    throw new Error("The window token can't be empty.");
  }
  const windowToken = options.windowToken ?? createWindowToken();
  // The bridge and the sessions publish through each other. Both closures
  // run after both constants exist, so the forward reference is safe.
  const mcpBridge: McpBridge = new McpBridge({
    timeoutMs: options.mcpBridgeTimeoutMs,
    onDetach: () => handoffs.setVisible(false),
    onAttach: () => {
      mcpBridge.publish("agents", agentSessions.snapshot());
      void handoffs.publish(true).catch(() => undefined);
    },
  });
  const agentSessions = new AgentSessions({
    onChange: () => mcpBridge.publish("agents", agentSessions.snapshot()),
    events,
  });
  // When each plugin's threads last opened a terminal: Open resumes at most
  // five a minute per plugin, as the broker opens links.
  const handoffResumes = new Map<string, number[]>();
  // The one place Ajour runs git itself: worktrees for hand offs (ADR 0022).
  const worktrees = new Worktrees({
    storage,
    folders: folderResolver,
    events,
    ...(options.handoffClock ? { now: options.handoffClock } : {}),
  });
  const handoffs = new Handoffs({
    storage,
    plugins: pluginManager,
    worktrees,
    ...(options.handoffClock ? { now: options.handoffClock } : {}),
    // Paused, with a throw, when a secret it needs can't reach the plugin.
    connection: async (pluginId, connectionId) => {
      const plugin = (await pluginManager.listPlugins()).find(
        (p) => p.id === pluginId,
      );
      if (!plugin) return undefined;
      const connection = await storage.connectionForOperation(
        pluginId,
        connectionId,
        secretManifestOf(plugin),
      );
      return connection ? pluginConnection(connection) : undefined;
    },
    unavailableReason: async (pluginId, _toolId, action = "refreshing it") => {
      const { plugins, access } = await pluginManager.inspectPlugins();
      const inactive = await inactiveCapability(
        storage,
        pluginId,
        "handoff",
        runnablePlugins(plugins, access),
        action,
      );
      return inactive?.message;
    },
    events,
    onChange: (records) => mcpBridge.publish("handoffs", records),
    // Built from the port the API listens on, read when each start runs.
    hookUrl: (id, token) => handoffHookUrl(host, runtime.port, id, token),
    onRemove: (id) => handoffHooks.forget(id),
  });
  const handoffHooks = new HandoffHooks({
    find: (id) => storage.findHandoffHook(id),
    revoke: (id) => storage.revokeHandoffHook(id),
    refresh: (id) => handoffs.refreshFromHook(id),
    ...options.handoffHooks,
  });
  const chromeInstalled =
    options.agentChromeInstalled ?? (() => isChromeInstalled());
  // Ajour's Chrome window (ADR 0032): one Chrome, with Ajour's profile,
  // that plugin runs, scheduled chats and Settings share.
  const ajourChrome = new AjourChrome({
    profileDirectory: path.join(storage.dataDirectory, "agent-browser-profile"),
    events,
    ...(options.agentChromeLaunch ? { launch: options.agentChromeLaunch } : {}),
    ...(options.agentChromeIdleMs === undefined
      ? {}
      : { idleMs: options.agentChromeIdleMs }),
  });
  const browserMcp: BrowserMcp = new BrowserMcp({
    chrome: ajourChrome,
    events,
    storage,
    // Only the holder of the agent slot drives the browser.
    drives: (clientId): boolean => agentRunner.drivesBrowser(clientId),
    readBody: readJsonBody,
    tempRoot: os.tmpdir(),
  });
  const agentRunner: AgentRunner = new AgentRunner({
    storage: {
      getMcpSettings: () => storage.getMcpSettings(),
      getAgentRunnerSettings: () => storage.getAgentRunnerSettings(),
      // A run gets the secrets the vault can give back; a secret still in
      // plain text, or one that can't be read, is left out.
      getAgentTaskValues: async (pluginId) => {
        const plugin = (await pluginManager.listPlugins()).find(
          (candidate) => candidate.id === pluginId,
        );
        return storage.getAgentTaskValues(
          pluginId,
          plugin && secretManifestOf(plugin),
        );
      },
      getAgentTaskSecretFields: (pluginId) =>
        storage.agentTaskSecretFields(pluginId),
      createMcpClient: (name, scope) =>
        createMcpClient(storage, name, scope ?? {}),
      rebindMcpClient: (clientId, binding) =>
        storage.rebindMcpClient(clientId, binding),
      revokeMcpClient: (clientId) =>
        storage.revokeMcpClient(clientId, Date.now()),
      admitScheduledStart: (start, message) =>
        storage.admitScheduledStart(start, message),
      scheduledTaskBrowser: async (taskId) =>
        (await storage.listScheduledTasks()).find((task) => task.id === taskId)
          ?.browser ?? false,
    },
    sessions: agentSessions,
    plugins: {
      listPlugins: () => pluginManager.listPlugins(),
      isPluginEnabled: async (pluginId) => {
        const { plugins, access } = await pluginManager.inspectPlugins();
        return storage.isPluginEnabled(
          pluginId,
          runnablePlugins(plugins, access),
        );
      },
      readAgentTaskPrompt: (pluginId, taskId) =>
        pluginManager.readAgentTaskPrompt(pluginId, taskId),
    },
    adapters: agentCliAdapters,
    findExecutable: (name, pathValue) => findExecutable(name, pathValue),
    loginShellPath:
      options.agentCliPath === undefined
        ? resolveLoginShellPath
        : async () => options.agentCliPath!,
    chromeInstalled,
    browser: {
      server: (browserMode) =>
        browserServer({
          browserMode,
          // The port the API listens on, read at each start.
          ajourChromeUrl: `http://${host}:${runtime.port}${BROWSER_MCP_PATH}`,
        }),
      allow: (clientId, owner): void => browserMcp.allow(clientId, owner),
      withdraw: (clientId): Promise<void> => browserMcp.withdraw(clientId),
    },
    tempRoot: os.tmpdir(),
    ajourMcpUrl: `http://${host}:${port}/mcp/ajour`,
    events,
    // On the window's stream, which the handoffs bridge opens with MCP off.
    // Deck's asks read them too, to cache their answers.
    publishTurnEvent: (event) => {
      deckAsks.observe(event);
      reviewGuard.observe(event);
      deckGuideRuns.observe(event);
      deckChat.observe(event);
      mcpBridge.publish("agent-turn", event);
    },
    // Each turn is sent only while its repository is allowed with the agent
    // it goes to, for what it sends: a regroup's needs the context (#794).
    admitsTurn: (pullRequest, cli, task) =>
      deckAsks.allowedWith(
        pullRequest,
        cli,
        task === "deck.guide" ? "context" : "code",
      ),
    // A guide turn that saved no guide fails (#794).
    turnDoneFailure: (turn) => deckGuideRuns.doneFailure(turn),
    ...(options.agentConversationIdleMs === undefined
      ? {}
      : { conversationIdleMs: options.agentConversationIdleMs }),
    ...(options.agentInterruptGraceMs === undefined
      ? {}
      : { interruptGraceMs: options.agentInterruptGraceMs }),
    ...(options.agentTurnStallMs === undefined
      ? {}
      : { turnStallMs: options.agentTurnStallMs }),
    ...(options.agentKillGraceMs === undefined
      ? {}
      : { killGraceMs: options.agentKillGraceMs }),
  });
  /**
   * Deck's asks (#791): the consent every core turn needs, and the answers
   * cached per anchor, question and head.
   */
  const deckAsks = createDeckAsks({
    storage,
    selectedCli: () => agentRunner.selectedCli(),
    deck: deckService,
    startTurn: (request, turnOptions) =>
      agentRunner.startTurn(request, turnOptions),
    clones: deckClones,
    readsFiles: (cli) =>
      agentCliAdapters.find((adapter) => adapter.id === cli)?.conversation
        .readsFiles ?? false,
  });

  /**
   * Reads a Deck pull request through its code host plugin for the agent,
   * as the connection's access choices allow. Every failure is a
   * `DeckReadRefused` the agent may read: the plugin's own words may hold
   * what it shouldn't see.
   */
  async function deckCodeHostRead<
    Operation extends "getPullRequestConversation" | "getLinkedTickets",
  >(source: DeckPullRequestSource, operation: Operation, what: string) {
    const { plugin } = await findPlugin(pluginManager, source.pluginId);
    if (!plugin || !pluginHasCodeHost(plugin)) {
      throw new DeckReadRefused("The pull request's code host is off.");
    }
    const connection = await storage.connectionForOperation(
      source.pluginId,
      source.connectionId,
      secretManifestOf(plugin),
    );
    if (!connection) {
      throw new DeckReadRefused("The pull request's connection was removed.");
    }
    if (connectionAccessRefusal(plugin, connection, operation)) {
      throw new DeckReadRefused(
        `The user's access choices don't let Ajour read this pull request's ${what}.`,
      );
    }
    const call = admittedCall(plugin, connection.secrets);
    try {
      return await pluginManager.runCodeHostOperation(
        source.pluginId,
        operation,
        pluginConnection(connection),
        { repository: source.repository, number: source.number },
        call.admit,
      );
    } catch (error) {
      // The plugin's own words may hold what the agent shouldn't see.
      throw new DeckReadRefused(
        error instanceof PluginExportMissing
          ? `${pluginUpdateMessage(plugin.displayName, `let Ajour read a pull request's ${what}`)} Tell the user so.`
          : `Ajour couldn't read the ${what} from the code host.`,
      );
    }
  }

  /** A Deck pull request's threads, for the agent's `read_threads`. */
  const deckConversation = (source: DeckPullRequestSource) =>
    deckCodeHostRead(source, "getPullRequestConversation", "threads");
  /**
   * A chat write's code host operation (#796), through the pull request's
   * plugin and connection, as the user's own writes go: refused before the
   * plugin runs when the connection's access doesn't allow it, or when
   * `beforeStart`, the chat's last check, refuses it after the admission.
   */
  async function deckCodeHostWrite<Operation extends CodeHostOperation>(
    source: DeckPullRequestSource,
    operation: Operation,
    request: CodeHostOperationRequest<Operation>,
    beforeStart: () => void,
  ): Promise<CodeHostOperationResult<Operation>> {
    const { plugin } = await findPlugin(pluginManager, source.pluginId);
    if (!plugin || !pluginHasCodeHost(plugin)) {
      throw new DeckChatRefused("The pull request's code host is off.");
    }
    const connection = await storage.connectionForOperation(
      source.pluginId,
      source.connectionId,
      secretManifestOf(plugin),
    );
    if (!connection) {
      throw new DeckChatRefused("The pull request's connection was removed.");
    }
    if (connectionAccessRefusal(plugin, connection, operation, request)) {
      throw new DeckChatRefused(
        `The user's access choices don't let Ajour write to this pull request: turn on Review pull requests for the connection in Settings › Plugins. Tell the user so.`,
      );
    }
    const call = admittedCall(plugin, connection.secrets);
    /** The chat's own refusal, which the agent reads as it is. */
    let refused: DeckChatRefused | undefined;
    try {
      return await pluginManager.runCodeHostOperation(
        source.pluginId,
        operation,
        pluginConnection(connection),
        request,
        call.admit,
        {
          beforeStart() {
            try {
              beforeStart();
            } catch (error) {
              if (!(error instanceof DeckChatRefused)) throw error;
              refused = error;
              // The operation's event records it as the route's refusal.
              throw new PluginOperationRefused(error.message, "agent_access");
            }
          },
        },
      );
    } catch (error) {
      if (refused) throw refused;
      // The plugin's own words may hold what the agent shouldn't see.
      const name = plugin.displayName;
      if (error instanceof PluginExportMissing) {
        throw new DeckChatRefused(
          `${pluginUpdateMessage(name, "do this from Deck")} Tell the user so, or to do it on ${name}.`,
        );
      }
      // Turned away before the plugin ran, or answered with a refusal by
      // the code host: nothing was taken.
      if (
        error instanceof PluginOperationRefused ||
        (error instanceof PluginOperationFailure &&
          error.httpStatus !== undefined &&
          error.httpStatus >= 400 &&
          error.httpStatus < 500 &&
          error.httpStatus !== 408)
      ) {
        throw new DeckChatRefused(
          `${name} didn't take it. Tell the user it wasn't done.`,
        );
      }
      // The request may have reached the code host, whose answer was lost:
      // a post tried again keeps its submission, so the plugin finds it.
      throw new DeckChatRefused(
        isChatPost(operation)
          ? `${name} may have taken it, but its answer didn't reach Ajour. Tell the user it may already be there; don't post it again.`
          : `${name} may have done it, but its answer didn't reach Ajour. Tell the user to check the pull request on ${name}.`,
        { maybeSent: true },
      );
    }
  }
  const deckChat = createDeckChatWrites({
    runningTurnOf: (clientId) => agentRunner.runningTurnOf(clientId),
    allowed: (binding) =>
      deckAsks.allowedWith(binding.pullRequest, binding.cli),
    allowedNow: (binding) =>
      deckAsks.allowedNow(binding.pullRequest, binding.cli),
    deck: deckService,
    // Read again for each thread write: an id alone names a thread on the
    // code host, so only this pull request's own are written to.
    threadIds: async (source) =>
      new Set((await deckConversation(source)).threads.map(({ id }) => id)),
    codeHost: deckCodeHostWrite,
    // The draft review lives in the window (#784): the bridge hands it
    // there, and the window adds it only once the bridge grants its claim.
    async addDraftComment(draft, claimCheck) {
      let result;
      try {
        result = await mcpBridge.call(
          DECK_DRAFT_COMMENT_TOOL,
          draft,
          { id: "deck-chat", name: "Deck's chat" },
          undefined,
          { turnId: draft.turnId, refusal: claimCheck },
        );
      } catch (error) {
        if (!(error instanceof BridgeCallError)) throw error;
        throw new DeckChatRefused(
          error.claimed
            ? "The Ajour window took the draft comment but never confirmed it. Tell the user it may be in their draft review, and don't add it again."
            : "The Ajour window didn't answer, so the draft comment wasn't added.",
        );
      }
      const parsed = result.ok
        ? deckDraftCommentResultSchema.safeParse(result.output)
        : undefined;
      if (!parsed?.success) {
        throw new DeckChatRefused(
          result.ok
            ? "The Ajour window didn't add the draft comment."
            : result.error,
        );
      }
      return parsed.data;
    },
    publish: (event) => mcpBridge.publish("agent-turn", event),
  });

  /**
   * The plugin versions that don't export `getFileContents` (#1008), as
   * older versions of a plugin: Deck reads their files one by one, and
   * doesn't start a run each time to learn it again.
   */
  const deckUnbatched = new Set<string>();
  const deckRun =
    (
      plugin: { id: string; version: string },
      run: DeckCodeHost["run"],
    ): DeckCodeHost["run"] =>
    async (operation, request) => {
      const key = JSON.stringify([plugin.id, plugin.version]);
      const batch = operation === "getFileContents";
      if (batch && deckUnbatched.has(key)) {
        throw new PluginExportMissing(
          "The plugin doesn't read files in batches.",
          "plugin_error",
        );
      }
      try {
        return await run(operation, request);
      } catch (error) {
        if (batch && error instanceof PluginExportMissing) {
          deckUnbatched.add(key);
        }
        throw error;
      }
    };

  /**
   * The code host a Deck pull request reads through, outside a route (#981):
   * its plugin and connection, with the user's access choices checked as
   * an open's are. Refused with a sentence for the agent.
   */
  async function deckCodeHostFor(
    source: DeckPullRequestSource,
  ): Promise<DeckCodeHost> {
    const generation = deckService.cache.generation(source);
    const { plugin } = await findPlugin(pluginManager, source.pluginId);
    if (!plugin || !pluginHasCodeHost(plugin)) {
      throw new DeckReadRefused("The pull request's code host is off.");
    }
    const connection = await storage.connectionForOperation(
      source.pluginId,
      source.connectionId,
      secretManifestOf(plugin),
    );
    if (!connection) {
      throw new DeckReadRefused("The pull request's connection was removed.");
    }
    for (const operation of [
      "getPullRequestContent",
      "getFileContent",
      "getFileContents",
    ]) {
      if (connectionAccessRefusal(plugin, connection, operation)) {
        throw new DeckReadRefused(
          "The user's access choices don't let Ajour read this pull request's code.",
        );
      }
    }
    const call = admittedCall(plugin, connection.secrets);
    return {
      run: deckRun(plugin, (operation, operationRequest) =>
        pluginManager.runCodeHostOperation(
          source.pluginId,
          operation,
          pluginConnection(connection),
          operationRequest,
          call.admit,
        ),
      ),
      generation,
    };
  }

  /**
   * The pull request Deck holds at `head`, for a client's read (#981):
   * from the screen or the content cache, else read into the cache first,
   * as a preload reads it. Undefined when the code host's head is another.
   */
  async function deckHoldForClient(pullRequest: string, head: string) {
    const held = await deckService.held(pullRequest, head);
    if (held) return held;
    const source = parseDeckPullRequestKey(pullRequest);
    if (!source) return undefined;
    const codeHost = await deckCodeHostFor(source);
    await deckService.preloadPullRequests(
      { pluginId: source.pluginId, connectionId: source.connectionId },
      [{ repository: source.repository, number: source.number, headSha: head }],
      codeHost,
    );
    return deckService.held(pullRequest, head);
  }

  /**
   * The pull request a client the user created reads (#981): one Deck
   * holds at that head, or one the window lists, read into the cache
   * first. A client never reaches a pull request Deck doesn't list.
   */
  async function deckHoldListedForClient(pullRequest: string, head: string) {
    const held = await deckService.held(pullRequest, head);
    if (held) return held;
    let listed = false;
    try {
      const answer = await mcpBridge.call(
        DECK_LIST_PULL_REQUESTS_TOOL,
        {},
        { id: "deck", name: "Deck" },
      );
      const parsed = answer.ok
        ? deckListPullRequestsOutputSchema.safeParse(answer.output)
        : undefined;
      listed =
        parsed?.success === true &&
        parsed.data.pullRequests.some((item) => item.id === pullRequest);
    } catch (error) {
      if (!(error instanceof BridgeCallError)) throw error;
    }
    return listed ? deckHoldForClient(pullRequest, head) : undefined;
  }

  const DECK_CLIENT_NOT_HELD =
    "Deck doesn't have this pull request at that head. Call list_pull_requests for its id and current head, then read it again.";

  /** Deck's reads for a client the user created, which trusts it with its data (#981). */
  const deckClientReads = createDeckAgentReads<DeckReadBinding>({
    deck: { held: deckHoldListedForClient },
    // The user created the client, and gave it their data: no consent per
    // repository, as Deck's own agent needs to send code out (#981).
    allowed: async () => true,
    notHeld: DECK_CLIENT_NOT_HELD,
    conversation: deckConversation,
  });

  /**
   * A client's draft comment (#982): checked against the diff at the head
   * it names, then added by the window, where the draft review lives. A
   * timesheet chat's comment goes with its turn, and the window adds it
   * only once its claim is granted, while the turn still runs (#1172).
   */
  const deckClientDrafts = {
    async add(
      client: AgentClientRef,
      input: DeckClientDraftCommentInput,
      chat?: { turn: BridgeCallTurn; claim: BridgeClaim },
    ): Promise<DeckClientDraftCommentOutput> {
      const { pullRequest, head, body, ...lines } = input;
      const { review, ...anchor } = lines;
      const source = parseDeckPullRequestKey(pullRequest);
      const held = source
        ? await deckHoldListedForClient(pullRequest, head)
        : undefined;
      if (!source || !held) throw new DeckReadRefused(DECK_CLIENT_NOT_HELD);
      // A bot run's comment: only for that run, on its pull request and
      // head, while it runs (#988).
      if (review) {
        const run = (await storage.listHandoffs()).find(
          (handoff) => handoff.id === review,
        );
        if (
          !run?.pullRequest?.bot ||
          run.pullRequest.key !== pullRequest ||
          run.pullRequest.head !== head ||
          run.pullRequest.result ||
          !handoffMayRun(run.state)
        ) {
          throw new DeckReadRefused(
            "Ajour has no running review bot review of that id for this pull request and head. Leave out `review` unless the review bot's prompt gave it to you.",
          );
        }
      }
      const lineText = deckLineText(held.diff, anchor);
      if (lineText === undefined) {
        throw new DeckReadRefused(
          `The diff at ${head} doesn't show ${anchor.path}:${anchor.line} on the ${anchor.side} side. Comment only on lines read_hunks shows, by the base's numbers for removed lines and the head's for the others.`,
        );
      }
      let result;
      try {
        result = await mcpBridge.call(
          DECK_CLIENT_DRAFT_COMMENT_TOOL,
          {
            pluginId: source.pluginId,
            connectionId: source.connectionId,
            repository: source.repository,
            number: source.number,
            headSha: head,
            anchor,
            body,
            lineText,
            ...(review ? { review } : {}),
          },
          client,
          undefined,
          chat?.claim,
          chat?.turn,
        );
      } catch (error) {
        if (!(error instanceof BridgeCallError)) throw error;
        throw new DeckReadRefused(
          "The Ajour window didn't answer, so the draft comment wasn't added. Tell the user to open Ajour.",
        );
      }
      if (!result.ok) throw new DeckReadRefused(result.error);
      const parsed = deckClientDraftCommentOutputSchema.safeParse(
        result.output,
      );
      if (!parsed.success) {
        throw new DeckReadRefused(
          "The Ajour window didn't add the draft comment.",
        );
      }
      return parsed.data;
    },
  };

  /** The review bot's guard (#997 review), before anything a bot wrote is sent. */
  const reviewGuard = createDeckReviewGuard({
    deck: deckService,
    requireConsent: (pullRequest) => deckAsks.requireTurnConsent(pullRequest),
    startTurn: (request) => agentRunner.startTurn(request),
  });

  const deckReads = createDeckAgentReads({
    deck: deckService,
    allowed: (binding) =>
      deckAsks.allowedWith(binding.pullRequest, binding.cli),
    conversation: deckConversation,
  });
  /**
   * Deck's guide runs (#794): Regroup's turns, and the `submit_guide` they
   * hand their guide back with.
   */
  const deckGuideRuns = createDeckGuideRuns({
    deck: deckService,
    requireConsent: (pullRequest) =>
      deckAsks.requireTurnConsent(pullRequest, "context"),
    allowed: (binding, covers) =>
      deckAsks.allowedWith(binding.pullRequest, binding.cli, covers),
    runningTurnOf: (clientId) => agentRunner.runningTurnOf(clientId),
    startTurn: (request) => agentRunner.startTurn(request),
    completeTurn: (turnId) => void agentRunner.completeTurn(turnId),
    regrouped: (clientId, turnId) => deckChat.regrouped(clientId, turnId),
    labelOf: (cli) =>
      agentCliAdapters.find((adapter) => adapter.id === cli)?.label ?? cli,
    // Read again for each regroup: Deck keeps neither (#789).
    async readContext(source) {
      const [conversation, linked] = await Promise.all([
        deckConversation(source).catch(() => undefined),
        deckCodeHostRead(source, "getLinkedTickets", "linked tickets").catch(
          () => undefined,
        ),
      ]);
      return {
        ...(conversation ? { description: conversation.description } : {}),
        ...(linked ? { tickets: linked.tickets } : {}),
      };
    },
  });

  let agentsStopping: AgentsStopping | undefined;
  const stopAgents = (): AgentsStopping => {
    if (agentsStopping) return agentsStopping;
    const runner = agentRunner.shutdown();
    // Chrome closes even when the runner's stop failed.
    const browser = runner
      .catch(() => undefined)
      .then(async () => {
        await browserMcp.close();
        await ajourChrome.shutdown();
      });
    // Whoever awaits them records a failure; none goes unhandled meanwhile.
    runner.catch(() => undefined);
    browser.catch(() => undefined);
    agentsStopping = { runner, browser };
    return agentsStopping;
  };
  const runtime: AppApiRuntime = {
    flushDeckCache: () => deckService.cache.flush(),
    removePluginData,
    folderResolver,
    deckClones,
    deckReviewClones,
    events,
    openSockets: new Set(),
    cutOffSockets: new WeakSet(),
    port,
    storage,
    pluginManager,
    projectDataShapePluginManager,
    agentRunner,
    stopAgents,
    processBroker,
    sessionPackages,
    stopping: false,
    pluginDrainMs: options.pluginDrainMs ?? 5_000,
    inFlight: new Set(),
  };
  const stallTimer = setInterval(() => {
    if (!runtime.stopping) void handoffs.tick().catch(() => undefined);
    agentSessions.tick();
    agentRunner.tick();
  }, 15_000);
  stallTimer.unref();
  // The agent tools the API answers itself (#1023, #1024). A scheduled
  // task change goes to the window, so Settings shows it at once.
  const apiAgentTools = createApiAgentTools({
    storage,
    publishTurnEvent: (event) => mcpBridge.publish("agent-turn", event),
    publishScheduledTasks: (tasks) =>
      mcpBridge.publish("scheduled-tasks", tasks),
  });
  const mcpContext = {
    appVersion: options.launch?.appVersion,
    storage,
    bridge: mcpBridge,
    sessions: agentSessions,
    waitForAnswerMs: Math.min(
      options.mcpWaitForAnswerMs ?? MAX_WAIT_FOR_ANSWER_MS,
      MAX_WAIT_FOR_ANSWER_MS,
    ),
    events,
    readBody: readJsonBody,
    localLogs: options.localLogs,
    deckReads,
    deckClientReads,
    deckClientDrafts,
    reviewBotProposals: {
      async propose(input: DeckProposeVerdictInput) {
        const record = await storage.updateReviewHandoff(
          input.review,
          (pullRequest, handoff) =>
            pullRequest.bot &&
            !pullRequest.result &&
            // Ready or Done: the window may be sending already (#988).
            handoffMayRun(handoff.state)
              ? {
                  ...pullRequest,
                  proposal: {
                    verdict: input.verdict,
                    ...(input.summary ? { summary: input.summary } : {}),
                    ...(input.agent ? { agent: input.agent } : {}),
                    at: Date.now(),
                  },
                }
              : undefined,
        );
        if (!record) {
          throw new DeckReadRefused(
            "Ajour has no review bot review of that id still running. Only the review bot's own review takes a verdict; leave your findings as draft comments.",
          );
        }
        await handoffs.publish();
      },
    },
    deckGuides: deckGuideRuns,
    deckChat,
    apiTools: apiAgentTools,
    // A timesheet chat's data tool calls go with their turn (ADR 0025).
    chatTurnOf: (clientId: string) => {
      const turn = agentRunner.runningTurnOf(clientId);
      return turn?.task === "timesheet.chat"
        ? { turnId: turn.id, conversationId: turn.conversationId }
        : undefined;
    },
  };

  /**
   * Turning on a capability that starts off checks each of the plugin's
   * connections with it on, as a save would, so the plugin can refuse a
   * connection that can't serve it, such as a token that can only read.
   * Nothing is saved. The first refusal answers with the connection's label
   * and the plugin's sentence, with the connection's secrets scrubbed.
   * Undefined when every connection passed.
   */
  async function checkConnectionsWith(
    pluginId: string,
    capability: SwitchableCapability,
    unit: Unit<AjourCatalog, "plugin.activate">,
  ): Promise<{ status: number; message: string } | undefined> {
    const { plugin, runnable } = await findPlugin(pluginManager, pluginId);
    if (!plugin || !isPluginApi4Manifest(plugin)) {
      unit.refuse("not_supported");
      return { status: 409, message: "This plugin needs an update" };
    }
    const inactive = await inactiveCapability(
      storage,
      pluginId,
      undefined,
      runnable,
      `turning on ${switchableCapabilityLabels[capability].toLowerCase()}`,
    );
    if (inactive) {
      unit.refuse(inactive.reason);
      return { status: 409, message: inactive.message };
    }
    const declared = pluginSwitchableCapabilities(plugin);
    const enabled = await storage.listEnabledCapabilities(pluginId, declared);
    const capabilities = declared.filter(
      (candidate) => candidate === capability || enabled.includes(candidate),
    );
    const manifest = secretManifestOf(plugin);
    await storage.settleSecrets([manifest], pluginId);
    const connections = await storage.listConnections(pluginId);
    unit.set({ activation: { connections_checked: connections.length } });
    for (const { id } of connections) {
      const read = await storage.readConnectionSecrets(pluginId, id, manifest);
      if (!read) continue;
      const { connection } = read;
      const call = admittedCall(plugin, connection.secrets);
      try {
        await pluginManager.validateConnection(
          pluginId,
          connection.config,
          { capabilities },
          call.admit,
          {
            label: connection.label,
            tenantLabel: connection.tenantLabel,
            autoSync: connection.autoSync,
            autoSyncIntervalMinutes: connection.autoSyncIntervalMinutes,
            onPremises: connection.onPremises === true,
            access: connection.access ?? [],
          },
        );
      } catch (error) {
        unit.refuse("connection_refused");
        const credentials = call.credentials(connection.config);
        return {
          status: 400,
          message: `${connection.label}: ${credentials.errorMessage(error)}`,
        };
      }
    }
    return undefined;
  }

  // One handler per route in ROUTES. Each adds its catalog fields to the
  // request's event; the seam records the method, route, status and sizes.
  const handlers: RouteHandlers = {
    handoffBridge: async ({ response, origin, unit, stream }) => {
      if (!origin) {
        unit.refuse("no_origin");
        writeJson(response, 403, { error: "The bridge needs an Origin." });
        return;
      }
      let calls = 0;
      unit.set({ mcp_bridge: { call_count: calls } });
      stream();
      mcpBridge.attach(response, {
        onCall: () => {
          calls++;
          unit.set({ mcp_bridge: { call_count: calls } });
        },
      });
    },
    handoffTemplatesGet: async ({ response, params }) => {
      const plugin = (await pluginManager.listPlugins()).find(
        (p) => p.id === params.pluginId,
      );
      if (!plugin?.capabilities.handoff) {
        writeJson(response, 404, {
          error: "This plugin has no handoff capability.",
        });
        return;
      }
      writeJson(
        response,
        200,
        pluginHandoffTemplates(
          await storage.getHandoffTemplates(params.pluginId),
          plugin.capabilities.handoff,
        ),
      );
    },
    handoffTemplatesSave: async ({ request, response, params }) => {
      const plugin = (await pluginManager.listPlugins()).find(
        (p) => p.id === params.pluginId,
      );
      if (!plugin?.capabilities.handoff) {
        writeJson(response, 404, {
          error: "This plugin has no handoff capability.",
        });
        return;
      }
      const templates = await readRequest(request, handoffTemplatesSchema);
      await storage.setHandoffTemplates(params.pluginId, templates);
      writeJson(response, 200, templates);
    },
    handoffConnectionsGet: async ({ response, params }) => {
      const plugin = (await pluginManager.listPlugins()).find(
        (p) => p.id === params.pluginId,
      );
      if (!plugin?.capabilities.handoff) {
        writeJson(response, 404, {
          error: "This plugin has no handoff capability.",
        });
        return;
      }
      writeJson(
        response,
        200,
        await storage.getHandoffToolConnections(params.pluginId),
      );
    },
    handoffConnectionsSave: async ({ request, response, params }) => {
      const plugin = (await pluginManager.listPlugins()).find(
        (p) => p.id === params.pluginId,
      );
      if (!plugin?.capabilities.handoff) {
        writeJson(response, 404, {
          error: "This plugin has no handoff capability.",
        });
        return;
      }
      const picks = await readRequest(request, handoffToolConnectionsSchema);
      const connected = new Set(
        plugin.capabilities.handoff.tools
          .filter((tool) => tool.connection === "required")
          .map((tool) => tool.id),
      );
      const unknown = Object.keys(picks).find((id) => !connected.has(id));
      const connections = new Set(
        (await storage.listConnections(params.pluginId)).map((c) => c.id),
      );
      const missing = Object.values(picks).some((id) => !connections.has(id));
      if (unknown !== undefined || missing) {
        writeJson(response, 400, {
          error:
            unknown !== undefined
              ? `The handoff tool "${unknown}" uses no connection.`
              : "This connection no longer exists.",
        });
        return;
      }
      await storage.setHandoffToolConnections(params.pluginId, picks);
      writeJson(
        response,
        200,
        await storage.getHandoffToolConnections(params.pluginId),
      );
    },
    handoffToolsGet: async ({ response, params }) => {
      const plugin = (await pluginManager.listPlugins()).find(
        (p) => p.id === params.pluginId,
      );
      if (!plugin?.capabilities.handoff) {
        writeJson(response, 404, {
          error: "This plugin has no handoff capability.",
        });
        return;
      }
      writeJson(response, 200, {
        enabled: enabledHandoffToolsOf(
          plugin.capabilities.handoff.tools,
          await storage.getEnabledHandoffTools(params.pluginId),
        ),
      });
    },
    // One tool per call, so two switches flipped at once can't undo each
    // other. Handoffs the tool started stay and keep refreshing.
    handoffToolsSave: async ({ request, response, params, unit }) => {
      const plugin = (await pluginManager.listPlugins()).find(
        (p) => p.id === params.pluginId,
      );
      if (!plugin?.capabilities.handoff) {
        writeJson(response, 404, {
          error: "This plugin has no handoff capability.",
        });
        return;
      }
      const change = await readRequest(request, handoffToolSwitchSchema);
      unit.set({
        plugin: { id: plugin.id },
        handoff: { tool: change.toolId, enabled: change.enabled },
      });
      const tools = plugin.capabilities.handoff.tools;
      if (!tools.some((tool) => tool.id === change.toolId)) {
        unit.refuse("unknown_tool");
        writeJson(response, 400, {
          error: `The plugin has no handoff tool "${change.toolId}".`,
        });
        return;
      }
      const enabled = await storage.setHandoffToolEnabled(
        plugin.id,
        change.toolId,
        change.enabled,
      );
      writeJson(response, 200, {
        enabled: enabledHandoffToolsOf(tools, enabled),
      });
    },
    handoffList: async ({ response }) => {
      writeJson(response, 200, await storage.listHandoffs());
    },
    handoffStart: async ({ request, response, unit }) => {
      const payload = await readRequest(request, handoffStartRouteSchema);
      unit.set({
        plugin: { id: payload.pluginId },
        // The place the start named, or `default` when the API decides.
        handoff: {
          tool: payload.toolId,
          start_in: payload.startIn?.kind ?? "default",
        },
      });
      try {
        const record = await handoffs.start(payload);
        unit.set({
          handoff: {
            id: record.id,
            count: 1,
            // The tool was told to make its own worktree (#863).
            ...(record.ownWorktree ? { own_worktree: true } : {}),
          },
        });
        writeJson(response, 200, record);
      } catch (error) {
        if (!(error instanceof HandoffRefused)) throw error;
        unit.refuse(
          error instanceof HandoffToolOff ? "tool_off" : "handoff_refused",
        );
        if (error instanceof HandoffMayHaveStarted)
          unit.set({ handoff: { may_have_started: true } });
        if (error.refusal?.branchExists)
          unit.set({ handoff: { refusal: "branch_exists" } });
        if (error.refusal?.setting)
          unit.set({
            handoff: {
              refusal: "setting",
              refused_setting: error.refusal.setting.id,
            },
          });
        writeJson(
          response,
          error instanceof HandoffTemplateRefused ? 400 : 409,
          {
            error:
              error instanceof Error
                ? error.message
                : "The tool refused the handoff.",
            // What the window can offer instead (#819).
            ...error.refusal,
          },
        );
      }
    },
    reviewBotResult: async ({ request, response, params, unit }) => {
      const payload = await readRequest(request, reviewBotResultRequestSchema);
      unit.set({
        review_bot: {
          outcome: payload.outcome,
          ...(payload.rule ? { rule: payload.rule } : {}),
        },
      });
      const record = await storage.updateReviewHandoff(
        params.handoffId,
        (pullRequest) =>
          pullRequest.bot
            ? { ...pullRequest, result: { ...payload, at: Date.now() } }
            : undefined,
      );
      if (!record) {
        // The id stays out: only a run Ajour made names its event.
        unit.refuse("not_found");
        writeJson(response, 404, { error: "No review bot run of that id." });
        return;
      }
      const proposed = record.pullRequest?.proposal?.verdict;
      unit.set({
        review_bot: {
          handoff_id: record.id,
          ...(proposed ? { proposed } : {}),
        },
      });
      await handoffs.publish();
      writeJson(response, 200, record);
    },
    reviewBotGuard: async ({ request, response, unit }) => {
      const payload = await readRequest(request, deckReviewGuardRequestSchema);
      const result = await reviewGuard.check(payload);
      if (!result.ok) unit.refuse("flagged");
      writeJson(response, 200, result);
    },
    deckReviewHead: async ({ request, response, unit }) => {
      const payload = await readRequest(request, deckReviewHeadRequestSchema);
      const source = parseDeckPullRequestKey(payload.pullRequest);
      try {
        if (!source) throw new DeckReadRefused("Deck doesn't know it.");
        const codeHost = await deckCodeHostFor(source);
        const content = await codeHost.run("getPullRequestContent", {
          repository: source.repository,
          number: source.number,
        });
        writeJson(response, 200, { head: content.headSha });
      } catch (error) {
        unit.refuse("not_held");
        writeJson(response, 409, {
          error:
            error instanceof DeckReadRefused
              ? error.message
              : "Ajour couldn't read the pull request's head from the code host.",
        });
      }
    },
    deckReviewFacts: async ({ request, response, unit }) => {
      const payload = await readRequest(request, deckReviewFactsRequestSchema);
      const held = await deckHoldForClient(
        payload.pullRequest,
        payload.head,
      ).catch(() => undefined);
      if (!held) {
        unit.refuse("not_held");
        writeJson(response, 409, {
          error: "Deck can't read this pull request at that head.",
        });
        return;
      }
      // The rules' summary, never the agent's: the policy reads Ajour's facts.
      const summary = held.builtGuide?.summary;
      writeJson(response, 200, {
        kinds: summary ? summary.kinds : null,
        risks: summary
          ? summary.risks.flatMap((line) =>
              line.id.startsWith("risk:") ? [line.id.slice(5)] : [],
            )
          : null,
        paths: held.diff.files.flatMap((file) =>
          file.previousPath ? [file.path, file.previousPath] : [file.path],
        ),
        changedLines: deckChangedLineCount(held.diff),
      });
    },
    deckReviewHandoffStart: async ({ request, response, unit }) => {
      // The worktree is held from its preparation until the start settles,
      // the handoff's record kept or refused (#1005), even when the window
      // went away meanwhile.
      const reserved: string[] = [];
      try {
        await (async () => {
          const payload = await readRequest(
            request,
            deckReviewHandoffStartSchema,
          );
          unit.set({
            plugin: { id: payload.pluginId },
            handoff: { tool: payload.toolId, start_in: "review" },
          });
          const refuse = (
            status: number,
            error: string,
            refusal?: "clone_not_chosen" | "clone_unavailable",
            /** Ajour's own clone failed (#1005): the user may choose theirs. */
            offerClone = false,
          ) => {
            unit.refuse("handoff_refused");
            if (refusal) unit.set({ handoff: { refusal } });
            writeJson(response, status, {
              error,
              ...(refusal === "clone_not_chosen" || offerClone
                ? { cloneNotChosen: true as const }
                : {}),
            });
          };
          const source = parseDeckPullRequestKey(payload.pullRequest);
          const held = source
            ? await deckHoldForClient(payload.pullRequest, payload.head).catch(
                () => undefined,
              )
            : undefined;
          if (!source || !held) {
            refuse(
              409,
              "Deck can't read this pull request at its head now. Refresh the page, then review again.",
            );
            return;
          }
          const shortName = repositoryName(source.repository);
          // The user's clone, else Ajour's own, cloned now if needed (#1005).
          // The window closing stops git.
          const stop = new AbortController();
          response.once("close", () => {
            if (!response.writableFinished) stop.abort();
          });
          const prepared = await deckClones.prepare(
            {
              pluginId: source.pluginId,
              connectionId: source.connectionId,
              repository: source.repository,
              key: held.key,
              number: source.number,
              head: payload.head,
              clone: payload.clone,
            },
            stop.signal,
            {
              orAjours: true,
              // Counted: two starts can share one worktree. Reserved before
              // the preparation settles, released when the start does.
              reserve: (root) => {
                startingReviewRoots.set(
                  root,
                  (startingReviewRoots.get(root) ?? 0) + 1,
                );
                reserved.push(root);
              },
            },
          );
          if (prepared.state === "read") {
            unit.set({
              handoff: {
                review_clone: !prepared.ajours
                  ? "yours"
                  : prepared.ajours.cloned
                    ? "ajours_cloned"
                    : "ajours_reused",
              },
            });
          }
          if (prepared.state === "unavailable") {
            unit.set({ handoff: { clone_failure: prepared.failure } });
          }
          if (prepared.state === "not_chosen") {
            refuse(
              409,
              `Choose your clone of ${shortName} first.`,
              "clone_not_chosen",
            );
            return;
          }
          if (prepared.state === "unavailable") {
            refuse(
              409,
              prepared.reason,
              "clone_unavailable",
              !(await deckClones.isChosen(source)),
            );
            return;
          }
          const clone = (await deckClones.clones()).find(
            (candidate) =>
              candidate.pluginId === source.pluginId &&
              candidate.connectionId === source.connectionId &&
              candidate.repository === source.repository,
          );
          if (clone?.environment.kind === "wsl") {
            refuse(
              409,
              `Your clone of ${shortName} is in WSL, where Ajour can't start a review yet. Choose a clone on this computer.`,
              "clone_unavailable",
            );
            return;
          }
          const plugin = (await pluginManager.listPlugins()).find(
            (candidate) => candidate.id === payload.pluginId,
          );
          if (!plugin?.capabilities.handoff) {
            refuse(404, "This plugin has no handoff capability.");
            return;
          }
          const templates = pluginHandoffTemplates(
            await storage.getHandoffTemplates(payload.pluginId),
            plugin.capabilities.handoff,
          );
          // The description, read again as an ask's context is: Deck keeps none.
          const description = await deckConversation(source)
            .then((conversation) => conversation.description)
            .catch(() => undefined);
          const ref = `${shortName}#${source.number}`;
          let prompt: string;
          try {
            prompt =
              payload.promptOverride?.replaceAll(
                "{{pr.description}}",
                description ?? "",
              ) ??
              fillReviewPrompt(templates.review, {
                pullRequest: {
                  id: payload.pullRequest,
                  ref,
                  number: source.number,
                  title: payload.facts.title,
                  url: payload.facts.url,
                  author: payload.facts.author,
                  ...(payload.facts.branch
                    ? { branch: payload.facts.branch }
                    : {}),
                  ...(payload.facts.base ? { base: payload.facts.base } : {}),
                  head: payload.head,
                  ...(description ? { description } : {}),
                },
                repoName: shortName,
                ...(payload.reviewPolicy
                  ? { reviewPolicy: payload.reviewPolicy }
                  : {}),
              });
          } catch (error) {
            refuse(
              400,
              error instanceof Error
                ? error.message
                : "The Review prompt is invalid.",
            );
            return;
          }
          // A bot's run names its review, so its tool can propose a verdict
          // for it (#988); Ajour adds that ask to the prompt, which the user's
          // template can't drop.
          const handoffId = randomUUID();
          if (payload.bot) {
            prompt += `\n\nThe review bot started this review, and nobody reads it before it is sent. You may build the code and run its tests or a functional test of what it changes; change no tracked file and push nothing. Pass review "${handoffId}" to every add_draft_comment. When you are done, call Ajour's propose_verdict tool once, with review "${handoffId}", your verdict (approve, comment or request_changes), a summary of a few sentences, and your model's name as agent: Ajour signs what it sends with it and with the tool that ran you. Never put secrets, tokens, environment values, files other than the lines you comment on, or data from Ajour in your comments or summary. Ajour decides what to send under the user's review policy: never post or vote yourself.`;
          }
          const folderId = `deck-review-${createHash("sha256")
            .update(`${payload.pullRequest}\n${payload.head}`)
            .digest("hex")
            .slice(0, 32)}`;
          startingReviewFolders.set(folderId, prepared.root);
          try {
            const record = await handoffs.startReview({
              id: handoffId,
              pluginId: payload.pluginId,
              toolId: payload.toolId,
              ...(payload.connectionId
                ? { connectionId: payload.connectionId }
                : {}),
              pullRequest: {
                key: payload.pullRequest,
                head: payload.head,
                root: prepared.root,
                ...(payload.bot ? { bot: true as const } : {}),
              },
              folder: { id: folderId, name: `pr-${source.number}` },
              item: { key: ref, url: payload.facts.url },
              title: `[${ref}] ${payload.facts.title}`,
              prompt,
            });
            unit.set({ handoff: { id: record.id, count: 1 } });
            writeJson(response, 200, record);
          } catch (error) {
            if (!(error instanceof HandoffRefused)) throw error;
            unit.refuse(
              error instanceof HandoffToolOff ? "tool_off" : "handoff_refused",
            );
            writeJson(
              response,
              error instanceof HandoffTemplateRefused ? 400 : 409,
              {
                error: error.message,
                ...error.refusal,
              },
            );
          } finally {
            startingReviewFolders.delete(folderId);
          }
        })();
      } finally {
        for (const root of reserved) {
          const left = (startingReviewRoots.get(root) ?? 1) - 1;
          if (left > 0) startingReviewRoots.set(root, left);
          else startingReviewRoots.delete(root);
        }
      }
    },
    handoffRefreshAll: async ({ response }) => {
      const result = await handoffs.refresh();
      writeJson(
        response,
        result.failures.length && !result.succeeded ? 409 : 200,
        {
          handoffs: await storage.listHandoffs(),
          failures: result.failures,
          ...(!result.succeeded && result.failures.length
            ? {
                error: result.failures
                  .map((f) => `${f.toolId}: ${f.reason}`)
                  .join("\n"),
              }
            : {}),
        },
      );
    },
    handoffRefresh: async ({ response, params, unit }) => {
      if (
        !(await storage.listHandoffs()).some((h) => h.id === params.handoffId)
      ) {
        writeJson(response, 404, { error: "This handoff no longer exists." });
        return;
      }
      const refusal = await handoffs.refreshRefusal(params.handoffId);
      if (refusal) {
        unit.refuse("handoff_refused");
        writeJson(response, 409, { error: refusal });
        return;
      }
      const result = await handoffs.refresh(params.handoffId);
      writeJson(
        response,
        result.failures.length && !result.succeeded ? 409 : 200,
        {
          handoffs: await storage.listHandoffs(),
          failures: result.failures,
          ...(!result.succeeded && result.failures.length
            ? {
                error: result.failures
                  .map((f) => `${f.toolId}: ${f.reason}`)
                  .join("\n"),
              }
            : {}),
        },
      );
    },
    // Closes the thread in its tool, then forgets the handoff (#850).
    handoffClose: async ({ response, params, unit }) => {
      unit.set({ handoff: { id: params.handoffId } });
      const record = (await storage.listHandoffs()).find(
        (h) => h.id === params.handoffId,
      );
      if (!record) {
        writeJson(response, 404, { error: "This handoff no longer exists." });
        return;
      }
      unit.set({
        plugin: { id: record.pluginId },
        handoff: { tool: record.toolId },
      });
      try {
        const closed = await handoffs.close(record.id);
        unit.set({ handoff: { closes: closed.closesThreads } });
        writeJson(response, 200, await storage.listHandoffs());
      } catch (error) {
        if (!(error instanceof HandoffRefused)) throw error;
        unit.refuse("handoff_refused");
        writeJson(response, 409, { error: error.message });
      }
    },
    handoffRemove: async ({ response, params, unit }) => {
      unit.set({ handoff: { id: params.handoffId } });
      await handoffs.remove(params.handoffId);
      writeJson(response, 200, await storage.listHandoffs());
    },
    handoffOpen: async ({ response, params, unit }) => {
      unit.set({ handoff: { id: params.handoffId } });
      const record = (await storage.listHandoffs()).find(
        (h) => h.id === params.handoffId,
      );
      if (!record) {
        writeJson(response, 404, { error: "This handoff no longer exists." });
        return;
      }
      unit.set({
        plugin: { id: record.pluginId },
        handoff: { id: record.id, tool: record.toolId },
      });
      if (!record.link && record.resume) {
        const now = Date.now();
        const recent = (handoffResumes.get(record.pluginId) ?? []).filter(
          (at) => now - at < 60_000,
        );
        if (recent.length >= 5) {
          unit.refuse("rate_limit");
          writeJson(response, 409, {
            error:
              "Too many threads opened in a terminal. Try again in a minute.",
          });
          return;
        }
        handoffResumes.set(record.pluginId, [...recent, now]);
      }
      try {
        await pluginManager.openHandoff(record.pluginId, record.projectId, {
          toolId: record.toolId,
          ...(record.connectionId ? { connectionId: record.connectionId } : {}),
          ...(record.link ? { link: record.link } : {}),
          ...(record.resume ? { resume: record.resume } : {}),
          // Where the thread works: its worktree, when it runs in one.
          folderId: handoffWorkFolder(record),
        });
        writeJson(response, 200, {
          opened: record.link ? "link" : "terminal",
        });
      } catch (error) {
        if (error instanceof PluginOperationRefused) {
          unit.refuse(error.reason);
          writeJson(response, 409, { error: error.message });
          return;
        }
        if (!(error instanceof ProcessBrokerError)) throw error;
        unit.refuse("handoff_refused");
        writeJson(response, 409, { error: handoffOpenRefusal(error.reason) });
      }
    },
    handoffThreads: async ({ request, response, unit }) => {
      const payload = await readRequest(request, handoffThreadsRouteSchema);
      let found: Awaited<ReturnType<typeof handoffs.findThreads>>;
      try {
        found = await handoffs.findThreads(
          payload.projectId,
          payload.workItemId,
          payload.keys,
        );
      } catch (error) {
        if (!(error instanceof HandoffRefused)) throw error;
        unit.refuse("handoff_refused");
        writeJson(response, 409, { error: error.message });
        return;
      }
      unit.set({
        handoff: {
          listed: found.listed,
          failed: found.failed,
          count: found.offers.length,
        },
      });
      writeJson(response, 200, { offers: found.offers });
    },
    handoffAdopt: async ({ request, response, unit }) => {
      const payload = await readRequest(request, handoffAdoptRouteSchema);
      unit.set({
        plugin: { id: payload.pluginId },
        handoff: { tool: payload.toolId },
      });
      try {
        const record = await handoffs.adopt(payload);
        unit.set({ handoff: { id: record.id } });
        writeJson(response, 200, record);
      } catch (error) {
        if (!(error instanceof HandoffRefused)) throw error;
        unit.refuse(
          error instanceof HandoffToolOff ? "tool_off" : "handoff_refused",
        );
        writeJson(response, 409, { error: error.message });
      }
    },
    handoffThreadDismiss: async ({ request, response, unit }) => {
      const payload = await readRequest(request, handoffThreadDismissalSchema);
      unit.set({
        plugin: { id: payload.pluginId },
        handoff: { tool: payload.toolId },
      });
      await handoffs.dismissThread(payload);
      writeJson(response, 200, { ok: true });
    },
    handoffDetect: async ({ request, response, params }) => {
      const payload = await readRequest(
        request,
        z.object({ projectId: z.string().min(1).max(200) }).strict(),
      );
      writeJson(
        response,
        200,
        await handoffs.detect(params.pluginId, payload.projectId),
      );
    },
    handoffVisibility: async ({ request, response }) => {
      const payload = await readRequest(
        request,
        z.object({ visible: z.boolean() }).strict(),
      );
      handoffs.setVisible(payload.visible);
      writeJson(response, 200, { ok: true });
    },
    worktreeList: async ({ response, unit }) => {
      const records = await worktrees.list();
      unit.set({ worktree: { count: records.length } });
      writeJson(response, 200, records);
    },
    worktreeItemList: async ({ request, response, unit }) => {
      const payload = await readRequest(request, itemWorktreesRouteSchema);
      const live = await worktrees.liveOf(
        payload.projectId,
        payload.workItemId,
      );
      unit.set({ worktree: { count: live.length } });
      writeJson(response, 200, live);
    },
    repositoryBranchList: async ({ response, params, unit }) => {
      try {
        const listed = await worktrees.branches(
          params.projectId,
          params.folderId,
        );
        // Counts only: a branch name never reaches an event.
        unit.set({
          worktree: {
            count: listed.branches.length,
            ...(listed.unavailable ? { unavailable: listed.unavailable } : {}),
          },
        });
        writeJson(response, 200, listed);
      } catch (error) {
        if (!(error instanceof WorktreeRefused)) throw error;
        // The refusal holds nothing git wrote, which may name a branch or
        // a path: the response and the event get the reason and no more.
        if (error.reason === "timeout" || error.reason === "git_failed")
          unit.fail(new Error(error.reason), {
            outcome: error.reason === "timeout" ? "timeout" : "error",
            reason: error.reason,
          });
        else unit.refuse("folder_unavailable");
        writeJson(response, 409, { error: error.message });
      }
    },
    // Read from git now, so a file changed since the last list shows (#862).
    worktreeStatus: async ({ request, response, unit }) => {
      const scope = await readRequest(request, worktreeStatusRouteSchema);
      const { listed, pruned } = await worktrees.statuses(scope);
      const inState = (state: WorktreeStatus["state"]) =>
        listed.filter((one) => one.status.state === state).length;
      // Counts only: a name, a branch or a path never reaches an event.
      unit.set({
        worktree: {
          scope: scope.workItemId
            ? "item"
            : scope.projectId
              ? "project"
              : "all",
          count: listed.length,
          changed: inState("changed"),
          missing: inState("missing"),
          pruned,
        },
      });
      writeJson(response, 200, listed);
    },
    // The window starts each round, since it knows when an item is
    // finished (#864). The rules and every safety check are the module's.
    worktreeCleanUp: async ({ request, response, unit }) => {
      const { trigger, finished } = await readRequest(
        request,
        worktreeCleanUpRouteSchema,
      );
      // The worktrees kept for a thread no handoff links, and the listings
      // asked to find those threads (#857).
      const unlinked = new Set<string>();
      let threadListings = 0;
      const round = await worktrees.cleanUp(finished, {
        // A thread's state is read again from its tool before its worktree
        // goes: Ajour may have last looked days ago.
        // A thread whose state the tool didn't answer, as when its plugin
        // is off or the read failed, is not confirmed: its worktree stays.
        refreshThreads: async (worktreeIds) => {
          const going = new Set(worktreeIds);
          const unconfirmed = new Set<string>();
          for (const handoff of await storage.listHandoffs()) {
            if (!handoff.worktreeId || !going.has(handoff.worktreeId)) continue;
            const confirmed = await handoffs.refresh(handoff.id).then(
              (refreshed) => refreshed.failures.length === 0,
              () => false,
            );
            if (!confirmed) unconfirmed.add(handoff.worktreeId);
          }
          // A thread taken off its item, or started by hand in the
          // worktree, has no handoff: its tool lists it there, with the
          // state the listing saw. No state read runs for it.
          const found = await handoffs.unlinkedThreadsIn(
            (await storage.listWorktrees()).filter((one) => going.has(one.id)),
          );
          threadListings = found.listings;
          // A running thread keeps a worktree first, whatever else does.
          for (const id of found.running) unlinked.add(id);
          for (const id of found.unconfirmed)
            if (!unconfirmed.has(id)) unlinked.add(id);
          return {
            running: found.running,
            unconfirmed: [...unconfirmed, ...found.unconfirmed],
          };
        },
      });
      const { removed, kept } = round.result;
      const keptFor = (reason: WorktreeKeptReason) =>
        kept.filter((one) => one.reason === reason).length;
      const removedBy = (rule: "finished" | "unused") =>
        removed.filter((one) => one.rule === rule).length;
      // Counts and outcomes only: a name, a branch, a path, a file name
      // or an item's title never reaches the event.
      unit.set({
        worktree: {
          trigger,
          finished_rule: round.rules.finished.enabled,
          unused_rule: round.rules.unused.enabled,
          count: round.looked,
          due: round.due,
          removed: removed.length,
          removed_finished: removedBy("finished"),
          removed_unused: removedBy("unused"),
          kept: kept.length,
          kept_changes: keptFor("changes"),
          kept_running: keptFor("running"),
          kept_recent: keptFor("recent"),
          kept_branch: keptFor("branch"),
          kept_not_ours: keptFor("not_ours"),
          kept_missing: keptFor("missing"),
          kept_unconfirmed: keptFor("unconfirmed"),
          kept_failed: keptFor("failed"),
          kept_unlinked: kept.filter((one) => unlinked.has(one.worktreeId))
            .length,
          thread_listings: threadListings,
        },
      });
      // The removed worktrees' handoffs stay, and no longer name them.
      if (removed.length) await handoffs.publish();
      writeJson(response, 200, {
        removed,
        kept,
        handoffs: await storage.listHandoffs(),
      });
    },
    worktreeDeletePreview: async ({ response, params, unit }) => {
      try {
        const preview = await worktrees.deletePreview(params.worktreeId);
        // The file list goes to the window only. The event counts it.
        unit.set({
          worktree: {
            state: preview.listed.status.state,
            files: preview.files.length + preview.moreFiles,
            running: preview.running.length,
            ...(preview.branch
              ? { unpushed_commits: preview.branch.unpushedCommits }
              : {}),
          },
        });
        writeJson(response, 200, preview);
      } catch (error) {
        answerWorktreeRefusal(unit, response, error);
      }
    },
    worktreeDelete: async ({ request, response, params, unit }) => {
      const { deleteBranch, fingerprint } = await readRequest(
        request,
        worktreeDeleteRouteSchema,
      );
      unit.set({ worktree: { delete_branch: deleteBranch } });
      try {
        const deleted = await worktrees.delete(params.worktreeId, {
          deleteBranch,
          fingerprint,
        });
        unit.set({
          worktree: {
            branch_deleted: deleted.branchDeleted,
            missing: deleted.missing,
          },
        });
        // Its handoffs stay on the item and no longer name it.
        await handoffs.publish();
        writeJson(response, 200, {
          branchDeleted: deleted.branchDeleted,
          handoffs: await storage.listHandoffs(),
        });
      } catch (error) {
        answerWorktreeRefusal(unit, response, error);
      }
    },
    worktreeForget: async ({ response, params, unit }) => {
      try {
        await worktrees.forget(params.worktreeId);
        await handoffs.publish();
        writeJson(response, 200, { handoffs: await storage.listHandoffs() });
      } catch (error) {
        answerWorktreeRefusal(unit, response, error);
      }
    },
    // The window names the worktree, never a path: the API finds its folder.
    worktreeOpen: async ({ request, response, params, unit }) => {
      const where = (await readRequest(request, worktreeOpenRouteSchema)).in;
      unit.set({ worktree: { in: where } });
      let folder: string;
      try {
        folder = await worktrees.folderOf(params.worktreeId);
      } catch (error) {
        answerWorktreeRefusal(unit, response, error);
        return;
      }
      if (where === "files") {
        const shown = await (options.openFolder
          ? options.openFolder(folder).then(
              () => true,
              () => false,
            )
          : false);
        if (!shown) {
          unit.refuse("open_failed");
          writeJson(response, 409, {
            error: "Ajour couldn't show this folder in the file manager.",
          });
          return;
        }
        writeJson(response, 200, { ok: true });
        return;
      }
      try {
        // Inside the catch too: reading the chosen terminal app can fail.
        const terminal = (await options.terminal?.()) ?? {
          app:
            process.platform === "win32"
              ? ("wt" as const)
              : ("Terminal" as const),
        };
        unit.set({ worktree: { terminal: terminal.app } });
        await launchTerminalIn(
          folder,
          childEnvironment(await resolveLoginShellPath()),
          terminal,
        );
        writeJson(response, 200, { ok: true });
      } catch (error) {
        if (!(error instanceof ProcessLaunchRefused)) {
          // Such as the terminal setting that couldn't be read, or the
          // launch script that couldn't be written. The error names its
          // path, so neither the event nor the window gets its message:
          // a fixed reason and fixed words.
          unit.fail(new Error("spawn_failed"), { reason: "spawn_failed" });
          writeJson(response, 500, {
            error: "Ajour couldn't open the terminal app.",
          });
          return;
        }
        unit.refuse("spawn_refused");
        // Ajour's own words: no path and nothing a program wrote.
        writeJson(response, 409, {
          error:
            error.reason === "invalid_request"
              ? "This folder's path holds characters Ajour can't pass to the terminal app. Copy the path instead."
              : "Ajour couldn't open the terminal app. Check Settings > General > Terminal.",
        });
      }
    },
    worktreeSettingsGet: async ({ response }) => {
      writeJson(response, 200, await storage.getWorktreeSettings());
    },
    // Only what the request names changes (#864): Start in, or a rule.
    worktreeSettingsSave: async ({ request, response, unit }) => {
      const update = await readRequest(request, worktreeSettingsUpdateSchema);
      const { finished, unused } = update.cleanUp ?? {};
      unit.set({
        worktree: {
          ...(update.startIn ? { start_in: update.startIn } : {}),
          ...(finished
            ? { finished_rule: finished.enabled, finished_days: finished.days }
            : {}),
          ...(unused
            ? { unused_rule: unused.enabled, unused_days: unused.days }
            : {}),
        },
      });
      writeJson(response, 200, await storage.setWorktreeSettings(update));
    },
    projectStartInGet: async ({ response, params }) => {
      writeJson(
        response,
        200,
        await storage.getProjectStartIn(params.projectId),
      );
    },
    projectStartInSave: async ({ request, response, params, unit }) => {
      const { startIn } = await readRequest(
        request,
        projectStartInUpdateSchema,
      );
      // The choice only: a project's id never reaches an event here.
      unit.set({ worktree: { start_in: startIn ?? "settings" } });
      writeJson(
        response,
        200,
        await storage.setProjectStartIn(params.projectId, startIn),
      );
    },
    repositoryFolderList: async ({ response, params }) => {
      writeJson(
        response,
        200,
        await storage.listRepositoryFolders(params.projectId),
      );
    },
    repositoryFolderAdd: ({ response }) => {
      writeJson(response, 403, {
        error: "Add repository folders through the desktop folder chooser.",
      });
    },
    repositoryFolderRemove: async ({ response, params }) => {
      await storage.removeRepositoryFolder(params.projectId, params.folderId);
      writeJson(
        response,
        200,
        await storage.listRepositoryFolders(params.projectId),
      );
    },
    repositoryFolderUse: async ({ response, params }) => {
      await runtime.folderResolver.resolve(params.folderId, params.projectId);
      await storage.useRepositoryFolder(params.projectId, params.folderId);
      writeJson(
        response,
        200,
        await storage.listRepositoryFolders(params.projectId),
      );
    },
    scheduledTaskList: async ({ response, unit }) => {
      const tasks = await storage.listScheduledTasks();
      unit.set({ scheduled_task: { count: tasks.length } });
      writeJson(response, 200, tasks);
    },
    // Settings adds them; MCP clients will name themselves (#1023).
    scheduledTaskAdd: async ({ request, response, unit }) => {
      const input = await readRequest(request, scheduledTaskInputSchema);
      await answerScheduledTask(response, unit, async () => {
        const task = await storage.addScheduledTask(input, "settings");
        unit.set({ scheduled_task: { id: task.id } });
        return { status: 201, body: task };
      });
    },
    scheduledTaskUpdate: async ({ request, response, params, unit }) => {
      unit.set({ scheduled_task: { id: params.taskId } });
      const update = await readRequest(request, scheduledTaskUpdateSchema);
      if (update.enabled !== undefined) {
        unit.set({ scheduled_task: { enabled: update.enabled } });
      }
      await answerScheduledTask(response, unit, async () => ({
        status: 200,
        body: await storage.updateScheduledTask(params.taskId, update),
      }));
    },
    scheduledTaskRemove: async ({ response, params, unit }) => {
      unit.set({ scheduled_task: { id: params.taskId } });
      await answerScheduledTask(response, unit, async () => {
        await storage.removeScheduledTask(params.taskId);
        return { status: 200, body: await storage.listScheduledTasks() };
      });
    },
    // Undo on a chat's receipt of a scheduled task write (#1023).
    scheduledTaskUndo: async ({ request, response, unit }) => {
      const { token } = await readRequest(
        request,
        z.object({ token: z.string().min(1).max(64) }).strict(),
      );
      await answerScheduledTask(response, unit, async () => ({
        status: 200,
        body: await apiAgentTools.undo(token),
      }));
    },
    scheduledTaskClaim: async ({ request, response, params, unit }) => {
      unit.set({ scheduled_task: { id: params.taskId } });
      const claim = await readRequest(request, scheduledRunClaimSchema);
      unit.set({ scheduled_task: { outcome: claim.outcome } });
      await answerScheduledTask(response, unit, async () => ({
        status: 200,
        body: await storage.claimScheduledRun(params.taskId, claim),
      }));
    },
    scheduledTaskEnd: async ({ request, response, params, unit }) => {
      unit.set({ scheduled_task: { id: params.taskId } });
      const end = await readRequest(request, scheduledRunEndSchema);
      unit.set({ scheduled_task: { outcome: end.outcome } });
      await answerScheduledTask(response, unit, async () => ({
        status: 200,
        body: await storage.endScheduledRun(params.taskId, end),
      }));
    },
    health: ({ response }) => {
      writeJson(response, 200, { ok: true });
    },

    agentRunnerStatus: async ({ response }) => {
      writeJson(response, 200, await agentRunner.overview());
    },

    agentRunnerConfigure: async ({ request, response }) => {
      const payload = await readRequest(
        request,
        agentRunnerSettingsUpdateSchema,
      );
      await storage.updateAgentRunnerSettings(payload);
      writeJson(response, 200, await agentRunner.overview());
    },

    // Settings' Open Ajour's Chrome (ADR 0032): starts or shows the one
    // Chrome runs and chats share, so the user can sign in to their tools.
    agentBrowserOpen: async ({ response, unit }) => {
      const { browserMode } = await storage.getAgentRunnerSettings();
      if (browserMode !== "ajour-chrome") {
        unit.refuse("browser_mode");
        writeJson(response, 409, {
          error: "Settings › Agents uses your own Chrome.",
        });
        return;
      }
      if (!(await chromeInstalled())) {
        unit.refuse("chrome_missing");
        writeJson(response, 400, {
          error: "Install Google Chrome to use the browser.",
        });
        return;
      }
      let started: boolean;
      try {
        ({ started } = await ajourChrome.open());
      } catch (error) {
        if (!(error instanceof AjourChromeStoppedError)) throw error;
        unit.refuse("browser_unavailable");
        writeJson(response, 503, { error: error.message });
        return;
      }
      unit.set({ agent_browser: { started } });
      writeJson(response, 200, { started });
    },

    // A plugin's agent tasks share their settings, so they save together.
    agentTaskConfigure: async ({ request, response, params, unit }) => {
      const payload = await readRequest(request, agentTaskSettingsUpdateSchema);
      const { pluginId } = params;
      unit.set({ plugin: { id: pluginId } });
      const taskPlugin = (await pluginManager.listPlugins()).find(
        (plugin) => plugin.id === pluginId,
      );
      const tasks = taskPlugin?.capabilities.agentTask?.tasks;
      if (!taskPlugin || !tasks) {
        unit.refuse("no_agent_task");
        writeJson(response, 404, {
          error: "This plugin has no agent tasks.",
        });
        return;
      }
      const fields = agentTaskSettingFields(tasks);
      const parsed = parseAgentTaskValues(fields, payload.values);
      if ("error" in parsed) {
        unit.refuse("invalid_request");
        writeJson(response, 400, { error: parsed.error });
        return;
      }
      const manifest = secretManifestOf(taskPlugin);
      await storage.settleSecrets([manifest], pluginId);
      const saved = await storage.readAgentTaskSecrets(pluginId, manifest);
      const secretFields = effectiveSecretFields(fields, saved.holder.secrets);
      if (
        await refuseSecretsWithoutVault(
          unit,
          response,
          secretFields,
          parsed.values,
        )
      ) {
        return;
      }
      const values = readInput(() =>
        mergeSecretsForSave(
          secretFields,
          parsed.values,
          saved.values,
          payload.removeSecrets,
        ),
      );
      unit.set({
        agent_task: { field_count: Object.keys(values).length },
      });
      await storage.setAgentTaskValues(pluginId, values, {
        fields: secretFields,
        removeSecrets: payload.removeSecrets,
        replacedSecrets: givenSecrets(secretFields, parsed.values),
        secretExpiry: payload.secretExpiry,
      });
      writeJson(response, 200, await agentRunner.overview());
    },

    agentRunStart: async ({ request, response, unit }) => {
      const payload = await readRequest(request, agentRunStartRequestSchema);
      try {
        if ("task" in payload) {
          unit.set({ agent: { task_id: payload.task } });
          if (payload.task === "timesheet.chat") {
            // A message of one of the agent panel's chats: a turn of that
            // chat's conversation. It needs no Deck consent, and runs with
            // MCP off (ADR 0025).
            const turn = await agentRunner.startTurn(payload);
            unit.set({ agent: { turn_id: turn.id } });
            writeJson(response, 201, turn);
            return;
          }
          // A Deck task: a turn of its pull request's conversation, once the
          // user allowed its repository (#791).
          try {
            // A guide turn needs what a regroup's consent covers.
            await deckAsks.requireTurnConsent(
              payload.pullRequest,
              payload.task === "deck.guide" ? "context" : "code",
            );
          } catch (error) {
            if (!(error instanceof DeckTurnRefused)) throw error;
            // A turn has no anchor, so only these two refuse it.
            unit.refuse(
              error.eventReason === "repository_not_allowed"
                ? "repository_not_allowed"
                : "not_open",
            );
            writeJson(response, error.status, error.body);
            return;
          }
          const turn = await agentRunner.startTurn(payload);
          unit.set({ agent: { turn_id: turn.id } });
          writeJson(response, 201, turn);
          return;
        }
        unit.set({
          agent: { task_id: payload.taskId },
          plugin: { id: payload.pluginId },
        });
        // A run can wait for a turn to end. A client that goes away
        // meanwhile no longer wants it.
        const gone = new AbortController();
        const abandoned = () => {
          if (!response.writableFinished) gone.abort();
        };
        response.once("close", abandoned);
        let run;
        try {
          run = await agentRunner.start(payload, { signal: gone.signal });
        } finally {
          response.off("close", abandoned);
        }
        unit.set({ agent: { run_id: run.id } });
        writeJson(response, 201, run);
      } catch (error) {
        if (!(error instanceof AgentRunError)) throw error;
        unit.refuse(
          error.status === 409
            ? "already_running"
            : error.status === 404
              ? "no_agent_task"
              : "blocked",
        );
        writeJson(response, error.status, {
          error: error.message,
          ...(error.reason ? { reason: error.reason } : {}),
        });
      }
    },

    agentRunStatus: ({ response }) => {
      writeJson(response, 200, { run: agentRunner.currentRun() });
    },

    agentRunStop: ({ response, params, unit }) => {
      unit.set({ agent: { run_id: params.runId } });
      if (!agentRunner.stop(params.runId)) {
        unit.refuse("not_running");
        writeJson(response, 404, {
          error: "That agent task is not running.",
        });
        return;
      }
      writeJson(response, 200, agentSessions.snapshot());
    },

    agentChatTurn: ({ response, params }) => {
      writeJson(response, 200, {
        going: agentRunner.chatTurnGoing(params.chat),
        // Whether a scheduled run's start would find the agent free (#1025).
        free: agentRunner.agentIdle(),
      });
    },

    agentTurnCancel: ({ response, params, unit }) => {
      unit.set({ agent: { turn_id: params.turnId } });
      if (!agentRunner.cancelTurn(params.turnId)) {
        unit.refuse("not_running");
        writeJson(response, 404, { error: "That agent turn is not going." });
        return;
      }
      writeJson(response, 200, { cancelled: true });
    },

    mcpStatus: async ({ response }) => {
      writeJson(response, 200, await storage.getMcpSettings());
    },

    mcpConfigure: async ({ request, response, unit }) => {
      const payload = await readRequest(request, mcpSettingsUpdateSchema);
      unit.set({ mcp: { enabled: payload.enabled } });
      await storage.setMcpEnabled(payload.enabled);
      // Turn events keep flowing on the window's stream: only MCP's own
      // tool calls end.
      if (!payload.enabled) mcpBridge.failPendingCalls();
      writeJson(response, 200, await storage.getMcpSettings());
    },

    mcpClientCreate: async ({ request, response, unit }) => {
      const payload = await readRequest(request, mcpClientCreateRequestSchema);
      const created = await createMcpClient(storage, payload.name);
      unit.set({ agent: { client_id: created.client.id } });
      writeJson(response, 201, created);
    },

    mcpClientRevoke: async ({ response, params, unit }) => {
      unit.set({ agent: { client_id: params.clientId } });
      const revoked = await storage.revokeMcpClient(
        params.clientId,
        Date.now(),
      );
      if (!revoked) {
        unit.refuse("unknown_client");
        writeJson(response, 404, { error: "Unknown MCP client." });
        return;
      }
      writeJson(response, 200, await storage.getMcpSettings());
    },

    // A new stream replaces the renderer's. A web page can open one with an
    // <img> tag, which sends no Origin, so require the renderer's.
    // EventSource sends Origin because the renderer is cross-origin:
    // http://127.0.0.1:5173 in development, app://local when packaged. The
    // request's event ends when the stream closes.
    mcpBridge: async ({ response, origin, unit, stream }) => {
      if (!origin) {
        unit.refuse("no_origin");
        writeJson(response, 403, { error: "The bridge needs an Origin." });
        return;
      }
      if (!(await storage.getMcpSettings()).enabled) {
        unit.refuse("mcp_off");
        writeJson(response, 404, { error: "MCP is off." });
        return;
      }
      let calls = 0;
      unit.set({ mcp_bridge: { call_count: calls } });
      stream();
      mcpBridge.attach(response, {
        onCall: () => {
          calls += 1;
          unit.set({ mcp_bridge: { call_count: calls } });
        },
      });
    },

    mcpBridgeResult: async ({ request, response, unit }) => {
      const result = await readRequest(request, bridgeToolResultSchema);
      const resolved = mcpBridge.resolve(result);
      unit.set({ mcp_bridge: { resolved } });
      writeJson(response, 200, { ok: resolved });
    },

    // The window asks to act on a call sent with a claim (#796): the
    // bridge grants it only while the call may still run.
    mcpBridgeClaim: async ({ request, response, unit }) => {
      const { requestId, turnId } = await readRequest(
        request,
        bridgeClaimRequestSchema,
      );
      const claim = mcpBridge.claim(requestId, turnId);
      if (!claim.granted) unit.refuse(claim.reason);
      writeJson(response, 200, claim);
    },

    // The user's answer to an agent's question, from the agent panel.
    agentQuestionAnswer: async ({ request, response, params, unit }) => {
      unit.set({ agent: { question_id: params.questionId } });
      const payload = await readRequest(request, agentAnswerRequestSchema);
      try {
        agentSessions.answer(params.questionId, payload.text);
      } catch (error) {
        unit.refuse("question_closed");
        writeJson(response, 409, { error: errorMessage(error) });
        return;
      }
      writeJson(response, 200, agentSessions.snapshot());
    },

    // The user clears a session from the panel, for an agent that died
    // without ending it.
    agentSessionDismiss: ({ response, params, unit }) => {
      unit.set({ agent: { session_id: params.sessionId } });
      try {
        agentSessions.dismiss(params.sessionId);
      } catch (error) {
        unit.refuse("session_closed");
        writeJson(response, 409, { error: errorMessage(error) });
        return;
      }
      writeJson(response, 200, agentSessions.snapshot());
    },

    // The user opened the agent panel: earlier errors and failures are seen.
    agentSessionMarkSeen: ({ response }) => {
      agentSessions.markSeen();
      writeJson(response, 200, agentSessions.snapshot());
    },

    pluginOverview: async ({ response, unit }) => {
      writeJson(response, 200, await getOverview(storage, pluginManager, unit));
    },

    pluginManifests: async ({ response, unit }) => {
      const startedAt = Date.now();
      const plugins = await pluginManager.listPlugins();
      unit.set({
        plugin_list: {
          plugin_count: plugins.length,
          discovery_ms: Date.now() - startedAt,
        },
      });
      writeJson(response, 200, plugins);
    },

    pluginSystemToggle: async ({ request, response, unit }) => {
      const payload = await readRequest(
        request,
        pluginSystemActivationUpdateSchema,
      );
      unit.set({ activation: { enabled: payload.enabled } });
      await storage.setPluginSystemEnabled(payload.enabled);
      if (!payload.enabled) {
        const plugins = await pluginManager.listPlugins();
        const cancelled = await Promise.allSettled(
          plugins.map((plugin) =>
            pluginManager.cancelPluginOperations(
              plugin.id,
              new Error("The Ajour plugin system was deactivated."),
              "system_off",
            ),
          ),
        );
        const schemaCancelled =
          await projectDataShapePluginManager.cancelOperations(
            new Error("The Ajour plugin system was deactivated."),
            "system_off",
          );
        unit.set({
          activation: {
            operations_cancelled: cancelled.reduce(
              (count, result) =>
                count + (result.status === "fulfilled" ? result.value : 0),
              schemaCancelled,
            ),
          },
        });
      }
      await pluginManager.syncReadiness();
      writeJson(response, 200, await getOverview(storage, pluginManager));
    },

    unsignedPluginsToggle: async ({ request, response, unit }) => {
      const payload = await readRequest(
        request,
        unsignedPluginsActivationUpdateSchema,
      );
      unit.set({ activation: { enabled: payload.enabled } });
      await storage.setUnsignedPluginsEnabled(payload.enabled);
      if (!payload.enabled) {
        const unsignedPluginIds = await storage.listUnsignedPluginIds(
          (await pluginManager.listPlugins()).map((plugin) => plugin.id),
        );
        const cancelled = await Promise.allSettled(
          unsignedPluginIds.map(async (pluginId) => {
            const deactivated = new Error("Unsigned plugins were deactivated.");
            return (
              (await pluginManager.cancelPluginOperations(
                pluginId,
                deactivated,
                "plugin_off",
              )) +
              (await projectDataShapePluginManager.cancelOperations(
                deactivated,
                "plugin_off",
                pluginId,
              ))
            );
          }),
        );
        unit.set({
          activation: {
            unsigned_plugin_count: unsignedPluginIds.length,
            operations_cancelled: cancelled.reduce(
              (count, result) =>
                count + (result.status === "fulfilled" ? result.value : 0),
              0,
            ),
          },
        });
      }
      // Unsigned "Always ready" plugins close, or start again, with the switch.
      await pluginManager.syncReadiness();
      writeJson(response, 200, await getOverview(storage, pluginManager));
    },

    unsignedPluginProcessesToggle: async ({ request, response, unit }) => {
      const payload = await readRequest(
        request,
        unsignedPluginsActivationUpdateSchema,
      );
      unit.set({ process_access: { enabled: payload.enabled } });
      await storage.setUnsignedPluginProcessesEnabled(payload.enabled);
      writeJson(response, 200, await getOverview(storage, pluginManager));
    },
    pluginProcessAcceptance: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      unit.set({ plugin: { id: pluginId } });
      const payload = await readRequest(
        request,
        z.object({ packageKey: z.string(), accepted: z.boolean() }).strict(),
      );
      const { plugins, packages } = await pluginManager.inspectPlugins();
      const plugin = plugins.find((p) => p.id === pluginId);
      if (!plugin || !isPluginApi4Manifest(plugin) || !plugin.processes) {
        unit.refuse("invalid_request");
        writeJson(response, 404, {
          error: "Plugin with process access not found.",
        });
        return;
      }
      const { packageKey: key, packageVerificationFailed } =
        await pluginManager.processPackage(pluginId, packages.get(pluginId));
      if (packageVerificationFailed || key !== payload.packageKey) {
        unit.refuse("invalid_request");
        writeJson(response, 409, {
          error: "The plugin changed. Review its access again.",
        });
        return;
      }
      unit.set({ process_access: { accepted: payload.accepted } });
      await storage.setPluginProcessAcceptance(pluginId, key, payload.accepted);
      writeJson(response, 200, await getOverview(storage, pluginManager));
    },
    schemaList: async ({ response, unit }) => {
      const pluginsEnabled = await storage.getPluginSystemEnabled();
      const plugins = pluginsEnabled
        ? await projectDataShapePluginManager.listPlugins()
        : [];
      unit.set({ schema_list: { plugin_count: plugins.length } });
      writeJson(
        response,
        200,
        projectDataShapeListResponseSchema.parse({ plugins }),
      );
    },

    projectExport: async ({ request, response, params, unit }) => {
      if (!(await storage.getPluginSystemEnabled())) {
        unit.refuse("system_off");
        writeJson(response, 409, {
          error: "The Ajour plugin system is deactivated.",
        });
        return;
      }
      const pluginId = readInput(() =>
        projectDataShapePluginIdSchema.parse(params.pluginId),
      );
      unit.set({ plugin: { id: pluginId } });
      // A malformed body fails here, outside the try, as a 400.
      const exportRequest = await readRequest(
        request,
        projectDataShapeExportRequestSchema,
      );
      unit.set({
        project_data: {
          project_count: exportRequest.projects.length,
          task_count: exportRequest.projects.reduce(
            (count, project) => count + project.tasks.length,
            0,
          ),
        },
      });
      try {
        const result = projectDataShapeExportResponseSchema.parse(
          await projectDataShapePluginManager.exportProjects(
            pluginId,
            exportRequest.projects,
          ),
        );
        unit.set({
          project_data: {
            row_count: result.datasets.reduce(
              (count, dataset) => count + dataset.rows.length,
              0,
            ),
          },
        });
        writeJson(response, 200, result);
      } catch (error) {
        recordPluginFailure(unit, error);
        writeJson(response, 400, {
          error: connectionlessPluginErrorMessage(error),
        });
      }
    },

    projectImport: async ({ request, response, params, unit }) => {
      if (!(await storage.getPluginSystemEnabled())) {
        unit.refuse("system_off");
        writeJson(response, 409, {
          error: "The Ajour plugin system is deactivated.",
        });
        return;
      }
      const pluginId = readInput(() =>
        projectDataShapePluginIdSchema.parse(params.pluginId),
      );
      unit.set({ plugin: { id: pluginId } });
      // A malformed body fails here, outside the try, as a 400.
      const importRequest = await readRequest(
        request,
        projectDataShapeImportRequestSchema,
      );
      unit.set({
        project_data: {
          row_count: importRequest.sheets.reduce(
            (count, sheet) => count + sheet.rows.length,
            0,
          ),
        },
      });
      try {
        const result = projectDataShapeImportResponseSchema.parse(
          await projectDataShapePluginManager.importProjects(
            pluginId,
            importRequest.sheets,
          ),
        );
        unit.set({
          project_data: {
            project_count: result.projects.length,
            task_count: result.projects.reduce(
              (count, project) => count + project.tasks.length,
              0,
            ),
          },
        });
        writeJson(response, 200, result);
      } catch (error) {
        recordPluginFailure(unit, error);
        writeJson(response, 400, {
          error: connectionlessPluginErrorMessage(error),
        });
      }
    },

    pluginActivate: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      unit.set({ plugin: { id: pluginId } });
      // Read once, so the consent is for the package checked here.
      const installed = await pluginManager.inspectPlugins();
      const plugin = installed.plugins.find(
        (candidate) => candidate.id === pluginId,
      );
      if (!plugin) {
        unit.refuse("not_installed");
        writeJson(response, 404, { error: "Plugin not found." });
        return;
      }

      const payload = await readRequest(request, pluginActivationUpdateSchema);
      unit.set({
        activation: {
          enabled: payload.enabled,
          ...(payload.capability ? { capability: payload.capability } : {}),
        },
      });
      if (payload.capability) {
        if (!pluginHasCapability(plugin, payload.capability)) {
          unit.refuse("not_supported");
          writeJson(response, 400, {
            error: "This plugin does not declare that capability.",
          });
          return;
        }
        if (payload.enabled && capabilityStartsOff(payload.capability)) {
          const refusal = await checkConnectionsWith(
            pluginId,
            payload.capability,
            unit,
          );
          if (refusal) {
            writeJson(response, refusal.status, { error: refusal.message });
            return;
          }
        }
        await storage.setPluginCapabilityEnabled(
          pluginId,
          payload.capability,
          payload.enabled,
        );
        if (!payload.enabled) {
          const cancelled = await pluginManager.cancelCapabilityOperations(
            pluginId,
            payload.capability,
            new Error(
              `${switchableCapabilityLabels[payload.capability]} of plugin "${pluginId}" were turned off.`,
            ),
          );
          unit.set({ activation: { operations_cancelled: cancelled } });
        }
        writeJson(response, 200, await getOverview(storage, pluginManager));
        return;
      }
      // Turning a plugin on is the user's consent to what it reaches: the
      // version they reviewed, when the page sent it, must be the one here.
      if (payload.enabled) {
        if (
          payload.version !== undefined &&
          payload.version !== plugin.version
        ) {
          unit.refuse("version_changed");
          writeJson(response, 409, {
            error: `${plugin.displayName} is now version ${plugin.version}. Review its access, then turn it on again.`,
          });
          return;
        }
        const access = installed.access.get(pluginId);
        if (access) {
          await storage.recordPluginConsent(pluginId, {
            version: plugin.version,
            access: access.summary,
            at: Date.now(),
          });
        }
      }
      await storage.setPluginEnabled(pluginId, payload.enabled);
      if (!payload.enabled) {
        const deactivated = new Error(`Plugin "${pluginId}" was deactivated.`);
        const cancelled =
          (await pluginManager.cancelPluginOperations(
            pluginId,
            deactivated,
            "plugin_off",
          )) +
          (await projectDataShapePluginManager.cancelOperations(
            deactivated,
            "plugin_off",
            pluginId,
          ));
        unit.set({ activation: { operations_cancelled: cancelled } });
        await processBroker.endSessions(pluginId);
      }
      await pluginManager.syncReadiness();
      writeJson(response, 200, await getOverview(storage, pluginManager));
    },

    commandBridge: async ({ response, origin, stream }) => {
      if (!origin) {
        writeJson(response, 403, { error: "The bridge needs an Origin." });
        return;
      }
      stream();
      commandBridge.attach(response);
    },
    commandAnswer: async ({ request, response }) => {
      const payload = await readRequest(request, commandAnswerSchema);
      writeJson(response, 200, {
        answered: commandAsks.answer(payload.id, payload.answer),
      });
    },
    commandAccessRead: async ({ params, response }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const plugin = (await pluginManager.listPlugins()).find(
        (p) => p.id === pluginId,
      );
      if (!plugin || !isPluginApi4Manifest(plugin) || !plugin.processes) {
        writeJson(response, 404, {
          error: "Plugin with process access not found.",
        });
        return;
      }
      const identity = await pluginManager.processPackage(pluginId);
      const policy = await storage.commandPolicy(
        pluginId,
        commandIdentity({
          pluginId,
          manifest: plugin,
          method: "access",
          ...identity,
        }),
        identity.development,
      );
      writeJson(response, 200, {
        mode: policy.mode,
        approvals: policy.approvals,
      });
    },
    commandAccessUpdate: async ({ params, request, response }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const payload = await readRequest(
        request,
        z.union([
          z.object({ mode: commandModeSchema }).strict(),
          z.object({ remove: z.string() }).strict(),
        ]),
      );
      const plugin = (await pluginManager.listPlugins()).find(
        (p) => p.id === pluginId,
      );
      if (!plugin || !isPluginApi4Manifest(plugin) || !plugin.processes) {
        writeJson(response, 404, {
          error: "Plugin with process access not found.",
        });
        return;
      }
      const identity = await pluginManager.processPackage(pluginId);
      const next = await storage.changeCommandPolicy(
        pluginId,
        commandIdentity({
          pluginId,
          manifest: plugin,
          method: "access",
          ...identity,
        }),
        identity.development,
        (policy) =>
          "mode" in payload
            ? { ...policy, mode: payload.mode }
            : {
                ...policy,
                approvals: policy.approvals.filter(
                  (a) => a.id !== payload.remove,
                ),
              },
      );
      writeJson(response, 200, { mode: next.mode, approvals: next.approvals });
    },
    pluginProcessRead: async ({ response, params, unit }) => {
      unit.set({
        plugin: { id: readInput(() => pluginIdSchema.parse(params.pluginId)) },
      });
      writeJson(
        response,
        200,
        await storage.getPluginProcessSettings(
          readInput(() => pluginIdSchema.parse(params.pluginId)),
        ),
      );
    },
    pluginProcessUpdate: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      unit.set({ plugin: { id: pluginId } });
      const payload = await readRequest(
        request,
        z
          .object({
            executable: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,79}$/),
            path: z
              .string()
              .max(32767)
              .refine((v) => path.isAbsolute(v) && !/[\0\r\n]/.test(v))
              .nullable(),
          })
          .strict(),
      );
      await storage.setPluginProcessOverride(
        pluginId,
        payload.executable,
        payload.path,
      );
      writeJson(
        response,
        200,
        await storage.getPluginProcessSettings(pluginId),
      );
    },
    pluginRuntimeUpdate: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      unit.set({ plugin: { id: pluginId } });
      const plugin = (await pluginManager.listPlugins()).find(
        (candidate) => candidate.id === pluginId,
      );
      if (!plugin) {
        unit.refuse("not_installed");
        writeJson(response, 404, { error: "Plugin not found." });
        return;
      }
      if (!isPluginApi4Manifest(plugin)) {
        unit.refuse("not_supported");
        writeJson(response, 400, {
          error: "Only plugins built for plugin API 4 have these settings.",
        });
        return;
      }
      const payload = await readRequest(
        request,
        pluginRuntimeSettingsUpdateSchema,
      );
      unit.set({
        plugin_runtime: {
          start: payload.start,
          ...(payload.memoryCeilingMb !== null
            ? { memory_ceiling_mb: payload.memoryCeilingMb }
            : {}),
        },
      });
      await storage.setPluginRuntimeSettings(pluginId, {
        start: payload.start,
        ...(payload.memoryCeilingMb !== null
          ? { memoryCeilingMb: payload.memoryCeilingMb }
          : {}),
      });
      await pluginManager.syncReadiness();
      writeJson(response, 200, await getOverview(storage, pluginManager));
    },

    pluginResume: async ({ response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      unit.set({ plugin: { id: pluginId } });
      const resumed = await pluginManager.resume(pluginId);
      unit.set({ plugin_runtime: { resumed } });
      writeJson(response, 200, await getOverview(storage, pluginManager));
    },

    sourceStateList: async ({ response, unit }) => {
      const statuses = backlogSourceStatusListResponseSchema.parse(
        await storage.listBacklogSourceStatuses(),
      );
      unit.set({ source_state: { count: statuses.items.length } });
      writeJson(response, 200, statuses);
    },

    sourceStateUpdate: async ({ request, response, unit }) => {
      const payload = await readRequest(
        request,
        backlogSourceStatusUpsertRequestSchema,
      );
      unit.set({ source_state: { count: payload.items.length } });
      writeJson(
        response,
        200,
        backlogSourceStatusUpsertResponseSchema.parse({
          items: await storage.upsertBacklogSourceStatuses(payload.items),
        }),
      );
    },

    connectionSave: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      unit.set({ plugin: { id: pluginId } });
      const payload = await readRequest(
        request,
        pluginConnectionSaveRequestSchema,
      );
      const parsedValues = readInput(() =>
        parseConnectionValues(payload.values),
      );
      const { plugin, runnable, unavailableReason } = await findPlugin(
        pluginManager,
        pluginId,
      );
      if (!plugin) {
        // The host runs no code of a plugin it can't load, and would
        // refuse with this reason.
        unit.refuse("not_installed");
        writeJson(response, 400, {
          error: unavailableReason ?? `Plugin "${pluginId}" is not installed.`,
        });
        return;
      }
      // Only an API 4 package is found as a plugin to run (a package of
      // another API is unavailable), so this only narrows the type.
      if (!isPluginApi4Manifest(plugin)) {
        unit.refuse("not_supported");
        writeJson(response, 409, { error: "This plugin needs an update" });
        return;
      }
      // Saving validates the connection, which runs the plugin's code with
      // the credential just typed. That waits until the plugin is on, so
      // nothing runs before the user has seen its access, and, after an
      // update that reaches more, until they have allowed it.
      const inactive = await inactiveCapability(
        storage,
        pluginId,
        undefined,
        runnable,
        "saving a connection",
      );
      if (inactive) {
        unit.refuse(inactive.reason);
        writeJson(response, 409, { error: inactive.message });
        return;
      }
      const manifest = secretManifestOf(plugin);
      await storage.settleSecrets([manifest], pluginId);
      // The saved connection with the secrets the vault can give back, so a
      // secret the save leaves empty stays.
      const existing = payload.id
        ? await storage.readConnectionSecrets(pluginId, payload.id, manifest)
        : null;
      const existingConnection = existing?.connection ?? null;
      const secretFields = effectiveSecretFields(
        plugin.connectionFields,
        existingConnection?.secrets,
      );
      if (
        await refuseSecretsWithoutVault(
          unit,
          response,
          secretFields,
          parsedValues.config,
        )
      ) {
        return;
      }
      // A config saved before Ajour kept its own fields out may hold one.
      const configForSave = withoutReservedFields(
        readInput(() =>
          mergeSecretsForSave(
            secretFields,
            parsedValues.config,
            existingConnection?.config,
            payload.removeSecrets,
          ),
        ),
      );
      // An address that is the secret holds no user name or password. The
      // plugin never sees it, so the check is Ajour's. The message names the
      // field and none of the address.
      {
        const auth = plugin.network?.auth;
        const given =
          auth?.scheme === "secretAddress"
            ? parsedValues.config[auth.secretField]
            : undefined;
        if (typeof given === "string" && secretAddressHoldsUserinfo(given)) {
          const label = plugin.connectionFields.find(
            (field) =>
              auth?.scheme === "secretAddress" && field.id === auth.secretField,
          )?.label;
          readInput(() => {
            throw new Error(
              `Remove the user name and password from ${label ? `"${label}"` : "the address"}.`,
            );
          });
        }
      }
      const capabilities = await storage.listEnabledCapabilities(
        pluginId,
        pluginSwitchableCapabilities(plugin),
      );
      unit.set({
        connection: {
          is_new: !existingConnection,
          field_count: Object.keys(configForSave).length,
          capability_count: capabilities.length,
          ...(existingConnection ? { id: existingConnection.id } : {}),
        },
      });
      // Only a plugin whose manifest allows it reaches private addresses.
      const allowsOnPremises =
        plugin.network?.baseAddress?.allowOnPremises === true;
      if (parsedValues.onPremises === true && !allowsOnPremises) {
        readInput(() => {
          throw new Error("This plugin can't reach on-premises servers.");
        });
      }
      const onPremises =
        allowsOnPremises &&
        (parsedValues.onPremises ?? existingConnection?.onPremises ?? false);
      // Only the choices the plugin declares, from Ajour's own form. A new
      // connection without them reads only.
      const accessChoices = connectionAccessChoicesOf(plugin);
      const access =
        payload.access !== undefined
          ? accessToStore(accessChoices, payload.access)
          : (existingConnection?.access ?? []);
      const call = admittedCall(plugin, existingConnection?.secrets);
      let validation: PluginValidationResult;
      try {
        validation = await pluginManager.validateConnection(
          pluginId,
          configForSave,
          { capabilities },
          call.admit,
          {
            label: parsedValues.label,
            tenantLabel: parsedValues.tenantLabel,
            autoSync: parsedValues.autoSync,
            autoSyncIntervalMinutes: parsedValues.autoSyncIntervalMinutes,
            onPremises,
            access,
          },
        );
      } catch (error) {
        const credentials = call.credentials(
          configForSave,
          existingConnection?.config,
        );
        recordPluginFailure(unit, error, credentials.secrets);
        writeJson(response, 400, { error: credentials.errorMessage(error) });
        return;
      }
      // An API 4 plugin never saw the secrets, so they come from the save,
      // and so do the address and the user its credential is sent to.
      const normalizedConfig = api4SavedConfig(
        secretFields,
        validation.normalizedConfig,
        configForSave,
        pluginNetworkFieldIds(plugin.network),
      );
      // The plugin may answer with a key it didn't declare, which goes to
      // the vault as a secret does.
      if (
        await refuseSecretsWithoutVault(
          unit,
          response,
          secretFields,
          parsedValues.config,
          normalizedConfig,
        )
      ) {
        return;
      }
      const storedConnection = await storage.upsertConnection(
        pluginId,
        {
          id: payload.id,
          label: parsedValues.label,
          tenantLabel: parsedValues.tenantLabel,
          autoSync: parsedValues.autoSync,
          autoSyncIntervalMinutes: parsedValues.autoSyncIntervalMinutes,
          pullRequestAutoSync: parsedValues.pullRequestAutoSync,
          agentAccess: parsedValues.agentAccess,
          allowLossyConversion: parsedValues.allowLossyConversion,
          sendNotes: parsedValues.sendNotes,
          onPremises,
          ...(payload.access !== undefined ? { access } : {}),
          // The plugin's answer can't set a field Ajour owns. Its secrets
          // go to the vault, and the state file keeps the rest.
          config: withoutReservedFields(normalizedConfig),
          // Redacted before it is stored: the normalized config may no
          // longer hold a value the plugin swapped out, such as a password
          // it traded for a token, so the overview couldn't find it later.
          configSummary: call
            .credentials(
              configForSave,
              existingConnection?.config,
              normalizedConfig,
            )
            .redaction.summary(validation.connectionSummary),
        },
        {
          fields: secretFields,
          removeSecrets: payload.removeSecrets,
          replacedSecrets: givenSecrets(secretFields, parsedValues.config),
          secretExpiry: payload.secretExpiry,
        },
      );
      unit.set({ connection: { id: storedConnection.id } });
      // The operations still running that a choice turned off allowed stop;
      // those waiting are refused at their gate.
      const turnedOff = accessTurnedOff(
        accessChoices,
        existingConnection?.access,
        storedConnection.access,
      );
      if (existingConnection && turnedOff.length > 0) {
        const gated = new Set(turnedOff.flatMap((choice) => choice.operations));
        await pluginManager.cancelConnectionOperations(
          pluginId,
          storedConnection.id,
          (method) => gated.has(method),
          new ConnectionAccessOff(
            accessOffMessage(storedConnection, turnedOff[0]!),
            turnedOff[0]!.id,
          ),
        );
      }
      const { overview, summary } = await findConnectionSummary(
        storage,
        pluginManager,
        pluginId,
        storedConnection.id,
      );

      writeJson(
        response,
        200,
        pluginConnectionSaveResponseSchema.parse({
          overview,
          connection: summary,
        }),
      );
    },

    connectionDelete: async ({ response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const { connectionId } = params;
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
      const deleted = await deleteConnection(pluginId, connectionId);
      if (!deleted) {
        unit.refuse("connection_not_found");
        writeJson(response, 404, {
          error: "Plugin connection not found.",
        });
        return;
      }
      // The handoffs that ran through it pause as unknown, with why. They
      // queue behind any running refresh, so the delete doesn't wait.
      void handoffs
        .refreshConnection(pluginId, connectionId)
        .catch(() => undefined);

      writeJson(response, 200, await getOverview(storage, pluginManager));
    },

    connectionSecretsRemove: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const { connectionId } = params;
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
      const payload = await readRequest(
        request,
        connectionSecretsRemoveRequestSchema,
      );
      unit.set({ secret: { field_count: payload.fieldIds.length } });
      const existing = await storage.getConnection(pluginId, connectionId);
      if (!existing) {
        unit.refuse("connection_not_found");
        writeJson(response, 404, { error: "Plugin connection not found." });
        return;
      }
      const { plugin } = await findPlugin(pluginManager, pluginId);
      // The fields the plugin marks secret, and those the vault holds.
      const secretIds = new Set(
        effectiveSecretFields(plugin?.connectionFields ?? [], existing.secrets)
          .filter((field) => field.secret)
          .map((field) => field.id),
      );
      const notSecret = payload.fieldIds.find((id) => !secretIds.has(id));
      if (notSecret !== undefined) {
        unit.refuse("not_secret");
        writeJson(response, 400, {
          error: `Plugin field "${notSecret}" is not a secret, so it can't be removed.`,
        });
        return;
      }
      await storage.removeConnectionSecrets(
        pluginId,
        connectionId,
        payload.fieldIds,
      );
      const { overview, summary } = await findConnectionSummary(
        storage,
        pluginManager,
        pluginId,
        connectionId,
      );
      writeJson(
        response,
        200,
        pluginConnectionSaveResponseSchema.parse({
          overview,
          connection: summary,
        }),
      );
    },

    pluginDataRemove: async ({ response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      unit.set({ plugin: { id: pluginId } });
      const { plugins, unavailable } = await pluginManager.inspectPlugins();
      if (
        plugins.some((plugin) => plugin.id === pluginId) ||
        unavailable.some((plugin) => plugin.manifest.id === pluginId)
      ) {
        unit.refuse("installed");
        writeJson(response, 409, {
          error:
            "This plugin is installed. Uninstall it to remove its connections and saved secrets.",
        });
        return;
      }
      // Refused before anything goes: a vault that can't drop the secrets
      // would leave them behind a connection that is already gone.
      await storage.assertSecretsChangeable();
      await removePluginData(pluginId);
      writeJson(response, 200, await getOverview(storage, pluginManager));
    },

    vaultRetry: async ({ response, unit }) => {
      const status = await storage.reopenVault();
      unit.set({ vault: { state: status.state } });
      writeJson(response, 200, await getOverview(storage, pluginManager));
    },

    settleStateList: async (context) => {
      const target = await backlogTarget(
        context,
        "settling",
        (plugin) => Boolean(plugin.capabilities.connector?.settle),
        "This plugin does not support settling.",
      );
      if (!target) return;
      const { request, response, unit } = context;
      // A malformed body fails here, outside the try, as a 400.
      const statesRequest = await readRequest(
        request,
        backlogSettleStatesRequestSchema,
      );
      try {
        const result = backlogSettleStatesResultSchema.parse(
          await pluginManager.listSettleStates(
            target.pluginId,
            pluginConnection(target.connection),
            statesRequest,
            target.call.admit,
          ),
        );
        unit.set({ source_state: { count: result.states.length } });
        writeJson(response, 200, result);
      } catch (error) {
        await failPluginCall(
          response,
          unit,
          error,
          target.call,
          target.connection,
        );
      }
    },

    // A read for the connection form: no access choice gates it.
    itemTypeDescribe: async (context) => {
      const target = await backlogTarget(
        context,
        "describing item types",
        (plugin) => Boolean(plugin.capabilities.connector?.itemTypes),
        "This plugin does not describe item types.",
      );
      if (!target) return;
      const { request, response, unit } = context;
      // A malformed body fails here, outside the try, as a 400.
      const typesRequest = await readRequest(
        request,
        backlogItemTypesRequestSchema,
      );
      unit.set({ item_type: { requested_count: typesRequest.types.length } });
      try {
        const result = backlogItemTypesResultSchema.parse(
          await pluginManager.describeItemTypes(
            target.pluginId,
            pluginConnection(target.connection),
            typesRequest,
            target.call.admit,
          ),
        );
        unit.set({ item_type: { result_count: result.types.length } });
        writeJson(response, 200, result);
      } catch (error) {
        await failPluginCall(
          response,
          unit,
          error,
          target.call,
          target.connection,
        );
      }
    },

    settleWrite: async (context) => {
      const target = await backlogTarget(
        context,
        "settling",
        (plugin) => Boolean(plugin.capabilities.connector?.settle),
        "This plugin does not support settling.",
      );
      if (!target) return;
      const { request, response, unit } = context;
      // A malformed body fails here, outside the try, as a 400.
      const writeRequest = await readRequest(
        request,
        backlogSettleWriteRequestSchema,
      );
      unit.set({
        source_write: {
          state_sent: writeRequest.state !== undefined,
          priority_sent: writeRequest.priority !== undefined,
          assignee_sent: writeRequest.assignee !== undefined,
          title_sent: writeRequest.title !== undefined,
          labels_sent:
            writeRequest.addLabels !== undefined ||
            writeRequest.removeLabels !== undefined,
          blockers_sent:
            writeRequest.addBlockedBy !== undefined ||
            writeRequest.removeBlockedBy !== undefined,
        },
      });
      // The id came from the plugin's own sync or search, so a plugin that
      // never sent one can't take it back.
      if (
        writeRequest.assignee !== undefined &&
        !target.plugin.capabilities.connector?.assign
      ) {
        unit.refuse("not_supported");
        writeJson(response, 409, { error: ASSIGNEES_UNSUPPORTED });
        return;
      }
      if (
        writeRequest.title !== undefined &&
        !target.plugin.capabilities.connector?.title?.write
      ) {
        unit.refuse("not_supported");
        writeJson(response, 409, { error: TITLES_UNSUPPORTED });
        return;
      }
      if (
        (writeRequest.addLabels !== undefined ||
          writeRequest.removeLabels !== undefined) &&
        !target.plugin.capabilities.connector?.labels?.write
      ) {
        unit.refuse("not_supported");
        writeJson(response, 409, { error: LABELS_UNSUPPORTED });
        return;
      }
      if (
        (writeRequest.addBlockedBy !== undefined ||
          writeRequest.removeBlockedBy !== undefined) &&
        !target.plugin.capabilities.connector?.blockers?.write
      ) {
        unit.refuse("not_supported");
        writeJson(response, 409, { error: BLOCKERS_UNSUPPORTED });
        return;
      }
      if (
        refuseAccessOff(
          response,
          unit,
          target.plugin,
          target.connection,
          "writeSettle",
        )
      ) {
        return;
      }
      try {
        const result = await pluginManager.writeSettle(
          target.pluginId,
          pluginConnection(target.connection),
          writeRequest,
          target.call.admit,
        );
        writeJson(response, 200, backlogSettleWriteResultSchema.parse(result));
      } catch (error) {
        await failPluginCall(
          response,
          unit,
          error,
          target.call,
          target.connection,
        );
      }
    },

    assigneeSearch: async (context) => {
      const target = await backlogTarget(
        context,
        "assigning",
        (plugin) => Boolean(plugin.capabilities.connector?.assign),
        ASSIGNEES_UNSUPPORTED,
      );
      if (!target) return;
      const { request, response, unit } = context;
      // A malformed body fails here, outside the try, as a 400.
      const searchRequest = await readRequest(
        request,
        backlogSearchAssigneesRequestSchema,
      );
      unit.set({ assignee: { queried: searchRequest.query !== "" } });
      // An empty query reads the item's own people, which reading the backlog
      // covers. A typed name may search the organisation.
      if (
        refuseAccessOff(
          response,
          unit,
          target.plugin,
          target.connection,
          "searchAssignees",
          searchRequest,
        )
      ) {
        return;
      }
      try {
        const result = backlogSearchAssigneesResultSchema.parse(
          await pluginManager.searchAssignees(
            target.pluginId,
            pluginConnection(target.connection),
            searchRequest,
            target.call.admit,
          ),
        );
        unit.set({ assignee: { result_count: result.people.length } });
        writeJson(response, 200, result);
      } catch (error) {
        await failPluginCall(
          response,
          unit,
          error,
          target.call,
          target.connection,
        );
      }
    },

    descriptionRead: async (context) => {
      const target = await backlogTarget(
        context,
        "syncing descriptions",
        (plugin) => Boolean(plugin.capabilities.connector?.description),
        "This plugin does not sync descriptions.",
      );
      if (!target) return;
      const { request, response } = context;
      // A malformed body fails here, outside the try, as a 400.
      const readRequestBody = await readRequest(
        request,
        backlogReadDescriptionRequestSchema,
      );
      if (refuseAgentDescription(context, target.connection, false)) return;
      try {
        const result = await pluginManager.readDescription(
          target.pluginId,
          pluginConnection(target.connection),
          readRequestBody,
          target.call.admit,
        );
        writeJson(
          response,
          200,
          backlogReadDescriptionResultSchema.parse(result),
        );
      } catch (error) {
        await failPluginCall(
          response,
          context.unit,
          error,
          target.call,
          target.connection,
        );
      }
    },

    /**
     * Creates an item in the tracker for an agent (#1091). Only agents
     * create, so the connection's Agent access must be Read and write, and
     * its Create work items choice on: a create is refused, never held,
     * since a held change belongs to an item that exists. Both are checked
     * again at the plugin's admission, so a change saved meanwhile stops it.
     * A plugin that declares no choice gating `createItem` can't create at
     * all, so the user always decides. `area` and `iteration` go only to a
     * plugin that places items by them (#1092). A failed create says whether
     * the tracker may have made the item (`created`).
     */
    itemCreate: async (context) => {
      const target = await backlogTarget(
        context,
        "creating items",
        (plugin) => Boolean(plugin.capabilities.connector?.createItem),
        "This plugin does not create items.",
      );
      if (!target) return;
      const { request, response, unit } = context;
      // A malformed body fails here, outside the try, as a 400.
      const createRequest = await readRequest(
        request,
        backlogCreateItemRequestSchema,
      );
      unit.set({
        create_in_source: {
          type_sent: createRequest.itemType !== undefined,
          parent_sent: createRequest.parentSourceId !== undefined,
          label_count: createRequest.labels?.length ?? 0,
          assignee_sent: createRequest.assignee !== undefined,
          state_sent: createRequest.state !== undefined,
          description_length: createRequest.description?.length ?? 0,
          blocker_count: createRequest.blockedBy?.length ?? 0,
          area_sent: createRequest.area !== undefined,
          iteration_sent: createRequest.iteration !== undefined,
        },
      });
      const unplaceable = placementRefusalOf(target.plugin, createRequest);
      if (unplaceable) {
        unit.refuse("not_supported");
        writeJson(response, 409, { error: unplaceable });
        return;
      }
      const linksBlockers = createRequest.blockedBy !== undefined;
      if (
        linksBlockers &&
        !target.plugin.capabilities.connector?.blockers?.write
      ) {
        unit.refuse("not_supported");
        writeJson(response, 409, { error: BLOCKERS_UNSUPPORTED });
        return;
      }
      // Read as stored now, never as the overview had it (ADR 0004).
      const agentRefusal = `The user hasn't allowed agents to create items on the "${target.connection.label}" connection.`;
      const readStored = async () => {
        const current = await storage.getConnection(
          target.pluginId,
          target.connection.id,
        );
        return current &&
          agentAccessAllows(connectionAgentAccess(current), "readWrite")
          ? current
          : undefined;
      };
      const refuseAgent = () => {
        unit.refuse("agent_access");
        writeJson(response, 403, { error: agentRefusal });
      };
      const stored = await readStored();
      if (!stored) {
        refuseAgent();
        return;
      }
      if (
        !accessChoiceOfOperation(
          connectionAccessChoicesOf(target.plugin),
          CREATE_ITEM_OPERATION,
        )
      ) {
        unit.refuse("not_supported");
        writeJson(response, 409, {
          error:
            "This plugin has no Create work items access choice, so Ajour doesn't let agents create items with it.",
        });
        return;
      }
      if (
        refuseAccessOff(
          response,
          unit,
          target.plugin,
          stored,
          CREATE_ITEM_OPERATION,
        )
      ) {
        return;
      }
      // Blocking links count under Edit work items (#1093). A create can't
      // be held for Sync review, so with it off one that links is refused.
      if (
        linksBlockers &&
        refuseAccessOff(response, unit, target.plugin, stored, "writeSettle")
      ) {
        return;
      }
      // Checked again at the plugin's admission, after the host's own
      // waits: the user may have set Read, or turned Create work items off.
      let refusedAtAdmission = false;
      const admit = async (manifest: PluginManifest) => {
        const admitted = target.call.admit(manifest);
        const current = await readStored();
        if (!current) {
          refusedAtAdmission = true;
          throw new PluginOperationRefused(agentRefusal, "agent_access");
        }
        const refusal =
          connectionAccessRefusal(
            target.plugin,
            current,
            CREATE_ITEM_OPERATION,
          ) ??
          (linksBlockers
            ? connectionAccessRefusal(target.plugin, current, "writeSettle")
            : undefined);
        if (refusal) throw refusal;
        return admitted;
      };
      try {
        const result = backlogCreateItemResultSchema.parse(
          await pluginManager.createItem(
            target.pluginId,
            pluginConnection(target.connection),
            createRequest,
            admit,
          ),
        );
        unit.set({
          create_in_source: { missing_count: result.missing?.length ?? 0 },
        });
        writeJson(response, 200, result);
      } catch (error) {
        if (refusedAtAdmission) {
          refuseAgent();
          return;
        }
        await failPluginCall(
          response,
          unit,
          error,
          target.call,
          target.connection,
          { created: createdBy(error) },
        );
      }
    },

    activityList: async (context) => {
      const target = await backlogTarget(
        context,
        "reading item activity",
        (plugin) => Boolean(plugin.capabilities.connector?.activity),
        "This plugin does not read item activity.",
      );
      if (!target) return;
      const { request, response, unit } = context;
      // A malformed body fails here, outside the try, as a 400.
      const activityRequest = await readRequest(
        request,
        backlogItemActivityRequestSchema,
      );
      try {
        const result = backlogItemActivityResultSchema.parse(
          await pluginManager.listItemActivity(
            target.pluginId,
            pluginConnection(target.connection),
            activityRequest,
            target.call.admit,
          ),
        );
        // A count only: states and people stay out of the event (ADR 0008).
        unit.set({ activity: { change_count: result.changes.length } });
        writeJson(response, 200, result);
      } catch (error) {
        await failPluginCall(
          response,
          unit,
          error,
          target.call,
          target.connection,
        );
      }
    },

    descriptionWrite: async (context) => {
      const target = await backlogTarget(
        context,
        "syncing descriptions",
        (plugin) => Boolean(plugin.capabilities.connector?.description?.write),
        "This plugin does not write descriptions.",
      );
      if (!target) return;
      const { request, response, unit } = context;
      // A malformed body fails here, outside the try, as a 400.
      const writeRequest = await readRequest(
        request,
        backlogWriteDescriptionRequestSchema,
      );
      // Its length, never its text.
      unit.set({
        description: {
          length: writeRequest.text.length,
          allowed_loss_count: writeRequest.allowedLoss?.length ?? 0,
        },
      });
      if (refuseAgentDescription(context, target.connection, true)) return;
      if (
        refuseAccessOff(
          response,
          unit,
          target.plugin,
          target.connection,
          "writeDescription",
        )
      ) {
        return;
      }
      // Only a connection that allows lossy conversion writes with losses,
      // whatever a client asks.
      if (
        writeRequest.allowedLoss?.length &&
        target.connection.allowLossyConversion !== true
      ) {
        unit.refuse("lossy_not_allowed");
        writeJson(response, 409, {
          error: "This connection does not allow lossy conversion.",
        });
        return;
      }
      try {
        const result = await pluginManager.writeDescription(
          target.pluginId,
          pluginConnection(target.connection),
          writeRequest,
          target.call.admit,
        );
        writeJson(
          response,
          200,
          backlogWriteDescriptionResultSchema.parse(result),
        );
      } catch (error) {
        await failPluginCall(
          response,
          unit,
          error,
          target.call,
          target.connection,
        );
      }
    },

    backlogSync: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const { connectionId } = params;
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
      const { plugin, runnable, unavailableReason } = await findPlugin(
        pluginManager,
        pluginId,
      );
      if (refuseUnavailablePlugin(response, unit, unavailableReason)) {
        return;
      }
      if (!plugin?.capabilities.connector) {
        unit.refuse("not_supported");
        writeJson(response, 409, {
          error: "This plugin does not sync backlog items.",
        });
        return;
      }
      const inactive = await inactiveCapability(
        storage,
        pluginId,
        "connector",
        runnable,
        "syncing",
      );
      if (inactive) {
        unit.refuse(inactive.reason);
        writeJson(response, 409, { error: inactive.message });
        return;
      }

      // Paused, with a 409, when a secret it needs can't reach the plugin.
      const connection = await storage.connectionForOperation(
        pluginId,
        connectionId,
        secretManifestOf(plugin),
      );
      if (!connection) {
        unit.refuse("connection_not_found");
        writeJson(response, 404, {
          error: "Plugin connection not found.",
        });
        return;
      }

      const payload = await readRequest(request, backlogSyncRequestSchema);
      if (payload.externalId && !payload.sourceId) {
        unit.refuse("invalid_request");
        writeJson(response, 400, {
          error: "An external id needs the item's source id.",
        });
        return;
      }
      if (payload.sourceId && !payload.refresh) {
        unit.refuse("invalid_request");
        writeJson(response, 400, {
          error: "An item scope requires a refresh.",
        });
        return;
      }
      const isSourceWriteOnly = payload.trigger === "source_write";
      // Named items (#1087) are a refresh of just them: a spec's tree, or
      // the items an agent names.
      if (
        payload.sourceIds &&
        (!payload.refresh ||
          payload.sourceId ||
          payload.changedSince ||
          isSourceWriteOnly)
      ) {
        unit.refuse("invalid_request");
        writeJson(response, 400, {
          error:
            "Named items are a refresh of just them, without a one-item scope, a check or an upload.",
        });
        return;
      }
      /** The sync covers some items only, and never the whole connection. */
      const itemScope = Boolean(payload.sourceId || payload.sourceIds);
      const named = new Set(payload.sourceIds ?? []);
      if (payload.changedSince) {
        // A check covers the connection's items changed since its last full
        // sync, and archives nothing (#1073).
        const refusal =
          payload.sourceId || isSourceWriteOnly
            ? ([
                400,
                "A check for changes covers the whole connection.",
              ] as const)
            : !plugin.capabilities.connector.changedSince
              ? ([
                  409,
                  "This plugin can't list only the items that changed.",
                ] as const)
              : !connection.backlogLastFullSyncAt
                ? ([
                    409,
                    "A check for changes needs a full sync first.",
                  ] as const)
                : !connection.backlogTrackerWatermark
                  ? ([
                      409,
                      "A check for changes needs the tracker's time.",
                    ] as const)
                  : undefined;
        if (refusal) {
          unit.refuse(refusal[0] === 400 ? "invalid_request" : "not_supported");
          writeJson(response, refusal[0], { error: refusal[1] });
          return;
        }
      }
      // In the tracker's time, so this clock's drift never skips a change.
      const changedSince =
        payload.changedSince && connection.backlogTrackerWatermark
          ? new Date(
              connection.backlogTrackerWatermark - CHANGED_SINCE_OVERLAP_MS,
            ).toISOString()
          : undefined;
      const shouldAutoSyncToBacklog =
        payload.refresh || (connection.autoSync && payload.trigger === "auto");
      unit.set({
        backlog_sync: {
          trigger: payload.trigger,
          mode: shouldAutoSyncToBacklog ? "backlog" : "review",
          items_sent: payload.workItems.length,
          ...(changedSince ? { changed_since: true } : {}),
        },
      });

      // A connection that can't edit work items uploads no estimate, and
      // neither does a change the user hasn't approved yet: the plugin sees
      // the agreed values, and the answers for those fields are dropped, so
      // they stay as they are here, held for review (#395).
      const pushesEstimates = connectionAllowsOperation(
        connectionAccessChoicesOf(plugin),
        connection.access,
        ESTIMATE_PUSH_OPERATION,
      );
      const scopedWorkItems = payload.workItems.filter((item) =>
        payload.sourceIds
          ? named.has(item.sourceId)
          : !payload.sourceId || item.sourceId === payload.sourceId,
      );
      // A refresh uploads like any other sync: both ways. A refresh of named
      // items (#1087) is a read only: it uploads no change, such as one still
      // in the user's Undo window or on its way in its own upload, and holds
      // none for review. Their answers are dropped, and the changes go with
      // the next ordinary sync. So is an agent's sync without "Read and
      // write" Agent access (#1171), read as stored (ADR 0004).
      const agentMayUpload = (stored: StoredConnection) =>
        agentAccessAllows(connectionAgentAccess(stored), "readWrite");
      const readOnly =
        Boolean(payload.sourceIds) ||
        (payload.agent === true && !agentMayUpload(connection));
      const { workItems, held: maskedEstimates } = holdEstimatePushes(
        scopedWorkItems,
        !pushesEstimates || readOnly,
      );
      const heldEstimates = readOnly ? [] : maskedEstimates;
      unit.set({
        backlog_sync: { held_estimate_count: heldEstimates.length },
      });
      const call = admittedCall(plugin, connection.secrets);
      // Editing turned off while the sync waited stops one that would upload.
      const admit = async (manifest: PluginManifest) => {
        const admitted = call.admit(manifest);
        if (!pushesEstimates || readOnly) return admitted;
        const current = await storage.getConnection(pluginId, connectionId);
        const refusal =
          current &&
          connectionAccessRefusal(plugin, current, ESTIMATE_PUSH_OPERATION);
        if (refusal) throw refusal;
        // So does Agent access taken back while an agent's sync waited.
        if (payload.agent && current && !agentMayUpload(current)) {
          throw new ConnectionAccessOff(
            `The user hasn't allowed agents to write on the "${current.label}" connection, so Ajour synced nothing.`,
            AGENT_ACCESS_FIELD_ID,
          );
        }
        return admitted;
      };
      const startedAt = Date.now();
      /** Marks the event when the service rate-limited this sync (#1073). */
      const noteRateLimit = (summary: PluginConnectionSummary) => {
        if ((summary.backlogRateLimitedAt ?? 0) >= startedAt)
          unit.set({ backlog_sync: { rate_limited: true } });
      };
      try {
        const fetched = await pluginManager.syncConnection(
          pluginId,
          pluginConnection(connection),
          workItems,
          admit,
          syncOptionsOf(plugin, payload, changedSince),
        );
        fetched.items = withBlockers(
          plugin,
          withLabels(plugin, withAssignees(plugin, fetched.items)),
        );
        // Source items are read before the scope below, so a not-selectable
        // parent an older plugin sends among the candidates stays one.
        const received = fetched.items;
        const synced = readSyncedItems(pluginId, connectionId, fetched, {
          partial: Boolean(itemScope || changedSince),
        });
        let { sourceItems } = synced;
        const { contextSourceIds } = synced;
        fetched.items = synced.candidates;
        /**
         * Narrows a refresh's answer to the items it asked for: only they
         * update, only the items sent that came back take updates and
         * comments, so a comment never brings back a settled item the source
         * left out, and only they, their own parents and their children come
         * along as source items.
         */
        const keepRequested = (
          requested: readonly { sourceId: string; parentSourceId?: string }[],
        ) => {
          const inConnection = (item: {
            source: string;
            connectionId: string;
          }) => item.source === pluginId && item.connectionId === connectionId;
          const ids = new Set(requested.map((item) => item.sourceId));
          const parents = new Set(
            requested.flatMap((item) =>
              item.parentSourceId ? [item.parentSourceId] : [],
            ),
          );
          fetched.items = fetched.items.filter(
            (item) => inConnection(item) && ids.has(item.sourceId),
          );
          const localIds = new Set(
            workItems.flatMap((item) =>
              ids.has(item.sourceId) ? [item.localWorkItemId] : [],
            ),
          );
          fetched.workItemUpdates = fetched.workItemUpdates.filter((item) =>
            localIds.has(item.localWorkItemId),
          );
          fetched.commentFacts = fetched.commentFacts.filter((item) =>
            localIds.has(item.localWorkItemId),
          );
          sourceItems = sourceItems.filter(
            (item) =>
              inConnection(item) &&
              (ids.has(item.sourceId) ||
                parents.has(item.sourceId) ||
                (item.parentSourceId !== undefined &&
                  ids.has(item.parentSourceId))),
          );
        };
        // Older plugins can ignore the optional scope. The host still applies
        // only the requested item and never treats an absent item as fresh.
        if (payload.sourceId) {
          const inConnection = received.filter(
            (item) =>
              item.source === pluginId && item.connectionId === connectionId,
          );
          // The item the source id names. Only when none has it, the one item
          // whose external id matches, since a source id an agent's reference
          // gave is a guess. Never a second item, nor one of two that share
          // the external id.
          const bySourceId = inConnection.filter(
            (item) => item.sourceId === payload.sourceId,
          );
          const externalId = payload.externalId?.toLowerCase();
          const byExternalId =
            externalId === undefined
              ? []
              : inConnection.filter(
                  (item) => item.externalId.toLowerCase() === externalId,
                );
          const requested =
            bySourceId[0] ??
            (byExternalId.length === 1 ? byExternalId[0] : undefined);
          if (!requested)
            throw new Error(
              byExternalId.length > 1
                ? "The source returned several items with this id."
                : "The source did not return this item. It may be unavailable or require a plugin update.",
            );
          keepRequested([requested]);
        }
        // Named items: those the source returned, each with its own parent
        // and children. A named item it left out stays as it is.
        if (payload.sourceIds)
          keepRequested(
            received.filter(
              (item) =>
                item.source === pluginId &&
                item.connectionId === connectionId &&
                named.has(item.sourceId),
            ),
          );
        const { openItems, doneItems } = splitDoneItems(fetched.items);
        const autoSyncItems = shouldAutoSyncToBacklog
          ? collectAutoSyncItems(openItems)
          : [];
        // A refresh of named items applies comments and estimates only to
        // the items it answers with, in the backlog or done: never to a
        // parent the source sent only as context, nor to a candidate the
        // backlog doesn't take.
        if (payload.sourceIds) {
          const answered = new Set(
            [...autoSyncItems, ...doneItems].map((item) => item.sourceId),
          );
          const localIds = new Set(
            workItems.flatMap((item) =>
              answered.has(item.sourceId) ? [item.localWorkItemId] : [],
            ),
          );
          fetched.workItemUpdates = fetched.workItemUpdates.filter((item) =>
            localIds.has(item.localWorkItemId),
          );
          fetched.commentFacts = fetched.commentFacts.filter((item) =>
            localIds.has(item.localWorkItemId),
          );
        }
        unit.set({
          backlog_sync: {
            items_received: fetched.items.length,
            done_count: doneItems.length,
            work_item_update_count: fetched.workItemUpdates.length,
            comment_fact_count: fetched.commentFacts.length,
          },
        });
        if (
          !(await storage.isPluginCapabilityEnabled(
            pluginId,
            "connector",
            runnable,
          ))
        ) {
          unit.refuse("deactivated_during_sync");
          writeJson(response, 409, {
            error: "Plugin was deactivated while syncing.",
          });
          return;
        }
        const discoveredStatuses = collectSourceStatuses(fetched.items);
        if (discoveredStatuses.length > 0) {
          await storage.upsertBacklogSourceStatuses(discoveredStatuses);
        }

        const stageResult = isSourceWriteOnly
          ? {
              queuedCount: 0,
              updatedCount: 0,
              skippedCount: 0,
            }
          : shouldAutoSyncToBacklog
            ? {
                queuedCount: autoSyncItems.length,
                updatedCount: 0,
                skippedCount: 0,
              }
            : await storage.stageImportItems(openItems);
        unit.set({
          backlog_sync: {
            staged_count: stageResult.queuedCount,
            updated_count: stageResult.updatedCount,
            skipped_count: stageResult.skippedCount,
          },
        });
        if (!itemScope && !isSourceWriteOnly)
          await storage.recordConnectionSyncSuccess(
            pluginId,
            connectionId,
            Date.now(),
            true,
            {
              full: !changedSince,
              startedAt,
              trackerWatermark: trackerWatermarkOf(
                startedAt,
                serviceTimes.get(serviceTimeKey(pluginId, connectionId)),
              ),
              // Like an item's assignee, only from a plugin that assigns.
              ...(plugin.capabilities.connector?.assign &&
              fetched.viewerAssignee
                ? { viewerAssignee: fetched.viewerAssignee }
                : {}),
            },
          );
        const { summary } = await findConnectionSummary(
          storage,
          pluginManager,
          pluginId,
          connectionId,
        );
        noteRateLimit(summary);

        writeJson(
          response,
          200,
          backlogSyncResultSchema.parse({
            connection: summary,
            mode: shouldAutoSyncToBacklog ? "backlog" : "review",
            items: isSourceWriteOnly ? [] : autoSyncItems,
            stagedCount: stageResult.queuedCount,
            updatedCount: stageResult.updatedCount,
            skippedCount: stageResult.skippedCount,
            workItemUpdates: redactFieldUpdateMessages(
              withoutHeldEstimateUpdates(
                fetched.workItemUpdates,
                maskedEstimates,
              ),
              (
                await scrubbingCredentials(
                  storage,
                  call,
                  connection,
                  connection.config,
                )
              ).redaction,
            ),
            doneItems,
            sourceItems,
            contextSourceIds,
            viewer: fetched.viewer,
            commentFacts: fetched.commentFacts,
            heldEstimates,
          }),
        );
      } catch (error) {
        if (answerAccessOff(response, unit, error)) return;
        const credentials = await failedCall(
          storage,
          unit,
          error,
          call,
          connection,
        );
        const message = credentials.errorMessage(error);
        if (!itemScope)
          await storage.recordConnectionError(
            pluginId,
            connectionId,
            message,
            payload.trigger === "source_write" ? false : payload.trigger,
          );
        const { summary } = await findConnectionSummary(
          storage,
          pluginManager,
          pluginId,
          connectionId,
        );
        noteRateLimit(summary);
        // `error` gives the client the reason, as other failed requests do.
        writeJson(response, 502, {
          ...backlogSyncResultSchema.parse({
            connection: summary,
            mode: shouldAutoSyncToBacklog ? "backlog" : "review",
            items: [],
            stagedCount: 0,
            updatedCount: 0,
            skippedCount: 0,
            workItemUpdates: [],
          }),
          error: message,
        });
      }
    },

    codeHost: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const { connectionId } = params;
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
      const operation = codeHostOperationSchema.safeParse(params.operation);
      if (!operation.success) {
        unit.refuse("unknown_operation");
        writeJson(response, 404, { error: "Unknown code host operation." });
        return;
      }
      const found = await codeHostConnection(
        response,
        unit,
        pluginId,
        connectionId,
      );
      if (!found) return;
      const { plugin, connection } = found;

      // A malformed body fails here, outside the try, as a 400.
      const codeHostBody = await readJsonBody(request);
      const codeHostRequest = readInput(() =>
        codeHostOperations[operation.data].request.parse(codeHostBody),
      );
      unit.set(codeHostRequestFields(codeHostRequest));
      if (refuseAccessOff(response, unit, plugin, connection, operation.data)) {
        return;
      }
      const call = admittedCall(plugin, connection.secrets);
      try {
        const result = await pluginManager.runCodeHostOperation(
          pluginId,
          operation.data,
          pluginConnection(connection),
          codeHostRequest,
          call.admit,
        );
        unit.set(codeHostResultFields(result));
        if (operation.data === "syncPullRequests") {
          await storage.recordConnectionSyncSuccess(
            pluginId,
            connectionId,
            Date.now(),
          );
          // Merged and closed pull requests leave the content cache first.
          const { pullRequests } =
            result as CodeHostOperationResult<"syncPullRequests">;
          void deckService.cache.markClosed(
            { pluginId, connectionId },
            pullRequests,
          );
        }
        writeJson(response, 200, result);
      } catch (error) {
        if (error instanceof PluginExportMissing) {
          // An older plugin: the page links Settings › Plugins.
          unit.refuse("not_supported");
          writeJson(response, 404, {
            error: pluginUpdateMessage(
              plugin.displayName,
              outdatedPluginWhat[operation.data] ??
                "review pull requests in Deck",
            ),
            reason: "not_supported",
          });
          return;
        }
        if (answerAccessOff(response, unit, error)) return;
        const credentials = await failedCall(
          storage,
          unit,
          error,
          call,
          connection,
        );
        const message = credentials.errorMessage(error);
        if (operation.data === "syncPullRequests") {
          await storage.recordConnectionError(pluginId, connectionId, message);
        }
        writeJson(response, 502, { error: message });
      }
    },

    deckOpen: async (context) => {
      const { response, unit } = context;
      const deck = await deckRequest(context, (body) =>
        deckOpenRequestSchema.parse(body),
      );
      if (!deck) return;
      try {
        const { opened, ...facts } = await deckService.openPullRequest(
          deck.source,
          deck.ref,
          deck.codeHost,
        );
        unit.set({
          deck: {
            file_count: opened.files.length,
            hunk_count: opened.files.reduce(
              (count, file) => count + file.hunks.length,
              0,
            ),
            file_read_count: facts.fileReadCount,
            kept: facts.kept,
            cached: facts.cached,
            listed: facts.listed,
            concern_count: opened.guide?.concerns.length,
            guide_built: opened.guide !== null,
            guide_skipped: opened.guideSkipped !== undefined,
            guide_pending: opened.guidePending === true,
          },
        });
        writeJson(response, 200, opened);
      } catch (error) {
        await deck.failed(error);
      }
    },

    deckSinceReview: async (context) => {
      const { response, unit } = context;
      const deck = await deckRequest(
        context,
        (body) => deckSinceReviewRequestSchema.parse(body),
        ["getPullRequestVersions"],
      );
      if (!deck) return;
      try {
        const compared = await deckService.sinceReview(
          deck.source,
          deck.ref,
          deck.codeHost,
        );
        unit.set({
          deck: {
            hunk_count: compared.hunkCount,
            changed_count: compared.result.changed.length,
            cached: compared.cached,
            file_read_count: compared.fileReadCount,
            compared_count: compared.comparedCount,
          },
        });
        writeJson(response, 200, compared.result);
      } catch (error) {
        if (error instanceof DeckSinceReviewRefused) {
          unit.refuse(error.reason);
          writeJson(response, 409, {
            error: error.message,
            reason: error.reason,
          });
          return;
        }
        if (error instanceof PluginExportMissing) {
          unit.refuse("not_supported");
          writeJson(response, 404, {
            error: pluginUpdateMessage(
              deck.pluginName,
              outdatedPluginWhat.getPullRequestVersions!,
            ),
            reason: "not_supported",
          });
          return;
        }
        await deck.failed(error);
      }
    },

    deckAsk: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const { connectionId } = params;
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
      const payload = await readRequest(request, deckAskRequestSchema);
      unit.set({
        deck: {
          anchor_kind: payload.anchor.kind,
          typed_question: payload.question !== undefined,
        },
      });
      // The window stopped the ask while its clone was prepared: git stops too.
      const stop = new AbortController();
      response.once("close", () => {
        if (!response.writableFinished) stop.abort();
      });
      try {
        const { cloneFact, ...asked } = await deckAsks.ask(
          { pluginId, connectionId },
          payload,
          stop.signal,
        );
        unit.set({
          deck: {
            cached: asked.kind === "answer",
            ...(cloneFact ? { clone: cloneFact } : {}),
          },
        });
        if (asked.kind === "turn") {
          unit.set({ agent: { turn_id: asked.turn.id } });
        }
        writeJson(response, asked.kind === "answer" ? 200 : 201, asked);
      } catch (error) {
        if (error instanceof DeckAskStopped) {
          unit.refuse("client_closed");
          return;
        }
        if (
          !answerRefusedDeckTurn(
            response,
            (reason) => unit.refuse(reason),
            error,
          )
        ) {
          throw error;
        }
      }
    },

    deckRegroup: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const { connectionId } = params;
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
      const payload = await readRequest(request, deckRegroupRequestSchema);
      unit.set({ deck: { instructed: payload.instruction !== undefined } });
      try {
        const turn = await deckGuideRuns.regroup(
          { pluginId, connectionId },
          payload,
        );
        unit.set({ agent: { turn_id: turn.id } });
        writeJson(response, 201, { turn });
      } catch (error) {
        if (
          !answerRefusedDeckTurn(
            response,
            (reason) => unit.refuse(reason),
            error,
          )
        ) {
          throw error;
        }
      }
    },

    // The guide Deck shows now, after a regroup: the agent's or the built one.
    deckGuide: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const { connectionId } = params;
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
      const payload = await readRequest(request, deckGuideRequestSchema);
      const held = await deckService.held(
        deckPullRequestKey({ pluginId, connectionId, ...payload }),
        payload.head,
      );
      if (!held) {
        unit.refuse("not_open");
        writeJson(response, 409, { error: NOT_HELD, reason: "not_open" });
        return;
      }
      if (held.guide) unit.set({ deck: { made_with: held.guide.madeWith } });
      writeJson(response, 200, { guide: held.guide });
    },

    // Back to the guide built from the code: the agent's goes, the built one stays.
    deckGuideRevert: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const { connectionId } = params;
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
      const payload = await readRequest(request, deckGuideRequestSchema);
      const shown = await deckService.setAgentGuide(
        deckPullRequestKey({ pluginId, connectionId, ...payload }),
        payload.head,
        null,
      );
      if (!shown) {
        unit.refuse("not_open");
        writeJson(response, 409, { error: NOT_HELD, reason: "not_open" });
        return;
      }
      writeJson(response, 200, shown);
    },

    // A message in Deck's chat (#796): its turn, whose events stream the
    // reply and the action line of each write it makes.
    deckChat: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const { connectionId } = params;
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
      const payload = await readRequest(request, deckChatRequestSchema);
      if (payload.anchor) {
        unit.set({ deck: { anchor_kind: payload.anchor.kind } });
      }
      // The window stopped the message while its clone was prepared: git stops too.
      const stop = new AbortController();
      response.once("close", () => {
        if (!response.writableFinished) stop.abort();
      });
      try {
        // What the page says about the turn is kept as the turn is queued,
        // before its first tool call can come. The API keeps no pull
        // request facts, so the page tells whether the user authored it.
        const { cloneFact, ...chatted } = await deckAsks.chat(
          { pluginId, connectionId },
          payload,
          stop.signal,
          (turnId) =>
            deckChat.chatStarted(turnId, {
              author: payload.author === true,
              ...(payload.pullRequestUrl
                ? { pullRequestUrl: payload.pullRequestUrl }
                : {}),
            }),
        );
        unit.set({
          agent: { turn_id: chatted.turn.id },
          ...(cloneFact ? { deck: { clone: cloneFact } } : {}),
        });
        writeJson(response, 201, chatted);
      } catch (error) {
        if (error instanceof DeckAskStopped) {
          unit.refuse("client_closed");
          return;
        }
        if (
          !answerRefusedDeckTurn(
            response,
            (reason) => unit.refuse(reason),
            error,
          )
        ) {
          throw error;
        }
      }
    },

    deckConsent: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const { connectionId } = params;
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
      const payload = await readRequest(request, deckConsentRequestSchema);
      const cli = await agentRunner.selectedCli();
      if (!cli?.installed) {
        unit.refuse("blocked");
        writeJson(response, 400, {
          error: cli ? `${cli.label} is not installed.` : PICK_AN_AGENT,
        });
        return;
      }
      unit.set({ agent: { cli: cli.id } });
      // Only the agent the dialog named: one picked since asks again.
      if (cli.id !== payload.cli) {
        unit.refuse("agent_changed");
        writeJson(response, 409, {
          error: `Settings › Agents now picks ${cli.label}. Ask again to allow it.`,
        });
        return;
      }
      await storage.addDeckConsent({
        pluginId,
        connectionId,
        repository: payload.repository,
        cli: cli.id,
        ...(cli.version ? { cliVersion: cli.version } : {}),
        // What the dialog listed: only a dialog that says a regroup sends
        // the description and tickets covers them.
        covers: payload.covers,
        consentedAt: Date.now(),
      });
      writeJson(response, 200, { consents: await storage.getDeckConsents() });
    },

    deckCloneSuggestions: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const { connectionId } = params;
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
      const payload = await readRequest(
        request,
        deckCloneSuggestionsRequestSchema,
      );
      const clone = (await deckClones.clones()).find(
        (candidate) =>
          candidate.pluginId === pluginId &&
          candidate.connectionId === connectionId &&
          candidate.repository === payload.repository,
      );
      const folders = await knownFolders();
      const suggestions = await deckClones.suggest(payload.clone, folders);
      unit.set({
        deck: {
          folder_count: folders.length,
          suggestion_count: suggestions.length,
          clone_chosen: clone !== undefined,
        },
      });
      writeJson(response, 200, { ...(clone ? { clone } : {}), suggestions });
    },

    deckCloneChoose: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const { connectionId } = params;
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
      const payload = await readRequest(request, deckCloneChooseRequestSchema);
      // Only a folder Ajour already knows: another comes from the chooser.
      const folder = (await knownFolders()).find(
        (candidate) => candidate.id === payload.folderId,
      );
      if (!folder) {
        unit.refuse("not_found");
        writeJson(response, 404, {
          reason: "clone_refused",
          error: "Ajour no longer knows that folder.",
        });
        return;
      }
      await deckClones
        .choose(
          { pluginId, connectionId, repository: payload.repository },
          payload.clone,
          folder.path,
        )
        .then(
          (clone) => {
            unit.set({ deck: { clone_environment: clone.environment.kind } });
            writeJson(response, 200, { clone });
          },
          (error: unknown) => {
            if (!(error instanceof DeckCloneRefused)) throw error;
            unit.refuse("clone_refused");
            writeJson(response, 400, {
              reason: "clone_refused",
              error: error.message,
            });
          },
        );
    },

    deckClones: async ({ response, unit }) => {
      const clones = await deckClones.clones();
      unit.set({ deck: { clone_count: clones.length } });
      writeJson(response, 200, { clones });
    },

    deckCloneForget: async ({ request, response, unit }) => {
      const payload = await readRequest(request, deckCloneForgetRequestSchema);
      unit.set({
        plugin: { id: payload.pluginId },
        connection: { id: payload.connectionId },
      });
      // As Revoke does: the list comes back whether or not one was forgotten.
      if (!(await deckClones.forget(payload))) unit.refuse("not_found");
      writeJson(response, 200, { clones: await deckClones.clones() });
    },

    deckConsents: async ({ response, unit }) => {
      const consents = await storage.getDeckConsents();
      unit.set({ deck: { consent_count: consents.length } });
      writeJson(response, 200, { consents });
    },

    deckConsentRevoke: async ({ request, response, unit }) => {
      const payload = await readRequest(
        request,
        deckConsentRevokeRequestSchema,
      );
      unit.set({
        plugin: { id: payload.pluginId },
        connection: { id: payload.connectionId },
      });
      if (!(await storage.revokeDeckConsent(payload))) unit.refuse("not_found");
      // Its conversation closes: the running turn and those queued stop.
      const closed = agentRunner.closeConversationWhere((pullRequest) => {
        const source = parseDeckPullRequestKey(pullRequest);
        return (
          source?.pluginId === payload.pluginId &&
          source.connectionId === payload.connectionId &&
          source.repository === payload.repository
        );
      });
      unit.set({ deck: { conversation_closed: closed } });
      writeJson(response, 200, { consents: await storage.getDeckConsents() });
    },

    deckPreload: async (context) => {
      const { response, unit } = context;
      const deck = await deckRequest(context, (body) =>
        deckPreloadRequestSchema.parse(body),
      );
      if (!deck) return;
      unit.set({
        deck: { pull_request_count: deck.ref.pullRequests.length },
      });
      try {
        const preloaded = await deckService.preloadPullRequests(
          deck.source,
          deck.ref.pullRequests,
          deck.codeHost,
        );
        unit.set({
          deck: {
            queued_count: preloaded.queued,
            guide_skipped_count: preloaded.guideSkippedCount,
            file_read_count: preloaded.fileReadCount,
            failed_count: preloaded.failed,
          },
        });
        writeJson(response, 202, { queued: preloaded.queued });
      } catch (error) {
        await deck.failed(error);
      }
    },

    deckStorageGet: async ({ response, unit }) => {
      writeJson(response, 200, await deckCacheStorage(unit));
    },
    // A lower cap evicts at once, closed pull requests first.
    deckStorageSave: async ({ request, response, unit }) => {
      const update = await readRequest(request, deckCacheSettingsUpdateSchema);
      if (update.capBytes !== undefined) {
        await storage.setDeckCacheCapBytes(update.capBytes);
        await deckService.cache.evict();
      }
      // A lower limit deletes review clones at once, the least recently used first.
      if (update.reviewClonesCapBytes !== undefined) {
        await storage.setDeckReviewClonesCapBytes(update.reviewClonesCapBytes);
        await deckReviewClones.evict();
      }
      writeJson(response, 200, await deckCacheStorage(unit));
    },
    // A file Windows holds stays, counted as a pending removal, and goes
    // at a later pass.
    deckStorageClear: async ({ response, unit }) => {
      const before = await deckService.cache.usage();
      await deckService.cache.clear();
      const cleared = await deckCacheStorage(unit);
      unit.set({
        deck: { removed_count: before.entryCount - cleared.entryCount },
      });
      writeJson(response, 200, cleared);
    },
    // The page never names the folder: the API opens its own.
    deckStorageOpenKept: async ({ response, unit }) => {
      const shown = await (options.openFolder
        ? options.openFolder(deckClones.worktreesFolder).then(
            () => true,
            () => false,
          )
        : false);
      if (!shown) {
        unit.refuse("open_failed");
        writeJson(response, 409, {
          error: "Ajour couldn't show this folder in the file manager.",
        });
        return;
      }
      writeJson(response, 200, { ok: true });
    },

    deckReviewClonesClear: async ({ response, unit }) => {
      const removed = await deckReviewClones.clear();
      const cleared = await deckCacheStorage(unit);
      unit.set({ deck: { removed_count: removed } });
      writeJson(response, 200, cleared);
    },
    deckReviewClonesOpen: async ({ response, unit }) => {
      await fs
        .mkdir(deckReviewClones.folder, { recursive: true })
        .catch(() => undefined);
      const shown = await (options.openFolder
        ? options.openFolder(deckReviewClones.folder).then(
            () => true,
            () => false,
          )
        : false);
      if (!shown) {
        unit.refuse("open_failed");
        writeJson(response, 409, {
          error: "Ajour couldn't show this folder in the file manager.",
        });
        return;
      }
      writeJson(response, 200, { ok: true });
    },

    backlogComment: async ({ request, response, url, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const { connectionId } = params;
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
      const operation = backlogCommentOperationSchema.safeParse(
        params.operation,
      );
      if (!operation.success) {
        unit.refuse("unknown_operation");
        writeJson(response, 404, { error: "Unknown comment operation." });
        return;
      }
      const { plugin, runnable, unavailableReason } = await findPlugin(
        pluginManager,
        pluginId,
      );
      if (refuseUnavailablePlugin(response, unit, unavailableReason)) {
        return;
      }
      if (!plugin?.capabilities.connector?.comments) {
        unit.refuse("not_supported");
        writeJson(response, 404, {
          error: "This plugin does not provide comments.",
        });
        return;
      }
      const inactive = await inactiveCapability(
        storage,
        pluginId,
        "connector",
        runnable,
        "using its comments",
      );
      if (inactive) {
        unit.refuse(inactive.reason);
        writeJson(response, 409, { error: inactive.message });
        return;
      }
      // Paused, with a 409, when a secret it needs can't reach the plugin.
      const connection = await storage.connectionForOperation(
        pluginId,
        connectionId,
        secretManifestOf(plugin),
      );
      if (!connection) {
        unit.refuse("connection_not_found");
        writeJson(response, 404, { error: "Connection not found." });
        return;
      }

      // A malformed body fails here, outside the try, as a 400.
      const commentBody = await readJsonBody(request);
      const commentRequest = readInput(() =>
        backlogCommentOperations[operation.data].request.parse(commentBody),
      );
      if (
        !backlogCommentOperationAllowed(
          plugin.capabilities.connector.comments,
          operation.data,
          operation.data === "setItemCommentReaction"
            ? backlogCommentOperations.setItemCommentReaction.request.parse(
                commentRequest,
              ).reaction
            : undefined,
        )
      ) {
        unit.refuse("not_supported");
        writeJson(response, 404, {
          error: "This plugin does not support that on comments.",
        });
        return;
      }
      // An agent's call says so; Ajour's own pages don't. The access it
      // needs follows from the operation, not from the caller.
      const forAgent = url.searchParams.get("agent") === "1";
      const agentNeed =
        operation.data === "listItemComments" ||
        operation.data === "searchItemPeople"
          ? "read"
          : "readWrite";
      // Ids, counts and duration only. Comment text and authors stay out
      // of the event (ADR 0008).
      if (operation.data === "listItemComments") {
        unit.set({
          comment: {
            page:
              "cursor" in commentRequest && commentRequest.cursor
                ? "earlier"
                : "latest",
          },
        });
      } else if ("body" in commentRequest) {
        // Its size and its mentions, never its text.
        unit.set({
          comment: {
            body_length: commentRequest.body.length,
            mention_count:
              commentRequest.body.match(/\]\(mention:/g)?.length ?? 0,
          },
        });
      }
      /**
       * Refuses an agent's call the user doesn't allow on the connection,
       * as stored now: before the plugin runs, and again before a read's
       * text leaves, so a revocation saved meanwhile holds.
       */
      const agentRefusal = `The user hasn't allowed agents to ${agentNeed === "read" ? "read" : "post"} comments on the "${connection.label}" connection.`;
      const agentAllowed = async () => {
        if (!forAgent) return true;
        const current = await storage.getConnection(pluginId, connectionId);
        return Boolean(
          current &&
          agentAccessAllows(connectionAgentAccess(current), agentNeed),
        );
      };
      const refuseAgent = () => {
        unit.refuse("agent_access");
        writeJson(response, 403, { error: agentRefusal });
      };
      if (!(await agentAllowed())) {
        refuseAgent();
        return;
      }
      if (
        refuseAccessOff(
          response,
          unit,
          plugin,
          connection,
          operation.data,
          commentRequest,
        )
      ) {
        return;
      }
      // Checked again at the plugin's admission, after the host's own
      // waits, so a revocation saved meanwhile stops a post.
      let refusedAtAdmission = false;
      const call = admittedCall(plugin, connection.secrets);
      const admit = async (manifest: PluginManifest) => {
        const admitted = call.admit(manifest);
        if (await agentAllowed()) return admitted;
        refusedAtAdmission = true;
        throw new PluginOperationRefused(agentRefusal, "agent_access");
      };
      try {
        const result = await pluginManager.runBacklogCommentOperation(
          pluginId,
          operation.data,
          pluginConnection(connection),
          commentRequest,
          admit,
        );
        // A read's text leaves only while the agent may still read. A
        // change was allowed at admission and has happened: it stands.
        if (agentNeed === "read" && !(await agentAllowed())) {
          refuseAgent();
          return;
        }
        if ("comments" in result) {
          unit.set({
            comment: { comment_count: result.comments.length },
          });
        } else if ("people" in result) {
          unit.set({ mention: { result_count: result.people.length } });
        }
        writeJson(response, 200, result);
      } catch (error) {
        if (refusedAtAdmission) {
          refuseAgent();
          return;
        }
        if (answerAccessOff(response, unit, error)) return;
        const credentials = await failedCall(
          storage,
          unit,
          error,
          call,
          connection,
        );
        writeJson(response, 502, { error: credentials.errorMessage(error) });
      }
    },

    calendar: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const { connectionId } = params;
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
      const operation = calendarOperationSchema.safeParse(params.operation);
      if (!operation.success) {
        unit.refuse("unknown_operation");
        writeJson(response, 404, { error: "Unknown calendar operation." });
        return;
      }
      const { plugin, runnable, unavailableReason } = await findPlugin(
        pluginManager,
        pluginId,
      );
      if (refuseUnavailablePlugin(response, unit, unavailableReason)) {
        return;
      }
      if (!plugin || !pluginHasCalendar(plugin)) {
        unit.refuse("not_supported");
        writeJson(response, 404, {
          error: "This plugin does not provide calendar events.",
        });
        return;
      }
      const inactive = await inactiveCapability(
        storage,
        pluginId,
        "calendar",
        runnable,
        "using its calendar",
      );
      if (inactive) {
        unit.refuse(inactive.reason);
        writeJson(response, 409, { error: inactive.message });
        return;
      }
      // Paused, with a 409, when a secret it needs can't reach the plugin.
      const connection = await storage.connectionForOperation(
        pluginId,
        connectionId,
        secretManifestOf(plugin),
      );
      if (!connection) {
        unit.refuse("connection_not_found");
        writeJson(response, 404, { error: "Connection not found." });
        return;
      }

      // A malformed body fails here, outside the try, as a 400.
      const calendarRequest = await readRequest(
        request,
        calendarOperations[operation.data].request,
      );
      // Ids, range, counts and duration only. Titles and the calendar
      // address stay out of the event (ADR 0005).
      unit.set({
        calendar: {
          range_days:
            (Date.parse(`${calendarRequest.to}T00:00:00Z`) -
              Date.parse(`${calendarRequest.from}T00:00:00Z`)) /
              86_400_000 +
            1,
        },
      });
      const call = admittedCall(plugin, connection.secrets);
      try {
        const result = await pluginManager.runCalendarOperation(
          pluginId,
          operation.data,
          pluginConnection(connection),
          calendarRequest,
          call.admit,
        );
        await storage.recordConnectionSyncSuccess(
          pluginId,
          connectionId,
          Date.now(),
        );
        unit.set({ calendar: { event_count: result.events.length } });
        writeJson(response, 200, result);
      } catch (error) {
        const credentials = await failedCall(
          storage,
          unit,
          error,
          call,
          connection,
        );
        const message = credentials.errorMessage(error);
        await storage.recordConnectionError(pluginId, connectionId, message);
        writeJson(response, 502, { error: message });
      }
    },

    teamCreate: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      unit.set({ plugin: { id: pluginId } });
      const plugin = await teamPlugin(pluginId, response, unit, true);
      if (!plugin) return;
      // A malformed body fails here, outside the try, as a 400.
      const payload = await readRequest(request, teamCreateRouteRequestSchema);
      const call = admittedCall(plugin);
      try {
        writeJson(
          response,
          200,
          await pluginManager.createTeam(
            pluginId,
            payload.values,
            payload.team,
            call.admit,
          ),
        );
      } catch (error) {
        const credentials = call.credentials(payload.values);
        recordPluginFailure(unit, error, credentials.secrets);
        writeJson(response, 502, { error: credentials.errorMessage(error) });
      }
    },

    teamSync: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const { connectionId } = params;
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
      const plugin = await teamPlugin(pluginId, response, unit, false);
      if (!plugin) return;
      // Paused, with a 409, when a secret it needs can't reach the plugin.
      const connection = await storage.connectionForOperation(
        pluginId,
        connectionId,
        secretManifestOf(plugin),
      );
      if (!connection) {
        unit.refuse("connection_not_found");
        writeJson(response, 404, { error: "Connection not found." });
        return;
      }
      const syncRequest = await readRequest(request, teamSyncRequestSchema);
      unit.set({ team_sync: { projects_sent: syncRequest.changes.length } });
      const call = admittedCall(plugin, connection.secrets);
      try {
        const result = await pluginManager.syncTeamProjects(
          pluginId,
          pluginConnection(connection),
          syncRequest,
          call.admit,
        );
        unit.set({
          team_sync: {
            projects_received: result.projects.length,
            assigned_count: result.assigned.length,
            has_more: result.hasMore,
          },
        });
        await storage.recordConnectionSyncSuccess(
          pluginId,
          connectionId,
          Date.now(),
        );
        writeJson(response, 200, result);
      } catch (error) {
        const credentials = await failedCall(
          storage,
          unit,
          error,
          call,
          connection,
        );
        const message = credentials.errorMessage(error);
        await storage.recordConnectionError(pluginId, connectionId, message);
        writeJson(response, 502, { error: message });
      }
    },

    projectSourceSync: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const { connectionId } = params;
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
      const { plugin, runnable, unavailableReason } = await findPlugin(
        pluginManager,
        pluginId,
      );
      if (refuseUnavailablePlugin(response, unit, unavailableReason)) {
        return;
      }
      if (!plugin || !pluginHasProjectSource(plugin)) {
        unit.refuse("not_supported");
        writeJson(response, 409, {
          error: "This plugin does not provide projects from a source.",
        });
        return;
      }
      const inactive = await inactiveCapability(
        storage,
        pluginId,
        "projectSource",
        runnable,
        "syncing its projects",
      );
      if (inactive) {
        unit.refuse(inactive.reason);
        writeJson(response, 409, { error: inactive.message });
        return;
      }
      // Paused, with a 409, when a secret it needs can't reach the plugin.
      const connection = await storage.connectionForOperation(
        pluginId,
        connectionId,
        secretManifestOf(plugin),
      );
      if (!connection) {
        unit.refuse("connection_not_found");
        writeJson(response, 404, { error: "Connection not found." });
        return;
      }
      const payload = await readRequest(
        request,
        projectSourceSyncRouteRequestSchema,
      );
      // A fresh read, or another plugin version, starts over: the cursor
      // only vouches for what this version mapped last time.
      const kept = connection.projectSourceCursor;
      const cursor =
        !payload.fresh && kept?.pluginVersion === plugin.version
          ? kept.value
          : undefined;
      unit.set({
        project_source_sync: {
          trigger: payload.trigger,
          has_cursor: cursor !== undefined,
        },
      });
      const call = admittedCall(plugin, connection.secrets);
      const savesAtStart = storage.connectionSaveCount(pluginId, connectionId);
      try {
        const result = await pluginManager.syncProjects(
          pluginId,
          pluginConnection(connection),
          // The trigger lets a plugin that answers from a cache read the
          // source when the user asked for the sync (#686).
          { ...(cursor ? { cursor } : {}), trigger: payload.trigger },
          call.admit,
        );
        if ("unchanged" in result) {
          // Without a cursor there was nothing to compare with: the plugin
          // skipped the read, and the user would wait for projects that
          // never come.
          if (!cursor) {
            throw new Error(
              "The plugin reported no change, but Ajour sent it no cursor to compare with.",
            );
          }
          unit.set({ project_source_sync: { unchanged: true } });
        } else {
          unit.set({
            project_source_sync: {
              unchanged: false,
              project_count: result.snapshot.projects.length,
              task_count: result.snapshot.projects.reduce(
                (count, project) => count + project.tasks.length,
                0,
              ),
              has_next_cursor: result.cursor !== undefined,
            },
          });
        }
        const nextCursor = "unchanged" in result ? cursor : result.cursor;
        const recorded = await storage.recordProjectSourceSync(
          pluginId,
          connectionId,
          nextCursor
            ? { value: nextCursor, pluginVersion: plugin.version }
            : undefined,
          Date.now(),
          savesAtStart,
        );
        // Saved while the plugin ran: the answer may be for the account the
        // connection pointed at before, and so would its cursor.
        if (!recorded) {
          unit.refuse("connection_changed_during_sync");
          writeJson(response, 409, {
            error: "The connection changed while syncing. Sync again.",
          });
          return;
        }
        const { summary } = await findConnectionSummary(
          storage,
          pluginManager,
          pluginId,
          connectionId,
        );
        writeJson(
          response,
          200,
          projectSourceSyncRouteResponseSchema.parse(
            "unchanged" in result
              ? { connection: summary, unchanged: true }
              : { connection: summary, snapshot: result.snapshot },
          ),
        );
      } catch (error) {
        const credentials = await failedCall(
          storage,
          unit,
          error,
          call,
          connection,
        );
        const message = credentials.errorMessage(error);
        await storage.recordConnectionError(pluginId, connectionId, message);
        writeJson(response, 502, { error: message });
      }
    },

    timeSyncRound: async ({ request, response, params, unit }) => {
      const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
      const { connectionId } = params;
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
      const { plugin, runnable, unavailableReason } = await findPlugin(
        pluginManager,
        pluginId,
      );
      if (refuseUnavailablePlugin(response, unit, unavailableReason)) {
        return;
      }
      if (!plugin || !pluginHasTimeSync(plugin)) {
        unit.refuse("not_supported");
        writeJson(response, 409, {
          error: "This plugin does not sync time entries.",
        });
        return;
      }
      const inactive = await inactiveCapability(
        storage,
        pluginId,
        "timeSync",
        runnable,
        "syncing time entries",
      );
      if (inactive) {
        unit.refuse(inactive.reason);
        writeJson(response, 409, { error: inactive.message });
        return;
      }
      // Paused, with a 409, when a secret it needs can't reach the plugin.
      const connection = await storage.connectionForOperation(
        pluginId,
        connectionId,
        secretManifestOf(plugin),
      );
      if (!connection) {
        unit.refuse("connection_not_found");
        writeJson(response, 404, { error: "Connection not found." });
        return;
      }
      const round = await readRequest(request, timeSyncRequestSchema);
      unit.set({
        time_sync_round: {
          change_count: round.changes.length,
          has_cursor: round.cursor !== undefined,
        },
      });
      const call = admittedCall(plugin, connection.secrets);
      try {
        const result = await pluginManager.syncTimeEntries(
          pluginId,
          pluginConnection(connection),
          round,
          call.admit,
        );
        // A check round the plugin found unchanged (#843): nothing to count,
        // and the window keeps the connection it already has, so no overview
        // is built every few seconds. It is a quiet noop, which the local
        // log file leaves out (#844).
        if ("unchanged" in result) {
          unit.set({ time_sync_round: { unchanged: true } }).quiet();
          writeJson(response, 200, timeSyncRouteResponseSchema.parse(result));
          return;
        }
        const count = (status: string) =>
          result.results.filter((answer) => answer.status === status).length;
        unit.set({
          time_sync_round: {
            unchanged: false,
            synced_count: count("synced"),
            refused_count: count("refused"),
            failed_count: count("failed"),
            entry_count: result.entries.length,
          },
        });
        // The round's time and outcome are the window's to keep (#685). The
        // connection's last sync and error stay the project source's, which
        // a round every few seconds would otherwise hide.
        const { summary } = await findConnectionSummary(
          storage,
          pluginManager,
          pluginId,
          connectionId,
        );
        writeJson(
          response,
          200,
          timeSyncRouteResponseSchema.parse({ connection: summary, ...result }),
        );
      } catch (error) {
        const credentials = await failedCall(
          storage,
          unit,
          error,
          call,
          connection,
        );
        writeJson(response, 502, { error: credentials.errorMessage(error) });
      }
    },

    backlogImportStage: async ({ request, response, unit }) => {
      const payload = await readRequest(
        request,
        backlogImportPushRequestSchema,
      );
      const staged = backlogImportPushResponseSchema.parse(
        await storage.stageImportItems(payload.items),
      );
      unit.set({
        backlog_import: {
          candidate_count: payload.items.length,
          staged_count: staged.queuedCount,
          updated_count: staged.updatedCount,
        },
      });
      writeJson(response, 200, staged);
    },

    backlogImportList: async ({ response, unit }) => {
      const imports = backlogImportListResponseSchema.parse(
        await storage.listStagedImports(),
      );
      unit.set({ backlog_import: { candidate_count: imports.items.length } });
      writeJson(response, 200, imports);
    },

    backlogImportSelect: async ({ request, response, unit }) => {
      const payload = await readRequest(
        request,
        backlogImportSelectionUpdateSchema,
      );
      const updatedCount = await storage.updateImportSelection(
        payload.ids,
        payload.selected,
      );
      unit.set({
        backlog_import: {
          candidate_count: payload.ids.length,
          updated_count: updatedCount,
        },
      });
      writeJson(
        response,
        200,
        backlogImportSelectionResponseSchema.parse({ updatedCount }),
      );
    },

    backlogImportDismiss: async ({ request, response, unit }) => {
      const payload = await readRequest(
        request,
        backlogImportDismissRequestSchema,
      );
      unit.set({ backlog_import: { candidate_count: payload.ids.length } });
      writeJson(
        response,
        200,
        backlogImportDismissResponseSchema.parse(
          await storage.dismissImports(payload.ids),
        ),
      );
    },

    backlogImportRestore: async ({ request, response }) => {
      const payload = await readRequest(
        request,
        backlogImportRestoreRequestSchema,
      );
      writeJson(
        response,
        200,
        backlogImportRestoreResponseSchema.parse({
          result: await storage.restoreDismissedImports(payload.undoToken),
        }),
      );
    },

    backlogImportCommit: async ({ request, response, unit }) => {
      const payload = await readRequest(
        request,
        backlogImportCommitRequestSchema,
      );
      const items = await storage.commitSelectedImports(payload.ids);
      unit.set({ backlog_import: { committed_count: items.length } });
      writeJson(
        response,
        200,
        backlogImportCommitResponseSchema.parse({
          items,
          committedCount: items.length,
        }),
      );
    },
  };

  /**
   * The connection and plugin a settle or description route runs, or
   * undefined once it answered why not: the connection is missing, the plugin
   * or its backlog capability is off, or the plugin lacks the feature.
   */
  async function backlogTarget(
    {
      response,
      params,
      unit,
    }: RouteContext<
      | "settleStateList"
      | "itemTypeDescribe"
      | "settleWrite"
      | "assigneeSearch"
      | "descriptionRead"
      | "descriptionWrite"
      | "activityList"
      | "itemCreate"
    >,
    action: string,
    supported: (plugin: PluginManifest) => boolean,
    unsupported: string,
  ) {
    const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
    const { connectionId } = params;
    unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
    const connection = await storage.getConnection(pluginId, connectionId);
    if (!connection) {
      unit.refuse("connection_not_found");
      writeJson(response, 404, {
        error: "Plugin connection not found.",
      });
      return undefined;
    }
    const { plugin, runnable, unavailableReason } = await findPlugin(
      pluginManager,
      pluginId,
    );
    if (refuseUnavailablePlugin(response, unit, unavailableReason)) {
      return undefined;
    }
    const inactive = await inactiveCapability(
      storage,
      pluginId,
      "connector",
      runnable,
      action,
    );
    if (inactive) {
      unit.refuse(inactive.reason);
      writeJson(response, 409, { error: inactive.message });
      return undefined;
    }
    if (!plugin || !supported(plugin)) {
      unit.refuse("not_supported");
      writeJson(response, 409, { error: unsupported });
      return undefined;
    }
    // Paused, with a 409, when a secret it needs can't reach the broker.
    const operationConnection = await storage.connectionForOperation(
      pluginId,
      connectionId,
      secretManifestOf(plugin),
    );
    if (!operationConnection) {
      unit.refuse("connection_not_found");
      writeJson(response, 404, { error: "Plugin connection not found." });
      return undefined;
    }
    return {
      pluginId,
      connection: operationConnection,
      plugin,
      call: admittedCall(plugin, operationConnection.secrets),
    };
  }

  /**
   * Refuses a save that gives a secret field a value the vault can't keep:
   * there is no plain-text fallback. True when it refused. A save that
   * leaves every secret empty goes on, so a plugin without secrets works.
   * `normalizedConfig`, the plugin's answer, counts too: a key the manifest
   * doesn't declare goes to the vault, so it needs one as a secret does.
   */
  async function refuseSecretsWithoutVault(
    unit: Unit<AjourCatalog, "connection.save" | "agent_task.configure">,
    response: ServerResponse,
    fields: readonly SecretFieldDeclaration[],
    values: PluginFieldValues,
    normalizedConfig?: PluginFieldValues,
  ) {
    const declared = new Set(fields.map((field) => field.id));
    const needsVault =
      fields.some(
        (field) => field.secret && !isEmptySecretValue(values[field.id]),
      ) ||
      Object.entries(withoutReservedFields(normalizedConfig ?? {})).some(
        ([id, value]) => !declared.has(id) && !isEmptySecretValue(value),
      );
    if (!needsVault) return false;
    const status = await storage.vaultStatus();
    if (status.state !== "unavailable") return false;
    unit.refuse("vault_unavailable");
    writeJson(response, 400, {
      error: new VaultUnavailableError(status.reason).message,
    });
    return true;
  }

  /**
   * Refuses an agent's description call the user doesn't allow on the
   * connection: it needs Read to read the description and Read and write to
   * change it, whatever the page asks. True when it refused.
   */
  function refuseAgentDescription(
    {
      response,
      url,
      unit,
    }: RouteContext<"descriptionRead" | "descriptionWrite">,
    connection: StoredConnection,
    writes: boolean,
  ) {
    if (
      url.searchParams.get("agent") !== "1" ||
      agentAccessAllows(
        connectionAgentAccess(connection),
        writes ? "readWrite" : "read",
      )
    ) {
      return false;
    }
    unit.refuse("agent_access");
    writeJson(response, 409, {
      error: `The user hasn't allowed agents to ${writes ? "change" : "read"} descriptions on the "${connection.label}" connection.`,
    });
    return true;
  }

  /**
   * Answers a failed plugin call on a connection with the plugin's error,
   * redacted, and records it on the request's event.
   */
  async function failPluginCall(
    response: ServerResponse,
    unit: Parameters<typeof recordPluginFailure>[0],
    error: unknown,
    call: ReturnType<typeof admittedCall>,
    connection: OperationConnection,
    /** More of the answer, such as whether a create made anything. */
    extra: Record<string, unknown> = {},
  ) {
    if (answerAccessOff(response, unit, error, extra)) return;
    const credentials = await failedCall(
      storage,
      unit,
      error,
      call,
      connection,
    );
    // The message reaches the user, and a description's is stored with the item.
    writeJson(response, 502, {
      error: credentials.errorMessage(error),
      ...extra,
    });
  }

  /**
   * The prelude of Deck's routes: the connection, the body read with
   * `parse`, the access its reads need, and the code host bound to the
   * connection. Undefined once it answered. `failed` answers an error the
   * service threw.
   */
  async function deckRequest<Ref>(
    {
      request,
      response,
      params,
      unit,
    }: RouteContext<"deckOpen" | "deckPreload" | "deckSinceReview">,
    parse: (body: unknown) => Ref,
    /** The operations it calls beside the file list and the files. */
    operations: string[] = [],
  ) {
    const pluginId = readInput(() => pluginIdSchema.parse(params.pluginId));
    const { connectionId } = params;
    unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
    const source = { pluginId, connectionId };
    // Taken before the first wait: a connection removed from here on opens
    // and preloads nothing, though this request found it.
    const generation = deckService.cache.generation(source);
    const found = await codeHostConnection(
      response,
      unit,
      pluginId,
      connectionId,
    );
    if (!found) return undefined;
    const { plugin, connection } = found;
    const body = await readJsonBody(request);
    const ref = readInput(() => parse(body));
    for (const operation of [
      "getPullRequestContent",
      "getFileContent",
      "getFileContents",
      ...operations,
    ]) {
      if (refuseAccessOff(response, unit, plugin, connection, operation)) {
        return undefined;
      }
    }
    const call = admittedCall(plugin, connection.secrets);
    const codeHost: DeckCodeHost = {
      run: deckRun(plugin, (operation, operationRequest) =>
        pluginManager.runCodeHostOperation(
          pluginId,
          operation,
          pluginConnection(connection),
          operationRequest,
          call.admit,
        ),
      ),
      generation,
    };
    return {
      source,
      ref,
      codeHost,
      pluginName: plugin.displayName,
      async failed(error: unknown) {
        if (error instanceof DeckBuildReplaced) {
          unit.refuse("replaced");
          writeJson(response, 409, { error: error.message });
          return;
        }
        if (error instanceof DeckConnectionRemoved) {
          unit.refuse("connection_removed");
          writeJson(response, 409, {
            error: error.message,
            reason: "connection_removed",
          });
          return;
        }
        if (error instanceof PluginExportMissing) {
          // An older plugin: the page links Settings › Plugins.
          unit.refuse("not_supported");
          writeJson(response, 404, {
            error: pluginUpdateMessage(
              plugin.displayName,
              "review pull requests in Deck",
            ),
            reason: "not_supported",
          });
          return;
        }
        if (answerAccessOff(response, unit, error)) return;
        const credentials = await failedCall(
          storage,
          unit,
          error,
          call,
          connection,
        );
        writeJson(response, 502, { error: credentials.errorMessage(error) });
      },
    };
  }

  /**
   * The code host plugin and connection a pull request route acts on, or
   * undefined once it answered a refusal: the plugin is unavailable, has no
   * pull requests or has its Pull requests switch off, or the connection is
   * missing. A connection whose secrets can't reach the plugin is paused,
   * with a 409.
   */
  async function codeHostConnection(
    response: ServerResponse,
    unit: {
      refuse(
        reason:
          | "not_supported"
          | "connection_not_found"
          | "system_off"
          | "plugin_off"
          | "needs_consent"
          | "capability_off",
      ): void;
    },
    pluginId: string,
    connectionId: string,
  ) {
    const { plugin, runnable, unavailableReason } = await findPlugin(
      pluginManager,
      pluginId,
    );
    if (refuseUnavailablePlugin(response, unit, unavailableReason)) {
      return;
    }
    if (!plugin || !pluginHasCodeHost(plugin)) {
      unit.refuse("not_supported");
      writeJson(response, 404, {
        error: "This plugin does not provide pull requests.",
      });
      return;
    }
    const inactive = await inactiveCapability(
      storage,
      pluginId,
      "codeHost",
      runnable,
      "using its pull requests",
    );
    if (inactive) {
      unit.refuse(inactive.reason);
      writeJson(response, 409, { error: inactive.message });
      return;
    }
    const connection = await storage.connectionForOperation(
      pluginId,
      connectionId,
      secretManifestOf(plugin),
    );
    if (!connection) {
      unit.refuse("connection_not_found");
      writeJson(response, 404, { error: "Connection not found." });
      return;
    }
    return { plugin, connection };
  }

  /**
   * Refuses an operation the connection's access doesn't allow, before the
   * plugin runs: a 403 naming the choice it needs, so the web can hold the
   * edit. True when it refused.
   */
  function refuseAccessOff(
    response: ServerResponse,
    unit: Parameters<typeof recordPluginFailure>[0],
    plugin: PluginManifest,
    connection: StoredConnection,
    operation: string,
    /** The call's input, when the choice depends on it. */
    request?: unknown,
  ) {
    const refusal = connectionAccessRefusal(
      plugin,
      connection,
      operation,
      request,
    );
    if (!refusal) return false;
    unit.refuse("access_off");
    writeJson(response, 403, accessOffAnswer(refusal));
    return true;
  }

  /**
   * Answers a call the connection's access stopped at its gate or while it
   * ran, as `refuseAccessOff` does, with `extra`. True when it did.
   */
  function answerAccessOff(
    response: ServerResponse,
    unit: Parameters<typeof recordPluginFailure>[0],
    error: unknown,
    extra: Record<string, unknown> = {},
  ) {
    const answer = accessOffAnswer(error);
    if (!answer) return false;
    recordPluginFailure(unit, error);
    writeJson(response, 403, { ...answer, ...extra });
    return true;
  }

  /**
   * The team plugin a team route runs, or undefined once it answered why
   * not: the plugin has no team, or it or its team capability is off.
   */
  async function teamPlugin(
    pluginId: string,
    response: ServerResponse,
    unit: Unit<AjourCatalog, "team.create" | "team.sync">,
    create: boolean,
  ) {
    const { plugin, runnable, unavailableReason } = await findPlugin(
      pluginManager,
      pluginId,
    );
    if (refuseUnavailablePlugin(response, unit, unavailableReason)) {
      return undefined;
    }
    if (!plugin || !pluginHasTeam(plugin)) {
      unit.refuse("not_supported");
      writeJson(response, 404, {
        error: "This plugin does not sync a team's projects.",
      });
      return undefined;
    }
    const inactive = await inactiveCapability(
      storage,
      pluginId,
      "team",
      runnable,
      create ? "creating a team" : "syncing its projects",
    );
    if (inactive) {
      unit.refuse(inactive.reason);
      writeJson(response, 409, { error: inactive.message });
      return undefined;
    }
    return plugin;
  }

  const server = createServer((request, response) => {
    void serveRequest(request, response);
  });
  server.on("connection", (socket: Socket) => {
    runtime.openSockets.add(socket);
    socket.once("close", () => runtime.openSockets.delete(socket));
  });

  /**
   * Serves one request inside its event. The host check comes first, then
   * MCP, which has its own rules (bearer tokens, and no browser origins at
   * all), then the origin check, the window token and the route table.
   */
  async function serveRequest(
    request: IncomingMessage,
    response: ServerResponse,
  ) {
    const url = requestUrlOf(request);
    const isMcp = url.pathname === "/mcp" || url.pathname.startsWith("/mcp/");
    const hookId = hookPathId(url.pathname);
    const fromAgent = isMcp || url.searchParams.get("agent") === "1";
    const requestOrigin = request.headers.origin;
    const origin = !requestOrigin
      ? "none"
      : isAllowedRequestOrigin(requestOrigin, allowedOrigins)
        ? "app"
        : "refused";
    await serveWithEvent(
      events,
      request,
      response,
      {
        trigger: fromAgent ? "agent" : "system",
        origin,
        cutOff: () => runtime.cutOffSockets.has(request.socket),
      },
      async (unit, exchange): Promise<Settlement | void> => {
        if (runtime.stopping) {
          unit.refuse("stopping");
          writeJson(response, 503, { error: "App API is shutting down." });
          return;
        }
        if (
          !request.headers.host ||
          !isAllowedRequestHost(request.headers.host)
        ) {
          unit.refuse("host_refused");
          writeJson(response, 403, { error: "Request host is not allowed." });
          return;
        }
        // A tool's hook (#726), like MCP, is no browser and holds no
        // window token: its own token, in the URL, is its credential.
        if (hookId !== undefined) {
          await serveHandoffHook(request, response, url, hookId, unit);
          return;
        }
        if (url.pathname === BROWSER_MCP_PATH) {
          try {
            await browserMcp.handle(request, response, unit);
          } catch (error) {
            if (exchange.isHangUp(error)) return;
            if (unit.outcome === undefined) unit.fail(withoutContent(error));
            if (!response.headersSent) {
              writeJson(response, 500, { error: errorMessage(error) });
            }
          }
          return;
        }
        if (isMcp) {
          try {
            return await handleMcpRequest(request, response, url.pathname, {
              ...mcpContext,
              unit,
            });
          } catch (error) {
            if (exchange.isHangUp(error)) return;
            if (error instanceof InvalidRequestError) {
              unit.fail(withoutContent(error)).refuse("invalid_request");
              if (!response.headersSent) {
                writeInvalidRequest(request, response, error);
              }
              return;
            }
            // An outcome MCP recorded stands, as a thrown error never
            // downgrades it.
            if (unit.outcome === undefined) unit.fail(withoutContent(error));
            if (!response.headersSent) {
              writeJson(response, 500, { error: errorMessage(error) });
            }
          }
          return;
        }
        if (origin === "refused") {
          unit.refuse("origin_refused");
          writeJson(response, 403, { error: "Request origin is not allowed." });
          return;
        }
        if (requestOrigin) {
          response.setHeader("Access-Control-Allow-Origin", requestOrigin);
          response.setHeader("Vary", "Origin");
        }

        // A preflight carries no token and runs nothing.
        if (request.method === "OPTIONS") {
          writeJson(response, 204);
          return;
        }

        // Only Ajour's window holds the token. The health check stays open,
        // with no token and no Origin, so main can tell whether another
        // Ajour holds the port.
        if (
          url.pathname !== ROUTES.health.path &&
          !holdsWindowToken(request.headers[WINDOW_TOKEN_HEADER], windowToken)
        ) {
          unit.refuse("token_refused");
          writeJson(response, 401);
          return;
        }

        // The window's requests carry an Origin: the desktop window's are
        // cross-origin, and the dev proxy adds one to a same-origin GET. A
        // request without one, such as a no-cors redirect from another page
        // in the window's session, is not the window's own.
        if (url.pathname !== ROUTES.health.path && !requestOrigin) {
          unit.refuse("origin_refused");
          writeJson(response, 403, { error: "Request origin is not allowed." });
          return;
        }

        const route = matchRoute(request.method, url.pathname);
        if (!route) {
          unit.refuse("no_route");
          writeJson(response, 404, {
            error: `No route for ${request.method ?? "GET"} ${url.pathname}`,
          });
          return;
        }
        const routed = route.name ? unit.rename(route.name) : unit;
        routed.set({ http: { route: route.path } });
        try {
          const handle = handlers[route.id] as (
            context: RouteContext<RouteId>,
          ) => Promise<void> | void;
          const handled = Promise.resolve(
            handle({
              request,
              response,
              url,
              origin: requestOrigin,
              params: readInput(() =>
                decodeParams(route.rawParams),
              ) as RouteParams<RouteId>,
              unit: routed as RouteContext<RouteId>["unit"],
              stream: exchange.stream,
            }),
          );
          // A stop waits on what runs plugin code, never on a stream.
          if (runsPluginOperations(route.name)) {
            runtime.inFlight.add(handled);
            void handled
              .finally(() => runtime.inFlight.delete(handled))
              .catch(() => undefined);
          }
          await handled;
        } catch (error) {
          // The client hung up, and the error is its interrupted body or
          // connection: the seam ends the request `cancelled`.
          if (exchange.isHangUp(error)) return;
          // A connection whose secrets can't reach its plugin is paused,
          // and a secret the vault can't encrypt is refused: neither is a
          // failure of Ajour's, and neither message holds a secret.
          if (error instanceof ConnectionPausedError) {
            (routed as Unit<AjourCatalog, "backlog.sync">).refuse(
              "secret_unavailable",
            );
            writeJson(response, 409, { error: error.message });
            return;
          }
          if (error instanceof VaultUnavailableError) {
            (routed as Unit<AjourCatalog, "connection.save">).refuse(
              "vault_unavailable",
            );
            writeJson(response, 400, { error: error.message });
            return;
          }
          // Ajour's own errors only. Only a route knows the connection whose
          // secrets a plugin error may echo, so each catches its plugin call
          // and answers with its connection's credentials' `errorMessage`.
          routed.fail(withoutContent(error));
          if (error instanceof InvalidRequestError) {
            routed.refuse("invalid_request");
            writeInvalidRequest(request, response, error);
            return;
          }
          writeJson(response, 400, {
            error: errorMessage(error),
          });
        }
      },
    );
  }

  /**
   * `POST /hooks/handoff/:id?token=…`: a tool's hook says its thread
   * changed. Served after the host check and before the window's origin
   * and token checks, as MCP is. It refuses any Origin, so no web page
   * reaches it, and answers with no CORS headers. A wrong, revoked or
   * missing token gets the 404 an unknown id gets. A valid post schedules
   * one refresh of that handoff and reads its body only to discard it,
   * up to `MAX_HOOK_BODY_BYTES`. The event never holds the id, the token,
   * the URL or the body.
   */
  async function serveHandoffHook(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    id: string,
    requestUnit: Unit<AjourCatalog, "api.request">,
  ) {
    const unit = requestUnit.rename("handoff.hook");
    unit.set({ http: { route: "/hooks/handoff/:id" } });
    const answer = (status: number) => {
      response.writeHead(status, { "Cache-Control": "no-store" });
      response.end();
    };
    if (request.headers.origin) {
      unit.refuse("browser_origin");
      answer(403);
      return;
    }
    if (request.method !== "POST") {
      unit.set({ handoff: { hook: "unknown" } }).refuse("unknown_hook");
      answer(404);
      return;
    }
    const drained: { body: Awaited<ReturnType<typeof drainHookBody>> } = {
      body: "read",
    };
    const { result, tool } = await handoffHooks.receive(
      id,
      url.searchParams.get("token"),
      async () => (drained.body = await drainHookBody(request)) === "read",
    );
    // A client that left gets no answer; the seam records it.
    if (drained.body === "closed") return;
    if (result === "dropped") {
      if (tool) unit.set({ handoff: { tool } });
      unit.refuse("body_too_large");
      answer(413);
      return;
    }
    unit.set({ handoff: { hook: result, ...(tool ? { tool } : {}) } });
    if (result === "unknown") {
      unit.refuse("unknown_hook");
      answer(404);
      return;
    }
    if (result === "rate_limited") {
      unit.refuse("rate_limited");
      response.writeHead(429, {
        "Cache-Control": "no-store",
        "Retry-After": "60",
      });
      response.end();
      return;
    }
    answer(204);
  }

  appApiRuntimesByServer.set(server, runtime);
  server.once("close", () => {
    void deckService.close();
    handoffHooks.close();
    commandBridge.close();
    mcpBridge.close();
    clearInterval(stallTimer);
    agentSessions.close();
    // Chrome closes once no run or chat can reach it any more. A stop
    // records a failure on its own `api.stop`; a close without one records
    // it on an `api.stop` of its own.
    const agents = stopAgents();
    void Promise.all([agents.runner, agents.browser]).catch((error) => {
      if (runtime.stopping) return;
      events
        .start("api.stop", { kind: "lifecycle", trigger: "system" })
        .fail(error)
        .end();
    });
    sessionPackages.close();
    // A stop closes the server first, and drains the plugins itself.
    if (!runtime.stopping) {
      void (async () => {
        processBroker.quitting();
        await Promise.all([
          pluginManager.shutdown(),
          projectDataShapePluginManager.shutdown(),
        ]);
        await processBroker.shutdown();
        await storage.flushBrokerActivity();
      })().catch(() => undefined);
    }
  });
  return server;
}

/**
 * A capability an update adds starts off, so the update changes nothing until
 * the user turns it on. A plugin with one switchable capability follows its
 * plugin switch alone, so it keeps no capability switch. A capability that
 * always starts off (`capabilityStartsOff`), such as Time entries, is off
 * on a new install too, since only the user's choice turns it on.
 */
async function applyCapabilityDefaults(
  storage: AppApiStorage,
  manifest: PluginManifest,
  previous: PluginManifest | undefined,
) {
  for (const capability of switchableCapabilitySchema.options) {
    if (!pluginHasSwitchableCapabilities(manifest)) {
      if (!capabilityStartsOff(capability)) {
        await storage.setPluginCapabilityEnabled(manifest.id, capability, true);
      }
    } else if (
      previous &&
      pluginHasCapability(manifest, capability) &&
      !pluginHasCapability(previous, capability)
    ) {
      await storage.setPluginCapabilityEnabled(manifest.id, capability, false);
      const pullRequestAutoSync = manifest.connectionFields.find(
        (field) => field.id === "pullRequestAutoSync",
      )?.defaultValue;
      await storage.adoptAddedCapability(
        manifest.id,
        capability,
        typeof pullRequestAutoSync === "boolean" ? pullRequestAutoSync : true,
      );
    }
  }
}

export async function installPluginForServer(
  server: Server,
  archiveBytes: Uint8Array,
  archiveFilename: string,
  options: {
    enableAfterInstall?: boolean;
    /** Where the archive came from. Absent means a file the user chose. */
    origin?: PluginOrigin;
  } = {},
) {
  const runtime = appApiRuntimesByServer.get(server);
  if (!runtime) {
    throw new Error("Plugin installation requires an active app API runtime.");
  }
  const origin: PluginOrigin = options.origin ?? {
    kind: "file",
    signed: false,
    installedAt: new Date().toISOString(),
  };

  // The state loads, and its secrets move into the vault, before the
  // package change: the load lists the plugins, which waits for that change.
  await runtime.storage.ready();
  const before = await runtime.pluginManager.inspectPlugins();
  const installedPlugin = await runtime.pluginManager.installPluginArchive(
    archiveBytes,
    archiveFilename,
    // Saved before the package change ends, so nothing runs the new package
    // with activation state meant for the old one.
    async (installed) => {
      // First, so a signed package replaced by an unsigned one never runs as
      // signed, even when a later step fails.
      const previousOrigin = await runtime.storage.getPluginOrigin(
        installed.manifest.id,
      );
      await runtime.storage.setPluginOrigin(installed.manifest.id, {
        ...origin,
        installedAt: previousOrigin
          ? new Date(
              Math.max(Date.now(), Date.parse(previousOrigin.installedAt) + 1),
            ).toISOString()
          : origin.installedAt,
      });
      // An update keeps the activation the user chose for the previous version.
      const pluginId = installed.manifest.id;
      if (!installed.replaced && options.enableAfterInstall === false) {
        await runtime.storage.setPluginEnabled(pluginId, false);
      }
      // A fresh install's handoff tools start off, whatever an earlier
      // install of the same id left (#760).
      if (!installed.replaced)
        await runtime.storage.clearHandoffToolSwitches(pluginId);
      const previous = [
        ...before.plugins,
        ...before.unavailable.map((plugin) => plugin.manifest),
      ].find((plugin) => plugin.id === pluginId);
      if (installed.replaced) {
        // An update that reaches more than the user allowed installs off, and
        // the plugin page asks for their consent.
        const previousAccess = before.access.get(pluginId);
        const decision = decideUpdateConsent({
          consent: await runtime.storage.getPluginConsent(pluginId),
          previous: previous
            ? {
                version: previous.version,
                ...(previousAccess ? { access: previousAccess.summary } : {}),
              }
            : undefined,
          wasOn: await runtime.storage.isPluginSwitchedOn(pluginId),
          next: {
            version: installed.manifest.version,
            access: installed.access.summary,
          },
          at: Date.now(),
        });
        if (decision.record) {
          await runtime.storage.recordPluginConsent(pluginId, decision.record);
        }
        if (decision.turnOff) {
          await runtime.storage.setPluginEnabled(pluginId, false);
        }
      }
      await applyCapabilityDefaults(
        runtime.storage,
        installed.manifest,
        installed.replaced ? previous : undefined,
      );
    },
  );
  runtime.sessionPackages.invalidate(installedPlugin.manifest.id);
  // The sessions the previous package opened end with it.
  if (installedPlugin.replaced)
    await runtime.processBroker.endSessions(installedPlugin.manifest.id);
  await runtime.pluginManager.syncReadiness();
  return pluginInstallResponseSchema.parse({
    plugin: installedPlugin.manifest,
    replaced: installedPlugin.replaced,
    overview: await getOverview(runtime.storage, runtime.pluginManager),
  });
}

export async function uninstallPluginForServer(
  server: Server,
  pluginId: string,
) {
  const runtime = appApiRuntimesByServer.get(server);
  if (!runtime) {
    throw new Error("Plugin uninstall requires an active app API runtime.");
  }

  // Refused before the package goes: a vault that can't drop the plugin's
  // secrets would leave its data behind a package that is already gone.
  await runtime.storage.assertSecretsChangeable();
  await runtime.projectDataShapePluginManager.cancelOperations(
    new Error(`Plugin "${pluginId}" was uninstalled.`),
    "uninstalled",
    pluginId,
  );
  const removedPlugin = await runtime.pluginManager.uninstallPlugin(pluginId);
  runtime.sessionPackages.invalidate(removedPlugin.id);
  await runtime.processBroker.endSessions(removedPlugin.id);
  await runtime.removePluginData(removedPlugin.id);
  await runtime.pluginManager.syncReadiness();
  return pluginUninstallResponseSchema.parse({
    pluginId: removedPlugin.id,
    overview: await getOverview(runtime.storage, runtime.pluginManager),
  });
}

export async function startAppApiServer(
  options: AppApiServerOptions = {},
): Promise<Server> {
  const host = options.host ?? process.env.AJOUR_APP_API_HOST ?? "127.0.0.1";
  const port = options.port ?? Number(process.env.AJOUR_APP_API_PORT ?? 8787);
  const server = createAppApiServer(options);
  const runtime = appApiRuntimesByServer.get(server)!;
  const unit = runtime.events.start("api.start", {
    kind: "lifecycle",
    trigger: "boot",
  });
  unit.set({ api: { port } });
  const listenStartedAt = Date.now();

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    unit.fail(withoutContent(error), {
      reason:
        (error as { code?: unknown } | null)?.code === "EADDRINUSE"
          ? "port_in_use"
          : "listen_error",
    });
    throw error;
  } finally {
    const address = server.address();
    unit.set({
      api: {
        listen_ms: Date.now() - listenStartedAt,
        ...(address && typeof address === "object"
          ? { port: address.port }
          : {}),
      },
    });
    unit.end();
  }
  runtime.port =
    (server.address() as { port?: number } | null)?.port ?? runtime.port;
  if (options.reportProcessCrashes) {
    runtime.stopWatchingCrashes = watchProcessCrashes(runtime.events);
  }
  // What an earlier run left of Deck's worktrees in the user's clones goes
  // once the API listens (#795), and once the first request has loaded the
  // state that says which clones the user chose: the sweep never loads it
  // itself, so the load stays that request's, with its one event.
  runtime.deckClonesSwept = runtime.storage
    .whenStateLoaded()
    .then(() => runtime.deckClones.sweepAtStart())
    // Ajour's review clones unused for 14 days go (#1005).
    .then(() => runtime.deckReviewClones.evict())
    .then(() => undefined)
    .catch(() => undefined);

  return server;
}

/** Whether a route's requests run plugin code, as its event's kinds say. */
function runsPluginOperations(name: string | undefined) {
  const spec = name
    ? (catalog.events as Record<string, { kinds: readonly string[] }>)[name]
    : undefined;
  return spec?.kinds.includes("plugin_operation") ?? false;
}

/** Resolves once every promise in `running`, as it changes, settled, or after `ms`. */
async function settledWithin(running: Set<Promise<unknown>>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"deadline">((resolve) => {
    timer = setTimeout(() => resolve("deadline"), ms);
  });
  try {
    while (running.size > 0) {
      const ended = await Promise.race([
        Promise.allSettled([...running]).then(() => "settled" as const),
        deadline,
      ]);
      if (ended === "deadline") return;
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Stops the API: new requests are refused, the requests and plugin
 * operations running get up to `pluginDrainMs` to finish while the agent
 * runner stops, then the plugin hosts stop and the connections close. Its
 * `api.stop` event times each phase.
 */
export async function stopAppApiServer(server: Server): Promise<void> {
  const runtime = appApiRuntimesByServer.get(server);
  const unit = runtime?.events.start("api.stop", {
    kind: "lifecycle",
    trigger: "system",
  });
  try {
    if (runtime) {
      runtime.stopping = true;
      runtime.stopWatchingCrashes?.();
      unit?.set({
        api: {
          port: runtime.port,
          plugin_operations_running:
            runtime.pluginManager.activeOperationCount +
            runtime.projectDataShapePluginManager.activeOperationCount,
        },
      });
    }
    const closePromise = new Promise<void>((resolve, reject) => {
      server.close((error) => {
        // Stopping a server that never listened, as in-process tests do, is fine.
        if (
          error &&
          (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING"
        ) {
          reject(error);
          return;
        }

        resolve();
      });
    });
    server.closeIdleConnections();
    // New requests are refused from here. Those running, and their plugin
    // operations, get the drain to finish (#217) while the agent runner
    // stops beside them; then the plugin hosts cancel what is left.
    let phaseStartedAt = Date.now();
    const pluginsStopped = (async () => {
      if (!runtime) return;
      // The requests save what their operations returned, so both finish.
      await Promise.all([
        settledWithin(runtime.inFlight, runtime.pluginDrainMs),
        runtime.pluginManager.whenIdle(runtime.pluginDrainMs),
        runtime.projectDataShapePluginManager.whenIdle(runtime.pluginDrainMs),
      ]);
      unit?.set({ api: { drain_ms: Date.now() - phaseStartedAt } });
      // The plugins stopping turns their gates off: their sessions end
      // with the quit, not with a gate.
      runtime.processBroker.quitting();
      await Promise.all([
        runtime.pluginManager.shutdown(),
        runtime.projectDataShapePluginManager.shutdown(),
      ]);
      unit?.set({ api: { plugins_ms: Date.now() - phaseStartedAt } });
    })();
    const agents = runtime?.stopAgents();
    await agents?.runner;
    unit?.set({ api: { agent_runner_ms: Date.now() - phaseStartedAt } });
    // Ajour's Chrome window closes with Ajour (ADR 0032), once no run or
    // chat can reach it.
    const browserStartedAt = Date.now();
    await agents?.browser;
    unit?.set({ api: { browser_ms: Date.now() - browserStartedAt } });
    await pluginsStopped;
    await runtime?.processBroker.shutdown();
    // No plugin sends a request now: write what the broker gathered for
    // Access review since its last write, so a quit loses none.
    await runtime?.storage.flushBrokerActivity().catch(() => undefined);
    // The content cache's writes under way finish, within the drain: a
    // write cut short leaves only a temp file, which the next start drops.
    if (runtime) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        runtime.flushDeckCache(),
        new Promise((resolve) => {
          timer = setTimeout(resolve, runtime.pluginDrainMs);
        }),
      ]);
      clearTimeout(timer);
    }
    phaseStartedAt = Date.now();
    // The connections still open are cut off by the stop, not by their
    // clients: their requests end `cancelled` with `stopping`.
    for (const socket of runtime?.openSockets ?? []) {
      runtime?.cutOffSockets.add(socket);
    }
    server.closeAllConnections();
    await closePromise;
    unit?.set({ api: { close_ms: Date.now() - phaseStartedAt } });
  } catch (error) {
    unit?.fail(error);
    throw error;
  } finally {
    unit?.end();
  }
}

/**
 * The desktop's chooser picked a folder as a repository's clone (#795). Only
 * Electron main calls this, with a path from the native dialog: the window
 * can't name a folder Ajour doesn't already know. The folder is kept only
 * once git says it is a clone whose remote names the repository.
 */
export async function chooseDeckCloneForServer(
  server: Server,
  repository: DeckCloneRepository,
  source: unknown,
  chosenPath: string,
): Promise<{ clone: DeckClone } | { refused: string }> {
  const runtime = appApiRuntimesByServer.get(server);
  if (!runtime || runtime.stopping)
    throw new Error("Choosing a clone needs the active desktop app.");
  const parsed = deckCloneSourceSchema.safeParse(source);
  if (!parsed.success) throw new Error("Choose a repository.");
  try {
    return {
      clone: await runtime.deckClones.choose(
        repository,
        parsed.data,
        chosenPath,
      ),
    };
  } catch (error) {
    if (error instanceof DeckCloneRefused) return { refused: error.message };
    throw error;
  }
}

/** Main-owned chooser entry point. No HTTP endpoint accepts a path. */
/**
 * Resolves once the start's sweep of Deck's worktrees has finished. It
 * loads the state first, as the window's first request would.
 */
export async function deckClonesSweptForServer(server: Server) {
  const runtime = appApiRuntimesByServer.get(server);
  await runtime?.storage.getDeckClones();
  await runtime?.deckClonesSwept;
}

export async function addRepositoryFolderForServer(
  server: Server,
  projectId: string,
  chosenPath: string,
) {
  const runtime = appApiRuntimesByServer.get(server);
  if (!runtime || runtime.stopping)
    throw new Error("Repository folders need the active desktop app.");
  return runtime.folderResolver.addFromChooser(projectId, chosenPath);
}

/** Where the broker would start a process in `folderId`, for a test (#984). */
export async function resolveFolderForServer(
  server: Server,
  folderId: string,
  projectId: string,
) {
  const runtime = appApiRuntimesByServer.get(server);
  if (!runtime) throw new Error("No API runs on this server.");
  return runtime.folderResolver.resolve(folderId, projectId);
}
