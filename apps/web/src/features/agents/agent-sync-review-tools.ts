import {
  agentAccessAllows,
  connectionAgentAccess,
  isCapabilityActive,
  pluginHasBacklog,
  pluginHasCodeHost,
  pluginHasProjectSource,
  pluginHasTeam,
  type PluginConnectionSummary,
  type PluginOverviewGroup,
  type PluginsOverview,
} from "@ajour/shared";
import {
  appControlToolInputSchemas,
  type AgentClientRef,
  type AppControlToolResult,
  type DataToolOutput,
  type TrackerWrite,
} from "@ajour/shared/agent-tools";
import { sourceIdentityKey } from "@ajour/shared/source-identity";
import { showToast, showUndoToast } from "@/components/ui/toast";
import { findWorkItemOrRefuse } from "@/domain/agents/agent-read-model";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import { chatAgentName } from "@/domain/agents/chat-client";
import {
  descriptionAccess,
  descriptionCapabilityOf,
  lossyConversionAllowedFor,
} from "@/domain/backlog/description-sync";
import { getWorkItemSourceKey } from "@/domain/backlog/work-item-hierarchy";
import type {
  LocalWorkItem,
  LocalWorkItemEstimateFieldKey,
} from "@/domain/local-state";
import { connectionStatusIn } from "@/domain/plugins/connection-status";
import {
  heldMessage,
  recordTrackerWrite,
  trackerNameOf,
} from "@/features/agents/agent-tracker-writes";
import { prepareAgentDescription } from "@/features/agents/agent-work-item-tools";
import type { AgentWriteOutcome } from "@/features/agents/agent-write-tools";
import {
  heldEditBlocker,
  heldEditKey,
  heldEditLabel,
  heldSettleSummary,
  sendHeldEdit,
} from "@/features/backlog/held-edit-review";
import { offerSourceWaitingQuestions } from "@/features/projects/source-waiting-tasks";
import {
  describeBacklogSync,
  describeTeamSync,
} from "@/features/settings/plugin-settings-workflow";
import {
  commitSelectedBacklogImports,
  dismissBacklogImportCandidates,
  fetchPluginsOverview,
  importCommittedBacklogItems,
  listBacklogImportCandidates,
  restoreDismissedBacklogImports,
  syncBacklogConnection,
  syncCodeHostConnection,
  updateBacklogImportSelection,
} from "@/lib/app-api";
import { saveSyncedDescription } from "@/lib/description-save";
import { listHeldEdits, type HeldEdit } from "@/lib/held-edits";
import { localStore } from "@/lib/local-store";
import {
  describeProjectSourceSync,
  syncProjectSourceConnection,
} from "@/lib/project-source-sync";
import { syncTeamConnection } from "@/lib/team-sync";
import { reentry, withEventAttribution } from "@/lib/wide-events";

/*
 * Sync review and Sync now for agents (#1171), app control tools (ADR
 * 0042). Each tool runs what the button runs: Settings › Plugins' Sync now
 * (`syncBacklogConnection` and the team, project source and pull request
 * rounds), and Sync review's Send, Keep mine, Take source, Keep local,
 * Accept remote, Dismiss, Sync selected to backlog and Dismiss selected.
 * A write to a tracker goes at once, with no Undo (ADR 0034); a change
 * that stays in Ajour returns an Undo. Discarding a held change drops the
 * user's change with no Undo, so it waits for the Allow card (#1040).
 */

const errorText = (error: unknown) =>
  error instanceof Error && error.message ? error.message : "Unknown error";

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/** The plugin settings, read now: Sync review's blockers depend on them. */
async function readOverview(): Promise<PluginsOverview> {
  try {
    return await fetchPluginsOverview();
  } catch (error) {
    throw new AgentToolRefusal(
      `Ajour couldn't read its plugin settings: ${errorText(error)}`,
    );
  }
}

/** Sync review's reason a held change can't go, in an agent's words. */
const HELD_BLOCKERS = {
  removed: "Its connection was removed, so it can't be sent.",
  paused:
    "Its connection is paused. The user fixes it in Ajour's Settings › Plugins.",
  editingOff:
    "Editing work items is off for its connection. The user turns it on in Ajour's Settings › Plugins.",
} as const;

