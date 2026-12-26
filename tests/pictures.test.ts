import { randomUUID } from "node:crypto";
import type { ModuleDatabaseExecutor } from "@ekklesia/module-database";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Announcement, AnnouncementFailure, Picture } from "../src/shared/announcement.js";
import { type AnnouncementContent, EMPTY_CONTENT, PICTURE_LIMITS } from "../src/shared/content.js";
import { createTestDatabase, type TestDatabase } from "./support/database.js";
import { type Role, type Send, startModule } from "./support/module.js";
import { createTestStorage, type TestStorage } from "./support/storage.js";

/** Pictures through the module's own routes: real image files, a real PostgreSQL, storage in memory. */

const NOON = new Date("2027-01-06T18:00:00Z");
const DAY = 86_400_000;

let database: TestDatabase;
let storage: TestStorage;
let send: Send;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(() => database.close());

beforeEach(async () => {
  vi.useFakeTimers({ now: NOON, toFake: ["Date"] });
  storage = createTestStorage(["pictures"]);
  send = await startModule(database.executor, {}, storage);
});

afterEach(async () => {
  vi.useRealTimers();
  await database.sql("truncate announcements_items, announcements_pictures cascade");
});

const later = (milliseconds: number) => vi.setSystemTime(Date.now() + milliseconds);

function canvas(width: number, height: number, colour = "#c4543a") {
  return sharp({ create: { background: colour, channels: 4, height, width } });
}

const photo = async (width = 80, height = 60) =>
  new Uint8Array(await canvas(width, height).jpeg().toBuffer());

const upload = (file: Uint8Array, role: Role = "writer") =>
  send<Picture & AnnouncementFailure>(role, "POST", "/pictures", file);

async function uploaded(file?: Uint8Array): Promise<string> {
  const answer = await upload(file ?? (await photo()));
  expect(answer.status).toBe(200);
  return answer.body.id;
}

function content(fields: Partial<AnnouncementContent>): AnnouncementContent {
  return { ...EMPTY_CONTENT, title: "Baptism Sunday", ...fields };
}

async function draft(fields: Partial<AnnouncementContent>): Promise<Announcement> {
  const answer = await send<Announcement>("writer", "POST", "/items", {
    content: content(fields),
    id: randomUUID(),
  });
  expect(answer.status).toBe(200);
  return answer.body;
}

const save = ({ id, work }: Announcement, fields: Partial<AnnouncementContent>) =>
  send<Announcement & AnnouncementFailure>("writer", "PUT", `/items/${id}/draft`, {
    content: content(fields),
    version: work?.version,
  });

const act = (role: Role, id: string, action: string, body?: unknown) =>
  send<Announcement>(role, "POST", `/items/${id}/${action}`, body);

const idsIn = (announcement: Announcement) => announcement.pictures.map(({ id }) => id).sort();

const stored = (id: string, name: string) => storage.objects.get(`pictures/${id}/${name}`);

/** The pictures there still are, by what storage and the database each say. */
async function remaining(): Promise<readonly string[]> {
  const rows = await database.sql("select id::text from announcements_pictures order by id");
  const ids = rows.map(({ id }) => String(id));
  expect([...new Set([...storage.objects.keys()].map((key) => key.split("/")[1]))].sort()).toEqual(
    ids,
  );
  return ids;
}

