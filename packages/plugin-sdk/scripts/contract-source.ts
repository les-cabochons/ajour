/*
 * The contract types the SDK publishes, as aliases of Ajour's shared schemas.
 * `generate-contract.mjs` expands each alias into a plain type in
 * `lib/contract.ts`, so the published package needs neither zod nor
 * `@ajour/shared`. A plugin writes what Ajour reads, the schema's input, and
 * receives what Ajour sends, the schema's output.
 */
import type {
  pluginApi4ConnectionSchema,
  pluginApi4FieldSchema,
  pluginApi4ManifestSchema,
  pluginAuthSchema,
  pluginDerivedHostSchema,
  pluginEndpointSchema,
  pluginHttpMethodSchema,
  pluginNetworkSchema,
  pluginProcessesSchema,
  declaredCommandSchema,
} from "../../shared/plugin-api-4.ts";
import type { backlogSpecTreesSchema } from "../../shared/process-profiles.ts";
import type {
  backlogItemTypesRequestSchema,
  backlogItemTypesResultSchema,
  backlogPluginSyncResultSchema,
  backlogReadDescriptionRequestSchema,
  backlogReadDescriptionResultSchema,
  backlogSettleStatesRequestSchema,
  backlogSettleStatesResultSchema,
  backlogSettleWriteRequestSchema,
  backlogSettleWriteResultSchema,
  backlogSearchAssigneesRequestSchema,
  backlogSearchAssigneesResultSchema,
  backlogSyncWorkItemSchema,
  backlogWriteDescriptionRequestSchema,
  backlogWriteDescriptionResultSchema,
  pluginValidationContextSchema,
  pluginValidationResultSchema,
} from "../../shared/plugins.ts";
import type { codeHostOperations } from "../../shared/code-host.ts";
import type { calendarOperations } from "../../shared/calendar.ts";
import type { backlogCommentOperations } from "../../shared/backlog-comments.ts";
import type {
  backlogItemActivityRequestSchema,
  backlogItemActivityResultSchema,
} from "../../shared/backlog-activity.ts";
import type {
  backlogCreateItemRequestSchema,
  backlogCreateItemResultSchema,
} from "../../shared/backlog-create.ts";
import type {
  projectDataShapeExportProjectSchema,
  projectDataShapeExportResponseSchema,
  projectDataShapeImportResponseSchema,
  projectDataShapeSheetSchema,
} from "../../shared/project-data-shapes.ts";
import type {
  projectSourceBudgetSchema,
  projectSourceProjectSchema,
  projectSourceSnapshotSchema,
  projectSourceSyncRequestSchema,
  projectSourceSyncResultSchema,
  projectSourceTaskSchema,
} from "../../shared/project-source.ts";
import type {
  timeSyncAnswerSchema,
  timeSyncChangeResultSchema,
  timeSyncChangeSchema,
  timeSyncEntryValuesSchema,
  timeSyncRemoteEntrySchema,
  timeSyncRequestSchema,
  timeSyncResultSchema,
  timeSyncUnchangedResultSchema,
} from "../../shared/time-sync.ts";

type Input<Schema extends { _input: unknown }> = Schema["_input"];
type Output<Schema extends { _output: unknown }> = Schema["_output"];
type Operations<
  Table extends Record<
    string,
    { request: { _output: unknown }; result: { _input: unknown } }
  >,
> = {
  [Name in keyof Table]: {
    request: Output<Table[Name]["request"]>;
    result: Input<Table[Name]["result"]>;
  };
};

/** The `plugin.json` of a plugin API 4 package, as you write it. */
export type PluginManifest = Input<typeof pluginApi4ManifestSchema>;
/** A connection field or agent task setting. Secret fields never reach the plugin. */
export type PluginField = Input<typeof pluginApi4FieldSchema>;
/** How Ajour's broker attaches the connection's credential. */
export type PluginAuth = Input<typeof pluginAuthSchema>;
/** What the plugin reaches through `ajour.http` and `ajour.publicFetch`. */
export type PluginNetwork = Input<typeof pluginNetworkSchema>;
/** Commands and app schemes declared in the manifest. No process executes at declaration time. */
export type PluginProcesses = Input<typeof pluginProcessesSchema>;
/** Parsed command, with typed slots and conditional groups, for host integrations. */
export type DeclaredCommand = Output<typeof declaredCommandSchema>;
/** A host derived from the base address, such as `api.{host}`. */
export type PluginDerivedHost = Input<typeof pluginDerivedHostSchema>;
/** A method and path pattern: `*` matches one segment, `**` the rest. */
export type PluginEndpoint = Input<typeof pluginEndpointSchema>;
export type PluginHttpMethod = Output<typeof pluginHttpMethodSchema>;

