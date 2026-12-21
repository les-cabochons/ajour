import { ZodError } from "zod";
import {
  appControlReadToolInputSchemas,
  appControlWriteToolInputSchemas,
  readToolInputSchemas,
  type AgentClientRef,
  type AppControlReadToolName,
  type AppControlWriteToolName,
  type BridgeToolCall,
  type BridgeToolResult,
  type DataToolOutput,
  type ReadToolName,
} from "@ajour/shared/agent-tools";
import {
  DECK_CLIENT_DRAFT_COMMENT_TOOL,
  DECK_DRAFT_COMMENT_TOOL,
  DECK_LIST_PULL_REQUESTS_TOOL,
  deckClientDraftCommentCallSchema,
  deckDraftCommentCallSchema,
  deckListPullRequestsInputSchema,
} from "@ajour/shared/deck";
import {
  getSpecForAgent,
  listSpecsForAgent,
  workItemProcessFields,
} from "@/domain/agents/agent-spec-reads";
import {
  findEntriesForAgent,
  findWorkItemOrRefuse,
  getLastSavedEntryForAgent,
  getWeekChangesForAgent,
  getWeekLinesForAgent,
  getWeekStatusForAgent,
  getWorkItemForAgent,
  listProjectsForAgent,
  listTimeEntriesForAgent,
  listWorkItemsForAgent,
  readRunningTimer,
  weekNeedsPluginNames,
} from "@/domain/agents/agent-read-model";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import { diffEntriesForReceipt } from "@/domain/agents/entry-receipt";
import type { LocalAppState } from "@/domain/local-state";
import { listPullRequestsForAgent } from "@/domain/deck/agent-pull-requests";
import { draftOnOtherHead } from "@/domain/deck/draft-review";
import { selectVisiblePullRequests } from "@/domain/pull-requests/pull-request-lifecycle";
import { getWeekDates } from "@/domain/time/local-date";
import { LockedWeekError } from "@/domain/time/locked-weeks";
import {
  COMMENT_WRITE_TOOLS,
  listCommentsForAgent,
  postCommentForAgent,
  runCommentWriteTool,
  type CommentWriteTool,
} from "@/features/agents/agent-comment-tools";
import {
  ENTRY_WRITE_TOOLS,
  runEntryWriteTool,
  type AgentWriteOutcome,
  type EntryWriteTool,
} from "@/features/agents/agent-write-tools";
import { readAgentProcess } from "@/features/agents/agent-process";
import {
  isProjectWriteTool,
  loadProjectToolContext,
  runProjectWriteTool,
} from "@/features/agents/agent-project-tools";
import {
  CALENDAR_WRITE_TOOLS,
  listCalendarSuggestions,
  prepareCalendarWrite,
  type CalendarWriteTool,
} from "@/features/agents/agent-calendar-tools";
import { rememberAgentWrite, runAgentUndo } from "@/features/agents/agent-undo";
import {
  createsInTracker,
  runCreateInTracker,
} from "@/features/agents/agent-create-tools";
import {
  ITEM_REFERENCE_TOOLS,
  withResolvedItem,
  withResolvedParent,
} from "@/features/agents/agent-item-references";
import {
  WITH_WRITE_TOOLS,
  runWithWriteTool,
  type WithWriteTool,
} from "@/features/agents/agent-with-tools";
import { runRefreshTool } from "@/features/agents/agent-refresh-tools";
import { runScheduledTaskTool } from "@/features/agents/agent-scheduled-task-tools";
import {
  dismissStagedItemsTool,
  importStagedItemsTool,
  listHeldChanges,
  resolveDescriptionConflictTool,
  resolveEstimateConflictTool,
  sendHeldChangeTool,
  syncConnectionTool,
} from "@/features/agents/agent-sync-review-tools";
import {
  getPreferencesTool,
  prepareUpdatePreferences,
} from "@/features/agents/agent-preference-tools";
import { WORKFLOW_STATE_TOOLS } from "@/features/agents/agent-workflow-state-tools";
import {
  isDeckWriteTool,
  runDeckWriteTool,
} from "@/features/agents/agent-deck-tools";
import {
  WORK_ITEM_WRITE_TOOLS,
  runWorkItemWriteTool,
  type WorkItemWriteTool,
} from "@/features/agents/agent-work-item-tools";
import {
  isTaskWriteTool,
  loadTaskToolContext,
  runTaskWriteTool,
} from "@/features/agents/agent-task-tools";
import {
  NO_PROPERTY_PLUGINS,
  type PropertyPlugins,
} from "@/domain/projects/plugin-properties";
import { listPropertyPlugins } from "@/lib/plugin-project-properties";
import { offerUndo } from "@/features/feedback/undo-toast";
import { chatAgentName } from "@/domain/agents/chat-client";
import { receiveAgentTurnEvent } from "@/lib/agent-turns";
import { getUncheckedChangeIds } from "@/lib/commit-selection";
import { getCachedPluginsOverview, getPluginsOverview } from "@/lib/app-api";
import { localStore } from "@/lib/local-store";
import { StaleWindowError } from "@/lib/stale-window-error";
import { withinDeadline } from "@/lib/within-deadline";
import { getIsoWeekDates, todayIsoDate } from "@/lib/utils";
import { AGENT_TURN_ACTION_TEXT_MAX } from "@ajour/shared/agent-runs";
import type { AjourCatalog } from "@ajour/wide-events/catalog.ts";
import type { Unit } from "@ajour/wide-events";
import { reentry } from "@/lib/wide-events";

