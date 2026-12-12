import {
  codeHostPullRequestFactsSchema,
  isCapabilityActive,
} from "@ajour/shared";
import { connectionAccessAllows } from "@ajour/shared/connection-access";
import { z } from "zod";
import type {
  CodeHostPullRequestFacts,
  CodeHostSyncResult,
  PluginsOverview,
} from "@ajour/shared";

export type PullRequestReason =
  | "review-requested"
  | "changes-requested"
  | "new-reply"
  | "mentioned"
  | "new-review"
  | "new-comment"
  | "manual";

/**
 * How Deck says why a pull request is on the user's plate: its label, the
 * sidebar's short form (none for "On your plate", which needs none
 * there), and a row's, with who put it there when known: "Review requested
 * by bob".
 */
export const PULL_REQUEST_REASONS: Record<
  PullRequestReason,
  { label: string; short?: string; by: (name?: string) => string }
> = {
  "review-requested": {
    label: "Review requested",
    short: "Review",
    by: (name) => (name ? `Review requested by ${name}` : "Review requested"),
  },
  "changes-requested": {
    label: "New commits after your change request",
    short: "New commits",
    by: (name) => (name ? `New commits by ${name}` : "New commits"),
  },
  "new-reply": {
    label: "New reply",
    short: "Reply",
    by: (name) => (name ? `Reply from ${name}` : "New reply"),
  },
  mentioned: {
    label: "You were mentioned",
    short: "Mention",
    by: (name) => (name ? `Mentioned by ${name}` : "You were mentioned"),
  },
  "new-review": {
    label: "New review",
    short: "New review",
    by: (name) => (name ? `Review from ${name}` : "New review"),
  },
  "new-comment": {
    label: "New comment",
    short: "Comment",
    by: (name) => (name ? `Comment from ${name}` : "New comment"),
  },
  manual: { label: "On your plate", by: () => "On your plate" },
};

/** Why a pull request is on the user's plate, as Deck says it. */
export const PULL_REQUEST_REASON_LABELS = Object.fromEntries(
  Object.entries(PULL_REQUEST_REASONS).map(([reason, { label }]) => [
    reason,
    label,
  ]),
) as Record<PullRequestReason, string>;

/** Sync facts contain no description, patches, or comment bodies. */
export interface LocalPullRequest {
  _id: string;
  pluginId: string;
  pluginName: string;
  connectionId: string;
  connectionLabel: string;
  viewerLogin: string;
  /** The code host instance, such as "https://github.com". */
  instanceUrl?: string;
  facts: CodeHostPullRequestFacts;
  status: "active" | "settled";
  activeAt: number;
  reason?: PullRequestReason;
  snoozedUntil?: number;
  returnedAt?: number;
  lastActionAt?: number;
  closedAt?: number;
  missingFromSync: boolean;
  /**
   * The version the user last reviewed, by its head, as Deck's versions bar
   * worked it out or a review sent from Deck set it (#787).
   */
  reviewed?: { headSha: string; at: number };
}

export const CLOSED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const sameLogin = (left: string, right: string) =>
  left.toLowerCase() === right.toLowerCase();
const refKey = (facts: { repository: string; number: number }) =>
  JSON.stringify([facts.repository.toLowerCase(), facts.number]);

/**
 * The plugins whose pull requests show, each with the connections whose
 * access includes pull requests. A plugin whose every connection leaves
 * them off shows none.
 */
export function enabledCodeHostGroups(overview: PluginsOverview | null) {
  return overview?.pluginsEnabled === false
    ? []
    : (overview?.connectionGroups ?? []).flatMap((group) => {
        if (
          !isCapabilityActive(group, "codeHost") ||
          group.plugin.unavailableReason !== undefined
        ) {
          return [];
        }
        const connections = group.connections.filter((connection) =>
          connectionAccessAllows(group, connection, "syncPullRequests"),
        );
        if (connections.length === group.connections.length) return [group];
        return connections.length > 0 ? [{ ...group, connections }] : [];
      });
}

export function isPullRequestSnoozed(item: LocalPullRequest, now: number) {
  return item.status === "active" && (item.snoozedUntil ?? 0) > now;
}

