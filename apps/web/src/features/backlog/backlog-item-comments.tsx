import { InitialsBadge } from "@/components/initials-badge";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  RiArrowUpSLine as EarlierIcon,
  RiCheckLine as CheckIcon,
  RiEmotionLine as ReactIcon,
  RiMoreLine as MoreIcon,
} from "@remixicon/react";
import type {
  BacklogComment,
  BacklogCommentsCapability,
  BacklogPerson,
  BacklogReaction,
} from "@ajour/shared";
import { Markdown } from "@/components/markdown";
import {
  MarkdownEditor,
  preloadMarkdownEditor,
} from "@/components/markdown-editor";
import { SectionHeading } from "@/components/section-heading";
import { SplitButton } from "@/components/split-button";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { showErrorToast, showUndoToast } from "@/components/ui/toast";
import { Value } from "@/components/ui/value";
import {
  commentSourceOf,
  formatCommentTime,
  firstNewCommentIndex,
  isEditedComment,
  isOwnComment,
  mergeEarlierComments,
  withPostedComments,
  withoutDeletedComments,
  withViewerReaction,
  type CommentSource,
} from "@/domain/backlog/comments";
import {
  COMMENT_OUTCOMES,
  commentOutcomeDisabledReason,
  commentOutcomeForKeys,
  commentOutcomeKeys,
  commentOutcomeLabel,
  type CommentOutcome,
} from "@/domain/backlog/comment-outcomes";
import { isBacklogItemSnoozed } from "@/domain/backlog/backlog-item-lifecycle";
import {
  isPluginApiMissing,
  listItemComments,
  setItemCommentReaction,
} from "@/lib/app-api";
import { usePluginsOverview } from "@/lib/use-plugins-overview";
import {
  settleBacklogItem,
  settleOpensDialog,
} from "@/features/backlog/settle-dialog";
import { requestSnooze } from "@/features/backlog/snooze-picker";
import {
  cancelCommentDelete,
  pendingCommentDeleteIds,
  queueCommentDelete,
  sendCommentDelete,
  subscribeCommentDeletes,
} from "@/lib/comment-deletes";
import {
  draftAfterSend,
  getCommentDraft,
  setCommentDraft,
  subscribeCommentDrafts,
} from "@/lib/comment-drafts";
import {
  commentMentionSearch,
  commentThreadKey,
  postThreadComment,
  saveThreadCommentEdit,
  subscribePostedComments,
  firstCommentPageGeneration,
  forgetFirstCommentPage,
  freshFirstCommentPage,
  keepFirstCommentPage,
  type FirstCommentPage,
} from "@/features/backlog/comment-threads";
import {
  getSavedCommentOutcome,
  saveCommentOutcome,
} from "@/lib/comment-outcome";
import { useLocalWorkItems } from "@/lib/local-hooks";
import { formatKeyChord, getShortcutPlatform } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { wideEvents } from "@/lib/wide-events";
import { getCommentsSeenAt, markCommentsSeen } from "@/lib/comments-seen";
import type { LocalWorkItem } from "@/domain/local-state";

/** The newest comments the page opens with. */
export const FIRST_COMMENT_PAGE = 5;
/** How many more each "Show earlier comments" loads. */
export const EARLIER_COMMENT_PAGE = 20;

const reactionEmoji: Record<BacklogReaction, string> = {
  like: "👍",
  dislike: "👎",
  heart: "❤️",
  hooray: "🎉",
  laugh: "😄",
  confused: "😕",
  rocket: "🚀",
  eyes: "👀",
};

const reactionNames: Record<BacklogReaction, string> = {
  like: "Like",
  dislike: "Dislike",
  heart: "Heart",
  hooray: "Hooray",
  laugh: "Laugh",
  confused: "Confused",
  rocket: "Rocket",
  eyes: "Eyes",
};

const commentActionClassName =
  "comment-action hover:bg-foreground/10 aria-expanded:bg-foreground/20 active:bg-foreground/20 dark:hover:bg-foreground/10 dark:aria-expanded:bg-foreground/20 dark:active:bg-foreground/20";

/** The thread with a posted comment at its end, once. */
function withPostedComment(thread: Thread, comment: BacklogComment): Thread {
  return thread.kind === "ready" &&
    !thread.comments.some((shown) => shown.id === comment.id)
    ? {
        ...thread,
        comments: [...thread.comments, comment],
        total: thread.total === undefined ? undefined : thread.total + 1,
      }
    : thread;
}

