import {
  readToolInputSchemas,
  writeToolInputSchemas,
  type DataToolOutput,
} from "@ajour/shared/agent-tools";
import {
  getCalendarSuggestionActions,
  formatEntryCount,
} from "@/domain/actions/object-actions";
import {
  calendarRangeDates,
  calendarSuggestionDate,
  findCalendarSuggestionOrRefuse,
  listCalendarSuggestionsForAgent,
} from "@/domain/agents/agent-calendar-suggestions";
import { toAgentEntry } from "@/domain/agents/agent-read-model";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import {
  buildCalendarSuggestions,
  normalizeCalendarSuggestionSettings,
  type CalendarAcceptance,
  type CalendarSuggestion,
} from "@/domain/time/calendar-suggestions";
import { getDateLockReason } from "@/domain/time/locked-weeks";
import {
  assertAllowed,
  requireEntry,
  requireProjectTask,
  type AgentWriteOutcome,
} from "@/features/agents/agent-write-tools";
import { getCachedPluginsOverview, getPluginsOverview } from "@/lib/app-api";
import {
  calendarSourcesOf,
  loadCalendarWeeks,
} from "@/lib/calendar-suggestions";
import { localStore } from "@/lib/local-store";

/*
 * The calendar tools (#1167). They read the suggestions the Day and Week
 * pages show: the same calendar connections, the same fetch of each
 * Monday-to-Sunday week through the same cache, and the same decisions,
 * remembered meetings and Settings filters.
 */

/**
 * The suggestions of the weeks that hold `dates`, hidden ones included,
 * with the calendars Ajour couldn't read. Refuses when no calendar is on.
 */
async function readCalendarSuggestions(dates: readonly string[]) {
  const sources = calendarSourcesOf(
    getCachedPluginsOverview() ?? (await getPluginsOverview()),
  );
  if (sources.length === 0) {
    throw new AgentToolRefusal(
      "No calendar is connected to Ajour, so it has no calendar suggestions. The user adds a calendar plugin and its connection in Settings › Plugins.",
    );
  }
  const settings = normalizeCalendarSuggestionSettings(
    localStore.snapshot().userPreferences.calendarSuggestions,
  );
  const { fetched, errors } = await loadCalendarWeeks(
    sources,
    dates,
    settings.refreshMinutes * 60_000,
  );
  return {
    fetched,
    errors,
    /** Built from the state as it is when called, for a write after the read. */
    build: () =>
      buildCalendarSuggestions(localStore.snapshot(), fetched, settings),
  };
}

export async function listCalendarSuggestions(
  rawInput: unknown,
): Promise<DataToolOutput<"list_calendar_suggestions">> {
  const input = readToolInputSchemas.list_calendar_suggestions.parse(rawInput);
  const calendar = await readCalendarSuggestions(calendarRangeDates(input));
  return listCalendarSuggestionsForAgent(
    localStore.snapshot(),
    calendar.build(),
    input,
    calendar.errors,
  );
}

export const CALENDAR_WRITE_TOOLS = [
  "accept_calendar_suggestions",
  "dismiss_calendar_suggestions",
  "hide_calendar_meeting",
  "forget_calendar_meeting",
] as const;
export type CalendarWriteTool = (typeof CALENDAR_WRITE_TOOLS)[number];

type CalendarRead = Awaited<ReturnType<typeof readCalendarSuggestions>>;

/**
 * Finds suggestions by id among those the pages show now, built once from
 * the state as it is when called. A day of a submitted week has none: its
 * lock is the reason.
 */
function suggestionFinder(calendar: CalendarRead) {
  const state = localStore.snapshot();
  const suggestions = calendar.build();
  return (suggestionId: string) => {
    const lockReason = getDateLockReason(
      state,
      calendarSuggestionDate(suggestionId),
    );
    if (lockReason) throw new AgentToolRefusal(lockReason);
    return findCalendarSuggestionOrRefuse(
      suggestions,
      suggestionId,
      calendar.errors,
    );
  };
}

/** Refuses a call that lists one suggestion twice. */
function refuseRepeats(suggestionIds: readonly string[], nothing: string) {
  const seen = new Set<string>();
  for (const suggestionId of suggestionIds) {
    if (seen.has(suggestionId)) {
      throw new AgentToolRefusal(
        `${nothing}: ${suggestionId} is listed twice.`,
      );
    }
    seen.add(suggestionId);
  }
}

/**
 * Reads the weeks the call's suggestions are in, then returns its write.
 * The runner runs the write as the agent's, after this await: the checks
 * and the store action read the state as it is then, in one go.
 */
export async function prepareCalendarWrite(
  tool: CalendarWriteTool,
  rawInput: unknown,
): Promise<() => AgentWriteOutcome> {
  switch (tool) {
    case "accept_calendar_suggestions": {
      const input =
        writeToolInputSchemas.accept_calendar_suggestions.parse(rawInput);
      const ids = input.suggestions.map((wanted) => wanted.suggestionId);
      const calendar = await readCalendarSuggestions(
        ids.map(calendarSuggestionDate),
      );
      return () => acceptSuggestions(input, calendar);
    }
    case "dismiss_calendar_suggestions": {
      const input =
        writeToolInputSchemas.dismiss_calendar_suggestions.parse(rawInput);
      const calendar = await readCalendarSuggestions(
        input.suggestionIds.map(calendarSuggestionDate),
      );
      return () => dismissSuggestions(input.suggestionIds, calendar);
    }
    case "hide_calendar_meeting":
    case "forget_calendar_meeting": {
      const { suggestionId } = writeToolInputSchemas[tool].parse(rawInput);
      const calendar = await readCalendarSuggestions([
        calendarSuggestionDate(suggestionId),
      ]);
      return () => {
        const suggestion = suggestionFinder(calendar)(suggestionId);
        return tool === "hide_calendar_meeting"
          ? hideMeeting(suggestion)
          : forgetMeeting(suggestion);
      };
    }
  }
}