export function isPullRequestReturned(item: LocalPullRequest, now: number) {
  return (
    item.status === "active" &&
    !isPullRequestSnoozed(item, now) &&
    (item.returnedAt !== undefined ||
      (item.snoozedUntil !== undefined && item.snoozedUntil <= now))
  );
}

export function selectVisiblePullRequests(
  items: readonly LocalPullRequest[],
  overview: PluginsOverview | null,
  now: number,
) {
  const connections = new Set(
    enabledCodeHostGroups(overview).flatMap((group) =>
      group.connections.map((connection) =>
        JSON.stringify([group.plugin.id, connection.id]),
      ),
    ),
  );
  return items.filter(
    (item) =>
      !item.missingFromSync &&
      connections.has(JSON.stringify([item.pluginId, item.connectionId])) &&
      (item.facts.state === "open" ||
        now - (item.closedAt ?? now) < CLOSED_RETENTION_MS),
  );
}

/**
 * The open pull requests on the user's plate: active and not snoozed,
 * longest waiting first. Deck's badge follows its sections instead
 * (`deckBadgeItems`).
 */
export function selectPullRequestsOnPlate(
  items: readonly LocalPullRequest[],
  now: number,
) {
  return items
    .filter(
      (item) =>
        item.facts.state === "open" &&
        item.status === "active" &&
        !item.missingFromSync &&
        !isPullRequestSnoozed(item, now),
    )
    .sort((a, b) => a.activeAt - b.activeAt || a._id.localeCompare(b._id));
}

/** The most pull requests one Deck preload takes. */
const PRELOADS_PER_SYNC = 20;

/**
 * The pull requests of a connection Deck preloads after its sync (#781):
 * those on the user's plate, at the head the sync saw, so the content cache
 * can answer without the code host. It reads the plate, not Deck's
 * sections: a sync runs outside the window, and what is new for the user
 * is what they open next.
 */
export function selectPullRequestsToPreload(
  items: readonly LocalPullRequest[],
  source: { pluginId: string; connectionId: string },
  now: number,
) {
  return selectPullRequestsOnPlate(
    items.filter(
      (item) =>
        item.pluginId === source.pluginId &&
        item.connectionId === source.connectionId,
    ),
    now,
  )
    .slice(0, PRELOADS_PER_SYNC)
    .map((item) => ({
      repository: item.facts.repository,
      number: item.facts.number,
      headSha: item.facts.headSha,
    }));
}

