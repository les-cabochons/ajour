import {
  type BacklogComment,
  type BacklogListItemCommentsResult,
  type BacklogReaction,
  type BacklogCommentsCapability,
  type BacklogPerson,
  type PluginsOverview,
} from "@ajour/shared";
import { connectionAccessAllows } from "@ajour/shared/connection-access";
import { connectorSourceOf } from "@/domain/backlog/connector-source";
import type { LocalWorkItem } from "@/domain/local-state";

/**
 * Comments on synced backlog items (ADR 0008): which items have them and how
 * the thread reads. The text comes from the plugin when the page opens and is
 * never stored.
 */

/** Where a synced item's comments come from. */
export interface CommentSource {
  pluginId: string;
  connectionId: string;
  sourceId: string;
  capability: BacklogCommentsCapability;
  /**
   * The connection's access leaves people search off: a typed query would
   * look the whole organisation up, so the editor suggests only the item's
   * own people, those a bare @ returns.
   */
  peopleSearchOff?: true;
}

/**
 * The item's own people a query names, while people search is off: each
 * word typed starts a word of the name or the email.
 */
export function itemPeopleMatching(
  people: readonly BacklogPerson[],
  query: string,
): BacklogPerson[] {
  const typed = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return people.filter((person) => {
    const words = [person.displayName, person.email ?? ""]
      .join(" ")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    return typed.every((part) => words.some((word) => word.startsWith(part)));
  });
}

/**
 * The plugin connection that serves the item's comments, or undefined when
 * the item is manual, its plugin has no comments, or its backlog capability
 * is off.
 */
export function commentSourceOf(
  item: Pick<LocalWorkItem, "source" | "sourceId" | "sourceConnectionId">,
  overview: PluginsOverview | null | undefined,
): CommentSource | undefined {
  const source = connectorSourceOf(item, overview);
  const capability = source?.group.plugin.capabilities.connector?.comments;
  if (!source || !capability) return undefined;
  return {
    pluginId: source.pluginId,
    connectionId: source.connectionId,
    sourceId: source.sourceId,
    capability,
    ...(connectionAccessAllows(
      source.group,
      source.connection,
      "searchItemPeople",
    )
      ? {}
      : { peopleSearchOff: true as const }),
  };
}

/** "10:42" today, "Oct 13" this year, else with the year. */
export function formatCommentTime(iso: string, now = new Date()) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
  }
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

export function isOwnComment(comment: BacklogComment, viewer: BacklogPerson) {
  return comment.author.id === viewer.id;
}

/**
 * Where the New divider goes: before the first comment someone else posted
 * after the user last saw the thread. -1 on a first visit, when nothing is
 * new, or when only the user's own comments arrived since.
 */
export function firstNewCommentIndex(
  comments: readonly BacklogComment[],
  viewer: BacklogPerson,
  seenAt: number | undefined,
) {
  if (seenAt === undefined) return -1;
  return comments.findIndex(
    (comment) =>
      !isOwnComment(comment, viewer) && Date.parse(comment.createdAt) > seenAt,
  );
}

/** Whether the comment changed after it was posted. */
export function isEditedComment(comment: BacklogComment) {
  return (
    comment.updatedAt !== undefined &&
    Date.parse(comment.updatedAt) > Date.parse(comment.createdAt)
  );
}

/** Comments that arrive while earlier pages load, without duplicates. */
export function mergeEarlierComments(
  earlier: readonly BacklogComment[],
  loaded: readonly BacklogComment[],
) {
  const loadedIds = new Set(loaded.map((comment) => comment.id));
  return [
    ...earlier.filter((comment) => !loadedIds.has(comment.id)),
    ...loaded,
  ];
}

/** Whether the item still comes from the queued comment's thread. */
export function isCommentSourceOf(
  item: Pick<LocalWorkItem, "source" | "sourceId" | "sourceConnectionId">,
  thread: { pluginId: string; connectionId: string; sourceId: string },
) {
  return (
    item.source === thread.pluginId &&
    item.sourceConnectionId === thread.connectionId &&
    item.sourceId === thread.sourceId
  );
}

/**
 * A first page with the comments posted while it loaded at its end, once
 * each: its answer may predate them.
 */
export function withPostedComments(
  page: BacklogListItemCommentsResult,
  posted: readonly BacklogComment[],
): BacklogListItemCommentsResult {
  const shown = new Set(page.comments.map((comment) => comment.id));
  const missing = posted.filter((comment) => !shown.has(comment.id));
  return missing.length === 0
    ? page
    : {
        ...page,
        comments: [...page.comments, ...missing],
        total:
          page.total === undefined ? undefined : page.total + missing.length,
      };
}

/**
 * A first page without the comments deleted while it loaded: its answer may
 * predate their delete.
 */
export function withoutDeletedComments(
  page: BacklogListItemCommentsResult,
  deleted: ReadonlySet<string>,
): BacklogListItemCommentsResult {
  if (deleted.size === 0) return page;
  const comments = page.comments.filter((comment) => !deleted.has(comment.id));
  const removed = page.comments.length - comments.length;
  return removed === 0
    ? page
    : {
        ...page,
        comments,
        total: page.total === undefined ? undefined : page.total - removed,
      };
}

/**
 * The reactions after the user adds or removes theirs, shown before the
 * source tool confirms. Reactions keep their order; a new one goes last.
 */
export function withViewerReaction(
  reactions: NonNullable<BacklogComment["reactions"]>,
  reaction: BacklogReaction,
  reacted: boolean,
): NonNullable<BacklogComment["reactions"]> {
  const existing = reactions.find((entry) => entry.reaction === reaction);
  if (!existing) {
    return reacted
      ? [...reactions, { reaction, count: 1, viewerReacted: true }]
      : reactions;
  }
  if (existing.viewerReacted === reacted) return reactions;
  return reactions.map((entry) =>
    entry.reaction === reaction
      ? {
          ...entry,
          count: Math.max(0, entry.count + (reacted ? 1 : -1)),
          viewerReacted: reacted,
        }
      : entry,
  );
}

/** Up to two letters for a person's avatar: first and last name, or the start of one. */
export function personInitials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters =
    parts.length > 1
      ? `${parts[0]![0]}${parts[parts.length - 1]![0]}`
      : (parts[0]?.slice(0, 2) ?? "?");
  return letters.toUpperCase();
}
