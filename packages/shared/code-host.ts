import { z } from "zod";

/*
 * The code host capability: a plugin provides the user's pull requests as
 * provider-neutral facts and carries out the user's reviews, comments and
 * merges. Ajour derives the pull request lifecycle from the facts. See ADR
 * 0002 and ADR 0003, and docs/specs/2026-10-11-code-host-pull-requests-design.md.
 *
 * Times are Unix milliseconds. A repository is its full name in the code
 * host, such as "acme/api".
 */

const idSchema = z.string().trim().min(1).max(400);
const timeSchema = z.number().int().nonnegative();
const repositorySchema = z.string().trim().min(1).max(240);
const pullRequestNumberSchema = z.number().int().positive();
const bodySchema = z.string().max(65_536);
const pathSchema = z.string().min(1).max(1_000);
const shaSchema = z.string().trim().min(1).max(120);

export const codeHostUserSchema = z.object({
  login: z.string().trim().min(1).max(120),
  displayName: z.string().trim().max(240).optional(),
  /** The code host marks the account as a bot, such as Dependabot. */
  isBot: z.boolean(),
  avatarUrl: z.string().url().optional(),
});
export type CodeHostUser = z.infer<typeof codeHostUserSchema>;

export const codeHostReviewVerdictSchema = z.enum([
  "approved",
  "changes_requested",
  "commented",
  "dismissed",
]);
export type CodeHostReviewVerdict = z.infer<typeof codeHostReviewVerdictSchema>;

export const codeHostReviewRequestSchema = z.object({
  kind: z.enum(["user", "team"]),
  name: z.string().trim().min(1).max(240),
  /** The request is for the user, directly or through one of their teams. */
  includesViewer: z.boolean(),
});
export type CodeHostReviewRequest = z.infer<typeof codeHostReviewRequestSchema>;

export const codeHostReviewRequestEventSchema = z.object({
  id: idSchema,
  author: codeHostUserSchema,
  createdAt: timeSchema,
  includesViewer: z.boolean(),
});
export type CodeHostReviewRequestEvent = z.infer<
  typeof codeHostReviewRequestEventSchema
>;

export const codeHostReviewFactSchema = z.object({
  id: idSchema,
  author: codeHostUserSchema,
  verdict: codeHostReviewVerdictSchema,
  submittedAt: timeSchema,
  mentionsViewer: z.boolean().optional(),
});
export type CodeHostReviewFact = z.infer<typeof codeHostReviewFactSchema>;

export const codeHostCommentFactSchema = z.object({
  id: idSchema,
  author: codeHostUserSchema,
  createdAt: timeSchema,
  /** Review thread the comment belongs to. Absent for conversation comments. */
  threadId: idSchema.optional(),
  mentionsViewer: z.boolean(),
});
export type CodeHostCommentFact = z.infer<typeof codeHostCommentFactSchema>;

export const codeHostPullRequestStateSchema = z.enum([
  "open",
  "merged",
  "closed",
]);
export type CodeHostPullRequestState = z.infer<
  typeof codeHostPullRequestStateSchema
>;

export const codeHostCheckStateSchema = z.enum([
  "none",
  "pending",
  "success",
  "failure",
]);
export type CodeHostCheckState = z.infer<typeof codeHostCheckStateSchema>;

/** One reviewer's current vote on a pull request. */
export const codeHostApprovalVoteSchema = z.enum([
  "approved",
  "changes_requested",
  /** Azure DevOps only: the reviewer rejected the pull request. */
  "rejected",
  /** Asked to review, and hasn't voted yet. */
  "none",
]);
export type CodeHostApprovalVote = z.infer<typeof codeHostApprovalVoteSchema>;

export const codeHostApprovalSchema = z.object({
  /** A person, or a team or group asked to review. */
  reviewer: codeHostUserSchema,
  vote: codeHostApprovalVoteSchema,
  /** The code host's policy requires this reviewer's approval. */
  required: z.boolean().optional(),
});
export type CodeHostApproval = z.infer<typeof codeHostApprovalSchema>;

export const codeHostMergeabilitySchema = z.enum([
  "mergeable",
  "conflicting",
  "unknown",
]);
export type CodeHostMergeability = z.infer<typeof codeHostMergeabilitySchema>;

export const codeHostMergeMethodSchema = z.enum(["merge", "squash", "rebase"]);
export type CodeHostMergeMethod = z.infer<typeof codeHostMergeMethodSchema>;