type Thread =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      viewer: BacklogPerson;
      comments: BacklogComment[];
      total?: number;
      earlierCursor?: string;
      loadingEarlier: boolean;
      earlierError?: string;
    };

/** Where the item's comments come from, kept current as plugins and connections change. */
export function useCommentSource(
  item:
    | Pick<LocalWorkItem, "source" | "sourceId" | "sourceConnectionId">
    | undefined,
) {
  const overview = usePluginsOverview();
  return item ? commentSourceOf(item, overview) : undefined;
}

/**
 * The comments of a synced item, under its description: the newest five, then
 * twenty more per "Show earlier comments", oldest first, with a New divider
 * before what arrived since the last visit. The text is fetched through the
 * plugin and never stored (ADR 0008).
 */
export function BacklogItemComments({
  itemId,
  source,
  prepareOpenNext,
  draftInReply = false,
}: {
  itemId: string;
  source: CommentSource;
  /**
   * The Needs you reply above shows the item's draft (#1083): the editor
   * then leaves it there, and holds only a plain comment of its own.
   */
  draftInReply?: boolean;
  /**
   * Called as the comment editor starts a settle or a snooze; what it returns
   * runs once the item is settled or snoozed, as the item page opening the
   * next item (#488).
   */
  prepareOpenNext?: () => () => void;
}) {
  const key = commentThreadKey(source);
  const [thread, setThread] = useState<Thread>(() => {
    const cached = freshFirstCommentPage(key);
    return cached
      ? { kind: "ready", ...cached.result, loadingEarlier: false }
      : { kind: "loading" };
  });
  // The divider compares with the visit before this one, read once per mount.
  const [seenAt] = useState(() => getCommentsSeenAt(itemId));
  const sourceRef = useRef(source);
  sourceRef.current = source;

  // Comments posted elsewhere during a load, which its answer may predate.
  const postedDuringLoad = useRef<{ key: string; comments: BacklogComment[] }>({
    key,
    comments: [],
  });
  // Comments the tracker deleted during a load, which its answer may predate.
  const deletedDuringLoad = useRef<{ key: string; ids: Set<string> }>({
    key,
    ids: new Set(),
  });

  const loadFirstPage = useCallback(async () => {
    const current = sourceRef.current;
    const loadKey = commentThreadKey(current);
    const generation = firstCommentPageGeneration(loadKey);
    // The page is dated by when its load began, as Needs you's are, so a
    // load that outlives a new wait never passes for a fresh read.
    const startedAt = Date.now();
    postedDuringLoad.current = { key: loadKey, comments: [] };
    deletedDuringLoad.current = { key: loadKey, ids: new Set() };
    try {
      const page = await listItemComments(
        current.pluginId,
        current.connectionId,
        { sourceId: current.sourceId, limit: FIRST_COMMENT_PAGE },
        { itemId, cacheHit: false },
      );
      const posted =
        postedDuringLoad.current.key === loadKey
          ? withPostedComments(page, postedDuringLoad.current.comments)
          : page;
      const result =
        deletedDuringLoad.current.key === loadKey
          ? withoutDeletedComments(posted, deletedDuringLoad.current.ids)
          : posted;
      keepFirstCommentPage(loadKey, generation, result, startedAt);
      setThread({ kind: "ready", ...result, loadingEarlier: false });
    } catch (error) {
      setThread(
        isPluginApiMissing(error)
          ? { kind: "unavailable" }
          : {
              kind: "error",
              message:
                error instanceof Error
                  ? error.message
                  : "The comments couldn't load.",
            },
      );
    }
  }, [itemId]);

  // The cached page this thread last reported a hit for. StrictMode runs the
  // effect below twice on mount, and the second run must not report it again.
  const reportedHit = useRef<FirstCommentPage | undefined>(undefined);
  useEffect(() => {
    const cached = freshFirstCommentPage(key);
    if (cached) {
      // No request follows, so the hit is its own event.
      if (reportedHit.current !== cached) {
        reportedHit.current = cached;
        wideEvents.run(
          "comment.list",
          { kind: "command", trigger: "user" },
          (command) =>
            command.set({
              backlog_item: { id: itemId },
              comment: { cache_hit: true },
            }),
        );
      }
      setThread({ kind: "ready", ...cached.result, loadingEarlier: false });
      return;
    }
    reportedHit.current = undefined;
    setThread({ kind: "loading" });
    void loadFirstPage();
  }, [key, itemId, loadFirstPage]);

  // Once the thread shows, this visit is the one the next divider counts from.
  const shown = thread.kind === "ready";
  useEffect(() => {
    if (shown) markCommentsSeen(itemId, Date.now());
  }, [shown, itemId]);

  const loadEarlier = async () => {
    if (thread.kind !== "ready" || !thread.earlierCursor) return;
    const cursor = thread.earlierCursor;
    setThread({ ...thread, loadingEarlier: true, earlierError: undefined });
    try {
      const page = await listItemComments(
        source.pluginId,
        source.connectionId,
        { sourceId: source.sourceId, limit: EARLIER_COMMENT_PAGE, cursor },
        { itemId, cacheHit: false },
      );
      setThread((current) =>
        current.kind === "ready"
          ? {
              ...current,
              comments: mergeEarlierComments(page.comments, current.comments),
              earlierCursor: page.earlierCursor,
              loadingEarlier: false,
            }
          : current,
      );
    } catch (error) {
      setThread((current) =>
        current.kind === "ready"
          ? {
              ...current,
              loadingEarlier: false,
              earlierError:
                error instanceof Error
                  ? error.message
                  : "Earlier comments couldn't load.",
            }
          : current,
      );
    }
  };

  // Comments waiting for their delete stay hidden, even after a restart.
  const [hidden, setHidden] = useState(() => pendingCommentDeleteIds(source));
  // The thread hears how each delete ends, though another page sent it: a
  // refused one shows again, and a deleted one leaves the thread.
  useEffect(() => {
    setHidden(pendingCommentDeleteIds(sourceRef.current));
    return subscribeCommentDeletes((deleted) => {
      setHidden(pendingCommentDeleteIds(sourceRef.current));
      if (!deleted || commentThreadKey(deleted) !== key) return;
      if (deletedDuringLoad.current.key === key) {
        deletedDuringLoad.current.ids.add(deleted.commentId);
      }
      setThread((current) =>
        current.kind === "ready"
          ? {
              ...current,
              comments: current.comments.filter(
                (candidate) => candidate.id !== deleted.commentId,
              ),
              total:
                current.total === undefined ? undefined : current.total - 1,
            }
          : current,
      );
    });
  }, [key]);

  const updateComment = (
    commentId: string,
    change: (comment: BacklogComment) => BacklogComment,
  ) => {
    forgetFirstCommentPage(key);
    setThread((current) =>
      current.kind === "ready"
        ? {
            ...current,
            comments: current.comments.map((comment) =>
              comment.id === commentId ? change(comment) : comment,
            ),
          }
        : current,
    );
  };

  /**
   * Saves at once; a failure reaches the editor, which keeps the text. A
   * connection that can't edit work items holds the edit for review.
   */
  const editComment = async (comment: BacklogComment, body: string) => {
    const edited = await saveThreadCommentEdit(
      source,
      itemId,
      comment.id,
      body,
    );
    if (edited !== "held") updateComment(comment.id, () => edited);
  };

  /**
   * Hides the comment now and deletes it once the Undo toast closes. The
   * thread's subscription to the deletes shows or drops it as that ends: a
   * held delete keeps it hidden until Sync review sends or discards it.
   */
  const deleteComment = (comment: BacklogComment) => {
    const ref = {
      pluginId: source.pluginId,
      connectionId: source.connectionId,
      sourceId: source.sourceId,
      commentId: comment.id,
    };
    queueCommentDelete({ ...ref, itemId, at: Date.now() });
    forgetFirstCommentPage(key);
    let undone = false;
    showUndoToast({
      title: "Comment deleted",
      onUndo: () => {
        undone = true;
        cancelCommentDelete(ref);
      },
      onClose: () => {
        if (undone) return;
        sendCommentDelete(ref).catch((error: unknown) => {
          showErrorToast({
            title: "The comment wasn't deleted",
            description: error instanceof Error ? error.message : undefined,
          });
        });
      },
    });
  };

  /** Shows the change at once and puts it back if the source refuses it. */
  const toggleReaction = async (
    comment: BacklogComment,
    reaction: BacklogReaction,
  ) => {
    const before = comment.reactions ?? [];
    const reacted = !before.find((entry) => entry.reaction === reaction)
      ?.viewerReacted;
    updateComment(comment.id, (current) => ({
      ...current,
      reactions: withViewerReaction(before, reaction, reacted),
    }));
    try {
      const { reactions } = await setItemCommentReaction(
        source.pluginId,
        source.connectionId,
        {
          sourceId: source.sourceId,
          commentId: comment.id,
          reaction,
          reacted,
        },
        { itemId },
      );
      updateComment(comment.id, (current) => ({ ...current, reactions }));
    } catch (error) {
      updateComment(comment.id, (current) => ({
        ...current,
        reactions: before,
      }));
      showErrorToast({
        title: "The reaction wasn't saved",
        description: error instanceof Error ? error.message : undefined,
      });
    }
  };

  // A posted comment joins the thread; the cached page is stale now.
  const appendComment = (comment: BacklogComment) => {
    forgetFirstCommentPage(key);
    setThread((current) => withPostedComment(current, comment));
  };

  // A comment posted from elsewhere, such as the settle dialog, joins too.
  useEffect(
    () =>
      subscribePostedComments((threadKey, comment) => {
        if (threadKey !== key) return;
        if (postedDuringLoad.current.key === key) {
          postedDuringLoad.current.comments.push(comment);
        }
        setThread((current) => withPostedComment(current, comment));
      }),
    [key],
  );

  const count =
    thread.kind === "ready"
      ? (thread.total ?? thread.comments.length) - hidden.size
      : undefined;

  return (
    <section aria-label="Comments" className="mt-6 flex flex-col">
      <SectionHeading>
        Comments
        {count !== undefined ? (
          <Value tone="muted" className="ml-1.5">
            {count}
          </Value>
        ) : null}
      </SectionHeading>
      {thread.kind === "loading" ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : thread.kind === "unavailable" ? (
        <p className="text-sm text-muted-foreground">
          Comments need the desktop app.
        </p>
      ) : thread.kind === "error" ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <span>Comments couldn't load. {thread.message}</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setThread({ kind: "loading" });
              void loadFirstPage();
            }}
          >
            Retry
          </Button>
        </div>
      ) : thread.comments.every((comment) => hidden.has(comment.id)) ? (
        <p className="text-sm text-muted-foreground">No comments yet.</p>
      ) : (
        <CommentThread
          thread={thread}
          seenAt={seenAt}
          hidden={hidden}
          capability={source.capability}
          mentions={commentMentionSearch(source, itemId)}
          onShowEarlier={() => void loadEarlier()}
          onEdit={editComment}
          onDelete={deleteComment}
          onToggleReaction={(comment, reaction) =>
            void toggleReaction(comment, reaction)
          }
        />
      )}
      {thread.kind === "ready" ? (
        <CommentComposer
          key={itemId}
          itemId={itemId}
          source={source}
          onPosted={appendComment}
          prepareOpenNext={prepareOpenNext}
          draftInReply={draftInReply}
        />
      ) : null}
    </section>
  );
}