function unsettlingEvent(
  previous: LocalPullRequest,
  next: CodeHostPullRequestFacts,
  viewerLogin: string,
) {
  const own = (login: string) => sameLogin(login, viewerLogin);
  const afterAction = (at: number) => at > (previous.lastActionAt ?? -1);
  const events: Array<{ at: number; reason: PullRequestReason }> = [];
  const old = previous.facts;
  const newComments = next.comments.filter(
    (comment) =>
      !old.comments.some((seen) => seen.id === comment.id) &&
      !own(comment.author.login) &&
      !comment.author.isBot &&
      afterAction(comment.createdAt),
  );
  const newReviews = next.reviews.filter(
    (review) =>
      !old.reviews.some((seen) => seen.id === review.id) &&
      !own(review.author.login) &&
      afterAction(review.submittedAt),
  );
  if (next.viewerIsAuthor) {
    events.push(
      ...newReviews.map((review) => ({
        at: review.submittedAt,
        reason: "new-review" as const,
      })),
    );
    events.push(
      ...newComments.map((comment) => ({
        at: comment.createdAt,
        reason: "new-comment" as const,
      })),
    );
  } else {
    const requests =
      next.reviewRequestEvents?.filter(
        (event) =>
          event.includesViewer &&
          !own(event.author.login) &&
          afterAction(event.createdAt) &&
          !old.reviewRequestEvents?.some((seen) => seen.id === event.id),
      ) ?? [];
    events.push(
      ...requests.map((event) => ({
        at: event.createdAt,
        reason: "review-requested" as const,
      })),
    );
    // Providers without request event facts can still report an observed new request.
    if (
      !next.reviewRequestEvents &&
      next.reviewRequests.some(
        (request) =>
          request.includesViewer &&
          !old.reviewRequests.some(
            (seen) =>
              seen.includesViewer &&
              seen.kind === request.kind &&
              sameLogin(seen.name, request.name),
          ),
      )
    ) {
      events.push({ at: next.updatedAt, reason: "review-requested" });
    }
    for (const comment of newComments) {
      if (comment.mentionsViewer)
        events.push({ at: comment.createdAt, reason: "mentioned" });
      else if (
        sameLogin(comment.author.login, next.author.login) &&
        comment.threadId &&
        [...old.comments, ...next.comments].some(
          (participation) =>
            participation.threadId === comment.threadId &&
            own(participation.author.login) &&
            participation.createdAt < comment.createdAt,
        )
      ) {
        events.push({ at: comment.createdAt, reason: "new-reply" });
      }
    }
    events.push(
      ...newReviews
        .filter((review) => review.mentionsViewer && !review.author.isBot)
        .map((review) => ({
          at: review.submittedAt,
          reason: "mentioned" as const,
        })),
    );
    const ownReviews = next.reviews
      .filter(
        (review) => own(review.author.login) && review.verdict !== "dismissed",
      )
      .sort((a, b) => b.submittedAt - a.submittedAt);
    if (
      (old.headSha !== next.headSha ||
        (!old.lastPushActor && next.lastPushActor)) &&
      ownReviews[0]?.verdict === "changes_requested" &&
      next.lastPushedAt > ownReviews[0].submittedAt &&
      afterAction(next.lastPushedAt) &&
      next.lastPushActor &&
      !own(next.lastPushActor.login)
    ) {
      events.push({ at: next.lastPushedAt, reason: "changes-requested" });
    }
  }
  return events.sort((a, b) => b.at - a.at)[0];
}

export function reconcilePullRequests(
  items: readonly LocalPullRequest[],
  source: {
    pluginId: string;
    pluginName: string;
    connectionId: string;
    connectionLabel: string;
  },
  result: CodeHostSyncResult,
  options: {
    now: number;
    createId: () => string;
    changesEndSnoozeEarly: boolean;
    /**
     * Keeps a closed pull request past the days closed ones are kept, such
     * as one with a draft review still to post or discard.
     */
    keep?: (ref: {
      pluginId: string;
      connectionId: string;
      repository: string;
      number: number;
    }) => boolean;
  },
): LocalPullRequest[] {
  const kept = (pullRequest: {
    pluginId: string;
    connectionId: string;
    facts: { repository: string; number: number };
  }) =>
    options.keep?.({
      pluginId: pullRequest.pluginId,
      connectionId: pullRequest.connectionId,
      repository: pullRequest.facts.repository,
      number: pullRequest.facts.number,
    }) === true;
  const inConnection = (item: LocalPullRequest) =>
    item.pluginId === source.pluginId &&
    item.connectionId === source.connectionId;
  const previous = new Map(
    items.filter(inConnection).map((item) => [refKey(item.facts), item]),
  );
  const received = new Set<string>();
  const imported = result.pullRequests.flatMap((facts): LocalPullRequest[] => {
    const key = refKey(facts);
    if (received.has(key)) return [];
    received.add(key);
    const old = previous.get(key);
    const requested = facts.reviewRequests.some(
      (request) => request.includesViewer,
    );
    const closedAt =
      facts.state === "open"
        ? undefined
        : (facts.closedAt ?? old?.closedAt ?? options.now);
    if (
      closedAt !== undefined &&
      options.now - closedAt >= CLOSED_RETENTION_MS &&
      !kept({ ...source, facts })
    )
      return [];
    const initial: LocalPullRequest = old ?? {
      ...source,
      _id: options.createId(),
      viewerLogin: result.viewer.login,
      facts,
      status: requested && !facts.viewerIsAuthor ? "active" : "settled",
      activeAt:
        facts.reviewRequestEvents
          ?.filter(
            (event) =>
              event.includesViewer &&
              !sameLogin(event.author.login, result.viewer.login),
          )
          .reduce(
            (latest, event) => Math.max(latest, event.createdAt),
            facts.createdAt,
          ) ?? facts.createdAt,
      reason:
        requested && !facts.viewerIsAuthor ? "review-requested" : undefined,
      missingFromSync: false,
    };
    const event = old
      ? unsettlingEvent(old, facts, result.viewer.login)
      : undefined;
    let next: LocalPullRequest = {
      ...initial,
      ...source,
      viewerLogin: result.viewer.login,
      ...(result.instanceUrl ? { instanceUrl: result.instanceUrl } : {}),
      facts,
      closedAt,
      missingFromSync: false,
    };
    if (event && facts.state === "open") {
      next = {
        ...next,
        status: "active",
        reason: event.reason,
        activeAt: initial.status === "settled" ? event.at : initial.activeAt,
        returnedAt:
          initial.status === "settled" ||
          isPullRequestSnoozed(initial, options.now)
            ? options.now
            : initial.returnedAt,
        snoozedUntil: options.changesEndSnoozeEarly
          ? undefined
          : initial.snoozedUntil,
      };
    }
    if (facts.state !== "open")
      next = { ...next, snoozedUntil: undefined, returnedAt: undefined };
    return [next];
  });
  return [
    ...items.filter(
      (item) =>
        !inConnection(item) &&
        (item.closedAt === undefined ||
          options.now - item.closedAt < CLOSED_RETENTION_MS ||
          kept(item)),
    ),
    ...items
      .filter(
        (item) =>
          inConnection(item) &&
          !received.has(refKey(item.facts)) &&
          (item.closedAt === undefined ||
            options.now - item.closedAt < CLOSED_RETENTION_MS ||
            kept(item)),
      )
      .map((item) => ({ ...item, missingFromSync: true })),
    ...imported,
  ];
}

