/**
 * Check-series generation: from a first check number + first due date,
 * build N checks with auto-incremented numbers and stepped dates —
 * for entering a series of post-dated checks in one go.
 */

export type SeriesInterval = "month" | "two-weeks" | "week";

/** Increment the LAST run of digits in a check number, preserving
    leading zeros (e.g. "000123" + 1 → "000124", "AB-099" → "AB-100"). */
export function incrementCheckNumber(value: string, step: number): string {
  const match = value.match(/(\d+)(?!.*\d)/);
  if (!match || match.index === undefined) return value;
  const digits = match[1];
  const next = String(Number(digits) + step).padStart(digits.length, "0");
  return (
    value.slice(0, match.index) + next + value.slice(match.index + digits.length)
  );
}

/** Local-timezone-safe yyyy-mm-dd stepping. Months clamp to the last
    day (31 Jan + شهر → 28/29 Feb). */
export function addInterval(
  dateStr: string,
  unit: SeriesInterval,
  steps: number
): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const date = new Date(y, m - 1, d);

  if (unit === "month") {
    const day = date.getDate();
    date.setDate(1);
    date.setMonth(date.getMonth() + steps);
    const lastDay = new Date(
      date.getFullYear(),
      date.getMonth() + 1,
      0
    ).getDate();
    date.setDate(Math.min(day, lastDay));
  } else {
    date.setDate(date.getDate() + steps * (unit === "week" ? 7 : 14));
  }

  const yy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export interface SeriesEntry {
  checkNumber: string;
  dueDate: string;
}

/** Build the full series, first check included. */
export function buildCheckSeries(
  firstNumber: string,
  firstDate: string,
  count: number,
  unit: SeriesInterval
): SeriesEntry[] {
  const entries: SeriesEntry[] = [];
  for (let i = 0; i < count; i++) {
    entries.push({
      checkNumber: incrementCheckNumber(firstNumber, i),
      dueDate: addInterval(firstDate, unit, i),
    });
  }
  return entries;
}

/**
 * Grow or shrink a series that has already been edited by hand, WITHOUT
 * rebuilding it.
 *
 * Rebuilding from the first number is what the count input used to do,
 * and it threw away every correction: a real cheque book often skips
 * numbers, so the rows get fixed one by one, and then raising the count
 * by one wiped all of that work. New rows instead continue from the LAST
 * row as it actually stands, so a corrected number carries forward.
 */
export function resizeCheckSeries<T extends SeriesEntry>(
  prev: T[],
  count: number,
  unit: SeriesInterval,
  extend: (last: T, step: number) => T
): T[] {
  if (count <= prev.length) return prev.slice(0, Math.max(count, 0));
  if (prev.length === 0) return prev;
  const grown = [...prev];
  const last = prev[prev.length - 1];
  for (let i = prev.length; i < count; i++) {
    grown.push(extend(last, i - (prev.length - 1)));
  }
  return grown;
}

/** The rows whose number or date is still blank, as 1-based positions. */
export function incompleteSeriesRows(entries: SeriesEntry[]): number[] {
  return entries
    .map((entry, i) => (!entry.checkNumber || !entry.dueDate ? i + 1 : 0))
    .filter(Boolean);
}

/** Cheque numbers that appear more than once within the series. */
export function duplicateSeriesNumbers(entries: SeriesEntry[]): string[] {
  const seen = new Map<string, number>();
  entries.forEach((e) => {
    if (!e.checkNumber) return;
    seen.set(e.checkNumber, (seen.get(e.checkNumber) || 0) + 1);
  });
  return [...seen.entries()].filter(([, n]) => n > 1).map(([num]) => num);
}
