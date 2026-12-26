import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Announcement, AnnouncementFailure } from "../src/shared/announcement.js";
import { type AnnouncementContent, EMPTY_CONTENT } from "../src/shared/content.js";
import { type AnnouncementsApi, RequestError } from "../src/ui/api.js";
import { Draft } from "../src/ui/draft.js";

const ID = "7d3f9c1e-0000-4000-8000-000000000001";

function words(message: string): AnnouncementContent {
  return { ...EMPTY_CONTENT, message, title: "Choir practice" };
}

/** An unpublished announcement as the server would answer with it. */
function stored(version: number, draft: AnnouncementContent | null): Announcement {
  return {
    id: ID,
    pictures: [],
    published: null,
    status: "draft",
    takenDownAt: null,
    work: { draft, editedAt: "2027-01-06T12:00:00.000Z", ready: false, version },
  };
}

function refused(failure: AnnouncementFailure, status: number): RequestError {
  return new RequestError(failure, status);
}

function changed(announcement: Announcement): RequestError {
  return refused({ announcement, code: "ANNOUNCEMENTS_CHANGED", message: "It changed." }, 409);
}

const uploaded = (id: string) => ({ id, screenUrl: "", thumbnailUrl: "", validFor: 900 });

const unreachable = () => new RequestError(undefined, undefined);

