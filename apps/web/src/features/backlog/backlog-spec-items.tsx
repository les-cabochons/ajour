import { Link } from "@tanstack/react-router";
import { Fragment, memo } from "react";
import { SectionHeading } from "@/components/section-heading";
import { Value } from "@/components/ui/value";
import type {
  BlockerReading,
  BlockingOrder,
  BlockingReading,
  ProcessReading,
} from "@/domain/backlog/process-profiles";
import type { LocalWorkflowState, LocalWorkItem } from "@/domain/local-state";
import { NeedYouCount, withSentence } from "@/features/backlog/backlog-with";
import { cn } from "@/lib/utils";

/**
 * A spec page's Items tab (#1080): the spec's backlog items as Start / Then
 * / Last, then the done ones, each with its subitems below it, in blocking
 * order. Each row says its source state, who has it, what it waits on and
 * how many items under it need the user. The process profile module reads
 * all of it; this only lays it out.
 */

const TIERS: { key: keyof BlockingOrder; label: string }[] = [
  { key: "start", label: "Start" },
  { key: "then", label: "Then" },
  { key: "last", label: "Last" },
  { key: "done", label: "Done" },
];

/** Subitems indent this many levels at most, so a deep tree keeps its titles. */
const MAX_INDENT = 4;

/** How many items a spec's Items tab lists: its backlog items, done included. */
export function specItemCount(order: BlockingOrder | undefined) {
  return order
    ? order.start.length +
        order.then.length +
        order.last.length +
        order.done.length
    : 0;
}

function blockerName(blocker: BlockerReading) {
  return (
    blocker.item?.title ?? blocker.sourceItem?.title ?? "an item not synced"
  );
}

/**
 * "Waits on Export CSV", "Waits on Export CSV and 2 more": the blockers
 * that are open, or that no sync returned. Done blockers hold nothing and
 * go unsaid. In a cycle, the item it waits on in the loop comes first:
 * "Waits on Export CSV, which waits on it in turn, and 2 more".
 */
function waitsOnText(reading: BlockingReading | undefined) {
  const open = (reading?.blockers ?? []).filter(
    (blocker) => blocker.done !== true,
  );
  if (open.length === 0) return undefined;
  const loop = reading?.cycleWith;
  const waiting = loop
    ? [
        ...open.filter((blocker) => blocker.item === loop),
        ...open.filter((blocker) => blocker.item !== loop),
      ]
    : open;
  const first = loop
    ? `${blockerName(waiting[0]!)}, which waits on it in turn`
    : blockerName(waiting[0]!);
  const more = waiting.length - 1;
  const text =
    more === 0
      ? `Waits on ${first}`
      : `Waits on ${first}${loop ? "," : ""} and ${more} more`;
  return { text, all: waiting.map(blockerName).join(", ") };
}

function stateName(
  item: LocalWorkItem,
  workflowStates: readonly LocalWorkflowState[],
) {
  return (
    item.sourceStatusLabel ??
    workflowStates.find((state) => state._id === item.workflowStateId)?.name
  );
}

/**
 * One row, from plain values only, so a store write that leaves it alone
 * skips it, even when every item comes back a new object.
 */
const SpecItemRow = memo(function SpecItemRow({
  itemId,
  title,
  depth,
  done,
  needYou,
  state,
  withText,
  waitsText,
  waitsAll,
  from,
}: {
  itemId: string;
  title: string;
  depth: number;
  done: boolean;
  needYou: number;
  state?: string;
  withText?: string;
  waitsText?: string;
  waitsAll?: string;
  from?: string;
}) {
  return (
    <li>
      <Link
        to="/backlog/$itemId"
        params={{ itemId }}
        search={{ from }}
        className="backlog-spec-items-row"
        style={{
          paddingInlineStart: `calc(0.25rem + ${Math.min(depth, MAX_INDENT)} * 1rem)`,
        }}
      >
        <span className="backlog-spec-items-title-line">
          <span
            className={cn(
              "backlog-item-row-title",
              done && "text-muted-foreground",
            )}
          >
            {title}
          </span>
          <NeedYouCount count={needYou} />
        </span>
        <span className="backlog-spec-items-meta">
          {state ? <span>{state}</span> : null}
          {withText ? <span>{withText}</span> : null}
          {waitsText ? (
            <span className="backlog-spec-items-waits" title={waitsAll}>
              {waitsText}
            </span>
          ) : null}
        </span>
      </Link>
    </li>
  );
});

export function BacklogSpecItems({
  spec,
  process,
  workflowStates,
  from,
}: {
  spec: LocalWorkItem;
  process: ProcessReading;
  workflowStates: readonly LocalWorkflowState[];
  from?: string;
}) {
  const order = process.blockingOrderOf(spec);
  if (!order || specItemCount(order) === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No backlog items under this spec yet.
      </p>
    );
  }
  const rows = (
    item: LocalWorkItem,
    depth: number,
    seen: Set<LocalWorkItem>,
  ) => {
    if (seen.has(item)) return null;
    seen.add(item);
    const reading = process.blockingOf(item);
    const withReading = process.withOf(item);
    const waits = waitsOnText(reading);
    return (
      <Fragment key={item._id}>
        <SpecItemRow
          itemId={item._id}
          title={item.title}
          depth={depth}
          done={reading?.tier === "done"}
          needYou={process.needYouCount(item)}
          state={stateName(item, workflowStates)}
          withText={
            withReading && withReading.with !== "nobody"
              ? withSentence(withReading)
              : undefined
          }
          waitsText={waits?.text}
          waitsAll={waits?.all}
          from={from}
        />
        {process
          .subitemsInOrderOf(item)
          .map((subitem) => rows(subitem, depth + 1, seen))}
      </Fragment>
    );
  };
  const seen = new Set<LocalWorkItem>([spec]);
  return (
    <div className="backlog-spec-items">
      {TIERS.map(({ key, label }) =>
        order[key].length > 0 ? (
          <section key={key} aria-label={label}>
            <SectionHeading
              trailing={<Value tone="muted">{order[key].length}</Value>}
            >
              {label}
            </SectionHeading>
            <ul>{order[key].map((item) => rows(item, 0, seen))}</ul>
          </section>
        ) : null,
      )}
    </div>
  );
}
