import { memo, useMemo } from "react";
import { Link } from "@tanstack/react-router";
import { Value } from "@/components/ui/value";
import type { ProcessReading } from "@/domain/backlog/process-profiles";
import { specAgentThreads } from "@/domain/handoffs/handoff-process";
import type { LocalWorkItem } from "@/domain/local-state";
import { formatWaitingAge } from "@/domain/time/duration";
import { FoldingCard } from "@/features/backlog/backlog-item-side-cards";
import { useHandoffs } from "@/lib/handoffs";
import { useAllHandoffTools } from "@/lib/handoff-tools";

/**
 * One thread of the card, memoized on plain values: a store write that
 * leaves the thread alone renders no link again.
 */
const AgentsCardRow = memo(function AgentsCardRow({
  itemId,
  title,
  line,
  age,
  from,
}: {
  itemId: string;
  title: string;
  line: string;
  age: string;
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
        <span className="backlog-item-reason" title={line}>
          {line}
        </span>
      </span>
      <Value tone="muted" className="shrink-0">
        {age}
      </Value>
    </Link>
  );
});

/**
 * A spec page's Agents card (#1088): the handoff threads that work on the
 * spec or one of its items, or wait on the user, those waiting first. Each
 * row names its item, its tool and what it does, and how long since it
 * last changed, and opens the item. Closed, it counts them.
 */
export function AgentsCard({
  spec,
  process,
  workItems,
  now,
  from,
  open,
  onOpenChange,
}: {
  spec: LocalWorkItem;
  process: ProcessReading;
  workItems: readonly LocalWorkItem[];
  now: number;
  /** The page the spec page was opened from, which item links keep. */
  from: string | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const handoffs = useHandoffs();
  const tools = useAllHandoffTools();
  const threads = useMemo(
    () => specAgentThreads(spec, process, handoffs, workItems),
    [spec, process, handoffs, workItems],
  );
  const waiting = threads.filter(
    (thread) => thread.handoff.state === "needs-you",
  ).length;
  const working = threads.length - waiting;
  const parts = [
    working > 0
      ? `${working} ${working === 1 ? "thread works" : "threads work"}`
      : "",
    waiting > 0 ? `${waiting} ${waiting === 1 ? "waits" : "wait"} on you` : "",
  ].filter(Boolean);
  const summary = (
    <p className="text-xs text-muted-foreground">
      {parts.length === 0
        ? "No thread works on this spec."
        : `${parts.join(", ")}.`}
    </p>
  );
  const toolLabel = (pluginId: string, toolId: string) =>
    tools.find((tool) => tool.pluginId === pluginId && tool.toolId === toolId)
      ?.label ?? toolId;

  return (
    <FoldingCard
      label="Agents"
      trailing={
        threads.length > 0 ? <Value>{threads.length}</Value> : undefined
      }
      open={open}
      onOpenChange={onOpenChange}
      summary={summary}
    >
      {threads.length === 0 ? (
        summary
      ) : (
        <div className="backlog-item-rows">
          {threads.map(({ handoff, item }) => (
            <AgentsCardRow
              key={handoff.id}
              itemId={item._id}
              title={item.title}
              line={`${toolLabel(handoff.pluginId, handoff.toolId)} · ${
                handoff.state === "needs-you" ? "Needs you" : "Working"
              }`}
              age={formatWaitingAge(handoff.changedAt, now)}
              from={from}
            />
          ))}
        </div>
      )}
    </FoldingCard>
  );
}
