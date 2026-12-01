/**
 * analyst_range — straight passthrough of 12-month analyst price targets.
 * Design §6.1. Data comes from trading.symbol_analyst_estimates
 * (analyst_target_low/mean/high + analyst_count), sourced in Phase 0 from
 * FMP /price-target-consensus + /price-target-summary.
 *
 * Inclusion is decided by DATA QUALITY only (enough analysts, recent
 * consensus) — never by whether the target is above or below the other
 * methods. The aggregate gives this method a fixed, modest weight (see
 * aggregate.ts ANALYST_WEIGHT).
 */

import { isNum, round2 } from "../math";
import type { ComputeInputs, Confidence, MethodResult } from "../types";

/** Below this many covering analysts the consensus is excluded. */
export const MIN_ANALYSTS = 3;
/** A consensus fetched longer ago than this (vs the latest close) is excluded. */
export const MAX_TARGET_AGE_DAYS = 60;

function daysBetween(a: string, b: string): number | null {
  const ta = new Date(a).getTime();
  const tb = new Date(b).getTime();
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return null;
  return (tb - ta) / (24 * 3600 * 1000);
}

export function analystRange(inputs: ComputeInputs): MethodResult {
  const a = inputs.analyst;
  const low = a?.analyst_target_low ?? null;
  const mean = a?.analyst_target_mean ?? null;
  const high = a?.analyst_target_high ?? null;
  const count = a?.analyst_count ?? null;

  if (!isNum(mean)) {
    return {
      low: null,
      mid: null,
      high: null,
      confidence: "low",
      inputs: { analyst_count: count },
      notes: "No analyst price-target consensus available.",
    };
  }

  if (!isNum(count) || count < MIN_ANALYSTS) {
    return {
      low: null,
      mid: null,
      high: null,
      confidence: "low",
      inputs: { analyst_count: count, analyst_target_mean: mean },
      notes: `Too few analysts (${isNum(count) ? count : "unknown"}; need at least ${MIN_ANALYSTS}) — consensus not used.`,
    };
  }

  // Staleness: compare the fetch date with the latest close we hold.
  const asOf = inputs.priceHistory.at(-1)?.d ?? null;
  const fetchedAt = a?.fetched_at ?? null;
  const ageDays = fetchedAt && asOf ? daysBetween(fetchedAt, asOf) : null;
  if (isNum(ageDays) && ageDays > MAX_TARGET_AGE_DAYS) {
    return {
      low: null,
      mid: null,
      high: null,
      confidence: "low",
      inputs: { analyst_count: count, analyst_target_mean: mean, target_age_days: Math.round(ageDays) },
      notes: `Analyst targets are ${Math.round(ageDays)} days old (limit ${MAX_TARGET_AGE_DAYS}) — consensus not used.`,
    };
  }

  // Guard against a degenerate range (single-target passthrough with no
  // dispersion) — fall back to the mean for any missing bound.
  const fairLow = isNum(low) ? low : mean;
  const fairHigh = isNum(high) ? high : mean;

  let confidence: Confidence = "low";
  if (isNum(count)) {
    if (count >= 15) confidence = "high";
    else if (count >= 5) confidence = "medium";
  }

  return {
    low: round2(Math.min(fairLow, fairHigh)),
    mid: round2(mean),
    high: round2(Math.max(fairLow, fairHigh)),
    confidence,
    inputs: {
      analyst_target_low: low,
      analyst_target_mean: mean,
      analyst_target_high: high,
      analyst_count: count,
      target_age_days: isNum(ageDays) ? Math.round(ageDays) : null,
    },
    notes:
      count < 5
        ? "Thin analyst coverage — range may be unreliable."
        : null,
  };
}
