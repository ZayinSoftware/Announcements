import type { AnnouncementContent, PublishProblem } from "./content.js";

/** Where an announcement is in its life. A draft has never been published. */
export type AnnouncementStatus = "draft" | "scheduled" | "current" | "past";

/**
 * Where a published announcement is today. Nothing changes state on a timer: this is worked out from
 * the published dates every time someone asks, so a server that was off overnight is still right.
 */
export function publishedStatus(
  published: Pick<AnnouncementContent, "showFrom" | "showUntil">,
  takenDown: boolean,
  today: string,
): Exclude<AnnouncementStatus, "draft"> {
  if (takenDown || (published.showUntil !== null && published.showUntil < today)) {
    return "past";
  }
  return published.showFrom !== null && published.showFrom > today ? "scheduled" : "current";
}

/** One announcement, as the module's own API sends it. */
export interface Announcement {
  readonly id: string;
  readonly status: AnnouncementStatus;
  /** What people see, or null while it has never been published. */
  readonly published: AnnouncementContent | null;
  /** When someone took it down, as an ISO 8601 instant. */
  readonly takenDownAt: string | null;
  /** The unpublished work on it. Null for someone who may not write: they are never told there is
   * any. */
  readonly work: AnnouncementWork | null;
  /** The pictures in any of the words above. */
  readonly pictures: readonly Picture[];
}

/** A picture, and where a browser finds it for the next few minutes. The addresses are Ekklesia's: they
 * open without signing in, and stop working. */
export interface Picture {
  readonly id: string;
  /** Large enough to fill a screen. */
  readonly screenUrl: string;
  /** Large enough for the list. */
  readonly thumbnailUrl: string;
  /** How many seconds from now the addresses work. Not a moment, because the clock of the computer in
   * front of someone may be wrong. */
  readonly validFor: number;
}

export interface AnnouncementWork {
  /**
   * Counts every change to what the announcement says. A save, a publication and a discard each name
   * the version they started from and are refused when it is no longer the latest, so nobody
   * overwrites or publishes words they have not seen.
   */
  readonly version: number;
  /** The words nobody has published yet, or null when there are none. */
  readonly draft: AnnouncementContent | null;
  /** A writer's mark that the draft is waiting for someone who may publish. */
  readonly ready: boolean;
  readonly editedAt: string;
}

export interface AnnouncementList {
  /** The church's calendar day. */
  readonly today: string;
  readonly timeZone: string;
  /** Whether the time zone in Settings is one this module knows. When it is not, `timeZone` is the
   * default it uses instead. */
  readonly timeZoneKnown: boolean;
  /** `none` while there is no Signage to show them. With one, whether a timeline has ever asked for
   * announcements. */
  readonly screens: "used" | "unused" | "none";
  /** Current ones, in the order screens show them, then scheduled ones, soonest first, then drafts,
   * last edited first. */
  readonly announcements: readonly Announcement[];
  readonly pastCount: number;
}

export interface PastAnnouncements {
  /** Most recently ended first. */
  readonly announcements: readonly Announcement[];
  readonly total: number;
}

/** What the API says when it refuses. */
export interface AnnouncementFailure {
  readonly code: AnnouncementErrorCode;
  readonly message: string;
  /** With `ANNOUNCEMENTS_CHANGED`: the announcement as it is now. */
  readonly announcement?: Announcement;
  /** With `ANNOUNCEMENTS_NOT_READY`: what has to be put right first. */
  readonly problems?: readonly PublishProblem[];
}

export type AnnouncementErrorCode =
  | "ANNOUNCEMENTS_INVALID_REQUEST"
  | "ANNOUNCEMENTS_NOT_FOUND"
  | "ANNOUNCEMENTS_CHANGED"
  | "ANNOUNCEMENTS_NOT_READY"
  | "ANNOUNCEMENTS_PICTURE_TOO_LARGE"
  | "ANNOUNCEMENTS_PICTURE_UNUSABLE";
