import { useMemo } from "react";
import {
  activeTimeSyncConnections,
  type ActiveTimeSyncConnection,
} from "@/lib/time-sync";
import { usePluginsOverview } from "@/lib/use-plugins-overview";

const NO_CONNECTIONS: readonly ActiveTimeSyncConnection[] = [];

/**
 * The active time sync connections, following the plugins overview, so a
 * connection turned on, off or removed elsewhere shows at once. The list
 * stays the same until the overview changes.
 */
export function useActiveTimeSyncConnections() {
  const overview = usePluginsOverview();
  return useMemo(
    () => (overview ? activeTimeSyncConnections(overview) : NO_CONNECTIONS),
    [overview],
  );
}
