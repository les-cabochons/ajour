import {
  isCapabilitySwitchedOn,
  isSignedPlugin,
  pluginConnectionFormFields,
  pluginHasBacklog,
  syncsPullRequestsAutomatically,
  type PluginField,
  type PluginFieldValue,
  type PluginFieldValues,
  type PluginOverviewItem,
  type PluginOrigin,
  type SwitchableCapability,
} from "@ajour/shared";

import {
  dateTextToExpiry,
  expiryToDateText,
} from "@/domain/plugins/secret-state";
import type { ProcessSettings } from "@/domain/backlog/process-profiles";
import { recordsEqual } from "@/domain/records-equal";

function buildDefaultValue(field: PluginField): PluginFieldValue {
  if (field.defaultValue !== undefined) {
    return field.defaultValue;
  }

  switch (field.type) {
    case "checkbox":
      return false;
    case "number":
      return typeof field.min === "number" ? field.min : 0;
    default:
      return "";
  }
}

/**
 * The values a form starts with. A secret field starts empty, whether or not
 * one is saved: the API never sends a value back, and an empty value keeps
 * the saved secret. The form shows the saved secret's state instead.
 */
export function buildPluginFormValues(
  plugin: PluginOverviewItem,
  editableValues?: PluginFieldValues,
): PluginFieldValues {
  const values: PluginFieldValues = {};

  for (const field of pluginConnectionFormFields(plugin)) {
    values[field.id] = field.secret
      ? ""
      : (editableValues?.[field.id] ?? buildDefaultValue(field));
  }

  return values;
}

/** One opening of a connection form: what it started with and what it holds now. */
export type PluginFormState = {
  /** Which opening of the form this is, so a late result finds its own. */
  instance: number;
  pluginId: string;
  editingConnectionId: string | null;
  initialValues: PluginFieldValues;
  values: PluginFieldValues;
  /** The reminder dates as date text, by secret field. */
  initialExpiry: Record<string, string>;
  expiry: Record<string, string>;
  /** The access choices turned on, those always on left out. */
  initialAccess: readonly string[];
  access: readonly string[];
  /** The secret field whose Replace opens at once, as when the Vault sent the user. */
  replaceFieldId?: string;
  /**
   * The process profiles the connection turns on (ADR 0035), kept in the
   * local data rather than by the plugin. Undefined while none is on.
   */
  initialProcess?: ProcessSettings;
  process?: ProcessSettings;
};

/** The form for a new connection, or for editing `connection`. */
export function createPluginFormState(
  instance: number,
  plugin: PluginOverviewItem,
  connection?: {
    id: string;
    editableValues: PluginFieldValues;
    secretFields?: ReadonlyArray<{ id: string; expiresAt?: number }>;
    access?: readonly string[];
  },
  replaceFieldId?: string,
  /** The plugin's access choices; a new connection starts with none on. */
  accessChoices: ReadonlyArray<{ id: string; always: boolean }> = [],
  /** The process profiles the edited connection turns on. */
  process?: ProcessSettings,
): PluginFormState {
  const initialValues = buildPluginFormValues(
    plugin,
    connection?.editableValues,
  );
  const initialExpiry = buildExpiryDrafts(
    secretFieldIds(plugin),
    connection?.secretFields,
  );
  const initialAccess = accessChoices
    .filter(
      (choice) => !choice.always && connection?.access?.includes(choice.id),
    )
    .map((choice) => choice.id);
  return {
    instance,
    pluginId: plugin.id,
    editingConnectionId: connection?.id ?? null,
    initialValues,
    values: initialValues,
    initialExpiry,
    expiry: initialExpiry,
    initialAccess,
    access: initialAccess,
    ...(replaceFieldId ? { replaceFieldId } : {}),
    ...(process ? { initialProcess: process, process } : {}),
  };
}

/** The form's access with one choice turned on or off. */
export function withAccessChoice(
  form: PluginFormState,
  choiceId: string,
  on: boolean,
): PluginFormState {
  const rest = form.access.filter((id) => id !== choiceId);
  return { ...form, access: on ? [...rest, choiceId] : rest };
}

function sameAccess(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((id) => right.includes(id));
}

/**
 * Whether the form changes what the plugin keeps: a value, a reminder date
 * or its access. Saving those runs the plugin; the process alone doesn't.
 */
