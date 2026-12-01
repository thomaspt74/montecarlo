/**
 * peg — fair P/E = the EPS growth rate (PEG = 1), applied to forward EPS.
 * Design §6.8. Range: PEG 0.8 (cheap) → 1.5 (fair for high quality).
 *
 * Guards (2026-10 accuracy review). Unguarded, a turnaround (EPS −1 → +5 =
 * "600 % growth") valued the stock at 10–50× its price, and a 4 % grower got
 * a P/E of 4:
 *  - trailing (TTM) EPS and forward EPS must both be positive — no
 *    loss-to-profit "growth";
 *  - growth below MIN_PEG_GROWTH_PCT is not a PEG situation (utilities,
 *    staples): no value;
 *  - growth above MAX_PEG_GROWTH_PCT is capped (the fair P/E never exceeds 30
 *    on this method).
 */

import { isNum, round2, sumTTM } from "../math";
import type { ComputeInputs, MethodResult } from "../types";

export const MIN_PEG_GROWTH_PCT = 8;
export const MAX_PEG_GROWTH_PCT = 30;

export function peg(inputs: ComputeInputs): MethodResult {
  const a = inputs.analyst;
  const forwardEps = a?.forward_eps ?? null;
  const ttmEps = sumTTM(inputs.quarters, "eps_diluted");
  // Prefer explicit long-term growth; fall back to next-FY EPS growth.
  const rawGrowth = isNum(a?.long_term_growth_pct)
    ? (a!.long_term_growth_pct as number)
    : (a?.forward_eps_growth_pct ?? null);

  const audit = {
    forward_eps: isNum(forwardEps) ? round2(forwardEps) : null,
    ttm_eps: isNum(ttmEps) ? round2(ttmEps) : null,
    forward_growth_pct: isNum(rawGrowth) ? round2(rawGrowth) : null,
    growth_cap_pct: MAX_PEG_GROWTH_PCT,
  };
  const none = (notes: string): MethodResult => ({ low: null, mid: null, high: null, confidence: "medium", inputs: audit, notes });

  if (!isNum(forwardEps) || forwardEps <= 0) return none("Forward EPS missing or not positive — PEG not applicable.");
  if (!isNum(ttmEps) || ttmEps <= 0) return none("Trailing EPS not positive (loss or turnaround) — PEG growth would be meaningless.");
  if (!isNum(rawGrowth) || rawGrowth <= 0) return none("Growth non-positive or missing — PEG not applicable.");
  if (rawGrowth < MIN_PEG_GROWTH_PCT) return none(`Growth ${round2(rawGrowth)}% is below ${MIN_PEG_GROWTH_PCT}% — PEG undervalues slow growers.`);

  const growthPct = Math.min(rawGrowth, MAX_PEG_GROWTH_PCT);
  const fairPe = growthPct;
  const mid = forwardEps * fairPe;
  const low = forwardEps * fairPe * 0.8;
  const high = forwardEps * fairPe * 1.5;

  return {
    low: round2(low),
    mid: round2(mid),
    high: round2(high),
    confidence: "medium",
    inputs: { ...audit, growth_used_pct: round2(growthPct), fair_pe_at_peg_1: round2(growthPct) },
    notes: rawGrowth > MAX_PEG_GROWTH_PCT ? `Growth ${round2(rawGrowth)}% capped at ${MAX_PEG_GROWTH_PCT}%.` : null,
  };
}