/** The change as Sync review shows it, in text. */
function heldDetail(
  edit: HeldEdit,
  item: LocalWorkItem | undefined,
  workItems: readonly LocalWorkItem[],
) {
  switch (edit.kind) {
    case "settle":
      return heldSettleSummary(item, workItems);
    case "estimate": {
      const state = item?.estimateSync?.[edit.field];
      return `In Ajour: ${item?.[edit.field] ?? "empty"} · In ${item?.sourceConnectionLabel ?? "the source"}: ${state?.remoteValue ?? state?.baselineValue ?? "empty"}`;
    }
    case "description":
      return item?.description?.trim() || "Empty";
    case "comment":
    case "commentEdit":
      return edit.body;
    case "commentDelete":
      return "The comment stays hidden here until the delete is sent or discarded.";
  }
}

/** The connection's name, as Settings › Plugins shows it. */
function connectionLabelOf(
  overview: PluginsOverview | undefined,
  edit: Pick<HeldEdit, "pluginId" | "connectionId">,
  item: LocalWorkItem | undefined,
) {
  return (
    overview?.connectionGroups
      .find((group) => group.plugin.id === edit.pluginId)
      ?.connections.find((candidate) => candidate.id === edit.connectionId)
      ?.label ??
    item?.sourceConnectionLabel ??
    edit.connectionId
  );
}

/** Why Keep mine can't write the item's text, or undefined when it can. */
function keepMineBlocker(
  item: LocalWorkItem,
  overview: PluginsOverview | undefined,
): string | undefined {
  if (!overview) return undefined;
  const connection = overview.connectionGroups
    .find((group) => group.plugin.id === item.source)
    ?.connections.find((candidate) => candidate.id === item.sourceConnectionId);
  if (
    !connection ||
    !agentAccessAllows(connectionAgentAccess(connection), "readWrite")
  ) {
    return `The user hasn't allowed agents to write to ${trackerNameOf(item)} on this connection: only "source" goes.`;
  }
  const access = descriptionAccess(
    item,
    descriptionCapabilityOf(item, overview),
    lossyConversionAllowedFor(item, overview),
  );
  return access.editable
    ? undefined
    : `${trackerNameOf(item)} can't take this description from Ajour (${access.reason}): only "source" goes.`;
}

const ESTIMATE_FIELDS: readonly LocalWorkItemEstimateFieldKey[] = [
  "originalEstimateHours",
  "remainingEstimateHours",
  "completedEstimateHours",
];

const externalIdOf = (item: LocalWorkItem) =>
  item.sourceExternalId ? { externalId: item.sourceExternalId } : {};

/**
 * `list_held_changes`: Sync review's held changes, description conflicts,
 * estimate issues and staged items, each with the id its write tool
 * takes. Staged items live in the local API: without it, the rest still
 * answers, and `stagedItemsUnavailable` says why.
 */
export async function listHeldChanges(): Promise<
  DataToolOutput<"list_held_changes">
