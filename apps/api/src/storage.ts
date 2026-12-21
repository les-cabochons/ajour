import {
  handoffTemplatesSchema,
  type HandoffTemplates,
} from "../../../packages/shared/handoff-templates.ts";
import {
  commandPolicySchema,
  type CommandPolicy,
} from "../../../packages/shared/command-modes.ts";
import { z } from "zod";
import {
  handoffFolderSettingsSchema,
  handoffRecordSchema,
  handoffToolConnectionsSchema,
  enabledHandoffToolsOf,
  handoffToolIdSchema,
  normalizeEnabledHandoffTools,
  type Handoff,
  type HandoffFolderSettings,
  type HandoffToolConnections,
} from "../../../packages/shared/handoffs.ts";
import {
  handoffThreadDismissalSchema,
  sameDismissal,
  type HandoffThreadDismissal,
} from "../../../packages/shared/handoff-threads.ts";

/** The "Not this one" answers kept, newest last. */
const MAX_HANDOFF_THREAD_DISMISSALS = 2000;
import {
  updateHandoff,
  removeHandoff,
  handoffSummary,
  shouldRefresh,
  type HostHandoffUpdate,
} from "./handoff-state.ts";
import {
  repositoryFolderSchema,
  type RepositoryFolder,
} from "../../../packages/shared/repository-folders.ts";
import type {
  ScheduledRunClaim,
  ScheduledRunEnd,
  ScheduledTask,
  ScheduledTaskChange,
  ScheduledTaskCreate,
} from "../../../packages/shared/scheduled-tasks.ts";
import type {
  ScheduledStart,
  ScheduledStartAdmission,
} from "../../../packages/shared/agent-runs.ts";
import {
  addScheduledTask,
  checkScheduledStart,
  claimScheduledRun,
  endScheduledRun,
  normalizeScheduledTasks,
  removeScheduledTask,
  restoreScheduledTask,
  updateScheduledTask,
} from "./scheduled-tasks.ts";
import {
  DECK_CACHE_DEFAULT_CAP_BYTES,
  deckCapBytesSchema,
  DECK_REVIEW_CLONES_DEFAULT_CAP_BYTES,
  deckConsentCovers,
} from "../../../packages/shared/deck.ts";
import {
  DEFAULT_WORKTREE_CLEAN_UP,
  DEFAULT_WORKTREE_START_IN,
  worktreeCleanUpRuleSchema,
  worktreeSchema,
  worktreeSettingsUpdateSchema,
  worktreeStartInSchema,
  type ProjectStartIn,
  type Worktree,
  type WorktreeCleanUpRuleName,
  type WorktreeSettings,
  type WorktreeSettingsUpdate,
  type WorktreeStartIn,
} from "../../../packages/shared/worktrees.ts";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  capabilityStartsOff,
  normalizeSourceStatusKey,
  pluginHasCapability,
  switchableCapabilitySchema,
  syncsPullRequestsAutomatically,
  AGENT_ACCESS_FIELD_ID,
  AJOUR_CONNECTION_FIELD_IDS,
  ALLOW_LOSSY_FIELD_ID,
  ON_PREMISES_FIELD_ID,
  SEND_NOTES_FIELD_ID,
  pluginAllowsOnPremises,
  pluginSyncsNotes,
  agentAccessSchema,
  pluginOffersAgentAccess,
  connectionAgentAccess,
  pluginOriginSchema,
  isSignedPlugin,
  type AgentAccess,
  type BacklogSourceStatus,
  type BacklogSourceStatusInput,
  type PluginConnectionSummary,
  type PluginFieldValues,
  type BacklogImportCandidate,
  type BacklogImportCandidateInput,
  type PluginManifest,
  type PluginOrigin,
  type PluginOverviewItem,
  type PluginsOverview,
  type PluginSummaryValues,
  type SecretEntrySummary,
  type SecretFieldSummary,
  type SwitchableCapability,
  IGNORED_CANDIDATE_FIELDS,
  isSentAsContextParent,
  type IgnoredCandidateField,
} from "../../../packages/shared/plugins.ts";
import type { BacklogPerson } from "../../../packages/shared/backlog-comments.ts";
import {
  parentSourceIdentityKey,
  sourceIdentityKey,
} from "../../../packages/shared/source-identity.ts";
import type { McpSettings } from "../../../packages/shared/agent-tools.ts";
import {
  pluginAccessActivitySchema,
  pluginConsentSchema,
  type PluginAccessActivity,
  type PluginAccessSummary,
  type PluginAccessView,
  type PluginConsent,
  type PluginPendingAccess,
} from "../../../packages/shared/plugin-access-schemas.ts";
import {
  pluginAccessDifference,
  widensAccess,
} from "../../../packages/shared/plugin-access.ts";
import {
  connectionAccessChoicesOf,
  connectionAccessOn,
} from "../../../packages/shared/connection-access.ts";
import { removeOrphanedTempFiles, writeFileAtomically } from "./atomic-file.ts";
import {
  agentTaskMcpToolNames,
  isPluginApi4Manifest,
  type AgentTaskMcpTool,
} from "../../../packages/shared/plugin-api-4.ts";
import {
  DEFAULT_PLUGIN_RUNTIME_SETTINGS,
  PLUGIN_MEMORY_CEILING_MB,
  pluginRuntimeSettingsSchema,
  type PluginRuntimeSettings,
  type PluginRuntimeSummary,
  type PluginStartMode,
} from "../../../packages/shared/plugin-lifecycle.ts";
import { withoutContent } from "./event-errors.ts";
import type { ApiEvents } from "./events.ts";
import {
  agentRunnerSettingsSchema,
  type AgentCliId,
  type AgentRunnerSettings,
} from "../../../packages/shared/agent-runs.ts";
import type {
  DeckAgentConsent,
  DeckClone,
  DeckReviewClone,
} from "../../../packages/shared/deck.ts";
import { boundConnectionError, connectionRedaction } from "./plugin-errors.ts";
import {
  ConnectionPausedError,
  connectionCredentials,
  decideSecretPause,
  editableValues as editableFieldValues,
  holderNeedsMove,
  holderNeedsSettling,
  nonSecretValues,
  readHolderSecrets,
  redactionFields,
  secretManifestOf,
  secretPauseMessage,
  secretStatusPause,
  splitSave,
  type HolderSecrets,
  type SplitSave,
  type SecretFieldDeclaration,
  type SecretHolder,
  type SecretManifest,
} from "./connection-credentials.ts";
import {
  defaultAgentRunnerSettings,
  normalizeAgentRunnerState,
  normalizeSecretFields,
  safeValues,
  UNSAFE_KEYS,
  type StoredAgentRunnerState,
  type StoredSecretFields,
} from "./agent-runner-state.ts";
import {
  NO_VAULT_REASON,
  NO_VAULT_STATUS,
  secretKeyId,
  VaultUnavailableError,
  type SecretEntryInfo,
  type SecretKey,
  type SecretVault,
  type VaultStatus,
} from "./secret-vault.ts";
import {
  runStateMigrations,
  STATE_VERSION,
  storedStateVersion,
  type StateMigrationContext,
  type StoredStateRecord,
} from "./state-migrations.ts";
import {
  emptyVaultMigrationReport,
  holderId,
  settleHolders,
  type VaultMigrationReport,
} from "./vault-migration.ts";

interface StoredConnection {
  id: string;
  pluginId: string;
  label: string;
  tenantLabel: string;
  autoSync: boolean;
  autoSyncIntervalMinutes: number;
  /** Absent until saved; see `syncsPullRequestsAutomatically`. */
  pullRequestAutoSync?: boolean;
  /** Absent means None; see `connectionAgentAccess`. */
  agentAccess?: AgentAccess;
  /** Absent means off; see `connectionAllowsLossyConversion`. */
  allowLossyConversion?: boolean;
  /** Absent means off; see `connectionSendsNotes`. */
  sendNotes?: boolean;
  /**
   * The user marked it on-premises, so the broker may send its requests to
   * private addresses. Only a plugin whose manifest allows it may have it.
   */
  onPremises?: boolean;
  /**
   * The access choices the user turned on in Ajour's connection form, never
   * from anything a plugin returns. Absent or empty leaves only the choices
   * the plugin marks always on: reading only (`connection-access.ts`).
   */
  access?: string[];
  /** What the broker recorded for Access review. */
  brokerActivity?: BrokerActivityRecord;
  /** The plugin's settings, without the secrets the vault holds. */
  config: PluginFieldValues;
  /**
   * The fields whose values the vault holds. Absent until the config was
   * checked against its plugin's manifest, as for connections saved before
   * the vault; see `connection-credentials.ts`.
   */
  secrets?: StoredSecretFields;
  configSummary: PluginSummaryValues;
  connectedAt: number;
  lastSyncAt?: number;
  /** The last backlog sync or changed-since check that succeeded. */
  backlogLastSyncAt?: number;
  /** The last full backlog sync that succeeded (#1073). */
  backlogLastFullSyncAt?: number;
  /**
   * The tracker's time at the start of the last full backlog sync, from
   * which a changed-since check asks (#1073). See the summary's field.
   */
  backlogTrackerWatermark?: number;
  /**
   * When a backlog sync last met a rate-limit answer, until a full sync
   * succeeds without one (#1073).
   */
  backlogRateLimitedAt?: number;
  /** When a rate limit said the service takes requests again (#1073). */
  backlogRetryAfterAt?: number;
  /**
   * The user's own account as an assignee, from the last full backlog sync
   * whose plugin sent one. Kept until a sync names another.
   */
  backlogViewerAssignee?: BacklogPerson;
  backlogLastErrorAt?: number;
  /** The backlog syncs and checks that failed in a row (#1073). */
  backlogFailureCount?: number;
  backlogLastErrorTrigger?: "manual" | "auto";
  backlogLastError?: string;
  lastError?: string;
  /** When the sync that set `lastError` failed. */
  lastErrorAt?: number;
  /**
   * The cursor a project source plugin answered with its last snapshot
   * (#504), opaque to Ajour, sent back on the next sync. Absent until a
   * snapshot came with one, after a snapshot without one, and after the
   * connection is saved again, so the next sync starts over. It keeps the
   * version of the plugin that gave it: another version starts over too,
   * since its mapping of the same source may differ.
   */
  projectSourceCursor?: ProjectSourceCursor;
}

/** A project source's cursor and the plugin version that answered it. */
export interface ProjectSourceCursor {
  value: string;
  pluginVersion: string;
}

function normalizeProjectSourceCursor(
  value: unknown,
): ProjectSourceCursor | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { value: cursor, pluginVersion } = value as Record<string, unknown>;
  return typeof cursor === "string" &&
    cursor &&
    typeof pluginVersion === "string" &&
    pluginVersion
    ? { value: cursor, pluginVersion }
    : undefined;
}

/**
 * What the broker records for Access review (#394): the last request, the
 * requests its policy refused (`blocked`), and the ways out of the sandbox
 * the plugin tried and the renderer closed (`directBlocked`, #390), each
 * with the last one's time.
 */
export interface BrokerActivityRecord {
  lastRequestAt?: number;
  blockedCount?: number;
  lastBlockedAt?: number;
  directBlockedCount?: number;
  lastDirectBlockedAt?: number;
}

/** What the broker records for one request, or one blocked way out. */
export type BrokerActivityKind = "request" | "blocked" | "blocked_direct";

/** The record as Access review shows it. */
function accessActivityOf(
  record: BrokerActivityRecord | undefined,
): PluginAccessActivity | undefined {
  if (!record) return undefined;
  const activity: PluginAccessActivity = {
    ...(record.lastRequestAt ? { lastRequestAt: record.lastRequestAt } : {}),
    ...(record.blockedCount ? { refusedCount: record.blockedCount } : {}),
    ...(record.lastBlockedAt ? { lastRefusedAt: record.lastBlockedAt } : {}),
    ...(record.directBlockedCount
      ? { directBlockedCount: record.directBlockedCount }
      : {}),
    ...(record.lastDirectBlockedAt
      ? { lastDirectBlockedAt: record.lastDirectBlockedAt }
      : {}),
  };
  return Object.keys(activity).length > 0 ? activity : undefined;
}

/**
 * How long the broker's records gather in memory before they are written:
 * a plugin can send ten refused requests a second, and each must not
 * rewrite the state file. A crash loses one window at most.
 */
const BROKER_ACTIVITY_WINDOW_MS = 30_000;

/** What a window gathered for one record, before it is written. */
interface BrokerActivityDelta {
  pluginId: string;
  /** Absent for the plugin's own record. */
  connectionId?: string;
  lastRequestAt: number;
  blocked: number;
  lastBlockedAt?: number;
  directBlocked: number;
  lastDirectBlockedAt?: number;
}

function normalizeBrokerActivity(
  raw: unknown,
): BrokerActivityRecord | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const value = raw as Record<string, unknown>;
  const time = (candidate: unknown) =>
    typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0
      ? candidate
      : undefined;
  const count = (candidate: unknown) =>
    typeof candidate === "number" &&
    Number.isInteger(candidate) &&
    candidate > 0
      ? candidate
      : undefined;
  const record: BrokerActivityRecord = {
    ...(time(value.lastRequestAt)
      ? { lastRequestAt: time(value.lastRequestAt) }
      : {}),
    ...(count(value.blockedCount)
      ? { blockedCount: count(value.blockedCount) }
      : {}),
    ...(time(value.lastBlockedAt)
      ? { lastBlockedAt: time(value.lastBlockedAt) }
      : {}),
    ...(count(value.directBlockedCount)
      ? { directBlockedCount: count(value.directBlockedCount) }
      : {}),
    ...(time(value.lastDirectBlockedAt)
      ? { lastDirectBlockedAt: time(value.lastDirectBlockedAt) }
      : {}),
  };
  return Object.keys(record).length > 0 ? record : undefined;
}

/** The record with what a window gathered for it. */
function withBrokerActivity(
  record: BrokerActivityRecord | undefined,
  delta: BrokerActivityDelta,
): BrokerActivityRecord {
  const lastRequestAt = Math.max(
    record?.lastRequestAt ?? 0,
    delta.lastRequestAt,
  );
  const blockedCount = (record?.blockedCount ?? 0) + delta.blocked;
  const lastBlockedAt = Math.max(
    record?.lastBlockedAt ?? 0,
    delta.lastBlockedAt ?? 0,
  );
  const directBlockedCount =
    (record?.directBlockedCount ?? 0) + delta.directBlocked;
  const lastDirectBlockedAt = Math.max(
    record?.lastDirectBlockedAt ?? 0,
    delta.lastDirectBlockedAt ?? 0,
  );
  return {
    ...(lastRequestAt > 0 ? { lastRequestAt } : {}),
    ...(blockedCount > 0 ? { blockedCount } : {}),
    ...(lastBlockedAt > 0 ? { lastBlockedAt } : {}),
    ...(directBlockedCount > 0 ? { directBlockedCount } : {}),
    ...(lastDirectBlockedAt > 0 ? { lastDirectBlockedAt } : {}),
  };
}

function normalizeAccess(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const ids = [
    ...new Set(
      raw.filter(
        (id): id is string =>
          typeof id === "string" && /^[a-z][A-Za-z0-9]{0,39}$/.test(id),
      ),
    ),
  ].sort();
  // An empty list is kept: it says the connection reads only.
  return ids;
}

/**
 * A connection whose `config` holds its secrets, read from the vault for one
 * use. `secretsReadAt` is when that read started: a secret saved after it
 * isn't the one the call used (`markSecretsRejected`).
 */
export type ConnectionWithSecrets = StoredConnection & {
  secretsReadAt: number;
};

/**
 * A connection as a plugin operation sees it: without its secrets.
 * `secretsReadAt` is when the operation checked that the secrets it needs
 * can be read, for `markSecretsRejected`.
 */
export type OperationConnection = StoredConnection & {
  secretsReadAt: number;
};

/** A connection field declaration list, for a save that splits secrets out. */
export interface SecretSaveFields {
  /** The plugin's fields, as its manifest declares them. */
  fields: readonly SecretFieldDeclaration[];
  /** The secret fields the save removes. */
  removeSecrets?: readonly string[];
  /** The secret fields the form gave a value, even one equal to the saved. */
  replacedSecrets?: readonly string[];
  /** The reminder dates the form shows, by field ID. `null` clears one. */
  secretExpiry?: Readonly<Record<string, number | null>>;
}

function needsSettling(
  holder: SecretHolder,
  manifests: ReadonlyMap<string, SecretManifest>,
) {
  return holderNeedsSettling(holder, manifests.get(holder.pluginId));
}

function connectionHolder(connection: StoredConnection): SecretHolder {
  return {
    pluginId: connection.pluginId,
    connectionId: connection.id,
    values: connection.config,
    secrets: connection.secrets,
  };
}

/**
 * An agent client. Ajour keeps only the SHA-256 hash of its token. A revoked
 * client stays in the file so a rejected request can name it.
 */
export interface StoredMcpClient {
  id: string;
  name: string;
  tokenHash: string;
  createdAt: number;
  lastUsedAt?: number;
  revokedAt?: number;
  /**
   * The data tools the client may list and call, besides the session tools:
   * an agent task run's client gets those its task declares (#396). Without
   * it, the client has every tool, as a client the user creates does.
   */
  tools?: AgentTaskMcpTool[];
  /**
   * The pull request and head a conversation's client is bound to (#778).
   * Such a client has none of Ajour's data or session tools, and it may use
   * MCP while MCP is off.
   */
  pullRequest?: McpClientPullRequestBinding;
  /**
   * The agent panel chat a timesheet chat conversation's client belongs to.
   * Such a client has every data tool and the log tools, as a client the
   * user creates does, but no session tool, and it may use MCP while MCP is
   * off (ADR 0025).
   */
  timesheetChat?: McpClientTimesheetChatBinding;
}

export interface McpClientTimesheetChatBinding {
  /** The chat's id, which the window made up. */
  chat: string;
  /** The agent the conversation runs, set when its client is created. */
  cli: AgentCliId;
}

/**
 * Whether the client is a conversation's own, which Ajour creates for one
 * conversation and revokes when it closes, and which may use MCP while MCP
 * is off.
 */
export function isConversationClient(client: StoredMcpClient): boolean {
  return client.pullRequest !== undefined || client.timesheetChat !== undefined;
}

export interface McpClientPullRequestBinding {
  pullRequest: string;
  head: string;
  /**
   * The agent the conversation runs, set when its client is created and
   * never changed: its reads need the repository's consent for this agent
   * (#791). A client stored without one reads nothing.
   */
  cli: AgentCliId;
}

interface StoredMcpState {
  enabled: boolean;
  clients: StoredMcpClient[];
}

/** Skips writing `lastUsedAt` more than once a minute per client. */
const MCP_LAST_USED_RESOLUTION_MS = 60_000;

function normalizeMcpState(raw: unknown): StoredMcpState {
  const value = (raw ?? {}) as Partial<StoredMcpState>;
  return {
    enabled: value.enabled === true,
    clients: (Array.isArray(value.clients) ? value.clients : [])
      .filter(
        (client): client is StoredMcpClient =>
          typeof client?.id === "string" &&
          typeof client.name === "string" &&
          typeof client.tokenHash === "string" &&
          typeof client.createdAt === "number",
      )
      .filter(hasValidBinding)
      .map(normalizeMcpClientTools),
  };
}

/** The state with every conversation client it holds revoked at `at`. */
function withLeftoverConversationClientsRevoked(
  state: AppApiState,
  at: number,
): AppApiState {
  const leftover = (client: StoredMcpClient) =>
    isConversationClient(client) && client.revokedAt === undefined;
  if (!state.mcp.clients.some(leftover)) return state;
  return {
    ...state,
    mcp: {
      ...state.mcp,
      clients: state.mcp.clients.map((client) =>
        leftover(client) ? { ...client, revokedAt: at } : client,
      ),
    },
  };
}

/**
 * A client whose pull request or timesheet chat binding can't be read is
 * dropped, never kept without it: that would give it every tool, and the
 * session tools, as a client the user created. So is one with both.
 */
function hasValidBinding(client: StoredMcpClient): boolean {
  const boundToPullRequest = Object.hasOwn(client, "pullRequest");
  const boundToChat = Object.hasOwn(client, "timesheetChat");
  if (boundToPullRequest && boundToChat) return false;
  if (boundToChat) {
    const binding = (client as { timesheetChat: unknown }).timesheetChat as
      Partial<McpClientTimesheetChatBinding> | null | undefined;
    return typeof binding?.chat === "string";
  }
  if (!boundToPullRequest) return true;
  const binding = (client as { pullRequest: unknown }).pullRequest as
    Partial<McpClientPullRequestBinding> | null | undefined;
  return (
    typeof binding?.pullRequest === "string" && typeof binding.head === "string"
  );
}

/**
 * A client limited to some tools stays limited: a list that isn't one of
 * names leaves it none, never every tool, and a name Ajour has no tool for
 * is dropped.
 */
function normalizeMcpClientTools(client: StoredMcpClient): StoredMcpClient {
  if (!Object.hasOwn(client, "tools")) return client;
  const { tools } = client as { tools: unknown };
  return {
    ...client,
    tools:
      Array.isArray(tools) &&
      tools.every((tool: unknown) => typeof tool === "string")
        ? tools.filter((tool): tool is AgentTaskMcpTool =>
            agentTaskMcpToolNames.includes(tool),
          )
        : [],
  };
}

