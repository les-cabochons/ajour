import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { BacklogComment } from "@ajour/shared";
import { commentSourceOf, type CommentSource } from "@/domain/backlog/comments";
import { needYouReasonLine } from "@/domain/backlog/needs-you";
import type { ProcessReading } from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";
import {
  commentThreadKey,
  type FirstCommentPage,
  firstCommentPageGeneration,
  freshFirstCommentPage,
  keepFirstCommentPage,
  lastFirstCommentPage,
  subscribeForgottenCommentPages,
} from "@/features/backlog/comment-threads";
import {
  getCachedPluginsOverview,
  listItemComments,
  subscribePluginsOverview,
} from "@/lib/app-api";
import type { Handoff } from "@ajour/shared/handoffs";
import {
  subscribeCommentDeletes,
  waitingCommentDeletes,
} from "@/lib/comment-deletes";
import { useHandoffs } from "@/lib/handoffs";
import { subscribeHeldComments } from "@/lib/held-edits";
import { useNow } from "@/lib/use-now";

/**
 * The newest comments of the items with the user, for Needs you's reasons
 * (#1081). Fetched only for those items, and only while their rows show
 * (ADR 0008), into the same few minutes of memory the item page's thread
 * reads, so opening one of them doesn't fetch again. Never stored.
 */

/** As many newest comments as the item page opens with. */
const FIRST_PAGE = 5;
/** The rows with readable comments a list asks reasons for at most, from its top. */
const MAX_ITEMS = 50;
/** Loads at once, so a long list doesn't flood the plugin. */
const MAX_LOADING = 3;
/** A failed load waits this long before the next try. */
const RETRY_MS = 5 * 60_000;

type Waits = Readonly<Record<string, number>>;

const loading = new Set<string>();
const failedAt = new Map<string, number>();
const queue: { key: string; source: CommentSource; itemId: string }[] = [];
/**
 * What each mounted list wants read, by thread key: when that row's wait
 * began, which its page must not be older than. A queued read goes out
 * only while a list still wants it.
 */
const lists = new Set<ReadonlyMap<string, number | undefined>>();
const listeners = new Set<() => void>();
let version = 0;

function changed() {
  version += 1;
  listeners.forEach((listener) => listener());
}

/** While any list shows: what drops a page, or hides or shows a comment. */
let stopWatching: (() => void) | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!stopWatching) {
    const stops = [
      subscribeForgottenCommentPages(changed),
      subscribeCommentDeletes(changed),
      subscribeHeldComments(changed),
    ];
    stopWatching = () => stops.forEach((stop) => stop());
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopWatching?.();
      stopWatching = undefined;
    }
  };
}

const deletedKey = (threadKey: string, commentId: string) =>
  `${threadKey}\n${commentId}`;

/**
 * The comments waiting for their delete, in its Undo window, on its way or
 * held, which never give a reason: the tracker still returns them.
 */
function waitingDeleteKeys() {
  return new Set(
    waitingCommentDeletes().map((comment) =>
      deletedKey(commentThreadKey(comment), comment.commentId),
    ),
  );
}

const getVersion = () => version;

/**
 * A thread's newest page if it was read after `since`, when the row's wait
 * began: an older one may hold the ask the user already answered. A wait
 * dated ahead of the clock, which moved back, binds nothing, so no read
 * goes out again and again.
 */
function pageSince(
  page: FirstCommentPage | undefined,
  since: number | undefined,
) {
  return page && (since === undefined || page.at >= since || since > Date.now())
    ? page
    : undefined;
}

/** Whether a list still wants a thread read: no fresh page answers it. */
function stillWanted(key: string) {
  for (const wants of lists) {
    if (
      wants.has(key) &&
      !pageSince(freshFirstCommentPage(key), wants.get(key))
    )
      return true;
  }
  return false;
}

/** Drops the queued reads no list wants any more. */
function prune() {
  for (let index = queue.length - 1; index >= 0; index -= 1) {
    if (!stillWanted(queue[index]!.key)) queue.splice(index, 1);
  }
}

function pump() {
  while (loading.size < MAX_LOADING && queue.length > 0) {
    const { key, source, itemId } = queue.shift()!;
    // The row left, or another read answered it, while this one waited.
    if (!stillWanted(key)) continue;
    loading.add(key);
    const generation = firstCommentPageGeneration(key);
    const startedAt = Date.now();
    listItemComments(
      source.pluginId,
      source.connectionId,
      { sourceId: source.sourceId, limit: FIRST_PAGE },
      { itemId, cacheHit: false },
    )
      .then((result) => {
        keepFirstCommentPage(key, generation, result, startedAt);
        failedAt.delete(key);
      })
      .catch(() => {
        // The row keeps its title alone; the item page says what failed.
        failedAt.set(key, Date.now());
      })
      .finally(() => {
        loading.delete(key);
        changed();
        pump();
      });
  }
}

/** Queues a thread's read unless a page, a load or a recent failure answers. */
function want(
  key: string,
  source: CommentSource,
  itemId: string,
  since: number | undefined,
) {
  if (pageSince(freshFirstCommentPage(key), since) || loading.has(key)) return;
  if (queue.some((queued) => queued.key === key)) return;
  const failed = failedAt.get(key);
  if (failed !== undefined && Date.now() - failed < RETRY_MS) return;
  queue.push({ key, source, itemId });
}

/**
 * The newest comments of each of `items`, once fetched: undefined while
 * they load, for an item whose plugin has no comments, and while the only
 * page was read before the item's wait began (`since`), as it may hold an
 * earlier ask. A page past its few minutes keeps showing while a fresh one
 * loads, asked for each minute the rows show. Pass only the items with the
 * user whose reason needs their comments, as they show.
 */
