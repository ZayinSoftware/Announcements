import type { AnnouncementContent, PictureLayout } from "./content.js";

/**
 * What passes from this module's server to its own slide on a screen. Signage carries it and does not look
 * inside.
 */
export interface ScreenPayload extends Pick<AnnouncementContent, "link" | "message" | "title"> {
  /** The name its picture has among those Signage hands the slide, or null when it has none. */
  readonly picture: string | null;
  readonly layout: PictureLayout;
}

/** This module's slide, by the name and version its manifest declares it under. */
export const SLIDE_CONTRIBUTION = Object.freeze({
  id: "announcements.signage-slide",
  version: "1.0.0",
});

/**
 * Reads what a screen was handed. A screen keeps what it showed for when it has no network, so it can come
 * from an older or a newer version of this module than the slide does. Whatever is not there is left empty.
 */
export function readScreenPayload(payload: unknown): ScreenPayload {
  const fields = fieldsOf(payload);
  const text = (field: keyof ScreenPayload) => {
    const value = fields[field];
    return typeof value === "string" ? value : "";
  };
  return {
    layout: fields.layout === "fill" ? "fill" : "beside",
    link: text("link"),
    message: text("message"),
    picture: text("picture") || null,
    title: text("title"),
  };
}

/** What Signage hands the slide: our own payload, and where the screen has its picture. The address is
 * missing while the screen does not have the picture, and always in a Signage that knows no pictures. */
export function readSlideInput(input: unknown): {
  readonly payload: ScreenPayload;
  readonly pictureUrl: string | undefined;
} {
  const { payload: given, pictures } = fieldsOf(input);
  const payload = readScreenPayload(given);
  const { url } = fieldsOf(payload.picture === null ? null : fieldsOf(pictures)[payload.picture]);
  return { payload, pictureUrl: typeof url === "string" ? url : undefined };
}

function fieldsOf(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null ? { ...value } : {};
}
