import {
  handoffTemplatesSchema,
  type HandoffTemplates,
} from "@ajour/shared/handoff-templates";
import { z } from "zod";
import {
  detectToolsResultSchema,
  handoffRecordSchema,
  handoffStartAnswerSchema,
  handoffRefreshResultSchema,
  worktreeCleanUpAnswerSchema,
  worktreeDeleteAnswerSchema,
  worktreeForgetAnswerSchema,
  handoffsSnapshotSchema,
  handoffEnabledToolsSchema,
  handoffToolConnectionsSchema,
  handoffToolSwitchSchema,
  type DeckReviewHandoffStart,
  type ReviewBotResult,
  type HandoffStartRoute,
  type HandoffToolConnections,
} from "@ajour/shared/handoffs";
import {
  handoffThreadsResultSchema,
  type HandoffAdoptRoute,
  type HandoffThreadDismissal,
} from "@ajour/shared/handoff-threads";

import {
  commandAccessSchema,
  type CommandMode,
} from "@ajour/shared/command-modes";
import { repositoryFoldersSchema } from "@ajour/shared/repository-folders";
import {
  scheduledTaskSchema,
  type ScheduledRunClaim,
  type ScheduledRunEnd,
  type ScheduledTaskInput,
  type ScheduledTaskUpdate,
} from "@ajour/shared/scheduled-tasks";
import {
  itemWorktreesRouteSchema,
  repositoryBranchesSchema,
  listedWorktreesSchema,
  projectStartInSchema,
  projectStartInUpdateSchema,
  worktreeDeletePreviewSchema,
  worktreeDeleteRouteSchema,
  worktreeOpenRouteSchema,
  worktreeCleanUpRouteSchema,
  worktreeSettingsSchema,
  worktreeSettingsUpdateSchema,
  worktreeStatusRouteSchema,
  worktreesSchema,
  type WorktreeCleanUpRequest,
  type WorktreeOpenIn,
  type WorktreeSettingsUpdate,
  type WorktreeStartIn,
  type WorktreeStatusRequest,
} from "@ajour/shared/worktrees";
import {
  startBacklogSync,
  setBacklogSyncAvailability,
} from "@/lib/backlog-sync-status";
import {
  backlogSourceStatusListResponseSchema,
  backlogSourceStatusUpsertRequestSchema,
  backlogSourceStatusUpsertResponseSchema,
  pluginConnectionSaveResponseSchema,
  pluginConnectionSaveRequestSchema,
  pluginActivationUpdateSchema,
  pluginRuntimeSettingsUpdateSchema,
  pluginSystemActivationUpdateSchema,
  type PluginRuntimeSettingsUpdate,
  unsignedPluginsActivationUpdateSchema,
  pluginInstallResponseSchema,
  pluginUninstallResponseSchema,
  backlogItemTypesRequestSchema,
  backlogItemTypesResultSchema,
  backlogSettleStatesRequestSchema,
  backlogSettleStatesResultSchema,
  backlogSettleWriteRequestSchema,
  backlogSettleWriteResultSchema,
  backlogSearchAssigneesRequestSchema,
  backlogSearchAssigneesResultSchema,
  backlogReadDescriptionRequestSchema,
  backlogReadDescriptionResultSchema,
  backlogWriteDescriptionRequestSchema,
  backlogWriteDescriptionResultSchema,
  backlogSyncRequestSchema,
  backlogSyncResultSchema,
  projectSourceSyncRouteRequestSchema,
  projectSourceSyncRouteResponseSchema,
  type ProjectSourceSyncRouteRequest,
  type ProjectSourceSyncRouteResponse,
  timeSyncRequestSchema,
  timeSyncRouteResponseSchema,
  type TimeSyncRequest,
  type TimeSyncRouteResponse,
  type BacklogItemTypesRequest,
  type BacklogSettleWriteRequest,
  type BacklogWriteDescriptionRequest,
  type BacklogSyncRequest,
  backlogImportCommitResponseSchema,
  backlogImportDismissRequestSchema,
  backlogImportDismissResponseSchema,
  backlogImportListResponseSchema,
  backlogImportRestoreRequestSchema,
  backlogImportRestoreResponseSchema,
  backlogImportSelectionResponseSchema,
  backlogImportSelectionUpdateSchema,
  pluginsOverviewSchema,
  type BacklogSourceStatusInput,
  type PluginConnectionSaveResponse,
  type PluginFieldValues,
  type BacklogImportCandidate,
  type PluginInstallResponse,
  type BacklogSyncRequestWorkItem,
  type BacklogSyncRequestEstimateFieldState,
  type PluginsOverview,
  type BacklogSyncResult,
} from "@ajour/shared";
import { newDescriptionConflicts } from "@/domain/backlog/description-sync";
import { agentCreatedOf } from "@/domain/backlog/agent-created-items";
import {
  processConnectionsOf,
  readProcess,
  type ProcessReading,
  specTreeScopeOf,
  type ProcessSettings,
} from "@/domain/backlog/process-profiles";
import type { LocalWorkItemEstimateFieldState } from "@/domain/local-state";
import { announceDescriptionConflicts } from "@/lib/sync-conflict-events";
import {
  catalogPluginDownloadOutcomeSchema,
  pluginSourceInspectionSchema,
  pluginCatalogResponseSchema,
  pluginCatalogSettingsSchema,
} from "@ajour/shared";
import type { PluginCatalogSettings } from "@ajour/shared";
import {
  projectDataShapeExportRequestSchema,
  projectDataShapeExportResponseSchema,
  projectDataShapeImportRequestSchema,
  projectDataShapeImportResponseSchema,
  projectDataShapeListResponseSchema,
  type ProjectDataShapeExportProject,
  type ProjectDataShapeSheet,
} from "@ajour/shared";
import {
  agentsSnapshotSchema,
  bridgeClaimResponseSchema,
  mcpBridgeResultAckSchema,
  mcpClientCreateResponseSchema,
  mcpSettingsSchema,
  type BridgeClaimRequest,
  type BridgeToolResult,
} from "@ajour/shared/agent-tools";
import {
  agentRunnerOverviewSchema,
  agentRunSchema,
  agentTurnSchema,
  type AgentCliId,
  type AgentRunnerSettings,
  type PluginTaskRunRequest,
  type TimesheetChatRequest,
} from "@ajour/shared/agent-runs";
import {
  APP_API_CLIENT,
  catalog,
  type AjourCatalog,
  type ClientEventName,
} from "@ajour/wide-events/catalog.ts";
import type { Trigger, Unit } from "@ajour/wide-events";
import {
  recordSyncedSourceItems,
  removeConnectionSourceItems,
} from "@/lib/source-items";
import { localStore, startStoreCommandFor } from "@/lib/local-store";
import { traceCarrier, wideEvents } from "@/lib/wide-events";
import { describeConnectionDelete } from "@/lib/store-command-fields";
import {
  calendarListEventsResultSchema,
  type CalendarListEventsRequest,
  backlogItemActivityRequestSchema,
  backlogItemActivityResultSchema,
  type BacklogItemActivityRequest,
  backlogCreateItemRequestSchema,
  backlogCreateItemResultSchema,
  type BacklogCreateItemRequest,
  backlogListItemCommentsResultSchema,
  type BacklogListItemCommentsRequest,
  type BacklogListItemCommentsResult,
  backlogPostItemCommentResultSchema,
  type BacklogPostItemCommentRequest,
  type BacklogPostItemCommentResult,
  backlogEditItemCommentResultSchema,
  type BacklogEditItemCommentRequest,
  type BacklogEditItemCommentResult,
  backlogDeleteItemCommentResultSchema,
  type BacklogDeleteItemCommentRequest,
  backlogSetItemCommentReactionResultSchema,
  type BacklogSetItemCommentReactionRequest,
  type BacklogSetItemCommentReactionResult,
  backlogSearchItemPeopleResultSchema,
  type BacklogSearchItemPeopleRequest,
  type BacklogSearchItemPeopleResult,
  teamCreateResultSchema,
  teamSyncResultSchema,
  type TeamCreateResult,
  type TeamCreateRouteRequest,
  type TeamSyncRequest,
  type TeamSyncResult,
  type CalendarListEventsResult,
} from "@ajour/shared";
import {
  codeHostChecksResultSchema,
  codeHostMergeResultSchema,
  codeHostPostCommentResultSchema,
  codeHostUpdatePullRequestResultSchema,
  type CodeHostMergeRequest,
  type CodeHostUpdatePullRequestRequest,
  codeHostConversationResultSchema,
  codeHostDeleteCommentResultSchema,
  codeHostResolveThreadResultSchema,
  codeHostSetFileViewedResultSchema,
  codeHostSubmitReviewResultSchema,
  type CodeHostPostCommentRequest,
  type CodeHostReplyRequest,
  type CodeHostDeleteCommentRequest,
  type CodeHostResolveThreadRequest,
  type CodeHostSetFileViewedRequest,
  type CodeHostSubmitReviewRequest,
  codeHostSyncResultSchema,
  codeHostVersionsResultSchema,
  isCapabilityActive,
  type CodeHostSyncResult,
  type SwitchableCapability,
} from "@ajour/shared";
import {
  deckAskResponseSchema,
  deckChatResponseSchema,
  deckCacheSettingsUpdateSchema,
  deckCacheStorageSchema,
  deckCloneSchema,
  deckClonesSchema,
  deckCloneSuggestionsSchema,
  deckConsentsSchema,
  deckGuideResponseSchema,
  deckOpenedPullRequestSchema,
  deckRegroupResponseSchema,
  deckPreloadResultSchema,
  deckReviewFactsSchema,
  deckReviewGuardRequestSchema,
  deckReviewGuardResultSchema,
  deckReviewHeadSchema,
  deckSinceReviewSchema,
  type DeckAskRequest,
  type DeckChatRequest,
  type DeckCloneSource,
  type DeckConsentCovers,
  type DeckConsentRevokeRequest,
  type DeckGuideRequest,
  type DeckOpenRequest,
  type DeckRegroupRequest,
  type DeckReviewFactsRequest,
  type DeckSinceReviewRequest,
} from "@ajour/shared/deck";
import {
  findRetainedConnection,
  selectPullRequestsToPreload,
  trackedPullRequestRefs,
} from "@/domain/pull-requests/pull-request-lifecycle";

const pullRequestSyncs = new Map<string, Promise<CodeHostSyncResult>>();
const connectionGenerations = new Map<string, number>();
const connectionKey = (pluginId: string, connectionId: string) =>
  JSON.stringify([pluginId, connectionId]);

/**
 * Counts the saves and deletes of a connection made in this window, so a
 * sync can tell that its answer is for a connection that changed meanwhile.
 */
export function connectionGeneration(pluginId: string, connectionId: string) {
  return connectionGenerations.get(connectionKey(pluginId, connectionId)) ?? 0;
}

/**
 * Each connection's backlog syncs in the order they started (#1073): each
 * sync takes the next number as it starts, and `fullApplied` is the highest
 * number of a full sync whose answer was applied. A check's answer that
 * lands after a full sync started after it is older than what the store
 * holds: it could bring back an item that full sync found gone, so it is
 * dropped.
 */
const backlogSyncOrder = new Map<
  string,
  { started: number; fullApplied: number }
>();

const deckPath = (pluginId: string, connectionId: string, route: string) =>
  `/api/deck/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/${route}`;

/**
 * Asks about a pull request in Deck (#791): the cached answer at once, or
 * the turn whose `agent-turn` events stream it. A repository the user hasn't
 * allowed yet answers 409 with `reason: "needs_consent"` and the agent.
 */
