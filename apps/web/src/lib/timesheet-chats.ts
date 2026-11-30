import { useSyncExternalStore } from "react";
import { z } from "zod";
import {
  agentTurnActionSchema,
  agentTurnBlockerSchema,
  type TimesheetChatContext,
} from "@ajour/shared/agent-runs";
import {
  applyChatTurnEvent,
  chatForStorage,
  chatGoing,
  chatReplyStarted,
  failChatReply,
  goingTurnId,
  markReceiptUndo,
  newChat,
  sendChatMessage,
  stopChatReply,
  type ChatMessageContext,
  type ReceiptUndo,
  type TimesheetChat,
} from "@/domain/agents/timesheet-chat";
import { watchAgentTurn, watchClosedConversations } from "@/lib/agent-turns";
import { cancelAgentTurn, startTimesheetChat } from "@/lib/app-api";

/*
 * The agent panel's chats about the timesheet (see "Agent panel" in
 * docs/agents/ux-spec.md). One store for the window, outside React, so
 * closing the panel keeps the open chat and a reply still coming carries
 * on. Each chat is its own conversation in the local API, which resumes it
 * when the user comes back to the chat.
 *
 * The recent chats are kept per device, like the side panel widths,
 * outside the local app state so they are never exported or synced: each
 * with its last entries, so reopening one shows it as it was.
 */

export const TIMESHEET_CHATS_STORAGE_KEY = "ajour.agent-chats";
/** The most chats kept, newest first. */
export const CHATS_KEPT = 20;
/** The most entries kept of each chat between launches. */
export const CHAT_ENTRIES_KEPT = 60;

/** The composer's words for a new chat, under the home. */
export const HOME_DRAFT = "";

export interface TimesheetChatsState {
  /** Newest change first. */
  chats: readonly TimesheetChat[];
  /** The chat the panel shows, or null for the home. */
  openId: string | null;
  /** The composer's words, by chat id, and HOME_DRAFT for a new chat. */
  drafts: Readonly<Record<string, string>>;
}

const replySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("asking") }),
  z.object({ kind: z.literal("waiting"), waitingFor: agentTurnBlockerSchema }),
  z.object({ kind: z.literal("streaming"), pieces: z.array(z.string()) }),
  z.object({
    kind: z.literal("done"),
    text: z.string(),
    historyLost: z.literal(true).optional(),
  }),
  z.object({ kind: z.literal("stopped"), text: z.string() }),
  z.object({
    kind: z.literal("failed"),
    text: z.string(),
    message: z.string(),
  }),
]);

const storedChatSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  title: z.string().max(200),
  createdAt: z.number(),
  updatedAt: z.number(),
  entries: z.array(
    z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("message"),
        id: z.string(),
        at: z.number(),
        text: z.string(),
        context: z
          .object({
            selected: z.number().int().nonnegative().optional(),
            weekOf: z.string().optional(),
          })
          .optional(),
      }),
      z.object({
        kind: z.literal("reply"),
        id: z.string(),
        at: z.number(),
        turnId: z.string().optional(),
        reply: replySchema,
      }),
      z.object({
        kind: z.literal("action"),
        at: z.number(),
        action: agentTurnActionSchema,
        undo: z
          .union([z.literal("undone"), z.object({ refused: z.string() })])
          .optional(),
      }),
    ]),
  ),
});

function getLocalStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/** The chats this device kept; a chat it can't read is dropped alone. */
export function parseStoredChats(value: string | null): TimesheetChat[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .flatMap((chat) => {
        const read = storedChatSchema.safeParse(chat);
        return read.success ? [read.data as TimesheetChat] : [];
      })
      .slice(0, CHATS_KEPT);
  } catch {
    return [];
  }
}

const byNewest = (left: TimesheetChat, right: TimesheetChat) =>
  right.updatedAt - left.updatedAt;

