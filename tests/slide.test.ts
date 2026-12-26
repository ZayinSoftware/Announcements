// @vitest-environment happy-dom
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  type ModuleContributionInput,
  type ModuleContributionInstance,
  parseModuleContributionExport,
} from "@ekklesia/module-ui-sdk";
import { afterEach, beforeAll, describe, expect, inject, it } from "vitest";
import { LATIN, LATIN_EXT } from "../src/contributions/signage-slide/roboto.js";
import { readManifest } from "./support/module.js";

/**
 * The compiled slide, mounted with what Signage hands a slide on a screen. The DOM is happy-dom's: nothing
 * here says how it looks.
 */
let contribution: ReturnType<typeof parseModuleContributionExport>;
let container: HTMLElement;
let mounted: ModuleContributionInstance | undefined;

beforeAll(async () => {
  const [declared] = (await readManifest()).contributions;
  if (declared === undefined) {
    throw new Error("The manifest declares no slide.");
  }
  const namespace = (await import(pathToFileURL(inject("slideArtifact")).href)) as unknown;
  contribution = parseModuleContributionExport(namespace, declared);
});

afterEach(async () => {
  await mounted?.unmount?.();
  container.remove();
});

/** Signage's input, version 1.0.0, around a payload. */
const input = (payload: ModuleContributionInput): ModuleContributionInput => ({
  audienceKey: "default",
  clock: { localNowMs: 0, serverNowMs: 0 },
  contract: "signage.slide-renderer",
  generation: "1",
  itemId: "item",
  itemRevision: "1",
  payload,
  presentation: null,
  providerId: "announcements",
  timing: {
    deadlineAtMs: 10_000,
    durationMs: 10_000,
    paused: false,
    remainingMs: null,
    startedAtMs: 0,
  },
  version: "1.0.0",
});

async function show(given: ModuleContributionInput) {
  container = document.createElement("div");
  document.body.append(container);
  mounted = (await contribution.mount(container, {
    contributionId: contribution.id,
    input: given,
  })) as ModuleContributionInstance;
}

const shown = (part: string) =>
  container.querySelector(`.announcements-slide__${part}`)?.textContent ?? undefined;

describe("the slide on a screen", () => {
  it("is drawn by the time Signage hears that it can be shown", async () => {
    await show(
      input({ link: "https://example.org/retreat", message: "Sign up", title: "Winter retreat" }),
    );
    expect(shown("title")).toBe("Winter retreat");
    expect(shown("message")).toBe("Sign up");
    expect(shown("link")).toBe("example.org/retreat");
    expect(container.querySelector("svg path")?.getAttribute("d")).toMatch(/^M0 0h7/u);
  });

  it("changes its words in place, and leaves nothing behind", async () => {
    await show(input({ link: "", message: "Sign up", title: "Winter retreat" }));
    const title = container.querySelector(".announcements-slide__title");
    await mounted?.update?.(input({ link: "", message: "", title: "Winter retreat, moved" }));
    await expect.poll(() => shown("title")).toBe("Winter retreat, moved");
    expect(container.querySelector(".announcements-slide__title")).toBe(title);
    expect(shown("message")).toBeUndefined();
    await mounted?.unmount?.();
    expect(container.childElementCount).toBe(0);
  });

  it.each([
    [{ title: "Winter retreat" }],
    [{ kicker: "New", link: null, message: 7, title: "Winter retreat" }],
  ])("shows what it knows of words another version wrote: %j", async (payload) => {
    await show(input(payload));
    expect(shown("title")).toBe("Winter retreat");
    expect(shown("message")).toBeUndefined();
    expect(shown("link")).toBeUndefined();
  });

  it.each([[null], ["words"], [{}]])("does not fail on %j", async (payload) => {
    await show(input(payload));
    expect(container.querySelector(".announcements-slide")).not.toBeNull();
    expect(container.textContent).toBe("");
  });
});

describe("the slide's typeface", () => {
  it("is the one in the pinned package", async () => {
    const require = createRequire(import.meta.url);
    const file = (subset: string) =>
      readFile(
        require.resolve(`@fontsource-variable/roboto/files/roboto-${subset}-wght-normal.woff2`),
        "base64",
      );
    // If not: node scripts/embed-fonts.mjs
    expect(LATIN === (await file("latin"))).toBe(true);
    expect(LATIN_EXT === (await file("latin-ext"))).toBe(true);
  });
});
