import { z } from "zod";
import { deckChangeKindSchema, type DeckChangeKind } from "@ajour/shared/deck";

/*
 * The review policy (#986): ordered rules that decide what the review bot
 * may send. Ajour enforces each rule's structured checks and its outcome;
 * its instructions, free-form text written as an Agent SOP with MUST,
 * SHOULD and MAY, go to the bot when the checks match. MUST NOT beats MAY,
 * an approval needs a matching MAY approve, and a fact Ajour couldn't read
 * meets no check. The facts are Ajour's own: the summary's rules, the
 * code host's facts, the diff. Never the bot's word.
 */

/** The risky areas the summary's rules find. */
export const REVIEW_POLICY_RISKS = [
  "migrations",
  "auth",
  "deletion",
  "concurrency",
] as const;
export type ReviewPolicyRisk = (typeof REVIEW_POLICY_RISKS)[number];

export const REVIEW_POLICY_RISK_LABELS: Record<ReviewPolicyRisk, string> = {
  migrations: "Migrations",
  auth: "Auth and security",
  deletion: "Deletion",
  concurrency: "Locking and concurrency",
};

export type ReviewPolicyChecksState = "passed" | "pending" | "failed" | "none";

const valuesSchema = z.array(z.string().trim().min(1).max(400)).min(1).max(50);
const not = z.literal(true).optional();

export const reviewPolicyCheckSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("repository"), values: valuesSchema, not }),
  z.object({ kind: z.literal("author"), values: valuesSchema, not }),
  z.object({ kind: z.literal("targetBranch"), values: valuesSchema, not }),
  /** Every kind of change is one of these. */
  z.object({
    kind: z.literal("kindsOnly"),
    values: z.array(deckChangeKindSchema).min(1),
    not,
  }),
  /** It touches one of these risky areas. */
  z.object({
    kind: z.literal("risks"),
    values: z.array(z.enum(REVIEW_POLICY_RISKS)).min(1),
    not,
  }),
  /** One of its changed files matches one of these globs. */
  z.object({ kind: z.literal("paths"), values: valuesSchema, not }),
  z.object({
    kind: z.literal("changedLinesAtMost"),
    value: z.number().int().nonnegative().max(10_000_000),
    not,
  }),
  z.object({
    kind: z.literal("checks"),
    values: z.array(z.enum(["passed", "pending", "failed", "none"])).min(1),
    not,
  }),
]);
export type ReviewPolicyCheck = z.infer<typeof reviewPolicyCheckSchema>;

export const REVIEW_POLICY_OUTCOMES = [
  "may_approve",
  "must_not_approve",
  "must_not_request_changes",
  "must_not_send",
] as const;
export type ReviewPolicyOutcome = (typeof REVIEW_POLICY_OUTCOMES)[number];

export const REVIEW_POLICY_OUTCOME_LABELS: Record<ReviewPolicyOutcome, string> =
  {
    may_approve: "MAY approve",
    must_not_approve: "MUST NOT approve",
    must_not_request_changes: "MUST NOT request changes",
    must_not_send: "MUST NOT send",
  };

export const reviewPolicyRuleSchema = z.object({
  id: z.string().min(1).max(100),
  /** Every check must hold. None: the rule matches every pull request. */
  when: z.array(reviewPolicyCheckSchema).max(20),
  outcome: z.enum(REVIEW_POLICY_OUTCOMES).optional(),
  /** Free-form Markdown, an Agent SOP's constraints, sent to the bot. */
  instructions: z.string().max(16_384),
});
export type ReviewPolicyRule = z.infer<typeof reviewPolicyRuleSchema>;

/** What Ajour knows of a pull request at a head. Absent: it couldn't read it. */
export interface ReviewPolicyFacts {
  repository: string;
  author: string;
  targetBranch?: string;
  kinds?: readonly DeckChangeKind[];
  risks?: readonly ReviewPolicyRisk[];
  paths?: readonly string[];
  changedLines?: number;
  checks?: ReviewPolicyChecksState;
}

