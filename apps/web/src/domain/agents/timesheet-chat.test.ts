import { describe, expect, it } from "vitest";
import type { AgentTurnAction } from "@ajour/shared/agent-runs";
import {
  applyChatTurnEvent,
  chatForStorage,
  chatGoing,
  chatReplyStarted,
  chatTitle,
  failChatReply,
  approvalGone,
  markApproval,
  markReceiptUndo,
  newChat,
  sendChatMessage,
  startedTaskChat,
  stopChatReply,
  type TimesheetChat,
} from "./timesheet-chat";
import { replyText, type TurnReply } from "./turn-reply";

const ids = { turnId: "t1", conversationId: "c1" };

function sent(text = "Call these “Daily standup”") {
  const chat = sendChatMessage(newChat("chat-1", 0), {
    id: "m1",
    text,
    context: { selected: 5, weekOf: "2026-11-24" },
    now: 10,
  });
  if (!chat) throw new Error("not sent");
  return chat;
}

const started = () => chatReplyStarted(sent(), "m1", "t1", "c1");

const action: AgentTurnAction = {
  id: "req-1",
  kind: "timesheet",
  text: "Edited 5 entries",
  entryCount: 5,
  undoToken: "undo-1",
};

function reply(chat: TimesheetChat) {
  const entry = [...chat.entries]
    .reverse()
    .find((item) => item.kind === "reply");
  if (entry?.kind !== "reply") throw new Error("no reply");
  return entry;
}

describe("timesheet chat", () => {
  it("sends a message with its context, titled from it, and waits for the reply", () => {
    const chat = sent();
    expect(chat.title).toBe("Call these “Daily standup”");
    expect(chat.entries[0]).toMatchObject({
      kind: "message",
      text: "Call these “Daily standup”",
      context: { selected: 5, weekOf: "2026-11-24" },
    });
    expect(chatGoing(chat)).toBe(true);
    // Nothing else is sent while the reply comes.
    expect(
      sendChatMessage(chat, { id: "m2", text: "And Friday", now: 11 }),
    ).toBeUndefined();
  });

  it("sends nothing blank", () => {
    expect(
      sendChatMessage(newChat("c", 0), { id: "m", text: "  ", now: 0 }),
    ).toBeUndefined();
  });

  it("streams the reply's text and ends it", () => {
    let chat = started();
    chat = applyChatTurnEvent(chat, { type: "started", ...ids }, 11);
    chat = applyChatTurnEvent(
      chat,
      { type: "text", ...ids, index: 0, text: "Done." },
      12,
    );
    chat = applyChatTurnEvent(
      chat,
      { type: "text", ...ids, index: 1, text: " All five." },
      13,
    );
    expect(replyText(reply(chat).reply)).toBe("Done. All five.");
    chat = applyChatTurnEvent(
      chat,
      { type: "ended", ...ids, outcome: "done" },
      14,
    );
    expect(reply(chat).reply).toEqual({
      kind: "done",
      text: "Done. All five.",
    });
    expect(chatGoing(chat)).toBe(false);
    expect(chat.updatedAt).toBe(14);
  });

  it("puts each write once before its reply", () => {
    let chat = started();
    chat = applyChatTurnEvent(chat, { type: "action", ...ids, action }, 12);
    chat = applyChatTurnEvent(chat, { type: "action", ...ids, action }, 13);
    expect(chat.entries.map((entry) => entry.kind)).toEqual([
      "message",
      "action",
      "reply",
    ]);
  });

  it("ignores another turn's events", () => {
    const chat = started();
    expect(
      applyChatTurnEvent(
        chat,
        {
          type: "text",
          turnId: "other",
          conversationId: "c1",
          index: 0,
          text: "x",
        },
        12,
      ),
    ).toBe(chat);
  });

  it("says what the reply waits for, and fails or stops keeping its text", () => {
    let chat = applyChatTurnEvent(
      started(),
      { type: "waiting", ...ids, waitingFor: "agent-run" },
      11,
    );
    expect(reply(chat).reply).toEqual({
      kind: "waiting",
      waitingFor: "agent-run",
    });
    chat = applyChatTurnEvent(
      chat,
      { type: "text", ...ids, index: 0, text: "Half" },
      12,
    );
    expect(reply(stopChatReply(chat)).reply).toEqual({
      kind: "stopped",
      text: "Half",
    });
    expect(
      reply(
        applyChatTurnEvent(
          chat,
          { type: "ended", ...ids, outcome: "failed", error: "No agent" },
          13,
        ),
      ).reply,
    ).toEqual({ kind: "failed", text: "Half", message: "No agent" });
    expect(reply(failChatReply(sent(), "Pick an agent")).reply).toMatchObject({
      kind: "failed",
      message: "Pick an agent",
    });
  });

  it("marks what Undo did on a receipt", () => {
    let chat = applyChatTurnEvent(
      started(),
      { type: "action", ...ids, action },
      12,
    );
    chat = markReceiptUndo(chat, "req-1", "undone");
    expect(chat.entries[1]).toMatchObject({ kind: "action", undo: "undone" });
  });

  it("keeps a chat for storage with its last entries and no reply going", () => {
    const chat = applyChatTurnEvent(
      markReceiptUndo(
        applyChatTurnEvent(started(), { type: "action", ...ids, action }, 12),
        "req-1",
        "undoing",
      ),
      { type: "text", ...ids, index: 0, text: "Partly" },
      13,
    );
    const kept = chatForStorage(chat, 2);
    expect(kept.conversationId).toBeUndefined();
    expect(kept.entries).toEqual([
      { kind: "action", at: 12, action },
      expect.objectContaining({
        kind: "reply",
        reply: { kind: "stopped", text: "Partly" },
      }),
    ]);
  });
});

