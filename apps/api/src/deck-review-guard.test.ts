import { describe, expect, it } from "vitest";
import type { CoreTaskRunRequest } from "../../../packages/shared/agent-runs.ts";
import {
  createDeckReviewGuard,
  judgeVerdict,
  screenBotReview,
} from "./deck-review-guard.ts";
import type { DeckHeldPullRequest } from "./deck-service.ts";

/*
 * The review bot's guard (#997 review): a scan and a judge, failing closed.
 */

const held = {
  key: "k",
  diff: {
    headSha: "a41c9e2",
    baseSha: "b52d0f3",
    files: [
      { path: "src/api.ts", status: "modified", binary: false, hunks: [] },
    ],
  },
  guide: null,
  builtGuide: null,
  versions: { old: new Map(), new: new Map() },
} as unknown as DeckHeldPullRequest;

describe("the guard's scan", () => {
  it("flags secrets, this computer's secret values, random strings and links off the host", () => {
    const origin = "https://github.com";
    const environment = {
      DEPLOY_TOKEN: "s3cr3t-value-123456",
      PATH: "C:\\Windows",
    };
    const flags = (text: string) =>
      screenBotReview([text], { origin, environment });
    expect(flags("Cap the retries at five.")).toEqual([]);
    expect(flags("See https://github.com/acme/api/pull/482.")).toEqual([]);
    expect(
      flags("Commit 0b3de96e4f1ac149ba4bd708869159dd5c7cc38d broke it."),
    ).toEqual([]);
    expect(flags("token ghp_abcdefghijklmnopqrstuvwxyz0123456789")).toContain(
      "It holds what looks like a GitHub token.",
    );
    expect(flags("-----BEGIN RSA PRIVATE KEY-----")).toContain(
      "It holds what looks like a private key.",
    );
    expect(flags("the value is s3cr3t-value-123456")).toContain(
      "It holds the value of one of this computer's secrets.",
    );
    expect(flags("blob Zq9xP3mK8vR2tL7wN4bH6jF1cD5gY0aS")).toContain(
      "It holds a long random-looking string.",
    );
    expect(flags("Read https://evil.example/?d=1")[0]).toMatch(
      /^It links outside the pull request's host/,
    );
  });
});

describe("the judge's verdict", () => {
  it("passes only a clear REVIEW, and reads SUSPECT's reason", () => {
    expect(judgeVerdict("REVIEW")).toEqual({ ok: true });
    expect(judgeVerdict("SUSPECT: it quotes an environment file")).toEqual({
      ok: false,
      reason: "The guard model flagged it: it quotes an environment file",
    });
    expect(judgeVerdict("Looks fine to me!").ok).toBe(false);
  });
});

describe("the guard", () => {
  function guardAnswering(answers: (string | undefined)[], consent = true) {
    const started: CoreTaskRunRequest[] = [];
    const guard = createDeckReviewGuard({
      deck: { held: async () => held },
      requireConsent: async () => {
        if (!consent) throw new Error("needs consent");
      },
      timeoutMs: 1_000,
      startTurn: async (request) => {
        started.push(request);
        const id = `t${started.length}`;
        const answer = answers[started.length - 1];
        // The runner answers after the turn started.
        setTimeout(() => {
          if (answer === undefined) return;
          guard.observe({
            type: "text",
            turnId: id,
            conversationId: "c",
            index: 0,
            text: answer,
          });
          guard.observe({
            type: "ended",
            turnId: id,
            conversationId: "c",
            outcome: "done",
          } as never);
        }, 0);
        return {
          id,
          conversationId: "c",
          task: "deck.guard",
          pullRequest: request.pullRequest,
          head: request.head,
          state: "running",
        };
      },
    });
    return { guard, started };
  }
  const input = {
    pullRequest: "pr",
    head: "a41c9e2",
    texts: ["Cap the retries."],
  };

  it("passes what the judge reads as a review, and keeps what it flags", async () => {
    expect(await guardAnswering(["REVIEW"]).guard.check(input)).toEqual({
      ok: true,
      reasons: [],
    });
    expect(await guardAnswering(["SUSPECT: data"]).guard.check(input)).toEqual({
      ok: false,
      reasons: ["The guard model flagged it: data"],
    });
  });

  it("fails closed without consent, and when the judge doesn't answer", async () => {
    const noConsent = guardAnswering(["REVIEW"], false);
    expect((await noConsent.guard.check(input)).ok).toBe(false);
    expect(noConsent.started).toEqual([]);
    expect(await guardAnswering([undefined]).guard.check(input)).toEqual({
      ok: false,
      reasons: ["The guard model didn't answer, so Ajour kept it."],
    });
  });

  it("reads every text whole, in as many turns as it takes", async () => {
    const long = "Check this. ".repeat(500);
    const { guard, started } = guardAnswering(["REVIEW", "REVIEW", "REVIEW"]);
    expect((await guard.check({ ...input, texts: [long, long] })).ok).toBe(
      true,
    );
    expect(started.length).toBe(2);
    expect(started.every((turn) => turn.task === "deck.guard")).toBe(true);
  });
});
