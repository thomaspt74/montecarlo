/**
 * Fair Value Analysis — shared numeric helpers used across methods.
 */

import type { QuarterFundamentals } from "./types";

/** Round to 2 decimals. */
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** True finite number guard. */
export function isNum(v: number | null | undefined): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/**
 * Sum a field over the most-recent N quarters (default 4 → trailing twelve
 * months). Returns null if fewer than N quarters have a non-null value.
 * `quarters` must be sorted most-recent-first.
 */
export function sumTTM(
  quarters: QuarterFundamentals[],
  field: keyof QuarterFundamentals,
  n = 4,
): number | null {
  const vals: number[] = [];
  for (const q of quarters) {
    const v = q[field];
    if (typeof v === "number" && Number.isFinite(v)) vals.push(v);
    if (vals.length === n) break;
  }
  if (vals.length < n) return null;
  return vals.reduce((a, b) => a + b, 0);
}

/** Latest non-null value of a field across quarters (most-recent-first). */
export function latestQuarterValue(
  quarters: QuarterFundamentals[],
  field: keyof QuarterFundamentals,
): number | null {
  for (const q of quarters) {
    const v = q[field];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
}

/**
 * Linear-interpolated percentile (same method numpy uses by default) over an
 * unsorted numeric array. `p` in [0,1]. Returns null for an empty array.
 */
export function percentile(values: number[], p: number): number | null {
  const xs = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (xs.length === 0) return null;
  if (xs.length === 1) return xs[0];
  const idx = p * (xs.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return xs[lo];
  const frac = idx - lo;
  return xs[lo] + (xs[hi] - xs[lo]) * frac;
}

/** Median convenience. */
export function median(values: number[]): number | null {
  return percentile(values, 0.5);
}
