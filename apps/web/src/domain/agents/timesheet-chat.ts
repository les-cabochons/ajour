import type {
  AgentTurnAction,
  AgentTurnEvent,
  ChatPermission,
  ToolApproval,
  ToolApprovalOutcome,
} from "@ajour/shared/agent-runs";
import type { AgentSession, AgentsSnapshot } from "@ajour/shared/agent-tools";
import {
  applyReplyEvent,
  failReply,
  replyGoing,
  startReply,
  stopReply,
  type TurnReply,
} from "./turn-reply";

/*
 * One chat of the agent panel, about the user's timesheet. The user's
 * messages and the agent's replies alternate, one turn at a time: nothing
 * is sent while a reply is still coming. A message carries what the page
 * showed, the selected entries and the week, which its chips name.
 *
 * Each write the turn made comes in once as an action, before the reply's
 * text. An entry write carries its receipt: the entries it changed and its
 * one Undo, which the user can press from the chat.
 *
 * In Ask (#1040), each write the agent asks for first shows as a card the
 * user answers, before the reply, until the local API settles it.
 *
 * A task chat is one Ajour starts for a plugin's agent task, such as Enter
 * in Workday (ADR 0038): Ajour's message names the task, and the run is
 * the first reply. Its session's card stays at the top of the chat.
 */

/** What a message carried from the page, as its chip names it. */
export interface ChatMessageContext {
  /** How many selected entries went with it. */
  selected?: number;
  /** The Monday of the week the page showed. */
  weekOf?: string;
}

/**
 * An Ask card's state: waiting for the user, sent, or how the local API
 * settled it.
 */
export type ApprovalCardState = "waiting" | "answering" | ToolApprovalOutcome;

/** Whether an Ask card still takes the user's answer or is on its way. */
export const approvalOpen = (state: ApprovalCardState) =>
  state === "waiting" || state === "answering";

/** What Undo on a receipt did: going, done, or why it was refused. */
export type ReceiptUndo = "undoing" | "undone" | { refused: string };

export type TimesheetChatEntry =
  | {
      kind: "message";
      id: string;
      at: number;
      text: string;
      /** Set on the message Ajour wrote to start a task chat. */
      from?: "ajour";
      /** A quiet line under Ajour's message, such as MCP turned on. */
      note?: string;
      context?: ChatMessageContext;
      /**
       * How many images went with it. Their pixels stay in the window's
       * memory for the session; a restored chat names them only.
       */
      images?: number;
    }
  | {
      kind: "reply";
      id: string;
      at: number;
      /** Set once the turn started. */
      turnId?: string;
      reply: TurnReply;
    }
  | {
      kind: "action";
      at: number;
      action: AgentTurnAction;
      undo?: ReceiptUndo;
    }
  | {
      kind: "approval";
      at: number;
      turnId: string;
      approval: ToolApproval;
      /**
       * What the card asks, such as "Delete the Acme entry of Nov 24?",
       * written once when it came, so a later change doesn't reword it.
       */
      question: string;
      state: ApprovalCardState;
    };

/**
 * Who started a chat the user didn't: a scheduled task's run (#1021),
 * which the chat names on its first message and in Recent.
 */
export interface ChatOrigin {
  kind: "scheduled";
  taskId: string;
  taskName: string;
}

export interface TimesheetChat {
  /** The chat's own id, which the local API keys its conversation by. */
  id: string;
  /** From the first message, or the scheduled task's name and day. */
  title: string;
  /** Set when Ajour started the chat. */
  origin?: ChatOrigin;
  createdAt: number;
  updatedAt: number;
  entries: TimesheetChatEntry[];
  /** The conversation the chat's turns run in, once one started. */
  conversationId?: string;
  /** Set on a task chat: the run that started it. */
  task?: TaskChatRun;
  /**
   * What its agent may do with Ajour's tools (#1039). Absent on a chat kept
   * from before, which is Full access, as chats were then.
   */
  permission?: ChatPermission;
}