/**
 * The editor pinned under the thread. It shows as a plain field until the
 * user opens it, so CodeMirror loads only then. The text is kept per item
 * until sent or discarded, and a failed send keeps it (ADR 0008).
 *
 * Its button is split (#487): it posts the comment and then settles the
 * item, snoozes it, or does nothing more, and says which. The arrow lists
 * the three. ⌘/Ctrl+Enter runs the button, Shift settles and Alt snoozes
 * whatever it says, and the last outcome used is the button's next one.
 *
 * While the Needs you reply shows the draft (`draftInReply`, #1083), the
 * editor neither shows nor saves it: what it holds is a plain comment of
 * its own, kept until the page closes. That comment stays until it is sent
 * or discarded, even once the reply leaves or Undo brings it back.
 */
function CommentComposer({
  itemId,
  source,
  onPosted,
  prepareOpenNext,
  draftInReply,
}: {
  itemId: string;
  source: CommentSource;
  onPosted: (comment: BacklogComment) => void;
  prepareOpenNext?: () => () => void;
  draftInReply: boolean;
}) {
  const [text, setText] = useState(() =>
    draftInReply ? "" : (getCommentDraft(itemId) ?? ""),
  );
  // The editor's latest text, which a post that lands reads.
  const latest = useRef(text);
  const show = useCallback((value: string) => {
    latest.current = value;
    setText(value);
  }, []);
  // Whether the text is the editor's own plain comment, typed while the
  // Needs you reply showed the draft (#1083), and so never the draft.
  const own = useRef(false);
  // The sends still in flight that Discard hasn't dropped: one that lands
  // after Discard takes nothing from what the editor or the draft holds now.
  const liveSends = useRef(new Set<number>());
  const nextSend = useRef(0);
  const inReply = useRef(draftInReply);
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(getSavedCommentOutcome);
  // The outcome ⌘/Ctrl+Enter would run with the keys held now.
  const [held, setHeld] = useState<CommentOutcome>();
  const workItem = useLocalWorkItems().find((item) => item._id === itemId);

  // A settle that was undone or failed puts its comment back here. While
  // the Needs you reply shows the draft, it goes there instead; once the
  // reply is gone, the draft comes back here. The editor's own comment
  // stays through both.
  useEffect(() => {
    inReply.current = draftInReply;
    if (draftInReply) {
      if (!own.current) show("");
      return undefined;
    }
    if (!own.current) show(getCommentDraft(itemId) ?? "");
    return subscribeCommentDrafts((draftItemId, value) => {
      if (draftItemId === itemId && !own.current) show(value);
    });
  }, [itemId, draftInReply, show]);
  // Its own comment sent or discarded, the editor shows the draft again,
  // unless the Needs you reply shows it.
  const leaveOwn = () => {
    own.current = false;
    show(inReply.current ? "" : (getCommentDraft(itemId) ?? ""));
  };

  const limit = source.capability.maxLength;
  const length = text.length;
  const overLimit = limit !== undefined && length > limit;
  const showCount = limit !== undefined && length >= limit * 0.8;
  const platform = getShortcutPlatform();
  const sendKeys = formatKeyChord({ key: "Enter", mod: true }, platform);
  const disabledReason = (outcome: CommentOutcome) =>
    workItem
      ? commentOutcomeDisabledReason(workItem, outcome, {
          isSnoozed: isBacklogItemSnoozed(workItem, Date.now()),
        })
      : outcome === "comment"
        ? undefined
        : "The item is gone";
  // An outcome the item can't take leaves the button on Comment, and the
  // saved outcome as it was.
  const usable = (outcome: CommentOutcome | undefined) =>
    outcome && !disabledReason(outcome) ? outcome : undefined;
  // What the button runs with no key held, and so what ⌘/Ctrl+Enter runs.
  const shownOutcome = usable(saved) ?? "comment";
  const buttonOutcome = usable(held) ?? shownOutcome;
  const labelOf = (outcome: CommentOutcome) =>
    commentOutcomeLabel(outcome, {
      settleOpensDialog: workItem ? settleOpensDialog(workItem) : false,
    });
  const canSend = Boolean(text.trim()) && !overLimit && !sending;

  // Saved on every change, so a reload or a crash keeps what was typed.
  const change = (value: string) => {
    show(value);
    setError(undefined);
    if (draftInReply) own.current = true;
    if (!own.current) setCommentDraft(itemId, value);
  };

  const discard = () => {
    liveSends.current.clear();
    if (own.current) {
      leaveOwn();
    } else {
      setCommentDraft(itemId, "");
      show("");
    }
    setError(undefined);
    setOpen(false);
  };

  // The outcome used becomes the button's next one, unless it was only the
  // Comment the button fell back to on an item that can't take the saved one.
  const remember = (outcome: CommentOutcome) => {
    if (outcome === shownOutcome && shownOutcome !== saved) return;
    saveCommentOutcome(outcome);
    setSaved(outcome);
  };

  // Only what went out leaves the draft, or the editor's own comment; text
  // added meanwhile stays. `sentOwn` is whose text went, read when it was
  // sent: the editor's own comment, discarded while it posted, takes
  // nothing from the draft, which is the Needs you reply's.
  const clearSent = (value: string, sentOwn: boolean, sendId: number) => {
    if (!liveSends.current.delete(sendId)) return;
    if (sentOwn) {
      if (!own.current) return;
      const rest = draftAfterSend(latest.current, value);
      if (rest) {
        show(rest);
      } else {
        leaveOwn();
        setOpen(false);
      }
      return;
    }
    const rest = draftAfterSend(getCommentDraft(itemId) ?? "", value);
    setCommentDraft(itemId, rest);
    // The editor shows its own comment, or nothing while the reply holds
    // the draft.
    if (own.current || inReply.current) return;
    show(rest);
    if (!rest) setOpen(false);
  };

  const send = async (value: string) => {
    const sentOwn = own.current;
    const sendId = (nextSend.current += 1);
    liveSends.current.add(sendId);
    setSending(true);
    setError(undefined);
    try {
      // A held comment, as editing work items is off, leaves the composer
      // as a sent one does.
      const comment = await postThreadComment(source, itemId, value);
      clearSent(value, sentOwn, sendId);
      remember("comment");
      if (comment !== "held") onPosted(comment);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "The comment couldn't be sent.",
      );
    } finally {
      liveSends.current.delete(sendId);
      setSending(false);
    }
  };

  /**
   * Posts the comment with `outcome`. Settle and snooze hold the comment
   * until their Undo toast closes, and clear the draft only once the item is
   * settled or snoozed: Cancel and Escape post nothing and keep it.
   */
  const run = (outcome: CommentOutcome | undefined, value: string) => {
    if (!outcome || !value.trim() || sending) return;
    if (limit !== undefined && value.length > limit) return;
    if (disabledReason(outcome)) return;
    if (outcome === "comment") {
      void send(value);
      return;
    }
    const openNext = prepareOpenNext?.();
    const sentOwn = own.current;
    const sendId = (nextSend.current += 1);
    liveSends.current.add(sendId);
    // A comment that couldn't go, as when the item's comments went away
    // meanwhile, stays as the draft.
    const done = ({ commentQueued }: { commentQueued: boolean }) => {
      remember(outcome);
      if (commentQueued) {
        clearSent(value, sentOwn, sendId);
      } else {
        liveSends.current.delete(sendId);
        showErrorToast({
          title: "Your comment wasn't posted",
          description:
            "The item's comments aren't available now. It's kept as a draft.",
        });
      }
      openNext?.();
    };
    if (outcome === "settle" && workItem) {
      settleBacklogItem(workItem, { comment: value, onSettled: done });
    } else if (outcome === "snooze") {
      requestSnooze(itemId, { comment: value, onSnoozed: done });
    }
  };

  // While ⌘/Ctrl is down, the button shows what Enter would run. Shift or
  // Alt alone change nothing, so typing a capital letter never does.
  const previewKeys = (event: React.KeyboardEvent) => {
    const mod = platform === "mac" ? event.metaKey : event.ctrlKey;
    setHeld(
      mod
        ? commentOutcomeForKeys(
            { shift: event.shiftKey, alt: event.altKey },
            shownOutcome,
          )
        : undefined,
    );
  };

  return (
    <div className="backlog-comment-composer">
      {open ? (
        <div
          onKeyDown={previewKeys}
          onKeyUp={previewKeys}
          onBlur={() => setHeld(undefined)}
        >
          <MarkdownEditor
            autoFocus
            aria-label="New comment"
            value={text}
            onChange={change}
            onSubmitWithModifiers={(value, keys) =>
              run(commentOutcomeForKeys(keys, shownOutcome), value)
            }
            onCancel={() => setOpen(false)}
            placeholder="Leave a comment. Markdown supported. Type @ to mention someone."
            minLines={3}
            mentions={commentMentionSearch(source, itemId)}
          />
          <div className="mt-2 flex min-h-7 items-center gap-2">
            {error ? (
              <p
                role="alert"
                className="min-w-0 flex-1 truncate text-xs text-destructive"
                title={error}
              >
                Not sent. {error}
              </p>
            ) : (
              <span className="flex-1" />
            )}
            {showCount && limit !== undefined ? (
              <Value tone={overLimit ? "danger" : "muted"}>
                {length.toLocaleString()} / {limit.toLocaleString()}
              </Value>
            ) : null}
            {text.trim() ? (
              <Button variant="ghost" size="sm" onClick={discard}>
                Discard
              </Button>
            ) : null}
            <span className="text-2xs text-muted-foreground">{sendKeys}</span>
            <SplitButton
              size="sm"
              onClick={() => run(buttonOutcome, text)}
              disabled={!canSend}
              menuLabel="Other ways to comment"
              menuDisabled={!canSend}
              side="top"
              menuClassName="min-w-56"
              menu={COMMENT_OUTCOMES.map((outcome) => {
                const reason = disabledReason(outcome);
                const keys = commentOutcomeKeys(outcome);
                return (
                  <DropdownMenuItem
                    key={outcome}
                    disabled={Boolean(reason)}
                    aria-description={reason}
                    onClick={() => run(outcome, text)}
                  >
                    <CheckIcon
                      aria-hidden="true"
                      className={cn(
                        "text-foreground",
                        outcome !== buttonOutcome && "invisible",
                      )}
                    />
                    <span className="flex flex-col">
                      <span>{labelOf(outcome)}</span>
                      {reason ? (
                        <span className="text-xs text-muted-foreground">
                          {reason}
                        </span>
                      ) : null}
                    </span>
                    {keys ? (
                      <DropdownMenuShortcut aria-hidden="true">
                        {formatKeyChord(
                          { key: "Enter", mod: true, ...keys },
                          platform,
                        )}
                      </DropdownMenuShortcut>
                    ) : null}
                  </DropdownMenuItem>
                );
              })}
            >
              {/* Every label takes the same cell, so the button keeps the
                  width of the longest and the footer doesn't shift. */}
              <span className="grid">
                {[...COMMENT_OUTCOMES.map(labelOf), "Sending…"].map((label) => {
                  const shown =
                    label === (sending ? "Sending…" : labelOf(buttonOutcome));
                  return (
                    <span
                      key={label}
                      aria-hidden={shown ? undefined : true}
                      className={cn(
                        "col-start-1 row-start-1",
                        !shown && "invisible",
                      )}
                    >
                      {label}
                    </span>
                  );
                })}
              </span>
            </SplitButton>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="backlog-comment-composer-field"
          onPointerEnter={preloadMarkdownEditor}
          onFocus={preloadMarkdownEditor}
          onClick={() => setOpen(true)}
        >
          {text.trim() ? (
            <span className="line-clamp-2 text-left">
              <span className="font-medium">Draft: </span>
              {text}
            </span>
          ) : (
            // Drawn as the editor's placeholder, which replaces it on click.
            <span data-placeholder="">Leave a comment…</span>
          )}
        </button>
      )}
    </div>
  );
}

