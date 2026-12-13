import { memo, useMemo } from "react";
import { Link } from "@tanstack/react-router";
import { Value } from "@/components/ui/value";
import { needYouReasonLine, orderByWait } from "@/domain/backlog/needs-you";
import type { ProcessReading } from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";
import { formatWaitingAge } from "@/domain/time/duration";
import { FoldingCard } from "@/features/backlog/backlog-item-side-cards";
import {
  useHandoffPullRequests,
  useNeedYouComments,
} from "@/features/backlog/needs-you-reasons";

const NO_ITEMS: readonly LocalWorkItem[] = [];

/**
 * One row of the card, memoized on plain values: a store write that leaves
 * the item, its reason and its wait alone renders no link again.
 */
const NeedsYouCardRow = memo(function NeedsYouCardRow({
  itemId,
  title,
  reason,
  age,
  from,
}: {
  itemId: string;
  title: string;
  reason: string | undefined;
  age: string | undefined;
  from: string | undefined;
}) {
  return (
    <Link
      to="/backlog/$itemId"
      params={{ itemId }}
      search={{ from }}
      className="backlog-item-row is-needs-you"
    >
      <span className="backlog-needs-you-text">
        <span className="backlog-item-row-title">{title}</span>
        {reason !== undefined ? (
          <span className="backlog-item-reason" title={reason}>
            {reason}
          </span>
        ) : null}
      </span>
      {age !== undefined ? (
        <Value tone="muted" className="shrink-0">
          {age}
        </Value>
      ) : null}
    </Link>
  );
});

/**
 * A spec page's Needs you card (#1081): the items and subitems of the spec
 * that are with the user, longest waiting first, each with why and how
 * long it has waited. Closed, it counts them.
 */
export function NeedsYouCard({
  spec,
  process,
  since,
  now,
  from,
  open,
  onOpenChange,
}: {
  spec: LocalWorkItem;
  process: ProcessReading;
  /** When each item started waiting, by work item id. */
  since: Readonly<Record<string, number>>;
  now: number;
  /** The page the spec page was opened from, which item links keep. */
  from: string | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const items = useMemo(
    () =>
      orderByWait(
        process
          .needsYou()
          .filter(
            (item) => item !== spec && process.specOf(item)?.spec === spec,
          ),
        (id) => since[id],
      ),
    [process, spec, since],
  );
  const asking = useMemo(
    () =>
      open
        ? items.filter((item) => process.reasonOf(item) === undefined)
        : NO_ITEMS,
    [open, items, process],
  );
  const commentsOf = useNeedYouComments(asking);
  const pullRequestOf = useHandoffPullRequests(open);
  const count = items.length;
  const summary = (
    <p className="text-xs text-muted-foreground">
      {count === 0
        ? "Nothing in this spec needs you."
        : `${count} ${count === 1 ? "item needs" : "items need"} you.`}
    </p>
  );

  return (
    <FoldingCard
      label="Needs you"
      trailing={count > 0 ? <Value>{count}</Value> : undefined}
      open={open}
      onOpenChange={onOpenChange}
      summary={summary}
    >
      {count === 0 ? (
        summary
      ) : (
        <div className="backlog-item-rows">
          {items.map((item) => {
            const waited = since[item._id];
            return (
              <NeedsYouCardRow
                key={item._id}
                itemId={item._id}
                title={item.title}
                reason={needYouReasonLine(
                  process.reasonOf(item, commentsOf(item)),
                  pullRequestOf.get(item._id),
                )}
                age={
                  waited === undefined
                    ? undefined
                    : formatWaitingAge(waited, now)
                }
                from={from}
              />
            );
          })}
        </div>
      )}
    </FoldingCard>
  );
}
