import { lazy, Suspense, type ReactNode } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import {
  connectionSectionOf,
  parsePluginDetailSearch,
  replaceTargetOf,
} from "@/features/settings/plugin-detail-search";
import { SettingsSearchProvider } from "@/features/settings/settings-link";
import type { SettingsLocation } from "@/features/settings/settings-location";
import { hasLocalLogsBridge } from "@/features/settings/use-local-logs";
import { hasScheduledTasks } from "@/lib/scheduled-tasks";
import { hasWorktrees } from "@/lib/worktrees";
import { trackPageChunk } from "@/lib/route-events";

/**
 * The settings pages' code, loaded when a page first opens, and the one
 * mapping from a settings location to its page. The router's `/settings/...`
 * routes render through it in the narrow view, and `SettingsWindow` in wide
 * windows, so both show the same page for the same address.
 */

export const SettingsGeneralPage = lazy(
  trackPageChunk(async () => {
    const module = await import("@/features/settings/settings-general-page");
    return { default: module.SettingsGeneralPage };
  }),
);
export const SettingsAppearancePage = lazy(
  trackPageChunk(async () => {
    const module = await import("@/features/settings/settings-appearance-page");
    return { default: module.SettingsAppearancePage };
  }),
);
export const SettingsTimePage = lazy(
  trackPageChunk(async () => {
    const module = await import("@/features/settings/settings-time-page");
    return { default: module.SettingsTimePage };
  }),
);
export const SettingsPluginsPage = lazy(
  trackPageChunk(async () => {
    const module = await import("@/features/settings/settings-plugins-page");
    return { default: module.SettingsPluginsPage };
  }),
);
export const SettingsVaultPage = lazy(
  trackPageChunk(async () => {
    const module = await import("@/features/settings/settings-vault-page");
    return { default: module.SettingsVaultPage };
  }),
);
export const SettingsMcpPage = lazy(
  trackPageChunk(async () => {
    const module = await import("@/features/settings/settings-mcp-page");
    return { default: module.SettingsMcpPage };
  }),
);
export const SettingsAgentsPage = lazy(
  trackPageChunk(async () => {
    const module = await import("@/features/settings/settings-agents-page");
    return { default: module.SettingsAgentsPage };
  }),
);
export const SettingsScheduledTasksPage = lazy(
  trackPageChunk(async () => {
    const module =
      await import("@/features/settings/settings-scheduled-tasks-page");
    return { default: module.SettingsScheduledTasksPage };
  }),
);
export const SettingsDiagnosticsPage = lazy(
  trackPageChunk(async () => {
    const module =
      await import("@/features/settings/settings-diagnostics-page");
    return { default: module.SettingsDiagnosticsPage };
  }),
);
export const SettingsBacklogPage = lazy(
  trackPageChunk(async () => {
    const module = await import("@/features/settings/settings-backlog-page");
    return { default: module.SettingsBacklogPage };
  }),
);
export const SettingsCalendarPage = lazy(
  trackPageChunk(async () => {
    const module = await import("@/features/settings/settings-calendar-page");
    return { default: module.SettingsCalendarPage };
  }),
);
export const SettingsWorkflowPage = lazy(
  trackPageChunk(async () => {
    const module = await import("@/features/settings/settings-workflow-page");
    return { default: module.SettingsWorkflowPage };
  }),
);
export const SettingsProjectsPage = lazy(
  trackPageChunk(async () => {
    const module = await import("@/features/settings/settings-projects-page");
    return { default: module.SettingsProjectsPage };
  }),
);
export const SettingsWorktreesPage = lazy(
  trackPageChunk(async () => {
    const module = await import("@/features/settings/settings-worktrees-page");
    return { default: module.SettingsWorktreesPage };
  }),
);
export const SettingsTimeEntriesPage = lazy(
  trackPageChunk(async () => {
    const module = await import("@/features/settings/settings-export-page");
    return { default: module.SettingsExportPage };
  }),
);
export const SettingsSyncReviewPage = lazy(
  trackPageChunk(async () => {
    const module =
      await import("@/features/settings/settings-import-review-page");
    return { default: module.SettingsImportReviewPage };
  }),
);
export const SettingsStoragePage = lazy(
  trackPageChunk(async () => {
    const module = await import("@/features/settings/settings-storage-page");
    return { default: module.SettingsStoragePage };
  }),
);
export const SettingsWhatsNewPage = lazy(
  trackPageChunk(async () => {
    const module = await import("@/features/settings/settings-whats-new-page");
    return { default: module.SettingsWhatsNewPage };
  }),
);
/** Debug exists only in development builds. */
export const SettingsDebugPage = import.meta.env.DEV
  ? lazy(
      trackPageChunk(async () => {
        const module = await import("@/features/settings/settings-debug-page");
        return { default: module.SettingsDebugPage };
      }),
    )
  : null;

