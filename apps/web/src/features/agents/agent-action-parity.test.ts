import { describe, expect, it } from "vitest";
import {
  appControlToolInputSchemas,
  readToolInputSchemas,
  writeToolInputSchemas,
  type WindowToolName,
} from "@ajour/shared/agent-tools";
import {
  apiReadToolInputSchemas,
  apiWriteToolInputSchemas,
  type ApiToolName,
} from "@ajour/shared/api-agent-tools";
import {
  deckClientWriteToolInputSchemas,
  type DeckClientWriteToolName,
} from "@ajour/shared/deck";
import {
  addTimeEntryClipboardActions,
  getBacklogItemActions,
  getCalendarSuggestionActions,
  getCommitLineActions,
  getProjectActions,
  getPullRequestActions,
  getTaskActions,
  getTaskSelectionActions,
  getTimeEntryActions,
  getTimeEntrySelectionActions,
  isHandOffAction,
  type BacklogItemActionId,
  type CalendarSuggestionActionId,
  type CommitLineActionId,
  type HandOffActionId,
  type ProjectActionId,
  type PullRequestActionId,
  type TaskActionId,
  type TimeEntryActionId,
} from "@/domain/actions/object-actions";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import { pullRequestFacts } from "../../../tests/fixtures/pull-requests";

/**
 * Agents may do what the app does, except change trust settings (ADR 0042,
 * spec #1161). Every action a menu lists maps here to the tools that do it
 * for an agent, to the open ticket that adds its tool, or to why no agent
 * does it. A new action id with none of them fails this test, and the
 * `Record` types fail the typecheck first.
 */
type AgentToolName = WindowToolName | ApiToolName | DeckClientWriteToolName;

type Coverage =
  /** The tools an agent calls for it, as Ajour's MCP server lists them. */
  | { tools: readonly AgentToolName[] }
  /** The open ticket of spec #1161 that adds its tool. */
  | { ticket: number }
  /** Why no agent does it. */
  | { out: string };

const TIME_ENTRY: Record<TimeEntryActionId, Coverage> = {
  edit: { tools: ["edit_entry", "edit_entries"] },
  continue: { tools: ["continue_entry"] },
  stop: { tools: ["stop_timer"] },
  // An agent names the entries and the day at once: no clipboard. Several
  // entries go in one write with one Undo, as a paste does (#1166).
  cut: { tools: ["move_entry", "relocate_entries"] },
  copy: { tools: ["duplicate_entry", "relocate_entries"] },
  paste: { tools: ["move_entry", "duplicate_entry", "relocate_entries"] },
  duplicate: { tools: ["duplicate_entry"] },
  "duplicate-to": { tools: ["duplicate_entry", "relocate_entries"] },
  "move-to": { tools: ["move_entry", "relocate_entries"] },
  "mark-not-committed": { tools: ["mark_entries_not_committed"] },
  delete: { tools: ["delete_entries"] },
  discard: { tools: ["discard_timer"] },
};

const CALENDAR_SUGGESTION: Record<CalendarSuggestionActionId, Coverage> = {
  add: { tools: ["list_calendar_suggestions", "accept_calendar_suggestions"] },
  "choose-project": {
    tools: ["list_calendar_suggestions", "accept_calendar_suggestions"],
  },
  dismiss: { tools: ["dismiss_calendar_suggestions"] },
  "hide-meeting": { tools: ["hide_calendar_meeting"] },
  "forget-meeting": { tools: ["forget_calendar_meeting"] },
};

const COMMIT_LINE: Record<CommitLineActionId, Coverage> = {
  "mark-not-committed": { tools: ["mark_entries_not_committed"] },
};

const PROJECT: Record<ProjectActionId, Coverage> = {
  edit: { tools: ["edit_project"] },
  "new-task": { tools: ["create_task"] },
  favorite: { tools: ["edit_project"] },
  unfavorite: { tools: ["edit_project"] },
  archive: { tools: ["archive_project"] },
  restore: { tools: ["restore_project"] },
};

