// @vitest-environment jsdom
import type { BacklogListItemCommentsResult } from "@ajour/shared";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommentSource } from "@/domain/backlog/comments";
import { BacklogItemComments } from "@/features/backlog/backlog-item-comments";
import { sendHeldEdit } from "@/features/backlog/held-edit-review";
import {
  cancelCommentDelete,
  queueCommentDelete,
  sendCommentDelete,
} from "@/lib/comment-deletes";
import { holdCommentEdit } from "@/lib/held-edits";
import { installDomShims } from "@/test-support/dom";

/*
 * An item page opened while one of its comments is on its way to be deleted
 * (#1081): the page hears how the delete ends, though another page sent it.
 */

const viewer = { id: "person", displayName: "Person" };
const page: BacklogListItemCommentsResult = {
  viewer,
  total: 2,
  comments: [
    {
      id: "c-1",
      author: viewer,
      body: "Needs you: A4?",
      createdAt: "2026-12-01T10:00:00Z",
    },
    {
      id: "c-2",
      author: viewer,
      body: "Letter.",
      createdAt: "2026-12-01T11:00:00Z",
    },
  ],
};

/** The deletes sent to the tracker, each answered by the test. */
const deletes: { resolve: () => void; reject: (error: Error) => void }[] = [];

vi.mock("@/lib/app-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-api")>()),
  listItemComments: async () => page,
  deleteItemComment: () =>
    new Promise<void>((resolve, reject) => {
      deletes.push({ resolve, reject });
    }),
}));

let thread = 0;
const nextSource = (): CommentSource => ({
  pluginId: "github",
  connectionId: "github-1",
  sourceId: `item-${(thread += 1)}`,
  capability: {},
});

beforeEach(() => {
  installDomShims();
  deletes.length = 0;
});
afterEach(cleanup);

/**
 * Opens the item page, deletes its first comment as the page does once the
 * Undo window closes, leaves the page, and opens it again with the delete
 * still on its way.
 */
async function reopenedDuringDelete() {
  const source = nextSource();
  const comment = {
    pluginId: source.pluginId,
    connectionId: source.connectionId,
    sourceId: source.sourceId,
    commentId: "c-1",
  };
  const first = render(<BacklogItemComments itemId="item" source={source} />);
  await screen.findByText("Needs you: A4?");

  let sent!: Promise<unknown>;
  act(() => {
    queueCommentDelete({ ...comment, itemId: "item", at: Date.now() });
    sent = sendCommentDelete(comment);
  });
  await waitFor(() => expect(deletes).toHaveLength(1));
  first.unmount();

  render(<BacklogItemComments itemId="item" source={source} />);
  await screen.findByText("Letter.");
  expect(screen.queryByText("Needs you: A4?")).toBe(null);
  return { sent };
}

describe("an item page opened while a comment's delete is on its way", () => {
  it("shows the comment again when the tracker refuses the delete", async () => {
    const { sent } = await reopenedDuringDelete();

    await act(async () => {
      deletes[0]!.reject(new Error("The comment couldn't be deleted."));
      await sent.catch(() => undefined);
    });

    expect(screen.getByText("Needs you: A4?")).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();
  });

  it("keeps the comment gone once the tracker deletes it", async () => {
    const { sent } = await reopenedDuringDelete();

    await act(async () => {
      deletes[0]!.resolve();
      await sent;
    });

    expect(screen.queryByText("Needs you: A4?")).toBe(null);
    expect(screen.getByText("1")).toBeTruthy();
  });

  it("keeps a comment gone once Sync review sends its held delete", async () => {
    const source = nextSource();
    const thread = {
      pluginId: source.pluginId,
      connectionId: source.connectionId,
      sourceId: source.sourceId,
    };
    const held = holdCommentEdit({
      kind: "commentDelete",
      itemId: "item",
      ...thread,
      commentId: "c-1",
    });
    render(<BacklogItemComments itemId="item" source={source} />);
    await screen.findByText("Letter.");

    let sent!: Promise<void>;
    act(() => {
      sent = sendHeldEdit(held);
    });
    await waitFor(() => expect(deletes).toHaveLength(1));
    await act(async () => {
      deletes[0]!.resolve();
      await sent;
    });
    // Another comment's delete, undone, tells the thread what waits now.
    act(() => {
      queueCommentDelete({
        ...thread,
        commentId: "c-2",
        itemId: "item",
        at: Date.now(),
      });
      cancelCommentDelete({ ...thread, commentId: "c-2" });
    });

    expect(screen.queryByText("Needs you: A4?")).toBe(null);
    expect(screen.getByText("Letter.")).toBeTruthy();
    expect(screen.getByText("1")).toBeTruthy();
  });
});
