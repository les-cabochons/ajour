import { z } from "zod";
import {
  handoffTemplateSchema,
  MAX_HANDOFF_PROMPT_CHARS,
  reviewTemplateSchema,
} from "./handoff-templates.ts";
import {
  handoffStartInSchema,
  worktreeCleanUpResultSchema,
  worktreeDeleteResultSchema,
  worktreeSchema,
} from "./worktrees.ts";

const id = z.string().min(1).max(200);
const text = z.string().max(20_000);

/** Whether a link is an https URL, the only kind a pull request may have. */
export function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}
const pullRequestSchema = z
  .object({
    url: z.string().max(2000),
    title: z.string().max(500).optional(),
  })
  .strict();
/** The states a tool reports for its thread. */
export const handoffReportedStateSchema = z.enum([
  "working",
  "needs-you",
  "ready",
  "done",
  "failed",
  "gone",
  "unknown",
]);
/**
 * A handoff's common state. `started` is Ajour's own, never a tool's: the
 * thread started in a tool that doesn't report its state (`followsState:
 * false`), so Ajour never reads it again.
 */
export const handoffStateSchema = z.enum([
  ...handoffReportedStateSchema.options,
  "started",
]);
// Opaque, bounded JSON supplied by the tool, including its own status and label.
export const handoffNativeSchema = z
  .record(z.unknown())
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= 4096,
    "Native state exceeds 4 KB serialized.",
  );
export const startHandoffRequestSchema = z
  .object({
    tool: id,
    folder: z.object({ id, name: z.string().min(1).max(500) }).strict(),
    /**
     * The repository folder `folder` is a worktree of (#857). Present only
     * when the tool starts in a worktree Ajour made, so absent in the main
     * folder and for a tool that makes its own worktree, whose `folder` is
     * the repository folder already. Its id resolves like any folder id, and
     * the folder outlives a start the tool refuses, when Ajour takes a new
     * worktree back. So it is where a tool sends the user for a step that
     * must last, such as trusting the folder.
     */
    repositoryFolder: z
      .object({ id, name: z.string().min(1).max(500) })
      .strict()
      .optional(),
    prompt: z.string().min(1).max(MAX_HANDOFF_PROMPT_CHARS),
    title: z.string().min(1).max(500),
    /**
     * The branch the thread works on. In a worktree Ajour made, it is
     * checked out there. A tool that makes its own worktree (`ownWorktree`)
     * creates it, and a start without one runs in the folder as it is. In
     * the main folder a tool without `ownWorktree` is still told the name,
     * as before worktrees, though Ajour creates no branch there.
     */
    branch: z.string().max(500).optional(),
    /**
     * What the new branch starts from, as git names it, such as
     * `origin/main` (#863). Only a tool that makes its own worktree
     * receives it, and always with `branch`: Start in said New worktree,
     * and this is the source the user chose, else the repository folder's
     * default one. Never a path or an id.
     */
    source: z.string().min(1).max(500).optional(),
    item: z
      .object({ key: z.string().max(500), url: z.string().max(2000) })
      .strict(),
    settings: z.record(
      z.union([z.string().max(32_768), z.number().finite(), z.boolean()]),
    ),
    /**
     * Where the tool's hooks post when its thread changes (#726): Ajour's
     * loopback address with this handoff's own token. A post only makes
     * Ajour refresh the handoff. A declared command receives it only
     * through a `hook-url` argument, which the host fills.
     */
    hook: z
      .object({ url: z.string().min(1).max(500) })
      .strict()
      .optional(),
  })
  .strict();
export const startHandoffResultSchema = z
  .object({
    threadId: id,
    link: z.string().max(2000).optional(),
    resume: z
      .object({
        command: id,
        args: z.record(z.union([z.string().max(32_768), z.number().finite()])),
      })
      .strict()
      .optional(),
    native: handoffNativeSchema,
  })
  .strict();