/** Shows the page skeleton while a page's code loads. */
export function SettingsPageSuspense({ children }: { children: ReactNode }) {
  return <Suspense fallback={<PageSkeleton />}>{children}</Suspense>;
}

/**
 * The location the Settings window opens for `location`: General in place
 * of a page this window doesn't have. The web build has no log file, so no
 * Diagnostics (#438), hands nothing off, so no Worktrees (#860), and runs
 * no scheduled task (#1021).
 */
export function shownSettingsLocation(
  location: SettingsLocation,
): SettingsLocation {
  return (location.page === "diagnostics" && !hasLocalLogsBridge()) ||
    (location.page === "worktrees" && !hasWorktrees()) ||
    (location.page === "scheduled-tasks" && !hasScheduledTasks())
    ? { page: "general", search: {} }
    : location;
}

/** The page at a settings location, or null when no page lives there. */
export function settingsPageElement(location: SettingsLocation) {
  const { page, search } = location;
  switch (page) {
    case "general":
      return <SettingsGeneralPage />;
    case "appearance":
      return <SettingsAppearancePage />;
    case "time":
      return <SettingsTimePage />;
    case "plugins":
      return <SettingsPluginsPage />;
    case "vault":
      return <SettingsVaultPage />;
    case "mcp":
      return <SettingsMcpPage />;
    case "agents":
      return <SettingsAgentsPage />;
    case "scheduled-tasks":
      // Desktop only: runs happen only while the desktop app runs (#1021).
      return hasScheduledTasks() ? <SettingsScheduledTasksPage /> : null;
    case "diagnostics":
      // Desktop only: the web build has no log file (#438).
      return hasLocalLogsBridge() ? <SettingsDiagnosticsPage /> : null;
    case "backlog":
      return <SettingsBacklogPage />;
    case "calendar":
      return <SettingsCalendarPage />;
    case "workflow":
      return <SettingsWorkflowPage />;
    case "projects":
      return <SettingsProjectsPage />;
    case "worktrees":
      // Desktop only: the web build hands nothing off (#860).
      return hasWorktrees() ? <SettingsWorktreesPage /> : null;
    case "time-entries":
      return <SettingsTimeEntriesPage />;
    case "sync-review":
      return <SettingsSyncReviewPage />;
    case "storage":
      return <SettingsStoragePage />;
    case "whats-new":
      return <SettingsWhatsNewPage />;
    case "debug":
      return SettingsDebugPage ? <SettingsDebugPage /> : null;
  }
  const plugin = /^plugins\/([^/]+)$/.exec(page);
  if (plugin) {
    return (
      <SettingsPluginsPage
        pluginId={decodeURIComponent(plugin[1]!)}
        // The Vault's Replace names the secret to replace.
        replace={replaceTargetOf(parsePluginDetailSearch(search))}
        // Backlog's Group: Spec links to a connection's Process section.
        openSection={connectionSectionOf(parsePluginDetailSearch(search))}
      />
    );
  }
  return null;
}

/**
 * The page the settings window shows at `location`, with the location's
 * search as the page's own. An address with no page shows General.
 */
export function SettingsWindowPage({
  location,
}: {
  location: SettingsLocation;
}) {
  const element =
    settingsPageElement(location) ??
    settingsPageElement({ page: "general", search: {} });
  return (
    <SettingsSearchProvider value={location.search}>
      <SettingsPageSuspense>{element}</SettingsPageSuspense>
    </SettingsSearchProvider>
  );
}
