import type { LocalWorkItem } from "@/domain/local-state";

/**
 * How a work item tool's `item` names a backlog item: Ajour's id, or the
 * reference its tracker shows (`AB#4123`, a number with a connection,
 * `owner/repo#12`, `PROJ-12`, or the item's URL). See spec #1067's MCP
 * tools and #1058.
 */
export interface ItemReferenceInput {
  item: string;
  /** A connection's id or its name, for a number alone or an ambiguous reference. */
  connection?: string | undefined;
}

/** The connection a reference's one-item refresh runs on. */
export interface ReferenceRefresh {
  pluginId: string;
  connectionId: string;
  /** The connection's name, for a refusal. */
  label: string;
  /**
   * The source id the refresh asks for. A plugin's source id is opaque, but
   * the trackers Ajour syncs use the item's address, which holds its
   * reference, so it is read from another item of the connection.
   */
  sourceId: string;
  /** The reference as the tracker shows it, which the answer also matches. */
  externalId?: string;
}

export type ItemReferenceResolution =
  | { kind: "found"; item: LocalWorkItem }
  | { kind: "refresh"; refresh: ReferenceRefresh }
  | { kind: "refused"; reason: string };

type ParsedReference =
  | { kind: "url"; url: string }
  /** A tracker's own id: `4123` (from `AB#4123` or `#4123`), `acme/api#12` or `PAY-12`. */
  | { kind: "external"; externalId: string; shape: ExternalShape }
  | { kind: "id" };

type ExternalShape = "number" | "repository" | "key";

const AZURE_BOARDS = /^AB#(\d+)$/i;
const NUMBER = /^#?(\d+)$/;
const REPOSITORY_ISSUE = /^([\w.-]+\/[\w.-]+)#(\d+)$/;
const KEY = /^([A-Z][A-Z0-9_]*)-(\d+)$/i;

function parseReference(text: string): ParsedReference {
  if (/^https?:\/\//i.test(text)) {
    const url = normalizeUrl(text);
    return url ? { kind: "url", url } : { kind: "id" };
  }
  const number = AZURE_BOARDS.exec(text) ?? NUMBER.exec(text);
  if (number)
    return { kind: "external", externalId: number[1]!, shape: "number" };
  if (REPOSITORY_ISSUE.test(text))
    return { kind: "external", externalId: text, shape: "repository" };
  if (KEY.test(text))
    return { kind: "external", externalId: text, shape: "key" };
  return { kind: "id" };
}

/** The address without its query, fragment or trailing slash, its host in lower case. */
function normalizeUrl(text: string | undefined): string | undefined {
  if (!text) return undefined;
  try {
    const url = new URL(text);
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    return undefined;
  }
}

function shapeOf(externalId: string): ExternalShape | undefined {
  if (NUMBER.test(externalId)) return "number";
  if (REPOSITORY_ISSUE.test(externalId)) return "repository";
  if (KEY.test(externalId)) return "key";
  return undefined;
}

const sameText = (left: string | undefined, right: string) =>
  left !== undefined && left.toLowerCase() === right.toLowerCase();

/** How closely an item's address is to `url`: its count of shared path segments, or -1 on another host. */
function addressCloseness(item: LocalWorkItem, url: string) {
  const own = normalizeUrl(item.sourceUrl);
  if (!own) return -1;
  const [ownHost, ...ownPath] = own.split("://")[1]!.split("/");
  const [host, ...path] = url.split("://")[1]!.split("/");
  if (ownHost !== host) return -1;
  let shared = 0;
  while (shared < path.length - 1 && ownPath[shared] === path[shared])
    shared += 1;
  return shared;
}

