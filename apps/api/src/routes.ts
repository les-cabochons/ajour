import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  AjourCatalog,
  HttpMethod,
} from "../../../packages/wide-events/catalog.ts";
import type { Outcome, Unit } from "../../../packages/wide-events/index.ts";
import { RequestBodyInterrupted, withoutContent } from "./event-errors.ts";
import type { ApiEvents } from "./events.ts";
import {
  CALENDAR_EVENTS,
  CODE_HOST_EVENTS,
  COMMENT_EVENTS,
  type RequestEventName,
} from "./operation-events.ts";

export type { RequestEventName };

/** A table that names a route by one of its parameters, such as `:operation`. */
interface NameByParam {
  readonly param: string;
  readonly names: Readonly<Record<string, RequestEventName>>;
}

interface RouteSpec {
  readonly method: "GET" | "POST" | "DELETE";
  /** The route's pattern. `:name` matches one path segment. */
  readonly path: string;
  /**
   * The request event's name. A route that serves several operations names
   * each from a table; an operation the table lacks keeps `api.request`.
   */
  readonly name: RequestEventName | NameByParam;
}

/**
 * Every route of the local API, by ID, in matching order. A route needs a
 * name, and each ID needs a handler in `createAppApiServer`, so a route
 * without a name or a handler fails to compile. MCP's `/mcp/ajour` is
 * served on its own, before the origin check, and named `mcp.request`.
 */
