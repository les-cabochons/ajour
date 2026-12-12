import { PluginHandoffTemplates } from "./handoff-template-editor";
import { PluginHandoffConnections } from "./handoff-tool-connections";
import { PluginHandoffTools } from "./handoff-tool-features";
import { UnsignedProcessSwitch } from "./plugin-process-gates";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  SettingsLink,
  useOpenSettings,
} from "@/features/settings/settings-link";
import {
  RiArrowLeftLine as ArrowLeft,
  RiDeleteBinLine as Trash2,
  RiDownloadLine as Download,
  RiMoreLine as More,
  RiRefreshLine as RefreshCw,
  RiUpload2Line as Upload,
} from "@remixicon/react";
import { AppPanel, MessagePanel, SettingRow } from "@/components/app-surface";
import { isDesktopShell } from "@/lib/runtime";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { DisabledReason } from "@/components/disabled-reason";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { FieldGroup } from "@/components/ui/field";
import { OptionSelect } from "@/components/ui/option-select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getAppApiBaseUrl, getAppApiDescription } from "@/lib/app-api";
import { usePluginSettingsWorkflow } from "./use-plugin-settings-workflow";
import {
  describeConnectionRemoval,
  type PluginDisplayEntry,
} from "./plugin-settings-workflow";
import { useLocalState } from "@/lib/local-hooks";
import { countSourceItemTypes } from "@/domain/backlog/source-item-types";
import { overridableSourceProjects } from "@/domain/backlog/process-profiles";
import { connectionPeopleSource } from "@/domain/backlog/assignees";
import { assigneeSearch } from "@/features/backlog/assignee-search";
import type {
  PluginConnectionSummary,
  PluginFieldValues,
  PluginOverviewGroup,
  PluginManifest,
  PluginCatalogEntry,
  PluginCatalogSettings,
  SwitchableCapability,
} from "@ajour/shared";
import {
  connectionAgentAccess,
  isCapabilityActive,
  isCapabilitySwitchedOn,
  isSignedPlugin,
  pluginConnectionFormFields,
  pluginHasBacklog,
  pluginHasProjectSource,
  pluginHasTimeSync,
  pluginHasTeam,
  pluginRunsCode,
  syncsPullRequestsAutomatically,
} from "@ajour/shared";
import {
  connectionSaveBlock,
  createPluginFormState,
  expiryForSave,
  hasConnectionChanges,
  hasProcessChange,
  secretFieldIds,
  type PluginFormState,
} from "./plugin-form-state";
import { heldEditCount, useHeldEdits } from "@/lib/held-edits";
import {
  ConnectionAccessBadge,
  connectionEdits,
  HeldEditsLine,
} from "./connection-access-ui";
import {
  type PluginConnectionSection,
  type PluginReplaceTarget,
} from "./plugin-detail-search";
import { PluginCapabilitySwitches } from "./plugin-capability-switches";
import { PluginConnectionForm } from "./connection-form";
import { ProcessCopiesChangedLine } from "./process-section";
import {
  ConnectionStatusChip,
  ConnectionStatusNote,
} from "./connection-status-ui";
import { HeldArrivalsLine, TeamPickerDialog } from "./team-connection-ui";
import { HeldSourceProjectsLine } from "./project-source-review";
import { TimeSyncStatusLine } from "./time-sync-status";
import { PluginAgentTasks } from "./agent-task-settings";
import {
  CatalogAccessSection,
  PluginAccessSection,
  PluginAccessUpdatePanel,
} from "./plugin-access-section";
import {
  PluginAdvancedSettings,
  PluginSuspendedNotice,
} from "./plugin-runtime-settings";
import {
  canInstallCatalogPlugin,
  catalogOffersUpdate,
  isEntrySigned,
  PluginCapabilityBand,
  PluginCapabilityList,
  PluginIdentityMark,
  PluginInfoList,
  pluginCapabilitiesLabel,
  pluginCatalogFilters,
  type PluginCatalogFilter,
  UnsignedBadge,
} from "./plugin-catalog-ui";
import { PluginSourcesSection } from "./plugin-sources-ui";

/** The one notice Plugins shows when the web build runs without the app API. */
const PLUGINS_NEED_DESKTOP_APP = "Plugins need the desktop app.";

/**
 * What agents may do with the connection's comments and synced descriptions,
 * when the user allowed any.
 */
function agentAccessLabel(
  group: PluginOverviewGroup,
  connection: PluginConnectionSummary,
) {
  const connector = group.plugin.capabilities.connector;
  const comments = Boolean(connector?.comments);
  const descriptions = Boolean(connector?.description?.write);
  if (
    (!comments && !descriptions) ||
    !isCapabilitySwitchedOn(group, "connector")
  ) {
    return null;
  }
  switch (connectionAgentAccess(connection)) {
    case "read":
      return comments ? "Agents read comments" : null;
    case "readWrite":
      if (!comments) return "Agents change descriptions";
      return descriptions
        ? "Agents read and write comments and descriptions"
        : "Agents read and write comments";
    default:
      return null;
  }
}

/**
 * How the connection syncs, per capability that is on. Auto sync imports work
 * items straight to the backlog; without it they stage for review. Pull
 * requests have their own automatic sync.
 */
function syncModeLabel(
  group: PluginOverviewGroup,
  connection: PluginConnectionSummary,
) {
  const interval = `Auto every ${connection.autoSyncIntervalMinutes} min`;
  const backlogItems = connection.autoSync ? interval : "Stage for review";
  const pullRequests = syncsPullRequestsAutomatically(connection)
    ? interval
    : "Manual sync";
  const backlog = isCapabilitySwitchedOn(group, "connector");
  const codeHost = isCapabilitySwitchedOn(group, "codeHost");
  if (!backlog && !codeHost && isCapabilitySwitchedOn(group, "team")) {
    return interval;
  }
  if (backlog && codeHost && backlogItems !== pullRequests) {
    return `Backlog items: ${backlogItems} · Pull requests: ${pullRequests}`;
  }
  return backlog || !codeHost ? backlogItems : pullRequests;
}

