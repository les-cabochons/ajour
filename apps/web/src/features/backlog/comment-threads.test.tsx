// @vitest-environment jsdom
import type { BacklogListItemCommentsResult } from "@ajour/shared";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommentSource } from "@/domain/backlog/comments";
import { BacklogItemComments } from "@/features/backlog/backlog-item-comments";
import {
  commentThreadKey,
  firstCommentPageGeneration,
  forgetFirstCommentPage,
  keepFirstCommentPage,
  lastFirstCommentPage,
} from "@/features/backlog/comment-threads";
import { installDomShims } from "@/test-support/dom";

/*
 * The newest page of each thread, shared by the item page and Needs you's
 * reasons (#1081): a page is dated by when its load began, and a load that
 * began earlier never replaces a page a later load kept.
 */

const viewer = { id: "person", displayName: "Person" };
const page = (body: string): BacklogListItemCommentsResult => ({
  viewer,
  comments: [
    { id: body, author: viewer, body, createdAt: "2026-12-01T10:00:00Z" },
  ],
});

let thread = 0;
const nextSource = (): CommentSource => ({
  pluginId: "github",
  connectionId: "github-1",
  sourceId: `thread-${(thread += 1)}`,
  capability: {},
});

beforeEach(installDomShims);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a thread's newest page", () => {
  it("keeps the page of the load that began last, whatever finished first", () => {
    const key = commentThreadKey(nextSource());
    const generation = firstCommentPageGeneration(key);

    keepFirstCommentPage(key, generation, page("Needs you: Letter?"), 2_000);
    keepFirstCommentPage(key, generation, page("Needs you: A4?"), 1_000);

    expect(lastFirstCommentPage(key)).toEqual({
      at: 2_000,
      result: page("Needs you: Letter?"),
    });
  });

  it("never keeps a load that began before the page was forgotten", () => {
    const key = commentThreadKey(nextSource());
    const generation = firstCommentPageGeneration(key);
    const startedAt = Date.now();

    // The user edits the comment while the load is out.
    forgetFirstCommentPage(key);
    keepFirstCommentPage(key, generation, page("Needs you: A4?"), startedAt);

    expect(lastFirstCommentPage(key)).toBeUndefined();
  });

  it("is dated by when the item page's load began", async () => {
    const source = nextSource();
    let clock = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    let answer!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))),
    );

    render(<BacklogItemComments itemId="item-1" source={source} />);
    await vi.waitFor(() => expect(answer).toBeDefined());
    clock = 9_000;
    answer(Response.json(page("Needs you: A4?")));
    await screen.findByText("Needs you: A4?");

    expect(lastFirstCommentPage(commentThreadKey(source))?.at).toBe(1_000);
  });
});