/** Identifies a pull request in a code host connection. */
export const codeHostPullRequestRefSchema = z.object({
  repository: repositorySchema,
  number: pullRequestNumberSchema,
});
export type CodeHostPullRequestRef = z.infer<
  typeof codeHostPullRequestRefSchema
>;

/**
 * A clone address, HTTPS or SSH. Deck never matches or fetches one that
 * carries a password, a query or a transport helper (`clone-identity.ts`).
 */
const cloneUrlSchema = z.string().trim().min(1).max(2_000);

/**
 * Where a pull request's repository is cloned from, so Deck finds the
 * user's local clone of it (#795). `source` is the fork the pull request
 * comes from, when it isn't the repository itself.
 */
export const codeHostRepositoryIdentitySchema = z.object({
  cloneUrls: z.array(cloneUrlSchema).min(1).max(4),
  source: z
    .object({
      repository: repositorySchema,
      cloneUrls: z.array(cloneUrlSchema).min(1).max(4),
    })
    .optional(),
});
export type CodeHostRepositoryIdentity = z.infer<
  typeof codeHostRepositoryIdentitySchema
>;

export const codeHostPullRequestSummarySchema =
  codeHostPullRequestRefSchema.extend({
    id: idSchema,
    url: z.string().url(),
    title: z.string().trim().min(1).max(1_000),
    author: codeHostUserSchema,
    state: codeHostPullRequestStateSchema,
    draft: z.boolean(),
    createdAt: timeSchema,
    updatedAt: timeSchema,
    closedAt: timeSchema.optional(),
  });
export type CodeHostPullRequestSummary = z.infer<
  typeof codeHostPullRequestSummarySchema
>;

/**
 * A label on a pull request. `color` is its six-digit hex color without
 * "#", as GitHub gives it; Azure DevOps tags have none.
 */
export const codeHostLabelSchema = z.object({
  name: z.string().trim().min(1).max(200),
  color: z
    .string()
    .regex(/^[0-9a-fA-F]{6}$/u)
    .optional(),
});
export type CodeHostLabel = z.infer<typeof codeHostLabelSchema>;

export const codeHostPullRequestFactsSchema =
  codeHostPullRequestSummarySchema.extend({
    viewerIsAuthor: z.boolean(),
    headSha: shaSchema,
    /**
     * The branch the pull request merges into, such as `main`. Optional,
     * so pull requests stored before it was added still read.
     */
    baseRef: z.string().trim().min(1).max(400).optional(),
    /** The branch the pull request comes from, such as `feature/login`. */
    headRef: z.string().trim().min(1).max(400).optional(),
    /**
     * The commit of `baseRef` the head was based on, so Deck sees a lower
     * layer of a stack that moved since (#788). Optional, so pull requests
     * stored before it was added still read.
     */
    baseSha: shaSchema.optional(),
    /** Optional, so pull requests stored before it was added still read. */
    repositoryIdentity: codeHostRepositoryIdentitySchema.optional(),
    lastPushedAt: timeSchema,
    /** Missing attribution must not trigger a return for a possibly own push. */
    lastPushActor: codeHostUserSchema.optional(),
    reviewRequests: z.array(codeHostReviewRequestSchema).max(100),
    /** Request events distinguish a re-request while the same reviewer is pending. */
    reviewRequestEvents: z
      .array(codeHostReviewRequestEventSchema)
      .max(500)
      .optional(),
    reviews: z.array(codeHostReviewFactSchema).max(500),
    comments: z.array(codeHostCommentFactSchema).max(2_000),
    checks: codeHostCheckStateSchema,
    mergeability: codeHostMergeabilitySchema,
    /**
     * Each reviewer's current vote, one entry per reviewer. Optional, so
     * pull requests stored before it was added still read.
     */
    approvals: z.array(codeHostApprovalSchema).max(100).optional(),
    /**
     * The labels the code host shows on the pull request, GitHub's labels or
     * Azure DevOps' tags, in its order. Deck lists, searches and filters by
     * them. Optional, so pull requests stored before it was added still read.
     */
    labels: z.array(codeHostLabelSchema).max(100).optional(),
    /**
     * The lines the pull request adds and removes, when the code host counts
     * them cheaply. Optional: Azure DevOps doesn't.
     */
    additions: z.number().int().nonnegative().optional(),
    deletions: z.number().int().nonnegative().optional(),
    /**
     * The pull request is set to merge on its own once its requirements
     * pass: GitHub's auto-merge or merge queue, Azure DevOps' auto-complete.
     * Optional, so pull requests stored before it was added, and plugins
     * that don't send it, still read.
     */
    merging: z.boolean().optional(),
  });