interface AppApiStateV8 {
  handoffTemplates: Record<string, HandoffTemplates>;
  /** The connection each handoff tool hands off through, by plugin id. */
  handoffToolConnections: Record<string, HandoffToolConnections>;
  /**
   * The handoff tools the user turned on on this device, by plugin id
   * (#760). A tool not listed is off, so every tool starts off and one a
   * plugin update adds is added off. Never synced.
   */
  handoffEnabledTools: Record<string, string[]>;
  /**
   * The tool settings each repository folder's starts use, by plugin id,
   * tool id and folder id (#819): what the user answered when a tool
   * refused a setting, kept once a start with it succeeded.
   */
  handoffFolderSettings: Record<
    string,
    Record<string, Record<string, HandoffFolderSettings>>
  >;
  handoffs: Handoff[];
  /**
   * The SHA-256 hash of each handoff's hook token, by handoff id (#726).
   * Kept apart from the records, which the window receives.
   */
  handoffHooks: Record<string, { tokenHash: string }>;
  /** Listed threads the user said aren't an item's: "Not this one", per item. */
  handoffThreadDismissals: HandoffThreadDismissal[];
  repositoryFolders: RepositoryFolder[];
  /**
   * The git worktrees Ajour made for backlog items on this computer
   * (#860). A handoff names the one it runs in by `worktreeId`.
   */
  worktrees: Worktree[];
  /**
   * Settings › Worktrees: where a hand off starts by default, and the two
   * rules of automatic clean up (#864). Never synced.
   */
  worktreeSettings: WorktreeSettings;
  /**
   * The source branch the user last picked for a new worktree, by
   * repository folder id (#861). The folder's next new worktree starts
   * from it. Never synced.
   */
  worktreeSources: Record<string, string>;
  /**
   * The Start in a project chose for itself, by project id (#864). It
   * overrides `worktreeSettings.startIn` for that project's hand offs. A
   * project without an entry follows Settings. Never synced.
   */
  worktreeProjectStartIn: Record<string, WorktreeStartIn>;
  /**
   * Settings › Scheduled tasks (#1021): prompts Ajour runs at a time of
   * day, each with its last run. Never synced.
   */
  scheduledTasks: ScheduledTask[];
  /**
   * Settings › Storage: the cap of Deck's content cache, in bytes, once the
   * user set one (#781). Never synced.
   */
  deckCacheCapBytes?: number;
  /** The size limit of Ajour's own review clones (#1005); absent: 10 GB. */
  deckReviewClonesCapBytes?: number;
  version: number;
  connections: StoredConnection[];
  stagedImports: BacklogImportCandidate[];
  dismissedImportKeys: string[];
  connectorBacklogStatuses: BacklogSourceStatus[];
  disabledPluginIds: string[];
  /**
   * Per plugin, the switchable capabilities the user turned off, among
   * those that start on.
   */
  disabledCapabilities: Record<string, SwitchableCapability[]>;
  /**
   * Per plugin, the switchable capabilities the user turned on, among those
   * that start off (`capabilityStartsOff`), such as Time entries. Absent from
   * a file saved before #691, which had none: they read as off.
   */
  enabledCapabilities: Record<string, SwitchableCapability[]>;
  pluginsEnabled: boolean;
  /** False when the user deactivated every unsigned plugin. */
  unsignedPluginsEnabled: boolean;
  unsignedPluginProcessesEnabled: boolean;
  /** Where each installed plugin came from. A plugin without one is unsigned. */
  pluginOrigins: Record<string, PluginOrigin>;
  mcp: StoredMcpState;
  agentRunner: StoredAgentRunnerState;
  /**
   * Per plugin, what the broker recorded for Access review across its
   * requests, those that named no saved connection of the plugin included.
   */
  pluginBrokerActivity: Record<string, BrokerActivityRecord>;
  pluginProcesses: Record<
    string,
    {
      overrides: Record<string, string>;
      lastRunAt?: number;
      refusedCount: number;
      acceptance?: string;
      commandPolicy?: CommandPolicy;
    }
  >;
  /**
   * Per plugin API 4 plugin, its Advanced section: Start and Memory
   * ceiling. A plugin left at its own choices has no entry.
   */
  pluginRuntimeSettings: Record<string, PluginRuntimeSettings>;
  /**
   * Per plugin, the version the user allowed and what it reached. Turning
   * the plugin on records it; an update that reaches more is compared
   * against it (#394). Absent for a plugin never turned on.
   */
  pluginConsent: Record<string, PluginConsent>;
}

type AppApiState = AppApiStateV8;

interface MutationResult<T> {
  nextState: AppApiState;
  result: T;
  afterWrite?: () => Promise<void>;
}

/**
 * Whether the plugin may run as far as signing goes: always when it came from
 * a signed source, otherwise only while unsigned plugins are on.
 */
function signingAllowsPlugin(state: AppApiState, pluginId: string) {
  return (
    state.unsignedPluginsEnabled ||
    state.pluginOrigins[pluginId]?.signed === true
  );
}

/** Whether two consents are about the same repository of the same connection. */
function sameDeckRepository(
  a: Pick<DeckAgentConsent, "pluginId" | "connectionId" | "repository">,
  b: Pick<DeckAgentConsent, "pluginId" | "connectionId" | "repository">,
) {
  return (
    a.pluginId === b.pluginId &&
    a.connectionId === b.connectionId &&
    a.repository === b.repository
  );
}

function normalizePluginOrigins(raw: unknown): Record<string, PluginOrigin> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).flatMap(([pluginId, origin]) => {
      const parsed = pluginOriginSchema.safeParse(origin);
      return pluginId.trim() && parsed.success
        ? [[pluginId.trim(), parsed.data]]
        : [];
    }),
  );
}

/**
 * What one dismissal removed from review: the staged items as they were, and
 * the dismissed keys it added. Keys dismissed before it stay dismissed on Undo.
 */
interface ImportDismissal {
  token: string;
  items: BacklogImportCandidate[];
  addedKeys: string[];
}

interface StageImportItemsResult {
  queuedCount: number;
  updatedCount: number;
  skippedCount: number;
}

const MISSING_PLUGIN_ICON_SVG =
  "<svg viewBox='0 0 16 16' xmlns='http://www.w3.org/2000/svg'><rect width='16' height='16' rx='3' fill='currentColor' opacity='0.18'/><path d='M5 5h6v6H5z' fill='currentColor'/></svg>";

function importKey(
  item: Pick<
    BacklogImportCandidateInput,
    "source" | "connectionId" | "sourceId"
  >,
) {
  return sourceIdentityKey(item);
}

/**
 * A plugin's candidate as Ajour stages or commits it: without the plugin API
 * 3 fields it ignores (ADR 0037), with its own id, check and time.
 */
export function toImportCandidate(
  item: BacklogImportCandidateInput,
  staged: Pick<BacklogImportCandidate, "id" | "selected" | "pushedAt">,
): BacklogImportCandidate {
  const candidate = Object.fromEntries(
    Object.entries(item).filter(([key]) => !(key in IGNORED_CANDIDATE_FIELDS)),
  ) as Omit<BacklogImportCandidateInput, IgnoredCandidateField>;
  return { ...candidate, ...staged };
}

/**
 * A staged item as the file saves it, with the fields the release before
 * #369 requires, so a user who goes back to it can still list, check and
 * commit it: depth 0, since that release commits a depth 1 item's staged
 * parent with it. This version reads past them (`normalizeStagedImports`).
 */
function withPreviousReleaseFields(item: BacklogImportCandidate) {
  return { ...item, depth: 0, selectable: true, childCount: 0 };
}

/** A staged item as an older file may hold it, with the ignored fields. */
type StoredStagedImport = BacklogImportCandidate &
  Pick<BacklogImportCandidateInput, IgnoredCandidateField>;

/**
 * The staged items a file kept, as this version stages them: a context
 * parent an older plugin sent, marked not selectable, never joins the
 * backlog, so it leaves Sync review with the dismissed key it left (#369).
 * Ignored fields go.
 */
function normalizeStagedImports(
  rawItems: StoredStagedImport[],
  rawDismissedKeys: string[],
) {
  const valid = rawItems.filter((item) =>
    Boolean(
      item?.id &&
      item.source &&
      item.connectionId &&
      item.sourceId &&
      item.title,
    ),
  );
  const contextParentKeys = new Set(
    valid.filter(isSentAsContextParent).map(importKey),
  );
  return {
    stagedImports: valid
      .filter((item) => !contextParentKeys.has(importKey(item)))
      .map((item) =>
        toImportCandidate(item, {
          id: item.id,
          selected: item.selected === true,
          pushedAt: item.pushedAt,
        }),
      )
      .sort(compareImports),
    dismissedImportKeys: Array.from(new Set(rawDismissedKeys)).filter(
      (key) => !contextParentKeys.has(key),
    ),
  };
}

/**
 * A per plugin list of switch choices, `disabledCapabilities` or
 * `enabledCapabilities`, keeping only the capabilities `kept` allows.
 */
function normalizeCapabilityChoices(
  raw: unknown,
  kept: (capability: SwitchableCapability) => boolean,
): Record<string, SwitchableCapability[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).flatMap(([pluginId, capabilities]) => {
      const valid = Array.isArray(capabilities)
        ? Array.from(
            new Set(
              capabilities.filter(
                (capability): capability is SwitchableCapability =>
                  switchableCapabilitySchema.safeParse(capability).success &&
                  kept(capability as SwitchableCapability),
              ),
            ),
          ).sort()
        : [];
      return pluginId.trim() && valid.length ? [[pluginId.trim(), valid]] : [];
    }),
  );
}

/**
 * Whether the capability's switch is on: one that starts on until the user
 * turns it off, one that starts off once the user turns it on.
 */
function capabilitySwitchedOn(
  state: Pick<AppApiState, "disabledCapabilities" | "enabledCapabilities">,
  pluginId: string,
  capability: SwitchableCapability,
) {
  return capabilityStartsOff(capability)
    ? state.enabledCapabilities[pluginId]?.includes(capability) === true
    : !state.disabledCapabilities[pluginId]?.includes(capability);
}

/** `choices` with `capability` listed for the plugin, or not. */
function withCapabilityChoice(
  choices: Record<string, SwitchableCapability[]>,
  pluginId: string,
  capability: SwitchableCapability,
  listed: boolean,
): Record<string, SwitchableCapability[]> {
  const current = choices[pluginId] ?? [];
  const next = listed
    ? Array.from(new Set([...current, capability])).sort()
    : current.filter((candidate) => candidate !== capability);
  const { [pluginId]: _previous, ...others } = choices;
  return next.length ? { ...others, [pluginId]: next } : others;
}

/**
 * The stored folder settings, plugin by tool by folder, without a malformed
 * level or an unsafe key.
 */
function normalizeHandoffFolderSettings(
  raw: unknown,
): AppApiState["handoffFolderSettings"] {
  const entries = (value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.entries(value).filter(([key]) => !UNSAFE_KEYS.has(key))
      : [];
  return Object.fromEntries(
    entries(raw).map(([pluginId, tools]) => [
      pluginId,
      Object.fromEntries(
        entries(tools).map(([toolId, folders]) => [
          toolId,
          Object.fromEntries(
            entries(folders).flatMap(([folderId, settings]) => {
              const parsed = handoffFolderSettingsSchema.safeParse(settings);
              return parsed.success ? [[folderId, parsed.data]] : [];
            }),
          ),
        ]),
      ),
    ]),
  );
}

/** The folder settings without any of `folderId`'s, every tool's. */
function withoutFolderSettings(
  settings: AppApiState["handoffFolderSettings"],
  folderId: string,
): AppApiState["handoffFolderSettings"] {
  return Object.fromEntries(
    Object.entries(settings).map(([pluginId, tools]) => [
      pluginId,
      Object.fromEntries(
        Object.entries(tools).map(([toolId, folders]) => [
          toolId,
          Object.fromEntries(
            Object.entries(folders).filter(([id]) => id !== folderId),
          ),
        ]),
      ),
    ]),
  );
}

/**
 * The saved Worktrees settings, each part on its own: a value Ajour can't
 * read gets its default and the others stay. A file written before clean
 * up existed (#864) holds Start in alone, and gets the rules of a fresh
 * install.
 */
function normalizeWorktreeSettings(raw: unknown): WorktreeSettings {
  const saved =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const startIn = worktreeStartInSchema.safeParse(saved.startIn);
  const rules =
    saved.cleanUp &&
    typeof saved.cleanUp === "object" &&
    !Array.isArray(saved.cleanUp)
      ? (saved.cleanUp as Record<string, unknown>)
      : {};
  const rule = (name: WorktreeCleanUpRuleName) => {
    const parsed = worktreeCleanUpRuleSchema.safeParse(rules[name]);
    return parsed.success ? parsed.data : DEFAULT_WORKTREE_CLEAN_UP[name];
  };
  return {
    startIn: startIn.success ? startIn.data : DEFAULT_WORKTREE_START_IN,
    cleanUp: { finished: rule("finished"), unused: rule("unused") },
  };
}

/** The saved sources by folder id, without a malformed or unsafe entry. */
function normalizeWorktreeSources(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).filter(
      (entry): entry is [string, string] =>
        !UNSAFE_KEYS.has(entry[0]) &&
        typeof entry[1] === "string" &&
        entry[1].length > 0 &&
        entry[1].length <= 500,
    ),
  );
}

/** Each project's own Start in, without a malformed or unsafe entry. */
function normalizeProjectStartIn(
  raw: unknown,
): Record<string, WorktreeStartIn> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).flatMap(([projectId, value]) => {
      const parsed = worktreeStartInSchema.safeParse(value);
      return parsed.success &&
        !UNSAFE_KEYS.has(projectId) &&
        projectId.length <= 200
        ? [[projectId, parsed.data] as const]
        : [];
    }),
  );
}

/**
 * The handoffs with no link to any of `worktreeIds`: they keep the rest.
 * A tool whose resume command takes the folder stored the worktree's id
 * among its resume arguments. That id resolves to nothing once the
 * worktree is gone, so it becomes the repository folder's, and Open still
 * reaches the thread (#862).
 */
function withoutWorktreeLinks(
  handoffs: Handoff[],
  worktreeIds: ReadonlySet<string>,
): Handoff[] {
  if (!handoffs.some((h) => h.worktreeId && worktreeIds.has(h.worktreeId)))
    return handoffs;
  return handoffs.map((handoff) => {
    if (!handoff.worktreeId || !worktreeIds.has(handoff.worktreeId))
      return handoff;
    const { worktreeId, ...rest } = handoff;
    if (!rest.resume) return rest;
    return {
      ...rest,
      resume: {
        ...rest.resume,
        args: Object.fromEntries(
          Object.entries(rest.resume.args).map(([name, value]) => [
            name,
            value === worktreeId ? rest.folderId : value,
          ]),
        ),
      },
    };
  });
}

function createDefaultState(): AppApiState {
  return {
    handoffTemplates: {},
    handoffToolConnections: {},
    handoffEnabledTools: {},
    handoffFolderSettings: {},
    handoffs: [],
    handoffHooks: {},
    handoffThreadDismissals: [],
    repositoryFolders: [],
    worktrees: [],
    worktreeSettings: {
      startIn: DEFAULT_WORKTREE_START_IN,
      cleanUp: structuredClone(DEFAULT_WORKTREE_CLEAN_UP),
    },
    worktreeSources: {},
    worktreeProjectStartIn: {},
    scheduledTasks: [],
    version: STATE_VERSION,
    connections: [],
    stagedImports: [],
    dismissedImportKeys: [],
    connectorBacklogStatuses: [],
    disabledPluginIds: [],
    disabledCapabilities: {},
    enabledCapabilities: {},
    pluginsEnabled: true,
    unsignedPluginsEnabled: true,
    unsignedPluginProcessesEnabled: false,
    pluginOrigins: {},
    mcp: { enabled: false, clients: [] },
    agentRunner: {
      settings: defaultAgentRunnerSettings(),
      pluginValues: {},
      pluginSecrets: {},
      deckConsents: [],
      deckClones: [],
      deckReviewClones: [],
    },
    pluginBrokerActivity: {},
    pluginProcesses: {},
    pluginRuntimeSettings: {},
    pluginConsent: {},
  };
}

/** Saved Advanced sections, without one that is unreadable or left at the plugin's choices. */
function normalizePluginRuntimeSettings(
  raw: unknown,
): Record<string, PluginRuntimeSettings> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).flatMap(([pluginId, settings]) => {
      const parsed = pluginRuntimeSettingsSchema.safeParse(settings);
      return parsed.success && !isDefaultRuntimeSettings(parsed.data)
        ? [[pluginId, parsed.data] as const]
        : [];
    }),
  );
}

function isDefaultRuntimeSettings(settings: PluginRuntimeSettings) {
  return settings.start === "plugin" && settings.memoryCeilingMb === undefined;
}

/** An API 4 plugin's start mode and ceiling, as its manifest declares them. */
function declaredRuntime(plugin: {
  runtime?: { start?: PluginStartMode; memoryCeilingMb?: number };
}): PluginRuntimeSummary["declared"] {
  return {
    start: plugin.runtime?.start ?? "whenNeeded",
    memoryCeilingMb:
      plugin.runtime?.memoryCeilingMb ?? PLUGIN_MEMORY_CEILING_MB.default,
  };
}

/**
 * The plugins that can run, each with what it reaches now: undefined where
 * that isn't known, as for a request of an operation the gate already let
 * through.
 */
export type RunnablePlugins = ReadonlyMap<
  string,
  PluginAccessSummary | undefined
>;

/**
 * What the installed version reaches beyond what the user allowed, when it
 * is more. A plugin never turned on has nothing allowed, and shows nothing:
 * turning it on is the first consent.
 */
function pendingAccessOf(
  consents: Record<string, PluginConsent>,
  plugin: PluginManifest,
  view: PluginAccessView,
): PluginPendingAccess | undefined {
  if (!Object.hasOwn(consents, plugin.id)) return undefined;
  const difference = pluginAccessDifference(
    consents[plugin.id]!.access,
    view.summary,
  );
  return widensAccess(difference)
    ? { version: plugin.version, difference }
    : undefined;
}

/** Whether the plugin reaches more now than the user allowed. */
function reachesMoreThanAllowed(
  consents: Record<string, PluginConsent>,
  pluginId: string,
  reaches: PluginAccessSummary | undefined,
) {
  return (
    reaches !== undefined &&
    Object.hasOwn(consents, pluginId) &&
    widensAccess(pluginAccessDifference(consents[pluginId]!.access, reaches))
  );
}

/** The key of a connection in maps that hold it by plugin and ID. */
function connectionSaveKey(pluginId: string, connectionId: string) {
  return `${pluginId}/${connectionId}`;
}

function compareConnections(left: StoredConnection, right: StoredConnection) {
  return (
    left.pluginId.localeCompare(right.pluginId) ||
    left.tenantLabel.localeCompare(right.tenantLabel) ||
    left.label.localeCompare(right.label)
  );
}

function compareImports(
  left: BacklogImportCandidate,
  right: BacklogImportCandidate,
) {
  if (left.connectionId !== right.connectionId) {
    return left.connectionId.localeCompare(right.connectionId);
  }

  return (
    right.pushedAt - left.pushedAt || left.title.localeCompare(right.title)
  );
}

function compareBacklogStatuses(
  left: BacklogSourceStatus,
  right: BacklogSourceStatus,
) {
  if (left.tenantLabel !== right.tenantLabel) {
    return left.tenantLabel.localeCompare(right.tenantLabel);
  }

  if (left.connectionLabel !== right.connectionLabel) {
    return left.connectionLabel.localeCompare(right.connectionLabel);
  }

  return left.label.localeCompare(right.label);
}

function comparePluginManifests(left: PluginManifest, right: PluginManifest) {
  return (
    left.displayName.localeCompare(right.displayName) ||
    left.id.localeCompare(right.id)
  );
}

/** What the overview shows instead of a last error whose plugin is gone. */
const UNINSTALLED_PLUGIN_LAST_ERROR =
  "Hidden because this plugin is no longer installed.";

function createMissingPluginManifest(pluginId: string): PluginOverviewItem {
  return {
    id: pluginId,
    version: "0.0.0",
    apiVersion: 1,
    displayName: pluginId,
    description: "Plugin unavailable.",
    unavailableReason:
      "This plugin is not installed. Download it again to use its saved connections.",
    iconSvg: MISSING_PLUGIN_ICON_SVG,
    capabilities: { connector: {} },
    connectionFields: [
      {
        id: "label",
        label: "Connection label",
        type: "text",
        required: true,
        secret: false,
      },
      {
        id: "tenantLabel",
        label: "Workspace",
        type: "text",
        required: true,
        secret: false,
      },
    ],
  };
}

function toEditableValues(
  connection: StoredConnection,
  plugin: PluginOverviewItem,
): PluginFieldValues {
  const editableValues: PluginFieldValues = {
    label: connection.label,
    tenantLabel: connection.tenantLabel,
    autoSync: connection.autoSync,
    autoSyncIntervalMinutes: connection.autoSyncIntervalMinutes,
    pullRequestAutoSync: syncsPullRequestsAutomatically(connection),
    ...editableFieldValues(plugin.connectionFields, connection.config),
  };
  // Ajour's own setting, set last so no plugin field or config can stand in.
  if (pluginOffersAgentAccess(plugin)) {
    editableValues[AGENT_ACCESS_FIELD_ID] = connectionAgentAccess(connection);
  } else {
    delete editableValues[AGENT_ACCESS_FIELD_ID];
  }
  if (plugin.capabilities.connector?.description?.write) {
    editableValues[ALLOW_LOSSY_FIELD_ID] =
      connection.allowLossyConversion === true;
  } else {
    delete editableValues[ALLOW_LOSSY_FIELD_ID];
  }
  if (pluginSyncsNotes(plugin)) {
    editableValues[SEND_NOTES_FIELD_ID] = connection.sendNotes === true;
  } else {
    delete editableValues[SEND_NOTES_FIELD_ID];
  }
  // So the form opens with it on, and an update doesn't turn it off.
  if (pluginAllowsOnPremises(plugin)) {
    editableValues[ON_PREMISES_FIELD_ID] = connection.onPremises === true;
  } else {
    delete editableValues[ON_PREMISES_FIELD_ID];
  }

  return editableValues;
}