let state: TimesheetChatsState | undefined;
const listeners = new Set<() => void>();
/** Stops following each turn, by turn. */
const watching = new Map<string, () => void>();
/** The chats whose message waits for its turn to start. */
const starting = new Set<string>();
let unwatchClosed: (() => void) | undefined;

function read(): TimesheetChatsState {
  let chats: TimesheetChat[] = [];
  try {
    chats = parseStoredChats(
      getLocalStorage()?.getItem(TIMESHEET_CHATS_STORAGE_KEY) ?? null,
    );
  } catch {
    // Storage can be unavailable: the chats then last for this session.
  }
  return { chats: chats.sort(byNewest), openId: null, drafts: {} };
}

function getState() {
  state ??= read();
  unwatchClosed ??= watchClosedConversations((event) => {
    // A conversation closed under a reply still coming, as when another
    // chat or Deck took the agent: its text comes no more.
    const chat = getState().chats.find(
      (candidate) => candidate.conversationId === event.conversationId,
    );
    if (chat && chatGoing(chat)) updateChat(chat.id, stopChatReply);
  });
  return state;
}

function save(chats: readonly TimesheetChat[]) {
  try {
    getLocalStorage()?.setItem(
      TIMESHEET_CHATS_STORAGE_KEY,
      JSON.stringify(
        chats
          .filter((chat) => chat.entries.length > 0)
          .map((chat) => chatForStorage(chat, CHAT_ENTRIES_KEPT)),
      ),
    );
  } catch {
    // Full or unavailable storage keeps the chats for this session only.
  }
}

function publish(next: TimesheetChatsState, { persist = true } = {}) {
  const before = state;
  state = next;
  if (persist && before?.chats !== next.chats) save(next.chats);
  listeners.forEach((listener) => listener());
}

/**
 * Puts the chat's new version in, newest first, keeping CHATS_KEPT: the
 * oldest chat goes unless it is the one open or a reply is still coming.
 */
function putChat(chat: TimesheetChat, options?: { persist?: boolean }) {
  const current = getState();
  const others = current.chats.filter((candidate) => candidate.id !== chat.id);
  let chats = [chat, ...others].sort(byNewest);
  while (chats.length > CHATS_KEPT) {
    const oldest = [...chats]
      .reverse()
      .find(
        (candidate) =>
          candidate.id !== current.openId &&
          candidate.id !== chat.id &&
          !chatGoing(candidate),
      );
    if (!oldest) break;
    chats = chats.filter((candidate) => candidate !== oldest);
    forgetTurns(oldest);
  }
  publish({ ...current, chats }, options);
}

function updateChat(
  id: string,
  change: (chat: TimesheetChat) => TimesheetChat,
  options?: { persist?: boolean },
) {
  const chat = getState().chats.find((candidate) => candidate.id === id);
  if (!chat) return;
  const next = change(chat);
  if (next !== chat) putChat(next, options);
}

function forgetTurns(chat: TimesheetChat) {
  for (const entry of chat.entries) {
    if (entry.kind !== "reply" || !entry.turnId) continue;
    watching.get(entry.turnId)?.();
    watching.delete(entry.turnId);
  }
}

/**
 * Follows one of a chat's turns for as long as the window lives: its
 * reply's text and end, and each write it made, which can come after the
 * reply's last text.
 */
