import type { syncTeamConnection, TeamSyncOutcome } from "@/lib/team-sync";
import {
  describeProjectSourceSync,
  type syncProjectSourceConnection,
} from "@/lib/project-source-sync";
import type { SourceWaitingQuestion } from "@/domain/projects/source-sync";
import type * as appApi from "@/lib/app-api";
import type { LocalAppState } from "@/domain/local-state";
import type { ProcessSettings } from "@/domain/backlog/process-profiles";
import { connectionSaveBlock } from "./plugin-form-state";
import {
  connectionAllowsOperation,
  ESTIMATE_PUSH_OPERATION,
} from "@ajour/shared/connection-access";
import {
  catalogCapabilityOfManifestKey,
  pluginCatalogCapabilitySchema,
  pluginCatalogRefreshMinutesSchema,
  switchableCapabilityLabels,
} from "@ajour/shared";
import type {
  PluginConnectionSummary,
  PluginFieldValues,
  PluginOverviewGroup,
  PluginManifest,
  PluginsOverview,
  PluginCatalogCapability,
  PluginCatalogEntry,
  PluginCatalogResponse,
  PluginCatalogSettings,
  PluginManifestCapability,
  ProjectDataShapePluginManifest,
  SwitchableCapability,
  PluginRuntimeSettingsUpdate,
} from "@ajour/shared";

/**
 * The sentence an install or update adds when it left the plugin off, waiting
 * for the user to allow the access it added.
 */
function needsMoreAccess(overview: PluginsOverview, pluginId: string) {
  const pending = overview.connectionGroups.find(
    (group) => group.plugin.id === pluginId,
  )?.pendingAccess;
  return pending
    ? ` It needs more access and stays inactive until you allow it.`
    : "";
}

type HeldConnection = { pluginId: string; connectionId: string };

export type PluginDisplayEntry = {
  catalog: PluginCatalogEntry;
  pluginGroup?: PluginOverviewGroup;
  dataShapePlugin?: ProjectDataShapePluginManifest;
};

export type PluginSettingsDependencies = Pick<
  typeof appApi,
  | "getCachedPluginsOverview"
  | "getPluginsOverview"
  | "subscribePluginsOverview"
  | "getPluginCatalog"
  | "getPluginCatalogSettings"
  | "getProjectDataShapePlugins"
  | "setPluginEnabled"
  | "setPluginRuntimeSettings"
  | "resumePlugin"
  | "savePluginConnection"
  | "deletePluginConnection"
  | "removeConnectionSecrets"
  | "removeMissingPluginData"
  | "retryVault"
  | "syncBacklogConnection"
  | "installPlugin"
  | "setPluginSystemEnabled"
  | "setUnsignedPluginsEnabled"
  | "setUnsignedPluginProcessesEnabled"
  | "setPluginProcessAcceptance"
  | "configurePluginCatalog"
  | "downloadCatalogPlugin"
  | "inspectPluginSource"
  | "addPluginSource"
  | "removePluginSource"
  | "uninstallPlugin"
  | "isPluginApiMissing"
> & {
  /** From `lib/team-sync.ts`: runs a team connection's rounds. */
  syncTeamConnection: typeof syncTeamConnection;
  /** From `lib/project-source-sync.ts`: syncs a project source connection. */
  syncProjectSourceConnection: typeof syncProjectSourceConnection;
  /**
   * Asks which new source task each Not known yet task waited for, after a
   * sync added some (#481, #505).
   */
  askSourceWaitingQuestions(
    sourceLabel: string,
    questions: readonly SourceWaitingQuestion[],
  ): Promise<void>;
  /**
   * Held changes (#395), from `features/backlog/held-edit-review.ts` and
   * the local store: holding the estimates a connection would upload, how
   * many changes it holds, and discarding them.
   */
  holdPendingEstimates(connection: HeldConnection): void;
  connectionHeldEditCount(connection: HeldConnection): number;
  discardConnectionHeldEdits(connection: HeldConnection): void;
  /** From the local store: the process profiles a connection turns on. */
  setProcessSettings(
    connectionId: string,
    settings: ProcessSettings | undefined,
  ): void;
  subscribeCatalog(
    listener: (catalog: PluginCatalogResponse) => void,
  ): () => void;
};