/**
 * Runs the data tools and app control tools an agent calls through the
 * local API's bridge. Inputs are validated again here: the renderer does
 * not trust the API's parsing. A refusal returns a sentence the agent can
 * act on. A write the local store refuses because it would change a
 * submitted week, or because another window changed the submitted weeks,
 * returns its reason the same way. Anything else throws, and the bridge
 * reports it as a failure.
 */

function isReadTool(tool: string): tool is ReadToolName {
  return Object.hasOwn(readToolInputSchemas, tool);
}

function formatZodError(error: ZodError) {
  return error.issues
    .map((issue) =>
      issue.path.length > 0
        ? `${issue.path.join(".")}: ${issue.message}`
        : issue.message,
    )
    .join(" ");
}

/**
 * Project and task properties are optional context; without them the tool
 * still answers. The overview call counts as failed on the tool call's event.
 */
function loadPropertyPlugins() {
  return listPropertyPlugins().catch(() => NO_PROPERTY_PLUGINS);
}

/**
 * How long naming reads wait for the plugins that name tasks: well inside
 * the bridge's 10-second timeout, since discovery can wait behind a plugin
 * install while the projects themselves are local.
 */
export const PLUGIN_NAMES_DEADLINE_MS = 2_000;

/**
 * The plugins that name tasks, read fresh. On a failure or
 * past PLUGIN_NAMES_DEADLINE_MS, undefined: a task a plugin may rename reads
 * `unknown` instead of its own name. The window's cached overview is never
 * used here, since it can name a task after a plugin the API has replaced.
 */
function loadNamingPlugins(): Promise<PropertyPlugins | undefined> {
  return withinDeadline(listPropertyPlugins(), PLUGIN_NAMES_DEADLINE_MS);
}

/** Refuse missing names only when a task in the week could be renamed. */
async function requireNamingPlugins(
  weekDates: string[],
): Promise<PropertyPlugins> {
  const plugins = await loadNamingPlugins();
  if (!plugins && weekNeedsPluginNames(localStore.snapshot(), weekDates))
    throw new AgentToolRefusal(
      "Ajour couldn't read the plugins' task names. Try again.",
    );
  return plugins ?? NO_PROPERTY_PLUGINS;
}

