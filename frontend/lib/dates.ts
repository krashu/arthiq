/** Local YYYY-MM-DD — never toISOString() (a UTC shift moves the day in IST). */
export function toLocalYMD(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

/**
 * Parse a date-only `"YYYY-MM-DD"` string into a local calendar `Date`
 * (`new Date(y, m - 1, d)`). Prevents `new Date("2026-05-01")` from parsing as
 * UTC midnight and shifting backward a day in negative-UTC timezones. Strings
 * carrying a time component fall back to `new Date(ymd)`.
 */
export function parseLocalYMD(ymd: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (match) {
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  }
  return new Date(ymd);
}

/** First-of-month Date for the current local month. Shared by the /spending
 * spend-by-category stepper and the /expenses month filter so both anchor to
 * the same "current month" (and the same query cache shape). */
export function thisMonthAnchor(): Date {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), 1);
}

/** A first-of-month Date → "YYYY-MM" (local, never toISOString()). Used as a
 * stable string query-key fragment — never put a raw Date in a query key. */
export function monthKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** `{date_from, date_to}` spanning the full calendar month of `anchor` (first →
 * last day) as local YYYY-MM-DD. `day 0` of the next month is the last day of
 * this one; `toLocalYMD` keeps it off the toISOString day-shift trap. */
export function monthRange(anchor: Date): { date_from: string; date_to: string } {
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
  return { date_from: toLocalYMD(first), date_to: toLocalYMD(last) };
}

/** `{date_from, date_to}` spanning calendar year `year` (1 Jan → 31 Dec, PRD §F8)
 * as local YYYY-MM-DD — the same span as `periodRange({ year })`, which the
 * /expenses summary strip totals over. Mirrors `monthRange` for year-level
 * filtering on the /expenses board. */
export function yearRange(year: number): { date_from: string; date_to: string } {
  const first = new Date(year, 0, 1);
  const last = new Date(year, 11, 31);
  return { date_from: toLocalYMD(first), date_to: toLocalYMD(last) };
}

/** `{start, end}` for [Monday `weeksBack` weeks ago .. today] — Monday-aligned so
 * the leftmost weekly bucket isn't a clipped partial week. With weeksBack=13 the
 * backend returns 14 ISO-week buckets (13 full + the current partial week).
 *
 * Shared by the SummaryStrip sparkline and the /spending period bar so their
 * `spend-by-period` queries hit the SAME TanStack cache key — keep it here, not
 * copied, or the two silently desync (double-fetch). Local Y/M/D only. */
export function trailingWeeksWindow(
  now: Date,
  weeksBack: number,
): { start: string; end: string } {
  const toMonday = (now.getDay() + 6) % 7; // getDay(): Sun=0 → Mon-offset
  const start = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - toMonday - weeksBack * 7,
  );
  return { start: toLocalYMD(start), end: toLocalYMD(now) };
}

/**
 * Parse a backend instant. Stored instants are naive UTC with no `Z` (ADR-0022 rule 22),
 * and `new Date("2026-06-24T06:00:01")` reads that as LOCAL time, so the offset-less
 * string gets a `Z` first. A string that already carries an offset is left alone.
 */
export function parseUtcInstant(s: string): Date {
  return new Date(/(Z|[+-]\d{2}:?\d{2})$/i.test(s) ? s : `${s}Z`);
}

const IST_TIME_ZONE = "Asia/Kolkata";
const istPartsFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: IST_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Calendar `{ year, month (1–12), day (1–31) }` in IST (`Asia/Kolkata`, ADR-0001). */
export function istDateParts(now: Date = new Date()): {
  year: number;
  month: number;
  day: number;
} {
  const parts = istPartsFmt.formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
  };
}

/** Current business date as `"YYYY-MM-DD"` in IST (`Asia/Kolkata`, ADR-0001). */
export function toIstYMD(now: Date = new Date()): string {
  const { year, month, day } = istDateParts(now);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** First-of-month local `Date` for the current IST calendar month. */
export function istMonthAnchor(now: Date = new Date()): Date {
  const { year, month } = istDateParts(now);
  return new Date(year, month - 1, 1);
}

/** Local `Date` representing today's IST calendar date (for `trailingWeeksWindow`, etc.). */
export function istTodayDate(now: Date = new Date()): Date {
  const { year, month, day } = istDateParts(now);
  return new Date(year, month - 1, day);
}

/** Number of days in a 1-indexed calendar month (`month` 1..12). */
export function daysInCalendarMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