export function hasConnectionChanges(
  plugin: PluginOverviewItem,
  form: PluginFormState,
) {
  return (
    !arePluginFormValuesEqual(plugin, form.values, form.initialValues) ||
    !areExpiryDraftsEqual(form.expiry, form.initialExpiry) ||
    !sameAccess(form.access, form.initialAccess)
  );
}

/** Whether the form changes the process profiles the connection turns on. */
export function hasProcessChange(form: PluginFormState) {
  return !recordsEqual(form.process, form.initialProcess);
}

/** Whether the form holds a change, its process included. */
export function isPluginFormDirty(
  plugin: PluginOverviewItem,
  form: PluginFormState,
) {
  return hasConnectionChanges(plugin, form) || hasProcessChange(form);
}

/** The ids of the secret fields the form can show a state for. */
export function secretFieldIds(plugin: PluginOverviewItem) {
  return pluginConnectionFormFields(plugin)
    .filter((field) => field.secret)
    .map((field) => field.id);
}

/**
 * The reminder dates a form starts with, as date text by secret field: those
 * the vault holds, and empty text for a field with none.
 */
export function buildExpiryDrafts(
  fieldIds: readonly string[],
  secretFields: ReadonlyArray<{ id: string; expiresAt?: number }> = [],
): Record<string, string> {
  return Object.fromEntries(
    fieldIds.map((id) => [
      id,
      expiryToDateText(
        secretFields.find((entry) => entry.id === id)?.expiresAt,
      ),
    ]),
  );
}

/**
 * The reminder dates a save sends: a secret field's date, or `null` to clear
 * it. A date that isn't a whole date text counts as none. With `initial`, only
 * the dates the user changed go, because a date the vault already holds is
 * not an update, and a vault that can't be changed still takes a save that
 * changes no secret. A field in `replaced` has a new secret, which starts
 * without a date unless the save gives one, so its date goes as shown.
 */
export function expiryForSave(
  drafts: Readonly<Record<string, string>>,
  initial?: Readonly<Record<string, string>>,
  replaced: readonly string[] = [],
): Record<string, number | null> {
  return Object.fromEntries(
    Object.entries(drafts)
      .filter(
        ([id, text]) =>
          !initial ||
          replaced.includes(id) ||
          text.trim() !== (initial[id] ?? "").trim(),
      )
      .map(([id, text]) => [id, dateTextToExpiry(text)]),
  );
}

/**
 * Starts a form over when a saved secret is replaced, or its state or
 * reminder date changes, and only then. Replacing sets a new `setAt`, so the
 * pasted token and the open Replace go. Its last use changes with every sync
 * and the form is usually open while one runs, so it is left out: remounting
 * would drop what the user typed.
 */
export function secretFieldsKey<
  Field extends {
    id: string;
    state: string;
    setAt?: number;
    expiresAt?: number;
  },
>(secretFields: readonly Field[]) {
  return JSON.stringify(
    secretFields.map(({ id, state, setAt, expiresAt }) => [
      id,
      state,
      setAt,
      expiresAt,
    ]),
  );
}

/** Whether every date typed is empty or a whole date. */
export function areExpiryDraftsValid(drafts: Readonly<Record<string, string>>) {
  return Object.values(drafts).every(
    (text) => text.trim() === "" || dateTextToExpiry(text) !== null,
  );
}

/** Whether the dates differ from those the form started with. */
export function areExpiryDraftsEqual(
  left: Readonly<Record<string, string>>,
  right: Readonly<Record<string, string>>,
) {
  const ids = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...ids].every((id) => (left[id] ?? "") === (right[id] ?? ""));
}

/**
 * Whether the connection form shows the field. A field of a capability the
 * user turned off is hidden. The interval shows while something syncs on it:
 * backlog items with auto sync, pull requests with their own automatic sync,
 * or a team, which always syncs on it.
 */
export function isPluginFieldShown(
  plugin: PluginOverviewItem,
  field: PluginField,
  values: PluginFieldValues,
  inactiveCapabilities: readonly SwitchableCapability[] = [],
) {
  const active = (capability: SwitchableCapability) =>
    isCapabilitySwitchedOn({ plugin, inactiveCapabilities }, capability);
  if (field.capability && !active(field.capability)) {
    return false;
  }
  if (field.id === "autoSyncIntervalMinutes") {
    const workItems =
      (!pluginHasBacklog(plugin) || active("connector")) &&
      values.autoSync === true;
    const pullRequests =
      active("codeHost") &&
      syncsPullRequestsAutomatically({
        autoSync: values.autoSync === true,
        ...(typeof values.pullRequestAutoSync === "boolean"
          ? { pullRequestAutoSync: values.pullRequestAutoSync }
          : {}),
      });
    return workItems || pullRequests || active("team");
  }
  return true;
}

