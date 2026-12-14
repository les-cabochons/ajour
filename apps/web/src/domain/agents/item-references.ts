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
  /**
   * The source id is a guess: another Azure DevOps work item's address
   * with this id in it, whose project the reference didn't name, which
   * misses a work item in another project; or the id itself, on a
   * connection with no synced item to copy its tracker's source ids from.
   * Only a one-item refresh, which also matches `externalId`, finds those.
   */
  guessed?: true;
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

/** The trackers whose addresses Ajour reads, each by its own parser. */
type Tracker = "github" | "azure" | "jira";

/** A connection's tracker, by its plugin's id. */
const TRACKER_OF_PLUGIN: Readonly<Record<string, Tracker>> = {
  github: "github",
  azure_devops: "azure",
  jira: "jira",
};

const trackerOfPlugin = (pluginId: string): Tracker | undefined =>
  Object.hasOwn(TRACKER_OF_PLUGIN, pluginId)
    ? TRACKER_OF_PLUGIN[pluginId]
    : undefined;

/** How each tracker names its items. */
const SHAPE_OF_TRACKER: Readonly<Record<Tracker, Shape>> = {
  github: "repository",
  azure: "number",
  jira: "key",
};

/** A reference of each shape, for a refusal. */
const EXAMPLE_OF_SHAPE: Readonly<Record<Shape, (number: string) => string>> = {
  number: (number) => `AB#${number}`,
  repository: (number) => `owner/repo#${number}`,
  key: (number) => `PROJ-${number}`,
};

/** Where an id is unique on each tracker, for a refusal. */
const SCOPE_OF_TRACKER: Readonly<Record<Tracker, string>> = {
  github: "GitHub host",
  azure: "Azure DevOps organization or collection",
  jira: "Jira site",
};

const NAME_OF_TRACKER: Readonly<Record<Tracker, string>> = {
  github: "GitHub",
  azure: "Azure DevOps",
  jira: "Jira",
};

/**
 * A backlog item's address, read by position. Two addresses name one item
 * when their tracker, a scope and their external id are the same.
 */
interface ItemAddress {
  tracker: Tracker;
  /**
   * Where its id is unique, in lower case: a GitHub host, an Azure DevOps
   * organization or collection, a Jira site. A pasted Azure DevOps Server
   * address may leave out its project, so it has two: read with and
   * without a project.
   */
  scopes: string[];
  /** Its repository, project or project key in lower case, when it names one. */
  group: string | undefined;
  /** The reference as the tracker shows it: `acme/api#12`, `4123` or `PAY-12`. */
  externalId: string;
  /** The address of another item of its tracker, with this one's host and route. */
  withExternalId(externalId: string): string | undefined;
}

type ParsedAddress = ItemAddress | "pull request" | undefined;

/**
 * An item's stored address always has its project; one an agent pastes may
 * leave it out.
 */
type AddressRole = "item" | "input";

interface Path {
  url: URL;
  /** The path's segments as written, to keep a route's own spelling. */
  raw: string[];
  decoded: string[];
  lower: string[];
}

