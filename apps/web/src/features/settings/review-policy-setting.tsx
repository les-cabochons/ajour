import { Fragment, useMemo, useState } from "react";
import { DECK_CHANGE_KINDS, deckPullRequestKey } from "@ajour/shared/deck";
import { AppPanel } from "@/components/app-surface";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { OptionSelect } from "@/components/ui/option-select";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Textarea } from "@/components/ui/textarea";
import { ToggleChip } from "@/components/ui/toggle-chip";
import {
  evaluateReviewPolicy,
  REVIEW_POLICY_OUTCOME_LABELS,
  REVIEW_POLICY_OUTCOMES,
  REVIEW_POLICY_RISK_LABELS,
  REVIEW_POLICY_RISKS,
  reviewPolicyFactsOf,
  reviewPolicyInstructions,
  reviewPolicyRuleSchema,
  type ReviewPolicyCheck,
  type ReviewPolicyOutcome,
  type ReviewPolicyResult,
  type ReviewPolicyRule,
} from "@/domain/deck/review-policy";
import { readDeckReviewFacts } from "@/lib/app-api";
import { useLocalState } from "@/lib/local-hooks";
import { localStore } from "@/lib/local-store";

/*
 * Settings › Agents › Review policy (#986): the ordered rules that decide
 * what the review bot may send. Each rule's checks and outcome are Ajour's
 * to enforce; its instructions, an Agent SOP's constraints, go to the bot.
 */

type CheckKind = ReviewPolicyCheck["kind"];
const CHECK_LABELS: Record<CheckKind, string> = {
  repository: "Repository",
  author: "Author",
  targetBranch: "Target branch",
  kindsOnly: "Kinds of change only",
  risks: "Touches a risky area",
  paths: "Changes a path",
  changedLinesAtMost: "Changed lines at most",
  checks: "Checks",
};
const CHECK_KINDS = Object.keys(CHECK_LABELS) as CheckKind[];
const CHECK_STATES = ["passed", "pending", "failed", "none"] as const;
const KIND_LABELS: Record<(typeof DECK_CHANGE_KINDS)[number], string> = {
  breaking: "Breaking",
  feature: "Feature",
  fix: "Fix",
  refactor: "Refactor",
  performance: "Performance",
  tests: "Tests",
  docs: "Docs",
  dependencies: "Dependencies",
  build: "Build",
};
const SOP_KEYWORDS = /\b(MUST NOT|MUST|SHOULD NOT|SHOULD|MAY)\b/g;

function newCheck(kind: CheckKind): ReviewPolicyCheck {
  switch (kind) {
    case "kindsOnly":
      return { kind, values: ["docs"] };
    case "risks":
      return { kind, values: ["migrations"] };
    case "changedLinesAtMost":
      return { kind, value: 200 };
    case "checks":
      return { kind, values: ["passed"] };
    default:
      return { kind, values: [""] };
  }
}

let nextRule = 0;
const newRule = (): ReviewPolicyRule => ({
  id: `rule-${Date.now().toString(36)}-${++nextRule}`,
  when: [],
  instructions: "",
});

/** The instructions with their SOP keywords in bold, as the bot reads them. */
function SopPreview({ text }: { text: string }) {
  const parts = text.split(SOP_KEYWORDS);
  if (!text.trim()) return null;
  return (
    <p className="text-sm whitespace-pre-wrap text-muted-foreground">
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <strong key={index} className="text-foreground">
            {part}
          </strong>
        ) : (
          <Fragment key={index}>{part}</Fragment>
        ),
      )}
    </p>
  );
}

function ChoiceChips<T extends string>({
  options,
  labels,
  values,
  onChange,
  label,
}: {
  options: readonly T[];
  labels: Record<T, string>;
  values: readonly T[];
  onChange: (values: T[]) => void;
  label: string;
}) {
  return (
    <div className="flex flex-wrap gap-1" role="group" aria-label={label}>
      {options.map((option) => (
        <ToggleChip
          key={option}
          checked={values.includes(option)}
          onCheckedChange={(checked) => {
            const next = checked
              ? [...values, option]
              : values.filter((value) => value !== option);
            if (next.length) onChange(next);
          }}
        >
          {labels[option]}
        </ToggleChip>
      ))}
    </div>
  );
}

