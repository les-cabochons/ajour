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

/** A backlog connection Ajour has, whether or not it has synced items yet. */
export interface KnownConnection {
  pluginId: string;
  connectionId: string;
  label: string;
}

/** The connection a reference's one-item refresh runs on. */
export interface ReferenceRefresh extends KnownConnection {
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

type ExternalShape = "number" | "repository" | "key";

type ParsedReference =
  /** `match` compares addresses; `address` is the one a refresh asks for. */
  | { kind: "url"; match: string; address: string }
  /** A tracker's own id: `4123` (from `AB#4123` or `#4123`), `acme/api#12` or `PAY-12`. */
  | { kind: "external"; externalId: string; shape: ExternalShape }
  | { kind: "notReference" };

const AZURE_BOARDS = /^AB#(\d+)$/i;
const NUMBER = /^#?(\d+)$/;
const REPOSITORY_ISSUE = /^([\w.-]+)\/([\w.-]+)#(\d+)$/;
const KEY = /^([A-Z][A-Z0-9_]*)-(\d+)$/i;
/** A path segment that would move an address elsewhere. */
const DOT_SEGMENT = /^\.{1,2}$/;

function shapeOf(externalId: string): ExternalShape | undefined {
  if (NUMBER.test(externalId)) return "number";
  const repository = REPOSITORY_ISSUE.exec(externalId);
  if (repository)
    return DOT_SEGMENT.test(repository[1]!) || DOT_SEGMENT.test(repository[2]!)
      ? undefined
      : "repository";
  if (KEY.test(externalId)) return "key";
  return undefined;
}

function parseReference(text: string): ParsedReference {
  if (/^https?:\/\//i.test(text)) {
    const address = cleanAddress(text);
    return address
      ? { kind: "url", match: address.toLowerCase(), address }
      : { kind: "notReference" };
  }
  const number = AZURE_BOARDS.exec(text) ?? NUMBER.exec(text);
  if (number)
    return { kind: "external", externalId: number[1]!, shape: "number" };
  const shape = shapeOf(text);
  return shape
    ? { kind: "external", externalId: text, shape }
    : { kind: "notReference" };
}

/** The address without its query, fragment or trailing slash. */
function cleanAddress(text: string | undefined): string | undefined {
  if (!text) return undefined;
  try {
    const url = new URL(text);
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return undefined;
  }
}

const matchOf = (text: string | undefined) => cleanAddress(text)?.toLowerCase();

const sameText = (left: string | undefined, right: string) =>
  left !== undefined && left.toLowerCase() === right.toLowerCase();

function decodeSegment(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** `acme/api#7` → parts `acme`, `api`, `7` and separators `/`, `#`. */
function splitExternalId(externalId: string) {
  const tokens = externalId.split(/([/#])/);
  return {
    parts: tokens.filter((_, index) => index % 2 === 0),
    separators: tokens.filter((_, index) => index % 2 === 1),
  };
}

/**
 * Where an external id's parts sit among an address's path segments: its
 * last part ends the address, the others come before it, in order. So
 * `acme/api#7` sits at 1, 2 and 4 of `https://github.com/acme/api/issues/7`.
 */
function partsInAddress(address: string | undefined, externalId: string) {
  let url: URL;
  try {
    url = new URL(address ?? "");
  } catch {
    return undefined;
  }
  const segments = url.pathname.replace(/\/+$/, "").split("/");
  const { parts, separators } = splitExternalId(externalId);
  const positions: number[] = [];
  let index = segments.length - 1;
  if (decodeSegment(segments[index] ?? "") !== parts.at(-1)) return undefined;
  for (let part = parts.length - 1; part >= 0; part -= 1) {
    while (index > 0 && decodeSegment(segments[index]!) !== parts[part])
      index -= 1;
    if (index <= 0) return undefined;
    positions.unshift(index);
    index -= 1;
  }
  return { url, segments, positions, separators };
}

/**
 * `sibling`'s source id with its external id's parts swapped for
 * `externalId`'s: `…/_workitems/edit/4100` gives `…/_workitems/edit/4123`
 * for `4123`, and `…/acme/api/issues/7` gives `…/acme/web/issues/3` for
 * `acme/web#3`.
 */
function guessSourceId(sibling: LocalWorkItem, externalId: string) {
  if (!sibling.sourceExternalId) return undefined;
  const found = partsInAddress(sibling.sourceId, sibling.sourceExternalId);
  const { parts } = splitExternalId(externalId);
  if (!found || parts.length !== found.positions.length) return undefined;
  if (parts.some((part) => DOT_SEGMENT.test(part))) return undefined;
  found.positions.forEach((position, part) => {
    found.segments[position] = encodeURIComponent(parts[part]!);
  });
  found.url.pathname = found.segments.join("/");
  found.url.search = "";
  found.url.hash = "";
  return found.url.toString();
}

/**
 * The external id an address names, read the way `sibling`'s address holds
 * its own: `https://acme.atlassian.net/browse/PAY-99` gives `PAY-99`.
 */
function externalIdOfAddress(sibling: LocalWorkItem, address: string) {
  if (!sibling.sourceExternalId) return undefined;
  const found = partsInAddress(sibling.sourceUrl, sibling.sourceExternalId);
  if (!found) return undefined;
  const url = new URL(address);
  const segments = url.pathname.split("/");
  if (
    url.host.toLowerCase() !== found.url.host.toLowerCase() ||
    segments.length !== found.segments.length
  )
    return undefined;
  const externalId = found.positions
    .map(
      (position, part) =>
        decodeSegment(segments[position]!) + (found.separators[part] ?? ""),
    )
    .join("");
  return shapeOf(externalId) === shapeOf(sibling.sourceExternalId)
    ? externalId
    : undefined;
}

/** How closely an item's address is to `match`: its count of shared path segments, or -1 on another host. */
function addressCloseness(item: LocalWorkItem, match: string) {
  const own = matchOf(item.sourceUrl);
  if (!own) return -1;
  const [ownHost, ...ownPath] = own.split("://")[1]!.split("/");
  const [host, ...path] = match.split("://")[1]!.split("/");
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

interface ConnectionItems extends KnownConnection {
  items: LocalWorkItem[];
}

const connectionKey = (pluginId: string, connectionId: string) =>
  `${pluginId}:${connectionId}`;

/** The known connections and the synced items' own, with their items. */
function connectionsOf(
  items: readonly LocalWorkItem[],
  known: readonly KnownConnection[],
) {
  const connections = new Map<string, ConnectionItems>(
    known.map((connection) => [
      connectionKey(connection.pluginId, connection.connectionId),
      { ...connection, items: [] },
    ]),
  );
  for (const item of items) {
    if (item.source === "manual" || !item.sourceConnectionId) continue;
    const key = connectionKey(item.source, item.sourceConnectionId);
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

const labelsOf = (connections: readonly KnownConnection[]) =>
  [...new Set(connections.map(({ label }) => label))].join(", ");

/** The refresh on `connection` that may find `reference`. */
function refreshOn(
  connection: ConnectionItems,
  reference: Exclude<ParsedReference, { kind: "notReference" }>,
): ItemReferenceResolution {
  const target = {
    pluginId: connection.pluginId,
    connectionId: connection.connectionId,
    label: connection.label,
  };
  if (reference.kind === "url") {
    const externalId = connection.items
      .map((item) => externalIdOfAddress(item, reference.address))
      .find((found) => found !== undefined);
    return {
      kind: "refresh",
      refresh: {
        ...target,
        sourceId: reference.address,
        ...(externalId ? { externalId } : {}),
      },
    };
  }
  const sourceId =
    connection.items
      .map((item) => guessSourceId(item, reference.externalId))
      .find((guess) => guess !== undefined) ?? reference.externalId;
  return {
    kind: "refresh",
    refresh: { ...target, sourceId, externalId: reference.externalId },
  };
}

/**
 * Finds the backlog item a tool's `item` names among the stored items, or
 * says which connection's one-item refresh may find it, or why not.
 * `known` lists the backlog connections Ajour has, so a connection with no
 * synced item yet can still be named.
 */
export function resolveItemReference(
  workItems: readonly LocalWorkItem[],
  input: ItemReferenceInput,
  known: readonly KnownConnection[] = [],
): ItemReferenceResolution {
  const text = input.item.trim();
  const byId = workItems.find((item) => item._id === text);
  if (byId) return { kind: "found", item: byId };

  const reference = parseReference(text);
  if (reference.kind === "notReference")
    return {
      kind: "refused",
      reason: `No backlog item has the id or reference ${text}. Call list_work_items, or name it as its tracker does, such as AB#4123, owner/repo#12, PROJ-12 or its URL.`,
    };

  let connections = connectionsOf(workItems, known);
  if (input.connection) {
    const name = input.connection;
    connections = connections.filter(
      (connection) =>
        connection.connectionId === name || sameText(connection.label, name),
    );
    if (connections.length === 0)
      return {
        kind: "refused",
        reason: `Ajour has no connection named ${name}, so it can't look up ${text}. Pass a connection's id or name, as Settings lists it.`,
      };
    if (connections.length > 1)
      return {
        kind: "refused",
        reason: `Several connections are named ${name}. Pass the id of the one that holds ${text}.`,
      };
  }

  const matches = connections.flatMap(({ items }) =>
    items.filter((item) =>
      reference.kind === "url"
        ? matchOf(item.sourceUrl) === reference.match ||
          matchOf(item.sourceId) === reference.match
        : sameText(item.sourceExternalId, reference.externalId),
    ),
  );
  if (matches.length === 1) return { kind: "found", item: matches[0]! };
  if (matches.length > 1)
    return {
      kind: "refused",
      reason: `${text} names items on several connections (${labelsOf(
        connections.filter(({ items }) =>
          items.some((item) => matches.includes(item)),
        ),
      )}). Pass \`connection\` with the one you mean.`,
    };

  // Nothing matched: the named connection, or the one whose items look most
  // like the reference, refreshes once.
  if (input.connection) return refreshOn(connections[0]!, reference);
  const closeness = (item: LocalWorkItem) =>
    reference.kind === "url"
      ? addressCloseness(item, reference.match)
      : referenceCloseness(item, reference.externalId, reference.shape);
  const scored = connections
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
      reason: `Ajour found no backlog item ${text}, and no connection it syncs has items named like it. Pass \`connection\` with the one that holds it.`,
    };
  if (candidates.length > 1)
    return {
      kind: "refused",
      reason: `Ajour found no backlog item ${text}, and several connections could hold it (${labelsOf(candidates)}). Pass \`connection\` with the one you mean.`,
    };
  return refreshOn(candidates[0]!, reference);
}
