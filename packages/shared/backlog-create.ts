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
 * plugin exports `createItem`; later additions, such as Azure DevOps area
 * and iteration paths, add keys here.
 */
export const backlogCreateItemCapabilitySchema = z.object({});
export type BacklogCreateItemCapability = z.infer<
  typeof backlogCreateItemCapabilitySchema
>;

/** The plugin operation that creates an item. */
export const CREATE_ITEM_OPERATION = "createItem";

/**
 * The connection access choice that lets agents create items, off by
 * default. A plugin that creates declares it in its manifest, listing
 * `createItem`; Ajour refuses every create of a plugin that declares none.
 * When it's off, a create is refused, never held: a held change belongs to
 * an item that exists.
 */
export const CREATE_WORK_ITEMS_ACCESS = "createWorkItems";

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
});
export type BacklogCreateItemRequest = z.infer<
  typeof backlogCreateItemRequestSchema
>;

export const backlogCreateItemResultSchema = z.object({
  /** The new item's `sourceId`, as the plugin's sync names it. */
  sourceId: z.string().trim().min(1).max(400),
  /** Its id as the tracker shows it, such as `acme/api#12` or `4123`. */
  externalId: z.string().trim().min(1).max(120).optional(),
  /** Its page in the tracker. */
  url: z.string().url().max(2_000).optional(),
  /**
   * The steps after the create that failed, each a sentence the agent reads,
   * such as the sub-issue link and why. Absent or empty: nothing is missing.
   */
  missing: z.array(z.string().trim().min(1).max(500)).max(10).optional(),
});
export type BacklogCreateItemResult = z.infer<
  typeof backlogCreateItemResultSchema
>;