describe("uploading a picture", () => {
  it.each([
    ["jpeg", "jpg"],
    ["png", "png"],
    ["webp", "webp"],
  ] as const)("keeps a %s as it was, with the two copies that are shown", async (type, ending) => {
    const file = new Uint8Array(await canvas(3000, 1500).toFormat(type).toBuffer());
    const { body, status } = await upload(file);
    expect(status).toBe(200);
    expect(body.screenUrl).toContain(`/${body.id}/screen.webp`);
    expect(body.thumbnailUrl).toContain(`/${body.id}/thumbnail.webp`);
    expect(body.validFor).toBe(900);

    expect(stored(body.id, `original.${ending}`)).toEqual({
      bytes: file,
      contentType: `image/${type}`,
    });
    for (const [name, width, height] of [
      ["screen.webp", 1920, 960],
      ["thumbnail.webp", 640, 320],
    ] as const) {
      const copy = stored(body.id, name);
      expect(copy?.contentType).toBe("image/webp");
      expect(await sharp(copy?.bytes).metadata()).toMatchObject({ format: "webp", height, width });
    }
    expect(await database.sql("select format, width, height from announcements_pictures")).toEqual([
      { format: ending, height: 960, width: 1920 },
    ]);
  });

  it("never makes a small picture larger", async () => {
    const id = await uploaded(await photo(80, 60));
    expect(await sharp(stored(id, "screen.webp")?.bytes).metadata()).toMatchObject({
      height: 60,
      width: 80,
    });
  });

  it("turns a photo the right way up, and says nothing of where it was taken", async () => {
    const file = await canvas(80, 60)
      .withExif({ IFD0: { Artist: "Pat Morgan" }, IFD3: { GPSLatitude: "41/1 52/1 0/1" } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    expect((await sharp(file).metadata()).exif).toBeDefined();
    const id = await uploaded(new Uint8Array(file));
    for (const name of ["screen.webp", "thumbnail.webp"]) {
      const shown = await sharp(stored(id, name)?.bytes).metadata();
      expect([shown.width, shown.height, shown.orientation]).toEqual([60, 80, undefined]);
      expect(shown.exif).toBeUndefined();
    }
  });

  it("keeps what is see-through see-through", async () => {
    const id = await uploaded(new Uint8Array(await canvas(40, 40, "#00000000").png().toBuffer()));
    const { channels, isOpaque } = await sharp(stored(id, "screen.webp")?.bytes).stats();
    expect([channels.length, isOpaque]).toEqual([4, false]);
  });

  it.each([
    ["nothing", new Uint8Array()],
    ["words", new TextEncoder().encode("Not a picture.")],
    [
      "a drawing that can hold a program",
      new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg' width='9' height='9'/>"),
    ],
    ["only the start of one", new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16])],
  ])("refuses %s", async (_what, file) => {
    expect(await upload(file)).toEqual({
      body: {
        code: "ANNOUNCEMENTS_PICTURE_UNUSABLE",
        message: "This file is not a JPEG, PNG or WebP picture that can be read.",
      },
      status: 422,
    });
    expect(await remaining()).toEqual([]);
  });

  it("refuses a kind of picture browsers do not all show, and one that was cut short", async () => {
    const gif = new Uint8Array(await canvas(40, 40).gif().toBuffer());
    const whole = await sharp(
      Buffer.from(Array.from({ length: 300 * 300 * 3 }, (_, index) => (index * 7919) % 251)),
      { raw: { channels: 3, height: 300, width: 300 } },
    )
      .jpeg()
      .toBuffer();
    for (const file of [gif, new Uint8Array(whole.subarray(0, whole.length / 2))]) {
      expect(await upload(file)).toMatchObject({
        body: { code: "ANNOUNCEMENTS_PICTURE_UNUSABLE" },
        status: 422,
      });
    }
    expect(await remaining()).toEqual([]);
  });

  it("refuses a small file that unpacks into a very large picture", async () => {
    const side = Math.ceil(Math.sqrt(PICTURE_LIMITS.pixels)) + 1;
    const bomb = await sharp({
      create: { background: "#fff", channels: 3, height: side, width: side },
      limitInputPixels: false,
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(await upload(new Uint8Array(bomb))).toMatchObject({
      body: { code: "ANNOUNCEMENTS_PICTURE_TOO_LARGE" },
      status: 413,
    });
    expect(await remaining()).toEqual([]);
  });

  it("is for people who may write", async () => {
    expect((await upload(await photo(), "reader")).status).toBe(403);
  });

  it("leaves nothing behind when storage stops half way", async () => {
    storage.failing = /^put .*thumbnail/u;
    await expect(upload(await photo())).rejects.toMatchObject({
      code: "STORAGE_PROVIDER_UNAVAILABLE",
    });
    expect(await remaining()).toEqual([]);
  });

  it("still knows of what it could not remove, and does so later", async () => {
    storage.failing = /screen|thumbnail/u;
    await expect(upload(await photo())).rejects.toMatchObject({
      code: "STORAGE_PROVIDER_UNAVAILABLE",
    });
    const rows = await database.sql("select id from announcements_pictures");
    expect(rows).toHaveLength(1);

    storage.failing = undefined;
    const next = await uploaded();
    expect(await remaining()).toEqual([next]);
  });
});

describe("a picture in an announcement", () => {
  it("comes with every answer that has the announcement in it", async () => {
    const pictureId = await uploaded();
    const { id, pictures, work } = await draft({ layout: "fill", pictureId });
    expect(work?.draft).toMatchObject({ layout: "fill", pictureId });
    expect(pictures).toEqual([
      {
        id: pictureId,
        screenUrl: expect.stringContaining(`${pictureId}/screen.webp`),
        thumbnailUrl: expect.stringContaining(`${pictureId}/thumbnail.webp`),
        validFor: 900,
      },
    ]);

    const found = await send<{ announcement: Announcement }>("writer", "GET", `/items/${id}`);
    expect(idsIn(found.body.announcement)).toEqual([pictureId]);
    const changed = await act("writer", id, "discard", { version: 7 });
    expect(changed.status).toBe(409);
    expect(changed.body).toMatchObject({ announcement: { pictures: [{ id: pictureId }] } });

    expect((await act("publisher", id, "publish", { version: 1 })).status).toBe(200);
    await act("publisher", id, "take-down");
    const past = await send<{ announcements: Announcement[] }>("reader", "GET", "/past");
    expect(past.body.announcements.map(idsIn)).toEqual([[pictureId]]);
  });

  it("is copied with the words when an announcement is duplicated", async () => {
    const pictureId = await uploaded();
    const { id } = await draft({ layout: "fill", pictureId });
    const copy = await act("writer", id, "duplicate", { id: randomUUID() });
    expect(copy.body.work?.draft).toMatchObject({ layout: "fill", pictureId });
    expect(idsIn(copy.body)).toEqual([pictureId]);
  });

  it("is only shown to readers once it is published", async () => {
    const [first, second] = [await uploaded(), await uploaded()];
    const announcement = await draft({ pictureId: first });
    const { body } = await act("publisher", announcement.id, "publish", { version: 1 });
    const changed = await save(body, { pictureId: second });
    expect(idsIn(changed.body)).toEqual([first, second].sort());

    const list = await send<{ announcements: Announcement[] }>("reader", "GET", "/items");
    expect(list.body.announcements.map(idsIn)).toEqual([[first]]);
    expect(JSON.stringify(list.body)).not.toContain(second);
  });

  it("has to be one that was uploaded", async () => {
    const announcement = await draft({});
    const answer = await save(announcement, { pictureId: randomUUID() });
    expect([answer.status, answer.body.code]).toEqual([400, "ANNOUNCEMENTS_INVALID_REQUEST"]);
  });

  it("cannot be one whose files are not all there yet", async () => {
    const announcement = await draft({});
    let early: Awaited<ReturnType<typeof save>> | undefined;
    const slow = createTestStorage(["pictures"]);
    const sendToSlow = await startModule(
      database.executor,
      {},
      {
        ...slow,
        bucket: (name) => {
          const bucket = slow.bucket(name);
          return {
            ...bucket,
            put: async (key, ...rest) => {
              if (key.endsWith("thumbnail.webp")) {
                early = await save(announcement, { pictureId: key.split("/")[0] ?? "" });
              }
              return bucket.put(key, ...rest);
            },
          };
        },
      },
    );
    const { body } = await sendToSlow<Picture>("writer", "POST", "/pictures", await photo());
    expect(early?.status).toBe(400);
    expect((await save(announcement, { pictureId: body.id })).status).toBe(200);
  });
});

describe("pictures nobody has", () => {
  it("are kept for a week, then cleared away by a later upload", async () => {
    const [published, inDraft, replaced] = [await uploaded(), await uploaded(), await uploaded()];
    const announcement = await draft({ pictureId: replaced });
    await act("publisher", announcement.id, "publish", { version: 1 });
    const { body } = await save(
      { ...announcement, work: { ...work(announcement), version: 2 } },
      {
        pictureId: published,
      },
    );
    await act("publisher", announcement.id, "publish", { version: body.work?.version });
    await draft({ pictureId: inDraft });
    const unused = await uploaded();

    later(6 * DAY);
    const recent = await uploaded();
    expect(await remaining()).toEqual([published, inDraft, replaced, unused, recent].sort());

    later(2 * DAY);
    const newest = await uploaded();
    // What was published once is part of the record, replaced or not.
    expect(await remaining()).toEqual([published, inDraft, replaced, recent, newest].sort());
  });

  it("are still there for whoever changes their mind, however old they are", async () => {
    const pictureId = await uploaded();
    const announcement = await draft({ pictureId });
    later(30 * DAY);
    // Taken out of one draft, and thrown away with another.
    const { body } = await save(announcement, {});
    await uploaded();
    const again = await save(body, { pictureId });
    expect(again.status).toBe(200);

    later(30 * DAY);
    await act("writer", announcement.id, "discard", { version: again.body.work?.version });
    await uploaded();
    expect(idsIn(await draft({ pictureId }))).toEqual([pictureId]);
  });

  it("stay when storage cannot remove them, and do not stop the upload", async () => {
    const old = await uploaded();
    later(8 * DAY);
    storage.failing = new RegExp(old, "u");
    const next = await uploaded();
    expect(await remaining()).toEqual([old, next].sort());

    storage.failing = undefined;
    const last = await uploaded();
    expect(await remaining()).toEqual([next, last].sort());
  });

  it("cannot be used again once one of its files is gone, and lose the rest later", async () => {
    const old = await uploaded();
    const announcement = await draft({});
    later(8 * DAY);
    storage.failing = /^delete .*thumbnail/u;
    const next = await uploaded();
    expect([stored(old, "screen.webp"), stored(old, "thumbnail.webp")]).toEqual([
      undefined,
      expect.anything(),
    ]);
    const answer = await save(announcement, { pictureId: old });
    expect([answer.status, answer.body.code]).toEqual([400, "ANNOUNCEMENTS_INVALID_REQUEST"]);

    storage.failing = undefined;
    const last = await uploaded();
    expect(await remaining()).toEqual([next, last].sort());
  });

  it("stay for another week when someone used one just before it was cleared away", async () => {
    const old = await uploaded();
    const announcement = await draft({});
    later(8 * DAY);
    // Found to be left over, and then put in a draft and taken out again.
    const busy: ModuleDatabaseExecutor = {
      ...database.executor,
      transaction: async (run, options) => {
        const { body } = await save(announcement, { pictureId: old });
        expect((await save(body, {})).status).toBe(200);
        return database.executor.transaction(run, options);
      },
    };
    const sendToBusy = await startModule(busy, {}, storage);
    const { body } = await sendToBusy<Picture>("writer", "POST", "/pictures", await photo());
    expect(await remaining()).toEqual([old, body.id].sort());
    expect(idsIn(await draft({ pictureId: old }))).toEqual([old]);
  });
});

function work(announcement: Announcement) {
  if (announcement.work === null) {
    throw new Error("This answer has no unpublished work in it.");
  }
  return announcement.work;
}
