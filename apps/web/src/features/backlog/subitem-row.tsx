import { cloneElement, type ReactElement, type ReactNode } from "react";
import { Value } from "@/components/ui/value";
import {
  toSubitemProgressEntry,
  type SubitemProgressEntry,
} from "@/domain/backlog/subitem-progress";
import { formatHours } from "@/features/backlog/backlog-estimates";
import { cn } from "@/lib/utils";

/** A subitem as its row shows it: the entry progress counts, with its title. */
export interface SubitemRowEntry extends SubitemProgressEntry {
  title: string;
}

/**
 * One subitem of a parent, the row the Subitems card, the peek and the hover
 * card share: its leading mark, its title, muted once closed, and the hours
 * left, a closed one reading "–" as an empty cell does (council round 26).
 * `render` is the element that opens it, such as a router link or a button,
 * and keeps its own props. `compact` is the hover card's row, which brings
 * its own classes in `className` and shows no hours.
 */
export function SubitemRow({
  subitem,
  leading,
  compact = false,
  className,
  render,
}: {
  subitem: SubitemRowEntry;
  /** The state mark or icon before the title. */
  leading: ReactNode;
  compact?: boolean;
  className?: string;
  render: ReactElement<{ className?: string; children?: ReactNode }>;
}) {
  return cloneElement(
    render,
    {
      className: cn(
        !compact && "backlog-item-row",
        className,
        render.props.className,
      ),
    },
    leading,
    <span
      className={cn(
        compact ? "min-w-0 flex-1 truncate" : "backlog-item-row-title",
        subitem.closed && "text-muted-foreground",
      )}
    >
      {subitem.title}
    </span>,
    compact ? null : (
      <Value tone="muted" className="w-10 text-right">
        {subitem.closed ? "–" : formatHours(subitem.remainingHours)}
      </Value>
    ),
  );
}

/** A backlog subitem as its row shows it. */
export function toSubitemRowEntry(
  workItem: Parameters<typeof toSubitemProgressEntry>[0] & { title: string },
): SubitemRowEntry {
  return { title: workItem.title, ...toSubitemProgressEntry(workItem) };
}
