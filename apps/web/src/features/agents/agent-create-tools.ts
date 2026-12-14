import {
  agentAccessAllows,
  connectionAgentAccess,
  CREATE_ITEM_OPERATION,
  isCapabilityActive,
  placementRefusalOf,
  pluginHasBacklog,
  type BacklogCreateItemRequest,
  type BacklogCreateItemResult,
  type PluginsOverview,
} from "@ajour/shared";
import {
  accessChoiceOfOperation,
  connectionAccessAllows,
} from "@ajour/shared/connection-access";
import { resolveBlockers } from "@/features/agents/agent-blockers";
import {
  CREATE_WORK_ITEM_PLACEMENT_REFUSAL,
  isTrackerCreate,
  writeToolInputSchemas,
  type AgentClientRef,
  type TrackerWrite,
} from "@ajour/shared/agent-tools";
import {
  toAgentWorkItem,
  trackerFieldsOf,
} from "@/domain/agents/agent-read-model";
import { agentWithOf } from "@/domain/agents/agent-spec-reads";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import { chatAgentName } from "@/domain/agents/chat-client";
import {
  profileOriginOf,
  type ProcessCreateRequest,
} from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";
import { errorMessage } from "@/features/agents/agent-comment-tools";
import { resolveAgentItem } from "@/features/agents/agent-item-references";
import { readAgentProcess } from "@/features/agents/agent-process";
import type { AgentWriteOutcome } from "@/features/agents/agent-write-tools";
import {
  AppApiError,
  createBacklogItemInSource,
  fetchPluginsOverview,
  syncBacklogConnection,
} from "@/lib/app-api";
import { localStore } from "@/lib/local-store";
import { recordMcpWrite } from "@/lib/mcp-writes";
import { reentry } from "@/lib/wide-events";

/**
 * An agent's creates in a tracker (#1091): `create_spec`, and
 * `create_work_item` with `source`. Each goes to the tracker at once, with
 * no Undo (ADR 0034), as the connection's process profile says a spec, an
 * item or a subitem is created there. Every check runs before the create,
 * so a refusal creates nothing: the plugin creates items, the connection
 * gives agents "Read and write", and its Create work items choice is on.
 * Ajour keeps a new tree top's source id with its profile, so full syncs
 * keep it whatever the spec rules say while that profile applies (spec
 * #1067, ADR 0036), and its creation for Activity, both before the refresh
 * that brings it into the backlog at once. A step after the create that
 * failed, in the tracker or in Ajour's own record, comes back as a partial
 * success with the item's reference, so the agent fixes it rather than
 * creating the item again. There is no delete.
 */

type ConnectionGroup = PluginsOverview["connectionGroups"][number];
type Connection = ConnectionGroup["connections"][number];

/** A connection that may hold the new item, with its plugin. */
interface CreatePlace {
  group: ConnectionGroup;
  connection: Connection;
}

/** The fields a create in a tracker leaves for the tools that edit items. */
const LOCAL_ONLY_FIELDS = [
  ["projectId", "edit_work_item"],
  ["taskId", "edit_work_item"],
  ["priority", "edit_work_item"],
  ["workflowStateId", "move_work_item"],
  ["remainingEstimateHours", "edit_work_item"],
] as const;

/** Whether `create_work_item`'s input creates the item in a tracker. */
export function createsInTracker(rawInput: unknown) {
  return isTrackerCreate("create_work_item", rawInput);
}

/** The backlog connections the overview lists, with their plugins. */
function backlogPlaces(overview: PluginsOverview): CreatePlace[] {
  return overview.connectionGroups.flatMap((group) =>
    group.enabled && pluginHasBacklog(group.plugin)
      ? group.connections.map((connection) => ({ group, connection }))
      : [],
  );
}

const sameName = (a: string | undefined, b: string) =>
  a?.trim().toLowerCase() === b.trim().toLowerCase();

const labelsOf = (places: readonly CreatePlace[]) =>
  places.map(({ connection }) => connection.label).join(", ");

