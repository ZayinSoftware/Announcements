import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Announcement, AnnouncementList, Picture } from "../src/shared/announcement.js";
import { type AnnouncementContent, EMPTY_CONTENT } from "../src/shared/content.js";
import { readScreenPayload } from "../src/shared/screen.js";
import { createTestDatabase, type TestDatabase } from "./support/database.js";
import { readManifest, type Send, startModule } from "./support/module.js";
import { createTestSignage, type TestSignage } from "./support/signage.js";

/** What Signage is answered when it asks this module for a slide, on a real PostgreSQL. */

/** Noon on Wednesday 6 January 2027 where the church is. */
const NOON = new Date("2027-01-06T18:00:00Z");
const DAY = 86_400_000;

let database: TestDatabase;
let signage: TestSignage;
let send: Send;

const start = (settings: Readonly<Record<string, string>> = {}) =>
  startModule(database.executor, settings, undefined, signage.provided);

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(() => database.close());

beforeEach(async () => {
  vi.useFakeTimers({ now: NOON, toFake: ["Date"] });
  signage = createTestSignage();
  send = await start();
});

afterEach(async () => {
  vi.useRealTimers();
  await database.sql(
    "truncate announcements_items, announcements_pictures, announcements_turns cascade",
  );
});

async function draft(title: string, fields: Partial<AnnouncementContent> = {}): Promise<string> {
  const id = randomUUID();
  const content = { ...EMPTY_CONTENT, title, ...fields };
  expect((await send("writer", "POST", "/items", { content, id })).status).toBe(200);
  vi.setSystemTime(Date.now() + 1000);
  return id;
}

async function published(title: string, fields: Partial<AnnouncementContent> = {}) {
  const id = await draft(title, fields);
  await publish(id, 1);
  return id;
}

async function publish(id: string, version: number) {
  const answer = await send("publisher", "POST", `/items/${id}/publish`, { version });
  expect(answer.status).toBe(200);
}

async function save(
  id: string,
  version: number,
  title: string,
  fields: Partial<AnnouncementContent> = {},
) {
  const content = { ...EMPTY_CONTENT, title, ...fields };
  const answer = await send("writer", "PUT", `/items/${id}/draft`, { content, version });
  expect(answer.status).toBe(200);
}

async function uploaded(width = 80, height = 60): Promise<string> {
  const file = await sharp({ create: { background: "#c4543a", channels: 3, height, width } })
    .jpeg()
    .toBuffer();
  const answer = await send<Picture>("writer", "POST", "/pictures", new Uint8Array(file));
  expect(answer.status).toBe(200);
  return answer.body.id;
}

const act = (id: string, action: "put-back" | "take-down") =>
  send<Announcement>("publisher", "POST", `/items/${id}/${action}`);

const list = async () => (await send<AnnouncementList>("reader", "GET", "/items")).body;

/** The titles of the next slides in one place. */
async function turns(count: number, where?: Parameters<TestSignage["next"]>[0]) {
  const titles: unknown[] = [];
  for (let turn = 0; turn < count; turn += 1) {
    const slide = await signage.next(where);
    const [variant] = slide?.variants ?? [];
    titles.push(variant === undefined ? null : readScreenPayload(variant.payload).title);
  }
  return titles;
}

describe("with Signage", () => {
  it("offers the slide its manifest declares, and stops when the module does", async () => {
    const { contributions } = await readManifest();
    expect(contributions).toMatchObject([
      {
        id: signage.registration?.renderer.contributionId,
        version: signage.registration?.renderer.contributionVersion,
      },
    ]);
    const before = signage;
    signage = createTestSignage();
    // Starting again stops first, as Ekklesia does when it restarts.
    await start();
    expect(before.registration).toBeUndefined();
    expect(signage.registration).toBeDefined();
  });

  it("runs without it, and says that nothing shows announcements", async () => {
    send = await startModule(database.executor);
    await published("Winter retreat");
    expect((await list()).screens).toBe("none");
  });

  it("knows whether a timeline has ever asked", async () => {
    expect((await list()).screens).toBe("unused");
    // Asking counts, also when there is nothing to show yet.
    expect(await signage.next()).toBeNull();
    expect((await list()).screens).toBe("used");
    // It also knows after a restart.
    signage = createTestSignage();
    send = await start();
    expect((await list()).screens).toBe("used");
  });

  it("says that nothing shows announcements once Signage is gone, also after it was used", async () => {
    await published("Winter retreat");
    expect(await turns(1)).toEqual(["Winter retreat"]);
    // Signage was disabled or removed, and Ekklesia restarted.
    send = await startModule(database.executor);
    expect((await list()).screens).toBe("none");
  });

  it("has nothing for a rotation it does not offer", async () => {
    await published("Winter retreat");
    const answer = await signage.registration?.resolveNext({
      at: NOON.toISOString(),
      channelGroupId: "lobby",
      selectionScopeId: "loop",
      sourceId: "something-else",
    });
    expect(answer).toBeNull();
    expect((await list()).screens).toBe("unused");
  });
});

