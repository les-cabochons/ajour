import { z } from "zod";
import { backlogPersonSchema } from "./backlog-comments.ts";

/**
 * An item's activity (#1086): its creation and its state and assignee changes
 * as the tracker records them. Ajour asks the plugin when the backlog peek
 * opens and never stores the answer (ADR 0008). Ajour marks the changes its
 * MCP server made from its own record of those writes, since the tracker
 * names the user who owns the credentials.
 */

/**
 * Declared as `capabilities.connector.activity`. Having the key means the
 * plugin exports `listItemActivity`; later additions add keys here.
 */
export const backlogActivityCapabilitySchema = z.object({});
export type BacklogActivityCapability = z.infer<
  typeof backlogActivityCapabilitySchema
>;

/** The most changes one answer holds. */
export const BACKLOG_ACTIVITY_MAX_CHANGES = 100;

export const backlogActivityKinds = ["created", "state", "assignee"] as const;
export type BacklogActivityKind = (typeof backlogActivityKinds)[number];

export const backlogActivityChangeSchema = z.object({
  /** Unique within the item, such as the tracker's revision or event id. */
  id: z.string().min(1).max(400),
  kind: z.enum(backlogActivityKinds),
  /** ISO 8601: when the tracker recorded it. */
  at: z.string().min(1).max(40),
  /**
   * Who made it, in the id space of comment authors. Absent when the
   * tracker doesn't say. GitHub names a deleted account "ghost".
   */
  actor: backlogPersonSchema.optional(),
  /**
   * A state change's states, or an assignee change's people by display
   * name. Absent means none: no assignee before, or none after.
   */
  from: z.string().max(400).optional(),
  to: z.string().max(400).optional(),
  /**
   * The tracker's id for the write that made it, when it has one, such as an
   * Azure DevOps revision. A settle write's result names the same id, so
   * Ajour can tell its MCP server's writes for certain.
   */
  revision: z.string().min(1).max(100).optional(),
});
export type BacklogActivityChange = z.infer<typeof backlogActivityChangeSchema>;

export const backlogItemActivityRequestSchema = z.object({
  /** The item's `sourceId` in its connection. */
  sourceId: z.string().trim().min(1).max(400),
  /** How many of the newest changes to answer. */
  limit: z.number().int().min(1).max(BACKLOG_ACTIVITY_MAX_CHANGES),
});
export type BacklogItemActivityRequest = z.infer<
  typeof backlogItemActivityRequestSchema
>;

export const backlogItemActivityResultSchema = z.object({
  /**
   * The user, so Ajour can tell their changes, which its MCP server may
   * have made, from other people's.
   */
  viewer: backlogPersonSchema.optional(),
  /** Newest first: at most `limit` of the item's newest changes. */
  changes: z
    .array(backlogActivityChangeSchema)
    .max(BACKLOG_ACTIVITY_MAX_CHANGES),
});
export type BacklogItemActivityResult = z.infer<
  typeof backlogItemActivityResultSchema
>;
