import {
  getBacklogItemActionOptions,
  type BacklogItemActionContext,
} from "@/domain/backlog/backlog-item-action-options";
import type { LocalAppState, LocalWorkItem } from "@/domain/local-state";
import { getCachedPluginsOverview } from "@/lib/app-api";

/**
 * A backlog item's action options from the app's current state: the one
 * builder, `getBacklogItemActionOptions`, with the plugins Ajour knows of.
 */
export function readBacklogItemActionOptions(
  item: LocalWorkItem,
  state: Pick<LocalAppState, "workItems" | "timers">,
  now: number,
  context?: BacklogItemActionContext,
) {
  return getBacklogItemActionOptions(
    item,
    {
      workItems: state.workItems,
      timers: state.timers,
      now,
      plugins: getCachedPluginsOverview()?.plugins,
    },
    context,
  );
}
