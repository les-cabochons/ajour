import type {
  BacklogComment,
  BacklogListItemCommentsResult,
} from "@ajour/shared";
import {
  itemPeopleMatching,
  type CommentSource,
} from "@/domain/backlog/comments";
import {
  editItemComment,
  postItemComment,
  searchItemPeople,
} from "@/lib/app-api";
import { subscribeCommentDeletes } from "@/lib/comment-deletes";
import { holdRefusedComment } from "@/lib/held-edits";

type ThreadRef = Pick<CommentSource, "pluginId" | "connectionId" | "sourceId">;
type PostedListener = (threadKey: string, comment: BacklogComment) => void;

const listeners = new Set<PostedListener>();

/** One key per item thread. */
export function commentThreadKey(source: ThreadRef) {
  return `${source.pluginId}\n${source.connectionId}\n${source.sourceId}`;
}

/** Tells the item's thread about a comment posted from elsewhere, such as a settle. */
export function announcePostedComment(
  source: ThreadRef,
  comment: BacklogComment,
) {
  const key = commentThreadKey(source);
  for (const listener of listeners) listener(key, comment);
}

export function subscribePostedComments(listener: PostedListener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** How long the newest page stays in memory, so a quick return doesn't refetch. */
const FIRST_PAGE_CACHE_MS = 5 * 60_000;

/** The newest page of a thread, and when it was fetched. */
export type FirstCommentPage = {
  at: number;
  result: BacklogListItemCommentsResult;
};
// The text of each thread's newest page, held in memory only (ADR 0008):
// the item page's thread and Needs you's reasons share it.
const firstPages = new Map<string, FirstCommentPage>();
// A comment posted, edited or deleted makes the item's cached page stale,
// and so does any load that began before it, mounted or not.
const pageGenerations = new Map<string, number>();
const forgetListeners = new Set<() => void>();
listeners.add((threadKey) => forgetFirstCommentPage(threadKey));
// The source tool deleted it: a page read before may hold it still.
subscribeCommentDeletes((deleted) => {
  if (deleted) forgetFirstCommentPage(commentThreadKey(deleted));
});

/** Calls `listener` whenever a thread's cached page is dropped. */
export function subscribeForgottenCommentPages(listener: () => void) {
  forgetListeners.add(listener);
  return () => {
    forgetListeners.delete(listener);
  };
}

/** A thread's newest page while it is fresh. */
export function freshFirstCommentPage(
  threadKey: string,
): FirstCommentPage | undefined {
  const cached = firstPages.get(threadKey);
  return cached && Date.now() - cached.at < FIRST_PAGE_CACHE_MS
    ? cached
    : undefined;
}

/**
 * A thread's newest page however old, until a newer load replaces it, for
 * a line that keeps showing while it refreshes.
 */
export function lastFirstCommentPage(
  threadKey: string,
): FirstCommentPage | undefined {
  return firstPages.get(threadKey);
}

/** Counts the posts that made a thread's page stale, for a load to compare. */
export function firstCommentPageGeneration(threadKey: string) {
  return pageGenerations.get(threadKey) ?? 0;
}

/**
 * Keeps a loaded newest page, unless a comment was posted since the load
 * began (`generation`), which the page may not hold, or a load that began
 * later already kept its own. `startedAt`, when the load began, dates the
 * page, so a reader can tell it from a page older than what it waits on.
 */
export function keepFirstCommentPage(
  threadKey: string,
  generation: number,
  result: BacklogListItemCommentsResult,
  startedAt: number,
) {
  if (firstCommentPageGeneration(threadKey) !== generation) return;
  const kept = firstPages.get(threadKey);
  if (kept && kept.at > startedAt) return;
  firstPages.set(threadKey, { at: startedAt, result });
}

/**
 * Drops a thread's cached page after a post, an edit or a delete, and any
 * load that began before, which may hold the old text.
 */
export function forgetFirstCommentPage(threadKey: string) {
  firstPages.delete(threadKey);
  pageGenerations.set(threadKey, firstCommentPageGeneration(threadKey) + 1);
  for (const listener of forgetListeners) listener();
}

const ref = (source: ThreadRef): ThreadRef => ({
  pluginId: source.pluginId,
  connectionId: source.connectionId,
  sourceId: source.sourceId,
});

/**
 * Posts the user's comment on the item's thread. A connection that can't
 * edit work items holds it for review in Sync review: `held`. Throws on any
 * other failure.
 */
export async function postThreadComment(
  source: ThreadRef,
  itemId: string,
  body: string,
): Promise<BacklogComment | "held"> {
  try {
    return (
      await postItemComment(
        source.pluginId,
        source.connectionId,
        { sourceId: source.sourceId, body },
        { itemId },
      )
    ).comment;
  } catch (error) {
    if (
      !holdRefusedComment(error, {
        kind: "comment",
        itemId,
        ...ref(source),
        body,
      })
    ) {
      throw error;
    }
    return "held";
  }
}

/**
 * Saves the user's edit of their comment, held for review as a post is when
 * the connection can't edit work items. An agent's edit (`agent`) makes the
 * local API check its agent access on the connection again.
 */
export async function saveThreadCommentEdit(
  source: ThreadRef,
  itemId: string,
  commentId: string,
  body: string,
  { agent = false }: { agent?: boolean } = {},
): Promise<BacklogComment | "held"> {
  try {
    return (
      await editItemComment(
        source.pluginId,
        source.connectionId,
        { sourceId: source.sourceId, commentId, body },
        { itemId, ...(agent ? { agent } : {}) },
      )
    ).comment;
  } catch (error) {
    if (
      !holdRefusedComment(error, {
        kind: "commentEdit",
        itemId,
        ...ref(source),
        commentId,
        body,
      })
    ) {
      throw error;
    }
    return "held";
  }
}

/**
 * The editor's @ suggestions, when the plugin can search people. While the
 * connection's access leaves people search off, they come from the item's
 * own people, which a search without a query returns, matched here.
 */
export function commentMentionSearch(source: CommentSource, itemId: string) {
  if (!source.capability.mentions) return undefined;
  const search = async (query: string) =>
    (
      await searchItemPeople(
        source.pluginId,
        source.connectionId,
        { sourceId: source.sourceId, query, limit: 20 },
        { itemId },
      )
    ).people;
  return {
    search: source.peopleSearchOff
      ? async (query: string) => itemPeopleMatching(await search(""), query)
      : search,
  };
}