export const detectToolsResultSchema = z
  .object({
    tools: z
      .array(
        z
          .object({
            id,
            available: z.boolean(),
            version: z.string().max(200).optional(),
            reason: text.optional(),
          })
          .strict(),
      )
      .max(50),
  })
  .strict();
export const readHandoffStatesRequestSchema = z
  .object({
    tool: id,
    handoffs: z
      .array(
        z
          .object({
            id,
            threadId: id,
            folderId: id,
            native: handoffNativeSchema,
          })
          .strict(),
      )
      .max(1000),
  })
  .strict();
/**
 * A listing of a tool's recent threads in one repository folder, for
 * offering to link the ones whose title names an item's key. `since` is a
 * time in milliseconds; a tool may list threads changed after it only.
 */
export const listThreadsRequestSchema = z
  .object({
    tool: id,
    folder: z.object({ id }).strict(),
    since: z.number().finite().optional(),
    limit: z.number().int().min(1).max(200),
  })
  .strict();
/** One listed thread: what a start would have answered, with its title. */
export const listedThreadSchema = startHandoffResultSchema
  .extend({
    title: z.string().min(1).max(500),
    updatedAt: z.number().finite().optional(),
    /**
     * The thread's state as the listing saw it, read without side effects
     * (#857). Clean up reads it for a thread no handoff links, and never
     * asks `readHandoffStates`, which may act on the thread. Absent when the
     * tool doesn't know it while it lists.
     */
    state: handoffReportedStateSchema.optional(),
  })
  .strict();
export const listThreadsResultSchema = z
  .object({ threads: z.array(listedThreadSchema).max(200) })
  .strict();
/**
 * Closing one handoff's thread in its tool (#850), for a tool that declares
 * `closesThreads`. The handoff is as a state read sends it. The tool stops
 * the thread's work when it runs, then archives or deletes the thread as
 * the manifest says. A thread the tool no longer has counts as closed. A
 * refusal is thrown, in words the user reads.
 */
export const closeThreadRequestSchema = z
  .object({
    tool: id,
    handoff: readHandoffStatesRequestSchema.shape.handoffs.element,
  })
  .strict();
/** A close answers nothing: Ajour removes the handoff once it returns. */
export const closeThreadResultSchema = z.object({}).strict();
/** What closing does to a thread's conversation in its tool. */
export const handoffCloseKindSchema = z.enum(["archive", "delete"]);
export const handoffUpdateSchema = z
  .object({
    id,
    state: handoffReportedStateSchema,
    link: z.string().max(2000).optional(),
    native: handoffNativeSchema,
    title: z.string().min(1).max(500).optional(),
    branch: z.string().max(500).optional(),
    // A tool's answer may list any link: the API drops the ones that aren't
    // https before it stores them, and the record refuses them.
    pullRequests: z.array(pullRequestSchema).max(100).optional(),
  })
  .strict();
export const readHandoffStatesResultSchema = z
  .array(handoffUpdateSchema)
  .max(1000);
/** The verdicts a review can carry. */
export const reviewVerdictSchema = z.enum([
  "approve",
  "comment",
  "request_changes",
]);
export type ReviewVerdict = z.infer<typeof reviewVerdictSchema>;

/**
 * The model a review bot says it runs, which signs everything Ajour sends
 * for it: a name, not free text, so nothing can ride past the guard in the
 * signature (#997 review).
 */
export const reviewBotAgentSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(
    /^[\p{L}\p{N}][\p{L}\p{N} ._()+-]*$/u,
    "A model's name: letters, digits, spaces and . _ ( ) + - only.",
  );

/** The verdict a review bot's tool proposed (#988): Ajour decides what goes. */
export const reviewBotProposalSchema = z
  .object({
    verdict: reviewVerdictSchema,
    summary: z.string().max(4_000).optional(),
    /** The model the bot said it runs, which signs what is sent. */
    agent: reviewBotAgentSchema.optional(),
    at: z.number().finite(),
  })
  .strict();
export type ReviewBotProposal = z.infer<typeof reviewBotProposalSchema>;