/**
 * The connection `named` names: by its id, else by its name when only one
 * has it. Two connections may share a name, so then the agent passes the
 * id, as an item's reference does (`domain/agents/item-references.ts`).
 */
function namedPlace(places: readonly CreatePlace[], named: string) {
  const byId = places.find(({ connection }) => connection.id === named.trim());
  if (byId) return byId;
  const byName = places.filter(({ connection }) =>
    sameName(connection.label, named),
  );
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) {
    throw new AgentToolRefusal(
      `Several connections are named "${named}": ${byName.map(({ connection }) => connection.id).join(", ")}. Pass the id of the one to create it on.`,
    );
  }
  throw new AgentToolRefusal(
    places.length > 0
      ? `No backlog connection is named "${named}". Name one of: ${labelsOf(places)}.`
      : `No backlog connection is named "${named}": Ajour has none.`,
  );
}

/**
 * The connection a top-level create goes on: the one named, else the one
 * whose items are in the source project, else the one connection whose
 * plugin creates items.
 */
function placeForProject(
  overview: PluginsOverview,
  project: string,
  named: string | undefined,
): CreatePlace {
  const places = backlogPlaces(overview);
  if (named !== undefined) return namedPlace(places, named);
  const items = localStore.snapshot().workItems;
  const holding = places.filter(({ group, connection }) =>
    items.some(
      (item) =>
        item.source === group.plugin.id &&
        item.sourceConnectionId === connection.id &&
        sameName(item.sourceProjectName, project),
    ),
  );
  if (holding.length === 1) return holding[0]!;
  if (holding.length > 1) {
    throw new AgentToolRefusal(
      `More than one connection holds ${project}: ${labelsOf(holding)}. Name one with connection.`,
    );
  }
  const creating = places.filter(
    ({ group }) => group.plugin.capabilities.connector?.createItem,
  );
  if (creating.length === 1) return creating[0]!;
  if (creating.length > 1) {
    throw new AgentToolRefusal(
      `Ajour has no item from ${project} yet, so it can't tell which connection it's on. Name one with connection: ${labelsOf(creating)}.`,
    );
  }
  throw new AgentToolRefusal(
    places.length > 0
      ? `None of Ajour's backlog connections can create items from Ajour (${labelsOf(places)}).`
      : "Ajour has no backlog connection to create the item in.",
  );
}

/**
 * The source project as the tracker spells it, which the connection's
 * per-project profiles are kept under: from its synced items, else from a
 * project the user gave its own profiles, else as the agent wrote it.
 * GitHub reads `acme/api` as `Acme/API`, but an override stored as
 * `Acme/API` would miss the agent's spelling.
 */
function canonicalProject({ group, connection }: CreatePlace, project: string) {
  const fromItem = localStore
    .snapshot()
    .workItems.find(
      (item) =>
        item.source === group.plugin.id &&
        item.sourceConnectionId === connection.id &&
        sameName(item.sourceProjectName, project),
    )?.sourceProjectName;
  if (fromItem) return fromItem;
  const settings = localStore.snapshot().processProfiles;
  const projects =
    settings && Object.hasOwn(settings, connection.id)
      ? settings[connection.id]!.projects
      : undefined;
  return (
    Object.keys(projects ?? {}).find((name) => sameName(name, project)) ??
    project.trim()
  );
}

/** The parent's connection, for an item created under it. */
function placeOfParent(
  overview: PluginsOverview,
  parent: LocalWorkItem,
): CreatePlace {
  const place = backlogPlaces(overview).find(
    ({ group, connection }) =>
      group.plugin.id === parent.source &&
      connection.id === parent.sourceConnectionId,
  );
  if (place) return place;
  throw new AgentToolRefusal(
    `The parent's connection${parent.sourceConnectionLabel ? `, "${parent.sourceConnectionLabel}",` : ""} is gone or turned off, so Ajour can't create an item under it.`,
  );
}

/**
 * Refuses the create unless the plugin creates items, the connection gives
 * agents "Read and write", and its Create work items choice is on.
 */
