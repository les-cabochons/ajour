import {
  MAX_LISTED_BLOCKERS,
  MAX_SPECS_INSIDE,
  type AgentWith,
  type DataToolOutput,
  type ReadToolInput,
} from "@ajour/shared/agent-tools";
import type {
  BlockerReading,
  BlockingReading,
  ProcessOffer,
  ProcessReading,
  ProcessSpec,
} from "@/domain/backlog/process-profiles";
import { getWorkItemHierarchy } from "@/domain/backlog/work-item-hierarchy";
import type { LocalAppState, LocalWorkItem } from "@/domain/local-state";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import {
  findWorkItemOrRefuse,
  sourceReferenceOf,
} from "@/domain/agents/agent-read-model";

/**
 * What the spec reads give agents (#1084): `list_specs`, `get_spec` and
 * what `get_work_item` adds. Every answer comes from the process reading
 * (`readProcess`), which holds the rules: this module only shapes them.
 */

/** The process reading of the stored items, and what the Backlog page offers. */
export interface AgentProcess {
  reading: ProcessReading;
  /**
   * The connections whose plugin ships any profile; undefined when Ajour
   * couldn't read the plugins, so it can't tell.
   */
  offers: readonly ProcessOffer[] | undefined;
  /** Whether any connection turns any profile on. */
  anyOn: boolean;
  /**
   * Whether the settings turn on a plugin's profile Ajour couldn't read the
   * plugins for in time: the reading would hold the copies alone, so the
   * reads give no partial answer.
   */
  pluginsUnread: boolean;
}

type AgentSpec = DataToolOutput<"list_specs">["specs"][number];
type AgentSpecRow = DataToolOutput<"get_spec">["rows"][number];
type AgentBlocking = NonNullable<AgentSpecRow["blocking"]>;
type WorkItemProcessFields = Pick<
  DataToolOutput<"get_work_item">,
  "spec" | "with" | "needYou" | "blocking" | "noProcess" | "pluginsUnread"
>;

const TURN_ON_PROCESS =
  "Turn on a process for this connection: no process profile is on, so Ajour reads no specs.";
const PLUGINS_UNREAD =
  "Ajour couldn't read the plugins in time, so it can't tell which process profiles are on: try again in a moment.";
const NO_PROFILE_SHIPPED =
  "None of your connections ships a process profile yet, so Ajour reads no specs.";

/**
 * The Backlog page's "Turn on a process for this connection", naming the
 * Process section of each connection in `offers`, or any connection's when
 * Ajour couldn't read the plugins; "none ships" when no connection does.
 */
function noProcessNotice(offers: readonly ProcessOffer[] | undefined) {
  if (!offers) {
    return `${TURN_ON_PROCESS} The user turns one on in Ajour's Settings › Plugins, in a connection's Process section.`;
  }
  if (offers.length === 0) return NO_PROFILE_SHIPPED;
  const places = offers
    .map((offer) => `Process for ${offer.connectionLabel}`)
    .join(", ");
  return `${TURN_ON_PROCESS} The user turns one on in Ajour's Settings › Plugins, under ${places}.`;
}

/**
 * Why a synced item's connection reads no spec: it ships a profile and
 * turns none on. Undefined when it is on, ships none, or Ajour can't tell.
 */
function noProcessFor(process: AgentProcess, item: LocalWorkItem) {
  const connectionId = item.sourceConnectionId;
  if (item.source === "manual" || !connectionId) return undefined;
  if (process.reading.isOn(connectionId)) return undefined;
  const offers = process.offers?.filter(
    (offer) => offer.connectionId === connectionId,
  );
  return offers?.length ? noProcessNotice(offers) : undefined;
}

/**
 * Why a write that needs the item's process can't read it (#1085): Ajour
 * couldn't read the plugins in time, or no profile is on for the item's
 * connection, in the Backlog page's words. Undefined when one is on.
 */
export function processRefusalFor(
  process: AgentProcess,
  item: LocalWorkItem,
): string | undefined {
  if (process.pluginsUnread) return PLUGINS_UNREAD;
  if (process.reading.isOn(item.sourceConnectionId ?? "")) return undefined;
  return noProcessFor(process, item) ?? noProcessNotice(undefined);
}

/**
 * Who has the item, in `agentWithSchema`'s shape; undefined outside every
 * spec and while Ajour couldn't read the plugins.
 */
export function agentWithOf(
  process: AgentProcess,
  item: LocalWorkItem,
): AgentWith | undefined {
  return process.pluginsUnread ? undefined : withOf(process.reading, item).with;
}

function workflowStateName(state: LocalAppState, item: LocalWorkItem) {
  return state.workflowStates.find(
    (candidate) => candidate._id === item.workflowStateId,
  )?.name;
}

/** The item's states, its source state first, as the list shows them. */
function statesOf(state: LocalAppState, item: LocalWorkItem) {
  const workflowState = workflowStateName(state, item);
  return {
    status: item.status,
    ...(item.sourceStatusLabel ? { sourceState: item.sourceStatusLabel } : {}),
    ...(workflowState ? { workflowState } : {}),
  };
}