/** Each read tool, typed against its output schema. */
const readTools: {
  [Name in ReadToolName]: (
    rawInput: unknown,
  ) => DataToolOutput<Name> | Promise<DataToolOutput<Name>>;
} = {
  get_running_timer: () => ({
    running: readRunningTimer(localStore.snapshot(), Date.now()),
  }),
  list_time_entries: (rawInput) =>
    listTimeEntriesForAgent(
      localStore.snapshot(),
      readToolInputSchemas.list_time_entries.parse(rawInput),
      Date.now(),
    ),
  list_projects: async (rawInput) => {
    const input = readToolInputSchemas.list_projects.parse(rawInput);
    return listProjectsForAgent(
      localStore.snapshot(),
      await loadNamingPlugins(),
      input,
    );
  },
  list_work_items: (rawInput) =>
    listWorkItemsForAgent(
      localStore.snapshot(),
      readToolInputSchemas.list_work_items.parse(rawInput),
      Date.now(),
    ),
  get_work_item: async (rawInput) => {
    const { item } = readToolInputSchemas.get_work_item.parse(rawInput);
    const { state, process } = await readAgentProcess("withSettings");
    const output = getWorkItemForAgent(state, item, Date.now());
    return {
      ...output,
      ...workItemProcessFields(process, findWorkItemOrRefuse(state, item)),
    };
  },
  list_specs: async (rawInput) => {
    const input = readToolInputSchemas.list_specs.parse(rawInput);
    const { state, process } = await readAgentProcess("always");
    return listSpecsForAgent(state, process, input);
  },
  get_spec: async (rawInput) => {
    const input = readToolInputSchemas.get_spec.parse(rawInput);
    const { state, process } = await readAgentProcess("always");
    return getSpecForAgent(state, process, input.item, input);
  },
  list_work_item_comments: listCommentsForAgent,
  get_week_changes: async (rawInput) => {
    const input = readToolInputSchemas.get_week_changes.parse(rawInput);
    const weekDates = getIsoWeekDates(input.weekOf);
    const propertyPlugins = await requireNamingPlugins(weekDates);
    return getWeekChangesForAgent(localStore.snapshot(), {
      weekDates,
      onlyChecked: input.onlyChecked,
      uncheckedIds: getUncheckedChangeIds(weekDates[0]!),
      propertyPlugins,
    });
  },
  get_week_status: async (rawInput) => {
    const input = readToolInputSchemas.get_week_status.parse(rawInput);
    const weekDates = getWeekDates(input.weekOf);
    const propertyPlugins = await requireNamingPlugins(weekDates);
    return getWeekStatusForAgent(localStore.snapshot(), {
      weekDates,
      today: todayIsoDate(),
      propertyPlugins,
    });
  },
  // get_week_lines (#533): the Commit page's lines, with its week dates.
  get_week_lines: async (rawInput) => {
    const input = readToolInputSchemas.get_week_lines.parse(rawInput);
    const propertyPlugins = await requireNamingPlugins(
      getIsoWeekDates(input.weekOf),
    );
    return getWeekLinesForAgent(localStore.snapshot(), {
      weekDates: getIsoWeekDates(input.weekOf),
      groupBy: input.groupBy,
      from: input.from,
      to: input.to,
      propertyPlugins,
      now: Date.now(),
    });
  },
  // Reads for the terminal (#532).
  find_entries: (rawInput) =>
    findEntriesForAgent(
      localStore.snapshot(),
      readToolInputSchemas.find_entries.parse(rawInput),
      Date.now(),
    ),
  get_last_saved_entry: (rawInput) => {
    readToolInputSchemas.get_last_saved_entry.parse(rawInput);
    return getLastSavedEntryForAgent(localStore.snapshot());
  },
  // The Day and Week pages' calendar suggestions (#1167).
  list_calendar_suggestions: listCalendarSuggestions,
};

/**
 * Each app control tool that reads (ADR 0042), by name: a new one in
 * `appControlReadToolInputSchemas` fails the typecheck until it has its
 * runner. It answers as a read tool does, with no Undo.
 */
const appControlReadTools: {
  [Name in AppControlReadToolName]: (
    rawInput: unknown,
  ) => Promise<DataToolOutput<Name>>;
} = {
  get_preferences: getPreferencesTool,
  list_held_changes: (rawInput) => {
    appControlReadToolInputSchemas.list_held_changes.parse(rawInput);
    return listHeldChanges();
  },
};