function decodeSegment(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function pathOf(text: string | undefined): Path | undefined {
  let url: URL;
  try {
    url = new URL(text ?? "");
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const raw = url.pathname.split("/").filter(Boolean);
  const decoded = raw.map(decodeSegment);
  if (decoded.some((segment) => DOT_SEGMENT.test(segment))) return undefined;
  return {
    url,
    raw,
    decoded,
    lower: decoded.map((segment) => segment.toLowerCase()),
  };
}

const ITEM_NUMBER = /^[1-9]\d*$/;

const addressAt = (path: Path, segments: readonly string[]) =>
  `${path.url.protocol}//${path.url.host}/${segments.join("/")}`;

/** GitHub: `/{owner}/{repo}/issues/{n}`; `pull` or `pulls` in the route's place is a pull request. */
function parseGitHub(path: Path): ParsedAddress {
  const [owner, repository, , number] = path.decoded;
  const route = path.lower[2];
  if (!owner || !repository || !number || !ITEM_NUMBER.test(number))
    return undefined;
  if (route === "pull" || route === "pulls") return "pull request";
  if (route !== "issues" || path.decoded.length !== 4) return undefined;
  return {
    tracker: "github",
    scopes: [`github:${path.url.host.toLowerCase()}`],
    group: `${owner}/${repository}`.toLowerCase(),
    externalId: `${owner}/${repository}#${number}`,
    withExternalId: (externalId) => {
      const id = trackerIdOf(externalId);
      if (id?.shape !== "repository") return undefined;
      const [newOwner, newRepository] = id.prefix.split("/");
      return addressAt(path, [
        encodeURIComponent(newOwner!),
        encodeURIComponent(newRepository!),
        path.raw[2]!,
        id.number,
      ]);
    },
  };
}

const AZURE_CLOUD = "dev.azure.com";
const AZURE_LEGACY = /^([^.]+)\.visualstudio\.com$/;

/**
 * Azure DevOps: `dev.azure.com/{org}[/{project}]/_workitems/edit/{id}`,
 * `{org}.visualstudio.com[/DefaultCollection][/{project}]/_workitems/edit/{id}`,
 * or on premises `{host}/{collection…}/{project}/_workitems/edit/{id}`;
 * `_git/{repo}/pullrequest/{n}` is a pull request.
 */
function parseAzure(path: Path, role: AddressRole): ParsedAddress {
  const { lower } = path;
  const git = lower.indexOf("_git");
  if (
    git >= 0 &&
    lower[git + 2] === "pullrequest" &&
    ITEM_NUMBER.test(lower[git + 3] ?? "")
  )
    return "pull request";
  const count = lower.length;
  if (
    count < 3 ||
    lower[count - 3] !== "_workitems" ||
    lower[count - 2] !== "edit" ||
    !ITEM_NUMBER.test(lower[count - 1]!)
  )
    return undefined;
  const host = path.url.host.toLowerCase();
  const prefix = lower.slice(0, -3);
  const legacy = AZURE_LEGACY.exec(host);
  let collections: string[][];
  let project: string | undefined;
  if (host === AZURE_CLOUD || legacy) {
    const [organization, ...projects] = legacy
      ? [
          legacy[1]!,
          ...(prefix[0] === "defaultcollection" ? prefix.slice(1) : prefix),
        ]
      : prefix;
    if (!organization || projects.length > 1) return undefined;
    collections = [[AZURE_CLOUD, organization]];
    project = projects[0];
  } else {
    if (prefix.length === 0) return undefined;
    const withoutProject = prefix.length > 1 ? prefix.slice(0, -1) : prefix;
    project = prefix.length > 1 ? prefix.at(-1) : undefined;
    collections =
      role === "item"
        ? [[host, ...withoutProject]]
        : [
            [host, ...prefix],
            [host, ...withoutProject],
          ];
  }
  return {
    tracker: "azure",
    scopes: [
      ...new Set(
        collections.map((collection) => `azure:${collection.join("/")}`),
      ),
    ],
    group: project,
    externalId: lower[count - 1]!,
    withExternalId: (externalId) =>
      ITEM_NUMBER.test(externalId)
        ? addressAt(path, [...path.raw.slice(0, -1), externalId])
        : undefined,
  };
}

/** Jira: `{site}/browse/{KEY-n}`. */
function parseJira(path: Path): ParsedAddress {
  const count = path.lower.length;
  const key = KEY.exec(path.decoded[count - 1] ?? "");
  if (count < 2 || path.lower[count - 2] !== "browse" || !key) return undefined;
  const site = [path.url.host.toLowerCase(), ...path.lower.slice(0, -2)].join(
    "/",
  );
  return {
    tracker: "jira",
    scopes: [`jira:${site}`],
    group: key[1]!.toLowerCase(),
    externalId: key[0].toUpperCase(),
    withExternalId: (externalId) =>
      trackerIdOf(externalId)?.shape === "key"
        ? addressAt(path, [
            ...path.raw.slice(0, -1),
            encodeURIComponent(externalId.toUpperCase()),
          ])
        : undefined,
  };
}

const PARSERS: Readonly<
  Record<Tracker, (path: Path, role: AddressRole) => ParsedAddress>
> = { github: parseGitHub, azure: parseAzure, jira: parseJira };

function parseAddress(
  text: string | undefined,
  trackers: readonly Tracker[],
  role: AddressRole,
): ParsedAddress {
  const path = pathOf(text);
  if (!path) return undefined;
  for (const tracker of trackers) {
    const parsed = PARSERS[tracker](path, role);
    if (parsed) return parsed;
  }
  return undefined;
}

/**
 * The address without its fragment or its path's trailing slash. The query
 * stays: a tracker Ajour has no parser for may name the item there, as in
 * `show_bug.cgi?id=12`. Parsers read the path alone, so a known tracker's
 * address still matches with or without one.
 */
function cleanAddress(text: string | undefined): string | undefined {
  if (!text) return undefined;
  try {
    const url = new URL(text);
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}${url.search}`;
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

/** A synced item with its address read by its tracker's parser. */
interface Held {
  item: LocalWorkItem;
  /** Its page's address, when its tracker's parser reads it. */
  address: ItemAddress | undefined;
  /** Its source id read the same way, so a refresh asks for another item like it. */
  sourceAddress: ItemAddress | undefined;
  /** The reference its tracker shows: stored, or read from its address. */
  externalId: string | undefined;
}

function heldOf(item: LocalWorkItem, tracker: Tracker | undefined): Held {
  const read = (text: string | undefined) => {
    const parsed = tracker ? parseAddress(text, [tracker], "item") : undefined;
    return typeof parsed === "object" &&
      (!item.sourceExternalId ||
        sameText(item.sourceExternalId, parsed.externalId))
      ? parsed
      : undefined;
  };
  const address = read(item.sourceUrl) ?? read(item.sourceId);
  return {
    item,
    address,
    sourceAddress: read(item.sourceId),
    externalId: item.sourceExternalId ?? address?.externalId,
  };
}

interface Connection extends KnownConnection {
  /** Its names, in lower case: Settings' and the ones its items carry. */
  names: Set<string>;
  /** Its plugin's tracker, when Ajour reads that tracker's addresses. */
  tracker: Tracker | undefined;
  held: Held[];
  /**
   * The shapes of reference it can hold: its tracker's, else its items'.
   * Empty for a connection of another plugin with no item yet.
   */
  shapes: Set<Shape>;
  /** The scopes its items' addresses are in. */
  scopes: Set<string>;
  /** Where its items live; its own key while it has none. */
  home: string;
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
    const tracker = trackerOfPlugin(connection.pluginId);
    const created: Connection = {
      ...connection,
      names: new Set([connection.label.toLowerCase()]),
      tracker,
      held: [],
      shapes: new Set(tracker ? [SHAPE_OF_TRACKER[tracker]] : []),
      scopes: new Set(),
      home: `connection:${key}`,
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
    const held = heldOf(item, connection.tracker);
    if (connection.held.length === 0) {
      const host = hostOf(item.sourceUrl);
      if (held.address) connection.home = held.address.scopes[0]!;
      else if (host) connection.home = `host:${host}`;
    }
    connection.held.push(held);
    if (held.address) connection.scopes.add(held.address.scopes[0]!);
    const shape = trackerIdOf(held.externalId)?.shape;
    if (!connection.tracker && shape) connection.shapes.add(shape);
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
  matches: readonly Held[],
  connections: readonly Connection[],
): ItemReferenceResolution | undefined {
  if (matches.length === 1) return { kind: "found", item: matches[0]!.item };
  if (matches.length === 0) return undefined;
  const holding = connections.filter(({ held }) =>
    held.some((one) => matches.includes(one)),
  );
  return refused(
    holding.length > 1
      ? `${text} names items on several connections (${labelsOf(holding)}). Pass \`connection\` with the one you mean.`
      : `${text} names several items on ${labelsOf(holding)} (${matches
          .map(({ externalId }) => externalId)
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
  closeness: (held: Held) => number,
): { connection: Connection; held: Held[] } | { refusal: string } {
  const scored = candidates.map((connection) => {
    const held = [...connection.held].sort(
      (left, right) => closeness(right) - closeness(left),
    );
    return { connection, held, score: held[0] ? closeness(held[0]) : -1 };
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

/**
 * The refresh on `connection` for an external id, at the address of an item
 * like `held`'s with that id, or at the id itself when no source id is an
 * address its tracker's parser reads. `group` is the project or repository
 * the reference names, if any: an Azure DevOps address in another, or with
 * none named, is a guess, since a work item's id doesn't hold its project.
 * So is the id itself on a tracker's connection with no item yet.
 */
function refreshFor(
  connection: Connection,
  externalId: string,
  held: readonly Held[],
  fallback: string,
  group?: string,
): ItemReferenceResolution {
  for (const one of held) {
    const address = one.sourceAddress?.withExternalId(externalId);
    if (address === undefined) continue;
    const guessed =
      one.sourceAddress!.tracker === "azure" &&
      (group === undefined || one.sourceAddress!.group !== group);
    return {
      kind: "refresh",
      refresh: {
        ...target(connection),
        sourceId: address,
        externalId,
        ...(guessed ? { guessed: true as const } : {}),
      },
    };
  }
  // A tracker whose source ids may be addresses, on a connection with no
  // item to copy one from: the id itself is a guess too.
  const guessed =
    connection.tracker !== undefined && connection.held.length === 0;
  return {
    kind: "refresh",
    refresh: {
      ...target(connection),
      sourceId: fallback,
      externalId,
      ...(guessed ? { guessed: true as const } : {}),
    },
  };
}

const refreshById = (
  connection: Connection,
  externalId: string,
  held: readonly Held[] = connection.held,
) => refreshFor(connection, externalId, held, externalId);

/**
 * A tracker id on the connection the agent named. `AB#` names an Azure
 * DevOps work item: on a connection whose items aren't numbered alone, such
 * as GitHub's acme/api#12, it is refused, never read as that number there.
 */
function resolveIdOn(
  text: string,
  id: TrackerId,
  connection: Connection,
  azureBoards = false,
): ItemReferenceResolution {
  if (
    azureBoards &&
    connection.shapes.size > 0 &&
    !connection.shapes.has("number")
  ) {
    const example =
      connection.held.find(({ externalId }) => externalId)?.externalId ??
      EXAMPLE_OF_SHAPE[[...connection.shapes][0]!](id.number);
    return refused(
      `${text} names an Azure DevOps work item, and ${connection.label} names its items like ${example}. Pass the Azure DevOps connection that holds it.`,
    );
  }
  const exact = oneOf(
    text,
    connection.held.filter(({ externalId }) => sameText(externalId, id.id)),
    [connection],
  );
  if (exact) return exact;
  // Another plugin's connection with no item yet: nothing says how it names them.
  if (connection.shapes.size === 0) return refreshById(connection, id.id);
  if (id.shape === "number" && !connection.shapes.has("number")) {
    // A number alone on a connection whose ids say where, such as
    // acme/api#12: the number within the connection, when only one can be meant.
    const numbered = oneOf(
      text,
      connection.held.filter(
        ({ externalId }) => trackerIdOf(externalId)?.number === id.number,
      ),
      [connection],
    );
    if (numbered) return numbered;
    const qualified = new Map<string, string>();
    for (const { externalId } of connection.held) {
      const own = trackerIdOf(externalId);
      if (own)
        qualified.set(
          own.prefix.toLowerCase(),
          `${own.prefix}${own.separator}${id.number}`,
        );
    }
    const [only, ...others] = [...qualified.values()];
    if (!only)
      return refused(
        `${connection.label} has no synced item yet to say which repository or project ${text} is in. Pass it as its tracker names it, such as ${[
          ...connection.shapes,
        ]
          .map((shape) => EXAMPLE_OF_SHAPE[shape](id.number))
          .join(" or ")}.`,
      );
    if (others.length > 0)
      return refused(
        `${connection.label} holds items in several repositories or projects, so ${text} alone could name any of them. Pass it as its tracker names it, such as ${[
          only,
          ...others,
        ].join(" or ")}.`,
      );
    return refreshById(connection, only);
  }
  if (!connection.shapes.has(id.shape)) {
    const example =
      connection.held.find(({ externalId }) => externalId)?.externalId ??
      EXAMPLE_OF_SHAPE[[...connection.shapes][0]!](id.number);
    return refused(
      `${connection.label} names its items like ${example}, not like ${text}. Pass the connection that holds it.`,
    );
  }
  return refreshById(connection, id.id);
}

/**
 * A tracker id with no connection named: resolved only when one tracker can
 * hold it. A connection can hold the shape its tracker names items with,
 * whether or not it has synced any yet.
 */
function resolveId(
  text: string,
  id: TrackerId,
  connections: readonly Connection[],
): ItemReferenceResolution {
  const candidates = connections.filter(({ shapes }) => shapes.has(id.shape));
  if (candidates.length === 0)
    return refused(
      id.shape === "number"
        ? `No connection Ajour syncs names its items with a number alone. Pass \`connection\`, or name ${text} as its tracker does, such as owner/repo#${id.number} or PROJ-${id.number}.`
        : `Ajour found no backlog item ${text}, and no connection it syncs has items named like it. Pass \`connection\` with the one that holds it.`,
    );
  // Two trackers could each have an item with this id: refuse, even when
  // only one has it synced, since the agent may mean the other's.
  if (new Set(candidates.map(({ home }) => home)).size > 1)
    return refused(
      `${text} could name an item on several connections (${labelsOf(candidates)}). Pass \`connection\` with the one you mean.`,
    );
  const found = oneOf(
    text,
    candidates.flatMap(({ held }) =>
      held.filter(({ externalId }) => sameText(externalId, id.id)),
    ),
    candidates,
  );
  if (found) return found;
  // Same repository or same project key first.
  const prefix = id.prefix.toLowerCase();
  const chosen = closest(text, candidates, ({ externalId }) =>
    trackerIdOf(externalId)?.prefix.toLowerCase() === prefix ? 1 : 0,
  );
  return "refusal" in chosen
    ? refused(chosen.refusal)
    : refreshById(chosen.connection, id.id, chosen.held);
}

/** The trackers an address on `host` may be on. */
function trackersAt(
  host: string,
  connections: readonly Connection[],
): Tracker[] {
  if (host === AZURE_CLOUD || AZURE_LEGACY.test(host)) return ["azure"];
  if (host === "github.com") return ["github"];
  if (host.endsWith(".atlassian.net")) return ["jira"];
  const used = new Set<Tracker>();
  for (const { tracker, held } of connections)
    if (tracker && held.some(({ item }) => hostOf(item.sourceUrl) === host))
      used.add(tracker);
  return used.size > 0 ? [...used] : ["azure", "jira", "github"];
}

/**
 * A URL: an item's own address first, as stored, then the item its tracker's
 * parser reads it as.
 */
function resolveUrl(
  text: string,
  address: string,
  connections: readonly Connection[],
  named: Connection | undefined,
): ItemReferenceResolution {
  const scope = named ? [named] : connections;
  const match = address.toLowerCase();
  const exact = oneOf(
    text,
    scope.flatMap(({ held }) =>
      held.filter(
        ({ item }) =>
          matchOf(item.sourceUrl) === match || matchOf(item.sourceId) === match,
      ),
    ),
    scope,
  );
  if (exact) return exact;

  const host = hostOf(address)!;
  const parsed = parseAddress(address, trackersAt(host, scope), "input");
  if (parsed === "pull request")
    return refused(
      `${text} is a pull request. Work item tools take backlog items: name the issue or work item instead.`,
    );
  if (!parsed) {
    if (named && !named.tracker && named.held.length === 0)
      return {
        kind: "refresh",
        refresh: { ...target(named), sourceId: address },
      };
    const onHost = scope
      .flatMap(({ held, label }) => held.map(({ item }) => ({ item, label })))
      .find(({ item }) => hostOf(item.sourceUrl) === host);
    return refused(
      onHost
        ? `${text} isn't a backlog item's address on ${onHost.label}, such as ${onHost.item.sourceUrl}.`
        : `No connection Ajour syncs has items at ${host}. Pass \`connection\` with the one that holds ${text}.`,
    );
  }

  const inScope = (held: Held) =>
    held.address !== undefined &&
    held.address.tracker === parsed.tracker &&
    parsed.scopes.includes(held.address.scopes[0]!);
  const candidates = scope.filter(
    (connection) =>
      connection.tracker === parsed.tracker &&
      (connection.held.length === 0 ||
        parsed.scopes.some((one) => connection.scopes.has(one))),
  );
  const found = oneOf(
    text,
    candidates.flatMap(({ held }) =>
      held.filter(
        (one) => inScope(one) && sameText(one.externalId, parsed.externalId),
      ),
    ),
    candidates,
  );
  if (found) return found;

  const place = SCOPE_OF_TRACKER[parsed.tracker];
  if (candidates.length === 0) {
    if (!named)
      return refused(
        `No connection Ajour syncs is in the ${place} of ${text} (${parsed.scopes[0]!.replace(/^\w+:/, "")}). Pass \`connection\` with the one that holds it.`,
      );
    if (named.tracker !== parsed.tracker)
      return refused(
        `${text} is a ${NAME_OF_TRACKER[parsed.tracker]} address, and ${named.label} isn't a ${NAME_OF_TRACKER[parsed.tracker]} connection. Pass the connection that holds it.`,
      );
    const example = named.held.find(({ address }) => address)?.item.sourceUrl;
    return refused(
      `${text} is in another ${place} than ${named.label}'s items${example ? `, such as ${example}` : ""}. Pass the connection that holds it.`,
    );
  }
  if (new Set(candidates.map(({ home }) => home)).size > 1)
    return refused(
      `${text} could name an item on several connections (${labelsOf(candidates)}). Pass \`connection\` with the one you mean.`,
    );
  const chosen = closest(text, candidates, (held) =>
    inScope(held) ? (held.address!.group === parsed.group ? 2 : 1) : 0,
  );
  if ("refusal" in chosen) return refused(chosen.refusal);
  return refreshFor(
    chosen.connection,
    parsed.externalId,
    chosen.held.filter(inScope),
    address,
    parsed.group,
  );
}

const notReference = (text: string) =>
  refused(
    `No backlog item has the id or reference ${text}. Call list_work_items, or name it as its tracker does, such as AB#4123, owner/repo#12, PROJ-12 or its URL.`,
  );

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

  let address: string | undefined;
  let id: TrackerId | undefined;
  let azureBoards = false;
  if (/^https?:\/\//i.test(text)) {
    address = cleanAddress(text);
    if (!address) return notReference(text);
  } else {
    const boards = AZURE_BOARDS.exec(text);
    azureBoards = boards !== null && /^AB/i.test(text);
    id = trackerIdOf(boards ? boards[1] : text);
    if (!id) return notReference(text);
  }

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

  if (address) return resolveUrl(text, address, connections, named);
  return named
    ? resolveIdOn(text, id!, named, azureBoards)
    : resolveId(text, id!, connections);
}