export interface ReviewPolicyMatch {
  rule: ReviewPolicyRule;
  /** Its place in the list, from 1. */
  position: number;
  /**
   * A MUST NOT rule matched because Ajour couldn't read a fact one of its
   * checks needs: missing data never allows what the rule forbids.
   */
  unread?: true;
}

export interface ReviewPolicyResult {
  matched: ReviewPolicyMatch[];
  allowed: { approve: boolean; requestChanges: boolean; send: boolean };
  /** The rule that decided each verdict, when one did. */
  decidedBy?: Partial<Record<"approve" | "requestChanges" | "send", string>>;
  /** Why an approval isn't allowed, as the Review view says it. */
  reasons: string[];
}

/** A glob over a path or a branch: `*` within a segment, `**` across them. */
export function globMatches(glob: string, value: string): boolean {
  let pattern = "";
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index]!;
    if (char === "*" && glob[index + 1] === "*") {
      pattern += ".*";
      index++;
      if (glob[index + 1] === "/") index++;
    } else if (char === "*") pattern += "[^/]*";
    else if (char === "?") pattern += "[^/]";
    else pattern += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${pattern}$`).test(value);
}

const sameText = (left: string, right: string) =>
  left.toLowerCase() === right.toLowerCase();

/** Whether the check holds, undefined when Ajour couldn't read its fact. */
function holds(
  check: ReviewPolicyCheck,
  facts: ReviewPolicyFacts,
): boolean | undefined {
  switch (check.kind) {
    case "repository":
      return check.values.some((value) => sameText(value, facts.repository));
    case "author":
      return check.values.some((value) => sameText(value, facts.author));
    case "targetBranch":
      return facts.targetBranch === undefined
        ? undefined
        : check.values.some((glob) => globMatches(glob, facts.targetBranch!));
    case "kindsOnly":
      return facts.kinds === undefined || facts.kinds.length === 0
        ? undefined
        : facts.kinds.every((kind) => check.values.includes(kind));
    case "risks":
      return facts.risks === undefined
        ? undefined
        : facts.risks.some((risk) => check.values.includes(risk));
    case "paths":
      return facts.paths === undefined
        ? undefined
        : facts.paths.some((path) =>
            check.values.some((glob) => globMatches(glob, path)),
          );
    case "changedLinesAtMost":
      return facts.changedLines === undefined
        ? undefined
        : facts.changedLines <= check.value;
    case "checks":
      return facts.checks === undefined
        ? undefined
        : check.values.includes(facts.checks);
  }
}

/** A matching rule's checks as the Review view says them. */
function describeMatch(match: ReviewPolicyMatch, facts: ReviewPolicyFacts) {
  const { rule } = match;
  if (match.unread)
    return [
      `Ajour couldn't read what rule ${match.position} checks, so it holds.`,
    ];
  return rule.when.map((check) => {
    if (check.kind === "risks" && !check.not) {
      const touched = (facts.risks ?? []).filter((risk) =>
        check.values.includes(risk),
      );
      return `Touches ${touched.map((risk) => REVIEW_POLICY_RISK_LABELS[risk]).join(", ")}`;
    }
    if (check.kind === "paths" && !check.not) {
      const path = facts.paths?.find((candidate) =>
        check.values.some((glob) => globMatches(glob, candidate)),
      );
      return `Changes ${path}`;
    }
    return `Rule ${match.position}`;
  });
}

/**
 * Whether a rule matches: every check holds. A check whose fact Ajour
 * couldn't read holds for a MUST NOT rule and for none other, whether it
 * says "is" or "is not", so missing data never allows a vote.
 */
function matchOf(
  rule: ReviewPolicyRule,
  position: number,
  facts: ReviewPolicyFacts,
): ReviewPolicyMatch | undefined {
  const forbids = rule.outcome?.startsWith("must_not") ?? false;
  let unread = false;
  for (const check of rule.when) {
    const result = holds(check, facts);
    if (result === undefined) {
      if (!forbids) return undefined;
      unread = true;
    } else if (check.not ? result : !result) return undefined;
  }
  return { rule, position, ...(unread ? { unread: true as const } : {}) };
}