/** The references a sync should track, so closed pull requests report. */
export function trackedPullRequestRefs(
  items: readonly LocalPullRequest[],
  pluginId: string,
  connectionIds: readonly string[],
) {
  const seen = new Set<string>();
  return items
    .filter(
      (item) =>
        item.pluginId === pluginId && connectionIds.includes(item.connectionId),
    )
    .flatMap((item) => {
      const key = refKey(item.facts);
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ repository: item.facts.repository, number: item.facts.number }];
    })
    .slice(0, 1000);
}

export class AmbiguousRetainedConnectionError extends Error {
  constructor(labels: string[]) {
    super(
      `Several earlier connections match this account: ${labels.join(", ")}. Give this connection the same label as the one to restore.`,
    );
    this.name = "AmbiguousRetainedConnectionError";
  }
}

const sameInstance = (left?: string, right?: string) =>
  left !== undefined &&
  right !== undefined &&
  new URL(left).origin.toLowerCase() === new URL(right).origin.toLowerCase();

/**
 * Finds the records an uninstall kept for this account, so a replacement
 * connection restores them instead of starting over. Records match when
 * their connection no longer exists and both the account and the code host
 * instance are the same. A unique earlier label breaks a tie; anything else
 * is ambiguous. Only a connection's first sync can restore records.
 */
export function findRetainedConnection(
  items: readonly LocalPullRequest[],
  source: { pluginId: string; connectionId: string; connectionLabel: string },
  result: Pick<CodeHostSyncResult, "viewer" | "instanceUrl">,
  liveConnectionIds: ReadonlySet<string>,
): string | null {
  const inPlugin = items.filter((item) => item.pluginId === source.pluginId);
  if (inPlugin.some((item) => item.connectionId === source.connectionId)) {
    return null;
  }
  const candidates = new Map<string, string>();
  for (const item of inPlugin) {
    if (
      !liveConnectionIds.has(item.connectionId) &&
      sameLogin(item.viewerLogin, result.viewer.login) &&
      sameInstance(item.instanceUrl, result.instanceUrl)
    ) {
      candidates.set(item.connectionId, item.connectionLabel);
    }
  }
  if (candidates.size <= 1) {
    return candidates.keys().next().value ?? null;
  }
  const sameLabel = [...candidates].filter(
    ([, label]) => label === source.connectionLabel,
  );
  if (sameLabel.length === 1) {
    return sameLabel[0]![0];
  }
  throw new AmbiguousRetainedConnectionError([...candidates.values()].sort());
}

