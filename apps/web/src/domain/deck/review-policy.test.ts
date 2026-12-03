import { describe, expect, it } from "vitest";
import {
  evaluateReviewPolicy,
  normalizeReviewPolicy,
  reviewPolicyInstructions,
  type ReviewPolicyFacts,
  type ReviewPolicyRule,
} from "./review-policy";

const facts: ReviewPolicyFacts = {
  repository: "acme/billing-api",
  author: "dependabot",
  targetBranch: "main",
  kinds: ["dependencies"],
  risks: [],
  paths: ["package.json", "pnpm-lock.yaml"],
  changedLines: 42,
  checks: "passed",
};

const rule = (
  id: string,
  patch: Partial<ReviewPolicyRule> = {},
): ReviewPolicyRule => ({ id, when: [], instructions: "", ...patch });

const migrations = rule("migrations", {
  when: [{ kind: "risks", values: ["migrations"] }],
  outcome: "must_not_approve",
  instructions: "You MUST check that each migration has a down step.",
});
const dependabot = rule("dependabot", {
  when: [
    { kind: "author", values: ["dependabot", "renovate"] },
    { kind: "kindsOnly", values: ["dependencies"] },
    { kind: "checks", values: ["passed"] },
  ],
  outcome: "may_approve",
  instructions:
    "You MUST read the changelog between the two versions and comment on any breaking change.",
});

describe("the review policy (#986)", () => {
  it("allows an approval a matching MAY approve rule gives, with every matching rule's instructions", () => {
    const result = evaluateReviewPolicy([migrations, dependabot], facts);
    expect(result.matched.map((match) => match.rule.id)).toEqual([
      "dependabot",
    ]);
    expect(result.allowed).toEqual({
      approve: true,
      requestChanges: true,
      send: true,
    });
    expect(result.decidedBy?.approve).toBe("dependabot");
    expect(reviewPolicyInstructions(result)).toBe(
      "Constraints:\n- You MUST read the changelog between the two versions and comment on any breaking change.",
    );
  });

  it("never approves without a matching MAY, and a MUST NOT wins over a MAY whatever the order", () => {
    expect(evaluateReviewPolicy([], facts).allowed.approve).toBe(false);
    const risky = { ...facts, risks: ["migrations" as const] };
    for (const rules of [
      [migrations, dependabot],
      [dependabot, migrations],
    ]) {
      const result = evaluateReviewPolicy(rules, risky);
      expect(result.allowed.approve).toBe(false);
      expect(result.decidedBy?.approve).toBe("migrations");
      expect(result.reasons).toContain("Touches Migrations");
    }
  });

  it("reads each check, and its 'is not'", () => {
    const only = (when: ReviewPolicyRule["when"]) =>
      evaluateReviewPolicy([rule("r", { when, outcome: "may_approve" })], facts)
        .allowed.approve;
    expect(only([{ kind: "repository", values: ["ACME/Billing-API"] }])).toBe(
      true,
    );
    expect(
      only([{ kind: "repository", values: ["acme/web"], not: true }]),
    ).toBe(true);
    expect(only([{ kind: "targetBranch", values: ["release/*"] }])).toBe(false);
    expect(only([{ kind: "paths", values: ["*.json"] }])).toBe(true);
    expect(only([{ kind: "paths", values: ["db/**"], not: true }])).toBe(true);
    expect(only([{ kind: "changedLinesAtMost", value: 40 }])).toBe(false);
    expect(only([{ kind: "changedLinesAtMost", value: 42 }])).toBe(true);
    expect(only([{ kind: "kindsOnly", values: ["docs", "tests"] }])).toBe(
      false,
    );
    expect(only([{ kind: "checks", values: ["failed"], not: true }])).toBe(
      true,
    );
  });

  it("counts a fact Ajour couldn't read as not met, also for 'is not'", () => {
    const unknown = { ...facts, checks: undefined, kinds: undefined };
    const result = (when: ReviewPolicyRule["when"]) =>
      evaluateReviewPolicy(
        [rule("r", { when, outcome: "may_approve" })],
        unknown,
      ).allowed.approve;
    expect(result([{ kind: "checks", values: ["passed"] }])).toBe(false);
    expect(result([{ kind: "checks", values: ["failed"], not: true }])).toBe(
      false,
    );
    expect(result([{ kind: "kindsOnly", values: ["dependencies"] }])).toBe(
      false,
    );
  });

  it("lets a MUST NOT rule match when its fact is unknown, so missing data never allows an approval", () => {
    const unread = { ...facts, risks: undefined, paths: undefined };
    const result = evaluateReviewPolicy([migrations, dependabot], unread);
    expect(result.allowed.approve).toBe(false);
    expect(result.decidedBy?.approve).toBe("migrations");
    expect(result.reasons).toContain(
      "Ajour couldn't read what rule 1 checks, so it holds.",
    );
  });

  it("keeps the other verdicts and sending unless a rule takes them away", () => {
    const quiet = evaluateReviewPolicy(
      [
        rule("no-block", { outcome: "must_not_request_changes" }),
        rule("hold", {
          when: [{ kind: "repository", values: ["acme/billing-api"] }],
          outcome: "must_not_send",
        }),
      ],
      facts,
    );
    expect(quiet.allowed).toEqual({
      approve: false,
      requestChanges: false,
      send: false,
    });
  });

  it("reads back a stored policy, dropping what it can't read", () => {
    expect(
      normalizeReviewPolicy([
        migrations,
        { id: "bad", when: [{ kind: "unknown" }], instructions: "" },
        "nonsense",
      ]),
    ).toEqual([migrations]);
    expect(normalizeReviewPolicy(undefined)).toEqual([]);
  });
});