const TASK: Record<TaskActionId, Coverage> = {
  "start-entry": { tools: ["start_timer"] },
  "new-entry": { tools: ["create_entry"] },
  edit: { tools: ["edit_task"] },
  "assign-shortcut": { tools: ["edit_task"] },
  favorite: { tools: ["edit_task"] },
  unfavorite: { tools: ["edit_task"] },
  "merge-into": { tools: ["merge_task"] },
  archive: { tools: ["archive_tasks"] },
  restore: { tools: ["restore_tasks"] },
};

/** Every Hand off to <tool> is one entry, whatever its tool. */
const HAND_OFF = "hand-off:*";

const BACKLOG_ITEM: Record<
  Exclude<BacklogItemActionId, HandOffActionId> | typeof HAND_OFF,
  Coverage
> = {
  "start-entry": { tools: ["start_timer"] },
  "stop-entry": { tools: ["stop_timer"] },
  "new-entry": { tools: ["create_entry"] },
  edit: { tools: ["edit_work_item"] },
  "add-subitem": { tools: ["create_work_item"] },
  snooze: { tools: ["snooze_work_item"] },
  unsnooze: { tools: ["unsnooze_work_item"] },
  pin: { tools: ["pin_work_item"] },
  unpin: { tools: ["unpin_work_item"] },
  settle: { tools: ["settle_work_item"] },
  unsettle: { tools: ["unsettle_work_item"] },
  restore: { tools: ["restore_work_item"] },
  // A comment with the hand-back, in one settle, as Comment and settle
  // writes it: the settle first, then the comment. An item already
  // settled is unsettled first, as settle_work_item refuses it.
  "reply-hand-back": { tools: ["unsettle_work_item", "settle_work_item"] },
  "change-source-state": { tools: ["set_source_state"] },
  "open-in-source": {
    out: "It opens the item's page in the browser. Agents read its sourceUrl from get_work_item.",
  },
  archive: { tools: ["archive_work_item"] },
  delete: { tools: ["delete_work_item"] },
  "choose-handoff-tools": {
    out: "It leads to the plugin switches that pick the coding tools a hand off may start: a trust setting (ADR 0042).",
  },
  // Starts a coding tool outside Ajour, with no Undo: waits for the Allow
  // card (#1040).
  [HAND_OFF]: { ticket: 1174 },
};

/** A pull request's row in Deck's list, the sidebar and its page's header. */
const PULL_REQUEST: Record<PullRequestActionId, Coverage> = {
  "open-in-source": {
    out: "It opens the pull request's page in the browser. Agents read its url from list_pull_requests.",
  },
  settle: { tools: ["settle_pull_request"] },
  unsettle: { tools: ["unsettle_pull_request"] },
  snooze: { tools: ["snooze_pull_request"] },
  unsnooze: { tools: ["unsnooze_pull_request"] },
};

const COVERAGE = {
  "time entry": TIME_ENTRY,
  "calendar suggestion": CALENDAR_SUGGESTION,
  "Commit page line": COMMIT_LINE,
  project: PROJECT,
  task: TASK,
  "backlog item": BACKLOG_ITEM,
  "pull request": PULL_REQUEST,
} satisfies Record<string, Record<string, Coverage>>;

type ObjectKind = keyof typeof COVERAGE;

/**
 * Every action id the menus list, by object, from each action set with the
 * states that list all of its actions between them.
 */
