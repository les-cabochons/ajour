import {
  resolveHandoff,
  type HandoffTemplateContext,
  type HandoffTemplates,
  type HandoffToolRef,
  type LevelHandoffTemplates,
} from "@ajour/shared/handoff-templates";
import type { Handoff, HandoffStartRoute } from "@ajour/shared/handoffs";
import type {
  ProcessHandoff,
  ProcessReading,
  ThreadQuestion,
} from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";

/** A thread the spec page's Agents card lists, with its item. */
export interface SpecAgentThread {
  handoff: Handoff;
  item: LocalWorkItem;
}

/**
 * The spec page's Agents card (#1088): the threads that work or wait on
 * the user, unpaused, for the spec itself and every item of the spec at
 * any depth. Those waiting on the user come first, then the latest change.
 */
export function specAgentThreads(
  spec: LocalWorkItem,
  process: Pick<ProcessReading, "specOf">,
  handoffs: readonly Handoff[],
  workItems: readonly LocalWorkItem[],
): SpecAgentThread[] {
  const live = handoffs.filter(
    (handoff) =>
      !handoff.paused &&
      (handoff.state === "working" || handoff.state === "needs-you"),
  );
  if (live.length === 0) return [];
  const byId = new Map(workItems.map((item) => [item._id, item]));
  const threads: SpecAgentThread[] = [];
  for (const handoff of live) {
    const item = byId.get(handoff.workItemId);
    if (item && process.specOf(item)?.spec._id === spec._id)
      threads.push({ handoff, item });
  }
  const rank = (thread: SpecAgentThread) =>
    thread.handoff.state === "needs-you" ? 0 : 1;
  return threads.sort(
    (left, right) =>
      rank(left) - rank(right) ||
      right.handoff.changedAt - left.handoff.changedAt,
  );
}

/**
 * What a hand off takes from its item's process (#1088): the profile's
 * prompt for the item's level, and, for a spec, its open items, which
 * `{{spec.items}}` lists. Nothing outside every spec.
 */
export function handoffStartProcess(
  handoff: ProcessHandoff | undefined,
): Pick<HandoffStartRoute, "profilePrompt" | "spec"> {
  if (!handoff) return {};
  const profilePrompt = handoff.prompt ? { profilePrompt: handoff.prompt } : {};
  if (handoff.level !== "spec") return profilePrompt;
  return {
    ...profilePrompt,
    spec: {
      items: (handoff.openItems ?? []).map((item) => ({
        key: item.sourceExternalId ?? "",
        title: item.title,
        url: item.sourceUrl ?? "",
      })),
    },
  };
}

/** What one hand off fills, and what the user is told before it starts. */
export interface PreparedHandoff {
  filled: LevelHandoffTemplates;
  /** The process's prompt can't be used, so the Item prompt is. */
  notice?: string;
  /** Why it can't start: its prompt is longer than a hand off sends. */
  refusal?: string;
  /**
   * What it sends, prompt, title or branch, holds a spec's open items,
   * which the tool then receives.
   */
  sendsSpecItems: boolean;
}

/**
 * One hand off's templates, filled from its item's process (#1088): the
 * resolution the start (`resolveHandoff` on the local API, from
 * `handoffStartProcess`), Review prompt and Ask each time share, so each
 * shows what the start sends.
 */
export function prepareHandoff(input: {
  templates: HandoffTemplates;
  process: ProcessHandoff | undefined;
  /** The plugin's prompt template, else Ajour's. */
  defaultPrompt?: string;
  context: Omit<HandoffTemplateContext, "spec">;
  /** The tool it starts, whose limit the prompt keeps to. */
  tool?: HandoffToolRef;
}): PreparedHandoff {
  const { profilePrompt, spec } = handoffStartProcess(input.process);
  return resolveHandoff(input.templates, {
    level: spec ? "spec" : "item",
    ...(profilePrompt ? { profilePrompt } : {}),
    ...(input.defaultPrompt ? { defaultPrompt: input.defaultPrompt } : {}),
    context: { ...input.context, ...(spec ? { spec } : {}) },
    ...(input.tool ? { tool: input.tool } : {}),
  });
}

