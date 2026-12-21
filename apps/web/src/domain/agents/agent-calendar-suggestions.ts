import type {
  AgentCalendarSuggestion,
  DataToolOutput,
  ReadToolInput,
} from "@ajour/shared/agent-tools";
import { describeProjectTask } from "@/domain/agents/agent-read-model";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import { fnv1aHex } from "@/domain/agents/external-id";
import type { LocalAppState } from "@/domain/local-state";
import type {
  CalendarSource,
  CalendarSuggestion,
} from "@/domain/time/calendar-suggestions";
import { addLocalDays, isValidLocalDate } from "@/domain/time/local-date";

/*
 * Calendar suggestions as an agent reads and names them (#1167). The window
 * builds them as the Day and Week pages do; this module only describes
 * them and finds the one an id names.
 */

const MINUTE = 60_000;
const DAY = 86_400_000;
/** At most this many days per list: Ajour reads the calendar a week at a time. */
export const MAX_CALENDAR_RANGE_DAYS = 31;

/**
 * The id an agent passes back: the suggestion's day, a dot, and the FNV-1a
 * hash of its key, such as "2026-10-13.1a2b3c4d". The day tells the window
 * which week to read again. The hash tells apart the day's suggestions,
 * across calendars too, and stays the same while the event keeps its start.
 */
export function calendarSuggestionId(
  suggestion: Pick<CalendarSuggestion, "localDate" | "key">,
) {
  return `${suggestion.localDate}.${fnv1aHex(suggestion.key)}`;
}

function unknownSuggestion(suggestionId: string) {
  return `No calendar suggestion has the id ${suggestionId}. Call list_calendar_suggestions.`;
}

/** The day a suggestion id starts with. Refuses an id that names none. */
export function calendarSuggestionDate(suggestionId: string) {
  const date = suggestionId.slice(0, 10);
  if (suggestionId[10] !== "." || !isValidLocalDate(date)) {
    throw new AgentToolRefusal(unknownSuggestion(suggestionId));
  }
  return date;
}

/**
 * The suggestion the id names, among those the pages show now, hidden ones
 * included. Refuses one that is gone: added, dismissed, hidden, moved in
 * the calendar, or never there.
 */
export function findCalendarSuggestionOrRefuse(
  suggestions: readonly CalendarSuggestion[],
  suggestionId: string,
  errors: readonly { source: CalendarSource; message: string }[] = [],
) {
  const suggestion = suggestions.find(
    (candidate) => calendarSuggestionId(candidate) === suggestionId,
  );
  if (!suggestion) {
    // A calendar that couldn't be read may be why.
    const unread = errors.map(
      (error) =>
        ` Ajour couldn't read ${error.source.connectionLabel}: ${error.message}`,
    );
    throw new AgentToolRefusal(
      [unknownSuggestion(suggestionId), ...new Set(unread)].join(""),
    );
  }
  return suggestion;
}

/** "09:30": a time of day on the local 24-hour clock. */
function localClock(time: number) {
  const date = new Date(time);
  return [date.getHours(), date.getMinutes()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

export function toAgentCalendarSuggestion(
  state: LocalAppState,
  suggestion: CalendarSuggestion,
): AgentCalendarSuggestion {
  return {
    suggestionId: calendarSuggestionId(suggestion),
    date: suggestion.localDate,
    ...(suggestion.allDay
      ? {}
      : {
          start: localClock(suggestion.startsAt),
          end: localClock(suggestion.endsAt),
        }),
    minutes: Math.round(suggestion.durationMs / MINUTE),
    title: suggestion.title,
    allDay: suggestion.allDay,
    recurring: suggestion.seriesId !== undefined,
    remembered: suggestion.ruleId !== undefined,
    calendar: suggestion.connectionLabel,
    ...(suggestion.hiddenBy ? { hiddenBy: suggestion.hiddenBy } : {}),
    ...describeProjectTask(state, suggestion.projectId, suggestion.taskId),
  };
}

/** Each date from `from` to `to`, both included. Refuses a range too long. */
export function calendarRangeDates({
  from,
  to,
}: Pick<ReadToolInput<"list_calendar_suggestions">, "from" | "to">) {
  const span =
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY;
  if (span < 0) {
    throw new AgentToolRefusal("`from` must be on or before `to`.");
  }
  if (span >= MAX_CALENDAR_RANGE_DAYS) {
    throw new AgentToolRefusal(
      `Ask for at most ${MAX_CALENDAR_RANGE_DAYS} days at a time.`,
    );
  }
  return Array.from({ length: span + 1 }, (_, index) =>
    addLocalDays(from, index),
  );
}

/**
 * The range's suggestions as the pages show them: the visible ones, and the
 * ones the Settings filters hide only with `includeHidden`, as Show hidden
 * does on the Day page.
 */
export function listCalendarSuggestionsForAgent(
  state: LocalAppState,
  suggestions: readonly CalendarSuggestion[],
  input: ReadToolInput<"list_calendar_suggestions">,
  errors: readonly { source: CalendarSource; message: string }[],
): DataToolOutput<"list_calendar_suggestions"> {
  const inRange = suggestions.filter(
    (suggestion) =>
      suggestion.localDate >= input.from && suggestion.localDate <= input.to,
  );
  const listed = input.includeHidden
    ? inRange
    : inRange.filter((suggestion) => !suggestion.hiddenBy);
  return {
    suggestions: listed.map((suggestion) =>
      toAgentCalendarSuggestion(state, suggestion),
    ),
    hidden: inRange.length - listed.length,
    errors: errors.map((error) => ({
      calendar: error.source.connectionLabel,
      message: error.message,
    })),
  };
}