describe("taking turns", () => {
  it("gives every current announcement one turn a round, in the order of the list", async () => {
    await published("One");
    await draft("A draft");
    await published("Two");
    await published("Next week", { showFrom: "2027-01-13" });
    await act(await published("Taken down"), "take-down");
    await published("Three", { showFrom: "2027-01-06", showUntil: "2027-01-06" });
    expect(await turns(7)).toEqual(["One", "Two", "Three", "One", "Two", "Three", "One"]);
    const current = (await list()).announcements.filter(({ status }) => status === "current");
    expect(current.map((announcement) => announcement.published?.title)).toEqual([
      "One",
      "Two",
      "Three",
    ]);
  });

  it("shows everything to each group of screens and in each rotation", async () => {
    await published("One");
    await published("Two");
    expect(await turns(1, { group: "lobby" })).toEqual(["One"]);
    expect(await turns(2, { group: "hall" })).toEqual(["One", "Two"]);
    expect(await turns(1, { scope: "another" })).toEqual(["One"]);
    expect(await turns(2, { group: "lobby" })).toEqual(["Two", "One"]);
  });

  it("goes on from the same place when announcements come and go", async () => {
    const [one, two] = [await published("One"), await published("Two")];
    await published("Three");
    expect(await turns(2)).toEqual(["One", "Two"]);
    await act(two, "take-down");
    await published("Four");
    expect(await turns(3)).toEqual(["Three", "Four", "One"]);
    await act(two, "put-back");
    await act(one, "take-down");
    expect(await turns(4)).toEqual(["Two", "Three", "Four", "Two"]);
  });

  it("goes by when announcements were started, and by their ids when that is the same moment", async () => {
    const ids: string[] = [randomUUID(), randomUUID(), randomUUID()].sort();
    for (const id of ids.toReversed()) {
      vi.setSystemTime(NOON);
      const content = { ...EMPTY_CONTENT, title: id };
      await send("writer", "POST", "/items", { content, id });
      await publish(id, 1);
    }
    expect(await turns(4)).toEqual([...ids, ids[0]]);
  });

  it("keeps its place when the server restarts", async () => {
    await published("One");
    await published("Two");
    expect(await turns(1)).toEqual(["One"]);
    signage = createTestSignage();
    send = await start();
    expect(await turns(1)).toEqual(["Two"]);
  });

  it("starts and ends announcements at the church's midnight, with nobody doing anything", async () => {
    await published("Tonight", { showUntil: "2027-01-06" });
    await published("Tomorrow", { showFrom: "2027-01-07" });
    vi.setSystemTime(new Date("2027-01-07T05:59:59.999Z"));
    expect(await turns(2)).toEqual(["Tonight", "Tonight"]);
    vi.setSystemTime(new Date("2027-01-07T06:00:00Z"));
    expect(await turns(2)).toEqual(["Tomorrow", "Tomorrow"]);
  });
});