function CommentThread({
  thread,
  seenAt,
  hidden,
  capability,
  mentions,
  onShowEarlier,
  onEdit,
  onDelete,
  onToggleReaction,
}: {
  thread: Extract<Thread, { kind: "ready" }>;
  seenAt: number | undefined;
  hidden: ReadonlySet<string>;
  capability: BacklogCommentsCapability;
  mentions: ReturnType<typeof commentMentionSearch>;
  onShowEarlier: () => void;
  onEdit: (comment: BacklogComment, body: string) => Promise<void>;
  onDelete: (comment: BacklogComment) => void;
  onToggleReaction: (
    comment: BacklogComment,
    reaction: BacklogReaction,
  ) => void;
}) {
  const comments = thread.comments.filter((comment) => !hidden.has(comment.id));
  const newIndex = firstNewCommentIndex(comments, thread.viewer, seenAt);
  const shownTotal =
    thread.total !== undefined ? thread.total - hidden.size : undefined;
  const earlier =
    shownTotal !== undefined
      ? Math.max(0, shownTotal - comments.length)
      : undefined;
  return (
    <>
      {thread.earlierCursor ? (
        <Button
          variant="outline"
          size="sm"
          className="mb-3 w-fit text-muted-foreground"
          disabled={thread.loadingEarlier}
          onClick={onShowEarlier}
        >
          <EarlierIcon data-icon="inline-start" />
          Show earlier comments
          {earlier ? <Value tone="muted">{earlier}</Value> : null}
        </Button>
      ) : null}
      {thread.earlierError ? (
        <p className="mb-3 text-xs text-muted-foreground">
          Earlier comments couldn't load. {thread.earlierError}
        </p>
      ) : null}
      <ol className="backlog-comments">
        {comments.map((comment, index) => (
          <CommentItem
            key={comment.id}
            comment={comment}
            viewer={thread.viewer}
            capability={capability}
            mentions={mentions}
            isFirstNew={index === newIndex}
            onEdit={onEdit}
            onDelete={onDelete}
            onToggleReaction={onToggleReaction}
          />
        ))}
      </ol>
    </>
  );
}

