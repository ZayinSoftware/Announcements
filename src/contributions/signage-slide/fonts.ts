import unicode from "@fontsource-variable/roboto/unicode.json" with { type: "json" };
import { LATIN, LATIN_EXT } from "./roboto.js";

/** The name the slide's stylesheet asks for first. It is this module's own, so nothing else on the page
 * changes its looks when the fonts are there. */
const FAMILY = "Announcements Roboto";

const FILES = [
  { data: LATIN, unicodeRange: unicode.latin },
  { data: LATIN_EXT, unicodeRange: unicode["latin-ext"] },
];

const loaded = new WeakMap<Document, Promise<void>>();

/**
 * Makes the slide's typeface ready on the page a screen shows. That page has none of its own, and a style
 * inside a module's part of it cannot bring one, so the fonts go to the page itself, once. A screen that
 * cannot take them draws the slide in what it has.
 */
export function loadFonts(page: Document): Promise<void> {
  const known = loaded.get(page);
  if (known !== undefined) {
    return known;
  }
  const loading = Promise.all(
    FILES.map(async ({ data, unicodeRange }) => {
      const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
      const face = new FontFace(FAMILY, bytes, { unicodeRange, weight: "100 900" });
      page.fonts.add(await face.load());
    }),
  ).then(
    () => undefined,
    () => undefined,
  );
  loaded.set(page, loading);
  return loading;
}
