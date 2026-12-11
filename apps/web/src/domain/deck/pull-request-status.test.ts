import { describe, expect, it } from "vitest";
import type { CodeHostPullRequestFacts } from "@ajour/shared";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import { pullRequestFacts } from "../../../tests/fixtures/pull-requests";
import {
  mergeStatusOf,
  plateActorOf,
  pushedSinceLastReview,
  reviewersOf,
  rowReviewOf,
  reviewStatusesOf,
  triageOf,
  whoAskedOf,
} from "./pull-request-status";

const user = (login: string) => ({ login, isBot: false });

const pr = (
  facts: Partial<CodeHostPullRequestFacts> = {},
  item: Partial<LocalPullRequest> = {},
): LocalPullRequest => ({
  _id: "work:acme/api:1",
  pluginId: "github",
  pluginName: "GitHub",
  connectionId: "work",
  connectionLabel: "Work",
  viewerLogin: "alex",
  status: "active",
  activeAt: 1,
  missingFromSync: false,
  ...item,
  facts: { ...pullRequestFacts, ...facts },
});

describe("review status", () => {
  it("is fully approved only once every required reviewer approved", () => {
    const waiting = pr({
      reviewRequests: [],
      approvals: [
        { reviewer: user("bob"), vote: "approved" },
        { reviewer: user("ana"), vote: "none", required: true },
      ],
    });
    expect(reviewStatusesOf(waiting)).toEqual(new Set(["has-approvals"]));

    const approved = pr({
      reviewRequests: [],
      approvals: [
        { reviewer: user("bob"), vote: "approved" },
        { reviewer: user("ana"), vote: "approved", required: true },
      ],
    });
    expect(reviewStatusesOf(approved)).toEqual(
      new Set(["has-approvals", "fully-approved"]),
    );
  });

  it("drops an approval a dismissal took back, from a plugin too old to send approvals", () => {
    const review = (
      id: string,
      login: string,
      verdict: "approved" | "changes_requested" | "commented" | "dismissed",
      submittedAt: number,
    ) => ({ id, author: user(login), verdict, submittedAt });
    const approved = pr({
      reviewRequests: [],
      approvals: undefined,
      reviews: [review("r1", "bob", "approved", 10)],
    });
    expect(reviewStatusesOf(approved)).toEqual(
      new Set(["has-approvals", "fully-approved"]),
    );

    const dismissed = pr({
      reviewRequests: [],
      approvals: undefined,
      reviews: [
        review("r1", "bob", "approved", 10),
        review("r2", "bob", "dismissed", 20),
      ],
    });
    expect(reviewStatusesOf(dismissed)).toEqual(new Set());
  });

  it("counts an Azure DevOps rejection as changes requested", () => {
    const rejected = pr({
      reviewRequests: [],
      approvals: [
        { reviewer: user("bob"), vote: "approved" },
        { reviewer: user("ana"), vote: "rejected" },
      ],
    });
    expect(reviewStatusesOf(rejected)).toEqual(
      new Set(["has-approvals", "changes-requested"]),
    );
  });

  it("says a review was requested from the user, or that they reviewed", () => {
    expect(reviewStatusesOf(pr())).toEqual(
      new Set(["review-requested", "no-reviews"]),
    );
    const reviewed = pr({
      reviewRequests: [],
      reviews: [
        {
          id: "r1",
          author: user("Alex"),
          verdict: "commented",
          submittedAt: 10,
        },
      ],
    });
    expect(reviewStatusesOf(reviewed)).toEqual(new Set(["you-reviewed"]));
  });
});

describe("pushed since the last review", () => {
  const changesRequested = {
    id: "r1",
    author: user("bob"),
    verdict: "changes_requested" as const,
    submittedAt: 50,
  };

  it("is true once the author pushes after a change request", () => {
    expect(
      pushedSinceLastReview(
        pr({ reviews: [changesRequested], lastPushedAt: 40 }),
      ),
    ).toBe(false);
    expect(
      pushedSinceLastReview(
        pr({ reviews: [changesRequested], lastPushedAt: 60 }),
      ),
    ).toBe(true);
  });

  it("is false before any review", () => {
    expect(pushedSinceLastReview(pr({ reviews: [], lastPushedAt: 60 }))).toBe(
      false,
    );
  });

  it("ignores a bot's review after the push", () => {
    const botReview = {
      id: "r2",
      author: { login: "copilot", isBot: true },
      verdict: "commented" as const,
      submittedAt: 70,
    };
    expect(
      pushedSinceLastReview(
        pr({ reviews: [changesRequested, botReview], lastPushedAt: 60 }),
      ),
    ).toBe(true);
  });
});

describe("merge status", () => {
  it("reads the code host's mergeability", () => {
    expect(mergeStatusOf(pr({ mergeability: "mergeable" }))).toBe("can-merge");
    expect(mergeStatusOf(pr({ mergeability: "conflicting" }))).toBe(
      "conflicts",
    );
    expect(mergeStatusOf(pr({ mergeability: "unknown" }))).toBe("unknown");
  });

  it("is merging when it is set to merge on its own", () => {
    expect(
      mergeStatusOf(pr({ mergeability: "mergeable", merging: true })),
    ).toBe("merging");
    expect(mergeStatusOf(pr({ mergeability: "unknown", merging: true }))).toBe(
      "merging",
    );
  });

  it("shows conflicts over merging, as they stop it", () => {
    expect(
      mergeStatusOf(pr({ mergeability: "conflicting", merging: true })),
    ).toBe("conflicts");
  });

  it("is never merging without the fact", () => {
    expect(
      mergeStatusOf(pr({ mergeability: "mergeable", merging: undefined })),
    ).toBe("can-merge");
  });
});