export type CodeHostPullRequestFacts = z.infer<
  typeof codeHostPullRequestFactsSchema
>;

export const codeHostSyncRequestSchema = z.object({
  /**
   * Pull requests Ajour already tracks. The plugin returns a tracked pull
   * request that closed, so Ajour sees it close. A tracked open pull request
   * missing from the result no longer passes the connection's filters, or the
   * token can no longer see it.
   */
  tracked: z.array(codeHostPullRequestRefSchema).max(1_000),
});
export type CodeHostSyncRequest = z.infer<typeof codeHostSyncRequestSchema>;

export const codeHostSyncResultSchema = z.object({
  viewer: codeHostUserSchema,
  /**
   * The code host instance the connection talks to, such as
   * "https://github.com". Never secret. With `viewer`, it lets Ajour
   * recognize a replacement connection to the same account.
   */
  instanceUrl: z.string().url().optional(),
  pullRequests: z.array(codeHostPullRequestFactsSchema).max(1_000),
});
export type CodeHostSyncResult = z.infer<typeof codeHostSyncResultSchema>;

export const codeHostFileStatusSchema = z.enum([
  "added",
  "modified",
  "removed",
  "renamed",
  "copied",
]);

export const codeHostChangedFileSchema = z.object({
  path: pathSchema,
  previousPath: pathSchema.optional(),
  status: codeHostFileStatusSchema,
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  /** Unified diff hunks. Absent for binary files or when too large. */
  patch: z.string().max(2_000_000).optional(),
  binary: z.boolean(),
});
export type CodeHostChangedFile = z.infer<typeof codeHostChangedFileSchema>;

export const codeHostContentRequestSchema = codeHostPullRequestRefSchema;
export type CodeHostContentRequest = z.infer<
  typeof codeHostContentRequestSchema
>;

export const codeHostContentResultSchema = z.object({
  headSha: shaSchema,
  baseSha: shaSchema,
  files: z.array(codeHostChangedFileSchema).max(3_000),
});
export type CodeHostContentResult = z.infer<typeof codeHostContentResultSchema>;

export const codeHostFileContentRequestSchema = z.object({
  repository: repositorySchema,
  sha: shaSchema,
  path: pathSchema,
});
export type CodeHostFileContentRequest = z.infer<
  typeof codeHostFileContentRequestSchema
>;

export const codeHostFileContentResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), content: z.string().max(5_000_000) }),
  z.object({ kind: z.literal("binary") }),
  z.object({ kind: z.literal("missing") }),
]);
export type CodeHostFileContentResult = z.infer<
  typeof codeHostFileContentResultSchema
>;

/** The most file versions one `getFileContents` call names (#1008). */
export const CODE_HOST_FILE_BATCH_LIMIT = 50;

/**
 * Several file versions read in one operation (#1008), so a pull request
 * opens without starting a plugin run for each file. Deck reads a version
 * the plugin answers `unread` alone, with `getFileContent`.
 */
export const codeHostFileContentsRequestSchema = z.object({
  repository: repositorySchema,
  files: z
    .array(z.object({ sha: shaSchema, path: pathSchema }))
    .min(1)
    .max(CODE_HOST_FILE_BATCH_LIMIT),
});
export type CodeHostFileContentsRequest = z.infer<
  typeof codeHostFileContentsRequestSchema
>;

/**
 * One answer per file version asked for, in the same order. `unread` is a
 * version the plugin didn't read, as one that would take its answer past
 * the size an operation may return.
 */
export const codeHostFileContentsResultSchema = z.object({
  files: z
    .array(
      z.union([
        codeHostFileContentResultSchema,
        z.object({ kind: z.literal("unread") }),
      ]),
    )
    .max(CODE_HOST_FILE_BATCH_LIMIT),
});
export type CodeHostFileContentsResult = z.infer<
  typeof codeHostFileContentsResultSchema
>;