export const ROUTES = {
  handoffTemplatesGet: {
    method: "GET",
    path: "/api/plugins/:pluginId/handoffs/templates",
    name: "handoff.templates_read",
  },
  handoffTemplatesSave: {
    method: "POST",
    path: "/api/plugins/:pluginId/handoffs/templates",
    name: "handoff.templates_update",
  },
  handoffConnectionsGet: {
    method: "GET",
    path: "/api/plugins/:pluginId/handoffs/connections",
    name: "handoff.connections_read",
  },
  handoffConnectionsSave: {
    method: "POST",
    path: "/api/plugins/:pluginId/handoffs/connections",
    name: "handoff.connections_update",
  },
  handoffToolsGet: {
    method: "GET",
    path: "/api/plugins/:pluginId/handoffs/tools",
    name: "handoff.tools_read",
  },
  handoffToolsSave: {
    method: "POST",
    path: "/api/plugins/:pluginId/handoffs/tools",
    name: "handoff.tools_update",
  },
  handoffBridge: {
    method: "GET",
    path: "/api/handoffs/bridge",
    name: "mcp_bridge.connection",
  },
  handoffList: { method: "GET", path: "/api/handoffs", name: "handoff.list" },
  handoffStart: {
    method: "POST",
    path: "/api/handoffs",
    name: "handoff.start",
  },
  reviewBotGuard: {
    method: "POST",
    path: "/api/deck/review-guard",
    name: "review_bot.guard",
  },
  deckReviewHead: {
    method: "POST",
    path: "/api/deck/review-head",
    name: "deck.review_head",
  },
  deckReviewFacts: {
    method: "POST",
    path: "/api/deck/review-facts",
    name: "deck.review_facts",
  },
  reviewBotResult: {
    method: "POST",
    path: "/api/deck/review-handoffs/:handoffId/result",
    name: "review_bot.send",
  },
  deckReviewHandoffStart: {
    method: "POST",
    path: "/api/deck/review-handoffs",
    name: "handoff.start",
  },
  handoffRefreshAll: {
    method: "POST",
    path: "/api/handoffs/refresh",
    name: "handoff.refresh",
  },
  handoffVisibility: {
    method: "POST",
    path: "/api/handoffs/visibility",
    name: "handoff.visibility",
  },
  handoffThreads: {
    method: "POST",
    path: "/api/handoffs/threads",
    name: "handoff.threads",
  },
  handoffThreadDismiss: {
    method: "POST",
    path: "/api/handoffs/threads/dismiss",
    name: "handoff.dismiss_thread",
  },
  handoffAdopt: {
    method: "POST",
    path: "/api/handoffs/adopt",
    name: "handoff.adopt",
  },
  handoffDetect: {
    method: "POST",
    path: "/api/plugins/:pluginId/handoffs/detect",
    name: "handoff.detect",
  },
  handoffRefresh: {
    method: "POST",
    path: "/api/handoffs/:handoffId/refresh",
    name: "handoff.refresh",
  },
  handoffOpen: {
    method: "POST",
    path: "/api/handoffs/:handoffId/open",
    name: "handoff.open",
  },
  handoffClose: {
    method: "POST",
    path: "/api/handoffs/:handoffId/close",
    name: "handoff.close",
  },
  handoffRemove: {
    method: "DELETE",
    path: "/api/handoffs/:handoffId",
    name: "handoff.remove",
  },
  worktreeList: {
    method: "GET",
    path: "/api/worktrees",
    name: "worktree.list",
  },
  // An item's worktrees whose folder is still on disk (#861).
  worktreeItemList: {
    method: "POST",
    path: "/api/worktrees/item",
    name: "worktree.list_for_item",
  },
  // An item's, a project's or every worktree, with its status (#862).
  worktreeStatus: {
    method: "POST",
    path: "/api/worktrees/status",
    name: "worktree.status",
  },
  // One round of automatic clean up, which the window starts (#864).
  worktreeCleanUp: {
    method: "POST",
    path: "/api/worktrees/clean-up",
    name: "worktree.clean_up",
  },
  worktreeDeletePreview: {
    method: "GET",
    path: "/api/worktrees/:worktreeId/delete-preview",
    name: "worktree.delete_preview",
  },
  worktreeDelete: {
    method: "POST",
    path: "/api/worktrees/:worktreeId/delete",
    name: "worktree.delete",
  },
  worktreeForget: {
    method: "POST",
    path: "/api/worktrees/:worktreeId/forget",
    name: "worktree.forget",
  },
  worktreeOpen: {
    method: "POST",
    path: "/api/worktrees/:worktreeId/open",
    name: "worktree.open",
  },
  worktreeSettingsGet: {
    method: "GET",
    path: "/api/worktrees/settings",
    name: "worktree.settings_read",
  },
  worktreeSettingsSave: {
    method: "POST",
    path: "/api/worktrees/settings",
    name: "worktree.settings_update",
  },
  // A project's own Start in, over the Settings default (#864).
  projectStartInGet: {
    method: "GET",
    path: "/api/projects/:projectId/start-in",
    name: "worktree.project_settings_read",
  },
  projectStartInSave: {
    method: "POST",
    path: "/api/projects/:projectId/start-in",
    name: "worktree.project_settings_update",
  },
  repositoryFolderList: {
    method: "GET",
    path: "/api/projects/:projectId/repository-folders",
    name: "repository_folder.list",
  },
  // The branches a new worktree can start from in the folder (#861).
  repositoryBranchList: {
    method: "GET",
    path: "/api/projects/:projectId/repository-folders/:folderId/branches",
    name: "worktree.list_branches",
  },
  repositoryFolderAdd: {
    method: "POST",
    path: "/api/projects/:projectId/repository-folders",
    name: "repository_folder.add",
  },
  repositoryFolderRemove: {
    method: "DELETE",
    path: "/api/projects/:projectId/repository-folders/:folderId",
    name: "repository_folder.remove",
  },
  repositoryFolderUse: {
    method: "POST",
    path: "/api/projects/:projectId/repository-folders/:folderId/use",
    name: "repository_folder.use",
  },
  // Settings › Scheduled tasks (#1021, #1022). The window claims each time
  // a task runs, or skips, and records how its run ended.
  scheduledTaskList: {
    method: "GET",
    path: "/api/scheduled-tasks",
    name: "scheduled_task.list",
  },
  scheduledTaskAdd: {
    method: "POST",
    path: "/api/scheduled-tasks",
    name: "scheduled_task.add",
  },
  // Before the task's own routes, whose id it would otherwise read as.
  scheduledTaskUndo: {
    method: "POST",
    path: "/api/scheduled-tasks/undo",
    name: "scheduled_task.undo",
  },
  scheduledTaskClaim: {
    method: "POST",
    path: "/api/scheduled-tasks/:taskId/occurrences",
    name: "scheduled_task.claim",
  },
  scheduledTaskEnd: {
    method: "POST",
    path: "/api/scheduled-tasks/:taskId/occurrences/end",
    name: "scheduled_task.end",
  },
  scheduledTaskUpdate: {
    method: "POST",
    path: "/api/scheduled-tasks/:taskId",
    name: "scheduled_task.update",
  },
  scheduledTaskRemove: {
    method: "DELETE",
    path: "/api/scheduled-tasks/:taskId",
    name: "scheduled_task.remove",
  },
  health: { method: "GET", path: "/api/health", name: "api.health" },
  agentRunnerStatus: {
    method: "GET",
    path: "/api/agents",
    name: "agent_runner.status",
  },
  agentRunnerConfigure: {
    method: "POST",
    path: "/api/agents/settings",
    name: "agent_runner.configure",
  },
  agentBrowserOpen: {
    method: "POST",
    path: "/api/agents/browser/open",
    name: "agent_browser.open",
  },
  agentTaskConfigure: {
    method: "POST",
    path: "/api/agents/plugins/:pluginId/settings",
    name: "agent_task.configure",
  },
  agentRunStart: {
    method: "POST",
    path: "/api/agent-runs",
    name: "agent_run.start",
  },
  agentRunStatus: {
    method: "GET",
    path: "/api/agent-runs/current",
    name: "agent_run.status",
  },
  agentRunStop: {
    method: "POST",
    path: "/api/agent-runs/:runId/stop",
    name: "agent_run.stop",
  },
  agentTurnCancel: {
    method: "POST",
    path: "/api/agent-turns/:turnId/cancel",
    name: "agent_turn.cancel",
  },
  agentChatTurn: {
    method: "GET",
    path: "/api/agent-chats/:chat/turn",
    name: "agent_chat.turn",
  },
  mcpStatus: { method: "GET", path: "/api/mcp/settings", name: "mcp.status" },
  mcpConfigure: {
    method: "POST",
    path: "/api/mcp/settings",
    name: "mcp.configure",
  },
  mcpClientCreate: {
    method: "POST",
    path: "/api/mcp/clients",
    name: "agent_client.create",
  },
  mcpClientRevoke: {
    method: "POST",
    path: "/api/mcp/clients/:clientId/revoke",
    name: "agent_client.revoke",
  },
  mcpBridge: {
    method: "GET",
    path: "/api/mcp/bridge",
    name: "mcp_bridge.connection",
  },
  mcpBridgeResult: {
    method: "POST",
    path: "/api/mcp/bridge/results",
    name: "mcp_bridge.result",
  },
  mcpBridgeClaim: {
    method: "POST",
    path: "/api/mcp/bridge/claims",
    name: "mcp_bridge.claim",
  },
  agentQuestionAnswer: {
    method: "POST",
    path: "/api/mcp/questions/:questionId/answer",
    name: "question.answer",
  },
  agentSessionDismiss: {
    method: "POST",
    path: "/api/mcp/sessions/:sessionId/dismiss",
    name: "agent_session.dismiss",
  },
  agentSessionMarkSeen: {
    method: "POST",
    path: "/api/mcp/seen",
    name: "agent_session.mark_seen",
  },
  pluginOverview: { method: "GET", path: "/api/plugins", name: "plugin.list" },
  pluginManifests: {
    method: "GET",
    path: "/api/plugins/plugins",
    name: "plugin.list",
  },
  pluginSystemToggle: {
    method: "POST",
    path: "/api/plugins/activation",
    name: "plugin_system.toggle",
  },
  unsignedPluginsToggle: {
    method: "POST",
    path: "/api/plugins/unsigned-activation",
    name: "unsigned_plugins.toggle",
  },
  unsignedPluginProcessesToggle: {
    method: "POST",
    path: "/api/plugins/unsigned-processes",
    name: "unsigned_plugins.process_toggle",
  },
  pluginProcessAcceptance: {
    method: "POST",
    path: "/api/plugins/:pluginId/process-acceptance",
    name: "plugin.process_update",
  },
  schemaList: {
    method: "GET",
    path: "/api/project-data-shapes",
    name: "schema.list",
  },
  projectExport: {
    method: "POST",
    path: "/api/project-data-shapes/:pluginId/export",
    name: "project.export",
  },
  projectImport: {
    method: "POST",
    path: "/api/project-data-shapes/:pluginId/import",
    name: "project.import",
  },
  pluginActivate: {
    method: "POST",
    path: "/api/plugins/:pluginId/activation",
    name: "plugin.activate",
  },
  commandBridge: {
    method: "GET",
    path: "/api/process/bridge",
    name: "plugin.process_read",
  },
  commandAnswer: {
    method: "POST",
    path: "/api/process/answer",
    name: "plugin.process_update",
  },
  commandAccessRead: {
    method: "GET",
    path: "/api/plugins/:pluginId/command-access",
    name: "plugin.process_read",
  },
  commandAccessUpdate: {
    method: "POST",
    path: "/api/plugins/:pluginId/command-access",
    name: "plugin.process_update",
  },
  pluginProcessRead: {
    method: "GET",
    path: "/api/plugins/:pluginId/processes",
    name: "plugin.process_read",
  },
  pluginProcessUpdate: {
    method: "POST",
    path: "/api/plugins/:pluginId/processes",
    name: "plugin.process_update",
  },
  pluginRuntimeUpdate: {
    method: "POST",
    path: "/api/plugins/:pluginId/runtime",
    name: "plugin.runtime_update",
  },
  pluginResume: {
    method: "POST",
    path: "/api/plugins/:pluginId/resume",
    name: "plugin.resume",
  },
  sourceStateList: {
    method: "GET",
    path: "/api/backlog/source-statuses",
    name: "source_state.list",
  },
  sourceStateUpdate: {
    method: "POST",
    path: "/api/backlog/source-statuses",
    name: "source_state.update",
  },
  connectionSave: {
    method: "POST",
    path: "/api/plugins/:pluginId/connections",
    name: "connection.save",
  },
  connectionDelete: {
    method: "DELETE",
    path: "/api/plugins/:pluginId/connections/:connectionId",
    name: "connection.delete",
  },
  connectionSecretsRemove: {
    method: "POST",
    path: "/api/plugins/:pluginId/connections/:connectionId/secrets/remove",
    name: "connection.remove_secrets",
  },
  pluginDataRemove: {
    method: "DELETE",
    path: "/api/plugins/:pluginId/data",
    name: "plugin.remove_data",
  },
  vaultRetry: {
    method: "POST",
    path: "/api/vault/retry",
    name: "vault.retry",
  },
  settleStateList: {
    method: "POST",
    path: "/api/plugins/:pluginId/connections/:connectionId/settle-states",
    name: "source_state.list",
  },
  itemTypeDescribe: {
    method: "POST",
    path: "/api/plugins/:pluginId/connections/:connectionId/item-types",
    name: "item_type.describe",
  },
  settleWrite: {
    method: "POST",
    path: "/api/plugins/:pluginId/connections/:connectionId/settle",
    name: "backlog.write_source",
  },
  assigneeSearch: {
    method: "POST",
    path: "/api/plugins/:pluginId/connections/:connectionId/assignees",
    name: "assignee.search",
  },
  descriptionRead: {
    method: "POST",
    path: "/api/plugins/:pluginId/connections/:connectionId/description",
    name: "description.read",
  },
  activityList: {
    method: "POST",
    path: "/api/plugins/:pluginId/connections/:connectionId/activity",
    name: "activity.list",
  },
  itemCreate: {
    method: "POST",
    path: "/api/plugins/:pluginId/connections/:connectionId/items",
    name: "backlog.create_in_source",
  },
  descriptionWrite: {
    method: "POST",
    path: "/api/plugins/:pluginId/connections/:connectionId/description-write",
    name: "description.write",
  },
  backlogSync: {
    method: "POST",
    path: "/api/plugins/:pluginId/connections/:connectionId/sync",
    name: "backlog.sync",
  },
  projectSourceSync: {
    method: "POST",
    path: "/api/plugins/:pluginId/connections/:connectionId/sync-projects",
    name: "project_source.sync",
  },
  timeSyncRound: {
    method: "POST",
    path: "/api/plugins/:pluginId/connections/:connectionId/sync-time-entries",
    name: "time_sync.round",
  },
  codeHost: {
    method: "POST",
    path: "/api/code-hosts/:pluginId/connections/:connectionId/:operation",
    name: { param: "operation", names: CODE_HOST_EVENTS },
  },
  deckOpen: {
    method: "POST",
    path: "/api/deck/:pluginId/connections/:connectionId/open",
    name: "deck.open",
  },
  deckPreload: {
    method: "POST",
    path: "/api/deck/:pluginId/connections/:connectionId/preload",
    name: "deck.preload",
  },
  deckSinceReview: {
    method: "POST",
    path: "/api/deck/:pluginId/connections/:connectionId/since-review",
    name: "deck.since_review",
  },
  // Settings › Storage: Deck's content cache (#781).
  deckStorageGet: {
    method: "GET",
    path: "/api/deck/storage",
    name: "deck.storage_read",
  },
  deckStorageSave: {
    method: "POST",
    path: "/api/deck/storage",
    name: "deck.storage_update",
  },
  deckStorageClear: {
    method: "POST",
    path: "/api/deck/storage/clear",
    name: "deck.storage_clear",
  },
  // The folder of the clone worktrees Deck kept, in the file manager.
  deckStorageOpenKept: {
    method: "POST",
    path: "/api/deck/storage/kept/open",
    name: "deck.storage_open_kept",
  },
  // Ajour's own review clones (#1005): Clear, and their folder.
  deckReviewClonesClear: {
    method: "POST",
    path: "/api/deck/storage/review-clones/clear",
    name: "deck.review_clones_clear",
  },
  deckReviewClonesOpen: {
    method: "POST",
    path: "/api/deck/storage/review-clones/open",
    name: "deck.review_clones_open",
  },
  deckAsk: {
    method: "POST",
    path: "/api/deck/:pluginId/connections/:connectionId/ask",
    name: "deck.ask",
  },
  deckRegroup: {
    method: "POST",
    path: "/api/deck/:pluginId/connections/:connectionId/regroup",
    name: "deck.regroup",
  },
  deckGuide: {
    method: "POST",
    path: "/api/deck/:pluginId/connections/:connectionId/guide",
    name: "deck.guide_read",
  },
  deckGuideRevert: {
    method: "POST",
    path: "/api/deck/:pluginId/connections/:connectionId/guide/revert",
    name: "deck.guide_revert",
  },
  deckChat: {
    method: "POST",
    path: "/api/deck/:pluginId/connections/:connectionId/chat",
    name: "deck.chat",
  },
  deckConsent: {
    method: "POST",
    path: "/api/deck/:pluginId/connections/:connectionId/consent",
    name: "deck.consent",
  },
  deckConsents: {
    method: "GET",
    path: "/api/deck/consents",
    name: "deck.consents",
  },
  deckCloneSuggestions: {
    method: "POST",
    path: "/api/deck/:pluginId/connections/:connectionId/clone/suggestions",
    name: "deck.clone_suggestions",
  },
  deckCloneChoose: {
    method: "POST",
    path: "/api/deck/:pluginId/connections/:connectionId/clone",
    name: "deck.clone_choose",
  },
  deckClones: {
    method: "GET",
    path: "/api/deck/clones",
    name: "deck.clones",
  },
  deckCloneForget: {
    method: "POST",
    path: "/api/deck/clones/forget",
    name: "deck.clone_forget",
  },
  deckConsentRevoke: {
    method: "POST",
    path: "/api/deck/consents/revoke",
    name: "deck.consent_revoke",
  },
  backlogComment: {
    method: "POST",
    path: "/api/backlog-comments/:pluginId/connections/:connectionId/:operation",
    name: { param: "operation", names: COMMENT_EVENTS },
  },
  calendar: {
    method: "POST",
    path: "/api/calendars/:pluginId/connections/:connectionId/:operation",
    name: { param: "operation", names: CALENDAR_EVENTS },
  },
  teamCreate: {
    method: "POST",
    path: "/api/teams/:pluginId/create",
    name: "team.create",
  },
  teamSync: {
    method: "POST",
    path: "/api/teams/:pluginId/connections/:connectionId/sync",
    name: "team.sync",
  },
  backlogImportStage: {
    method: "POST",
    path: "/api/backlog/items",
    name: "backlog_import.stage",
  },
  backlogImportList: {
    method: "GET",
    path: "/api/backlog/imports",
    name: "backlog_import.list",
  },
  backlogImportSelect: {
    method: "POST",
    path: "/api/backlog/imports/selection",
    name: "backlog_import.select",
  },
  backlogImportDismiss: {
    method: "POST",
    path: "/api/backlog/imports/dismiss",
    name: "backlog_import.dismiss",
  },
  backlogImportRestore: {
    method: "POST",
    path: "/api/backlog/imports/restore",
    name: "backlog_import.restore",
  },
  backlogImportCommit: {
    method: "POST",
    path: "/api/backlog/imports/commit-selected",
    name: "backlog_import.commit",
  },
} as const satisfies Record<string, RouteSpec>;