describe("triage", () => {
  const now = 1_000;

  it("is on the plate, snoozed or settled", () => {
    expect(triageOf(pr(), now)).toBe("on-your-plate");
    expect(triageOf(pr({}, { snoozedUntil: now + 1 }), now)).toBe("snoozed");
    expect(triageOf(pr({}, { snoozedUntil: now - 1 }), now)).toBe(
      "on-your-plate",
    );
    expect(triageOf(pr({}, { status: "settled" }), now)).toBe("settled");
  });
});

describe("who asked", () => {
  it("is the author of the latest request that includes the user", () => {
    const request = (
      id: string,
      login: string,
      createdAt: number,
      includesViewer: boolean,
    ) => ({ id, author: user(login), createdAt, includesViewer });
    const item = pr({
      reviewRequestEvents: [
        request("e1", "bob", 10, true),
        request("e2", "ana", 30, true),
        request("e3", "leo", 40, false),
      ],
    });
    expect(whoAskedOf(item)?.login).toBe("ana");
    expect(whoAskedOf(pr({ reviewRequestEvents: undefined }))).toBeUndefined();
  });
});

describe("reviewers", () => {
  it("are the plugin's votes, a team marked by its review request", () => {
    const item = pr({
      reviewRequests: [
        { kind: "team", name: "acme/Web", includesViewer: true },
        { kind: "user", name: "ana", includesViewer: false },
      ],
      approvals: [
        { reviewer: user("bob"), vote: "approved" },
        { reviewer: user("ana"), vote: "none" },
        { reviewer: user("acme/web"), vote: "none" },
      ],
    });
    expect(
      reviewersOf(item).map(({ reviewer, vote, team }) => [
        reviewer.login,
        vote,
        team,
      ]),
    ).toEqual([
      ["bob", "approved", false],
      ["ana", "none", false],
      ["acme/web", "none", true],
    ]);
  });

  it("are none from a plugin too old to send votes", () => {
    const item = pr({
      approvals: undefined,
      reviews: [
        {
          id: "r1",
          author: user("bob"),
          verdict: "approved",
          submittedAt: 10,
        },
      ],
    });
    expect(reviewersOf(item)).toEqual([]);
  });
});

describe("a row's review", () => {
  it("is changes requested first, then approved, then waiting on a review", () => {
    const vote = (
      login: string,
      v: "approved" | "changes_requested" | "none",
    ) => ({
      reviewer: user(login),
      vote: v,
    });
    expect(
      rowReviewOf(
        pr({
          reviewRequests: [],
          approvals: [
            vote("bob", "approved"),
            vote("ana", "changes_requested"),
          ],
        }),
      ),
    ).toBe("changes-requested");
    expect(
      rowReviewOf(
        pr({ reviewRequests: [], approvals: [vote("bob", "approved")] }),
      ),
    ).toBe("approved");
    // An approval while someone required hasn't voted still waits.
    expect(
      rowReviewOf(
        pr({
          reviewRequests: [],
          approvals: [
            vote("bob", "approved"),
            { ...vote("ana", "none"), required: true },
          ],
        }),
      ),
    ).toBe("review-requested");
    expect(rowReviewOf(pr())).toBe("review-requested");
    expect(
      rowReviewOf(pr({ reviewRequests: [], approvals: [] })),
    ).toBeUndefined();
  });
});

describe("who put it on the plate", () => {
  const comment = (
    id: string,
    login: string,
    createdAt: number,
    mentionsViewer = false,
  ) => ({ id, author: user(login), createdAt, mentionsViewer });

  it("is who asked, for a review request", () => {
    const item = pr(
      {
        reviewRequestEvents: [
          {
            id: "e1",
            author: user("bob"),
            createdAt: 10,
            includesViewer: true,
          },
        ],
      },
      { reason: "review-requested" },
    );
    expect(plateActorOf(item)?.login).toBe("bob");
  });

  it("is the latest person who mentioned the user, in a comment or a review", () => {
    const item = pr(
      {
        comments: [comment("c1", "ana", 10, true), comment("c2", "leo", 30)],
        reviews: [
          {
            id: "r1",
            author: user("kim"),
            verdict: "commented",
            submittedAt: 20,
            mentionsViewer: true,
          },
        ],
      },
      { reason: "mentioned" },
    );
    expect(plateActorOf(item)?.login).toBe("kim");
  });

  it("is the latest reviewer or commenter other than the user, on their own pull request", () => {
    const own = {
      viewerIsAuthor: true,
      author: user("alex"),
      comments: [comment("c1", "ana", 10), comment("c2", "alex", 40)],
      reviews: [
        {
          id: "r1",
          author: user("bob"),
          verdict: "approved" as const,
          submittedAt: 20,
        },
      ],
    };
    expect(plateActorOf(pr(own, { reason: "new-comment" }))?.login).toBe("ana");
    expect(plateActorOf(pr(own, { reason: "new-review" }))?.login).toBe("bob");
  });

  it("is who pushed, for new commits after a change request", () => {
    const item = pr(
      { lastPushActor: user("maya") },
      { reason: "changes-requested" },
    );
    expect(plateActorOf(item)?.login).toBe("maya");
  });

  it("is no one when the user put it there, or the reason is unknown", () => {
    expect(plateActorOf(pr({}, { reason: "manual" }))).toBeUndefined();
    expect(plateActorOf(pr({}, { reason: undefined }))).toBeUndefined();
  });
});