type PluginSettingsCommand =
  | {
      type: "activate";
      plugin: PluginManifest;
      enabled: boolean;
      /** Only this capability, for a plugin that declares both. */
      capability?: SwitchableCapability;
    }
  | {
      type: "save";
      pluginId: string;
      values: PluginFieldValues;
      connectionId?: string;
      /** The reminder date of each secret field, in epoch ms. `null` clears one. */
      secretExpiry?: Record<string, number | null>;
      /** The access choices turned on. Undefined keeps the saved ones. */
      access?: readonly string[];
      /** Gets the connection the API saved, such as a new one's ID. */
      onSaved?: (connection: PluginConnectionSummary) => void;
      /**
       * The save turned editing work items on while the connection holds
       * changes: they wait for review, where the caller takes the user.
       */
      onHeldForReview?: (connectionId: string) => void;
      /**
       * The connection's process profiles, when the form changed them
       * (#1074). They live in the local data, saved once the plugin saved
       * the connection, or alone with `processOnly`, which asks no plugin.
       */
      process?: { settings: ProcessSettings | undefined };
      processOnly?: boolean;
    }
  /** Saves the Advanced section: Start and Memory ceiling. */
  | {
      type: "runtime";
      plugin: PluginManifest;
      settings: PluginRuntimeSettingsUpdate;
    }
  /** Turn back on, for a plugin that kept stopping. */
  | { type: "resume"; plugin: PluginManifest }
  | { type: "delete"; pluginId: string; connectionId: string }
  | {
      type: "removeSecrets";
      pluginId: string;
      connectionId: string;
      fieldIds: string[];
    }
  /** Deletes the connections and secrets of a plugin whose package is missing. */
  | { type: "removeMissingData"; pluginId: string; pluginName: string }
  /** Opens the vault again, to find out whether it works now. */
  | { type: "retryVault" }
  | { type: "sync"; pluginId: string; connectionId: string }
  | { type: "teamSync"; pluginId: string; connectionId: string }
  /** Sync now on a project source connection: its managed projects. */
  | { type: "projectSourceSync"; pluginId: string; connectionId: string }
  | { type: "install" }
  | { type: "system"; enabled: boolean }
  /** Lets unsigned plugins run, or deactivates every one of them. */
  | { type: "unsigned"; enabled: boolean }
  | { type: "unsignedProcesses"; enabled: boolean }
  | {
      type: "processAcceptance";
      pluginId: string;
      packageKey: string;
      accepted: boolean;
    }
  | { type: "download"; pluginId: string; sourceUrl?: string }
  /** Adds a source, or approves its current key: `keyFingerprint` is the one shown. */
  | { type: "addSource"; url: string; keyFingerprint: string | null }
  | { type: "removeSource"; url: string; name: string }
  | { type: "uninstall"; plugin: PluginManifest };

/** Fallback error text when a command fails with a non-Error value. */
const commandFailureMessages: Record<PluginSettingsCommand["type"], string> = {
  activate: "Unable to update the plugin.",
  runtime: "Unable to save the plugin's advanced settings.",
  resume: "Unable to turn the plugin back on.",
  save: "Unable to save the plugin connection.",
  delete: "Unable to delete the plugin connection.",
  removeSecrets: "Unable to remove the saved secret.",
  removeMissingData: "Unable to remove the saved connections and secrets.",
  retryVault: "Unable to open the vault again.",
  sync: "Unable to sync backlog items.",
  teamSync: "Unable to sync the team's projects.",
  projectSourceSync: "Unable to sync the managed projects.",
  install: "Unable to install the plugin.",
  system: "Unable to update the plugin system.",
  unsigned: "Unable to change unsigned plugins.",
  unsignedProcesses: "Unable to save the process setting.",
  processAcceptance: "Unable to save process acceptance.",
  download: "Unable to download the plugin.",
  addSource: "Unable to add the plugin source.",
  removeSource: "Unable to remove the plugin source.",
  uninstall: "Unable to uninstall the plugin.",
};

/** Read sources that can be superseded by a newer request, a background event, or a mutation. */
type SnapshotSource = "overview" | "shapes" | "catalog" | "settings";

interface PluginSettingsSnapshot {
  overview: PluginsOverview | null;
  catalog: PluginCatalogResponse | null;
  catalogSettings: PluginCatalogSettings;
  dataShapePlugins: ProjectDataShapePluginManifest[];
  displayEntries: PluginDisplayEntry[];
  pluginError: string | null;
  catalogError: string | null;
  /** The web build runs without the app API; the page shows one calm notice instead of errors. */
  pluginApiMissing: boolean;
  statusMessage: string | null;
  isMutatingPlugin: boolean;
}