export const codeHostThreadCommentSchema = z.object({
  id: idSchema,
  author: codeHostUserSchema,
  body: bodySchema,
  createdAt: timeSchema,
  updatedAt: timeSchema.optional(),
});
export type CodeHostThreadComment = z.infer<typeof codeHostThreadCommentSchema>;

export const codeHostDiffSideSchema = z.enum(["base", "head"]);
export type CodeHostDiffSide = z.infer<typeof codeHostDiffSideSchema>;

export const codeHostReviewThreadSchema = z.object({
  id: idSchema,
  path: pathSchema,
  side: codeHostDiffSideSchema,
  /** Absent when the thread no longer maps to a line of the latest diff. */
  line: z.number().int().positive().optional(),
  startLine: z.number().int().positive().optional(),
  resolved: z.boolean(),
  outdated: z.boolean(),
  comments: z.array(codeHostThreadCommentSchema).min(1).max(500),
});
export type CodeHostReviewThread = z.infer<typeof codeHostReviewThreadSchema>;

export const codeHostTimelineEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("comment"),
    id: idSchema,
    author: codeHostUserSchema,
    body: bodySchema,
    createdAt: timeSchema,
  }),
  z.object({
    kind: z.literal("review"),
    id: idSchema,
    author: codeHostUserSchema,
    verdict: codeHostReviewVerdictSchema,
    body: bodySchema,
    createdAt: timeSchema,
  }),
  z.object({
    kind: z.literal("commit"),
    sha: shaSchema,
    headline: z.string().max(1_000),
    authorName: z.string().max(240),
    createdAt: timeSchema,
  }),
  /** Any other event, already phrased by the plugin, such as "renamed the title". */
  z.object({
    kind: z.literal("event"),
    id: idSchema,
    actor: codeHostUserSchema.optional(),
    text: z.string().min(1).max(1_000),
    createdAt: timeSchema,
  }),
]);
export type CodeHostTimelineEvent = z.infer<typeof codeHostTimelineEventSchema>;

export const codeHostConversationRequestSchema = codeHostPullRequestRefSchema;
export type CodeHostConversationRequest = z.infer<
  typeof codeHostConversationRequestSchema
>;

export const codeHostConversationResultSchema = z.object({
  description: bodySchema,
  timeline: z.array(codeHostTimelineEventSchema).max(5_000),
  threads: z.array(codeHostReviewThreadSchema).max(2_000),
  viewedPaths: z.array(pathSchema).max(3_000),
  mergeMethods: z.array(codeHostMergeMethodSchema).max(3),
});
export type CodeHostConversationResult = z.infer<
  typeof codeHostConversationResultSchema
>;

/** One check's state, a commit status or a policy, as the code host shows it. */
export const codeHostCheckRunStateSchema = z.enum([
  /** Queued, running or expected. */
  "pending",
  "success",
  /** Failed, errored, timed out or cancelled. */
  "failure",
  /** Skipped, neutral or not applicable: it neither passed nor failed. */
  "skipped",
]);
export type CodeHostCheckRunState = z.infer<typeof codeHostCheckRunStateSchema>;

export const codeHostCheckSchema = z.object({
  name: z.string().trim().min(1).max(500),
  state: codeHostCheckRunStateSchema,
  /** The check's page, on the code host or in its CI. */
  url: z.string().url().max(2_000).optional(),
});
export type CodeHostCheck = z.infer<typeof codeHostCheckSchema>;

export const codeHostChecksRequestSchema = codeHostPullRequestRefSchema;
export type CodeHostChecksRequest = z.infer<typeof codeHostChecksRequestSchema>;

/** The checks on the pull request's head, in the code host's order. */
export const codeHostChecksResultSchema = z.object({
  checks: z.array(codeHostCheckSchema).max(500),
});
export type CodeHostChecksResult = z.infer<typeof codeHostChecksResultSchema>;

/**
 * A ticket a pull request is linked to: a GitHub issue it closes or is
 * linked to, or an Azure DevOps work item. Deck heads the pull request's
 * summary with the first one's title.
 */
export const codeHostLinkedTicketSchema = z.object({
  /** The issue's number, or the work item's id. */
  number: z.number().int().positive(),
  /** The issue's repository. Absent for a work item. */
  repository: repositorySchema.optional(),
  title: z.string().trim().min(1).max(1_000),
  /** As the code host stores it: Markdown on GitHub, HTML on Azure DevOps. */
  body: bodySchema,
  /** The ticket's page on the code host. */
  url: z.string().url().max(2_000),
  /** The code host's own name for its state, such as "Open", "Closed" or "Active". */
  state: z.string().trim().min(1).max(100),
});
export type CodeHostLinkedTicket = z.infer<typeof codeHostLinkedTicketSchema>;

