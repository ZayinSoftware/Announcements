import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  Announcement,
  AnnouncementFailure,
  AnnouncementList,
  PastAnnouncements,
} from "../src/shared/announcement.js";
import { type AnnouncementContent, EMPTY_CONTENT } from "../src/shared/content.js";
import { createTestDatabase, interrupted, joined, type TestDatabase } from "./support/database.js";
import { type Role, type Send, startModule } from "./support/module.js";

/**
 * The rules an announcement lives by, through the module's own routes and on a real PostgreSQL that
 * holds the module's own migrations.
 */

/** Noon on Wednesday 6 January 2027 where the church is. */
const NOON = new Date("2027-01-06T18:00:00Z");
const DAY = 86_400_000;

let database: TestDatabase;
let send: Send;

beforeAll(async () => {
  database = await createTestDatabase();
  send = await startModule(database.executor);
});

afterAll(() => database.close());

beforeEach(() => {
  vi.useFakeTimers({ now: NOON, toFake: ["Date"] });
});

afterEach(async () => {
  vi.useRealTimers();
  await database.sql("delete from announcements_items");
});

function content(fields: Partial<AnnouncementContent> = {}): AnnouncementContent {
  return { ...EMPTY_CONTENT, title: "Winter retreat", ...fields };
}

/** Each step a minute after the last, so nothing depends on two things happening at once. */
function later(milliseconds = 60_000): void {
  vi.setSystemTime(Date.now() + milliseconds);
}

async function draft(fields: Partial<AnnouncementContent> = {}): Promise<Announcement> {
  const answer = await send<Announcement>("writer", "POST", "/items", {
    content: content(fields),
    id: randomUUID(),
  });
  expect(answer.status).toBe(200);
  later();
  return answer.body;
}

async function published(fields: Partial<AnnouncementContent> = {}): Promise<Announcement> {
  const { id, work } = await draft(fields);
  const answer = await publish(id, work?.version);
  expect(answer.status).toBe(200);
  later();
  return answer.body as Announcement;
}

const publish = (id: string, version: number | undefined, role: Role = "publisher") =>
  send<Announcement & AnnouncementFailure>(role, "POST", `/items/${id}/publish`, { version });

const save = (id: string, version: number | undefined, fields: Partial<AnnouncementContent>) =>
  send<Announcement & AnnouncementFailure>("writer", "PUT", `/items/${id}/draft`, {
    content: content(fields),
    version,
  });

const act = (role: Role, id: string, action: string, body?: unknown) =>
  send<Announcement & AnnouncementFailure>(role, "POST", `/items/${id}/${action}`, body);

async function list(role: Role = "writer"): Promise<AnnouncementList> {
  const answer = await send<AnnouncementList>(role, "GET", "/items");
  expect(answer.status).toBe(200);
  return answer.body;
}

const titles = (announcements: readonly Announcement[]) =>
  announcements.map((entry) => (entry.work?.draft ?? entry.published)?.title);

