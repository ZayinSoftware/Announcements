/**
 * An announcement's dates are days on the church's calendar, not instants: "until Sunday" means all of
 * Sunday where the church is. So a date is stored as the day itself, and what is showing now is worked
 * out from the church's own day.
 */

/** Whether this is a time zone name JavaScript knows. */
export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Making a formatter is slow, and a list asks for one zone's day many times. */
const formatters = new Map<string, Intl.DateTimeFormat>();

function dayFormatter(timeZone: string): Intl.DateTimeFormat {
  const known = formatters.get(timeZone);
  if (known !== undefined) {
    return known;
  }
  const formatter = new Intl.DateTimeFormat("en-US", {
    calendar: "gregory",
    day: "2-digit",
    month: "2-digit",
    numberingSystem: "latn",
    timeZone,
    year: "numeric",
  });
  formatters.set(timeZone, formatter);
  return formatter;
}

/** The calendar day an instant falls on in a time zone, as `YYYY-MM-DD`. */
export function dayInZone(instant: Date, timeZone: string): string {
  const parts = dayFormatter(timeZone).formatToParts(instant);
  const part = (type: string) => parts.find((candidate) => candidate.type === type)?.value ?? "";
  return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`;
}

/** The next day on the calendar. */
export function dayAfter(day: string): string {
  const next = new Date(`${day}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

const DAY_MS = 86_400_000;

/**
 * The moment a day is over in a time zone. Found by halving, because a day does not always end at
 * midnight or last 24 hours: some places change their clocks then.
 */
export function endOfDay(day: string, timeZone: string): Date {
  // No time zone is a whole day from UTC, so the day is not over at the first and is over at the second.
  let during = Date.parse(`${day}T00:00:00Z`) - DAY_MS;
  let after = during + 3 * DAY_MS;
  while (after - during > 1) {
    const between = Math.floor((during + after) / 2);
    if (dayInZone(new Date(between), timeZone) <= day) {
      during = between;
    } else {
      after = between;
    }
  }
  return new Date(after);
}