/**
 * Which rules match, in order, and the verdicts they allow (`matchOf`).
 * MUST NOT beats MAY, and an approval needs a matching MAY approve.
 */
export function evaluateReviewPolicy(
  rules: readonly ReviewPolicyRule[],
  facts: ReviewPolicyFacts,
): ReviewPolicyResult {
  const matched = rules.flatMap((rule, index): ReviewPolicyMatch[] => {
    const match = matchOf(rule, index + 1, facts);
    return match ? [match] : [];
  });
  const first = (outcome: ReviewPolicyOutcome) =>
    matched.find((match) => match.rule.outcome === outcome);
  const blockApprove = first("must_not_approve");
  const allowApprove = first("may_approve");
  const blockChanges = first("must_not_request_changes");
  const blockSend = first("must_not_send");
  const decidedBy: NonNullable<ReviewPolicyResult["decidedBy"]> = {};
  const approveRule = blockApprove ?? allowApprove;
  if (approveRule) decidedBy.approve = approveRule.rule.id;
  if (blockChanges) decidedBy.requestChanges = blockChanges.rule.id;
  if (blockSend) decidedBy.send = blockSend.rule.id;
  const approve = !blockSend && !blockApprove && allowApprove !== undefined;
  return {
    matched,
    allowed: {
      approve,
      requestChanges: !blockSend && !blockChanges,
      send: !blockSend,
    },
    ...(Object.keys(decidedBy).length ? { decidedBy } : {}),
    reasons: blockApprove
      ? describeMatch(blockApprove, facts)
      : approve
        ? []
        : ["No rule allows the bot to approve this pull request."],
  };
}

/** The matching rules' instructions, as the bot reads them in `{{review.policy}}`. */
export function reviewPolicyInstructions(result: ReviewPolicyResult): string {
  const lines = result.matched
    .map((match) => match.rule.instructions.trim())
    .filter(Boolean);
  if (!lines.length) return "";
  return [
    "Constraints:",
    ...lines.map((text) =>
      text
        .split("\n")
        .map((line, index) =>
          index === 0 ? `- ${line}` : line ? `  ${line}` : line,
        )
        .join("\n"),
    ),
  ].join("\n");
}

/** The stored rules it can read, in order: one it can't read drops alone. */
export function normalizeReviewPolicy(value: unknown): ReviewPolicyRule[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    const parsed = reviewPolicyRuleSchema.safeParse(raw);
    return parsed.success ? [parsed.data] : [];
  });
}

const CHECKS_STATE: Record<string, ReviewPolicyChecksState> = {
  success: "passed",
  failure: "failed",
  pending: "pending",
  none: "none",
};

/**
 * The policy's facts of a pull request: what the sync read of it, and
 * what Deck read of its code at the head, or none of the code's facts
 * when Deck couldn't read it.
 */
export function reviewPolicyFactsOf(
  pullRequest: {
    facts: {
      repository: string;
      author: { login: string };
      baseRef?: string;
      checks: string;
    };
  },
  code:
    | {
        kinds: readonly DeckChangeKind[] | null;
        risks: readonly string[] | null;
        paths: readonly string[];
        changedLines: number;
      }
    | undefined,
): ReviewPolicyFacts {
  const { facts } = pullRequest;
  const checks = CHECKS_STATE[facts.checks];
  return {
    repository: facts.repository,
    author: facts.author.login,
    ...(facts.baseRef ? { targetBranch: facts.baseRef } : {}),
    ...(checks ? { checks } : {}),
    ...(code
      ? {
          paths: code.paths,
          changedLines: code.changedLines,
          ...(code.kinds ? { kinds: code.kinds } : {}),
          ...(code.risks
            ? {
                risks: code.risks.filter((risk): risk is ReviewPolicyRisk =>
                  (REVIEW_POLICY_RISKS as readonly string[]).includes(risk),
                ),
              }
            : {}),
        }
      : {}),
  };
}