export const codeHostLinkedTicketsRequestSchema = codeHostPullRequestRefSchema;
export type CodeHostLinkedTicketsRequest = z.infer<
  typeof codeHostLinkedTicketsRequestSchema
>;

/** The pull request's linked tickets, in the code host's order. */
export const codeHostLinkedTicketsResultSchema = z.object({
  tickets: z.array(codeHostLinkedTicketSchema).max(50),
});
export type CodeHostLinkedTicketsResult = z.infer<
  typeof codeHostLinkedTicketsResultSchema
>;

/** A commit a version brought, as its timeline or iteration lists it. */
export const codeHostVersionCommitSchema = z.object({
  sha: shaSchema,
  headline: z.string().max(1_000),
  authorName: z.string().max(240),
  createdAt: timeSchema,
});
export type CodeHostVersionCommit = z.infer<typeof codeHostVersionCommitSchema>;

/**
 * One version of a pull request: a push on GitHub, an iteration on Azure
 * DevOps. Deck's versions bar lists them, and compares the one the user
 * reviewed with the latest.
 */
export const codeHostVersionSchema = z.object({
  /** From 1, in push order: v1, v2… An iteration keeps its own number. */
  number: z.number().int().positive(),
  /** The pull request's head once the version was pushed. */
  headSha: shaSchema,
  /**
   * Where this head met the target branch, the base its diff is read from.
   * Absent when the code host doesn't say: Deck then uses the base of the
   * pull request's head.
   */
  baseSha: shaSchema.optional(),
  pushedAt: timeSchema,
  /** The push rewrote the branch: a force push, or a rebase. */
  forced: z.boolean().optional(),
  /**
   * The commits the version brought, oldest first. A rewrite brings the
   * commits of its new head that no earlier version had.
   */
  commits: z.array(codeHostVersionCommitSchema).max(250),
});
export type CodeHostVersion = z.infer<typeof codeHostVersionSchema>;

export const codeHostVersionsRequestSchema = codeHostPullRequestRefSchema;
export type CodeHostVersionsRequest = z.infer<
  typeof codeHostVersionsRequestSchema
>;

/**
 * The pull request's versions, oldest first, numbered in that order. The
 * last is the pull request's head.
 */
export const codeHostVersionsResultSchema = z.object({
  versions: z.array(codeHostVersionSchema).max(500),
  /**
   * What the code host calls a version, as Deck's versions bar names them:
   * Pushes, or Iterations. A push when absent.
   */
  versionName: z.enum(["push", "iteration"]).optional(),
});
export type CodeHostVersionsResult = z.infer<
  typeof codeHostVersionsResultSchema
>;

export const codeHostBrowseRequestSchema = z.object({
  repository: repositorySchema.optional(),
  state: z.enum(["open", "merged", "closed", "all"]).default("all"),
  author: z.string().trim().min(1).max(120).optional(),
  text: z.string().trim().min(1).max(240).optional(),
  cursor: z.string().min(1).max(1_000).optional(),
});
export type CodeHostBrowseRequest = z.input<typeof codeHostBrowseRequestSchema>;

export const codeHostBrowseResultSchema = z.object({
  items: z.array(codeHostPullRequestSummarySchema).max(100),
  nextCursor: z.string().min(1).max(1_000).optional(),
});
export type CodeHostBrowseResult = z.infer<typeof codeHostBrowseResultSchema>;

/** A comment anchored to lines of the diff at `headSha`. */
export const codeHostLineAnchorSchema = z.object({
  path: pathSchema,
  side: codeHostDiffSideSchema,
  line: z.number().int().positive(),
  startLine: z.number().int().positive().optional(),
});
export type CodeHostLineAnchor = z.infer<typeof codeHostLineAnchorSchema>;

/**
 * A write's name across tries and restarts (#784). The local API runs the
 * writes that share one a connection at a time.
 */