/** The feature and tag a local plugin lists for each catalog capability. */
const localCapabilityListing: Record<
  PluginCatalogCapability,
  { feature: string; tag: string }
> = {
  connector: { feature: "work-item-sync", tag: "backlog" },
  codeHost: { feature: "pull-requests", tag: "code-host" },
  calendar: { feature: "calendar-events", tag: "calendar" },
  team: { feature: "project-sync", tag: "team" },
  projectSource: { feature: "project-source", tag: "project-source" },
  timeSync: { feature: "time-sync", tag: "time-sync" },
  agentTask: { feature: "agent-task", tag: "agent-task" },
  handoff: { feature: "agent-handoff", tag: "handoff" },
  schema: { feature: "project-data-shape", tag: "data-shape" },
};

function localCatalogEntry(
  plugin: PluginManifest | ProjectDataShapePluginManifest,
): PluginCatalogEntry {
  const declared = new Set<PluginCatalogCapability | null>(
    Object.entries(plugin.capabilities)
      .filter(([, value]) => value !== undefined)
      .map(
        ([key]) =>
          catalogCapabilityOfManifestKey[key as PluginManifestCapability] ??
          null,
      ),
  );
  const capabilities = pluginCatalogCapabilitySchema.options.filter(
    (capability) => declared.has(capability),
  );
  const features = capabilities.map(
    (capability) => localCapabilityListing[capability].feature,
  );
  return {
    id: plugin.id,
    title: plugin.displayName,
    description:
      plugin.description ?? "Locally installed Ajour plugin capability.",
    version: plugin.version,
    author: {
      name: "Local plugin",
      url: "https://github.com/les-cabochons/ajour",
    },
    license: {
      name: "See plugin package",
      spdxId: "LicenseRef-Plugin",
    },
    status: "available",
    compatibility: { pluginApiVersion: plugin.apiVersion },
    capabilities,
    features,
    tags: capabilities.map(
      (capability) => localCapabilityListing[capability].tag,
    ),
  };
}

function reconcileEntries(snapshot: PluginSettingsSnapshot) {
  const entries = new Map<string, PluginDisplayEntry>(
    (snapshot.catalog?.entries ?? []).map((catalog) => [
      catalog.id,
      { catalog },
    ]),
  );
  for (const group of snapshot.overview?.connectionGroups ?? []) {
    const current = entries.get(group.plugin.id);
    entries.set(group.plugin.id, {
      ...current,
      catalog: current?.catalog ?? localCatalogEntry(group.plugin),
      pluginGroup: group,
    });
  }
  for (const plugin of snapshot.dataShapePlugins) {
    const current = entries.get(plugin.id);
    entries.set(plugin.id, {
      ...current,
      catalog: current?.catalog ?? localCatalogEntry(plugin),
      dataShapePlugin: plugin,
    });
  }
  return Array.from(entries.values()).sort((left, right) =>
    left.catalog.title.localeCompare(right.catalog.title),
  );
}

