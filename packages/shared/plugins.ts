import { handoffCapabilitySchema } from "./handoffs.ts";
import { z } from "zod";
import { codeHostLabelSchema } from "./code-host.ts";
import {
  allowedTaskSlots,
  listTemplateSlots,
  fillTemplate,
} from "./agent-task-templates.ts";
import { teamCapabilitySchema, teamCreateRequestSchema } from "./team-sync.ts";
import {
  backlogSpecTreesSchema,
  processProfilesCapabilitySchema,
} from "./process-profiles.ts";
import { backlogActivityCapabilitySchema } from "./backlog-activity.ts";
import { backlogCreateItemCapabilitySchema } from "./backlog-create.ts";
import {
  backlogCommentsCapabilitySchema,
  backlogItemCommentFactsSchema,
  backlogPersonSchema,
} from "./backlog-comments.ts";
import { projectDataShapeDefinitionSchema } from "./project-data-shapes.ts";
import {
  projectSourceCapabilitySchema,
  projectSourceSnapshotSchema,
} from "./project-source.ts";
import {
  timeSyncCapabilitySchema,
  timeSyncResultSchema,
  timeSyncUnchangedResultSchema,
} from "./time-sync.ts";
import {
  pluginRuntimeSummarySchema,
  pluginSuspensionSchema,
} from "./plugin-lifecycle.ts";
import {
  pluginAccessActivitySchema,
  pluginAccessViewSchema,
  pluginPendingAccessSchema,
} from "./plugin-access-schemas.ts";

export const PLUGIN_API_VERSION = 4;

/**
 * A backlog plugin's description support. Its sync sends each item's
 * `description`; with `write`, Ajour writes the user's edits back.
 */
export const backlogDescriptionCapabilitySchema = z.object({
  write: z.boolean().optional(),
  /** The longest description the source accepts, measured as the source measures it. */
  maxLength: z.number().int().min(1).max(10_000_000).optional(),
});
export type BacklogDescriptionCapability = z.infer<
  typeof backlogDescriptionCapabilitySchema
>;
/** The longest title Ajour writes to a source: the longest one a sync sends. */
export const BACKLOG_TITLE_MAX_LENGTH = 240;

/**
 * A backlog plugin's title writes: with `write`, its settle write takes a
 * `title`, so an agent's title edit reaches the source (#1094). `maxLength`
 * is the source's limit; Ajour writes at most 240 characters either way.
 */
export const backlogTitleCapabilitySchema = z.object({
  write: z.boolean().optional(),
  maxLength: z.number().int().min(1).max(10_000).optional(),
});
export type BacklogTitleCapability = z.infer<
  typeof backlogTitleCapabilitySchema
>;

/**
 * A label on a synced item: a GitHub label or an Azure DevOps tag. The
 * plugin sends a color, as six hex digits, when its source has one.
 */
export const backlogLabelSchema = codeHostLabelSchema.extend({
  // An Azure DevOps tag can be up to 400 characters.
  name: z.string().trim().min(1).max(400),
});
export type BacklogLabel = z.infer<typeof backlogLabelSchema>;
export const backlogLabelsSchema = z.array(backlogLabelSchema).max(100);

/** The most labels, or blockers, one write adds, or removes. */
export const BACKLOG_WRITE_LIST_MAX = 100;

/**
 * `connector.labels`: each synced item's labels. With `write`, the settle
 * write also takes `addLabels` and `removeLabels`, by name (#1082).
 */
export const backlogLabelsCapabilitySchema = z.object({
  write: z.boolean().optional(),
});

/** Label names a settle write adds or removes: 1 to 100 of them. */
const backlogLabelNamesSchema = z
  .array(backlogLabelSchema.shape.name)
  .min(1)
  .max(BACKLOG_WRITE_LIST_MAX);
export type BacklogLabelsCapability = z.infer<
  typeof backlogLabelsCapabilitySchema
>;

/**
 * `connector.blockers`: each synced item's blocking links (Azure DevOps
 * Predecessor links, GitHub issue dependencies), as the source ids of the
 * items that block it, within the same connection. With `write` (#1093),
 * the settle write also takes `addBlockedBy` and `removeBlockedBy`, and a
 * create takes `blockedBy`.
 */
export const backlogBlockersCapabilitySchema = z.object({
  write: z.boolean().optional(),
});
export type BacklogBlockersCapability = z.infer<
  typeof backlogBlockersCapabilitySchema
>;
/** The items that block an item, by source id. */
export const backlogBlockedBySchema = z
  .array(z.string().trim().min(1).max(400))
  .max(BACKLOG_WRITE_LIST_MAX);

/** Blockers a write adds or removes, by source id: 1 to 100 of them. */
export const backlogBlockerWriteSchema = backlogBlockedBySchema.min(1);

/**
 * `connector.changedSince`: `syncConnection` can list only the items that
 * changed after a time (`syncOptions.changedSince`), for Ajour's quick
 * checks between full syncs. Later options add keys here.
 */
export const backlogChangedSinceCapabilitySchema = z.object({});
export type BacklogChangedSinceCapability = z.infer<
  typeof backlogChangedSinceCapabilitySchema
>;

/**
 * `connector.specTrees`: with `syncOptions.specTrees`, a full sync also
 * returns, as candidates, the whole tree of each spec in scope (ADR 0036).
 * Later options add keys here.
 */
export const backlogSpecTreesCapabilitySchema = z.object({});
export type BacklogSpecTreesCapability = z.infer<
  typeof backlogSpecTreesCapabilitySchema
>;
export const PLUGIN_ARCHIVE_EXTENSION = ".ajour-connector";

export const backlogSourceSchema = z.string().trim().min(1).max(120);
export type BacklogSource = z.infer<typeof backlogSourceSchema>;

export const pluginIdSchema = backlogSourceSchema.regex(
  /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/,
  "Plugin identifiers must use lowercase letters, numbers, dots, underscores, or hyphens.",
);

export function normalizeSourceStatusKey(value: string) {
  return value.trim().toLocaleLowerCase();
}

export const azureDevOpsQueryScopes = [
  "assigned_to_me",
  "project_open_tasks",
] as const;
export type AzureDevOpsQueryScope = (typeof azureDevOpsQueryScopes)[number];

export const jiraQueryScopes = [
  "assigned_to_me",
  "project_open_issues",
] as const;
export type JiraQueryScope = (typeof jiraQueryScopes)[number];

export const backlogTaskIconDisplayModes = [
  "always",
  "fallback",
  "never",
] as const;
export const backlogTaskIconDisplayModeSchema = z.enum(
  backlogTaskIconDisplayModes,
);
export type BacklogTaskIconDisplayMode = z.infer<
  typeof backlogTaskIconDisplayModeSchema
>;
export const DEFAULT_BACKLOG_TASK_ICON_DISPLAY_MODE: BacklogTaskIconDisplayMode =
  "always";

export const pluginFieldValueSchema = z.union([
  z.string().max(4000),
  z.number().finite(),
  z.boolean(),
]);
export type PluginFieldValue = z.infer<typeof pluginFieldValueSchema>;

export const pluginFieldValuesSchema = z.record(
  z.string().min(1).max(120),
  pluginFieldValueSchema,
);
export type PluginFieldValues = z.infer<typeof pluginFieldValuesSchema>;

export const pluginSummaryValueSchema = z.union([
  z.string().max(1000),
  z.number().finite(),
  z.boolean(),
]);
export type PluginSummaryValue = z.infer<typeof pluginSummaryValueSchema>;

export const pluginSummaryValuesSchema = z.record(
  z.string().min(1).max(120),
  pluginSummaryValueSchema,
);
export type PluginSummaryValues = z.infer<typeof pluginSummaryValuesSchema>;

/**
 * `typeOverrides` holds, per item type, the text a type uses instead of some
 * of the connection's text fields (`overrides`). Its value is a JSON text,
 * see `type-overrides.ts`. Connection fields only.
 */
export const pluginFieldTypeSchema = z.enum([
  "text",
  "password",
  "url",
  "select",
  "number",
  "checkbox",
  "typeOverrides",
]);
export type PluginFieldType = z.infer<typeof pluginFieldTypeSchema>;

export const pluginFieldOptionSchema = z.object({
  value: z.string().min(1).max(120),
  label: z.string().min(1).max(120),
});
export type PluginFieldOption = z.infer<typeof pluginFieldOptionSchema>;

/**
 * The capabilities a user turns on and off separately when a plugin declares
 * more than one. Agent tasks and project properties follow the plugin's own
 * switch.
 */
export const switchableCapabilitySchema = z.enum([
  "connector",
  "codeHost",
  "calendar",
  "team",
  "projectSource",
  "timeSync",
  "handoff",
]);
export type SwitchableCapability = z.infer<typeof switchableCapabilitySchema>;

/** How people see each switchable capability, on its switch and in messages. */
export const switchableCapabilityLabels: Record<SwitchableCapability, string> =
  {
    connector: "Backlog items",
    codeHost: "Pull requests",
    calendar: "Calendar events",
    team: "Projects",
    projectSource: "Managed projects",
    timeSync: "Time entries",
    handoff: "Handoffs",
  };

/**
 * Whether the capability's switch starts off: on a new install and after an
 * update that adds it, until the user turns it on. Turning one on checks
 * each connection with it on first. Time entries starts off because it
 * sends the user's time out of Ajour (ADR 0018). Every other switch starts on.
 */
export function capabilityStartsOff(capability: SwitchableCapability) {
  return capability === "timeSync";
}

export const pluginFieldSchema = z.object({
  id: z.string().trim().min(1).max(120),
  label: z.string().trim().min(1).max(120),
  type: pluginFieldTypeSchema,
  placeholder: z.string().trim().max(240).optional(),
  helpText: z.string().trim().max(500).optional(),
  required: z.boolean().default(false),
  secret: z.boolean().default(false),
  defaultValue: pluginFieldValueSchema.optional(),
  options: z.array(pluginFieldOptionSchema).max(50).optional(),
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  step: z.number().finite().optional(),
  /**
   * A `typeOverrides` field's: the ids of the text connection fields an
   * item type can replace, which the form shows as one input each per type.
   */
  overrides: z
    .array(z.string().trim().min(1).max(120))
    .min(1)
    .max(4)
    .optional(),
  /**
   * The capability the field configures. The connection form hides it, and
   * skips its required check, while that capability is off. Absent for a
   * field every capability uses, such as the token.
   */
  capability: switchableCapabilitySchema.optional(),
});
export type PluginField = z.infer<typeof pluginFieldSchema>;

