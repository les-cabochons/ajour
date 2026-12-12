import { getBacklogSyncSnapshot } from "@/lib/backlog-sync-status";
import { useEffect, useRef } from "react";
import {
  isCapabilityActive,
  syncsPullRequestsAutomatically,
} from "@ajour/shared";
import { connectionAccessAllows } from "@ajour/shared/connection-access";
import { showErrorToast } from "@/components/ui/toast";
import {
  asPoll,
  getPluginsOverview,
  syncBacklogConnection,
  syncCodeHostConnection,
} from "@/lib/app-api";
import { localStore } from "@/lib/local-store";
import { syncTeamConnection } from "@/lib/team-sync";
import { startTimeSyncRunner } from "@/lib/time-sync";
import {
  PROJECT_SOURCE_SYNC_INTERVAL_MS,
  syncProjectSourceConnection,
} from "@/lib/project-source-sync";
import { offerSourceWaitingQuestions } from "@/features/projects/source-waiting-tasks";
import { planBacklogSync } from "@/domain/backlog/backlog-sync-tiers";
import { isBacklogWatched } from "@/lib/backlog-watch";
import { isAnyHandoffWorking } from "@/lib/handoffs";

const AUTO_SYNC_POLL_INTERVAL_MS = 30_000;

type AutoSyncCapability =
  "connector" | "codeHost" | "team" | "projectSource" | "timeSync";

/** Each capability as its switch names it on the plugin's settings page. */
const CAPABILITY_NAMES: Record<AutoSyncCapability, string> = {
  connector: "Backlog items",
  codeHost: "Pull requests",
  team: "Projects",
  projectSource: "Managed projects",
  timeSync: "Time entries",
};

/**
 * A connection's failure toast text: the reason alone, or one line per
 * capability that failed, named, when several did.
 */
function describeFailures(failures: Map<AutoSyncCapability, string>) {
  if (failures.size === 1) return [...failures.values()][0];
  return Array.from(
    failures,
    ([capability, message]) => `${CAPABILITY_NAMES[capability]}: ${message}`,
  ).join("\n");
}

/**
 * Syncs connections with automatic sync on when they are due, and runs the
 * time sync rounds (`lib/time-sync.ts`). Failures show one error toast per
 * connection: a later failure of that connection, of the same or another
 * capability, replaces the toast's text instead of stacking a new toast. A
 * due connection retries on every poll, so the same failure again shows
 * nothing new until the capability syncs or fails differently. The backlog
 * waits longer after each failure instead (`backlog-sync-tiers.ts`).
 * The tick emits no event of its own; each sync it starts is one job.
 */
