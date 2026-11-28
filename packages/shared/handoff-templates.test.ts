import { describe, expect, it } from "vitest";
import {
  DEFAULT_REVIEW_PROMPT,
  fillReviewPrompt,
  handoffTemplateDefaults,
  handoffTemplatesSchema,
  withReviewPrompt,
} from "./handoff-templates.ts";
import { handoffCapabilitySchema } from "./handoffs.ts";
import { z } from "zod";

const pullRequest = {
  ref: "billing-api#482",
  number: 482,
  title: "Retry failed syncs per user",
  url: "https://github.com/acme/billing-api/pull/482",
  author: "bob",
  branch: "feature/retry",
  base: "main",
  head: "a41c9e2",
  description: "Fixes #476.\n\nRetries each user.",
};

describe("the Review prompt (#983)", () => {
  it("fills the pull request's slots, the repository and the review policy", () => {
    expect(
      fillReviewPrompt(
        "{{pr.ref}} {{pr.title}} by {{pr.author}}\n{{pr.url}}\n{{pr.branch}} → {{pr.base}} at {{pr.head}} ({{pr.number}}) in {{repo.name}}\n{{pr.description}}\n{{review.policy}}",
        {
          pullRequest,
          repoName: "billing-api",
          reviewPolicy: "- You MUST check the migrations.",
        },
      ),
    ).toBe(
      "billing-api#482 Retry failed syncs per user by bob\nhttps://github.com/acme/billing-api/pull/482\nfeature/retry → main at a41c9e2 (482) in billing-api\nFixes #476.\n\nRetries each user.\n- You MUST check the migrations.",
    );
  });

  it("refuses a backlog item's slot in the Review prompt, and a pull request's slot in the others", () => {
    const defaults = handoffTemplateDefaults();
    const review = handoffTemplatesSchema.safeParse({
      ...defaults,
      review: "{{item.title}}",
    });
    expect(review.success).toBe(false);
    expect(review.error?.issues[0]?.message).toContain("item.title");

    const prompt = handoffTemplatesSchema.safeParse({
      ...defaults,
      prompt: "{{pr.title}}",
    });
    expect(prompt.success).toBe(false);
  });

  it("starts from Ajour's default, or the plugin's, and gives templates saved before it the default", () => {
    expect(handoffTemplateDefaults().review).toBe(DEFAULT_REVIEW_PROMPT);
    expect(handoffTemplateDefaults(undefined, "Review {{pr.url}}").review).toBe(
      "Review {{pr.url}}",
    );
    expect(DEFAULT_REVIEW_PROMPT).toContain("add_draft_comment");

    const saved = handoffTemplatesSchema.parse({
      prompt: "{{item.title}}",
      title: "{{item.key}}",
      branch: "",
    });
    expect(withReviewPrompt(saved, "Plugin {{pr.url}}")).toEqual({
      prompt: "{{item.title}}",
      title: "{{item.key}}",
      branch: "",
      review: "Plugin {{pr.url}}",
    });
  });

  it("takes the plugin's reviewPromptTemplate in its manifest, and refuses one with an unknown slot", () => {
    const schema = handoffCapabilitySchema(
      z.object({ secret: z.boolean().optional() }),
    );
    const tools = [
      { id: "claude", label: "Claude Code", iconSvg: "<svg/>", settings: [] },
    ];
    expect(
      schema.parse({ tools, reviewPromptTemplate: "Review {{pr.url}}" })
        ?.reviewPromptTemplate,
    ).toBe("Review {{pr.url}}");
    expect(
      schema.safeParse({ tools, reviewPromptTemplate: "{{item.title}}" })
        .success,
    ).toBe(false);
  });
});