/**
 * Ajour's priority levels. Each plugin maps its source's priority values to
 * these levels on sync, and back to a source value on a settle write. An item
 * without a level has No priority.
 */
export const backlogPriorityLevelSchema = z.enum([
  "urgent",
  "high",
  "medium",
  "low",
]);
export type BacklogPriorityLevel = z.infer<typeof backlogPriorityLevelSchema>;

/**
 * Where Ajour shows an agent task's button on the Commit page, for the week on
 * screen: `commit-week` next to Mark as committed, `submit-week` in place of
 * Submit week.
 */
export const agentTaskPlacementSchema = z.enum(["commit-week", "submit-week"]);
export type AgentTaskPlacement = z.infer<typeof agentTaskPlacementSchema>;

/**
 * A task an agent runs for the plugin, from a prompt file. No plugin code
 * runs. See docs/specs/2026-10-15-ajour-agent-runner-design.md.
 */
export const agentTaskObjectSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  label: z.string().trim().min(1).max(60),
  placement: agentTaskPlacementSchema,
  /** A Markdown file inside the plugin folder, at most 64 KB. */
  prompt: z.string().trim().min(1).max(240),
  estimateMinutes: z.number().int().min(1).max(240),
  /** URL template for the week in the external tool. Must give https. */
  weekLink: z.string().trim().min(1).max(500).optional(),
  settings: z.array(pluginFieldSchema).max(20).default([]),
});

/** Every slot of a task's week link must be one Ajour fills. */
export function checkAgentTaskWeekLink(
  task: { weekLink?: string; settings: readonly { id: string }[] },
  context: z.RefinementCtx,
) {
  if (!task.weekLink) return;
  const allowed = allowedTaskSlots(task.settings.map((field) => field.id));
  for (const slot of listTemplateSlots(task.weekLink)) {
    if (!allowed.has(slot)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["weekLink"],
        message: `The week link uses {{${slot}}}, which Ajour does not fill.`,
      });
    }
  }
  try {
    fillTemplate(
      task.weekLink,
      Object.fromEntries([...allowed].map((slot) => [slot, ""])),
    );
  } catch (error) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["weekLink"],
      message:
        error instanceof Error ? error.message : "Invalid week link template.",
    });
  }
}

export const agentTaskSchema = agentTaskObjectSchema.superRefine(
  checkAgentTaskWeekLink,
);
export type AgentTask = z.infer<typeof agentTaskSchema>;

/**
 * The settings of a plugin's agent tasks, once each. Tasks share a setting
 * by its ID, so the first task that declares an ID gives its field.
 */
export function agentTaskSettingFields(
  tasks: readonly Pick<AgentTask, "settings">[],
): PluginField[] {
  const fields = new Map<string, PluginField>();
  for (const task of tasks) {
    for (const field of task.settings) {
      if (!fields.has(field.id)) fields.set(field.id, field);
    }
  }
  return [...fields.values()];
}

/**
 * Text properties a plugin adds to every project, shown in a section of the
 * project properties card. See
 * docs/specs/2026-10-15-plugin-project-properties-design.md.
 */
export const projectPropertyFieldSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  label: z.string().trim().min(1).max(60),
  /** The Ajour project value shown while the user has typed none. */
  defaultFrom: z.enum(["fullName", "code"]).optional(),
});
export type ProjectPropertyField = z.infer<typeof projectPropertyFieldSchema>;

export const projectPropertiesSchema = z
  .object({
    section: z.string().trim().min(1).max(60),
    fields: z.array(projectPropertyFieldSchema).min(1).max(10),
  })
  .superRefine((capability, context) => {
    const seen = new Set<string>();
    capability.fields.forEach((field, index) => {
      if (seen.has(field.id)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["fields", index, "id"],
          message: `Two project properties use the id ${field.id}.`,
        });
      }
      seen.add(field.id);
    });
  });
export type ProjectPropertiesCapability = z.infer<
  typeof projectPropertiesSchema
>;

/**
 * Text properties a plugin adds to every task, shown in a section of the
 * task editor. A field with `defaultFrom: "name"` holds the task's name in
 * the plugin's tool, such as the Workday task a local task commits as: the
 * editor offers the project's other tasks, and the task list shows an
 * override after the task's name.
 */
export const taskPropertyFieldSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  label: z.string().trim().min(1).max(60),
  /** The Ajour task value shown while the user has picked none. */
  defaultFrom: z.literal("name").optional(),
  /** One or two sentences under the field. */
  helpText: z.string().trim().min(1).max(240).optional(),
});
export type TaskPropertyField = z.infer<typeof taskPropertyFieldSchema>;

export const taskPropertiesSchema = z
  .object({
    section: z.string().trim().min(1).max(60),
    fields: z.array(taskPropertyFieldSchema).min(1).max(10),
  })
  .superRefine((capability, context) => {
    const seen = new Set<string>();
    capability.fields.forEach((field, index) => {
      if (seen.has(field.id)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["fields", index, "id"],
          message: `Two task properties use the id ${field.id}.`,
        });
      }
      seen.add(field.id);
    });
  });
export type TaskPropertiesCapability = z.infer<typeof taskPropertiesSchema>;

/**
 * What a plugin provides. A plugin declares at least one capability, and its
 * connections serve all of them. A backlog plugin without `settle` keeps working:
 * Ajour settles its items locally, with no write. See ADR 0001, ADR 0003 and,
 * for `calendar`, ADR 0005.
 */
export const pluginCapabilitiesObjectSchema = z.object({
  connector: z
    .object({
      settle: z.boolean().optional(),
      /**
       * Assignees: each synced item's assignee, `searchAssignees`, and an
       * assignee on the settle write. See ADR 0017.
       */
      assign: z.boolean().optional(),
      /** Comments on synced items. See ADR 0008. */
      comments: backlogCommentsCapabilitySchema.optional(),
      /** Two-way descriptions. See ADR 0009. */
      description: backlogDescriptionCapabilitySchema.optional(),
      /**
       * Title writes: a `title` on the settle write, which needs `settle`.
       * Titles always sync from the source; without `write`, Ajour writes
       * none.
       */
      title: backlogTitleCapabilitySchema.optional(),
      /**
       * `describeItemTypes`: each item type's icon, its fields, and the
       * fields it would use for a `typeOverrides` field's columns, for the
       * connection form. A read: no access choice gates it.
       */
      itemTypes: z.boolean().optional(),
      /**
       * Labels: each synced item's labels (GitHub labels, Azure DevOps
       * tags). An item without `labels` from such a plugin has none.
       */
      labels: backlogLabelsCapabilitySchema.optional(),
      /**
       * Blocking links: the items that block each synced item, by source
       * id. An item without `blockedBy` from such a plugin keeps the links
       * Ajour has; any other plugin's are dropped.
       */
      blockers: backlogBlockersCapabilitySchema.optional(),
      /**
       * Changed since: `syncConnection` lists only the items changed after
       * `syncOptions.changedSince`, so Ajour can check often between full
       * syncs. Without it, Ajour runs full syncs only.
       */
      changedSince: backlogChangedSinceCapabilitySchema.optional(),
      /**
       * Spec trees: given `syncOptions.specTrees`, a full sync also returns
       * the whole tree of each spec in scope as candidates, at any depth,
       * whoever has its items (ADR 0036). Without it, the user's own items
       * are the sync's scope whatever profiles are on.
       */
      specTrees: backlogSpecTreesCapabilitySchema.optional(),
      /**
       * Process profiles: how to read a way of working out of synced
       * items. Data, never code; the user turns them on per connection.
       * See ADR 0035 and `process-profiles.ts`.
       */
      processProfiles: processProfilesCapabilitySchema.optional(),
      /**
       * `listItemActivity`: an item's creation and its state and assignee
       * changes, for the backlog peek's Activity. Read when it opens and
       * never stored (ADR 0008). A read: no access choice gates it.
       */
      activity: backlogActivityCapabilitySchema.optional(),
      /**
       * `createItem`: creates an item in the tracker for an agent, through
       * Ajour's MCP server (#1091). Ajour runs it only on a connection whose
       * access choice that lists `createItem` is on, such as GitHub's Create
       * work items, and with Read and write agent access. Off, a create is
       * refused, never held: a held change belongs to an item that exists.
       */
      createItem: backlogCreateItemCapabilitySchema.optional(),
    })
    .optional(),
  codeHost: z.object({}).optional(),
  calendar: z.object({}).optional(),
  /** Keeps a team's shared projects in step. See ADR 0006. */
  team: teamCapabilitySchema.optional(),
  /**
   * Brings the user's projects, tasks and budgets from the system that holds
   * them, read only. Plugin API 4 only: see `project-source.ts`.
   */
  projectSource: projectSourceCapabilitySchema.optional(),
  /** Links a backlog item to a coding tool thread. Plugin API 4 only. */
  handoff: handoffCapabilitySchema(pluginFieldSchema),
  /**
   * Keeps the user's time entries in step with another system, both ways,
   * on the projects the same connection manages. Plugin API 4 only, beside
   * `projectSource`: see `time-sync.ts`.
   */
  timeSync: timeSyncCapabilitySchema.optional(),
  agentTask: z
    .object({ tasks: z.array(agentTaskSchema).min(1).max(10) })
    .optional(),
  projectProperties: projectPropertiesSchema.optional(),
  taskProperties: taskPropertiesSchema.optional(),
});

export const pluginCapabilitiesSchema = pluginCapabilitiesObjectSchema.refine(
  (capabilities) =>
    capabilities.handoff !== undefined ||
    capabilities.connector !== undefined ||
    capabilities.codeHost !== undefined ||
    capabilities.calendar !== undefined ||
    capabilities.team !== undefined ||
    capabilities.agentTask !== undefined ||
    capabilities.projectProperties !== undefined ||
    capabilities.taskProperties !== undefined,
  "A plugin must declare at least one capability: connector, codeHost, calendar, team, agentTask, projectProperties or taskProperties.",
);
export type PluginCapabilities = z.infer<typeof pluginCapabilitiesSchema>;

export function pluginHasBacklog(manifest: {
  capabilities: PluginCapabilities;
}) {
  return manifest.capabilities.connector !== undefined;
}