/** What the vault says about a connection's secrets, without reading one. */
interface VaultView {
  status: VaultStatus;
  /** The entries the vault holds, by `secretKeyId`. */
  entries: ReadonlyMap<string, SecretEntryInfo>;
}

/** What the overview says about one entry: never a value, only its state and dates. */
function entrySummary(
  key: SecretKey,
  vault: VaultView,
): Pick<SecretFieldSummary, "setAt" | "lastUsedAt" | "expiresAt"> & {
  readable: boolean;
} {
  const info = vault.entries.get(secretKeyId(key));
  return {
    readable: info?.unreadable === false && vault.status.state === "available",
    ...(info ? { setAt: info.setAt } : {}),
    ...(info?.lastUsedAt !== undefined ? { lastUsedAt: info.lastUsedAt } : {}),
    ...(info?.expiresAt !== undefined ? { expiresAt: info.expiresAt } : {}),
  };
}

/** The saved secret fields of a holder and their states. */
function secretFieldSummaries(
  owner: Pick<SecretHolder, "pluginId" | "connectionId">,
  secrets: StoredSecretFields | undefined,
  vault: VaultView,
): SecretFieldSummary[] {
  const rejected = new Set(secrets?.rejected);
  return (secrets?.fields ?? []).map((id) => {
    const { readable, ...dates } = entrySummary(
      { ...owner, fieldId: id },
      vault,
    );
    return {
      id,
      // A secret that can't be read can't be said to be refused.
      state: !readable
        ? ("unreadable" as const)
        : rejected.has(id)
          ? ("rejected" as const)
          : ("saved" as const),
      ...dates,
    };
  });
}

/** A holder's settings kept whole in the vault, while their plugin is missing. */
function sealedSummary(
  owner: Pick<SecretHolder, "pluginId" | "connectionId">,
  secrets: StoredSecretFields | undefined,
  vault: VaultView,
): SecretEntrySummary | undefined {
  if (secrets?.sealed !== true) return undefined;
  const { readable, ...dates } = entrySummary(
    { ...owner, fieldId: null },
    vault,
  );
  return { state: readable ? "saved" : "unreadable", ...dates };
}

/**
 * The connection's secret fields and their states, and why its operations
 * pause, if they do. Known without decrypting: an entry is unreadable once
 * a read failed, or the whole vault is.
 */
function connectionSecretState(
  connection: StoredConnection,
  plugin: PluginManifest,
  installed: boolean,
  vault: VaultView,
): Pick<PluginConnectionSummary, "secretFields" | "sealedConfig" | "paused"> {
  const fields = connection.secrets?.fields ?? [];
  const owner = { pluginId: connection.pluginId, connectionId: connection.id };
  const secretFields = secretFieldSummaries(owner, connection.secrets, vault);
  const sealedConfig = sealedSummary(owner, connection.secrets, vault);
  const sealed = sealedConfig !== undefined;
  const notMoved =
    installed &&
    holderNeedsMove(connectionHolder(connection), secretManifestOf(plugin));
  const { pause, reason } = decideSecretPause({
    needsVault: fields.length > 0 || sealed || notMoved,
    status: vault.status,
    unreadable:
      secretFields.some((field) => field.state === "unreadable") ||
      sealedConfig?.state === "unreadable",
    notMoved,
    ...(installed
      ? secretStatusPause(connection.secrets, secretManifestOf(plugin))
      : {}),
  });
  return {
    ...(secretFields.length > 0 ? { secretFields } : {}),
    ...(sealedConfig ? { sealedConfig } : {}),
    ...(pause
      ? {
          paused: {
            reason: pause,
            message: secretPauseMessage(pause, reason),
          },
        }
      : {}),
  };
}

/** `installed` is false when the plugin is gone and `plugin` only stands in for it. */
function buildConnectionSummary(
  state: AppApiState,
  connection: StoredConnection,
  plugin: PluginOverviewItem,
  installed: boolean,
  vault: VaultView,
): PluginConnectionSummary {
  const connectionItems = state.stagedImports.filter(
    (item) => item.connectionId === connection.id,
  );
  const choices = connectionAccessChoicesOf(plugin);
  // The plugin wrote the last error and the summary, and either may hold a
  // secret: an error stored before every route redacted plugin errors, or a
  // summary stored before saves redacted it. A stand-in says nothing about
  // which stored values are secret, so then none of their text is shown.
  const redaction = installed
    ? connectionCredentials(
        redactionFields(plugin.connectionFields, connection.secrets),
        connection.config,
      ).redaction
    : connectionRedaction([]);

  return {
    id: connection.id,
    pluginId: connection.pluginId,
    label: connection.label,
    tenantLabel: connection.tenantLabel,
    autoSync: connection.autoSync,
    autoSyncIntervalMinutes: connection.autoSyncIntervalMinutes,
    ...(connection.pullRequestAutoSync !== undefined
      ? { pullRequestAutoSync: connection.pullRequestAutoSync }
      : {}),
    ...(connection.agentAccess ? { agentAccess: connection.agentAccess } : {}),
    ...(connection.allowLossyConversion ? { allowLossyConversion: true } : {}),
    ...(connection.sendNotes ? { sendNotes: true } : {}),
    ...(choices.length > 0
      ? { access: connectionAccessOn(choices, connection.access) }
      : {}),
    connectedAt: connection.connectedAt,
    lastSyncAt: connection.lastSyncAt,
    backlogLastSyncAt: connection.backlogLastSyncAt,
    backlogLastFullSyncAt: connection.backlogLastFullSyncAt,
    backlogTrackerWatermark: connection.backlogTrackerWatermark,
    backlogRateLimitedAt: connection.backlogRateLimitedAt,
    backlogRetryAfterAt: connection.backlogRetryAfterAt,
    ...(connection.backlogViewerAssignee
      ? { backlogViewerAssignee: connection.backlogViewerAssignee }
      : {}),
    backlogLastErrorAt: connection.backlogLastErrorAt,
    backlogFailureCount: connection.backlogFailureCount,
    backlogLastErrorTrigger: connection.backlogLastErrorTrigger,
    backlogLastError: connection.backlogLastError
      ? installed
        ? redaction.text(connection.backlogLastError)
        : UNINSTALLED_PLUGIN_LAST_ERROR
      : undefined,
    lastError:
      connection.lastError &&
      (installed
        ? redaction.text(connection.lastError)
        : UNINSTALLED_PLUGIN_LAST_ERROR),
    lastErrorAt: connection.lastErrorAt,
    pendingImportCount: connectionItems.length,
    selectedImportCount: connectionItems.filter((item) => item.selected).length,
    configSummary: installed ? redaction.summary(connection.configSummary) : {},
    editableValues: toEditableValues(connection, plugin),
    ...connectionSecretState(connection, plugin, installed, vault),
  };
}

/**
 * The current version's state from a migrated file: malformed records
 * dropped, and the fields added without a new version filled with their
 * defaults. Earlier versions reach this shape through `state-migrations.ts`.
 */
function normalizeState(migrated: StoredStateRecord): AppApiState {
  const raw = migrated as Partial<AppApiState>;
  const defaults = createDefaultState();

  return {
    handoffTemplates: Object.fromEntries(
      Object.entries(
        raw.handoffTemplates &&
          typeof raw.handoffTemplates === "object" &&
          !Array.isArray(raw.handoffTemplates)
          ? raw.handoffTemplates
          : {},
      ).flatMap(([key, value]) => {
        const parsed = handoffTemplatesSchema.safeParse(value);
        return parsed.success && !UNSAFE_KEYS.has(key)
          ? [[key, parsed.data]]
          : [];
      }),
    ),
    handoffToolConnections: Object.fromEntries(
      Object.entries(
        raw.handoffToolConnections &&
          typeof raw.handoffToolConnections === "object" &&
          !Array.isArray(raw.handoffToolConnections)
          ? raw.handoffToolConnections
          : {},
      ).flatMap(([key, value]) => {
        const parsed = handoffToolConnectionsSchema.safeParse(value);
        return parsed.success && !UNSAFE_KEYS.has(key)
          ? [[key, parsed.data]]
          : [];
      }),
    ),
    handoffEnabledTools: Object.fromEntries(
      Object.entries(
        raw.handoffEnabledTools &&
          typeof raw.handoffEnabledTools === "object" &&
          !Array.isArray(raw.handoffEnabledTools)
          ? raw.handoffEnabledTools
          : {},
      ).flatMap(([key, value]) =>
        Array.isArray(value) && !UNSAFE_KEYS.has(key)
          ? [[key, normalizeEnabledHandoffTools(value)]]
          : [],
      ),
    ),
    handoffFolderSettings: normalizeHandoffFolderSettings(
      raw.handoffFolderSettings,
    ),
    handoffs: (Array.isArray(raw.handoffs) ? raw.handoffs : []).flatMap(
      (value) => {
        const legacy = z
          .object({
            native: z.record(z.unknown()),
            history: z.array(
              z.object({
                state: z.unknown(),
                at: z.unknown(),
                native: z.record(z.unknown()).optional(),
                status: z.unknown().optional(),
                label: z.unknown().optional(),
              }),
            ),
          })
          .passthrough()
          .safeParse(value);
        const normalized = legacy.success
          ? {
              ...legacy.data,
              native:
                Buffer.byteLength(JSON.stringify(legacy.data.native), "utf8") >
                4096
                  ? { ...handoffSummary(legacy.data.native), truncated: true }
                  : legacy.data.native,
              history: legacy.data.history.map(({ native, ...entry }) => ({
                ...entry,
                ...(native ? handoffSummary(native) : {}),
              })),
            }
          : value;
        const parsed = handoffRecordSchema.safeParse(normalized);
        return parsed.success ? [parsed.data] : [];
      },
    ),
    handoffHooks: Object.fromEntries(
      Object.entries(
        raw.handoffHooks &&
          typeof raw.handoffHooks === "object" &&
          !Array.isArray(raw.handoffHooks)
          ? raw.handoffHooks
          : {},
      ).flatMap(([id, value]) =>
        !UNSAFE_KEYS.has(id) &&
        typeof value?.tokenHash === "string" &&
        /^[0-9a-f]{64}$/.test(value.tokenHash)
          ? [[id, { tokenHash: value.tokenHash }]]
          : [],
      ),
    ),
    handoffThreadDismissals: (Array.isArray(raw.handoffThreadDismissals)
      ? raw.handoffThreadDismissals
      : []
    ).flatMap((value) => {
      const parsed = handoffThreadDismissalSchema.safeParse(value);
      return parsed.success ? [parsed.data] : [];
    }),
    repositoryFolders: (Array.isArray(raw.repositoryFolders)
      ? raw.repositoryFolders
      : []
    ).flatMap((folder) => {
      const parsed = repositoryFolderSchema.safeParse(folder);
      return parsed.success ? [parsed.data] : [];
    }),
    worktrees: (Array.isArray(raw.worktrees) ? raw.worktrees : []).flatMap(
      (worktree) => {
        const parsed = worktreeSchema.safeParse(worktree);
        return parsed.success ? [parsed.data] : [];
      },
    ),
    worktreeSettings: normalizeWorktreeSettings(raw.worktreeSettings),
    worktreeSources: normalizeWorktreeSources(raw.worktreeSources),
    worktreeProjectStartIn: normalizeProjectStartIn(raw.worktreeProjectStartIn),
    scheduledTasks: normalizeScheduledTasks(raw.scheduledTasks),
    ...normalizeDeckCacheCap(raw.deckCacheCapBytes),
    ...normalizeDeckReviewClonesCap(raw.deckReviewClonesCapBytes),
    // A step that held keeps the file below the current version.
    version:
      typeof raw.version === "number"
        ? Math.min(raw.version, STATE_VERSION)
        : STATE_VERSION,
    connections: (Array.isArray(raw.connections) ? raw.connections : [])
      .filter((connection): connection is StoredConnection =>
        Boolean(
          connection?.id &&
          connection.pluginId &&
          connection.label &&
          connection.tenantLabel &&
          connection.config &&
          typeof connection.autoSync === "boolean" &&
          connection.autoSyncIntervalMinutes &&
          connection.connectedAt,
        ),
      )
      .map(
        ({
          pullRequestAutoSync,
          agentAccess,
          allowLossyConversion,
          sendNotes,
          secrets,
          onPremises,
          access,
          brokerActivity,
          projectSourceCursor,
          ...connection
        }) => ({
          ...connection,
          ...(onPremises === true ? { onPremises } : {}),
          ...(normalizeProjectSourceCursor(projectSourceCursor)
            ? {
                projectSourceCursor:
                  normalizeProjectSourceCursor(projectSourceCursor),
              }
            : {}),
          ...(normalizeAccess(access)
            ? { access: normalizeAccess(access) }
            : {}),
          ...(normalizeBrokerActivity(brokerActivity)
            ? { brokerActivity: normalizeBrokerActivity(brokerActivity) }
            : {}),
          ...(normalizeSecretFields(secrets)
            ? { secrets: normalizeSecretFields(secrets) }
            : {}),
          // Ajour's own settings never live in the plugin's config.
          config: Object.fromEntries(
            Object.entries(connection.config).filter(
              ([key]) => !AJOUR_CONNECTION_FIELD_IDS.has(key),
            ),
          ),
          ...(allowLossyConversion === true ? { allowLossyConversion } : {}),
          ...(sendNotes === true ? { sendNotes } : {}),
          ...(typeof pullRequestAutoSync === "boolean"
            ? { pullRequestAutoSync }
            : {}),
          // Anything else than a known level is None.
          ...(agentAccessSchema.safeParse(agentAccess).success
            ? { agentAccess }
            : {}),
        }),
      )
      .sort(compareConnections),
    ...normalizeStagedImports(
      raw.stagedImports ?? defaults.stagedImports,
      (raw.dismissedImportKeys as string[] | undefined) ??
        defaults.dismissedImportKeys,
    ),
    connectorBacklogStatuses: (
      raw.connectorBacklogStatuses ?? defaults.connectorBacklogStatuses
    )
      .filter((status): status is BacklogSourceStatus =>
        Boolean(
          status?.source &&
          status.connectionId &&
          status.connectionLabel &&
          status.tenantLabel &&
          status.key &&
          status.label &&
          status.lastSeenAt,
        ),
      )
      .sort(compareBacklogStatuses),
    disabledPluginIds: Array.from(
      new Set(
        (Array.isArray(raw.disabledPluginIds)
          ? raw.disabledPluginIds!
          : defaults.disabledPluginIds
        )
          .filter(
            (pluginId): pluginId is string =>
              typeof pluginId === "string" && pluginId.trim().length > 0,
          )
          .map((pluginId) => pluginId.trim()),
      ),
    ).sort(),
    disabledCapabilities: normalizeCapabilityChoices(
      raw.disabledCapabilities,
      (capability) => !capabilityStartsOff(capability),
    ),
    enabledCapabilities: normalizeCapabilityChoices(
      raw.enabledCapabilities,
      capabilityStartsOff,
    ),
    pluginsEnabled:
      typeof raw.pluginsEnabled === "boolean"
        ? raw.pluginsEnabled!
        : defaults.pluginsEnabled,
    unsignedPluginProcessesEnabled: raw.unsignedPluginProcessesEnabled === true,
    unsignedPluginsEnabled:
      typeof raw.unsignedPluginsEnabled === "boolean"
        ? raw.unsignedPluginsEnabled!
        : defaults.unsignedPluginsEnabled,
    pluginOrigins: normalizePluginOrigins(raw.pluginOrigins),
    mcp: normalizeMcpState(raw.mcp),
    agentRunner: normalizeAgentRunnerState(raw.agentRunner),
    pluginBrokerActivity: Object.fromEntries(
      Object.entries(
        typeof raw.pluginBrokerActivity === "object" &&
          raw.pluginBrokerActivity !== null
          ? raw.pluginBrokerActivity
          : {},
      ).flatMap(([pluginId, record]) => {
        const normalized = normalizeBrokerActivity(record);
        return normalized ? [[pluginId, normalized] as const] : [];
      }),
    ),
    pluginProcesses: Object.fromEntries(
      Object.entries(
        z.record(z.unknown()).catch({}).parse(raw.pluginProcesses),
      ).flatMap(([id, value]) => {
        const parsed = z
          .object({
            overrides: z.record(z.string()).default({}),
            lastRunAt: z.number().finite().optional(),
            refusedCount: z.number().nonnegative().default(0),
            acceptance: z.string().optional(),
            commandPolicy: commandPolicySchema.optional().catch(undefined),
          })
          .safeParse(value);
        return parsed.success ? [[id, parsed.data]] : [];
      }),
    ),
    pluginRuntimeSettings: normalizePluginRuntimeSettings(
      raw.pluginRuntimeSettings,
    ),
    pluginConsent: Object.fromEntries(
      Object.entries(
        typeof raw.pluginConsent === "object" &&
          raw.pluginConsent !== null &&
          !Array.isArray(raw.pluginConsent)
          ? raw.pluginConsent
          : {},
      ).flatMap(([pluginId, record]) => {
        // A record that doesn't parse is dropped: the plugin then has no
        // consent on file, and turning it on records it again.
        const parsed = pluginConsentSchema.safeParse(record);
        return parsed.success ? [[pluginId, parsed.data] as const] : [];
      }),
    ),
  };
}

/** A saved cap of Deck's content cache, or none, so the default holds. */
function normalizeDeckCacheCap(raw: unknown): { deckCacheCapBytes?: number } {
  const parsed = deckCapBytesSchema.safeParse(raw);
  return parsed.success ? { deckCacheCapBytes: parsed.data } : {};
}

/** A saved limit of Ajour's review clones, or none, so the default holds. */
function normalizeDeckReviewClonesCap(raw: unknown): {
  deckReviewClonesCapBytes?: number;
} {
  const parsed = deckCapBytesSchema.safeParse(raw);
  return parsed.success ? { deckReviewClonesCapBytes: parsed.data } : {};
}

/** The state file's path: the one given, else AJOUR_APP_API_STATE_PATH, else ~/.ajour. */
export function resolveStatePath(
  statePath = process.env.AJOUR_APP_API_STATE_PATH,
): string {
  return statePath && statePath.trim().length > 0
    ? statePath
    : path.join(os.homedir(), ".ajour", "app-api-state.json");
}

/**
 * The error for a state file Ajour can't read: any failure while it is
 * parsed, migrated or normalized. Their messages quote the file, secrets
 * included, so this fixed one stands in, for the event and the caller.
 */
function unreadableStateError() {
  const error = new Error("The state file can't be read.");
  error.name = "StateFileError";
  return Object.assign(error, { code: "unreadable" });
}

/**
 * The state a file holds, migrated, and the version it was written in. A
 * file that holds null loads the defaults, like a missing one. Undefined for
 * a file that isn't state: not JSON, a root that isn't an object, or any
 * value migration can't read, however deep.
 */
async function readStateFile(
  text: string,
  context: () => Promise<StateMigrationContext>,
): Promise<{ state: AppApiState; versionFrom: number } | undefined> {
  let raw: StoredStateRecord;
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      parsed !== null &&
      (typeof parsed !== "object" || Array.isArray(parsed))
    ) {
      return undefined;
    }
    if (parsed === null) {
      return { state: createDefaultState(), versionFrom: 1 };
    }
    raw = parsed as StoredStateRecord;
  } catch {
    return undefined;
  }
  const versionFrom = storedStateVersion(raw);
  // The context lists the plugins, so only a file a step will change pays for it.
  const migrationContext = versionFrom < STATE_VERSION ? await context() : {};
  try {
    return {
      state: normalizeState(
        await runStateMigrations(raw, versionFrom, undefined, migrationContext),
      ),
      versionFrom,
    };
  } catch {
    return undefined;
  }
}

/**
 * A full backlog sync's times (#1073): it covers what changed from its
 * start, in this clock and in the tracker's when known, and clears a rate
 * limit unless the service answered one since.
 */
function fullBacklogSync(
  connection: StoredConnection,
  startedAt: number,
  trackerWatermark: number | undefined,
) {
  const limitedSince = (connection.backlogRateLimitedAt ?? 0) >= startedAt;
  return {
    backlogLastFullSyncAt: startedAt,
    backlogTrackerWatermark: trackerWatermark,
    backlogRateLimitedAt: limitedSince
      ? connection.backlogRateLimitedAt
      : undefined,
    backlogRetryAfterAt: limitedSince
      ? connection.backlogRetryAfterAt
      : undefined,
  };
}

export class AppApiStorage {
  private readonly statePath: string;
  private readonly events?: ApiEvents;
  private cache?: AppApiState;
  private mutationQueue: Promise<unknown> = Promise.resolve();
  private loading?: Promise<AppApiState>;
  /** Settles once a reader first loads the state file, never on its own. */
  private stateLoaded!: () => void;
  private readonly loaded = new Promise<void>((resolve) => {
    this.stateLoaded = resolve;
  });
  /**
   * The last Sync review dismissal, for Undo. Only the last one can be undone,
   * and it lives in memory, so it does not survive a restart.
   */
  private lastDismissal?: ImportDismissal;
  private readonly vault?: SecretVault;
  private readonly listManifests?: () => Promise<readonly SecretManifest[]>;
  /** Holders whose move into the vault failed this launch; tried again at the next. */
  private readonly failedMoves = new Set<string>();
  /** The broker's records the current window gathered, not written yet. */
  private readonly brokerActivityPending = new Map<
    string,
    BrokerActivityDelta
  >();
  private readonly processActivityPending = new Map<
    string,
    { refusedCount: number; lastRunAt?: number }
  >();
  private readonly brokerActivityWindowMs: number;
  /** How many times each plugin's data was removed, for a flush in flight. */
  private readonly brokerActivityRemovals = new Map<string, number>();
  private brokerActivityWrittenAt = -Infinity;
  private brokerActivityFlush?: Promise<void>;
  private brokerActivityTimer?: ReturnType<typeof setTimeout>;
  /**
   * How many times each connection was saved this launch, so a project
   * source sync can tell that its connection changed while the plugin ran.
   */
  private readonly connectionSaves = new Map<string, number>();

