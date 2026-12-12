import type {
  PluginAccessView,
  PluginAccessAuth,
  PluginAccessHost,
  PluginAccessDerivedHost,
  PluginAccessEndpoint,
  PluginAccessMcpTool,
  PluginAccessPrompt,
  PluginAccessOperation,
  PluginAccessSummary,
  PluginAccessDifference,
} from "./plugin-access-schemas.ts";
import type {
  PluginAuth,
  PluginNetwork,
  PluginProcesses,
  DeclaredArgument,
  DeclaredCommand,
  PluginStartMode,
} from "./plugin-api-4.ts";

export type {
  PluginAccessAuth,
  PluginAccessHost,
  PluginAccessDerivedHost,
  PluginAccessEndpoint,
  PluginAccessMcpTool,
  PluginAccessPrompt,
  PluginAccessOperation,
  PluginAccessSummary,
  PluginAccessDifference,
} from "./plugin-access-schemas.ts";

/*
 * What a plugin reaches, read from its manifest, and what an update adds to
 * it. The Access section lists the summary, and consent on updates uses the
 * difference: an update widens access when it adds a capability, an auth
 * scheme, a host, a derived host, an endpoint, a public host, a request
 * header, an MCP tool, a handoff tool that uses a connection or an agent
 * prompt change, lets a connection be marked
 * on-premises, marks an access choice always on, adds an operation to an
 * access choice, or switches to "Always ready" (spec #381). It also widens
 * when it removes a gate: an endpoint no longer behind its access choice, or
 * behind another one. An operation that was behind an access choice and is
 * behind none now counts too: the manifest lists only gated operations, so
 * one that now runs without a choice can't be told from one that was
 * removed. Other removals don't count.
 */

/**
 * The manifest fields access reads. An API 3 manifest has no network and no
 * tools: it reaches nothing through the broker.
 */
export interface PluginAccessManifest {
  capabilities: Record<string, unknown> & {
    agentTask?: {
      tasks: readonly { id: string; tools?: readonly string[] }[];
    };
    handoff?: {
      tools: readonly { id: string; connection?: "required" | "none" }[];
    };
  };
  network?: PluginNetwork;
  processes?: PluginProcesses;
  connectionAccess?: readonly {
    id: string;
    always: boolean;
    operations?: readonly string[];
    label?: string;
    tokenScope?: string;
  }[];
  runtime?: { start: PluginStartMode };
}

function authOf(auth: PluginAuth): PluginAccessAuth {
  return {
    scheme: auth.scheme,
    fields:
      auth.scheme === "basic"
        ? [auth.userField, auth.secretField]
        : [auth.secretField],
  };
}

function byText<Item>(text: (item: Item) => string) {
  return (left: Item, right: Item) => {
    const a = text(left);
    const b = text(right);
    return a < b ? -1 : a > b ? 1 : 0;
  };
}

const codeInterpreters =
  /^(node|python|py|pypy|ruby|perl|php|deno|bun|java|osascript)(?:\d+(?:\.\d+)*)?$/;

/**
 * What the manifest reaches. `agentPrompts` holds each agent task's prompt,
 * as read from the package, because the manifest holds only its path. A
 * missing one throws, so a prompt change can't go unseen.
 */