export function pluginHasCodeHost(manifest: {
  capabilities: PluginCapabilities;
}) {
  return manifest.capabilities.codeHost !== undefined;
}

export function pluginHasCalendar(manifest: {
  capabilities: PluginCapabilities;
}) {
  return manifest.capabilities.calendar !== undefined;
}

export function pluginHasTeam(manifest: { capabilities: PluginCapabilities }) {
  return manifest.capabilities.team !== undefined;
}

export function pluginHasProjectSource(manifest: {
  capabilities: PluginCapabilities;
}) {
  return manifest.capabilities.projectSource !== undefined;
}

export function pluginHasTimeSync(manifest: {
  capabilities: PluginCapabilities;
}) {
  return manifest.capabilities.timeSync !== undefined;
}

export function pluginHasAgentTasks(manifest: {
  capabilities: PluginCapabilities;
}) {
  return manifest.capabilities.agentTask !== undefined;
}

export function pluginHasProjectProperties(manifest: {
  capabilities: PluginCapabilities;
}) {
  return manifest.capabilities.projectProperties !== undefined;
}

export function pluginHasTaskProperties(manifest: {
  capabilities: PluginCapabilities;
}) {
  return manifest.capabilities.taskProperties !== undefined;
}

export function pluginHasCapability(
  manifest: { capabilities: PluginCapabilities },
  capability: SwitchableCapability,
) {
  return manifest.capabilities[capability] !== undefined;
}

/** The switchable capabilities the plugin declares, in switch order. */
export function pluginSwitchableCapabilities(manifest: {
  capabilities: PluginCapabilities;
}): SwitchableCapability[] {
  return switchableCapabilitySchema.options.filter((capability) =>
    pluginHasCapability(manifest, capability),
  );
}

/** The plugin declares more than one, so each gets its own switch. */
export function pluginHasSwitchableCapabilities(manifest: {
  capabilities: PluginCapabilities;
}) {
  return pluginSwitchableCapabilities(manifest).length > 1;
}

/**
 * Whether the plugin runs code: it syncs items, serves pull requests, reads
 * a calendar or syncs a team's projects.
 */
export function pluginRunsCode(manifest: { capabilities: PluginCapabilities }) {
  return pluginSwitchableCapabilities(manifest).length > 0;
}

/**
 * The manifest fields, before the cross-field rules. The overview and the API
 * 4 manifest (`plugin-api-4.ts`) extend it.
 */
export const pluginManifestObjectSchema = z.object({
  id: pluginIdSchema,
  version: z
    .string()
    .trim()
    .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
  apiVersion: z.number().int().positive(),
  displayName: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  iconSvg: z.string().min(1).max(20000),
  /** Absent for a plugin that only declares agent tasks: it runs no code. */
  entrypoint: z.string().trim().min(1).max(240).optional(),
  connectionFields: z.array(pluginFieldSchema).max(50).default([]),
  capabilities: pluginCapabilitiesSchema,
});

export const pluginManifestSchema = pluginManifestObjectSchema.superRefine(
  (manifest, context) => {
    for (const capability of [
      "projectSource",
      "timeSync",
      "handoff",
    ] as const) {
      if (manifest.capabilities[capability] !== undefined) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["capabilities", capability],
          message: `The ${capability} capability needs plugin API 4.`,
        });
      }
    }
    if (!pluginRunsCode(manifest)) return;
    if (!manifest.entrypoint) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["entrypoint"],
        message:
          "A backlog, code host, calendar or team plugin needs an entrypoint.",
      });
    }
    if (manifest.connectionFields.length === 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["connectionFields"],
        message:
          "A backlog, code host, calendar or team plugin needs connection fields.",
      });
    }
  },
);
export type PluginManifest = z.infer<typeof pluginManifestSchema>;

/**
 * What connected agents may do with a connection's items (map #234, spec
 * #301, spec #1067): None, the default, Read, or Read and write. Read covers
 * comments; Read and write also covers every write an agent makes to the
 * tracker: comments, descriptions, and the state, priority and title of its
 * items. Agents' models run at their provider, so what they read leaves the
 * machine (ADR 0004). Ajour owns the setting: a plugin cannot declare it or
 * set its default.
 */
export const agentAccessSchema = z.enum(["none", "read", "readWrite"]);
export type AgentAccess = z.infer<typeof agentAccessSchema>;

export const AGENT_ACCESS_FIELD_ID = "agentAccess";

const agentAccessField: PluginField = {
  id: AGENT_ACCESS_FIELD_ID,
  label: "Agent access",
  type: "select",
  helpText:
    "What connected agents may do with this connection's items: read comments, or also write comments, descriptions, state, priority and titles. What an agent reads goes to its model provider.",
  required: true,
  secret: false,
  defaultValue: "none",
  options: [
    { value: "none", label: "None" },
    { value: "read", label: "Read" },
    { value: "readWrite", label: "Read and write" },
  ],
  capability: "connector",
};

/**
 * Whether the plugin's connections get Agent access: a plugin with comments,
 * or one that writes to its tracker (descriptions, settle writes of state
 * and priority, titles, or creates), which agents can do only with Read and
 * write.
 */
export function pluginOffersAgentAccess(
  plugin: Pick<PluginManifest, "capabilities">,
) {
  const connector = plugin.capabilities.connector;
  return Boolean(
    connector?.comments ||
    connector?.description?.write ||
    connector?.settle ||
    connector?.title?.write ||
    connector?.createItem,
  );
}

/**
 * Whether the user may edit a synced description whose conversion to Markdown
 * lost something (ADR 0009): off by default, and every save then names what
 * will be lost and asks first. Ajour owns the setting, as it does agent access.
 */
export const ALLOW_LOSSY_FIELD_ID = "allowLossyConversion";

const allowLossyField: PluginField = {
  id: ALLOW_LOSSY_FIELD_ID,
  label: "Allow lossy conversion",
  type: "checkbox",
  helpText:
    "Lets you edit descriptions with formatting Markdown cannot hold, such as text colour. Saving one names what will be lost and asks first.",
  required: false,
  secret: false,
  defaultValue: false,
  capability: "connector",
};

/**
 * Whether the time sync sends each entry's note as the other system's
 * description, and takes descriptions written there as notes (#1101, ADR
 * 0040): only for a plugin whose `timeSync` declares `notes`. Off by
 * default, so a note leaves Ajour only when the user decides. Ajour owns
 * the setting, as it does Allow lossy conversion.
 */
export const SEND_NOTES_FIELD_ID = "sendNotes";

const sendNotesField: PluginField = {
  id: SEND_NOTES_FIELD_ID,
  label: "Send notes",
  type: "checkbox",
  helpText:
    "Send each entry's note there as its description, and take descriptions written there as notes.",
  required: false,
  secret: false,
  defaultValue: false,
  capability: "timeSync",
};

/** Whether the plugin's time sync syncs notes, so its connections get Send notes. */
export function pluginSyncsNotes(plugin: Pick<PluginManifest, "capabilities">) {
  return plugin.capabilities.timeSync?.notes === true;
}

/**
 * Whether the user marked the connection on-premises, so Ajour's broker may
 * send its requests to an http:// or private address: only for a plugin API
 * 4 plugin whose manifest allows it (`network.baseAddress.allowOnPremises`).
 * Ajour owns the setting, and its form shows it after the address (#647).
 */
export const ON_PREMISES_FIELD_ID = "onPremises";

const onPremisesField: PluginField = {
  id: ON_PREMISES_FIELD_ID,
  label: "On-premises",
  type: "checkbox",
  helpText:
    "Lets this connection reach a server on this computer or your own network, and use an http:// address.",
  required: false,
  secret: false,
  defaultValue: false,
};

/**
 * What Ajour reads of a plugin API 4 manifest's `network` outside the API:
 * the field that holds the connection's address, and whether a connection
 * may be marked on-premises. `plugin-api-4.ts` has the whole schema.
 */
export const pluginNetworkSummarySchema = z.object({
  baseAddress: z
    .object({
      field: z.string().min(1).max(120),
      allowOnPremises: z.boolean().optional(),
    })
    .optional(),
});
export type PluginNetworkSummary = z.infer<typeof pluginNetworkSummarySchema>;

/** Whether a connection of the plugin may be marked on-premises. */
export function pluginAllowsOnPremises(plugin: {
  network?: PluginNetworkSummary;
}) {
  return plugin.network?.baseAddress?.allowOnPremises === true;
}

/** The connection fields Ajour owns, which a plugin cannot declare. */
export const AJOUR_CONNECTION_FIELD_IDS: ReadonlySet<string> = new Set([
  AGENT_ACCESS_FIELD_ID,
  ALLOW_LOSSY_FIELD_ID,
  ON_PREMISES_FIELD_ID,
  SEND_NOTES_FIELD_ID,
]);

/**
 * The connection form's fields: the plugin's own, with On-premises right
 * after the address field when the manifest allows it, then the ones Ajour
 * adds for what the plugin provides. A plugin field with an id Ajour owns is
 * dropped.
 */
export function pluginConnectionFormFields(
  plugin: Pick<PluginManifest, "connectionFields" | "capabilities"> & {
    network?: PluginNetworkSummary;
  },
): PluginField[] {
  const fields = plugin.connectionFields.filter(
    (field) => !AJOUR_CONNECTION_FIELD_IDS.has(field.id),
  );
  if (pluginAllowsOnPremises(plugin)) {
    const address = fields.findIndex(
      (field) => field.id === plugin.network?.baseAddress?.field,
    );
    // The API 4 manifest names a declared field; after the plugin's own
    // fields otherwise.
    fields.splice(
      address === -1 ? fields.length : address + 1,
      0,
      onPremisesField,
    );
  }
  return [
    ...fields,
    ...(pluginOffersAgentAccess(plugin) ? [agentAccessField] : []),
    ...(plugin.capabilities.connector?.description?.write
      ? [allowLossyField]
      : []),
    ...(pluginSyncsNotes(plugin) ? [sendNotesField] : []),
  ];
}

/** Whether the user allowed editing descriptions whose conversion lost something. */
export function connectionAllowsLossyConversion(
  connection: Pick<PluginConnectionSummary, "allowLossyConversion">,
) {
  return connection.allowLossyConversion === true;
}