describe("chatTitle", () => {
  it("takes the first line, cut to 60 characters", () => {
    expect(chatTitle("  Rename these\nto Daily standup")).toBe("Rename these");
    const title = chatTitle("x".repeat(80));
    expect(title).toHaveLength(60);
    expect(title.endsWith("…")).toBe(true);
  });
});

describe("a task chat (#1015)", () => {
  const taskChat = () =>
    startedTaskChat({
      id: "chat-task",
      title: "Enter in Workday, week of Nov 23",
      task: {
        pluginId: "workday",
        taskId: "enter",
        label: "Enter in Workday",
        weekOf: "2026-11-23",
        runId: "run-1",
        sessionId: "s1",
      },
      opener: {
        id: "m0",
        text: "Enter in Workday for the week of Nov 23.",
        note: "Turned on MCP.",
      },
      turnId: "t-run",
      conversationId: "c-task",
      now: 5,
    });

  it("opens with Ajour's message and the run's turn as the first reply", () => {
    const chat = taskChat();
    expect(chat).toMatchObject({
      title: "Enter in Workday, week of Nov 23",
      conversationId: "c-task",
      task: { runId: "run-1", sessionId: "s1" },
    });
    expect(chat.entries).toEqual([
      {
        kind: "message",
        id: "m0",
        at: 5,
        text: "Enter in Workday for the week of Nov 23.",
        from: "ajour",
        note: "Turned on MCP.",
      },
      {
        kind: "reply",
        id: "m0:reply",
        at: 5,
        turnId: "t-run",
        reply: { kind: "asking" },
      },
    ]);
    expect(chatGoing(chat)).toBe(true);
  });

  it("streams the run into its reply, and keeps its task when stored", () => {
    let chat = taskChat();
    for (const event of [
      { type: "started", turnId: "t-run", conversationId: "c-task" },
      {
        type: "text",
        turnId: "t-run",
        conversationId: "c-task",
        index: 0,
        text: "Entered 9 lines.",
      },
      {
        type: "ended",
        turnId: "t-run",
        conversationId: "c-task",
        outcome: "done",
      },
    ] as const) {
      chat = applyChatTurnEvent(chat, event, 9);
    }
    expect(chatGoing(chat)).toBe(false);
    expect(replyText((chat.entries[1] as { reply: TurnReply }).reply)).toBe(
      "Entered 9 lines.",
    );
    expect(chatForStorage(chat, 60)).toMatchObject({
      task: { runId: "run-1" },
      entries: [{ from: "ajour" }, { reply: { kind: "done" } }],
    });
  });
});

describe("an Ask chat's cards (#1040)", () => {
  const approval = {
    id: "a1",
    tool: "stop_timer",
    input: {},
    expiresAt: 50_000,
  };
  const asked = () =>
    applyChatTurnEvent(
      started(),
      { type: "approval", ...ids, approval },
      12,
      () => "Stop the running timer?",
    );
  const card = (chat: TimesheetChat) =>
    chat.entries.find((entry) => entry.kind === "approval");

  it("shows each held write once, before its reply, waiting", () => {
    const chat = applyChatTurnEvent(
      asked(),
      { type: "approval", ...ids, approval },
      13,
    );
    expect(chat.entries.map((entry) => entry.kind)).toEqual([
      "message",
      "approval",
      "reply",
    ]);
    expect(card(chat)).toEqual({
      kind: "approval",
      at: 12,
      turnId: "t1",
      approval,
      question: "Stop the running timer?",
      state: "waiting",
    });
  });

  it("answers, then settles as the local API says", () => {
    let chat = markApproval(asked(), "a1", "answering");
    expect(card(chat)).toMatchObject({ state: "answering" });
    chat = applyChatTurnEvent(
      chat,
      { type: "approval-settled", ...ids, id: "a1", outcome: "allowed" },
      14,
    );
    expect(card(chat)).toMatchObject({ state: "allowed" });
    // A settled card takes no other answer.
    expect(markApproval(chat, "a1", "waiting")).toBe(chat);
  });

  it("settles a card the local API no longer holds, by whether its wait ran out", () => {
    const answering = markApproval(asked(), "a1", "answering");
    expect(card(approvalGone(answering, "a1", 49_999))).toMatchObject({
      state: "withdrawn",
    });
    expect(card(approvalGone(answering, "a1", 50_000))).toMatchObject({
      state: "expired",
    });
    const allowed = applyChatTurnEvent(
      answering,
      { type: "approval-settled", ...ids, id: "a1", outcome: "allowed" },
      14,
    );
    expect(approvalGone(allowed, "a1", 60_000)).toBe(allowed);
  });

  it("withdraws a card still waiting when its turn ends, or when stored", () => {
    const ended = applyChatTurnEvent(
      asked(),
      { type: "ended", ...ids, outcome: "cancelled" },
      14,
    );
    expect(card(ended)).toMatchObject({ state: "withdrawn" });
    expect(card(chatForStorage(asked(), 10))).toMatchObject({
      state: "withdrawn",
    });
    expect(
      card(chatForStorage(markApproval(asked(), "a1", "answering"), 10)),
    ).toMatchObject({ state: "withdrawn" });
  });
});