export function askDeck(
  pluginId: string,
  connectionId: string,
  ask: DeckAskRequest,
  /** Stops the ask before its turn starts, as while the clone is fetched. */
  signal?: AbortSignal,
) {
  return appApiRequest(
    "askDeck",
    deckPath(pluginId, connectionId, "ask"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(ask),
      ...(signal ? { signal } : {}),
    },
    deckAskResponseSchema,
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/**
 * Regroups a pull request's guide in Deck (#794): the `deck.guide` turn
 * whose agent hands the guide back. A repository the user hasn't allowed
 * yet answers 409 with `reason: "needs_consent"`, as an ask does.
 */
export function regroupDeckGuide(
  pluginId: string,
  connectionId: string,
  regroup: DeckRegroupRequest,
) {
  return appApiRequest(
    "regroupDeckGuide",
    deckPath(pluginId, connectionId, "regroup"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(regroup),
    },
    deckRegroupResponseSchema,
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/** The guide Deck shows for a pull request at one head, read again after a regroup. */
export function readDeckGuide(
  pluginId: string,
  connectionId: string,
  request: DeckGuideRequest,
) {
  return appApiRequest(
    "readDeckGuide",
    deckPath(pluginId, connectionId, "guide"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    },
    deckGuideResponseSchema,
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/** Goes back to the guide built from the code: the agent's is dropped. */
export function revertDeckGuide(
  pluginId: string,
  connectionId: string,
  request: DeckGuideRequest,
) {
  return appApiRequest(
    "revertDeckGuide",
    deckPath(pluginId, connectionId, "guide/revert"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    },
    deckGuideResponseSchema,
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/**
 * Sends a message of Deck's chat (#796): its `deck.chat` turn, whose
 * `agent-turn` events stream the reply and the action line of each write
 * it makes. A repository the user hasn't allowed yet answers 409 with
 * `reason: "needs_consent"` and the agent, as an ask does.
 */
export function chatDeck(
  pluginId: string,
  connectionId: string,
  message: DeckChatRequest,
  /** Stops the message before its turn starts, as while the clone is fetched. */
  signal?: AbortSignal,
) {
  return appApiRequest(
    "chatDeck",
    deckPath(pluginId, connectionId, "chat"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(message),
      ...(signal ? { signal } : {}),
    },
    deckChatResponseSchema,
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/**
 * Allows Deck's asks about a repository's pull requests with `cli`, the
 * agent the consent dialog named, for what `covers` says it listed.
 * Refused when Settings › Agents picks another one now.
 */
export function grantDeckConsent(
  pluginId: string,
  connectionId: string,
  repository: string,
  cli: AgentCliId,
  covers: DeckConsentCovers,
) {
  return appApiRequest(
    "grantDeckConsent",
    deckPath(pluginId, connectionId, "consent"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repository, cli, covers }),
    },
    deckConsentsSchema,
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/** The repositories the user allowed Deck's asks for, for Settings › Agents. */
export function getDeckConsents() {
  return appApiRequest(
    "getDeckConsents",
    "/api/deck/consents",
    undefined,
    deckConsentsSchema,
  );
}

/** Takes a repository's consent back: its next ask asks again. */
export function revokeDeckConsent(repository: DeckConsentRevokeRequest) {
  return appApiRequest(
    "revokeDeckConsent",
    "/api/deck/consents/revoke",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(repository),
    },
    deckConsentsSchema,
  );
}

/**
 * The repository's clone, when the user chose one, and the repository
 * folders Ajour already knows whose remotes name it (#795).
 */
export function getDeckCloneSuggestions(
  pluginId: string,
  connectionId: string,
  repository: string,
  clone: DeckCloneSource,
) {
  return appApiRequest(
    "getDeckCloneSuggestions",
    deckPath(pluginId, connectionId, "clone/suggestions"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repository, clone }),
    },
    deckCloneSuggestionsSchema,
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/**
 * Chooses a suggested folder as the repository's clone. A folder that isn't
 * a clone of it answers 400 with the reason, for the picker.
 */
export function chooseDeckCloneFolder(
  pluginId: string,
  connectionId: string,
  repository: string,
  clone: DeckCloneSource,
  folderId: string,
) {
  return appApiRequest(
    "chooseDeckCloneFolder",
    deckPath(pluginId, connectionId, "clone"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repository, clone, folderId }),
    },
    z.object({ clone: deckCloneSchema }),
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/** The clones the user chose, for Settings › Agents. */
export function getDeckClones() {
  return appApiRequest(
    "getDeckClones",
    "/api/deck/clones",
    undefined,
    deckClonesSchema,
  );
}

/** Forgets a repository's clone: its asks read the pull request alone. */
export function forgetDeckClone(repository: DeckConsentRevokeRequest) {
  return appApiRequest(
    "forgetDeckClone",
    "/api/deck/clones/forget",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(repository),
    },
    deckClonesSchema,
  );
}

/** What the review policy reads of a pull request at a head (#986). */
export function readDeckReviewFacts(request: DeckReviewFactsRequest) {
  return appApiRequest(
    "readDeckReviewFacts",
    "/api/deck/review-facts",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    },
    deckReviewFactsSchema,
  );
}

/** What the review bot sent, or why it didn't, for its run (#988). */
export function reportReviewBotResult(
  handoffId: string,
  result: Omit<ReviewBotResult, "at">,
) {
  return appApiRequest(
    "reportReviewBotResult",
    `/api/deck/review-handoffs/${encodeURIComponent(handoffId)}/result`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(result),
    },
    handoffRecordSchema,
  );
}

/** The guard's check of what a review bot wrote, before it is sent. */
export function guardBotReview(
  request: z.infer<typeof deckReviewGuardRequestSchema>,
) {
  return appApiRequest(
    "guardBotReview",
    "/api/deck/review-guard",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    },
    deckReviewGuardResultSchema,
  );
}

/** The pull request's head as the code host has it now (#988). */
export function readDeckReviewHead(pullRequest: string) {
  return appApiRequest(
    "readDeckReviewHead",
    "/api/deck/review-head",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pullRequest }),
    },
    deckReviewHeadSchema,
  );
}

/** Hands a pull request to a handoff tool for a review (#984). */
export function startReviewHandoff(request: DeckReviewHandoffStart) {
  return appApiRequest(
    "startReviewHandoff",
    "/api/deck/review-handoffs",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    },
    handoffRecordSchema,
  );
}

/** Stops an agent turn that waits or runs, such as an ask's. */
export function cancelAgentTurn(turnId: string) {
  return appApiRequest(
    "cancelAgentTurn",
    `/api/agent-turns/${encodeURIComponent(turnId)}/cancel`,
    { method: "POST", body: "{}" },
    z.object({ cancelled: z.literal(true) }),
  );
}

/**
 * Whether the local API still has a turn going for the timesheet chat: the
 * authority on a scheduled run whose end the window may have missed.
 */
export function chatTurnGoing(chat: string) {
  return appApiRequest(
    "chatTurnGoing",
    `/api/agent-chats/${encodeURIComponent(chat)}/turn`,
    undefined,
    z.object({ going: z.boolean() }),
  ).then((answer) => answer.going);
}

/**
 * Whether the agent is free for the scheduled run's chat now (#1025): no
 * turn runs or waits, and no agent task holds it. A run that reads a
 * desktop app asks before capturing; the start's admission still decides.
 */
export function agentFreeForScheduledRun(chat: string) {
  return appApiRequest(
    "agentFreeForScheduledRun",
    `/api/agent-chats/${encodeURIComponent(chat)}/turn`,
    undefined,
    z.object({ free: z.boolean() }),
  ).then((answer) => answer.free);
}

/**
 * Opens a pull request in Deck: its diff from the merge base to the head,
 * which the local API builds from both versions of each changed file, and
 * its guide, built from the code by Review Deck's pipeline. The answer
 * comes once the diff is written (#1008): a guide still being built comes
 * back as `guidePending`, for `readDeckGuide`.
 */
export function openDeckPullRequest(
  pluginId: string,
  connectionId: string,
  pullRequest: DeckOpenRequest,
) {
  return appApiRequest(
    "openDeckPullRequest",
    `/api/deck/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/open`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...pullRequest, guideLater: true }),
    },
    deckOpenedPullRequestSchema,
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/** A code host operation's address in the local API. */
const codeHostPath = (
  pluginId: string,
  connectionId: string,
  operation: string,
) =>
  `/api/code-hosts/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/${operation}`;

/**
 * A pull request's conversation for Deck's review page: its description,
 * timeline and review threads. A plugin without the operation answers 404
 * with the reason `not_supported`.
 */
