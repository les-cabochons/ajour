import {
  getBacklogItemActionOptions,
  type BacklogItemActionContext,
  type BacklogItemActionFacts,
} from "@/domain/backlog/backlog-item-action-options";
import type { LocalAppState, LocalWorkItem } from "@/domain/local-state";
import { getCachedPluginsOverview } from "@/lib/app-api";

/**
 * A backlog item's action options from the app's current state: the one
 * builder, `getBacklogItemActionOptions`. `plugins` names the item's tool;
 * by default the plugins Ajour knows of now. A memoized surface that keeps
 * its actions between renders passes them from `useSourceToolPlugins`, so
 * it draws its menu again when they arrive.
 */
export function readBacklogItemActionOptions(
  item: LocalWorkItem,
  state: Pick<LocalAppState, "workItems" | "timers">,
  now: number,
  context?: BacklogItemActionContext,
  plugins: BacklogItemActionFacts["plugins"] = getCachedPluginsOverview()
    ?.plugins,
) {
  return getBacklogItemActionOptions(
    item,
    {
      workItems: state.workItems,
      timers: state.timers,
      now,
      plugins,
    },
    context,
  );
}