/** Moves retained records to their replacement connection. */
export function reattachPullRequests(
  items: readonly LocalPullRequest[],
  pluginId: string,
  fromConnectionId: string,
  source: { connectionId: string; connectionLabel: string },
): LocalPullRequest[] {
  return items.map((item) =>
    item.pluginId === pluginId && item.connectionId === fromConnectionId
      ? {
          ...item,
          connectionId: source.connectionId,
          connectionLabel: source.connectionLabel,
        }
      : item,
  );
}

export type PullRequestCommand =
  | { type: "settle" | "unsettle" | "unsnooze" | "open" }
  | { type: "snooze"; until: number }
  /** The user reviewed the version whose head is `headSha`, at `at`. */
  | { type: "reviewed"; headSha: string; at: number }
  /** The author edited the title or draft state: what the code host answered (#786). */
  | { type: "edited"; title: string; draft: boolean }
  /** The author merged it from Deck. The next sync says how. */
  | { type: "merged" };

export function changePullRequest(
  item: LocalPullRequest,
  command: PullRequestCommand,
  now: number,
): LocalPullRequest {
  if (command.type === "reviewed")
    return item.reviewed && item.reviewed.at >= command.at
      ? item
      : { ...item, reviewed: { headSha: command.headSha, at: command.at } };
  if (command.type === "open")
    return {
      ...item,
      returnedAt: undefined,
      snoozedUntil:
        item.snoozedUntil !== undefined && item.snoozedUntil <= now
          ? undefined
          : item.snoozedUntil,
    };
  if (command.type === "edited")
    return {
      ...item,
      facts: { ...item.facts, title: command.title, draft: command.draft },
    };
  if (item.facts.state !== "open") return item;
  switch (command.type) {
    case "merged":
      return {
        ...item,
        facts: { ...item.facts, state: "merged", closedAt: now },
        closedAt: now,
      };
    case "settle":
      return {
        ...item,
        status: "settled",
        snoozedUntil: undefined,
        returnedAt: undefined,
        lastActionAt: now,
      };
    case "unsettle":
      return {
        ...item,
        status: "active",
        reason: "manual",
        activeAt: now,
        snoozedUntil: undefined,
        returnedAt: undefined,
        lastActionAt: now,
      };
    case "snooze":
      return item.status === "active" &&
        Number.isFinite(command.until) &&
        command.until > now
        ? {
            ...item,
            snoozedUntil: command.until,
            returnedAt: undefined,
            lastActionAt: now,
          }
        : item;
    case "unsnooze":
      return {
        ...item,
        snoozedUntil: undefined,
        returnedAt: undefined,
        lastActionAt: now,
      };
  }
}

/** Validate the stored facts before they become a sync baseline. */
const storedPullRequestSchema = z.object({
  _id: z.string().min(1),
  pluginId: z.string().min(1),
  pluginName: z.string().min(1),
  connectionId: z.string().min(1),
  connectionLabel: z.string(),
  viewerLogin: z.string().min(1),
  instanceUrl: z.string().url().optional(),
  facts: codeHostPullRequestFactsSchema,
  status: z.enum(["active", "settled"]),
  activeAt: z.number().int().nonnegative(),
  reason: z
    .enum([
      "review-requested",
      "changes-requested",
      "new-reply",
      "mentioned",
      "new-review",
      "new-comment",
      "manual",
    ])
    .optional(),
  snoozedUntil: z.number().int().nonnegative().optional(),
  returnedAt: z.number().int().nonnegative().optional(),
  lastActionAt: z.number().int().nonnegative().optional(),
  closedAt: z.number().int().nonnegative().optional(),
  missingFromSync: z.boolean().default(false),
  reviewed: z
    .object({
      headSha: z.string().min(1).max(120),
      at: z.number().int().nonnegative(),
    })
    .optional(),
});

export function normalizePullRequests(value: unknown): LocalPullRequest[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw): LocalPullRequest[] => {
    const parsed = storedPullRequestSchema.safeParse(raw);
    if (!parsed.success) return [];
    return [parsed.data];
  });
}