  /**
   * `events` receives a `storage.load` event for each load of the state file.
   * `vault` holds the secrets; without it, as in the standalone API, the
   * storage holds none. `manifests` lists every installed plugin's manifest,
   * runnable or not, for the move of secrets into the vault.
   * `brokerActivityWindowMs` is how long the broker's records gather in
   * memory between two writes, 30 s by default.
   */
  constructor(
    statePath?: string,
    options: {
      events?: ApiEvents;
      vault?: SecretVault;
      manifests?: () => Promise<readonly SecretManifest[]>;
      brokerActivityWindowMs?: number;
    } = {},
  ) {
    this.statePath = resolveStatePath(statePath);
    this.events = options.events;
    this.vault = options.vault;
    this.listManifests = options.manifests;
    this.brokerActivityWindowMs =
      options.brokerActivityWindowMs ?? BROKER_ACTIVITY_WINDOW_MS;
  }

  /** The folder that holds the state file. Agent browser data lives next to it. */
  get dataDirectory(): string {
    return path.dirname(this.statePath);
  }

  /** Loads the state file now, with its migrations, if it isn't loaded yet. */
  async ready(): Promise<void> {
    await this.readState();
  }

  async listHandoffs(): Promise<Handoff[]> {
    return structuredClone((await this.readState()).handoffs);
  }
  /** Saves a started handoff, with its hook token's hash when it has one. */
  async addHandoff(record: Handoff, hookTokenHash?: string): Promise<void> {
    const parsed = handoffRecordSchema.parse(record);
    await this.mutate((state) => ({
      nextState: {
        ...state,
        handoffs: [...state.handoffs, parsed],
        handoffHooks: hookTokenHash
          ? { ...state.handoffHooks, [parsed.id]: { tokenHash: hookTokenHash } }
          : state.handoffHooks,
      },
      result: undefined,
    }));
  }
  /** A handoff and its hook token's hash, while both exist. */
  async findHandoffHook(
    id: string,
  ): Promise<{ record: Handoff; tokenHash: string } | undefined> {
    const state = await this.readState();
    const hook = Object.hasOwn(state.handoffHooks, id)
      ? state.handoffHooks[id]
      : undefined;
    const record = state.handoffs.find((h) => h.id === id);
    return hook && record
      ? { record: structuredClone(record), tokenHash: hook.tokenHash }
      : undefined;
  }
  /** Forgets a handoff's hook token for good. */
  async revokeHandoffHook(id: string): Promise<void> {
    if (!Object.hasOwn((await this.readState()).handoffHooks, id)) return;
    await this.mutate((state) => {
      const { [id]: _revoked, ...handoffHooks } = state.handoffHooks;
      return { nextState: { ...state, handoffHooks }, result: undefined };
    });
  }
  /**
   * Changes a review handoff's pull request part (#988), such as the bot's
   * proposal or what Ajour sent. Undefined when the record is gone or
   * isn't a review, or `change` keeps it as it is.
   */
  async updateReviewHandoff(
    id: string,
    change: (
      pullRequest: NonNullable<Handoff["pullRequest"]>,
      record: Handoff,
    ) => NonNullable<Handoff["pullRequest"]> | undefined,
  ): Promise<Handoff | undefined> {
    return this.mutate((state) => {
      let changed: Handoff | undefined;
      const handoffs = state.handoffs.map((record) => {
        if (record.id !== id || !record.pullRequest) return record;
        const next = change(record.pullRequest, record);
        if (!next) return record;
        changed = { ...record, pullRequest: next };
        return changed;
      });
      return {
        nextState: changed ? { ...state, handoffs } : state,
        result: changed,
      };
    });
  }

  /**
   * Saves refreshed states. A handoff done or gone for 24 hours has its hook
   * token revoked first, so no refresh can bring the token back with it, and
   * so does one that becomes `started`, whose state nothing reads.
   */
  async updateHandoffs(
    updates: HostHandoffUpdate[],
    now: number,
    /** When the refresh is saved, after its plugin answered: judges expiry. */
    savedAt = now,
  ): Promise<void> {
    const byId = new Map(updates.map((value) => [value.id, value]));
    await this.mutate((state) => {
      const expired = new Set(
        state.handoffs
          .filter(
            (record) =>
              byId.has(record.id) &&
              (!shouldRefresh(record, Math.max(now, savedAt)) ||
                // Nothing reads a started handoff's state, so no hook asks to.
                byId.get(record.id)!.state === "started"),
          )
          .map((record) => record.id),
      );
      return {
        nextState: {
          ...state,
          handoffs: state.handoffs.map((record) => {
            const update = byId.get(record.id);
            return update ? updateHandoff(record, update, now) : record;
          }),
          handoffHooks: expired.size
            ? Object.fromEntries(
                Object.entries(state.handoffHooks).filter(
                  ([id]) => !expired.has(id),
                ),
              )
            : state.handoffHooks,
        },
        result: undefined,
      };
    });
  }
  /**
   * Removes a handoff. The worktree it ran in keeps when it was last used
   * (`lastUsedAt`), so automatic clean up still counts that use once no
   * handoff records it (#864).
   */
  async removeHandoff(id: string): Promise<void> {
    await this.mutate((state) => {
      const leaving = state.handoffs.find((handoff) => handoff.id === id);
      const usedAt = leaving
        ? Math.max(leaving.startedAt, leaving.changedAt)
        : undefined;
      return {
        nextState: {
          ...state,
          worktrees:
            leaving?.worktreeId && usedAt !== undefined
              ? state.worktrees.map((worktree) =>
                  worktree.id === leaving.worktreeId &&
                  usedAt > (worktree.lastUsedAt ?? worktree.createdAt)
                    ? { ...worktree, lastUsedAt: usedAt }
                    : worktree,
                )
              : state.worktrees,
          handoffs: removeHandoff(state.handoffs, id),
          // Removing a handoff revokes its hook token.
          handoffHooks: Object.fromEntries(
            Object.entries(state.handoffHooks).filter(([key]) => key !== id),
          ),
        },
        result: undefined,
      };
    });
  }
  async listHandoffThreadDismissals(): Promise<HandoffThreadDismissal[]> {
    return structuredClone((await this.readState()).handoffThreadDismissals);
  }
  /**
   * Remembers "Not this one" for a listed thread on one item. The newest
   * `MAX_HANDOFF_THREAD_DISMISSALS` are kept, far more than a tool lists.
   */
  async dismissHandoffThread(dismissal: HandoffThreadDismissal): Promise<void> {
    const parsed = handoffThreadDismissalSchema.parse(dismissal);
    await this.mutate((state) => ({
      nextState: {
        ...state,
        handoffThreadDismissals: [
          ...state.handoffThreadDismissals.filter(
            (old) => !sameDismissal(old, parsed),
          ),
          parsed,
        ].slice(-MAX_HANDOFF_THREAD_DISMISSALS),
      },
      result: undefined,
    }));
  }

  async listRepositoryFolders(projectId?: string): Promise<RepositoryFolder[]> {
    return structuredClone(
      (await this.readState()).repositoryFolders.filter(
        (folder) => projectId === undefined || folder.projectId === projectId,
      ),
    );
  }

  async addRepositoryFolder(
    projectId: string,
    folderPath: string,
    name: string,
  ): Promise<RepositoryFolder> {
    return this.mutate((state) => {
      const existing = state.repositoryFolders.find(
        (folder) =>
          folder.projectId === projectId && folder.path === folderPath,
      );
      const folder = existing ?? {
        id: randomUUID(),
        projectId,
        name,
        path: folderPath,
      };
      return {
        nextState: existing
          ? state
          : {
              ...state,
              repositoryFolders: [...state.repositoryFolders, folder],
            },
        result: structuredClone(folder),
      };
    });
  }

  /**
   * Forgets a repository folder: its remembered tool settings and its
   * worktree records go with it. Nothing on disk is touched, so the
   * worktrees' folders and branches stay, and their handoffs stay too.
   */
  async removeRepositoryFolder(projectId: string, id: string): Promise<void> {
    return this.mutate((state) => {
      const removed = state.repositoryFolders.some(
        (folder) => folder.projectId === projectId && folder.id === id,
      );
      const forgotten = new Set(
        removed
          ? state.worktrees
              .filter(
                (worktree) =>
                  worktree.projectId === projectId &&
                  worktree.repositoryFolderId === id,
              )
              .map((worktree) => worktree.id)
          : [],
      );
      return {
        nextState: {
          ...state,
          repositoryFolders: state.repositoryFolders.filter(
            (folder) => folder.projectId !== projectId || folder.id !== id,
          ),
          // The folder's remembered tool settings go with it.
          handoffFolderSettings: removed
            ? withoutFolderSettings(state.handoffFolderSettings, id)
            : state.handoffFolderSettings,
          worktrees: forgotten.size
            ? state.worktrees.filter((w) => !forgotten.has(w.id))
            : state.worktrees,
          // The source picked for its new worktrees goes with it too.
          worktreeSources: Object.fromEntries(
            Object.entries(state.worktreeSources).filter(
              ([folderId]) => !removed || folderId !== id,
            ),
          ),
          handoffs: withoutWorktreeLinks(state.handoffs, forgotten),
        },
        result: undefined,
      };
    });
  }

  /** Every worktree record on this computer, oldest first. */
  async listWorktrees(): Promise<Worktree[]> {
    return structuredClone((await this.readState()).worktrees);
  }

  /** Keeps a worktree Ajour just made. Its repository folder must still be the project's. */
  async addWorktree(record: Worktree): Promise<void> {
    const parsed = worktreeSchema.parse(record);
    await this.mutate((state) => {
      if (
        !state.repositoryFolders.some(
          (folder) =>
            folder.id === parsed.repositoryFolderId &&
            folder.projectId === parsed.projectId,
        )
      )
        throw new Error("This repository folder is no longer available.");
      return {
        nextState: { ...state, worktrees: [...state.worktrees, parsed] },
        result: undefined,
      };
    });
  }

  /**
   * Forgets a worktree record. Its handoffs stay and lose their link to
   * it. Nothing on disk is touched.
   */
  async removeWorktree(id: string): Promise<void> {
    await this.mutate((state) => ({
      nextState: {
        ...state,
        worktrees: state.worktrees.filter((worktree) => worktree.id !== id),
        handoffs: withoutWorktreeLinks(state.handoffs, new Set([id])),
      },
      result: undefined,
    }));
  }

  /** The cap of Deck's content cache (#781): the user's, or 1 GB. */
  async getDeckCacheCapBytes(): Promise<number> {
    return (
      (await this.readState()).deckCacheCapBytes ?? DECK_CACHE_DEFAULT_CAP_BYTES
    );
  }

  async setDeckCacheCapBytes(capBytes: number): Promise<void> {
    const parsed = deckCapBytesSchema.parse(capBytes);
    await this.mutate((state) => ({
      nextState: { ...state, deckCacheCapBytes: parsed },
      result: undefined,
    }));
  }

  /** The size limit of Ajour's own review clones (#1005): the user's, or 10 GB. */
  async getDeckReviewClonesCapBytes(): Promise<number> {
    return (
      (await this.readState()).deckReviewClonesCapBytes ??
      DECK_REVIEW_CLONES_DEFAULT_CAP_BYTES
    );
  }

  async setDeckReviewClonesCapBytes(capBytes: number): Promise<void> {
    const parsed = deckCapBytesSchema.parse(capBytes);
    await this.mutate((state) => ({
      nextState: { ...state, deckReviewClonesCapBytes: parsed },
      result: undefined,
    }));
  }

  /** Ajour's own clones for reviews (#1005), machine-local. */
  async getDeckReviewClones(): Promise<DeckReviewClone[]> {
    return (await this.readState()).agentRunner.deckReviewClones;
  }

  /** Saves one of Ajour's review clones, replacing its earlier record. */
  async saveDeckReviewClone(clone: DeckReviewClone): Promise<void> {
    await this.mutate((state) => ({
      nextState: {
        ...state,
        agentRunner: {
          ...state.agentRunner,
          deckReviewClones: [
            ...state.agentRunner.deckReviewClones.filter(
              (entry) => !sameDeckRepository(entry, clone),
            ),
            clone,
          ],
        },
      },
      result: undefined,
    }));
  }

  /** Forgets one of Ajour's review clones, once its folder went. */
  async forgetDeckReviewClone(
    repository: Pick<DeckClone, "pluginId" | "connectionId" | "repository">,
  ): Promise<void> {
    await this.mutate((state) => ({
      nextState: {
        ...state,
        agentRunner: {
          ...state.agentRunner,
          deckReviewClones: state.agentRunner.deckReviewClones.filter(
            (entry) => !sameDeckRepository(entry, repository),
          ),
        },
      },
      result: undefined,
    }));
  }

  async getWorktreeSettings(): Promise<WorktreeSettings> {
    return structuredClone((await this.readState()).worktreeSettings);
  }

  /**
   * Changes Settings › Worktrees: only what `update` names. Answers the
   * settings as they are now.
   */
  async setWorktreeSettings(
    update: WorktreeSettingsUpdate,
  ): Promise<WorktreeSettings> {
    const parsed = worktreeSettingsUpdateSchema.parse(update);
    return this.mutate((state) => {
      const next: WorktreeSettings = {
        startIn: parsed.startIn ?? state.worktreeSettings.startIn,
        cleanUp: { ...state.worktreeSettings.cleanUp, ...parsed.cleanUp },
      };
      return {
        nextState: { ...state, worktreeSettings: next },
        result: structuredClone(next),
      };
    });
  }

  /**
   * Where a project's hand offs start (#864): its own choice, when it has
   * one, beside the default of Settings › Worktrees.
   */
  async getProjectStartIn(projectId: string): Promise<ProjectStartIn> {
    const state = await this.readState();
    const override = Object.hasOwn(state.worktreeProjectStartIn, projectId)
      ? state.worktreeProjectStartIn[projectId]
      : undefined;
    return {
      ...(override ? { override } : {}),
      settings: state.worktreeSettings.startIn,
    };
  }

  /**
   * Keeps a project's own Start in, or with null drops it, so the project
   * follows Settings again. Answers where its hand offs start now.
   */
  async setProjectStartIn(
    projectId: string,
    startIn: WorktreeStartIn | null,
  ): Promise<ProjectStartIn> {
    if (UNSAFE_KEYS.has(projectId) || !projectId || projectId.length > 200)
      throw new Error("Choose a project.");
    await this.mutate((state) => {
      const { [projectId]: _dropped, ...others } = state.worktreeProjectStartIn;
      return {
        nextState: {
          ...state,
          worktreeProjectStartIn: startIn
            ? { ...others, [projectId]: worktreeStartInSchema.parse(startIn) }
            : others,
        },
        result: undefined,
      };
    });
    return this.getProjectStartIn(projectId);
  }

  /** Settings › Scheduled tasks, in the order they were added. */
  async listScheduledTasks(): Promise<ScheduledTask[]> {
    return structuredClone((await this.readState()).scheduledTasks);
  }

  /** Applies one change of the rules to the tasks and answers its task. */
  private changeScheduledTask(
    change: (tasks: ScheduledTask[]) => {
      tasks: ScheduledTask[];
      task: ScheduledTask;
    },
  ): Promise<ScheduledTask> {
    return this.mutate((state) => {
      const { tasks, task } = change(state.scheduledTasks);
      return {
        nextState: { ...state, scheduledTasks: tasks },
        result: structuredClone(task),
      };
    });
  }

  /** Adds a scheduled task, as the request's schema parsed it. */
  async addScheduledTask(
    input: ScheduledTaskCreate,
    createdBy: string,
  ): Promise<ScheduledTask> {
    return this.changeScheduledTask((tasks) =>
      addScheduledTask(tasks, input, {
        id: randomUUID(),
        now: Date.now(),
        createdBy,
      }),
    );
  }

  /**
   * Changes a scheduled task, as Settings' Edit and switch do. With
   * `unchangedSince`, for a receipt's Undo, refuses a task changed since.
   */
  async updateScheduledTask(
    id: string,
    update: ScheduledTaskChange,
    unchangedSince?: ScheduledTask,
  ): Promise<ScheduledTask> {
    return this.changeScheduledTask((tasks) =>
      updateScheduledTask(tasks, id, update, Date.now(), unchangedSince),
    );
  }

  /** Removes a scheduled task, and answers it as it was. */
  async removeScheduledTask(
    id: string,
    unchangedSince?: ScheduledTask,
  ): Promise<ScheduledTask> {
    return this.changeScheduledTask((tasks) =>
      removeScheduledTask(tasks, id, unchangedSince),
    );
  }

  /** Puts back a removed task, counting its times from now, for a receipt's Undo (#1023). */
  async restoreScheduledTask(task: ScheduledTask): Promise<ScheduledTask> {
    return this.changeScheduledTask((tasks) =>
      restoreScheduledTask(tasks, task, Date.now()),
    );
  }

  /**
   * Records a window's claim of one of the task's times, once
   * (`claimScheduledRun`). Throws `ScheduledTaskRefused` otherwise.
   */
  async claimScheduledRun(
    id: string,
    claim: ScheduledRunClaim,
  ): Promise<ScheduledTask> {
    return this.changeScheduledTask((tasks) =>
      claimScheduledRun(tasks, id, claim, Date.now()),
    );
  }

  /**
   * Whether the claimed run may start its turn (`checkScheduledStart`):
   * undefined when it may, else the reason, after the run is recorded as
   * stopped. Writes nothing when it may.
   */
  async admitScheduledStart(
    start: ScheduledStart,
    message: string,
  ): Promise<ScheduledStartAdmission> {
    await this.mutationQueue;
    const state = await this.readState();
    const read = checkScheduledStart(state.scheduledTasks, start, message);
    if (!read.refusal) return { browser: read.browser };
    return this.mutate<ScheduledStartAdmission>((current) => {
      const checked = checkScheduledStart(
        current.scheduledTasks,
        start,
        message,
      );
      return checked.refusal
        ? {
            nextState: { ...current, scheduledTasks: checked.tasks },
            result: { refusal: checked.refusal },
          }
        : { nextState: current, result: { browser: checked.browser } };
    });
  }

  /** Records how the task's claimed run ended (`endScheduledRun`). */
  async endScheduledRun(
    id: string,
    end: ScheduledRunEnd,
  ): Promise<ScheduledTask> {
    return this.changeScheduledTask((tasks) =>
      endScheduledRun(tasks, id, end, Date.now()),
    );
  }

  /** The source last picked for the folder's new worktrees, if any. */
  async getWorktreeSource(
    repositoryFolderId: string,
  ): Promise<string | undefined> {
    const sources = (await this.readState()).worktreeSources;
    return Object.hasOwn(sources, repositoryFolderId)
      ? sources[repositoryFolderId]
      : undefined;
  }

  /**
   * Keeps the source the user picked for a new worktree (#861), once the
   * hand off started. A folder removed meanwhile keeps nothing.
   */
  async rememberWorktreeSource(
    projectId: string,
    repositoryFolderId: string,
    source: string,
  ): Promise<void> {
    if (UNSAFE_KEYS.has(repositoryFolderId)) return;
    await this.mutate((state) => ({
      nextState: state.repositoryFolders.some(
        (folder) =>
          folder.id === repositoryFolderId && folder.projectId === projectId,
      )
        ? {
            ...state,
            worktreeSources: {
              ...state.worktreeSources,
              [repositoryFolderId]: source,
            },
          }
        : state,
      result: undefined,
    }));
  }

  async useRepositoryFolder(projectId: string, id: string): Promise<void> {
    return this.mutate((state) => {
      if (
        !state.repositoryFolders.some(
          (folder) => folder.projectId === projectId && folder.id === id,
        )
      )
        throw new Error("This repository folder is no longer available.");
      return {
        nextState: {
          ...state,
          repositoryFolders: state.repositoryFolders.map((folder) =>
            folder.projectId === projectId && folder.id === id
              ? { ...folder, lastUsedAt: Date.now() }
              : folder,
          ),
        },
        result: undefined,
      };
    });
  }

  /** Whether the vault can keep and give back secrets now. */
  async vaultStatus(): Promise<VaultStatus> {
    return this.vault ? (await this.vault.open()).status : NO_VAULT_STATUS;
  }

  /** What the vault says about every secret it holds, without reading one. */
  async vaultView(): Promise<VaultView> {
    const status = await this.vaultStatus();
    return {
      status,
      entries: new Map(
        (this.vault ? await this.vault.list() : []).map((entry) => [
          secretKeyId(entry),
          entry,
        ]),
      ),
    };
  }

  /**
   * Opens the vault again, for "Try again" after a failure that may have
   * passed. Secrets that failed to move into it at this launch are tried
   * again at the next operation.
   */
  async reopenVault(): Promise<VaultStatus> {
    if (!this.vault) return NO_VAULT_STATUS;
    const { status } = await this.vault.reopen();
    this.failedMoves.clear();
    return status;
  }

  /** A plugin's agent task settings that the vault holds, with their states. */
  async agentTaskSecretFields(pluginId: string): Promise<SecretFieldSummary[]> {
    if (UNSAFE_KEYS.has(pluginId)) return [];
    const state = await this.readState();
    return secretFieldSummaries(
      { pluginId, connectionId: null },
      state.agentRunner.pluginSecrets[pluginId],
      await this.vaultView(),
    );
  }

