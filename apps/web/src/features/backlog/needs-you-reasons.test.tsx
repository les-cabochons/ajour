// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BacklogListItemCommentsResult,
  PluginsOverview,
} from "@ajour/shared";
import type { ProcessReading } from "@/domain/backlog/process-profiles";
import type { Handoff } from "@ajour/shared/handoffs";
import type { LocalWorkItem } from "@/domain/local-state";
import { installDomShims } from "@/test-support/dom";

/**
 * Needs you's reasons (#1081): comment reads only for the rows that still
 * need them (ADR 0008), never an ask from before the item's wait began,
 * and a review's pull request from the item's newest handoff.
 */

type Read = {
  sourceId: string;
  resolve: (result: BacklogListItemCommentsResult) => void;
};
const reads: Read[] = [];
/** The deletes sent to the tracker, each answered by the test. */
const deletes: {
  commentId: string;
  resolve: () => void;
  reject: (error: Error) => void;
}[] = [];

const plugin = {
  id: "github",
  displayName: "GitHub",
  capabilities: { connector: { comments: {} } },
};
const overview = {
  pluginsEnabled: true,
  plugins: [plugin],
  connectionGroups: [
    { plugin, enabled: true, connections: [{ id: "github-1", label: "W" }] },
  ],
} as unknown as PluginsOverview;

vi.mock("@/lib/app-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-api")>()),
  getCachedPluginsOverview: () => overview,
  subscribePluginsOverview: () => () => {},
  listItemComments: (
    _pluginId: string,
    _connectionId: string,
    request: { sourceId: string },
  ) =>
    new Promise<BacklogListItemCommentsResult>((resolve) => {
      reads.push({ sourceId: request.sourceId, resolve });
    }),
  deleteItemComment: (
    _pluginId: string,
    _connectionId: string,
    request: { commentId: string },
  ) =>
    new Promise<void>((resolve, reject) => {
      deletes.push({ commentId: request.commentId, resolve, reject });
    }),
}));

function item(sourceId: string, title = `Item ${sourceId}`): LocalWorkItem {
  return {
    _id: `item-${sourceId}`,
    title,
    status: "active",
    source: "github",
    sourceConnectionId: "github-1",
    sourceId,
    createdAt: 0,
  } as LocalWorkItem;
}

/**
 * A reading where an item titled "review" sits in review, one titled
 * "unmarked" has a profile with no reason marker, and the rest take their
 * reason from a "Needs you:" comment.
 */
const process = {
  reasonNeedsComments: (workItem: LocalWorkItem) =>
    workItem.title !== "review" && workItem.title !== "unmarked",
  reasonOf: (
    workItem: LocalWorkItem,
    comments?: readonly { body: string; createdAt: string }[],
    threadQuestion?: { text: string; since: number },
  ) => {
    if (workItem.title === "review") return { kind: "review" };
    const marked = [...(comments ?? [])]
      .reverse()
      .find((comment) => comment.body.startsWith("Needs you:"));
    if (marked)
      return {
        kind: "asked",
        text: marked.body.slice("Needs you:".length).trim(),
        at: marked.createdAt,
      };
    return threadQuestion
      ? { kind: "thread", text: threadQuestion.text }
      : undefined;
  },
} as unknown as ProcessReading;

const page = (body: string): BacklogListItemCommentsResult =>
  ({
    viewer: { id: "me", displayName: "Me" },
    comments: [
      {
        id: body,
        author: { id: "a", displayName: "Agent" },
        body,
        createdAt: "2026-12-01T10:00:00Z",
      },
    ],
  }) as BacklogListItemCommentsResult;

async function load() {
  vi.resetModules();
  const [
    { useNeedYouReasonLines },
    handoffs,
    commentDeletes,
    heldEdits,
    review,
    threads,
  ] = await Promise.all([
    import("./needs-you-reasons"),
    import("@/lib/handoffs"),
    import("@/lib/comment-deletes"),
    import("@/lib/held-edits"),
    import("./held-edit-review"),
    import("./comment-threads"),
  ]);
  return {
    useNeedYouReasonLines,
    handoffs,
    commentDeletes,
    heldEdits,
    review,
    threads,
  };
}

