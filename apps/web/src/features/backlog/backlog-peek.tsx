import { getCompletedEstimateShare } from "@/domain/backlog/work-item-estimates";
import {
  OpenInSourceLink,
  useSourceToolName,
} from "@/features/backlog/open-in-source-link";
import {
  RiCloseLine,
  RiExpandDiagonalLine,
  RiPencilLine,
  RiPlayFill,
  RiStopLine,
} from "@remixicon/react";
import { useEffect, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { TooltipButton } from "@/components/tooltip-button";
import { SectionHeading } from "@/components/section-heading";
import { Figure, FigureRow, Value } from "@/components/ui/value";
import { splitDescription } from "@/domain/backlog/description-frontmatter";
import { getDirectChildWorkItems } from "@/domain/backlog/work-item-hierarchy";
import {
  getLocalProjectDisplayName,
  type LocalAppState,
  type LocalWorkItem,
} from "@/domain/local-state";
import type { BacklogItemActionId } from "@/domain/actions/object-actions";
import { getBacklogSurfaceActions } from "@/features/backlog/backlog-item-surface";
import { BacklogItemProperties } from "@/features/backlog/backlog-item-properties";
import { DescriptionText } from "@/features/backlog/description-links";
import {
  ESTIMATE_FIGURES,
  formatHours,
} from "@/features/backlog/backlog-estimates";
import {
  getVisitNotice,
  type BacklogItemReturnNotice,
} from "@/features/backlog/backlog-item-notice";
import {
  WorkItemIcon,
  resolveWorkItemIcon,
  useWorkItemIconData,
} from "@/features/backlog/work-item-icons";
import { parseWorkItemReference } from "@/features/backlog/work-item-timer-comment";
import { getSubitemProgress } from "@/domain/backlog/subitem-progress";
import { SubitemRow, toSubitemRowEntry } from "@/features/backlog/subitem-row";
import { activitySourceOf } from "@/domain/backlog/item-activity";
import { BacklogItemActivity } from "@/features/backlog/backlog-item-activity";
import { PeekReplyAndHandBack } from "@/features/backlog/reply-and-hand-back";
import { usePluginsOverview } from "@/lib/use-plugins-overview";

/**
 * The peek on the right of the backlog page: a smaller item page. It keeps the
 * page's header, then Needs you with Reply and hand back while the item is
 * with the user, the estimate figures, properties, description and subitems, then
 * the item's Activity when its plugin reads it, and lets
 * state, priority, project and task change in place. The row's context menu
 * and the item page carry the other actions. See "Peek" in docs/agents/ux-spec.md.
 */
export function BacklogPeek({
  item,
  state,
  now,
  returnNotice = null,
  onClose,
  onOpen,
  onAction,
  onSelect,
  replyFocusRequest,
}: {
  item: LocalWorkItem;
  state: LocalAppState;
  now: number;
  /** Why the item came back, read before the peek cleared its Returned mark. */
  returnNotice?: BacklogItemReturnNotice | null;
  onClose: () => void;
  onOpen: () => void;
  onAction: (action: BacklogItemActionId) => void;
  onSelect: (item: LocalWorkItem) => void;
  /** Changes when a row's Reply and hand back… asks the reply for the focus. */
  replyFocusRequest?: number;
}) {
  useEffect(() => {
    const close = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !document.querySelector(
          '[data-slot="dropdown-menu-content"], [data-slot="popover-content"], [role="dialog"], [role="alertdialog"]',
        )
      ) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);
  const iconData = useWorkItemIconData(state.projects);
  // The properties show the frontmatter, so the description shows the rest.
  const descriptionBody = useMemo(
    () => (item.description ? splitDescription(item.description).body : ""),
    [item.description],
  );
  const project = state.projects.find((p) => p._id === item.projectId);
  const sourceToolName = useSourceToolName(item);
  const activitySource = activitySourceOf(item, usePluginsOverview());
  const actions = getBacklogSurfaceActions(item, state, now);
  const startAction = actions.find((action) => action.id === "start-entry");
  const stopAction = actions.find((action) => action.id === "stop-entry");
  const children = getDirectChildWorkItems(item, state.workItems);
  const childEntries = children.map(toSubitemRowEntry);
  const childProgress = getSubitemProgress(childEntries);
  const reference = parseWorkItemReference(item.sourceId) ?? item.sourceId;
  const notice = getVisitNotice(item, now, returnNotice);
  const progress = getCompletedEstimateShare(item);
  return (
    <div className="backlog-peek" aria-label={`Peek ${item.title}`}>
      <div className="flex h-7 items-center justify-between gap-2">
        {reference ? (
          <Value tone="muted">#{reference}</Value>
        ) : (
          <span className="text-xs text-muted-foreground">Manual item</span>
        )}
        <div className="flex items-center">
          <TooltipButton
            label="Open page"
            render={<Button variant="ghost" size="icon" />}
            onClick={onOpen}
          >
            <RiExpandDiagonalLine className="size-4" />
          </TooltipButton>
          <TooltipButton
            label="Close peek"
            render={<Button variant="ghost" size="icon" />}
            onClick={onClose}
          >
            <RiCloseLine className="size-4" />
          </TooltipButton>
        </div>
      </div>
      <header className="flex min-w-0 items-start gap-2.5">
        <WorkItemIcon
          icon={resolveWorkItemIcon(item, iconData)}
          className="mt-1"
        />
        <div className="min-w-0">
          <h2 className="text-lg leading-6 font-semibold">{item.title}</h2>
          <div className="backlog-item-page-meta">
            {item.sourceWorkItemType ? (
              <Chip>{item.sourceWorkItemType}</Chip>
            ) : null}
            {project ? (
              <Chip color={project.color}>
                {getLocalProjectDisplayName(project)}
              </Chip>
            ) : null}
            <OpenInSourceLink
              url={item.sourceUrl}
              toolName={sourceToolName}
              className="inline-flex items-center gap-1"
            />
          </div>
        </div>
      </header>
      {notice ? (
        <p className="text-xs text-muted-foreground">{notice}</p>
      ) : null}
      <PeekReplyAndHandBack item={item} focusRequest={replyFocusRequest} />
      <div className="flex flex-wrap gap-2">
        {stopAction ? (
          <Button variant="outline" onClick={() => onAction("stop-entry")}>
            <RiStopLine data-icon="inline-start" />
            Stop
          </Button>
        ) : item.status !== "archived" ? (
          <TooltipButton
            label={
              startAction?.disabledReason
                ? `Start entry. ${startAction.disabledReason}`
                : "Start entry"
            }
            aria-label="Start entry"
            aria-description={startAction?.disabledReason}
            aria-disabled={Boolean(startAction?.disabledReason)}
            render={
              <Button variant="outline" className="aria-disabled:opacity-50" />
            }
            onClick={() => {
              if (!startAction?.disabledReason) onAction("start-entry");
            }}
          >
            <RiPlayFill data-icon="inline-start" />
            Start entry
          </TooltipButton>
        ) : null}
        <Button
          variant="ghost"
          disabled={item.status === "archived"}
          onClick={() => onAction("edit")}
        >
          <RiPencilLine data-icon="inline-start" />
          Edit
        </Button>
      </div>
      <div className="flex flex-col gap-2.5">
        <FigureRow className="gap-x-6">
          {ESTIMATE_FIGURES.map((figure) => (
            <Figure key={figure.key} label={figure.label}>
              {formatHours(item[figure.key])}
            </Figure>
          ))}
        </FigureRow>
        <div
          className="backlog-item-progress"
          role="progressbar"
          aria-label="Completed of the original estimate"
          aria-valuenow={Math.round(progress * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div style={{ width: `${progress * 100}%` }} />
        </div>
      </div>
      <section aria-label="Properties">
        <BacklogItemProperties item={item} state={state} />
      </section>
      {descriptionBody ? (
        <section>
          <SectionHeading>Description</SectionHeading>
          <DescriptionText body={descriptionBody} />
        </section>
      ) : null}
      {childProgress ? (
        <section>
          <SectionHeading
            trailing={`${childProgress.closed} of ${childProgress.total} done`}
          >
            Subitems
          </SectionHeading>
          <div className="backlog-item-rows">
            {children.map((child, index) => (
              <SubitemRow
                key={child._id}
                subitem={childEntries[index]!}
                className="text-left"
                render={
                  <button type="button" onClick={() => onSelect(child)} />
                }
                leading={
                  <WorkItemIcon icon={resolveWorkItemIcon(child, iconData)} />
                }
              />
            ))}
          </div>
        </section>
      ) : null}
      {activitySource ? (
        <BacklogItemActivity
          key={item._id}
          itemId={item._id}
          source={activitySource}
        />
      ) : null}
    </div>
  );
}