/**
 * An app control write that does all its work as it runs, such as Run now
 * or a Sync review button: its outcome is ready once it ends.
 */
function writtenFirst(
  run: (
    rawInput: unknown,
    client: AgentClientRef,
  ) => Promise<AgentWriteOutcome>,
) {
  return async (rawInput: unknown, client: AgentClientRef) => {
    const outcome = await run(rawInput, client);
    return () => outcome;
  };
}

/**
 * Each app control tool that writes (ADR 0042), by name: a new one in
 * `appControlWriteToolInputSchemas` fails the typecheck until it has its
 * runner. A runner first does what may wait, such as saving the settings
 * the desktop app keeps (#1170), then returns the write, which runs as the
 * agent's on the state as it is then.
 */
const appControlWriteTools: {
  [Name in AppControlWriteToolName]: (
    rawInput: unknown,
    client: AgentClientRef,
  ) => Promise<() => AgentWriteOutcome>;
} = {
  run_scheduled_task: writtenFirst(runScheduledTaskTool),
  // Sync now and Sync review (#1171).
  sync_connection: writtenFirst(syncConnectionTool),
  send_held_change: writtenFirst(sendHeldChangeTool),
  resolve_description_conflict: writtenFirst(resolveDescriptionConflictTool),
  resolve_estimate_conflict: writtenFirst(resolveEstimateConflictTool),
  import_staged_items: writtenFirst(importStagedItemsTool),
  dismiss_staged_items: writtenFirst(dismissStagedItemsTool),
  update_preferences: prepareUpdatePreferences,
  add_workflow_state: async (rawInput) => () =>
    WORKFLOW_STATE_TOOLS.add_workflow_state(rawInput),
  rename_workflow_state: async (rawInput) => () =>
    WORKFLOW_STATE_TOOLS.rename_workflow_state(rawInput),
  move_workflow_state: async (rawInput) => () =>
    WORKFLOW_STATE_TOOLS.move_workflow_state(rawInput),
  delete_workflow_state: async (rawInput) => () =>
    WORKFLOW_STATE_TOOLS.delete_workflow_state(rawInput),
};

function isAppControlReadTool(tool: string): tool is AppControlReadToolName {
  return Object.hasOwn(appControlReadToolInputSchemas, tool);
}

function isAppControlWriteTool(tool: string): tool is AppControlWriteToolName {
  return Object.hasOwn(appControlWriteToolInputSchemas, tool);
}

function isEntryWriteTool(tool: string): tool is EntryWriteTool {
  return (ENTRY_WRITE_TOOLS as readonly string[]).includes(tool);
}

function isWorkItemWriteTool(tool: string): tool is WorkItemWriteTool {
  return (WORK_ITEM_WRITE_TOOLS as readonly string[]).includes(tool);
}

function isWithWriteTool(tool: string): tool is WithWriteTool {
  return (WITH_WRITE_TOOLS as readonly string[]).includes(tool);
}

function isCalendarWriteTool(tool: string): tool is CalendarWriteTool {
  return (CALENDAR_WRITE_TOOLS as readonly string[]).includes(tool);
}

function isCommentWriteTool(tool: string): tool is CommentWriteTool {
  return (COMMENT_WRITE_TOOLS as readonly string[]).includes(tool);
}

/**
 * A write a timesheet chat's turn made (the agent panel): the window tells
 * the chat itself, as one action of the turn. An entry write carries its
 * receipt, the entries it changed from `before`, and its Undo; a write that
 * started a chat names it, for the line's Open; any other write is its
 * line alone.
 */