> {
  const overview = await fetchPluginsOverview().catch(() => undefined);
  const { workItems } = localStore.snapshot();
  const itemsById = new Map(workItems.map((item) => [item._id, item]));

  const heldChanges = listHeldEdits(workItems).map((edit) => {
    const item = itemsById.get(edit.itemId);
    const blocker = heldEditBlocker(edit, overview);
    return {
      id: heldEditKey(edit),
      kind: edit.kind,
      label: heldEditLabel(edit),
      workItemId: edit.itemId,
      ...(item ? { title: item.title, ...externalIdOf(item) } : {}),
      connectionId: edit.connectionId,
      connection: connectionLabelOf(overview, edit, item),
      detail: heldDetail(edit, item, workItems),
      ...(blocker && blocker !== "unknown"
        ? { blocked: HELD_BLOCKERS[blocker] }
        : {}),
    };
  });

  const descriptionConflicts = workItems.flatMap((item) => {
    const conflict = item.descriptionSync?.conflict;
    if (!conflict) return [];
    const blocked = keepMineBlocker(item, overview);
    return [
      {
        workItemId: item._id,
        title: item.title,
        ...externalIdOf(item),
        mine: item.description ?? "",
        source: conflict.remoteText ?? "",
        ...(blocked ? { keepMineBlocked: blocked } : {}),
      },
    ];
  });

  const estimateIssues = workItems.flatMap((item) =>
    ESTIMATE_FIELDS.flatMap((field) => {
      const state = item.estimateSync?.[field];
      if (!state?.conflict && !state?.error) return [];
      return [
        {
          workItemId: item._id,
          title: item.title,
          ...externalIdOf(item),
          field,
          ...(state.conflict
            ? {
                conflict: {
                  local: state.conflict.localValue ?? null,
                  remote: state.conflict.remoteValue ?? null,
                  lastSynced: state.conflict.baselineValue ?? null,
                },
              }
            : {}),
          ...(state.error ? { error: state.error.message } : {}),
        },
      ];
    }),
  );

  let staged: Awaited<ReturnType<typeof listBacklogImportCandidates>>;
  try {
    staged = await listBacklogImportCandidates();
  } catch (error) {
    return {
      heldChanges,
      descriptionConflicts,
      estimateIssues,
      stagedItems: [],
      stagedItemsUnavailable: `Ajour couldn't read the staged items: ${errorText(error)}`,
    };
  }
  const bySourceKey = new Map(
    workItems
      .filter((item) => item.sourceId)
      .map((item) => [getWorkItemSourceKey(item), item]),
  );
  const stagedItems = staged.items.map((candidate) => {
    const existing = bySourceKey.get(sourceIdentityKey(candidate));
    return {
      id: candidate.id,
      title: candidate.title,
      externalId: candidate.externalId,
      type: candidate.workItemType,
      connectionId: candidate.connectionId,
      connection: candidate.connectionLabel,
      ...(candidate.projectName ? { projectName: candidate.projectName } : {}),
      ...(candidate.state ? { state: candidate.state } : {}),
      ...(candidate.assignedTo ? { assignedTo: candidate.assignedTo } : {}),
      ...(existing ? { updatesWorkItemId: existing._id } : {}),
    };
  });
  return { heldChanges, descriptionConflicts, estimateIssues, stagedItems };
}

type ConnectionMatch = {
  group: PluginOverviewGroup;
  connection: PluginConnectionSummary;
};

/** The connection named by its id, or else by its name, or a refusal. */
function findConnection(
  overview: PluginsOverview,
  named: string,
): ConnectionMatch {
  const all = overview.connectionGroups.flatMap((group) =>
    group.connections.map((connection) => ({ group, connection })),
  );
  const byId = all.find(({ connection }) => connection.id === named);
  if (byId) return byId;
  const byName = all.filter(
    ({ connection }) =>
      connection.label.trim().toLowerCase() === named.trim().toLowerCase(),
  );
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) {
    throw new AgentToolRefusal(
      `Several connections are named "${named}". Pass one's id: ${byName
        .map(
          ({ group, connection }) =>
            `${connection.id} (${group.plugin.displayName})`,
        )
        .join(", ")}.`,
    );
  }
  throw new AgentToolRefusal(
    all.length > 0
      ? `Ajour has no connection named "${named}". Its connections: ${all
          .map(({ connection }) => `"${connection.label}"`)
          .join(", ")}.`
      : "Ajour has no plugin connection. The user adds one in Ajour's Settings › Plugins.",
  );
}

const timeOf = (at: number) =>
  new Date(at).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });

/**
 * Why a rate limit holds the connection now, as the scheduler holds it
 * (`backlog-sync-tiers.ts`, #1073): no sync before the time the service
 * named, and none before its interval passed since the rate limit, until
 * a full sync clears it. Undefined when none does.
 */