export function summarizePluginAccess(
  manifest: PluginAccessManifest,
  options: { agentPrompts: Readonly<Record<string, string>> },
): PluginAccessSummary {
  const network = manifest.network;
  const tasks = manifest.capabilities.agentTask?.tasks ?? [];
  const auth = network?.auth;
  const handoffConnections = (manifest.capabilities.handoff?.tools ?? [])
    .filter((tool) => tool.connection === "required")
    .map((tool) => tool.id)
    .sort();
  const hosts: PluginAccessHost[] = [];
  if (auth?.scheme === "secretAddress") {
    hosts.push({ kind: "secretAddress", field: auth.secretField });
  }
  if (network?.baseAddress) {
    hosts.push({ kind: "baseAddress", field: network.baseAddress.field });
  }

  return {
    capabilities: Object.keys(manifest.capabilities)
      .filter((key) => manifest.capabilities[key] !== undefined)
      .sort(),
    authSchemes: auth ? [authOf(auth)] : [],
    hosts,
    derivedHosts: (network?.derivedHosts ?? [])
      .flatMap((host) =>
        host.forms.map((form) => ({
          id: host.id,
          ...(form.whenHost ? { whenHost: form.whenHost } : {}),
          host: form.host,
          ...(form.pathPrefix ? { pathPrefix: form.pathPrefix } : {}),
          keepBasePath: form.keepBasePath,
        })),
      )
      // Stable, so each host's forms keep their order, which decides the winner.
      .sort(byText((form) => form.id)),
    endpoints: [
      ...(network?.endpoints ?? []).map((endpoint) => ({
        host: "base",
        ...endpoint,
      })),
      ...(network?.derivedHosts ?? []).flatMap((host) =>
        host.endpoints.map((endpoint) => ({ host: host.id, ...endpoint })),
      ),
    ]
      .map(({ host, method, path, access }) => ({
        host,
        method,
        path,
        ...(access ? { access } : {}),
      }))
      .sort(byText(endpointKey)),
    publicHosts: [...(network?.publicHosts ?? [])].sort(),
    commands: (manifest.processes?.commands ?? [])
      .map((command) => ({
        id: command.id,
        argv: commandArgvShape(
          command,
          manifest.processes?.executables[command.executable]?.names ?? [],
        ),
        description: [
          `Executable names: ${(manifest.processes?.executables[command.executable]?.names ?? []).join(", ")}.`,
          (
            manifest.processes?.executables[command.executable]?.names ?? []
          ).some((name) =>
            codeInterpreters.test(
              name.toLowerCase().replace(/\.(exe|cmd|bat|com)$/, ""),
            ),
          )
            ? "This command runs code it is given: as wide as Accept everything."
            : "",
          command.mode === "capture"
            ? "Captures output."
            : command.mode === "detached"
              ? "Starts a detached process."
              : command.mode === "session"
                ? "Keeps a program running and talks to it."
                : "Opens in your terminal.",
          command.cwd ? "Runs in the repository folder." : "",
          command.args
            .flatMap((arg) => ("if" in arg ? arg.args : [arg]))
            .some((arg) => arg.kind === "connection-url")
            ? "Receives the connection's address."
            : "",
          command.args
            .flatMap((arg) => ("if" in arg ? arg.args : [arg]))
            .some((arg) => arg.kind === "hook-url")
            ? "Receives the address where the handoff's hooks tell Ajour its thread changed."
            : "",
          command.mode === "session"
            ? `Ends after ${idleWords(command.idleTimeoutSeconds ?? 300)} unused, and when Ajour quits.`
            : command.stdin === "text"
              ? "Takes text on stdin."
              : "No stdin.",
          command.mode === "session"
            ? ""
            : command.timeoutSeconds === undefined
              ? "Uses the broker's default timeout."
              : `Timeout: ${command.timeoutSeconds} seconds.`,
        ]
          .filter(Boolean)
          .join(" "),
        policy: JSON.stringify({
          command,
          names:
            manifest.processes?.executables[command.executable]?.names ?? [],
        }),
      }))
      .sort(byText((command) => command.id)),
    undeclaredCommands: manifest.processes?.undeclaredCommands === true,
    openSchemes: [...new Set(manifest.processes?.openSchemes ?? [])].sort(),
    // Only when a tool has one, so every other plugin's summary, and the
    // consent saved with it, stays as it was.
    ...(handoffConnections.length ? { handoffConnections } : {}),
    mcpTools: tasks
      .flatMap((task) =>
        (task.tools ?? []).map((tool) => ({ task: task.id, tool })),
      )
      .sort(byText(mcpToolKey)),
    agentPrompts: tasks
      .map((task) => {
        const prompt = options.agentPrompts[task.id];
        if (prompt === undefined) {
          throw new Error(`The prompt of agent task "${task.id}" is missing.`);
        }
        return { task: task.id, prompt };
      })
      .sort(byText((entry) => entry.task)),
    alwaysOnAccess: (manifest.connectionAccess ?? [])
      .filter((choice) => choice.always)
      .map((choice) => choice.id)
      .sort(),
    accessOperations: (manifest.connectionAccess ?? [])
      .flatMap((choice) =>
        (choice.operations ?? []).map((operation) => ({
          choice: choice.id,
          operation,
        })),
      )
      .sort(byText(accessOperationKey)),
    requestHeaders: [
      ...new Set(
        (network?.requestHeaders ?? []).map((header) => header.toLowerCase()),
      ),
    ].sort(),
    onPremises: network?.baseAddress?.allowOnPremises === true,
    startMode: manifest.runtime?.start ?? "whenNeeded",
  };
}