function CheckEditor({
  check,
  position,
  onChange,
  onRemove,
}: {
  check: ReviewPolicyCheck;
  position: string;
  onChange: (check: ReviewPolicyCheck) => void;
  onRemove: () => void;
}) {
  const values =
    check.kind === "changedLinesAtMost"
      ? undefined
      : (check.values as string[]);
  return (
    <div className="flex flex-col gap-2 border-t py-2 first:border-t-0">
      <div className="flex flex-wrap items-center gap-2">
        <OptionSelect
          label={`${position} check`}
          value={check.kind}
          onChange={(kind) => onChange(newCheck(kind))}
          options={CHECK_KINDS.map((kind) => ({
            value: kind,
            label: CHECK_LABELS[kind],
          }))}
        />
        <OptionSelect
          label={`${position} check, is or is not`}
          value={check.not ? "not" : "is"}
          onChange={(value) => {
            const { not: _not, ...rest } = check;
            onChange(
              value === "not"
                ? ({ ...rest, not: true } as ReviewPolicyCheck)
                : (rest as ReviewPolicyCheck),
            );
          }}
          options={[
            { value: "is", label: "is" },
            { value: "not", label: "is not" },
          ]}
        />
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Remove the ${position} check`}
          onClick={onRemove}
        >
          Remove
        </Button>
      </div>
      {check.kind === "kindsOnly" ? (
        <ChoiceChips
          label={`${position} check's kinds`}
          options={DECK_CHANGE_KINDS}
          labels={KIND_LABELS}
          values={check.values}
          onChange={(next) => onChange({ ...check, values: next })}
        />
      ) : check.kind === "risks" ? (
        <ChoiceChips
          label={`${position} check's risky areas`}
          options={REVIEW_POLICY_RISKS}
          labels={REVIEW_POLICY_RISK_LABELS}
          values={check.values}
          onChange={(next) => onChange({ ...check, values: next })}
        />
      ) : check.kind === "checks" ? (
        <ChoiceChips
          label={`${position} check's states`}
          options={CHECK_STATES}
          labels={{
            passed: "Passed",
            pending: "Pending",
            failed: "Failed",
            none: "No checks",
          }}
          values={check.values}
          onChange={(next) => onChange({ ...check, values: next })}
        />
      ) : check.kind === "changedLinesAtMost" ? (
        <Input
          type="number"
          min={0}
          aria-label={`${position} check's lines`}
          value={String(check.value)}
          onChange={(event) =>
            onChange({
              ...check,
              value: Math.max(0, Math.floor(Number(event.target.value) || 0)),
            })
          }
        />
      ) : (
        <Input
          aria-label={`${position} check's values`}
          placeholder={
            check.kind === "paths"
              ? "db/**, infra/**"
              : check.kind === "targetBranch"
                ? "main, release/*"
                : check.kind === "author"
                  ? "dependabot, renovate"
                  : "acme/billing-api"
          }
          value={values?.join(", ") ?? ""}
          onChange={(event) =>
            onChange({
              ...check,
              values: event.target.value
                .split(",")
                .map((value) => value.trim()),
            } as ReviewPolicyCheck)
          }
        />
      )}
    </div>
  );
}

function RuleEditor({
  rule,
  position,
  count,
  onChange,
  onMove,
  onRemove,
}: {
  rule: ReviewPolicyRule;
  position: number;
  count: number;
  onChange: (rule: ReviewPolicyRule) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  const name = `Rule ${position}`;
  return (
    <AppPanel>
      <div className="flex flex-col gap-2 p-3" aria-label={name} role="group">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="mr-auto text-sm font-medium">{name}</h3>
          <Button
            variant="ghost"
            size="sm"
            disabled={position === 1}
            aria-label={`Move ${name} up`}
            onClick={() => onMove(-1)}
          >
            Move up
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={position === count}
            aria-label={`Move ${name} down`}
            onClick={() => onMove(1)}
          >
            Move down
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Remove ${name}`}
            onClick={onRemove}
          >
            Remove
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          {rule.when.length
            ? "When every check holds:"
            : "With no check, it applies to every pull request."}
        </p>
        {rule.when.map((check, index) => (
          <CheckEditor
            key={index}
            check={check}
            position={`${name}'s ${index + 1}`}
            onChange={(next) =>
              onChange({
                ...rule,
                when: rule.when.map((old, at) => (at === index ? next : old)),
              })
            }
            onRemove={() =>
              onChange({
                ...rule,
                when: rule.when.filter((_, at) => at !== index),
              })
            }
          />
        ))}
        <Button
          className="self-start"
          variant="outline"
          size="sm"
          onClick={() =>
            onChange({ ...rule, when: [...rule.when, newCheck("repository")] })
          }
        >
          Add check
        </Button>
        <OptionSelect
          label={`${name}'s outcome`}
          value={rule.outcome ?? "none"}
          onChange={(value) => {
            const { outcome: _outcome, ...rest } = rule;
            onChange(
              value === "none"
                ? rest
                : { ...rest, outcome: value as ReviewPolicyOutcome },
            );
          }}
          options={[
            { value: "none", label: "No outcome, instructions only" },
            ...REVIEW_POLICY_OUTCOMES.map((outcome) => ({
              value: outcome,
              label: REVIEW_POLICY_OUTCOME_LABELS[outcome],
            })),
          ]}
        />
        <label className="flex flex-col gap-1 text-sm">
          Instructions
          <Textarea
            rows={3}
            aria-label={`${name}'s instructions`}
            placeholder="You MUST check that every new endpoint checks permissions."
            value={rule.instructions}
            onChange={(event) =>
              onChange({ ...rule, instructions: event.target.value })
            }
          />
        </label>
        <SopPreview text={rule.instructions} />
      </div>
    </AppPanel>
  );
}