  /**
   * Marks a connection's saved secrets as refused by the service (a 401),
   * which pauses the connection until the user adds a new one. Without
   * `fieldIds`, every saved secret of the connection is marked: an API 3
   * plugin can't say which of them the service refused. Returns false when
   * the connection holds no saved secret.
   *
   * `readAt` is when the failed call read its secrets. A secret saved after
   * that is a newer one than the service refused, so it isn't marked: a 401
   * that arrives late must not fault the token the user just replaced.
   */
  async markSecretsRejected(
    pluginId: string,
    connectionId: string,
    options: { fieldIds?: readonly string[]; readAt?: number } = {},
  ): Promise<boolean> {
    const { fieldIds, readAt } = options;
    return this.mutate(async (state) => {
      const connection = state.connections.find(
        (candidate) =>
          candidate.pluginId === pluginId && candidate.id === connectionId,
      );
      const saved = connection?.secrets?.fields ?? [];
      const vault = readAt === undefined ? undefined : await this.vaultView();
      // A secret set at or before `readAt` is the one the call read, which
      // the service refused. Equal timestamps count as the same secret, so a
      // tie marks it: the safe side, since the user replaces a rejected
      // token and a later one (`setAt > readAt`) is never marked.
      const targets = (fieldIds ?? saved).filter(
        (id) =>
          saved.includes(id) &&
          (readAt === undefined ||
            (vault?.entries.get(
              secretKeyId({ pluginId, connectionId, fieldId: id }),
            )?.setAt ?? 0) <= readAt),
      );
      if (!connection?.secrets || targets.length === 0) {
        return { nextState: state, result: false };
      }
      const rejected = [
        ...new Set([...(connection.secrets.rejected ?? []), ...targets]),
      ].sort();
      return {
        nextState: this.replaceConnection(state, {
          ...connection,
          secrets: { ...connection.secrets, rejected },
        }),
        result: true,
      };
    });
  }

  /**
   * Deletes saved secrets of a connection and says they were removed, so a
   * required one pauses the connection until a new one is saved. The
   * connection's other settings and its data stay. Null when the connection
   * doesn't exist. Throws `VaultUnavailableError` when the vault can't be
   * changed this launch; nothing changes then.
   */
  async removeConnectionSecrets(
    pluginId: string,
    connectionId: string,
    fieldIds: readonly string[],
  ): Promise<StoredConnection | null> {
    return this.mutate(async (state) => {
      const connection = state.connections.find(
        (candidate) =>
          candidate.pluginId === pluginId && candidate.id === connectionId,
      );
      if (!connection) return { nextState: state, result: null };
      const secrets = connection.secrets ?? { fields: [] };
      const targets = fieldIds.filter((id) => secrets.fields.includes(id));
      if (targets.length > 0) {
        await this.vault?.remove({ pluginId, connectionId, fieldIds: targets });
      }
      const removed = [...new Set([...(secrets.removed ?? []), ...fieldIds])];
      const rejected = (secrets.rejected ?? []).filter(
        (id) => !fieldIds.includes(id),
      );
      const { rejected: _previouslyRejected, ...kept } = secrets;
      const next: StoredConnection = {
        ...connection,
        secrets: {
          ...kept,
          fields: secrets.fields.filter((id) => !targets.includes(id)),
          removed: removed.sort(),
          ...(rejected.length > 0 ? { rejected } : {}),
        },
      };
      return {
        nextState: this.replaceConnection(state, next),
        result: next,
      };
    });
  }

  /**
   * Throws `VaultUnavailableError` when the vault can't be changed this
   * launch, so a caller with other work to do first, such as removing a
   * package, can refuse before it starts what a refused removal would leave
   * half done.
   */
  async assertSecretsChangeable(): Promise<void> {
    const opened = await this.vault?.open();
    if (opened?.changeRefusedReason) {
      throw new VaultUnavailableError(opened.changeRefusedReason, "change");
    }
  }

  /**
   * Moves into the vault what the state file still keeps of a secret: a
   * plugin that came back after its connections were sealed, or an update
   * that marks a field secret. `manifests` must list every installed plugin
   * unless `only` names the plugin whose holders to settle; a plugin missing
   * from a full list has its holders sealed. A holder whose move failed this
   * launch waits for the next.
   */
  async settleSecrets(
    manifests: readonly SecretManifest[],
    only?: string,
  ): Promise<void> {
    const byId = new Map(manifests.map((manifest) => [manifest.id, manifest]));
    const state = await this.readState();
    const inScope = (pluginId: string) =>
      only === undefined ? true : pluginId === only;
    const needed =
      state.connections.some(
        (connection) =>
          inScope(connection.pluginId) &&
          !this.failedMoves.has(holderId(connection.pluginId, connection.id)) &&
          needsSettling(connectionHolder(connection), byId),
      ) ||
      Object.entries(state.agentRunner.pluginValues).some(
        ([pluginId, values]) =>
          inScope(pluginId) &&
          !this.failedMoves.has(holderId(pluginId, null)) &&
          needsSettling(
            {
              pluginId,
              connectionId: null,
              values,
              secrets: state.agentRunner.pluginSecrets[pluginId],
            },
            byId,
          ),
      );
    if (!needed) return;
    await this.mutate(async (current) => {
      const report = emptyVaultMigrationReport();
      const settled = await settleHolders(
        current.connections,
        current.agentRunner,
        {
          vault: this.vault,
          manifests: byId,
          skip: this.failedMoves,
          ...(only !== undefined ? { only } : {}),
        },
        report,
      );
      for (const id of report.failed) this.failedMoves.add(id);
      return {
        nextState: {
          ...current,
          connections: settled.connections.sort(compareConnections),
          agentRunner: {
            ...current.agentRunner,
            pluginValues: settled.pluginValues,
            pluginSecrets: settled.pluginSecrets,
          },
        },
        result: undefined,
        afterWrite: () => this.removeSealedEntries(report),
      };
    });
  }

  /**
   * A connection with the secrets the vault holds for it, as far as they can
   * be read, for a save that merges them or a plugin operation. Null when
   * the connection doesn't exist. `usedAt` records the read as a use.
   */
  async readConnectionSecrets(
    pluginId: string,
    connectionId: string,
    manifest: SecretManifest | undefined,
    options: { usedAt?: number } = {},
  ): Promise<(HolderSecrets & { connection: ConnectionWithSecrets }) | null> {
    const connection = await this.getConnection(pluginId, connectionId);
    if (!connection) return null;
    const secretsReadAt = options.usedAt ?? Date.now();
    const read = await readHolderSecrets(
      connectionHolder(connection),
      manifest,
      this.vault,
      options,
    );
    return {
      ...read,
      connection: { ...connection, config: read.values, secretsReadAt },
    };
  }

  /**
   * The connection with its secrets, decrypted for one broker request. Only
   * the broker calls this: plugin code never receives a secret. Null when it
   * doesn't exist. Throws `ConnectionPausedError` when a secret it needs
   * can't be read: the vault can't encrypt or read it, or it hasn't moved
   * into the vault yet. A connection without secrets always runs.
   */
  async connectionForBroker(
    pluginId: string,
    connectionId: string,
    manifest: SecretManifest,
  ): Promise<ConnectionWithSecrets | null> {
    await this.settleSecrets([manifest], pluginId);
    const read = await this.readConnectionSecrets(
      pluginId,
      connectionId,
      manifest,
      { usedAt: Date.now() },
    );
    if (!read) return null;
    if (read.pause) throw new ConnectionPausedError(read.pause, read.reason);
    return read.connection;
  }

  /**
   * The connection a plugin operation runs with: its editable settings and
   * none of its secrets, which only the broker reads. Null when it doesn't
   * exist. Throws `ConnectionPausedError` when a secret the connection needs
   * can't reach the broker, so the operation doesn't start.
   */
  async connectionForOperation(
    pluginId: string,
    connectionId: string,
    manifest: SecretManifest,
  ): Promise<OperationConnection | null> {
    await this.settleSecrets([manifest], pluginId);
    const connection = await this.getConnection(pluginId, connectionId);
    if (!connection) return null;
    const vault = await this.vaultView();
    const owner = { pluginId, connectionId };
    const { pause, reason } = decideSecretPause({
      needsVault:
        (connection.secrets?.fields.length ?? 0) > 0 ||
        connection.secrets?.sealed === true ||
        holderNeedsMove(connectionHolder(connection), manifest),
      status: vault.status,
      unreadable:
        secretFieldSummaries(owner, connection.secrets, vault).some(
          (field) => field.state === "unreadable",
        ) ||
        sealedSummary(owner, connection.secrets, vault)?.state === "unreadable",
      notMoved: holderNeedsMove(connectionHolder(connection), manifest),
      ...secretStatusPause(connection.secrets, manifest),
    });
    if (pause) throw new ConnectionPausedError(pause, reason);
    return {
      ...connection,
      secretsReadAt: Date.now(),
      config: editableFieldValues(
        redactionFields(manifest.connectionFields, connection.secrets)
          .connectionFields,
        connection.config,
      ),
    };
  }

  /** Deletes the sealed entries a settled pass split, once the state no longer needs them. */
  private async removeSealedEntries(report: VaultMigrationReport) {
    for (const selection of report.removeAfterSave) {
      // A sealed entry left behind is never read again and goes with its
      // connection or plugin.
      await this.vault?.remove(selection).catch(() => undefined);
    }
  }

  /**
   * `unavailable` lists installed packages the host cannot run. They show up
   * with their own name and version, and the reason.
   */
  async getPluginsOverview(
    plugins: PluginManifest[],
    unavailable: Array<{
      manifest: PluginManifest;
      reason: string;
    }> = [],
    /** What each runnable plugin reaches, by plugin ID. */
    accessViews: ReadonlyMap<string, PluginAccessView> = new Map(),
  ): Promise<PluginsOverview> {
    const state = await this.readState();
    const withOrigin = (plugin: PluginOverviewItem): PluginOverviewItem => {
      const origin = state.pluginOrigins[plugin.id];
      return origin ? { ...plugin, origin } : plugin;
    };
    const vault = await this.vaultView();
    const status = vault.status;
    const pluginMap = new Map<string, PluginOverviewItem>(
      plugins.map((plugin) => [plugin.id, withOrigin(plugin)] as const),
    );
    for (const { manifest, reason } of unavailable) {
      if (!pluginMap.has(manifest.id)) {
        pluginMap.set(
          manifest.id,
          withOrigin({ ...manifest, unavailableReason: reason }),
        );
      }
    }

    const missingPluginIds = new Set<string>();
    for (const connection of state.connections) {
      if (!pluginMap.has(connection.pluginId)) {
        missingPluginIds.add(connection.pluginId);
        pluginMap.set(
          connection.pluginId,
          createMissingPluginManifest(connection.pluginId),
        );
      }
    }

    // A missing plugin may still have agent task settings in the vault.
    for (const pluginId of Object.keys(state.agentRunner.pluginSecrets)) {
      if (!pluginMap.has(pluginId)) {
        missingPluginIds.add(pluginId);
        pluginMap.set(pluginId, createMissingPluginManifest(pluginId));
      }
    }

    const allPlugins = Array.from(pluginMap.values()).sort(
      comparePluginManifests,
    );
    const connectionGroups = allPlugins.map((plugin) => {
      const agentTaskSecrets = state.agentRunner.pluginSecrets[plugin.id];
      const agentOwner = { pluginId: plugin.id, connectionId: null };
      const agentTaskSecretFields = secretFieldSummaries(
        agentOwner,
        agentTaskSecrets,
        vault,
      );
      const agentTaskSealedConfig = sealedSummary(
        agentOwner,
        agentTaskSecrets,
        vault,
      );
      const connectionAccess = connectionAccessChoicesOf(plugin);
      const accessView = accessViews.get(plugin.id);
      const pendingAccess = accessView
        ? pendingAccessOf(state.pluginConsent, plugin, accessView)
        : undefined;
      const accessActivity = accessView
        ? pluginAccessActivitySchema.safeParse(
            accessActivityOf(this.brokerActivityIn(state, plugin.id).plugin),
          )
        : undefined;
      return {
        plugin,
        ...(accessView ? { access: accessView } : {}),
        ...(pendingAccess ? { pendingAccess } : {}),
        ...(accessActivity?.success && accessActivity.data
          ? { accessActivity: accessActivity.data }
          : {}),
        ...(connectionAccess.length > 0
          ? {
              connectionAccess: connectionAccess.map((choice) => ({
                id: choice.id,
                label: choice.label,
                ...(choice.description
                  ? { description: choice.description }
                  : {}),
                ...(choice.tokenScope ? { tokenScope: choice.tokenScope } : {}),
                always: choice.always,
                operations: [...choice.operations],
              })),
            }
          : {}),
        // As `isPluginEnabled`: a package that reaches more than the user
        // allowed is off, whatever the switch says.
        enabled:
          state.pluginsEnabled &&
          plugin.unavailableReason === undefined &&
          !state.disabledPluginIds.includes(plugin.id) &&
          !pendingAccess &&
          signingAllowsPlugin(state, plugin.id),
        inactiveCapabilities: switchableCapabilitySchema.options.filter(
          (capability) =>
            pluginHasCapability(plugin, capability) &&
            !capabilitySwitchedOn(state, plugin.id, capability),
        ),
        ...(plugin.capabilities.handoff
          ? {
              enabledHandoffTools: enabledHandoffToolsOf(
                plugin.capabilities.handoff.tools,
                state.handoffEnabledTools[plugin.id] ?? [],
              ),
            }
          : {}),
        ...(missingPluginIds.has(plugin.id) ? { missing: true } : {}),
        ...(isPluginApi4Manifest(plugin) && !missingPluginIds.has(plugin.id)
          ? {
              runtime: {
                declared: declaredRuntime(plugin),
                settings:
                  state.pluginRuntimeSettings[plugin.id] ??
                  DEFAULT_PLUGIN_RUNTIME_SETTINGS,
              },
            }
          : {}),
        ...(agentTaskSecretFields.length > 0 ? { agentTaskSecretFields } : {}),
        ...(agentTaskSealedConfig ? { agentTaskSealedConfig } : {}),
        connections: state.connections
          .filter((connection) => connection.pluginId === plugin.id)
          .map((connection) =>
            buildConnectionSummary(
              state,
              connection,
              plugin,
              !missingPluginIds.has(plugin.id),
              vault,
            ),
          ),
      };
    });

    return {
      vault: status,
      pluginsEnabled: state.pluginsEnabled,
      unsignedPluginsEnabled: state.unsignedPluginsEnabled,
      unsignedPluginProcessesEnabled: state.unsignedPluginProcessesEnabled,
      plugins: allPlugins,
      connectionGroups,
      totalPendingImportCount: connectionGroups.reduce(
        (sum, group) =>
          sum +
          group.connections.reduce(
            (groupSum, connection) => groupSum + connection.pendingImportCount,
            0,
          ),
        0,
      ),
      totalSelectedImportCount: connectionGroups.reduce(
        (sum, group) =>
          sum +
          group.connections.reduce(
            (groupSum, connection) => groupSum + connection.selectedImportCount,
            0,
          ),
        0,
      ),
    };
  }

  /**
   * Whether the plugin may run: it can run, the plugin system and the plugin
   * are on, and it reaches no more than the user allowed. The last holds
   * whatever wrote the switch, so a package changed under it, by an update
   * that stopped half way or a development directory, stays off until the
   * user allows it.
   */
  async isPluginEnabled(
    pluginId: string,
    runnable: RunnablePlugins,
  ): Promise<boolean> {
    const state = await this.readState();
    return (
      runnable.has(pluginId) &&
      state.pluginsEnabled &&
      !state.disabledPluginIds.includes(pluginId) &&
      !reachesMoreThanAllowed(
        state.pluginConsent,
        pluginId,
        runnable.get(pluginId),
      ) &&
      signingAllowsPlugin(state, pluginId)
    );
  }

  /**
   * Whether the user turned the plugin on and the package now reaches more
   * than they allowed: it stays off until they allow the new access.
   */
  async pluginNeedsConsent(
    pluginId: string,
    runnable: RunnablePlugins,
  ): Promise<boolean> {
    const state = await this.readState();
    return reachesMoreThanAllowed(
      state.pluginConsent,
      pluginId,
      runnable.get(pluginId),
    );
  }

  /** Whether the plugin is enabled and the capability is not turned off. */
  async isPluginCapabilityEnabled(
    pluginId: string,
    capability: SwitchableCapability,
    runnable: RunnablePlugins,
  ): Promise<boolean> {
    return (
      (await this.isPluginEnabled(pluginId, runnable)) &&
      capabilitySwitchedOn(await this.readState(), pluginId, capability)
    );
  }

  /** The switchable capabilities that are on, among those the plugin declares. */
  async listEnabledCapabilities(
    pluginId: string,
    declared: readonly SwitchableCapability[],
  ): Promise<SwitchableCapability[]> {
    const state = await this.readState();
    return declared.filter((capability) =>
      capabilitySwitchedOn(state, pluginId, capability),
    );
  }

  async getPluginSystemEnabled(): Promise<boolean> {
    return (await this.readState()).pluginsEnabled;
  }

  async setPluginSystemEnabled(enabled: boolean): Promise<void> {
    await this.mutate(async (state) => ({
      nextState: { ...state, pluginsEnabled: enabled },
      result: undefined,
    }));
  }

  async setUnsignedPluginProcessesEnabled(enabled: boolean): Promise<void> {
    await this.mutate(async (state) => ({
      nextState: { ...state, unsignedPluginProcessesEnabled: enabled },
      result: undefined,
    }));
  }

  async setPluginProcessAcceptance(
    pluginId: string,
    packageKey: string,
    accepted: boolean,
  ): Promise<void> {
    await this.mutate(async (state) => {
      const previous = this.processSettingsIn(state, pluginId) ?? {
        overrides: {},
        refusedCount: 0,
      };
      const { acceptance: _, ...settings } = previous;
      return {
        nextState: {
          ...state,
          pluginProcesses: {
            ...state.pluginProcesses,
            [pluginId]: {
              ...settings,
              ...(accepted ? { acceptance: packageKey } : {}),
            },
          },
        },
        result: undefined,
      };
    });
  }

  async getPluginProcessGate(
    pluginId: string,
    packageKey: string,
    development = false,
  ) {
    const state = await this.readState();
    const required =
      development || !isSignedPlugin({ origin: state.pluginOrigins[pluginId] });
    const acceptance = this.processSettingsIn(state, pluginId)?.acceptance;
    const accepted = acceptance === packageKey;
    return {
      required,
      accepted,
      packageKey,
      ...(required
        ? {
            reason: !state.unsignedPluginProcessesEnabled
              ? ("unsigned_processes_off" as const)
              : !accepted
                ? ("process_acceptance_required" as const)
                : undefined,
          }
        : {}),
    };
  }

  async getUnsignedPluginsEnabled(): Promise<boolean> {
    return (await this.readState()).unsignedPluginsEnabled;
  }

  async setUnsignedPluginsEnabled(enabled: boolean): Promise<void> {
    await this.mutate(async (state) => ({
      nextState: { ...state, unsignedPluginsEnabled: enabled },
      result: undefined,
    }));
  }

  /** Whether unsigned plugins are deactivated and this plugin is unsigned. */
  async pluginBlockedAsUnsigned(pluginId: string): Promise<boolean> {
    return !signingAllowsPlugin(await this.readState(), pluginId);
  }

  /** The plugins Ajour can't vouch for: no origin, or an unsigned one. */
  async listUnsignedPluginIds(pluginIds: readonly string[]): Promise<string[]> {
    const state = await this.readState();
    return pluginIds.filter((id) => state.pluginOrigins[id]?.signed !== true);
  }

  async getPluginOrigin(pluginId: string): Promise<PluginOrigin | undefined> {
    return (await this.readState()).pluginOrigins[pluginId];
  }

  async setPluginOrigin(pluginId: string, origin: PluginOrigin): Promise<void> {
    const parsed = pluginOriginSchema.parse(origin);
    await this.mutate(async (state) => {
      const previous = this.processSettingsIn(state, pluginId);
      const { acceptance: _, ...settings } = previous ?? {
        overrides: {},
        refusedCount: 0,
      };
      return {
        nextState: {
          ...state,
          pluginOrigins: { ...state.pluginOrigins, [pluginId]: parsed },
          pluginProcesses: {
            ...state.pluginProcesses,
            ...(previous
              ? {
                  [pluginId]: {
                    ...settings,
                    ...(previous.commandPolicy
                      ? {
                          commandPolicy: {
                            ...previous.commandPolicy,
                            approvals: [],
                            mode:
                              previous.commandPolicy.signed && !parsed.signed
                                ? "always-ask"
                                : previous.commandPolicy.mode,
                            signed: parsed.signed,
                          },
                        }
                      : {}),
                  },
                }
              : {}),
          },
        },
        result: undefined,
      };
    });
  }

  /** MCP settings for the Settings page. Revoked clients and token hashes stay out. */
  async getMcpSettings(): Promise<McpSettings> {
    const { mcp } = await this.readState();
    return {
      enabled: mcp.enabled,
      clients: mcp.clients
        .filter((client) => client.revokedAt === undefined)
        .map(({ id, name, createdAt, lastUsedAt }) => ({
          id,
          name,
          createdAt,
          ...(lastUsedAt === undefined ? {} : { lastUsedAt }),
        })),
    };
  }

  async setMcpEnabled(enabled: boolean): Promise<void> {
    await this.mutate((state) => ({
      nextState: { ...state, mcp: { ...state.mcp, enabled } },
      result: undefined,
    }));
  }

  async addMcpClient(client: StoredMcpClient): Promise<void> {
    await this.mutate((state) => ({
      nextState: {
        ...state,
        mcp: { ...state.mcp, clients: [...state.mcp.clients, client] },
      },
      result: undefined,
    }));
  }