function reportTurnWrite(
  call: BridgeToolCall,
  outcome: Pick<AgentWriteOutcome, "action" | "undoToken" | "chat">,
  before: LocalAppState | undefined,
) {
  const { turn } = call;
  if (!turn) return;
  const receipt = before
    ? diffEntriesForReceipt(before, localStore.snapshot())
    : { entries: [], count: 0 };
  receiveAgentTurnEvent({
    type: "action",
    turnId: turn.turnId,
    conversationId: turn.conversationId,
    action: {
      id: call.requestId,
      kind: "timesheet",
      text: outcome.action.slice(0, AGENT_TURN_ACTION_TEXT_MAX),
      ...(receipt.count > 0
        ? { entries: receipt.entries, entryCount: receipt.count }
        : {}),
      ...(outcome.undoToken ? { undoToken: outcome.undoToken } : {}),
      ...(outcome.chat ? { chat: outcome.chat } : {}),
    },
  });
}

/**
 * Shows the Undo toast with the client's name and builds the result, whose
 * output carries the toast's token for the undo tool. A tracker write, which
 * went at once with no token (ADR 0034), shows no toast. A timesheet chat's
 * write also shows in its chat, with the entries it changed since `before`.
 */
function finishWrite(
  call: BridgeToolCall,
  outcome: AgentWriteOutcome,
  unit: AgentToolUnit | undefined,
  before?: LocalAppState,
): BridgeToolResult {
  unit?.set({ agent_tool: { undo_offered: outcome.undoToken !== null } });
  rememberAgentWrite(outcome, call.client.id);
  // A tracker write went at once (ADR 0034): it has no Undo toast.
  if (outcome.undoToken) {
    offerUndo(outcome.undoToken, {
      // A chat's write is named by its agent alone: "Claude Code: Edited 5 entries".
      title: `${chatAgentName(call.client)}: ${outcome.action}`,
      subject: outcome.undoSubject,
    });
  }
  reportTurnWrite(call, outcome, before);
  return {
    requestId: call.requestId,
    ok: true,
    output: { ...outcome.output, undoToken: outcome.undoToken },
    activity: {
      action: outcome.action,
      objectId: outcome.objectId,
      objectTitle: outcome.objectTitle,
    },
  };
}

/**
 * A draft comment Deck's chat adds (#796): the draft review lives here, in
 * the window's local state (#784), so the local API hands it over. It goes
 * on the head the draft's other comments are on, never another. The bridge
 * runs it only once the local API granted the window's claim of the call,
 * which it does only while the call's turn runs (ADR 0024).
 */
function addDeckDraftComment(call: BridgeToolCall): BridgeToolResult {
  const input = deckDraftCommentCallSchema.parse(call.input);
  const ref = {
    pluginId: input.pluginId,
    connectionId: input.connectionId,
    repository: input.repository,
    number: input.number,
  };
  if (
    draftOnOtherHead(
      localStore.snapshot().deckDraftReviews ?? [],
      ref,
      input.headSha,
    )
  ) {
    throw new AgentToolRefusal(
      "The user's draft review is on another head of this pull request, so Ajour added nothing. Tell the user to refresh the page.",
    );
  }
  const comment = localStore.addDraftComment(ref, {
    headSha: input.headSha,
    anchor: input.anchor,
    body: input.body,
    lineText: input.lineText,
  });
  if (!comment) throw new AgentToolRefusal("The draft comment is blank.");
  return {
    requestId: call.requestId,
    ok: true,
    output: { draftId: comment.id },
  };
}

/**
 * A client's draft comment (#982), named by the client the API says made
 * the call: the user reads, edits and sends it with Finish review. A
 * chat's comment is named by its agent alone, and shows as a line of its
 * turn (#1172).
 */