export type RouteId = keyof typeof ROUTES;

type ParamNames<Path extends string> =
  Path extends `${string}:${infer Param}/${infer Rest}`
    ? Param | ParamNames<Rest>
    : Path extends `${string}:${infer Param}`
      ? Param
      : never;

/** A route's parameters, decoded, by the names its pattern gives them. */
export type RouteParams<Id extends RouteId> = {
  readonly [Name in ParamNames<(typeof ROUTES)[Id]["path"]>]: string;
};

/** The name a route's request event takes. */
export type RouteEventName<Id extends RouteId> =
  (typeof ROUTES)[Id]["name"] extends infer Name
    ? Name extends RequestEventName
      ? Name
      : Name extends { names: infer Names }
        ? Names[keyof Names] | "api.request"
        : never
    : never;

/** What a route's handler gets: the exchange, its parameters and its event. */
export interface RouteContext<Id extends RouteId> {
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  /** The caller's browser origin, already allowed, if it sent one. */
  origin: string | undefined;
  params: RouteParams<Id>;
  unit: Unit<AjourCatalog, RouteEventName<Id>>;
  /**
   * Says the response is a stream that lasts until the client closes it,
   * such as the MCP bridge: its client closing it is how it ends.
   */
  stream(): void;
}

/** One handler per route ID: a route without one, or a handler without a route, fails to compile. */
export type RouteHandlers = {
  [Id in RouteId]: (context: RouteContext<Id>) => Promise<void> | void;
};