/** How closely an item's tracker id is to `externalId`, or -1 when its shape differs. */
function referenceCloseness(
  item: LocalWorkItem,
  externalId: string,
  shape: ExternalShape,
) {
  if (!item.sourceExternalId || shapeOf(item.sourceExternalId) !== shape)
    return -1;
  // Same repository or same project key first.
  const prefix = (id: string) => id.replace(/[#-]\d+$/, "").toLowerCase();
  return prefix(item.sourceExternalId) === prefix(externalId) ? 1 : 0;
}

interface Connection {
  pluginId: string;
  connectionId: string;
  label: string;
  /** The connection's items, closest to the reference first. */
  items: LocalWorkItem[];
}

/** The synced items' connections, keyed by plugin and connection. */
function connectionsOf(items: readonly LocalWorkItem[]) {
  const connections = new Map<string, Connection>();
  for (const item of items) {
    if (item.source === "manual" || !item.sourceConnectionId) continue;
    const key = `${item.source}:${item.sourceConnectionId}`;
    const connection = connections.get(key) ?? {
      pluginId: item.source,
      connectionId: item.sourceConnectionId,
      label: item.sourceConnectionLabel ?? item.sourceConnectionId,
      items: [],
    };
    connection.items.push(item);
    connections.set(key, connection);
  }
  return [...connections.values()];
}

function onConnection(item: LocalWorkItem, connection: string) {
  return (
    item.sourceConnectionId === connection ||
    sameText(item.sourceConnectionLabel, connection)
  );
}

const namesOf = (items: readonly LocalWorkItem[]) =>
  [
    ...new Set(
      items.map(
        (item) => item.sourceConnectionLabel ?? item.sourceConnectionId,
      ),
    ),
  ].join(", ");

/**
 * `sibling`'s source id with its tracker id's parts swapped for `externalId`'s:
 * `.../_workitems/edit/4100` and `4100` give `.../_workitems/edit/4123`
 * for `4123`, and `.../acme/api/issues/7` and `acme/api#7` give
 * `.../acme/web/issues/3` for `acme/web#3`. Undefined when the source id
 * isn't an address that ends with those parts.
 */
function guessSourceId(sibling: LocalWorkItem, externalId: string) {
  if (!sibling.sourceId || !sibling.sourceExternalId) return undefined;
  const from = sibling.sourceExternalId.split(/[/#]/);
  const to = externalId.split(/[/#]/);
  if (from.length !== to.length) return undefined;
  let url: URL;
  try {
    url = new URL(sibling.sourceId);
  } catch {
    return undefined;
  }
  const segments = url.pathname.replace(/\/+$/, "").split("/");
  let index = segments.length - 1;
  // The last part ends the address; the others come before it, in order.
  if (decodeURIComponent(segments[index] ?? "") !== from.at(-1))
    return undefined;
  for (let part = from.length - 1; part >= 0; part -= 1) {
    while (index > 0 && decodeURIComponent(segments[index]!) !== from[part])
      index -= 1;
    if (index <= 0) return undefined;
    segments[index] = encodeURIComponent(to[part]!);
    index -= 1;
  }
  url.pathname = segments.join("/");
  return url.toString();
}

/**
 * Finds the backlog item a tool's `item` names among the stored items, or
 * says which connection's one-item refresh may find it, or why not.
 */
export function resolveItemReference(
  workItems: readonly LocalWorkItem[],
  input: ItemReferenceInput,
): ItemReferenceResolution {
  const text = input.item.trim();
  const byId = workItems.find((item) => item._id === text);
  if (byId) return { kind: "found", item: byId };

  const reference = parseReference(text);
  if (reference.kind === "id")
    return {
      kind: "refused",
      reason: `No backlog item has the id or reference ${text}. Call list_work_items, or name it as its tracker does, such as AB#4123, owner/repo#12, PROJ-12 or its URL.`,
    };

  const synced = workItems.filter(
    (item) =>
      item.source !== "manual" &&
      (!input.connection || onConnection(item, input.connection)),
  );
  if (input.connection && synced.length === 0)
    return {
      kind: "refused",
      reason: `Ajour has no item from a connection named ${input.connection}, so it can't look up ${text}. Pass a connection's id or name, as Settings lists it.`,
    };

  const matches = synced.filter((item) =>
    reference.kind === "url"
      ? normalizeUrl(item.sourceUrl) === reference.url ||
        normalizeUrl(item.sourceId) === reference.url
      : sameText(item.sourceExternalId, reference.externalId),
  );
  if (matches.length === 1) return { kind: "found", item: matches[0]! };
  if (matches.length > 1)
    return {
      kind: "refused",
      reason: `${text} names items on several connections (${namesOf(matches)}). Pass \`connection\` with the one you mean.`,
    };

  // Nothing matched: the connection whose items look most like it refreshes once.
  const closeness = (item: LocalWorkItem) =>
    reference.kind === "url"
      ? addressCloseness(item, reference.url)
      : referenceCloseness(item, reference.externalId, reference.shape);
  const scored = connectionsOf(synced)
    .map((connection) => {
      const items = connection.items
        .map((item) => ({ item, score: closeness(item) }))
        .filter(({ score }) => score >= 0)
        .sort((left, right) => right.score - left.score);
      return {
        connection: { ...connection, items: items.map(({ item }) => item) },
        score: items[0]?.score ?? -1,
      };
    })
    .filter(({ score }) => score >= 0);
  const best = Math.max(...scored.map(({ score }) => score));
  const candidates = scored
    .filter(({ score }) => score === best)
    .map(({ connection }) => connection);
  if (candidates.length === 0)
    return {
      kind: "refused",
      reason: `Ajour found no backlog item ${text}, and no connection it syncs has items named like it.`,
    };
  if (candidates.length > 1)
    return {
      kind: "refused",
      reason: `Ajour found no backlog item ${text}, and several connections could hold it (${candidates.map(({ label }) => label).join(", ")}). Pass \`connection\` with the one you mean.`,
    };
  const [connection] = candidates as [Connection];
  const target = {
    pluginId: connection.pluginId,
    connectionId: connection.connectionId,
    label: connection.label,
  };
  if (reference.kind === "url")
    return { kind: "refresh", refresh: { ...target, sourceId: text } };
  const sourceId =
    connection.items
      .map((item) => guessSourceId(item, reference.externalId))
      .find((guess) => guess !== undefined) ?? reference.externalId;
  return {
    kind: "refresh",
    refresh: { ...target, sourceId, externalId: reference.externalId },
  };
}