  /** Revokes a client. False when no active client has the id. */
  async revokeMcpClient(clientId: string, at: number): Promise<boolean> {
    return this.mutate((state) => {
      const target = state.mcp.clients.find(
        (client) => client.id === clientId && client.revokedAt === undefined,
      );
      if (!target) return { nextState: state, result: false };
      return {
        nextState: {
          ...state,
          mcp: {
            ...state.mcp,
            clients: state.mcp.clients.map((client) =>
              client === target ? { ...client, revokedAt: at } : client,
            ),
          },
        },
        result: true,
      };
    });
  }

  /**
   * Binds a conversation's client to its pull request's new head (#778).
   * False when no active client bound to that pull request and agent has
   * the id. The agent never changes.
   */
  async rebindMcpClient(
    clientId: string,
    binding: McpClientPullRequestBinding,
  ): Promise<boolean> {
    return this.mutate((state) => {
      const target = state.mcp.clients.find(
        (client) =>
          client.id === clientId &&
          client.revokedAt === undefined &&
          client.pullRequest?.pullRequest === binding.pullRequest &&
          client.pullRequest.cli === binding.cli,
      );
      if (!target) return { nextState: state, result: false };
      return {
        nextState: {
          ...state,
          mcp: {
            ...state.mcp,
            clients: state.mcp.clients.map((client) =>
              client === target
                ? {
                    ...client,
                    pullRequest: {
                      pullRequest: binding.pullRequest,
                      head: binding.head,
                      cli: binding.cli,
                    },
                  }
                : client,
            ),
          },
        },
        result: true,
      };
    });
  }

  /** Finds a client by token hash, revoked or not. */
  async findMcpClientByTokenHash(
    tokenHash: string,
  ): Promise<StoredMcpClient | undefined> {
    return (await this.readState()).mcp.clients.find(
      (client) => client.tokenHash === tokenHash,
    );
  }

  async touchMcpClient(clientId: string, at: number): Promise<void> {
    const client = (await this.readState()).mcp.clients.find(
      (candidate) => candidate.id === clientId,
    );
    if (
      !client ||
      (client.lastUsedAt !== undefined &&
        at - client.lastUsedAt < MCP_LAST_USED_RESOLUTION_MS)
    ) {
      return;
    }
    await this.mutate((state) => ({
      nextState: {
        ...state,
        mcp: {
          ...state.mcp,
          clients: state.mcp.clients.map((candidate) =>
            candidate.id === clientId
              ? { ...candidate, lastUsedAt: at }
              : candidate,
          ),
        },
      },
      result: undefined,
    }));
  }

  async getAgentRunnerSettings(): Promise<AgentRunnerSettings> {
    return (await this.readState()).agentRunner.settings;
  }

  /** The repositories the user allowed Deck's asks for, oldest first (#791). */
  async getDeckConsents(): Promise<DeckAgentConsent[]> {
    return (await this.readState()).agentRunner.deckConsents;
  }

  /**
   * The consents as they are held now, without waiting: undefined before
   * the state is first read. A chat write checks them right before it is
   * made (#796).
   */
  deckConsentsNow(): DeckAgentConsent[] | undefined {
    return this.cache?.agentRunner.deckConsents;
  }

  /**
   * Records a repository's consent in place of the one it had. One for the
   * code alone keeps what the same agent's consent covered: an older page
   * asking again never takes the context back.
   */
  async addDeckConsent(consent: DeckAgentConsent): Promise<void> {
    await this.mutate((state) => {
      const kept = state.agentRunner.deckConsents.find(
        (entry) =>
          sameDeckRepository(entry, consent) && entry.cli === consent.cli,
      );
      const covers =
        kept && deckConsentCovers(kept.covers, consent.covers)
          ? kept.covers
          : consent.covers;
      return {
        nextState: {
          ...state,
          agentRunner: {
            ...state.agentRunner,
            deckConsents: [
              ...state.agentRunner.deckConsents.filter(
                (entry) => !sameDeckRepository(entry, consent),
              ),
              { ...consent, covers },
            ],
          },
        },
        result: undefined,
      };
    });
  }

  /** Takes a repository's consent back. False when it had none. */
  async revokeDeckConsent(
    repository: Pick<
      DeckAgentConsent,
      "pluginId" | "connectionId" | "repository"
    >,
  ): Promise<boolean> {
    return this.mutate((state) => {
      const kept = state.agentRunner.deckConsents.filter(
        (entry) => !sameDeckRepository(entry, repository),
      );
      return {
        nextState: {
          ...state,
          agentRunner: { ...state.agentRunner, deckConsents: kept },
        },
        result: kept.length !== state.agentRunner.deckConsents.length,
      };
    });
  }

  /** The local clone the user chose for each repository (#795). */
  async getDeckClones(): Promise<DeckClone[]> {
    return (await this.readState()).agentRunner.deckClones;
  }

  /** Keeps a repository's clone, replacing the one chosen before. */
  async saveDeckClone(clone: DeckClone): Promise<void> {
    await this.mutate((state) => ({
      nextState: {
        ...state,
        agentRunner: {
          ...state.agentRunner,
          deckClones: [
            ...state.agentRunner.deckClones.filter(
              (entry) => !sameDeckRepository(entry, clone),
            ),
            clone,
          ],
        },
      },
      result: undefined,
    }));
  }

  /** Forgets a repository's clone. False when it had none. */
  async forgetDeckClone(
    repository: Pick<DeckClone, "pluginId" | "connectionId" | "repository">,
  ): Promise<boolean> {
    return this.mutate((state) => {
      const kept = state.agentRunner.deckClones.filter(
        (entry) => !sameDeckRepository(entry, repository),
      );
      return {
        nextState: {
          ...state,
          agentRunner: { ...state.agentRunner, deckClones: kept },
        },
        result: kept.length !== state.agentRunner.deckClones.length,
      };
    });
  }

  async updateAgentRunnerSettings(
    patch: Partial<AgentRunnerSettings>,
  ): Promise<AgentRunnerSettings> {
    return await this.mutate((state) => {
      const settings = agentRunnerSettingsSchema.parse({
        ...state.agentRunner.settings,
        ...patch,
      });
      return {
        nextState: {
          ...state,
          agentRunner: { ...state.agentRunner, settings },
        },
        result: settings,
      };
    });
  }

  async getHandoffTemplates(
    pluginId: string,
  ): Promise<HandoffTemplates | undefined> {
    if (UNSAFE_KEYS.has(pluginId)) return undefined;
    return structuredClone((await this.readState()).handoffTemplates[pluginId]);
  }
  async setHandoffTemplates(
    pluginId: string,
    templates: HandoffTemplates,
  ): Promise<void> {
    if (UNSAFE_KEYS.has(pluginId)) throw new Error("Invalid plugin id.");
    const parsed = handoffTemplatesSchema.parse(templates);
    await this.mutate((state) => ({
      nextState: {
        ...state,
        handoffTemplates: { ...state.handoffTemplates, [pluginId]: parsed },
      },
      result: undefined,
    }));
  }
  /**
   * The connection each of a plugin's handoff tools hands off through, as
   * its settings picked it. A deleted connection is no longer listed.
   */
  async getHandoffToolConnections(
    pluginId: string,
  ): Promise<HandoffToolConnections> {
    if (UNSAFE_KEYS.has(pluginId)) return {};
    return structuredClone(
      (await this.readState()).handoffToolConnections[pluginId] ?? {},
    );
  }
  /** Saves the tools' picks. Each must be one of the plugin's connections. */
  async setHandoffToolConnections(
    pluginId: string,
    picks: HandoffToolConnections,
  ): Promise<void> {
    if (UNSAFE_KEYS.has(pluginId)) throw new Error("Invalid plugin id.");
    const parsed = handoffToolConnectionsSchema.parse(picks);
    if (Object.keys(parsed).some((toolId) => UNSAFE_KEYS.has(toolId)))
      throw new Error("Invalid tool id.");
    await this.mutate((state) => {
      for (const connectionId of Object.values(parsed))
        if (
          !state.connections.some(
            (connection) =>
              connection.pluginId === pluginId &&
              connection.id === connectionId,
          )
        )
          throw new Error("This connection no longer exists.");
      return {
        nextState: {
          ...state,
          handoffToolConnections: {
            ...state.handoffToolConnections,
            [pluginId]: parsed,
          },
        },
        result: undefined,
      };
    });
  }
  /**
   * The settings a tool's starts in a repository folder use (#819), as a
   * start that succeeded with them left them. Empty for none.
   */
  async getHandoffFolderSettings(
    pluginId: string,
    toolId: string,
    folderId: string,
  ): Promise<HandoffFolderSettings> {
    if ([pluginId, toolId, folderId].some((key) => UNSAFE_KEYS.has(key)))
      return {};
    return structuredClone(
      (await this.readState()).handoffFolderSettings[pluginId]?.[toolId]?.[
        folderId
      ] ?? {},
    );
  }
  /** Keeps `settings` for the tool's starts in the folder, over what it had. */
  async rememberHandoffFolderSettings(
    pluginId: string,
    toolId: string,
    folderId: string,
    settings: HandoffFolderSettings,
  ): Promise<void> {
    if ([pluginId, toolId, folderId].some((key) => UNSAFE_KEYS.has(key)))
      throw new Error("Invalid handoff folder.");
    await this.mutate((state) => {
      const tools = state.handoffFolderSettings[pluginId] ?? {};
      const folders = tools[toolId] ?? {};
      const merged = handoffFolderSettingsSchema.parse({
        ...folders[folderId],
        ...settings,
      });
      return {
        nextState: {
          ...state,
          handoffFolderSettings: {
            ...state.handoffFolderSettings,
            [pluginId]: {
              ...tools,
              [toolId]: { ...folders, [folderId]: merged },
            },
          },
        },
        result: undefined,
      };
    });
  }
  /**
   * The ids of the plugin's handoff tools the user turned on on this
   * device, in the order they were turned on. Every other tool is off.
   */
  async getEnabledHandoffTools(pluginId: string): Promise<string[]> {
    if (UNSAFE_KEYS.has(pluginId)) return [];
    return [...((await this.readState()).handoffEnabledTools[pluginId] ?? [])];
  }
  /**
   * Turns every handoff tool of the plugin off. A fresh install calls it:
   * the version 13 migration may have turned on tools for a plugin that was
   * uninstalled before the upgrade, since an uninstall keeps its handoffs.
   */
  async clearHandoffToolSwitches(pluginId: string): Promise<void> {
    if (UNSAFE_KEYS.has(pluginId)) return;
    await this.mutate((state) => {
      const { [pluginId]: _, ...rest } = state.handoffEnabledTools;
      return {
        nextState: { ...state, handoffEnabledTools: rest },
        result: undefined,
      };
    });
  }
  /**
   * Turns one of the plugin's handoff tools on or off, and returns the
   * tools now on. The caller checks the tool is in the plugin's manifest.
   */
  async setHandoffToolEnabled(
    pluginId: string,
    toolId: string,
    enabled: boolean,
  ): Promise<string[]> {
    if (UNSAFE_KEYS.has(pluginId)) throw new Error("Invalid plugin id.");
    if (!handoffToolIdSchema.safeParse(toolId).success)
      throw new Error("Invalid tool id.");
    return this.mutate((state) => {
      const current = state.handoffEnabledTools[pluginId] ?? [];
      const next = enabled
        ? current.includes(toolId)
          ? current
          : [...current, toolId]
        : current.filter((id) => id !== toolId);
      return {
        nextState: {
          ...state,
          handoffEnabledTools: {
            ...state.handoffEnabledTools,
            [pluginId]: next,
          },
        },
        result: [...next],
      };
    });
  }
  /**
   * The agent task settings the user filled in for a plugin, or none, with
   * the secrets the vault holds as far as they can be read. With the
   * plugin's `manifest`, a secret still in plain text, waiting to move into
   * the vault, is left out, as an unreadable one is.
   */
  async getAgentTaskValues(
    pluginId: string,
    manifest?: SecretManifest,
  ): Promise<PluginFieldValues> {
    const read = await this.readAgentTaskSecrets(pluginId, manifest);
    // Whatever the pause says, a secret still in plain text never reaches a run.
    return manifest && holderNeedsMove(read.holder, manifest)
      ? nonSecretValues(read.holder, manifest, read.values)
      : read.values;
  }

  /** The plugin's agent task settings with their secrets, and what the vault holds. */
  async readAgentTaskSecrets(
    pluginId: string,
    manifest?: SecretManifest,
  ): Promise<HolderSecrets & { holder: SecretHolder }> {
    if (UNSAFE_KEYS.has(pluginId)) {
      const holder = { pluginId, connectionId: null, values: {} };
      return { holder, values: {}, unreadable: [] };
    }
    const holder = this.agentTaskHolder(await this.readState(), pluginId);
    return {
      holder,
      ...(await readHolderSecrets(holder, manifest, this.vault)),
    };
  }

  /**
   * Saves a plugin's agent task settings. With `save`, the values marked
   * secret go to the vault, as a connection's do (see `upsertConnection`).
   */
  async setAgentTaskValues(
    pluginId: string,
    values: PluginFieldValues,
    save?: SecretSaveFields,
  ): Promise<void> {
    if (UNSAFE_KEYS.has(pluginId)) return;
    await this.mutate(async (state) => {
      const holder = this.agentTaskHolder(state, pluginId);
      const split = save
        ? await this.writeSecretsOfSave(holder, save, values)
        : undefined;
      const pluginValues: StoredAgentRunnerState["pluginValues"] =
        Object.create(null);
      Object.assign(pluginValues, state.agentRunner.pluginValues);
      pluginValues[pluginId] = safeValues(split?.values ?? values);
      const pluginSecrets: StoredAgentRunnerState["pluginSecrets"] =
        Object.create(null);
      Object.assign(pluginSecrets, state.agentRunner.pluginSecrets);
      if (split) pluginSecrets[pluginId] = split.secrets;
      return {
        nextState: {
          ...state,
          agentRunner: { ...state.agentRunner, pluginValues, pluginSecrets },
        },
        result: undefined,
        afterWrite: () => this.removeAfterSave(holder, split),
      };
    });
  }

  private agentTaskHolder(state: AppApiState, pluginId: string): SecretHolder {
    return {
      pluginId,
      connectionId: null,
      values: state.agentRunner.pluginValues[pluginId] ?? {},
      secrets: state.agentRunner.pluginSecrets[pluginId],
    };
  }

  /**
   * Splits a save between the state and the vault, and writes the vault's
   * part: the new or changed secrets, and the removal of those the save
   * dropped. Throws `VaultUnavailableError` when a secret can't be
   * encrypted, before the state changes. A sealed entry is removed only
   * after the state is saved (`removeAfterSave`).
   */
  private async writeSecretsOfSave(
    holder: SecretHolder,
    save: SecretSaveFields,
    values: PluginFieldValues,
  ): Promise<SplitSave> {
    const previous = await readHolderSecrets(holder, undefined, this.vault);
    // The dates held now, so a date the form repeats isn't a change.
    const held =
      this.vault && save.secretExpiry
        ? await this.vault.list()
        : ([] as SecretEntryInfo[]);
    const currentExpiry: Record<string, number | undefined> = {};
    for (const entry of held) {
      if (
        entry.pluginId === holder.pluginId &&
        entry.connectionId === holder.connectionId &&
        entry.fieldId !== null
      ) {
        currentExpiry[entry.fieldId] = entry.expiresAt;
      }
    }
    const split = splitSave(
      holder,
      save.fields,
      values,
      previous,
      save.removeSecrets,
      {
        replaced: save.replacedSecrets,
        expiry: save.secretExpiry,
        currentExpiry,
      },
    );
    if (split.writes.length > 0) {
      if (!this.vault) throw new VaultUnavailableError(NO_VAULT_REASON);
      await this.vault.write(split.writes);
    }
    if (split.expiryUpdates.length > 0 && this.vault) {
      await this.vault.setExpiry(
        split.expiryUpdates.map(({ fieldId, expiresAt }) => ({
          pluginId: holder.pluginId,
          connectionId: holder.connectionId,
          fieldId,
          expiresAt,
        })),
      );
    }
    const fieldIds = split.removals.filter(
      (fieldId): fieldId is string => fieldId !== null,
    );
    if (fieldIds.length > 0 && this.vault) {
      await this.vault.remove({
        pluginId: holder.pluginId,
        connectionId: holder.connectionId,
        fieldIds,
      });
    }
    return split;
  }

  private async removeAfterSave(holder: SecretHolder, split?: SplitSave) {
    if (!split?.removals.includes(null) || !this.vault) return;
    // The save stands either way. A sealed entry left behind is never read
    // again, and goes with its connection or plugin.
    await this.vault
      .remove({
        pluginId: holder.pluginId,
        connectionId: holder.connectionId,
        fieldIds: [null],
      })
      .catch(() => undefined);
  }

  /** What the user allowed of the plugin, when they turned it on. */
  async getPluginConsent(pluginId: string): Promise<PluginConsent | undefined> {
    const { pluginConsent } = await this.readState();
    return Object.hasOwn(pluginConsent, pluginId)
      ? pluginConsent[pluginId]
      : undefined;
  }

  /** Records what the user allowed: the version and what it reaches. */
  async recordPluginConsent(
    pluginId: string,
    consent: PluginConsent,
  ): Promise<void> {
    await this.mutate(async (state) => ({
      nextState: {
        ...state,
        pluginConsent: { ...state.pluginConsent, [pluginId]: consent },
      },
      result: undefined,
    }));
  }

  /** Whether the user left the plugin on, whatever the plugin system's own switch says. */
  async isPluginSwitchedOn(pluginId: string): Promise<boolean> {
    return !(await this.readState()).disabledPluginIds.includes(pluginId);
  }

  async setPluginEnabled(pluginId: string, enabled: boolean): Promise<void> {
    await this.mutate(async (state) => {
      const disabledPluginIds = enabled
        ? state.disabledPluginIds.filter((candidate) => candidate !== pluginId)
        : Array.from(new Set([...state.disabledPluginIds, pluginId])).sort();

      return {
        nextState: {
          ...state,
          disabledPluginIds,
        },
        result: undefined,
      };
    });
  }

  /** User executable overrides and process activity for Access review. */
  private processSettingsIn(state: AppApiState, pluginId: string) {
    return Object.hasOwn(state.pluginProcesses, pluginId)
      ? state.pluginProcesses[pluginId]
      : undefined;
  }
  private commandPolicyIn(
    state: AppApiState,
    pluginId: string,
    identity: string,
    development: boolean,
  ): CommandPolicy {
    const signed =
      !development && state.pluginOrigins[pluginId]?.signed === true;
    const saved = this.processSettingsIn(state, pluginId)?.commandPolicy;
    return {
      identity,
      signed,
      mode:
        saved?.signed === true && !signed
          ? "always-ask"
          : (saved?.mode ?? (signed ? "auto" : "always-ask")),
      approvals:
        saved?.identity === identity && saved.signed === signed
          ? saved.approvals
          : [],
    };
  }
  async commandPolicy(
    pluginId: string,
    identity: string,
    development: boolean,
  ): Promise<CommandPolicy> {
    const state = await this.readState();
    const saved = this.processSettingsIn(state, pluginId)?.commandPolicy;
    const policy = this.commandPolicyIn(state, pluginId, identity, development);
    if (!saved || saved.identity !== identity || saved.signed !== policy.signed)
      return this.changeCommandPolicy(
        pluginId,
        identity,
        development,
        (current) => current,
      );
    return policy;
  }
  /** Serialize user changes and remembered approvals with package invalidation. */
  async changeCommandPolicy(
    pluginId: string,
    identity: string,
    development: boolean,
    change: (current: CommandPolicy) => CommandPolicy,
    expected?: CommandPolicy,
  ): Promise<CommandPolicy> {
    return this.mutate((state) => {
      const saved = this.processSettingsIn(state, pluginId)?.commandPolicy;
      if (
        expected &&
        (!saved ||
          saved.identity !== expected.identity ||
          saved.signed !== expected.signed ||
          identity !== expected.identity)
      )
        return { nextState: state, result: saved ?? expected };
      const policy = commandPolicySchema.parse(
        change(this.commandPolicyIn(state, pluginId, identity, development)),
      );
      return {
        nextState: {
          ...state,
          pluginProcesses: {
            ...state.pluginProcesses,
            [pluginId]: {
              ...(this.processSettingsIn(state, pluginId) ?? {
                overrides: {},
                refusedCount: 0,
              }),
              commandPolicy: policy,
            },
          },
        },
        result: policy,
      };
    });
  }

  async saveCommandPolicy(
    pluginId: string,
    policy: CommandPolicy,
  ): Promise<void> {
    const parsed = commandPolicySchema.parse(policy);
    await this.mutate(async (state) => ({
      nextState: {
        ...state,
        pluginProcesses: {
          ...state.pluginProcesses,
          [pluginId]: {
            ...(this.processSettingsIn(state, pluginId) ?? {
              overrides: {},
              refusedCount: 0,
            }),
            commandPolicy: parsed,
          },
        },
      },
      result: undefined,
    }));
  }
  async getPluginProcessSettings(pluginId: string) {
    const saved = this.processSettingsIn(await this.readState(), pluginId) ?? {
      overrides: {},
      refusedCount: 0,
    };
    const delta = this.processActivityPending.get(pluginId);
    return delta
      ? {
          ...saved,
          refusedCount: saved.refusedCount + delta.refusedCount,
          ...(delta.lastRunAt !== undefined
            ? { lastRunAt: Math.max(saved.lastRunAt ?? 0, delta.lastRunAt) }
            : {}),
        }
      : saved;
  }
  async setPluginProcessOverride(
    pluginId: string,
    executable: string,
    override: string | null,
  ) {
    await this.mutate(async (state) => {
      const previous = this.processSettingsIn(state, pluginId) ?? {
        overrides: {},
        refusedCount: 0,
      };
      const overrides = { ...previous.overrides };
      if (override === null) delete overrides[executable];
      else overrides[executable] = override;
      return {
        nextState: {
          ...state,
          pluginProcesses: {
            ...state.pluginProcesses,
            [pluginId]: { ...previous, overrides },
          },
        },
        result: undefined,
      };
    });
  }
  recordPluginProcess(
    pluginId: string,
    at: number,
    refused: boolean,
    started = !refused,
  ): void {
    const previous = this.processActivityPending.get(pluginId) ?? {
      refusedCount: 0,
    };
    this.processActivityPending.set(pluginId, {
      refusedCount: previous.refusedCount + Number(refused),
      ...(started || previous.lastRunAt !== undefined
        ? { lastRunAt: Math.max(started ? at : 0, previous.lastRunAt ?? 0) }
        : {}),
    });
    if (this.brokerActivityTimer) return;
    this.brokerActivityTimer = setTimeout(() => {
      this.brokerActivityTimer = undefined;
      this.flushBrokerActivity().catch(() => this.retryBrokerActivityFlush());
    }, this.brokerActivityWindowMs);
    this.brokerActivityTimer.unref?.();
  }
  /** The plugin's Advanced section: Start and Memory ceiling. */
  async getPluginRuntimeSettings(
    pluginId: string,
  ): Promise<PluginRuntimeSettings> {
    return (
      (await this.readState()).pluginRuntimeSettings[pluginId] ??
      DEFAULT_PLUGIN_RUNTIME_SETTINGS
    );
  }