function TestResult({ result }: { result: ReviewPolicyResult }) {
  const instructions = reviewPolicyInstructions(result);
  const yesNo = (allowed: boolean) => (allowed ? "allowed" : "not allowed");
  return (
    <div role="status" className="flex flex-col gap-1 text-sm">
      <p>
        {result.matched.length
          ? `Matches ${result.matched.map((match) => `rule ${match.position}`).join(", ")}.`
          : "No rule matches."}
      </p>
      <p>
        Approve {yesNo(result.allowed.approve)} · Request changes{" "}
        {yesNo(result.allowed.requestChanges)} · Send{" "}
        {yesNo(result.allowed.send)}
      </p>
      {result.reasons.length ? (
        <p className="text-muted-foreground">{result.reasons.join(". ")}.</p>
      ) : null}
      {instructions ? (
        <pre
          aria-label="Instructions the bot would get"
          className="text-sm break-words whitespace-pre-wrap"
        >
          {instructions}
        </pre>
      ) : null}
    </div>
  );
}

export function ReviewPolicySetting() {
  const state = useLocalState();
  const saved = state.deckReviewPolicy ?? [];
  const [draft, setDraft] = useState<ReviewPolicyRule[]>(saved);
  const [status, setStatus] = useState("");
  const [testing, setTesting] = useState("");
  const [result, setResult] = useState<ReviewPolicyResult>();
  const [testError, setTestError] = useState("");
  const valid = draft.every(
    (rule) => reviewPolicyRuleSchema.safeParse(rule).success,
  );
  const openPullRequests = useMemo(
    () =>
      (state.pullRequests ?? []).filter(
        (item) => item.facts.state === "open" && !item.missingFromSync,
      ),
    [state.pullRequests],
  );
  const change = (rules: ReviewPolicyRule[]) => {
    setDraft(rules);
    setStatus("");
    setResult(undefined);
  };
  const test = async (id: string) => {
    setTesting(id);
    setResult(undefined);
    setTestError("");
    const item = openPullRequests.find((candidate) => candidate._id === id);
    if (!item) return;
    const code = await readDeckReviewFacts({
      pullRequest: deckPullRequestKey({
        pluginId: item.pluginId,
        connectionId: item.connectionId,
        repository: item.facts.repository,
        number: item.facts.number,
      }),
      head: item.facts.headSha,
    }).catch(() => undefined);
    if (!code) {
      setTestError(
        "Deck couldn't read its code, so the checks on kinds, risky areas, paths and lines don't hold.",
      );
    }
    setResult(evaluateReviewPolicy(draft, reviewPolicyFactsOf(item, code)));
  };
  return (
    <section className="settings-section">
      <h2 className="settings-section-title">Review policy</h2>
      <p className="settings-section-desc">
        What the review bot may send, rule by rule. Ajour enforces the checks
        and outcomes; the bot follows the instructions, written with MUST,
        SHOULD and MAY. A MUST NOT beats a MAY whatever the order, and the bot
        approves nothing no rule allows. A fact Ajour can't read meets a MUST
        NOT rule's check and no other, so missing data never allows a vote.
      </p>
      {draft.map((rule, index) => (
        <RuleEditor
          key={rule.id}
          rule={rule}
          position={index + 1}
          count={draft.length}
          onChange={(next) =>
            change(draft.map((old, at) => (at === index ? next : old)))
          }
          onMove={(by) => {
            const next = [...draft];
            const [moved] = next.splice(index, 1);
            next.splice(index + by, 0, moved!);
            change(next);
          }}
          onRemove={() => change(draft.filter((_, at) => at !== index))}
        />
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => change([...draft, newRule()])}
        >
          Add rule
        </Button>
        <Button
          size="sm"
          disabled={!valid}
          onClick={() => {
            localStore.setReviewPolicy(draft);
            setStatus("Review policy saved.");
          }}
        >
          Save policy
        </Button>
        {!valid ? (
          <p role="alert" className="text-sm text-destructive">
            A check needs a value.
          </p>
        ) : null}
        {status ? <p role="status">{status}</p> : null}
      </div>
      <div className="mt-4 flex flex-col gap-2">
        <p className="text-sm">Test against a pull request</p>
        <SearchableSelect
          ariaLabel="Test against a pull request"
          value={testing}
          options={openPullRequests.map((item) => ({
            value: item._id,
            label: `${item.facts.repository}#${item.facts.number} ${item.facts.title}`,
          }))}
          onChange={(id) => void test(id)}
          placeholder="Choose a pull request…"
          emptyMessage="No open pull request in Deck."
        />
        {testError ? (
          <p className="text-sm text-muted-foreground">{testError}</p>
        ) : null}
        {result ? <TestResult result={result} /> : null}
      </div>
    </section>
  );
}
