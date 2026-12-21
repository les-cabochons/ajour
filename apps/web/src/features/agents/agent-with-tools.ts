import {
  BACKLOG_WRITE_LIST_MAX,
  type BacklogPerson,
  type PluginsOverview,
} from "@ajour/shared";
import {
  writeToolInputSchemas,
  type AgentClientRef,
  type TrackerWrite,
  type WriteToolName,
} from "@ajour/shared/agent-tools";
import {
  agentBlockersOf,
  findWorkItemOrRefuse,
  toAgentWorkItem,
  trackerFieldsOf,
} from "@/domain/agents/agent-read-model";
import {
  agentWithOf,
  processRefusalFor,
} from "@/domain/agents/agent-spec-reads";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import {
  markedReason,
  peopleNamed,
  trackerFieldsKey,
  writesAnything,
} from "@/domain/agents/agent-with-writes";
import { chatAgentName } from "@/domain/agents/chat-client";
import { assigneeSourceOf } from "@/domain/backlog/assignees";
import type { CommentSource } from "@/domain/backlog/comments";
import { sourceWriteListOverLimit } from "@/domain/backlog/backlog-item-lifecycle";
import { connectorSourceOf } from "@/domain/backlog/connector-source";
import { agentAccountsOf, WITH_WORDS } from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";
import {
  refuseBothWays,
  resolveBlockers,
} from "@/features/agents/agent-blockers";
import { readAgentProcess } from "@/features/agents/agent-process";
import {
  assertCommentFits,
  errorMessage,
} from "@/features/agents/agent-comment-tools";
import {
  postSettleCommentAtOnce,
  refuseWhileUserWriteWaits,
  requireAgentTrackerWriteAccess,
  trackerNameOf,
  writeToTrackerAtOnce,
} from "@/features/agents/agent-tracker-writes";
import type { AgentWriteOutcome } from "@/features/agents/agent-write-tools";
import { assigneeSearch } from "@/features/backlog/assignee-search";
import { readAgentCommentAccess } from "@/lib/agent-comment-access";
import { fetchPluginsOverview } from "@/lib/app-api";
import { localStore } from "@/lib/local-store";
import { getSourceItems } from "@/lib/source-items";
import { reentry } from "@/lib/wide-events";

/**
 * The tools that change who has a backlog item (#1085): `set_work_item_with`
 * writes what the item's spec's process profile says, and
 * `assign_work_item` and `set_work_item_labels` write one field, as
 * `set_blockers` writes the item's blocking links (#1093). Each goes
 * to the tracker at once, with no Undo (ADR 0034), needs "Read and write"
 * agent access on the item's connection, and is held for Sync review, with
 * the result saying the tracker is unchanged, when the connection holds
 * edits. What the plugin can't write refuses with a reason, before
 * anything changes.
 */

export const WITH_WRITE_TOOLS = [
  "set_work_item_with",
  "assign_work_item",
  "set_work_item_labels",
  "set_blockers",
] as const satisfies readonly WriteToolName[];
export type WithWriteTool = (typeof WITH_WRITE_TOOLS)[number];

/**
 * Refuses an item that has no tracker to write `what` to, and a done one,
 * whose tracker Ajour no longer changes.
 */
function requireSynced(item: LocalWorkItem, what: string) {
  if (item.source === "manual" || !item.sourceId || !item.sourceConnectionId) {
    throw new AgentToolRefusal(
      `This item is only in Ajour, so it has no tracker to ${what}.`,
    );
  }
  if (item.status === "archived") {
    throw new AgentToolRefusal(
      `This item is done in Ajour, so Ajour doesn't change it in ${trackerNameOf(item)}.`,
    );
  }
}

/** What Ajour reads of its plugin settings now, or a refusal. */
async function readPluginSettings<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    throw new AgentToolRefusal(
      `Ajour couldn't read its plugin settings: ${errorMessage(error)}`,
    );
  }
}

/**
 * Who makes the call: the agent's name, and the tool call's unit, taken
 * before the first `await`, so the writes after one are the agent's too.
 */
interface WithToolCall {
  clientName: string;
  asAgent: ReturnType<typeof reentry>;
}

/**
 * Writes the change to the item's tracker at once, after the checks that
 * refuse it while the user's own change waits. Undefined when the tracker
 * already had every value.
 */
