import { useSyncExternalStore } from "react";
import { z } from "zod";
import type { AgentSession } from "@ajour/shared/agent-tools";
import {
  agentTurnActionSchema,
  agentTurnBlockerSchema,
  chatIdSchema,
  chatPermissionSchema,
  toolApprovalOutcomeSchema,
  toolApprovalSchema,
  type AgentRunStarted,
  type ChatPermission,
  type AgentTaskStatus,
  type TaskChatStarted,
  type ScheduledStart,
  type TimesheetChatContext,
  type TimesheetChatImage,
  type ToolApproval,
  type ToolApprovalAnswer,
} from "@ajour/shared/agent-runs";
import {
  admitImages,
  imageOnlyMessage,
  unreadableImageMessage,
} from "@/domain/agents/chat-images";
import {
  applyChatTurnEvent,
  chatContinues,
  chatForStorage,
  chatGoing,
  chatReplyStarted,
  failChatReply,
  goingTurnId,
  approvalGone,
  markApproval,
  markReceiptUndo,
  newChat,
  rememberTaskState,
  sendChatMessage,
  startedTaskChat,
  stopChatReply,
  type ChatMessageContext,
  type ChatOrigin,
  type ReceiptUndo,
  type TimesheetChat,
} from "@/domain/agents/timesheet-chat";
import { watchAgentTurn, watchClosedConversations } from "@/lib/agent-turns";
import {
  appApiErrorStatus,
  answerToolApproval,
  cancelAgentTurn,
  startAgentRun,
  startTimesheetChat,
} from "@/lib/app-api";
import { agentTasksOffered, defaultChatPermission } from "@/lib/agent-runner";
import { describeToolApproval } from "@/domain/agents/tool-approval";
import { localStore } from "@/lib/local-store";
import { todayIsoDate } from "@/lib/utils";
import { formatShortLocalDate } from "@/domain/time/local-date";
import { base64Blob, encodeChatImage } from "@/lib/chat-image-encode";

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
  /** The images in the composer, by the same keys as `drafts`. */
  attachments: Readonly<Record<string, readonly ChatAttachment[]>>;
  /**
   * The images each message sent this session, as object URLs, by message
   * id. Never stored: a restored chat's message only counts them.
   */
  sentImages: Readonly<Record<string, readonly string[]>>;
  /**
   * The permission mode the home's composer set for the next new chat
   * (#1039), until that chat starts. Settings › Agents' default otherwise.
   */
  homePermission?: ChatPermission;
}

/**
 * An image in the composer: shown at once from its object URL, while it is
 * made ready to send (`lib/chat-image-encode.ts`).
 */