/** An empty list as plain text in the list's place, with no frame. */
function EmptyListText({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <Empty className="items-start p-0 text-left">
      <EmptyHeader className="items-start gap-0.5">
        <EmptyTitle className="font-sans text-sm font-medium tracking-normal text-foreground">
          {title}
        </EmptyTitle>
        <EmptyDescription className="text-[13px]">{children}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/**
 * Downloads the plugin again from its source: a newer version, or a
 * compatible package over one Ajour cannot run. Replacing a package keeps its
 * connections and activation state.
 */
function UpdatePluginButton({
  title,
  canDownload,
  isMutating,
  onUpdate,
}: {
  title: string;
  canDownload: boolean;
  isMutating: boolean;
  onUpdate: () => void;
}) {
  return (
    <Button
      className="shrink-0"
      variant="outline"
      disabled={!canDownload || isMutating}
      title={
        canDownload
          ? undefined
          : "Updates are available in the production desktop app."
      }
      aria-label={`Update ${title}`}
      onClick={onUpdate}
    >
      <RefreshCw data-icon="inline-start" />
      Update
    </Button>
  );
}

/** What the page says while plugins can't run in a sandbox. */
const SANDBOX_OFF_TITLE =
  "Plugins are turned off: this computer can't run them in a sandbox";

/**
 * One catalog entry as a plain row: identity mark, name and status, the
 * description, a line of metadata, and the trailing action. Spacing between
 * rows separates entries; only hover paints a background. An installed plugin
 * Ajour cannot run shows why in place of the description, with Update as the
 * action when the catalog has a compatible package.
 */
function PluginCatalogRow({
  entry,
  canDownload,
  pluginsEnabled,
  unsignedPluginsEnabled,
  sandboxOffReason,
  isMutating,
  onDownload,
  onEnabledChange,
}: {
  entry: PluginDisplayEntry;
  canDownload: boolean;
  pluginsEnabled: boolean;
  unsignedPluginsEnabled: boolean;
  /** Set while plugins can't run in a sandbox: the switch can't be used. */
  sandboxOffReason?: string;
  isMutating: boolean;
  onDownload: () => void;
  onEnabledChange: (enabled: boolean) => void;
}) {
  const { catalog, pluginGroup, dataShapePlugin } = entry;
  const installed = Boolean(pluginGroup || dataShapePlugin);
  const unavailableReason = pluginGroup?.plugin.unavailableReason;
  const signed = isEntrySigned(
    catalog,
    pluginGroup?.plugin ?? (dataShapePlugin ? {} : undefined),
  );
  const offersUpdate = pluginGroup
    ? catalogOffersUpdate(catalog, pluginGroup.plugin)
    : false;
  const update = offersUpdate ? (
    <UpdatePluginButton
      title={catalog.title}
      canDownload={canDownload}
      isMutating={isMutating}
      onUpdate={onDownload}
    />
  ) : null;
  const version = pluginGroup?.plugin.version ?? dataShapePlugin?.version;
  const statusLabel = unavailableReason
    ? "Unavailable"
    : installed
      ? "Installed"
      : catalog.status === "coming-soon"
        ? "Coming soon"
        : catalog.status === "deprecated"
          ? "Deprecated"
          : "Available";

  return (
    <div className="-mx-2 flex items-center gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-[var(--hover-bg)]">
      <SettingsLink
        page={`plugins/${catalog.id}`}
        replace
        className="flex min-w-0 flex-1 items-start gap-3 rounded-[var(--control-radius)] outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
        aria-label={`View ${catalog.title}`}
      >
        <PluginIdentityMark
          entry={catalog}
          iconSvg={pluginGroup?.plugin.iconSvg ?? dataShapePlugin?.iconSvg}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 text-sm font-medium break-words text-foreground">
              {catalog.title}
            </span>
            {/* An installed plugin's switch says it all; the others say
                what they are, quietly (forms council round 6). */}
            {installed && !unavailableReason ? null : (
              <Badge variant="secondary">{statusLabel}</Badge>
            )}
            {signed ? null : <UnsignedBadge />}
          </span>
          <span className="line-clamp-2 text-[13px] leading-5 text-muted-foreground">
            {unavailableReason ?? catalog.description}
          </span>
          <span className="text-xs text-[var(--text-tertiary)]">
            {pluginCapabilitiesLabel(catalog)}
            {version ? ` · v${version}` : null}
            {offersUpdate && !unavailableReason
              ? ` · v${catalog.version} available`
              : null}
          </span>
        </span>
      </SettingsLink>
      {unavailableReason && offersUpdate ? (
        update
      ) : pluginGroup ? (
        <span className="flex shrink-0 items-center gap-3">
          {update}
          <DisabledReason
            label={`${pluginGroup.enabled ? "Deactivate" : "Activate"} ${catalog.title}`}
            reason={sandboxOffReason}
          >
            <Switch
              className="shrink-0"
              checked={pluginGroup.enabled}
              disabled={
                isMutating ||
                !pluginsEnabled ||
                (!unsignedPluginsEnabled && !signed) ||
                sandboxOffReason !== undefined ||
                pluginGroup.plugin.unavailableReason !== undefined
              }
              aria-label={`${pluginGroup.enabled ? "Deactivate" : "Activate"} ${catalog.title}`}
              onCheckedChange={onEnabledChange}
            />
          </DisabledReason>
        </span>
      ) : !installed && catalog.status === "available" ? (
        <Button
          className="shrink-0"

          variant="outline"
          disabled={
            !canDownload || isMutating || !canInstallCatalogPlugin(catalog)
          }
          title={
            !canInstallCatalogPlugin(catalog)
              ? "Packaged schema-plugin installation is not available in this Ajour version."
              : !canDownload
                ? "Downloads are available in the production desktop app."
                : undefined
          }
          aria-label={`Download ${catalog.title}`}
          onClick={onDownload}
        >
          <Download data-icon="inline-start" />
          Download
        </Button>
      ) : null}
    </div>
  );
}

function PluginsHeader({
  canInstall,
  isMutating,
  onInstall,
  filter,
  onFilterChange,
  pluginsEnabled,
  unsignedPluginsEnabled,
  allowUnsignedInstalls,
  unsignedPluginProcessesEnabled,
  onUnsignedPluginProcessesChange,
  refreshMinutes,
  canConfigureRefresh,
  onPluginsEnabledChange,
  onUnsignedPluginsEnabledChange,
  onAllowUnsignedInstallsChange,
  onRefreshMinutesChange,
  children,
}: {
  canInstall: boolean;
  isMutating: boolean;
  onInstall: () => void;
  filter: PluginCatalogFilter;
  onFilterChange: (filter: PluginCatalogFilter) => void;
  pluginsEnabled: boolean;
  unsignedPluginsEnabled: boolean;
  allowUnsignedInstalls: boolean;
  unsignedPluginProcessesEnabled: boolean;
  onUnsignedPluginProcessesChange: (enabled: boolean) => void;
  refreshMinutes: PluginCatalogSettings["refreshMinutes"];
  canConfigureRefresh: boolean;
  onPluginsEnabledChange: (enabled: boolean) => void;
  onUnsignedPluginsEnabledChange: (enabled: boolean) => void;
  onAllowUnsignedInstallsChange: (allow: boolean) => void;
  onRefreshMinutesChange: (
    refreshMinutes: PluginCatalogSettings["refreshMinutes"],
  ) => void;
  children: ReactNode;
}) {
  return (
    <Tabs
      value={filter}
      onValueChange={(value) => onFilterChange(value as PluginCatalogFilter)}
      className="contents"
    >
      <section className="settings-section">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="settings-section-desc">
              Discover extensions, download the ones you need, then activate and
              configure them locally.
            </p>
          </div>
          {canInstall ? (
            <Button
              variant="outline"
              disabled={isMutating || !allowUnsignedInstalls}
              title={
                allowUnsignedInstalls
                  ? undefined
                  : "A plugin from a file is unsigned. Allow installing unsigned plugins first."
              }
              onClick={onInstall}
            >
              <Upload data-icon="inline-start" />
              Install from file
            </Button>
          ) : null}
        </div>

        <AppPanel>
          <SettingRow
            label="Plugin system"
            description="Deactivating pauses every installed plugin without removing its data."
          >
            <Switch
              checked={pluginsEnabled}
              disabled={isMutating}
              aria-label={`${pluginsEnabled ? "Deactivate" : "Activate"} all plugins`}
              onCheckedChange={onPluginsEnabledChange}
            />
          </SettingRow>
          <SettingRow
            label="Allow installing unsigned plugins"
            description="Plugins from a file or from a source without an approved key. Ajour warns you before each one."
          >
            <Switch
              checked={allowUnsignedInstalls}
              disabled={!canConfigureRefresh}
              aria-label={`${allowUnsignedInstalls ? "Stop" : "Allow"} installing unsigned plugins`}
              onCheckedChange={onAllowUnsignedInstallsChange}
            />
          </SettingRow>
          <UnsignedProcessSwitch
            enabled={unsignedPluginProcessesEnabled}
            disabled={isMutating}
            onChange={onUnsignedPluginProcessesChange}
          />
          <SettingRow
            label="Deactivate unsigned plugins"
            description="Stops every installed unsigned plugin without removing it. Signed plugins keep running."
          >
            <Switch
              checked={!unsignedPluginsEnabled}
              disabled={isMutating || !pluginsEnabled}
              aria-label={
                unsignedPluginsEnabled
                  ? "Deactivate all unsigned plugins"
                  : "Let unsigned plugins run again"
              }
              onCheckedChange={(deactivate) =>
                onUnsignedPluginsEnabledChange(!deactivate)
              }
            />
          </SettingRow>
          <SettingRow label="Refresh catalog" labelFor="plugin-catalog-refresh">
            <OptionSelect
              id="plugin-catalog-refresh"
              className="w-36"
              value={String(refreshMinutes)}
              disabled={!canConfigureRefresh}
              onChange={(minutes) =>
                onRefreshMinutesChange(
                  Number(minutes) as PluginCatalogSettings["refreshMinutes"],
                )
              }
              options={[
                { value: "0", label: "At launch" },
                { value: "15", label: "Every 15 min" },
                { value: "30", label: "Every 30 min" },
                { value: "60", label: "Every hour" },
                { value: "240", label: "Every 4 hours" },
              ]}
            />
          </SettingRow>
        </AppPanel>
      </section>

      <section className="settings-section">
        <TabsList
          variant="line"
          aria-label="Filter plugins"
          // Seven filters: the row wraps instead of overflowing a narrow window.
          className="h-auto! max-w-full flex-wrap justify-start! gap-0 p-0 desktop:gap-1 desktop:p-1"
        >
          {pluginCatalogFilters.map(({ value, label }) => (
            <TabsTrigger
              key={value}
              value={value}
              className="px-1.5 desktop:px-3"
            >
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={filter} className="contents">
          {children}
        </TabsContent>
      </section>
    </Tabs>
  );
}

function AllPluginsLink() {
  return (
    <SettingsLink
      page="plugins"
      replace
      className="inline-flex w-fit items-center gap-1.5 rounded-[var(--control-radius)] text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30"
    >
      <ArrowLeft className="size-4" />
      All plugins
    </SettingsLink>
  );
}

/**
 * The top of a plugin's page: back link, identity, status badges, then any
 * notices and the capability band passed as children. No frame; the page's
 * sections follow with section spacing.
 */
function PluginDetailHeader({
  entry,
  iconSvg,
  action,
  badges,
  children,
}: {
  entry: PluginCatalogEntry;
  iconSvg?: string;
  action?: ReactNode;
  badges: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="settings-section">
      <AllPluginsLink />
      <div className="flex flex-col items-start gap-4 desktop:flex-row">
        <PluginIdentityMark
          entry={entry}
          iconSvg={iconSvg}
          className="size-14"
        />
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-semibold break-words text-foreground">
            {entry.title}
          </h1>
          <p className="mt-1 max-w-2xl text-sm leading-5 text-muted-foreground">
            {entry.description}
          </p>
          <p className="mt-2 text-xs text-[var(--text-tertiary)]">
            {entry.author.name} · {pluginCapabilitiesLabel(entry)} ·{" "}
            {entry.license.spdxId}
          </p>
        </div>
        {action ? <div className="w-full desktop:w-auto">{action}</div> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {badges}
      </div>
      {children}
    </section>
  );
}

export function SettingsPluginsPage({
  pluginId,
  replace,
  openSection,
}: {
  pluginId?: string;
  /** The secret the Vault sent the user to replace. */
  replace?: PluginReplaceTarget;
  /** A connection's section to open, as Group: Spec's link to Process. */
  openSection?: PluginConnectionSection;
}) {
  const state = useLocalState();
  const navigate = useNavigate();
  const openSettings = useOpenSettings();
  const heldEdits = useHeldEdits();
  const isDevelopmentBuild =
    window.ajourDesktop?.runtime?.developmentBuild === true;
  const canInstallPlugins =
    Boolean(window.ajourDesktop?.installPlugin) && !isDevelopmentBuild;
  const canUninstallPlugins =
    Boolean(window.ajourDesktop?.uninstallPlugin) && !isDevelopmentBuild;
  const canDownloadCatalogPlugins =
    Boolean(window.ajourDesktop?.downloadCatalogPlugin) && !isDevelopmentBuild;
  const {
    overview,
    catalog,
    catalogSettings,
    displayEntries,
    catalogError,
    pluginError,
    pluginApiMissing,
    statusMessage,
    isMutatingPlugin,
    workflow,
  } = usePluginSettingsWorkflow();
  const [catalogFilter, setCatalogFilter] =
    useState<PluginCatalogFilter>("all");
  const [formState, setFormState] = useState<PluginFormState | null>(null);
  const formInstances = useRef(0);
  /** The connection whose removal waits for the user's confirmation. */
  const [removing, setRemoving] = useState<{
    pluginId: string;
    connectionId: string;
    label: string;
    description: string;
  } | null>(null);
  /** The team connection whose picker is open. */
  const [teamPicker, setTeamPicker] = useState<{
    pluginId: string;
    connectionId: string;
    teamName: string;
  } | null>(null);

  const importedCountsByPlugin = useMemo(
    () =>
      state.workItems.reduce<Record<string, number>>((counts, workItem) => {
        if (workItem.source === "manual") {
          return counts;
        }

        counts[workItem.source] = (counts[workItem.source] ?? 0) + 1;
        return counts;
      }, {}),
    [state.workItems],
  );

  // The edited connection's source projects, which can override its process.
  const formSourceProjects = useMemo(
    () =>
      formState?.editingConnectionId
        ? overridableSourceProjects(
            state.workItems,
            formState.editingConnectionId,
          )
        : [],
    [state.workItems, formState?.editingConnectionId],
  );

  // The edited connection's agent accounts search the tracker's people
  // through one of its synced items; none while its plugin doesn't assign.
  const editingPluginId = formState?.pluginId;
  const editingConnectionId = formState?.editingConnectionId;
  const peopleSource = useMemo(
    () =>
      editingPluginId && editingConnectionId
        ? connectionPeopleSource(
            state.workItems,
            { pluginId: editingPluginId, connectionId: editingConnectionId },
            overview,
          )
        : { assigns: false as const },
    [state.workItems, editingPluginId, editingConnectionId, overview],
  );
  const { pluginId: peoplePluginId, sourceId: peopleSourceId } =
    (peopleSource.assigns ? peopleSource.source : undefined) ?? {};
  const peopleSearchOff =
    peopleSource.assigns && peopleSource.source?.peopleSearchOff;
  const formAgentAccounts = useMemo(
    () =>
      !peopleSource.assigns
        ? undefined
        : peoplePluginId && peopleSourceId && editingConnectionId
          ? {
              search: assigneeSearch({
                pluginId: peoplePluginId,
                connectionId: editingConnectionId,
                sourceId: peopleSourceId,
                ...(peopleSearchOff ? { peopleSearchOff: true as const } : {}),
              }),
            }
          : {},
    [
      peopleSource.assigns,
      peoplePluginId,
      peopleSourceId,
      editingConnectionId,
      peopleSearchOff,
    ],
  );

  // The item types of the edited connection's items, for its fields by type.
  const formItemTypes = useMemo(
    () =>
      formState?.editingConnectionId
        ? countSourceItemTypes(
            state.workItems,
            formState.pluginId,
            formState.editingConnectionId,
          )
        : [],
    [state.workItems, formState?.pluginId, formState?.editingConnectionId],
  );

  const pluginGroups = overview?.connectionGroups ?? [];
  const filteredDisplayEntries = displayEntries.filter(
    (entry) =>
      catalogFilter === "all" ||
      entry.catalog.capabilities.includes(catalogFilter),
  );
  const pluginsById = useMemo(
    () =>
      new Map(
        (overview?.plugins ?? []).map((plugin) => [plugin.id, plugin] as const),
      ),
    [overview?.plugins],
  );
  const activePlugin = formState
    ? (pluginGroups.find((group) => group.plugin.id === formState.pluginId)
        ?.plugin ?? pluginsById.get(formState.pluginId))
    : undefined;

  const handlePluginActivation = (
    group: PluginOverviewGroup,
    enabled: boolean,
    capability?: SwitchableCapability,
  ) =>
    workflow.execute({
      type: "activate",
      plugin: group.plugin,
      enabled,
      capability,
    });

  const accessChoicesOf = (pluginId: string) =>
    pluginGroups.find((group) => group.plugin.id === pluginId)
      ?.connectionAccess ?? [];

  const handleCreate = (plugin: PluginManifest) => {
    workflow.clearFeedback();
    setFormState(
      createPluginFormState(
        (formInstances.current += 1),
        plugin,
        undefined,
        undefined,
        accessChoicesOf(plugin.id),
      ),
    );
  };

  /**
   * Opens the connection's form. `replaceFieldId` opens that secret's Replace
   * at once; without it, a secret the service refused opens its own.
   */
  const handleEdit = (
    plugin: PluginManifest,
    connection: PluginConnectionSummary,
    replaceFieldId?: string,
  ) => {
    workflow.clearFeedback();
    setFormState(
      createPluginFormState(
        (formInstances.current += 1),
        plugin,
        connection,
        replaceFieldId ??
          connection.secretFields?.find((secret) => secret.state === "rejected")
            ?.id,
        accessChoicesOf(plugin.id),
        state.processProfiles?.[connection.id],
      ),
    );
  };

  // The Vault's Replace opens the connection's form with Replace open, once
  // the overview lists the connection.
  const openedReplace = useRef<string | null>(null);
  useEffect(() => {
    if (!replace?.connectionId || !pluginId) return;
    const key = `${pluginId}/${replace.connectionId}/${replace.fieldId}`;
    if (openedReplace.current === key) return;
    const group = pluginGroups.find(
      (candidate) => candidate.plugin.id === pluginId,
    );
    const connection = group?.connections.find(
      (candidate) => candidate.id === replace.connectionId,
    );
    if (!group || !connection) return;
    openedReplace.current = key;
    handleEdit(group.plugin, connection, replace.fieldId);
  }, [pluginGroups, pluginId, replace]);

  // Backlog's Group: Spec opens the connection's form at its Process
  // section, once the overview lists the connection.
  const openedSection = useRef<string | null>(null);
  const [focusSection, setFocusSection] = useState<PluginConnectionSection>();
  useEffect(() => {
    if (!openSection || !pluginId) return;
    const key = `${pluginId}/${openSection.connectionId}/${openSection.section}`;
    if (openedSection.current === key) return;
    const group = pluginGroups.find(
      (candidate) => candidate.plugin.id === pluginId,
    );
    const connection = group?.connections.find(
      (candidate) => candidate.id === openSection.connectionId,
    );
    if (!group || !connection) return;
    openedSection.current = key;
    handleEdit(group.plugin, connection);
    setFocusSection({
      connectionId: connection.id,
      section: openSection.section,
    });
  }, [pluginGroups, pluginId, openSection]);

  const handleSave = async () => {
    if (!formState || !activePlugin) return;
    let saved: PluginConnectionSummary | undefined;
    let heldForReview: string | undefined;
    const completed = await workflow.execute({
      type: "save",
      pluginId: formState.pluginId,
      values: formState.values,
      // Only the dates the user changed, and those of secrets pasted anew.
      secretExpiry: expiryForSave(
        formState.expiry,
        formState.initialExpiry,
        secretFieldIds(activePlugin).filter(
          (id) => String(formState.values[id] ?? "").trim() !== "",
        ),
      ),
      connectionId: formState.editingConnectionId ?? undefined,
      ...(accessChoicesOf(formState.pluginId).length > 0
        ? { access: formState.access }
        : {}),
      onSaved: (connection) => {
        saved = connection;
      },
      // Changes made while editing was off wait in Sync review.
      onHeldForReview: (connectionId) => {
        heldForReview = connectionId;
      },
      // The process lives in the local data: changing only it runs no plugin.
      ...(hasProcessChange(formState)
        ? {
            process: { settings: formState.process },
            processOnly: !hasConnectionChanges(activePlugin, formState),
          }
        : {}),
    });
    if (!completed) return;
    setFormState(null);
    if (heldForReview) {
      void openSettings({
        page: "sync-review",
        search: { held: heldForReview },
      });
      return;
    }
    // A new project source brings its projects at once, not at the next tick.
    if (
      !formState.editingConnectionId &&
      saved &&
      pluginHasProjectSource(activePlugin)
    ) {
      await workflow.execute({
        type: "projectSourceSync",
        pluginId: formState.pluginId,
        connectionId: saved.id,
      });
    }
    if (formState.editingConnectionId || !pluginHasTeam(activePlugin)) return;
    if (!saved) return;
    const added = saved;
    // The first sync brings the team's projects and holds the ones whose name
    // a local project has; the picker then links or adds them. A failed sync
    // leaves the connection saved, with its error, and no picker: Sync again,
    // then Choose projects.
    const synced = await workflow.execute({
      type: "teamSync",
      pluginId: formState.pluginId,
      connectionId: added.id,
    });
    if (!synced) return;
    setTeamPicker({
      pluginId: formState.pluginId,
      connectionId: added.id,
      teamName: added.tenantLabel,
    });
  };

  const handleDelete = async (pluginId: string, connectionId: string) => {
    if (await workflow.execute({ type: "delete", pluginId, connectionId })) {
      if (
        formState?.editingConnectionId === connectionId &&
        formState.pluginId === pluginId
      ) {
        setFormState(null);
      }
    }
  };
  const handleDownloadPlugin = (entry: PluginCatalogEntry) =>
    workflow.execute({
      type: "download",
      pluginId: entry.id,
      sourceUrl: entry.source?.url,
    });
  const unsignedPluginsEnabled = overview?.unsignedPluginsEnabled ?? true;
  const handleUninstallPlugin = async (group: PluginOverviewGroup) => {
    if (await workflow.execute({ type: "uninstall", plugin: group.plugin }))
      setFormState(null);
  };

  // While plugins can't run in a sandbox, none can be turned on or off:
  // a click would store a choice the user can't see take effect.
  const sandboxOffReason =
    overview?.sandbox?.state === "off" ? SANDBOX_OFF_TITLE : undefined;

  const renderMessages = () =>
    pluginApiMissing ? (
      <MessagePanel>{PLUGINS_NEED_DESKTOP_APP}</MessagePanel>
    ) : (
      <>
        {overview?.sandbox?.state === "off" ? (
          <MessagePanel tone="warning">
            <p className="font-medium">{SANDBOX_OFF_TITLE}</p>
            <p>{overview.sandbox.reason}</p>
          </MessagePanel>
        ) : null}
        {statusMessage ? <MessagePanel>{statusMessage}</MessagePanel> : null}
        {pluginError ? (
          <MessagePanel tone="warning">{pluginError}</MessagePanel>
        ) : null}
        {catalog?.warning ? (
          <MessagePanel tone="warning">
            Some plugin sources couldn't be read, so Ajour shows what it saved
            from them last. They refresh when they are reachable.
          </MessagePanel>
        ) : null}
        {catalog?.skippedPluginIds?.length ? (
          <MessagePanel>
            {`Ajour can't show these plugins: ${catalog.skippedPluginIds.join(", ")}. Another source lists them first, or they need a newer Ajour.`}
          </MessagePanel>
        ) : null}
        {catalogError ? (
          // The web build has no catalog: that is a notice, not a failure.
          <MessagePanel tone={isDesktopShell ? "warning" : "default"}>
            {catalogError}
          </MessagePanel>
        ) : null}
      </>
    );

  const renderPluginDetail = (
    entry: PluginCatalogEntry,
    group: PluginOverviewGroup,
  ) => {
    const groupFormState =
      formState?.pluginId === group.plugin.id ? formState : null;
    const { unavailableReason } = group.plugin;
    const signed = isSignedPlugin(group.plugin);
    const blockedAsUnsigned = !unsignedPluginsEnabled && !signed;
    // Saving runs the plugin, so it waits until the plugin may run (on, its
    // access allowed, and signed or unsigned plugins on); the form says so
    // and names the way out.
    const saveBlock = unavailableReason
      ? undefined
      : connectionSaveBlock(
          group,
          overview?.pluginsEnabled !== false,
          unsignedPluginsEnabled,
        );
    const offersUpdate =
      catalogOffersUpdate(entry, group.plugin) && canDownloadCatalogPlugins;
    const update = (
      <UpdatePluginButton
        title={entry.title}
        canDownload={canDownloadCatalogPlugins}
        isMutating={isMutatingPlugin}
        onUpdate={() => void handleDownloadPlugin(entry)}
      />
    );

    // The form takes the place of the connection it edits, so the page
    // never shows that connection twice.
    const editedConnection = group.connections.find(
      (connection) => connection.id === groupFormState?.editingConnectionId,
    );
    const connectionForm = groupFormState ? (
      <PluginConnectionForm
        group={group}
        form={groupFormState}
        itemTypes={formItemTypes}
        sourceProjects={formSourceProjects}
        agentAccounts={formAgentAccounts}
        setForm={setFormState}
        connection={editedConnection}
        focusSection={
          editedConnection && focusSection?.connectionId === editedConnection.id
            ? focusSection.section
            : undefined
        }
        vault={overview?.vault}
        isMutating={isMutatingPlugin}
        saveHint={saveBlock?.hint}
        heldCount={
          groupFormState.editingConnectionId
            ? heldEditCount(
                heldEdits,
                group.plugin.id,
                groupFormState.editingConnectionId,
              )
            : 0
        }
        now={Date.now()}
        status={
          editedConnection ? (
            <>
              <ConnectionStatusChip
                group={group}
                connection={editedConnection}
                pluginsEnabled={overview?.pluginsEnabled !== false}
              />
              <div className="basis-full empty:hidden">
                <ConnectionStatusNote
                  group={group}
                  connection={editedConnection}
                  pluginsEnabled={overview?.pluginsEnabled !== false}
                />
              </div>
            </>
          ) : undefined
        }
        onCancel={() => setFormState(null)}
        onSave={() => void handleSave()}
        onRemoveSecret={(fieldId) =>
          groupFormState.editingConnectionId
            ? void workflow.execute({
                type: "removeSecrets",
                pluginId: group.plugin.id,
                connectionId: groupFormState.editingConnectionId,
                fieldIds: [fieldId],
              })
            : undefined
        }
      />
    ) : null;

    return (
      <>
        <PluginDetailHeader
          entry={entry}
          iconSvg={group.plugin.iconSvg}
          action={
            unavailableReason && offersUpdate ? (
              update
            ) : unavailableReason && canInstallPlugins ? (
              <Button
                variant="outline"
                disabled={
                  isMutatingPlugin || !catalogSettings.allowUnsignedInstalls
                }
                title={
                  catalogSettings.allowUnsignedInstalls
                    ? undefined
                    : "A plugin from a file is unsigned. Allow installing unsigned plugins first."
                }
                onClick={() => void workflow.execute({ type: "install" })}
              >
                <Upload data-icon="inline-start" />
                Update from file
              </Button>
            ) : (
              <div className="flex w-full items-center justify-between gap-3 desktop:w-auto desktop:justify-end">
                {offersUpdate ? update : null}
                <span className="text-sm text-muted-foreground">
                  {group.enabled ? "Active" : "Inactive"}
                </span>
                <DisabledReason
                  label={`${group.enabled ? "Deactivate" : "Activate"} ${entry.title}`}
                  reason={sandboxOffReason}
                >
                  <Switch
                    checked={group.enabled}
                    disabled={
                      isMutatingPlugin ||
                      overview?.pluginsEnabled === false ||
                      sandboxOffReason !== undefined ||
                      blockedAsUnsigned ||
                      group.plugin.unavailableReason !== undefined
                    }
                    aria-label={`${group.enabled ? "Deactivate" : "Activate"} ${entry.title}`}
                    onCheckedChange={(enabled) =>
                      void handlePluginActivation(group, enabled)
                    }
                  />
                </DisabledReason>
              </div>
            )
          }
          badges={
            <>
              {unavailableReason ? (
                <Badge variant="secondary">Unavailable</Badge>
              ) : null}
              {signed ? null : <UnsignedBadge />}
              {/* The switch says Active; the facts read as one quiet line. */}
              <span>
                Version {group.plugin.version}
                {offersUpdate && !unavailableReason
                  ? ` · ${entry.version} available`
                  : ""}
                {" · "}
                {group.connections.length} connection
                {group.connections.length === 1 ? "" : "s"}
                {pluginHasBacklog(group.plugin)
                  ? ` · ${importedCountsByPlugin[group.plugin.id] ?? 0} backlog items`
                  : ""}
              </span>
            </>
          }
        >
          {unavailableReason ? (
            <MessagePanel tone="warning">
              <p>{unavailableReason}</p>
              <p>
                Updating keeps your saved connections and activation settings.
              </p>
            </MessagePanel>
          ) : null}
          <PluginAccessUpdatePanel
            group={group}
            disabled={isMutatingPlugin || overview?.pluginsEnabled === false}
            onAllow={() => void handlePluginActivation(group, true)}
          />
          <PluginSuspendedNotice
            group={group}
            disabled={isMutatingPlugin}
            onTurnBackOn={() =>
              void workflow.execute({ type: "resume", plugin: group.plugin })
            }
          />
          {renderMessages()}
        </PluginDetailHeader>

        {overview?.pluginsEnabled === false ? (
          <MessagePanel tone="warning">
            The plugin system is deactivated. All plugin execution and sync are
            paused until you enable it from the Plugins catalog.
          </MessagePanel>
        ) : blockedAsUnsigned ? (
          <MessagePanel tone="warning">
            Unsigned plugins are deactivated, and this one is unsigned. Turn off
            Deactivate unsigned plugins in Plugins to run it again.
          </MessagePanel>
        ) : !group.enabled && !unavailableReason && !group.pendingAccess ? (
          <MessagePanel>
            This plugin is inactive. Its saved connections and imported data are
            preserved, but sync is paused until you reactivate it.
          </MessagePanel>
        ) : null}

        <PluginCapabilitySwitches
          group={group}
          title={entry.title}
          disabled={
            isMutatingPlugin ||
            overview?.pluginsEnabled === false ||
            sandboxOffReason !== undefined ||
            Boolean(unavailableReason)
          }
          onChange={(capability, enabled) =>
            void handlePluginActivation(group, enabled, capability)
          }
        />

        {pluginRunsCode(group.plugin) ? (
          <section className="settings-section">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="settings-section-title">Configuration</h2>
                <p className="settings-section-desc mt-1">
                  Manage the local connections used by this plugin.
                  {saveBlock ? ` ${saveBlock.hint}` : ""}
                </p>
              </div>
              <Button
                // Opening a form is not finishing one: outline, as every
                // button that opens a form or adds a row (forms council round 3).
                variant="outline"
                disabled={
                  isMutatingPlugin ||
                  overview?.pluginsEnabled === false ||
                  !group.enabled ||
                  Boolean(unavailableReason)
                }
                onClick={() => handleCreate(group.plugin)}
              >
                Add a connection
              </Button>
            </div>

            {groupFormState && !groupFormState.editingConnectionId
              ? connectionForm
              : null}

            {group.connections.length === 0 ? (
              <AppPanel>
                <EmptyListText title="No connections yet">
                  Add a {group.plugin.displayName} connection to configure its
                  source and sync behavior.
                </EmptyListText>
              </AppPanel>
            ) : (
              // One cell per connection; the one being edited shows its
              // form in its place.
              <AppPanel>
                {group.connections.map((connection) =>
                  connection.id === groupFormState?.editingConnectionId ? (
                    <div key={connection.id}>{connectionForm}</div>
                  ) : (
                    <div
                      key={connection.id}
                      className="flex flex-col gap-3 desktop:flex-row desktop:items-start desktop:justify-between desktop:gap-8"
                    >
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                          <h3 className="min-w-0 text-sm font-medium break-words text-foreground">
                            {connection.label}
                          </h3>
                          <ConnectionStatusChip
                            group={group}
                            connection={connection}
                            pluginsEnabled={overview?.pluginsEnabled !== false}
                          />
                          <Badge variant="outline">
                            {syncModeLabel(group, connection)}
                          </Badge>
                          {agentAccessLabel(group, connection) ? (
                            <Badge variant="outline">
                              {agentAccessLabel(group, connection)}
                            </Badge>
                          ) : null}
                          <ConnectionAccessBadge
                            group={group}
                            connection={connection}
                          />
                        </div>
                        {/* A tenant named like its connection says nothing new. */}
                        {connection.tenantLabel.trim().toLowerCase() !==
                        connection.label.trim().toLowerCase() ? (
                          <p className="text-[13px] break-words text-muted-foreground">
                            {connection.tenantLabel}
                          </p>
                        ) : null}
                        {!connection.autoSync &&
                        pluginHasBacklog(group.plugin) ? (
                          <p className="text-xs text-[var(--text-tertiary)]">
                            {connection.pendingImportCount} staged ·{" "}
                            {connection.selectedImportCount} selected
                          </p>
                        ) : null}
                        {pluginHasTeam(group.plugin) ? (
                          <HeldArrivalsLine
                            count={
                              state.teamConnections?.[connection.id]
                                ?.heldArrivals.length ?? 0
                            }
                          />
                        ) : null}
                        {pluginHasProjectSource(group.plugin) ? (
                          <HeldSourceProjectsLine
                            count={
                              state.projectSources?.[connection.id]?.held
                                .length ?? 0
                            }
                          />
                        ) : null}
                        {pluginHasTimeSync(group.plugin) ? (
                          <TimeSyncStatusLine
                            timeSync={state.timeSyncs?.[connection.id]}
                          />
                        ) : null}
                        <HeldEditsLine
                          count={heldEditCount(
                            heldEdits,
                            group.plugin.id,
                            connection.id,
                          )}
                          editing={connectionEdits(group, connection)}
                          connectionId={connection.id}
                        />
                        <ProcessCopiesChangedLine
                          profiles={
                            group.plugin.capabilities.connector
                              ?.processProfiles ?? []
                          }
                          settings={state.processProfiles?.[connection.id]}
                        />
                        <ConnectionStatusNote
                          group={group}
                          connection={connection}
                          pluginsEnabled={overview?.pluginsEnabled !== false}
                        />
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Button
                          variant="outline"
                          disabled={
                            isMutatingPlugin || Boolean(unavailableReason)
                          }
                          onClick={() => handleEdit(group.plugin, connection)}
                        >
                          Edit
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`More actions for ${connection.label}`}
                              />
                            }
                          >
                            <More />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="min-w-44">
                            {pluginHasBacklog(group.plugin) ? (
                              <DropdownMenuItem
                                disabled={
                                  isMutatingPlugin ||
                                  overview?.pluginsEnabled === false ||
                                  !isCapabilityActive(group, "connector") ||
                                  Boolean(connection.paused)
                                }
                                onClick={() =>
                                  void workflow.execute({
                                    type: "sync",
                                    pluginId: group.plugin.id,
                                    connectionId: connection.id,
                                  })
                                }
                              >
                                Sync now
                              </DropdownMenuItem>
                            ) : null}
                            {pluginHasTeam(group.plugin) ? (
                              <>
                                <DropdownMenuItem
                                  disabled={
                                    isMutatingPlugin ||
                                    overview?.pluginsEnabled === false ||
                                    !isCapabilityActive(group, "team") ||
                                    Boolean(connection.paused)
                                  }
                                  onClick={() =>
                                    void workflow.execute({
                                      type: "teamSync",
                                      pluginId: group.plugin.id,
                                      connectionId: connection.id,
                                    })
                                  }
                                >
                                  {pluginHasBacklog(group.plugin)
                                    ? "Sync projects"
                                    : "Sync now"}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  disabled={
                                    isMutatingPlugin ||
                                    !isCapabilityActive(group, "team")
                                  }
                                  onClick={() =>
                                    setTeamPicker({
                                      pluginId: group.plugin.id,
                                      connectionId: connection.id,
                                      teamName: connection.tenantLabel,
                                    })
                                  }
                                >
                                  Choose projects
                                </DropdownMenuItem>
                              </>
                            ) : null}
                            {pluginHasProjectSource(group.plugin) ? (
                              <DropdownMenuItem
                                disabled={
                                  isMutatingPlugin ||
                                  overview?.pluginsEnabled === false ||
                                  !isCapabilityActive(group, "projectSource") ||
                                  Boolean(connection.paused)
                                }
                                onClick={() =>
                                  void workflow.execute({
                                    type: "projectSourceSync",
                                    pluginId: group.plugin.id,
                                    connectionId: connection.id,
                                  })
                                }
                              >
                                {pluginHasBacklog(group.plugin) ||
                                pluginHasTeam(group.plugin)
                                  ? "Sync managed projects"
                                  : "Sync now"}
                              </DropdownMenuItem>
                            ) : null}
                            {pluginHasBacklog(group.plugin) ||
                            pluginHasTeam(group.plugin) ||
                            pluginHasProjectSource(group.plugin) ? (
                              <DropdownMenuSeparator />
                            ) : null}
                            <DropdownMenuItem
                              variant="destructive"
                              disabled={isMutatingPlugin}
                              onClick={() => {
                                const held = heldEditCount(
                                  heldEdits,
                                  group.plugin.id,
                                  connection.id,
                                );
                                // Records go with it, or held changes: the
                                // user confirms that first.
                                if (
                                  group.plugin.capabilities.codeHost ||
                                  group.plugin.capabilities.calendar ||
                                  group.plugin.capabilities.team ||
                                  group.plugin.capabilities.projectSource ||
                                  held > 0
                                ) {
                                  setRemoving({
                                    pluginId: group.plugin.id,
                                    connectionId: connection.id,
                                    label: connection.label,
                                    description: describeConnectionRemoval(
                                      group.plugin,
                                      connection.id,
                                      state,
                                      held,
                                    ),
                                  });
                                } else {
                                  void handleDelete(
                                    group.plugin.id,
                                    connection.id,
                                  );
                                }
                              }}
                            >
                              Remove
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                  ),
                )}
              </AppPanel>
            )}
          </section>
        ) : null}

        {unavailableReason || group.missing ? null : (
          <PluginAccessSection
            group={group}
            now={Date.now()}
            processDisabled={isMutatingPlugin}
            onProcessAcceptanceChange={(accepted) => {
              if (group.processGate)
                void workflow.execute({
                  type: "processAcceptance",
                  pluginId: group.plugin.id,
                  packageKey: group.processGate.packageKey,
                  accepted,
                });
            }}
          />
        )}

        <section className="settings-section">
          <h2 className="settings-section-title">Features</h2>
          <PluginCapabilityList entry={entry} />
        </section>

        <section className="settings-section">
          <h2 className="settings-section-title">Information</h2>
          <PluginInfoList
            entry={entry}
            version={group.plugin.version}
            installed={group.plugin}
          />
        </section>

        <AlertDialog
          open={removing?.pluginId === group.plugin.id}
          onOpenChange={(open) => {
            if (!open) setRemoving(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove {removing?.label}?</AlertDialogTitle>
              <AlertDialogDescription>
                {removing?.description}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  if (removing) {
                    void handleDelete(removing.pluginId, removing.connectionId);
                  }
                  setRemoving(null);
                }}
              >
                Remove connection
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {teamPicker && teamPicker.pluginId === group.plugin.id ? (
          <TeamPickerDialog
            open
            onOpenChange={(open) => {
              if (!open) setTeamPicker(null);
            }}
            connectionId={teamPicker.connectionId}
            teamName={teamPicker.teamName}
            onApplied={() =>
              void workflow.execute({
                type: "teamSync",
                pluginId: teamPicker.pluginId,
                connectionId: teamPicker.connectionId,
              })
            }
          />
        ) : null}

        {group.plugin.capabilities.handoff ? (
          <>
            <PluginHandoffTools
              pluginId={group.plugin.id}
              tools={group.plugin.capabilities.handoff.tools}
            />
            <PluginHandoffConnections
              pluginId={group.plugin.id}
              tools={group.plugin.capabilities.handoff.tools}
              connections={group.connections}
            />
            <PluginHandoffTemplates pluginId={group.plugin.id} />
          </>
        ) : null}
        {group.plugin.capabilities.agentTask ? (
          <PluginAgentTasks
            pluginId={group.plugin.id}
            tasks={group.plugin.capabilities.agentTask.tasks}
            replaceFieldId={
              replace?.connectionId ? undefined : replace?.fieldId
            }
            vault={overview?.vault}
          />
        ) : null}

        {canUninstallPlugins ? (
          <section className="settings-section">
            <h2 className="settings-section-title">Uninstall plugin</h2>
            <p className="settings-section-desc">
              Remove the plugin package and its saved connections from this
              device. Imported backlog items will remain available.
            </p>
            <AppPanel>
              <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3">
                <p className="max-w-[62ch] min-w-0 flex-1 basis-64 text-[13px] text-muted-foreground">
                  Deactivate the plugin instead if you want to keep its
                  configuration for later.
                </p>
                <AlertDialog>
                  <AlertDialogTrigger
                    render={
                      <Button
                        variant="destructive"
                        disabled={isMutatingPlugin}
                      />
                    }
                  >
                    <Trash2 data-icon="inline-start" />
                    Uninstall
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>
                        Uninstall {group.plugin.displayName}?
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        This removes the plugin package, saved connections,
                        credentials, staged imports, and source states. Already
                        imported backlog items are preserved.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        variant="destructive"
                        disabled={isMutatingPlugin}
                        onClick={() => void handleUninstallPlugin(group)}
                      >
                        Uninstall plugin
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            </AppPanel>
          </section>
        ) : null}

        <PluginAdvancedSettings
          group={group}
          disabled={isMutatingPlugin || Boolean(unavailableReason)}
          onSave={(settings) =>
            void workflow.execute({
              type: "runtime",
              plugin: group.plugin,
              settings,
            })
          }
        />
      </>
    );
  };

  const renderCatalogDetail = (entry: PluginDisplayEntry) => {
    const { catalog: catalogEntry, dataShapePlugin } = entry;
    const installed = Boolean(dataShapePlugin);
    const available = catalogEntry.status === "available";
    const canDownloadThisEntry =
      available &&
      canInstallCatalogPlugin(catalogEntry) &&
      canDownloadCatalogPlugins;

    return (
      <>
        <PluginDetailHeader
          entry={catalogEntry}
          iconSvg={dataShapePlugin?.iconSvg}
          action={
            installed ? (
              <Button
                variant="outline"
                render={<SettingsLink page="projects" replace />}
              >
                Use in Projects
              </Button>
            ) : available ? (
              <Button
                className="w-full desktop:w-auto"
                disabled={!canDownloadThisEntry || isMutatingPlugin}
                title={
                  !canInstallCatalogPlugin(catalogEntry)
                    ? "Packaged schema-plugin installation is not available in this Ajour version."
                    : !canDownloadCatalogPlugins
                      ? "Downloads are available in the production desktop app."
                      : undefined
                }
                onClick={() => void handleDownloadPlugin(catalogEntry)}
              >
                <Download data-icon="inline-start" />
                Download
              </Button>
            ) : (
              <Button
                className="w-full desktop:w-auto"
                variant="outline"
                disabled
              >
                {catalogEntry.status === "coming-soon"
                  ? "Coming soon"
                  : "Unavailable"}
              </Button>
            )
          }
          badges={
            <>
              <Badge variant={installed ? "secondary" : "outline"}>
                {installed
                  ? "Installed"
                  : catalogEntry.status === "coming-soon"
                    ? "Coming soon"
                    : catalogEntry.status === "deprecated"
                      ? "Deprecated"
                      : "Available"}
              </Badge>
              <Badge variant="outline">
                {pluginCapabilitiesLabel(catalogEntry)}
              </Badge>
              <Badge variant="outline">
                Plugin API {catalogEntry.compatibility.pluginApiVersion}
              </Badge>
              {isEntrySigned(
                catalogEntry,
                dataShapePlugin ? {} : undefined,
              ) ? null : (
                <UnsignedBadge />
              )}
              <Badge variant="outline">
                Version {dataShapePlugin?.version ?? catalogEntry.version}
              </Badge>
            </>
          }
        >
          {renderMessages()}
          <PluginCapabilityBand entry={catalogEntry} />
        </PluginDetailHeader>

        {available && !installed ? (
          <CatalogAccessSection
            pluginApiVersion={catalogEntry.compatibility.pluginApiVersion}
            canDownload={canDownloadThisEntry}
          />
        ) : null}

        <section className="settings-section">
          <h2 className="settings-section-title">Features</h2>
          <PluginCapabilityList entry={catalogEntry} />
        </section>

        <section className="settings-section">
          <h2 className="settings-section-title">Information</h2>
          <PluginInfoList
            entry={catalogEntry}
            version={dataShapePlugin?.version ?? catalogEntry.version}
            installed={dataShapePlugin ? {} : undefined}
          />
        </section>

        {catalogEntry.status === "coming-soon" ? (
          <MessagePanel>
            {catalogEntry.title} is listed by its source, but it can't be
            installed yet.
          </MessagePanel>
        ) : installed ? (
          <MessagePanel>
            This plugin is installed. Select its schema under Projects settings
            to use it for import and export.
          </MessagePanel>
        ) : null}
      </>
    );
  };

  const selectedDisplayEntry = pluginId
    ? displayEntries.find((entry) => entry.catalog.id === pluginId)
    : undefined;

  if (pluginId) {
    return (
      <div className="settings-sections settings-measure">
        {selectedDisplayEntry?.pluginGroup ? (
          renderPluginDetail(
            selectedDisplayEntry.catalog,
            selectedDisplayEntry.pluginGroup,
          )
        ) : selectedDisplayEntry ? (
          renderCatalogDetail(selectedDisplayEntry)
        ) : catalog === null || overview === null ? (
          <section className="settings-section">
            <AllPluginsLink />
            {renderMessages()}
            {pluginApiMissing ? null : (
              <MessagePanel>Loading plugin…</MessagePanel>
            )}
          </section>
        ) : (
          <section className="settings-section">
            <AllPluginsLink />
            {renderMessages()}
            <MessagePanel tone="warning">
              None of your plugin sources lists that plugin, and it isn't
              installed on this device.
            </MessagePanel>
          </section>
        )}
      </div>
    );
  }

  if (pluginApiMissing) {
    return (
      <div className="settings-sections settings-measure">
        <section className="settings-section">
          <h1 className="text-lg font-semibold text-foreground">Plugins</h1>
          {renderMessages()}
        </section>
      </div>
    );
  }

  return (
    <div className="settings-sections settings-measure">
      <PluginsHeader
        canInstall={canInstallPlugins}
        isMutating={isMutatingPlugin}
        onInstall={() => void workflow.execute({ type: "install" })}
        filter={catalogFilter}
        onFilterChange={setCatalogFilter}
        pluginsEnabled={overview?.pluginsEnabled ?? true}
        unsignedPluginsEnabled={unsignedPluginsEnabled}
        unsignedPluginProcessesEnabled={
          overview?.unsignedPluginProcessesEnabled ?? false
        }
        onUnsignedPluginProcessesChange={(enabled) =>
          void workflow.execute({ type: "unsignedProcesses", enabled })
        }
        allowUnsignedInstalls={catalogSettings.allowUnsignedInstalls}
        refreshMinutes={catalogSettings.refreshMinutes}
        canConfigureRefresh={Boolean(
          window.ajourDesktop?.configurePluginCatalog,
        )}
        onPluginsEnabledChange={(enabled) =>
          void workflow.execute({ type: "system", enabled })
        }
        onUnsignedPluginsEnabledChange={(enabled) =>
          void workflow.execute({ type: "unsigned", enabled })
        }
        onAllowUnsignedInstallsChange={(allow) =>
          void workflow.setAllowUnsignedInstalls(allow)
        }
        onRefreshMinutesChange={(refreshMinutes) =>
          void workflow.setCatalogRefreshInterval(refreshMinutes)
        }
      >
        <>
          {renderMessages()}
          <div className="flex flex-col gap-3">
            {filteredDisplayEntries.length > 0 ? (
              <div className="flex flex-col gap-1">
                {filteredDisplayEntries.map((entry) => (
                  <PluginCatalogRow
                    key={entry.catalog.id}
                    entry={entry}
                    canDownload={canDownloadCatalogPlugins}
                    pluginsEnabled={overview?.pluginsEnabled ?? true}
                    unsignedPluginsEnabled={unsignedPluginsEnabled}
                    {...(sandboxOffReason ? { sandboxOffReason } : {})}
                    isMutating={isMutatingPlugin}
                    onDownload={() => void handleDownloadPlugin(entry.catalog)}
                    onEnabledChange={(enabled) =>
                      entry.pluginGroup
                        ? void handlePluginActivation(
                            entry.pluginGroup,
                            enabled,
                          )
                        : undefined
                    }
                  />
                ))}
              </div>
            ) : catalog || overview ? (
              <EmptyListText title="No matching plugins">
                Choose another category or install a compatible plugin from a
                local file.
              </EmptyListText>
            ) : null}
            {catalog === null && overview === null && !pluginError ? (
              <MessagePanel>Loading plugins…</MessagePanel>
            ) : null}
          </div>

          <p className="pt-4 text-xs text-[var(--text-tertiary)]">
            Plugin runtime: {getAppApiDescription()}
            {getAppApiDescription() !== getAppApiBaseUrl()
              ? ` · ${getAppApiBaseUrl()}`
              : ""}
            {catalog
              ? ` · Catalog checked ${new Date(catalog.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
              : ""}
            {!canInstallPlugins
              ? " · Downloads and packaged installation are available in the desktop app."
              : ""}
          </p>
        </>
      </PluginsHeader>
      <PluginSourcesSection
        sources={catalog?.sources ?? []}
        canManage={Boolean(window.ajourDesktop?.addPluginSource)}
        isMutating={isMutatingPlugin}
        onInspect={workflow.inspectSource}
        onAdd={(url, keyFingerprint) =>
          workflow.execute({ type: "addSource", url, keyFingerprint })
        }
        onRemove={(source) =>
          void workflow.execute({
            type: "removeSource",
            url: source.url,
            name: source.name ?? source.url,
          })
        }
      />
    </div>
  );
}