/** The plugin task's run a task chat started with. */
export interface TaskChatRun {
  pluginId: string;
  taskId: string;
  /** The task's label, such as "Enter in Workday". */
  label: string;
  weekOf: string;
  runId: string;
  /** The run's session, whose card the chat shows at its top. */
  sessionId: string;
  /**
   * The session's last state the window saw, kept so the chat's row shows
   * it after a restart, when the local API no longer knows the session.
   */
  state?: AgentSession["state"];
}

/** The task chat's run's session, while the local API still knows it. */
export function taskChatSession(
  chat: TimesheetChat,
  snapshot: AgentsSnapshot | null,
): AgentSession | undefined {
  const { task } = chat;
  if (!task) return undefined;
  return snapshot?.sessions.find((session) => session.id === task.sessionId);
}

/** A task chat's run's state: its session's, or the last one seen. */
export function taskChatState(
  chat: TimesheetChat,
  snapshot: AgentsSnapshot | null,
): AgentSession["state"] | undefined {
  return taskChatSession(chat, snapshot)?.state ?? chat.task?.state;
}

/** Keeps the task chat's run's state as its session reports it. */
export function rememberTaskState(
  chat: TimesheetChat,
  sessions: readonly Pick<AgentSession, "id" | "state">[],
): TimesheetChat {
  const { task } = chat;
  if (!task) return chat;
  const state = sessions.find(
    (session) => session.id === task.sessionId,
  )?.state;
  if (!state || state === task.state) return chat;
  return { ...chat, task: { ...task, state } };
}

/** The longest title, from the first message's first line. */
export const CHAT_TITLE_MAX = 60;

export function chatTitle(text: string): string {
  const line = text.trim().split(/\r?\n/, 1)[0]!.trim();
  return line.length > CHAT_TITLE_MAX
    ? `${line.slice(0, CHAT_TITLE_MAX - 1).trimEnd()}…`
    : line;
}

export function newChat(id: string, now: number): TimesheetChat {
  return { id, title: "", createdAt: now, updatedAt: now, entries: [] };
}

/**
 * The chat Ajour starts for a task's run, once the run started: Ajour's
 * message, then the run's turn as the first reply.
 */
export function startedTaskChat({
  id,
  title,
  task,
  opener,
  turnId,
  conversationId,
  now,
}: {
  id: string;
  title: string;
  task: TaskChatRun;
  opener: { id: string; text: string; note?: string };
  turnId: string;
  conversationId: string;
  now: number;
}): TimesheetChat {
  return {
    id,
    title: chatTitle(title),
    createdAt: now,
    updatedAt: now,
    conversationId,
    task,
    entries: [
      {
        kind: "message",
        id: opener.id,
        at: now,
        text: opener.text,
        from: "ajour",
        ...(opener.note ? { note: opener.note } : {}),
      },
      {
        kind: "reply",
        id: replyIdOf(opener.id),
        at: now,
        turnId,
        reply: startReply(),
      },
    ],
  };
}

/** The reply still coming, if any: only one at a time. */
function goingReply(chat: TimesheetChat) {
  for (let index = chat.entries.length - 1; index >= 0; index -= 1) {
    const entry = chat.entries[index]!;
    if (entry.kind === "reply") return replyGoing(entry.reply) ? entry : null;
  }
  return null;
}

/** Whether a reply is still coming, so nothing else is sent and Stop shows. */
export const chatGoing = (chat: TimesheetChat) => goingReply(chat) !== null;

/** The turn of the reply still coming, once it started. */
export const goingTurnId = (chat: TimesheetChat) => goingReply(chat)?.turnId;

/**
 * Sends `text` as message `id`: the reply is on its way. Undefined for
 * blank words, or while a reply is still coming.
 */