function listedActionIds(): Record<ObjectKind, Set<string>> {
  const ids = (actions: readonly { id: string }[]) =>
    actions.map((action) => action.id);

  const timeEntry = [
    ...(["saved", "committed", "running"] as const).flatMap((state) =>
      ids(
        addTimeEntryClipboardActions(getTimeEntryActions(state), {
          saved: 1,
          selected: 1,
          canPaste: true,
        }),
      ),
    ),
    ...ids(getTimeEntrySelectionActions({ saved: 2, committed: 1 })),
  ];

  const calendarSuggestion = ids(
    getCalendarSuggestionActions({
      projectId: "p1",
      seriesId: "s1",
      ruleId: "r1",
    }),
  );

  const commitLine = ids(getCommitLineActions({ entries: 2, committed: 1 }));

  const project = (["active", "archived"] as const).flatMap((status) =>
    [undefined, 1].flatMap((favoritedAt) =>
      ids(getProjectActions({ status, favoritedAt })),
    ),
  );

  // A managed project's task that commits to the source lists Merge into….
  const managed = {
    status: "active" as const,
    source: {
      pluginId: "plugin",
      connectionId: "c1",
      remoteId: "r1",
      syncedAt: 1,
    },
  };
  const tasks = (["active", "archived"] as const).flatMap((status) =>
    [undefined, 1].map((favoritedAt) => ({ status, favoritedAt })),
  );
  const task = [
    ...tasks.flatMap((candidate) => ids(getTaskActions(managed, candidate))),
    ...ids(getTaskSelectionActions(managed, tasks.slice(0, 2))),
  ];

  const statuses = ["active", "settled", "archived"] as const;
  const backlogItem = statuses.flatMap((status) =>
    [false, true].flatMap((flag) =>
      ids(
        getBacklogItemActions(
          {
            status,
            source: "azure_devops",
            sourceUrl: "https://example.test/1",
            pinnedAt: flag ? 1 : undefined,
            projectId: "p1",
          },
          {
            subitemCount: 1,
            isRunning: flag,
            isSnoozed: flag,
            otherSourceStateCount: 1,
            needsYou: true,
            ...(flag
              ? { handoffTools: [{ key: "handoff:claude", label: "Claude" }] }
              : { chooseHandoffTools: true }),
          },
        ),
      ),
    ),
  );

  // Open and closed, settled and active, snoozed and not.
  const pullRequest = (["open", "merged"] as const).flatMap((state) =>
    (["active", "settled"] as const).flatMap((status) =>
      [undefined, Number.MAX_SAFE_INTEGER].flatMap((snoozedUntil) =>
        ids(
          getPullRequestActions(
            {
              pluginName: "GitHub",
              facts: { ...pullRequestFacts, state },
              status,
              snoozedUntil,
            } as LocalPullRequest,
            0,
            "Cmd-click",
          ),
        ),
      ),
    ),
  );

  return {
    "time entry": new Set(timeEntry),
    "calendar suggestion": new Set(calendarSuggestion),
    "Commit page line": new Set(commitLine),
    project: new Set(project),
    task: new Set(task),
    "backlog item": new Set(
      backlogItem.map((id) => (isHandOffAction(id) ? HAND_OFF : id)),
    ),
    "pull request": new Set(pullRequest),
  };
}

const AGENT_TOOLS = new Set<string>([
  ...Object.keys(readToolInputSchemas),
  ...Object.keys(writeToolInputSchemas),
  ...Object.keys(appControlToolInputSchemas),
  ...Object.keys(apiReadToolInputSchemas),
  ...Object.keys(apiWriteToolInputSchemas),
  ...Object.keys(deckClientWriteToolInputSchemas),
]);

describe("agents can do what the menus do (ADR 0042)", () => {
  const listed = listedActionIds();

  it.each(Object.keys(COVERAGE) as ObjectKind[])(
    "maps every %s action to a tool, a ticket or a reason",
    (kind) => {
      const coverage: Record<string, Coverage> = COVERAGE[kind];
      const unmapped = [...listed[kind]].filter(
        (id) => !Object.hasOwn(coverage, id),
      );

      expect(unmapped, `Map these ${kind} actions in this file`).toEqual([]);
      // An entry no menu lists any more goes too.
      expect(Object.keys(coverage).sort()).toEqual([...listed[kind]].sort());
    },
  );

  it("names only tools Ajour's MCP server has", () => {
    const named = Object.values(COVERAGE).flatMap((coverage) =>
      Object.values(coverage as Record<string, Coverage>).flatMap((entry) =>
        "tools" in entry ? entry.tools : [],
      ),
    );

    expect(named.filter((tool) => !AGENT_TOOLS.has(tool))).toEqual([]);
  });
});