function watch(chatId: string, turnId: string) {
  if (watching.has(turnId)) return;
  watching.set(
    turnId,
    watchAgentTurn(turnId, (event) => {
      updateChat(
        chatId,
        (chat) => applyChatTurnEvent(chat, event, Date.now()),
        // The text streams in many pieces: the chat is kept once it ends.
        { persist: event.type !== "text" },
      );
    }),
  );
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const EMPTY: TimesheetChatsState = { chats: [], openId: null, drafts: {} };

/** The chats, the open one and the drafts, as the panel shows them. */
export function useTimesheetChats(): TimesheetChatsState {
  return useSyncExternalStore(subscribe, getState, () => EMPTY);
}

export function getTimesheetChats(): TimesheetChatsState {
  return getState();
}

/** Shows a chat, or the home with null, as New chat does. */
export function openTimesheetChat(id: string | null) {
  const current = getState();
  if (current.openId === id) return;
  if (id !== null && !current.chats.some((chat) => chat.id === id)) return;
  publish({ ...current, openId: id }, { persist: false });
}

/** The composer's words for the open chat, or the home's. */
export function editTimesheetDraft(key: string, text: string) {
  const current = getState();
  if ((current.drafts[key] ?? "") === text) return;
  publish(
    { ...current, drafts: { ...current.drafts, [key]: text } },
    { persist: false },
  );
}

export interface TimesheetMessage {
  text: string;
  /** What the page shows, sent so "these" and "this week" mean it. */
  context: TimesheetChatContext;
}

/** The chip a message keeps of its context. */
function shownContext(context: TimesheetChatContext): ChatMessageContext {
  return {
    ...(context.selectedEntryIds?.length
      ? { selected: context.selectedEntryIds.length }
      : {}),
    ...(context.weekOf ? { weekOf: context.weekOf } : {}),
  };
}

/**
 * Sends a message in the open chat, or starts a chat with it from the
 * home. The composer empties at once and the reply is on its way; a
 * refusal, such as no agent picked, shows as the reply's failure.
 */
export async function sendTimesheetMessage(message: TimesheetMessage) {
  const current = getState();
  const now = Date.now();
  const open = current.chats.find((chat) => chat.id === current.openId);
  const draftKey = open?.id ?? HOME_DRAFT;
  const chat = open ?? newChat(crypto.randomUUID(), now);
  const sent = sendChatMessage(chat, {
    id: crypto.randomUUID(),
    text: message.text,
    context: shownContext(message.context),
    now,
  });
  if (!sent) return;
  const { [draftKey]: _sent, ...drafts } = current.drafts;
  publish({ ...current, openId: sent.id, drafts }, { persist: false });
  putChat(sent);
  starting.add(sent.id);
  try {
    const turn = await startTimesheetChat({
      task: "timesheet.chat",
      chat: sent.id,
      message: message.text.trim(),
      context: message.context,
    });
    const stopped = !starting.has(sent.id);
    starting.delete(sent.id);
    if (stopped) {
      // Stop came while the message was on its way: the turn goes too.
      void cancelAgentTurn(turn.id).catch(() => undefined);
      return;
    }
    updateChat(sent.id, (chat) =>
      chatReplyStarted(chat, turn.id, turn.conversationId),
    );
    watch(sent.id, turn.id);
  } catch (error) {
    if (!starting.delete(sent.id)) return;
    updateChat(sent.id, (chat) =>
      failChatReply(
        chat,
        error instanceof Error
          ? error.message
          : "Ajour couldn't send the message.",
      ),
    );
  }
}

/** Stops the chat's reply: its turn, or the message before its turn started. */
export function stopTimesheetChat(chatId: string) {
  const chat = getState().chats.find((candidate) => candidate.id === chatId);
  if (!chat || !chatGoing(chat)) return;
  const turnId = goingTurnId(chat);
  if (turnId) {
    void cancelAgentTurn(turnId).catch(() => undefined);
    return;
  }
  starting.delete(chatId);
  updateChat(chatId, stopChatReply);
}

/** What Undo on one of the chat's receipts did. */
export function markTimesheetReceiptUndo(
  chatId: string,
  actionId: string,
  undo: ReceiptUndo,
) {
  updateChat(chatId, (chat) => markReceiptUndo(chat, actionId, undo), {
    persist: undo !== "undoing",
  });
}

/** Forgets every chat and stops following their turns, so a test starts again. */
export function resetTimesheetChatsForTests() {
  watching.forEach((unwatch) => unwatch());
  watching.clear();
  starting.clear();
  unwatchClosed?.();
  unwatchClosed = undefined;
  state = undefined;
}
