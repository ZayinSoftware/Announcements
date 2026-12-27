import type { AnnouncementContent } from "./content.js";

/**
 * What passes from this module's server to its own slide on a screen. Signage carries it and does not look
 * inside.
 */
export type ScreenWords = Pick<AnnouncementContent, "link" | "message" | "title">;

/** This module's slide, by the name and version its manifest declares it under. */
export const SLIDE_CONTRIBUTION = Object.freeze({
  id: "announcements.signage-slide",
  version: "1.0.0",
});

/**
 * Reads the words out of what a screen was handed. A screen keeps what it showed for when it has no
 * network, so they can come from an older or a newer version of this module than the slide does. Whatever
 * is not there is left empty.
 */
export function readScreenWords(payload: unknown): ScreenWords {
  const fields: Readonly<Record<string, unknown>> =
    typeof payload === "object" && payload !== null ? { ...payload } : {};
  const text = (field: keyof ScreenWords) => {
    const value = fields[field];
    return typeof value === "string" ? value : "";
  };
  return { link: text("link"), message: text("message"), title: text("title") };
}