function addClientDraftComment(call: BridgeToolCall): BridgeToolResult {
  const input = deckClientDraftCommentCallSchema.parse(call.input);
  const ref = {
    pluginId: input.pluginId,
    connectionId: input.connectionId,
    repository: input.repository,
    number: input.number,
  };
  if (
    draftOnOtherHead(
      localStore.snapshot().deckDraftReviews ?? [],
      ref,
      input.headSha,
    )
  ) {
    throw new AgentToolRefusal(
      "The user's draft review of this pull request is on another head, so Ajour added nothing. Call list_pull_requests for its current head, or tell the user to finish or discard their draft.",
    );
  }
  // The comment stays in Ajour until the user sends the review, so the
  // chat's line gets an Undo, as every write that stays in Ajour does
  // (ADR 0042).
  const { result: added, undoToken } = localStore.runWithUndo(() =>
    localStore.addClientDraftComment(ref, {
      headSha: input.headSha,
      anchor: input.anchor,
      body: input.body,
      lineText: input.lineText,
      source: {
        client: chatAgentName(call.client),
        ...(input.review ? { review: input.review } : {}),
      },
    }),
  );
  if (!added) throw new AgentToolRefusal("The draft comment is blank.");
  if (!added.existing) {
    reportTurnWrite(
      call,
      { action: "Added a draft comment", undoToken },
      undefined,
    );
  }
  return {
    requestId: call.requestId,
    ok: true,
    output: { draftId: added.comment.id, alreadyInDraft: added.existing },
  };
}

/** Deck's list, as the window shows it, for a client the user created (#981). */
async function listDeckPullRequests(
  call: BridgeToolCall,
): Promise<BridgeToolResult> {
  const input = deckListPullRequestsInputSchema.parse(call.input);
  const now = Date.now();
  const visible = selectVisiblePullRequests(
    localStore.snapshot().pullRequests ?? [],
    getCachedPluginsOverview() ?? (await getPluginsOverview()),
    now,
  );
  return {
    requestId: call.requestId,
    ok: true,
    output: { pullRequests: listPullRequestsForAgent(visible, now, input) },
  };
}

/** The bridge's `agent_tool.call` job, which it hands the call it runs. */
type AgentToolUnit = Unit<AjourCatalog, "agent_tool.call">;

