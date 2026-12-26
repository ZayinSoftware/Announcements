/**
 * What an announcement says and when it shows, and the rules for both. The server enforces them, and
 * the Dashboard applies the same ones while a person types, so the two cannot disagree.
 *
 * A **draft** may break the rules a published announcement must keep: work saves itself while it is
 * half done, and a link typed halfway is not an error. So there are two questions here: whether
 * something can be saved ({@link parseContent}) and whether it can be published
 * ({@link publishProblems}).
 */
export interface AnnouncementContent {
  readonly title: string;
  readonly message: string;
  /** A picture that was uploaded before, by its id. */
  readonly pictureId: string | null;
  /** Where the picture goes: beside the words, or over the whole screen instead of them. Without a
   * picture it is always `beside`. */
  readonly layout: PictureLayout;
  /** As the person typed it: `example.org/retreat`. {@link parseLink} says what it means. */
  readonly link: string;
  /** The first day it shows, `YYYY-MM-DD` on the church's calendar, or null for "once published". */
  readonly showFrom: string | null;
  /** The last day it shows, that whole day included, or null for "until someone takes it down". */
  readonly showUntil: string | null;
}

export type PictureLayout = "beside" | "fill";

export const EMPTY_CONTENT: AnnouncementContent = Object.freeze({
  layout: "beside",
  link: "",
  message: "",
  pictureId: null,
  showFrom: null,
  showUntil: null,
  title: "",
});

/** The words have to fit on a slide a room can read, so their length is limited. */
export const CONTENT_LIMITS = Object.freeze({
  link: 500,
  message: 300,
  /** How many times a message may start a new line. */
  messageLineBreaks: 7,
  title: 80,
});

/** What a file has to be to become a picture. The pixels are counted too, because a small file can
 * unpack into a very large picture. A phone's largest photos have 48 million. */
export const PICTURE_LIMITS = Object.freeze({
  bytes: 25 * 1024 * 1024,
  pixels: 50_000_000,
  types: ["image/jpeg", "image/png", "image/webp"],
});

const CONTENT_FIELDS = [
  "layout",
  "link",
  "message",
  "pictureId",
  "showFrom",
  "showUntil",
  "title",
] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** Whether a value is an id as this module writes them: the lower-case text of a UUID. */
export function isId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

// Control characters never belong in any of these, and PostgreSQL cannot store the first of them. A
// message may start a new line.
// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing them is the point.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;
// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing them is the point.
const CONTROL_CHARACTERS_EXCEPT_NEWLINE = /[\u0000-\u0009\u000b-\u001f\u007f]/u;

/** Text as it can be saved, from whatever a person typed or pasted. */
export function cleanText(text: string): string {
  return text
    .replace(/\r\n?/gu, "\n")
    .replace(/\t/gu, " ")
    .replace(new RegExp(CONTROL_CHARACTERS_EXCEPT_NEWLINE, "gu"), "");
}

/** A message on as many lines as it may have. What is below the last one moves up onto it. */
export function fitLines(message: string): string {
  const lines = message.split("\n");
  const last = CONTENT_LIMITS.messageLineBreaks;
  return [
    ...lines.slice(0, last),
    ...(lines.length > last ? [lines.slice(last).join(" ")] : []),
  ].join("\n");
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

/** Whether a value is a real calendar day, written `YYYY-MM-DD`. */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const match = DATE.exec(value);
  if (!match) {
    return false;
  }
  const [year, month, day] = match.slice(1).map(Number) as [number, number, number];
  // A year before 1000 is one someone is still typing ("0002" on the way to 2027).
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 1000 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * Reads content that came from outside: exactly the fields above, each something that can be saved. A
 * value that is not answers with the first field that is wrong.
 */
export function parseContent(
  value: unknown,
): { readonly content: AnnouncementContent } | { readonly invalidField: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { invalidField: "content" };
  }
  const fields = value as Record<string, unknown>;
  const unknownField = Object.keys(fields).find(
    (field) => !(CONTENT_FIELDS as readonly string[]).includes(field),
  );
  if (unknownField !== undefined) {
    return { invalidField: "content" };
  }
  const { layout, link, message, pictureId, showFrom, showUntil, title } = fields;
  if (
    typeof title !== "string" ||
    title.length > CONTENT_LIMITS.title ||
    CONTROL_CHARACTERS.test(title)
  ) {
    return { invalidField: "title" };
  }
  if (
    typeof message !== "string" ||
    message.length > CONTENT_LIMITS.message ||
    message.split("\n").length - 1 > CONTENT_LIMITS.messageLineBreaks ||
    CONTROL_CHARACTERS_EXCEPT_NEWLINE.test(message)
  ) {
    return { invalidField: "message" };
  }
  if (
    typeof link !== "string" ||
    link.length > CONTENT_LIMITS.link ||
    CONTROL_CHARACTERS.test(link)
  ) {
    return { invalidField: "link" };
  }
  if (pictureId !== null && !isId(pictureId)) {
    return { invalidField: "pictureId" };
  }
  if (layout !== "beside" && (layout !== "fill" || pictureId === null)) {
    return { invalidField: "layout" };
  }
  if (showFrom !== null && !isCalendarDate(showFrom)) {
    return { invalidField: "showFrom" };
  }
  if (showUntil !== null && !isCalendarDate(showUntil)) {
    return { invalidField: "showUntil" };
  }
  return { content: { layout, link, message, pictureId, showFrom, showUntil, title } };
}

export function sameContent(left: AnnouncementContent, right: AnnouncementContent): boolean {
  return CONTENT_FIELDS.every((field) => left[field] === right[field]);
}

/**
 * What a typed link means: the address a phone opens, and the short form a person reads. People type
 * `example.org/retreat`, so an address without a scheme is an `https:` one. Anything that is not a web
 * page someone could reach from their phone (another scheme, a name with no dot, a user name in the
 * address) is not a link.
 */
export function parseLink(
  value: string,
): { readonly href: string; readonly label: string } | undefined {
  const text = value.trim();
  if (text === "" || /\s/u.test(text)) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//iu.test(text) ? text : `https://${text}`);
  } catch {
    return undefined;
  }
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username !== "" ||
    url.password !== "" ||
    !/[^.]\.[^.]/u.test(url.hostname)
  ) {
    return undefined;
  }
  return {
    href: url.href,
    label: text.replace(/^https?:\/\//iu, "").replace(/\/$/u, ""),
  };
}

/** Why an announcement cannot be published as it stands. */
export type PublishProblem =
  | "title-missing"
  | "link-invalid"
  | "until-before-from"
  | "until-already-past";

/** Everything that keeps this content from being published. `today` is the church's calendar day. */
export function publishProblems(
  content: AnnouncementContent,
  today: string,
): readonly PublishProblem[] {
  const problems: PublishProblem[] = [];
  if (content.title.trim() === "") {
    problems.push("title-missing");
  }
  if (content.link.trim() !== "" && parseLink(content.link) === undefined) {
    problems.push("link-invalid");
  }
  // `YYYY-MM-DD` sorts as text in calendar order.
  if (content.showUntil !== null) {
    if (content.showUntil < today) {
      problems.push("until-already-past");
    } else if (content.showFrom !== null && content.showUntil < content.showFrom) {
      problems.push("until-before-from");
    }
  }
  return problems;
}
