import { describe, expect, it } from "vitest";
import {
  DEFAULT_REVIEW_PROMPT,
  fillHandoffTemplates,
  handoffPromptFits,
  handoffTemplatesFor,
  MAX_HANDOFF_PROMPT_CHARS,
  resolveHandoff,
  fillReviewPrompt,
  handoffTemplateDefaults,
  handoffTemplatesSchema,
  withReviewPrompt,
} from "./handoff-templates.ts";
import { handoffCapabilitySchema } from "./handoffs.ts";
import { processProfileSchema } from "./process-profiles.ts";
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

describe("handing off a spec (#1088)", () => {
  const saved = {
    ...handoffTemplateDefaults(),
    prompt: "Do {{item.key}}",
    title: "[{{item.key}}] {{item.title}}",
    branch: "{{item.key|slug}}",
  };
  const spec = {
    item: {
      key: "AJ-1",
      title: "Week grid",
      url: "https://x/1",
      type: "Feature",
    },
    projectName: "",
    repoName: "",
    spec: {
      items: [
        { key: "AJ-2", title: "Lay out the grid", url: "https://x/2" },
        { key: "AJ-3", title: "Drag entries", url: "" },
      ],
    },
  };

  it("uses the Spec set for a spec, each field the user left empty taken from the Item set", () => {
    expect(
      fillHandoffTemplates(
        handoffTemplatesFor(
          { ...saved, spec: { prompt: "Plan {{item.key}}", branch: "" } },
          { level: "spec" },
        ),
        spec,
      ),
    ).toEqual({
      prompt: "Plan AJ-1",
      title: "[AJ-1] Week grid",
      branch: "aj-1",
    });
  });

  it("takes the profile's prompt for a level the user didn't write, and the user's saved one over it", () => {
    const profile = { profilePrompt: "/implement-spec {{item.url}}" };
    expect(
      handoffTemplatesFor(saved, { level: "spec", ...profile }).prompt,
    ).toBe("/implement-spec {{item.url}}");
    expect(
      handoffTemplatesFor(
        { ...saved, spec: { prompt: "Mine {{item.url}}" } },
        { level: "spec", ...profile },
      ).prompt,
    ).toBe("Mine {{item.url}}");
    // Without a spec prompt anywhere, a spec gets the Item set's.
    expect(handoffTemplatesFor(saved, { level: "spec" }).prompt).toBe(
      "Do {{item.key}}",
    );
  });

  it("gives an item the profile's prompt while its Item prompt is still the default", () => {
    const profile = { profilePrompt: "/implement {{item.url}}" };
    expect(
      handoffTemplatesFor(handoffTemplateDefaults(), {
        level: "item",
        ...profile,
      }).prompt,
    ).toBe("/implement {{item.url}}");
    expect(
      handoffTemplatesFor(handoffTemplateDefaults("Plugin {{item.key}}"), {
        level: "item",
        defaultPrompt: "Plugin {{item.key}}",
        ...profile,
      }).prompt,
    ).toBe("/implement {{item.url}}");
    // A prompt the user changed wins.
    expect(
      handoffTemplatesFor(saved, { level: "item", ...profile }).prompt,
    ).toBe("Do {{item.key}}");
  });

  it("lists the spec's open items in order in {{spec.items}}, and nothing for a backlog item", () => {
    const templates = { prompt: "{{spec.items}}", title: "T", branch: "" };
    expect(fillHandoffTemplates(templates, spec).prompt).toBe(
      "1. AJ-2 Lay out the grid https://x/2\n2. AJ-3 Drag entries",
    );
    expect(
      fillHandoffTemplates(templates, { ...spec, spec: undefined }).prompt,
    ).toBe("");
    expect(handoffTemplatesSchema.safeParse(templates).success).toBe(true);
  });

  it("keeps each open item on its one line in {{spec.items}}", () => {
    const templates = { prompt: "{{spec.items}}", title: "T", branch: "" };
    expect(
      fillHandoffTemplates(templates, {
        ...spec,
        spec: {
          items: [
            { key: "AJ\n2", title: "Lay out\r\nthe grid", url: "https://x/2" },
            { key: "AJ-3", title: "Drag\tentries\n", url: "" },
          ],
        },
      }).prompt,
    ).toBe("1. AJ 2 Lay out the grid https://x/2\n2. AJ-3 Drag entries");
  });

  it("uses an Item prompt where the profile's uses a slot Ajour doesn't fill, and says so", () => {
    const resolved = resolveHandoff(saved, {
      level: "spec",
      profilePrompt: "/implement-spec {{item.nope}}",
      context: spec,
    });
    expect(resolved.filled.prompt).toBe("Do AJ-1");
    expect(resolved.notice).toBe(
      "The process's spec prompt uses {{item.nope}}, which Ajour doesn't fill. The Item prompt is used instead.",
    );
    expect(
      handoffTemplatesFor(saved, {
        level: "item",
        profilePrompt: "/implement {{item.key|upper}}",
      }).prompt,
    ).toBe("Do {{item.key}}");
  });

  it("sends every open item that fits the prompt, and refuses a spec whose items don't all fit", () => {
    const templates = {
      ...saved,
      spec: { prompt: "Plan {{item.key}}\n{{spec.items}}" },
    };
    const title = "x".repeat(500);
    const items = Array.from({ length: 2_200 }, (_, n) => ({
      key: `AJ-${n}`,
      title,
      url: "",
    }));
    const fits = resolveHandoff(templates, {
      level: "spec",
      context: { ...spec, spec: { items: items.slice(0, 300) } },
    });
    expect(fits.refusal).toBeUndefined();
    expect(fits.filled.prompt.split("\n")).toHaveLength(301);
    const over = resolveHandoff(templates, {
      level: "spec",
      context: { ...spec, spec: { items } },
    });
    // Each line is "N. AJ-N " and 500 x's: about 2,050 of them fit in 1 MB.
    const fitting = over.filled.prompt.length;
    expect(fitting).toBeGreaterThan(MAX_HANDOFF_PROMPT_CHARS);
    expect(over.refusal).toMatch(
      /^1\d\d of this spec's 2,200 open items don't fit in the prompt, which holds up to 1 MB\. Shorten the Spec prompt template, or split the spec\.$/,
    );
  });

  it("refuses a prompt over the limit with no spec item to blame", () => {
    const long = { ...saved, prompt: "{{item.title}}" };
    const resolved = resolveHandoff(long, {
      level: "item",
      context: {
        ...spec,
        item: { ...spec.item, title: "y".repeat(MAX_HANDOFF_PROMPT_CHARS + 1) },
      },
    });
    expect(resolved.refusal).toBe(
      "The prompt is longer than Ajour can send, which is 1 MB. Shorten the prompt template.",
    );
  });

  it("saves a Spec set with only the fields the user wrote", () => {
    expect(
      handoffTemplatesSchema.safeParse({ ...saved, spec: {} }).success,
    ).toBe(true);
    expect(
      handoffTemplatesSchema.safeParse({
        ...saved,
        spec: { prompt: "{{item.nope}}" },
      }).success,
    ).toBe(false);
    expect(
      handoffTemplatesSchema.safeParse({ ...saved, spec: { review: "x" } })
        .success,
    ).toBe(false);
  });

  it("says a spec's open items go out when any template it sends lists them", () => {
    const sends = (set: Record<string, string>, items = true) =>
      resolveHandoff(
        { ...saved, spec: set },
        {
          level: "spec",
          context: items ? spec : { ...spec, spec: { items: [] } },
        },
      ).sendsSpecItems;
    expect(sends({ prompt: "Plan {{item.key}}" })).toBe(false);
    expect(sends({ prompt: "{{spec.items}}" })).toBe(true);
    // In the title or the branch too, through a filter as well.
    expect(sends({ title: "{{item.title}} {{spec.items}}" })).toBe(true);
    expect(sends({ branch: "{{spec.items|slug}}" })).toBe(true);
    // A spec with no open item sends none.
    expect(sends({ prompt: "{{spec.items}}" }, false)).toBe(false);
    // The process's prompt counts as the user's does.
    expect(
      resolveHandoff(saved, {
        level: "spec",
        profilePrompt: "/implement-spec {{item.url}}\n{{spec.items}}",
        context: spec,
      }).sendsSpecItems,
    ).toBe(true);
  });

  it("measures a Codex prompt as Codex does: the UTF-8 bytes of its JSON line", () => {
    const codex = { pluginId: "agent-handoff", toolId: "codex" };
    const t3 = { pluginId: "agent-handoff", toolId: "t3" };
    // Each quote is one UTF-16 unit but two bytes once JSON-escaped, and
    // each é two bytes of UTF-8: well under 1 MB for the others, over for
    // Codex.
    const templates = { ...saved, prompt: "{{item.title}}" };
    for (const title of ['"'.repeat(600_000), "é".repeat(600_000)]) {
      const context = { ...spec, item: { ...spec.item, title } };
      expect(
        resolveHandoff(templates, { level: "item", context, tool: t3 }).refusal,
      ).toBeUndefined();
      expect(
        resolveHandoff(templates, { level: "item", context, tool: codex })
          .refusal,
      ).toBe(
        "The prompt is longer than Ajour can send, which is 1 MB. Shorten the prompt template.",
      );
    }
    // The count of items that don't fit is Codex's too: each line has 500
    // é's, about 1,000 bytes, so about 1,040 of 1,500 fit.
    const items = Array.from({ length: 1_500 }, (_, n) => ({
      key: `AJ-${n}`,
      title: "é".repeat(500),
      url: "",
    }));
    const specTemplates = { ...saved, spec: { prompt: "{{spec.items}}" } };
    const context = { ...spec, spec: { items } };
    expect(
      resolveHandoff(specTemplates, { level: "spec", context, tool: t3 })
        .refusal,
    ).toBeUndefined();
    const refusal = resolveHandoff(specTemplates, {
      level: "spec",
      context,
      tool: codex,
    }).refusal;
    const over = Number(refusal?.match(/^(\d+) of this spec's 1,500/)?.[1]);
    expect(over).toBeGreaterThan(400);
    expect(over).toBeLessThan(500);
    // What fits is what Codex takes.
    expect(
      handoffPromptFits(
        fillHandoffTemplates(
          { prompt: "{{spec.items}}", title: "", branch: "" },
          { ...spec, spec: { items: items.slice(0, 1_500 - over) } },
        ).prompt,
        codex,
      ),
    ).toBe(true);
    expect(
      handoffPromptFits(
        fillHandoffTemplates(
          { prompt: "{{spec.items}}", title: "", branch: "" },
          { ...spec, spec: { items: items.slice(0, 1_501 - over) } },
        ).prompt,
        codex,
      ),
    ).toBe(false);
  });

  it("keeps the notice under its 500 characters, however long the slot", () => {
    const slot = `item.${"n".repeat(1_900)}`;
    const resolved = resolveHandoff(saved, {
      level: "spec",
      profilePrompt: `{{${slot}}}`,
      context: spec,
    });
    expect(resolved.notice).toBe(
      `The process's spec prompt uses {{${slot.slice(0, 59)}…}}, which Ajour doesn't fill. The Item prompt is used instead.`,
    );
    expect(resolved.notice!.length).toBeLessThanOrEqual(500);
  });
});

describe("a process profile's hand off prompts (#1088)", () => {
  const profile = (handoffPrompts: Record<string, string>) => ({
    id: "feature-pbi-task",
    name: "Feature → PBI → Task",
    spec: { itemTypes: ["Feature"] },
    handoffPrompts,
  });

  it("takes the prompts the shipped plugins send", () => {
    expect(
      processProfileSchema.safeParse(
        profile({
          spec: "/implement-spec {{item.url}}\n{{spec.items}}",
          item: "/implement {{item.url}}",
        }),
      ).success,
    ).toBe(true);
  });

  it("refuses a slot or a filter a hand off doesn't fill", () => {
    const refused = processProfileSchema.safeParse(
      profile({ spec: "{{item.nope}}", item: "{{item.key|upper}}" }),
    );
    expect(refused.success).toBe(false);
    expect(
      refused.error?.issues.map((issue) => [
        issue.path.join("."),
        issue.message,
      ]),
    ).toEqual([
      [
        "handoffPrompts.spec",
        "The template uses {{item.nope}}, which Ajour does not fill.",
      ],
      [
        "handoffPrompts.item",
        "The template uses {{item.key|upper}}, which Ajour does not fill.",
      ],
    ]);
  });
});