type Props = {
  items: readonly LocalWorkItem[];
  since: Readonly<Record<string, number>>;
};

beforeEach(() => {
  reads.length = 0;
  deletes.length = 0;
  installDomShims();
  window.localStorage.clear();
});
afterEach(cleanup);

describe("Needs you's comment reads", () => {
  it("drops the queued reads no row needs any more", async () => {
    const { useNeedYouReasonLines } = await load();
    const items = ["1", "2", "3", "4", "5"].map((id) => item(id));
    const { rerender } = renderHook(
      ({ items, since }: Props) =>
        useNeedYouReasonLines(process, items, true, since),
      { initialProps: { items, since: {} } },
    );
    // Three at a time.
    await waitFor(() =>
      expect(reads.map((read) => read.sourceId)).toEqual(["1", "2", "3"]),
    );

    // The rest go back to the agent while the first three load.
    rerender({ items: items.slice(0, 3), since: {} });
    await act(async () => {
      for (const read of reads.slice()) read.resolve(page("Needs you: ok"));
    });

    expect(reads.map((read) => read.sourceId)).toEqual(["1", "2", "3"]);
  });

  it("reads nothing for a row whose reason no comment can give", async () => {
    const { useNeedYouReasonLines } = await load();
    renderHook(() =>
      useNeedYouReasonLines(
        process,
        [item("1", "review"), item("2", "unmarked"), item("3")],
        true,
        {},
      ),
    );
    await waitFor(() => expect(reads.length).toBe(1));
    expect(reads[0]!.sourceId).toBe("3");
  });

  it("counts toward its 50 only the rows whose comments it can read", async () => {
    const { useNeedYouReasonLines } = await load();
    // Fifty rows from a connection whose plugin reads no comments come first.
    const unreadable = Array.from({ length: 50 }, (_, index) => ({
      ...item(`x${index}`),
      sourceConnectionId: "elsewhere-1",
    }));
    renderHook(() =>
      useNeedYouReasonLines(process, [...unreadable, item("51")], true, {}),
    );
    await waitFor(() => expect(reads.length).toBe(1));
    expect(reads[0]!.sourceId).toBe("51");
  });

  it("shows no ask from before the item came back, and asks again", async () => {
    const { useNeedYouReasonLines } = await load();
    const asked = item("1");
    const { result, rerender } = renderHook(
      ({ items, since }: Props) =>
        useNeedYouReasonLines(process, items, true, since),
      { initialProps: { items: [asked], since: { [asked._id]: 0 } } },
    );
    await waitFor(() => expect(reads.length).toBe(1));

    // The item leaves and comes back while its first read is out.
    await new Promise((resolve) => setTimeout(resolve, 5));
    rerender({ items: [asked], since: { [asked._id]: Date.now() } });
    await act(async () => reads[0]!.resolve(page("Needs you: A4?")));

    expect(result.current(asked)).toBeUndefined();
    await waitFor(() => expect(reads.length).toBe(2));
    await act(async () => reads[1]!.resolve(page("Needs you: Letter?")));
    expect(result.current(asked)).toBe("Letter?");
  });
});

