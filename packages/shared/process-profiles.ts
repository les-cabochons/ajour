import { z } from "zod";
import { HANDOFF_SLOTS, unfilledSlotOf } from "./handoff-templates.ts";

/**
 * Process profiles (ADR 0035): how Ajour reads one way of working out of
 * synced backlog items. A backlog plugin ships them as data, declared as
 * `capabilities.connector.processProfiles`, and the user turns them on per
 * connection. Ajour never calls into the plugin to apply one: the web
 * domain's process profile module (`domain/backlog/process-profiles.ts`)
 * reads the rules.
 *
 * Every object is strict, so a misspelt key fails the manifest instead of
 * being dropped.
 */

const trackerValueSchema = z.string().trim().min(1).max(120);
const trackerValuesSchema = z.array(trackerValueSchema).min(1).max(20);

/** Who has an item. "someoneElse" is a person other than the user. */
export const processWithSchema = z.enum([
  "you",
  "agent",
  "someoneElse",
  "nobody",
]);
export type ProcessWith = z.infer<typeof processWithSchema>;

/** How a source state counts towards Spec progress. */
export const processStateBucketSchema = z.enum([
  "notStarted",
  "inProgress",
  "inReview",
  "done",
  "dropped",
]);
export type ProcessStateBucket = z.infer<typeof processStateBucketSchema>;

/**
 * The spec rule: exactly one of an item type, a label, or the top of a tree
 * with children. `showAs` names the spec in the list, such as "Map".
 */
export const processSpecRuleSchema = z
  .object({
    itemTypes: trackerValuesSchema.optional(),
    labels: trackerValuesSchema.optional(),
    treeTop: z.literal(true).optional(),
    showAs: z.string().trim().min(1).max(40).optional(),
  })
  .strict()
  .refine(
    (rule) =>
      [rule.itemTypes, rule.labels, rule.treeTop].filter(
        (part) => part !== undefined,
      ).length === 1,
    "A spec rule names exactly one of itemTypes, labels or treeTop.",
  );
export type ProcessSpecRule = z.infer<typeof processSpecRuleSchema>;

/**
 * Items are a spec's children and subitems an item's children. Either may
 * be narrowed to some item types. Deeper items nest as subitems.
 */
export const processLevelsSchema = z
  .object({
    itemTypes: trackerValuesSchema.optional(),
    subitemTypes: trackerValuesSchema.optional(),
  })
  .strict();

/**
 * One With rule. Every condition given must hold; several values in one
 * condition are alternatives. `done` matches the item's done-ness, from its
 * state bucket or the plugin's state category. No condition matches every
 * item.
 */
export const processWithRuleSchema = z
  .object({
    when: z
      .object({
        labels: trackerValuesSchema.optional(),
        states: trackerValuesSchema.optional(),
        assignee: z.enum(["me", "agent", "someoneElse", "nobody"]).optional(),
        itemTypes: trackerValuesSchema.optional(),
        done: z.boolean().optional(),
      })
      .strict(),
    with: processWithSchema,
  })
  .strict();
export type ProcessWithRule = z.infer<typeof processWithRuleSchema>;

/** What putting an item with agent, you or nobody writes to the tracker. */
export const processWithChangeSchema = z
  .object({
    addLabels: trackerValuesSchema.optional(),
    removeLabels: trackerValuesSchema.optional(),
    state: trackerValueSchema.optional(),
    assignee: z
      .enum(["me", "agent", "unassigned", "unchanged"])
      .default("unchanged"),
  })
  .strict();
export type ProcessWithChange = z.infer<typeof processWithChangeSchema>;

const processCreateAsSchema = z
  .object({
    itemType: trackerValueSchema.optional(),
    labels: trackerValuesSchema.optional(),
  })
  .strict();

const handoffPromptsObjectSchema = z
  .object({
    spec: z.string().trim().min(1).max(2000).optional(),
    item: z.string().trim().min(1).max(2000).optional(),
  })
  .strict();

/**
 * A process's hand off prompts use only the slots and filters a hand off
 * fills (#1088), as an agent task's week link does.
 */
function checkHandoffPrompts(
  prompts: z.infer<typeof handoffPromptsObjectSchema>,
  context: z.RefinementCtx,
) {
  for (const level of ["spec", "item"] as const) {
    const prompt = prompts[level];
    const slot = prompt ? unfilledSlotOf(prompt, HANDOFF_SLOTS) : undefined;
    if (slot !== undefined)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [level],
        message: `The template uses {{${slot}}}, which Ajour does not fill.`,
      });
  }
}