function withOf(
  reading: ProcessReading,
  item: LocalWorkItem,
): { with?: AgentWith } {
  const found = reading.withOf(item);
  if (!found) return {};
  return {
    with: {
      with: found.with,
      by: found.by,
      ...(found.person
        ? { person: { id: found.person.id, name: found.person.displayName } }
        : {}),
    },
  };
}

function specRefOf(spec: ProcessSpec) {
  return {
    workItemId: spec.spec._id,
    title: spec.spec.title,
    ...(spec.label ? { label: spec.label } : {}),
    profile: spec.profile.name,
  };
}

function toAgentSpec(
  state: LocalAppState,
  reading: ProcessReading,
  spec: ProcessSpec,
): AgentSpec {
  const item = spec.spec;
  const progress = reading.specProgressOf(item);
  return {
    ...specRefOf(spec),
    ...statesOf(state, item),
    ...sourceReferenceOf(item),
    ...(item.sourceProjectName
      ? { sourceProjectName: item.sourceProjectName }
      : {}),
    ...(progress
      ? {
          specProgress: {
            progress: progress.progress,
            done: progress.done,
            total: progress.total,
            disagrees: progress.disagrees,
            ...(progress.moveTo ? { moveTo: progress.moveTo } : {}),
          },
        }
      : {}),
    ...withOf(reading, item),
    needYou: reading.needYouCount(item),
  };
}

function toAgentBlocker(blocker: BlockerReading) {
  const { item, sourceItem } = blocker;
  const done = blocker.done ?? null;
  if (item) {
    return {
      reference: item.sourceExternalId ?? blocker.sourceId,
      workItemId: item._id,
      title: item.title,
      ...(item.sourceUrl ? { sourceUrl: item.sourceUrl } : {}),
      done,
    };
  }
  if (sourceItem) {
    return {
      reference: sourceItem.externalId,
      title: sourceItem.title,
      ...(sourceItem.sourceUrl ? { sourceUrl: sourceItem.sourceUrl } : {}),
      done,
    };
  }
  return { reference: blocker.sourceId, done };
}

function toAgentBlocking(reading: BlockingReading): AgentBlocking {
  return {
    tier: reading.tier,
    ...(reading.level !== undefined ? { waitSteps: reading.level } : {}),
    cycle: reading.cycle,
    ...(reading.cycleWith ? { cycleWith: reading.cycleWith._id } : {}),
    blockers: reading.blockers
      .slice(0, MAX_LISTED_BLOCKERS)
      .map(toAgentBlocker),
    blockerCount: reading.blockers.length,
  };
}

/** A short fingerprint of ids in their order: FNV-1a, 32 bits. */
function fingerprintOf(ids: readonly string[]) {
  let hash = 0x811c9dc5;
  const add = (code: number) => {
    hash = Math.imul(hash ^ code, 0x01000193);
  };
  for (const id of ids) {
    for (let at = 0; at < id.length; at += 1) add(id.charCodeAt(at));
    add(0);
  }
  return (hash >>> 0).toString(36);
}