const COMPILED = Object.entries(ROUTES).map(([id, spec]) => {
  const names: string[] = [];
  const pattern = spec.path.replace(/:([A-Za-z]+)/g, (_, name: string) => {
    names.push(name);
    return "([^/]+)";
  });
  return {
    id: id as RouteId,
    spec: spec as RouteSpec,
    names,
    pattern: new RegExp(`^${pattern}$`),
  };
});

/** A request matched to a route, with its parameters still encoded. */
export interface MatchedRoute {
  id: RouteId;
  path: string;
  /** Undefined when the route names its operations and this one is unknown. */
  name: RequestEventName | undefined;
  rawParams: Record<string, string>;
}

/** The route a method and path reach, in table order, or undefined. */
export function matchRoute(
  method: string | undefined,
  pathname: string,
): MatchedRoute | undefined {
  for (const route of COMPILED) {
    if (route.spec.method !== method) continue;
    const match = route.pattern.exec(pathname);
    if (!match) continue;
    const rawParams: Record<string, string> = {};
    route.names.forEach((name, index) => {
      rawParams[name] = match[index + 1]!;
    });
    const { name } = route.spec;
    return {
      id: route.id,
      path: route.spec.path,
      name:
        typeof name === "string"
          ? name
          : Object.hasOwn(name.names, rawParams[name.param]!)
            ? name.names[rawParams[name.param]!]
            : undefined,
      rawParams,
    };
  }
  return undefined;
}