/**
 * Whether the user turned Send notes on. The time sync reads it only for a
 * plugin that syncs notes, while Time entries is on.
 */
export function connectionSendsNotes(
  connection: Pick<PluginConnectionSummary, "sendNotes">,
) {
  return connection.sendNotes === true;
}

/**
 * What the overview says about one entry of the vault, never its value.
 * `unreadable` is an entry that can't be decrypted on this computer.
 */
export const secretEntrySummarySchema = z.object({
  state: z.enum(["saved", "unreadable"]),
  setAt: z.number().int().nonnegative().optional(),
  lastUsedAt: z.number().int().positive().optional(),
  /** The user's reminder date, in epoch milliseconds. Ajour keeps using the secret after it. */
  expiresAt: z.number().int().positive().optional(),
});
export type SecretEntrySummary = z.infer<typeof secretEntrySummarySchema>;

/**
 * A saved secret field. `rejected` is one the service refused with a 401: the
 * connection is paused until the secret is replaced.
 */
export const secretFieldSummarySchema = z.object({
  id: z.string().min(1).max(120),
  state: z.enum(["saved", "unreadable", "rejected"]),
  setAt: z.number().int().nonnegative().optional(),
  lastUsedAt: z.number().int().positive().optional(),
  expiresAt: z.number().int().positive().optional(),
});
export type SecretFieldSummary = z.infer<typeof secretFieldSummarySchema>;

/** Why a connection's operations are refused because of its secrets. */
export const connectionPauseReasons = [
  "vault_unavailable",
  "secret_unreadable",
  "not_in_vault",
  /** The service answered 401 to the saved secret. */
  "secret_rejected",
  /** The user removed a secret the connection needs. */
  "secret_removed",
] as const;
export type ConnectionPauseReason = (typeof connectionPauseReasons)[number];

export const pluginConnectionSummarySchema = z.object({
  id: z.string().min(1).max(120),
  pluginId: backlogSourceSchema,
  label: z.string().min(1).max(120),
  tenantLabel: z.string().min(1).max(120),
  autoSync: z.boolean(),
  autoSyncIntervalMinutes: z.number().int().min(1).max(1440),
  /** Pull requests sync on the interval. Absent until the connection saves it. */
  pullRequestAutoSync: z.boolean().optional(),
  /** Absent means None. See `connectionAgentAccess`. */
  agentAccess: agentAccessSchema.optional(),
  /** Absent means off. See `connectionAllowsLossyConversion`. */
  allowLossyConversion: z.boolean().optional(),
  /** Absent means off. See `connectionSendsNotes`. */
  sendNotes: z.boolean().optional(),
  /**
   * The access choices that are on, those always on included. Absent when
   * the plugin has none.
   */
  access: z.array(z.string().min(1).max(40)).max(20).optional(),
  connectedAt: z.number().int().positive(),
  lastSyncAt: z.number().int().positive().optional(),
  /**
   * Backlog-only freshness: the last backlog sync or changed-since check
   * that succeeded. Other capabilities cannot advance it.
   */
  backlogLastSyncAt: z.number().int().positive().optional(),
  /**
   * The last full backlog sync that succeeded. Changed-since checks leave
   * it, so the connection's interval still brings a full sync.
   */
  backlogLastFullSyncAt: z.number().int().positive().optional(),
  /**
   * The tracker's time at the start of the last full backlog sync, read from
   * the `Date` of its answers (#1073). A changed-since check asks from it,
   * less an overlap. Absent when the tracker's answers carried no time, or
   * its clock differed from this one by more than the overlap: the
   * connection then gets full syncs only.
   */
  backlogTrackerWatermark: z.number().int().positive().optional(),
  /**
   * When the connection's requests last met a rate-limit answer (see the
   * API's `isRateLimitAnswer`). The connection keeps to its interval until a
   * full sync succeeds without one, which clears it.
   */
  backlogRateLimitedAt: z.number().int().positive().optional(),
  /**
   * When the rate limit said the service takes requests again: its
   * `Retry-After`, or GitHub's `X-RateLimit-Reset`. No sync runs before it.
   * A full sync that clears the rate limit clears it.
   */
  backlogRetryAfterAt: z.number().int().positive().optional(),
  /**
   * The user's own account as an assignee, from the last full backlog sync
   * whose plugin sent `viewerAssignee`, for process profiles' `assignee: me`.
   */
  backlogViewerAssignee: backlogPersonSchema.optional(),
  backlogLastErrorAt: z.number().int().positive().optional(),
  /**
   * The backlog syncs and checks that failed in a row, until one succeeds.
   * The scheduler waits longer after each (1, 2, 4, 8 minutes, up to the
   * interval).
   */
  backlogFailureCount: z.number().int().positive().optional(),
  backlogLastErrorTrigger: z.enum(["manual", "auto"]).optional(),
  backlogLastError: z.string().max(1000).optional(),
  lastError: z.string().max(1000).optional(),
  /** When the sync that set `lastError` failed. */
  lastErrorAt: z.number().int().positive().optional(),
  pendingImportCount: z.number().int().nonnegative(),
  selectedImportCount: z.number().int().nonnegative(),
  configSummary: pluginSummaryValuesSchema,
  editableValues: pluginFieldValuesSchema,
  /**
   * The secret fields the vault holds for the connection, never a value.
   * A declared secret field that isn't listed is not set.
   */
  secretFields: z.array(secretFieldSummarySchema).optional(),
  /**
   * The connection's settings, kept whole in the vault while its plugin's
   * package is missing, because nothing says which of them are secret.
   */
  sealedConfig: secretEntrySummarySchema.optional(),
  /** Why the connection's operations are refused for now, when they are. */
  paused: z
    .object({
      reason: z.enum(connectionPauseReasons),
      message: z.string().max(1000),
    })
    .optional(),
});
export type PluginConnectionSummary = z.infer<
  typeof pluginConnectionSummarySchema
>;

/**
 * Whether the vault can keep secrets on this computer: `unavailable` when
 * it can't encrypt, with the reason, and `unreadable` when the key that
 * encrypted it is gone, as after a restore on another computer.
 */
export const vaultStatusSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("available") }),
  z.object({
    state: z.literal("unavailable"),
    reason: z.string().max(1000),
  }),
  z.object({
    state: z.literal("unreadable"),
    /** Tells a key that is gone from a file that was damaged. */
    reason: z.string().max(1000).optional(),
  }),
]);
export type VaultStatusSummary = z.infer<typeof vaultStatusSchema>;

/**
 * Whether this computer can run plugins in their sandbox. While it can't,
 * no plugin runs, and `reason` says why, such as Ajour started with
 * `--no-sandbox`. There is no override. Absent where plugins don't run in a
 * sandbox yet: release builds until the cut-over (#403) and the standalone
 * API.
 */
export const pluginSandboxStatusSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("on") }),
  z.object({ state: z.literal("off"), reason: z.string().max(1000) }),
]);
export type PluginSandboxStatus = z.infer<typeof pluginSandboxStatusSchema>;

/**
 * A plugin as the overview reports it. Saved connections can outlive their
 * plugin (uninstalled, or rejected for another plugin API version), so the API
 * fills the gap with a placeholder, and `unavailableReason` tells the user
 * why. An unavailable plugin is the one with `unavailableReason`; an absent
 * entrypoint only means the plugin runs no code. Plugin packages still go
 * through the strict manifest schema. An API 4 package admitted in a
 * development build may declare only a project data shape, so the overview
 * reads its capabilities without the at-least-one rule.
 */
/** A plugin source key's fingerprint: 16 hex characters in groups of four. */
export const pluginKeyFingerprintSchema = z
  .string()
  .regex(/^[0-9a-f]{4}(?: [0-9a-f]{4}){3}$/);

/**
 * Where an installed plugin came from, as Ajour recorded it at install. A
 * plugin is signed only when it came from a plugin source whose `ajour.json`
 * signature verified; a file install, a development folder and a plugin
 * installed before Ajour kept origins are unsigned.
 */
export const pluginOriginSchema = z.object({
  kind: z.enum(["source", "file"]),
  signed: z.boolean(),
  sourceUrl: z.string().url().max(500).optional(),
  sourceName: z.string().trim().min(1).max(80).optional(),
  official: z.boolean().optional(),
  keyFingerprint: pluginKeyFingerprintSchema.optional(),
  commit: z
    .string()
    .regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/)
    .optional(),
  installedAt: z.string().datetime(),
});
export type PluginOrigin = z.infer<typeof pluginOriginSchema>;

/** Whether the plugin came from a plugin source whose signature verified. */
export function isSignedPlugin(plugin: { origin?: PluginOrigin }) {
  return plugin.origin?.signed === true;
}

const pluginOverviewItemSchema = pluginManifestObjectSchema.extend({
  capabilities: pluginCapabilitiesObjectSchema.extend({
    projectDataShape: projectDataShapeDefinitionSchema.optional(),
  }),
  entrypoint: z.string().trim().max(240).optional(),
  unavailableReason: z.string().max(1000).optional(),
  /** Absent for a plugin with no recorded origin, which counts as unsigned. */
  origin: pluginOriginSchema.optional(),
  /** A plugin API 4 plugin's network, as far as its connection form needs it. */
  network: pluginNetworkSummarySchema.optional(),
});
export type PluginOverviewItem = z.infer<typeof pluginOverviewItemSchema>;

/**
 * A choice each connection of a plugin makes about what it may do, such as
 * Azure DevOps's "Edit work items", with the token scope it needs and the
 * plugin operations it unlocks. See `connection-access.ts`.
 */
export const connectionAccessChoiceSummarySchema = z.object({
  id: z.string().min(1).max(40),
  label: z.string().min(1).max(80),
  description: z.string().max(300).optional(),
  tokenScope: z.string().max(200).optional(),
  always: z.boolean(),
  operations: z.array(z.string().min(1).max(63)).max(50),
});
export type ConnectionAccessChoiceSummary = z.infer<
  typeof connectionAccessChoiceSummarySchema
>;

