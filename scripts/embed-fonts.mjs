// Writes the slide's typeface into the module's source, as text a screen can load without a network.
//
//   node scripts/embed-fonts.mjs
//
// A screen's slide is one JavaScript file with nothing beside it, so its fonts are inside it. They are the
// files of the pinned @fontsource-variable/roboto package, which is also the Dashboard's typeface. Run this
// again after changing that version; a test compares the two.
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const target = new URL("../src/contributions/signage-slide/roboto.ts", import.meta.url);

const read = (subset) =>
  readFile(
    require.resolve(`@fontsource-variable/roboto/files/roboto-${subset}-wght-normal.woff2`),
    "base64",
  );

await writeFile(
  target,
  `// Written by scripts/embed-fonts.mjs. Roboto, SIL Open Font License 1.1, as WOFF2 files in base64.

export const LATIN =
  "${await read("latin")}";

export const LATIN_EXT =
  "${await read("latin-ext")}";
`,
);
