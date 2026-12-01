/**
 * historical_pe_band — value the symbol against its OWN historical P/E
 * distribution rather than peers. Design §6.10.
 *
 * The ingest fetches 16 quarters per run and keeps older ones, and 5 years of
 * closes are loaded, so the P/E series covers the window where a TTM-EPS value
 * can be paired with a close (~3 years at first, growing to 5 as quarters
 * accumulate). Confidence reflects that span honestly.
 *
 * Days with a P/E above MAX_BAND_PE are dropped (2026-10 review): a year of
 * tiny positive EPS (P/E 150–250×) otherwise inflated the band for
 * cyclicals and turnarounds, and the current EPS × that band read many
 * times the price. `pe_days_dropped` records how many.
 *
 * No look-ahead: a TTM EPS point is only paired with closes on/after the
 * date it became public — the filing date when we have it, otherwise
 * period end + 45 days (10-Q) or + 75 days (fiscal-year-end 10-K). Using the
 * period-end date divided prices by EPS the market had not seen yet.
 */

import { isNum, percentile, round2, sumTTM } from "../math";
import type { ComputeInputs, Confidence, MethodResult } from "../types";

interface TtmPoint {
  /** ISO date the TTM figure became public (see publicationDate). */
  date: string;
  /** The quarter period_end the TTM is "as of". */
  periodEnd: string;
  ttmEps: number;
}

export const QUARTER_PUBLICATION_LAG_DAYS = 45;
/** P/E days above this are treated as depressed-earnings noise and dropped. */
export const MAX_BAND_PE = 100;
export const ANNUAL_PUBLICATION_LAG_DAYS = 75;

function addDaysIso(iso: string, days: number): string {
  const t = new Date(`${iso.slice(0, 10)}T00:00:00Z`).getTime();
  if (!Number.isFinite(t)) return iso;
  return new Date(t + days * 24 * 3600 * 1000).toISOString().slice(0, 10);
}

/**
 * When a quarter's figures became public. Filing date if stored (and not
 * before period end); otherwise period end + 45 days, or + 75 days for a
 * fiscal-year-end quarter. When the fiscal-year flag is unknown, a December
 * period end is treated as fiscal year end (the common case; the longer lag
 * errs on the side of no look-ahead). Exported for tests.
 */
export function publicationDate(q: ComputeInputs["quarters"][number]): string {
  const end = q.period_end.slice(0, 10);
  if (q.filing_date && q.filing_date.slice(0, 10) >= end) return q.filing_date.slice(0, 10);
  const fyEnd = q.is_fiscal_year_end ?? end.slice(5, 7) === "12";
  return addDaysIso(end, fyEnd ? ANNUAL_PUBLICATION_LAG_DAYS : QUARTER_PUBLICATION_LAG_DAYS);
}

/**
 * TTM EPS step-series, ascending by date. Entry i sums quarters i..i+3.
 * `quarters` is most-recent-first. Exported for tests.
 */
export function buildTtmEpsSeries(
  quarters: ComputeInputs["quarters"],
): TtmPoint[] {
  const out: TtmPoint[] = [];
  for (let i = 0; i + 3 < quarters.length; i++) {
    const window = quarters.slice(i, i + 4);
    if (window.some((q) => !isNum(q.eps_diluted))) continue;
    const ttmEps = window.reduce((s, q) => s + (q.eps_diluted as number), 0);
    out.push({
      date: publicationDate(quarters[i]),
      periodEnd: quarters[i].period_end,
      ttmEps,
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

function confidenceForSpan(years: number, points: number): Confidence {
  if (years >= 5 && points >= 15) return "high";
  if (years >= 2) return "medium";
  return "low";
}

export function historicalPeBand(inputs: ComputeInputs): MethodResult {
  const ttmSeries = buildTtmEpsSeries(inputs.quarters);
  const currentTtmEps = sumTTM(inputs.quarters, "eps_diluted");

  const audit = {
    current_ttm_eps: isNum(currentTtmEps) ? round2(currentTtmEps) : null,
    ttm_eps_points: ttmSeries.length,
    publication_lag_days: {
      quarter: QUARTER_PUBLICATION_LAG_DAYS,
      fiscal_year_end: ANNUAL_PUBLICATION_LAG_DAYS,
    },
  };

  if (ttmSeries.length === 0 || !isNum(currentTtmEps) || currentTtmEps <= 0) {
    return {
      low: null,
      mid: null,
      high: null,
      confidence: "low",
      inputs: audit,
      notes: "Insufficient EPS history or non-positive TTM EPS.",
    };
  }

  // Pair each daily close with the most recent TTM EPS PUBLISHED by that date.
  const peSeries: number[] = [];
  const usedDates: string[] = [];
  let dropped = 0;
  for (const point of inputs.priceHistory) {
    // Latest ttm entry with date <= point.d.
    let eps: number | null = null;
    for (const t of ttmSeries) {
      if (t.date <= point.d) eps = t.ttmEps;
      else break;
    }
    if (isNum(eps) && eps > 0 && point.close > 0) {
      const pe = point.close / eps;
      if (pe > MAX_BAND_PE) {
        dropped++;
        continue;
      }
      peSeries.push(pe);
      usedDates.push(point.d);
    }
  }

  if (peSeries.length === 0) {
    return {
      low: null,
      mid: null,
      high: null,
      confidence: "low",
      inputs: audit,
      notes: "No overlapping price + EPS window to build a P/E band.",
    };
  }

  const p25 = percentile(peSeries, 0.25)!;
  const p50 = percentile(peSeries, 0.5)!;
  const p75 = percentile(peSeries, 0.75)!;

  const first = usedDates[0];
  const last = usedDates[usedDates.length - 1];
  const years =
    (new Date(last).getTime() - new Date(first).getTime()) /
    (365.25 * 24 * 3600 * 1000);

  return {
    low: round2(currentTtmEps * p25),
    mid: round2(currentTtmEps * p50),
    high: round2(currentTtmEps * p75),
    confidence: confidenceForSpan(years, ttmSeries.length),
    inputs: {
      ...audit,
      pe_p25: round2(p25),
      pe_p50: round2(p50),
      pe_p75: round2(p75),
      pe_observations: peSeries.length,
      pe_days_dropped: dropped,
      years_covered: round2(years),
    },
    notes:
      [
        years < 2 ? "P/E band covers under 2 years — limited history." : null,
        dropped > 0 ? `${dropped} days with a P/E above ${MAX_BAND_PE}× left out (depressed earnings).` : null,
      ].filter(Boolean).join(" ") || null,
  };
}