function rateLimitHold(
  group: PluginOverviewGroup,
  connection: PluginConnectionSummary,
  now: number,
): string | undefined {
  const service = group.plugin.displayName;
  if (
    connection.backlogRetryAfterAt !== undefined &&
    now < connection.backlogRetryAfterAt
  ) {
    return `${connection.label} is held by a rate limit: ${service} takes requests again at ${timeOf(connection.backlogRetryAfterAt)}. Sync it after that.`;
  }
  if (connection.backlogRateLimitedAt === undefined) return undefined;
  const from = Math.max(
    connection.backlogRateLimitedAt,
    connection.backlogLastFullSyncAt ?? 0,
  );
  const next = from + connection.autoSyncIntervalMinutes * 60_000;
  return now < next
    ? `${connection.label} met a rate limit at ${service}, so Ajour syncs it only at its interval, next at ${timeOf(next)}. Sync it after that.`
    : undefined;
}

type SyncKind =
  AppControlToolResult<"sync_connection">["syncs"][number]["kind"];

/** The syncs Sync now runs on the connection, in Settings' menu order. */
function syncsOf(
  { group, connection }: ConnectionMatch,
  byAgent: { trigger: "agent" },
): { kind: SyncKind; run: () => Promise<string> }[] {
  const { plugin } = group;
  const pluginId = plugin.id;
  const label = connection.label;
  return [
    ...(pluginHasBacklog(plugin) && isCapabilityActive(group, "connector")
      ? [
          {
            kind: "backlog" as const,
            run: async () =>
              describeBacklogSync(
                await syncBacklogConnection(
                  pluginId,
                  connection.id,
                  undefined,
                  { byAgent: true },
                ),
              ),
          },
        ]
      : []),
    ...(pluginHasTeam(plugin) && isCapabilityActive(group, "team")
      ? [
          {
            kind: "team" as const,
            run: async () =>
              describeTeamSync(
                label,
                await withEventAttribution(byAgent, () =>
                  syncTeamConnection(pluginId, connection.id),
                ),
              ),
          },
        ]
      : []),
    ...(pluginHasProjectSource(plugin) &&
    isCapabilityActive(group, "projectSource")
      ? [
          {
            kind: "projects" as const,
            run: async () => {
              const outcome = await withEventAttribution(byAgent, () =>
                syncProjectSourceConnection(pluginId, connection.id, {
                  trigger: "user",
                }),
              );
              // The user may not be watching: the toast offers the
              // question, as after an automatic sync.
              if (outcome.kind === "applied") {
                offerSourceWaitingQuestions(
                  outcome.label,
                  outcome.waitingQuestions,
                );
              }
              return describeProjectSourceSync(label, outcome);
            },
          },
        ]
      : []),
    ...(pluginHasCodeHost(plugin) && isCapabilityActive(group, "codeHost")
      ? [
          {
            kind: "pullRequests" as const,
            run: async () => {
              const result = await withEventAttribution(byAgent, () =>
                syncCodeHostConnection(pluginId, connection.id),
              );
              return `${label} · ${plural(result.pullRequests.length, "pull request", "pull requests")}`;
            },
          },
        ]
      : []),
  ];
}

/**
 * `sync_connection`: Sync now on a connection of Settings › Plugins, each
 * of its syncs one after the other: its backlog, its team's projects, the
 * projects it manages, and its pull requests, as Deck's Sync does. It is
 * refused as Settings' Sync now is off: plugins off, the plugin
 * unavailable, the connection paused, with the reason its row shows, and
 * while a rate limit holds it. Nothing to undo.
 */
