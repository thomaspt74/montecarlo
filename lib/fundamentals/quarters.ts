/**
 * Quarterly-row hygiene (2026-10 fundamentals accuracy review). PURE.
 *
 * Two silent failure modes in the stored quarters:
 *  1. Near-duplicate rows. The ingest merges the three FMP statements by their date; when the balance-sheet or
 *     cash-flow date differs from the income-statement date by a few days, one quarter became two half-empty rows,
 *     and every "4 quarters back" comparison shifted by one. `mergeNearDuplicateQuarters` folds rows whose period
 *     ends are within NEAR_DUPLICATE_DAYS into one (the ingest now also snaps dates, fmp-fundamentals.ts).
 *  2. Missing quarters. A gap made "TTM" span five calendar quarters and "YoY" compare the wrong quarters.
 *     `contiguous` says whether a run of rows is consecutive quarters.
 */

export const NEAR_DUPLICATE_DAYS = 10;
/** Consecutive fiscal quarters end 84–98 days apart (52/53-week calendars), and up to ~119 for a 16-week quarter (Costco, Kroger); allow some slack. */
const MIN_QUARTER_GAP_DAYS = 70;
const MAX_QUARTER_GAP_DAYS = 125;

const dayMs = 86_400_000;
const daysApart = (a: string, b: string) => Math.abs(Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) / dayMs;

/**
 * Rows newest first. Rows whose period ends are within NEAR_DUPLICATE_DAYS of the previous kept row are merged
 * into it: each field takes the kept row's value, or the duplicate's when the kept row has none. The kept row's
 * period_end is the one carrying revenue (the income statement's date) when only one of them does.
 */
export function mergeNearDuplicateQuarters<T extends { period_end: string }>(rows: T[]): T[] {
  const out: T[] = [];
  for (const row of rows) {
    const prev = out[out.length - 1];
    if (prev && daysApart(prev.period_end, row.period_end) <= NEAR_DUPLICATE_DAYS) {
      const merged = { ...prev } as Record<string, unknown>;
      for (const [k, v] of Object.entries(row)) {
        if (merged[k] == null && v != null) merged[k] = v;
      }
      const prevRev = (prev as Record<string, unknown>).revenue;
      const rowRev = (row as Record<string, unknown>).revenue;
      if (prevRev == null && rowRev != null) merged.period_end = row.period_end;
      out[out.length - 1] = merged as T;
      continue;
    }
    out.push(row);
  }
  return out;
}

/** True when rows[from .. from+count-1] (newest first) are consecutive quarters with no gap. */
export function contiguous<T extends { period_end: string }>(rows: T[], from: number, count: number): boolean {
  if (from < 0 || from + count > rows.length) return false;
  for (let i = from; i + 1 < from + count; i++) {
    const d = daysApart(rows[i]!.period_end, rows[i + 1]!.period_end);
    if (d < MIN_QUARTER_GAP_DAYS || d > MAX_QUARTER_GAP_DAYS) return false;
  }
  return true;
}

/** True when rows[i] and rows[j] (newest first) are about `years` apart (± 40 days): a valid same-quarter comparison. */
export function yearsApart<T extends { period_end: string }>(rows: T[], i: number, j: number, years: number): boolean {
  const a = rows[i];
  const b = rows[j];
  if (!a || !b) return false;
  return Math.abs(daysApart(a.period_end, b.period_end) - years * 365.25) <= 40;
}