  async setPluginRuntimeSettings(
    pluginId: string,
    settings: PluginRuntimeSettings,
  ): Promise<void> {
    await this.mutate(async (state) => {
      const { [pluginId]: _previous, ...others } = state.pluginRuntimeSettings;
      return {
        nextState: {
          ...state,
          pluginRuntimeSettings: isDefaultRuntimeSettings(settings)
            ? others
            : { ...others, [pluginId]: settings },
        },
        result: undefined,
      };
    });
  }

  async setPluginCapabilityEnabled(
    pluginId: string,
    capability: SwitchableCapability,
    enabled: boolean,
  ): Promise<void> {
    await this.mutate(async (state) => ({
      nextState: capabilityStartsOff(capability)
        ? {
            ...state,
            enabledCapabilities: withCapabilityChoice(
              state.enabledCapabilities,
              pluginId,
              capability,
              enabled,
            ),
          }
        : {
            ...state,
            disabledCapabilities: withCapabilityChoice(
              state.disabledCapabilities,
              pluginId,
              capability,
              !enabled,
            ),
          },
      result: undefined,
    }));
  }

  /**
   * Keeps the plugin's connections meaning what their user chose when an
   * update adds a capability. Auto sync described the plugin's only
   * capability; once it has both, auto sync imports backlog items. Adding
   * backlog items moves that choice to pull requests and lets backlog items
   * stage for review. Adding pull requests starts their own sync at
   * `pullRequestAutoSyncDefault`, the default of a new connection.
   */
  async adoptAddedCapability(
    pluginId: string,
    added: SwitchableCapability,
    pullRequestAutoSyncDefault: boolean,
  ): Promise<void> {
    // A calendar has no automatic sync of its own to keep, a team always
    // syncs on the interval, and a time sync runs while its switch is on.
    if (added === "calendar" || added === "team" || added === "timeSync") {
      return;
    }
    await this.mutate(async (state) => ({
      nextState: {
        ...state,
        connections: state.connections.map((connection) =>
          connection.pluginId !== pluginId
            ? connection
            : added === "connector"
              ? {
                  ...connection,
                  autoSync: false,
                  pullRequestAutoSync:
                    connection.pullRequestAutoSync ?? connection.autoSync,
                }
              : {
                  ...connection,
                  pullRequestAutoSync:
                    connection.pullRequestAutoSync ??
                    pullRequestAutoSyncDefault,
                },
        ),
      },
      result: undefined,
    }));
  }

  /**
   * Deletes what a plugin's uninstall takes: its connections and their
   * vault entries, its agent task settings, staged items and statuses.
   * Deactivating a plugin keeps all of them. Throws
   * `VaultUnavailableError`, and changes nothing, when the vault can't drop
   * the plugin's entries: the state would then forget secrets the vault
   * still holds.
   */
  async removePluginData(pluginId: string): Promise<void> {
    await this.mutate(async (state) => {
      await this.vault?.remove({ pluginId });
      // The broker's records the window gathered for it go too, and those a
      // flush in flight took before this ran must not bring it back.
      this.brokerActivityRemovals.set(
        pluginId,
        (this.brokerActivityRemovals.get(pluginId) ?? 0) + 1,
      );
      this.processActivityPending.delete(pluginId);
      for (const [key, delta] of this.brokerActivityPending) {
        if (delta.pluginId === pluginId) this.brokerActivityPending.delete(key);
      }
      return this.withoutPluginData(state, pluginId);
    });
  }

  private withoutPluginData(state: AppApiState, pluginId: string) {
    return {
      nextState: {
        ...state,
        connections: state.connections.filter(
          (connection) => connection.pluginId !== pluginId,
        ),
        stagedImports: state.stagedImports.filter(
          (item) => item.source !== pluginId,
        ),
        dismissedImportKeys: state.dismissedImportKeys.filter(
          (key) => !key.startsWith(`${pluginId}:`),
        ),
        connectorBacklogStatuses: state.connectorBacklogStatuses.filter(
          (status) => status.source !== pluginId,
        ),
        disabledPluginIds: state.disabledPluginIds.filter(
          (candidate) => candidate !== pluginId,
        ),
        disabledCapabilities: Object.fromEntries(
          Object.entries(state.disabledCapabilities).filter(
            ([candidate]) => candidate !== pluginId,
          ),
        ),
        enabledCapabilities: Object.fromEntries(
          Object.entries(state.enabledCapabilities).filter(
            ([candidate]) => candidate !== pluginId,
          ),
        ),
        handoffTemplates: Object.fromEntries(
          Object.entries(state.handoffTemplates).filter(
            ([id]) => id !== pluginId,
          ),
        ),
        handoffToolConnections: Object.fromEntries(
          Object.entries(state.handoffToolConnections).filter(
            ([id]) => id !== pluginId,
          ),
        ),
        handoffEnabledTools: Object.fromEntries(
          Object.entries(state.handoffEnabledTools).filter(
            ([id]) => id !== pluginId,
          ),
        ),
        handoffFolderSettings: Object.fromEntries(
          Object.entries(state.handoffFolderSettings).filter(
            ([id]) => id !== pluginId,
          ),
        ),
        handoffThreadDismissals: state.handoffThreadDismissals.filter(
          (dismissal) => dismissal.pluginId !== pluginId,
        ),
        pluginOrigins: Object.fromEntries(
          Object.entries(state.pluginOrigins).filter(
            ([candidate]) => candidate !== pluginId,
          ),
        ),
        pluginProcesses: Object.fromEntries(
          Object.entries(state.pluginProcesses).filter(
            ([id]) => id !== pluginId,
          ),
        ),
        pluginBrokerActivity: Object.fromEntries(
          Object.entries(state.pluginBrokerActivity).filter(
            ([candidate]) => candidate !== pluginId,
          ),
        ),
        pluginRuntimeSettings: Object.fromEntries(
          Object.entries(state.pluginRuntimeSettings).filter(
            ([candidate]) => candidate !== pluginId,
          ),
        ),
        pluginConsent: Object.fromEntries(
          Object.entries(state.pluginConsent).filter(
            ([candidate]) => candidate !== pluginId,
          ),
        ),
        agentRunner: {
          ...state.agentRunner,
          pluginValues: Object.fromEntries(
            Object.entries(state.agentRunner.pluginValues).filter(
              ([candidate]) => candidate !== pluginId,
            ),
          ),
          pluginSecrets: Object.fromEntries(
            Object.entries(state.agentRunner.pluginSecrets).filter(
              ([candidate]) => candidate !== pluginId,
            ),
          ),
        },
      } satisfies AppApiState,
      result: undefined,
    };
  }

  async listBacklogSourceStatuses() {
    const state = await this.readState();
    return {
      items: state.connectorBacklogStatuses,
    };
  }

  async listConnections(pluginId?: string): Promise<StoredConnection[]> {
    const state = await this.readState();
    return pluginId
      ? state.connections.filter(
          (connection) => connection.pluginId === pluginId,
        )
      : state.connections;
  }

  async getConnection(
    pluginId: string,
    connectionId: string,
  ): Promise<StoredConnection | null> {
    const state = await this.readState();
    return (
      state.connections.find(
        (connection) =>
          connection.pluginId === pluginId && connection.id === connectionId,
      ) ?? null
    );
  }

  async upsertConnection(
    pluginId: string,
    input: {
      id?: string;
      label: string;
      tenantLabel: string;
      autoSync: boolean;
      autoSyncIntervalMinutes: number;
      /** Undefined keeps the saved value. */
      pullRequestAutoSync?: boolean;
      /** Undefined keeps the saved value. */
      agentAccess?: AgentAccess;
      /** Undefined keeps the saved value. */
      allowLossyConversion?: boolean;
      /** Undefined keeps the saved value. */
      sendNotes?: boolean;
      /** Undefined keeps the saved value. */
      onPremises?: boolean;
      /**
       * The access choices turned on, from Ajour's own form. Undefined keeps
       * the saved ones, and a new connection reads only.
       */
      access?: string[];
      config: PluginFieldValues;
      configSummary: PluginSummaryValues;
    },
    save?: SecretSaveFields,
  ): Promise<StoredConnection> {
    return this.mutate(async (state) => {
      const connectionId = input.id ?? `${pluginId}_${randomUUID()}`;
      const existing = state.connections.find(
        (connection) =>
          connection.pluginId === pluginId && connection.id === connectionId,
      );
      // With the plugin's fields, `config` holds the secrets too: the vault
      // gets them, and the state file which fields it holds.
      const holder: SecretHolder = existing
        ? connectionHolder(existing)
        : { pluginId, connectionId, values: {} };
      const split = save
        ? await this.writeSecretsOfSave(holder, save, input.config)
        : undefined;

      const nextConnection: StoredConnection = {
        id: connectionId,
        pluginId,
        label: input.label,
        tenantLabel: input.tenantLabel,
        autoSync: input.autoSync,
        autoSyncIntervalMinutes: input.autoSyncIntervalMinutes,
        ...((input.pullRequestAutoSync ?? existing?.pullRequestAutoSync) !==
        undefined
          ? {
              pullRequestAutoSync:
                input.pullRequestAutoSync ?? existing?.pullRequestAutoSync,
            }
          : {}),
        ...((input.agentAccess ?? existing?.agentAccess)
          ? { agentAccess: input.agentAccess ?? existing?.agentAccess }
          : {}),
        ...((input.allowLossyConversion ?? existing?.allowLossyConversion)
          ? { allowLossyConversion: true }
          : {}),
        ...((input.sendNotes ?? existing?.sendNotes)
          ? { sendNotes: true }
          : {}),
        ...((input.onPremises ?? existing?.onPremises)
          ? { onPremises: true }
          : {}),
        ...((input.access ?? existing?.access)
          ? { access: normalizeAccess(input.access ?? existing?.access) }
          : {}),
        ...(existing?.brokerActivity
          ? { brokerActivity: existing.brokerActivity }
          : {}),
        config: split?.values ?? input.config,
        ...((split?.secrets ?? existing?.secrets)
          ? { secrets: split?.secrets ?? existing?.secrets }
          : {}),
        configSummary: input.configSummary,
        connectedAt: existing?.connectedAt ?? Date.now(),
        lastSyncAt: existing?.lastSyncAt,
        backlogLastSyncAt: existing?.backlogLastSyncAt,
        backlogLastFullSyncAt: existing?.backlogLastFullSyncAt,
        backlogTrackerWatermark: existing?.backlogTrackerWatermark,
        backlogRateLimitedAt: existing?.backlogRateLimitedAt,
        backlogRetryAfterAt: existing?.backlogRetryAfterAt,
        ...(existing?.backlogViewerAssignee
          ? { backlogViewerAssignee: existing.backlogViewerAssignee }
          : {}),
        backlogLastErrorAt: existing?.backlogLastErrorAt,
        backlogFailureCount: existing?.backlogFailureCount,
        backlogLastErrorTrigger: existing?.backlogLastErrorTrigger,
        backlogLastError: existing?.backlogLastError,
        lastError: undefined,
        lastErrorAt: undefined,
      };

      const nextState: AppApiState = {
        ...state,
        connections: [
          ...state.connections.filter(
            (connection) =>
              !(
                connection.pluginId === pluginId &&
                connection.id === connectionId
              ),
          ),
          nextConnection,
        ].sort(compareConnections),
        stagedImports: state.stagedImports
          .map((item) =>
            item.connectionId === connectionId
              ? {
                  ...item,
                  connectionLabel: nextConnection.label,
                  tenantLabel: nextConnection.tenantLabel,
                }
              : item,
          )
          .sort(compareImports),
      };
      const saveKey = connectionSaveKey(pluginId, connectionId);
      this.connectionSaves.set(
        saveKey,
        (this.connectionSaves.get(saveKey) ?? 0) + 1,
      );

      return {
        nextState,
        result: nextConnection,
        afterWrite: () => this.removeAfterSave(holder, split),
      };
    });
  }

  /**
   * How many times the connection was saved this launch. A sync reads it
   * before it runs the plugin and gives it back to
   * `recordProjectSourceSync`, which keeps nothing if it moved.
   */
  connectionSaveCount(pluginId: string, connectionId: string): number {
    return (
      this.connectionSaves.get(connectionSaveKey(pluginId, connectionId)) ?? 0
    );
  }

  /**
   * Deletes a connection with its staged items and statuses, and its vault
   * entries first. When the vault can't drop them it throws
   * `VaultUnavailableError` and keeps the connection, since the state would
   * otherwise forget secrets the vault still holds. If the state then can't
   * be saved, the secrets are gone and the connection stays, to be entered
   * again. A pending dismissal of its items can no longer be undone, since Undo
   * would bring back items for a connection that is gone.
   */
  async deleteConnection(
    pluginId: string,
    connectionId: string,
  ): Promise<boolean> {
    const deleted = await this.mutate(async (state) => {
      const exists = state.connections.some(
        (connection) =>
          connection.pluginId === pluginId && connection.id === connectionId,
      );
      if (!exists) {
        return {
          nextState: state,
          result: false,
        };
      }
      await this.vault?.remove({ pluginId, connectionId });

      const nextState: AppApiState = {
        ...state,
        connections: state.connections.filter(
          (connection) =>
            !(
              connection.pluginId === pluginId && connection.id === connectionId
            ),
        ),
        stagedImports: state.stagedImports.filter(
          (item) => item.connectionId !== connectionId,
        ),
        connectorBacklogStatuses: state.connectorBacklogStatuses.filter(
          (status) =>
            !(
              status.source === pluginId && status.connectionId === connectionId
            ),
        ),
        // A tool that picked it has none until its settings pick another.
        // Its handoffs keep the id, so a refresh pauses them with a reason.
        handoffToolConnections: Object.fromEntries(
          Object.entries(state.handoffToolConnections).map(([id, picks]) => [
            id,
            id === pluginId
              ? Object.fromEntries(
                  Object.entries(picks).filter(
                    ([, picked]) => picked !== connectionId,
                  ),
                )
              : picks,
          ]),
        ),
      };

      return {
        nextState,
        result: true,
      };
    });

    if (
      deleted &&
      this.lastDismissal?.items.some(
        (item) =>
          item.source === pluginId && item.connectionId === connectionId,
      )
    ) {
      this.lastDismissal = undefined;
    }
    return deleted;
  }

  async upsertBacklogSourceStatuses(
    inputs: BacklogSourceStatusInput[],
    timestamp = Date.now(),
  ) {
    return this.mutate(async (state) => {
      if (inputs.length === 0) {
        return {
          nextState: state,
          result: state.connectorBacklogStatuses,
        };
      }

      const nextStatuses = [...state.connectorBacklogStatuses];

      for (const input of inputs) {
        const label = input.label.trim();
        const key = normalizeSourceStatusKey(label);
        if (!label || !key) {
          continue;
        }

        const existingIndex = nextStatuses.findIndex(
          (status) =>
            status.source === input.source &&
            status.connectionId === input.connectionId &&
            status.key === key,
        );
        const nextStatus = {
          source: input.source,
          connectionId: input.connectionId,
          connectionLabel: input.connectionLabel,
          tenantLabel: input.tenantLabel,
          key,
          label,
          lastSeenAt: timestamp,
        } satisfies BacklogSourceStatus;

        if (existingIndex >= 0) {
          nextStatuses[existingIndex] = nextStatus;
          continue;
        }

        nextStatuses.push(nextStatus);
      }

      nextStatuses.sort(compareBacklogStatuses);

      return {
        nextState: {
          ...state,
          connectorBacklogStatuses: nextStatuses,
        },
        result: nextStatuses,
      };
    });
  }

  /**
   * Records a sync that succeeded. A backlog one also says whether it was a
   * full sync or a changed-since check, and when it met a rate limit: a
   * full sync without one clears the connection's rate limit (#1073).
   */
  async recordConnectionSyncSuccess(
    pluginId: string,
    connectionId: string,
    timestamp: number,
    backlog = false,
    /**
     * A backlog sync is full or a changed-since check (#1073). A check moves
     * only the backlog's own time: pull requests and teams keep their clock.
     * A full sync counts from `startedAt`, and keeps a rate limit met since.
     * Its `trackerWatermark` replaces the last one, absent included.
     * `viewerAssignee`, the user as an assignee from a plugin that assigns
     * (#1079), replaces the last one; absent, the last one stays.
     */
    backlogSync: {
      full: boolean;
      startedAt?: number;
      trackerWatermark?: number;
      viewerAssignee?: BacklogPerson;
    } = { full: true },
  ): Promise<StoredConnection> {
    return this.mutate(async (state) => {
      const connection = state.connections.find(
        (candidate) =>
          candidate.pluginId === pluginId && candidate.id === connectionId,
      );
      if (!connection) {
        throw new Error(`Plugin connection "${connectionId}" not found.`);
      }

      const nextConnection = {
        ...connection,
        lastSyncAt:
          backlog && !backlogSync.full ? connection.lastSyncAt : timestamp,
        ...(backlog
          ? {
              backlogLastSyncAt: timestamp,
              ...(backlogSync.full
                ? fullBacklogSync(
                    connection,
                    backlogSync.startedAt ?? timestamp,
                    backlogSync.trackerWatermark,
                  )
                : {}),
              ...(backlogSync.viewerAssignee
                ? { backlogViewerAssignee: backlogSync.viewerAssignee }
                : {}),
              backlogLastErrorAt: undefined,
              backlogFailureCount: undefined,
              backlogLastErrorTrigger: undefined,
              backlogLastError: undefined,
            }
          : {}),
        lastError: undefined,
        lastErrorAt: undefined,
      };
      const nextState = this.replaceConnection(state, nextConnection);

      return {
        nextState,
        result: nextConnection,
      };
    });
  }

  /**
   * Records a project source sync that succeeded: the connection synced
   * now, with `cursor` to send next time, or none when the plugin gave none.
   * `savesAtStart` is `connectionSaveCount` from before the plugin ran. When
   * the connection was saved since, the answer may come from the settings it
   * had before, so this keeps nothing and returns `undefined`.
   */
  async recordProjectSourceSync(
    pluginId: string,
    connectionId: string,
    cursor: ProjectSourceCursor | undefined,
    timestamp: number,
    savesAtStart: number,
  ): Promise<StoredConnection | undefined> {
    return this.mutate(async (state) => {
      const connection = state.connections.find(
        (candidate) =>
          candidate.pluginId === pluginId && candidate.id === connectionId,
      );
      if (!connection) {
        throw new Error(`Plugin connection "${connectionId}" not found.`);
      }
      if (this.connectionSaveCount(pluginId, connectionId) !== savesAtStart) {
        return { nextState: state, result: undefined };
      }
      const { projectSourceCursor: _previous, ...rest } = connection;
      const nextConnection: StoredConnection = {
        ...rest,
        ...(cursor ? { projectSourceCursor: cursor } : {}),
        lastSyncAt: timestamp,
        lastError: undefined,
        lastErrorAt: undefined,
      };
      return {
        nextState: this.replaceConnection(state, nextConnection),
        result: nextConnection,
      };
    });
  }

  /**
   * Records that a backlog sync met a rate limit at `at`, so the connection
   * keeps to its interval until a full sync succeeds without one (#1073),
   * and when it said the service takes requests again, if it said so.
   */
  async recordBacklogRateLimit(
    pluginId: string,
    connectionId: string,
    at: number,
    retryAfterAt?: number,
  ): Promise<void> {
    await this.mutate(async (state) => {
      const connection = state.connections.find(
        (candidate) =>
          candidate.pluginId === pluginId && candidate.id === connectionId,
      );
      if (!connection) return { nextState: state, result: undefined };
      return {
        nextState: this.replaceConnection(state, {
          ...connection,
          backlogRateLimitedAt: Math.max(
            connection.backlogRateLimitedAt ?? 0,
            at,
          ),
          ...(retryAfterAt !== undefined
            ? {
                backlogRetryAfterAt: Math.max(
                  connection.backlogRetryAfterAt ?? 0,
                  retryAfterAt,
                ),
              }
            : {}),
        }),
        result: undefined,
      };
    });
  }

  async recordConnectionError(
    pluginId: string,
    connectionId: string,
    message: string,
    backlog: false | "manual" | "auto" = false,
  ): Promise<StoredConnection> {
    return this.mutate(async (state) => {
      const connection = state.connections.find(
        (candidate) =>
          candidate.pluginId === pluginId && candidate.id === connectionId,
      );
      if (!connection) {
        throw new Error(`Plugin connection "${connectionId}" not found.`);
      }

      const nextConnection = {
        ...connection,
        lastError: boundConnectionError(message),
        lastErrorAt: Date.now(),
        ...(backlog
          ? {
              backlogLastErrorAt: Date.now(),
              backlogFailureCount: (connection.backlogFailureCount ?? 0) + 1,
              backlogLastErrorTrigger: backlog,
              backlogLastError: boundConnectionError(message),
            }
          : {}),
      };
      const nextState = this.replaceConnection(state, nextConnection);

      return {
        nextState,
        result: nextConnection,
      };
    });
  }

