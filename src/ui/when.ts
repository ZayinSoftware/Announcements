import type { Announcement } from "../shared/announcement.js";
import { dayInZone } from "../shared/dates.js";

/** The church's day and zone, as the module's API reports them. */
export interface ChurchDay {
  readonly today: string;
  readonly timeZone: string;
}

/** Days from now after which a date needs its year to be understood. */
const YEAR_NEEDED = 300;

function utc(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

function daysBetween(from: string, to: string): number {
  return Math.round((utc(to).getTime() - utc(from).getTime()) / 86_400_000);
}

/** `Sunday, January 10`, without the weekday when it is only context, with the year when it is far. */
function dayText(day: string, today: string, options: { readonly weekday: boolean }): string {
  if (day === today) {
    return "today";
  }
  return new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
    ...(options.weekday ? { weekday: "long" } : {}),
    ...(Math.abs(daysBetween(today, day)) > YEAR_NEEDED ? { year: "numeric" } : {}),
  }).format(utc(day));
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function scheduledText(from: string, until: string | null, today: string): string {
  if (until === null) {
    return `From ${dayText(from, today, { weekday: true })}`;
  }
  if (from === until) {
    return capitalized(dayText(from, today, { weekday: true }));
  }
  const start = dayText(from, today, { weekday: false });
  const sameMonth = from.slice(0, 7) === until.slice(0, 7);
  const end = dayText(until, today, { weekday: false });
  // "January 4 to 17", and both months, and the years when they are given, otherwise.
  return sameMonth && !/\d{4}/u.test(start + end)
    ? `${start} to ${Number(until.slice(8))}`
    : `${start} to ${end}`;
}

/** One line on when an announcement shows, or showed. */
export function whenText(announcement: Announcement, { timeZone, today }: ChurchDay): string {
  const { published, status, takenDownAt, work } = announcement;
  if (status === "draft" || published === null) {
    const day = work === null ? today : dayInZone(new Date(work.editedAt), timeZone);
    return `Edited ${dayText(day, today, { weekday: false })}`;
  }
  if (status === "past") {
    return takenDownAt !== null
      ? `Taken down ${dayText(dayInZone(new Date(takenDownAt), timeZone), today, { weekday: false })}`
      : `Ended ${dayText(published.showUntil ?? today, today, { weekday: false })}`;
  }
  if (status === "scheduled" && published.showFrom !== null) {
    return scheduledText(published.showFrom, published.showUntil, today);
  }
  return published.showUntil === null
    ? "No end date"
    : `Until ${dayText(published.showUntil, today, { weekday: true })}`;
}