export async function syncConnectionTool(
  rawInput: unknown,
): Promise<AgentWriteOutcome> {
  const input = appControlToolInputSchemas.sync_connection.parse(rawInput);
  const overview = await readOverview();
  if (overview.pluginsEnabled === false) {
    throw new AgentToolRefusal(
      "Plugins are off in Ajour's Settings › Plugins, so no connection syncs.",
    );
  }
  const match = findConnection(overview, input.connection);
  const { group, connection } = match;
  if (group.plugin.unavailableReason) {
    throw new AgentToolRefusal(
      `${connection.label} can't sync: ${group.plugin.unavailableReason}`,
    );
  }
  if (connection.paused) {
    const status = connectionStatusIn(group, connection, true);
    throw new AgentToolRefusal(
      `${connection.label} is paused, so it can't sync. ${status.note ?? connection.paused.message}`,
    );
  }
  const held = rateLimitHold(group, connection, Date.now());
  if (held) throw new AgentToolRefusal(held);
  const syncs = syncsOf(match, { trigger: "agent" });
  if (syncs.length === 0) {
    throw new AgentToolRefusal(
      `${connection.label} has nothing Sync now syncs: its plugin's backlog, projects and pull requests are off or absent.`,
    );
  }

  const done: AppControlToolResult<"sync_connection">["syncs"] = [];
  for (const sync of syncs) {
    try {
      done.push({
        kind: sync.kind,
        outcome: "synced",
        message: await sync.run(),
      });
    } catch (error) {
      done.push({
        kind: sync.kind,
        outcome: "failed",
        message: errorText(error),
      });
    }
  }
  const failed = done.filter((sync) => sync.outcome === "failed").length;
  return {
    output: {
      connectionId: connection.id,
      connection: connection.label,
      syncs: done,
    },
    undoToken: null,
    action:
      failed === 0
        ? `Synced ${connection.label}`
        : failed === done.length
          ? `Couldn't sync ${connection.label}`
          : `Synced ${connection.label}, ${plural(failed, "sync", "syncs")} failed`,
    objectId: connection.id,
    objectTitle: connection.label,
    undoSubject: "connection",
  };
}

/** The held change with that id, as Sync review lists it now. */
function findHeldChange(id: string) {
  return listHeldEdits(localStore.snapshot().workItems).find(
    (edit) => heldEditKey(edit) === id,
  );
}

/**
 * What became of a held change Ajour sent, read from the item after: held
 * again, a description or estimate the tracker changed meanwhile, now a
 * conflict, or a write that failed. Anything else went.
 */
function sentOutcome(
  edit: HeldEdit,
  before: LocalWorkItem | undefined,
): Pick<AppControlToolResult<"send_held_change">, "outcome" | "message"> {
  const item = localStore
    .snapshot()
    .workItems.find((candidate) => candidate._id === edit.itemId);
  const tracker = item ? trackerNameOf(item) : "its tracker";
  if (findHeldChange(heldEditKey(edit))) {
    return { outcome: "held", message: heldMessage(item) };
  }
  if (edit.kind === "description") {
    if (item?.descriptionSync?.conflict && !before?.descriptionSync?.conflict) {
      return {
        outcome: "conflict",
        message: `A change in ${tracker} touches the same lines, so nothing was written there. Sync review now lists it as a description conflict.`,
      };
    }
    const failure = item?.descriptionSync?.writeError;
    if (failure && failure !== before?.descriptionSync?.writeError) {
      return { outcome: "failed", message: failure.message };
    }
  }
  if (edit.kind === "estimate") {
    const state = item?.estimateSync?.[edit.field];
    if (state?.conflict) {
      return {
        outcome: "conflict",
        message: `${tracker} changed the estimate too. Sync review now lists it as an estimate issue.`,
      };
    }
    if (state?.error)
      return { outcome: "failed", message: state.error.message };
  }
  return {
    outcome: "sent",
    message: `Sent to ${tracker}. If ${tracker} refuses it, Ajour shows the user why.`,
  };
}

/**
 * `send_held_change`: Send on a held change of Sync review, through the
 * same `sendHeldEdit`: the change goes as it would have, with its conflict
 * checks. It goes to the tracker at once, with no Undo (ADR 0034), and
 * needs "Read and write" on its connection, as the agent's other tracker
 * writes do. Refused while Sync review's Send is off.
 */
