import type { ReactNode } from "react";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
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
 * card share: its leading mark, its title, muted once closed, and, where the
 * surface shows it, the hours left, a closed one reading "–" as an empty
 * cell does (council round 26). `render` is the element that opens it, such
 * as a router link or a button. `compact` is the hover card's row, which
 * brings its own classes and shows no hours.
 */
export function SubitemRow({
  subitem,
  leading,
  showHours = false,
  compact = false,
  className,
  render,
  ...props
}: useRender.ComponentProps<"a"> & {
  subitem: SubitemRowEntry;
  /** The state mark or icon before the title. */
  leading: ReactNode;
  showHours?: boolean;
  compact?: boolean;
}) {
  return useRender({
    defaultTagName: "a",
    render,
    props: mergeProps<"a">(
      {
        className: cn(!compact && "backlog-item-row", className),
        children: (
          <>
            {leading}
            <span
              className={cn(
                compact ? "min-w-0 flex-1 truncate" : "backlog-item-row-title",
                subitem.closed && "text-muted-foreground",
              )}
            >
              {subitem.title}
            </span>
            {showHours ? (
              <Value tone="muted" className="w-10 text-right">
                {subitem.closed ? "–" : formatHours(subitem.remainingHours)}
              </Value>
            ) : null}
          </>
        ),
      },
      props,
    ),
  });
}

/** A backlog subitem as its row shows it. */
export function toSubitemRowEntry(
  workItem: Parameters<typeof toSubitemProgressEntry>[0] & { title: string },
): SubitemRowEntry {
  return { title: workItem.title, ...toSubitemProgressEntry(workItem) };
}