async function writeAtOnce(
  item: LocalWorkItem,
  change: Parameters<typeof localStore.writeWorkItemToSource>[1],
  { clientName, asAgent }: WithToolCall,
): Promise<TrackerWrite | undefined> {
  refuseWhileUserWriteWaits(item._id);
  refusePastListLimit(item._id, change);
  const writes = asAgent(() =>
    localStore.writeWorkItemToSource(item._id, change),
  );
  if (!writes) return undefined;
  return asAgent(() => writeToTrackerAtOnce(null, [item._id], clientName));
}

/**
 * Refuses a change that would take the item's waiting write, such as one
 * held for Sync review, past the labels or links one write sends: the
 * plugin would refuse it whole. Nothing changes, and a held write stays.
 */
function refusePastListLimit(
  workItemId: string,
  change: Parameters<typeof localStore.writeWorkItemToSource>[1],
) {
  const item = findWorkItemOrRefuse(localStore.snapshot(), workItemId);
  const over = sourceWriteListOverLimit(item, change);
  if (!over) return;
  throw new AgentToolRefusal(
    `One write to ${trackerNameOf(item)} sends at most ${BACKLOG_WRITE_LIST_MAX} ${over === "blockers" ? "blocking links" : "labels"} each way, and this change would take the item's waiting write past that. Nothing changed: the user can send or discard the waiting change in Sync review first.`,
  );
}

/** The item after the write: its fields, who has it now, and the write. */
async function outcome(
  workItemId: string,
  action: string,
  trackerWrite: TrackerWrite | undefined,
  { blockers = false }: { blockers?: boolean } = {},
): Promise<AgentWriteOutcome> {
  const { state, process } = await readAgentProcess("withSettings");
  const item = findWorkItemOrRefuse(state, workItemId);
  const holder = agentWithOf(process, item);
  const blockedBy = blockers
    ? agentBlockersOf(item, state.workItems, getSourceItems())
    : undefined;
  return {
    output: {
      ...toAgentWorkItem(state, item, Date.now()),
      ...trackerFieldsOf(item),
      ...(holder ? { with: holder } : {}),
      ...(blockedBy ? { blockedBy } : {}),
      ...(trackerWrite ? { trackerWrite } : {}),
    },
    undoToken: null,
    action,
    objectId: item._id,
    objectTitle: item.title,
    undoSubject: "backlog item",
  };
}

async function setWorkItemWith(
  rawInput: unknown,
  call: WithToolCall,
): Promise<AgentWriteOutcome> {
  const input = writeToolInputSchemas.set_work_item_with.parse(rawInput);
  if (input.with === "you" && input.reason === undefined) {
    throw new AgentToolRefusal(
      "Give a reason with you: the user reads it in Needs you, so they know what you ask.",
    );
  }
  if (input.with !== "you" && input.reason !== undefined) {
    throw new AgentToolRefusal(
      "A reason goes with you only. Post anything else with post_work_item_comment.",
    );
  }
  const seen = findWorkItemOrRefuse(localStore.snapshot(), input.item);
  requireSynced(seen, "write to");
  const { state, process } = await readAgentProcess("always");
  const item = findWorkItemOrRefuse(state, seen._id);
  const notRead = processRefusalFor(process, item);
  if (notRead) throw new AgentToolRefusal(notRead);
  const plan = process.reading.withChangeOf(item, input.with);
  if (plan.kind === "refused") throw new AgentToolRefusal(plan.reason);

  // The reason's comment is checked before anything is written, so a
  // refusal leaves the item as it was.
  let comment: { source: CommentSource; body: string } | undefined;
  if (input.reason !== undefined) {
    const access = await readPluginSettings(() => readAgentCommentAccess(item));
    if (!access.source) {
      throw new AgentToolRefusal(
        `${trackerNameOf(item)} doesn't take comments from Ajour, so Ajour can't post your reason. Ask the user in your reply instead.`,
      );
    }
    const body = markedReason(
      process.reading.specOf(item)?.profile.reasonMarker,
      input.reason,
    );
    assertCommentFits(access.source, body);
    comment = { source: access.source, body };
  }
  if (writesAnything(plan.change) || comment) {
    await requireAgentTrackerWriteAccess(item);
  }
  // The change was planned on the item as it was: a sync since may have
  // put it with someone else already.
  const current = findWorkItemOrRefuse(localStore.snapshot(), item._id);
  if (trackerFieldsKey(current) !== trackerFieldsKey(item)) {
    throw new AgentToolRefusal(
      "The item changed while Ajour prepared the write. Read it again with get_work_item.",
    );
  }

  const action = `Put a backlog item with ${WITH_WORDS[input.with]}`;
  const written = writesAnything(plan.change)
    ? await writeAtOnce(current, plan.change, call)
    : undefined;
  if (!comment) return outcome(item._id, action, written);
  const { source, body } = comment;
  const trackerWrite = await call.asAgent(() =>
    postSettleCommentAtOnce(
      findWorkItemOrRefuse(localStore.snapshot(), item._id),
      source,
      body,
      call.clientName,
      written,
    ),
  );
  return outcome(item._id, action, trackerWrite);
}