/** Decodes a route's parameters. Throws a URIError on a malformed one. */
export function decodeParams(
  rawParams: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(rawParams).map(([name, value]) => [
      name,
      decodeURIComponent(value),
    ]),
  );
}

const HTTP_METHODS: ReadonlySet<string> = new Set<HttpMethod>([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
]);

function httpMethod(method: string | undefined): HttpMethod {
  return method && HTTP_METHODS.has(method) ? (method as HttpMethod) : "other";
}

/** A body chunk's size in bytes: a string's in its encoding, or a buffer's. */
function chunkBytes(chunk: unknown, encoding: unknown): number {
  if (typeof chunk === "string") {
    return Buffer.byteLength(
      chunk,
      typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8",
    );
  }
  return chunk instanceof Uint8Array ? chunk.byteLength : 0;
}

/**
 * Counts the body bytes the request receives, as Node's parser pushes them
 * into its stream, so reading the body is untouched and a chunked body is
 * counted too. A request with no stream behind it, such as a test's, is
 * counted from its Content-Length.
 */
function countRequestBytes(request: IncomingMessage): () => number | undefined {
  const push = (request as { push?: IncomingMessage["push"] }).push;
  if (typeof push !== "function") {
    const header = Number(request.headers["content-length"]);
    return () => (Number.isInteger(header) && header >= 0 ? header : undefined);
  }
  let bytes = 0;
  request.push = function (chunk: unknown, encoding?: BufferEncoding) {
    bytes += chunkBytes(chunk, encoding);
    return push.call(this, chunk, encoding);
  };
  return () => bytes;
}

