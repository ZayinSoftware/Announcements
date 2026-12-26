import type {
  Announcement,
  AnnouncementErrorCode,
  AnnouncementFailure,
} from "../shared/announcement.js";
import type { PublishProblem } from "../shared/content.js";

/**
 * Every refusal this module answers with: a stable code and a fixed sentence. The only details are the
 * ones a person needs to carry on: the announcement as it is now, or what to put right before
 * publishing. Anything that goes wrong instead of being refused is Ekklesia's to answer: it turns
 * whatever a handler throws into its own fixed failure.
 */
const FAILURES: Readonly<
  Record<AnnouncementErrorCode, { readonly status: number; readonly message: string }>
> = Object.freeze({
  ANNOUNCEMENTS_CHANGED: { message: "This announcement has changed.", status: 409 },
  ANNOUNCEMENTS_INVALID_REQUEST: { message: "The request is not valid.", status: 400 },
  ANNOUNCEMENTS_NOT_FOUND: { message: "This announcement was not found.", status: 404 },
  ANNOUNCEMENTS_NOT_READY: {
    message: "This announcement cannot be published as it is.",
    status: 422,
  },
  ANNOUNCEMENTS_PICTURE_TOO_LARGE: { message: "This picture is too large.", status: 413 },
  ANNOUNCEMENTS_PICTURE_UNUSABLE: {
    message: "This file is not a JPEG, PNG or WebP picture that can be read.",
    status: 422,
  },
});

export class AnnouncementsError extends Error {
  readonly failure: AnnouncementFailure;
  readonly status: number;

  constructor(
    code: AnnouncementErrorCode,
    details: {
      readonly announcement?: Announcement;
      readonly problems?: readonly PublishProblem[];
    } = {},
  ) {
    const { message, status } = FAILURES[code];
    super(message);
    this.name = "AnnouncementsError";
    this.failure = { code, message, ...details };
    this.status = status;
  }
}

/** Runs a handler and turns a refusal it throws into its response. */
export async function answer(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof AnnouncementsError) {
      return Response.json(error.failure, { status: error.status });
    }
    throw error;
  }
}