/**
 * The status words the shipped agent-handoff tools put in a waiting
 * thread's label, lower case: they say the thread waits, not what it asks.
 * T3 Code, OpenCode and Codex send "Waiting for you"; Codex also "Waiting
 * for approval" and "Waiting for your answer". The tools' other state
 * labels are here too, for a history entry that keeps one. A label outside
 * this list is a question. Claude Code's labels aren't read at all: only
 * its `waitingFor` is a question (`isClaudeCode`).
 */
const STATUS_LABELS = new Set([
  "waiting for you",
  "waiting for approval",
  "waiting for your answer",
  "waiting",
  "blocked",
  "needs you",
  "working",
  "starting",
  "unknown",
]);

function questionIn(label: unknown): string | undefined {
  if (typeof label !== "string") return undefined;
  const text = label.replace(/\s+/g, " ").trim();
  return text && !STATUS_LABELS.has(text.toLowerCase()) ? text : undefined;
}

/**
 * Claude Code's threads (the agent-handoff plugin's `claude` and
 * `claude-desktop` tools): their label is what Claude Code waits for, else
 * its own state or status word, so only `native.waitingFor` is a question.
 */
function isClaudeCode(record: Handoff) {
  return (
    record.pluginId === "agent-handoff" &&
    (record.toolId === "claude" || record.toolId === "claude-desktop")
  );
}

function questionText(record: Handoff): string | undefined {
  if (isClaudeCode(record)) {
    const text = questionIn(record.native?.waitingFor);
    // The plugin's label capitalizes it.
    return text && text.charAt(0).toUpperCase() + text.slice(1);
  }
  const current = record.native?.label;
  if (typeof current === "string" && current.trim()) return questionIn(current);
  const latest = record.history.at(-1);
  return latest?.state === "needs-you" ? questionIn(latest.label) : undefined;
}

/**
 * When the thread began the turn that ended in its current wait: the last
 * time before its latest Needs you that it went to working, else its
 * start. An agent posts its marked comment before it stops, so a wait
 * dated from when Ajour noticed it would hide the agent's own reason.
 */
function turnStartOf(record: Handoff): number {
  const { history } = record;
  let index = history.length - 1;
  while (index >= 0 && history[index]!.state !== "needs-you") index -= 1;
  for (index -= 1; index >= 0; index -= 1) {
    if (history[index]!.state === "working") return history[index]!.at;
  }
  return record.startedAt;
}

/**
 * The question a thread that waits on the user asks (#1088): the label its
 * tool reports now, else the one it gave on the latest Needs you (a
 * refresh that keeps the state updates `native`, not the history), when
 * that label is a question rather than a status word; for Claude Code,
 * only what it says it waits for. With it, when the thread began the turn
 * that ended in this wait (`turnStartOf`). None while it runs, is paused,
 * or reports only that it waits.
 */
export function threadQuestionOf(record: Handoff): ThreadQuestion | undefined {
  if (record.paused || record.state !== "needs-you") return undefined;
  const text = questionText(record);
  return text ? { text, since: turnStartOf(record) } : undefined;
}

/**
 * The thread waiting on the user that an item's question comes from
 * (#1083): the one that changed last among those that ask one, or else
 * the one waiting that changed last. The question shown and Open thread
 * both take it, so they never point at different threads.
 */
export function askingThreadOf(
  handoffs: readonly Handoff[],
): Handoff | undefined {
  let asking: Handoff | undefined;
  let waiting: Handoff | undefined;
  for (const handoff of handoffs) {
    if (handoff.paused || handoff.state !== "needs-you") continue;
    if (!waiting || handoff.changedAt > waiting.changedAt) waiting = handoff;
    if (
      threadQuestionOf(handoff) &&
      (!asking || handoff.changedAt > asking.changedAt)
    )
      asking = handoff;
  }
  return asking ?? waiting;
}

/**
 * The quiet line a hand off of an item says while its spec's thread is
 * live (#1088): never a block, the two run side by side.
 */
export function specThreadLine(
  handoff: ProcessHandoff | undefined,
): string | undefined {
  const thread = handoff?.specThread;
  if (!thread) return undefined;
  return thread.mark === "working"
    ? `Its spec, ${thread.spec.title}, has a thread working too.`
    : `Its spec, ${thread.spec.title}, has a thread waiting on you.`;
}
