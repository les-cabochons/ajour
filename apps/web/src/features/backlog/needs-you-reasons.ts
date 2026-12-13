import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { BacklogComment } from "@ajour/shared";
import { commentSourceOf, type CommentSource } from "@/domain/backlog/comments";
import { needYouReasonLine } from "@/domain/backlog/needs-you";
import type { ProcessReading } from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";
import {
  commentThreadKey,
  firstCommentPageGeneration,
  freshFirstCommentPage,
  keepFirstCommentPage,
  lastFirstCommentPage,
} from "@/features/backlog/comment-threads";
import {
  getCachedPluginsOverview,
  listItemComments,
  subscribePluginsOverview,
} from "@/lib/app-api";
import { useHandoffs } from "@/lib/handoffs";
import { useNow } from "@/lib/use-now";

/**
 * The newest comments of the items with the user, for Needs you's reasons
 * (#1081). Fetched only for those items, and only while their rows show
 * (ADR 0008), into the same few minutes of memory the item page's thread
 * reads, so opening one of them doesn't fetch again. Never stored.
 */

/** As many newest comments as the item page opens with. */
const FIRST_PAGE = 5;
/** The rows a list asks reasons for at most, from its top. */
const MAX_ITEMS = 50;
/** Loads at once, so a long list doesn't flood the plugin. */
const MAX_LOADING = 3;
/** A failed load waits this long before the next try. */
const RETRY_MS = 5 * 60_000;

const loading = new Set<string>();
const failedAt = new Map<string, number>();
const queue: { key: string; source: CommentSource; itemId: string }[] = [];
const listeners = new Set<() => void>();
let version = 0;

function changed() {
  version += 1;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const getVersion = () => version;

function pump() {
  while (loading.size < MAX_LOADING && queue.length > 0) {
    const { key, source, itemId } = queue.shift()!;
    loading.add(key);
    const generation = firstCommentPageGeneration(key);
    listItemComments(
      source.pluginId,
      source.connectionId,
      { sourceId: source.sourceId, limit: FIRST_PAGE },
      { itemId, cacheHit: false },
    )
      .then((result) => {
        keepFirstCommentPage(key, generation, result);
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

function want(item: LocalWorkItem, source: CommentSource) {
  const key = commentThreadKey(source);
  if (freshFirstCommentPage(key) || loading.has(key)) return;
  if (queue.some((queued) => queued.key === key)) return;
  const failed = failedAt.get(key);
  if (failed !== undefined && Date.now() - failed < RETRY_MS) return;
  queue.push({ key, source, itemId: item._id });
}

/**
 * The newest comments of each of `items`, once fetched: undefined while
 * they load, and for an item whose plugin has no comments. A page past its
 * few minutes keeps showing while a fresh one loads, asked for each minute
 * the rows show. Pass only the items with the user whose reason needs
 * their comments, as they show.
 */
function useNeedYouComments(
  items: readonly LocalWorkItem[],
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
    let queued = false;
    for (const item of items.slice(0, MAX_ITEMS)) {
      const source = commentSourceOf(item, overview);
      if (!source) continue;
      const before = queue.length;
      want(item, source);
      queued ||= queue.length > before;
    }
    if (queued) pump();
  }, [items, overview, minute]);
  return useMemo(() => {
    void current;
    return (item: LocalWorkItem) => {
      const source = commentSourceOf(item, overview);
      return source
        ? lastFirstCommentPage(commentThreadKey(source))?.result.comments
        : undefined;
    };
  }, [current, overview]);
}

const NO_ITEMS: readonly LocalWorkItem[] = [];

/**
 * Each row's reason line while `enabled`: the agent's marked comment, read
 * only for `items` whose reason needs comments, or the review's line with
 * its pull request.
 */
export function useNeedYouReasonLines(
  process: ProcessReading,
  items: readonly LocalWorkItem[],
  enabled: boolean,
): (item: LocalWorkItem) => string | undefined {
  const asking = useMemo(
    () =>
      enabled
        ? items.filter((item) => process.reasonOf(item) === undefined)
        : NO_ITEMS,
    [enabled, items, process],
  );
  const commentsOf = useNeedYouComments(asking);
  const pullRequestOf = useHandoffPullRequests(enabled);
  return useCallback(
    (item: LocalWorkItem) =>
      needYouReasonLine(
        process.reasonOf(item, commentsOf(item)),
        pullRequestOf.get(item._id),
      ),
    [process, commentsOf, pullRequestOf],
  );
}

const NO_PULL_REQUESTS: ReadonlyMap<string, string> = new Map();

/**
 * The pull request each item's newest handoff opened, by work item id, for
 * a review's line ("Review · PR !211"). Empty while `enabled` is false.
 */
function useHandoffPullRequests(enabled: boolean): ReadonlyMap<string, string> {
  const records = useHandoffs();
  return useMemo(() => {
    if (!enabled) return NO_PULL_REQUESTS;
    const urls = new Map<string, string>();
    const newestFirst = [...records].sort(
      (left, right) => right.changedAt - left.changedAt,
    );
    for (const record of newestFirst) {
      const url = record.pullRequests?.at(-1)?.url;
      if (url && !urls.has(record.workItemId)) urls.set(record.workItemId, url);
    }
    return urls;
  }, [enabled, records]);
}
