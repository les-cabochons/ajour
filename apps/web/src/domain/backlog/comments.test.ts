import { describe, expect, it } from "vitest";
import type { BacklogComment, PluginsOverview } from "@ajour/shared";
import {
  commentSourceOf,
  firstNewCommentIndex,
  itemPeopleMatching,
  isEditedComment,
  mergeEarlierComments,
  withPostedComments,
  withoutDeletedComments,
  withViewerReaction,
} from "@/domain/backlog/comments";

const viewer = { id: "me", displayName: "Me" };

function comment(
  id: string,
  createdAt: string,
  authorId = "ana",
  extra: Partial<BacklogComment> = {},
): BacklogComment {
  return {
    id,
    author: { id: authorId, displayName: authorId },
    body: id,
    createdAt,
    ...extra,
  };
}

function overview(
  comments: object | undefined,
  options: { enabled?: boolean; inactive?: boolean } = {},
): PluginsOverview {
  const plugin = {
    id: "azure_devops",
    displayName: "Azure DevOps",
    apiVersion: 3,
    capabilities: { connector: comments ? { comments } : {} },
  } as PluginsOverview["plugins"][number];
  return {
    pluginsEnabled: true,
    plugins: [plugin],
    connectionGroups: [
      {
        plugin,
        enabled: options.enabled ?? true,
        inactiveCapabilities: options.inactive ? ["connector"] : undefined,
        connections: [{ id: "conn-1" } as never],
      },
    ],
  } as unknown as PluginsOverview;
}

const synced = {
  source: "azure_devops",
  sourceId: "4821",
  sourceConnectionId: "conn-1",
};

describe("backlog comments", () => {
  it("finds the connection that serves a synced item's comments", () => {
    expect(commentSourceOf(synced, overview({ edit: true }))).toEqual({
      pluginId: "azure_devops",
      connectionId: "conn-1",
      sourceId: "4821",
      capability: { edit: true },
    });
  });

  it.each([
    ["a manual item", { source: "manual" }, overview({})],
    ["a plugin without comments", synced, overview(undefined)],
    ["a turned-off plugin", synced, overview({}, { enabled: false })],
    ["backlog items turned off", synced, overview({}, { inactive: true })],
    [
      "a removed connection",
      { ...synced, sourceConnectionId: "conn-2" },
      overview({}),
    ],
    ["no plugin overview yet", synced, null],
  ])("has no comments for %s", (_label, item, current) => {
    expect(commentSourceOf(item, current)).toBeUndefined();
  });

  it("puts the New divider before the first comment from someone else since the last visit", () => {
    const comments = [
      comment("old", "2026-10-13T10:00:00Z"),
      comment("mine", "2026-10-17T09:00:00Z", "me"),
      comment("new", "2026-10-17T10:42:00Z"),
    ];
    const seenAt = Date.parse("2026-10-16T00:00:00Z");

    expect(firstNewCommentIndex(comments, viewer, seenAt)).toBe(2);
    expect(firstNewCommentIndex(comments, viewer, undefined)).toBe(-1);
    expect(
      firstNewCommentIndex(comments, viewer, Date.parse("2026-10-18")),
    ).toBe(-1);
  });

  it("marks a comment edited only when it changed after it was posted", () => {
    expect(
      isEditedComment(
        comment("c", "2026-10-17T10:00:00Z", "ana", {
          updatedAt: "2026-10-17T11:00:00Z",
        }),
      ),
    ).toBe(true);
    expect(
      isEditedComment(
        comment("c", "2026-10-17T10:00:00Z", "ana", {
          updatedAt: "2026-10-17T10:00:00Z",
        }),
      ),
    ).toBe(false);
    expect(isEditedComment(comment("c", "2026-10-17T10:00:00Z"))).toBe(false);
  });

  it("puts earlier pages first without repeating a comment", () => {
    const loaded = [comment("b", "2"), comment("c", "3")];
    const earlier = [comment("a", "1"), comment("b", "2")];

    expect(
      mergeEarlierComments(earlier, loaded).map((entry) => entry.id),
    ).toEqual(["a", "b", "c"]);
  });
  it("adds, raises and lowers the user's reaction", () => {
    const like = { reaction: "like" as const, count: 2, viewerReacted: false };

    expect(withViewerReaction([like], "like", true)).toEqual([
      { reaction: "like", count: 3, viewerReacted: true },
    ]);
    expect(
      withViewerReaction([{ ...like, viewerReacted: true }], "like", false),
    ).toEqual([{ reaction: "like", count: 1, viewerReacted: false }]);
    expect(withViewerReaction([like], "heart", true)).toEqual([
      like,
      { reaction: "heart", count: 1, viewerReacted: true },
    ]);
    expect(withViewerReaction([like], "heart", false)).toEqual([like]);
  });
});

describe("comments posted while the first page loads", () => {
  it("joins the page once each, after what it already has", () => {
    const page = {
      viewer,
      comments: [comment("c1", "2026-10-17T09:00:00Z")],
      total: 1,
    };
    const posted = [
      comment("c1", "2026-10-17T09:00:00Z"),
      comment("c2", "2026-10-18T09:00:00Z", "me"),
    ];

    const merged = withPostedComments(page, posted);

    expect(merged.comments.map((entry) => entry.id)).toEqual(["c1", "c2"]);
    expect(merged.total).toBe(2);
    expect(withPostedComments(page, [])).toBe(page);
  });
});

describe("comments deleted while the first page loads", () => {
  it("leaves the page without them, and lowers its total once each", () => {
    const page = {
      viewer,
      comments: [
        comment("c1", "2026-10-17T09:00:00Z"),
        comment("c2", "2026-10-18T09:00:00Z"),
      ],
      total: 5,
    };

    const kept = withoutDeletedComments(page, new Set(["c1", "c9"]));

    expect(kept.comments.map((entry) => entry.id)).toEqual(["c2"]);
    expect(kept.total).toBe(4);
    expect(withoutDeletedComments(page, new Set())).toBe(page);
    expect(withoutDeletedComments(page, new Set(["c9"]))).toBe(page);
  });
});

describe("@ suggestions while people search is off", () => {
  const people = [
    { id: "ana", displayName: "Ana Silva", email: "ana@contoso.com" },
    { id: "bo", displayName: "Bo Tran" },
    { id: "cy", displayName: "Cyril Anand" },
  ];
  const ids = (query: string) =>
    itemPeopleMatching(people, query).map((person) => person.id);

  it("suggests the item's own people whose name or email starts with each word typed", () => {
    expect(ids("")).toEqual(["ana", "bo", "cy"]);
    expect(ids("an")).toEqual(["ana", "cy"]);
    expect(ids("Ana S")).toEqual(["ana"]);
    expect(ids("ana@")).toEqual(["ana"]);
    expect(ids("zed")).toEqual([]);
  });
});