export const processProfileSchema = z
  .object({
    /** Stable across plugin versions: the user's turned-on lists name it. */
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    name: z.string().trim().min(1).max(60),
    description: z.string().trim().min(1).max(240).optional(),
    spec: processSpecRuleSchema,
    levels: processLevelsSchema.optional(),
    /** In order, first match wins. No match means nobody. */
    with: z.array(processWithRuleSchema).max(20).default([]),
    /** Settle's hand-back is the agent change. */
    withChanges: z
      .object({
        agent: processWithChangeSchema,
        you: processWithChangeSchema,
        nobody: processWithChangeSchema,
      })
      .strict()
      .optional(),
    /** Starts the tracker comment that gives Needs you its reason. */
    reasonMarker: z.string().trim().min(1).max(40).optional(),
    /**
     * Source state name → bucket. A state not named falls back to the
     * plugin's state category.
     */
    stateBuckets: z
      .record(trackerValueSchema, processStateBucketSchema)
      .refine(
        (buckets) => Object.keys(buckets).length <= 50,
        "A profile names at most 50 states.",
      )
      .optional(),
    /** The source type and labels an item is created as, per level. */
    createAs: z
      .object({
        spec: processCreateAsSchema.optional(),
        item: processCreateAsSchema.optional(),
        subitem: processCreateAsSchema.optional(),
      })
      .strict()
      .optional(),
    /** The default handoff prompt per level. The user's template wins. */
    handoffPrompts: handoffPromptsObjectSchema
      .superRefine(checkHandoffPrompts)
      .optional(),
  })
  .strict();
export type ProcessProfile = z.infer<typeof processProfileSchema>;
/**
 * A profile as a stored copy reads (#1088): a hand off prompt saved before
 * Ajour checked its slots keeps the copy, and a hand off uses the Item
 * prompt in its place.
 */
export const storedProcessProfileSchema = processProfileSchema.extend({
  handoffPrompts: handoffPromptsObjectSchema.optional(),
});

/** `capabilities.connector.processProfiles`: 1 to 10 profiles, ids unique. */
export const processProfilesCapabilitySchema = z
  .array(processProfileSchema)
  .min(1)
  .max(10)
  .superRefine((profiles, context) => {
    const seen = new Set<string>();
    profiles.forEach((profile, index) => {
      if (seen.has(profile.id)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, "id"],
          message: `Two process profiles use the id ${profile.id}.`,
        });
      }
      seen.add(profile.id);
    });
  });

/**
 * A spec rule as a sync sends it to the plugin (ADR 0036): one of an item
 * type, a label, or the top of a tree with children, without `showAs`.
 */
export const specTreeRuleSchema = z.union([
  z.object({ itemTypes: trackerValuesSchema }).strict(),
  z.object({ labels: trackerValuesSchema }).strict(),
  z.object({ treeTop: z.literal(true) }).strict(),
]);
export type SpecTreeRule = z.infer<typeof specTreeRuleSchema>;

const specTreeRulesSchema = z.array(specTreeRuleSchema).max(50);

/** The most created items a full sync sends: the connection's newest. */
export const SPEC_TREES_CREATED_MAX = 500;

/**
 * The specs whose whole trees a full sync brings into the backlog, from the
 * process profiles the connection turns on (ADR 0036). An item is a spec
 * when any rule of its source project matches it: `projects` gives a source
 * project its own rules, and an empty list there turns spec trees off for
 * it; every other project follows `rules`. `created` names the items an
 * agent created on the connection through Ajour's MCP server (#1091): each
 * is in scope with its tree whatever the rules say, while its project's
 * rules are on, so a spec just created stays before it has an item.
 */
export const backlogSpecTreesSchema = z.object({
  rules: specTreeRulesSchema,
  projects: z
    .record(z.string().trim().min(1).max(240), specTreeRulesSchema)
    .refine(
      (projects) => Object.keys(projects).length <= 200,
      "Spec trees name at most 200 source projects.",
    )
    .optional(),
  created: z
    .array(z.string().trim().min(1).max(400))
    .max(SPEC_TREES_CREATED_MAX)
    .optional(),
});
export type BacklogSpecTrees = z.infer<typeof backlogSpecTreesSchema>;
