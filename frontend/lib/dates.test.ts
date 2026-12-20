import { describe, expect, it } from "vitest";
import {
  daysInCalendarMonth,
  istDateParts,
  istMonthAnchor,
  istTodayDate,
  monthKey,
  monthRange,
  parseLocalYMD,
  parseUtcInstant,
  thisMonthAnchor,
  toIstYMD,
  toLocalYMD,
  trailingWeeksWindow,
  yearRange,
} from "@/lib/dates";

describe("toLocalYMD", () => {
  it("formats Date as YYYY-MM-DD using local time components", () => {
    const d = new Date(2026, 0, 5); // Jan 5, 2026
    expect(toLocalYMD(d)).toBe("2026-01-05");
    const d2 = new Date(2026, 11, 31); // Dec 31, 2026
    expect(toLocalYMD(d2)).toBe("2026-12-31");
  });
});

describe("thisMonthAnchor & monthKey", () => {
  it("creates a first-of-month anchor for current month", () => {
    const anchor = thisMonthAnchor();
    expect(anchor.getDate()).toBe(1);
    expect(monthKey(anchor)).toMatch(/^\d{4}-\d{2}$/);
  });

  it("formats monthKey as YYYY-MM", () => {
    const d = new Date(2026, 7, 15); // Aug 15, 2026
    expect(monthKey(d)).toBe("2026-08");
  });
});

describe("monthRange", () => {
  it("computes first and last day of the calendar month", () => {
    const febNonLeap = new Date(2025, 1, 10);
    expect(monthRange(febNonLeap)).toEqual({
      date_from: "2025-02-01",
      date_to: "2025-02-28",
    });

    const febLeap = new Date(2024, 1, 10);
    expect(monthRange(febLeap)).toEqual({
      date_from: "2024-02-01",
      date_to: "2024-02-29",
    });

    const dec = new Date(2026, 11, 1);
    expect(monthRange(dec)).toEqual({
      date_from: "2026-12-01",
      date_to: "2026-12-31",
    });
  });
});

describe("yearRange", () => {
  it("computes the calendar year, 1 Jan to 31 Dec", () => {
    expect(yearRange(2026)).toEqual({
      date_from: "2026-01-01",
      date_to: "2026-12-31",
    });
  });
});

describe("trailingWeeksWindow", () => {
  it("aligns to Monday for weeksBack weeks ago to today", () => {
    // 2026-06-17 is Wednesday (getDay() = 3)
    const wednesday = new Date(2026, 5, 17);
    const window = trailingWeeksWindow(wednesday, 2);

    expect(window.end).toBe("2026-06-17");
    // Monday of that week is 2026-06-15. 2 weeks back is 2026-06-01.
    expect(window.start).toBe("2026-06-01");
  });
});

describe("parseUtcInstant", () => {
  it("reads a naive backend instant as UTC, not local time", () => {
    expect(parseUtcInstant("2026-06-24T06:00:01").toISOString()).toBe(
      "2026-06-24T06:00:01.000Z",
    );
  });

  it("leaves a string that already has an offset alone", () => {
    expect(parseUtcInstant("2026-06-24T06:00:01Z").toISOString()).toBe(
      "2026-06-24T06:00:01.000Z",
    );
    expect(parseUtcInstant("2026-06-24T11:30:01+05:30").toISOString()).toBe(
      "2026-06-24T06:00:01.000Z",
    );
  });
});

describe("parseLocalYMD", () => {
  it("parses YYYY-MM-DD into a local calendar Date without UTC shift", () => {
    const d = parseLocalYMD("2026-05-01");
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(4);
    expect(d.getDate()).toBe(1);
  });

  it("falls back to standard Date parsing when a time component is present", () => {
    const d = parseLocalYMD("2026-06-24T06:00:01Z");
    expect(d.toISOString()).toBe("2026-06-24T06:00:01.000Z");
  });
});

describe("IST date helpers", () => {
  it("converts a UTC instant near midnight into the next IST business date", () => {
    // 2026-04-30 20:00:00Z = 2026-05-01 01:30:00 IST
    const instant = new Date("2026-04-30T20:00:00Z");
    expect(istDateParts(instant)).toEqual({ year: 2026, month: 5, day: 1 });
    expect(toIstYMD(instant)).toBe("2026-05-01");
    expect(monthKey(istMonthAnchor(instant))).toBe("2026-05");
    expect(toLocalYMD(istTodayDate(instant))).toBe("2026-05-01");
  });

  it("computes days in calendar month accurately including leap years", () => {
    expect(daysInCalendarMonth(2024, 2)).toBe(29);
    expect(daysInCalendarMonth(2026, 2)).toBe(28);
    expect(daysInCalendarMonth(2026, 11)).toBe(30);
    expect(daysInCalendarMonth(2026, 12)).toBe(31);
  });
});