/**
 * What the review bot did once its thread ended (#988): the review it sent,
 * that it kept the drafts, that the head moved, or why sending failed.
 */
export const reviewBotResultSchema = z
  .object({
    outcome: z.enum([
      "approved",
      "commented",
      "changes_requested",
      "kept",
      "head_moved",
      "failed",
    ]),
    /** Why an approval or request for changes went as a comment, or why it was kept. */
    reasons: z.array(z.string().max(500)).max(20).optional(),
    /** The rule that decided it, by its place in the policy, from 1. */
    rule: z.number().int().positive().optional(),
    error: z.string().max(2_000).optional(),
    at: z.number().finite(),
  })
  .strict();
export type ReviewBotResult = z.infer<typeof reviewBotResultSchema>;

/** The window's word on a bot run's send (#988). */
export const reviewBotResultRequestSchema = reviewBotResultSchema.omit({
  at: true,
});

export const handoffRecordSchema = startHandoffResultSchema.extend({
  id,
  pluginId: id,
  toolId: id,
  /**
   * The connection the handoff runs through, for a tool that uses one. A
   * session id is only meaningful on its own server, so every later read
   * goes through the same connection.
   */
  connectionId: id.optional(),
  workItemId: id,
  projectId: id,
  /** The repository folder, also for a handoff that runs in a worktree. */
  folderId: id,
  /**
   * The pull request a review handoff reviews (#984), by Deck's key, and
   * the head it reviews. Its `projectId` is `DECK_REVIEW_PROJECT_ID`, its
   * `workItemId` is made from the key, and its `folderId` is the Deck
   * worktree at the head. Absent for a backlog item's handoff.
   */
  pullRequest: z
    .object({
      key: z.string().min(1).max(2_000),
      head: z.string().min(1).max(120),
      /**
       * The Deck worktree's folder, which the broker resolves `folderId`
       * to while it is still one of Deck's worktrees.
       */
      root: z.string().min(1).max(4_000),
      /** The review bot started it, not the user (#987). */
      bot: z.literal(true).optional(),
      /** The verdict the bot's tool proposed with `propose_verdict` (#988). */
      proposal: reviewBotProposalSchema.optional(),
      /** What Ajour sent once the bot's thread ended (#988). */
      result: reviewBotResultSchema.optional(),
    })
    .strict()
    .optional(),
  /**
   * The worktree the handoff runs in (#860), when Ajour started it in one.
   * The tool then receives this id as the handoff's folder. Absent, the
   * handoff runs in the repository folder.
   */
  worktreeId: id.optional(),
  /**
   * The thread runs in a worktree its tool made for it (#863): the start
   * gave the tool a branch and a source, and Ajour made none. Ajour
   * doesn't list, delete or clean that worktree. Absent for a thread the
   * tool started in the main folder, and for one Ajour didn't start.
   */
  ownWorktree: z.literal(true).optional(),
  title: z.string().min(1).max(500),
  branch: z.string().max(500).optional(),
  pullRequests: z
    .array(
      pullRequestSchema.extend({
        url: pullRequestSchema.shape.url.refine(
          isHttpsUrl,
          "A pull request link must be https.",
        ),
      }),
    )
    .max(100)
    .optional(),
  startedAt: z.number().finite(),
  state: handoffStateSchema,
  checkedAt: z.number().finite(),
  paused: z
    .object({ reason: text, since: z.number().finite() })
    .strict()
    .optional(),
  changedAt: z.number().finite(),
  history: z
    .array(
      z
        .object({
          state: handoffStateSchema,
          status: z.string().max(64).optional(),
          label: z.string().max(200).optional(),
          at: z.number().finite(),
        })
        .strict(),
    )
    .max(50),
});
export const handoffsSnapshotSchema = z.array(handoffRecordSchema);
/**
 * What the start route answers (#860): the new handoff, with where Ajour
 * started it beside its fields. `worktree` is the worktree it runs in, new
 * or the item's earlier one. `sourceStale` says the fetch failed, so a new
 * worktree's branch starts from the last fetched copy of its source.
 * `source` is the source a tool that made its own worktree was told (#863),
 * which has no `worktree` to name it.
 */