export async function sendHeldChangeTool(
  rawInput: unknown,
): Promise<AgentWriteOutcome> {
  const { id } = appControlToolInputSchemas.send_held_change.parse(rawInput);
  const asAgent = reentry({ trigger: "agent" });
  const overview = await readOverview();
  const edit = findHeldChange(id);
  if (!edit) {
    throw new AgentToolRefusal(
      "Sync review holds no change with that id. Call list_held_changes for the ids.",
    );
  }
  const blocker = heldEditBlocker(edit, overview);
  if (blocker && blocker !== "unknown") {
    throw new AgentToolRefusal(HELD_BLOCKERS[blocker]);
  }
  const before = localStore
    .snapshot()
    .workItems.find((candidate) => candidate._id === edit.itemId);
  const connection = overview.connectionGroups
    .find((group) => group.plugin.id === edit.pluginId)
    ?.connections.find((candidate) => candidate.id === edit.connectionId);
  if (
    !connection ||
    !agentAccessAllows(connectionAgentAccess(connection), "readWrite")
  ) {
    throw new AgentToolRefusal(
      `The user hasn't allowed agents to write on the "${connection?.label ?? edit.connectionId}" connection. They can set "Agent access" to "Read and write" on it in Ajour's Settings, under Plugins.`,
    );
  }

  // The change is the one the user (or an agent) made and Ajour held: the
  // record of MCP writes, which marks an agent's own changes in Activity,
  // leaves it out.
  const sent = await asAgent(() => sendHeldEdit(edit));
  const outcome = sent
    ? { outcome: "failed" as const, message: sent.failed }
    : sentOutcome(edit, before);
  const subject = before?.title ?? "an item no longer in the backlog";
  return {
    output: {
      id,
      kind: edit.kind,
      workItemId: edit.itemId,
      ...(before ? { title: before.title } : {}),
      ...outcome,
    },
    undoToken: null,
    action:
      outcome.outcome === "sent"
        ? `Sent the held ${heldEditLabel(edit).toLowerCase()} of ${subject}`
        : `Couldn't send the held ${heldEditLabel(edit).toLowerCase()} of ${subject}`,
    objectId: edit.itemId,
    objectTitle: subject,
    undoSubject: "backlog item",
  };
}

/** What a Keep mine save says, as the agent's other description writes do. */
function keepMineWrite(
  result: Awaited<ReturnType<typeof saveSyncedDescription>>,
  item: LocalWorkItem,
): TrackerWrite {
  const tracker = trackerNameOf(item);
  switch (result.kind) {
    case "written":
      return { outcome: "written", message: `Written to ${tracker}.` };
    case "agreed":
      return {
        outcome: "written",
        message: `${tracker} already had this text.`,
      };
    case "conflict":
      return {
        outcome: "failed",
        message: `${tracker} changed the description again, so nothing was written there. The conflict stays in Sync review, with its new text.`,
      };
    case "held":
      return { outcome: "held", message: heldMessage(item) };
    case "failed":
      return {
        outcome: "failed",
        message: `Not written to ${tracker}: ${result.message}`,
      };
  }
}

/**
 * `resolve_description_conflict`: Keep mine or Take source on a
 * description conflict. Keep mine writes Ajour's text to the tracker at
 * once, with no Undo (ADR 0034), through the same `saveSyncedDescription`
 * and the checks an agent's description edit has; the connection's
 * "Allow lossy conversion" stands for the user's confirmation of a loss.
 * Take source stays in Ajour, with Undo.
 */
export async function resolveDescriptionConflictTool(
  rawInput: unknown,
  client: AgentClientRef,
): Promise<AgentWriteOutcome> {
  const input =
    appControlToolInputSchemas.resolve_description_conflict.parse(rawInput);
  const asAgent = reentry({ trigger: "agent" });
  const item = findWorkItemOrRefuse(localStore.snapshot(), input.item);
  if (!item.descriptionSync?.conflict) {
    throw new AgentToolRefusal(
      "This item's description has no conflict. Call list_held_changes for those that do.",
    );
  }
  const outcomeOf = (
    undoToken: string | null,
    action: string,
    trackerWrite?: TrackerWrite,
  ): AgentWriteOutcome => {
    const after = findWorkItemOrRefuse(localStore.snapshot(), item._id);
    return {
      output: {
        workItemId: after._id,
        title: after.title,
        description: after.description ?? "",
        ...(trackerWrite ? { trackerWrite } : {}),
      },
      undoToken,
      action,
      objectId: after._id,
      objectTitle: after.title,
      undoSubject: "backlog item",
    };
  };

  if (input.keep === "source") {
    const undoToken = localStore.takeSourceDescriptionWithUndo(item._id);
    return outcomeOf(
      undoToken,
      `Took the source's description of ${item.title}`,
    );
  }
  const { allowedLoss } = await prepareAgentDescription(
    item,
    item.description ?? "",
  );
  const result = await asAgent(() =>
    withEventAttribution({ trigger: "agent" }, () =>
      saveSyncedDescription(item._id, "keepMine", allowedLoss, true, {
        trigger: "agent",
      }),
    ),
  );
  if (result.kind === "written") {
    recordTrackerWrite(item, ["description"], chatAgentName(client));
  }
  const trackerWrite = keepMineWrite(result, item);
  return outcomeOf(
    null,
    trackerWrite.outcome === "written"
      ? `Kept Ajour's description of ${item.title}`
      : `Couldn't keep Ajour's description of ${item.title}`,
    trackerWrite,
  );
}

