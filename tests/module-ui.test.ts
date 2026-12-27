// @vitest-environment happy-dom
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  type ModuleUiHostContext,
  type ModuleUiNavigation,
  NO_MODULE_UI_CONTRIBUTIONS,
  parseModuleUiExport,
} from "@ekklesia/module-ui-sdk";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import type { AnnouncementList } from "../src/shared/announcement.js";
import { EMPTY_CONTENT, PICTURE_LIMITS } from "../src/shared/content.js";
import { createLocalNavigation } from "../src/ui/location.js";
import { createTestDatabase, type TestDatabase } from "./support/database.js";
import { type Role, readManifest, type Send, startModule } from "./support/module.js";
import { createTestSignage } from "./support/signage.js";

/**
 * The compiled page, mounted the way the Dashboard mounts it, talking to this module's own server
 * code and a real PostgreSQL. The artifact is built from source for every run (support/artifacts.ts), so
 * these tests can never pass on stale output.
 *
 * The DOM is happy-dom's: nothing here says how the page looks, or that a browser behaves.
 */
const artifact = inject("pageArtifact");
let mount: ReturnType<typeof parseModuleUiExport>["mount"];
let database: TestDatabase;
let send: Send;
let leave: (() => Promise<void>)[] = [];

const HELD: Readonly<Record<Role, readonly string[]>> = {
  publisher: ["announcements.read", "announcements.write", "announcements.publish"],
  reader: ["announcements.read"],
  stranger: [],
  writer: ["announcements.read", "announcements.write"],
};

beforeAll(async () => {
  database = await createTestDatabase();
  send = await startModule(database.executor);
  const manifest = await readManifest();
  const namespace = (await import(pathToFileURL(artifact).href)) as unknown;
  mount = parseModuleUiExport(namespace, { id: manifest.id, version: manifest.version }).mount;
});

beforeEach(async () => {
  await database.sql("truncate announcements_items, announcements_pictures cascade");
});

afterEach(async () => {
  for (const close of leave) {
    await close();
  }
  leave = [];
});

afterAll(() => database.close());

/** What a test does with the page: look for what a person would look for, and press it. */
interface Page {
  readonly container: HTMLElement;
  readonly navigation: ModuleUiNavigation;
  readonly requests: string[];
  offline: boolean;
  /** Makes the server take its time over requests like this one, until what it returns is called. */
  hold(request: RegExp): () => void;
  text(): string;
  button(name: string): HTMLButtonElement | undefined;
  press(name: string): void;
  /** The way back to the list, above the title. */
  back(): void;
  field(name: string): HTMLInputElement | HTMLTextAreaElement;
  type(name: string, value: string): void;
  /** Chooses a file for the picture. */
  choose(file: Uint8Array): void;
  /** What the slide shows, by the size of the copy. */
  picture(copy: "screen" | "thumbnail"): string | undefined;
  close(): Promise<void>;
}