export const pluginOverviewGroupSchema = z.object({
  plugin: pluginOverviewItemSchema,
  enabled: z.boolean(),
  /** The access choices of its connections. Absent when it has none. */
  connectionAccess: z.array(connectionAccessChoiceSummarySchema).optional(),
  /** Declared capabilities the user turned off. `enabled` still gates all. */
  inactiveCapabilities: z.array(switchableCapabilitySchema).optional(),
  /**
   * The handoff tools the user turned on on this device, in manifest order
   * (#760). Set for a plugin with handoff tools; absent, as from an older
   * API, every tool reads as off.
   */
  enabledHandoffTools: z.array(z.string().min(1).max(80)).max(50).optional(),
  connections: z.array(pluginConnectionSummarySchema),
  /**
   * What the installed plugin reaches, for the Access section. Absent for a
   * plugin that isn't installed or can't run.
   */
  access: pluginAccessViewSchema.optional(),
  /**
   * Set when an update added access the user hasn't allowed. The plugin is
   * off until they allow it, and this lists only what is new.
   */
  pendingAccess: pluginPendingAccessSchema.optional(),
  processGate: z
    .object({
      required: z.boolean(),
      accepted: z.boolean(),
      packageKey: z.string(),
      reason: z
        .enum([
          "unsigned_processes_off",
          "process_acceptance_required",
          "package_unverified",
        ])
        .optional(),
    })
    .optional(),
  /** What the broker recorded for the plugin's requests. */
  accessActivity: pluginAccessActivitySchema.optional(),
  /**
   * The plugin's package is not installed: saved connections or secrets
   * outlived it, and `plugin` is a stand-in. Absent when it is installed,
   * even when it can't run.
   */
  missing: z.boolean().optional(),
  /** The secrets of the plugin's agent task settings the vault holds. */
  agentTaskSecretFields: z.array(secretFieldSummarySchema).optional(),
  /** The agent task settings kept whole in the vault while the package is missing. */
  agentTaskSealedConfig: secretEntrySummarySchema.optional(),
  /**
   * How a plugin API 4 renderer starts and its memory ceiling: the
   * manifest's and the user's. Absent for other plugins.
   */
  runtime: pluginRuntimeSummarySchema.optional(),
  /**
   * The plugin kept stopping, so its calls fail at once: "This plugin keeps
   * stopping", until Turn back on or a restart of Ajour.
   */
  suspended: pluginSuspensionSchema.optional(),
});
export type PluginOverviewGroup = z.infer<typeof pluginOverviewGroupSchema>;

/**
 * Whether the connection syncs pull requests on its interval. For backlog
 * items, auto sync means importing straight to the backlog, so pull requests
 * have their own setting. A connection saved before it existed keeps following
 * auto sync, which is what auto sync meant for its pull requests then.
 */
export function syncsPullRequestsAutomatically(
  connection: Pick<PluginConnectionSummary, "autoSync" | "pullRequestAutoSync">,
) {
  return connection.pullRequestAutoSync ?? connection.autoSync;
}

/** Whether the access level lets agents read, or read and post, comments. */
export function agentAccessAllows(
  access: AgentAccess,
  need: "read" | "readWrite",
) {
  return need === "read" ? access !== "none" : access === "readWrite";
}

/** What agents may do with the connection's comments. None until the user allows more. */
export function connectionAgentAccess(
  connection: Pick<PluginConnectionSummary, "agentAccess">,
): AgentAccess {
  return connection.agentAccess ?? "none";
}

/** Whether the plugin declares the capability and the user left it on. */
export function isCapabilitySwitchedOn(
  group: {
    plugin: { capabilities: PluginCapabilities };
    inactiveCapabilities?: readonly SwitchableCapability[];
  },
  capability: SwitchableCapability,
) {
  return (
    pluginHasCapability(group.plugin, capability) &&
    !group.inactiveCapabilities?.includes(capability)
  );
}

/** Whether the capability can run: its plugin is on and so is the capability. */
export function isCapabilityActive(
  group: Pick<
    PluginOverviewGroup,
    "plugin" | "enabled" | "inactiveCapabilities"
  >,
  capability: SwitchableCapability,
) {
  return group.enabled && isCapabilitySwitchedOn(group, capability);
}

export const pluginsOverviewSchema = z.object({
  pluginsEnabled: z.boolean(),
  /**
   * False when the user deactivated every unsigned plugin. An overview cached
   * before the switch existed reads as true.
   */
  unsignedPluginsEnabled: z.boolean().default(true),
  unsignedPluginProcessesEnabled: z.boolean().optional(),
  plugins: z.array(pluginOverviewItemSchema),
  connectionGroups: z.array(pluginOverviewGroupSchema),
  totalPendingImportCount: z.number().int().nonnegative(),
  totalSelectedImportCount: z.number().int().nonnegative(),
  /** Absent from an API older than the vault. */
  vault: vaultStatusSchema.optional(),
  /** See `pluginSandboxStatusSchema`. While it is off, every group is off too. */
  sandbox: pluginSandboxStatusSchema.optional(),
});
export type PluginsOverview = z.infer<typeof pluginsOverviewSchema>;

export const pluginSystemActivationUpdateSchema = z.object({
  enabled: z.boolean(),
});

/** Lets unsigned plugins run, or deactivates all of them. */
export const unsignedPluginsActivationUpdateSchema = z.object({
  enabled: z.boolean(),
});

/** Turns the plugin on or off, or only one of its capabilities. */
export const pluginActivationUpdateSchema = z.object({
  enabled: z.boolean(),
  capability: switchableCapabilitySchema.optional(),
  /**
   * The version whose access the user reviewed. Turning the plugin on is
   * refused when another is installed now.
   */
  version: z.string().trim().min(1).max(200).optional(),
});
export type PluginActivationUpdate = z.infer<
  typeof pluginActivationUpdateSchema
>;

export const pluginInstallResponseSchema = z.object({
  // The overview's reading of a manifest: a package that declares only a
  // project data shape, such as workday-project-data, is installable.
  plugin: pluginOverviewItemSchema,
  replaced: z.boolean(),
  overview: pluginsOverviewSchema,
});
export type PluginInstallResponse = z.infer<typeof pluginInstallResponseSchema>;

export const pluginUninstallResponseSchema = z.object({
  pluginId: pluginIdSchema,
  overview: pluginsOverviewSchema,
});
export type PluginUninstallResponse = z.infer<
  typeof pluginUninstallResponseSchema
>;

export const backlogSourceStatusInputSchema = z.object({
  source: backlogSourceSchema,
  connectionId: z.string().trim().min(1).max(120),
  connectionLabel: z.string().trim().min(1).max(120),
  tenantLabel: z.string().trim().min(1).max(120),
  label: z.string().trim().min(1).max(120),
});
export type BacklogSourceStatusInput = z.infer<
  typeof backlogSourceStatusInputSchema
>;

export const backlogSourceStatusSchema = backlogSourceStatusInputSchema.extend({
  key: z.string().trim().min(1).max(160),
  lastSeenAt: z.number().int().positive(),
});
export type BacklogSourceStatus = z.infer<typeof backlogSourceStatusSchema>;

export const backlogSourceStatusListResponseSchema = z.object({
  items: z.array(backlogSourceStatusSchema),
});
export type BacklogSourceStatusListResponse = z.infer<
  typeof backlogSourceStatusListResponseSchema
>;

export const backlogSourceStatusUpsertRequestSchema = z.object({
  items: z.array(backlogSourceStatusInputSchema).min(1).max(200),
});
export type BacklogSourceStatusUpsertRequest = z.infer<
  typeof backlogSourceStatusUpsertRequestSchema
>;

export const backlogSourceStatusUpsertResponseSchema =
  backlogSourceStatusListResponseSchema;
export type BacklogSourceStatusUpsertResponse = z.infer<
  typeof backlogSourceStatusUpsertResponseSchema
>;

export const backlogEstimateFieldKeySchema = z.enum([
  "originalEstimateHours",
  "remainingEstimateHours",
  "completedEstimateHours",
]);
export type BacklogEstimateFieldKey = z.infer<
  typeof backlogEstimateFieldKeySchema
>;

export const backlogSyncEstimateFieldStateSchema = z.object({
  baselineValue: z.number().finite().nonnegative().optional(),
  remoteValue: z.number().finite().nonnegative().optional(),
  resolution: z.enum(["keep_local"]).optional(),
});
export type BacklogSyncEstimateFieldState = z.infer<
  typeof backlogSyncEstimateFieldStateSchema
>;

export const backlogSyncEstimateStateSchema = z.object({
  originalEstimateHours: backlogSyncEstimateFieldStateSchema.optional(),
  remainingEstimateHours: backlogSyncEstimateFieldStateSchema.optional(),
  completedEstimateHours: backlogSyncEstimateFieldStateSchema.optional(),
});
export type BacklogSyncEstimateState = z.infer<
  typeof backlogSyncEstimateStateSchema
>;

export const backlogSyncWorkItemSchema = z.object({
  localWorkItemId: z.string().trim().min(1).max(200),
  sourceId: z.string().trim().min(1).max(400),
  originalEstimateHours: z.number().finite().nonnegative().optional(),
  remainingEstimateHours: z.number().finite().nonnegative().optional(),
  completedEstimateHours: z.number().finite().nonnegative().optional(),
  estimateSync: backlogSyncEstimateStateSchema.optional(),
  /**
   * Set on settled items: report the comments posted after this time
   * (ISO 8601) as `commentFacts`. See ADR 0008.
   */
  commentsSince: z.string().min(1).max(40).optional(),
});
export type BacklogSyncWorkItem = z.infer<typeof backlogSyncWorkItemSchema>;

/**
 * An estimate field as Ajour's own sync request sends it to the local API:
 * `held` marks a change held on this computer because the connection
 * couldn't edit work items, which doesn't upload until the user approves it
 * in Sync review. The API strips the mark, so plugins never see it.
 */
export const backlogSyncRequestEstimateFieldStateSchema =
  backlogSyncEstimateFieldStateSchema.extend({
    held: z.boolean().optional(),
  });
export type BacklogSyncRequestEstimateFieldState = z.infer<
  typeof backlogSyncRequestEstimateFieldStateSchema
>;

/** A synced item as Ajour's own sync request sends it, held marks included. */
export const backlogSyncRequestWorkItemSchema =
  backlogSyncWorkItemSchema.extend({
    estimateSync: z
      .object({
        originalEstimateHours:
          backlogSyncRequestEstimateFieldStateSchema.optional(),
        remainingEstimateHours:
          backlogSyncRequestEstimateFieldStateSchema.optional(),
        completedEstimateHours:
          backlogSyncRequestEstimateFieldStateSchema.optional(),
      })
      .optional(),
  });