function useNeedYouComments(
  items: readonly LocalWorkItem[],
  since: Waits,
): (item: LocalWorkItem) => readonly BacklogComment[] | undefined {
  const overview = useSyncExternalStore(
    subscribePluginsOverview,
    getCachedPluginsOverview,
    getCachedPluginsOverview,
  );
  const current = useSyncExternalStore(subscribe, getVersion, getVersion);
  // Each minute asks again for the pages that went stale meanwhile.
  const minute = useNow(60_000);
  useEffect(() => {
    const wants = new Map<string, number | undefined>();
    // The cap counts only the rows whose comments can be read, so rows a
    // plugin can't answer never keep a later one from its reason.
    for (const item of items) {
      if (wants.size >= MAX_ITEMS) break;
      const source = commentSourceOf(item, overview);
      if (!source) continue;
      const key = commentThreadKey(source);
      wants.set(key, since[item._id]);
      want(key, source, item._id, since[item._id]);
    }
    lists.add(wants);
    pump();
    return () => {
      lists.delete(wants);
      // After the next lists register, so their own reads keep their place.
      queueMicrotask(prune);
    };
    // A finished read runs this again (`current`): one that began before a
    // row's wait doesn't answer it, so it asks once more.
  }, [items, overview, minute, since, current]);
  return useMemo(() => {
    void current;
    const deleted = waitingDeleteKeys();
    return (item: LocalWorkItem) => {
      const source = commentSourceOf(item, overview);
      if (!source) return undefined;
      const key = commentThreadKey(source);
      const comments = pageSince(lastFirstCommentPage(key), since[item._id])
        ?.result.comments;
      return deleted.size > 0 && comments
        ? comments.filter(
            (comment) => !deleted.has(deletedKey(key, comment.id)),
          )
        : comments;
    };
  }, [current, overview, since]);
}

const NO_ITEMS: readonly LocalWorkItem[] = [];

const NO_WAITS: Waits = {};

/**
 * Each row's reason line while `enabled`: the agent's marked comment, read
 * only for `items` whose reason needs comments and never from before the
 * row's wait began (`since`, by work item id), or the review's line with
 * its pull request.
 */
export function useNeedYouReasonLines(
  process: ProcessReading,
  items: readonly LocalWorkItem[],
  enabled: boolean,
  since: Waits,
): (item: LocalWorkItem) => string | undefined {
  const { pullRequests, questions } = useHandoffFacts(enabled);
  // A thread's question is the reason without a comment read.
  const asking = useMemo(
    () =>
      enabled
        ? items.filter((item) =>
            process.reasonNeedsComments(item, questions.get(item._id)),
          )
        : NO_ITEMS,
    [enabled, items, process, questions],
  );
  // Disabled, a wait that changes asks nothing again.
  const commentsOf = useNeedYouComments(asking, enabled ? since : NO_WAITS);
  return useCallback(
    (item: LocalWorkItem) =>
      needYouReasonLine(
        process.reasonOf(item, commentsOf(item), questions.get(item._id)),
        pullRequests.get(item._id),
      ),
    [process, commentsOf, pullRequests, questions],
  );
}

const NO_FACTS = {
  pullRequests: new Map<string, string>(),
  questions: new Map<string, string>(),
} as const;

/**
 * What each item's handoffs say, by work item id, while `enabled`: the
 * pull request its newest opened, for a review's line ("Review · PR !211"),
 * and the question its newest waiting thread's tool reports (#1088).
 */
function useHandoffFacts(enabled: boolean): {
  pullRequests: ReadonlyMap<string, string>;
  questions: ReadonlyMap<string, string>;
} {
  const records = useHandoffs();
  return useMemo(() => {
    if (!enabled) return NO_FACTS;
    // The newest handoff of each item first: an older handoff's pull
    // request isn't the one in review. The question is the newest waiting
    // thread's: any waiting thread puts the item with the user.
    const newest = new Map<string, Handoff>();
    const newestAsking = new Map<string, { at: number; question: string }>();
    for (const record of records) {
      const seen = newest.get(record.workItemId);
      if (!seen || record.changedAt > seen.changedAt)
        newest.set(record.workItemId, record);
      const question = threadQuestionOf(record);
      const asked = newestAsking.get(record.workItemId);
      if (question && (!asked || record.changedAt > asked.at))
        newestAsking.set(record.workItemId, { at: record.changedAt, question });
    }
    const pullRequests = new Map<string, string>();
    for (const [workItemId, record] of newest) {
      const url = record.pullRequests?.at(-1)?.url;
      if (url) pullRequests.set(workItemId, url);
    }
    const questions = new Map<string, string>();
    for (const [workItemId, { question }] of newestAsking)
      questions.set(workItemId, question);
    return { pullRequests, questions };
  }, [enabled, records]);
}

/**
 * The question a thread that waits on the user asks: the label its tool
 * reports now, such as "Approve running pnpm install?", else the one it gave
 * on the latest Needs you. A refresh that keeps the state updates the
 * record's `native`, not its history. None while it runs or is paused, or
 * when its tool gave no label.
 */
function threadQuestionOf(record: Handoff): string | undefined {
  if (record.paused || record.state !== "needs-you") return undefined;
  const current = record.native?.label;
  if (typeof current === "string" && current.trim()) return current.trim();
  const latest = record.history.at(-1);
  return latest?.state === "needs-you"
    ? latest.label?.trim() || undefined
    : undefined;
}
