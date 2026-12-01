/**
 * fcf_yield — frame the stock as a bond: capitalise TTM free cash flow at
 * a required yield (treasury + equity premium) to get a fair market cap,
 * then per-share. Design §6.9.
 *
 * 2026-10 accuracy review:
 *  - Free cash flow is after stock-based compensation (dcf.ts fcfAfterSbc).
 *  - Cash and short-term investments are added to the capitalised value.
 *  - This is a ZERO-growth perpetuity, so it understates every grower; the
 *    aggregate caps its weight at 1 (aggregate.ts FCF_YIELD_MAX_WEIGHT).
 */

import { isNum, round2 } from "../math";
import type { ComputeInputs, Confidence, MethodResult } from "../types";
import { cashOnHand, fcfAfterSbc } from "./dcf";

export function fcfYield(inputs: ComputeInputs): MethodResult {
  const f = fcfAfterSbc(inputs);
  const ttmFcf = f.fcf;
  const cash = cashOnHand(inputs);
  const shares = inputs.shares;
  const rf = inputs.riskFreeRate;

  const positive8 = inputs.quarters
    .slice(0, 8)
    .filter((q) => isNum(q.free_cash_flow) && (q.free_cash_flow as number) > 0)
    .length;
  const positive4 = inputs.quarters
    .slice(0, 4)
    .filter((q) => isNum(q.free_cash_flow) && (q.free_cash_flow as number) > 0)
    .length;

  const fcfYieldPct =
    isNum(ttmFcf) && isNum(inputs.live?.market_cap) &&
    (inputs.live!.market_cap as number) > 0
      ? (ttmFcf / (inputs.live!.market_cap as number)) * 100
      : null;

  const audit = {
    ttm_fcf: isNum(ttmFcf) ? round2(ttmFcf) : null,
    ttm_fcf_reported: isNum(f.reported) ? round2(f.reported) : null,
    ttm_sbc: round2(f.sbc),
    cash_added: round2(cash),
    fcf_yield_pct: isNum(fcfYieldPct) ? round2(fcfYieldPct) : null,
    treasury_yield_pct: round2(rf * 100),
  };

  if (!isNum(ttmFcf) || ttmFcf <= 0 || !isNum(shares) || shares <= 0) {
    return {
      low: null,
      mid: null,
      high: null,
      confidence: "low",
      inputs: audit,
      notes: "FCF after stock-based pay is negative, or shares missing — method not applicable.",
    };
  }

  // Required yields: demanding (rf+7%), standard (rf+5%), low-premium (rf+3%).
  const capLow = ttmFcf / (rf + 0.07) + cash; // biggest premium → lowest fair cap
  const capMid = ttmFcf / (rf + 0.05) + cash;
  const capHigh = ttmFcf / (rf + 0.03) + cash;

  let confidence: Confidence = "low";
  if (positive8 === 8) confidence = "high";
  else if (positive4 === 4) confidence = "medium";

  return {
    low: round2(capLow / shares),
    mid: round2(capMid / shares),
    high: round2(capHigh / shares),
    confidence,
    inputs: { ...audit, shares: Math.round(shares) },
    notes: "Zero-growth value: understates companies that are still growing.",
  };
}