function CommentItem({
  comment,
  viewer,
  capability,
  mentions,
  isFirstNew,
  onEdit,
  onDelete,
  onToggleReaction,
}: {
  comment: BacklogComment;
  viewer: BacklogPerson;
  capability: BacklogCommentsCapability;
  mentions: ReturnType<typeof commentMentionSearch>;
  isFirstNew: boolean;
  onEdit: (comment: BacklogComment, body: string) => Promise<void>;
  onDelete: (comment: BacklogComment) => void;
  onToggleReaction: (
    comment: BacklogComment,
    reaction: BacklogReaction,
  ) => void;
}) {
  const own = isOwnComment(comment, viewer);
  const author = own ? "You" : comment.author.displayName || "Someone";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(comment.body);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const reactable = capability.reactions ?? [];
  const canEdit = own && capability.edit === true;
  const canDelete = own && capability.delete === true;

  const save = async (value: string) => {
    if (!value.trim() || saving) return;
    // Compared as written: adding indentation is a change.
    if (value === comment.body) {
      setEditing(false);
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      await onEdit(comment, value);
      setEditing(false);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "The edit wasn't saved.",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      {isFirstNew ? (
        <li className="backlog-comments-new" aria-label="New comments">
          New
        </li>
      ) : null}
      <li className="backlog-comment">
        <InitialsBadge
          name={comment.author.displayName}
          className="backlog-comment-avatar"
        />
        <article
          className="backlog-comment-box"
          aria-label={own ? "Your comment" : `${author}'s comment`}
        >
          <header className="backlog-comment-header">
            <span className="min-w-0 truncate font-medium text-foreground">
              {author}
            </span>
            <span className="shrink-0 text-muted-foreground">
              <span className="backlog-comment-verb">commented </span>
              {formatCommentTime(comment.createdAt)}
              {isEditedComment(comment) ? " · edited" : ""}
            </span>
            {comment.restrictedTo ? (
              <Chip className="backlog-comment-restricted">
                Restricted to {comment.restrictedTo}
              </Chip>
            ) : null}
            <span className="backlog-comment-actions ml-auto flex items-center gap-0.5">
              {reactable.length > 0 ? (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className={commentActionClassName}
                        aria-label="Add a reaction"
                      />
                    }
                  >
                    <ReactIcon />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {reactable.map((reaction) => (
                      <DropdownMenuItem
                        key={reaction}
                        onClick={() => onToggleReaction(comment, reaction)}
                      >
                        <span aria-hidden="true">
                          {reactionEmoji[reaction]}
                        </span>
                        {reactionNames[reaction]}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
              {canEdit || canDelete ? (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className={commentActionClassName}
                        aria-label="Comment actions"
                      />
                    }
                  >
                    <MoreIcon />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {canEdit ? (
                      <DropdownMenuItem
                        onClick={() => {
                          setDraft(comment.body);
                          setError(undefined);
                          setEditing(true);
                        }}
                      >
                        Edit
                      </DropdownMenuItem>
                    ) : null}
                    {canDelete ? (
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => onDelete(comment)}
                      >
                        Delete
                      </DropdownMenuItem>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </span>
          </header>
          <div className="backlog-comment-body">
            {editing ? (
              <>
                <MarkdownEditor
                  autoFocus
                  aria-label="Edit comment"
                  value={draft}
                  onChange={setDraft}
                  onSubmit={(value) => void save(value)}
                  // Escape saves the edit; Cancel discards it.
                  onCancel={() =>
                    draft.trim() ? void save(draft) : setEditing(false)
                  }
                  minLines={2}
                  mentions={mentions}
                />
                <div className="mt-2 flex items-center gap-2">
                  {error ? (
                    <p
                      role="alert"
                      className="min-w-0 flex-1 truncate text-xs text-destructive"
                      title={error}
                    >
                      Not saved. {error}
                    </p>
                  ) : (
                    <span className="flex-1" />
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setEditing(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    disabled={!draft.trim() || saving}
                    onClick={() => void save(draft)}
                  >
                    {saving ? "Saving…" : "Save"}
                  </Button>
                </div>
              </>
            ) : (
              <Markdown>{comment.body}</Markdown>
            )}
            {comment.reactions?.some((reaction) => reaction.count > 0) ? (
              <div className="backlog-comment-reactions">
                {comment.reactions
                  .filter((reaction) => reaction.count > 0)
                  .map((reaction) => {
                    const label = `${reactionNames[reaction.reaction]}: ${reaction.count}${reaction.viewerReacted ? ", including you" : ""}`;
                    const content = (
                      <>
                        <span aria-hidden="true">
                          {reactionEmoji[reaction.reaction]}
                        </span>
                        <Value aria-hidden="true">{reaction.count}</Value>
                      </>
                    );
                    return reactable.includes(reaction.reaction) ? (
                      <button
                        key={reaction.reaction}
                        type="button"
                        className="backlog-comment-reaction"
                        data-viewer-reacted={
                          reaction.viewerReacted ? "" : undefined
                        }
                        aria-pressed={reaction.viewerReacted}
                        aria-label={label}
                        onClick={() =>
                          onToggleReaction(comment, reaction.reaction)
                        }
                      >
                        {content}
                      </button>
                    ) : (
                      <span
                        key={reaction.reaction}
                        className="backlog-comment-reaction"
                        data-viewer-reacted={
                          reaction.viewerReacted ? "" : undefined
                        }
                        aria-label={label}
                      >
                        {content}
                      </span>
                    );
                  })}
              </div>
            ) : null}
          </div>
        </article>
      </li>
    </>
  );
}