/** Owns settings snapshot reconciliation and operation ordering; transports stay in their adapters. */
export function createPluginSettingsWorkflow(deps: PluginSettingsDependencies) {
  let snapshot: PluginSettingsSnapshot = {
    overview: deps.getCachedPluginsOverview(),
    catalog: null,
    catalogSettings: { refreshMinutes: 15, allowUnsignedInstalls: false },
    dataShapePlugins: [],
    displayEntries: [],
    pluginError: null,
    catalogError: null,
    pluginApiMissing: false,
    statusMessage: null,
    isMutatingPlugin: false,
  };
  snapshot.displayEntries = reconcileEntries(snapshot);
  const listeners = new Set<() => void>();
  // Generation rejects completions from a previous React subscription lifetime.
  // Source revisions reject older requests and requests superseded by events or mutations.
  let generation = 0;
  let active = true;
  const revisions: Record<SnapshotSource, number> = {
    overview: 0,
    shapes: 0,
    catalog: 0,
    settings: 0,
  };

  /** Starts a read of `source` and returns a check that is true only while no newer write replaced it. */
  const beginRead = (source: SnapshotSource) => {
    const epoch = generation;
    const revision = ++revisions[source];
    return () => epoch === generation && revision === revisions[source];
  };

  const update = (patch: Partial<PluginSettingsSnapshot>) => {
    if (!active) return;
    snapshot = { ...snapshot, ...patch };
    // A disabled master gate hides executable capabilities immediately.
    if (snapshot.overview?.pluginsEnabled === false)
      snapshot.dataShapePlugins = [];
    snapshot.displayEntries = reconcileEntries(snapshot);
    for (const listener of listeners) listener();
  };
  const receivePlugins = (overview: PluginsOverview) => {
    revisions.overview += 1;
    update({ overview, pluginError: null, pluginApiMissing: false });
  };
  const errorMessage = (error: unknown, fallback: string) =>
    error instanceof Error ? error.message : fallback;
  /** Patch for a failed API call: a missing API becomes the notice flag, anything else an error. */
  const pluginFailure = (
    error: unknown,
    fallback: string,
  ): Partial<PluginSettingsSnapshot> =>
    deps.isPluginApiMissing(error)
      ? { pluginApiMissing: true, pluginError: null }
      : { pluginError: errorMessage(error, fallback) };

  async function refreshPlugins() {
    const isLatest = beginRead("overview");
    try {
      const overview = await deps.getPluginsOverview();
      if (isLatest()) receivePlugins(overview);
    } catch (error) {
      if (isLatest())
        update(pluginFailure(error, "Unable to reach the app API."));
    }
  }

  async function refreshShapes() {
    const isLatest = beginRead("shapes");
    try {
      const dataShapePlugins = await deps.getProjectDataShapePlugins();
      if (isLatest()) update({ dataShapePlugins });
    } catch {
      if (isLatest()) update({ dataShapePlugins: [] });
    }
  }

  async function refreshCatalog() {
    const isLatest = beginRead("catalog");
    try {
      const catalog = await deps.getPluginCatalog();
      if (isLatest()) update({ catalog, catalogError: null });
    } catch (error) {
      if (isLatest())
        update({
          catalogError: errorMessage(
            error,
            "Unable to load the plugin catalog.",
          ),
        });
    }
  }

  /**
   * Whether the overview says the server will refuse a save for the plugin.
   * A plugin the overview doesn't list counts as one that won't refuse:
   * holding is the safe side.
   */
  function saveIsBlocked(pluginId: string) {
    const group = snapshot.overview?.connectionGroups.find(
      (candidate) => candidate.plugin.id === pluginId,
    );
    return (
      group !== undefined &&
      connectionSaveBlock(
        group,
        snapshot.overview?.pluginsEnabled !== false,
        snapshot.overview?.unsignedPluginsEnabled !== false,
      ) !== undefined
    );
  }

  /** The connection's label, for status lines, or `fallback` without one. */
  function connectionLabelOr(
    command: {
      pluginId: string;
      connectionId: string;
    },
    fallback: string,
  ) {
    return (
      snapshot.overview?.connectionGroups
        .find((group) => group.plugin.id === command.pluginId)
        ?.connections.find(
          (connection) => connection.id === command.connectionId,
        )?.label ?? fallback
    );
  }

  async function refresh() {
    await Promise.all([refreshPlugins(), refreshCatalog(), refreshShapes()]);
  }

  /**
   * Whether the save lets the connection upload estimates, which it could
   * not before. A connection the overview doesn't list yet counts as one
   * that couldn't: holding is the safe side.
   */
  function turnsEditingOn(command: {
    pluginId: string;
    connectionId?: string;
    access?: readonly string[];
  }) {
    if (!command.access) return false;
    const group = snapshot.overview?.connectionGroups.find(
      (candidate) => candidate.plugin.id === command.pluginId,
    );
    const choices = group?.connectionAccess ?? [];
    if (
      !connectionAllowsOperation(
        choices,
        command.access,
        ESTIMATE_PUSH_OPERATION,
      )
    ) {
      return false;
    }
    const before = group?.connections.find(
      (connection) => connection.id === command.connectionId,
    );
    return (
      !before ||
      !connectionAllowsOperation(
        choices,
        before.access,
        ESTIMATE_PUSH_OPERATION,
      )
    );
  }

  /** Runs one plugin operation at a time. Resolves false when skipped, cancelled, failed, or outlived. */
  async function execute(command: PluginSettingsCommand): Promise<boolean> {
    if (!active || snapshot.isMutatingPlugin) return false;
    const epoch = generation;
    const isCurrent = () => active && epoch === generation;
    update({
      isMutatingPlugin: true,
      statusMessage: null,
      pluginError: null,
    });
    const finish = (statusMessage: string, overview?: PluginsOverview) => {
      if (!isCurrent()) return;
      if (overview) receivePlugins(overview);
      update({ statusMessage });
    };
    try {
      switch (command.type) {
        case "activate": {
          // Turning the plugin on allows the access its page listed, for the
          // version the page showed: the API refuses if another is installed.
          const overview = await deps.setPluginEnabled(
            command.plugin.id,
            command.enabled,
            command.capability,
            command.enabled && !command.capability
              ? command.plugin.version
              : undefined,
          );
          finish(
            command.capability
              ? `${switchableCapabilityLabels[command.capability]} ${command.enabled ? "turned on" : "turned off"} for ${command.plugin.displayName}.`
              : `${command.plugin.displayName} ${command.enabled ? "activated" : "deactivated"}.`,
            overview,
          );
          break;
        }
        case "runtime": {
          const overview = await deps.setPluginRuntimeSettings(
            command.plugin.id,
            command.settings,
          );
          finish(
            `${command.plugin.displayName}'s Advanced settings saved.`,
            overview,
          );
          break;
        }
        case "resume": {
          const overview = await deps.resumePlugin(command.plugin.id);
          finish(`${command.plugin.displayName} turned back on.`, overview);
          break;
        }
        case "save": {
          if (command.processOnly && command.connectionId && command.process) {
            deps.setProcessSettings(
              command.connectionId,
              command.process.settings,
            );
            finish("Process saved.");
            break;
          }
          // Turning editing on is not approval to send what was held. Every
          // estimate the connection would upload is held before the save
          // goes, so a sync during it, or a quit, sends none of them. A save
          // the server will refuse, as the plugin is off or held for consent,
          // changes nothing, so it holds nothing either.
          const held =
            command.connectionId &&
            turnsEditingOn(command) &&
            !saveIsBlocked(command.pluginId)
              ? {
                  pluginId: command.pluginId,
                  connectionId: command.connectionId,
                }
              : undefined;
          if (held) deps.holdPendingEstimates(held);
          const result = await deps.savePluginConnection(
            command.pluginId,
            command.values,
            command.connectionId,
            command.secretExpiry,
            command.access,
          );
          finish(
            `${result.connection.label} connection ${command.connectionId ? "updated" : "added"}.`,
            result.overview,
          );
          if (command.process) {
            deps.setProcessSettings(
              result.connection.id,
              command.process.settings,
            );
          }
          if (isCurrent()) command.onSaved?.(result.connection);
          // The changes held, those just now and before, wait in Sync review.
          if (isCurrent() && held && deps.connectionHeldEditCount(held) > 0) {
            command.onHeldForReview?.(held.connectionId);
          }
          break;
        }
        case "delete": {
          const overview = await deps.deletePluginConnection(
            command.pluginId,
            command.connectionId,
          );
          // What it held goes with it, as its confirmation said.
          deps.discardConnectionHeldEdits({
            pluginId: command.pluginId,
            connectionId: command.connectionId,
          });
          finish("Connection removed.", overview);
          break;
        }
        case "removeSecrets": {
          const result = await deps.removeConnectionSecrets(
            command.pluginId,
            command.connectionId,
            command.fieldIds,
          );
          finish(
            `Removed the saved secret from ${result.connection.label}.`,
            result.overview,
          );
          break;
        }
        case "removeMissingData": {
          // Each connection goes the way a removed one does, which also
          // clears what the app kept of it locally. The plugin's agent task
          // settings and anything else left go with the last call.
          const group = snapshot.overview?.connectionGroups.find(
            (candidate) => candidate.plugin.id === command.pluginId,
          );
          for (const connection of group?.connections ?? []) {
            await deps.deletePluginConnection(command.pluginId, connection.id);
            deps.discardConnectionHeldEdits({
              pluginId: command.pluginId,
              connectionId: connection.id,
            });
          }
          finish(
            `${command.pluginName} connections and saved secrets removed.`,
            await deps.removeMissingPluginData(command.pluginId),
          );
          break;
        }
        case "retryVault": {
          const overview = await deps.retryVault();
          finish(
            overview.vault?.state === "available"
              ? "Ajour can protect credentials on this computer."
              : "Ajour still can't protect credentials on this computer.",
            overview,
          );
          break;
        }
        case "sync": {
          const result = await deps.syncBacklogConnection(
            command.pluginId,
            command.connectionId,
          );
          if (!isCurrent()) return false;
          await refreshPlugins();
          finish(describeBacklogSync(result));
          break;
        }
        case "teamSync": {
          const outcome = await deps.syncTeamConnection(
            command.pluginId,
            command.connectionId,
          );
          if (!isCurrent()) return false;
          await refreshPlugins();
          finish(describeTeamSync(connectionLabelOr(command, "Team"), outcome));
          break;
        }
        case "projectSourceSync": {
          const outcome = await deps.syncProjectSourceConnection(
            command.pluginId,
            command.connectionId,
            { trigger: "user" },
          );
          if (!isCurrent()) return false;
          await refreshPlugins();
          finish(
            describeProjectSourceSync(
              connectionLabelOr(
                command,
                outcome.kind === "applied" ? outcome.label : "Managed projects",
              ),
              outcome,
            ),
          );
          // Asked after the line, so the dialog opens on what the sync did.
          if (outcome.kind === "applied") {
            void deps.askSourceWaitingQuestions(
              outcome.label,
              outcome.waitingQuestions,
            );
          }
          break;
        }
        case "install": {
          const result = await deps.installPlugin();
          // A cancelled file picker returns null.
          if (!result) return false;
          finish(
            `${result.plugin.displayName} ${result.plugin.version} ${result.replaced ? "replaced the installed plugin" : "installed"}.${needsMoreAccess(result.overview, result.plugin.id)}`,
            result.overview,
          );
          break;
        }
        case "system": {
          const overview = await deps.setPluginSystemEnabled(command.enabled);
          if (!isCurrent()) return false;
          receivePlugins(overview);
          // Invalidate any shape discovery started before the gate changed.
          revisions.shapes += 1;
          if (command.enabled) await refreshShapes();
          finish(
            command.enabled
              ? "Plugins enabled. Each plugin has returned to its previous activation state."
              : "Plugins deactivated. Sync and plugin-provided schemas are paused.",
          );
          break;
        }
        case "unsignedProcesses": {
          finish(
            "Process setting saved.",
            await deps.setUnsignedPluginProcessesEnabled(command.enabled),
          );
          break;
        }
        case "processAcceptance": {
          finish(
            "Process acceptance saved.",
            await deps.setPluginProcessAcceptance(
              command.pluginId,
              command.packageKey,
              command.accepted,
            ),
          );
          break;
        }
        case "unsigned": {
          finish(
            command.enabled
              ? "Unsigned plugins can run again. Each one is back to its own activation."
              : "Unsigned plugins deactivated. Signed plugins keep running.",
            await deps.setUnsignedPluginsEnabled(command.enabled),
          );
          break;
        }
        case "addSource": {
          const catalog = await deps.addPluginSource(
            command.url,
            command.keyFingerprint,
          );
          if (!isCurrent()) return false;
          revisions.catalog += 1;
          update({ catalog, catalogError: null });
          const source = catalog.sources.find(
            (candidate) => candidate.url === command.url,
          );
          finish(
            `${source?.name ?? "The source"} is ${command.keyFingerprint ? "trusted with its key" : "added"}.`,
          );
          break;
        }
        case "removeSource": {
          const catalog = await deps.removePluginSource(command.url);
          if (!isCurrent()) return false;
          revisions.catalog += 1;
          update({ catalog, catalogError: null });
          finish(
            `${command.name} removed. Plugins you installed from it stay installed.`,
          );
          break;
        }
        case "download": {
          const outcome = await deps.downloadCatalogPlugin(
            command.pluginId,
            command.sourceUrl,
          );
          // Null: the person cancelled at the unsigned plugin warning.
          if (!outcome) return false;
          const { result } = outcome;
          // A download over an installed package is an update.
          finish(
            result.replaced
              ? `${result.plugin.displayName} updated to ${result.plugin.version}.${needsMoreAccess(result.overview, result.plugin.id)}`
              : `${result.plugin.displayName} ${result.plugin.version} downloaded. Review its access, then activate it when you are ready.`,
            result.overview,
          );
          break;
        }
        case "uninstall": {
          const result = await deps.uninstallPlugin(command.plugin.id);
          finish(
            `${command.plugin.displayName} uninstalled. Imported backlog items were preserved.`,
            result.overview,
          );
          break;
        }
      }
      return isCurrent();
    } catch (error) {
      if (epoch === generation) {
        const failure = pluginFailure(
          error,
          commandFailureMessages[command.type],
        );
        update(failure);
        // A refused sync can change what the rows say: the API marks a
        // rejected token (401), and answers 409 once a connection is paused.
        // Reading the overview clears the error, so it is shown again.
        if (
          command.type === "sync" ||
          command.type === "teamSync" ||
          command.type === "projectSourceSync"
        ) {
          void refreshPlugins().then(() => {
            if (isCurrent()) update(failure);
          });
        }
      }
      return false;
    } finally {
      if (epoch === generation) update({ isMutatingPlugin: false });
    }
  }

  /** Saves the catalog refresh interval. It does not wait for plugin operations, matching the catalog's own lifecycle. */
  async function setCatalogRefreshInterval(minutes: number) {
    const parsed = pluginCatalogRefreshMinutesSchema.safeParse(minutes);
    const refreshMinutes = parsed.success ? parsed.data : 15;
    // Supersede the startup settings read so a late response cannot revert this choice.
    const isLatest = beginRead("settings");
    try {
      const catalogSettings = await deps.configurePluginCatalog({
        ...snapshot.catalogSettings,
        refreshMinutes,
      });
      if (!isLatest()) return;
      update({
        catalogSettings,
        statusMessage:
          refreshMinutes === 0
            ? "Catalog will refresh at app launch and when you check for updates."
            : `Catalog refresh set to every ${refreshMinutes} minutes.`,
      });
    } catch (error) {
      if (isLatest())
        update({
          pluginError: errorMessage(
            error,
            "Unable to update catalog refresh settings.",
          ),
        });
    }
  }

  /** Allows installing unsigned plugins, each after a warning, or stops it. */
  async function setAllowUnsignedInstalls(allowUnsignedInstalls: boolean) {
    const isLatest = beginRead("settings");
    try {
      const catalogSettings = await deps.configurePluginCatalog({
        ...snapshot.catalogSettings,
        allowUnsignedInstalls,
      });
      if (!isLatest()) return;
      update({
        catalogSettings,
        statusMessage: allowUnsignedInstalls
          ? "Unsigned plugins can be installed. Ajour warns you each time."
          : "Unsigned plugins can't be installed.",
      });
    } catch (error) {
      if (isLatest())
        update({
          pluginError: errorMessage(
            error,
            "Unable to change unsigned plugin installs.",
          ),
        });
    }
  }

  return {
    getSnapshot: () => snapshot,
    /** Reads a source before it is added. Not a mutation: nothing waits on it. */
    inspectSource: (url: string) => deps.inspectPluginSource(url),
    setAllowUnsignedInstalls,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    clearFeedback: () => update({ pluginError: null, statusMessage: null }),
    refresh,
    execute,
    setCatalogRefreshInterval,
    connect() {
      active = true;
      generation += 1;
      update({ isMutatingPlugin: false });
      const unsubscribePlugins = deps.subscribePluginsOverview(receivePlugins);
      const unsubscribeCatalog = deps.subscribeCatalog((catalog) => {
        revisions.catalog += 1;
        update({ catalog, catalogError: null });
      });
      // The subscription keeps a cached overview current, so only an empty cache needs a request.
      if (!deps.getCachedPluginsOverview()) void refreshPlugins();
      void refreshCatalog();
      void refreshShapes();
      const isLatestSettings = beginRead("settings");
      void deps.getPluginCatalogSettings().then(
        (catalogSettings) => {
          if (isLatestSettings()) update({ catalogSettings });
        },
        (error: unknown) => {
          if (isLatestSettings())
            update({
              pluginError: errorMessage(
                error,
                "Unable to load catalog refresh settings.",
              ),
            });
        },
      );
      return () => {
        active = false;
        generation += 1;
        unsubscribePlugins();
        unsubscribeCatalog();
      };
    },
  };
}