/** The connection each operation receives, without its secret fields. */
export type PluginConnection = Output<typeof pluginApi4ConnectionSchema>;
export type ValidationContext = Output<typeof pluginValidationContextSchema>;
export type ValidationResult = Input<typeof pluginValidationResultSchema>;

export type BacklogSyncWorkItem = Output<typeof backlogSyncWorkItemSchema>;
export type BacklogSyncResult = Input<typeof backlogPluginSyncResultSchema>;
/** The spec rules a full sync receives as `syncOptions.specTrees` (#1076). */
export type BacklogSpecTrees = Output<typeof backlogSpecTreesSchema>;
export type SettleStatesRequest = Output<
  typeof backlogSettleStatesRequestSchema
>;
export type SettleStatesResult = Input<typeof backlogSettleStatesResultSchema>;
export type SettleWriteRequest = Output<typeof backlogSettleWriteRequestSchema>;
export type SettleWriteResult = Input<typeof backlogSettleWriteResultSchema>;
/** Needs `connector.assign`. Ids are your own: the ones `writeSettle` takes. */
export type SearchAssigneesRequest = Output<
  typeof backlogSearchAssigneesRequestSchema
>;
export type SearchAssigneesResult = Input<
  typeof backlogSearchAssigneesResultSchema
>;
export type ReadDescriptionRequest = Output<
  typeof backlogReadDescriptionRequestSchema
>;
export type ReadDescriptionResult = Input<
  typeof backlogReadDescriptionResultSchema
>;
export type WriteDescriptionRequest = Output<
  typeof backlogWriteDescriptionRequestSchema
>;
export type WriteDescriptionResult = Input<
  typeof backlogWriteDescriptionResultSchema
>;
/** Needs `connector.itemTypes`. A request type without `sourceId` has no synced item yet. */
export type DescribeItemTypesRequest = Output<
  typeof backlogItemTypesRequestSchema
>;
export type DescribeItemTypesResult = Input<
  typeof backlogItemTypesResultSchema
>;
/** Needs `connector.activity`. Answer the newest changes first. */
export type ItemActivityRequest = Output<
  typeof backlogItemActivityRequestSchema
>;
export type ItemActivityResult = Input<typeof backlogItemActivityResultSchema>;
/**
 * Needs `connector.createItem` and a connection access choice listing
 * `createItem`. Throw when nothing was created; once the item exists, answer
 * its `sourceId` and name each later step that failed in `missing`. When the
 * create may have happened but no answer confirmed it, throw an error with
 * `mayHaveStarted: true`, so Ajour tells the agent to look first. `area`
 * and `iteration` come only to a plugin that declares
 * `connector.createItem.areaAndIteration`.
 */
export type CreateItemRequest = Output<typeof backlogCreateItemRequestSchema>;
export type CreateItemResult = Input<typeof backlogCreateItemResultSchema>;

/** Each code host operation's request and result, by the function name it exports. */
export type CodeHostOperations = Operations<typeof codeHostOperations>;
/** Each calendar operation's request and result, by the function name it exports. */
export type CalendarOperations = Operations<typeof calendarOperations>;
/** Each backlog comment operation's request and result, by the function name it exports. */
export type BacklogCommentOperations = Operations<
  typeof backlogCommentOperations
>;

/** A project as `exportProjects` receives it. */
export type DataShapeExportProject = Output<
  typeof projectDataShapeExportProjectSchema
>;
export type DataShapeExportResult = Input<
  typeof projectDataShapeExportResponseSchema
>;
/** A sheet of the imported file, as `importProjects` receives it. */
export type DataShapeSheet = Output<typeof projectDataShapeSheetSchema>;
export type DataShapeImportResult = Input<
  typeof projectDataShapeImportResponseSchema
>;