/** Counts the body bytes written to the response, by every writer. */
function countResponseBytes(response: ServerResponse): () => number {
  let bytes = 0;
  const { write, end } = response;
  if (typeof write === "function") {
    response.write = function (this: ServerResponse, ...args: unknown[]) {
      bytes += chunkBytes(args[0], args[1]);
      return (write as (...rest: unknown[]) => boolean).apply(this, args);
    } as ServerResponse["write"];
  }
  if (typeof end === "function") {
    response.end = function (this: ServerResponse, ...args: unknown[]) {
      if (typeof args[0] !== "function") bytes += chunkBytes(args[0], args[1]);
      return (end as (...rest: unknown[]) => ServerResponse).apply(this, args);
    } as ServerResponse["end"];
  }
  return () => bytes;
}

/**
 * Resolves once the response has flushed, or its connection closed: `end()`
 * only starts the flush.
 */
function responseDone(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const socket = request.socket as IncomingMessage["socket"] | undefined;
  if (response.writableFinished || response.destroyed || socket?.destroyed) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const done = () => {
      response.off("finish", done);
      response.off("close", done);
      socket?.off("close", done);
      resolve();
    };
    response.once("finish", done);
    response.once("close", done);
    // A connection Node closed itself, such as on a body it couldn't parse,
    // may never close a response it hadn't started.
    socket?.once("close", done);
  });
}

