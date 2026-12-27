import { describe, expect, it } from "vitest";
import type { Announcement } from "../src/shared/announcement.js";
import { publishedStatus } from "../src/shared/announcement.js";
import { EMPTY_CONTENT } from "../src/shared/content.js";
import { whenText } from "../src/ui/when.js";

const church = { timeZone: "America/Chicago", today: "2027-01-06" };

function published(showFrom: string | null, showUntil: string | null, takenDownAt?: string) {
  const content = { ...EMPTY_CONTENT, showFrom, showUntil, title: "Winter coat drive" };
  return {
    id: "7d3f9c1e-0000-4000-8000-000000000001",
    pictures: [],
    published: content,
    status: publishedStatus(content, takenDownAt !== undefined, church.today),
    takenDownAt: takenDownAt ?? null,
    work: null,
  } satisfies Announcement;
}

describe("when an announcement shows", () => {
  it.each([
    [null, null, "No end date"],
    [null, "2027-01-06", "Until today"],
    ["2027-01-01", "2027-01-31", "Until Sunday, January 31"],
    [null, "2028-01-09", "Until Sunday, January 9, 2028"],
    ["2027-01-10", null, "From Sunday, January 10"],
    ["2027-01-10", "2027-01-10", "Sunday, January 10"],
    ["2027-01-10", "2027-01-24", "January 10 to 24"],
    ["2027-01-31", "2027-02-14", "January 31 to February 14"],
    ["2027-12-24", "2027-12-26", "December 24, 2027 to December 26, 2027"],
    [null, "2027-01-05", "Ended January 5"],
    [null, "2025-12-28", "Ended December 28, 2025"],
  ])("from %s until %s reads %j", (from, until, text) => {
    expect(whenText(published(from, until), church)).toBe(text);
  });

  it("gives the church's day for something that happened, not London's", () => {
    // Half past eight in the evening of January 5 in Chicago.
    const evening = "2027-01-06T02:30:00.000Z";
    expect(whenText(published(null, null, evening), church)).toBe("Taken down January 5");
    expect(
      whenText(
        {
          id: "7d3f9c1e-0000-4000-8000-000000000001",
          pictures: [],
          published: null,
          status: "draft",
          takenDownAt: null,
          work: { draft: EMPTY_CONTENT, editedAt: evening, ready: false, version: 1 },
        },
        church,
      ),
    ).toBe("Edited January 5");
  });
});