/**
 * The person `wanted` names: "me" is the user's own account, else exactly
 * one person by id, email or name among those Ajour knows (the user, the
 * connection's agent accounts and the item's assignees), then among those
 * the tracker can assign the item to. `assign_work_item` and a settle's
 * `assigneeId` name people this way.
 */
export async function findPerson(
  item: LocalWorkItem,
  wanted: string,
  overview: PluginsOverview,
): Promise<BacklogPerson> {
  const tracker = trackerNameOf(item);
  const viewer = connectorSourceOf(item, overview)?.connection
    .backlogViewerAssignee;
  if (wanted.toLowerCase() === "me") {
    if (viewer) return viewer;
    throw new AgentToolRefusal(
      `Ajour doesn't know the user's ${tracker} account yet. It learns it on the next full sync.`,
    );
  }
  const known = [
    ...(viewer ? [viewer] : []),
    ...agentAccountsOf(localStore.snapshot(), item.sourceConnectionId),
    ...(item.assignee ? [item.assignee] : []),
    ...(item.otherAssignees ?? []),
  ];
  const knownMatches = peopleNamed(known, wanted);
  if (knownMatches.length === 1) return knownMatches[0]!;
  const source = assigneeSourceOf(item, overview);
  if (!source) throw new AgentToolRefusal(`${tracker} can't write assignees.`);
  let found: BacklogPerson[];
  try {
    found = await assigneeSearch(source)(wanted);
  } catch (error) {
    throw new AgentToolRefusal(
      `Ajour couldn't search the people ${tracker} can assign: ${errorMessage(error)}`,
    );
  }
  // Two people Ajour knows by one name count with those the tracker finds.
  const unique = peopleNamed([...knownMatches, ...found], wanted);
  if (unique.length === 1) return unique[0]!;
  const offered = (unique.length > 1 ? unique : found)
    .map((person) => `${person.displayName} (${person.id})`)
    .join(", ");
  if (!offered) {
    throw new AgentToolRefusal(
      `No one ${tracker} can assign matches "${wanted}".`,
    );
  }
  throw new AgentToolRefusal(
    unique.length > 1
      ? `More than one person ${tracker} can assign is "${wanted}". Call again with one of their ids: ${offered}.`
      : `No one ${tracker} can assign is exactly "${wanted}". Call again with one of: ${offered}.`,
  );
}

async function assignWorkItem(
  rawInput: unknown,
  call: WithToolCall,
): Promise<AgentWriteOutcome> {
  const input = writeToolInputSchemas.assign_work_item.parse(rawInput);
  const seen = findWorkItemOrRefuse(localStore.snapshot(), input.item);
  requireSynced(seen, "assign it in");
  const overview = await readPluginSettings(fetchPluginsOverview);
  const connector = connectorSourceOf(seen, overview)?.group.plugin.capabilities
    .connector;
  if (!connector?.settle || !connector.assign) {
    throw new AgentToolRefusal(`${trackerNameOf(seen)} can't write assignees.`);
  }
  await requireAgentTrackerWriteAccess(seen);
  const person =
    input.person === null
      ? null
      : await findPerson(seen, input.person, overview);
  const item = findWorkItemOrRefuse(localStore.snapshot(), seen._id);
  const trackerWrite = await writeAtOnce(item, { assignee: person }, call);
  return outcome(
    item._id,
    person ? "Assigned a backlog item" : "Unassigned a backlog item",
    trackerWrite,
  );
}