export type BacklogSyncRequestWorkItem = z.infer<
  typeof backlogSyncRequestWorkItemSchema
>;

/** The most source items one refresh of named items asks for (#1087). */
export const BACKLOG_REFRESH_SOURCE_IDS_MAX = 500;

export const backlogSyncRequestSchema = z.object({
  /** Import source values into the backlog now, without a review step. Uploads pending local edits like any sync, except a refresh of named items (`sourceIds`). */
  refresh: z.boolean().optional(),
  /** Refresh only this source item. Never archives other items. */
  sourceId: z.string().trim().min(1).max(400).optional(),
  /**
   * With `sourceId`: the item's id as its tracker shows it, such as "4123".
   * The source's answer counts when either one matches, so an agent's
   * reference finds an item Ajour hasn't synced yet, whose source id it
   * could only guess.
   */
  externalId: z.string().trim().min(1).max(400).optional(),
  /**
   * With `refresh`: refresh only these source items, in one sync, such as a
   * spec and its whole tree, or the items an agent names (#1087). A read
   * only: it uploads no estimate and holds none, so a change still waiting
   * goes with the next ordinary sync. Never archives other items, and a
   * named item the source doesn't return stays as it is, taking no update
   * or comment. Not with `sourceId`, a check or an upload.
   */
  sourceIds: z
    .array(z.string().trim().min(1).max(400))
    .min(1)
    .max(BACKLOG_REFRESH_SOURCE_IDS_MAX)
    .optional(),
  /**
   * An agent's Sync now (#1171). An upload is a tracker write, so it
   * uploads estimates only with "Read and write" Agent access, which the
   * API reads as stored when the sync starts and again before the plugin
   * runs. Without it, the sync uploads no estimate and holds none, as a
   * refresh of named items, and a change still waiting goes with the next
   * ordinary sync.
   */
  agent: z.literal(true).optional(),
  /**
   * A changed-since check: the plugin lists only the items changed since
   * the last full sync, and the answer archives nothing. Needs a plugin with
   * `connector.changedSince` and a full sync before it.
   */
  changedSince: z.boolean().optional(),
  /**
   * The spec rules of the process profiles the connection turns on (ADR
   * 0036). The API passes them to a plugin with `connector.specTrees` on a
   * full sync or a refresh, never on a check, so a check never asks for a
   * tree and archives none.
   */
  specTrees: backlogSpecTreesSchema.optional(),
  trigger: z.enum(["manual", "auto", "source_write"]).default("manual"),
  workItems: z.array(backlogSyncRequestWorkItemSchema).max(1000).default([]),
});
export type BacklogSyncRequest = z.infer<typeof backlogSyncRequestSchema>;

/**
 * The secret fields a save deletes. A secret left empty in `values` keeps
 * its saved value, and a field listed here must be secret and left empty.
 */
export const removeSecretsSchema = z.array(z.string().min(1).max(120)).max(100);

/**
 * The reminder date of secret fields, in epoch milliseconds, by field ID.
 * `null` clears it. A field the save doesn't list keeps its date, unless
 * the save gives it a new value, which starts without one.
 */
export const secretExpirySchema = z.record(
  z.string().min(1).max(120),
  z.number().int().positive().nullable(),
);

export const pluginConnectionSaveRequestSchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  values: pluginFieldValuesSchema,
  removeSecrets: removeSecretsSchema.optional(),
  secretExpiry: secretExpirySchema.optional(),
  /**
   * The access choices the user turned on. Absent keeps the saved ones; a
   * new connection without it reads only. Only Ajour's settings send it:
   * nothing a plugin returns changes a connection's access.
   */
  access: z.array(z.string().min(1).max(40)).max(20).optional(),
});
export type PluginConnectionSaveRequest = z.infer<
  typeof pluginConnectionSaveRequestSchema
>;

/**
 * Deletes saved secrets of a connection without saving the rest of its form.
 * The connection is paused until a new one is added.
 */
export const connectionSecretsRemoveRequestSchema = z.object({
  fieldIds: removeSecretsSchema.min(1),
});

export const pluginConnectionSaveResponseSchema = z.object({
  overview: pluginsOverviewSchema,
  connection: pluginConnectionSummarySchema,
});
export type PluginConnectionSaveResponse = z.infer<
  typeof pluginConnectionSaveResponseSchema
>;

export const pluginValidationResultSchema = z.object({
  normalizedConfig: pluginFieldValuesSchema,
  connectionSummary: pluginSummaryValuesSchema.default({}),
});
export type PluginValidationResult = z.infer<
  typeof pluginValidationResultSchema
>;

/**
 * The second argument of `validateConnection`: the switchable capabilities
 * that are on, so a plugin checks only the access they need. Plugins written
 * before it ignore it.
 */
export const pluginValidationContextSchema = z.object({
  capabilities: z.array(switchableCapabilitySchema),
});
export type PluginValidationContext = z.infer<
  typeof pluginValidationContextSchema
>;

/**
 * What a team plugin's `createTeam` returns: the connection field values that
 * join the new team, such as its ID and secret, for the form to fill in.
 */
export const teamCreateResultSchema = z.object({
  values: pluginFieldValuesSchema,
});
export type TeamCreateResult = z.infer<typeof teamCreateResultSchema>;

/**
 * The body of `POST /api/teams/:pluginId/create`: what the connection form
 * holds so far, such as the deployment URL, and the new team's name.
 */
export const teamCreateRouteRequestSchema = z.object({
  values: pluginFieldValuesSchema,
  team: teamCreateRequestSchema,
});
export type TeamCreateRouteRequest = z.infer<
  typeof teamCreateRouteRequestSchema
>;

/** The most of a description Ajour stores. See ADR 0009. */
export const BACKLOG_DESCRIPTION_MAX_LENGTH = 64_000;

/** A synced description, as the plugin converted it from its source tool. */
export const backlogSyncedDescriptionSchema = z.object({
  /** Markdown. Mentions are `[@Name](mention:<id>)`. */
  text: z.string().max(BACKLOG_DESCRIPTION_MAX_LENGTH),
  /** What the conversion to Markdown dropped, such as "text colour". */
  lost: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  /** The source's text was longer, and the plugin cut it. */
  cut: z.boolean().optional(),
});
export type BacklogSyncedDescription = z.infer<
  typeof backlogSyncedDescriptionSchema
>;

export const backlogReadDescriptionRequestSchema = z.object({
  sourceId: z.string().trim().min(1).max(400),
});
export type BacklogReadDescriptionRequest = z.infer<
  typeof backlogReadDescriptionRequestSchema
>;

export const backlogReadDescriptionResultSchema = z.object({
  /** The item's description as the source holds it now. */
  description: backlogSyncedDescriptionSchema,
});
export type BacklogReadDescriptionResult = z.infer<
  typeof backlogReadDescriptionResultSchema
>;

export const backlogWriteDescriptionRequestSchema = z.object({
  sourceId: z.string().trim().min(1).max(400),
  /** The Markdown to write. */
  text: z.string().max(BACKLOG_DESCRIPTION_MAX_LENGTH),
  /**
   * The text Ajour expects the source to hold, as it just read it. A source
   * that holds anything else answers with a conflict and writes nothing.
   */
  expected: z.string().max(BACKLOG_DESCRIPTION_MAX_LENGTH),
  /**
   * What the user saw the conversion lose and saved anyway, on a connection
   * that allows lossy conversion, by the names the plugin gave in `lost`. A
   * plugin writes nothing over a description whose conversion loses anything
   * not named here.
   */
  allowedLoss: z.array(z.string().max(120)).max(50).optional(),
});
export type BacklogWriteDescriptionRequest = z.infer<
  typeof backlogWriteDescriptionRequestSchema
>;

export const backlogWriteDescriptionResultSchema = z.object({
  /** `conflict` when the source no longer held the expected text. */
  outcome: z.enum(["written", "conflict"]),
  /** The source's description after the write, or as it is in a conflict. */
  description: backlogSyncedDescriptionSchema,
});
export type BacklogWriteDescriptionResult = z.infer<
  typeof backlogWriteDescriptionResultSchema
>;

export const backlogImportCandidateInputSchema = z.object({
  source: backlogSourceSchema,
  connectionId: z.string().trim().min(1).max(120),
  connectionLabel: z.string().trim().min(1).max(120),
  tenantLabel: z.string().trim().min(1).max(120),
  sourceId: z.string().trim().min(1).max(400),
  // A GitHub owner/repo#n reaches 150 characters: kept whole (#1091).
  externalId: z.string().trim().min(1).max(400),
  sourceUrl: z.string().url().optional(),
  title: z.string().trim().min(1).max(240),
  note: z.string().trim().max(4000).optional(),
  /** The full description, synced both ways. When present, `note` is ignored. */
  description: backlogSyncedDescriptionSchema.optional(),
  projectName: z.string().trim().max(400).optional(),
  workItemType: z.string().trim().min(1).max(120),
  state: z.string().trim().max(120).optional(),
  /** The source's category for `state`, such as Azure DevOps "Resolved". */
  stateCategory: z.string().trim().max(120).optional(),
  /**
   * Whether `state` is in a done category, such as Azure DevOps Completed or
   * Removed, or Jira Done. The plugin decides, so Ajour never names source
   * states. Ajour archives a backlog item that reaches a done category.
   */
  stateDone: z.boolean().optional(),
  assignedTo: z.string().trim().max(240).optional(),
  /**
   * Who the item is assigned to, from a plugin with `connector.assign`. The
   * plugin leaves it out, or sends null, for an unassigned item, and Ajour's
   * API records null; an item from a plugin without `assign` has none. The
   * id is the plugin's own: the one its settle write takes.
   */
  assignee: backlogPersonSchema.nullable().optional(),
  /**
   * The item's other assignees, from a plugin whose tracker assigns several
   * people, such as GitHub (#1082). `assignee` is the one Ajour shows and a
   * settle write replaces: these stay. Ajour's API records an empty list
   * when a plugin with `connector.assign` leaves them out.
   */
  otherAssignees: z.array(backlogPersonSchema).max(20).optional(),
  /**
   * The item's labels, from a plugin with `connector.labels`. Ajour's API
   * records an empty list when such a plugin leaves them out; an item from
   * a plugin without `labels` has none.
   */
  labels: backlogLabelsSchema.optional(),
  /**
   * The source ids of the items that block this one, in the same
   * connection, from a plugin with `connector.blockers`: `[]` when nothing
   * blocks it. Left out when the plugin didn't read them this sync: Ajour
   * keeps the links it has. An item from a plugin without `blockers` has
   * none.
   */
  blockedBy: backlogBlockedBySchema.optional(),
  priority: backlogPriorityLevelSchema.optional(),
  originalEstimateHours: z.number().finite().nonnegative().optional(),
  remainingEstimateHours: z.number().finite().nonnegative().optional(),
  completedEstimateHours: z.number().finite().nonnegative().optional(),
  parentSourceId: z.string().trim().min(1).max(400).optional(),
  /** Whether the candidate starts checked in Sync review. Checked when absent. */
  selected: z.boolean().optional(),
  pushedAt: z.number().int().positive().optional(),
  /*
   * Plugin API 3 fields Ajour ignores (ADR 0037), until API 4 removes them.
   * One exception: a candidate marked not selectable is how an older plugin
   * sends a context parent, so Ajour reads it as a context item and never
   * stages or commits it.
   */
  parentTitle: z.string().trim().max(240).optional(),
  depth: z.number().int().nonnegative().optional(),
  selectable: z.boolean().optional(),
  childCount: z.number().int().nonnegative().optional(),
});
export type BacklogImportCandidateInput = z.infer<
  typeof backlogImportCandidateInputSchema
