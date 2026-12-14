import {
  isHttpsUrl,
  startHandoffRequestSchema,
  startHandoffResultSchema,
  detectToolsResultSchema,
  readHandoffStatesRequestSchema,
  readHandoffStatesResultSchema,
  listThreadsRequestSchema,
  listThreadsResultSchema,
  closeThreadRequestSchema,
  closeThreadResultSchema,
  type CloseThreadRequest,
  type ListThreadsRequest,
  type StartHandoffRequest,
  type ReadHandoffStatesRequest,
} from "../../../packages/shared/handoffs.ts";
import type {
  ProcessBrokerPort,
  OperationProcessBroker,
} from "./broker-port.ts";
import path from "node:path";
import { pluginProcessPackageKey } from "./plugin-package.ts";
import {
  PluginOperationRefused,
  PluginOperationLifetime,
  type PluginCancelReason,
} from "./plugin-operation-lifetime.ts";
import {
  pluginMethodArguments,
  type PluginMethod,
  type ProjectDataShapeMethod,
} from "./plugin-methods.ts";
import type {
  PluginLifecycle,
  PluginRuntime,
  ReadyPlugin,
} from "./plugin-runtime.ts";
import { PluginStopBudget } from "./plugin-stop-budget.ts";
import type { BacklogSpecTrees } from "../../../packages/shared/process-profiles.ts";
import { HANDOFF_NEEDS_CONNECTION } from "./handoffs.ts";
import {
  DEFAULT_PLUGIN_RUNTIME_SETTINGS,
  effectiveMemoryCeilingMb,
  effectiveStartMode,
  type PluginRuntimeSettings,
  type PluginStopCause,
  type PluginSuspension,
} from "../../../packages/shared/plugin-lifecycle.ts";
import { DesktopRequiredPluginRuntime } from "./plugin-runtime.ts";
import {
  CALENDAR_EVENTS,
  CODE_HOST_EVENTS,
  COMMENT_EVENTS,
  type PluginOperationEventName,
} from "./operation-events.ts";
import type { ApiEvents } from "./events.ts";
import {
  connectionSecretValues,
  editableValues,
  type SecretConnectionFields,
} from "./connection-credentials.ts";
import { randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import {
  connectionAccessOn,
  isPluginApi4Manifest,
  pluginApi4ConnectionSchema,
  type PluginApi4Connection,
  type PluginApi4Manifest,
} from "../../../packages/shared/plugin-api-4.ts";
import {
  CredentialBroker,
  type BrokerConnection,
  type CredentialBrokerPort,
  type OperationBroker,
} from "./credential-broker.ts";
import {
  pluginFieldValuesSchema,
  backlogPluginSyncResultSchema,
  pluginValidationResultSchema,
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
  backlogSyncWorkItemSchema,
  pluginValidationContextSchema,
  type PluginFieldValues,
  type PluginManifest,
  type PluginSandboxStatus,
  type BacklogPluginSyncResult,
  type PluginValidationResult,
  type BacklogItemTypesRequest,
  type BacklogItemTypesResult,
  type BacklogSettleStatesRequest,
  type BacklogSettleStatesResult,
  type BacklogSettleWriteRequest,
  type BacklogSettleWriteResult,
  type BacklogSearchAssigneesRequest,
  type BacklogSearchAssigneesResult,
  type BacklogReadDescriptionRequest,
  type BacklogReadDescriptionResult,
  type BacklogWriteDescriptionRequest,
  type BacklogWriteDescriptionResult,
  type BacklogSyncWorkItem,
  type PluginValidationContext,
  type SwitchableCapability,
  teamCreateResultSchema,
  type TeamCreateResult,
} from "../../../packages/shared/plugins.ts";
import {
  teamCreateRequestSchema,
  teamSyncRequestSchema,
  teamSyncResultSchema,
  type TeamCreateRequest,
  type TeamSyncRequest,
  type TeamSyncResult,
} from "../../../packages/shared/team-sync.ts";
import {
  parseProjectSourceSyncResult,
  projectSourceSyncRequestSchema,
  type ProjectSourceSyncRequest,
  type ProjectSourceSyncResult,
} from "../../../packages/shared/project-source.ts";
import {
  isUnchangedTimeSyncAnswer,
  parseTimeSyncAnswer,
  timeSyncRequestSchema,
  type TimeSyncAnswer,
  type TimeSyncRequest,
} from "../../../packages/shared/time-sync.ts";
import { SubmissionQueue } from "./submission-queue.ts";
import {
  codeHostOperations,
  type CodeHostOperation,
  type CodeHostOperationRequest,
  type CodeHostOperationResult,
} from "../../../packages/shared/code-host.ts";
import {
  calendarOperations,
  type CalendarOperation,
  type CalendarOperationRequest,
  type CalendarOperationResult,
} from "../../../packages/shared/calendar.ts";
import {
  backlogCommentOperations,
  type BacklogCommentOperation,
  type BacklogCommentOperationRequest,
  type BacklogCommentOperationResult,
} from "../../../packages/shared/backlog-comments.ts";
import {
  backlogItemActivityRequestSchema,
  backlogItemActivityResultSchema,
  type BacklogItemActivityRequest,
  type BacklogItemActivityResult,
} from "../../../packages/shared/backlog-activity.ts";
import {
  backlogCreateItemRequestSchema,
  backlogCreateItemResultSchema,
  type BacklogCreateItemRequest,
  type BacklogCreateItemResult,
} from "../../../packages/shared/backlog-create.ts";
import { z } from "zod";
import type {
  PluginAccessSummary,
  PluginAccessView,
} from "../../../packages/shared/plugin-access-schemas.ts";
import {
  discoverInstalledPlugins,
  installPluginArchive,
  reconcilePluginInstallRoot,
  readAgentTaskPromptFile,
  readPlugin,
  uninstallPluginPackage,
  type InstalledPlugin,
  type ResolvedPlugin,
  type UnavailablePlugin,
} from "./plugin-package.ts";

interface PluginHostOptions {
  installedPluginDirectory: string;
  developmentPluginDirectories?: string[];
  bundledPluginArchives?: string[];
  allowDevelopmentPlugins?: boolean;
  requestTimeoutMs?: number;
  /** Desktop supplies the sandboxed renderer runtime. Standalone runs nothing. */
  runtime?: PluginRuntime;
  /**
   * Runs once the operation is registered and before its worker starts, and
   * throws to refuse it. Deactivation saves its state and then cancels the
   * registered operations, so an operation either sees the new state here or
   * is cancelled. `reaches` is what the package about to run reaches. A
   * saved connection's operation names it, so its access is checked the
   * same way: a save that turns a choice off cancels the operations it
   * gates.
   */
  operationGate?: (
    pluginId: string,
    method: PluginMethod | ProjectDataShapeMethod,
    reaches: PluginAccessSummary,
    connectionId?: string,
    /** The manifest of the package that runs it. */
    manifest?: PluginManifest,
    /** The operation's request, for a choice that depends on it. */
    request?: unknown,
  ) => Promise<void>;
  /** Where each worker run's `plugin_operation` event goes. Nowhere by default. */
  events?: ApiEvents;
  /**
   * The broker an API 4 plugin's requests go through. Without one, every
   * request is refused, as outside the desktop app.
   */
  broker?: CredentialBrokerPort;
  processBroker?: ProcessBrokerPort;
  processOrigin?: (
    pluginId: string,
  ) => Promise<{ signed: boolean; installedAt: string } | undefined>;
  /**
   * Whether an API 4 plugin is on, and its Advanced section: what its
   * renderer's start reads, and which plugins stay "Always ready".
   */
  pluginState?: (
    pluginId: string,
    runnable: ReadonlyMap<string, PluginAccessSummary | undefined>,
  ) => Promise<{ on: boolean; settings: PluginRuntimeSettings }>;
  /** The crash budget's clock. Tests move it. */
  now?: () => number;
  /**
   * The secret values of a saved connection, read from the vault, to scrub
   * a plugin's error in the operation's event. Called only at that moment,
   * and the values are dropped after: the plugin and the operation's record
   * never hold them. The broker scrubs what a service sends back; this is
   * the host's own layer, for a plugin that has a secret and echoes it.
   */
  secretValues?: (
    pluginId: string,
    connectionId: string,
    manifest: PluginManifest,
  ) => Promise<readonly string[]>;
  /**
   * How many operations another host runs from this host's packages, such as
   * the data shape host's. A package change waits for them as for its own,
   * so no folder is replaced under a run.
   */
  outsideOperations?: () => number;
}

/** What a suspended plugin's calls fail with, at once. */
export function suspendedMessage(pluginId: string) {
  return `Plugin "${pluginId}" keeps stopping, so Ajour turned it off. Turn it back on from its page in Settings.`;
}

/**
 * What a connection being validated before it is saved holds besides its
 * config, for an API 4 plugin, which receives it whole.
 */
export interface PendingConnectionDraft {
  label: string;
  tenantLabel: string;
  autoSync: boolean;
  autoSyncIntervalMinutes: number;
  /** The user marked it on-premises, so the broker may reach private addresses. */
  onPremises: boolean;
  /** The access choices it has on: those it was saved with. */
  access: readonly string[];
}

const NEW_CONNECTION_DRAFT: PendingConnectionDraft = {
  label: "New connection",
  tenantLabel: "New connection",
  autoSync: false,
  autoSyncIntervalMinutes: 15,
  onPremises: false,
  access: [],
};

/** A broker with nothing to send with: it refuses every request. */
const NO_BROKER: CredentialBrokerPort = new CredentialBroker({
  connections: { connection: async () => undefined },
});

const pluginInvocationConnectionSchema = z.object({
  id: z.string().min(1).max(120),
  pluginId: z.string().min(1).max(120),
  label: z.string().min(1).max(120),
  tenantLabel: z.string().min(1).max(120),
  autoSync: z.boolean(),
  autoSyncIntervalMinutes: z.number().int().min(1).max(1440),
  connectedAt: z.number().int().positive(),
  lastSyncAt: z.number().int().positive().optional(),
  lastError: z.string().max(1000).optional(),
  config: pluginFieldValuesSchema,
  /** The access choices it turned on. Only an API 4 plugin receives them. */
  access: z.array(z.string().max(120)).max(50).optional(),
});

type PluginInvocationConnection = z.infer<
  typeof pluginInvocationConnectionSchema
>;
/**
 * Runs at admission, right before the worker starts, with the manifest of the
 * package the call runs, and throws to refuse the call. The local API keeps
 * that manifest to redact the call's error and result with the secret fields
 * of the package that ran, even when an update landed while it waited. It
 * may answer with the connection fields to redact the call's own event
 * with: the manifest's, with those the vault holds still marked secret.
 */
export type PluginAdmission = (
  manifest: PluginManifest,
) => Promise<PluginAdmitted | void> | PluginAdmitted | void;

/** What a caller adds to one plugin call. */
export interface PluginCallOptions {
  /**
   * The caller's last refusal, after the admission and everything else the
   * call awaits, right before the plugin starts: a write in a chat turn
   * checks its turn and consent there (#796). Throw a
   * `PluginOperationRefused` to start nothing.
   */
  beforeStart?: () => void;
}

/** What an admission answers: the fields the call's secrets are found with. */
export type PluginAdmitted = SecretConnectionFields;
export type { PluginMethod };
/** The event each plugin method's worker run emits. A new method needs one. */
export const PLUGIN_OPERATION_EVENTS = {
  detectTools: "handoff.detect",
  startHandoff: "handoff.start",
  readHandoffStates: "handoff.refresh",
  listThreads: "handoff.threads",
  closeThread: "handoff.close",
  validateConnection: "connection.save",
  syncConnection: "backlog.sync",
  listSettleStates: "source_state.list",
  writeSettle: "backlog.write_source",
  searchAssignees: "assignee.search",
  readDescription: "description.read",
  writeDescription: "description.write",
  describeItemTypes: "item_type.describe",
  listItemActivity: "activity.list",
  createItem: "backlog.create_in_source",
  ...CODE_HOST_EVENTS,
  ...CALENDAR_EVENTS,
  ...COMMENT_EVENTS,
  createTeam: "team.create",
  syncTeamProjects: "team.sync",
  syncProjects: "project_source.sync",
  syncTimeEntries: "time_sync.round",
} as const satisfies Record<PluginMethod, PluginOperationEventName>;

/** The code of an install refused while plugin operations run. */
export const PLUGIN_HOST_BUSY = "busy";

const missingCapabilityMessages: Record<SwitchableCapability, string> = {
  connector: "does not sync backlog items",
  codeHost: "does not provide pull requests",
  calendar: "does not provide calendar events",
  team: "does not sync a team's projects",
  projectSource: "does not provide projects from a source",
  timeSync: "does not sync time entries",
  handoff: "does not provide handoffs",
};
/** The switchable capability a plugin method serves. Validation serves none. */
export function capabilityOfMethod(
  method: PluginMethod,
): SwitchableCapability | undefined {
  if (
    method === "syncConnection" ||
    method === "listSettleStates" ||
    method === "writeSettle" ||
    method === "searchAssignees" ||
    method === "readDescription" ||
    method === "writeDescription" ||
    method === "describeItemTypes" ||
    method === "listItemActivity" ||
    method === "createItem" ||
    method in backlogCommentOperations
  ) {
    return "connector";
  }
  if (method === "createTeam" || method === "syncTeamProjects") {
    return "team";
  }
  if (method === "syncProjects") return "projectSource";
  if (
    [
      "detectTools",
      "startHandoff",
      "readHandoffStates",
      "listThreads",
      "closeThread",
    ].includes(method)
  )
    return "handoff";
  if (method === "syncTimeEntries") return "timeSync";
  if (method === "validateConnection") return undefined;
  return method in calendarOperations ? "calendar" : "codeHost";
}

/**
 * What a plugin must declare to run a method. It is checked inside the
 * operation, once the plugin is found, so a refusal has its event.
 */
type Requirement = (manifest: PluginManifest) => void;

/** The plugin declares `capability`. */
function requireCapability(capability: SwitchableCapability): Requirement {
  return (manifest) => {
    if (manifest.capabilities[capability] === undefined) {
      throw new PluginOperationRefused(
        `Plugin "${manifest.id}" ${missingCapabilityMessages[capability]}.`,
        "not_supported",
      );
    }
  };
}

/** The plugin declares a feature of its backlog capability. */
function requireFeature(
  has: (manifest: PluginManifest) => unknown,
  missing: string,
): Requirement {
  return (manifest) => {
    requireCapability("connector")(manifest);
    if (!has(manifest)) {
      throw new PluginOperationRefused(
        `Plugin "${manifest.id}" ${missing}.`,
        "not_supported",
      );
    }
  };
}

const requireSettle = requireFeature(
  (manifest) => manifest.capabilities.connector?.settle,
  "does not support settling backlog items",
);

const requireAssign = requireFeature(
  (manifest) => manifest.capabilities.connector?.assign,
  "does not support assignees",
);

const requireTitleWrite = requireFeature(
  (manifest) => manifest.capabilities.connector?.title?.write,
  "does not write titles",
);

const requireLabelWrite = requireFeature(
  (manifest) => manifest.capabilities.connector?.labels?.write,
  "does not write labels",
);

const requireBlockerWrite = requireFeature(
  (manifest) => manifest.capabilities.connector?.blockers?.write,
  "does not write blocking links",
);

const requireCreateItem = requireFeature(
  (manifest) => manifest.capabilities.connector?.createItem,
  "does not create items",
);

const requireItemTypes = requireFeature(
  (manifest) => manifest.capabilities.connector?.itemTypes,
  "does not describe item types",
);

function comparePlugins(left: PluginManifest, right: PluginManifest) {
  return (
    left.displayName.localeCompare(right.displayName) ||
    left.id.localeCompare(right.id)
  );
}

export class PluginManager {
  private readonly installedPluginDirectory: string;
  private readonly developmentPluginDirectories: string[];
  private readonly bundledPluginArchives: string[];
  private readonly allowDevelopmentPlugins: boolean;
  private readonly operationGate?: PluginHostOptions["operationGate"];
  private readonly events?: ApiEvents;
  private readonly workers: PluginOperationLifetime<PluginMethod>;
  private readonly runsPluginApi4: boolean;
  private readonly runtime: PluginRuntime;
  private readonly broker: CredentialBrokerPort;
  private readonly processBroker?: ProcessBrokerPort;
  private readonly processOrigin?: PluginHostOptions["processOrigin"];
  private readonly pluginState?: PluginHostOptions["pluginState"];
  private readonly outsideOperations?: () => number;
  private readonly secretValues?: PluginHostOptions["secretValues"];
  private readonly stops: PluginStopBudget;
  /** The readiness syncs, one after another. */
  private readinessPromise: Promise<void> = Promise.resolve();
  private activePackageReaders = 0;
  private packageReadersDrainedPromise?: Promise<void>;
  private resolvePackageReadersDrained?: () => void;
  private initializationPromise?: Promise<void>;
  private packageMutationPromise?: Promise<unknown>;
  private shutdownPromise?: Promise<void>;
  private mutatingPluginPackage = false;
  private shuttingDown = false;
  private readonly submissions = new SubmissionQueue();

  constructor(options: PluginHostOptions) {
    this.installedPluginDirectory = path.resolve(
      options.installedPluginDirectory,
    );
    this.developmentPluginDirectories = (
      options.developmentPluginDirectories ?? []
    ).map((directory) => path.resolve(directory));
    this.bundledPluginArchives = (options.bundledPluginArchives ?? []).map(
      (archive) => path.resolve(archive),
    );
    this.allowDevelopmentPlugins = options.allowDevelopmentPlugins ?? false;
    this.operationGate = options.operationGate;
    this.events = options.events;
    const runtime: PluginRuntime =
      options.runtime ?? new DesktopRequiredPluginRuntime();
    this.runtime = runtime;
    this.runsPluginApi4 = runtime.runsPluginApi4 === true;
    this.broker = options.broker ?? NO_BROKER;
    this.processBroker = options.processBroker;
    this.processOrigin = options.processOrigin;
    this.pluginState = options.pluginState;
    this.outsideOperations = options.outsideOperations;
    this.secretValues = options.secretValues;
    this.stops = new PluginStopBudget(options.now);
    this.workers = new PluginOperationLifetime({
      name: "Plugin",
      events: options.events,
      eventNames: PLUGIN_OPERATION_EVENTS,
      capabilityOf: capabilityOfMethod,
      requestTimeoutMs: options.requestTimeoutMs ?? 30_000,
      runtime,
      // An API 4 plugin's renderer closes on a timeout, which counts.
      onTimeout: (invocation) => {
        if (invocation.apiVersion >= 4) {
          this.recordStop(invocation.pluginId, "timeout");
        }
      },
    });
  }

  /**
   * An API 4 plugin's renderer stopped: a crash, a memory kill or a
   * timeout. The third within 10 minutes suspends the plugin, and the
   * runtime lets go of it if it was "Always ready".
   */
  recordStop(pluginId: string, cause: PluginStopCause, at?: number) {
    const suspended = this.stops.record(pluginId, cause, at);
    if (!suspended) return;
    this.events
      ?.start("plugin.suspended", {
        kind: "lifecycle",
        trigger: "system",
        detached: true,
      })
      .set({
        plugin: { id: pluginId },
        suspension: { cause, stops: suspended.stops },
      })
      .end();
    void this.syncReadiness();
  }

  /** Why the plugin is suspended, while it is. */
  suspension(pluginId: string): PluginSuspension | undefined {
    return this.stops.suspension(pluginId);
  }

  /** Turn back on: a suspended plugin runs again. Returns whether it was suspended. */
  async resume(pluginId: string): Promise<boolean> {
    const resumed = this.stops.resume(pluginId);
    await this.syncReadiness();
    return resumed;
  }

  /**
   * Tells the runtime which API 4 plugins to keep running: those on, not
   * suspended, whose start is "Always ready". The API calls it as it
   * starts and after anything that changes the list. Each call reads the
   * state afresh, in turn, so the last one wins.
   */
  syncReadiness(): Promise<void> {
    if (!this.runtime.keepReady) return Promise.resolve();
    this.readinessPromise = this.readinessPromise
      .then(async () => {
        if (this.shuttingDown) return;
        const { plugins } = await this.discoverPlugins();
        const ready: ReadyPlugin[] = [];
        const stopped: string[] = [];
        // The plugins that can run, each with what it reaches now, as the
        // call path counts them: a plugin held for consent isn't kept ready.
        const available = new Map(
          [...plugins.values()].map(
            (plugin) => [plugin.manifest.id, plugin.access.summary] as const,
          ),
        );
        for (const plugin of plugins.values()) {
          const manifest = plugin.manifest;
          if (!isPluginApi4Manifest(manifest) || !manifest.entrypoint) continue;
          if (this.stops.suspension(manifest.id)) {
            stopped.push(manifest.id);
            continue;
          }
          const state = await this.pluginState?.(manifest.id, available);
          if (!state?.on) {
            stopped.push(manifest.id);
            continue;
          }
          const lifecycle = lifecycleOf(manifest, state.settings);
          if (!lifecycle.alwaysReady) continue;
          ready.push({
            pluginId: manifest.id,
            packageDirectory: plugin.directory,
            entrypoint: manifest.entrypoint,
            apiVersion: manifest.apiVersion,
            lifecycle,
          });
        }
        if (this.shuttingDown) return;
        this.runtime.keepReady?.(
          ready.sort((left, right) =>
            left.pluginId.localeCompare(right.pluginId),
          ),
          stopped.sort(),
        );
      })
      .catch(() => undefined);
    return this.readinessPromise;
  }

  get activeOperationCount() {
    return this.workers.activeOperationCount;
  }

  /**
   * Whether plugins can run in their sandbox on this computer, when the
   * runtime sandboxes them. Undefined for a runtime that doesn't say.
   */
  sandboxStatus(): PluginSandboxStatus | undefined {
    if (!this.runtime.unavailableReason) return undefined;
    const reason = this.runtime.unavailableReason();
    return reason === undefined ? { state: "on" } : { state: "off", reason };
  }

  async listPlugins(): Promise<PluginManifest[]> {
    return (await this.inspectPlugins()).plugins;
  }

  /** Runnable plugins, plus installed packages built for another plugin API. */
  async inspectPlugins(): Promise<{
    plugins: PluginManifest[];
    unavailable: UnavailablePlugin[];
    /** What each runnable plugin reaches, by plugin ID. */
    access: Map<string, PluginAccessView>;
    packages: Map<string, ResolvedPlugin>;
  }> {
    this.assertRunning();
    const { plugins, unavailable } = await this.discoverPlugins();
    return {
      plugins: Array.from(plugins.values())
        .map((plugin) => plugin.manifest)
        .sort(comparePlugins),
      unavailable: Array.from(unavailable.values()),
      packages: plugins,
      access: new Map(
        Array.from(plugins.values()).map(
          (plugin) => [plugin.manifest.id, plugin.access] as const,
        ),
      ),
    };
  }

  async processPackage(pluginId: string, resolved?: ResolvedPlugin) {
    const plugin = resolved ?? (await this.getPlugin(pluginId));
    const development = plugin.source === "development";
    const origin = await this.processOrigin?.(pluginId);
    if (!development) {
      return {
        packageKey: origin?.signed
          ? ""
          : JSON.stringify([
              plugin.manifest.version,
              origin?.installedAt ?? "legacy",
            ]),
        development,
        packageVerificationFailed: false,
      };
    }
    try {
      return {
        packageKey: await pluginProcessPackageKey(plugin.directory),
        development,
        packageVerificationFailed: false,
      };
    } catch {
      return { packageKey: "", development, packageVerificationFailed: true };
    }
  }

  /**
   * The folder of every package this host holds, runnable or not, by plugin
   * id. The data shape host checks its own packages against it.
   */
  async packageDirectories(): Promise<Map<string, string>> {
    this.assertRunning();
    const { plugins, unavailable } = await this.discoverPlugins();
    const directories = new Map<string, string>();
    for (const plugin of unavailable.values()) {
      directories.set(plugin.manifest.id, plugin.directory);
    }
    for (const plugin of plugins.values()) {
      directories.set(plugin.manifest.id, plugin.directory);
    }
    return directories;
  }

  /**
   * Whether this host would run `method` of the package now, for the data
   * shape host, which runs the packages this host holds: it throws the
   * refusal this host would give, with the reason a call's event records.
   * The checks are the ones a call passes here: the plugin runs on this
   * computer, it isn't suspended, no package change is under way, and the
   * activation gate holds (the plugin system, the plugin's switch, unsigned
   * plugins, and consent to what the package reaches).
   */
  async admitPackageOperation(
    pluginId: string,
    method: ProjectDataShapeMethod,
  ): Promise<void> {
    this.refuseSuspended(pluginId);
    const plugin = await this.getPlugin(pluginId);
    this.refuseRuntimeOff();
    // Discovery awaited, so shutdown or a package change may have started meanwhile.
    this.assertCanInvoke();
    if (!plugin.entrypointPath || !plugin.manifest.entrypoint) {
      throw new PluginOperationRefused(
        `Plugin "${pluginId}" runs no code.`,
        "runs_no_code",
      );
    }
    await this.operationGate?.(
      pluginId,
      method,
      plugin.access.summary,
      undefined,
      plugin.manifest,
    );
  }

  /**
   * `afterInstall` runs before the package change ends, while operations are
   * still refused, so activation state it saves applies before anything can
   * run the new package.
   */
  async installPluginArchive(
    archiveBytes: Uint8Array,
    archiveFilename: string,
    afterInstall?: (installed: InstalledPlugin) => Promise<void>,
  ): Promise<InstalledPlugin> {
    this.assertRunning();
    return await this.runPackageMutation(async () => {
      await this.ensureInitialized();
      if (
        this.workers.activeOperationCount + (this.outsideOperations?.() ?? 0) >
        0
      ) {
        // The desktop records the install as `busy` from this code.
        throw Object.assign(
          new Error(
            "Wait for active plugin operations to finish before installing a plugin.",
          ),
          { code: PLUGIN_HOST_BUSY },
        );
      }

      const installed = await installPluginArchive({
        archiveBytes,
        archiveFilename,
        installRoot: this.installedPluginDirectory,
        replaceExisting: true,
      });
      if (installed.backupLeft) {
        this.events?.current()?.count("plugin_backup_failed");
      }
      if (installed.installed) await afterInstall?.(installed);
      return installed;
    });
  }

  async uninstallPlugin(pluginId: string): Promise<PluginManifest> {
    this.assertRunning();
    return await this.runPackageMutation(async () => {
      await this.ensureInitialized();
      await this.cancelPluginOperations(
        pluginId,
        new Error(`Plugin "${pluginId}" was uninstalled.`),
        "uninstalled",
      );

      const removedPlugin = await uninstallPluginPackage({
        installRoot: this.installedPluginDirectory,
        pluginId,
      });
      if (!removedPlugin) {
        throw new Error(
          `Plugin "${pluginId}" is not installed as a managed package.`,
        );
      }

      return removedPlugin.manifest;
    });
  }

  /** Cancels the plugin's running operations, for `reason`. Returns how many. */
  async cancelPluginOperations(
    pluginId: string,
    error: Error,
    reason?: PluginCancelReason,
  ): Promise<number> {
    return await this.workers.cancel(error, reason, pluginId);
  }

  /**
   * Cancels the running operations of one connection whose method `methods`
   * keeps, as when a save turns off the access they need.
   */
  async cancelConnectionOperations(
    pluginId: string,
    connectionId: string,
    methods: (method: PluginMethod) => boolean,
    error: Error,
  ): Promise<number> {
    return await this.workers.cancel(
      error,
      "access_off",
      pluginId,
      methods,
      connectionId,
    );
  }

  /** Cancels the running operations of one capability, such as a pull request sync. */
  async cancelCapabilityOperations(
    pluginId: string,
    capability: SwitchableCapability,
    error: Error,
  ): Promise<number> {
    return await this.workers.cancel(
      error,
      "capability_off",
      pluginId,
      (method) => capabilityOfMethod(method) === capability,
    );
  }

  /**
   * `context` names the switchable capabilities that are on. An API 4
   * plugin receives the connection being saved, from `draft` and the
   * config's values that aren't secret, under an id only this call's
   * requests can use, and the broker sends them with the config's secrets.
   */
  async validateConnection(
    pluginId: string,
    config: PluginFieldValues,
    context?: PluginValidationContext,
    admit?: PluginAdmission,
    draft: PendingConnectionDraft = NEW_CONNECTION_DRAFT,
  ): Promise<PluginValidationResult> {
    return await this.invokePlugin(
      pluginId,
      "validateConnection",
      {
        config: pluginFieldValuesSchema.parse(config),
        ...(context
          ? { context: pluginValidationContextSchema.parse(context) }
          : {}),
        draft,
      },
      pluginValidationResultSchema,
      admit,
    );
  }

  async syncConnection(
    pluginId: string,
    connection: PluginInvocationConnection,
    workItems: BacklogSyncWorkItem[] = [],
    admit?: PluginAdmission,
    syncOptions?: {
      sourceIds?: string[];
      changedSince?: string;
      specTrees?: BacklogSpecTrees;
    },
  ): Promise<BacklogPluginSyncResult> {
    const payload = {
      connection: pluginInvocationConnectionSchema.parse(connection),
      syncOptions,
      workItems: workItems.map((workItem) =>
        backlogSyncWorkItemSchema.parse(workItem),
      ),
    };

    return await this.invokePlugin(
      pluginId,
      "syncConnection",
      payload,
      backlogPluginSyncResultSchema,
      admit,
      requireCapability("connector"),
    );
  }

  /** An agent task's prompt, read fresh from the plugin folder. */
  async readAgentTaskPrompt(pluginId: string, taskId: string): Promise<string> {
    this.assertRunning();
    const plugin = await this.getPlugin(pluginId);
    const task = plugin.manifest.capabilities.agentTask?.tasks.find(
      (candidate) => candidate.id === taskId,
    );
    if (!task) {
      throw new Error(`Plugin "${pluginId}" has no agent task "${taskId}".`);
    }
    return await readAgentTaskPromptFile(
      plugin.directory,
      await realpath(plugin.directory),
      plugin.manifest,
      task,
    );
  }

  /** Runs one code host operation. See `codeHostOperations`. */
  async runCodeHostOperation<Operation extends CodeHostOperation>(
    pluginId: string,
    operation: Operation,
    connection: PluginInvocationConnection,
    request: CodeHostOperationRequest<Operation>,
    admit?: PluginAdmission,
    options: PluginCallOptions = {},
  ): Promise<CodeHostOperationResult<Operation>> {
    const contract = codeHostOperations[operation];
    const resultSchema = contract.result as {
      parse: (value: unknown) => CodeHostOperationResult<Operation>;
    };
    const run = (parsed: CodeHostOperationRequest<Operation>) =>
      this.invokePlugin(
        pluginId,
        operation,
        {
          connection: pluginInvocationConnectionSchema.parse(connection),
          request: parsed,
        },
        resultSchema,
        admit,
        requireCapability("codeHost"),
        options.beforeStart,
      );
    const parsed = contract.request.parse(
      request,
    ) as CodeHostOperationRequest<Operation>;
    if (operation === "mergePullRequest") {
      // One merge of a pull request at a time (#786): the plugin first reads
      // whether it merged, so a second window's merge finds the first's.
      const { repository, number } =
        parsed as CodeHostOperationRequest<"mergePullRequest">;
      return await this.submissions.run(
        JSON.stringify([
          pluginId,
          connection.id,
          operation,
          repository.toLowerCase(),
          number,
        ]),
        () => run(parsed),
      );
    }
    const submissionId =
      "submissionId" in parsed ? parsed.submissionId : undefined;
    if (typeof submissionId !== "string") return await run(parsed);
    // One write of a submission at a time; one that waited is a retry.
    return await this.submissions.run(
      JSON.stringify([pluginId, connection.id, operation, submissionId]),
      (earlierTryAt) =>
        run(
          earlierTryAt === undefined || "firstTriedAt" in parsed
            ? parsed
            : { ...parsed, firstTriedAt: earlierTryAt },
        ),
    );
  }

  /**
   * Runs one comment operation on a synced item. See
   * `backlogCommentOperations` and ADR 0008.
   */
  async runBacklogCommentOperation<Operation extends BacklogCommentOperation>(
    pluginId: string,
    operation: Operation,
    connection: PluginInvocationConnection,
    request: BacklogCommentOperationRequest<Operation>,
    admit?: PluginAdmission,
  ): Promise<BacklogCommentOperationResult<Operation>> {
    const contract = backlogCommentOperations[operation];
    const resultSchema = contract.result as {
      parse: (value: unknown) => BacklogCommentOperationResult<Operation>;
    };
    return await this.invokePlugin(
      pluginId,
      operation,
      {
        connection: pluginInvocationConnectionSchema.parse(connection),
        request: contract.request.parse(request),
      },
      resultSchema,
      admit,
      requireFeature(
        (manifest) => manifest.capabilities.connector?.comments,
        "does not provide comments",
      ),
    );
  }

  /** Runs one calendar operation. See `calendarOperations`. */
  async runCalendarOperation<Operation extends CalendarOperation>(
    pluginId: string,
    operation: Operation,
    connection: PluginInvocationConnection,
    request: CalendarOperationRequest<Operation>,
    admit?: PluginAdmission,
  ): Promise<CalendarOperationResult<Operation>> {
    const contract = calendarOperations[operation];
    const resultSchema = contract.result as {
      parse: (value: unknown) => CalendarOperationResult<Operation>;
    };
    return await this.invokePlugin(
      pluginId,
      operation,
      {
        connection: pluginInvocationConnectionSchema.parse(connection),
        request: contract.request.parse(request),
      },
      resultSchema,
      admit,
      requireCapability("calendar"),
    );
  }

  /**
   * Creates a team from the connection form's values, before the connection
   * is saved. The result fills in the values that join it.
   */
  async createTeam(
    pluginId: string,
    config: PluginFieldValues,
    request: TeamCreateRequest,
    admit?: PluginAdmission,
  ): Promise<TeamCreateResult> {
    return await this.invokePlugin(
      pluginId,
      "createTeam",
      {
        config: pluginFieldValuesSchema.parse(config),
        request: teamCreateRequestSchema.parse(request),
      },
      teamCreateResultSchema,
      admit,
      requireCapability("team"),
    );
  }

  /** Runs one round of a team sync. See packages/shared/team-sync.ts. */
  async syncTeamProjects(
    pluginId: string,
    connection: PluginInvocationConnection,
    request: TeamSyncRequest,
    admit?: PluginAdmission,
  ): Promise<TeamSyncResult> {
    return await this.invokePlugin(
      pluginId,
      "syncTeamProjects",
      {
        connection: pluginInvocationConnectionSchema.parse(connection),
        request: teamSyncRequestSchema.parse(request),
      },
      teamSyncResultSchema,
      admit,
      requireCapability("team"),
    );
  }

  /**
   * Reads a project source's snapshot, or that nothing changed since the
   * cursor. See packages/shared/project-source.ts.
   */
  async syncProjects(
    pluginId: string,
    connection: PluginInvocationConnection,
    request: ProjectSourceSyncRequest,
    admit?: PluginAdmission,
  ): Promise<ProjectSourceSyncResult> {
    return await this.invokePlugin(
      pluginId,
      "syncProjects",
      {
        connection: pluginInvocationConnectionSchema.parse(connection),
        request: projectSourceSyncRequestSchema.parse(request),
      },
      { parse: parseProjectSourceSyncResult },
      admit,
      requireCapability("projectSource"),
    );
  }

  /**
   * Runs one time sync round: the plugin applies the changes in order, then
   * lists the remote entries in the window, or answers a check round
   * unchanged. See packages/shared/time-sync.ts.
   */
  async syncTimeEntries(
    pluginId: string,
    connection: PluginInvocationConnection,
    request: TimeSyncRequest,
    admit?: PluginAdmission,
  ): Promise<TimeSyncAnswer> {
    const round = timeSyncRequestSchema.parse(request);
    return await this.invokePlugin(
      pluginId,
      "syncTimeEntries",
      {
        connection: pluginInvocationConnectionSchema.parse(connection),
        request: round,
      },
      {
        parse: (value: unknown) => parseTimeSyncAnswer(value, round),
        // A check the plugin found unchanged: its events are quiet (#844).
        quiet: isUnchangedTimeSyncAnswer,
      },
      admit,
      requireCapability("timeSync"),
    );
  }

  /**
   * Which tools this computer has. With `connection`, for the tools that
   * hand off through it; without, for the others.
   */
  async detectTools(
    pluginId: string,
    projectId: string,
    connection?: PluginInvocationConnection,
  ) {
    return this.invokePlugin(
      pluginId,
      "detectTools",
      { projectId, ...handoffConnectionParams(pluginId, connection) },
      detectToolsResultSchema,
      undefined,
      (manifest) => {
        requireCapability("handoff")(manifest);
        if (
          connection &&
          !manifest.capabilities.handoff?.tools.some(
            (tool) => tool.connection === "required",
          )
        )
          throw new PluginOperationRefused(
            `Plugin "${manifest.id}" has no handoff tool that uses a connection.`,
            "not_supported",
          );
      },
    );
  }
  async startHandoff(
    pluginId: string,
    request: StartHandoffRequest,
    projectId: string,
    connection?: PluginInvocationConnection,
  ) {
    let manifestForResult: PluginManifest;
    return this.invokePlugin(
      pluginId,
      "startHandoff",
      {
        request: startHandoffRequestSchema.parse(request),
        projectId,
        ...handoffConnectionParams(pluginId, connection),
      },
      {
        parse(value: unknown) {
          const result = startHandoffResultSchema.parse(value);
          if (
            result.link !== undefined &&
            !validHandoffLink(result.link, manifestForResult)
          )
            throw new Error("The handoff link is not allowed by the manifest.");
          if (
            result.resume &&
            (!isPluginApi4Manifest(manifestForResult) ||
              !manifestForResult.processes?.commands.some(
                (c) => c.id === result.resume!.command,
              ))
          )
            throw new Error(
              "The resume command is not declared by the manifest.",
            );
          return result;
        },
      },
      undefined,
      (manifest) => {
        manifestForResult = manifest;
        requireHandoffTool(manifest, request.tool, connection);
      },
    );
  }
  /**
   * Opens a handoff's thread for the window: its link through the broker's
   * open path (https, or a scheme the manifest declares), else its resume
   * command, which must be a declared `terminal` command. A folder slot the
   * resume leaves out gets the handoff's folder, so it opens where it ran:
   * an unconditional slot, or one in a group whose condition the resume
   * sets. Every gate of the broker applies, as for the plugin's own calls.
   * A tool that uses a connection reopens through the handoff's own, so a
   * `connection-url` slot gets its address; a handoff started before the
   * tool used one is refused.
   */
  async openHandoff(
    pluginId: string,
    projectId: string,
    target: {
      toolId: string;
      connectionId?: string;
      link?: string;
      resume?: { command: string; args: Record<string, string | number> };
      folderId: string;
    },
  ) {
    const plugin = await this.getPlugin(pluginId);
    const manifest = plugin.manifest;
    if (
      !this.runsPluginApi4 ||
      !this.processBroker ||
      !isPluginApi4Manifest(manifest)
    )
      throw new PluginOperationRefused(
        "Plugins need the desktop app",
        "not_supported",
      );
    requireCapability("handoff")(manifest);
    if (!target.link && !target.resume)
      throw new PluginOperationRefused(
        "This thread has no link or command to open it.",
        "not_supported",
      );
    const usesConnection =
      manifest.capabilities.handoff?.tools.find(
        (tool) => tool.id === target.toolId,
      )?.connection === "required";
    // A saved link needs no connection; only a resume command fills one in.
    if (usesConnection && !target.connectionId && !target.link)
      throw new PluginOperationRefused(
        HANDOFF_NEEDS_CONNECTION,
        "not_supported",
      );
    const broker = this.processBroker.forOperation({
      pluginId,
      manifest,
      ...(manifest.processes
        ? await this.processPackage(pluginId, plugin)
        : {}),
      traceparent: this.events?.current()?.traceparent(),
      method: "openHandoff",
      projectId,
      ...(usesConnection && target.connectionId
        ? { connectionId: target.connectionId }
        : {}),
    });
    try {
      if (target.link) {
        await broker.open(target.link);
        return;
      }
      const resume = target.resume!;
      const command = manifest.processes?.commands.find(
        (candidate) => candidate.id === resume.command,
      );
      if (command?.mode !== "terminal")
        throw new PluginOperationRefused(
          "The tool's resume command doesn't open a terminal.",
          "not_supported",
        );
      const args: Record<string, string | number> = { ...resume.args };
      // A group whose condition is missing stays off; filling its folder
      // slot would make the broker refuse the run.
      for (const arg of command.args.flatMap((arg) =>
        !("if" in arg)
          ? [arg]
          : Object.hasOwn(resume.args, arg.if)
            ? arg.args
            : [],
      ))
        if (arg.kind === "folder" && args[arg.name] === undefined)
          args[arg.name] = target.folderId;
      await broker.run({ command: command.id, args });
    } finally {
      broker.close();
    }
  }
  async readHandoffStates(
    pluginId: string,
    request: ReadHandoffStatesRequest,
    projectId: string,
    connection?: PluginInvocationConnection,
  ) {
    let manifestForResult: PluginManifest;
    const parsed = readHandoffStatesRequestSchema.parse(request);
    return this.invokePlugin(
      pluginId,
      "readHandoffStates",
      {
        request: parsed,
        projectId,
        ...handoffConnectionParams(pluginId, connection),
      },
      {
        parse(value: unknown) {
          const result = readHandoffStatesResultSchema.parse(value);
          const ids = new Set(parsed.handoffs.map((h) => h.id));
          if (
            result.length !== ids.size ||
            new Set(result.map((h) => h.id)).size !== ids.size ||
            result.some((h) => !ids.has(h.id))
          )
            throw new Error("The tool must answer each handoff exactly once.");
          return result.map((update) => {
            const { link, pullRequests, ...rest } = update;
            return {
              ...rest,
              ...(link && validHandoffLink(link, manifestForResult)
                ? { link }
                : {}),
              ...(pullRequests
                ? {
                    pullRequests: pullRequests.filter((pr) =>
                      isHttpsUrl(pr.url),
                    ),
                  }
                : {}),
            };
          });
        },
      },
      undefined,
      (manifest) => {
        manifestForResult = manifest;
        requireHandoffTool(manifest, request.tool, connection);
      },
    );
  }
  /**
   * A tool's recent threads in one repository folder, for a tool that
   * declares `listsThreads`. The answer is bounded as a state read's: at
   * most `limit` threads, each once, links kept only when https or a
   * declared scheme, and a resume kept only when it names a declared
   * command.
   */
  async listThreads(
    pluginId: string,
    request: ListThreadsRequest,
    projectId: string,
    connection?: PluginInvocationConnection,
  ) {
    let manifestForResult: PluginManifest;
    const parsed = listThreadsRequestSchema.parse(request);
    return this.invokePlugin(
      pluginId,
      "listThreads",
      {
        request: parsed,
        projectId,
        ...handoffConnectionParams(pluginId, connection),
      },
      {
        parse(value: unknown) {
          const { threads } = listThreadsResultSchema.parse(value);
          if (threads.length > parsed.limit)
            throw new Error(
              `The tool must list at most ${parsed.limit} threads.`,
            );
          if (new Set(threads.map((t) => t.threadId)).size !== threads.length)
            throw new Error("The tool must list each thread once.");
          const commands = isPluginApi4Manifest(manifestForResult)
            ? (manifestForResult.processes?.commands ?? [])
            : [];
          return {
            threads: threads.map(({ link, resume, ...thread }) => ({
              ...thread,
              ...(link && validHandoffLink(link, manifestForResult)
                ? { link }
                : {}),
              ...(resume && commands.some((c) => c.id === resume.command)
                ? { resume }
                : {}),
            })),
          };
        },
      },
      undefined,
      (manifest) => {
        manifestForResult = manifest;
        requireHandoffTool(manifest, request.tool, connection);
        const tool = manifest.capabilities.handoff?.tools.find(
          (t) => t.id === request.tool,
        );
        if (!tool?.listsThreads)
          throw new PluginOperationRefused(
            `${tool?.label ?? request.tool} doesn't list its threads.`,
            "not_supported",
          );
      },
    );
  }

  /**
   * Closes one handoff's thread in its tool, for a tool that declares
   * `closesThreads` (#850). The plugin stops the thread's work first when
   * it runs, and answers nothing once the thread is closed or gone.
   */
  async closeThread(
    pluginId: string,
    request: CloseThreadRequest,
    projectId: string,
    connection?: PluginInvocationConnection,
  ) {
    const parsed = closeThreadRequestSchema.parse(request);
    return this.invokePlugin(
      pluginId,
      "closeThread",
      {
        request: parsed,
        projectId,
        ...handoffConnectionParams(pluginId, connection),
      },
      { parse: (value: unknown) => closeThreadResultSchema.parse(value) },
      undefined,
      (manifest) => {
        requireHandoffTool(manifest, request.tool, connection);
        const tool = manifest.capabilities.handoff?.tools.find(
          (t) => t.id === request.tool,
        );
        if (!tool?.closesThreads)
          throw new PluginOperationRefused(
            `${tool?.label ?? request.tool} can't close its threads.`,
            "not_supported",
          );
      },
    );
  }

  async listSettleStates(
    pluginId: string,
    connection: PluginInvocationConnection,
    request: BacklogSettleStatesRequest,
    admit?: PluginAdmission,
  ): Promise<BacklogSettleStatesResult> {
    return await this.invokePlugin(
      pluginId,
      "listSettleStates",
      {
        connection: pluginInvocationConnectionSchema.parse(connection),
        request: backlogSettleStatesRequestSchema.parse(request),
      },
      backlogSettleStatesResultSchema,
      admit,
      requireSettle,
    );
  }

  /** The item types the connection form shows, from a plugin with `connector.itemTypes`. */
  async describeItemTypes(
    pluginId: string,
    connection: PluginInvocationConnection,
    request: BacklogItemTypesRequest,
    admit?: PluginAdmission,
  ): Promise<BacklogItemTypesResult> {
    return await this.invokePlugin(
      pluginId,
      "describeItemTypes",
      {
        connection: pluginInvocationConnectionSchema.parse(connection),
        request: backlogItemTypesRequestSchema.parse(request),
      },
      backlogItemTypesResultSchema,
      admit,
      requireItemTypes,
    );
  }

  async writeSettle(
    pluginId: string,
    connection: PluginInvocationConnection,
    request: BacklogSettleWriteRequest,
    admit?: PluginAdmission,
  ): Promise<BacklogSettleWriteResult> {
    return await this.invokePlugin(
      pluginId,
      "writeSettle",
      {
        connection: pluginInvocationConnectionSchema.parse(connection),
        request: backlogSettleWriteRequestSchema.parse(request),
      },
      backlogSettleWriteResultSchema,
      admit,
      (manifest) => {
        requireSettle(manifest);
        if (request.assignee !== undefined) requireAssign(manifest);
        if (request.title !== undefined) requireTitleWrite(manifest);
        if (
          request.addLabels !== undefined ||
          request.removeLabels !== undefined
        ) {
          requireLabelWrite(manifest);
        }
        if (
          request.addBlockedBy !== undefined ||
          request.removeBlockedBy !== undefined
        ) {
          requireBlockerWrite(manifest);
        }
      },
    );
  }

  async searchAssignees(
    pluginId: string,
    connection: PluginInvocationConnection,
    request: BacklogSearchAssigneesRequest,
    admit?: PluginAdmission,
  ): Promise<BacklogSearchAssigneesResult> {
    return await this.invokePlugin(
      pluginId,
      "searchAssignees",
      {
        connection: pluginInvocationConnectionSchema.parse(connection),
        request: backlogSearchAssigneesRequestSchema.parse(request),
      },
      backlogSearchAssigneesResultSchema,
      admit,
      requireAssign,
    );
  }

  /** Resolves once no plugin operation runs, or after `ms`. */
  whenIdle(ms: number): Promise<void> {
    return this.workers.whenIdle(ms);
  }

  async shutdown(): Promise<void> {
    if (!this.shutdownPromise) {
      this.shuttingDown = true;
      const pendingOperations = [
        this.initializationPromise,
        this.packageMutationPromise,
        this.workers.shutdown(),
      ].filter((operation): operation is Promise<unknown> =>
        Boolean(operation),
      );
      this.shutdownPromise = Promise.allSettled(pendingOperations).then(
        () => undefined,
      );
    }

    await this.shutdownPromise;
  }

  private async invokePlugin<T>(
    pluginId: string,
    method: PluginMethod,
    params: Record<string, unknown>,
    schema: {
      parse: (value: unknown) => T;
      /** The method's "nothing changed" answer: see `PluginInvocation.quiet`. */
      quiet?: (value: unknown) => boolean;
    },
    admit?: PluginAdmission,
    requirement?: Requirement,
    beforeStart?: () => void,
  ): Promise<T> {
    const connection = params.connection as
      { id?: unknown; config?: PluginFieldValues } | undefined;
    let broker: OperationBroker | undefined;
    let processBroker: OperationProcessBroker | undefined;
    try {
      return await this.workers.run(
        pluginId,
        method,
        async (record) => {
          this.refuseSuspended(pluginId);
          const plugin = await this.getPlugin(pluginId);
          record.plugin({
            version: plugin.manifest.version,
            source: plugin.source,
            apiVersion: plugin.manifest.apiVersion,
          });
          const configs = [
            connection?.config,
            params.config as PluginFieldValues | undefined,
          ];
          const connectionId =
            typeof connection?.id === "string" ? connection.id : undefined;
          // A start's hook URL and its token are as secret as a connection's.
          const hookSecrets =
            method === "startHandoff" ? hookSecretsOf(params.request) : [];
          // What the operation was given, and, read when the event is
          // scrubbed, what the vault holds for the saved connection.
          const scrubWith = (fields: SecretConnectionFields) => {
            record.secrets(async () => [
              ...hookSecrets,
              ...connectionSecretValues(fields, configs),
              ...(connectionId
                ? ((await this.secretValues?.(
                    pluginId,
                    connectionId,
                    plugin.manifest,
                  )) ?? [])
                : []),
            ]);
          };
          scrubWith(plugin.manifest);
          // A plugin runs only in a runtime that keeps it to the broker. The
          // standalone API has none: its answer is the same as the overview's.
          if (!this.runsPluginApi4) {
            throw new PluginOperationRefused(
              "Plugins need the desktop app",
              "not_supported",
            );
          }
          this.refuseRuntimeOff();
          requirement?.(plugin.manifest);
          // Discovery awaited, so shutdown or a package change may have started meanwhile.
          this.assertCanInvoke();
          const entrypoint = plugin.manifest.entrypoint;
          if (!plugin.entrypointPath || !entrypoint) {
            throw new PluginOperationRefused(
              `Plugin "${pluginId}" runs no code.`,
              "runs_no_code",
            );
          }
          await this.operationGate?.(
            pluginId,
            method,
            plugin.access.summary,
            typeof connection?.id === "string" ? connection.id : undefined,
            plugin.manifest,
            params.request,
          );
          const admitted = await admit?.(plugin.manifest);
          // A field the vault holds stays secret after an update unmarks it.
          if (admitted) scrubWith(admitted);
          let args: unknown[];
          let lifecycle: PluginLifecycle | undefined;
          if (isPluginApi4Manifest(plugin.manifest)) {
            lifecycle = lifecycleOf(
              plugin.manifest,
              (
                await this.pluginState?.(
                  pluginId,
                  new Map([[pluginId, plugin.access.summary]]),
                )
              )?.settings ?? DEFAULT_PLUGIN_RUNTIME_SETTINGS,
            );
            const prepared = this.prepareApi4(
              pluginId,
              plugin.manifest,
              method,
              params,
              admitted ?? plugin.manifest,
            );
            broker = prepared.broker;
            processBroker = this.processBroker?.forOperation({
              pluginId,
              manifest: plugin.manifest,
              ...(plugin.manifest.processes
                ? await this.processPackage(pluginId, plugin)
                : {}),
              traceparent: this.events?.current()?.traceparent(),
              method,
              ...(typeof params.projectId === "string"
                ? { projectId: params.projectId }
                : {}),
              // Only a handoff operation's commands may receive its
              // connection's address (`connection-url`).
              ...(connectionId && capabilityOfMethod(method) === "handoff"
                ? { connectionId }
                : {}),
              // Only a start's commands may receive its hook URL
              // (`hook-url`), which the host put in the request.
              ...(method === "startHandoff" ? hookUrlOf(params.request) : {}),
            });
            args = prepared.args;
          } else {
            throw new PluginOperationRefused(
              "This plugin needs an update",
              "not_supported",
            );
          }
          return {
            invocation: {
              pluginId,
              packageDirectory: plugin.directory,
              entrypoint,
              apiVersion: plugin.manifest.apiVersion,
              method,
              args,
              ...(broker ? { broker } : {}),
              ...(processBroker ? { processBroker } : {}),
              ...(lifecycle ? { lifecycle } : {}),
              ...(schema.quiet ? { quiet: schema.quiet } : {}),
            },
            parse: (result: unknown) => schema.parse(result),
            ...(beforeStart ? { beforeStart } : {}),
          };
        },
        {
          // A method with a requirement waits for discovery first, as a
          // package change ends, and checks again after it. Validation, which
          // has none, is refused at once while a package changes.
          ...(requirement ? {} : { check: () => this.assertCanInvoke() }),
          ...(typeof connection?.id === "string"
            ? { connectionId: connection.id }
            : {}),
        },
      );
    } finally {
      // Its requests end with it, and a plugin that kept one can't send more.
      broker?.close();
      processBroker?.close();
    }
  }

  /**
   * An API 4 operation's arguments and broker. The plugin receives its
   * connection without the secrets, with the access choices that are on;
   * the broker holds what the plugin doesn't see. A connection being
   * validated gets an id of its own, which only this operation's broker
   * knows, and is never stored.
   */
  private prepareApi4(
    pluginId: string,
    manifest: PluginApi4Manifest,
    method: PluginMethod,
    params: Record<string, unknown>,
    secretFields: SecretConnectionFields,
  ): { args: unknown[]; broker: OperationBroker } {
    const visible = (config: PluginFieldValues) =>
      editableValues(secretFields.connectionFields, config);
    let pending: BrokerConnection | undefined;
    let connection: PluginApi4Connection | undefined;
    if (method === "validateConnection") {
      const config = params.config as PluginFieldValues;
      const draft = params.draft as PendingConnectionDraft;
      const access = connectionAccessOn(
        manifest.connectionAccess,
        draft.access,
      );
      const id = `pending-${randomUUID()}`;
      pending = {
        id,
        values: config,
        secrets: connectionSecretValues(secretFields, [config]),
        onPremises: draft.onPremises,
        access,
      };
      connection = pluginApi4ConnectionSchema.parse({
        id,
        pluginId,
        label: draft.label,
        tenantLabel: draft.tenantLabel,
        autoSync: draft.autoSync,
        autoSyncIntervalMinutes: draft.autoSyncIntervalMinutes,
        connectedAt: Date.now(),
        config: visible(config),
        access,
      });
    } else if (params.connection) {
      const saved = params.connection as PluginInvocationConnection;
      connection = pluginApi4ConnectionSchema.parse({
        id: saved.id,
        pluginId: saved.pluginId,
        label: saved.label,
        tenantLabel: saved.tenantLabel,
        autoSync: saved.autoSync,
        autoSyncIntervalMinutes: saved.autoSyncIntervalMinutes,
        connectedAt: saved.connectedAt,
        ...(saved.lastSyncAt !== undefined
          ? { lastSyncAt: saved.lastSyncAt }
          : {}),
        config: visible(saved.config),
        access: connectionAccessOn(manifest.connectionAccess, saved.access),
      });
    }
    const traceparent = this.events?.current()?.traceparent();
    return {
      args: pluginMethodArguments(
        method,
        connection ? { ...params, connection } : params,
        manifest.apiVersion,
      ),
      broker: this.broker.forOperation({
        pluginId,
        manifest,
        method,
        ...(traceparent ? { traceparent } : {}),
        ...(pending ? { pending } : {}),
      }),
    };
  }

  /** The item's description as the source holds it now. */
  async readDescription(
    pluginId: string,
    connection: PluginInvocationConnection,
    request: BacklogReadDescriptionRequest,
    admit?: PluginAdmission,
  ): Promise<BacklogReadDescriptionResult> {
    return await this.invokePlugin(
      pluginId,
      "readDescription",
      {
        connection: pluginInvocationConnectionSchema.parse(connection),
        request: backlogReadDescriptionRequestSchema.parse(request),
      },
      backlogReadDescriptionResultSchema,
      admit,
      requireFeature(
        (manifest) => manifest.capabilities.connector?.description,
        "does not sync descriptions",
      ),
    );
  }

  /** An item's newest changes as its source records them (#1086). */
  async listItemActivity(
    pluginId: string,
    connection: PluginInvocationConnection,
    request: BacklogItemActivityRequest,
    admit?: PluginAdmission,
  ): Promise<BacklogItemActivityResult> {
    return await this.invokePlugin(
      pluginId,
      "listItemActivity",
      {
        connection: pluginInvocationConnectionSchema.parse(connection),
        request: backlogItemActivityRequestSchema.parse(request),
      },
      backlogItemActivityResultSchema,
      admit,
      requireFeature(
        (manifest) => manifest.capabilities.connector?.activity,
        "does not read item activity",
      ),
    );
  }

  /**
   * Creates an item in the tracker for an agent (#1091), and the steps
   * after it, naming those that failed rather than undoing the create.
   */
  async createItem(
    pluginId: string,
    connection: PluginInvocationConnection,
    request: BacklogCreateItemRequest,
    admit?: PluginAdmission,
  ): Promise<BacklogCreateItemResult> {
    return await this.invokePlugin(
      pluginId,
      "createItem",
      {
        connection: pluginInvocationConnectionSchema.parse(connection),
        request: backlogCreateItemRequestSchema.parse(request),
      },
      backlogCreateItemResultSchema,
      admit,
      (manifest) => {
        requireCreateItem(manifest);
        if (request.blockedBy !== undefined) requireBlockerWrite(manifest);
      },
    );
  }

  /** Writes an item's description, unless the source changed since Ajour read it. */
  async writeDescription(
    pluginId: string,
    connection: PluginInvocationConnection,
    request: BacklogWriteDescriptionRequest,
    admit?: PluginAdmission,
  ): Promise<BacklogWriteDescriptionResult> {
    return await this.invokePlugin(
      pluginId,
      "writeDescription",
      {
        connection: pluginInvocationConnectionSchema.parse(connection),
        request: backlogWriteDescriptionRequestSchema.parse(request),
      },
      backlogWriteDescriptionResultSchema,
      admit,
      requireFeature(
        (manifest) => manifest.capabilities.connector?.description?.write,
        "does not write descriptions",
      ),
    );
  }

  /** A plugin that keeps stopping runs nothing until it is turned back on. */
  private refuseSuspended(pluginId: string) {
    if (this.stops.suspension(pluginId)) {
      throw new PluginOperationRefused(suspendedMessage(pluginId), "suspended");
    }
  }

  /** The runtime may run no plugin on this computer, such as without a sandbox. */
  private refuseRuntimeOff() {
    const unavailable = this.runtime.unavailableReason?.();
    if (unavailable) {
      throw new PluginOperationRefused(
        `Plugins are turned off: this computer can't run them in a sandbox. ${unavailable}`,
        "runtime_unavailable",
      );
    }
  }

  private assertCanInvoke() {
    this.assertRunning();
    if (this.mutatingPluginPackage) {
      throw new PluginOperationRefused(
        "Plugin package change is in progress.",
        "package_change",
      );
    }
  }

  private async getPlugin(pluginId: string): Promise<ResolvedPlugin> {
    const { plugins, unavailable } = await this.discoverPlugins();
    const plugin = plugins.get(pluginId);
    if (!plugin) {
      throw new PluginOperationRefused(
        unavailable.get(pluginId)?.reason ??
          `Plugin "${pluginId}" is not installed.`,
        "not_installed",
      );
    }

    return plugin;
  }

  private async discoverPlugins(): Promise<{
    plugins: Map<string, ResolvedPlugin>;
    unavailable: Map<string, UnavailablePlugin>;
  }> {
    await this.ensureInitialized();
    return await this.runPackageRead(async () => {
      const plugins = new Map<string, ResolvedPlugin>();
      const unavailable = new Map<string, UnavailablePlugin>();
      const installed = await discoverInstalledPlugins(
        this.installedPluginDirectory,
      );

      for (const plugin of installed.plugins) {
        plugins.set(plugin.manifest.id, plugin);
      }
      if (installed.invalidCount > 0) {
        this.events?.current()?.count("invalid_plugin", installed.invalidCount);
      }
      for (const plugin of installed.unavailable) {
        unavailable.set(plugin.manifest.id, plugin);
      }

      if (this.allowDevelopmentPlugins) {
        const developmentIds = new Set<string>();
        for (const directory of this.developmentPluginDirectories) {
          try {
            const plugin = await readPlugin(directory, "development");
            if (developmentIds.has(plugin.manifest.id)) {
              this.events?.current()?.count("invalid_plugin");
              continue;
            }
            developmentIds.add(plugin.manifest.id);
            plugins.set(plugin.manifest.id, plugin);
            unavailable.delete(plugin.manifest.id);
          } catch {
            // Skipped, as an invalid installed package is: the event counts it.
            this.events?.current()?.count("invalid_plugin");
          }
        }
      }

      return { plugins, unavailable };
    });
  }

  private async ensureInitialized() {
    this.assertRunning();
    if (!this.initializationPromise) {
      this.initializationPromise = this.installBundledPlugins();
    }
    const initialization = this.initializationPromise;
    try {
      await initialization;
    } catch (error) {
      if (this.initializationPromise === initialization) {
        this.initializationPromise = undefined;
      }
      throw error;
    }
  }

  private async installBundledPlugins() {
    const failedBackups = await reconcilePluginInstallRoot(
      this.installedPluginDirectory,
    );
    if (failedBackups > 0) {
      this.events?.current()?.count("plugin_backup_failed", failedBackups);
    }
    for (const archivePath of this.bundledPluginArchives) {
      try {
        const archiveBytes = await readFile(archivePath);
        await installPluginArchive({
          archiveBytes,
          archiveFilename: path.basename(archivePath),
          installRoot: this.installedPluginDirectory,
          replaceExisting: false,
        });
      } catch {
        this.events?.current()?.count("bundled_plugin_failed");
      }
    }
  }

  private assertRunning() {
    if (this.shuttingDown) {
      throw new PluginOperationRefused(
        "Plugin host is shutting down.",
        "host_stopping",
      );
    }
  }

  private async runPackageRead<T>(operation: () => Promise<T>): Promise<T> {
    while (this.packageMutationPromise) {
      await this.packageMutationPromise.catch(() => undefined);
    }

    this.activePackageReaders += 1;
    try {
      return await operation();
    } finally {
      this.activePackageReaders -= 1;
      if (this.activePackageReaders === 0) {
        this.resolvePackageReadersDrained?.();
        this.resolvePackageReadersDrained = undefined;
        this.packageReadersDrainedPromise = undefined;
      }
    }
  }

  private async waitForPackageReadersToDrain() {
    if (this.activePackageReaders === 0) {
      return;
    }
    if (!this.packageReadersDrainedPromise) {
      this.packageReadersDrainedPromise = new Promise<void>((resolve) => {
        this.resolvePackageReadersDrained = resolve;
      });
    }
    await this.packageReadersDrainedPromise;
  }

  private async runPackageMutation<T>(operation: () => Promise<T>): Promise<T> {
    this.assertRunning();
    if (this.mutatingPluginPackage) {
      throw new Error("Another plugin package change is already in progress.");
    }

    this.mutatingPluginPackage = true;
    const mutation = (async () => {
      await this.waitForPackageReadersToDrain();
      return await operation();
    })();
    this.packageMutationPromise = mutation;
    try {
      return await mutation;
    } finally {
      if (this.packageMutationPromise === mutation) {
        this.packageMutationPromise = undefined;
      }
      this.mutatingPluginPackage = false;
    }
  }
}

export type PluginConnection = PluginInvocationConnection;

/** How the plugin's renderer lives: the user's Advanced section over its manifest. */
function lifecycleOf(
  manifest: PluginApi4Manifest,
  settings: PluginRuntimeSettings,
): PluginLifecycle {
  return {
    alwaysReady:
      effectiveStartMode(manifest.runtime.start, settings) === "alwaysReady",
    memoryCeilingMb: effectiveMemoryCeilingMb(
      manifest.runtime.memoryCeilingMb,
      settings,
    ),
  };
}

/**
 * A handoff operation's connection, checked to be the plugin's own: the
 * plugin would otherwise read another plugin's settings.
 */
/** The hook URL of a start's request, which the host built (#726). */
function hookUrlOf(request: unknown): { hookUrl?: string } {
  const url = (request as { hook?: { url?: unknown } } | undefined)?.hook?.url;
  return typeof url === "string" ? { hookUrl: url } : {};
}

/** A start's hook URL and the token in it, to scrub from its event. */
function hookSecretsOf(request: unknown): string[] {
  const { hookUrl } = hookUrlOf(request);
  if (!hookUrl) return [];
  let token: string | null = null;
  try {
    token = new URL(hookUrl).searchParams.get("token");
  } catch {
    // Not a URL: the whole value is still scrubbed.
  }
  return token ? [hookUrl, token] : [hookUrl];
}

function handoffConnectionParams(
  pluginId: string,
  connection: PluginInvocationConnection | undefined,
) {
  if (!connection) return {};
  const parsed = pluginInvocationConnectionSchema.parse(connection);
  if (parsed.pluginId !== pluginId)
    throw new PluginOperationRefused(
      "This connection belongs to another plugin.",
      "not_supported",
    );
  return { connection: parsed };
}

/**
 * The handoff tool exists, and the operation has a connection exactly when
 * the tool uses one.
 */
function requireHandoffTool(
  manifest: PluginManifest,
  toolId: string,
  connection: PluginInvocationConnection | undefined,
) {
  requireCapability("handoff")(manifest);
  const tool = manifest.capabilities.handoff?.tools.find(
    (t) => t.id === toolId,
  );
  if (!tool) throw new Error("This handoff tool is not available.");
  if (tool.connection === "required" && !connection)
    throw new PluginOperationRefused(
      `${tool.label} needs a connection. Pick one in its settings on the plugin's page.`,
      "not_supported",
    );
  if (tool.connection !== "required" && connection)
    throw new PluginOperationRefused(
      `${tool.label} uses no connection.`,
      "not_supported",
    );
}

function validHandoffLink(link: string, manifest: PluginManifest): boolean {
  try {
    const scheme = new URL(link).protocol.slice(0, -1).toLowerCase();
    if (
      ["javascript", "file", "data", "vbscript", "blob", "about"].includes(
        scheme,
      )
    )
      return false;
    return (
      scheme === "https" ||
      (isPluginApi4Manifest(manifest) &&
        !!manifest.processes?.openSchemes.includes(scheme))
    );
  } catch {
    return false;
  }
}
