import { memo } from "react";
import { RiChatSmile2Line } from "@remixicon/react";
import type { ProcessWithReading } from "@/domain/backlog/process-profiles";
import { cn } from "@/lib/utils";

/**
 * Who has an item in a spec (ADR 0033, #1079), as Backlog's With column and
 * spec headers say it, and how many items under a parent or a spec wait on
 * the user. The process profile module decides both; these only word them.
 */

/** The column's word: You, Agent, the person's name, Someone else or —. */
export function withLabel(reading: ProcessWithReading): string {
  switch (reading.with) {
    case "you":
      return "You";
    case "agent":
      return "Agent";
    case "someoneElse":
      return reading.person?.displayName || "Someone else";
    case "nobody":
      return "—";
  }
}

/** The sentence a spec header and the cell's tooltip use. */
export function withSentence(reading: ProcessWithReading): string {
  switch (reading.with) {
    case "you":
      return reading.by === "handoff"
        ? "With you: its handoff needs you"
        : "With you";
    case "agent":
      return reading.by === "handoff"
        ? "With an agent: its handoff is working"
        : "With an agent";
    case "someoneElse":
      return `With ${reading.person?.displayName || "someone else"}`;
    case "nobody":
      return "With no one";
  }
}

/** Whether two readings word the same: a new reading after a write often does. */
function wordsTheSame(
  left: ProcessWithReading | undefined,
  right: ProcessWithReading | undefined,
) {
  return (
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.with === right.with &&
      left.by === right.by &&
      left.person?.displayName === right.person?.displayName)
  );
}

/**
 * A list row's With cell. An item outside every spec has no With, so its
 * cell stays empty and the column keeps its place. Memoized on what it
 * says: every row renders again on a store write, and the cell rarely
 * changes with it (`just ui-perf`).
 */
export const WithCell = memo(
  function WithCell({ reading }: { reading: ProcessWithReading | undefined }) {
    return (
      <span
        className={cn(
          "backlog-item-with",
          reading?.with === "you" && "is-you",
          reading?.with === "nobody" && "is-nobody",
        )}
        // A plain title: rows mount no tooltip until hovered (code standards).
        title={reading ? withSentence(reading) : undefined}
      >
        {reading ? (
          <>
            <span className="sr-only">{withSentence(reading)}</span>
            <span aria-hidden>{withLabel(reading)}</span>
          </>
        ) : null}
      </span>
    );
  },
  (previous, next) => wordsTheSame(previous.reading, next.reading),
);

/** "1 needs you", "3 need you": the items under it with the user. */
export function needYouText(count: number) {
  return `${count} ${count === 1 ? "needs" : "need"} you`;
}

/**
 * A parent's or a spec's count of items with the user; nothing at zero. In
 * a narrow list its words hide, for screen readers and its title only, so
 * the row's title keeps its room.
 */
export const NeedYouCount = memo(function NeedYouCount({
  count,
}: {
  count: number;
}) {
  if (count <= 0) return null;
  return (
    <span
      className="backlog-item-marker is-need-you"
      title={needYouText(count)}
    >
      <RiChatSmile2Line className="size-3" aria-hidden />
      {count}
      <span className="backlog-need-you-words">
        {` ${count === 1 ? "needs" : "need"} you`}
      </span>
    </span>
  );
});