export function sendChatMessage(
  chat: TimesheetChat,
  {
    id,
    text,
    context,
    now,
    images = 0,
  }: {
    id: string;
    text: string;
    context?: ChatMessageContext;
    images?: number;
    now: number;
  },
): TimesheetChat | undefined {
  const message = text.trim();
  if (!message || chatGoing(chat)) return undefined;
  const shown =
    context && (context.selected || context.weekOf) ? { context } : {};
  return {
    ...chat,
    title: chat.title || chatTitle(message),
    updatedAt: now,
    entries: [
      ...chat.entries,
      {
        kind: "message",
        id,
        at: now,
        text: message,
        ...shown,
        ...(images > 0 ? { images } : {}),
      },
      { kind: "reply", id: replyIdOf(id), at: now, reply: startReply() },
    ],
  };
}

function withGoingReply(
  chat: TimesheetChat,
  change: (reply: TurnReply) => TurnReply,
  turnId?: string,
): TimesheetChat {
  const going = goingReply(chat);
  if (!going) return chat;
  return {
    ...chat,
    entries: chat.entries.map((entry) =>
      entry === going
        ? {
            ...going,
            ...(turnId ? { turnId } : {}),
            reply: change(going.reply),
          }
        : entry,
    ),
  };
}

/** The reply entry a message gets, by the message's id. */
export const replyIdOf = (messageId: string) => `${messageId}:reply`;

/**
 * The turn of message `messageId` started: its events are now that
 * message's reply's, and no other's. A reply the user stopped before its
 * turn started keeps its turn too, stopped as it is, so a write that turn
 * made before the Stop reached it still shows.
 */
export function chatReplyStarted(
  chat: TimesheetChat,
  messageId: string,
  turnId: string,
  conversationId: string,
): TimesheetChat {
  const replyId = replyIdOf(messageId);
  return {
    ...chat,
    conversationId,
    entries: chat.entries.map((entry) =>
      entry.kind === "reply" && entry.id === replyId
        ? { ...entry, turnId }
        : entry,
    ),
  };
}

/** Whether the chat holds an answer the agent finished, so a message continues it. */
export const chatContinues = (chat: TimesheetChat) =>
  chat.entries.some(
    (entry) => entry.kind === "reply" && entry.reply.kind === "done",
  );

/** The reply's turn couldn't start. */
export function failChatReply(
  chat: TimesheetChat,
  message: string,
): TimesheetChat {
  return withGoingReply(chat, (reply) => failReply(reply, message));
}

/** The reply stopped, as when its conversation closed under it. */
export function stopChatReply(chat: TimesheetChat): TimesheetChat {
  return withGoingReply(chat, stopReply);
}

/**
 * Moves the chat on with one event of one of its turns: a reply's text or
 * end, or a write it made, shown once as an action before that reply.
 * `describe` writes an Ask card's question (#1040).
 */
export function applyChatTurnEvent(
  chat: TimesheetChat,
  event: AgentTurnEvent,
  now: number,
  describe: (approval: ToolApproval) => string = (approval) =>
    `Run ${approval.tool}?`,
): TimesheetChat {
  if (event.type === "conversation-closed") return chat;
  const at = chat.entries.findIndex(
    (entry) => entry.kind === "reply" && entry.turnId === event.turnId,
  );
  const target = chat.entries[at];
  if (target?.kind !== "reply") return chat;
  if (event.type === "action") {
    const shown = chat.entries.some(
      (entry) => entry.kind === "action" && entry.action.id === event.action.id,
    );
    if (shown) return chat;
    return {
      ...chat,
      updatedAt: now,
      entries: [
        ...chat.entries.slice(0, at),
        { kind: "action", at: now, action: event.action },
        ...chat.entries.slice(at),
      ],
    };
  }
  if (event.type === "approval") {
    if (cardOf(chat, event.approval.id)) return chat;
    return {
      ...chat,
      updatedAt: now,
      entries: [
        ...chat.entries.slice(0, at),
        {
          kind: "approval",
          at: now,
          turnId: event.turnId,
          approval: event.approval,
          question: describe(event.approval),
          state: "waiting",
        },
        ...chat.entries.slice(at),
      ],
    };
  }
  if (event.type === "approval-settled") {
    return settleCards(chat, (card) =>
      card.approval.id === event.id ? event.outcome : undefined,
    );
  }
  const reply = applyReplyEvent(target.reply, event);
  // A turn that ended leaves no card waiting, if its settle never came.
  const settled =
    event.type === "ended"
      ? settleCards(chat, (card) =>
          card.turnId === event.turnId && approvalOpen(card.state)
            ? "withdrawn"
            : undefined,
        )
      : chat;
  if (reply === target.reply) return settled;
  return {
    ...settled,
    updatedAt: replyGoing(reply) ? chat.updatedAt : now,
    entries: settled.entries.map((entry) =>
      entry === target ? { ...target, reply } : entry,
    ),
  };
}