/** The sentence that says a removal discards the held changes, or nothing. */
function describeHeldDiscard(heldCount: number) {
  return heldCount > 0
    ? `Its ${heldCount} ${heldCount === 1 ? "held change is" : "held changes are"} discarded and never sent.`
    : "";
}

/**
 * What removing a missing plugin's data deletes from this computer, for its
 * confirmation. The held changes of its connections go with them.
 */
export function describeMissingPluginRemoval(heldCount = 0) {
  const removal =
    "This deletes its saved connections and secrets from this computer, and the connections' local pull requests, calendar data and team data with them. Backlog items already synced stay.";
  const discarded = describeHeldDiscard(heldCount);
  return `${removal}${discarded ? ` ${discarded}` : ""} To use the plugin again, download it and add its connections again.`;
}

/**
 * What removing a connection deletes from this device, for its confirmation:
 * the saved pull requests of a code host and the remembered meetings of a
 * calendar. Imported backlog items and time entries stay.
 */
export function describeConnectionRemoval(
  plugin: {
    id: string;
    capabilities: {
      codeHost?: object;
      calendar?: object;
      team?: object;
      projectSource?: object;
    };
  },
  connectionId: string,
  state: Pick<
    LocalAppState,
    "pullRequests" | "calendarEventRules" | "projects"
  >,
  /** The changes the connection holds, which the removal discards. */
  heldCount = 0,
) {
  const ofConnection = (item: { pluginId: string; connectionId: string }) =>
    item.pluginId === plugin.id && item.connectionId === connectionId;
  const count = (value: number, one: string, many: string) =>
    `${value} ${value === 1 ? one : many}`;
  const losses = [
    ...(plugin.capabilities.codeHost
      ? [
          count(
            (state.pullRequests ?? []).filter(ofConnection).length,
            "saved pull request",
            "saved pull requests",
          ),
        ]
      : []),
    ...(plugin.capabilities.calendar
      ? [
          count(
            (state.calendarEventRules ?? []).filter(ofConnection).length,
            "remembered meeting",
            "remembered meetings",
          ),
        ]
      : []),
  ];
  const removed =
    losses.length > 0
      ? `This removes the connection and its ${losses.join(" and ")} from this device.`
      : "This removes the connection from this device.";
  // Changes held while editing was off go with it (#395).
  const discarded = describeHeldDiscard(heldCount);
  const withHeld = discarded ? `${removed} ${discarded}` : removed;
  // Its managed projects stay, as local projects (#505).
  const managed = plugin.capabilities.projectSource
    ? state.projects.filter(
        (project) => project.source?.connectionId === connectionId,
      ).length
    : 0;
  const removal =
    managed === 0
      ? withHeld
      : `${withHeld} Its ${count(managed, "managed project becomes a local project", "managed projects become local projects")} here, with ${managed === 1 ? "its" : "their"} tasks and time entries.`;
  if (!plugin.capabilities.team) return removal;
  const shared = state.projects.filter(
    (project) => project.team?.connectionId === connectionId,
  ).length;
  return shared === 0
    ? removal
    : `${removal} Its ${count(shared, "shared project", "shared projects")} become local here, with their tasks and time entries. The team keeps ${shared === 1 ? "it" : "them"}.`;
}