/**
 * The error Node's HTTP parser closed the request's connection with, as an
 * event holds it: its code, such as `HPE_INVALID_CHUNK_SIZE`, and no
 * message. Undefined when the parser didn't.
 */
function parserError(request: IncomingMessage): Error | undefined {
  const code = (request.socket?.errored as { code?: unknown } | null)?.code;
  // A connection that ends mid-body is the client leaving, not a body the
  // parser refused.
  if (
    typeof code !== "string" ||
    !code.startsWith("HPE_") ||
    code === "HPE_INVALID_EOF_STATE"
  ) {
    return undefined;
  }
  return Object.assign(new Error(""), { code });
}

/** What the seam lends the code that serves a request. */
export interface Exchange {
  /** The response is a stream, which lasts until its client closes it. */
  stream(): void;
  /**
   * Whether `error` is the client hanging up: the connection closed before
   * the response finished, and `error` came from this request's own body
   * stream. Any other error, even after a hang-up and whatever its code, is
   * a failure.
   */
  isHangUp(error: unknown): boolean;
}

/**
 * How a handler that counts outcomes itself, such as MCP's for a batch,
 * ends the request: the seam ends it once, after the status and the sizes.
 */
export interface Settlement {
  outcome: Outcome;
  reason?: string;
}

/**
 * The request seam: one `request` event per HTTP request. It opens before
 * any check, as `api.request`, a child of the caller's span when the request
 * carries a `traceparent`, and `serve` renames it once it knows the route.
 * It ends once `serve` settles and the response has flushed or closed, so a
 * stream such as the MCP bridge ends when it closes. A response whose client
 * left before it flushed, other than a stream, is `cancelled` with
 * `client_closed`, without a status or bytes nobody received. An outcome
 * `serve` didn't record, or a `noop` it recorded, follows the status: a 4xx
 * is `refused`, a 5xx an `error`.
 */
