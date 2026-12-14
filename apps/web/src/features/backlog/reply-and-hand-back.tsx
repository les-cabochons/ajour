import { useEffect, useMemo, useState } from "react";
import { MarkdownEditor } from "@/components/markdown-editor";
import { SectionHeading } from "@/components/section-heading";
import { Button } from "@/components/ui/button";
import { waitLabel } from "@/domain/backlog/needs-you";
import type { ProcessReading } from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";
import { commentMentionSearch } from "@/features/backlog/comment-threads";
import { useNeedYouReasonLines } from "@/features/backlog/needs-you-reasons";
import { useSourceToolName } from "@/features/backlog/open-in-source-link";
import {
  readReplyHandBack,
  replyAndHandBack,
} from "@/features/backlog/reply-hand-back";
import { describeHandBack } from "@/features/backlog/settle-draft";
import { useNeedsYou } from "@/features/backlog/use-process-reading";
import {
  draftAfterSend,
  getCommentDraft,
  setCommentDraft,
  subscribeCommentDrafts,
} from "@/lib/comment-drafts";
import { useNow } from "@/lib/use-now";
import { usePluginsOverview } from "@/lib/use-plugins-overview";

/**
 * The peek's Needs you section (#1083), shown while the item is with the
 * user: why the agent asked and how long it waited, a reply, and **Reply
 * and hand back**, which posts the reply as a tracker comment and applies
 * the profile's hand-back in one action, with Undo. `focusRequest` changes
 * when a row's menu asked to reply, and the reply takes the focus.
 */
export function PeekReplyAndHandBack({
  item,
  focusRequest,
}: {
  item: LocalWorkItem;
  focusRequest?: number;
}) {
  const { items, since, process } = useNeedsYou();
  if (!items.some((candidate) => candidate._id === item._id)) return null;
  return (
    <ReplyAndHandBack
      key={item._id}
      item={item}
      process={process}
      since={since}
      focusRequest={focusRequest}
    />
  );
}

function ReplyAndHandBack({
  item,
  process,
  since,
  focusRequest,
}: {
  item: LocalWorkItem;
  process: ProcessReading;
  since: Readonly<Record<string, number>>;
  focusRequest?: number;
}) {
  const overview = usePluginsOverview();
  const now = useNow(60_000);
  const toolName = useSourceToolName(item);
  // The reading changes with the items, the plugins and the handoffs,
  // which is all the hand-back reads from the store.
  const plan = useMemo(
    () => readReplyHandBack(item),
    [item, process, overview],
  );
  const asked = useMemo(() => [item], [item]);
  const reason = useNeedYouReasonLines(process, asked, true, since)(item);
  // The reply is the item's comment draft, so Undo, or a post that failed,
  // puts it back here.
  const [text, setText] = useState(() => getCommentDraft(item._id) ?? "");
  useEffect(
    () =>
      subscribeCommentDrafts((itemId, draft) => {
        if (itemId === item._id) setText(draft);
      }),
    [item._id],
  );
  const limit =
    plan?.kind === "ready" ? plan.comments.capability.maxLength : undefined;
  const tooLong = limit !== undefined && text.length > limit;
  const refusal =
    plan?.kind === "refused" ? `Can't hand back: ${plan.reason}` : undefined;
  // A row's menu asked to reply just now: the reply takes the focus. The
  // section coming back later, as after Undo, leaves the focus where it is.
  const [mountedAt] = useState(Date.now);
  const autoFocus =
    focusRequest !== undefined && focusRequest >= mountedAt - 2_000;
  const canSend = plan?.kind === "ready" && text.trim() !== "" && !tooLong;
  const send = (value: string) => {
    if (!canSend) return;
    const result = replyAndHandBack(item, value);
    if (result.settled && result.commentQueued) {
      setCommentDraft(
        item._id,
        draftAfterSend(getCommentDraft(item._id) ?? "", value),
      );
    }
  };
  const age = waitLabel(since[item._id], now);

  return (
    <section aria-label="Needs you" className="flex flex-col gap-2">
      <SectionHeading trailing={age}>Needs you</SectionHeading>
      {reason ? <p className="text-sm">{reason}</p> : null}
      <MarkdownEditor
        key={focusRequest}
        aria-label="Reply"
        className="composer-body"
        value={text}
        onChange={(value) => {
          setText(value);
          setCommentDraft(item._id, value);
        }}
        onSubmit={send}
        placeholder={`Reply in ${toolName}…`}
        minLines={2}
        autoFocus={autoFocus}
        mentions={
          plan?.kind === "ready"
            ? commentMentionSearch(plan.comments, item._id)
            : undefined
        }
      />
      {tooLong && limit !== undefined ? (
        <p className="text-xs text-destructive" role="alert">
          {toolName} takes up to {limit.toLocaleString()} characters.
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">
          {plan?.kind === "ready"
            ? describeHandBack(plan.change, item)
            : refusal}
        </p>
        <Button
          size="sm"
          disabled={!canSend}
          onClick={() => send(text)}
          aria-description={refusal}
        >
          Reply and hand back
        </Button>
      </div>
    </section>
  );
}