function endpointKey(endpoint: PluginAccessEndpoint) {
  return [
    endpoint.host,
    endpoint.path,
    endpoint.method,
    endpoint.access ?? "",
  ].join("\u0000");
}

function mcpToolKey(entry: PluginAccessMcpTool) {
  return `${entry.task}\u0000${entry.tool}`;
}

function accessOperationKey(entry: PluginAccessOperation) {
  return `${entry.choice}\u0000${entry.operation}`;
}

function ungated(
  previous: readonly PluginAccessOperation[],
  next: readonly PluginAccessOperation[],
) {
  const gated = new Set(next.map((entry) => entry.operation));
  return [
    ...new Set(
      previous
        .map((entry) => entry.operation)
        .filter((operation) => !gated.has(operation)),
    ),
  ].sort();
}

function added<Item>(
  previous: readonly Item[],
  next: readonly Item[],
  key: (item: Item) => string,
) {
  const known = new Set(previous.map(key));
  return next.filter((item) => !known.has(key(item)));
}

/** What a plugin that reaches nothing reaches: the baseline of a first consent. */
export const NO_PLUGIN_ACCESS: Readonly<PluginAccessSummary> = Object.freeze({
  capabilities: [],
  authSchemes: [],
  hosts: [],
  derivedHosts: [],
  endpoints: [],
  publicHosts: [],
  commands: [],
  undeclaredCommands: false,
  openSchemes: [],
  mcpTools: [],
  agentPrompts: [],
  alwaysOnAccess: [],
  accessOperations: [],
  requestHeaders: [],
  onPremises: false,
  startMode: "whenNeeded",
});

function endpointTriple(endpoint: PluginAccessEndpoint) {
  return [endpoint.host, endpoint.path, endpoint.method].join("\u0000");
}

/**
 * The endpoints `next` reaches that `previous` didn't, or no longer behind
 * the gate they had. An endpoint that was open and is now behind an access
 * choice is narrower, and doesn't count; behind a different choice, or open
 * after being gated, does.
 */
function widenedEndpoints(
  previous: readonly PluginAccessEndpoint[],
  next: readonly PluginAccessEndpoint[],
) {
  const gates = new Map<string, Set<string>>();
  for (const endpoint of previous) {
    const key = endpointTriple(endpoint);
    gates.set(key, (gates.get(key) ?? new Set()).add(endpoint.access ?? ""));
  }
  return next.filter((endpoint) => {
    const before = gates.get(endpointTriple(endpoint));
    if (!before) return true;
    const gate = endpoint.access ?? "";
    return !before.has(gate) && !(gate !== "" && before.has(""));
  });
}

/**
 * What `next` reaches that `previous` doesn't. Without a previous summary, as
 * for a first install, everything counts as added.
 */
export function pluginAccessDifference(
  previous: PluginAccessSummary | undefined,
  next: PluginAccessSummary,
): PluginAccessDifference {
  const before = previous ?? NO_PLUGIN_ACCESS;
  const prompts = new Map(
    before.agentPrompts.map((entry) => [entry.task, entry.prompt] as const),
  );
  return {
    capabilities: added(before.capabilities, next.capabilities, String),
    authSchemes: added(before.authSchemes, next.authSchemes, (auth) =>
      [auth.scheme, ...auth.fields].join("\u0000"),
    ),
    hosts: added(
      before.hosts,
      next.hosts,
      (host) => `${host.kind}\u0000${host.field}`,
    ),
    derivedHosts: added(before.derivedHosts, next.derivedHosts, (form) =>
      [
        form.id,
        form.whenHost ?? "",
        form.host,
        form.pathPrefix ?? "",
        String(form.keepBasePath),
      ].join("\u0000"),
    ),
    endpoints: widenedEndpoints(before.endpoints, next.endpoints),
    publicHosts: added(before.publicHosts, next.publicHosts, String),
    commands: added(
      before.commands ?? [],
      next.commands ?? [],
      (command) => command.policy,
    ),
    undeclaredCommands:
      next.undeclaredCommands === true && before.undeclaredCommands !== true,
    openSchemes: added(
      before.openSchemes ?? [],
      next.openSchemes ?? [],
      String,
    ),
    ...handoffConnectionsAdded(before, next),
    mcpTools: added(before.mcpTools, next.mcpTools, mcpToolKey),
    agentPrompts: next.agentPrompts
      .filter((entry) => prompts.get(entry.task) !== entry.prompt)
      .map((entry) => entry.task),
    alwaysOnAccess: added(before.alwaysOnAccess, next.alwaysOnAccess, String),
    accessOperations: added(
      before.accessOperations,
      next.accessOperations,
      accessOperationKey,
    ),
    ungatedOperations: ungated(before.accessOperations, next.accessOperations),
    requestHeaders: added(before.requestHeaders, next.requestHeaders, String),
    onPremises: next.onPremises && !before.onPremises,
    alwaysReady:
      next.startMode === "alwaysReady" && before.startMode !== "alwaysReady",
  };
}

