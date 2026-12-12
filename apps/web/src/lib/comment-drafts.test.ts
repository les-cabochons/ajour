import { afterEach, describe, expect, it, vi } from "vitest";
import {
  draftAfterSend,
  getCommentDraft,
  keepCommentAsDraft,
  parseCommentDrafts,
  setCommentDraft,
  subscribeCommentDrafts,
  withCommentDraft,
} from "@/lib/comment-drafts";

describe("comment drafts", () => {
  it("drops broken entries", () => {
    expect(
      parseCommentDrafts(
        '{"a":{"text":"Hi","at":1},"b":{"text":2,"at":1},"c":"x"}',
      ),
    ).toEqual({ a: { text: "Hi", at: 1 } });
    expect(parseCommentDrafts("nope")).toEqual({});
  });

  it("clears a draft that is only whitespace", () => {
    expect(
      withCommentDraft({ a: { text: "Hi", at: 1 } }, "a", "  ", 2),
    ).toEqual({});
  });

  it("keeps the newest drafts within the limit", () => {
    const drafts = { old: { text: "1", at: 1 }, middle: { text: "2", at: 2 } };

    expect(withCommentDraft(drafts, "new", "3", 3, 2)).toEqual({
      new: { text: "3", at: 3 },
      middle: { text: "2", at: 2 },
    });
  });
});

describe("comments kept as drafts", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("adds an unsent comment after the draft already there, and tells the composer", () => {
    const values = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    });
    const changes: [string, string][] = [];
    const unsubscribe = subscribeCommentDrafts((itemId, text) =>
      changes.push([itemId, text]),
    );

    setCommentDraft("item", "Half a thought");
    keepCommentAsDraft("item", "Waiting on the client");
    keepCommentAsDraft("item", "Waiting on the client");
    keepCommentAsDraft("other", "Alone");
    unsubscribe();
    setCommentDraft("other", "");

    expect(getCommentDraft("item")).toBe(
      "Half a thought\n\nWaiting on the client\n\nWaiting on the client",
    );
    expect(getCommentDraft("other")).toBeUndefined();
    expect(changes.at(-1)).toEqual(["other", "Alone"]);
  });
});

describe("a comment kept as a draft", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("goes after the draft there as typed, keeping both indentations", () => {
    const values = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    });

    setCommentDraft("item", "    first();\n");
    keepCommentAsDraft("item", "    second();");

    expect(getCommentDraft("item")).toBe("    first();\n\n    second();");
  });
});

describe("the draft after a send", () => {
  it("keeps only what was typed or put back after the sent text", () => {
    expect(draftAfterSend("Sent", "Sent")).toBe("");
    expect(draftAfterSend("Sent  ", "Sent")).toBe("");
    expect(draftAfterSend("Sent\n\nWaiting on the client", "Sent")).toBe(
      "Waiting on the client",
    );
    // Changed inside the sent text: nothing is dropped.
    expect(draftAfterSend("Sant, more", "Sent")).toBe("Sant, more");
  });

  it("keeps the indentation of what follows, which makes a code block", () => {
    expect(draftAfterSend("Sent\n\n    const limit = 100;\n", "Sent")).toBe(
      "    const limit = 100;\n",
    );
  });
});

describe("drafts without storage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keep a comment for the session when storage refuses it", async () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => null,
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      },
    });
    vi.resetModules();
    const drafts = await import("@/lib/comment-drafts");

    drafts.keepCommentAsDraft("item", "Waiting on the client");

    expect(drafts.getCommentDraft("item")).toBe("Waiting on the client");
  });

  it("saves the session's drafts once storage takes writes again", async () => {
    const values = new Map<string, string>();
    let full = true;
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => {
          if (full) throw new Error("QuotaExceededError");
          values.set(key, value);
        },
      },
    });
    vi.resetModules();
    const drafts = await import("@/lib/comment-drafts");

    drafts.keepCommentAsDraft("item", "Waiting on the client");
    full = false;
    drafts.setCommentDraft("other", "Second");

    expect(JSON.parse(values.get(drafts.COMMENT_DRAFTS_STORAGE_KEY)!)).toEqual({
      item: expect.objectContaining({ text: "Waiting on the client" }),
      other: expect.objectContaining({ text: "Second" }),
    });
    values.delete(drafts.COMMENT_DRAFTS_STORAGE_KEY);
    // Storage is the source again: nothing is left in the session copy.
    expect(drafts.getCommentDraft("item")).toBeUndefined();
  });
});