export function BacklogAutoSyncScheduler() {
  const loopStateRef = useRef({
    cancelled: false,
    running: false,
    timeoutId: undefined as number | undefined,
    /**
     * The failures shown per connection, by `pluginId:connectionId`, with
     * the last reason of each capability that has not synced since.
     */
    shownFailures: new Map<string, Map<AutoSyncCapability, string>>(),
  });

  useEffect(() => {
    const loopState = loopStateRef.current;
    loopState.cancelled = false;

    /** Shows the connection's toast, unless it already shows this failure. */
    const reportFailure = (
      connectionKey: string,
      label: string,
      capability: AutoSyncCapability,
      message: string,
    ) => {
      const failures =
        loopState.shownFailures.get(connectionKey) ??
        new Map<AutoSyncCapability, string>();
      if (failures.get(capability) === message) return;
      failures.set(capability, message);
      loopState.shownFailures.set(connectionKey, failures);
      showErrorToast({
        id: `sync-failed:${connectionKey}`,
        title: `${label} sync failed`,
        description: describeFailures(failures),
      });
    };
    const clearFailure = (
      connectionKey: string,
      capability: AutoSyncCapability,
    ) => {
      loopState.shownFailures.get(connectionKey)?.delete(capability);
    };

    const stopTimeSync = startTimeSyncRunner({
      failed: (connection, message) =>
        reportFailure(
          `${connection.pluginId}:${connection.connectionId}`,
          connection.label,
          "timeSync",
          message,
        ),
      succeeded: (connection) =>
        clearFailure(
          `${connection.pluginId}:${connection.connectionId}`,
          "timeSync",
        ),
    });

    const scheduleNext = (delayMs = AUTO_SYNC_POLL_INTERVAL_MS) => {
      if (loopState.cancelled) {
        return;
      }

      loopState.timeoutId = window.setTimeout(() => {
        void tick();
      }, delayMs);
    };

    const tick = async () => {
      if (loopState.cancelled || loopState.running) {
        scheduleNext();
        return;
      }

      loopState.running = true;
      try {
        // The tick itself is no unit of work: only the syncs it starts emit.
        const overview = await asPoll(() => getPluginsOverview());
        const now = Date.now();
        // The backlog's fast tiers (#1073): the user watches it, or an agent
        // handoff works and may change the tracker.
        const watching = isBacklogWatched();
        const agentWorking = isAnyHandoffWorking();
        const backlogPlan = (
          group: (typeof overview.connectionGroups)[number],
          connection: (typeof group.connections)[number],
        ) =>
          planBacklogSync({
            now,
            intervalMs: connection.autoSyncIntervalMinutes * 60_000,
            lastFullSyncAt: connection.backlogLastFullSyncAt,
            lastSyncAt: connection.backlogLastSyncAt,
            rateLimitedAt: connection.backlogRateLimitedAt,
            retryAfterAt: connection.backlogRetryAfterAt,
            lastErrorAt: connection.backlogLastErrorAt,
            failureCount: connection.backlogFailureCount,
            // A check asks in the tracker's time, which only a full sync
            // that read it can give.
            changedSince:
              Boolean(group.plugin.capabilities.connector?.changedSince) &&
              connection.backlogTrackerWatermark !== undefined,
            watching,
            agentWorking,
          });
        // Each capability has its own automatic sync: auto sync imports work
        // items straight to the backlog, pull requests have their own, and a
        // team's projects always sync.
        const autoCapabilities = (
          group: (typeof overview.connectionGroups)[number],
          connection: (typeof group.connections)[number],
        ) =>
          overview.pluginsEnabled === false
            ? []
            : [
                ...(connection.autoSync &&
                isCapabilityActive(group, "connector")
                  ? (["connector"] as const)
                  : []),
                // Pull requests also need the connection's own choice.
                ...(syncsPullRequestsAutomatically(connection) &&
                isCapabilityActive(group, "codeHost") &&
                connectionAccessAllows(group, connection, "syncPullRequests")
                  ? (["codeHost"] as const)
                  : []),
                // A team always syncs on the interval: there is no review to skip.
                ...(isCapabilityActive(group, "team")
                  ? (["team"] as const)
                  : []),
                // Managed projects follow their source every 15 minutes.
                ...(isCapabilityActive(group, "projectSource")
                  ? (["projectSource"] as const)
                  : []),
              ];
        const dueConnections = overview.connectionGroups.flatMap((group) =>
          group.connections
            .filter(
              (connection) =>
                // A connection paused for its secret (a rejected token, a
                // removed one) waits for the user: syncing it only fails.
                !connection.paused,
            )
            .map((connection) => {
              const plan = backlogPlan(group, connection);
              return {
                pluginId: group.plugin.id,
                connection,
                backlogPlan: plan,
                capabilities: autoCapabilities(group, connection).filter(
                  (capability) => {
                    // The backlog follows its tiers; it never runs twice at once.
                    if (capability === "connector")
                      return (
                        plan !== undefined &&
                        !getBacklogSyncSnapshot().some(
                          (s) =>
                            s.pluginId === group.plugin.id &&
                            s.connectionId === connection.id &&
                            s.running > 0,
                        )
                      );
                    // Managed projects keep their own clock: the shared last
                    // sync time moves with the connection's other syncs too.
                    const last =
                      capability === "projectSource"
                        ? localStore.snapshot().projectSources?.[connection.id]
                            ?.syncedAt
                        : connection.lastSyncAt;
                    const interval =
                      capability === "projectSource"
                        ? PROJECT_SOURCE_SYNC_INTERVAL_MS
                        : connection.autoSyncIntervalMinutes * 60_000;
                    return !last || now - last >= interval;
                  },
                ),
              };
            })
            .filter((due) => due.capabilities.length > 0),
        );

        for (const dueConnection of dueConnections) {
          if (loopState.cancelled) {
            break;
          }

          const operations = dueConnection.capabilities.map((capability) => ({
            capability,
            run: () =>
              capability === "connector"
                ? syncBacklogConnection(
                    dueConnection.pluginId,
                    dueConnection.connection.id,
                    dueConnection.backlogPlan === "changedSince"
                      ? { trigger: "auto", changedSince: true }
                      : { trigger: "auto" },
                  )
                : capability === "codeHost"
                  ? syncCodeHostConnection(
                      dueConnection.pluginId,
                      dueConnection.connection.id,
                      { trigger: "schedule" },
                    )
                  : capability === "projectSource"
                    ? syncProjectSourceConnection(
                        dueConnection.pluginId,
                        dueConnection.connection.id,
                        { trigger: "schedule" },
                      ).then((outcome) => {
                        if (outcome.kind === "applied") {
                          offerSourceWaitingQuestions(
                            outcome.label,
                            outcome.waitingQuestions,
                          );
                        }
                      })
                    : syncTeamConnection(
                        dueConnection.pluginId,
                        dueConnection.connection.id,
                        { trigger: "schedule" },
                      ),
          }));
          for (const operation of operations) {
            if (loopState.cancelled) break;
            if (
              operation.capability === "connector" &&
              getBacklogSyncSnapshot().some(
                (s) =>
                  s.pluginId === dueConnection.pluginId &&
                  s.connectionId === dueConnection.connection.id &&
                  s.running > 0,
              )
            )
              continue;
            const connectionKey = `${dueConnection.pluginId}:${dueConnection.connection.id}`;
            try {
              await operation.run();
              clearFailure(connectionKey, operation.capability);
            } catch (error) {
              // The sync's own event records the failure.
              reportFailure(
                connectionKey,
                dueConnection.connection.label,
                operation.capability,
                error instanceof Error ? error.message : "Unknown error",
              );
            }
          }
        }
      } catch {
        // The overview could not be read: the next tick tries again. Its
        // call is a poll, so it records nothing.
      } finally {
        loopState.running = false;
        scheduleNext();
      }
    };

    void tick();

    return () => {
      loopState.cancelled = true;
      stopTimeSync();
      if (loopState.timeoutId !== undefined) {
        window.clearTimeout(loopState.timeoutId);
      }
    };
  }, []);

  return null;
}