function isFieldEmpty(value: PluginFieldValue | undefined) {
  return value === undefined || value === "" || value === null;
}

/**
 * Whether the form can be saved: every shown required field has a value. A
 * required secret field may stay empty when the connection already holds one
 * (`savedSecrets`), because an empty value keeps it.
 */
export function canSubmitPluginForm(
  plugin: PluginOverviewItem | undefined,
  values: PluginFieldValues,
  options?: {
    savedSecrets?: ReadonlySet<string>;
    inactiveCapabilities?: readonly SwitchableCapability[];
  },
) {
  if (!plugin) {
    return false;
  }

  return pluginConnectionFormFields(plugin).every((field) => {
    if (
      !field.required ||
      !isPluginFieldShown(plugin, field, values, options?.inactiveCapabilities)
    ) {
      return true;
    }

    if (
      field.secret &&
      options?.savedSecrets?.has(field.id) &&
      isFieldEmpty(values[field.id])
    ) {
      return true;
    }

    return !isFieldEmpty(values[field.id]);
  });
}

export function arePluginFormValuesEqual(
  plugin: PluginOverviewItem,
  left: PluginFieldValues,
  right: PluginFieldValues,
) {
  return pluginConnectionFormFields(plugin).every(
    (field) => left[field.id] === right[field.id],
  );
}

/** Why a save would be refused, and the way out the form names. */
export type ConnectionSaveBlock = {
  reason: "system_off" | "unsigned_off" | "needs_consent" | "plugin_off";
  hint: string;
};

/**
 * Whether a connection can be saved on the plugin: saving runs it with the
 * credential just typed, so it waits until the plugin is on, and until the
 * user has allowed an update's new access, and an unsigned plugin waits
 * while unsigned plugins are deactivated. The hint names the way out;
 * undefined when the save can go.
 */
export function connectionSaveBlock(
  group: {
    enabled: boolean;
    pendingAccess?: unknown;
    plugin?: { origin?: PluginOrigin };
  },
  pluginsEnabled: boolean,
  unsignedPluginsEnabled = true,
): ConnectionSaveBlock | undefined {
  if (!pluginsEnabled) {
    return {
      reason: "system_off",
      hint: "Enable the plugin system to save a connection.",
    };
  }
  if (
    !unsignedPluginsEnabled &&
    group.plugin &&
    !isSignedPlugin(group.plugin)
  ) {
    return {
      reason: "unsigned_off",
      hint: "Turn off Deactivate unsigned plugins to save a connection.",
    };
  }
  if (group.enabled) return undefined;
  return group.pendingAccess
    ? {
        reason: "needs_consent",
        hint: "Press Allow and activate to save a connection.",
      }
    : {
        reason: "plugin_off",
        hint: "Activate this plugin to save a connection.",
      };
}

/**
 * One block of a connection form: a field, a row of fields that share a help
 * text, or a `typeOverrides` field with one input per field it replaces.
 */
export type ConnectionFormBlock =
  | { kind: "field"; field: PluginField }
  | {
      kind: "row";
      /** What the row's labels share, such as "Priority values". */
      legend: string;
      /** The help the fields share, shown once under the row. */
      help: string;
      fields: Array<{ field: PluginField; label: string }>;
    }
  | {
      kind: "typeOverrides";
      field: PluginField;
      /** The fields a type can replace, labelled as a row of chips is. */
      columns: Array<{ field: PluginField; label: string }>;
    };

const ROW_FIELD_TYPES = new Set(["text", "number"]);

/** The help after its first sentence: what a field says beyond its own name. */
function sharedHelpPart(helpText: string | undefined) {
  const match = helpText?.match(/^[^.]+\.\s+(.+)$/s);
  return match?.[1]?.trim();
}

/** The words every label ends with, and what each label adds before them. */
function splitLabels(labels: string[]) {
  const words = labels.map((label) => label.trim().split(/\s+/));
  let shared = 0;
  while (
    words.every((label) => label.length > shared + 1) &&
    words.every(
      (label) =>
        label[label.length - 1 - shared]!.toLowerCase() ===
        words[0]![words[0]!.length - 1 - shared]!.toLowerCase(),
    )
  ) {
    shared += 1;
  }
  if (shared === 0) return undefined;
  const suffix = words[0]!.slice(-shared).join(" ");
  return {
    legend: suffix.charAt(0).toUpperCase() + suffix.slice(1),
    labels: words.map((label) => label.slice(0, -shared).join(" ")),
  };
}