describe("writing", () => {
  it("starts a draft that only writers can see", async () => {
    const { id } = await draft({ message: "Bring a coat.\nAnd boots." });

    expect((await list()).announcements).toEqual([
      {
        id,
        pictures: [],
        published: null,
        status: "draft",
        takenDownAt: null,
        work: {
          draft: content({ message: "Bring a coat.\nAnd boots." }),
          editedAt: NOON.toISOString(),
          ready: false,
          version: 1,
        },
      },
    ]);
    expect((await list("reader")).announcements).toEqual([]);
    expect((await send("reader", "GET", `/items/${id}`)).status).toBe(404);
    expect((await send("writer", "GET", `/items/${id}`)).status).toBe(200);
  });

  it("starts one draft when the same request arrives twice", async () => {
    const request = { content: content(), id: randomUUID() };
    const first = await send<Announcement>("writer", "POST", "/items", request);
    const second = await send<Announcement>("writer", "POST", "/items", request);

    expect(second).toEqual(first);
    expect((await list()).announcements).toHaveLength(1);

    // Another announcement under the same id is not the same request.
    const other = await send<AnnouncementFailure>("writer", "POST", "/items", {
      ...request,
      content: content({ title: "Something else" }),
    });
    expect(other).toMatchObject({ body: { code: "ANNOUNCEMENTS_CHANGED" }, status: 409 });
  });

  it("saves over the latest version and refuses an older copy, offering the newer one", async () => {
    const { id } = await draft();
    const first = await save(id, 1, { title: "Winter retreat 2027" });
    expect(first.body.work).toMatchObject({ version: 2 });

    const stale = await save(id, 1, { title: "Winter camp" });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("ANNOUNCEMENTS_CHANGED");
    expect(stale.body.announcement).toEqual(first.body);
    expect(titles((await list()).announcements)).toEqual(["Winter retreat 2027"]);
  });

  it("does not count a save that changes nothing", async () => {
    const { id, work } = await draft();
    const answer = await save(id, 1, {});
    expect(answer.body.work).toEqual(work);
  });

  it("removes a draft for good when it was never published", async () => {
    const { id } = await draft();
    expect(await act("writer", id, "discard", { version: 1 })).toEqual({ body: null, status: 200 });
    expect((await list()).announcements).toEqual([]);
    expect(await database.sql("select 1 from announcements_revisions")).toEqual([]);
  });

  it("refuses to discard words the person has not seen", async () => {
    const { id } = await draft();
    await save(id, 1, { title: "Winter retreat 2027" });
    expect((await act("writer", id, "discard", { version: 1 })).status).toBe(409);
    expect((await list()).announcements).toHaveLength(1);
  });

  it("copies the latest words, without the dates, into a new draft", async () => {
    const { id } = await published({ link: "example.org", showUntil: "2027-01-10" });
    await save(id, 2, { link: "example.org", showUntil: "2027-01-12", title: "Retreat" });
    const copyId = randomUUID();

    const copy = await act("writer", id, "duplicate", { id: copyId });
    expect(copy.body).toMatchObject({ id: copyId, published: null, status: "draft" });
    expect(copy.body.work?.draft).toEqual(content({ link: "example.org", title: "Retreat" }));
    // Asked again because the first answer was lost.
    expect((await act("writer", id, "duplicate", { id: copyId })).body).toEqual(copy.body);
    expect((await list()).announcements).toHaveLength(2);
  });
});

describe("publishing", () => {
  it("shows an announcement to everyone who may read", async () => {
    const { id } = await published();
    expect((await list("reader")).announcements).toEqual([
      {
        id,
        pictures: [],
        published: content(),
        status: "current",
        takenDownAt: null,
        work: null,
      },
    ]);
  });

  it("keeps what is published while changes to it are being written", async () => {
    const { id } = await published();
    const edited = await save(id, 2, { title: "Winter retreat, new time" });
    expect(edited.body).toMatchObject({ published: content(), status: "current" });
    expect(titles((await list("reader")).announcements)).toEqual(["Winter retreat"]);
    // Nobody who only reads is told that changes are coming.
    expect((await list("reader")).announcements[0]?.work).toBeNull();

    const changed = await publish(id, 3);
    expect(changed.body.published?.title).toBe("Winter retreat, new time");
    expect(changed.body.work).toMatchObject({ draft: null, version: 4 });
    expect(titles((await list("reader")).announcements)).toEqual(["Winter retreat, new time"]);
    expect(
      await database.sql("select state, title from announcements_revisions order by state"),
    ).toEqual([
      { state: "published", title: "Winter retreat, new time" },
      { state: "replaced", title: "Winter retreat" },
    ]);
  });

  it("drops the changes when they are typed back, or discarded", async () => {
    const { id } = await published();
    await save(id, 2, { title: "Winter camp" });
    const typedBack = await save(id, 3, {});
    expect(typedBack.body.work).toMatchObject({ draft: null, version: 4 });

    await save(id, 4, { title: "Winter camp" });
    const discarded = await act("writer", id, "discard", { version: 5 });
    expect(discarded.body).toMatchObject({
      published: content(),
      status: "current",
      work: { draft: null, version: 6 },
    });
  });

  it("refuses to publish words that changed after the person looked", async () => {
    const { id } = await draft();
    await save(id, 1, { title: "Winter camp" });
    expect((await publish(id, 1)).status).toBe(409);
    expect((await list("reader")).announcements).toEqual([]);
  });

  it("answers a second publish with what is now published", async () => {
    const { id } = await draft();
    await publish(id, 1);
    const again = await publish(id, 1);
    expect(again.status).toBe(409);
    expect(again.body.announcement).toMatchObject({ published: content(), work: { draft: null } });
    // Nothing new to publish at the latest version either.
    expect((await publish(id, 2)).status).toBe(409);
  });

  it("says what has to be put right first, and changes nothing", async () => {
    const { id } = await draft({ link: "nowhere", showUntil: "2027-01-05", title: "" });
    const refused = await publish(id, 1);
    expect(refused).toMatchObject({
      body: {
        code: "ANNOUNCEMENTS_NOT_READY",
        problems: ["title-missing", "link-invalid", "until-already-past"],
      },
      status: 422,
    });
    expect((await list()).announcements[0]).toMatchObject({ published: null, status: "draft" });
  });

  it("takes an announcement down and puts it back as it was", async () => {
    const { id } = await published({ showUntil: "2027-01-10" });
    const down = await act("publisher", id, "take-down");
    expect(down.body).toMatchObject({ status: "past" });
    later();
    // Asking again changes nothing, not even when it came down.
    expect((await act("publisher", id, "take-down")).body).toEqual(down.body);
    expect(await list("reader")).toMatchObject({ announcements: [], pastCount: 1 });

    const back = await act("publisher", id, "put-back");
    expect(back.body).toMatchObject({ status: "current", takenDownAt: null });
    expect((await act("publisher", id, "put-back")).body).toEqual(back.body);
  });

  it("does not put back an announcement whose last day is over", async () => {
    const { id } = await published({ showUntil: "2027-01-07" });
    await act("publisher", id, "take-down");
    later(3 * DAY);
    const refused = await act("publisher", id, "put-back");
    expect(refused).toMatchObject({ body: { problems: ["until-already-past"] }, status: 422 });
  });

  it("puts a past announcement back on with new dates", async () => {
    const { id } = await published({ showUntil: "2027-01-07" });
    later(3 * DAY);
    expect(await list()).toMatchObject({ announcements: [], pastCount: 1 });
    await save(id, 2, { showUntil: "2027-01-20" });
    // Still past until someone publishes the new dates.
    expect(await list()).toMatchObject({ announcements: [], pastCount: 1 });

    expect((await publish(id, 3)).body).toMatchObject({ status: "current", takenDownAt: null });
    expect(await list()).toMatchObject({ pastCount: 0 });
  });

  it("does not take down or put back what was never published", async () => {
    const { id } = await draft();
    expect((await act("publisher", id, "take-down")).status).toBe(409);
    expect((await act("publisher", id, "put-back")).status).toBe(409);
  });
});