const submissionFields = {
  /**
   * Names this post across tries and restarts. On a retry the plugin first
   * finds what an earlier try left and sends only what the code host
   * doesn't hold yet, so Retry after a lost answer posts nothing twice.
   */
  submissionId: z
    .string()
    .regex(/^[\w-]{1,100}$/)
    .optional(),
  /**
   * Set on a retry only: when the first try with this `submissionId` was
   * sent, in milliseconds since the epoch, by this computer's clock. A
   * hint only, as the clocks may disagree: the plugin looks for what that
   * try posted whatever its time, and treats an unmarked post of the
   * user's from around then on as maybe it.
   */
  firstTriedAt: z.number().int().nonnegative().optional(),
};

/**
 * A retry the code host can't settle: something the user posted since the
 * first try may be it, but nothing there names this submission. The user
 * decides whether to post again, as a new submission.
 */
const uncertainSchema = z.object({ uncertain: z.literal(true) });

export const codeHostSubmitReviewRequestSchema =
  codeHostPullRequestRefSchema.extend({
    headSha: shaSchema,
    verdict: z.enum(["approve", "request_changes", "comment"]),
    body: bodySchema.optional(),
    comments: z
      .array(codeHostLineAnchorSchema.extend({ body: bodySchema.min(1) }))
      .max(500),
    ...submissionFields,
  });
export type CodeHostSubmitReviewRequest = z.infer<
  typeof codeHostSubmitReviewRequestSchema
>;

/** Where a review or comment shows on the code host, when the plugin knows. */
const postedUrlSchema = z.string().url().max(2_000).optional();

export const codeHostSubmitReviewResultSchema = z.union([
  z.object({
    reviewId: idSchema,
    url: postedUrlSchema,
    /**
     * The comments and the summary were posted, and the vote wasn't: new
     * commits arrived while the review was sending, and an approval counts
     * for code the user didn't read. The user reviews them and votes again.
     * A code host whose vote is bound to a head, as GitHub's is, never
     * answers it.
     */
    voteWithheld: z.object({ reason: z.literal("new_commits") }).optional(),
  }),
  uncertainSchema,
]);
export type CodeHostSubmitReviewResult = z.infer<
  typeof codeHostSubmitReviewResultSchema
>;

/** A single comment: on the conversation, or on lines when `anchor` is set. */
export const codeHostPostCommentRequestSchema =
  codeHostPullRequestRefSchema.extend({
    body: bodySchema.min(1),
    anchor: codeHostLineAnchorSchema.extend({ headSha: shaSchema }).optional(),
    ...submissionFields,
  });
export type CodeHostPostCommentRequest = z.infer<
  typeof codeHostPostCommentRequestSchema
>;

export const codeHostCommentResultSchema = z.object({
  commentId: idSchema,
  url: postedUrlSchema,
});

export const codeHostPostCommentResultSchema = z.union([
  codeHostCommentResultSchema,
  uncertainSchema,
]);
export type CodeHostPostCommentResult = z.infer<
  typeof codeHostPostCommentResultSchema
>;

/** A reply at the end of a review thread, named like a comment (#785). */
export const codeHostReplyRequestSchema = codeHostPullRequestRefSchema.extend({
  threadId: idSchema,
  body: bodySchema.min(1),
  ...submissionFields,
});
export type CodeHostReplyRequest = z.infer<typeof codeHostReplyRequestSchema>;

/**
 * Deletes one of the user's comments or replies, by the `commentId` its
 * post answered (#796): Deck's chat offers it on the action line of what it
 * posted. A comment already gone counts as deleted.
 */
export const codeHostDeleteCommentRequestSchema =
  codeHostPullRequestRefSchema.extend({ commentId: idSchema });
export type CodeHostDeleteCommentRequest = z.infer<
  typeof codeHostDeleteCommentRequestSchema
>;

export const codeHostDeleteCommentResultSchema = z.object({
  deleted: z.literal(true),
});

export const codeHostResolveThreadRequestSchema =
  codeHostPullRequestRefSchema.extend({
    threadId: idSchema,
    resolved: z.boolean(),
  });
export type CodeHostResolveThreadRequest = z.infer<
  typeof codeHostResolveThreadRequestSchema
>;

export const codeHostResolveThreadResultSchema = z.object({
  resolved: z.boolean(),
});

export const codeHostSetFileViewedRequestSchema =
  codeHostPullRequestRefSchema.extend({
    path: pathSchema,
    viewed: z.boolean(),
    /**
     * The head the user viewed the file at. Marking it viewed is refused
     * once the pull request moved on, so the code host never shows as
     * viewed code the user didn't read.
     */
    headSha: shaSchema,
  });