/**
 * Groups the fields of a connection form for display. Two to four short
 * fields in a row whose labels end alike and whose help says the same after
 * its first sentence (Urgent, High, Medium and Low priority values) become
 * one row under a shared legend, with the help shown once. A `typeOverrides`
 * field gets its own block. Every other field stands alone. Manifests stay
 * as they are: this is the host's layout.
 */
export function groupConnectionFields(
  fields: PluginField[],
): ConnectionFormBlock[] {
  const blocks: ConnectionFormBlock[] = [];
  let index = 0;
  while (index < fields.length) {
    const first = fields[index]!;
    if (first.type === "typeOverrides") {
      const block = typeOverridesBlock(first, fields);
      if (block) blocks.push(block);
      index += 1;
      continue;
    }
    const help =
      ROW_FIELD_TYPES.has(first.type) && !first.secret
        ? sharedHelpPart(first.helpText)
        : undefined;
    let end = index + 1;
    if (help) {
      while (
        end < fields.length &&
        end - index < 4 &&
        ROW_FIELD_TYPES.has(fields[end]!.type) &&
        !fields[end]!.secret &&
        sharedHelpPart(fields[end]!.helpText) === help
      ) {
        end += 1;
      }
    }
    const run = fields.slice(index, end);
    const split =
      run.length > 1 ? splitLabels(run.map((f) => f.label)) : undefined;
    if (help && split) {
      blocks.push({
        kind: "row",
        legend: split.legend,
        help,
        fields: run.map((field, i) => ({ field, label: split.labels[i]! })),
      });
      index = end;
    } else {
      blocks.push({ kind: "field", field: first });
      index += 1;
    }
  }
  return blocks;
}

/**
 * A `typeOverrides` field's block: one column per field it replaces that the
 * form shows, or nothing when none shows. The columns drop the words their
 * labels share, as a row does: "Original estimate field" and "Remaining
 * field" become "Original estimate" and "Remaining".
 */
function typeOverridesBlock(
  field: PluginField,
  fields: PluginField[],
): ConnectionFormBlock | undefined {
  const replaced = (field.overrides ?? []).flatMap((id) => {
    const target = fields.find((candidate) => candidate.id === id);
    return target ? [target] : [];
  });
  if (replaced.length === 0) return undefined;
  const split =
    replaced.length > 1
      ? splitLabels(replaced.map((target) => target.label))
      : undefined;
  return {
    kind: "typeOverrides",
    field,
    columns: replaced.map((target, index) => ({
      field: target,
      label: split?.labels[index] ?? target.label,
    })),
  };
}

/** A titled part of a connection form. */
export interface ConnectionFormSection {
  title: "Connection" | "Sync" | "Field mapping";
  blocks: ConnectionFormBlock[];
}

/** A block that maps the service's own fields: "Remaining field" or a row of values. */
function isMappingBlock(block: ConnectionFormBlock) {
  return block.kind !== "field" || /\bfield$/i.test(block.field.label.trim());
}

/**
 * Splits a connection form into Connection (everything up to its last
 * secret: where and who), Sync (what comes over and when) and Field
 * mapping (which of the service's fields mean what). Order inside a section
 * is the manifest's, except the fields by item type: they come last in
 * Field mapping, after the fields they replace, wherever the manifest
 * declares them. A form with no secret, or with only one kind of field,
 * stays one untitled section.
 */
export function sectionConnectionBlocks(
  allBlocks: ConnectionFormBlock[],
): ConnectionFormSection[] {
  const blocks = allBlocks.filter((block) => block.kind !== "typeOverrides");
  let lastSecret = -1;
  blocks.forEach((block, index) => {
    if (block.kind === "field" && block.field.secret) lastSecret = index;
  });
  const connection = blocks.slice(0, lastSecret + 1);
  const rest = blocks.slice(lastSecret + 1);
  const sections: ConnectionFormSection[] = [
    { title: "Connection", blocks: connection },
    { title: "Sync", blocks: rest.filter((block) => !isMappingBlock(block)) },
    {
      title: "Field mapping",
      blocks: [
        ...rest.filter(isMappingBlock),
        ...allBlocks.filter((block) => block.kind === "typeOverrides"),
      ],
    },
  ];
  return sections.filter((section) => section.blocks.length > 0);
}
