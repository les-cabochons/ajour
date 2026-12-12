import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { SectionHeading } from "@/components/section-heading";
import { Value } from "@/components/ui/value";
import type {
  BlockerReading,
  BlockingOrder,
  BlockingReading,
  ProcessReading,
} from "@/domain/backlog/process-profiles";
import { getWorkItemHierarchy } from "@/domain/backlog/work-item-hierarchy";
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
 * go unsaid.
 */
export function waitsOnText(reading: BlockingReading | undefined) {
  const waiting = (reading?.blockers ?? []).filter(
    (blocker) => blocker.done !== true,
  );
  if (waiting.length === 0) return undefined;
  const first = blockerName(waiting[0]!);
  const text =
    waiting.length === 1
      ? `Waits on ${first}`
      : `Waits on ${first} and ${waiting.length - 1} more`;
  return {
    text: reading?.cycle ? `${text}, which waits on it in turn` : text,
    all: waiting.map(blockerName).join(", "),
  };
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

function SpecItemRow({
  item,
  depth,
  process,
  workflowStates,
  from,
}: {
  item: LocalWorkItem;
  depth: number;
  process: ProcessReading;
  workflowStates: readonly LocalWorkflowState[];
  from?: string;
}) {
  const withReading = process.withOf(item);
  const waits = waitsOnText(process.blockingOf(item));
  const state = stateName(item, workflowStates);
  const done = process.blockingOf(item)?.tier === "done";
  return (
    <li>
      <Link
        to="/backlog/$itemId"
        params={{ itemId: item._id }}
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
            {item.title}
          </span>
          <NeedYouCount count={process.needYouCount(item)} />
        </span>
        <span className="backlog-spec-items-meta">
          {state ? <span>{state}</span> : null}
          {withReading && withReading.with !== "nobody" ? (
            <span>{withSentence(withReading)}</span>
          ) : null}
          {waits ? (
            <span className="backlog-spec-items-waits" title={waits.all}>
              {waits.text}
            </span>
          ) : null}
        </span>
      </Link>
    </li>
  );
}

export function BacklogSpecItems({
  spec,
  process,
  workItems,
  workflowStates,
  from,
}: {
  spec: LocalWorkItem;
  process: ProcessReading;
  workItems: readonly LocalWorkItem[];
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
  const hierarchy = getWorkItemHierarchy(workItems);
  const stored = new Map(workItems.map((item, index) => [item, index]));
  const rank = (item: LocalWorkItem) => {
    const reading = process.blockingOf(item);
    return reading?.tier === "done" ? Infinity : (reading?.level ?? 0);
  };
  /** An item's subitems in blocking order, then as stored. */
  const subitemsOf = (item: LocalWorkItem) =>
    hierarchy
      .subitemsOf(item)
      .filter((subitem) => !subitem.archivedByMissingSync)
      .sort(
        (left, right) =>
          rank(left) - rank(right) ||
          (stored.get(left) ?? 0) - (stored.get(right) ?? 0),
      );
  const rows = (
    item: LocalWorkItem,
    depth: number,
    seen: Set<LocalWorkItem>,
  ) => {
    if (seen.has(item)) return null;
    seen.add(item);
    return (
      <Fragment key={item._id}>
        <SpecItemRow
          item={item}
          depth={depth}
          process={process}
          workflowStates={workflowStates}
          from={from}
        />
        {subitemsOf(item).map((subitem) => rows(subitem, depth + 1, seen))}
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