describe("the mark for whoever may publish", () => {
  it("stays through further edits and goes when it is published", async () => {
    const { id } = await draft();
    const marked = await act("writer", id, "ready", { ready: true });
    expect(marked.body.work).toMatchObject({ ready: true, version: 1 });

    const edited = await save(id, 1, { title: "Winter camp" });
    expect(edited.body.work).toMatchObject({ ready: true, version: 2 });
    expect((await publish(id, 2)).body.work).toMatchObject({ ready: false });
  });

  it("can be taken back, and goes with the changes it was about", async () => {
    const { id } = await published();
    await save(id, 2, { title: "Winter camp" });
    await act("writer", id, "ready", { ready: true });
    const back = await act("writer", id, "ready", { ready: false });
    expect(back.body.work).toMatchObject({ ready: false });

    await act("writer", id, "ready", { ready: true });
    expect((await save(id, 3, {})).body.work).toMatchObject({ draft: null, ready: false });
  });

  it("is only for something that could be published", async () => {
    const { id } = await draft({ title: "" });
    expect((await act("writer", id, "ready", { ready: true })).status).toBe(422);
    const { id: done } = await published();
    expect((await act("writer", done, "ready", { ready: true })).status).toBe(409);
  });
});

describe("the list", () => {
  it("puts current, scheduled and draft announcements in the order people expect", async () => {
    const first = await draft({ title: "Draft one" });
    await draft({ title: "Draft two" });
    await published({ showFrom: "2027-01-20", title: "Late January" });
    await published({ showFrom: "2027-01-10", title: "This Sunday" });
    await published({ title: "Oldest" });
    await published({ showFrom: "2027-01-06", showUntil: "2027-01-06", title: "Only today" });
    await save(first.id, 1, { title: "Draft one, edited" });

    const { announcements, today } = await list();
    expect(today).toBe("2027-01-06");
    expect(announcements.map((entry) => entry.status)).toEqual([
      "current",
      "current",
      "scheduled",
      "scheduled",
      "draft",
      "draft",
    ]);
    expect(titles(announcements)).toEqual([
      "Oldest",
      "Only today",
      "This Sunday",
      "Late January",
      "Draft one, edited",
      "Draft two",
    ]);
  });

  it("starts and ends an announcement at the church's midnight, with nothing running", async () => {
    await published({ showFrom: "2027-01-08", showUntil: "2027-01-10" });
    const statusAt = async (instant: string) => {
      vi.setSystemTime(new Date(instant));
      const { announcements, pastCount } = await list("reader");
      return pastCount === 1 ? "past" : announcements[0]?.status;
    };
    expect(await statusAt("2027-01-08T05:59:59Z")).toBe("scheduled");
    expect(await statusAt("2027-01-08T06:00:00Z")).toBe("current");
    expect(await statusAt("2027-01-11T05:59:59Z")).toBe("current");
    expect(await statusAt("2027-01-11T06:00:00Z")).toBe("past");
  });

  it("keeps past announcements on pages of their own, the last to end first", async () => {
    await published({ showUntil: "2027-01-08", title: "Ended on the 8th" });
    await published({ showUntil: "2027-01-07", title: "Ended on the 7th" });
    const { id } = await published({ showUntil: "2027-02-28", title: "Taken down today" });
    await act("publisher", id, "take-down");
    later(5 * DAY);
    // Coming off after its last day does not make it end later than it did.
    const { body } = await send<PastAnnouncements>("reader", "GET", "/past");
    expect(body.total).toBe(3);
    expect(titles(body.announcements)).toEqual([
      "Ended on the 8th",
      "Ended on the 7th",
      "Taken down today",
    ]);
    const beyond = await send<PastAnnouncements>("reader", "GET", "/past?offset=2");
    expect(titles(beyond.body.announcements)).toEqual(["Taken down today"]);
    expect((await send("reader", "GET", "/past?offset=-1")).status).toBe(400);
  });

  it("puts what ran out and what was taken down in one order, by the church's clock", async () => {
    // The clocks go forward on March 14, so that day begins at 06:00 UTC and ends at 05:00.
    vi.setSystemTime(new Date("2027-03-01T18:00:00Z"));
    const ranOut = await published({ showUntil: "2027-03-13", title: "Ran out on the 13th" });
    const alsoRanOut = await published({ showUntil: "2027-03-14", title: "Ran out on the 14th" });
    const takenDownAt = async (instant: string) => {
      const { id } = await published({ title: `Taken down ${instant}` });
      vi.setSystemTime(new Date(instant));
      expect((await act("publisher", id, "take-down")).status).toBe(200);
      vi.setSystemTime(new Date("2027-03-01T19:00:00Z"));
      return id;
    };
    // A minute before and after the church's midnight. Both are on the 14th in UTC.
    const before = await takenDownAt("2027-03-14T05:59:00Z");
    const after = await takenDownAt("2027-03-14T06:01:00Z");
    // The same around the next midnight, an hour earlier in UTC.
    const beforeNext = await takenDownAt("2027-03-15T04:59:00Z");
    const afterNext = await takenDownAt("2027-03-15T05:01:00Z");

    vi.setSystemTime(new Date("2027-03-20T18:00:00Z"));
    const { body } = await send<PastAnnouncements>("reader", "GET", "/past");
    expect(body.announcements.map(({ id }) => id)).toEqual([
      afterNext,
      alsoRanOut.id,
      beforeNext,
      after,
      ranOut.id,
      before,
    ]);
  });

  it("reads the past in a time zone that PostgreSQL would read the other way round", async () => {
    const ranOut = await published({ showUntil: "2027-01-06" });
    const { id } = await published();
    // Half past midnight on January 7, five hours east of London.
    vi.setSystemTime(new Date("2027-01-06T19:30:00Z"));
    await act("publisher", id, "take-down");
    vi.setSystemTime(new Date("2027-01-10T18:00:00Z"));
    const east = await startModule(database.executor, { timezone: "+05:00" });
    const { body } = await east<PastAnnouncements>("reader", "GET", "/past");
    expect(body.announcements.map((announcement) => announcement.id)).toEqual([id, ranOut.id]);
  });

  it("uses the time zone from Settings, and says so when it does not know it", async () => {
    vi.setSystemTime(new Date("2027-01-06T20:00:00Z"));
    const elsewhere = await startModule(database.executor, { timezone: "Asia/Kolkata" });
    expect((await elsewhere<AnnouncementList>("reader", "GET", "/items")).body).toMatchObject({
      timeZone: "Asia/Kolkata",
      timeZoneKnown: true,
      today: "2027-01-07",
    });
    const mistyped = await startModule(database.executor, { timezone: "Chicago" });
    expect((await mistyped<AnnouncementList>("reader", "GET", "/items")).body).toMatchObject({
      timeZone: "America/Chicago",
      timeZoneKnown: false,
      today: "2027-01-06",
    });
  });
});

