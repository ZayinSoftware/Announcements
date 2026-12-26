import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Announcement } from "../src/shared/announcement.js";
import { createApi } from "../src/ui/api.js";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it("keeps a picture's address for as long as it works, and then takes a newer one", async () => {
  let answers = 0;
  const api = createApi({
    request: async () => {
      answers += 1;
      const url = `https://storage.invalid/${answers}`;
      const picture = { id: "one", screenUrl: url, thumbnailUrl: url, validFor: 900 };
      return Response.json({
        announcement: { id: "a", pictures: [picture] } as Partial<Announcement>,
      });
    },
  });
  expect([api.picture(null), api.picture("one")]).toEqual([undefined, undefined]);
  await api.find("a");
  // A page is not made to load a picture it has again, however often it saves.
  vi.advanceTimersByTime(800_000);
  await api.find("a");
  expect(api.picture("one")?.screenUrl).toBe("https://storage.invalid/1");
  vi.advanceTimersByTime(80_000);
  await api.find("a");
  expect(api.picture("one")?.screenUrl).toBe("https://storage.invalid/3");
});
