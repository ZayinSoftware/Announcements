import { describe, expect, it } from "vitest";
import { publishedStatus } from "../src/shared/announcement.js";
import {
  CONTENT_LIMITS,
  cleanText,
  EMPTY_CONTENT,
  fitLines,
  isCalendarDate,
  parseContent,
  parseLink,
  publishProblems,
} from "../src/shared/content.js";
import { dayInZone, endOfDay, isTimeZone } from "../src/shared/dates.js";

const TODAY = "2027-01-06";

describe("what can be saved", () => {
  it("accepts work that is only half done", () => {
    const half = { ...EMPTY_CONTENT, link: "exam", showUntil: "2020-01-01" };
    expect(parseContent(half)).toEqual({ content: half });
  });

  it.each([
    ["title", "x".repeat(CONTENT_LIMITS.title + 1)],
    ["title", "one\ntwo"],
    ["title", "a\u0000b"],
    ["title", 5],
    ["message", "x".repeat(CONTENT_LIMITS.message + 1)],
    ["message", "\n".repeat(CONTENT_LIMITS.messageLineBreaks + 1)],
    ["message", "a\u0000b"],
    ["link", "x".repeat(CONTENT_LIMITS.link + 1)],
    ["link", undefined],
    ["pictureId", "poster.jpg"],
    ["pictureId", undefined],
    ["layout", "corner"],
    // Without a picture there is nothing to fill the screen with.
    ["layout", "fill"],
    ["showFrom", "2027-02-29"],
    ["showFrom", ""],
    ["showUntil", "2027-1-6"],
    ["showUntil", "2027-01-06T00:00:00Z"],
  ])("refuses a %s of %j", (field, value) => {
    expect(parseContent({ ...EMPTY_CONTENT, [field]: value })).toEqual({ invalidField: field });
  });

  it("accepts whatever is typed or pasted, once it is cleaned", () => {
    const pasted = "One\r\ntwo\rthree\tfour\u0000\u0007";
    expect(cleanText(pasted)).toBe("One\ntwo\nthree four");
    expect(parseContent({ ...EMPTY_CONTENT, message: cleanText(pasted) })).toHaveProperty(
      "content",
    );
  });

  it("keeps every word of a message with too many lines", () => {
    expect(fitLines("1\n2\n3")).toBe("1\n2\n3");
    expect(fitLines("1\n2\n3\n4\n5\n6\n7\n8\n")).toBe("1\n2\n3\n4\n5\n6\n7\n8 ");
    expect(fitLines("1\n2\n3\n4\n5\n6\n7\n8\n9\n10")).toBe("1\n2\n3\n4\n5\n6\n7\n8 9 10");
  });

  it("refuses anything but the fields it knows", () => {
    expect(parseContent({ ...EMPTY_CONTENT, colour: "x" })).toEqual({ invalidField: "content" });
    expect(parseContent([])).toEqual({ invalidField: "content" });
    expect(parseContent(null)).toEqual({ invalidField: "content" });
  });

  it("knows a real day from one that is not", () => {
    expect(isCalendarDate("2028-02-29")).toBe(true);
    expect(isCalendarDate("2027-02-29")).toBe(false);
    expect(isCalendarDate("2027-13-01")).toBe(false);
    expect(isCalendarDate("0002-01-01")).toBe(false);
  });
});

describe("a link", () => {
  it.each([
    ["example.org/retreat", "https://example.org/retreat", "example.org/retreat"],
    ["  https://www.example.org/ ", "https://www.example.org/", "www.example.org"],
    ["http://example.org/a?b=1#c", "http://example.org/a?b=1#c", "example.org/a?b=1#c"],
  ])("reads %j", (typed, href, label) => {
    expect(parseLink(typed)).toEqual({ href, label });
  });

  it.each([
    "",
    "retreat",
    "two words.org",
    "javascript:alert(1)",
    "javascript://example.org/%0aalert(1)",
    "mailto:someone@example.org",
    "ftp://example.org",
    "https://user:secret@example.org",
    "example.",
    ".org",
  ])("does not take %j for a web page", (typed) => {
    expect(parseLink(typed)).toBeUndefined();
  });
});

describe("what can be published", () => {
  const ready = { ...EMPTY_CONTENT, title: "Winter retreat" };

  it("needs a title and nothing else", () => {
    expect(publishProblems(ready, TODAY)).toEqual([]);
    expect(publishProblems({ ...ready, title: "  " }, TODAY)).toEqual(["title-missing"]);
  });

  it("counts the last day in, and refuses one that is over", () => {
    expect(publishProblems({ ...ready, showUntil: TODAY }, TODAY)).toEqual([]);
    expect(publishProblems({ ...ready, showUntil: "2027-01-05" }, TODAY)).toEqual([
      "until-already-past",
    ]);
  });

  it("refuses an end before the start", () => {
    const dates = { showFrom: "2027-01-12", showUntil: "2027-01-10" };
    expect(publishProblems({ ...ready, ...dates }, TODAY)).toEqual(["until-before-from"]);
  });

  it("reports everything that is wrong at once", () => {
    expect(publishProblems({ ...EMPTY_CONTENT, link: "nowhere" }, TODAY)).toEqual([
      "title-missing",
      "link-invalid",
    ]);
  });
});

describe("where a published announcement is", () => {
  it.each([
    [null, null, "current"],
    [TODAY, TODAY, "current"],
    ["2027-01-07", null, "scheduled"],
    [null, "2027-01-05", "past"],
  ] as const)("from %s until %s is %s", (showFrom, showUntil, status) => {
    expect(publishedStatus({ showFrom, showUntil }, false, TODAY)).toBe(status);
    expect(publishedStatus({ showFrom, showUntil }, true, TODAY)).toBe("past");
  });
});

describe("the church's day", () => {
  it("is the day where the church is, not where the server is", () => {
    const lateEvening = new Date("2027-01-07T05:59:59Z");
    expect(dayInZone(lateEvening, "America/Chicago")).toBe("2027-01-06");
    expect(dayInZone(new Date("2027-01-07T06:00:00Z"), "America/Chicago")).toBe("2027-01-07");
    expect(dayInZone(lateEvening, "Asia/Kolkata")).toBe("2027-01-07");
  });

  it.each([
    ["America/Chicago", "2027-01-06", "2027-01-07T06:00:00.000Z"],
    // Summer time ends on this day, so it lasts 25 hours.
    ["America/Chicago", "2027-11-07", "2027-11-08T06:00:00.000Z"],
    // The clocks go from midnight straight to one o'clock, so the next day starts then.
    ["America/Santiago", "2027-09-04", "2027-09-05T04:00:00.000Z"],
    // Eleven at night comes twice, and the day is over after the second one.
    ["America/Santiago", "2027-04-03", "2027-04-04T04:00:00.000Z"],
    ["Pacific/Kiritimati", "2027-01-06", "2027-01-06T10:00:00.000Z"],
    ["+05:00", "2027-01-06", "2027-01-06T19:00:00.000Z"],
  ])("ends in %s on %s at %s", (timeZone, day, end) => {
    expect(endOfDay(day, timeZone).toISOString()).toBe(end);
  });

  it("knows which time zones exist", () => {
    expect(isTimeZone("Asia/Kolkata")).toBe(true);
    expect(isTimeZone("Chicago")).toBe(false);
  });
});