/** A server that stores what it is sent, unless a test makes it answer something else. */
function fakeApi() {
  let version = 0;
  const answer = async (content: AnnouncementContent) => {
    version += 1;
    return stored(version, content);
  };
  const create = vi.fn(async (_id: string, content: AnnouncementContent) => answer(content));
  const save = vi.fn(async (_id: string, from: number, content: AnnouncementContent) => {
    version = from;
    return answer(content);
  });
  const find = vi.fn(async (_id: string) => stored(version, EMPTY_CONTENT));
  const upload = vi.fn(async (_file: Blob) => uploaded("one"));
  return {
    api: { create, find, save, upload } as unknown as AnnouncementsApi,
    create,
    find,
    save,
    upload,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("saving while someone types", () => {
  it("waits for a pause, then saves everything typed at once", async () => {
    const { api, create, save } = fakeApi();
    const draft = new Draft(api, ID, null);
    draft.edit(words("N"));
    await vi.advanceTimersByTimeAsync(300);
    draft.edit(words("New room"));
    expect(draft.state().saving).toBe("saving");
    expect(create).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(create.mock.calls).toEqual([[ID, words("New room")]]);
    expect(draft.settled).toBe(true);

    draft.edit(words("New room: 12"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(save.mock.calls).toEqual([[ID, 1, words("New room: 12")]]);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("saves one at a time, each from the version before it", async () => {
    const { api, create, save } = fakeApi();
    let arrive = (_: Announcement) => {};
    create.mockImplementationOnce(() => new Promise((resolve) => (arrive = resolve)));
    const draft = new Draft(api, ID, null);
    draft.edit(words("one"));
    const flushed = draft.flush();
    draft.edit(words("two"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(save).not.toHaveBeenCalled();
    arrive(stored(1, words("one")));
    expect(await flushed).toBe(true);
    expect(save.mock.calls).toEqual([[ID, 1, words("two")]]);
  });

  it("does not save what was typed and taken back", async () => {
    const { api, save } = fakeApi();
    const draft = new Draft(api, ID, stored(3, words("one")));
    draft.edit(words("on"));
    draft.edit(words("one"));
    expect(draft.settled).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(save).not.toHaveBeenCalled();
  });
});

describe("a save that does not get through", () => {
  it("is tried again by itself until it does", async () => {
    const { api, save } = fakeApi();
    save.mockRejectedValueOnce(unreachable()).mockRejectedValueOnce(unreachable());
    const draft = new Draft(api, ID, stored(1, words("one")));
    draft.edit(words("two"));
    expect(await draft.flush()).toBe(false);
    expect(draft.state().saving).toBe("failed");
    expect(draft.state().content).toEqual(words("two"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(save).toHaveBeenCalledTimes(3);
    expect(draft.settled).toBe(true);
  });

  it("is not a conflict when it was stored and only its answer got lost", async () => {
    const { api, save } = fakeApi();
    save.mockRejectedValueOnce(unreachable());
    save.mockRejectedValueOnce(changed(stored(2, words("two"))));
    const draft = new Draft(api, ID, stored(1, words("one")));
    draft.edit(words("two"));
    await draft.flush();
    // More was typed before the connection came back.
    draft.edit(words("two three"));
    expect(await draft.flush()).toBe(true);
    expect(draft.state().newer).toBeNull();
    expect(save.mock.calls.at(-1)).toEqual([ID, 2, words("two three")]);
  });

  it("is left alone when asking again would not help", async () => {
    const { api, save } = fakeApi();
    save.mockRejectedValueOnce(new RequestError(undefined, 403));
    const draft = new Draft(api, ID, stored(1, words("one")));
    draft.edit(words("two"));
    await draft.flush();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(draft.state().saving).toBe("failed");
  });

  it("starts the announcement again when someone had discarded it", async () => {
    const { api, create, save } = fakeApi();
    save.mockRejectedValueOnce(
      refused({ code: "ANNOUNCEMENTS_NOT_FOUND", message: "It is gone." }, 404),
    );
    const draft = new Draft(api, ID, stored(1, words("one")));
    draft.edit(words("two"));
    expect(await draft.flush()).toBe(true);
    expect(create.mock.calls).toEqual([[ID, words("two")]]);
  });
});

describe("two people writing at once", () => {
  async function conflict() {
    const fake = fakeApi();
    fake.save.mockRejectedValueOnce(changed(stored(5, words("theirs"))));
    const draft = new Draft(fake.api, ID, stored(1, words("one")));
    draft.edit(words("mine"));
    expect(await draft.flush()).toBe(false);
    expect(draft.state().newer).toEqual(stored(5, words("theirs")));
    return { ...fake, draft };
  }

  it("saves nothing until one of them chooses, and keeps what they typed", async () => {
    const { draft, save } = await conflict();
    draft.edit(words("mine, longer"));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(draft.state().content).toEqual(words("mine, longer"));
  });

  it("can keep the newer words", async () => {
    const { draft, save } = await conflict();
    draft.resolve("theirs");
    expect(draft.state()).toMatchObject({ content: words("theirs"), newer: null, saving: "saved" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("can put its own words on top of the newer ones", async () => {
    const { draft, save } = await conflict();
    draft.resolve("mine");
    await vi.advanceTimersByTimeAsync(0);
    expect(save.mock.calls.at(-1)).toEqual([ID, 5, words("mine")]);
    expect(draft.settled).toBe(true);
  });

  it("asks nothing when the other one only published the words this one started from", async () => {
    const { api, save } = fakeApi();
    const published: Announcement = {
      ...stored(2, null),
      published: words("one"),
      status: "current",
    };
    save.mockRejectedValueOnce(changed(published));
    const draft = new Draft(api, ID, stored(1, words("one")));
    draft.edit(words("two"));
    expect(await draft.flush()).toBe(true);
    expect(save.mock.calls.at(-1)).toEqual([ID, 2, words("two")]);
  });
});

describe("coming back to an editor that was left open", () => {
  it("shows what someone else saved", async () => {
    const { api, find } = fakeApi();
    find.mockResolvedValueOnce(stored(4, words("theirs")));
    const draft = new Draft(api, ID, stored(1, words("one")));
    await draft.refresh();
    expect(draft.state()).toMatchObject({
      content: words("theirs"),
      latest: { work: { version: 4 } },
    });
  });

  it("does not touch words that are not saved yet", async () => {
    const { api, find } = fakeApi();
    const draft = new Draft(api, ID, stored(1, words("one")));
    draft.edit(words("two"));
    await draft.refresh();
    expect(find).not.toHaveBeenCalled();
    expect(draft.state().content).toEqual(words("two"));
  });
});

describe("a picture on its way", () => {
  const file = new Blob(["picture"]);
  /** An upload that is answered when the test says so. */
  function slow() {
    const { promise, reject, resolve } = Promise.withResolvers<ReturnType<typeof uploaded>>();
    return { fail: reject, promise, succeed: (id: string) => resolve(uploaded(id)) };
  }

  it("does not hold up the words, and is saved once it is there", async () => {
    const { api, create, save, upload } = fakeApi();
    const answer = slow();
    upload.mockReturnValueOnce(answer.promise);
    const draft = new Draft(api, ID, null);
    draft.upload(file);
    draft.edit(words("Room 4"));
    const finished = draft.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(create.mock.calls).toEqual([[ID, words("Room 4")]]);
    expect(draft.state().upload).toBe("running");
    answer.succeed("one");
    expect(await finished).toBe(true);
    expect(draft.state().upload).toBe("none");
    expect(save.mock.calls).toEqual([[ID, 1, { ...words("Room 4"), pictureId: "one" }]]);
  });

  it("gives way to one chosen after it, whichever arrives first", async () => {
    const { api, upload } = fakeApi();
    const [first, second] = [slow(), slow()];
    upload.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const draft = new Draft(api, ID, null);
    draft.upload(file);
    draft.upload(file);
    const finished = draft.finish();
    second.succeed("two");
    await vi.advanceTimersByTimeAsync(0);
    first.succeed("one");
    expect(await finished).toBe(true);
    expect(draft.state().content.pictureId).toBe("two");
  });

  it("does not come back into an announcement that was discarded meanwhile", async () => {
    const { api, create, upload } = fakeApi();
    const answer = slow();
    upload.mockReturnValueOnce(answer.promise);
    const draft = new Draft(api, ID, null);
    draft.upload(file);
    draft.stopUpload();
    answer.succeed("one");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(draft.state()).toMatchObject({ content: EMPTY_CONTENT, upload: "none" });
    expect(create).not.toHaveBeenCalled();
  });

  it("that did not arrive says so, and everything else is stored", async () => {
    const { api, upload } = fakeApi();
    upload.mockRejectedValueOnce(unreachable());
    const draft = new Draft(api, ID, null);
    draft.edit(words("Room 4"));
    draft.upload(file);
    expect(await draft.finish()).toBe(true);
    expect(draft.state()).toMatchObject({ content: words("Room 4"), upload: "failed" });
  });
});