function requireCreateAccess({ group, connection }: CreatePlace) {
  const tracker = group.plugin.displayName;
  if (
    !isCapabilityActive(group, "connector") ||
    !group.plugin.capabilities.connector?.createItem
  ) {
    throw new AgentToolRefusal(`${tracker} can't create items from Ajour.`);
  }
  if (!agentAccessAllows(connectionAgentAccess(connection), "readWrite")) {
    throw new AgentToolRefusal(
      `The user hasn't allowed agents to write to ${tracker} on the "${connection.label}" connection. They can set "Agent access" to "Read and write" on it in Ajour's Settings, under Plugins.`,
    );
  }
  const choice = accessChoiceOfOperation(
    group.connectionAccess ?? [],
    CREATE_ITEM_OPERATION,
  );
  // Only a plugin whose access choices gate its creates may create: the
  // local API refuses the others too.
  if (!choice) {
    throw new AgentToolRefusal(
      `${tracker} has no Create work items access choice, so Ajour doesn't let agents create items with it.`,
    );
  }
  if (!connectionAccessAllows(group, connection, CREATE_ITEM_OPERATION)) {
    throw new AgentToolRefusal(
      `Creating work items is off on the "${connection.label}" connection, so Ajour created nothing in ${tracker}. The user can turn on "${choice.label}" on it in Ajour's Settings, under Plugins.`,
    );
  }
}

/**
 * The source ids of the items that block the new one, in its connection
 * (#1093). Blocking links count under Edit work items: a create can't be
 * held for Sync review, so with that choice off one that links is refused,
 * as the local API refuses it (spec #1067: a create refuses rather than
 * being held). The refusal names the two steps that get the links held:
 * create without them, then `set_blockers`.
 */
async function blockersOfCreate(
  { group, connection }: CreatePlace,
  references: readonly string[],
): Promise<string[]> {
  const tracker = group.plugin.displayName;
  if (!group.plugin.capabilities.connector?.blockers?.write) {
    throw new AgentToolRefusal(
      `${tracker} can't write blocking links, so leave out blocked_by.`,
    );
  }
  if (!connectionAccessAllows(group, connection, "writeSettle")) {
    const choice = accessChoiceOfOperation(
      group.connectionAccess ?? [],
      "writeSettle",
    );
    throw new AgentToolRefusal(
      `Editing work items is off on the "${connection.label}" connection, and blocking links count as edits, so Ajour created nothing in ${tracker}. To link them anyway, take two steps: call create_work_item again without blocked_by, then set_blockers on the new item, and Ajour holds those links for the user to approve in Sync review. Or ask the user to turn on "${choice?.label ?? "Edit work items"}" on it in Ajour's Settings, under Plugins.`,
    );
  }
  const blockers = await resolveBlockers(
    {
      pluginId: group.plugin.id,
      connectionId: connection.id,
      connectionLabel: connection.label,
      tracker,
    },
    references,
  );
  return blockers.map((blocker) => blocker.sourceId);
}

/** The plugin settings, read now from the local API (ADR 0004). */
async function readOverview() {
  try {
    return await fetchPluginsOverview();
  } catch (error) {
    throw new AgentToolRefusal(
      `Ajour couldn't read its plugin settings: ${errorMessage(error)}`,
    );
  }
}

/** What the agent asked for, read from either tool's input. */
interface CreateAsk {
  as: "spec" | "item";
  title: string;
  description?: string;
  project?: string;
  parentReference?: string;
  connection?: string;
  with?: ProcessCreateRequest["with"];
  process?: string;
  type?: string;
  /** References to the items that block it (#1093). */
  blockedBy?: readonly string[];
  /** Where the tracker files it, for a plugin that declares `areaAndIteration`. */
  area?: string;
  iteration?: string;
}