describe("a deleted comment", () => {
  const asked = item("1");
  const comment = {
    pluginId: "github",
    connectionId: "github-1",
    sourceId: "1",
    commentId: "Needs you: A4?",
  };

  async function shownReason() {
    const loaded = await load();
    const hook = renderHook(() =>
      loaded.useNeedYouReasonLines(process, [asked], true, {}),
    );
    await waitFor(() => expect(reads.length).toBe(1));
    await act(async () => reads[0]!.resolve(page("Needs you: A4?")));
    expect(hook.result.current(asked)).toBe("A4?");
    return { ...loaded, result: hook.result };
  }

  it("gives no reason while its delete waits, and reads again once it is deleted", async () => {
    const { commentDeletes, threads, result } = await shownReason();

    act(() =>
      commentDeletes.queueCommentDelete({
        ...comment,
        itemId: asked._id,
        at: Date.now(),
      }),
    );
    expect(result.current(asked)).toBeUndefined();

    // Out of the queue and on its way, it still gives no reason.
    let sent!: Promise<unknown>;
    act(() => {
      sent = commentDeletes.sendCommentDelete(comment);
    });
    await waitFor(() => expect(deletes.length).toBe(1));
    // Another thread's change renders the rows meanwhile.
    act(() => threads.forgetFirstCommentPage("another thread"));
    expect(result.current(asked)).toBeUndefined();

    // Deleted: the page that held it is dropped and read again.
    await act(async () => {
      deletes[0]!.resolve();
      await sent;
    });
    await waitFor(() => expect(reads.length).toBe(2));
    await act(async () => reads[1]!.resolve(page("Needs you: Letter?")));
    expect(result.current(asked)).toBe("Letter?");
  });

  it("comes back when its delete is undone", async () => {
    const { commentDeletes, result } = await shownReason();
    act(() =>
      commentDeletes.queueCommentDelete({
        ...comment,
        itemId: asked._id,
        at: Date.now(),
      }),
    );
    expect(result.current(asked)).toBeUndefined();

    act(() => commentDeletes.cancelCommentDelete(comment));
    expect(result.current(asked)).toBe("A4?");
  });

  it("comes back when the tracker refuses its delete", async () => {
    const { commentDeletes, result } = await shownReason();
    act(() =>
      commentDeletes.queueCommentDelete({
        ...comment,
        itemId: asked._id,
        at: Date.now(),
      }),
    );
    let sent!: Promise<unknown>;
    act(() => {
      sent = commentDeletes.sendCommentDelete(comment);
    });
    await waitFor(() => expect(deletes.length).toBe(1));
    expect(result.current(asked)).toBeUndefined();

    await act(async () => {
      deletes[0]!.reject(new Error("The comment couldn't be deleted."));
      await expect(sent).rejects.toThrow("The comment couldn't be deleted.");
    });

    expect(result.current(asked)).toBe("A4?");
    expect(commentDeletes.pendingCommentDeleteIds(comment).size).toBe(0);
  });

  it("gives no reason while its delete is held, and reads again once Sync review sends it", async () => {
    const { heldEdits, review, result } = await shownReason();

    let held!: ReturnType<typeof heldEdits.holdCommentEdit>;
    act(() => {
      held = heldEdits.holdCommentEdit({
        kind: "commentDelete",
        itemId: asked._id,
        ...comment,
      });
    });
    expect(result.current(asked)).toBeUndefined();

    let sent!: Promise<unknown>;
    act(() => {
      sent = review.sendHeldEdit(held);
    });
    await waitFor(() => expect(deletes.length).toBe(1));
    const readsBefore = reads.length;
    await act(async () => {
      deletes[0]!.resolve();
      await sent;
    });
    await waitFor(() => expect(reads.length).toBe(readsBefore + 1));
    await act(async () => reads.at(-1)!.resolve(page("Needs you: Letter?")));
    expect(result.current(asked)).toBe("Letter?");
  });
});