export type CodeHostSetFileViewedRequest = z.infer<
  typeof codeHostSetFileViewedRequestSchema
>;

export const codeHostSetFileViewedResultSchema = z.object({
  viewed: z.boolean(),
});

export const codeHostUpdatePullRequestRequestSchema =
  codeHostPullRequestRefSchema
    .extend({
      title: z.string().trim().min(1).max(1_000).optional(),
      draft: z.boolean().optional(),
    })
    .refine(
      (request) => request.title !== undefined || request.draft !== undefined,
      "A pull request update needs a title, a draft state or both.",
    );
export type CodeHostUpdatePullRequestRequest = z.infer<
  typeof codeHostUpdatePullRequestRequestSchema
>;

export const codeHostUpdatePullRequestResultSchema = z.object({
  title: z.string().trim().min(1).max(1_000),
  draft: z.boolean(),
});

export const codeHostMergeRequestSchema = codeHostPullRequestRefSchema.extend({
  method: codeHostMergeMethodSchema,
  /** The head the user reviewed. The code host refuses the merge if it moved. */
  headSha: shaSchema,
  commitTitle: z.string().trim().min(1).max(1_000).optional(),
  commitMessage: bodySchema.optional(),
});
export type CodeHostMergeRequest = z.infer<typeof codeHostMergeRequestSchema>;

export const codeHostMergeResultSchema = z.object({
  mergeCommitSha: shaSchema.optional(),
});

/**
 * Every code host operation, keyed by the function name the plugin exports.
 * Each export receives the connection and the parsed request.
 */
export const codeHostOperations = {
  syncPullRequests: {
    request: codeHostSyncRequestSchema,
    result: codeHostSyncResultSchema,
  },
  getPullRequestContent: {
    request: codeHostContentRequestSchema,
    result: codeHostContentResultSchema,
  },
  getFileContent: {
    request: codeHostFileContentRequestSchema,
    result: codeHostFileContentResultSchema,
  },
  getFileContents: {
    request: codeHostFileContentsRequestSchema,
    result: codeHostFileContentsResultSchema,
  },
  getPullRequestConversation: {
    request: codeHostConversationRequestSchema,
    result: codeHostConversationResultSchema,
  },
  getChecks: {
    request: codeHostChecksRequestSchema,
    result: codeHostChecksResultSchema,
  },
  getLinkedTickets: {
    request: codeHostLinkedTicketsRequestSchema,
    result: codeHostLinkedTicketsResultSchema,
  },
  getPullRequestVersions: {
    request: codeHostVersionsRequestSchema,
    result: codeHostVersionsResultSchema,
  },
  browsePullRequests: {
    request: codeHostBrowseRequestSchema,
    result: codeHostBrowseResultSchema,
  },
  submitReview: {
    request: codeHostSubmitReviewRequestSchema,
    result: codeHostSubmitReviewResultSchema,
  },
  postComment: {
    request: codeHostPostCommentRequestSchema,
    result: codeHostPostCommentResultSchema,
  },
  replyToThread: {
    request: codeHostReplyRequestSchema,
    result: codeHostPostCommentResultSchema,
  },
  deleteComment: {
    request: codeHostDeleteCommentRequestSchema,
    result: codeHostDeleteCommentResultSchema,
  },
  setThreadResolved: {
    request: codeHostResolveThreadRequestSchema,
    result: codeHostResolveThreadResultSchema,
  },
  setFileViewed: {
    request: codeHostSetFileViewedRequestSchema,
    result: codeHostSetFileViewedResultSchema,
  },
  updatePullRequest: {
    request: codeHostUpdatePullRequestRequestSchema,
    result: codeHostUpdatePullRequestResultSchema,
  },
  mergePullRequest: {
    request: codeHostMergeRequestSchema,
    result: codeHostMergeResultSchema,
  },
} as const;

export type CodeHostOperation = keyof typeof codeHostOperations;

export const codeHostOperationSchema = z.enum(
  Object.keys(codeHostOperations) as [
    CodeHostOperation,
    ...CodeHostOperation[],
  ],
);

export type CodeHostOperationRequest<Operation extends CodeHostOperation> =
  z.input<(typeof codeHostOperations)[Operation]["request"]>;
export type CodeHostOperationResult<Operation extends CodeHostOperation> =
  z.infer<(typeof codeHostOperations)[Operation]["result"]>;