async function open(role: Role, path = ""): Promise<Page> {
  const container = document.createElement("div");
  document.body.append(container);
  const navigation = createLocalNavigation();
  navigation.navigate(path);
  const requests: string[] = [];
  let answering = 0;
  let held: { readonly request: RegExp; readonly until: Promise<void> } | undefined;
  let closed = false;
  const host: ModuleUiHostContext = {
    api: {
      async request(address, init) {
        const method = (init?.method ?? "GET") as "GET";
        requests.push(`${method} ${address}`);
        if (page.offline || closed) {
          throw new TypeError("The network is gone.");
        }
        const body =
          init?.body instanceof Blob
            ? new Uint8Array(await init.body.arrayBuffer())
            : typeof init?.body === "string"
              ? JSON.parse(init.body)
              : undefined;
        answering += 1;
        if (held?.request.test(`${method} ${address}`)) {
          await held.until;
        }
        const answer = await send(role, method, address, body).finally(() => {
          answering -= 1;
        });
        return new Response(JSON.stringify(answer.body === undefined ? {} : answer.body), {
          status: answer.status,
        });
      },
    },
    contributions: NO_MODULE_UI_CONTRIBUTIONS,
    display: undefined,
    moduleId: "announcements",
    navigation,
    permissions: { has: (permission) => HELD[role].includes(permission) },
    principal: { kind: "anonymous" },
    realtime: { subscribe: () => ({ close: () => undefined }) },
  };
  const page: Page = {
    back: () => container.querySelector<HTMLElement>(".ek-page-header__back")?.click(),
    button: (name) =>
      [...container.querySelectorAll("button")].find(
        (button) => (button.getAttribute("aria-label") ?? button.textContent?.trim()) === name,
      ),
    choose: (file) => {
      const input = page.field("picture") as HTMLInputElement;
      Object.defineProperty(input, "files", {
        configurable: true,
        value: [new File([new Uint8Array(file)], "poster")],
      });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    },
    close: async () => {
      await unmount?.();
      // Leaving stores what was typed, and that must not reach the next test.
      await expect.poll(() => answering).toBe(0);
      closed = true;
      expect(container.textContent).toBe("");
      container.remove();
    },
    container,
    field: (name) => {
      const found = container.querySelector<HTMLInputElement>(`[name="${name}"]`);
      if (found === null) {
        throw new Error(`There is no ${name} field.`);
      }
      return found;
    },
    hold: (request) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      held = { request, until: promise };
      return () => {
        held = undefined;
        resolve();
      };
    },
    navigation,
    offline: false,
    picture: (copy) =>
      container
        .querySelector<HTMLImageElement>(".announcements-slide img")
        ?.src.match(new RegExp(`/pictures/(.*)/${copy}\\.webp`, "u"))?.[1],
    press: (name) => {
      const button = page.button(name);
      if (button === undefined || button.disabled) {
        throw new Error(`"${name}" can't be pressed. The page says: ${page.text()}`);
      }
      button.click();
    },
    requests,
    text: () => container.textContent ?? "",
    type: (name, value) => {
      const field = page.field(name);
      // As a browser would: React listens for the event, and reads the value past its own setter.
      const prototype = Object.getPrototypeOf(field) as object;
      Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    },
  };
  const unmount = await mount(container, host);
  leave.push(page.close);
  return page;
}

/** Waits until the page shows something, as a person would. */
async function until<Result>(look: () => Result | false | null | undefined): Promise<Result> {
  let found: Result | false | null | undefined;
  await expect.poll(() => (found = look()), { interval: 10, timeout: 10_000 }).toBeTruthy();
  return found as Result;
}

const NEW = "items";
const now = async () => (await send<AnnouncementList>("publisher", "GET", "items")).body;

/** An announcement that is already there when the page opens. */
async function given(title: string, options: { readonly published: boolean }): Promise<string> {
  const id = crypto.randomUUID();
  await send("writer", "POST", "items", { content: { ...EMPTY_CONTENT, title }, id });
  if (options.published) {
    await send("publisher", "POST", `items/${id}/publish`, { version: 1 });
  }
  return id;
}

