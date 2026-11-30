import type { AgentsSnapshot } from "@ajour/shared/agent-tools";
import { useState } from "react";
import { Chip } from "@/components/ui/chip";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Markdown } from "@/components/markdown";
import { splitFollowUps } from "@/domain/agents/chat-follow-ups";
import type {
  TimesheetChat,
  TimesheetChatEntry,
} from "@/domain/agents/timesheet-chat";
import { replyText, type TurnReply } from "@/domain/agents/turn-reply";
import { formatShortLocalDate } from "@/domain/time/local-date";
import { todayIsoDate } from "@/lib/utils";
import { ChatAction } from "./agent-receipt";
import { NowCards, type SessionActions } from "./agent-session-cards";

/*
 * An open chat of the agent panel: what needs the user now (open questions
 * and a running run) above the messages, then the messages, writes and
 * replies in order. A reply streams in as Markdown; its follow-ups line
 * becomes pills under the last answer, and a pill sends its words.
 */

const entryKey = (entry: TimesheetChatEntry) =>
  entry.kind === "action" ? `action:${entry.action.id}` : entry.id;

function waitingText(reply: Extract<TurnReply, { kind: "waiting" }>) {
  return reply.waitingFor === "agent-run"
    ? "Waiting for the agent task to finish"
    : "Waiting for the agent's other answer to finish";
}

function Reply({
  reply,
  last,
  onFollowUp,
}: {
  reply: TurnReply;
  last: boolean;
  onFollowUp(text: string): void;
}) {
  const { text, followUps } = splitFollowUps(replyText(reply), {
    done: reply.kind === "done",
  });
  return (
    <li className="agent-chat-reply">
      {reply.kind === "asking" ? (
        <p role="status" className="agent-chat-status">
          Thinking…
        </p>
      ) : reply.kind === "waiting" ? (
        <p role="status" className="agent-chat-status">
          {waitingText(reply)}
        </p>
      ) : null}
      {text ? <Markdown>{text}</Markdown> : null}
      {reply.kind === "done" && reply.historyLost ? (
        <p className="agent-chat-status">
          The agent couldn't pick up this chat where it left off, so it started
          over without the earlier messages.
        </p>
      ) : null}
      {reply.kind === "stopped" ? (
        <p className="agent-chat-status">Stopped.</p>
      ) : reply.kind === "failed" ? (
        <p role="alert" className="agent-chat-status agent-card-error">
          {reply.message}
        </p>
      ) : null}
      {last && followUps.length > 0 ? (
        <div className="agent-follow-ups" aria-label="Follow-ups">
          {followUps.map((followUp) => (
            <button
              key={followUp}
              type="button"
              className="agent-follow-up"
              onClick={() => onFollowUp(followUp)}
            >
              {followUp}
            </button>
          ))}
        </div>
      ) : null}
    </li>
  );
}

/**
 * A message's images: its thumbnails while the window holds them, each
 * opening larger in a dialog; after a restart, only a quiet chip that names
 * them, since their pixels were never kept.
 */
function MessageImages({
  urls,
  count,
}: {
  urls: readonly string[] | undefined;
  count: number;
}) {
  const [shown, setShown] = useState<number | null>(null);
  if (count === 0) return null;
  if (!urls) {
    return (
      <span className="agent-chat-message-context">
        <Chip>{count === 1 ? "Image" : `${count} images`}</Chip>
      </span>
    );
  }
  return (
    <>
      <span className="agent-chat-message-images">
        {urls.map((url, index) => (
          <button
            key={url}
            type="button"
            className="agent-chat-message-image"
            aria-label={`Show image ${index + 1}`}
            onClick={() => setShown(index)}
          >
            <img src={url} alt="" />
          </button>
        ))}
      </span>
      <Dialog
        open={shown !== null}
        onOpenChange={(open) => {
          if (!open) setShown(null);
        }}
      >
        <DialogContent className="agent-image-dialog sm:max-w-[min(90vw,72rem)]">
          <DialogTitle className="sr-only">
            Image {(shown ?? 0) + 1}
          </DialogTitle>
          {shown !== null ? (
            <img
              src={urls[shown]}
              alt={`Image ${shown + 1}`}
              className="agent-image-full"
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

export function AgentChatView({
  chat,
  snapshot,
  actions,
  going,
  sentImages,
  onFollowUp,
  onUndo,
}: {
  chat: TimesheetChat;
  snapshot: AgentsSnapshot | null;
  actions: SessionActions;
  going: boolean;
  /** The images each message sent this session, by message id. */
  sentImages: Readonly<Record<string, readonly string[]>>;
  onFollowUp(text: string): void;
  onUndo(actionId: string, undoToken: string): void;
}) {
  const year = Number(todayIsoDate().slice(0, 4));
  const lastReply = [...chat.entries]
    .reverse()
    .find((entry) => entry.kind === "reply");
  return (
    <div className="agent-chat">
      <NowCards snapshot={snapshot} actions={actions} />
      <ol className="agent-chat-log" role="log" aria-label="Messages">
        {chat.entries.map((entry) => {
          if (entry.kind === "message") {
            return (
              <li key={entryKey(entry)} className="agent-chat-message">
                {entry.context?.selected ? (
                  <span className="agent-chat-message-context">
                    <Chip tone="accent">
                      {entry.context.selected === 1
                        ? "1 entry"
                        : `${entry.context.selected} entries`}
                    </Chip>
                  </span>
                ) : null}
                <MessageImages
                  urls={sentImages[entry.id]}
                  count={entry.images ?? 0}
                />
                <p>{entry.text}</p>
                {entry.context?.weekOf && !entry.context.selected ? (
                  <span className="sr-only">
                    About the week of{" "}
                    {formatShortLocalDate(entry.context.weekOf, year)}
                  </span>
                ) : null}
              </li>
            );
          }
          if (entry.kind === "action") {
            const token = entry.action.undoToken;
            return (
              <ChatAction
                key={entryKey(entry)}
                action={entry.action}
                undo={entry.undo}
                onUndo={() => token && onUndo(entry.action.id, token)}
              />
            );
          }
          return (
            <Reply
              key={entryKey(entry)}
              reply={entry.reply}
              last={entry === lastReply && !going}
              onFollowUp={onFollowUp}
            />
          );
        })}
      </ol>
    </div>
  );
}