export async function serveWithEvent(
  events: ApiEvents,
  request: IncomingMessage,
  response: ServerResponse,
  options: {
    trigger: "system" | "agent";
    origin: "app" | "none" | "refused";
    /** Whether the API's stop closed this request's connection. */
    cutOff?: () => boolean;
  },
  serve: (
    unit: Unit<AjourCatalog, "api.request">,
    exchange: Exchange,
  ) => Promise<Settlement | void>,
): Promise<void> {
  const traceparent = request.headers.traceparent;
  const unit = events.start("api.request", {
    kind: "request",
    trigger: options.trigger,
    ...(typeof traceparent === "string" ? { parent: traceparent } : {}),
  });
  const requestBytes = countRequestBytes(request);
  const responseBytes = countResponseBytes(response);
  unit.set({
    http: { method: httpMethod(request.method), origin: options.origin },
  });
  let settlement: Settlement | void = undefined;
  let streaming = false;
  // The connection closed before the response finished: the client hung up,
  // the API's stop cut it off, or Node refused a body it couldn't parse.
  let hungUp = false;
  const noteClose = () => {
    if (!response.writableFinished) hungUp = true;
  };
  response.once?.("close", noteClose);
  const exchange: Exchange = {
    stream: () => {
      streaming = true;
    },
    isHangUp: (error) =>
      error instanceof RequestBodyInterrupted &&
      (hungUp || request.socket?.destroyed === true),
  };
  try {
    settlement = await unit.enter(() => serve(unit, exchange));
  } catch (error) {
    if (!exchange.isHangUp(error)) unit.fail(withoutContent(error));
  }
  await responseDone(request, response);
  const received = requestBytes();
  // A late end() can set writableFinished after close. Keep the earlier
  // hang-up: no status or bytes reached that client.
  const delivered = (!hungUp && response.writableFinished) || streaming;
  const status = response.statusCode;
  // A response whose client left before it reached it, while the body still
  // arrived or the work still ran, delivered no status or bytes.
  unit.set({
    http: {
      ...(received !== undefined ? { request_bytes: received } : {}),
      ...(delivered
        ? { status_code: status, response_bytes: responseBytes() }
        : {}),
    },
  });
  // An outcome the route recorded, such as a plugin's timeout, stands. A
  // quiet noop (`unit.quiet()`) is no failure: the client leaving or an
  // error status still decides how the request ended, and it is then written.
  if (settlement) {
    unit.end(
      settlement.outcome,
      settlement.reason as Parameters<typeof unit.end>[1],
    );
  } else if (unit.outcome === undefined || unit.outcome === "noop") {
    if (!delivered) {
      const parseError = parserError(request);
      if (parseError) {
        // Node answered a body it couldn't parse with its own 400, and
        // closed the connection: the server refused it.
        unit.fail(parseError).end("refused", "invalid_request");
      } else {
        unit.end(
          "cancelled",
          options.cutOff?.() ? "stopping" : "client_closed",
        );
      }
    } else if (status >= 500) unit.end("error");
    else if (status >= 400) unit.end("refused");
  }
  unit.end();
}