describe("the built page", () => {
  it("is one file that needs nothing from the host, and names no address of Ekklesia's", async () => {
    const source = await readFile(artifact, "utf8");
    expect(source).not.toMatch(/^import\s.*from\s*["'][^.]/mu);
    expect(source).not.toContain("process.env.NODE_ENV");
    expect(source).not.toContain("/api/v1/");
  });
});

describe("someone who may publish", () => {
  it("writes an announcement and publishes it", async () => {
    const page = await open("publisher");
    await until(() => page.text().includes("No announcements yet"));
    page.press("New");
    await until(() => page.text().includes("New announcement"));
    page.type("title", "Winter coat drive");
    page.type("link", "example.org/coats");
    // The words and the code on the slide follow at once.
    await until(() => page.container.querySelector(".announcements-slide svg path"));
    expect(page.container.querySelector(".announcements-slide")?.textContent).toContain(
      "Winter coat drive",
    );
    page.press("Publish");
    await until(() => page.text().includes("Current") && page.text().includes("Saved"));
    expect(page.button("Publish")).toBeUndefined();
    expect((await now()).announcements).toMatchObject([
      { published: { link: "example.org/coats", title: "Winter coat drive" }, status: "current" },
    ]);

    page.back();
    await until(() => page.text().includes("Current 1"));
    expect(page.container.querySelector("a.announcements-card")?.textContent).toContain(
      "No end date",
    );
  });

  it("is told what is missing, and nothing is published", async () => {
    const page = await open("publisher", NEW);
    await until(() => page.button("Publish"));
    page.type("message", "Bring a friend");
    page.type("until", "2020-01-01");
    page.press("Publish");
    await until(() => page.text().includes("Add a title"));
    expect(page.text()).toContain("This day has passed");
    expect(document.activeElement).toBe(page.field("title"));
    expect((await now()).announcements.every(({ published }) => published === null)).toBe(true);
  });

  it("takes one down and puts it back", async () => {
    const id = await given("Prayer meeting", { published: true });
    const page = await open("publisher", `items/${id}`);
    await until(() => page.button("More"));
    page.press("More");
    await until(() => page.button("Take down"));
    page.press("Take down");
    await until(() => page.button("Put back"));
    expect((await now()).pastCount).toBe(1);
    page.press("Put back");
    await until(() => page.text().includes("Current"));
    expect((await now()).announcements).toMatchObject([{ id, status: "current" }]);
  });

  it("discards changes to a published one, and can have them back", async () => {
    const id = await given("Prayer meeting", { published: true });
    const page = await open("publisher", `items/${id}`);
    await until(() => page.button("More"));
    page.type("message", "Room 4");
    await until(() => page.text().includes("Changes not published"));
    page.press("More");
    await until(() => page.button("Discard changes"));
    page.press("Discard changes");
    await until(() => page.text().includes("Changes discarded"));
    expect(page.field("message").value).toBe("");
    page.press("Undo");
    await until(() => page.field("message").value === "Room 4" && page.text().includes("Saved"));
    expect((await now()).announcements).toMatchObject([{ work: { draft: { message: "Room 4" } } }]);
  });
});

describe("typing while something else is still happening", () => {
  it.each([
    ["Publish", "just before the answer", 0],
    // Longer than words wait before they are saved.
    ["Publish", "long before the answer", 900],
    ["Discard draft", "just before the answer", 0],
  ])("asks before words typed during %s, %s, replace someone else's", async (action, _when, pause) => {
    const id = await given("Choir practice", { published: false });
    const page = await open("publisher", `items/${id}`);
    await until(() => page.button("More"));
    const release = page.hold(/\/(publish|discard)$/u);
    if (action === "Publish") {
      page.press(action);
    } else {
      page.press("More");
      await until(() => page.button(action));
      page.press(action);
    }
    await until(() => page.requests.some((request) => /\/(publish|discard)$/u.test(request)));
    await send("writer", "PUT", `items/${id}/draft`, {
      content: { ...EMPTY_CONTENT, message: "Room 12", title: "Choir practice" },
      version: 1,
    });
    page.type("message", "Room 4");
    await new Promise((resolve) => setTimeout(resolve, pause));
    release();
    await until(() => page.button("Keep mine"));
    expect(page.field("message").value).toBe("Room 4");
    expect((await now()).announcements).toMatchObject([
      { published: null, work: { draft: { message: "Room 12" }, version: 2 } },
    ]);
    page.press("Keep mine");
    await until(() => page.text().includes("Saved"));
    expect((await now()).announcements).toMatchObject([{ work: { draft: { message: "Room 4" } } }]);
  });

  it("saves what was typed during a publication as changes to it", async () => {
    const id = await given("Choir practice", { published: false });
    const page = await open("publisher", `items/${id}`);
    await until(() => page.button("Publish"));
    const release = page.hold(/\/publish$/u);
    page.press("Publish");
    await until(() => page.requests.some((request) => /\/publish$/u.test(request)));
    page.type("message", "Room 4");
    release();
    await until(() => page.text().includes("Changes not published"));
    expect(page.text()).not.toContain("Someone else changed this");
    expect((await now()).announcements).toMatchObject([
      { published: { message: "" }, work: { draft: { message: "Room 4" } } },
    ]);
  });

  it("does not bring a discarded draft back, and Undo has every last word", async () => {
    const id = await given("Choir practice", { published: false });
    const page = await open("publisher", `items/${id}`);
    await until(() => page.button("More"));
    const release = page.hold(/\/discard$/u);
    page.press("More");
    await until(() => page.button("Discard draft"));
    page.press("Discard draft");
    await until(() => page.requests.some((request) => /\/discard$/u.test(request)));
    page.type("message", "Room 4");
    release();
    await until(() => page.text().includes("Draft discarded"));
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect((await now()).announcements).toEqual([]);
    page.press("Undo");
    await until(() => page.text().includes("Drafts 1"));
    expect((await now()).announcements).toMatchObject([
      { id, work: { draft: { message: "Room 4" } } },
    ]);
  });
});

describe("someone who may write but not publish", () => {
  it("marks a draft ready instead", async () => {
    const page = await open("writer", NEW);
    await until(() => page.button("Ready to publish"));
    expect(page.button("Publish")).toBeUndefined();
    page.type("title", "Youth ski weekend");
    page.press("Ready to publish");
    await until(() => page.button("Not ready yet"));
    expect((await now()).announcements).toMatchObject([{ status: "draft", work: { ready: true } }]);
  });

  it("discards a draft, and can have it back from the list", async () => {
    const id = await given("Youth ski weekend", { published: false });
    const page = await open("writer", `items/${id}`);
    await until(() => page.button("More"));
    page.press("More");
    await until(() => page.button("Discard draft"));
    page.press("Discard draft");
    await until(() => page.text().includes("Draft discarded"));
    await until(() => page.text().includes("No announcements yet"));
    page.press("Undo");
    await until(() => page.text().includes("Drafts 1"));
    expect((await now()).announcements).toMatchObject([
      { id, work: { draft: { title: "Youth ski weekend" } } },
    ]);
  });

  it("keeps the same address, and so the focus, from the first letter on", async () => {
    const page = await open("writer", NEW);
    await until(() => page.button("Ready to publish"));
    const { path } = page.navigation.location();
    expect(path).toMatch(/^items\/new\//u);
    const moves: string[] = [];
    page.navigation.subscribe(() => moves.push(page.navigation.location().path));
    page.field("title").focus();
    page.type("title", "Choir practice");
    await until(() => page.text().includes("Saved"));
    expect(moves).toEqual([]);
    expect(document.activeElement).toBe(page.field("title"));

    // The address still leads to it, for someone who refreshes.
    await page.close();
    leave = [];
    const again = await open("writer", path);
    await until(() => again.container.querySelector("input"));
    expect(again.field("title").value).toBe("Choir practice");
  });

  it("is asked before anything replaces what someone else saved", async () => {
    const id = await given("Choir practice", { published: false });
    const [mine, theirs] = [
      await open("writer", `items/${id}`),
      await open("publisher", `items/${id}`),
    ];
    await until(() => mine.button("More") && theirs.button("More"));
    theirs.type("message", "Room 12");
    await until(
      () => theirs.text().includes("Saved") && theirs.requests.some((r) => /^PUT/u.test(r)),
    );
    await until(async () => (await now()).announcements[0]?.work?.draft?.message === "Room 12");
    mine.type("message", "Room 4");
    await until(() => mine.button("Keep mine"));
    expect((await now()).announcements[0]?.work?.draft?.message).toBe("Room 12");
    mine.press("Keep mine");
    await until(() => mine.text().includes("Saved"));
    expect((await now()).announcements[0]?.work?.draft?.message).toBe("Room 4");
  });

  it("does not lose what was typed without a connection", async () => {
    const page = await open("writer", NEW);
    await until(() => page.button("Ready to publish"));
    page.offline = true;
    page.type("title", "Typed on the train");
    await until(() => page.text().includes("Not saved"));
    page.back();
    await until(() => page.text().includes(`"Typed on the train" isn't saved yet`));
    page.offline = false;
    page.press("Open");
    await until(() => page.container.querySelector("input"));
    expect(page.field("title").value).toBe("Typed on the train");
    page.back();
    await until(() => page.text().includes("Drafts 1"));
    await until(() => !page.text().includes("isn't saved yet"));
  });

  it("does not lose it the second time either", async () => {
    const page = await open("writer", NEW);
    await until(() => page.button("Ready to publish"));
    page.offline = true;
    page.type("title", "Typed on the train");
    await until(() => page.text().includes("Not saved"));
    page.back();
    await until(() => page.text().includes("isn't saved yet"));
    page.press("Open");
    await until(() => page.button("Try again"));
    page.offline = false;
    page.press("Try again");
    await until(() => page.text().includes("Saved") && !page.text().includes("Not saved"));

    // Stored for now, but its editor is still open, and the train enters a tunnel.
    page.offline = true;
    page.type("title", "Typed in the tunnel");
    await until(() => page.text().includes("Not saved"));
    page.back();
    await until(() => page.text().includes(`"Typed in the tunnel" isn't saved yet`));
    page.press("Open");
    await until(() => page.container.querySelector("input"));
    expect(page.field("title").value).toBe("Typed in the tunnel");
    page.offline = false;
    page.back();
    await until(async () => (await now()).announcements[0]?.work?.draft?.title.includes("tunnel"));
    await until(() => page.text().includes("Drafts 1") && !page.text().includes("isn't saved yet"));
  });
});

describe("a picture", () => {
  const photo = async (colour = "#c4543a") =>
    new Uint8Array(
      await sharp({ create: { background: colour, channels: 3, height: 60, width: 80 } })
        .jpeg()
        .toBuffer(),
    );
  const layout = (page: Page) =>
    page.container.querySelector<HTMLElement>(".announcements-slide")?.dataset.layout;
  const option = (page: Page, value: string) =>
    page.container.querySelector<HTMLInputElement>(`[name="layout"][value="${value}"]`);

  it("goes beside the words, or over the whole screen", async () => {
    const page = await open("publisher", NEW);
    await until(() => page.button("Publish"));
    page.type("title", "Baptism Sunday");
    expect([layout(page), option(page, "fill")]).toEqual(["words", null]);
    page.choose(await photo());
    const pictureId = await until(() => page.picture("screen"));
    expect([layout(page), option(page, "beside")?.checked]).toEqual(["beside", true]);
    expect(page.container.querySelector(".announcements-slide")?.textContent).toBe(
      "Baptism Sunday",
    );
    option(page, "fill")?.click();
    await until(() => layout(page) === "fill");
    expect(page.container.querySelector(".announcements-slide")?.textContent).toBe("");
    page.press("Publish");
    await until(() => page.text().includes("Current") && page.text().includes("Saved"));
    expect((await now()).announcements).toMatchObject([
      { published: { layout: "fill", pictureId, title: "Baptism Sunday" } },
    ]);

    page.back();
    await until(() => page.picture("thumbnail") === pictureId && layout(page) === "fill");
    const reader = await open("reader");
    await until(() => reader.picture("thumbnail") === pictureId);
  });

  it("is waited for by whoever publishes at once", async () => {
    const page = await open("publisher", NEW);
    await until(() => page.button("Publish"));
    page.type("title", "Baptism Sunday");
    page.choose(await photo());
    page.press("Publish");
    await until(() => page.text().includes("Current") && page.text().includes("Saved"));
    const pictureId = page.picture("screen");
    expect(pictureId).toBeDefined();
    expect((await now()).announcements).toMatchObject([{ published: { pictureId } }]);
  });

  it("that did not arrive keeps the announcement from being published without it", async () => {
    const page = await open("publisher", NEW);
    await until(() => page.button("Publish"));
    page.type("title", "Baptism Sunday");
    await until(() => page.text().includes("Saved"));
    page.choose(new TextEncoder().encode("Not a picture."));
    page.press("Publish");
    await until(() => page.text().includes("Use a JPEG, PNG or WebP picture"));
    await until(() => page.button("Publish")?.disabled === false);
    expect((await now()).announcements).toMatchObject([{ published: null }]);
    // Knowing that, they may still want to.
    page.press("Publish");
    await until(() => page.text().includes("Current"));
  });

  it("still arrives when its announcement is left while it uploads", async () => {
    const page = await open("publisher", NEW);
    await until(() => page.button("Publish"));
    page.type("title", "Baptism Sunday");
    page.choose(await photo());
    page.back();
    await until(() => page.text().includes("Drafts 1") && page.picture("thumbnail"));
  });

  it("can be changed, taken out, and is kept until the new one is there", async () => {
    const page = await open("writer", NEW);
    await until(() => page.button("Upload picture"));
    page.type("title", "Baptism Sunday");
    page.choose(await photo());
    const first = await until(() => page.picture("screen"));
    option(page, "fill")?.click();
    page.choose(await photo("#214e5f"));
    expect(page.picture("screen")).toBe(first);
    await until(() => page.picture("screen") !== first);
    // Where it goes was chosen for the announcement, not for one file.
    expect(layout(page)).toBe("fill");
    page.press("Remove picture");
    await until(() => layout(page) === "words" && page.text().includes("Saved"));
    expect(document.activeElement).toBe(page.button("Upload picture"));
    expect((await now()).announcements).toMatchObject([
      { pictures: [], work: { draft: { layout: "beside", pictureId: null } } },
    ]);
  });

  it("that can't be used says why, and leaves the words alone", async () => {
    const page = await open("writer", NEW);
    await until(() => page.button("Upload picture"));
    page.type("title", "Baptism Sunday");
    page.choose(new TextEncoder().encode("Not a picture."));
    await until(() => page.text().includes("Use a JPEG, PNG or WebP picture"));
    const before = page.requests.length;
    page.choose(new Uint8Array(PICTURE_LIMITS.bytes + 1));
    await until(() => page.text().includes("This picture is too large"));
    expect(page.requests.slice(before)).not.toContain("POST pictures");
    page.offline = true;
    page.choose(await photo());
    await until(() => page.text().includes("That didn't upload. Try again."));
    page.offline = false;
    page.choose(await photo());
    await until(() => page.picture("screen"));
    expect(page.text()).not.toContain("That didn't upload");
    expect(page.field("title").value).toBe("Baptism Sunday");
  });
});

describe("until a screen shows announcements", () => {
  const signage = createTestSignage();

  afterAll(async () => {
    send = await startModule(database.executor);
    await database.sql("truncate announcements_turns");
  });

  it.each([
    ["Screens need the Signage module.", undefined],
    ["Add them to a timeline in Signage.", signage.provided],
  ])("says so where there is something to show: %s", async (what, provided) => {
    send = await startModule(database.executor, {}, undefined, provided);
    await given("A draft", { published: false });
    const before = await open("reader");
    await until(() => before.text().includes("No announcements yet"));
    expect(before.text()).not.toContain("No screen shows");
    await given("Winter retreat", { published: true });
    const page = await open("reader");
    await until(() => page.text().includes(`No screen shows announcements yet. ${what}`));
  });

  it("and no longer after that", async () => {
    await given("Winter retreat", { published: true });
    await signage.next();
    const page = await open("reader");
    await until(() => page.text().includes("Winter retreat"));
    expect(page.text()).not.toContain("No screen shows");
  });
});

describe("someone who may only read", () => {
  it("sees what is published, and nothing to change it with", async () => {
    await given("Youth ski weekend", { published: false });
    const id = await given("Prayer meeting", { published: true });
    const page = await open("reader");
    await until(() => page.text().includes("Current 1"));
    expect(page.text()).not.toContain("Youth ski weekend");
    expect(page.button("New")).toBeUndefined();
    page.container.querySelector<HTMLAnchorElement>("a.announcements-card")?.click();
    await until(() => page.text().includes("No end date"));
    expect(page.navigation.location().path).toBe(`items/${id}`);
    expect(page.container.querySelectorAll("input, textarea")).toHaveLength(0);
  });

  it("is brought to the list from the address that starts a new one", async () => {
    const page = await open("reader", NEW);
    await until(() => page.text().includes("No announcements yet"));
    expect(page.navigation.location().path).toBe("");
  });

  it("is told when an announcement isn't there", async () => {
    const page = await open("reader", `items/${crypto.randomUUID()}`);
    await until(() => page.text().includes("This announcement isn't here any more"));
  });
});

describe("someone without any of the permissions", () => {
  it("is told so, and nothing is asked of the server", async () => {
    const page = await open("stranger");
    await until(() => page.text().includes("You can't see announcements"));
    expect(page.requests).toEqual([]);
  });
});