/**
 * The status line after a backlog sync, such as "Work · 2 staged · 1
 * refreshed · 0 skipped", with its estimate conflicts. An agent's
 * sync_connection says it too (#1171).
 */
export function describeBacklogSync(
  result: Awaited<ReturnType<typeof appApi.syncBacklogConnection>>,
) {
  const conflictCount = result.workItemUpdates.reduce(
    (sum, item) =>
      sum +
      Object.values(item.fields).filter((field) => field?.status === "conflict")
        .length,
    0,
  );
  const counts =
    result.mode === "backlog"
      ? [
          `${result.backlogImportedCount} imported`,
          `${result.backlogUpdatedCount} updated`,
        ]
      : [
          `${result.stagedCount} staged`,
          `${result.updatedCount} refreshed`,
          `${result.skippedCount} skipped`,
        ];
  return [
    result.connection.label,
    ...counts,
    ...(conflictCount
      ? [`${conflictCount} conflict${conflictCount === 1 ? "" : "s"}`]
      : []),
  ].join(" · ");
}

/** The status line after a team sync, such as "Acme · 2 added · 1 waits for you". */
export function describeTeamSync(label: string, outcome: TeamSyncOutcome) {
  const parts = [
    outcome.sentProjectCount ? `${outcome.sentProjectCount} sent` : null,
    outcome.createdProjectIds.length
      ? `${outcome.createdProjectIds.length} added`
      : null,
    outcome.updatedProjectIds.length
      ? `${outcome.updatedProjectIds.length} updated`
      : null,
    outcome.heldArrivals.length
      ? `${outcome.heldArrivals.length} ${outcome.heldArrivals.length === 1 ? "waits" : "wait"} for you`
      : null,
    outcome.unsendable.length
      ? `${outcome.unsendable.length} not sent: too long for the team`
      : null,
    outcome.incomplete ? "more at the next sync" : null,
  ].filter(Boolean);
  return [label, ...(parts.length ? parts : ["up to date"])].join(" · ");
}
