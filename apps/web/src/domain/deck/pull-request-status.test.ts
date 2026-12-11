import { describe, expect, it } from "vitest";
import type { CodeHostPullRequestFacts } from "@ajour/shared";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import { pullRequestFacts } from "../../../tests/fixtures/pull-requests";
import {
  mergeStatusOf,
  pushedSinceLastReview,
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
});

describe("merge status", () => {
  it("reads the code host's mergeability", () => {
    expect(mergeStatusOf(pr({ mergeability: "mergeable" }))).toBe("can-merge");
    expect(mergeStatusOf(pr({ mergeability: "conflicting" }))).toBe(
      "conflicts",
    );
    expect(mergeStatusOf(pr({ mergeability: "unknown" }))).toBe("unknown");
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