export interface ChatAttachment {
  id: string;
  name: string;
  file: Blob;
  /** An object URL of the file as the user gave it. */
  url: string;
  ready: Promise<TimesheetChatImage>;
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
  id: chatIdSchema,
  title: z.string().max(200),
  origin: z
    .object({
      kind: z.literal("scheduled"),
      taskId: z.string().max(64),
      taskName: z.string().max(200),
    })
    .optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  task: z
    .object({
      pluginId: z.string(),
      taskId: z.string(),
      label: z.string(),
      weekOf: z.string(),
      runId: z.string(),
      sessionId: z.string(),
      state: z
        .enum(["active", "stalled", "done", "failed", "cancelled"])
        .optional(),
    })
    .optional(),
  permission: chatPermissionSchema.optional(),
  entries: z.array(
    z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("message"),
        id: z.string(),
        at: z.number(),
        text: z.string(),
        from: z.literal("ajour").optional(),
        note: z.string().optional(),
        images: z.number().int().positive().optional(),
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
      // Kept settled: a card still open is withdrawn when stored (#1040).
      z.object({
        kind: z.literal("approval"),
        at: z.number(),
        turnId: z.string(),
        approval: toolApprovalSchema,
        question: z.string(),
        state: toolApprovalOutcomeSchema,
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
/**
 * The message, by chat, that waits for its turn to start. Stop forgets it,
 * so a start that answers late knows whether it is still the one waited
 * for, or a message the user stopped, even once another was sent.
 */
const starting = new Map<string, string>();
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
  return {
    chats: chats.sort(byNewest),
    openId: null,
    drafts: {},
    attachments: {},
    sentImages: {},
  };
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
  let { sentImages } = current;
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
    // Its messages' images go with it.
    for (const entry of oldest.entries) {
      const urls = entry.kind === "message" && sentImages[entry.id];
      if (!urls) continue;
      urls.forEach((url) => URL.revokeObjectURL(url));
      const { [entry.id]: _gone, ...kept } = sentImages;
      sentImages = kept;
    }
  }
  publish({ ...current, chats, sentImages }, options);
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
        (chat) => applyChatTurnEvent(chat, event, Date.now(), describeForCard),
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

const EMPTY: TimesheetChatsState = {
  chats: [],
  openId: null,
  drafts: {},
  attachments: {},
  sentImages: {},
};

/** The chats, the open one and the drafts, as the panel shows them. */
export function useTimesheetChats(): TimesheetChatsState {
  return useSyncExternalStore(subscribe, getState, () => EMPTY);
}

export function getTimesheetChats(): TimesheetChatsState {
  return getState();
}

/**
 * The permission mode the composer shows (#1039): the open chat's, Full
 * access for one kept from before modes; on the home, the one set for the
 * next chat, or Settings › Agents' default.
 */
export function composerPermission(
  current: TimesheetChatsState,
): ChatPermission {
  const open = current.chats.find((chat) => chat.id === current.openId);
  if (open) return open.permission ?? "full";
  return current.homePermission ?? defaultChatPermission();
}

/**
 * Sets the open chat's permission mode, kept with it, or on the home the
 * mode the next new chat starts in. Its next turn goes in it.
 */
export function setTimesheetChatPermission(permission: ChatPermission) {
  const current = getState();
  const open = current.chats.find((chat) => chat.id === current.openId);
  if (open) {
    if (open.permission !== permission) {
      updateChat(open.id, (chat) => ({ ...chat, permission }));
    }
    return;
  }
  if (current.homePermission === permission) return;
  publish({ ...current, homePermission: permission }, { persist: false });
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

function setAttachments(key: string, list: readonly ChatAttachment[]) {
  const current = getState();
  const { [key]: _old, ...rest } = current.attachments;
  publish(
    {
      ...current,
      attachments: list.length > 0 ? { ...rest, [key]: list } : rest,
    },
    { persist: false },
  );
}

/**
 * Puts images in the composer of `key`, as they are pasted, dropped or
 * picked. Each shows at once and is made ready to send meanwhile. Returns
 * why any file stayed out: not an image, or past the message's limit.
 */
export function attachTimesheetImages(
  key: string,
  files: readonly File[],
): string | undefined {
  const held = getState().attachments[key] ?? [];
  const { admitted, refusal } = admitImages(held.length, files);
  if (admitted.length > 0) {
    setAttachments(key, [
      ...held,
      ...admitted.map((file) => {
        const ready = encodeChatImage(file);
        // Sending reads the failure; nothing else waits for it.
        ready.catch(() => undefined);
        return {
          id: crypto.randomUUID(),
          name: file.name,
          file,
          url: URL.createObjectURL(file),
          ready,
        };
      }),
    ]);
  }
  return refusal;
}

/** Removes one image from the composer, as its × does. */
export function removeTimesheetImage(key: string, id: string) {
  const held = getState().attachments[key] ?? [];
  const image = held.find((candidate) => candidate.id === id);
  if (!image) return;
  URL.revokeObjectURL(image.url);
  setAttachments(
    key,
    held.filter((candidate) => candidate !== image),
  );
}

/**
 * Sends a message in the open chat, or starts a chat with it from the
 * home, with the composer's images; images alone send "See the attached
 * image." The composer empties at once and the reply is on its way. A
 * refusal, such as no agent picked or an agent that can't read images,
 * shows as the reply's failure and puts the message's images and words
 * back in the composer, to send again.
 */
export async function sendTimesheetMessage(message: TimesheetMessage) {
  const current = getState();
  const now = Date.now();
  const open = current.chats.find((chat) => chat.id === current.openId);
  const draftKey = open?.id ?? HOME_DRAFT;
  const images = current.attachments[draftKey] ?? [];
  const typed = message.text.trim();
  const text = typed || (images.length ? imageOnlyMessage(images.length) : "");
  const chat = open ?? {
    ...newChat(crypto.randomUUID(), now),
    permission: current.homePermission ?? defaultChatPermission(),
  };
  const continues = chatContinues(chat);
  const messageId = crypto.randomUUID();
  const sent = sendChatMessage(chat, {
    id: messageId,
    text,
    context: shownContext(message.context),
    images: images.length,
    now,
  });
  if (!sent) return;
  const { [draftKey]: _words, ...drafts } = current.drafts;
  const { [draftKey]: _images, ...attachments } = current.attachments;
  const { homePermission: _mode, ...rest } = current;
  publish(
    {
      // A new chat took the home's mode: the next one starts from Settings.
      ...(open ? current : rest),
      openId: sent.id,
      drafts,
      attachments,
      sentImages: images.length
        ? {
            ...current.sentImages,
            [messageId]: images.map((image) => image.url),
          }
        : current.sentImages,
    },
    { persist: false },
  );
  putChat(sent);
  starting.set(sent.id, messageId);
  try {
    const encoded = await Promise.all(
      images.map((image) =>
        image.ready.catch(() => {
          throw new Error(unreadableImageMessage(image.name));
        }),
      ),
    );
    const turn = await startTimesheetChat({
      task: "timesheet.chat",
      chat: sent.id,
      message: text,
      context: message.context,
      permission: sent.permission ?? "full",
      ...(continues ? { continues: true } : {}),
      ...(encoded.length ? { images: encoded } : {}),
    });
    const stopped = starting.get(sent.id) !== messageId;
    if (!stopped) starting.delete(sent.id);
    // The turn is this message's own, stopped or not: a write it made
    // before a Stop reached it shows under it.
    updateChat(sent.id, (chat) =>
      chatReplyStarted(chat, messageId, turn.id, turn.conversationId),
    );
    watch(sent.id, turn.id);
    if (stopped) {
      // Stop came while the message was on its way: the turn goes too.
      void cancelAgentTurn(turn.id).catch(() => undefined);
    }
  } catch (error) {
    if (starting.get(sent.id) !== messageId) return;
    starting.delete(sent.id);
    updateChat(sent.id, (chat) =>
      failChatReply(
        chat,
        error instanceof Error
          ? error.message
          : "Ajour couldn't send the message.",
      ),
    );
    if (images.length > 0) {
      // The bubble keeps showing them; the composer holds them to resend.
      setAttachments(
        sent.id,
        images.map((image) => ({
          ...image,
          id: crypto.randomUUID(),
          url: URL.createObjectURL(image.file),
        })),
      );
      if (typed && !getState().drafts[sent.id]) {
        editTimesheetDraft(sent.id, message.text);
      }
    }
  }
}

/** What the task chat says when its start turned MCP on. */
export const mcpTurnedOnNote = (label: string) =>
  `Turned on MCP so ${label} can reach your timesheet. Turn it off in Settings › MCP.`;

/**
 * Keeps each task chat's run's state as the agent sessions report it, so
 * its row shows it after a restart too.
 */
export function rememberTaskSessions(
  sessions: readonly Pick<AgentSession, "id" | "state">[],
) {
  for (const chat of getState().chats) {
    if (chat.task) updateChat(chat.id, (it) => rememberTaskState(it, sessions));
  }
}

/**
 * A plugin task's run as its task chat: Ajour's message names the task, or
 * the client that started it, and the run streams in as the first reply.
 */
function taskChatOf(
  run: AgentRunStarted,
  label: string,
  now: number,
  startedBy?: string,
) {
  const week = formatShortLocalDate(run.weekOf, new Date(now).getFullYear());
  const chat = startedTaskChat({
    id: run.chat,
    title: `${label} · Week of ${week}`,
    task: {
      pluginId: run.pluginId,
      taskId: run.taskId,
      label,
      weekOf: run.weekOf,
      runId: run.id,
      sessionId: run.sessionId,
    },
    opener: {
      id: crypto.randomUUID(),
      text: startedBy
        ? `${startedBy} started ${label} for the week of ${week}.`
        : `${label} for the week of ${week}.`,
      ...(run.mcpTurnedOn ? { note: mcpTurnedOnNote(label) } : {}),
    },
    turnId: run.turnId,
    conversationId: run.conversationId,
    now,
  });
  // Its run started in this mode; its later turns keep it (#1039).
  return { ...chat, permission: run.permission ?? defaultChatPermission() };
}

/**
 * Starts a plugin's agent task for the week of `weekOf` as a task chat,
 * and opens it: Ajour's message names the task, and the run streams in as
 * the first reply. A refused start, such as another task running, makes no
 * chat and rejects with Ajour's sentence.
 */
export async function startTaskChat(
  task: Pick<AgentTaskStatus, "pluginId" | "taskId" | "label">,
  weekOf: string,
): Promise<AgentRunStarted> {
  const id = crypto.randomUUID();
  const run = await startAgentRun({
    pluginId: task.pluginId,
    taskId: task.taskId,
    weekOf,
    chat: id,
  });
  putChat(taskChatOf(run, task.label, Date.now()));
  publish({ ...getState(), openId: id }, { persist: false });
  watch(id, run.turnId);
  return run;
}

/**
 * Adds a task chat an agent started with start_agent_task (#1038) to
 * Recent, without opening it, and follows its run: its turn's events so
 * far replay to it. Its first message names the client that started it,
 * when that isn't one of Ajour's own chats. A chat the window already has
 * stays as it is.
 */
export function adoptTaskChat(started: TaskChatStarted) {
  const { run, label } = started;
  if (getState().chats.some((chat) => chat.id === run.chat)) return;
  putChat(
    taskChatOf(
      { ...run, ...(started.mcpTurnedOn ? { mcpTurnedOn: true } : {}) },
      label,
      Date.now(),
      started.startedBy,
    ),
  );
  watch(run.chat, run.turnId);
}

/** Calls `listener` on each change of the chats, until the returned stop. */
export function subscribeTimesheetChats(listener: () => void) {
  getState();
  return subscribe(listener);
}

export interface ScheduledChatStart {
  /** The chat's id, which the run's claim already names. */
  chatId: string;
  title: string;
  origin: ChatOrigin;
  /** The scheduled task's prompt, sent as the chat's first message. */
  text: string;
  context: TimesheetChatContext;
  /** The run's claim, which the local API checks on every try. */
  scheduled: ScheduledStart;
  /**
   * The capture of the desktop app the task reads (#1025), sent as the
   * first message's image.
   */
  images?: readonly TimesheetChatImage[];
}

/** An image the chat shows under its message, from the bytes it sent. */
function imageUrl(image: TimesheetChatImage): string {
  return URL.createObjectURL(base64Blob(image.data, image.mediaType));
}

/**
 * Starts a chat Ajour runs by itself, for a scheduled task (#1021): its
 * first message is the task's prompt, and the chat says Ajour started it.
 * It opens nothing and takes no focus: the chat shows in Recent. The start
 * asks for an idle agent (`whenIdle`), so it never stops the user's turn.
 * When the agent is busy it rejects with the API's 409 and keeps no chat,
 * so the caller can try again. Any other refusal keeps the chat with the
 * reply's failure, and rejects too.
 */
export async function startScheduledChat(start: ScheduledChatStart) {
  const now = Date.now();
  const messageId = crypto.randomUUID();
  const images = start.images ?? [];
  const sent = sendChatMessage(
    {
      ...newChat(start.chatId, now),
      title: start.title,
      origin: start.origin,
      // No one is there to answer: the user's own prompt runs in Full
      // access (#1039).
      permission: "full",
    },
    { id: messageId, text: start.text, now, images: images.length },
  );
  if (!sent) throw new Error("The scheduled task has no prompt.");
  let turn;
  try {
    turn = await startTimesheetChat({
      task: "timesheet.chat",
      chat: sent.id,
      message: start.text.trim(),
      context: start.context,
      whenIdle: true,
      scheduled: start.scheduled,
      permission: "full",
      ...(images.length ? { images: [...images] } : {}),
    });
  } catch (error) {
    if (appApiErrorStatus(error) !== 409) {
      putChat(
        failChatReply(
          sent,
          error instanceof Error
            ? error.message
            : "Ajour couldn't send the message.",
        ),
      );
    }
    throw error;
  }
  const urls = images.flatMap((image) => {
    try {
      return [imageUrl(image)];
    } catch {
      return [];
    }
  });
  if (urls.length > 0) {
    // The chat shows what the agent read, for this session only.
    const current = getState();
    publish(
      {
        ...current,
        sentImages: { ...current.sentImages, [messageId]: urls },
      },
      { persist: false },
    );
  }
  putChat(chatReplyStarted(sent, messageId, turn.id, turn.conversationId));
  watch(sent.id, turn.id);
}

/**
 * Ends the chat's reply as failed with `message` once its turn is known to
 * be gone, as when its end got lost: the chat stops showing a running
 * reply, no longer follows that turn and takes new messages.
 */
export function failTimesheetChatReply(chatId: string, message: string) {
  const chat = getState().chats.find((candidate) => candidate.id === chatId);
  if (!chat) return;
  forgetTurns(chat);
  starting.delete(chatId);
  updateChat(chatId, (current) => failChatReply(current, message));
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

/** An Ask card's question, from what this window knows now (#1040). */
function describeForCard(approval: ToolApproval) {
  const { projects, timesheetEntries, workItems } = localStore.snapshot();
  return describeToolApproval(approval, {
    projects,
    timesheetEntries,
    workItems,
    agentTasks: agentTasksOffered(),
    year: Number(todayIsoDate().slice(0, 4)),
  });
}

/**
 * Sends the user's answer to an Ask card (#1040). The card shows it as
 * sent until the local API settles it. An answer that didn't arrive leaves
 * it waiting again; one the API refused, since the call stopped waiting,
 * settles it.
 */
export function answerTimesheetApproval(
  chatId: string,
  turnId: string,
  approvalId: string,
  answer: ToolApprovalAnswer,
) {
  updateChat(chatId, (chat) => markApproval(chat, approvalId, "answering"), {
    persist: false,
  });
  void answerToolApproval(turnId, approvalId, answer).catch((error) => {
    // 409: the call no longer waits, and its settle may have been missed.
    if (appApiErrorStatus(error) === 409) {
      updateChat(chatId, (chat) => approvalGone(chat, approvalId, Date.now()));
      return;
    }
    updateChat(chatId, (chat) => markApproval(chat, approvalId, "waiting"), {
      persist: false,
    });
  });
}

/** Forgets every chat and stops following their turns, so a test starts again. */
export function resetTimesheetChatsForTests() {
  for (const list of Object.values(state?.attachments ?? {})) {
    for (const image of list) URL.revokeObjectURL(image.url);
  }
  for (const urls of Object.values(state?.sentImages ?? {})) {
    for (const url of urls) URL.revokeObjectURL(url);
  }
  watching.forEach((unwatch) => unwatch());
  watching.clear();
  starting.clear();
  unwatchClosed?.();
  unwatchClosed = undefined;
  state = undefined;
}
