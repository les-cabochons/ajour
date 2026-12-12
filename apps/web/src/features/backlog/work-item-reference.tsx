import { cloneElement } from "react";
import { Link } from "@tanstack/react-router";
import { RiCornerDownRightLine, RiExternalLinkLine } from "@remixicon/react";
import { InitialsBadge } from "@/components/initials-badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { SourceItem } from "@/domain/backlog/source-items";
import type { WorkItemReference } from "@/domain/backlog/work-item-references";
import {
  OpenInSourceLink,
  useSourceToolName,
} from "@/features/backlog/open-in-source-link";
import { safeSourceUrl } from "@/lib/source-navigation";
import { cn } from "@/lib/utils";

/** Who shows a source item's tooltip: the link itself, or its list's one. */
type ReferenceTooltip = "own" | "list";

/**
 * A parent or subitem as `resolveParentReference` resolved it (#362, ADR
 * 0037). A backlog item opens in Ajour and looks as it always has. A source
 * item opens in its tool: a hollow dashed dot, muted text, the external-link
 * icon always shown, and its owner's initials, none when no one has it. On
 * hover the text brightens and a tooltip says "Open in <tool> · <owner>".
 * `parent` leads with the corner arrow that marks a parent. In a list row,
 * `tooltip="list"` hands the tooltip to the list's one `ListTooltip`
 * through `data-tooltip`, since rows mount no tooltip of their own.
 */
export function WorkItemReferenceLink({
  reference,
  parent = false,
  tooltip = "own",
  from,
  className,
}: {
  reference: WorkItemReference;
  parent?: boolean;
  tooltip?: ReferenceTooltip;
  /** Where the item page's back link returns, for a backlog item. */
  from?: string;
  className?: string;
}) {
  const arrow = parent ? (
    <RiCornerDownRightLine
      aria-hidden
      className="mr-0.5 inline size-3 shrink-0 align-[-2px]"
    />
  ) : null;
  if (reference.kind === "backlog") {
    return (
      <Link
        to="/backlog/$itemId"
        params={{ itemId: reference.item._id }}
        search={{ from }}
        className={cn("truncate", className)}
      >
        {arrow}
        {reference.item.title}
      </Link>
    );
  }
  return (
    <SourceItemReference
      item={reference.item}
      leading={arrow}
      tooltip={tooltip}
      className={className}
    />
  );
}

function SourceItemReference({
  item,
  leading,
  tooltip,
  className,
}: {
  item: SourceItem;
  leading: React.ReactNode;
  tooltip: ReferenceTooltip;
  className?: string;
}) {
  const toolName = useSourceToolName(item);
  const owner = item.assignedTo?.trim() || undefined;
  const content = (
    <>
      {leading}
      <span aria-hidden className="source-item-dot" />
      <span className="source-item-title">{item.title}</span>
      <RiExternalLinkLine aria-hidden className="source-item-icon" />
      {owner ? (
        <InitialsBadge
          name={owner}
          className="source-item-initials narrow:hidden"
        />
      ) : null}
    </>
  );
  if (!safeSourceUrl(item.sourceUrl)) {
    return (
      <span className={cn("source-item-reference", className)}>{content}</span>
    );
  }
  const tooltipText = owner
    ? `Open in ${toolName} · ${owner}`
    : `Open in ${toolName}`;
  const link = (
    <OpenInSourceLink
      url={item.sourceUrl}
      toolName={toolName}
      aria-label={`${item.title}, opens in ${toolName}`}
      className={cn("source-item-reference", className)}
      {...(tooltip === "list" ? { "data-tooltip": tooltipText } : {})}
    />
  );
  if (tooltip === "list") return cloneElement(link, undefined, content);
  return (
    <Tooltip>
      <TooltipTrigger render={link}>{content}</TooltipTrigger>
      <TooltipContent>{tooltipText}</TooltipContent>
    </Tooltip>
  );
}