describe("who may do what", () => {
  it("lets a person do only what their permission says", async () => {
    const { id } = await draft();
    const allowed = async (role: Role) => {
      const statuses = [
        (await send(role, "GET", "/items")).status,
        (await send(role, "PUT", `/items/${id}/draft`, { content: content(), version: 1 })).status,
        (await publish(id, 99, role)).status,
      ];
      return statuses.map((status) => status !== 403);
    };
    expect(await allowed("stranger")).toEqual([false, false, false]);
    expect(await allowed("reader")).toEqual([true, false, false]);
    expect(await allowed("writer")).toEqual([true, true, false]);
    expect(await allowed("publisher")).toEqual([true, true, true]);
    expect((await act("writer", id, "take-down")).status).toBe(403);
    expect((await act("writer", id, "put-back")).status).toBe(403);
  });
});

describe("a request that is not valid", () => {
  it.each([
    ["POST", "/items", { content: content(), id: "1" }],
    ["POST", "/items", { content: { ...content(), title: 5 }, id: randomUUID() }],
    ["POST", "/items", { id: randomUUID() }],
    ["POST", "/items", [1]],
    ["PUT", `/items/${randomUUID()}/draft`, { content: content(), version: "1" }],
    ["PUT", `/items/${randomUUID()}/draft`, { content: content(), extra: 1, version: 1 }],
    ["POST", `/items/${randomUUID()}/ready`, { ready: "yes" }],
    ["POST", "/items/not-an-id/publish", { version: 1 }],
    ["GET", "/items/not-an-id", undefined],
  ] as const)("is refused: %s %s %j", async (method, path, body) => {
    const answer = await send<AnnouncementFailure>("publisher", method, path, body);
    expect(answer).toEqual({
      body: { code: "ANNOUNCEMENTS_INVALID_REQUEST", message: "The request is not valid." },
      status: 400,
    });
  });

  it("is told apart from an announcement that is not there", async () => {
    const answer = await publish(randomUUID(), 1);
    expect(answer).toMatchObject({ body: { code: "ANNOUNCEMENTS_NOT_FOUND" }, status: 404 });
  });
});