export const handoffStartAnswerSchema = handoffRecordSchema.extend({
  worktree: worktreeSchema.optional(),
  source: z.string().min(1).max(500).optional(),
  sourceStale: z.literal(true).optional(),
  /**
   * The process's prompt couldn't be used, so the Item prompt was (#1088):
   * the window says so with the start.
   */
  notice: z.string().min(1).max(500).optional(),
});
export type HandoffStartAnswer = z.infer<typeof handoffStartAnswerSchema>;
/**
 * What deleting a worktree answers (#862): what it did, and every handoff
 * as it is now. The worktree's handoffs stay and no longer name it.
 */
export const worktreeDeleteAnswerSchema = worktreeDeleteResultSchema.extend({
  handoffs: handoffsSnapshotSchema,
});
export type WorktreeDeleteAnswer = z.infer<typeof worktreeDeleteAnswerSchema>;
/**
 * What a clean-up round answers (#864): what it removed and what it kept,
 * and every handoff as it is now. A removed worktree's handoffs stay and
 * no longer name it.
 */
export const worktreeCleanUpAnswerSchema = worktreeCleanUpResultSchema.extend({
  handoffs: handoffsSnapshotSchema,
});
export type WorktreeCleanUpAnswer = z.infer<typeof worktreeCleanUpAnswerSchema>;
/** What forgetting a worktree answers: every handoff as it is now. */
export const worktreeForgetAnswerSchema = z
  .object({ handoffs: handoffsSnapshotSchema })
  .strict();
export const handoffRefreshResultSchema = z.object({
  handoffs: handoffsSnapshotSchema,
  failures: z.array(
    z.object({
      pluginId: id,
      toolId: id,
      projectId: id,
      connectionId: id.optional(),
      reason: z.string(),
    }),
  ),
});
/**
 * The most open items a spec's hand off carries (#1088): far past what a
 * spec holds. The prompt's own limit decides how many `{{spec.items}}`
 * fits (`resolveHandoff`).
 */
export const MAX_SPEC_HANDOFF_ITEMS = 10_000;
export const handoffStartRouteSchema = z
  .object({
    pluginId: id,
    toolId: id,
    /**
     * The connection to hand off through, for a tool that uses one. Absent,
     * the connection the tool's settings picked.
     */
    connectionId: id.optional(),
    folderId: id,
    projectId: id,
    workItemId: id,
    projectName: z.string().max(500),
    item: z
      .object({
        key: z.string().max(500),
        title: z.string().min(1).max(500),
        description: z.string().max(1_048_576).optional(),
        url: z.string().max(2000),
        type: z.string().max(500),
        parent: z
          .object({ key: z.string().max(500), title: z.string().max(500) })
          .strict()
          .optional(),
      })
      .strict(),
    /**
     * The process profile's prompt for the item's level (#1088): its spec
     * prompt for a spec, its item prompt for a backlog item. It stands in
     * for a template the user didn't write. Absent outside a process.
     */
    profilePrompt: z.string().trim().min(1).max(2000).optional(),
    /**
     * Present when the item is a spec (#1088): the Spec set fills, and
     * `{{spec.items}}` lists these open items in blocking order, every one
     * of them or the start is refused.
     */
    spec: z
      .object({
        items: z
          .array(
            z
              .object({
                key: z.string().max(500),
                title: z.string().max(500),
                url: z.string().max(2000),
              })
              .strict(),
          )
          .max(MAX_SPEC_HANDOFF_ITEMS),
      })
      .strict()
      .optional(),
    /**
     * Where this hand off starts (#861), with the source and the branch of
     * a new worktree. Absent, the API decides: the item's newest worktree
     * in the folder, else what Settings › Worktrees says.
     */
    startIn: handoffStartInSchema.optional(),
    promptOverride: z.string().min(1).max(MAX_HANDOFF_PROMPT_CHARS).optional(),
    /**
     * The user agreed to send a spec's open items to this tool (#1088). A
     * start whose prompt, title or branch holds them is refused without it
     * (`specItemsConsent` in the refusal), whatever the window thought.
     */
    specItemsConsent: z.literal(true).optional(),
    /**
     * Review prompt's text began from templates that sent the spec's open
     * items (#1088): the start needs `specItemsConsent` for it, whatever
     * this start fills.
     */
    promptOverrideSendsSpecItems: z.literal(true).optional(),
    settings: startHandoffRequestSchema.shape.settings,
  })
  .strict();
