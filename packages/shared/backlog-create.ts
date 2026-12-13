import { z } from "zod";

/**
 * Creating an item in the tracker (#1091, spec #1067): only agents create,
 * through Ajour's MCP server, and the write goes at once (ADR 0034). The
 * plugin creates the item, then makes the steps that follow it, such as
 * GitHub's sub-issue link. A step that fails after the create doesn't undo
 * it: the answer names the new item and what's missing, so the agent never
 * creates a duplicate. A refusal before the create creates nothing.
 */

/**
 * Declared as `capabilities.connector.createItem`. Having the key means the
 * plugin exports `createItem`, gated by one of its `connectionAccess`
 * choices that lists the operation, such as GitHub's Create work items.
 */
export const backlogCreateItemCapabilitySchema = z.object({});
export type BacklogCreateItemCapability = z.infer<
  typeof backlogCreateItemCapabilitySchema
>;

/** The plugin operation that creates an item. */
export const CREATE_ITEM_OPERATION = "createItem";

/** The longest description a create sends, as `edit_work_item` keeps it. */
export const BACKLOG_CREATE_DESCRIPTION_MAX = 10_000;

/** A label or tag name, as its tracker shows it. */
const labelNameSchema = z.string().trim().min(1).max(400);

export const backlogCreateItemRequestSchema = z.object({
  /**
   * Where the item goes, as the plugin names source projects in its sync's
   * `projectName`: a GitHub repository (`owner/repo`), an Azure DevOps
   * project.
   */
  sourceProject: z.string().trim().min(1).max(400),
  /**
   * The tracker's item type, such as an Azure DevOps Feature or a GitHub
   * issue type. Absent: the tracker's default.
   */
  itemType: z.string().trim().min(1).max(120).optional(),
  title: z.string().trim().min(1).max(500),
  /** Markdown, converted by the plugin as `writeDescription` converts it. */
  description: z.string().max(BACKLOG_CREATE_DESCRIPTION_MAX).optional(),
  /** The parent's `sourceId` in the same connection. */
  parentSourceId: z.string().trim().min(1).max(400).optional(),
  /** Every name must exist in the tracker: the plugin never creates labels. */
  labels: z.array(labelNameSchema).max(100).optional(),
  /** A person's id in the plugin's assignee id space. */
  assignee: z.string().trim().min(1).max(400).optional(),
  /** A source state to create it in. Absent: the tracker's first state. */
  state: z.string().trim().min(1).max(120).optional(),
  /**
   * The items that block it, by `sourceId` in the same connection, linked
   * right after the create (#1093). Only sent to a plugin with
   * `connector.blockers.write`. A link that fails is named in `missing`.
   */
  blockedBy: z
    .array(z.string().trim().min(1).max(400))
    .min(1)
    .max(100)
    .optional(),
});
export type BacklogCreateItemRequest = z.infer<
  typeof backlogCreateItemRequestSchema
>;

export const backlogCreateItemResultSchema = z.object({
  /** The new item's `sourceId`, as the plugin's sync names it. */
  sourceId: z.string().trim().min(1).max(400),
  /**
   * Its id as the tracker shows it, such as `acme/api#12` or `4123`, whole:
   * up to 400 characters, as a sync's request takes it to refresh the item.
   * GitHub's `owner/repo#n` can pass 140 characters.
   */
  externalId: z.string().trim().min(1).max(400).optional(),
  /** Its page in the tracker. */
  url: z.string().url().max(2_000).optional(),
  /**
   * The steps after the create that failed, each a sentence the agent reads,
   * such as the sub-issue link and why. Absent or empty: nothing is missing.
   */
  missing: z.array(z.string().trim().min(1).max(500)).max(10).optional(),
  /**
   * With a `parentSourceId`: whether the item is under it, false when the
   * link failed or wasn't confirmed (#1093). Ajour then keeps the item as a
   * tree top. Absent: Ajour takes any `missing` step as the parent link.
   */
  parentLinked: z.boolean().optional(),
});
export type BacklogCreateItemResult = z.infer<
  typeof backlogCreateItemResultSchema
>;