/**
 * `resolve_estimate_conflict`: Keep local, Accept remote or Dismiss on an
 * estimate issue, through the same store actions, with Undo. Keep local's
 * value goes to the tracker once the Undo toast closes, as any estimate
 * change does. Keep local and Accept remote need a conflict; Dismiss ends
 * a failed upload's issue too.
 */
export function resolveEstimateConflictTool(
  rawInput: unknown,
): Promise<AgentWriteOutcome> {
  const input =
    appControlToolInputSchemas.resolve_estimate_conflict.parse(rawInput);
  const item = findWorkItemOrRefuse(localStore.snapshot(), input.item);
  const state = item.estimateSync?.[input.field];
  if (!state?.conflict && !(input.choice === "dismiss" && state?.error)) {
    throw new AgentToolRefusal(
      state?.error
        ? "This estimate's upload failed, with no conflict: only dismiss ends its issue."
        : "This estimate has no conflict. Call list_held_changes for those that do.",
    );
  }
  const { undoToken } = localStore.runWithUndo(() => {
    switch (input.choice) {
      case "keepLocal":
        return localStore.keepLocalEstimateConflict(item._id, input.field);
      case "acceptRemote":
        return localStore.acceptRemoteEstimateValue(item._id, input.field);
      case "dismiss":
        return localStore.dismissEstimateIssue(item._id, input.field);
    }
  });
  const after = findWorkItemOrRefuse(localStore.snapshot(), item._id);
  const verb = {
    keepLocal: "Kept Ajour's",
    acceptRemote: "Took the source's",
    dismiss: "Dismissed the issue of the",
  }[input.choice];
  return Promise.resolve({
    output: {
      workItemId: after._id,
      title: after.title,
      field: input.field,
      value: after[input.field] ?? null,
    },
    undoToken,
    action: `${verb} estimate of ${after.title}`,
    objectId: after._id,
    objectTitle: after.title,
    undoSubject: "backlog item",
  });
}

/** The staged items with these ids, or a refusal naming those Sync review lacks. */
async function stagedItemsOrRefuse(ids: readonly string[]) {
  let listed: Awaited<ReturnType<typeof listBacklogImportCandidates>>;
  try {
    listed = await listBacklogImportCandidates();
  } catch (error) {
    throw new AgentToolRefusal(
      `Ajour couldn't read the staged items: ${errorText(error)}`,
    );
  }
  const known = new Set(listed.items.map((item) => item.id));
  const missing = ids.filter((id) => !known.has(id));
  if (missing.length > 0) {
    throw new AgentToolRefusal(
      `Sync review has no staged item ${missing.join(", ")}. Call list_held_changes for the ids.`,
    );
  }
  return listed.items;
}

/**
 * `import_staged_items`: Sync selected to backlog, for these staged items
 * alone. The user's own selection of other items is put back after. The
 * import stays in Ajour: its Undo takes the items back out of the backlog,
 * and the next sync stages them again.
 */