/**
 * A review handoff's project (#984): a pull request belongs to none, and
 * the folders its tool starts in are Deck's worktrees at a head.
 */
export const DECK_REVIEW_PROJECT_ID = "deck-review";

/**
 * Hands a pull request to a handoff tool for a review (#984). The window
 * sends what the sync knows of it: the local API keeps no pull request
 * facts. The tool starts in Deck's worktree at `head`, in the user's clone.
 */
export const deckReviewHandoffStartSchema = z
  .object({
    pluginId: id,
    toolId: id,
    connectionId: id.optional(),
    /** Deck's key of the pull request. */
    pullRequest: z.string().min(1).max(2_000),
    head: z.string().trim().min(1).max(120),
    facts: z
      .object({
        title: z.string().min(1).max(1_000),
        url: z.string().max(2_000),
        author: z.string().max(500),
        branch: z.string().max(400).optional(),
        base: z.string().max(400).optional(),
      })
      .strict(),
    /** Where the repository is cloned from, as the sync read it. */
    clone: z
      .object({
        repositoryIdentity: z.object({
          cloneUrls: z.array(z.string().trim().min(1).max(2_000)).min(1).max(4),
          source: z
            .object({
              repository: z.string().min(1).max(240),
              cloneUrls: z
                .array(z.string().trim().min(1).max(2_000))
                .min(1)
                .max(4),
            })
            .optional(),
        }),
        headRef: z.string().trim().min(1).max(400).optional(),
      })
      .strict(),
    promptOverride: z.string().min(1).max(MAX_HANDOFF_PROMPT_CHARS).optional(),
    /**
     * The review policy's instructions for this pull request (#986), which
     * fill `{{review.policy}}`: the window keeps the policy.
     */
    reviewPolicy: z.string().max(65_536).optional(),
    /** The review bot starts it, not the user (#987). */
    bot: z.literal(true).optional(),
  })
  .strict();
export type DeckReviewHandoffStart = z.infer<
  typeof deckReviewHandoffStartSchema
>;

/**
 * Why the start route refused a start, beside the tool's reason (#819).
 * `branchExists`: the branch Ajour asked for already exists, so the window
 * looks for the item's listed thread to offer for linking. `setting`: the
 * tool refused the value of one of its own text settings, so the window asks
 * for it, with what the manifest says of it, and hands off again with the
 * answer. `value` is the value refused, when the start named one.
 */
export const handoffStartRefusalSchema = z.object({
  error: z.string(),
  /**
   * A review handoff needs the user's clone of the repository first
   * (#984): the window offers to choose it.
   */
  cloneNotChosen: z.literal(true).optional(),
  branchExists: z.literal(true).optional(),
  /**
   * What the start sends holds a spec's open items, and the user hasn't
   * agreed to send them to this tool (#1088): the window asks, then starts
   * again.
   */
  specItemsConsent: z.literal(true).optional(),
  setting: z
    .object({
      id: z.string().min(1).max(120),
      label: z.string().min(1).max(120),
      helpText: z.string().max(500).optional(),
      value: z.string().max(500).optional(),
    })
    .strict()
    .optional(),
});
export type HandoffStartRefusal = z.infer<typeof handoffStartRefusalSchema>;