/**
 * Add, Choose project… and Add checked: every suggestion is checked first,
 * so a refusal names its suggestion and adds nothing. Then one store
 * action adds them all, with one Undo.
 */
function acceptSuggestions(
  input: ReturnType<
    typeof writeToolInputSchemas.accept_calendar_suggestions.parse
  >,
  calendar: CalendarRead,
): AgentWriteOutcome {
  const nothing = "Ajour added nothing";
  refuseRepeats(
    input.suggestions.map((wanted) => wanted.suggestionId),
    nothing,
  );
  const state = localStore.snapshot();
  const find = suggestionFinder(calendar);
  const acceptances: CalendarAcceptance[] = input.suggestions.map((wanted) => {
    const suggestion = find(wanted.suggestionId);
    const named = `${suggestion.title} on ${suggestion.localDate}`;
    // Without a project, Add uses the meeting's remembered one.
    const projectId = wanted.projectId ?? suggestion.projectId;
    const taskId =
      wanted.projectId === undefined
        ? (wanted.taskId ?? suggestion.taskId)
        : wanted.taskId;
    if (!projectId) {
      throw new AgentToolRefusal(
        `${nothing}: ${named} has no project. Pass a projectId from list_projects.`,
      );
    }
    try {
      requireProjectTask(state, projectId, taskId);
    } catch (error) {
      if (!(error instanceof AgentToolRefusal)) throw error;
      throw new AgentToolRefusal(
        `${nothing}: ${named} can't be added. ${error.message}`,
      );
    }
    return {
      suggestion,
      projectId,
      taskId,
      // As the picker does: only a recurring meeting is remembered.
      remember: wanted.remember && suggestion.seriesId !== undefined,
    };
  });

  const { entryIds, undoToken } =
    localStore.acceptCalendarSuggestions(acceptances);
  if (entryIds.length !== acceptances.length) {
    throw new Error("Ajour did not add every checked suggestion.");
  }
  const after = localStore.snapshot();
  const entries = entryIds.map((entryId) =>
    toAgentEntry(after, requireEntry(after, entryId)),
  );
  const remembered = new Set(
    acceptances.flatMap(({ suggestion, remember }) =>
      remember ? [meetingKey(suggestion)] : [],
    ),
  ).size;
  const single = acceptances.length === 1 ? acceptances[0]!.suggestion : null;
  const count = formatEntryCount(entries.length);
  return {
    output: { entries, remembered },
    undoToken,
    action: single ? `Added ${single.title}` : `Added ${count}`,
    objectId: entries[0]!.entryId,
    objectTitle: single ? single.title : count,
    undoSubject: "entry",
  };
}

/** One recurring meeting of one calendar connection. */
function meetingKey(suggestion: CalendarSuggestion) {
  return JSON.stringify([
    suggestion.pluginId,
    suggestion.connectionId,
    suggestion.seriesId,
  ]);
}

/** Dismiss, on each listed occurrence, in one action with one Undo. */
function dismissSuggestions(
  suggestionIds: readonly string[],
  calendar: CalendarRead,
): AgentWriteOutcome {
  refuseRepeats(suggestionIds, "Ajour dismissed nothing");
  const suggestions = suggestionIds.map(suggestionFinder(calendar));
  for (const suggestion of suggestions) {
    assertAllowed(getCalendarSuggestionActions(suggestion), "dismiss");
  }
  const undoToken = localStore.dismissCalendarSuggestions(suggestions);
  const single = suggestions.length === 1 ? suggestions[0]! : null;
  const count = `${suggestions.length} meetings`;
  return {
    output: { dismissed: suggestions.length },
    undoToken,
    action: single ? `Dismissed ${single.title}` : `Dismissed ${count}`,
    objectId: suggestionIds[0]!,
    objectTitle: single ? single.title : count,
    undoSubject: "meeting",
  };
}

/** Hide this meeting: every occurrence of a recurring meeting. */
function hideMeeting(suggestion: CalendarSuggestion): AgentWriteOutcome {
  assertAllowed(getCalendarSuggestionActions(suggestion), "hide-meeting");
  const undoToken = localStore.hideCalendarMeeting(suggestion);
  return {
    output: { meeting: suggestion.title, hidden: true },
    undoToken,
    action: `Hid the meeting ${suggestion.title}`,
    objectId: suggestion.seriesId!,
    objectTitle: suggestion.title,
    undoSubject: "meeting",
  };
}

/** Forget this meeting: its occurrences come without a project again. */
function forgetMeeting(suggestion: CalendarSuggestion): AgentWriteOutcome {
  assertAllowed(getCalendarSuggestionActions(suggestion), "forget-meeting");
  const undoToken = localStore.forgetCalendarEventRule(suggestion.ruleId!);
  return {
    output: { meeting: suggestion.title, remembered: false },
    undoToken,
    action: `Forgot the project of ${suggestion.title}`,
    objectId: suggestion.ruleId!,
    objectTitle: suggestion.title,
    undoSubject: "meeting",
  };
}