describe("a slide", () => {
  it("carries the published words, and until when they may be shown", async () => {
    const id = await published("Winter retreat", {
      link: "example.org/retreat",
      message: "January 22 to 24",
      showUntil: "2027-01-10",
    });
    await save(id, 2, "Winter retreat, moved");
    expect(await signage.next()).toEqual({
      availableUntil: "2027-01-11T06:00:00.000Z",
      itemId: id,
      itemRevision: expect.any(String) as string,
      label: "Winter retreat",
      pictures: [],
      variants: [
        {
          audienceKey: null,
          payload: {
            layout: "beside",
            link: "example.org/retreat",
            message: "January 22 to 24",
            picture: null,
            title: "Winter retreat",
          },
        },
      ],
    });
  });

  it("has no end when nobody gave it one, or when they meant for ever", async () => {
    await published("Welcome");
    await published("Welcome too", { showUntil: "9999-12-31" });
    expect((await signage.next())?.availableUntil).toBeNull();
    expect((await signage.next())?.availableUntil).toBeNull();
  });

  it("ends by the time zone in Settings", async () => {
    send = await startModule(database.executor, { timezone: "+05:00" }, undefined, {
      ...signage.provided,
    });
    await published("Tonight", { showUntil: "2027-01-07" });
    expect((await signage.next())?.availableUntil).toBe("2027-01-07T19:00:00.000Z");
  });

  it("is another revision once changes are published, and only then", async () => {
    const id = await published("Winter retreat");
    const before = await signage.refresh(id);
    await save(id, 2, "Winter retreat, moved");
    expect(await signage.refresh(id)).toEqual(before);
    await publish(id, 3);
    const after = await signage.refresh(id);
    expect(after.itemRevision).not.toBe(before.itemRevision);
    expect(after.variants[0]?.payload).toMatchObject({ title: "Winter retreat, moved" });
  });

  it("is withdrawn when it may not be shown any more", async () => {
    const takenDown = await published("Taken down");
    await act(takenDown, "take-down");
    const over = await published("Over", { showUntil: "2027-01-06" });
    const neverPublished = await draft("A draft");
    vi.setSystemTime(NOON.getTime() + DAY);
    for (const id of [takenDown, over, neverPublished, randomUUID(), "not-an-id"]) {
      expect(await signage.refresh(id)).toMatchObject({ itemId: id, withdrawn: true });
    }
    await act(takenDown, "put-back");
    expect(await signage.refresh(takenDown)).not.toHaveProperty("withdrawn");
  });
});

describe("a slide's picture", () => {
  const find = (itemId: string, key: string, revision = key) =>
    signage.registration?.readPicture({ itemId, key, revision });

  it("is named with its size, and has an address only when Signage asks for one", async () => {
    const picture = await uploaded(90, 60);
    const id = await published("Baptism Sunday", { layout: "fill", pictureId: picture });
    const slide = await signage.next();
    expect(slide?.pictures).toEqual([{ height: 60, key: picture, revision: picture, width: 90 }]);
    // The words go with it, for a screen that does not have the picture.
    expect(slide?.variants[0]?.payload).toEqual({
      layout: "fill",
      link: "",
      message: "",
      picture,
      title: "Baptism Sunday",
    });
    expect(JSON.stringify(slide)).not.toContain("http");
    expect(await find(id, picture)).toEqual({
      url: expect.stringContaining(`/${picture}/screen.webp`) as string,
    });
  });

  it("has no address for a version of it that never was", async () => {
    const [first, second] = [await uploaded(), await uploaded()];
    const id = await published("Baptism Sunday", { pictureId: first });
    await save(id, 2, "Baptism Sunday", { pictureId: second });
    await publish(id, 3);
    // Both were shown with it, but neither is a version of the other.
    expect(await find(id, first, second)).toBeNull();
    expect(await find(id, first, "1")).toBeNull();
    expect(await find(id, first)).toMatchObject({ url: expect.any(String) as string });
  });

  it("can be asked for after its slide is over, but not before it was published", async () => {
    const [first, second] = [await uploaded(), await uploaded()];
    const id = await published("Baptism Sunday", { pictureId: first });
    await save(id, 2, "Baptism Sunday", { pictureId: second });
    expect(await find(id, second)).toBeNull();

    await publish(id, 3);
    await act(id, "take-down");
    expect(await find(id, first)).toMatchObject({ url: expect.any(String) as string });
    expect(await find(id, second)).toMatchObject({ url: expect.any(String) as string });
  });

  it("is not given out for another announcement, or for a name that is none", async () => {
    const picture = await uploaded();
    const id = await published("Baptism Sunday", { pictureId: picture });
    const other = await published("Winter retreat");
    expect(await find(other, picture)).toBeNull();
    expect(await find(id, randomUUID())).toBeNull();
    expect(await find(id, "../secrets")).toBeNull();
    expect(await find("not-an-id", picture)).toBeNull();
  });
});

describe("telling Signage", () => {
  it("speaks up when what people see changes, and at no other time", async () => {
    const id = await draft("Winter retreat");
    await save(id, 1, "Winter retreat, moved");
    await send("writer", "POST", `/items/${id}/ready`, { ready: true });
    await send("publisher", "POST", `/items/${id}/publish`, { version: 1 });
    expect(signage.told).toEqual([]);
    await publish(id, 2);
    expect(signage.told).toEqual([id]);
    await act(id, "take-down");
    await act(id, "put-back");
    expect(signage.told).toEqual([id, id, id]);
    await save(id, 3, "Winter retreat");
    await send("writer", "POST", `/items/${id}/discard`, { version: 4 });
    expect(signage.told).toHaveLength(3);
  });
});