/**
 * The tool settings a repository folder's starts use (#819), by setting id:
 * the answers a start in that folder sent and the tool accepted. A start's
 * own settings win over them.
 */
export const handoffFolderSettingsSchema =
  startHandoffRequestSchema.shape.settings.refine(
    (value) => Object.keys(value).length <= 50,
    "At most 50 settings.",
  );
export type HandoffFolderSettings = z.infer<typeof handoffFolderSettingsSchema>;

/**
 * The connection each tool of one plugin hands off through, by tool id: the
 * tool's settings pick it, and detection runs for it.
 */
export const handoffToolConnectionsSchema = z
  .record(z.string().regex(/^[a-z][a-z0-9-]{0,79}$/), id)
  .refine((value) => Object.keys(value).length <= 50, "At most 50 tools.");
export type HandoffToolConnections = z.infer<
  typeof handoffToolConnectionsSchema
>;
/** Whether a tool hands off through one of its plugin's connections. */
export const handoffToolConnectionSchema = z
  .enum(["required", "none"])
  .default("none");
export type Handoff = z.infer<typeof handoffRecordSchema>;
export type HandoffState = z.infer<typeof handoffStateSchema>;

/**
 * Whether a handoff's thread may still run: its tool works or waits on the
 * user, never reports its state, or can't be read now. A review bot run in
 * one of these states still takes its comments and its verdict, and holds
 * its repository against a second run (#988).
 */
export function handoffMayRun(state: HandoffState): boolean {
  return (
    state === "working" ||
    state === "needs-you" ||
    state === "started" ||
    state === "unknown"
  );
}

/**
 * What a handoff tool can do, in the order the plugin's page lists them:
 * every tool starts threads; `followsState` reads their state; `listsThreads`
 * finds the user's own; `hooks` makes state change within seconds;
 * `closesThreads` closes them in the tool, keeping or deleting them;
 * `ownWorktree` says the tool makes its own git worktree.
 */
export const handoffToolFeatureLabels = {
  "starts-threads": "Starts threads",
  "follows-state": "Follows state",
  "finds-threads": "Finds threads",
  "updates-within-seconds": "Updates within seconds",
  "closes-threads": "Closes threads",
  "deletes-threads": "Deletes threads",
  "makes-own-worktree": "Makes its own worktree",
} as const;
export type HandoffToolFeature = keyof typeof handoffToolFeatureLabels;
export type HandoffCloseKind = z.infer<typeof handoffCloseKindSchema>;

export function handoffToolFeatures(tool: {
  followsState?: boolean;
  listsThreads?: boolean;
  hooks?: boolean;
  closesThreads?: HandoffCloseKind;
  ownWorktree?: boolean;
}): HandoffToolFeature[] {
  return [
    "starts-threads" as const,
    ...(tool.followsState !== false ? ["follows-state" as const] : []),
    ...(tool.listsThreads ? ["finds-threads" as const] : []),
    ...(tool.hooks ? ["updates-within-seconds" as const] : []),
    ...(tool.closesThreads === "archive" ? ["closes-threads" as const] : []),
    ...(tool.closesThreads === "delete" ? ["deletes-threads" as const] : []),
    ...(tool.ownWorktree ? ["makes-own-worktree" as const] : []),
  ];
}
export type StartHandoffRequest = z.infer<typeof startHandoffRequestSchema>;
export type StartHandoffResult = z.infer<typeof startHandoffResultSchema>;
export type DetectToolsResult = z.infer<typeof detectToolsResultSchema>;
export type ReadHandoffStatesRequest = z.infer<
  typeof readHandoffStatesRequestSchema
>;
export type ReadHandoffStatesResult = z.infer<
  typeof readHandoffStatesResultSchema
>;
export type HandoffUpdate = z.infer<typeof handoffUpdateSchema>;
export type ListThreadsRequest = z.infer<typeof listThreadsRequestSchema>;
export type ListThreadsResult = z.infer<typeof listThreadsResultSchema>;
export type CloseThreadRequest = z.infer<typeof closeThreadRequestSchema>;
export type CloseThreadResult = z.infer<typeof closeThreadResultSchema>;
export type HandoffStartRoute = z.infer<typeof handoffStartRouteSchema>;