/** An opaque cursor: the list's fingerprint and where the next page starts. */
function encodeCursor(fingerprint: string, start: number) {
  return btoa(`${fingerprint}:${start}`)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

/** Where the cursor's page starts, or undefined when it isn't this list's. */
function decodeCursor(cursor: string, fingerprint: string, length: number) {
  let decoded: string;
  try {
    decoded = atob(cursor.replaceAll("-", "+").replaceAll("_", "/"));
  } catch {
    return undefined;
  }
  const [print, startText] = decoded.split(":");
  const start = Number(startText);
  if (print !== fingerprint || !Number.isInteger(start)) return undefined;
  return start > 0 && start < length ? start : undefined;
}

/**
 * A page of `list` from where `cursor` says, and the cursor of the next
 * page. The cursor holds a fingerprint of the list's ids in order: once the
 * list changes, it refuses, so a page never skips or repeats an entry.
 */
function pageAfter<T>(
  list: readonly T[],
  idOf: (entry: T) => string,
  cursor: string | undefined,
  limit: number,
  tool: string,
) {
  const fingerprint = fingerprintOf(list.map(idOf));
  let start = 0;
  if (cursor !== undefined) {
    const at = decodeCursor(cursor, fingerprint, list.length);
    if (at === undefined) {
      throw new AgentToolRefusal(
        `The list changed since that cursor: call ${tool} again without \`cursor\`.`,
      );
    }
    start = at;
  }
  const page = list.slice(start, start + limit);
  const next = start + limit;
  return {
    page,
    ...(next < list.length
      ? { nextCursor: encodeCursor(fingerprint, next) }
      : {}),
  };
}

/** Whether an item is a spec the reads list: its own spec, not archived. */
function isListedSpec(reading: ProcessReading, item: LocalWorkItem) {
  return (
    item.status !== "archived" &&
    !item.archivedByMissingSync &&
    reading.specOf(item)?.spec === item
  );
}

export function listSpecsForAgent(
  state: LocalAppState,
  process: AgentProcess,
  input: ReadToolInput<"list_specs">,
): DataToolOutput<"list_specs"> {
  if (process.pluginsUnread) {
    return { specs: [], total: 0, pluginsUnread: PLUGINS_UNREAD };
  }
  if (!process.anyOn) {
    return {
      specs: [],
      total: 0,
      noProcess: noProcessNotice(process.offers),
    };
  }
  const { reading } = process;
  const specs = state.workItems.filter((item) => isListedSpec(reading, item));
  const { page, nextCursor } = pageAfter(
    specs,
    (item) => item._id,
    input.cursor,
    input.limit,
    "list_specs",
  );
  return {
    specs: page.map((item) =>
      toAgentSpec(state, reading, reading.specOf(item)!),
    ),
    total: specs.length,
    ...(nextCursor ? { nextCursor } : {}),
  };
}

/** Why get_spec has no spec for the item. */
function noSpecReason(process: AgentProcess, item: LocalWorkItem) {
  if (!process.anyOn) return noProcessNotice(process.offers);
  return (
    noProcessFor(process, item) ??
    `"${item.title}" is in no spec: no process profile that is on reads it as a spec or puts it under one. Call list_specs for the specs.`
  );
}

/**
 * The spec of the item `workItemId` names, the spec itself or any item in
 * it, and its tree depth first: each Backlog item in blocking order, then
 * its subitems in theirs. A spec inside the tree heads its own order, so it
 * is named in `specsInside` instead.
 */
export function getSpecForAgent(
  state: LocalAppState,
  process: AgentProcess,
  workItemId: string,
  input: Pick<ReadToolInput<"get_spec">, "limit" | "cursor">,
): DataToolOutput<"get_spec"> {
  const item = findWorkItemOrRefuse(state, workItemId);
  if (process.pluginsUnread) throw new AgentToolRefusal(PLUGINS_UNREAD);
  const { reading } = process;
  const spec = reading.specOf(item);
  if (!spec) throw new AgentToolRefusal(noSpecReason(process, item));

  const order = reading.blockingOrderOf(spec.spec);
  const top = order
    ? [...order.start, ...order.then, ...order.last, ...order.done]
    : [];
  const tree: { item: LocalWorkItem; parent: LocalWorkItem }[] = [];
  const seen = new Set<LocalWorkItem>();
  const visit = (node: LocalWorkItem, parent: LocalWorkItem) => {
    if (seen.has(node)) return;
    seen.add(node);
    tree.push({ item: node, parent });
    for (const child of reading.subitemsInOrderOf(node)) visit(child, node);
  };
  for (const child of top) visit(child, spec.spec);

  const hierarchy = getWorkItemHierarchy(state.workItems);
  const specsInside = [spec.spec, ...tree.map((entry) => entry.item)]
    .flatMap((node) => hierarchy.subitemsOf(node))
    .filter((child) => child !== spec.spec && isListedSpec(reading, child));

  const { page, nextCursor } = pageAfter(
    tree,
    (entry) => entry.item._id,
    input.cursor,
    input.limit,
    "get_spec",
  );
  return {
    spec: toAgentSpec(state, reading, spec),
    rows: page.map(({ item: row, parent }) => {
      const blocking = reading.blockingOf(row);
      return {
        workItemId: row._id,
        title: row.title,
        level: reading.levelOf(row) === "subitem" ? "subitem" : "item",
        depth: reading.depthOf(row) ?? 1,
        parentWorkItemId: parent._id,
        ...statesOf(state, row),
        ...sourceReferenceOf(row),
        ...withOf(reading, row),
        needYou: reading.needYouCount(row),
        ...(blocking ? { blocking: toAgentBlocking(blocking) } : {}),
      };
    }),
    total: tree.length,
    ...(nextCursor ? { nextCursor } : {}),
    specsInside: specsInside
      .slice(0, MAX_SPECS_INSIDE)
      .map((child) => specRefOf(reading.specOf(child)!)),
    specsInsideCount: specsInside.length,
  };
}

/**
 * What get_work_item adds: the item's spec and level, its With, its
 * "n need you" and its blockers; or, when its connection offers a process
 * and none is on, the Backlog page's words for that. Nothing but a notice
 * while Ajour couldn't read the plugins a turned-on profile comes from.
 */
export function workItemProcessFields(
  process: AgentProcess,
  item: LocalWorkItem,
): WorkItemProcessFields {
  if (process.pluginsUnread) return { pluginsUnread: PLUGINS_UNREAD };
  const { reading } = process;
  const spec = reading.specOf(item);
  if (!spec) {
    const noProcess = noProcessFor(process, item);
    return noProcess ? { noProcess } : {};
  }
  const blocking = reading.blockingOf(item);
  return {
    spec: { ...specRefOf(spec), level: reading.levelOf(item) ?? "item" },
    ...withOf(reading, item),
    needYou: reading.needYouCount(item),
    ...(blocking ? { blocking: toAgentBlocking(blocking) } : {}),
  };
}
