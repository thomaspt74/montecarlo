/**
 * Weighted aggregate — computed at read time from the method rows, never
 * stored. Design §6.11. Confidence weights: high 3, medium 2, low 1.
 * Rows with a NULL mid (method inapplicable) or older than 8 days are
 * excluded.
 *
 * The blend is a WEIGHTED MEDIAN (2026-10 accuracy review), not a weighted
 * mean: with a mean, one extreme method (a turnaround PEG at 10–50× the
 * price) moved the headline by half and flipped under/overvalued. The
 * median of the method middles moves only when most of the weight moves.
 * Low and high are weighted medians of the method lows and highs, then
 * ordered so low ≤ mid ≤ high.
 *
 * Weight adjustments:
 *  - analyst_range always counts with a modest fixed weight (1). Whether it
 *    is included at all is decided by data quality inside the method, never
 *    by whether the target is above or below the other methods.
 *  - dcf_reverse is shown for its implied growth but NOT blended: it values
 *    the company with the same cash flows, rate and growth sample as
 *    dcf_forward, so blending both counted one model twice.
 *  - fcf_yield (a zero-growth perpetuity) counts at most 1: at confidence
 *    weight 3 it pulled every grower's blend down.
 */

import { isNum, round2 } from "./math";
import type { Confidence } from "./types";

const WEIGHT: Record<Confidence, number> = { high: 3, medium: 2, low: 1 };
const STALE_DAYS = 8;
/** Fixed weight for the analyst consensus (= a low-confidence method). */
export const ANALYST_WEIGHT = 1;
/** Ceiling on the zero-growth FCF-yield method's weight. */
export const FCF_YIELD_MAX_WEIGHT = 1;
/** Methods shown on the detail page but left out of the blend. */
export const NOT_BLENDED: Record<string, string> = {
  dcf_reverse: "Shown for its implied growth; not blended (same cash flows as the forward DCF).",
};

export interface AggregateInputRow {
  method: string;
  fair_low: number | null;
  fair_mid: number | null;
  fair_high: number | null;
  confidence: Confidence;
  computed_at: string | Date;
}

export interface FairValueAggregate {
  low: number | null;
  mid: number | null;
  high: number | null;
  /** (mid - price)/price × 100. +ve → undervalued. */
  discountPct: number | null;
  /** Methods that contributed to the aggregate. */
  contributing: number;
  /** Rows left out of the blend, with the reason (for the UI). Optional for older callers. */
  excluded?: { method: string; reason: string }[];
}

/**
 * Weighted median: the value where the running weight (values sorted
 * ascending) first passes half the total. Exactly half → the average of the
 * two values either side.
 */
export function weightedMedian(points: { v: number; w: number }[]): number | null {
  const ps = points.filter((p) => isNum(p.v) && p.w > 0).sort((a, b) => a.v - b.v);
  if (!ps.length) return null;
  const total = ps.reduce((s, p) => s + p.w, 0);
  const half = total / 2;
  let cum = 0;
  for (let i = 0; i < ps.length; i++) {
    cum += ps[i]!.w;
    if (Math.abs(cum - half) < 1e-9 && i + 1 < ps.length) return (ps[i]!.v + ps[i + 1]!.v) / 2;
    if (cum > half) return ps[i]!.v;
  }
  return ps[ps.length - 1]!.v;
}

export function computeAggregate(
  rows: AggregateInputRow[],
  currentPrice: number,
  now: Date = new Date(),
): FairValueAggregate {
  const cutoff = now.getTime() - STALE_DAYS * 24 * 3600 * 1000;

  const usable: AggregateInputRow[] = [];
  const excluded: { method: string; reason: string }[] = [];
  for (const r of rows) {
    if (!isNum(r.fair_mid)) {
      excluded.push({ method: r.method, reason: "Method produced no value." });
      continue;
    }
    const t =
      r.computed_at instanceof Date
        ? r.computed_at.getTime()
        : new Date(r.computed_at).getTime();
    if (!(Number.isFinite(t) && t >= cutoff)) {
      excluded.push({ method: r.method, reason: `Estimate older than ${STALE_DAYS} days.` });
      continue;
    }
    const notBlended = NOT_BLENDED[r.method];
    if (notBlended) {
      excluded.push({ method: r.method, reason: notBlended });
      continue;
    }
    usable.push(r);
  }

  if (usable.length === 0) {
    return { low: null, mid: null, high: null, discountPct: null, contributing: 0, excluded };
  }

  const mids = usable.map((r) => ({ v: r.fair_mid as number, w: rowWeight(r) }));
  const lows = usable.filter((r) => isNum(r.fair_low)).map((r) => ({ v: r.fair_low as number, w: rowWeight(r) }));
  const highs = usable.filter((r) => isNum(r.fair_high)).map((r) => ({ v: r.fair_high as number, w: rowWeight(r) }));

  const mid = weightedMedian(mids);
  let low = weightedMedian(lows);
  let high = weightedMedian(highs);
  if (isNum(mid)) {
    if (isNum(low) && low > mid) low = mid;
    if (isNum(high) && high < mid) high = mid;
  }

  const discountPct =
    isNum(mid) && currentPrice > 0
      ? ((mid - currentPrice) / currentPrice) * 100
      : null;

  return {
    low: isNum(low) ? round2(low) : null,
    mid: isNum(mid) ? round2(mid) : null,
    high: isNum(high) ? round2(high) : null,
    discountPct: isNum(discountPct) ? round2(discountPct) : null,
    contributing: usable.length,
    excluded,
  };
}

/** Weight of one usable row in the blend (see header). Exported for tests. */
export function rowWeight(r: AggregateInputRow): number {
  if (r.method === "analyst_range") return ANALYST_WEIGHT;
  const base = WEIGHT[r.confidence] ?? 1;
  if (r.method === "fcf_yield") return Math.min(base, FCF_YIELD_MAX_WEIGHT);
  return base;
}