function readAsk(tool: CreateTool, rawInput: unknown): CreateAsk {
  if (tool === "create_spec") {
    const input = writeToolInputSchemas.create_spec.parse(rawInput);
    return {
      as: "spec",
      title: input.title,
      description: input.description,
      project: input.in,
      connection: input.connection,
      with: input.with,
      process: input.process,
      type: input.type,
      area: input.area,
      iteration: input.iteration,
    };
  }
  const input = writeToolInputSchemas.create_work_item.parse(rawInput);
  if (input.area !== undefined || input.iteration !== undefined) {
    throw new AgentToolRefusal(CREATE_WORK_ITEM_PLACEMENT_REFUSAL);
  }
  for (const [field, editTool] of LOCAL_ONLY_FIELDS) {
    if (input[field] !== undefined) {
      throw new AgentToolRefusal(
        `With source, Ajour creates the item in its tracker from its title, description, parent, with and type. Set ${field} with ${editTool} once it's created.`,
      );
    }
  }
  if (input.source === true && input.parentWorkItemId === undefined) {
    throw new AgentToolRefusal(
      "Source true puts the item in its parent's tracker: give parentWorkItemId, or a source project, such as owner/repo, for an item at the top there.",
    );
  }
  if (input.source !== true && input.parentWorkItemId !== undefined) {
    throw new AgentToolRefusal(
      "An item under a parent goes in its parent's tracker: give source true with parentWorkItemId.",
    );
  }
  return {
    as: "item",
    title: input.title,
    description: input.description,
    ...(input.source === true
      ? { parentReference: input.parentWorkItemId }
      : { project: input.source }),
    connection: input.connection,
    with: input.with,
    type: input.type,
    ...(input.blocked_by ? { blockedBy: input.blocked_by } : {}),
  };
}

/** The parent a child is created under, which must be in a tracker. */
async function findParent(reference: string, connection: string | undefined) {
  const parent = await resolveAgentItem({ item: reference, connection });
  if (
    parent.source === "manual" ||
    !parent.sourceId ||
    !parent.sourceConnectionId
  ) {
    throw new AgentToolRefusal(
      "The parent is only in Ajour, so it has no tracker to create the item in. Leave out source for an item only in Ajour.",
    );
  }
  if (parent.status === "archived") {
    throw new AgentToolRefusal(
      "The parent is done in Ajour, so Ajour doesn't create items under it.",
    );
  }
  if (!parent.sourceProjectName) {
    throw new AgentToolRefusal(
      "Ajour doesn't know the parent's source project yet. It learns it on the next full sync.",
    );
  }
  return parent;
}

/**
 * Whether a failed create surely created nothing: the local API says so
 * (`created: "no"`: the plugin refused before the create, or the tracker
 * answered it with errors), or refused it before the plugin ran, answering
 * 4xx with no word on it. `created: "unknown"` (a lost answer, a 5xx, a
 * timeout, a crash, or access turned off while the create ran) and a
 * request whose answer never came may follow the create.
 */
function createdNothing(error: unknown) {
  if (!(error instanceof AppApiError)) return false;
  const created = error.payload?.created;
  if (created !== undefined) return created === "no";
  return error.status < 500;
}

/** Brings the new item into the backlog: the item, or why it isn't there. */
async function refreshCreated(
  { group, connection }: CreatePlace,
  created: BacklogCreateItemResult,
  asAgent: ReturnType<typeof reentry>,
): Promise<{ item?: LocalWorkItem; notIn?: string }> {
  try {
    await asAgent(() =>
      syncBacklogConnection(
        group.plugin.id,
        connection.id,
        {
          refresh: true,
          sourceId: created.sourceId,
          ...(created.externalId ? { externalId: created.externalId } : {}),
        },
        { byAgent: true },
      ),
    );
  } catch (error) {
    // The reason goes inside a sentence, without its own full stop.
    const reason = errorMessage(error).replace(/[.\s]+$/, "");
    return { notIn: `refreshing it failed: ${reason}` };
  }
  const item = localStore
    .snapshot()
    .workItems.find(
      (candidate) =>
        candidate.source === group.plugin.id &&
        candidate.sourceConnectionId === connection.id &&
        candidate.sourceId === created.sourceId,
    );
  return item
    ? { item }
    : {
        notIn:
          "the refresh didn't bring it in, so it may be outside the connection's reach",
      };
}

