import type { LocalWorkItem } from "@/domain/local-state";

/**
 * How a work item tool's `item` names a backlog item: Ajour's id, or the
 * reference its tracker shows (`AB#4123`, a number with a connection,
 * `owner/repo#12`, `PROJ-12`, or the item's URL). See spec #1067's MCP
 * tools and #1058.
 *
 * An agent's tracker write goes at once (ADR 0034), so a reference that
 * names the wrong item would write to someone's tracker. The resolver finds
 * an item only when one item can be meant, and refuses with a reason
 * otherwise.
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

type Shape = "number" | "repository" | "key";

/** A tracker's id in parts: `acme/api#12` is `acme/api`, `#` and `12`. */
interface TrackerId {
  id: string;
  shape: Shape;
  prefix: string;
  separator: string;
  number: string;
}

const NUMBER = /^(\d+)$/;
const AZURE_BOARDS = /^(?:AB)?#(\d+)$/i;
const REPOSITORY_ISSUE = /^([\w.-]+\/[\w.-]+)(#)(\d+)$/;
const KEY = /^([A-Z][A-Z0-9_]*)(-)(\d+)$/i;
/** A path segment that would move an address elsewhere. */
const DOT_SEGMENT = /^\.{1,2}$/;
/** A pull request's page on GitHub (`/pull/12`) or Azure DevOps (`/pullrequest/12`). */
const PULL_REQUEST_PATH = /\/(?:pulls?|pullrequest)\/\d+(?:\/|$)/i;

function trackerIdOf(text: string | undefined): TrackerId | undefined {
  if (!text) return undefined;
  if (NUMBER.test(text))
    return {
      id: text,
      shape: "number",
      prefix: "",
      separator: "",
      number: text,
    };
  const repository = REPOSITORY_ISSUE.exec(text);
  if (repository) {
    if (repository[1]!.split("/").some((part) => DOT_SEGMENT.test(part)))
      return undefined;
    return {
      id: text,
      shape: "repository",
      prefix: repository[1]!,
      separator: "#",
      number: repository[3]!,
    };
  }
  const key = KEY.exec(text);
  return key
    ? {
        id: text,
        shape: "key",
        prefix: key[1]!,
        separator: "-",
        number: key[3]!,
      }
    : undefined;
}

/** An Azure DevOps work item page: `…/_workitems/edit/4123`. */
interface AzureAddress {
  /** `dev.azure.com` for a `{org}.visualstudio.com` address too. */
  host: string;
  /** The segments before `_workitems`, lower case: organization or collection, then project. */
  prefix: string[];
  workItem: string;
}

type Reference =
  /** `4123` (also from `AB#4123` or `#4123`), `acme/api#12` or `PAY-12`. */
  | { kind: "id"; id: TrackerId }
  /** An Azure DevOps work item URL, in any of its collections' forms. */
  | { kind: "azure"; address: string; workItem: string; collections: string[] }
  | { kind: "url"; address: string }
  | { kind: "refused"; reason: string };

const notReference = (text: string): Reference => ({
  kind: "refused",
  reason: `No backlog item has the id or reference ${text}. Call list_work_items, or name it as its tracker does, such as AB#4123, owner/repo#12, PROJ-12 or its URL.`,
});

function parseReference(text: string): Reference {
  if (/^https?:\/\//i.test(text)) {
    const address = cleanAddress(text);
    if (!address) return notReference(text);
    if (PULL_REQUEST_PATH.test(new URL(address).pathname))
      return {
        kind: "refused",
        reason: `${text} is a pull request. Work item tools take backlog items: name the issue or work item instead.`,
      };
    const azure = azureAddressOf(address);
    return azure
      ? {
          kind: "azure",
          address,
          workItem: azure.workItem,
          collections: collectionsOfInput(azure),
        }
      : { kind: "url", address };
  }
  const azureBoards = AZURE_BOARDS.exec(text);
  const id = trackerIdOf(azureBoards ? azureBoards[1] : text);
  return id ? { kind: "id", id } : notReference(text);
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

function hostOf(text: string | undefined) {
  try {
    return new URL(text ?? "").host.toLowerCase();
  } catch {
    return undefined;
  }
}

const sameText = (left: string | undefined, right: string) =>
  left !== undefined && left.toLowerCase() === right.toLowerCase();

function decodeSegment(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

const AZURE_CLOUD = "dev.azure.com";

function azureAddressOf(address: string | undefined): AzureAddress | undefined {
  let url: URL;
  try {
    url = new URL(address ?? "");
  } catch {
    return undefined;
  }
  const segments = url.pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => decodeSegment(segment).toLowerCase());
  const count = segments.length;
  if (
    count < 3 ||
    segments[count - 3] !== "_workitems" ||
    segments[count - 2] !== "edit" ||
    !/^[1-9]\d*$/.test(segments[count - 1]!)
  )
    return undefined;
  let host = url.host.toLowerCase();
  let prefix = segments.slice(0, -3);
  const legacy = /^([^.]+)\.visualstudio\.com$/.exec(host);
  if (legacy) {
    host = AZURE_CLOUD;
    prefix = [
      legacy[1]!,
      ...(prefix[0] === "defaultcollection" ? prefix.slice(1) : prefix),
    ];
  }
  return { host, prefix, workItem: segments[count - 1]! };
}

/**
 * The collection a synced item's address is in, where its work item id is
 * unique: the organization in the cloud, else the path before the project,
 * which Azure DevOps puts in every item's address.
 */
function collectionOfItem(address: AzureAddress) {
  if (address.host === AZURE_CLOUD)
    return `${AZURE_CLOUD}/${address.prefix[0] ?? ""}`;
  const collection =
    address.prefix.length > 1 ? address.prefix.slice(0, -1) : address.prefix;
  return [address.host, ...collection].join("/");
}

/** The collections a pasted address may be in: with or without a project. */
function collectionsOfInput(address: AzureAddress) {
  if (address.host === AZURE_CLOUD)
    return [`${AZURE_CLOUD}/${address.prefix[0] ?? ""}`];
  return [
    ...new Set([
      [address.host, ...address.prefix].join("/"),
      [address.host, ...address.prefix.slice(0, -1)].join("/"),
    ]),
  ];
}

const azureAddressOfItem = (item: LocalWorkItem) => {
  const address = azureAddressOf(item.sourceUrl ?? item.sourceId);
  return address && address.workItem === item.sourceExternalId
    ? address
    : undefined;
};

/** Where an item lives, so two connections on one tracker name one item. */
function trackerOf(item: LocalWorkItem) {
  const azure = azureAddressOfItem(item);
  if (azure) return `azure:${collectionOfItem(azure)}`;
  const host = hostOf(item.sourceUrl);
  return host
    ? `host:${host}`
    : `connection:${item.source}:${item.sourceConnectionId}`;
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
 * its own: `https://acme.atlassian.net/browse/PAY-99` gives `PAY-99`. Its
 * other segments, such as GitHub's `issues` or Jira's `browse`, must be the
 * sibling's, so a discussion's address never reads as an issue's.
 */
function externalIdOfAddress(sibling: LocalWorkItem, address: string) {
  if (!sibling.sourceExternalId) return undefined;
  const found = partsInAddress(sibling.sourceUrl, sibling.sourceExternalId);
  if (!found) return undefined;
  const url = new URL(address);
  const segments = url.pathname.split("/");
  if (
    url.host.toLowerCase() !== found.url.host.toLowerCase() ||
    segments.length !== found.segments.length ||
    segments.some(
      (segment, index) =>
        !found.positions.includes(index) &&
        decodeSegment(segment).toLowerCase() !==
          decodeSegment(found.segments[index]!).toLowerCase(),
    )
  )
    return undefined;
  const externalId = found.positions
    .map(
      (position, part) =>
        decodeSegment(segments[position]!) + (found.separators[part] ?? ""),
    )
    .join("");
  return trackerIdOf(externalId)?.shape ===
    trackerIdOf(sibling.sourceExternalId)?.shape
    ? externalId
    : undefined;
}

/** How closely an item's address is to `address`: its count of shared path segments. */
function addressCloseness(item: LocalWorkItem, address: string) {
  const own = matchOf(item.sourceUrl)?.split("/") ?? [];
  const path = address.toLowerCase().split("/");
  let shared = 0;
  while (shared < path.length - 1 && own[shared] === path[shared]) shared += 1;
  return shared;
}

interface Connection extends KnownConnection {
  /** Its names, in lower case: Settings' and the ones its items carry. */
  names: Set<string>;
  items: LocalWorkItem[];
  /** The shapes of its items' tracker ids. Empty while it has none. */
  shapes: Set<Shape>;
  /** Where its items live; its own key while it has none. */
  tracker: string;
}

const connectionKey = (pluginId: string, connectionId: string) =>
  `${pluginId}:${connectionId}`;

/** The known connections and the synced items' own, with their items. */
function connectionsOf(
  items: readonly LocalWorkItem[],
  known: readonly KnownConnection[],
): Connection[] {
  const connections = new Map<string, Connection>();
  const connectionOf = (connection: KnownConnection) => {
    const key = connectionKey(connection.pluginId, connection.connectionId);
    const existing = connections.get(key);
    if (existing) {
      existing.names.add(connection.label.toLowerCase());
      return existing;
    }
    const created: Connection = {
      ...connection,
      names: new Set([connection.label.toLowerCase()]),
      items: [],
      shapes: new Set(),
      tracker: `connection:${key}`,
    };
    connections.set(key, created);
    return created;
  };
  for (const connection of known) connectionOf(connection);
  for (const item of items) {
    if (item.source === "manual" || !item.sourceConnectionId) continue;
    const connection = connectionOf({
      pluginId: item.source,
      connectionId: item.sourceConnectionId,
      label: item.sourceConnectionLabel ?? item.sourceConnectionId,
    });
    if (connection.items.length === 0) connection.tracker = trackerOf(item);
    connection.items.push(item);
    const shape = trackerIdOf(item.sourceExternalId)?.shape;
    if (shape) connection.shapes.add(shape);
  }
  return [...connections.values()];
}

const labelsOf = (connections: readonly Connection[]) =>
  [...new Set(connections.map(({ label }) => label))].join(", ");

const target = (connection: Connection): KnownConnection => ({
  pluginId: connection.pluginId,
  connectionId: connection.connectionId,
  label: connection.label,
});

const refused = (reason: string): ItemReferenceResolution => ({
  kind: "refused",
  reason,
});

/** The one item in `matches`, or a refusal naming the connections that hold them. */
function oneOf(
  text: string,
  matches: readonly LocalWorkItem[],
  connections: readonly Connection[],
): ItemReferenceResolution | undefined {
  if (matches.length === 1) return { kind: "found", item: matches[0]! };
  if (matches.length === 0) return undefined;
  const holding = connections.filter(({ items }) =>
    items.some((item) => matches.includes(item)),
  );
  return refused(
    holding.length > 1
      ? `${text} names items on several connections (${labelsOf(holding)}). Pass \`connection\` with the one you mean.`
      : `${text} names several items on ${labelsOf(holding)} (${matches
          .map((item) => item.sourceExternalId)
          .join(", ")}). Pass the one you mean.`,
  );
}

/**
 * The connection among `candidates` (all on one tracker) whose items are
 * closest to the reference, with its items closest first, or a refusal when
 * two are as close.
 */
function closest(
  text: string,
  candidates: readonly Connection[],
  closeness: (item: LocalWorkItem) => number,
): { connection: Connection; items: LocalWorkItem[] } | { refusal: string } {
  const scored = candidates.map((connection) => {
    const items = [...connection.items].sort(
      (left, right) => closeness(right) - closeness(left),
    );
    return { connection, items, score: items[0] ? closeness(items[0]) : -1 };
  });
  const best = Math.max(...scored.map(({ score }) => score));
  const tied = scored.filter(({ score }) => score === best);
  if (tied.length > 1)
    return {
      refusal: `Ajour found no backlog item ${text}, and several connections could hold it (${labelsOf(
        tied.map(({ connection }) => connection),
      )}). Pass \`connection\` with the one you mean.`,
    };
  return tied[0]!;
}

/** The refresh on `connection` for a tracker id, at an address guessed from its items. */
function refreshById(
  connection: Connection,
  externalId: string,
  items: readonly LocalWorkItem[] = connection.items,
): ItemReferenceResolution {
  const sourceId =
    items
      .map((item) => guessSourceId(item, externalId))
      .find((guess) => guess !== undefined) ?? externalId;
  return {
    kind: "refresh",
    refresh: { ...target(connection), sourceId, externalId },
  };
}

/** A tracker id on the connection the agent named. */
function resolveIdOn(
  text: string,
  id: TrackerId,
  connection: Connection,
): ItemReferenceResolution {
  const exact = oneOf(
    text,
    connection.items.filter((item) => sameText(item.sourceExternalId, id.id)),
    [connection],
  );
  if (exact) return exact;
  if (connection.items.length === 0) return refreshById(connection, id.id);
  if (id.shape === "number" && !connection.shapes.has("number")) {
    // A number alone on a connection whose ids say where, such as
    // acme/api#12: the number within the connection, when only one can be meant.
    const numbered = oneOf(
      text,
      connection.items.filter(
        (item) => trackerIdOf(item.sourceExternalId)?.number === id.number,
      ),
      [connection],
    );
    if (numbered) return numbered;
    const qualified = new Map<string, string>();
    for (const item of connection.items) {
      const own = trackerIdOf(item.sourceExternalId);
      if (own)
        qualified.set(
          own.prefix.toLowerCase(),
          `${own.prefix}${own.separator}${id.number}`,
        );
    }
    const [only, ...others] = [...qualified.values()];
    if (!only || others.length > 0)
      return refused(
        `${connection.label} holds items in several repositories or projects, so ${text} alone could name any of them. Pass it as its tracker names it, such as ${[
          only,
          ...others,
        ].join(" or ")}.`,
      );
    return refreshById(connection, only);
  }
  if (!connection.shapes.has(id.shape))
    return refused(
      `${connection.label} names its items like ${connection.items[0]!.sourceExternalId}, not like ${text}. Pass the connection that holds it.`,
    );
  return refreshById(connection, id.id);
}

/** A tracker id with no connection named: resolved only when one tracker can hold it. */
function resolveId(
  text: string,
  id: TrackerId,
  connections: readonly Connection[],
): ItemReferenceResolution {
  // A connection with no item yet could hold what its plugin's others hold.
  const couldHold = (connection: Connection) =>
    connection.items.length > 0
      ? connection.shapes.has(id.shape)
      : connections.some(
          (other) =>
            other.pluginId === connection.pluginId &&
            other.shapes.has(id.shape),
        );
  const candidates = connections.filter(couldHold);
  if (candidates.length === 0)
    return refused(
      id.shape === "number"
        ? `No connection Ajour syncs names its items with a number alone. Pass \`connection\`, or name ${text} as its tracker does, such as owner/repo#${id.number} or PROJ-${id.number}.`
        : `Ajour found no backlog item ${text}, and no connection it syncs has items named like it. Pass \`connection\` with the one that holds it.`,
    );
  // Two trackers could each have an item with this id: refuse, even when
  // only one has it synced, since the agent may mean the other's.
  if (new Set(candidates.map(({ tracker }) => tracker)).size > 1)
    return refused(
      `${text} could name an item on several connections (${labelsOf(candidates)}). Pass \`connection\` with the one you mean.`,
    );
  const found = oneOf(
    text,
    candidates.flatMap(({ items }) =>
      items.filter((item) => sameText(item.sourceExternalId, id.id)),
    ),
    candidates,
  );
  if (found) return found;
  // Same repository or same project key first.
  const prefix = id.prefix.toLowerCase();
  const chosen = closest(text, candidates, (item) =>
    trackerIdOf(item.sourceExternalId)?.prefix.toLowerCase() === prefix ? 1 : 0,
  );
  return "refusal" in chosen
    ? refused(chosen.refusal)
    : refreshById(chosen.connection, id.id, chosen.items);
}

/** An Azure DevOps work item URL, by its collection and its numeric id. */
function resolveAzure(
  text: string,
  reference: Extract<Reference, { kind: "azure" }>,
  connections: readonly Connection[],
  named: Connection | undefined,
): ItemReferenceResolution {
  const inCollection = (connection: Connection) =>
    connection.items.filter((item) => {
      const address = azureAddressOfItem(item);
      return (
        address !== undefined &&
        reference.collections.includes(collectionOfItem(address))
      );
    });
  if (named && named.items.length === 0)
    return {
      kind: "refresh",
      refresh: {
        ...target(named),
        sourceId: reference.address,
        externalId: reference.workItem,
      },
    };
  const candidates = (named ? [named] : connections).filter(
    (connection) => inCollection(connection).length > 0,
  );
  if (candidates.length === 0)
    return refused(
      named
        ? `${text} is in another Azure DevOps organization or collection than ${named.label}'s items, such as ${named.items[0]!.sourceUrl}. Pass the connection that holds it.`
        : `No connection Ajour syncs is in the Azure DevOps organization or collection of ${text} (${reference.collections[0]}). Pass \`connection\` with the one that holds it.`,
    );
  const found = oneOf(
    text,
    candidates.flatMap((connection) =>
      inCollection(connection).filter(
        (item) => item.sourceExternalId === reference.workItem,
      ),
    ),
    candidates,
  );
  if (found) return found;
  const chosen = closest(text, candidates, (item) =>
    addressCloseness(item, reference.address),
  );
  if ("refusal" in chosen) return refused(chosen.refusal);
  const inItsCollection = inCollection(chosen.connection);
  return refreshById(
    chosen.connection,
    reference.workItem,
    chosen.items.filter((item) => inItsCollection.includes(item)),
  );
}

/** Any other URL: an item's own address, or one laid out as its items' are. */
function resolveUrl(
  text: string,
  address: string,
  connections: readonly Connection[],
  named: Connection | undefined,
): ItemReferenceResolution {
  const scope = named ? [named] : connections;
  const match = address.toLowerCase();
  const inferred = new Map(
    scope.map((connection) => [
      connection,
      connection.items
        .map((item) => externalIdOfAddress(item, address))
        .find((externalId) => externalId !== undefined),
    ]),
  );
  const found = oneOf(
    text,
    scope.flatMap((connection) =>
      connection.items.filter(
        (item) =>
          matchOf(item.sourceUrl) === match ||
          matchOf(item.sourceId) === match ||
          (inferred.get(connection) !== undefined &&
            sameText(item.sourceExternalId, inferred.get(connection)!)),
      ),
    ),
    scope,
  );
  if (found) return found;
  if (named && named.items.length === 0)
    return {
      kind: "refresh",
      refresh: { ...target(named), sourceId: address },
    };
  const candidates = scope.filter((connection) => inferred.get(connection));
  if (candidates.length === 0) {
    const host = hostOf(address);
    const sameHost = scope.find(({ items }) =>
      items.some((item) => hostOf(item.sourceUrl) === host),
    );
    return refused(
      sameHost
        ? `${text} isn't a backlog item's address on ${sameHost.label}, such as ${
            sameHost.items.find((item) => hostOf(item.sourceUrl) === host)!
              .sourceUrl
          }.`
        : `No connection Ajour syncs has items at ${host}. Pass \`connection\` with the one that holds ${text}.`,
    );
  }
  const chosen = closest(text, candidates, (item) =>
    addressCloseness(item, match),
  );
  if ("refusal" in chosen) return refused(chosen.refusal);
  const externalId = inferred.get(chosen.connection)!;
  const sourceId =
    chosen.items
      .map((item) => guessSourceId(item, externalId))
      .find((guess) => guess !== undefined) ?? address;
  return {
    kind: "refresh",
    refresh: { ...target(chosen.connection), sourceId, externalId },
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
  if (reference.kind === "refused") return refused(reference.reason);

  const connections = connectionsOf(workItems, known);
  let named: Connection | undefined;
  if (input.connection) {
    const name = input.connection;
    const matching = connections.filter(
      (connection) =>
        connection.connectionId === name ||
        connection.names.has(name.toLowerCase()),
    );
    if (matching.length === 0)
      return refused(
        `Ajour has no connection named ${name}, so it can't look up ${text}. Pass a connection's id or name, as Settings lists it.`,
      );
    if (matching.length > 1)
      return refused(
        `Several connections are named ${name}. Pass the id of the one that holds ${text}.`,
      );
    named = matching[0];
  }

  switch (reference.kind) {
    case "id":
      return named
        ? resolveIdOn(text, reference.id, named)
        : resolveId(text, reference.id, connections);
    case "azure":
      return resolveAzure(text, reference, connections, named);
    case "url":
      return resolveUrl(text, reference.address, connections, named);
  }
}