/** The tools that now use a connection, only when there are some. */
function handoffConnectionsAdded(
  before: PluginAccessSummary,
  next: PluginAccessSummary,
) {
  const tools = added(
    before.handoffConnections ?? [],
    next.handoffConnections ?? [],
    String,
  );
  return tools.length ? { handoffConnections: tools } : {};
}

/**
 * Whether an update needs the user's consent before it runs. A newly
 * declared MCP tool doesn't: a task's run is a task chat with a chat's
 * tools, whatever it declares (ADR 0038). A changed prompt still does.
 */
export function widensAccess(difference: PluginAccessDifference) {
  return (
    difference.undeclaredCommands ||
    difference.alwaysReady ||
    difference.onPremises ||
    [
      difference.capabilities,
      difference.authSchemes,
      difference.hosts,
      difference.derivedHosts,
      difference.endpoints,
      difference.publicHosts,
      difference.commands ?? [],
      difference.openSchemes ?? [],
      difference.handoffConnections ?? [],
      difference.agentPrompts,
      difference.alwaysOnAccess,
      difference.accessOperations,
      difference.ungatedOperations,
      difference.requestHeaders,
    ].some((items) => items.length > 0)
  );
}

/** The summary with the labels the manifest gives its hosts and access choices. */
export function pluginAccessView(
  manifest: PluginAccessManifest,
  summary: PluginAccessSummary,
): PluginAccessView {
  return {
    summary,
    hostLabels: Object.fromEntries(
      (manifest.network?.derivedHosts ?? []).flatMap((host) =>
        host.label ? [[host.id, host.label]] : [],
      ),
    ),
    choices: (manifest.connectionAccess ?? []).map((choice) => ({
      id: choice.id,
      label: choice.label ?? choice.id,
      ...(choice.tokenScope ? { tokenScope: choice.tokenScope } : {}),
      always: choice.always,
    })),
  };
}

/** Each slot stays one argv element; brackets show a conditional group. */
export function commandArgvShape(
  command: DeclaredCommand,
  names: readonly string[],
): string {
  const quote = (value: string) =>
    /^[A-Za-z0-9_./:=+@-]+$/.test(value) ? value : JSON.stringify(value);
  const argument = (arg: DeclaredArgument, named = false): string =>
    arg.kind === "literal"
      ? quote(arg.value)
      : arg.kind === "enum"
        ? `<${named ? `${arg.name}:` : ""}${arg.values.map(quote).join("|")}>`
        : arg.kind === "hook-url" && "template" in arg && arg.template
          ? // The template is what runs, so Access review shows it whole.
            quote(arg.template.replaceAll("{url}", "<hook-url>"))
          : `<${named ? `${arg.name}:` : ""}${arg.kind}>`;
  return [
    names.map(quote).join("|"),
    ...command.args.map((arg) =>
      "if" in arg
        ? `[${arg.args.map((value) => argument(value, true)).join(" ")} if ${arg.if}]`
        : argument(arg),
    ),
  ].join(" ");
}

/** A session's idle timeout in words: whole minutes as minutes. */
function idleWords(seconds: number): string {
  const [count, unit] =
    seconds % 60 === 0 ? [seconds / 60, "minute"] : [seconds, "second"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}