>;

/** The plugin API 3 candidate fields Ajour ignores and never stages. */
export const IGNORED_CANDIDATE_FIELDS = {
  parentTitle: true,
  depth: true,
  selectable: true,
  childCount: true,
} as const;
export type IgnoredCandidateField = keyof typeof IGNORED_CANDIDATE_FIELDS;

/**
 * Whether a plugin sent the candidate as a context parent, the way older
 * plugins did: marked not selectable. Ajour reads it as a context item, and
 * never stages or commits it.
 */
export function isSentAsContextParent(
  item: Pick<BacklogImportCandidateInput, "selectable">,
) {
  return item.selectable === false;
}

/**
 * A candidate as Ajour stages and commits it: the plugin's item without the
 * fields Ajour ignores, each with its own id and whether it is checked.
 */
export const backlogImportCandidateSchema = backlogImportCandidateInputSchema
  .omit(IGNORED_CANDIDATE_FIELDS)
  .extend({
    id: z.string().min(1).max(200),
    selected: z.boolean(),
    pushedAt: z.number().int().positive(),
  });
export type BacklogImportCandidate = z.infer<
  typeof backlogImportCandidateSchema
>;

export const backlogSyncFieldUpdateSchema = z.object({
  status: z.enum(["noop", "pushed", "pulled", "conflict", "error"]),
  localValue: z.number().finite().nonnegative().optional(),
  remoteValue: z.number().finite().nonnegative().optional(),
  baselineValue: z.number().finite().nonnegative().optional(),
  nextBaselineValue: z.number().finite().nonnegative().optional(),
  message: z.string().trim().max(1000).optional(),
});
export type BacklogSyncFieldUpdate = z.infer<
  typeof backlogSyncFieldUpdateSchema
>;

export const backlogSyncWorkItemUpdateSchema = z.object({
  localWorkItemId: z.string().trim().min(1).max(200),
  sourceId: z.string().trim().min(1).max(400),
  fields: z.object({
    originalEstimateHours: backlogSyncFieldUpdateSchema.optional(),
    remainingEstimateHours: backlogSyncFieldUpdateSchema.optional(),
    completedEstimateHours: backlogSyncFieldUpdateSchema.optional(),
  }),
});
export type BacklogSyncWorkItemUpdate = z.infer<
  typeof backlogSyncWorkItemUpdateSchema
>;

/** A state a backlog item can move to when it is settled. */
export const backlogSettleStateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  /** Groups the state in the settle dialog, in the order the plugin lists. */
  category: z.string().trim().min(1).max(120),
  done: z.boolean(),
});
export type BacklogSettleState = z.infer<typeof backlogSettleStateSchema>;

export const backlogSettleStatesRequestSchema = z.object({
  sourceId: z.string().trim().min(1).max(400),
});
export type BacklogSettleStatesRequest = z.infer<
  typeof backlogSettleStatesRequestSchema
>;

export const backlogSettleStatesResultSchema = z.object({
  states: z.array(backlogSettleStateSchema).max(200),
});
export type BacklogSettleStatesResult = z.infer<
  typeof backlogSettleStatesResultSchema
>;

/**
 * The item types a connection form asks a plugin with `connector.itemTypes`
 * about: those of the connection's synced items, each with one of its items
 * so the plugin can find the item's project, then the types the saved value
 * names, without one.
 */
export const backlogItemTypesRequestSchema = z.object({
  types: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        sourceId: z.string().trim().min(1).max(400).optional(),
      }),
    )
    .max(200),
});
export type BacklogItemTypesRequest = z.infer<
  typeof backlogItemTypesRequestSchema
>;

/** A field an item type has in its source: its name, and its id if the source has one. */
export const backlogItemTypeFieldSchema = z.object({
  name: z.string().trim().min(1).max(200),
  id: z.string().trim().min(1).max(200).optional(),
});

/**
 * What a plugin says about one item type. `iconSvg` follows the manifest
 * icon's rule: Ajour draws it as an image, never as markup. `fields` lists
 * the type's own fields; without it, Ajour can't tell what the type lacks.
 * `suggestions` proposes, by the id of a field a `typeOverrides` field
 * replaces, the type's fields to use instead, best first.
 */
export const backlogItemTypeSchema = z.object({
  name: z.string().trim().min(1).max(120),
  iconSvg: z.string().min(1).max(20000).optional(),
  fields: z.array(backlogItemTypeFieldSchema).max(1000).optional(),
  suggestions: z
    .record(
      z.string().min(1).max(120),
      z.array(z.string().trim().min(1).max(200)).max(20),
    )
    .optional(),
});
export type BacklogItemType = z.infer<typeof backlogItemTypeSchema>;

/** The answer: the types asked about that the plugin knows, and any other type it offers. */
export const backlogItemTypesResultSchema = z.object({
  types: z.array(backlogItemTypeSchema).max(200),
});
export type BacklogItemTypesResult = z.infer<
  typeof backlogItemTypesResultSchema
>;

/**
 * Writes a settle to one backlog item. Only changed fields are sent. The
 * plugin turns the priority level into a value of its source priority field.
 * `assignee`, only sent to a plugin with `connector.assign`, is an id from
 * its sync or `searchAssignees`; `null` unassigns the item. `title`, only
 * sent to a plugin with `connector.title.write`, is the item's new title.
 * `addLabels` and `removeLabels`, only sent to a plugin with
 * `connector.labels.write`, name the labels to add and remove; the item's
 * other labels stay as the source has them. `addBlockedBy` and
 * `removeBlockedBy`, only sent to a plugin with `connector.blockers.write`,
 * name by source id, in the same connection, the items that block it to
 * link and unlink (#1093); its other links stay.
 */
export const backlogSettleWriteRequestSchema = z
  .object({
    sourceId: z.string().trim().min(1).max(400),
    state: z.string().trim().min(1).max(120).optional(),
    priority: backlogPriorityLevelSchema.optional(),
    assignee: backlogPersonSchema.shape.id.nullable().optional(),
    title: z.string().trim().min(1).max(BACKLOG_TITLE_MAX_LENGTH).optional(),
    addLabels: backlogLabelNamesSchema.optional(),
    removeLabels: backlogLabelNamesSchema.optional(),
    addBlockedBy: backlogBlockerWriteSchema.optional(),
    removeBlockedBy: backlogBlockerWriteSchema.optional(),
  })
  .refine(
    (request) =>
      request.state !== undefined ||
      request.priority !== undefined ||
      request.assignee !== undefined ||
      request.title !== undefined ||
      request.addLabels !== undefined ||
      request.removeLabels !== undefined ||
      request.addBlockedBy !== undefined ||
      request.removeBlockedBy !== undefined,
    "A settle write needs a state, a priority, an assignee, a title, labels or blockers.",
  )
  .refine(
    // Trackers match label names without case, so "Bug" and "bug" are one label.
    (request) =>
      !request.addLabels?.some((name) =>
        request.removeLabels?.some(
          (removed) => removed.toLowerCase() === name.toLowerCase(),
        ),
      ),
    "A settle write can't add and remove the same label.",
  )
  .refine(
    (request) =>
      !request.addBlockedBy?.some((id) =>
        request.removeBlockedBy?.includes(id),
      ),
    "A settle write can't add and remove the same blocker.",
  )
  .refine(
    (request) => !request.addBlockedBy?.includes(request.sourceId),
    "An item can't block itself.",
  );
export type BacklogSettleWriteRequest = z.infer<
  typeof backlogSettleWriteRequestSchema
>;

/** The item's values in the source after the write. */
export const backlogSettleWriteResultSchema = z.object({
  state: z.string().trim().max(120).optional(),
  stateCategory: z.string().trim().max(120).optional(),
  stateDone: z.boolean().optional(),
  priority: backlogPriorityLevelSchema.optional(),
  /**
   * The tracker's id for the change the write made, when it gives one, such
   * as the item's Azure DevOps revision after it. Activity names the change
   * by the same `revision`.
   */
  revision: z.string().trim().min(1).max(100).optional(),
});
export type BacklogSettleWriteResult = z.infer<
  typeof backlogSettleWriteResultSchema
>;

/**
 * The people a backlog item can be assigned to, for the settle dialog. Needs
 * `connector.assign`. An empty query asks for the item's likely assignees,
 * such as the people on it and those recently active in its project.
 */
export const backlogSearchAssigneesRequestSchema = z.object({
  sourceId: z.string().trim().min(1).max(400),
  query: z.string().trim().max(100),
  limit: z.number().int().min(1).max(20),
});
export type BacklogSearchAssigneesRequest = z.infer<
  typeof backlogSearchAssigneesRequestSchema
>;

export const backlogSearchAssigneesResultSchema = z.object({
  /** In the id space of the settle write's `assignee`. */
  people: z.array(backlogPersonSchema).max(20),
});
export type BacklogSearchAssigneesResult = z.infer<
  typeof backlogSearchAssigneesResultSchema
>;

