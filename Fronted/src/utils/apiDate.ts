// Calendar dates as the API sends them ("YYYY-MM-DD", Europe/Berlin).
// Parsed as strings so the browser's time zone never shifts the day.

const API_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseApiDate(value: string): number | null {
  const parts = API_DATE.exec(value);
  if (!parts) return null;
  const [year, month, day] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  const time = Date.UTC(year, month - 1, day);
  const check = new Date(time);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return time;
}

/** "2026-11-19" -> "19.11.2026"; anything else is returned unchanged. */
export function formatApiDate(value: string): string {
  if (parseApiDate(value) === null) return value;
  const [year, month, day] = value.split("-");
  return `${day}.${month}.${year}`;
}

const WEEKDAYS = ["So.", "Mo.", "Di.", "Mi.", "Do.", "Fr.", "Sa."];

/** "2026-11-16" -> "Mo., 16.11.2026"; anything else is returned unchanged. */
export function formatApiWeekdayDate(value: string): string {
  const time = parseApiDate(value);
  if (time === null) return value;
  return `${WEEKDAYS[new Date(time).getUTCDay()]}, ${formatApiDate(value)}`;
}

/** "2026-11-18" + 1 -> "2026-11-19"; null if the date is invalid. */
export function addDays(value: string, days: number): string | null {
  const time = parseApiDate(value);
  if (time === null) return null;
  return new Date(time + days * 86_400_000).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (both API dates); null if either is invalid. */
export function daysBetween(from: string, to: string): number | null {
  const start = parseApiDate(from);
  const end = parseApiDate(to);
  if (start === null || end === null) return null;
  return Math.round((end - start) / 86_400_000);
}
