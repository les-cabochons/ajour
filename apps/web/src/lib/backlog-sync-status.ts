import type { BacklogSyncRequest } from "@ajour/shared";

export interface BacklogSyncStatus {
  pluginId: string;
  connectionId: string;
  sourceId?: string;
  /**
   * A refresh of named items (#1087), such as a spec's tree: neither the
   * whole connection nor one item, so it serves no other refresh, the
   * connection's status leaves it out, and its entry goes when it ends.
   */
  sourceIds?: readonly string[];
  running: number;
  trigger: BacklogSyncRequest["trigger"];
  /**
   * The running sync is a changed-since check (#1073). It runs every minute
   * while the user watches, so the status shows it only once it answers,
   * and it serves no refresh, which fetches everything.
   */
  check?: boolean;
  lastSuccessAt?: number;
  failedAt?: number;
  error?: string;
}

let snapshot: readonly BacklogSyncStatus[] = [];
let availabilityError: string | undefined;
export const getBacklogSyncAvailability = () => availabilityError;
export function setBacklogSyncAvailability(error?: unknown) {
  const next = error
    ? "Cannot reach the sync service. Data may be out of date."
    : undefined;
  if (next === availabilityError) return;
  availabilityError = next;
  snapshot = [...snapshot];
  for (const notify of listeners) notify();
}
const listeners = new Set<() => void>();
export const getBacklogSyncSnapshot = () => snapshot;
export function subscribeBacklogSync(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether the status is a sync of the whole connection, not of some items. */
export function isConnectionSync(status: BacklogSyncStatus) {
  return status.sourceId === undefined && status.sourceIds === undefined;
}

/** Whether the status's sync sends the item, by its source id. */
export function syncCoversItem(status: BacklogSyncStatus, sourceId: string) {
  return (
    isConnectionSync(status) ||
    status.sourceId === sourceId ||
    status.sourceIds?.includes(sourceId) === true
  );
}

const namedKey = (sourceIds: readonly string[] | undefined) =>
  sourceIds?.join("\n");

/** All entry points, including the scheduler, publish through the same status. */
export function startBacklogSync(status: Omit<BacklogSyncStatus, "running">) {
  const matches = (s: BacklogSyncStatus) =>
    s.pluginId === status.pluginId &&
    s.connectionId === status.connectionId &&
    s.sourceId === status.sourceId &&
    namedKey(s.sourceIds) === namedKey(status.sourceIds);
  const update = (
    change: (previous: BacklogSyncStatus) => BacklogSyncStatus,
  ) => {
    const previous = snapshot.find(matches) ?? { ...status, running: 0 };
    const next = change(previous);
    // Nothing shows a refresh of named items, so its entry goes once it ends:
    // each spec's tree is another entry, and they'd pile up.
    const keep = next.sourceIds === undefined || next.running > 0;
    snapshot = [
      ...snapshot.filter((s) => !matches(s)),
      ...(keep ? [next] : []),
    ];
    for (const notify of listeners) notify();
  };
  update((s) => ({
    ...s,
    trigger: status.trigger,
    check: status.check === true,
    running: s.running + 1,
  }));
  return (error?: unknown) =>
    update((s) => ({
      ...s,
      running: Math.max(0, s.running - 1),
      ...(error
        ? {
            failedAt: Date.now(),
            error: error instanceof Error ? error.message : "Sync failed",
          }
        : {
            // An upload brings back no item, so the item is no fresher.
            ...(status.trigger === "source_write"
              ? {}
              : { lastSuccessAt: Date.now() }),
            failedAt: undefined,
            error: undefined,
          }),
    }));
}

/** Resolves at the next change of any backlog sync's status. */
export function nextBacklogSyncChange() {
  return new Promise<void>((resolve) => {
    const unsubscribe = subscribeBacklogSync(() => {
      unsubscribe();
      resolve();
    });
  });
}