  /**
   * Records one broker request of the plugin for Access review: its time,
   * and whether the policy blocked it (`blocked`), on the plugin and on its
   * connection when the request named a saved one. `blocked_direct` is a
   * way out the sandbox closed (#390): it never reached the broker, so it
   * is counted apart and is not a request. The records gather in memory,
   * and the state file is written once per window at most: the first record
   * after a quiet window at once, the rest when the window ends, and all of
   * them on `flushBrokerActivity`, which the API calls as it stops.
   */
  async recordBrokerActivity(
    pluginId: string,
    connectionId: string | undefined,
    kind: BrokerActivityKind,
    at: number,
  ): Promise<void> {
    const gather = (recordConnectionId: string | undefined) => {
      const key = `${pluginId}\u0000${recordConnectionId ?? ""}`;
      const delta = this.brokerActivityPending.get(key) ?? {
        pluginId,
        ...(recordConnectionId ? { connectionId: recordConnectionId } : {}),
        lastRequestAt: 0,
        blocked: 0,
        directBlocked: 0,
      };
      if (kind === "blocked_direct") {
        delta.directBlocked += 1;
        delta.lastDirectBlockedAt = Math.max(
          delta.lastDirectBlockedAt ?? 0,
          at,
        );
      } else {
        delta.lastRequestAt = Math.max(delta.lastRequestAt, at);
      }
      if (kind === "blocked") {
        delta.blocked += 1;
        delta.lastBlockedAt = Math.max(delta.lastBlockedAt ?? 0, at);
      }
      this.brokerActivityPending.set(key, delta);
    };
    gather(undefined);
    if (connectionId) gather(connectionId);
    if (this.brokerActivityTimer) return;
    const wait =
      this.brokerActivityWrittenAt + this.brokerActivityWindowMs - Date.now();
    if (wait <= 0) {
      await this.flushBrokerActivity().catch(() =>
        this.retryBrokerActivityFlush(),
      );
      return;
    }
    this.brokerActivityTimer = setTimeout(() => {
      this.brokerActivityTimer = undefined;
      // Access review's records never fail anything; a failed write keeps
      // them and tries again.
      this.flushBrokerActivity().catch(() => this.retryBrokerActivityFlush());
    }, wait);
    this.brokerActivityTimer.unref?.();
  }

  /**
   * After a failed write (a file briefly locked on Windows, say), writes the
   * kept records again one window later, so they don't wait for the next
   * request to be saved.
   */
  private retryBrokerActivityFlush(): void {
    if (
      this.brokerActivityTimer ||
      (this.brokerActivityPending.size === 0 &&
        this.processActivityPending.size === 0)
    )
      return;
    this.brokerActivityTimer = setTimeout(
      () => {
        this.brokerActivityTimer = undefined;
        this.flushBrokerActivity().catch(() => this.retryBrokerActivityFlush());
      },
      Math.max(this.brokerActivityWindowMs, 1_000),
    );
    this.brokerActivityTimer.unref?.();
  }

  /**
   * Writes the broker's records gathered so far, if any. The API calls it as
   * it stops, so a quit loses none.
   */
  flushBrokerActivity(): Promise<void> {
    if (this.brokerActivityFlush) return this.brokerActivityFlush;
    this.brokerActivityFlush = (async () => {
      try {
        do {
          await this.flushBrokerActivityBatch();
        } while (
          this.brokerActivityPending.size ||
          this.processActivityPending.size
        );
      } finally {
        this.brokerActivityFlush = undefined;
      }
    })();
    return this.brokerActivityFlush;
  }

  private async flushBrokerActivityBatch(): Promise<void> {
    clearTimeout(this.brokerActivityTimer);
    this.brokerActivityTimer = undefined;
    if (
      this.brokerActivityPending.size === 0 &&
      this.processActivityPending.size === 0
    )
      return;
    const processDeltas = [...this.processActivityPending.entries()];
    this.processActivityPending.clear();
    const removals = new Map(this.brokerActivityRemovals);
    const removedSince = (pluginId: string) =>
      (this.brokerActivityRemovals.get(pluginId) ?? 0) !==
      (removals.get(pluginId) ?? 0);
    const deltas = [...this.brokerActivityPending.entries()];
    this.brokerActivityPending.clear();
    this.brokerActivityWrittenAt = Date.now();
    try {
      await this.mutate(async (current) => {
        const pluginProcesses = { ...current.pluginProcesses };
        for (const [id, delta] of processDeltas) {
          if (removedSince(id)) continue;
          const saved = (Object.hasOwn(pluginProcesses, id)
            ? pluginProcesses[id]
            : undefined) ?? {
            overrides: {},
            refusedCount: 0,
          };
          pluginProcesses[id] = {
            ...saved,
            refusedCount: saved.refusedCount + delta.refusedCount,
            ...(delta.lastRunAt !== undefined
              ? { lastRunAt: Math.max(saved.lastRunAt ?? 0, delta.lastRunAt) }
              : {}),
          };
        }
        const pluginBrokerActivity = { ...current.pluginBrokerActivity };
        const connections = [...current.connections];
        for (const [, delta] of deltas) {
          // A plugin removed since the records were taken keeps none.
          if (removedSince(delta.pluginId)) continue;
          if (delta.connectionId === undefined) {
            pluginBrokerActivity[delta.pluginId] = withBrokerActivity(
              Object.hasOwn(pluginBrokerActivity, delta.pluginId)
                ? pluginBrokerActivity[delta.pluginId]
                : undefined,
              delta,
            );
            continue;
          }
          // A connection deleted since keeps no record.
          const index = connections.findIndex(
            (candidate) =>
              candidate.pluginId === delta.pluginId &&
              candidate.id === delta.connectionId,
          );
          if (index === -1) continue;
          connections[index] = {
            ...connections[index]!,
            brokerActivity: withBrokerActivity(
              connections[index]!.brokerActivity,
              delta,
            ),
          };
        }
        return {
          nextState: {
            ...current,
            connections,
            pluginBrokerActivity,
            pluginProcesses,
          },
          result: undefined,
        };
      });
    } catch (error) {
      for (const [id, delta] of processDeltas) {
        if (removedSince(id)) continue;
        const since = this.processActivityPending.get(id);
        this.processActivityPending.set(id, {
          refusedCount: delta.refusedCount + (since?.refusedCount ?? 0),
          ...(delta.lastRunAt !== undefined || since?.lastRunAt !== undefined
            ? {
                lastRunAt: Math.max(
                  delta.lastRunAt ?? 0,
                  since?.lastRunAt ?? 0,
                ),
              }
            : {}),
        });
      }
      // Kept for the next write, merged with what came since.
      for (const [key, delta] of deltas) {
        if (removedSince(delta.pluginId)) continue;
        const since = this.brokerActivityPending.get(key);
        this.brokerActivityPending.set(
          key,
          since
            ? {
                ...delta,
                lastRequestAt: Math.max(
                  delta.lastRequestAt,
                  since.lastRequestAt,
                ),
                blocked: delta.blocked + since.blocked,
                lastBlockedAt: Math.max(
                  delta.lastBlockedAt ?? 0,
                  since.lastBlockedAt ?? 0,
                ),
              }
            : delta,
        );
      }
      throw error;
    }
  }

  /**
   * What the broker recorded for the plugin and each of its connections,
   * with what the current window gathered.
   */
  async brokerActivity(pluginId: string): Promise<{
    plugin?: BrokerActivityRecord;
    connections: Record<string, BrokerActivityRecord>;
  }> {
    return this.brokerActivityIn(await this.readState(), pluginId);
  }

  private brokerActivityIn(
    state: AppApiState,
    pluginId: string,
  ): {
    plugin?: BrokerActivityRecord;
    connections: Record<string, BrokerActivityRecord>;
  } {
    let plugin = Object.hasOwn(state.pluginBrokerActivity, pluginId)
      ? state.pluginBrokerActivity[pluginId]
      : undefined;
    const connections = new Map(
      state.connections
        .filter((connection) => connection.pluginId === pluginId)
        .map((connection) => [connection.id, connection.brokerActivity]),
    );
    for (const delta of this.brokerActivityPending.values()) {
      if (delta.pluginId !== pluginId) continue;
      if (delta.connectionId === undefined) {
        plugin = withBrokerActivity(plugin, delta);
      } else if (connections.has(delta.connectionId)) {
        connections.set(
          delta.connectionId,
          withBrokerActivity(connections.get(delta.connectionId), delta),
        );
      }
    }
    return {
      ...(plugin ? { plugin } : {}),
      connections: Object.fromEntries(
        [...connections].filter(
          (entry): entry is [string, BrokerActivityRecord] =>
            entry[1] !== undefined,
        ),
      ),
    };
  }

  async stageImportItems(
    items: BacklogImportCandidateInput[],
  ): Promise<StageImportItemsResult> {
    return this.mutate(async (state) => {
      const dismissedKeys = new Set(state.dismissedImportKeys);
      const stagedByKey = new Map(
        state.stagedImports.map((item) => [importKey(item), item] as const),
      );

      let queuedCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;

      // A context parent an older plugin sends never stages (#369).
      for (const item of items.filter((item) => !isSentAsContextParent(item))) {
        const key = importKey(item);
        const pushedAt = item.pushedAt ?? Date.now();

        const existing = stagedByKey.get(key);
        if (existing) {
          const merged = toImportCandidate(
            { ...existing, ...item },
            { id: existing.id, selected: existing.selected, pushedAt },
          );
          if (!Object.hasOwn(item, "assignee")) delete merged.assignee;
          if (!Object.hasOwn(item, "otherAssignees")) {
            delete merged.otherAssignees;
          }
          if (!Object.hasOwn(item, "labels")) delete merged.labels;
          stagedByKey.set(key, merged);
          updatedCount += 1;
          continue;
        }

        if (dismissedKeys.has(key)) {
          skippedCount += 1;
          continue;
        }

        stagedByKey.set(
          key,
          toImportCandidate(item, {
            id: `connector_${randomUUID()}`,
            selected: item.selected ?? true,
            pushedAt,
          }),
        );
        queuedCount += 1;
      }

      return {
        nextState: {
          ...state,
          stagedImports: Array.from(stagedByKey.values()).sort(compareImports),
        },
        result: { queuedCount, updatedCount, skippedCount },
      };
    });
  }

  /**
   * Removes staged items from review, with their staged subitems, and keeps
   * their keys so later syncs skip them. Returns a token for
   * `restoreDismissedImports` when anything was dismissed.
   */
  async dismissImports(
    ids: string[],
  ): Promise<{ dismissedCount: number; undoToken?: string }> {
    const dismissal = await this.mutate<ImportDismissal | undefined>(
      async (state) => {
        const idSet = new Set(ids);
        const itemsById = new Map(
          state.stagedImports.map((item) => [item.id, item] as const),
        );
        // Subitems within the item's own source and connection.
        const childrenByParentKey = new Map<string, BacklogImportCandidate[]>();

        for (const item of state.stagedImports) {
          const parentKey = parentSourceIdentityKey(item);
          if (!parentKey) {
            continue;
          }

          const siblings = childrenByParentKey.get(parentKey) ?? [];
          siblings.push(item);
          childrenByParentKey.set(parentKey, siblings);
        }

        const dismissedIds = new Set<string>();
        const queue = [...idSet];
        while (queue.length > 0) {
          const nextId = queue.shift();
          if (!nextId || dismissedIds.has(nextId)) {
            continue;
          }

          const item = itemsById.get(nextId);
          if (!item) {
            continue;
          }

          dismissedIds.add(nextId);

          const childItems = childrenByParentKey.get(importKey(item)) ?? [];
          for (const child of childItems) {
            if (!dismissedIds.has(child.id)) {
              queue.push(child.id);
            }
          }
        }

        if (dismissedIds.size === 0) {
          return {
            nextState: state,
            result: undefined,
          };
        }

        const dismissedImportKeys = new Set(state.dismissedImportKeys);
        const items: BacklogImportCandidate[] = [];
        const addedKeys: string[] = [];
        for (const item of state.stagedImports) {
          if (dismissedIds.has(item.id)) {
            items.push(item);
            const key = importKey(item);
            if (!dismissedImportKeys.has(key)) {
              dismissedImportKeys.add(key);
              addedKeys.push(key);
            }
          }
        }

        return {
          nextState: {
            ...state,
            stagedImports: state.stagedImports.filter(
              (item) => !dismissedIds.has(item.id),
            ),
            dismissedImportKeys: Array.from(dismissedImportKeys),
          },
          result: { token: `dismissal_${randomUUID()}`, items, addedKeys },
        };
      },
    );

    if (!dismissal) {
      return { dismissedCount: 0 };
    }

    this.lastDismissal = dismissal;
    return {
      dismissedCount: dismissal.items.length,
      undoToken: dismissal.token,
    };
  }

  /**
   * Undoes the dismissal that returned `token`, if it is still the last one.
   * The items return to the review queue as they were. `stale` means one of
   * them was staged again or its dismissal was cleared since, and nothing
   * changes. `expired` also covers a dismissal whose connection was deleted.
   */
  async restoreDismissedImports(
    token: string,
  ): Promise<"restored" | "stale" | "expired"> {
    const dismissal = this.lastDismissal;
    if (dismissal?.token !== token) {
      return "expired";
    }
    this.lastDismissal = undefined;

    return this.mutate((state) => {
      const dismissedKeys = new Set(state.dismissedImportKeys);
      const stagedKeys = new Set(state.stagedImports.map(importKey));
      const unchanged = dismissal.items.every(
        (item) =>
          dismissedKeys.has(importKey(item)) &&
          !stagedKeys.has(importKey(item)),
      );
      if (!unchanged) {
        return { nextState: state, result: "stale" as const };
      }

      const addedKeys = new Set(dismissal.addedKeys);
      return {
        nextState: {
          ...state,
          stagedImports: [...state.stagedImports, ...dismissal.items].sort(
            compareImports,
          ),
          dismissedImportKeys: state.dismissedImportKeys.filter(
            (key) => !addedKeys.has(key),
          ),
        },
        result: "restored" as const,
      };
    });
  }

  async listStagedImports() {
    const state = await this.readState();
    const items = state.stagedImports.sort(compareImports);

    return {
      items,
      totalCount: items.length,
      selectedCount: items.filter((item) => item.selected).length,
    };
  }

  async updateImportSelection(
    ids: string[],
    selected: boolean,
  ): Promise<number> {
    return this.mutate(async (state) => {
      const idSet = new Set(ids);
      let updatedCount = 0;

      const nextItems = state.stagedImports.map((item) => {
        if (!idSet.has(item.id) || item.selected === selected) {
          return item;
        }

        updatedCount += 1;
        return {
          ...item,
          selected,
        };
      });

      return {
        nextState: {
          ...state,
          stagedImports: nextItems.sort(compareImports),
        },
        result: updatedCount,
      };
    });
  }

  /**
   * Takes the selected items out of review for the web to import: only
   * those, never their parent (ADR 0037). With `ids`, those items instead,
   * selected or not, and the selection stays as it is (#1171).
   */
  async commitSelectedImports(
    ids?: readonly string[],
  ): Promise<BacklogImportCandidate[]> {
    const named = ids ? new Set(ids) : undefined;
    return this.mutate(async (state) => {
      const committedItems = state.stagedImports
        .filter((item) => (named ? named.has(item.id) : item.selected))
        .sort(compareImports);
      if (committedItems.length === 0) {
        return {
          nextState: state,
          result: [],
        };
      }
      const committedIds = new Set(committedItems.map((item) => item.id));

      return {
        nextState: {
          ...state,
          stagedImports: state.stagedImports.filter(
            (item) => !committedIds.has(item.id),
          ),
        },
        result: committedItems,
      };
    });
  }

  private replaceConnection(
    state: AppApiState,
    connection: StoredConnection,
  ): AppApiState {
    return {
      ...state,
      connections: [
        ...state.connections.filter(
          (candidate) =>
            !(
              candidate.pluginId === connection.pluginId &&
              candidate.id === connection.id
            ),
        ),
        connection,
      ].sort(compareConnections),
    };
  }

  private async readState(): Promise<AppApiState> {
    if (this.cache) {
      return this.cache;
    }

    // Every first reader shares one load, so a load that finishes late can
    // never replace state a mutation saved meanwhile.
    this.loading ??= this.loadState().finally(() => {
      this.loading = undefined;
    });
    const loaded = await this.loading;
    this.stateLoaded();
    return this.cache ?? loaded;
  }

  /**
   * Resolves once the state is first loaded, by whichever request needs it
   * first, without loading it: a task at start that reads it then leaves
   * the load, and its `storage.load` event, to that request.
   */
  whenStateLoaded(): Promise<void> {
    return this.loaded;
  }

  /**
   * Reads and migrates the state file, in its own `storage.load` event. A
   * file that isn't JSON fails every read until it is fixed, and its event
   * says it is unreadable.
   */
  private async loadState(): Promise<AppApiState> {
    const unit = this.events?.start("storage.load", {
      kind: "lifecycle",
      trigger: "system",
      // Shared by every first reader, so never folded into one of them.
      detached: true,
    });
    try {
      // They hold the state, secrets in plain text before the vault, and
      // nothing reads them.
      const orphans = await removeOrphanedTempFiles(this.statePath);
      if (orphans.undeletable > 0) {
        unit?.set({
          storage: { orphans_undeletable_count: orphans.undeletable },
        });
      }
      if (this.vault) {
        const opened = await this.vault.open();
        unit?.set({
          vault: {
            state: opened.status.state,
            entry_count: opened.entryCount,
            ...(opened.undeletableOrphans > 0
              ? { orphans_undeletable_count: opened.undeletableOrphans }
              : {}),
          },
        });
      } else {
        unit?.set({ vault: { state: "none" } });
      }
      let state: AppApiState;
      let migration: VaultMigrationReport | undefined;
      if (existsSync(this.statePath)) {
        const text = await readFile(this.statePath, "utf8");
        unit?.set({
          storage: { found: true, bytes: Buffer.byteLength(text) },
        });
        const read = await readStateFile(text, async () => ({
          vault: this.vault,
          manifests: await this.manifestsForMigration(),
          reportVaultMigration: (report) => {
            migration = report;
          },
        }));
        if (!read) {
          // The parser's and the migration's errors quote the file, so
          // neither the event nor the request that read it gets them.
          const unreadable = unreadableStateError();
          unit
            ?.set({ storage: { unreadable: true } })
            .fail(unreadable, { reason: "unreadable" });
          throw unreadable;
        }
        unit?.set({ storage: { version_from: read.versionFrom } });
        state = read.state;
      } else {
        unit?.set({ storage: { found: false } });
        state = createDefaultState();
      }
      unit?.set({ storage: { version_to: state.version } });
      if (migration) {
        for (const id of migration.failed) this.failedMoves.add(id);
        unit?.set({
          vault_migration: {
            moved_count: migration.moved,
            pending_count: migration.pending,
          },
        });
      }
      if (this.cache) return this.cache;
      // A conversation's client lives only as long as its conversation, and
      // no conversation outlives the API that loads this file, so one in it
      // is a crash's leftover. Saved with the next write.
      state = withLeftoverConversationClientsRevoked(state, Date.now());
      if (migration && migration.moved > 0) {
        // Only once the vault holds each secret, read back, does the state
        // file lose its plain text. When this save fails, the plain text
        // stays on disk and the next launch moves it again.
        try {
          await this.writeState(state);
          unit?.set({ vault_migration: { saved: true } });
          await this.removeSealedEntries(migration);
        } catch {
          unit?.set({ vault_migration: { saved: false } });
          this.cache = state;
        }
      }
      this.cache ??= state;
      return this.cache;
    } catch (error) {
      if (unit?.outcome === undefined) unit?.fail(withoutContent(error));
      throw error;
    } finally {
      unit?.end();
    }
  }

  /**
   * Saves the state whole or not at all (`atomic-file.ts`). Only once the
   * file holds the new state does this storage read it from memory.
   */
  private async writeState(state: AppApiState) {
    const saved = {
      ...state,
      stagedImports: state.stagedImports.map(withPreviousReleaseFields),
    };
    await writeFileAtomically(
      this.statePath,
      `${JSON.stringify(saved, null, 2)}\n`,
    );
    this.cache = state;
  }

  /**
   * The installed plugins' manifests for the vault step, or undefined when
   * they can't be listed: the step then moves nothing rather than take a
   * plugin it can't list for a missing one.
   */
  private async manifestsForMigration(): Promise<
    ReadonlyMap<string, SecretManifest> | undefined
  > {
    if (!this.listManifests) return undefined;
    try {
      const manifests = await this.listManifests();
      return new Map(manifests.map((manifest) => [manifest.id, manifest]));
    } catch {
      return undefined;
    }
  }

  /**
   * Runs `mutator` on the current state and saves what it returns, one
   * mutation at a time. `afterWrite` runs once the state is saved, for vault
   * entries the old state still needed.
   */
  private mutate<T>(
    mutator: (
      state: AppApiState,
    ) => Promise<MutationResult<T>> | MutationResult<T>,
  ): Promise<T> {
    const operation = this.mutationQueue.then(async () => {
      const current = await this.readState();
      const { nextState, result, afterWrite } = await mutator(current);
      await this.writeState(nextState);
      await afterWrite?.();
      return result;
    });

    this.mutationQueue = operation.catch(() => undefined);
    return operation;
  }
}

export type { StoredConnection };