/** A handoff tool's id, as its plugin's manifest declares it. */
export const handoffToolIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,79}$/);
/** Turns one of a plugin's handoff tools on or off on this device (#760). */
export const handoffToolSwitchSchema = z
  .object({ toolId: handoffToolIdSchema, enabled: z.boolean() })
  .strict();
/** The ids of a plugin's handoff tools that are on, on this device. */
export const handoffEnabledToolsSchema = z
  .object({ enabled: z.array(handoffToolIdSchema).max(50) })
  .strict();
export type HandoffToolSwitch = z.infer<typeof handoffToolSwitchSchema>;
export type HandoffEnabledTools = z.infer<typeof handoffEnabledToolsSchema>;

/** Saved tool ids as a list of distinct valid ids, in their saved order. */
export function normalizeEnabledHandoffTools(values: unknown[]): string[] {
  return [
    ...new Set(
      values.filter(
        (value): value is string =>
          handoffToolIdSchema.safeParse(value).success,
      ),
    ),
  ].slice(0, 50);
}

/**
 * The tools on, of those the manifest declares, in manifest order. A saved
 * id the plugin no longer declares counts for nothing until it does again.
 */
export function enabledHandoffToolsOf(
  tools: readonly { id: string }[],
  enabled: readonly string[],
): string[] {
  return tools.filter((tool) => enabled.includes(tool.id)).map((t) => t.id);
}

export function handoffCapabilitySchema<
  T extends z.ZodType<{ secret?: boolean }>,
>(fieldSchema: T) {
  return z
    .object({
      promptTemplate: handoffTemplateSchema.optional(),
      /** The plugin's Review prompt, for a pull request's review (#983). */
      reviewPromptTemplate: reviewTemplateSchema.optional(),
      tools: z
        .array(
          z
            .object({
              id: handoffToolIdSchema,
              label: z.string().min(1).max(120),
              iconSvg: z.string().min(1).max(20000),
              settings: z
                .array(fieldSchema)
                .max(50)
                .refine(
                  (fields) => fields.every((f) => !f.secret),
                  "Handoff settings cannot contain secrets.",
                ),
              /**
               * `required`: every operation for this tool runs through one
               * of the plugin's connections, which the tool's settings pick.
               */
              connection: handoffToolConnectionSchema,
              /**
               * The plugin answers `listThreads` for this tool, so Ajour can
               * offer to link threads whose title names an item's key.
               */
              listsThreads: z.boolean().optional(),
              /**
               * The plugin answers `readHandoffStates` for this tool. False
               * for a tool that can only start a thread: its handoffs stay
               * `started`, and Ajour never reads or polls them.
               */
              followsState: z.boolean().default(true),
              /**
               * The tool's threads post the start's hook URL when their
               * state changes, so they update within seconds. Valid only
               * when the plugin declares a command with a `hook-url` slot
               * and the tool follows state.
               */
              hooks: z.boolean().default(false),
              /**
               * The plugin answers `closeThread` for this tool (#850).
               * `archive`: the tool keeps the conversation where the user
               * can reopen it. `delete`: the tool deletes it for good, so
               * Ajour asks first. Absent, Ajour only forgets its record.
               */
              closesThreads: handoffCloseKindSchema.optional(),
              /**
               * The tool makes its own git worktree for a thread (#859).
               * Ajour makes no worktree for it (#860): a hand off to it
               * starts in the repository folder, with the branch.
               */
              ownWorktree: z.boolean().optional(),
            })
            .strict(),
        )
        .min(1)
        .max(50)
        .refine(
          (tools) => new Set(tools.map((t) => t.id)).size === tools.length,
          "Tool ids must be unique.",
        ),
    })
    .strict()
    .optional();
}
