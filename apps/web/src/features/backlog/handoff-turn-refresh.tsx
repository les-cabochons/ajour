import { useEffect } from "react";
import type { Handoff } from "@ajour/shared/handoffs";
import type { ItemRefreshTarget } from "@/domain/backlog/item-refresh";
import { readAgentProcess } from "@/features/agents/agent-process";
import { refreshItems } from "@/features/backlog/item-refresh";
import { subscribeEndedTurns } from "@/lib/handoffs";

/**
 * The refresh of each item whose handoff's turn ended: its spec with the
 * spec's tree, which the thread may have changed anywhere, else the item
 * alone. Read when the turn ends, so the process settings are current.
 */
async function targetsOf(
  records: readonly Handoff[],
): Promise<ItemRefreshTarget[]> {
  const { state, process } = await readAgentProcess("withSettings");
  const targets = new Map<string, ItemRefreshTarget>();
  for (const record of records) {
    const item = state.workItems.find(
      (entry) => entry._id === record.workItemId,
    );
    if (!item) continue;
    const spec = process.reading.specOf(item)?.spec;
    const target = spec ? { item: spec, tree: true } : { item, tree: false };
    targets.set(target.item._id, target);
  }
  return [...targets.values()];
}

/**
 * When a handoff's turn ends (#1087), Ajour refreshes the handed-off
 * item's spec, so the spec is current when the user looks: the thread may
 * have edited the tracker directly. The tool's hook (ADR 0020) makes Ajour
 * read the handoff at once, and the poll catches a tool without one. It
 * runs as an automatic sync and shows nothing: a failure is in its sync's
 * event, and the backlog's next sync reads the items again. Mounted once,
 * in the app shell.
 */
export function RefreshesSpecsAfterTurns() {
  useEffect(
    () =>
      subscribeEndedTurns((records) => {
        void targetsOf(records)
          .then((targets) =>
            targets.length > 0
              ? refreshItems(targets, { trigger: "auto" })
              : undefined,
          )
          .catch(() => {
            // Its sync's event records the failure; nothing else waits on it.
          });
      }),
    [],
  );
  return null;
}
