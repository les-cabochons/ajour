import {
  getHandOffToolKey,
  isHandOffAction,
  type BacklogItemActionId,
} from "@/domain/actions/object-actions";
import {
  requestChooseHandoffTools,
  requestHandoff,
} from "@/features/backlog/handoff-request";
import { getDescendantWorkItems } from "@/domain/backlog/work-item-hierarchy";
import type { LocalWorkItem } from "@/domain/local-state";
import { settleBacklogItem } from "@/features/backlog/settle-dialog";
import { changeSourceStateWithUndo } from "@/features/backlog/backlog-item-moves";
import { requestSnooze } from "@/features/backlog/snooze-picker";
import { findWorkItemTimer } from "@/domain/time/running-entry";
import { getWorkItemEntryValues } from "@/features/backlog/work-item-timer-comment";
import { offerUndo } from "@/features/feedback/undo-toast";
import { openNewEntryEditor } from "@/features/time/new-entry-request";
import { localStore } from "@/lib/local-store";
import { openSourceUrl } from "@/lib/source-navigation";
import { withEventAttribution } from "@/lib/wide-events";

/** The actions only a host with an editor can run. */
export type HostedBacklogItemActionId = Extract<
  BacklogItemActionId,
  "edit" | "add-subitem"
>;

/**
 * Runs a backlog item action the same way on every surface: the sidebar, the
 * Backlog page, the backlog item page and the command palette. Edit and Add
 * subitem need an editor, so `onHosted` runs them. Callers check that the
 * action is enabled first. `askToSettle`, from Shift+E or Shift-click, opens
 * the settle dialog even when a settle rule applies a fixed change.
 * `onSettledOrSnoozed` runs once Settle or Snooze… is made, after its dialog
 * or picker, and never when they close without it.
 */
export function runBacklogItemAction(
  workItem: LocalWorkItem,
  actionId: BacklogItemActionId,
  onHosted: (actionId: HostedBacklogItemActionId) => void,
  {
    askToSettle = false,
    onSettledOrSnoozed,
  }: { askToSettle?: boolean; onSettledOrSnoozed?: () => void } = {},
) {
  return withEventAttribution({ surface: "button" }, () => {
    if (isHandOffAction(actionId)) {
      requestHandoff({
        itemId: workItem._id,
        toolKey: getHandOffToolKey(actionId),
      });
      return;
    }
    switch (actionId) {
      case "start-entry":
        if (findWorkItemTimer(localStore.snapshot().timers, workItem._id))
          return;
        // Today, saving any running entry first.
        localStore.startTimer({
          ...getWorkItemEntryValues(workItem),
          accumulatedDurationMs: 0,
        });
        return;
      case "stop-entry": {
        const timer = findWorkItemTimer(
          localStore.snapshot().timers,
          workItem._id,
        );
        if (timer) localStore.saveTimer(timer._id);
        return;
      }
      case "new-entry":
        openNewEntryEditor(
          { kind: "backlog-item", workItemId: workItem._id },
          getWorkItemEntryValues(workItem),
        );
        return;
      case "edit":
      case "add-subitem":
        onHosted(actionId);
        return;
      case "snooze":
        requestSnooze(workItem._id, { onSnoozed: onSettledOrSnoozed });
        return;
      case "unsnooze":
        localStore.unsnoozeWorkItem(workItem._id);
        return;
      case "pin":
        localStore.pinWorkItem(workItem._id);
        return;
      case "unpin":
        localStore.unpinWorkItem(workItem._id);
        return;
      case "settle":
        settleBacklogItem(workItem, {
          ask: askToSettle,
          onSettled: onSettledOrSnoozed,
        });
        return;
      case "unsettle":
        localStore.unsettleWorkItem(workItem._id);
        return;
      case "restore":
        localStore.restoreWorkItem(workItem._id);
        return;
      case "reply-hand-back":
        // Only Backlog offers it, and opens the peek or the item page on
        // the reply itself (#1083).
        return;
      case "choose-handoff-tools":
        requestChooseHandoffTools();
        return;
      case "change-source-state":
        void changeSourceStateWithUndo(workItem);
        return;
      case "open-in-source":
        if (workItem.sourceUrl) {
          openSourceUrl(workItem.sourceUrl);
        }
        return;
      case "archive":
        offerUndo(localStore.archiveWorkItem(workItem._id), {
          title: "Backlog item archived",
          subject: "backlog item",
        });
        return;
      case "delete": {
        // Delete takes the subitems at every depth, as its label says.
        const subitemCount = getDescendantWorkItems(
          workItem,
          localStore.snapshot().workItems,
        ).length;
        offerUndo(localStore.deleteWorkItem(workItem._id), {
          title:
            subitemCount > 0
              ? `Backlog item and ${subitemCount} ${subitemCount === 1 ? "subitem" : "subitems"} deleted`
              : "Backlog item deleted",
          subject: "backlog item",
        });
        return;
      }
    }
  });
}