export function readPullRequestConversation(
  pluginId: string,
  connectionId: string,
  pullRequest: DeckOpenRequest,
) {
  return appApiRequest(
    "readPullRequestConversation",
    codeHostPath(pluginId, connectionId, "getPullRequestConversation"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pullRequest),
    },
    codeHostConversationResultSchema,
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/**
 * A pull request's versions, each push or iteration with its commits, for
 * Deck's versions bar. A plugin without the operation answers 404 with the
 * reason `not_supported`.
 */
export function readPullRequestVersions(
  pluginId: string,
  connectionId: string,
  pullRequest: DeckOpenRequest,
) {
  return appApiRequest(
    "readPullRequestVersions",
    codeHostPath(pluginId, connectionId, "getPullRequestVersions"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repository: pullRequest.repository,
        number: pullRequest.number,
      }),
    },
    codeHostVersionsResultSchema,
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/**
 * Which hunks of the pull request Deck shows at `head` changed since the
 * version the user reviewed, each with the version it last changed in.
 */
export function readDeckSinceReview(
  pluginId: string,
  connectionId: string,
  request: DeckSinceReviewRequest,
) {
  return appApiRequest(
    "readDeckSinceReview",
    `/api/deck/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/since-review`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    },
    deckSinceReviewSchema,
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/** The checks on a pull request's head, for Deck's status line. */
export function readPullRequestChecks(
  pluginId: string,
  connectionId: string,
  pullRequest: DeckOpenRequest,
) {
  return appApiRequest(
    "readPullRequestChecks",
    codeHostPath(pluginId, connectionId, "getChecks"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pullRequest),
    },
    codeHostChecksResultSchema,
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/**
 * Submits a review with its verdict and line comments, at once (ADR 0002).
 * A connection without Review pull requests answers 403, an `accessOff`
 * error naming the choice.
 */
export function submitPullRequestReview(
  pluginId: string,
  connectionId: string,
  review: CodeHostSubmitReviewRequest,
) {
  return appApiRequest(
    "submitPullRequestReview",
    codeHostPath(pluginId, connectionId, "submitReview"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(review),
    },
    codeHostSubmitReviewResultSchema,
    (unit) =>
      unit.set({
        plugin: { id: pluginId },
        connection: { id: connectionId },
        pull_request: {
          verdict: review.verdict,
          comment_count: review.comments.length,
        },
      }),
  );
}

/** Posts one comment, on lines when `anchor` is set, at once (ADR 0002). */
export function postPullRequestComment(
  pluginId: string,
  connectionId: string,
  comment: CodeHostPostCommentRequest,
) {
  return appApiRequest(
    "postPullRequestComment",
    codeHostPath(pluginId, connectionId, "postComment"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(comment),
    },
    codeHostPostCommentResultSchema,
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/**
 * Replies at the end of a review thread, at once (ADR 0002). Named like a
 * comment, so a retry posts it once.
 */
export function replyToPullRequestThread(
  pluginId: string,
  connectionId: string,
  reply: CodeHostReplyRequest,
) {
  return appApiRequest(
    "replyToPullRequestThread",
    codeHostPath(pluginId, connectionId, "replyToThread"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reply),
    },
    codeHostPostCommentResultSchema,
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/**
 * Deletes a comment or reply the user posted, here one Deck's chat posted
 * for them (#796), at once. A code host that can't delete one answers 404
 * with the reason `not_supported`.
 */
export function deletePullRequestComment(
  pluginId: string,
  connectionId: string,
  request: CodeHostDeleteCommentRequest,
) {
  return appApiRequest(
    "deletePullRequestComment",
    codeHostPath(pluginId, connectionId, "deleteComment"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    },
    codeHostDeleteCommentResultSchema,
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/** Resolves a review thread, or opens it again, at once (ADR 0002). */
export function setPullRequestThreadResolved(
  pluginId: string,
  connectionId: string,
  request: CodeHostResolveThreadRequest,
) {
  return appApiRequest(
    "setPullRequestThreadResolved",
    codeHostPath(pluginId, connectionId, "setThreadResolved"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    },
    codeHostResolveThreadResultSchema,
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/**
 * Marks a file viewed on the code host, or not, at the head the user
 * viewed it at. A code host without per-file viewed state answers 404 with
 * the reason `not_supported`.
 */
export function setPullRequestFileViewed(
  pluginId: string,
  connectionId: string,
  request: CodeHostSetFileViewedRequest,
) {
  return appApiRequest(
    "setPullRequestFileViewed",
    codeHostPath(pluginId, connectionId, "setFileViewed"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    },
    codeHostSetFileViewedResultSchema,
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/**
 * Edits the author's pull request: its title, its draft state or both, at
 * once (ADR 0002). Answers with what the code host then holds.
 */
export function updatePullRequest(
  pluginId: string,
  connectionId: string,
  update: CodeHostUpdatePullRequestRequest,
) {
  return appApiRequest(
    "updatePullRequest",
    codeHostPath(pluginId, connectionId, "updatePullRequest"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(update),
    },
    codeHostUpdatePullRequestResultSchema,
    (unit) =>
      unit.set({ plugin: { id: pluginId }, connection: { id: connectionId } }),
  );
}

/**
 * Merges the author's pull request at the head they read, after Deck's
 * confirmation (ADR 0002). The plugin finds an earlier try's merge, so
 * Retry after a lost answer merges nothing twice.
 */
export function mergePullRequest(
  pluginId: string,
  connectionId: string,
  merge: CodeHostMergeRequest,
) {
  return appApiRequest(
    "mergePullRequest",
    codeHostPath(pluginId, connectionId, "mergePullRequest"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(merge),
    },
    codeHostMergeResultSchema,
    (unit) =>
      unit.set({
        plugin: { id: pluginId },
        connection: { id: connectionId },
        pull_request: { merge_method: merge.method },
      }),
  );
}

/**
 * Reads pull requests into Deck's content cache ahead of their opening, and
 * builds their guides at low priority (#781). One cached at the head named
 * isn't asked of the code host again.
 */
export function preloadDeckPullRequests(
  pluginId: string,
  connectionId: string,
  pullRequests: DeckOpenRequest[],
) {
  return appApiRequest(
    "preloadDeckPullRequests",
    `/api/deck/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/preload`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pullRequests }),
    },
    deckPreloadResultSchema,
  );
}

/**
 * Preloads the connection's pull requests on the user's plate, after its
 * sync applied, as a `deck.preload` job of its own. A failure only leaves
 * them to load when they open.
 */
function preloadAfterSync(pluginId: string, connectionId: string) {
  const pullRequests = selectPullRequestsToPreload(
    localStore.snapshot().pullRequests ?? [],
    { pluginId, connectionId },
    Date.now(),
  );
  if (!pullRequests.length) return;
  void wideEvents
    .run(
      "deck.preload",
      { kind: "job", trigger: "system", detached: true },
      async (job) => {
        job.set({
          plugin: { id: pluginId },
          connection: { id: connectionId },
          deck: { pull_request_count: pullRequests.length },
        });
        try {
          const { queued } = await job.enter(() =>
            preloadDeckPullRequests(pluginId, connectionId, pullRequests),
          );
          job.set({ deck: { queued_count: queued } });
        } catch (error) {
          // A plugin that doesn't read changes yet has nothing to preload.
          if (
            error instanceof AppApiError &&
            error.payload?.reason === "not_supported"
          ) {
            job.refuse("not_supported").end();
            return;
          }
          throw error;
        }
      },
    )
    .catch(() => undefined);
}

/** Settings › Storage: the size of Deck's content cache, and its cap. */
export function getDeckCacheStorage() {
  return appApiRequest(
    "getDeckCacheStorage",
    "/api/deck/storage",
    undefined,
    deckCacheStorageSchema,
  );
}

/** Sets the content cache's cap. A lower one evicts at once. */
export function saveDeckCacheCap(capBytes: number) {
  return appApiRequest(
    "saveDeckCacheCap",
    "/api/deck/storage",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(deckCacheSettingsUpdateSchema.parse({ capBytes })),
    },
    deckCacheStorageSchema,
  );
}

/**
 * Shows, in the file manager, the folder of the local clone checkouts Deck
 * kept (ADR 0023). The page never names it: the local API opens its own.
 */
export function openKeptDeckCloneFolders() {
  return appApiRequest(
    "openKeptDeckCloneFolders",
    "/api/deck/storage/kept/open",
    { method: "POST", headers: { "Content-Type": "application/json" } },
    z.object({ ok: z.literal(true) }),
  );
}

/**
 * Sets the size limit of Ajour's own review clones (#1005). A lower one
 * deletes the least recently used at once.
 */
export function saveDeckReviewClonesCap(reviewClonesCapBytes: number) {
  return appApiRequest(
    "saveDeckCacheCap",
    "/api/deck/storage",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        deckCacheSettingsUpdateSchema.parse({ reviewClonesCapBytes }),
      ),
    },
    deckCacheStorageSchema,
  );
}

/** Deletes Ajour's own review clones no review reads (#1005). */
export function clearDeckReviewClones() {
  return appApiRequest(
    "clearDeckReviewClones",
    "/api/deck/storage/review-clones/clear",
    { method: "POST", headers: { "Content-Type": "application/json" } },
    deckCacheStorageSchema,
  );
}

/** Shows the folder of Ajour's own review clones in the file manager (#1005). */
export function openDeckReviewClonesFolder() {
  return appApiRequest(
    "openDeckReviewClonesFolder",
    "/api/deck/storage/review-clones/open",
    { method: "POST", headers: { "Content-Type": "application/json" } },
    z.object({ ok: z.literal(true) }),
  );
}

/** Clear cache: removes every pull request Deck kept on this computer. */
export function clearDeckCache() {
  return appApiRequest(
    "clearDeckCache",
    "/api/deck/storage/clear",
    { method: "POST", headers: { "Content-Type": "application/json" } },
    deckCacheStorageSchema,
  );
}

/**
 * Syncs a connection's pull requests as one `pull_request.sync` job. A
 * manual and a scheduled call share one run, and its event. An answer for a
 * connection removed, turned off or saved again meanwhile is not applied.
 */
export function syncCodeHostConnection(
  pluginId: string,
  connectionId: string,
  options: { trigger?: Extract<Trigger, "user" | "schedule"> } = {},
): Promise<CodeHostSyncResult> {
  const key = connectionKey(pluginId, connectionId);
  const pending = pullRequestSyncs.get(key);
  if (pending) return pending;
  const generation = connectionGenerations.get(key) ?? 0;
  const run = async (job: Unit<AjourCatalog, "pull_request.sync">) => {
    job.set({ plugin: { id: pluginId }, connection: { id: connectionId } });
    const request = (tracked: { repository: string; number: number }[]) => {
      job.set({ pull_request: { tracked_count: tracked.length } });
      return job.enter(() =>
        appApiRequest(
          "syncCodeHostConnection",
          `/api/code-hosts/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/syncPullRequests`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ tracked }),
          },
          codeHostSyncResultSchema,
        ),
      );
    };
    const discard = (
      reason: "generation_changed" | "capability_off" | "connection_gone",
    ) => {
      job.set({ pull_request: { discarded: reason } }).end("noop");
    };
    let result = await request(
      trackedPullRequestRefs(
        localStore.snapshot().pullRequests ?? [],
        pluginId,
        [connectionId],
      ),
    );
    job.set({ pull_request: { received_count: result.pullRequests.length } });
    await job.enter(() => getPluginsOverview());
    const overview = getCachedPluginsOverview()!;
    const group = overview.connectionGroups.find(
      (entry) => entry.plugin.id === pluginId,
    );
    const connection = group?.connections.find(
      (entry) => entry.id === connectionId,
    );
    if ((connectionGenerations.get(key) ?? 0) !== generation) {
      discard("generation_changed");
      return result;
    }
    if (
      overview.pluginsEnabled === false ||
      (group && !isCapabilityActive(group, "codeHost"))
    ) {
      discard("capability_off");
      return result;
    }
    if (!group || !connection) {
      discard("connection_gone");
      return result;
    }
    const source = {
      pluginId,
      pluginName: group.plugin.displayName,
      connectionId,
      connectionLabel: connection.label,
    };
    // A reinstalled plugin gives connections new ids. Restore the records the
    // uninstall kept, after asking about them so the ones that closed report.
    const reattachFrom = findRetainedConnection(
      localStore.snapshot().pullRequests ?? [],
      source,
      result,
      new Set(group.connections.map((entry) => entry.id)),
    );
    if (reattachFrom) {
      job.set({ pull_request: { reattached: true } });
      result = await request(
        trackedPullRequestRefs(
          localStore.snapshot().pullRequests ?? [],
          pluginId,
          [connectionId, reattachFrom],
        ),
      );
      job.set({ pull_request: { received_count: result.pullRequests.length } });
      if ((connectionGenerations.get(key) ?? 0) !== generation) {
        discard("generation_changed");
        return result;
      }
    }
    job.enter(() =>
      localStore.syncPullRequests(
        source,
        result,
        reattachFrom ? { reattachFrom } : {},
      ),
    );
    preloadAfterSync(pluginId, connectionId);
    return result;
  };
  const promise = wideEvents
    .run(
      "pull_request.sync",
      { kind: "job", trigger: options.trigger ?? "user", detached: true },
      run,
    )
    .finally(() => {
      if (pullRequestSyncs.get(key) === promise) pullRequestSyncs.delete(key);
    });
  pullRequestSyncs.set(key, promise);
  return promise;
}

export type SyncBacklogConnectionResult = BacklogSyncResult & {
  backlogImportedCount: number;
  backlogUpdatedCount: number;
};

const DEFAULT_INTERNAL_APP_API_BASE_URL = "http://127.0.0.1:8787";
/** Where the local API listens, as agents reach its `/mcp`. */
const APP_API_BASE_URL = (
  import.meta.env.VITE_APP_API_BASE_URL ?? DEFAULT_INTERNAL_APP_API_BASE_URL
).replace(/\/+$/, "");
/**
 * Where the window sends its `/api` requests. The desktop app calls the API
 * directly, and main adds the window token. In the browser, the dev server's
 * proxy on the page's own origin adds it.
 */
const APP_API_REQUEST_BASE_URL =
  import.meta.env.VITE_APP_API_THROUGH_PROXY === "true" ? "" : APP_API_BASE_URL;
const APP_API_RETRY_DELAYS_MS = [150, 350] as const;
let cachedPluginsOverview: PluginsOverview | null = null;
let pluginsOverviewRevision = 0;
let latestPluginsOverviewRequest = 0;
const pluginsOverviewListeners = new Set<(overview: PluginsOverview) => void>();

/**
 * Thrown when the local app API cannot be reached at all, as in the web
 * build that runs without the desktop app. Pages use it to hide plugin
 * features calmly instead of showing a failure.
 */
class AppApiUnavailableError extends Error {
  constructor(cause: unknown) {
    super(
      `Internal app API unavailable. Restart the app. ${cause instanceof Error ? cause.message : ""}`.trim(),
      { cause },
    );
    this.name = "AppApiUnavailableError";
  }
}

/**
 * A request the local API answered with an error. The message is the API's
 * own; `status` keeps the HTTP status, so a caller can tell a paused
 * connection (409) from a failure of the service (502).
 */
export class AppApiError extends Error {
  readonly status: number;
  /** The access choice a refusal names, when the connection's access is off. */
  readonly accessOff?: string;
  /**
   * The refusal's JSON body, for a route that says more than its `error`,
   * such as a refused hand off (#819). The caller parses what it expects.
   */
  readonly payload?: Readonly<Record<string, unknown>>;

  constructor(
    message: string,
    status: number,
    accessOff?: string,
    payload?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    // `name` stays "Error": it is the `error.type` of the events a failed
    // call records, which a status doesn't change.
    this.status = status;
    if (accessOff) this.accessOff = accessOff;
    if (payload) this.payload = payload;
  }
}

/** The HTTP status the local API answered a failed request with, if it did. */
export function appApiErrorStatus(error: unknown): number | undefined {
  return error instanceof AppApiError ? error.status : undefined;
}

/**
 * Whether the local API refused the call because the connection's access
 * doesn't include the choice it needs, such as editing work items (#395).
 * Such a write is held on this computer instead of dropped.
 */
export function isAccessOffError(error: unknown): error is AppApiError {
  return error instanceof AppApiError && error.accessOff !== undefined;
}

/**
 * True when the app API is unreachable because Ajour runs as a plain web
 * app. In the desktop app the API is internal, so an unreachable API stays a
 * real failure that the page reports.
 */
export function isPluginApiMissing(error: unknown) {
  return (
    error instanceof AppApiUnavailableError &&
    (typeof window === "undefined" || !window.ajourDesktop)
  );
}

function isDefaultInternalAppApi() {
  return APP_API_BASE_URL === DEFAULT_INTERNAL_APP_API_BASE_URL;
}

async function delay(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function parseJsonResponse<T>(
  response: Response,
  schema: { parse: (value: unknown) => T },
): Promise<T> {
  const payload = (await response.json()) as unknown;
  return schema.parse(payload);
}

export { APP_API_CLIENT };

export type AppApiClientFunction = keyof typeof APP_API_CLIENT;

/** Polls running now: their calls open no unit of their own. */
let polls = 0;

/**
 * Runs `poll`, whose local API calls open no unit of their own: a poll, such
 * as the scheduler's tick, is not a unit of work. A call it makes inside a
 * unit still counts on that unit. Only the calls `poll` starts before its
 * first `await` are quiet.
 */
export function asPoll<Result>(poll: () => Result): Result {
  polls += 1;
  try {
    return poll();
  } finally {
    polls -= 1;
  }
}

/** The event a client function's call opens when no unit is active. */
type ClientEvent<Client extends AppApiClientFunction> =
  (typeof APP_API_CLIENT)[Client];

/**
 * A unit a client call opened, as any client event: each declares the
 * request fields, `http` among them.
 */
type ClientUnit = Unit<AjourCatalog, ClientEventName>;

/** The unit a call opens when no unit is active, named from the client table. */
function startClientUnit<Client extends AppApiClientFunction>(
  client: Client,
  method: string,
): Unit<AjourCatalog, ClientEvent<Client>> {
  const name = APP_API_CLIENT[client];
  const kinds: readonly string[] = catalog.events[name].kinds;
  const unit = wideEvents.start(name, {
    kind: (kinds.includes("command") ? "command" : "job") as never,
    trigger: "user",
  });
  const request: ClientUnit = unit;
  request.set({
    http: { method: method === "POST" || method === "DELETE" ? method : "GET" },
  });
  return unit;
}

/**
 * Calls the local API. Every call sends the active unit's `traceparent`, so
 * its request event joins the renderer's trace, and adds its attempts,
 * duration and failure to that unit's counters. A call made while no unit
 * is active is its own unit, named from `APP_API_CLIENT`, unless a poll
 * makes it. The active unit is the one on top of the scope when the call
 * starts: a job runs its calls inside its own `enter`.
 */
/**
 * Calls the local API sends once, with no retry: a lost answer must reach
 * the caller as a failure. A bridge claim the API granted and then retried
 * would come back refused as already claimed, and the window would drop a
 * call the API waits on (#796).
 */
const SENT_ONCE: ReadonlySet<AppApiClientFunction> = new Set([
  "claimMcpBridgeCall",
  // A create sent again after a lost answer would create a duplicate (#1091).
  "createBacklogItemInSource",
  // So would an item comment, which carries no name a retry could match.
  // Pull request comments and replies carry one, and settles are idempotent.
  "postItemComment",
]);

async function appApiRequest<Client extends AppApiClientFunction, T>(
  client: Client,
  path: string,
  init: RequestInit | undefined,
  schema: { parse: (value: unknown) => T },
  /** Adds the call's own fields to the unit it opens, typed as its event. */
  describe?: (unit: Unit<AjourCatalog, ClientEvent<Client>>) => void,
): Promise<T> {
  const active = wideEvents.current();
  const opened =
    active || polls > 0
      ? undefined
      : startClientUnit(client, init?.method ?? "GET");
  // Only a call that is its own unit names an item: a unit another seam
  // opened keeps the fields of its own event.
  if (opened) describe?.(opened);
  const own: ClientUnit | undefined = opened;
  const unit = active ?? own;
  const traceparent = unit?.traceparent();
  const startedAt = Date.now();
  let attempts = 0;
  let status: number | undefined;
  try {
    const result = await requestAppApi(
      path,
      {
        ...init,
        headers: {
          ...(traceparent ? { traceparent } : {}),
          ...init?.headers,
        },
      },
      schema,
      {
        retry: !SENT_ONCE.has(client),
        attempted: () => {
          attempts += 1;
        },
        answered: (code) => {
          status = code;
        },
      },
    );
    own?.set({ http: { status_code: status } });
    return result;
  } catch (error) {
    unit?.count("api_failed_call_count");
    if (own) {
      own.set({ http: { status_code: status } }).fail(error);
      if (status !== undefined && status >= 400 && status < 500) own.refuse();
    }
    throw error;
  } finally {
    unit
      ?.count("api_call_count")
      .count("api_attempt_count", attempts)
      .count("api_call_ms", Date.now() - startedAt);
    own?.end();
  }
}

async function requestAppApi<T>(
  path: string,
  init: RequestInit,
  schema: { parse: (value: unknown) => T },
  observe: {
    /** False for a call sent once: its first network failure throws. */
    retry: boolean;
    attempted(): void;
    answered(status: number): void;
  },
): Promise<T> {
  let response: Response | null = null;
  let lastNetworkError: unknown;

  for (
    let attempt = 0;
    attempt <= APP_API_RETRY_DELAYS_MS.length;
    attempt += 1
  ) {
    try {
      observe.attempted();
      response = await fetch(appApiUrl(path), {
        ...init,
        headers: {
          "Content-Type": "application/json",
          ...init.headers,
        },
      });
      lastNetworkError = undefined;
      break;
    } catch (error) {
      lastNetworkError = error;
      if (
        !observe.retry ||
        !isDefaultInternalAppApi() ||
        attempt === APP_API_RETRY_DELAYS_MS.length
      ) {
        throw new AppApiUnavailableError(error);
      }

      const retryDelayMs = APP_API_RETRY_DELAYS_MS[attempt];
      if (retryDelayMs === undefined) {
        throw new AppApiUnavailableError(error);
      }

      await delay(retryDelayMs);
    }
  }

  if (lastNetworkError !== undefined || !response) {
    throw new AppApiUnavailableError(lastNetworkError);
  }

  observe.answered(response.status);
  if (!response.ok) {
    let detail = response.statusText || "Request failed";
    let accessOff: string | undefined;
    let body: Record<string, unknown> | undefined;
    try {
      const payload = (await response.json()) as {
        error?: string;
        reason?: unknown;
        access?: unknown;
      };
      if (payload && typeof payload === "object" && !Array.isArray(payload))
        body = payload;
      if (
        typeof payload.error === "string" &&
        payload.error.trim().length > 0
      ) {
        detail = payload.error.trim();
      }
      if (payload.reason === "access_off" && typeof payload.access === "string")
        accessOff = payload.access;
    } catch {
      // Ignore non-JSON error responses.
    }

    throw new AppApiError(detail, response.status, accessOff, body);
  }

  return parseJsonResponse(response, schema);
}

export function getAppApiBaseUrl() {
  return APP_API_BASE_URL;
}

/** The URL the window calls for an `/api` path. */
export function appApiUrl(path: string) {
  return `${APP_API_REQUEST_BASE_URL}${path}`;
}

export function getAppApiDescription() {
  return isDefaultInternalAppApi() ? "Internal app runtime" : APP_API_BASE_URL;
}

export async function getPluginCatalog() {
  const getCatalog = window.ajourDesktop?.getPluginCatalog;
  if (!getCatalog) {
    throw new Error("The plugin catalog is available in the desktop app.");
  }
  return pluginCatalogResponseSchema.parse(await getCatalog(traceCarrier()));
}

export async function getPluginCatalogSettings() {
  const getSettings = window.ajourDesktop?.getPluginCatalogSettings;
  if (!getSettings) {
    return pluginCatalogSettingsSchema.parse({
      refreshMinutes: 15,
      allowUnsignedInstalls: false,
    });
  }
  return pluginCatalogSettingsSchema.parse(await getSettings(traceCarrier()));
}

export async function configurePluginCatalog(settings: PluginCatalogSettings) {
  const configure = window.ajourDesktop?.configurePluginCatalog;
  if (!configure) {
    throw new Error(
      "Plugin catalog settings are available in the desktop app.",
    );
  }
  return pluginCatalogSettingsSchema.parse(
    await configure(settings, traceCarrier()),
  );
}

/** Null when the person cancelled at the unsigned plugin warning. */
export async function downloadCatalogPlugin(
  pluginId: string,
  sourceUrl?: string,
) {
  const download = window.ajourDesktop?.downloadCatalogPlugin;
  if (!download) {
    throw new Error(
      "Plugin downloads are available in the production desktop app.",
    );
  }
  const result = catalogPluginDownloadOutcomeSchema.parse(
    await download(pluginId, sourceUrl, traceCarrier()),
  );
  if (result) cachePluginsOverview(result.result.overview);
  return result;
}

function sourceBridge<
  Name extends "inspectPluginSource" | "addPluginSource" | "removePluginSource",
>(name: Name) {
  const method = window.ajourDesktop?.[name];
  if (!method) {
    throw new Error("Plugin sources are available in the desktop app.");
  }
  return method;
}

/** Reads a plugin source before it is added: its name, plugins and key. */
export async function inspectPluginSource(url: string) {
  return pluginSourceInspectionSchema.parse(
    await sourceBridge("inspectPluginSource")(url, traceCarrier()),
  );
}

/** Adds a plugin source, or approves the key it is signed with now. */
export async function addPluginSource(
  url: string,
  keyFingerprint: string | null,
) {
  return pluginCatalogResponseSchema.parse(
    await sourceBridge("addPluginSource")(url, keyFingerprint, traceCarrier()),
  );
}

export async function removePluginSource(url: string) {
  return pluginCatalogResponseSchema.parse(
    await sourceBridge("removePluginSource")(url, traceCarrier()),
  );
}

export async function getProjectDataShapePlugins() {
  return (
    await appApiRequest(
      "getProjectDataShapePlugins",
      "/api/project-data-shapes",
      undefined,
      projectDataShapeListResponseSchema,
    )
  ).plugins;
}

export function exportProjectsWithDataShape(
  pluginId: string,
  projects: ProjectDataShapeExportProject[],
) {
  const payload = projectDataShapeExportRequestSchema.parse({ projects });
  return appApiRequest(
    "exportProjectsWithDataShape",
    `/api/project-data-shapes/${encodeURIComponent(pluginId)}/export`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    projectDataShapeExportResponseSchema,
  );
}

/** Has a schema plugin map a file's sheets to projects. */
export function importProjectsWithDataShape(
  pluginId: string,
  sheets: ProjectDataShapeSheet[],
) {
  const payload = projectDataShapeImportRequestSchema.parse({ sheets });
  return appApiRequest(
    "importProjectsWithDataShape",
    `/api/project-data-shapes/${encodeURIComponent(pluginId)}/import`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    projectDataShapeImportResponseSchema,
  );
}

/**
 * A source state's bucket in the process profiles turned on now, which
 * maps the source states the user hasn't mapped (#1078).
 */
export function readStateBucketLookup(): ProcessReading["stateBucketOf"] {
  const { connections } = processConnectionsOf(
    getCachedPluginsOverview(),
    localStore.snapshot().processProfiles,
  );
  return readProcess({ connections }).stateBucketOf;
}

export function getCachedPluginsOverview() {
  return cachedPluginsOverview;
}

export function cachePluginsOverview(overview: PluginsOverview) {
  pluginsOverviewRevision += 1;
  cachedPluginsOverview = overview;
  for (const listener of pluginsOverviewListeners) listener(overview);
  return overview;
}

/** Observes validated snapshots, including background sync refreshes. */
export function subscribePluginsOverview(
  listener: (overview: PluginsOverview) => void,
) {
  pluginsOverviewListeners.add(listener);
  return () => {
    pluginsOverviewListeners.delete(listener);
  };
}

/**
 * The overview exactly as the local API answers this request, never a
 * cached or newer one, for checks that grant access.
 */
export function fetchPluginsOverview(): Promise<PluginsOverview> {
  return appApiRequest(
    "fetchPluginsOverview",
    "/api/plugins",
    undefined,
    pluginsOverviewSchema,
  );
}

export async function getPluginsOverview(): Promise<PluginsOverview> {
  const requestRevision = pluginsOverviewRevision;
  const requestId = ++latestPluginsOverviewRequest;
  let overview: PluginsOverview;
  try {
    overview = await appApiRequest(
      "getPluginsOverview",
      "/api/plugins",
      undefined,
      pluginsOverviewSchema,
    );
    setBacklogSyncAvailability();
  } catch (error) {
    setBacklogSyncAvailability(error);
    throw error;
  }
  if (
    requestRevision !== pluginsOverviewRevision ||
    requestId !== latestPluginsOverviewRequest
  ) {
    return cachedPluginsOverview ?? overview;
  }

  return cachePluginsOverview(overview);
}

/**
 * Turns a plugin, or one of its capabilities, on or off. `version` is the
 * version whose access the user reviewed: the API refuses to turn on
 * another.
 */
export async function setPluginEnabled(
  pluginId: string,
  enabled: boolean,
  capability?: SwitchableCapability,
  version?: string,
): Promise<PluginsOverview> {
  const payload = pluginActivationUpdateSchema.parse({
    enabled,
    ...(capability ? { capability } : {}),
    ...(version ? { version } : {}),
  });
  return cachePluginsOverview(
    await appApiRequest(
      "setPluginEnabled",
      `/api/plugins/${encodeURIComponent(pluginId)}/activation`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      pluginsOverviewSchema,
    ),
  );
}

/**
 * Saves a plugin API 4 plugin's Advanced section: Start and Memory ceiling,
 * which its renderer reads at its next start.
 */
export async function setPluginRuntimeSettings(
  pluginId: string,
  settings: PluginRuntimeSettingsUpdate,
): Promise<PluginsOverview> {
  const payload = pluginRuntimeSettingsUpdateSchema.parse(settings);
  return cachePluginsOverview(
    await appApiRequest(
      "setPluginRuntimeSettings",
      `/api/plugins/${encodeURIComponent(pluginId)}/runtime`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      pluginsOverviewSchema,
    ),
  );
}

/** Turn back on: a plugin that kept stopping runs again. */
export async function resumePlugin(pluginId: string): Promise<PluginsOverview> {
  return cachePluginsOverview(
    await appApiRequest(
      "resumePlugin",
      `/api/plugins/${encodeURIComponent(pluginId)}/resume`,
      { method: "POST" },
      pluginsOverviewSchema,
    ),
  );
}

export async function setPluginSystemEnabled(
  enabled: boolean,
): Promise<PluginsOverview> {
  const payload = pluginSystemActivationUpdateSchema.parse({ enabled });
  return cachePluginsOverview(
    await appApiRequest(
      "setPluginSystemEnabled",
      "/api/plugins/activation",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      pluginsOverviewSchema,
    ),
  );
}

/** Lets unsigned plugins run again, or deactivates all of them. */
export async function setUnsignedPluginsEnabled(
  enabled: boolean,
): Promise<PluginsOverview> {
  const payload = unsignedPluginsActivationUpdateSchema.parse({ enabled });
  return cachePluginsOverview(
    await appApiRequest(
      "setUnsignedPluginsEnabled",
      "/api/plugins/unsigned-activation",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      pluginsOverviewSchema,
    ),
  );
}

export async function setUnsignedPluginProcessesEnabled(
  enabled: boolean,
): Promise<PluginsOverview> {
  return cachePluginsOverview(
    await appApiRequest(
      "setUnsignedPluginProcessesEnabled",
      "/api/plugins/unsigned-processes",
      { method: "POST", body: JSON.stringify({ enabled }) },
      pluginsOverviewSchema,
    ),
  );
}
export async function setPluginProcessAcceptance(
  pluginId: string,
  packageKey: string,
  accepted: boolean,
): Promise<PluginsOverview> {
  return cachePluginsOverview(
    await appApiRequest(
      "setPluginProcessAcceptance",
      `/api/plugins/${encodeURIComponent(pluginId)}/process-acceptance`,
      { method: "POST", body: JSON.stringify({ packageKey, accepted }) },
      pluginsOverviewSchema,
    ),
  );
}

export async function installPlugin(): Promise<PluginInstallResponse | null> {
  const install = window.ajourDesktop?.installPlugin;
  if (!install) {
    throw new Error(
      "Plugin installation is only available in the desktop app.",
    );
  }

  const result = await install(traceCarrier());
  if (result === null) {
    return null;
  }

  const parsed = pluginInstallResponseSchema.parse(result);
  cachePluginsOverview(parsed.overview);
  return parsed;
}

export async function uninstallPlugin(pluginId: string) {
  const uninstall = window.ajourDesktop?.uninstallPlugin;
  if (!uninstall) {
    throw new Error(
      "Plugin uninstall is only available in the production desktop app.",
    );
  }

  const result = pluginUninstallResponseSchema.parse(
    await uninstall(pluginId, traceCarrier()),
  );
  cachePluginsOverview(result.overview);
  return result;
}

export function getBacklogSourceStatuses() {
  return appApiRequest(
    "getBacklogSourceStatuses",
    "/api/backlog/source-statuses",
    undefined,
    backlogSourceStatusListResponseSchema,
  );
}

export function upsertBacklogSourceStatuses(items: BacklogSourceStatusInput[]) {
  const payload = backlogSourceStatusUpsertRequestSchema.parse({ items });
  return appApiRequest(
    "upsertBacklogSourceStatuses",
    "/api/backlog/source-statuses",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    backlogSourceStatusUpsertResponseSchema,
  );
}

export async function savePluginConnection(
  pluginId: string,
  values: PluginFieldValues,
  id?: string,
  /** The reminder date of each secret field, in epoch ms. `null` clears one. */
  secretExpiry?: Record<string, number | null>,
  /** The access choices turned on. Undefined keeps the saved ones. */
  access?: readonly string[],
): Promise<PluginConnectionSaveResponse> {
  const payload = pluginConnectionSaveRequestSchema.parse({
    id,
    values,
    ...(secretExpiry && Object.keys(secretExpiry).length > 0
      ? { secretExpiry }
      : {}),
    ...(access ? { access: [...access] } : {}),
  });
  const result = await appApiRequest(
    "savePluginConnection",
    `/api/plugins/${encodeURIComponent(pluginId)}/connections`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    pluginConnectionSaveResponseSchema,
  );
  cachePluginsOverview(result.overview);
  if (id) {
    const key = connectionKey(pluginId, id);
    connectionGenerations.set(key, (connectionGenerations.get(key) ?? 0) + 1);
  }
  return result;
}

export async function deletePluginConnection(
  pluginId: string,
  connectionId: string,
): Promise<PluginsOverview> {
  // One event for the whole delete: the three cleanups below join it.
  const command = startStoreCommandFor("removeConnectionPullRequests");
  try {
    const key = connectionKey(pluginId, connectionId);
    connectionGenerations.set(key, (connectionGenerations.get(key) ?? 0) + 1);
    // The call runs inside the command, so it counts on its event.
    const overview = cachePluginsOverview(
      await command.enter(() =>
        appApiRequest(
          "deletePluginConnection",
          `/api/plugins/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}`,
          {
            method: "DELETE",
          },
          pluginsOverviewSchema,
        ),
      ),
    );

    // The local API deleted the connection, even when nothing is left to
    // clean up here.
    command.didWork();
    command.enter(() => {
      const before = localStore.snapshot();
      localStore.removeConnectionPullRequests(pluginId, connectionId);
      localStore.removeConnectionCalendarData(pluginId, connectionId);
      localStore.removeConnectionTeamData(connectionId);
      localStore.removeConnectionProjectSource(pluginId, connectionId);
      localStore.removeConnectionTimeSync(connectionId);
      localStore.setProcessSettings(connectionId, undefined);
      localStore.removeConnectionAgentCreated(connectionId);
      removeConnectionSourceItems(pluginId, connectionId);
      describeConnectionDelete(
        before,
        localStore.snapshot(),
        pluginId,
        connectionId,
      );
    });
    return overview;
  } catch (error) {
    command.fail(error);
    throw error;
  } finally {
    command.finish();
  }
}

/**
 * Deletes saved secrets of a connection. The connection keeps its settings
 * and data, and pauses until a new secret is saved if its plugin requires one.
 */
export async function removeConnectionSecrets(
  pluginId: string,
  connectionId: string,
  fieldIds: string[],
): Promise<PluginConnectionSaveResponse> {
  const result = await appApiRequest(
    "removeConnectionSecrets",
    `/api/plugins/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/secrets/remove`,
    { method: "POST", body: JSON.stringify({ fieldIds }) },
    pluginConnectionSaveResponseSchema,
  );
  cachePluginsOverview(result.overview);
  return result;
}

/**
 * Deletes the connections and saved secrets of a plugin whose package is
 * missing. Synced backlog items stay.
 */
export async function removeMissingPluginData(
  pluginId: string,
): Promise<PluginsOverview> {
  return cachePluginsOverview(
    await appApiRequest(
      "removeMissingPluginData",
      `/api/plugins/${encodeURIComponent(pluginId)}/data`,
      { method: "DELETE" },
      pluginsOverviewSchema,
    ),
  );
}

/** Opens the vault again, which re-runs the encryption round trip. */
export async function retryVault(): Promise<PluginsOverview> {
  return cachePluginsOverview(
    await appApiRequest(
      "retryVault",
      "/api/vault/retry",
      { method: "POST" },
      pluginsOverviewSchema,
    ),
  );
}

/** A page of a synced item's comments, newest last (ADR 0008). */
/**
 * An agent's comment call carries `agent=1`, so the local API enforces the
 * connection's agent access at the operation (ADR 0004).
 */
type CommentCaller = { agent?: boolean } & CommentItem;
/**
 * Ajour's own item, for the call's `backlog_item.id`. Never the item's ID in
 * its source, which is content (ADR 0011).
 */
type CommentItem = { itemId?: string };
/** The comment calls' events, which name Ajour's item. */
type CommentEvent = ClientEvent<
  | "listItemComments"
  | "postItemComment"
  | "editItemComment"
  | "setItemCommentReaction"
  | "searchItemPeople"
>;
/** Names Ajour's item on the comment call's own event. */
const describeItem =
  (caller?: CommentItem) => (unit: Unit<AjourCatalog, CommentEvent>) => {
    if (caller?.itemId) unit.set({ backlog_item: { id: caller.itemId } });
  };
const agentQuery = (caller?: CommentCaller) =>
  caller?.agent ? "?agent=1" : "";

export function listItemComments(
  pluginId: string,
  connectionId: string,
  request: BacklogListItemCommentsRequest,
  caller?: CommentCaller & {
    /** False for a load: the cache didn't answer, so the call went out. */
    cacheHit?: boolean;
  },
): Promise<BacklogListItemCommentsResult> {
  return appApiRequest(
    "listItemComments",
    `/api/backlog-comments/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/listItemComments${agentQuery(caller)}`,
    { method: "POST", body: JSON.stringify(request) },
    backlogListItemCommentsResultSchema,
    (unit) => {
      describeItem(caller)(unit);
      if (caller?.cacheHit !== undefined) {
        unit.set({ comment: { cache_hit: caller.cacheHit } });
      }
    },
  );
}

/** Posts a comment on a synced item at once (ADR 0008). */
export function postItemComment(
  pluginId: string,
  connectionId: string,
  request: BacklogPostItemCommentRequest,
  caller?: CommentCaller,
): Promise<BacklogPostItemCommentResult> {
  return appApiRequest(
    "postItemComment",
    `/api/backlog-comments/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/postItemComment${agentQuery(caller)}`,
    { method: "POST", body: JSON.stringify(request) },
    backlogPostItemCommentResultSchema,
    describeItem(caller),
  );
}

function commentOperationPath(
  pluginId: string,
  connectionId: string,
  operation: string,
  caller?: CommentCaller,
) {
  return `/api/backlog-comments/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/${operation}${agentQuery(caller)}`;
}

/** Edits one of the user's comments at once (ADR 0008). */
export function editItemComment(
  pluginId: string,
  connectionId: string,
  request: BacklogEditItemCommentRequest,
  caller?: CommentCaller,
): Promise<BacklogEditItemCommentResult> {
  return appApiRequest(
    "editItemComment",
    commentOperationPath(pluginId, connectionId, "editItemComment", caller),
    { method: "POST", body: JSON.stringify(request) },
    backlogEditItemCommentResultSchema,
    describeItem(caller),
  );
}

/** Deletes one of the user's comments. Ajour calls it after the Undo window. */
export async function deleteItemComment(
  pluginId: string,
  connectionId: string,
  request: BacklogDeleteItemCommentRequest,
): Promise<void> {
  await appApiRequest(
    "deleteItemComment",
    commentOperationPath(pluginId, connectionId, "deleteItemComment"),
    { method: "POST", body: JSON.stringify(request) },
    backlogDeleteItemCommentResultSchema,
  );
}

/** People the user can mention on the item, for the editor's @ suggestions. */
export function searchItemPeople(
  pluginId: string,
  connectionId: string,
  request: BacklogSearchItemPeopleRequest,
  caller?: CommentItem,
): Promise<BacklogSearchItemPeopleResult> {
  return appApiRequest(
    "searchItemPeople",
    commentOperationPath(pluginId, connectionId, "searchItemPeople"),
    { method: "POST", body: JSON.stringify(request) },
    backlogSearchItemPeopleResultSchema,
    describeItem(caller),
  );
}

/** Adds or removes the user's reaction on a comment. */
export function setItemCommentReaction(
  pluginId: string,
  connectionId: string,
  request: BacklogSetItemCommentReactionRequest,
  caller?: CommentCaller,
): Promise<BacklogSetItemCommentReactionResult> {
  return appApiRequest(
    "setItemCommentReaction",
    commentOperationPath(
      pluginId,
      connectionId,
      "setItemCommentReaction",
      caller,
    ),
    { method: "POST", body: JSON.stringify(request) },
    backlogSetItemCommentReactionResultSchema,
    describeItem(caller),
  );
}

/** One connection's calendar events for a range of days (ADR 0005). */
export function listCalendarEvents(
  pluginId: string,
  connectionId: string,
  request: CalendarListEventsRequest,
): Promise<CalendarListEventsResult> {
  return appApiRequest(
    "listCalendarEvents",
    `/api/calendars/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/listCalendarEvents`,
    { method: "POST", body: JSON.stringify(request) },
    calendarListEventsResultSchema,
  );
}

/**
 * Creates a team from the connection form's values, before the connection is
 * saved. The result holds the values that join it, such as its ID and secret.
 */
export function createTeam(
  pluginId: string,
  request: TeamCreateRouteRequest,
): Promise<TeamCreateResult> {
  return appApiRequest(
    "createTeam",
    `/api/teams/${encodeURIComponent(pluginId)}/create`,
    { method: "POST", body: JSON.stringify(request) },
    teamCreateResultSchema,
  );
}

/** One round of a team sync. `lib/team-sync.ts` runs the rounds. */
export function runTeamSyncRound(
  pluginId: string,
  connectionId: string,
  request: TeamSyncRequest,
): Promise<TeamSyncResult> {
  return appApiRequest(
    "runTeamSyncRound",
    `/api/teams/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/sync`,
    { method: "POST", body: JSON.stringify(request) },
    teamSyncResultSchema,
  );
}

/**
 * Reads a project source connection's snapshot (#504), or that nothing
 * changed since the last one. `fresh` reads it all, without the cursor the
 * local API keeps. `lib/project-source-sync.ts` applies it. The overview
 * takes the connection's new last sync time or error.
 */
export async function syncProjectSource(
  pluginId: string,
  connectionId: string,
  input: Partial<ProjectSourceSyncRouteRequest> = {},
): Promise<ProjectSourceSyncRouteResponse> {
  const payload = projectSourceSyncRouteRequestSchema.parse(input);
  const result = await appApiRequest(
    "syncProjectSource",
    `/api/plugins/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/sync-projects`,
    { method: "POST", body: JSON.stringify(payload) },
    projectSourceSyncRouteResponseSchema,
  );
  replaceCachedConnection(pluginId, result.connection);
  return result;
}

/**
 * One time sync round (#692): the changes to apply, then the window to
 * list. `lib/time-sync.ts` plans the round and keeps what it answers. The
 * local API keeps nothing of it.
 */
export function syncTimeEntries(
  pluginId: string,
  connectionId: string,
  request: TimeSyncRequest,
): Promise<TimeSyncRouteResponse> {
  const payload = timeSyncRequestSchema.parse(request);
  return appApiRequest(
    "syncTimeEntries",
    `/api/plugins/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/sync-time-entries`,
    { method: "POST", body: JSON.stringify(payload) },
    timeSyncRouteResponseSchema,
  );
}

/** Puts a connection's summary from a sync's answer in the cached overview. */
function replaceCachedConnection(
  pluginId: string,
  connection: ProjectSourceSyncRouteResponse["connection"],
) {
  const overview = getCachedPluginsOverview();
  if (!overview) return;
  cachePluginsOverview({
    ...overview,
    connectionGroups: overview.connectionGroups.map((group) =>
      group.plugin.id === pluginId
        ? {
            ...group,
            connections: group.connections.map((entry) =>
              entry.id === connection.id ? connection : entry,
            ),
          }
        : group,
    ),
  });
}

/** Who starts each kind of backlog sync: the user, the scheduler, or a change on a synced item to upload. */
const BACKLOG_SYNC_TRIGGERS = {
  manual: "user",
  auto: "schedule",
  source_write: "system",
} as const satisfies Record<BacklogSyncRequest["trigger"], Trigger>;

/**
 * Syncs a connection's backlog as one `backlog.sync` job: the local API
 * call, then the store commands that apply the answer, which fold into it.
 * `byAgent` records a sync an agent's tool call asked for as the agent's.
 */
export function syncBacklogConnection(
  pluginId: string,
  connectionId: string,
  input?: Partial<
    Pick<
      BacklogSyncRequest,
      | "trigger"
      | "refresh"
      | "sourceId"
      | "externalId"
      | "sourceIds"
      | "noUploads"
      | "changedSince"
    >
  >,
  options?: { byAgent?: boolean },
): Promise<SyncBacklogConnectionResult> {
  const trigger = input?.trigger ?? "manual";
  // An upload of one item's changes shows as that item's running sync, so
  // other syncs wait for it instead of sending its change a second time.
  const finish =
    trigger === "source_write" && !input?.sourceId
      ? () => {}
      : startBacklogSync({
          pluginId,
          connectionId,
          sourceId: input?.sourceId,
          ...(input?.sourceIds ? { sourceIds: input.sourceIds } : {}),
          trigger,
          check: input?.changedSince === true,
        });
  return wideEvents
    .run(
      "backlog.sync",
      {
        kind: "job",
        trigger: options?.byAgent ? "agent" : BACKLOG_SYNC_TRIGGERS[trigger],
        detached: true,
      },
      (job) => runBacklogSync(job, pluginId, connectionId, trigger, input),
    )
    .then(
      (result) => {
        finish();
        return result;
      },
      (error) => {
        finish(error);
        throw error;
      },
    );
}

/**
 * What a sync sends of an estimate field's state: the values both sides
 * agreed on and saw, Keep mine, and whether its change waits for review,
 * which the API keeps from uploading.
 */
function syncEstimateField(
  field: LocalWorkItemEstimateFieldState | undefined,
): BacklogSyncRequestEstimateFieldState | undefined {
  if (!field) return undefined;
  return {
    baselineValue: field.baselineValue,
    remoteValue: field.remoteValue,
    resolution: field.resolution,
    ...(field.held ? { held: true } : {}),
  };
}

/**
 * The spec trees a sync of the connection asks for, from the process
 * profiles it turns on (ADR 0036), or undefined while none is on. Their
 * rules come from the plugin's profiles, read first when Ajour hasn't read
 * them yet: a full sync that left the trees out would archive them.
 */
async function specTreesOf(
  pluginId: string,
  connectionId: string,
  settings: ProcessSettings,
) {
  const overview = getCachedPluginsOverview() ?? (await getPluginsOverview());
  const plugin = overview.plugins.find((entry) => entry.id === pluginId);
  return specTreeScopeOf(
    {
      connectionId,
      available: plugin?.capabilities.connector?.processProfiles ?? [],
      settings,
    },
    // Read after the await, so a create kept meanwhile goes too.
    agentCreatedOf(localStore.snapshot().agentCreatedSourceIds, connectionId),
  );
}

async function runBacklogSync(
  job: Unit<AjourCatalog, "backlog.sync">,
  pluginId: string,
  connectionId: string,
  trigger: BacklogSyncRequest["trigger"],
  input?: Pick<
    BacklogSyncRequest,
    | "refresh"
    | "sourceId"
    | "externalId"
    | "sourceIds"
    | "noUploads"
    | "changedSince"
  >,
): Promise<SyncBacklogConnectionResult> {
  const generation = connectionGeneration(pluginId, connectionId);
  const orderKey = connectionKey(pluginId, connectionId);
  const order = backlogSyncOrder.get(orderKey) ?? {
    started: 0,
    fullApplied: 0,
  };
  backlogSyncOrder.set(orderKey, order);
  const sequence = ++order.started;
  const named = input?.sourceIds ? new Set(input.sourceIds) : undefined;
  const syncedWorkItems = localStore
    .snapshot()
    .workItems.filter(
      (workItem) =>
        workItem.source === pluginId &&
        workItem.sourceConnectionId === connectionId &&
        typeof workItem.sourceId === "string" &&
        (named
          ? named.has(workItem.sourceId)
          : !input?.sourceId || workItem.sourceId === input.sourceId),
    )
    .map(
      (workItem) =>
        ({
          localWorkItemId: workItem._id,
          sourceId: workItem.sourceId!,
          originalEstimateHours: workItem.originalEstimateHours,
          remainingEstimateHours: workItem.remainingEstimateHours,
          completedEstimateHours: workItem.completedEstimateHours,
          // A settled item waits on someone; their comment brings it back.
          commentsSince:
            workItem.status === "settled" && workItem.settledAt
              ? new Date(workItem.settledAt).toISOString()
              : undefined,
          estimateSync: workItem.estimateSync
            ? {
                originalEstimateHours: syncEstimateField(
                  workItem.estimateSync.originalEstimateHours,
                ),
                remainingEstimateHours: syncEstimateField(
                  workItem.estimateSync.remainingEstimateHours,
                ),
                completedEstimateHours: syncEstimateField(
                  workItem.estimateSync.completedEstimateHours,
                ),
              }
            : undefined,
        }) satisfies BacklogSyncRequestWorkItem,
    );
  // A check asks for no tree: it lists only changed items and archives
  // nothing. Every other sync asks. An upload of all changes is a full sync,
  // whose answer without the trees would report their items as context,
  // which leaves the backlog (ADR 0037). A one-item sync archives nothing,
  // but a plugin may answer it with a full sync: without the trees, someone
  // else's tree item would be missing from it, and the sync would fail. The
  // GitHub plugin reads just the named item and walks no tree. Only a
  // connection with process settings waits for them.
  const processSettings = input?.changedSince
    ? undefined
    : localStore.snapshot().processProfiles?.[connectionId];
  const specTrees = processSettings
    ? await specTreesOf(pluginId, connectionId, processSettings)
    : undefined;
  const payload = backlogSyncRequestSchema.parse({
    trigger,
    ...input,
    ...(specTrees ? { specTrees } : {}),
    workItems: syncedWorkItems,
  });
  job.set({
    plugin: { id: pluginId },
    connection: { id: connectionId },
    backlog_sync: { trigger, items_sent: payload.workItems.length },
  });
  // A one-item sync names its item, so an item's refresh or estimate upload
  // can be found among its events.
  const scopedItem = input?.sourceId ? payload.workItems[0] : undefined;
  if (scopedItem) job.set({ backlog_item: { id: scopedItem.localWorkItemId } });
  // The answer may predate a write the source takes from now on, so it
  // keeps the values of such a write: one that brings a higher count.
  const sinceGeneration = localStore.snapshot().sourceWriteGeneration ?? 0;
  const result = await appApiRequest(
    "syncBacklogConnection",
    `/api/plugins/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/sync`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    backlogSyncResultSchema,
  );
  if (payload.changedSince && order.fullApplied > sequence) {
    // A full sync started after this check has applied its answer.
    job.set({ backlog_sync: { superseded: true } });
    return { ...result, backlogImportedCount: 0, backlogUpdatedCount: 0 };
  }
  // A sync of the whole connection replaces its set of items.
  if (!payload.sourceId && !payload.sourceIds && !payload.changedSince)
    order.fullApplied = Math.max(order.fullApplied, sequence);
  job.set({
    backlog_sync: {
      mode: result.mode,
      staged_count: result.stagedCount,
      updated_count: result.updatedCount,
      skipped_count: result.skippedCount,
      done_count: result.doneItems.length,
      work_item_update_count: result.workItemUpdates.length,
      comment_fact_count: result.commentFacts.length,
    },
  });
  const overview = getCachedPluginsOverview();
  if (overview)
    cachePluginsOverview({
      ...overview,
      connectionGroups: overview.connectionGroups.map((group) =>
        group.plugin.id === pluginId
          ? {
              ...group,
              connections: group.connections.map((connection) =>
                connection.id === connectionId ? result.connection : connection,
              ),
            }
          : group,
      ),
    });
  // The answer's store commands fold into the sync's event.
  return job.enter(() => {
    // The items still in the settle this sync asked about, before its answer
    // changes any of them.
    const asked = new Map(
      payload.workItems.flatMap((workItem) =>
        workItem.commentsSince
          ? [
              [
                workItem.localWorkItemId,
                Date.parse(workItem.commentsSince),
              ] as const,
            ]
          : [],
      ),
    );
    const stillSettled = new Set(
      localStore
        .snapshot()
        .workItems.filter(
          (workItem) =>
            workItem.status === "settled" &&
            asked.get(workItem._id) === workItem.settledAt,
        )
        .map((workItem) => workItem._id),
    );
    // Items in a description conflict before the answer, so the app can tell
    // which ones it put there.
    const beforeSync = localStore.snapshot().workItems;
    // Done items go first, so a done item that left the open set is archived
    // as done rather than as missing from the sync.
    localStore.archiveDoneSyncedWorkItems(result.doneItems, {
      sinceGeneration,
    });
    const importResult =
      result.mode === "backlog"
        ? localStore.importSyncedWorkItems(result.items, {
            stateBucketOf: readStateBucketLookup(),
            sinceGeneration,
            // Only an item the sync asked about can be missing from its
            // answer: one that came in since, such as an agent's create, stays.
            askedSourceIds: new Set(
              payload.workItems.map((workItem) => workItem.sourceId),
            ),
            // A check lists only changed items: the rest aren't missing.
            archiveMissingFromConnectionId:
              payload.trigger === "auto" &&
              !payload.refresh &&
              !payload.sourceId &&
              !payload.sourceIds &&
              !payload.changedSince
                ? connectionId
                : undefined,
          })
        : { importedCount: 0, updatedCount: 0 };
    // A backlog item the source now reports only around the user's items,
    // such as someone else's parent, leaves the backlog (ADR 0037). Not for
    // a connection removed while the sync ran, nor for a check: it leaves
    // out unchanged candidates, so a changed child can name the user's own
    // parent as context (#1073).
    if (
      !payload.changedSince &&
      result.contextSourceIds.length > 0 &&
      connectionGeneration(pluginId, connectionId) === generation
    ) {
      localStore.archiveSyncedContextItems({
        source: pluginId,
        connectionId,
        sourceIds: result.contextSourceIds,
      });
    }
    localStore.applyBacklogSyncWorkItemUpdates(
      result.workItemUpdates,
      payload.workItems,
    );
    // Not for a connection removed while the sync ran. A one-item refresh
    // and a check report only some items: they add and update, and only a
    // full sync replaces the connection's set.
    if (connectionGeneration(pluginId, connectionId) === generation)
      recordSyncedSourceItems(
        {
          source: pluginId,
          connectionId,
          scoped:
            Boolean(payload.sourceId || payload.sourceIds) ||
            payload.changedSince === true,
        },
        result.sourceItems,
      );
    // The estimate changes the connection didn't upload stay, held for
    // review: editing work items is off, or the user hasn't approved them.
    // After the answer, so a field it uploaded no longer differs and loses a
    // hold set while the sync ran.
    localStore.markHeldEstimates(
      { pluginId, connectionId },
      result.heldEstimates,
    );
    announceDescriptionConflicts(
      newDescriptionConflicts(beforeSync, localStore.snapshot().workItems),
    );
    if (result.viewer && result.commentFacts.length > 0) {
      // Returned by this answer's import: settled before it, active after.
      const returnedBySync = new Set(
        localStore
          .snapshot()
          .workItems.filter(
            (workItem) =>
              stillSettled.has(workItem._id) &&
              workItem.status === "active" &&
              workItem.returnedAt !== undefined,
          )
          .map((workItem) => workItem._id),
      );
      localStore.returnItemsWithNewComments(
        result.commentFacts,
        result.viewer,
        { settledSince: asked, returnedBySync },
      );
    }

    job.set({ backlog_sync: { imported_count: importResult.importedCount } });
    return {
      ...result,
      backlogImportedCount: importResult.importedCount,
      backlogUpdatedCount: importResult.updatedCount,
    };
  });
}

/** The states a backlog item can move to, for the settle dialog. */
export function listBacklogSettleStates(
  pluginId: string,
  connectionId: string,
  sourceId: string,
) {
  return appApiRequest(
    "listBacklogSettleStates",
    `/api/plugins/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/settle-states`,
    {
      method: "POST",
      body: JSON.stringify(
        backlogSettleStatesRequestSchema.parse({ sourceId }),
      ),
    },
    backlogSettleStatesResultSchema,
  );
}

/**
 * What a connection's plugin says about its item types, for the connection
 * form's fields by item type. Only for a plugin with `connector.itemTypes`.
 * Async, so a request the schema refuses, such as a saved type name over
 * 120 characters, rejects like a failed call instead of throwing.
 */
export async function describeBacklogItemTypes(
  pluginId: string,
  connectionId: string,
  request: BacklogItemTypesRequest,
) {
  return await appApiRequest(
    "describeBacklogItemTypes",
    `/api/plugins/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/item-types`,
    {
      method: "POST",
      body: JSON.stringify(backlogItemTypesRequestSchema.parse(request)),
    },
    backlogItemTypesResultSchema,
  );
}

/**
 * The people a settle can assign the item to. An empty query lists its
 * likely assignees; a typed one may search the organisation, which needs
 * the connection's people search.
 */
export function searchBacklogAssignees(
  pluginId: string,
  connectionId: string,
  request: { sourceId: string; query: string; limit: number },
) {
  return appApiRequest(
    "searchBacklogAssignees",
    `/api/plugins/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/assignees`,
    {
      method: "POST",
      body: JSON.stringify(backlogSearchAssigneesRequestSchema.parse(request)),
    },
    backlogSearchAssigneesResultSchema,
  );
}

/** Writes a settle's changed state, priority and assignee to the source. */
export function writeBacklogSettle(
  pluginId: string,
  connectionId: string,
  request: BacklogSettleWriteRequest,
) {
  return appApiRequest(
    "writeBacklogSettle",
    `/api/plugins/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/settle`,
    {
      method: "POST",
      body: JSON.stringify(backlogSettleWriteRequestSchema.parse(request)),
    },
    backlogSettleWriteResultSchema,
  );
}

/** An item's description as its source holds it now. */
export function readBacklogDescription(
  pluginId: string,
  connectionId: string,
  sourceId: string,
  /** For an agent, which the API checks against the connection's Agent access. */
  forAgent = false,
) {
  return appApiRequest(
    "readBacklogDescription",
    `/api/plugins/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/description${forAgent ? "?agent=1" : ""}`,
    {
      method: "POST",
      body: JSON.stringify(
        backlogReadDescriptionRequestSchema.parse({ sourceId }),
      ),
    },
    backlogReadDescriptionResultSchema,
  );
}

/**
 * An item's newest state and assignee changes as its source records them,
 * for the backlog peek's Activity (#1086). Never stored (ADR 0008).
 */
export function listItemActivity(
  pluginId: string,
  connectionId: string,
  request: BacklogItemActivityRequest,
  /** Ajour's own item, for the call's `backlog_item.id`; never its source id. */
  itemId?: string,
) {
  return appApiRequest(
    "listItemActivity",
    `/api/plugins/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/activity`,
    {
      method: "POST",
      body: JSON.stringify(backlogItemActivityRequestSchema.parse(request)),
    },
    backlogItemActivityResultSchema,
    (unit) => {
      if (itemId) unit.set({ backlog_item: { id: itemId } });
    },
  );
}

/**
 * Creates an item in the connection's tracker for an agent (#1091). The local
 * API refuses it without Read and write agent access or with Create work
 * items off, a 403 that is never held: the agent hears why.
 */
export function createBacklogItemInSource(
  pluginId: string,
  connectionId: string,
  request: BacklogCreateItemRequest,
) {
  return appApiRequest(
    "createBacklogItemInSource",
    `/api/plugins/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/items`,
    {
      method: "POST",
      body: JSON.stringify(backlogCreateItemRequestSchema.parse(request)),
    },
    backlogCreateItemResultSchema,
  );
}

/** Writes an item's description, unless the source changed since it was read. */
export function writeBacklogDescription(
  pluginId: string,
  connectionId: string,
  request: BacklogWriteDescriptionRequest,
  /** For an agent, which the API checks against the connection's Agent access. */
  forAgent = false,
) {
  return appApiRequest(
    "writeBacklogDescription",
    `/api/plugins/${encodeURIComponent(pluginId)}/connections/${encodeURIComponent(connectionId)}/description-write${forAgent ? "?agent=1" : ""}`,
    {
      method: "POST",
      body: JSON.stringify(backlogWriteDescriptionRequestSchema.parse(request)),
    },
    backlogWriteDescriptionResultSchema,
  );
}

export function listBacklogImportCandidates() {
  return appApiRequest(
    "listBacklogImportCandidates",
    "/api/backlog/imports",
    undefined,
    backlogImportListResponseSchema,
  );
}

export function updateBacklogImportSelection(ids: string[], selected: boolean) {
  const payload = backlogImportSelectionUpdateSchema.parse({ ids, selected });
  return appApiRequest(
    "updateBacklogImportSelection",
    "/api/backlog/imports/selection",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    backlogImportSelectionResponseSchema,
  );
}

/** Dismisses staged items. The response's `undoToken` restores them. */
export function dismissBacklogImportCandidates(ids: string[]) {
  const payload = backlogImportDismissRequestSchema.parse({ ids });
  return appApiRequest(
    "dismissBacklogImportCandidates",
    "/api/backlog/imports/dismiss",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    backlogImportDismissResponseSchema,
  );
}

/** Puts the staged items of the last dismissal back in review. */
export async function restoreDismissedBacklogImports(undoToken: string) {
  const payload = backlogImportRestoreRequestSchema.parse({ undoToken });
  const { result } = await appApiRequest(
    "restoreDismissedBacklogImports",
    "/api/backlog/imports/restore",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    backlogImportRestoreResponseSchema,
  );
  return result;
}

/**
 * Takes the selected staged items out of Sync review, for
 * `importCommittedBacklogItems` to put in the backlog. With `ids`, those
 * staged items instead, and the selection stays as it is.
 */
export function commitSelectedBacklogImports(ids?: readonly string[]) {
  return appApiRequest(
    "commitSelectedBacklogImportsToLocalStore",
    "/api/backlog/imports/commit-selected",
    {
      method: "POST",
      body: JSON.stringify(ids ? { ids } : {}),
    },
    backlogImportCommitResponseSchema,
  );
}

/**
 * Puts staged items the local API let go of in the backlog: new ones are
 * added, those a backlog item matches update it. Its store commands keep
 * no Undo; an agent's import_staged_items runs it in one (#1171).
 */
export function importCommittedBacklogItems(items: BacklogImportCandidate[]) {
  const beforeImport = localStore.snapshot().workItems;
  const importResult = localStore.importSyncedWorkItems(items, {
    stateBucketOf: readStateBucketLookup(),
  });
  // Updating an item from review can put its description in conflict too.
  announceDescriptionConflicts(
    newDescriptionConflicts(beforeImport, localStore.snapshot().workItems),
  );
  return importResult;
}

/** Sync selected to backlog in Sync review: the selected staged items. */
export async function commitSelectedBacklogImportsToLocalStore() {
  const committed = await commitSelectedBacklogImports();
  return {
    ...importCommittedBacklogItems(committed.items),
    committedCount: committed.committedCount,
  };
}

export async function getAgentRunner() {
  return appApiRequest(
    "getAgentRunner",
    "/api/agents",
    undefined,
    agentRunnerOverviewSchema,
  );
}

export async function updateAgentRunnerSettings(
  patch: Partial<AgentRunnerSettings>,
) {
  return appApiRequest(
    "updateAgentRunnerSettings",
    "/api/agents/settings",
    { method: "POST", body: JSON.stringify(patch) },
    agentRunnerOverviewSchema,
  );
}

/**
 * Opens Ajour's Chrome window, or brings it up when it is open, so the user
 * can sign in to their tools there once (ADR 0032).
 */
export async function openAjourChrome() {
  return appApiRequest(
    "openAjourChrome",
    "/api/agents/browser/open",
    { method: "POST", body: "{}" },
    z.object({ started: z.boolean() }),
  );
}

/** Saves the settings every agent task of the plugin shares. */
export async function saveAgentTaskSettings(
  pluginId: string,
  values: PluginFieldValues,
  /** Secret settings to delete. A secret left empty in `values` keeps its saved value. */
  removeSecrets?: string[],
  /** The reminder date of each secret setting, in epoch ms. `null` clears one. */
  secretExpiry?: Record<string, number | null>,
) {
  return appApiRequest(
    "saveAgentTaskSettings",
    `/api/agents/plugins/${encodeURIComponent(pluginId)}/settings`,
    {
      method: "POST",
      body: JSON.stringify({
        values,
        ...(removeSecrets?.length ? { removeSecrets } : {}),
        ...(secretExpiry && Object.keys(secretExpiry).length > 0
          ? { secretExpiry }
          : {}),
      }),
    },
    agentRunnerOverviewSchema,
  );
}

export async function startAgentRun(request: PluginTaskRunRequest) {
  return appApiRequest(
    "startAgentRun",
    "/api/agent-runs",
    { method: "POST", body: JSON.stringify(request) },
    agentRunSchema,
  );
}

/**
 * Sends one message of an agent panel chat about the timesheet: a
 * `timesheet.chat` turn of the chat's own conversation, whose `agent-turn`
 * events stream the reply. It starts as a plugin task's run does, so it
 * shares that call's event. Refused with Ajour's sentence when no agent is
 * picked in Settings › Agents, or another turn can't be queued.
 */
export async function startTimesheetChat(request: TimesheetChatRequest) {
  return appApiRequest(
    "startAgentRun",
    "/api/agent-runs",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    },
    agentTurnSchema,
  );
}

export async function getMcpSettings() {
  return appApiRequest(
    "getMcpSettings",
    "/api/mcp/settings",
    undefined,
    mcpSettingsSchema,
  );
}

export async function updateMcpSettings(enabled: boolean) {
  return appApiRequest(
    "updateMcpSettings",
    "/api/mcp/settings",
    { method: "POST", body: JSON.stringify({ enabled }) },
    mcpSettingsSchema,
  );
}

/** Creates an agent client. The response holds its token, shown once. */
export async function createMcpClient(name: string) {
  return appApiRequest(
    "createMcpClient",
    "/api/mcp/clients",
    { method: "POST", body: JSON.stringify({ name }) },
    mcpClientCreateResponseSchema,
  );
}

export async function revokeMcpClient(clientId: string) {
  return appApiRequest(
    "revokeMcpClient",
    `/api/mcp/clients/${encodeURIComponent(clientId)}/revoke`,
    { method: "POST", body: "{}" },
    mcpSettingsSchema,
  );
}

export async function postMcpBridgeResult(result: BridgeToolResult) {
  return appApiRequest(
    "postMcpBridgeResult",
    "/api/mcp/bridge/results",
    { method: "POST", body: JSON.stringify(result) },
    mcpBridgeResultAckSchema,
  );
}

/**
 * Asks the local API to claim a call it sent with a claim (#796), before
 * the window acts on it. A refusal says why, and the window does nothing.
 */
export async function claimMcpBridgeCall(claim: BridgeClaimRequest) {
  return appApiRequest(
    "claimMcpBridgeCall",
    "/api/mcp/bridge/claims",
    { method: "POST", body: JSON.stringify(claim) },
    bridgeClaimResponseSchema,
  );
}

/** Answers an agent's open question. Returns the new agents snapshot. */
export async function answerAgentQuestion(questionId: string, text: string) {
  return appApiRequest(
    "answerAgentQuestion",
    `/api/mcp/questions/${encodeURIComponent(questionId)}/answer`,
    { method: "POST", body: JSON.stringify({ text }) },
    agentsSnapshotSchema,
  );
}

/** Ends an agent session the user no longer waits for. Returns the new snapshot. */
export async function dismissAgentSession(sessionId: string) {
  return appApiRequest(
    "dismissAgentSession",
    `/api/mcp/sessions/${encodeURIComponent(sessionId)}/dismiss`,
    { method: "POST", body: "{}" },
    agentsSnapshotSchema,
  );
}

/** Stops the agent run Ajour started. Returns the new snapshot. */
export async function stopAgentRun(runId: string) {
  return appApiRequest(
    "stopAgentRun",
    `/api/agent-runs/${encodeURIComponent(runId)}/stop`,
    { method: "POST", body: "{}" },
    agentsSnapshotSchema,
  );
}

/** Marks past agent errors and failures as seen. Returns the new snapshot. */
export async function markAgentsSeen() {
  return appApiRequest(
    "markAgentsSeen",
    "/api/mcp/seen",
    { method: "POST", body: "{}" },
    agentsSnapshotSchema,
  );
}

const scheduledTasksSchema = z.array(scheduledTaskSchema);
const scheduledTaskPath = (id: string) =>
  `/api/scheduled-tasks/${encodeURIComponent(id)}`;

/** Settings › Scheduled tasks (#1021), with each one's last run. */
export function listScheduledTasks() {
  return appApiRequest(
    "listScheduledTasks",
    "/api/scheduled-tasks",
    undefined,
    scheduledTasksSchema,
  );
}
export function addScheduledTask(input: ScheduledTaskInput) {
  return appApiRequest(
    "addScheduledTask",
    "/api/scheduled-tasks",
    { method: "POST", body: JSON.stringify(input) },
    scheduledTaskSchema,
  );
}
/** Changes only what `update` names, such as its switch. */
export function updateScheduledTask(id: string, update: ScheduledTaskUpdate) {
  return appApiRequest(
    "updateScheduledTask",
    scheduledTaskPath(id),
    { method: "POST", body: JSON.stringify(update) },
    scheduledTaskSchema,
    (unit) => {
      unit.set({
        scheduled_task: {
          id,
          ...(update.enabled !== undefined ? { enabled: update.enabled } : {}),
        },
      });
    },
  );
}
/** Removes a scheduled task, and answers the ones left. */
export function removeScheduledTask(id: string) {
  return appApiRequest(
    "removeScheduledTask",
    scheduledTaskPath(id),
    { method: "DELETE" },
    scheduledTasksSchema,
    (unit) => {
      unit.set({ scheduled_task: { id } });
    },
  );
}
/**
 * Undo on a chat's receipt of a scheduled task write (#1023): the local API
 * removes the task the chat added, or puts back the one it removed. Answers
 * the tasks after it; refused with 409 once the API no longer holds it.
 */
export function undoScheduledTaskWrite(token: string) {
  return appApiRequest(
    "undoScheduledTaskWrite",
    "/api/scheduled-tasks/undo",
    { method: "POST", body: JSON.stringify({ token }) },
    scheduledTasksSchema,
  );
}
/**
 * Claims one of a task's times, to run it or as skipped. Refused with 409
 * when that time already has a run, or a run of the task still goes: the
 * window then runs nothing.
 */
export function claimScheduledRun(id: string, claim: ScheduledRunClaim) {
  return appApiRequest(
    "claimScheduledRun",
    `${scheduledTaskPath(id)}/occurrences`,
    { method: "POST", body: JSON.stringify(claim) },
    scheduledTaskSchema,
    (unit) => {
      unit.set({
        scheduled_task: {
          id,
          outcome: claim.outcome,
          run_now: claim.kind === "now",
        },
      });
    },
  );
}
/** Records how a claimed run ended. */
export function endScheduledRun(id: string, end: ScheduledRunEnd) {
  return appApiRequest(
    "endScheduledRun",
    `${scheduledTaskPath(id)}/occurrences/end`,
    { method: "POST", body: JSON.stringify(end) },
    scheduledTaskSchema,
    (unit) => {
      unit.set({ scheduled_task: { id, outcome: end.outcome } });
    },
  );
}

export function listRepositoryFolders(projectId: string) {
  return appApiRequest(
    "listRepositoryFolders",
    `/api/projects/${encodeURIComponent(projectId)}/repository-folders`,
    undefined,
    repositoryFoldersSchema,
  );
}
export function removeRepositoryFolder(projectId: string, folderId: string) {
  return appApiRequest(
    "removeRepositoryFolder",
    `/api/projects/${encodeURIComponent(projectId)}/repository-folders/${encodeURIComponent(folderId)}`,
    { method: "DELETE" },
    repositoryFoldersSchema,
  );
}
export function useRepositoryFolder(projectId: string, folderId: string) {
  return appApiRequest(
    "useRepositoryFolder",
    `/api/projects/${encodeURIComponent(projectId)}/repository-folders/${encodeURIComponent(folderId)}/use`,
    { method: "POST" },
    repositoryFoldersSchema,
  );
}

export function listHandoffs() {
  return appApiRequest(
    "listHandoffs",
    "/api/handoffs",
    undefined,
    handoffsSnapshotSchema,
  );
}
/**
 * Starts a thread for an item. Answers the new handoff, with the worktree
 * it runs in beside its fields when Ajour started it in one (#860).
 */
export function startHandoff(input: HandoffStartRoute) {
  return appApiRequest(
    "startHandoff",
    "/api/handoffs",
    { method: "POST", body: JSON.stringify(input) },
    handoffStartAnswerSchema,
  );
}
/** The worktrees Ajour made for backlog items on this computer (#860). */
export function listWorktrees() {
  return appApiRequest(
    "listWorktrees",
    "/api/worktrees",
    undefined,
    worktreesSchema,
  );
}
/**
 * The item's worktrees whose folder is still on disk, newest first (#861):
 * the places a hand off of the item can start in again.
 */
export function listItemWorktrees(projectId: string, workItemId: string) {
  return appApiRequest(
    "listItemWorktrees",
    "/api/worktrees/item",
    {
      method: "POST",
      body: JSON.stringify(
        itemWorktreesRouteSchema.parse({ projectId, workItemId }),
      ),
    },
    worktreesSchema,
  );
}
/**
 * The worktrees of an item, of a project, or of this computer when the
 * scope names neither (#862), newest first, each with its status read from
 * git now and the path of its folder. With `finished`, each also says what
 * automatic clean up will do with it (#864).
 */
export function listWorktreeStatuses(scope: WorktreeStatusRequest) {
  return appApiRequest(
    "listWorktreeStatuses",
    "/api/worktrees/status",
    {
      method: "POST",
      body: JSON.stringify(worktreeStatusRouteSchema.parse(scope)),
    },
    listedWorktreesSchema,
  );
}
/**
 * Runs one round of automatic clean up (#864). `finished` holds, for each
 * finished item that has a worktree, when it became done, settled or
 * archived: the local API applies the rules and every safety check, and
 * answers what it removed and what it kept, with why.
 */
export function cleanUpWorktrees(request: WorktreeCleanUpRequest) {
  return appApiRequest(
    "cleanUpWorktrees",
    "/api/worktrees/clean-up",
    {
      method: "POST",
      body: JSON.stringify(worktreeCleanUpRouteSchema.parse(request)),
    },
    worktreeCleanUpAnswerSchema,
  );
}
/**
 * What deleting a worktree would lose (#862): its uncommitted files, the
 * threads still running in it, and its branch's commits on no remote.
 */
export function previewWorktreeDelete(id: string) {
  return appApiRequest(
    "previewWorktreeDelete",
    `/api/worktrees/${encodeURIComponent(id)}/delete-preview`,
    undefined,
    worktreeDeletePreviewSchema,
  );
}
/**
 * Deletes a worktree's folder, with its branch too when asked. Answers
 * every handoff as it is now: the worktree's stay, without it.
 * `fingerprint` is the preview's the user confirmed: the local API refuses
 * with `changed` when the worktree's git status no longer matches it (#857).
 */
export function deleteWorktree(
  id: string,
  deleteBranch: boolean,
  fingerprint: string,
) {
  return appApiRequest(
    "deleteWorktree",
    `/api/worktrees/${encodeURIComponent(id)}/delete`,
    {
      method: "POST",
      body: JSON.stringify(
        worktreeDeleteRouteSchema.parse({ deleteBranch, fingerprint }),
      ),
    },
    worktreeDeleteAnswerSchema,
  );
}
/** Drops the record of a worktree whose folder is gone. */
export function forgetWorktree(id: string) {
  return appApiRequest(
    "forgetWorktree",
    `/api/worktrees/${encodeURIComponent(id)}/forget`,
    { method: "POST", body: "{}" },
    worktreeForgetAnswerSchema,
  );
}
/**
 * Opens a worktree's folder in the terminal app or in the file manager.
 * The window names the worktree: the local API finds its folder.
 */
export function openWorktree(id: string, where: WorktreeOpenIn) {
  return appApiRequest(
    "openWorktree",
    `/api/worktrees/${encodeURIComponent(id)}/open`,
    {
      method: "POST",
      body: JSON.stringify(worktreeOpenRouteSchema.parse({ in: where })),
    },
    z.object({ ok: z.literal(true) }),
  );
}
/**
 * The branches a new worktree can start from in a repository folder
 * (#861), with the default source and the main folder's branch.
 */
export function listRepositoryBranches(projectId: string, folderId: string) {
  return appApiRequest(
    "listRepositoryBranches",
    `/api/projects/${encodeURIComponent(projectId)}/repository-folders/${encodeURIComponent(folderId)}/branches`,
    undefined,
    repositoryBranchesSchema,
  );
}
/** Settings › Worktrees, kept on this computer. */
export function getWorktreeSettings() {
  return appApiRequest(
    "getWorktreeSettings",
    "/api/worktrees/settings",
    undefined,
    worktreeSettingsSchema,
  );
}
/**
 * Changes Settings › Worktrees: only what `update` names, Start in or a
 * clean-up rule. Answers the settings as they are now.
 */
export function saveWorktreeSettings(update: WorktreeSettingsUpdate) {
  return appApiRequest(
    "saveWorktreeSettings",
    "/api/worktrees/settings",
    {
      method: "POST",
      body: JSON.stringify(worktreeSettingsUpdateSchema.parse(update)),
    },
    worktreeSettingsSchema,
  );
}
/**
 * Where a project's hand offs start on this computer (#864): its own
 * choice, when it has one, and the default of Settings › Worktrees.
 */
export function getProjectStartIn(projectId: string) {
  return appApiRequest(
    "getProjectStartIn",
    `/api/projects/${encodeURIComponent(projectId)}/start-in`,
    undefined,
    projectStartInSchema,
  );
}
/** Keeps a project's own Start in, or with null lets it follow Settings again. */
export function saveProjectStartIn(
  projectId: string,
  startIn: WorktreeStartIn | null,
) {
  return appApiRequest(
    "saveProjectStartIn",
    `/api/projects/${encodeURIComponent(projectId)}/start-in`,
    {
      method: "POST",
      body: JSON.stringify(projectStartInUpdateSchema.parse({ startIn })),
    },
    projectStartInSchema,
  );
}
export function refreshHandoffs(id?: string) {
  return appApiRequest(
    "refreshHandoffs",
    id
      ? `/api/handoffs/${encodeURIComponent(id)}/refresh`
      : "/api/handoffs/refresh",
    { method: "POST", body: "{}" },
    handoffRefreshResultSchema,
  );
}
export function removeHandoff(id: string) {
  return appApiRequest(
    "removeHandoff",
    `/api/handoffs/${encodeURIComponent(id)}`,
    { method: "DELETE" },
    handoffsSnapshotSchema,
  );
}
/**
 * Closes the handoff's thread in its tool, then forgets the handoff (#850).
 * Answers the handoffs left; a refusal keeps it, in the API's words.
 */
export function closeHandoff(id: string) {
  return appApiRequest(
    "closeHandoff",
    `/api/handoffs/${encodeURIComponent(id)}/close`,
    { method: "POST", body: "{}" },
    handoffsSnapshotSchema,
  );
}
/** Opens the handoff's thread: its link, else its resume command in a terminal. */
export function openHandoff(id: string) {
  return appApiRequest(
    "openHandoff",
    `/api/handoffs/${encodeURIComponent(id)}/open`,
    { method: "POST", body: "{}" },
    z.object({ opened: z.enum(["link", "terminal"]) }),
  );
}
/** Which of the plugin's tools this computer has, and why the others are missing. */
export function detectHandoffTools(pluginId: string, projectId: string) {
  return appApiRequest(
    "detectHandoffTools",
    `/api/plugins/${encodeURIComponent(pluginId)}/handoffs/detect`,
    { method: "POST", body: JSON.stringify({ projectId }) },
    detectToolsResultSchema,
  );
}
/**
 * The threads the project's repository folders hold whose title names one
 * of the item's keys, from each tool that lists its threads, less those
 * dismissed for the item. The API lists a folder at most once every few
 * minutes per tool.
 */
export function findHandoffThreads(
  projectId: string,
  workItemId: string,
  keys: readonly string[],
) {
  return appApiRequest(
    "findHandoffThreads",
    "/api/handoffs/threads",
    {
      method: "POST",
      body: JSON.stringify({ projectId, workItemId, keys }),
    },
    handoffThreadsResultSchema,
  );
}
/** Links a listed thread to the item, as a handoff refreshed right away. */
export function adoptHandoffThread(input: HandoffAdoptRoute) {
  return appApiRequest(
    "adoptHandoffThread",
    "/api/handoffs/adopt",
    { method: "POST", body: JSON.stringify(input) },
    handoffRecordSchema,
  );
}
/** "Not this one": the thread is offered to that item no more. */
export function dismissHandoffThread(input: HandoffThreadDismissal) {
  return appApiRequest(
    "dismissHandoffThread",
    "/api/handoffs/threads/dismiss",
    { method: "POST", body: JSON.stringify(input) },
    z.object({ ok: z.boolean() }),
  );
}
export function setHandoffVisibility(visible: boolean) {
  return appApiRequest(
    "setHandoffVisibility",
    "/api/handoffs/visibility",
    { method: "POST", body: JSON.stringify({ visible }) },
    z.object({ ok: z.boolean() }),
  );
}

export function getHandoffTemplates(pluginId: string) {
  return appApiRequest(
    "getHandoffTemplates",
    `/api/plugins/${encodeURIComponent(pluginId)}/handoffs/templates`,
    undefined,
    handoffTemplatesSchema,
  );
}
export function saveHandoffTemplates(
  pluginId: string,
  templates: HandoffTemplates,
) {
  return appApiRequest(
    "saveHandoffTemplates",
    `/api/plugins/${encodeURIComponent(pluginId)}/handoffs/templates`,
    { method: "POST", body: JSON.stringify(templates) },
    handoffTemplatesSchema,
  );
}
/** The connection each of a plugin's handoff tools hands off through. */
export function getHandoffToolConnections(pluginId: string) {
  return appApiRequest(
    "getHandoffToolConnections",
    `/api/plugins/${encodeURIComponent(pluginId)}/handoffs/connections`,
    undefined,
    handoffToolConnectionsSchema,
  );
}
export function saveHandoffToolConnections(
  pluginId: string,
  picks: HandoffToolConnections,
) {
  return appApiRequest(
    "saveHandoffToolConnections",
    `/api/plugins/${encodeURIComponent(pluginId)}/handoffs/connections`,
    { method: "POST", body: JSON.stringify(picks) },
    handoffToolConnectionsSchema,
  );
}
/** The plugin's handoff tools that are on, on this device (#760). */
export function getHandoffToolSwitches(pluginId: string) {
  return appApiRequest(
    "getHandoffToolSwitches",
    `/api/plugins/${encodeURIComponent(pluginId)}/handoffs/tools`,
    undefined,
    handoffEnabledToolsSchema,
  );
}
/** Turns one handoff tool on or off, and answers the tools now on. */
export function setHandoffToolEnabled(
  pluginId: string,
  toolId: string,
  enabled: boolean,
) {
  const payload = handoffToolSwitchSchema.parse({ toolId, enabled });
  return appApiRequest(
    "setHandoffToolEnabled",
    `/api/plugins/${encodeURIComponent(pluginId)}/handoffs/tools`,
    { method: "POST", body: JSON.stringify(payload) },
    handoffEnabledToolsSchema,
  );
}
export function getCommandAccess(pluginId: string) {
  return appApiRequest(
    "getCommandAccess",
    `/api/plugins/${encodeURIComponent(pluginId)}/command-access`,
    undefined,
    commandAccessSchema,
  );
}
export function updateCommandAccess(
  pluginId: string,
  change: { mode: CommandMode } | { remove: string },
) {
  return appApiRequest(
    "updateCommandAccess",
    `/api/plugins/${encodeURIComponent(pluginId)}/command-access`,
    { method: "POST", body: JSON.stringify(change) },
    commandAccessSchema,
  );
}
export function answerCommand(
  id: string,
  answer: "once" | "always" | "deny" | "deny-all",
) {
  return appApiRequest(
    "answerCommand",
    "/api/process/answer",
    { method: "POST", body: JSON.stringify({ id, answer }) },
    { parse: (value: unknown) => value },
  );
}