/** Where the create went, as the result says it. */
function trackerWriteOf(
  tracker: string,
  reference: string,
  missing: readonly string[],
  notIn: string | undefined,
  unkept: string | undefined,
): TrackerWrite {
  const notInBacklog = notIn
    ? ` It isn't in Ajour's backlog yet: ${notIn}. Name it by ${reference} later.`
    : "";
  // Ajour's own record failed: the create stands, so the agent never retries it.
  if (unkept !== undefined) {
    return {
      outcome: "partial",
      message: `Created in ${tracker} as ${reference}, but Ajour couldn't keep it for its full syncs: ${unkept}. It may leave Ajour's backlog until a sync finds it again.${notInBacklog} Don't create it again: name it by ${reference}.`,
    };
  }
  if (missing.length > 0) {
    return {
      outcome: "partial",
      message: `Created in ${tracker} as ${reference}, but a step after it failed. Don't create it again: fix what's missing.${notInBacklog}`,
    };
  }
  return {
    outcome: "written",
    message: `Created in ${tracker} as ${reference}.${notInBacklog}`,
  };
}

export const CREATE_TOOLS = ["create_spec", "create_work_item"] as const;
export type CreateTool = (typeof CREATE_TOOLS)[number];

/**
 * Creates a spec, or an item with `source`, in its tracker at once. Every
 * refusal comes before the create.
 */