export async function importStagedItemsTool(
  rawInput: unknown,
): Promise<AgentWriteOutcome> {
  const { ids } =
    appControlToolInputSchemas.import_staged_items.parse(rawInput);
  const asAgent = reentry({ trigger: "agent" });
  const staged = await stagedItemsOrRefuse(ids);
  const wanted = new Set(ids);
  const othersSelected = staged
    .filter((item) => item.selected && !wanted.has(item.id))
    .map((item) => item.id);
  const toSelect = staged
    .filter((item) => !item.selected && wanted.has(item.id))
    .map((item) => item.id);

  let committed: Awaited<ReturnType<typeof commitSelectedBacklogImports>>;
  try {
    if (othersSelected.length > 0) {
      await updateBacklogImportSelection(othersSelected, false);
    }
    if (toSelect.length > 0) await updateBacklogImportSelection(toSelect, true);
    committed = await commitSelectedBacklogImports();
  } catch (error) {
    // The user's selection, as it was.
    await Promise.allSettled([
      ...(toSelect.length > 0
        ? [updateBacklogImportSelection(toSelect, false)]
        : []),
      ...(othersSelected.length > 0
        ? [updateBacklogImportSelection(othersSelected, true)]
        : []),
    ]);
    throw new AgentToolRefusal(
      `Ajour couldn't import the staged items: ${errorText(error)}`,
    );
  }
  if (othersSelected.length > 0) {
    await updateBacklogImportSelection(othersSelected, true).catch(
      () => undefined,
    );
  }

  const { result, undoToken } = asAgent(() =>
    localStore.runWithUndo(() => importCommittedBacklogItems(committed.items)),
  );
  const keys = new Set(committed.items.map((item) => sourceIdentityKey(item)));
  const workItems = localStore
    .snapshot()
    .workItems.filter((item) => {
      const key = getWorkItemSourceKey(item);
      return key !== undefined && keys.has(key);
    })
    .map((item) => ({
      workItemId: item._id,
      title: item.title,
      ...externalIdOf(item),
    }));
  const subject =
    workItems.length === 1
      ? workItems[0]!.title
      : plural(committed.items.length, "staged item", "staged items");
  return {
    output: {
      importedCount: result.importedCount,
      updatedCount: result.updatedCount,
      workItems,
    },
    undoToken,
    action: `Imported ${subject}`,
    objectId: workItems[0]?.workItemId ?? ids[0]!,
    objectTitle: subject,
    undoSubject: "backlog item",
  };
}

/**
 * `dismiss_staged_items`: Dismiss selected, for these staged items. The
 * dismissal lives in the local API, whose Undo the user's toast offers, as
 * Sync review's does; the agent's `undo` reaches only the window's own
 * store, so its undoToken is null.
 */
export async function dismissStagedItemsTool(
  rawInput: unknown,
  client: AgentClientRef,
): Promise<AgentWriteOutcome> {
  const { ids } =
    appControlToolInputSchemas.dismiss_staged_items.parse(rawInput);
  const staged = await stagedItemsOrRefuse(ids);
  let dismissed: Awaited<ReturnType<typeof dismissBacklogImportCandidates>>;
  try {
    dismissed = await dismissBacklogImportCandidates([...ids]);
  } catch (error) {
    throw new AgentToolRefusal(
      `Ajour couldn't dismiss the staged items: ${errorText(error)}`,
    );
  }
  const { dismissedCount, undoToken: restoreToken } = dismissed;
  const subject =
    ids.length === 1
      ? (staged.find((item) => item.id === ids[0])?.title ?? "a staged item")
      : plural(dismissedCount, "staged item", "staged items");
  const action = `Dismissed ${subject}`;
  if (restoreToken) {
    showUndoToast({
      title: `${chatAgentName(client)}: ${action}`,
      onUndo: () =>
        void restoreDismissedBacklogImports(restoreToken).then(
          (result) => {
            if (result !== "restored") {
              showToast(
                "Can't undo. The staged items changed after that action.",
              );
            }
          },
          (error: unknown) => showToast(errorText(error)),
        ),
    });
  }
  return {
    output: { dismissedCount },
    undoToken: null,
    action,
    objectId: ids[0]!,
    objectTitle: subject,
    undoSubject: "staged item",
  };
}
