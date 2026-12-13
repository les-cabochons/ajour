import {
  isCapabilityActive,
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
  findWorkItemOrRefuse,
  toAgentWorkItem,
  trackerFieldsOf,
} from "@/domain/agents/agent-read-model";
import {
  agentWithOf,
  processRefusalFor,
} from "@/domain/agents/agent-spec-reads";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import { chatAgentName } from "@/domain/agents/chat-client";
import { assigneeSourceOf } from "@/domain/backlog/assignees";
import type { CommentSource } from "@/domain/backlog/comments";
import type { ProcessHandBackChange } from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";
import { readAgentProcess } from "@/features/agents/agent-process";
import { assertCommentFits } from "@/features/agents/agent-comment-tools";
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
import { reentry } from "@/lib/wide-events";

/**
 * The tools that change who has a backlog item (#1085): `set_work_item_with`
 * writes what the item's spec's process profile says, and
 * `assign_work_item` and `set_work_item_labels` write one field. Each goes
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
] as const satisfies readonly WriteToolName[];
export type WithWriteTool = (typeof WITH_WRITE_TOOLS)[number];

const WITH_WORDS = {
  agent: "an agent",
  you: "you",
  nobody: "nobody",
} as const;

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "unknown error";

/** Refuses an item that has no tracker to write `what` to. */
function requireSynced(item: LocalWorkItem, what: string) {
  if (item.source === "manual" || !item.sourceId || !item.sourceConnectionId) {
    throw new AgentToolRefusal(
      `This item is only in Ajour, so it has no tracker to ${what}.`,
    );
  }
}

/** The plugins overview from the local API now, or a refusal. */
async function readOverview(): Promise<PluginsOverview> {
  try {
    return await fetchPluginsOverview();
  } catch (error) {
    throw new AgentToolRefusal(
      `Ajour couldn't read its plugin settings: ${errorMessage(error)}`,
    );
  }
}

/** The item's plugin's backlog flags, while its backlog capability is on. */
function connectorOf(item: LocalWorkItem, overview: PluginsOverview) {
  const group = overview.connectionGroups.find(
    (candidate) => candidate.plugin.id === item.source,
  );
  return group && isCapabilityActive(group, "connector")
    ? group.plugin.capabilities.connector
    : undefined;
}

/** Whether the change writes anything to the tracker. */
function writesAnything(change: ProcessHandBackChange) {
  return (
    change.addLabels !== undefined ||
    change.removeLabels !== undefined ||
    change.state !== undefined ||
    change.assignee !== undefined
  );
}

/**
 * Who makes the call: the agent's name, and the tool call's unit, taken
 * before the first `await`, so the writes after one are the agent's too.
 */
interface WithToolCall {
  clientName: string;
  asAgent: ReturnType<typeof reentry>;
}

/** What the writes read of an item, which a sync may change meanwhile. */
const trackerFieldsKey = (item: LocalWorkItem) =>
  JSON.stringify([
    item.labels,
    item.assignee,
    item.otherAssignees,
    item.sourceStatusLabel,
    item.status,
  ]);

/**
 * Writes the change to the item's tracker at once, after the checks that
 * refuse it while the user's own change waits. Undefined when the tracker
 * already had every value.
 */
async function writeAtOnce(
  item: LocalWorkItem,
  change: ProcessHandBackChange,
  { clientName, asAgent }: WithToolCall,
): Promise<TrackerWrite | undefined> {
  refuseWhileUserWriteWaits(item._id);
  const writes = asAgent(() =>
    localStore.writeWorkItemToSource(item._id, change),
  );
  if (!writes) return undefined;
  return asAgent(() => writeToTrackerAtOnce(null, [item._id], clientName));
}

/** The item after the write: its fields, who has it now, and the write. */
async function outcome(
  workItemId: string,
  action: string,
  trackerWrite: TrackerWrite | undefined,
): Promise<AgentWriteOutcome> {
  const { state, process } = await readAgentProcess("withSettings");
  const item = findWorkItemOrRefuse(state, workItemId);
  const holder = agentWithOf(process, item);
  return {
    output: {
      ...toAgentWorkItem(state, item, Date.now()),
      ...trackerFieldsOf(item),
      ...(holder ? { with: holder } : {}),
      ...(trackerWrite ? { trackerWrite } : {}),
    },
    undoToken: null,
    action,
    objectId: item._id,
    objectTitle: item.title,
    undoSubject: "backlog item",
  };
}

/** The reason's comment: it starts with the profile's marker once. */
function markedReason(marker: string | undefined, reason: string) {
  if (!marker || reason.trimStart().startsWith(marker)) return reason;
  return `${marker} ${reason}`;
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
    let access;
    try {
      access = await readAgentCommentAccess(item);
    } catch (error) {
      throw new AgentToolRefusal(
        `Ajour couldn't read its plugin settings: ${errorMessage(error)}`,
      );
    }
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

/** Whether a person is named `wanted`: their id, email or name, any case. */
function isNamed(person: BacklogPerson, wanted: string) {
  const key = wanted.toLowerCase();
  return [person.id, person.email, person.displayName].some(
    (value) => value !== undefined && value.toLowerCase() === key,
  );
}

/**
 * The person `wanted` names: "me" is the user's own account, else exactly
 * one person by id, email or name among those Ajour knows (the user, the
 * connection's agent accounts and the item's assignees), then among those
 * the tracker can assign the item to.
 */
async function findPerson(
  item: LocalWorkItem,
  wanted: string,
  overview: PluginsOverview,
): Promise<BacklogPerson> {
  const tracker = trackerNameOf(item);
  const connection = overview.connectionGroups
    .find((group) => group.plugin.id === item.source)
    ?.connections.find((candidate) => candidate.id === item.sourceConnectionId);
  const viewer = connection?.backlogViewerAssignee;
  if (wanted.toLowerCase() === "me") {
    if (viewer) return viewer;
    throw new AgentToolRefusal(
      `Ajour doesn't know the user's ${tracker} account yet. It learns it on the next full sync.`,
    );
  }
  const known = [
    ...(viewer ? [viewer] : []),
    ...(localStore.snapshot().processProfiles?.[item.sourceConnectionId ?? ""]
      ?.agentAccounts ?? []),
    ...(item.assignee ? [item.assignee] : []),
    ...(item.otherAssignees ?? []),
  ];
  const knownMatch = known.find((person) => isNamed(person, wanted));
  if (knownMatch) return knownMatch;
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
  const exact = found.filter((person) => isNamed(person, wanted));
  const unique = exact.filter(
    (person, index) =>
      exact.findIndex((other) => other.id === person.id) === index,
  );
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
  const overview = await readOverview();
  const connector = connectorOf(seen, overview);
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
  const both = input.add.filter((name) => input.remove.includes(name));
  if (both.length > 0) {
    throw new AgentToolRefusal(
      `A label can't be both added and removed: ${[...new Set(both)].join(", ")}.`,
    );
  }
  const seen = findWorkItemOrRefuse(localStore.snapshot(), input.item);
  requireSynced(seen, "write labels to");
  const overview = await readOverview();
  const connector = connectorOf(seen, overview);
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
  }
}