export async function runCreateInTracker(
  tool: CreateTool,
  rawInput: unknown,
  client: AgentClientRef,
): Promise<AgentWriteOutcome> {
  // Taken now, before the first `await`, so the writes after one are the agent's.
  const asAgent = reentry({ trigger: "agent" });
  const clientName = chatAgentName(client);
  const ask = readAsk(tool, rawInput);
  const parent = ask.parentReference
    ? await findParent(ask.parentReference, ask.connection)
    : undefined;
  const overview = await readOverview();
  const place = parent
    ? placeOfParent(overview, parent)
    : placeForProject(overview, ask.project!, ask.connection);
  requireCreateAccess(place);
  const unplaceable = placementRefusalOf(place.group.plugin, ask);
  if (unplaceable) throw new AgentToolRefusal(unplaceable);
  const { group, connection } = place;
  const tracker = group.plugin.displayName;
  const sourceProject =
    parent?.sourceProjectName ?? canonicalProject(place, ask.project!);

  const { process } = await readAgentProcess("always");
  const plan = process.reading.createPlanOf({
    as: ask.as,
    where: {
      sourceConnectionId: connection.id,
      sourceProjectName: sourceProject,
    },
    ...(parent ? { parent } : {}),
    ...(ask.process ? { process: ask.process } : {}),
    ...(ask.with ? { with: ask.with } : {}),
    ...(ask.type ? { type: ask.type } : {}),
  });
  if (plan.kind === "refused") throw new AgentToolRefusal(plan.reason);
  const blockedBy = ask.blockedBy
    ? await blockersOfCreate(place, ask.blockedBy)
    : [];

  const request: BacklogCreateItemRequest = {
    sourceProject,
    ...(plan.itemType ? { itemType: plan.itemType } : {}),
    title: ask.title,
    ...(ask.description ? { description: ask.description } : {}),
    ...(parent?.sourceId ? { parentSourceId: parent.sourceId } : {}),
    ...(plan.labels.length > 0 ? { labels: plan.labels } : {}),
    ...(plan.assignee ? { assignee: plan.assignee.id } : {}),
    ...(plan.state ? { state: plan.state } : {}),
    ...(blockedBy.length > 0 ? { blockedBy } : {}),
    ...(ask.area ? { area: ask.area } : {}),
    ...(ask.iteration ? { iteration: ask.iteration } : {}),
  };
  let created: BacklogCreateItemResult;
  try {
    created = await asAgent(() =>
      createBacklogItemInSource(group.plugin.id, connection.id, request),
    );
  } catch (error) {
    const reason = errorMessage(error).replace(/[.\s]+$/, "");
    throw new AgentToolRefusal(
      createdNothing(error)
        ? `${tracker} didn't create it: ${reason}.`
        : `Ajour couldn't tell whether ${tracker} created it: ${reason}. Look for "${ask.title}" in ${sourceProject} before you create it again.`,
    );
  }

  const reference = created.externalId ?? created.url ?? created.sourceId;
  const missing = created.missing ?? [];
  const noun =
    ask.as === "spec"
      ? "spec"
      : plan.level === "subitem"
        ? "subitem"
        : "backlog item";
  const action = `Created a ${noun} in ${tracker}`;
  // From here the item exists: a failure says so with its reference, never
  // as a refusal, so the agent doesn't create it again.
  const answer = (
    item: LocalWorkItem | undefined,
    trackerWrite: TrackerWrite,
    state = localStore.snapshot(),
    holder?: ReturnType<typeof agentWithOf>,
  ): AgentWriteOutcome => {
    const extra = { trackerWrite, ...(missing.length > 0 ? { missing } : {}) };
    return item
      ? {
          output: {
            ...toAgentWorkItem(state, item, Date.now()),
            ...trackerFieldsOf(item),
            ...(holder ? { with: holder } : {}),
            ...extra,
          },
          undoToken: null,
          action,
          objectId: item._id,
          objectTitle: item.title,
          undoSubject: noun,
        }
      : {
          output: {
            title: ask.title,
            source: group.plugin.id,
            sourceProjectName: sourceProject,
            ...(created.externalId ? { externalId: created.externalId } : {}),
            ...(created.url ? { sourceUrl: created.url } : {}),
            ...extra,
          },
          undoToken: null,
          action,
          objectId: created.sourceId,
          objectTitle: ask.title,
          undoSubject: noun,
        };
  };
  try {
    // Kept before the refresh, so a failed one loses neither: full syncs
    // keep a tree top while its profile applies, and Activity names the
    // agent once a sync brings the item in. An item under a parent isn't
    // kept, unless its link failed: it comes with its parent's tree when the
    // parent is in one, and otherwise follows the usual rules. Without
    // `parentLinked`, from a plugin older than blocking links, any missing
    // step is the parent link.
    let unkept: string | undefined;
    const top = !parent || !(created.parentLinked ?? missing.length === 0);
    if (top && plan.profile) {
      const profileId = profileOriginOf(
        localStore.snapshot().processProfiles?.[connection.id],
        plan.profile.id,
      );
      try {
        asAgent(() =>
          localStore.keepAgentCreatedSourceId(
            connection.id,
            { sourceId: created.sourceId, profileId, sourceProject },
            group.plugin.capabilities.connector?.processProfiles ?? [],
          ),
        );
      } catch (error) {
        unkept = errorMessage(error).replace(/[.\s]+$/, "");
      }
    }
    recordMcpWrite({
      pluginId: group.plugin.id,
      connectionId: connection.id,
      sourceId: created.sourceId,
      changes: ["created"],
      client: clientName,
      at: Date.now(),
    });
    const { item, notIn } = await refreshCreated(place, created, asAgent);
    const trackerWrite = trackerWriteOf(
      tracker,
      reference,
      missing,
      notIn,
      unkept,
    );
    if (!item) return answer(undefined, trackerWrite);
    const after = await readAgentProcess("withSettings");
    const current =
      after.state.workItems.find((candidate) => candidate._id === item._id) ??
      item;
    return answer(
      current,
      trackerWrite,
      after.state,
      agentWithOf(after.process, current),
    );
  } catch (error) {
    const reason = errorMessage(error).replace(/[.\s]+$/, "");
    return answer(undefined, {
      outcome: "partial",
      message: `Created in ${tracker} as ${reference}, but Ajour failed after it: ${reason}. Don't create it again: name it by ${reference}.`,
    });
  }
}
