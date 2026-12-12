/**
 * Times of day as a list to pick from (#1045): "HH:MM" every `stepMinutes`
 * from midnight, and where a typed time lands on that list.
 */

const MINUTES_PER_DAY = 24 * 60;

/** The day's times every `stepMinutes` from 00:00, as "HH:MM". */
export function timesOfDay(stepMinutes = 30): string[] {
  const times: string[] = [];
  for (let minute = 0; minute < MINUTES_PER_DAY; minute += stepMinutes) {
    const hours = String(Math.floor(minute / 60)).padStart(2, "0");
    times.push(`${hours}:${String(minute % 60).padStart(2, "0")}`);
  }
  return times;
}

/**
 * The index in `timesOfDay(stepMinutes)` of the last time at or before
 * `text`, which may still be being typed: "7" and "07:" are 07:00, "7:4" is
 * 07:40. -1 when the text can't become a time.
 */
export function timeOfDayIndex(text: string, stepMinutes = 30): number {
  const match = text.trim().match(/^(\d{1,2})(?::(\d{0,2}))?$/);
  if (!match) return -1;
  const hours = Number(match[1]);
  const typed = match[2] ?? "";
  // One minute digit is the tens: "7:4" is on its way to 07:40 or later.
  const minutes = typed.length === 1 ? Number(typed) * 10 : Number(typed);
  if (hours > 23 || minutes > 59) return -1;
  return Math.floor((hours * 60 + minutes) / stepMinutes);
}