async function setWorkItemLabels(
  rawInput: unknown,
  call: WithToolCall,
): Promise<AgentWriteOutcome> {
  const input = writeToolInputSchemas.set_work_item_labels.parse(rawInput);
  if (input.add.length === 0 && input.remove.length === 0) {
    throw new AgentToolRefusal("Name at least one label to add or remove.");
  }
  // Label names match without case, as the backlog's labelKey compares them.
  const removing = new Set(input.remove.map((name) => name.toLowerCase()));
  const both = new Map<string, string>();
  for (const name of input.add) {
    const key = name.toLowerCase();
    if (removing.has(key) && !both.has(key)) both.set(key, name);
  }
  if (both.size > 0) {
    throw new AgentToolRefusal(
      `A label can't be both added and removed: ${[...both.values()].join(", ")}.`,
    );
  }
  const seen = findWorkItemOrRefuse(localStore.snapshot(), input.item);
  requireSynced(seen, "write labels to");
  const overview = await readPluginSettings(fetchPluginsOverview);
  const connector = connectorSourceOf(seen, overview)?.group.plugin.capabilities
    .connector;
  if (!connector?.settle || !connector.labels?.write) {
    throw new AgentToolRefusal(`${trackerNameOf(seen)} can't write labels.`);
  }
  await requireAgentTrackerWriteAccess(seen);
  const item = findWorkItemOrRefuse(localStore.snapshot(), seen._id);
  const trackerWrite = await writeAtOnce(
    item,
    {
      ...(input.add.length > 0 ? { addLabels: input.add } : {}),
      ...(input.remove.length > 0 ? { removeLabels: input.remove } : {}),
    },
    call,
  );
  return outcome(item._id, "Changed a backlog item's labels", trackerWrite);
}

async function setBlockers(
  rawInput: unknown,
  call: WithToolCall,
): Promise<AgentWriteOutcome> {
  const input = writeToolInputSchemas.set_blockers.parse(rawInput);
  if (input.add.length === 0 && input.remove.length === 0) {
    throw new AgentToolRefusal("Name at least one blocker to add or remove.");
  }
  const seen = findWorkItemOrRefuse(localStore.snapshot(), input.item);
  requireSynced(seen, "write blocking links to");
  const overview = await readPluginSettings(fetchPluginsOverview);
  const source = connectorSourceOf(seen, overview);
  const connector = source?.group.plugin.capabilities.connector;
  const tracker = trackerNameOf(seen);
  if (!connector?.settle || !connector.blockers?.write) {
    throw new AgentToolRefusal(`${tracker} can't write blocking links.`);
  }
  await requireAgentTrackerWriteAccess(seen);
  const place = {
    pluginId: seen.source,
    connectionId: seen.sourceConnectionId!,
    connectionLabel:
      source?.connection.label ??
      seen.sourceConnectionLabel ??
      seen.sourceConnectionId!,
    tracker,
  };
  const self = seen.sourceId;
  const add = await resolveBlockers(place, input.add, { self });
  const remove = await resolveBlockers(place, input.remove, {
    known: seen.blockedBy,
    self,
  });
  refuseBothWays(add, remove);
  // Naming a blocker may have refreshed it: write to the item as it is now,
  // with the Agent access the user gives it now.
  const item = findWorkItemOrRefuse(localStore.snapshot(), seen._id);
  requireSynced(item, "write blocking links to");
  await requireAgentTrackerWriteAccess(item);
  const trackerWrite = await writeAtOnce(
    item,
    {
      ...(add.length > 0
        ? { addBlockedBy: add.map((blocker) => blocker.sourceId) }
        : {}),
      ...(remove.length > 0
        ? { removeBlockedBy: remove.map((blocker) => blocker.sourceId) }
        : {}),
    },
    call,
  );
  return outcome(item._id, "Changed what blocks a backlog item", trackerWrite, {
    blockers: true,
  });
}

/** Runs one of the tools that change who has a backlog item. */
export function runWithWriteTool(
  tool: WithWriteTool,
  rawInput: unknown,
  client: AgentClientRef,
): Promise<AgentWriteOutcome> {
  const call: WithToolCall = {
    // A chat's write is named by its agent alone, as in its other writes.
    clientName: chatAgentName(client),
    // Taken now, before the first `await`.
    asAgent: reentry({ trigger: "agent" }),
  };
  switch (tool) {
    case "set_work_item_with":
      return setWorkItemWith(rawInput, call);
    case "assign_work_item":
      return assignWorkItem(rawInput, call);
    case "set_work_item_labels":
      return setWorkItemLabels(rawInput, call);
    case "set_blockers":
      return setBlockers(rawInput, call);
  }
}