/**
 * What `syncProjects` receives: the cursor Ajour kept from the last sync,
 * absent on the first, and what started the sync. `manual` is a sync the user
 * asked for, such as Sync now: a plugin that answers from a cache should read
 * the source. `auto` is the scheduler's. Older Ajour versions send no trigger.
 */
export type ProjectSourceSyncRequest = Output<
  typeof projectSourceSyncRequestSchema
>;
/** What `syncProjects` answers: the snapshot and the next cursor, or that nothing changed. */
export type ProjectSourceSyncResult = Input<
  typeof projectSourceSyncResultSchema
>;
/** The user's projects, tasks and budgets as the source knows them, as of `asOf`. */
export type ProjectSourceSnapshot = Input<typeof projectSourceSnapshotSchema>;
export type ProjectSourceProject = Input<typeof projectSourceProjectSchema>;
export type ProjectSourceTask = Input<typeof projectSourceTaskSchema>;
/** A project's budget. The source writes every figure; `remaining` may be negative. */
export type ProjectSourceBudget = Input<typeof projectSourceBudgetSchema>;

/**
 * What `syncTimeEntries` receives: the window to list, as local dates in the
 * user's time zone, at most 20 changes to apply first, in order, and the
 * cursor of your last answer, when Ajour holds one. An older Ajour sends
 * no cursor.
 */
export type TimeSyncRequest = Output<typeof timeSyncRequestSchema>;
/**
 * One change: an entry to create or update, or one to delete. Send its
 * `syncKey` as your client reference, so a retry never duplicates. `agreed`
 * holds the values both sides last agreed on, when there are some.
 */
export type TimeSyncChange = Output<typeof timeSyncChangeSchema>;
/**
 * An entry's values: its day, whole minutes, whether it runs and since when
 * its count started, its project and its task. With `timeSync: { notes:
 * true }`, also its `note`, at most 4,000 characters, when the user turned
 * Send notes on: absent means keep the description there, empty means
 * clear it.
 */
export type TimeSyncEntryValues = Output<typeof timeSyncEntryValuesSchema>;
/** What `syncTimeEntries` answers: the full answer, or unchanged to a check round. */
export type TimeSyncAnswer = Input<typeof timeSyncAnswerSchema>;
/**
 * The full answer: one result per change, the remote entries in the window,
 * and, when your system keeps a change marker, the cursor Ajour sends back
 * in its next check round. Without a cursor, every round lists.
 */
export type TimeSyncResult = Input<typeof timeSyncResultSchema>;
/**
 * The answer to a check round, a request with a cursor and no changes, when
 * nothing changed in your system since that cursor: the cursor for the next
 * check, without listing. Ajour refuses it to any other request.
 */
export type TimeSyncUnchangedResult = Input<
  typeof timeSyncUnchangedResultSchema
>;
/**
 * How one change went: `synced` with the entry as stored (none for a
 * delete), `refused` for good with a sentence the user reads, or `failed`
 * with a sentence, to retry next round.
 */
export type TimeSyncChangeResult = Input<typeof timeSyncChangeResultSchema>;
/**
 * An entry as your system stores it, with `clientRef` when Ajour created it.
 * With `timeSync: { notes: true }`, answer its description as `note` on
 * every entry.
 */
export type TimeSyncRemoteEntry = Input<typeof timeSyncRemoteEntrySchema>;

export type StartHandoffRequest =
  import("../../shared/handoffs.ts").StartHandoffRequest;
export type StartHandoffResult =
  import("../../shared/handoffs.ts").StartHandoffResult;
export type ReadHandoffStatesRequest =
  import("../../shared/handoffs.ts").ReadHandoffStatesRequest;
export type ReadHandoffStatesResult =
  import("../../shared/handoffs.ts").ReadHandoffStatesResult;
export type DetectToolsResult =
  import("../../shared/handoffs.ts").DetectToolsResult;
export type ListThreadsRequest =
  import("../../shared/handoffs.ts").ListThreadsRequest;
export type ListThreadsResult =
  import("../../shared/handoffs.ts").ListThreadsResult;
export type CloseThreadRequest =
  import("../../shared/handoffs.ts").CloseThreadRequest;
export type CloseThreadResult =
  import("../../shared/handoffs.ts").CloseThreadResult;