export async function runAgentToolCall(
  bridgeCall: BridgeToolCall,
  unit?: AgentToolUnit,
): Promise<BridgeToolResult> {
  let call = bridgeCall;
  const refuse = (error: string): BridgeToolResult => ({
    requestId: call.requestId,
    ok: false,
    error,
  });
  // The bridge runs the call as a job: its writes after an `await` run in
  // it again, so they fold into its one event. The agent's attribution
  // covers only the synchronous work inside each `asAgent`: in a work item
  // write, only the code before its first `await`. The writes it makes after
  // an `await` are attributed by their own `reentry` in
  // agent-work-item-tools.ts, so a new write there needs one too, or it is
  // recorded as the user's.
  const asAgent = reentry({ trigger: "agent" });
  const tool = call.tool;

  try {
    // A work item tool's `item` may be its tracker's reference: from here
    // on, it is Ajour's id of the item it names (#1068).
    if (ITEM_REFERENCE_TOOLS.has(tool))
      call = { ...call, input: await withResolvedItem(call.input) };
    if (isReadTool(tool)) {
      return {
        requestId: call.requestId,
        ok: true,
        output: await readTools[tool](call.input),
      };
    }
    if (isEntryWriteTool(tool)) {
      const propertyPlugins =
        tool === "submit_week" || tool === "mark_entries_committed"
          ? await loadPropertyPlugins()
          : NO_PROPERTY_PLUGINS;
      // Read only for a chat's turn, which shows the entries it changed.
      const before = call.turn ? localStore.snapshot() : undefined;
      return asAgent(() =>
        finishWrite(
          call,
          runEntryWriteTool(tool, call.input, { propertyPlugins }),
          unit,
          before,
        ),
      );
    }
    if (isProjectWriteTool(tool)) {
      // Its reads come first: the write after them stays the agent's.
      const context = await loadProjectToolContext(
        tool,
        call.input,
        loadNamingPlugins,
      );
      // Read only for a chat's turn: archive and rounding change entries.
      const before = call.turn ? localStore.snapshot() : undefined;
      return asAgent(() =>
        finishWrite(
          call,
          runProjectWriteTool(tool, call.input, context),
          unit,
          before,
        ),
      );
    }
    if (isTaskWriteTool(tool)) {
      // edit_task reads the plugins' task fields and time sync connections
      // first: the write itself runs in one go.
      const context = await loadTaskToolContext(tool, call.input);
      // Read only for a chat's turn: archive and merge change entries.
      const before = call.turn ? localStore.snapshot() : undefined;
      return asAgent(() =>
        finishWrite(
          call,
          runTaskWriteTool(tool, call.input, context),
          unit,
          before,
        ),
      );
    }
    if (isCalendarWriteTool(tool)) {
      // Reading the calendar may wait for its plugin. The write itself runs
      // after, as the agent's, on the state as it is then.
      const write = await prepareCalendarWrite(tool, call.input);
      const before = call.turn ? localStore.snapshot() : undefined;
      return asAgent(() => finishWrite(call, write(), unit, before));
    }
    // A spec, or an item with `source`, goes to its tracker at once (#1091).
    if (
      tool === "create_spec" ||
      (tool === "create_work_item" && createsInTracker(call.input))
    ) {
      const outcome = await asAgent(() =>
        runCreateInTracker(tool, call.input, call.client),
      );
      return asAgent(() => finishWrite(call, outcome, unit));
    }
    if (tool === "create_work_item") {
      call = { ...call, input: await withResolvedParent(call.input) };
    }
    if (isWorkItemWriteTool(tool)) {
      const outcome = await asAgent(() =>
        runWorkItemWriteTool(tool, call.input, call.client),
      );
      return asAgent(() => finishWrite(call, outcome, unit));
    }
    if (isWithWriteTool(tool)) {
      // Each goes to the tracker at once (ADR 0034): no Undo toast.
      const outcome = await asAgent(() =>
        runWithWriteTool(tool, call.input, call.client),
      );
      return asAgent(() => finishWrite(call, outcome, unit));
    }
    if (isCommentWriteTool(tool)) {
      // A comment edit or reaction goes to the tracker at once (ADR 0034):
      // no Undo toast.
      const outcome = await asAgent(() =>
        runCommentWriteTool(tool, call.input, call.client),
      );
      return asAgent(() => finishWrite(call, outcome, unit));
    }
    if (isAppControlReadTool(tool)) {
      return {
        requestId: call.requestId,
        ok: true,
        output: await appControlReadTools[tool](call.input),
      };
    }
    if (isAppControlWriteTool(tool)) {
      const write = await asAgent(() =>
        appControlWriteTools[tool](call.input, call.client),
      );
      return asAgent(() => finishWrite(call, write(), unit));
    }
    if (tool === "refresh_work_items") {
      // It writes nothing to a tracker and has no Undo: its syncs are the
      // agent's, as a reference's refresh is.
      const outcome = await runRefreshTool(call.input);
      return asAgent(() => finishWrite(call, outcome, unit));
    }
    if (tool === "undo") {
      return asAgent(() =>
        finishWrite(call, runAgentUndo(call.input, call.client.id), unit),
      );
    }
    if (tool === DECK_LIST_PULL_REQUESTS_TOOL) {
      return await listDeckPullRequests(call);
    }
    if (tool === DECK_CLIENT_DRAFT_COMMENT_TOOL) {
      return asAgent(() => addClientDraftComment(call));
    }
    if (tool === DECK_DRAFT_COMMENT_TOOL) {
      return asAgent(() => addDeckDraftComment(call));
    }
    if (isDeckWriteTool(tool)) {
      return asAgent(() =>
        finishWrite(call, runDeckWriteTool(tool, call.input), unit),
      );
    }
    if (tool === "post_work_item_comment") {
      const result = await postCommentForAgent(call, unit);
      // It went to the tracker at once (ADR 0034), so the chat's line has no Undo.
      if (result.ok && result.activity) {
        reportTurnWrite(
          call,
          { action: result.activity.action, undoToken: null },
          undefined,
        );
      }
      return result;
    }
    return refuse(`Ajour has no tool named ${tool}.`);
  } catch (error) {
    if (error instanceof AgentToolRefusal) return refuse(error.message);
    if (error instanceof LockedWeekError) return refuse(error.message);
    if (error instanceof StaleWindowError) return refuse(error.message);
    if (error instanceof ZodError) return refuse(formatZodError(error));
    throw error;
  }
}