describe("changing an announcement that is only just being created", () => {
  it.each([
    ["PUT", "draft", { content: content({ message: "Mine" }), version: 1 }],
    ["POST", "ready", { ready: true }],
    ["POST", "publish", { version: 1 }],
    ["POST", "discard", { version: 1 }],
    ["POST", "duplicate", { id: randomUUID() }],
  ] as const)("finds nothing to hold, so it does nothing: %s %s", async (method, action, body) => {
    const id = randomUUID();
    const during = await startModule(
      joined(database.executor, [
        `insert into announcements_items (id, created_at, edited_at) values ('${id}', now(), now())`,
        `insert into announcements_revisions (id, item_id, state, title, message, link)
         values ('${randomUUID()}', '${id}', 'draft', 'Theirs', '', '')`,
      ]),
    );
    expect(await during("publisher", method, `/items/${id}/${action}`, body)).toMatchObject({
      body: { code: "ANNOUNCEMENTS_NOT_FOUND" },
      status: 404,
    });
  });
});

describe("reading while someone else changes something", () => {
  /** The module as a reader meets it when `commit` lands in the middle of their request. */
  const reading = (commit: () => Promise<{ readonly status: number }>) =>
    startModule(
      interrupted(database.executor, async () => {
        expect((await commit()).status).toBe(200);
      }),
    );

  it("never pairs an announcement's words with another version of it", async () => {
    const { id, work } = await draft({ message: "First words" });
    const duringSave = await reading(() => save(id, work?.version, { message: "Second words" }));
    const { body } = await duringSave<{ announcement: Announcement }>(
      "writer",
      "GET",
      `/items/${id}`,
    );
    expect(body.announcement.work).toMatchObject({
      draft: { message: "First words" },
      version: work?.version,
    });

    const duringPublish = await reading(() => publish(id, 2));
    const found = await duringPublish<{ announcement: Announcement }>(
      "writer",
      "GET",
      `/items/${id}`,
    );
    expect(found.body.announcement).toMatchObject({
      published: null,
      status: "draft",
      work: { draft: { message: "Second words" }, version: 2 },
    });
  });

  it("counts an announcement as current or past, never both and never neither", async () => {
    const { id } = await published();
    const during = await reading(() => act("publisher", id, "take-down"));
    const { body } = await during<AnnouncementList>("reader", "GET", "/items");
    expect(body.announcements.length + body.pastCount).toBe(1);
  });

  it("gives a page of the past that belongs to its total", async () => {
    const { id } = await published();
    await act("publisher", id, "take-down");
    const during = await reading(() => act("publisher", id, "put-back"));
    const { body } = await during<PastAnnouncements>("reader", "GET", "/past");
    expect(body).toMatchObject({ announcements: [{ id, status: "past" }], total: 1 });
  });
});