/** A synced backlog item that reached a done category in its source. */
export const backlogDoneWorkItemSchema = z.object({
  source: backlogSourceSchema,
  connectionId: z.string().trim().min(1).max(120),
  sourceId: z.string().trim().min(1).max(400),
  state: z.string().trim().max(120).optional(),
  assignee: backlogPersonSchema.nullable().optional(),
  /** The item's other assignees, as on an import candidate. */
  otherAssignees: z.array(backlogPersonSchema).max(20).optional(),
  /** The item's labels, as on an import candidate. */
  labels: backlogLabelsSchema.optional(),
  /** The item's description, which syncs whether or not the item stays open. */
  description: backlogSyncedDescriptionSchema.optional(),
});
export type BacklogDoneWorkItem = z.infer<typeof backlogDoneWorkItemSchema>;

/**
 * An item around a candidate that is not a candidate itself: its direct
 * parent or one of its direct children, in any state, whatever its type or
 * owner. Ajour shows it as a source item that opens in its tool, and never
 * stages, archives or writes to it. It carries no description.
 */
export const backlogContextItemSchema = z.object({
  sourceId: z.string().trim().min(1).max(400),
  // A GitHub owner/repo#n reaches 150 characters: kept whole (#1091).
  externalId: z.string().trim().min(1).max(400),
  sourceUrl: z.string().url().optional(),
  title: z.string().trim().min(1).max(240),
  workItemType: z.string().trim().min(1).max(120),
  state: z.string().trim().max(120).optional(),
  /** Whether `state` is in a done category, as on a candidate. */
  stateDone: z.boolean().optional(),
  /** The owner's display name; left out when no one is assigned. */
  assignedTo: z.string().trim().max(240).optional(),
  parentSourceId: z.string().trim().min(1).max(400).optional(),
  remainingEstimateHours: z.number().finite().nonnegative().optional(),
});
export type BacklogContextItem = z.infer<typeof backlogContextItemSchema>;

/**
 * An item of a connection as the last sync saw it: a candidate or a context
 * item, in the same shape. The web keeps one for every item a sync reports,
 * so a parent or subitem outside the backlog can show and open in its tool.
 */
export const backlogSourceItemSchema = backlogContextItemSchema.extend({
  source: backlogSourceSchema,
  connectionId: z.string().trim().min(1).max(120),
});
export type BacklogSourceItem = z.infer<typeof backlogSourceItemSchema>;

export const backlogPluginSyncResultSchema = z.object({
  /**
   * The candidates: the items in the connection's import scope, each with
   * its parent link. Ajour ignores `depth`, `childCount`, `parentTitle` and
   * `selectable`, except that a candidate marked not selectable, which is
   * how older plugins send a context parent, is read as a context item.
   */
  items: z.array(backlogImportCandidateInputSchema),
  /** Each candidate's direct parent and direct children that are not candidates. */
  contextItems: z.array(backlogContextItemSchema).default([]),
  workItemUpdates: z.array(backlogSyncWorkItemUpdateSchema).default([]),
  /** The user, in the id space of comment authors. Needed with `commentFacts`. */
  viewer: backlogPersonSchema.optional(),
  /**
   * The user, in the id space of each item's `assignee` (ADR 0017), so a
   * process profile's `assignee: me` rule finds the user's items. A plugin
   * with `connector.assign` sends it on a full sync; without it, Ajour can't
   * tell the user's items from someone else's.
   */
  viewerAssignee: backlogPersonSchema.optional(),
  /** New comments on the settled items that had `commentsSince`. */
  commentFacts: z.array(backlogItemCommentFactsSchema).max(1000).default([]),
});
export type BacklogPluginSyncResult = z.infer<
  typeof backlogPluginSyncResultSchema
>;

export const backlogImportPushRequestSchema = z.object({
  items: z.array(backlogImportCandidateInputSchema).min(1).max(200),
});
export type BacklogImportPushRequest = z.infer<
  typeof backlogImportPushRequestSchema
>;

export const backlogImportPushResponseSchema = z.object({
  queuedCount: z.number().int().nonnegative(),
  updatedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
});
export type BacklogImportPushResponse = z.infer<
  typeof backlogImportPushResponseSchema
>;

export const backlogImportListResponseSchema = z.object({
  items: z.array(backlogImportCandidateSchema),
  totalCount: z.number().int().nonnegative(),
  selectedCount: z.number().int().nonnegative(),
});
export type BacklogImportListResponse = z.infer<
  typeof backlogImportListResponseSchema
>;

export const backlogImportSelectionUpdateSchema = z.object({
  ids: z.array(z.string().min(1).max(200)).min(1).max(200),
  selected: z.boolean(),
});
export type BacklogImportSelectionUpdate = z.infer<
  typeof backlogImportSelectionUpdateSchema
>;

export const backlogImportSelectionResponseSchema = z.object({
  updatedCount: z.number().int().nonnegative(),
});
export type BacklogImportSelectionResponse = z.infer<
  typeof backlogImportSelectionResponseSchema
>;

export const backlogImportDismissRequestSchema = z.object({
  ids: z.array(z.string().min(1).max(200)).min(1).max(200),
});
export type BacklogImportDismissRequest = z.infer<
  typeof backlogImportDismissRequestSchema
>;

export const backlogImportDismissResponseSchema = z.object({
  dismissedCount: z.number().int().nonnegative(),
  /** Present when items were dismissed. Undo passes it back to restore them. */
  undoToken: z.string().min(1).max(200).optional(),
});
export type BacklogImportDismissResponse = z.infer<
  typeof backlogImportDismissResponseSchema
>;

export const backlogImportRestoreRequestSchema = z.object({
  undoToken: z.string().min(1).max(200),
});
export type BacklogImportRestoreRequest = z.infer<
  typeof backlogImportRestoreRequestSchema
>;

/**
 * `stale` means a dismissed item was staged again or un-dismissed since.
 * `expired` means a later dismissal replaced this one, its connection was
 * deleted, or the API restarted.
 */
export const backlogImportRestoreResponseSchema = z.object({
  result: z.enum(["restored", "stale", "expired"]),
});
export type BacklogImportRestoreResponse = z.infer<
  typeof backlogImportRestoreResponseSchema
>;

/**
 * Sync selected takes the selected staged items. An agent's
 * import_staged_items names its `ids` instead, so the user's selection
 * stays as it is (#1171).
 */
export const backlogImportCommitRequestSchema = z.object({
  ids: z.array(z.string().min(1).max(200)).min(1).max(200).optional(),
});
export type BacklogImportCommitRequest = z.infer<
  typeof backlogImportCommitRequestSchema
>;

export const backlogImportCommitResponseSchema = z.object({
  items: z.array(backlogImportCandidateSchema),
  committedCount: z.number().int().nonnegative(),
});
export type BacklogImportCommitResponse = z.infer<
  typeof backlogImportCommitResponseSchema
>;

export const backlogSyncResultSchema = z.object({
  connection: pluginConnectionSummarySchema,
  mode: z.enum(["review", "backlog"]),
  items: z.array(backlogImportCandidateSchema),
  stagedCount: z.number().int().nonnegative(),
  updatedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  workItemUpdates: z.array(backlogSyncWorkItemUpdateSchema).default([]),
  /** Items that reached a done category. They are never staged for review. */
  doneItems: z.array(backlogDoneWorkItemSchema).default([]),
  /**
   * Every candidate and context item the sync reported, in every mode. A
   * full sync's set replaces the connection's source items; an item scoped
   * refresh's set updates the ones it names.
   */
  sourceItems: z.array(backlogSourceItemSchema).default([]),
  /**
   * The source ids of the connection's context items in a full sync's
   * answer: items it reported that are not candidates. The web archives a
   * backlog item among them as missing from sync (ADR 0037). Empty for a
   * one-item refresh, whose answer can't tell a context item from a
   * candidate it left out.
   */
  contextSourceIds: z.array(z.string().trim().min(1).max(400)).default([]),
  viewer: backlogPersonSchema.optional(),
  commentFacts: z.array(backlogItemCommentFactsSchema).max(1000).default([]),
  /**
   * The estimate fields the sync didn't upload: the connection can't edit
   * work items, or the user hasn't approved the change yet. Each stays as it
   * is on this computer, held for review.
   */
  heldEstimates: z
    .array(
      z.object({
        localWorkItemId: z.string().trim().min(1).max(200),
        fields: z.array(backlogEstimateFieldKeySchema).min(1).max(3),
      }),
    )
    .max(1000)
    .default([]),
});
export type BacklogSyncResult = z.infer<typeof backlogSyncResultSchema>;

/** `POST /api/plugins/:pluginId/connections/:connectionId/sync-projects`. */
export const projectSourceSyncRouteRequestSchema = z.object({
  trigger: z.enum(["manual", "auto"]).default("manual"),
  /**
   * Reads the whole snapshot, without the cursor, such as when the web holds
   * nothing from the connection yet: an unchanged answer would leave it
   * empty.
   */
  fresh: z.boolean().default(false),
});
export type ProjectSourceSyncRouteRequest = z.infer<
  typeof projectSourceSyncRouteRequestSchema
>;

/**
 * What the route answers: the connection as the overview shows it, and the
 * snapshot, or that nothing changed since the last one. The cursor stays
 * in the API: the web never sees it.
 */
export const projectSourceSyncRouteResponseSchema = z.union([
  z.object({
    connection: pluginConnectionSummarySchema,
    unchanged: z.literal(true),
  }),
  z.object({
    connection: pluginConnectionSummarySchema,
    snapshot: projectSourceSnapshotSchema,
  }),
]);
export type ProjectSourceSyncRouteResponse = z.infer<
  typeof projectSourceSyncRouteResponseSchema
>;

/**
 * What `POST /api/plugins/:pluginId/connections/:connectionId/sync-time-entries`
 * answers: the plugin's answer to the round, with the connection as the
 * overview shows it, or the plugin's unchanged answer to a check round
 * alone, so a check builds no overview. The route takes the round as
 * `syncTimeEntries` receives it, `timeSyncRequestSchema`.
 */
export const timeSyncRouteResponseSchema = z.union([
  timeSyncUnchangedResultSchema,
  timeSyncResultSchema.extend({ connection: pluginConnectionSummarySchema }),
]);
export type TimeSyncRouteResponse = z.infer<typeof timeSyncRouteResponseSchema>;