type ApprovalEntry = Extract<TimesheetChatEntry, { kind: "approval" }>;

function cardOf(chat: TimesheetChat, id: string) {
  return chat.entries.find(
    (entry): entry is ApprovalEntry =>
      entry.kind === "approval" && entry.approval.id === id,
  );
}

/** Each card `settle` names an outcome for takes it; the rest stay. */
function settleCards(
  chat: TimesheetChat,
  settle: (card: ApprovalEntry) => ToolApprovalOutcome | undefined,
): TimesheetChat {
  let changed = false;
  const entries = chat.entries.map((entry) => {
    if (entry.kind !== "approval") return entry;
    const state = settle(entry);
    if (!state || state === entry.state) return entry;
    changed = true;
    return { ...entry, state };
  });
  return changed ? { ...chat, entries } : chat;
}

/**
 * The local API no longer holds card `id`, as when its answer came back
 * refused because the call stopped waiting: it ran out, or was withdrawn.
 */
export function approvalGone(
  chat: TimesheetChat,
  id: string,
  now: number,
): TimesheetChat {
  return settleCards(chat, (card) =>
    card.approval.id === id && approvalOpen(card.state)
      ? now >= card.approval.expiresAt
        ? "expired"
        : "withdrawn"
      : undefined,
  );
}

/**
 * The user answered card `id`, or the answer didn't reach the local API
 * and the card waits again. A settled card takes nothing more.
 */
export function markApproval(
  chat: TimesheetChat,
  id: string,
  state: "waiting" | "answering",
): TimesheetChat {
  const card = cardOf(chat, id);
  if (!card || !approvalOpen(card.state) || card.state === state) return chat;
  return {
    ...chat,
    entries: chat.entries.map((entry) =>
      entry === card ? { ...card, state } : entry,
    ),
  };
}

/** What Undo on the receipt of `actionId` did. */
export function markReceiptUndo(
  chat: TimesheetChat,
  actionId: string,
  undo: ReceiptUndo,
): TimesheetChat {
  return {
    ...chat,
    entries: chat.entries.map((entry) =>
      entry.kind === "action" && entry.action.id === actionId
        ? { ...entry, undo }
        : entry,
    ),
  };
}

/**
 * A chat as this device keeps it between launches: its last entries, with
 * a reply that was still coming kept as stopped, since its turn's events
 * are gone with the window.
 */
export function chatForStorage(
  chat: TimesheetChat,
  entriesMax: number,
): TimesheetChat {
  const entries = chat.entries.slice(-entriesMax).map((entry) => {
    if (entry.kind === "reply" && replyGoing(entry.reply)) {
      return { ...entry, reply: stopReply(entry.reply) };
    }
    // Its turn is gone with the window, and the local API with it.
    if (entry.kind === "approval" && approvalOpen(entry.state)) {
      return { ...entry, state: "withdrawn" as const };
    }
    if (entry.kind === "action" && entry.undo === "undoing") {
      const { undo: _undo, ...rest } = entry;
      return rest;
    }
    return entry;
  });
  const { conversationId: _conversation, ...rest } = chat;
  return { ...rest, entries };
}