describe("a waiting thread's line (#1088)", () => {
  it("is the question the item's newest thread asks while it waits on the user", async () => {
    const { useNeedYouReasonLines, handoffs } = await load();
    const spec = item("1", "Week grid");
    const handoff = (
      id: string,
      changedAt: number,
      state: string,
      label?: string,
      paused?: boolean,
    ) =>
      ({
        id,
        workItemId: spec._id,
        changedAt,
        state,
        ...(paused ? { paused: { reason: "Off", since: 1 } } : {}),
        history: [{ state, at: changedAt, ...(label ? { label } : {}) }],
      }) as unknown as Handoff;
    act(() =>
      handoffs.setHandoffs([
        handoff("old", 1, "needs-you", "An old question?"),
        handoff("new", 2, "needs-you", "Approve running pnpm install?"),
      ]),
    );
    const { result } = renderHook(() =>
      useNeedYouReasonLines(process, [spec], true, {}),
    );
    expect(result.current(spec)).toBe("Approve running pnpm install?");
    // A thread that runs again, or is paused, asks nothing.
    act(() => handoffs.setHandoffs([handoff("new", 3, "working", "Working")]));
    expect(result.current(spec)).toBeUndefined();
    act(() =>
      handoffs.setHandoffs([handoff("new", 4, "needs-you", "Stale?", true)]),
    );
    expect(result.current(spec)).toBeUndefined();
  });

  it("is the tool's current question when it asks another while still waiting", async () => {
    const { useNeedYouReasonLines, handoffs } = await load();
    const spec = item("1", "Week grid");
    // A refresh that keeps the state updates `native`, not the history.
    const record = (native: Record<string, unknown>) =>
      ({
        id: "thread",
        workItemId: spec._id,
        changedAt: 1,
        state: "needs-you",
        native,
        history: [{ state: "needs-you", at: 1, label: "First question?" }],
      }) as unknown as Handoff;
    act(() => handoffs.setHandoffs([record({ label: "Second question?" })]));
    const { result } = renderHook(() =>
      useNeedYouReasonLines(process, [spec], true, {}),
    );
    expect(result.current(spec)).toBe("Second question?");
    // A tool that reports no label now keeps the one it gave on the way in.
    act(() => handoffs.setHandoffs([record({})]));
    expect(result.current(spec)).toBe("First question?");
  });

  it("is no line when the tool only says it waits, and keeps the marked comment", async () => {
    const { useNeedYouReasonLines, handoffs } = await load();
    const spec = item("1", "Week grid");
    const record = (label: string) =>
      ({
        id: "thread",
        workItemId: spec._id,
        changedAt: 1,
        state: "needs-you",
        native: { state: "needs-you", label },
        history: [{ state: "needs-you", at: 1, label }],
      }) as unknown as Handoff;
    // T3 Code's, OpenCode's and Codex's label while a thread waits.
    act(() => handoffs.setHandoffs([record("Waiting for you")]));
    const { result } = renderHook(() =>
      useNeedYouReasonLines(process, [spec], true, {}),
    );
    expect(result.current(spec)).toBeUndefined();
    // The marked comment of the wait is still read and gives the reason.
    await waitFor(() => expect(reads).toHaveLength(1));
    await act(async () => reads[0]!.resolve(page("Needs you: A4 or Letter?")));
    expect(result.current(spec)).toBe("A4 or Letter?");
    // And it stays ahead of a real question from the tool.
    act(() => handoffs.setHandoffs([record("Approve running pnpm install?")]));
    expect(result.current(spec)).toBe("A4 or Letter?");
  });

  it("is a waiting thread's question while a newer thread works", async () => {
    const { useNeedYouReasonLines, handoffs } = await load();
    const spec = item("1", "Week grid");
    const handoff = (id: string, changedAt: number, state: string) =>
      ({
        id,
        workItemId: spec._id,
        changedAt,
        state,
        history: [{ state, at: changedAt, label: `${id} asks?` }],
      }) as unknown as Handoff;
    act(() =>
      handoffs.setHandoffs([
        handoff("waiting", 1, "needs-you"),
        handoff("working", 2, "working"),
      ]),
    );
    const { result } = renderHook(() =>
      useNeedYouReasonLines(process, [spec], true, {}),
    );
    expect(result.current(spec)).toBe("waiting asks?");
  });
});

describe("a review's line", () => {
  it("names the pull request of the item's newest handoff, or none", async () => {
    const { useNeedYouReasonLines, handoffs } = await load();
    const reviewed = item("1", "review");
    const handoff = (id: string, changedAt: number, url?: string) =>
      ({
        id,
        workItemId: reviewed._id,
        changedAt,
        ...(url ? { pullRequests: [{ url }] } : {}),
      }) as unknown as Handoff;
    act(() =>
      handoffs.setHandoffs([
        handoff("old", 1, "https://github.com/o/r/pull/41"),
        handoff("new", 2),
      ]),
    );
    const { result } = renderHook(() =>
      useNeedYouReasonLines(process, [reviewed], true, {}),
    );
    expect(result.current(reviewed)).toBe("Review");
  });
});
