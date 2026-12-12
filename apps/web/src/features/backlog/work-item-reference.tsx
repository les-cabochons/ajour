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

/**
 * A parent or subitem as `resolveParentReference` resolved it (#362, ADR
 * 0037). A backlog item opens in Ajour and looks as it always has. A source
 * item opens in its tool: a hollow dashed dot, muted text, the external-link
 * icon always shown, and its owner's initials, none when no one has it. On
 * hover the text brightens and a tooltip says "Open in <tool> · <owner>".
 * `parent` leads with the corner arrow that marks a parent.
 */
export function WorkItemReferenceLink({
  reference,
  parent = false,
  from,
  className,
}: {
  reference: WorkItemReference;
  parent?: boolean;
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
      className={className}
    />
  );
}

function SourceItemReference({
  item,
  leading,
  className,
}: {
  item: SourceItem;
  leading: React.ReactNode;
  className?: string;
}) {
  const toolName = useSourceToolName(item);
  const owner = item.assignedTo?.trim() || undefined;
  const content = (
    <>
      {leading}
      <span aria-hidden className="source-item-dot narrow:hidden" />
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
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <OpenInSourceLink
            url={item.sourceUrl}
            toolName={toolName}
            aria-label={`${item.title}, opens in ${toolName}`}
            className={cn("source-item-reference", className)}
          />
        }
      >
        {content}
      </TooltipTrigger>
      <TooltipContent>
        {owner ? `Open in ${toolName} · ${owner}` : `Open in ${toolName}`}
      </TooltipContent>
    </Tooltip>
  );
}
