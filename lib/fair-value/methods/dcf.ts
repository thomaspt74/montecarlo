/**
 * dcf_forward + dcf_reverse — 10-year discounted cash flow. Design §6.2-6.3.
 *
 * Forward: project TTM FCF forward under bear/base/bull growth + WACC
 *   scenarios, discount, subtract net debt, divide by shares.
 * Reverse: bisect for the FCF growth rate the market is currently pricing,
 *   then value at the p25/p50/p75 of a plausibility band.
 *
 * Guard rails (2026-10 review):
 *  - Discount rate = cost of equity ke = rf + beta × ERP with beta floored
 *    at 0.6 (missing → 1.0) and ke floored at 8 %. Unfloored, a 0.23-beta
 *    name discounted at ~4.8 % against 2.5 % terminal growth, i.e. a ~45×
 *    terminal multiple.
 *  - discount − terminal growth must be ≥ 3 pp, else no value.
 *  - Terminal value capped at 25× final-year FCF; `terminal_capped` is
 *    reported in inputs + notes when the cap binds.
 *  - Net debt is NOT subtracted. Free cash flow here is operating cash flow
 *    − capex, which is already after interest (a levered, equity-holder
 *    cash flow), and it is discounted at the cost of equity — so the
 *    present value is already an equity value and debt is counted once,
 *    through the interest it costs. Subtracting balance-sheet net debt on
 *    top counted it a second time. The balance-sheet figure is still
 *    recorded (`balance_sheet_net_debt`) for display.
 *  - dcf_forward and dcf_reverse share one model; the aggregate shows the
 *    reverse DCF for its implied growth but does not blend it (aggregate.ts).
 *
 * Accuracy fixes (2026-10 fundamentals review):
 *  - Free cash flow is FMP free cash flow MINUS stock-based compensation:
 *    stock pay is a real cost to shareholders (dilution) that FMP adds back.
 *  - Cash and short-term investments are ADDED to the equity value (passed
 *    as a negative `netDebt`). Debt is still not subtracted (it is paid for
 *    through the interest already inside levered FCF), but the cash pile is
 *    not inside the cash flows and was missing.
 *  - The early growth rate is held 3 years (was 5) and then fades over 7
 *    years to the terminal rate; growth inputs are clamped to −15 %…+30 %
 *    (was +40 %). A cyclical at peak no longer gets ~110× its peak FCF.
 */

import { contiguous } from "@/lib/fundamentals/quarters";
import {
  isNum,
  latestQuarterValue,
  percentile,
  round2,
} from "../math";
import type {
  ComputeInputs,
  Confidence,
  MethodResult,
} from "../types";

const TERMINAL_GROWTH = 0.025; // 2.5% perpetual
const EQUITY_RISK_PREMIUM = 0.05; // 5% ERP → ke = rf + beta × ERP
const DEFAULT_BETA = 1.0; // market beta when profile beta missing
export const MIN_BETA = 0.6;
export const MIN_DISCOUNT_RATE = 0.08;
/** Required gap between discount rate and terminal growth (decimal). */
export const MIN_SPREAD = 0.03;
/** Max terminal value as a multiple of final-year (year-10) FCF. */
export const MAX_TERMINAL_MULTIPLE = 25;
const PROJECTION_YEARS = 10;
/** Years the early growth rate is held before fading to terminal growth. Stored in inputs as `early_years`. */
export const EARLY_YEARS = 3;

// Clamp bounds so a garbage input growth can't blow up the terminal value.
const GROWTH_MIN = -0.15;
const GROWTH_MAX = 0.3;

function clampGrowth(g: number): number {
  return Math.max(GROWTH_MIN, Math.min(GROWTH_MAX, g));
}

/** Beta used in the discount rate: max(beta, 0.6); missing → 1.0. */
export function effectiveBeta(beta: number | null | undefined): number {
  return isNum(beta) ? Math.max(beta, MIN_BETA) : DEFAULT_BETA;
}

/**
 * Discount rate (cost of equity) from raw inputs. Shared with
 * dcf-projection.ts so the drill-in can never drift from the stored value.
 *   max(rf + effectiveBeta × ERP + delta, 8 %, terminal growth + 3 pp)
 */
export function discountRate(
  riskFreeRate: number,
  beta: number | null | undefined,
  deltaPct = 0,
  terminalGrowth = TERMINAL_GROWTH,
): number {
  const ke = riskFreeRate + effectiveBeta(beta) * EQUITY_RISK_PREMIUM + deltaPct;
  return Math.max(ke, MIN_DISCOUNT_RATE, terminalGrowth + MIN_SPREAD);
}

/** ke for a symbol (see discountRate). */
export function wacc(inputs: ComputeInputs, deltaPct = 0): number {
  return discountRate(inputs.riskFreeRate, inputs.live?.beta, deltaPct);
}

/** Balance-sheet net debt from the latest quarter (total_debt − cash), missing → 0. Display only. */
function netDebt(inputs: ComputeInputs): number {
  const debt = latestQuarterValue(inputs.quarters, "total_debt") ?? 0;
  const cash = latestQuarterValue(inputs.quarters, "cash") ?? 0;
  return debt - cash;
}

/** Cash and short-term investments from the latest quarter (≥ 0), missing → 0. Added to equity value. */
export function cashOnHand(inputs: ComputeInputs): number {
  const cash = latestQuarterValue(inputs.quarters, "cash");
  return isNum(cash) && cash > 0 ? cash : 0;
}

/**
 * TTM free cash flow after stock-based compensation, plus the parts for the audit trail.
 *
 * FCF and SBC come from the SAME four consecutive quarters: the newest quarter with free cash flow, or one back when
 * only the newest cash-flow statement is missing (the window the scorecard uses, metrics.ts cfLag). A gap or a
 * missing quarter inside the window → null (no TTM). SBC missing in some of those quarters is scaled up from the
 * quarters that have it; missing in all (rows that predate the column) counts as 0 and `sbcQuarters` says so.
 */
export function fcfAfterSbc(inputs: ComputeInputs): { fcf: number | null; reported: number | null; sbc: number; sbcQuarters: number } {
  const q = inputs.quarters;
  const start = isNum(q[0]?.free_cash_flow) ? 0 : isNum(q[1]?.free_cash_flow) ? 1 : -1;
  const window = start >= 0 && contiguous(q, start, 4) ? q.slice(start, start + 4) : [];
  if (window.length < 4 || !window.every((r) => isNum(r.free_cash_flow))) {
    return { fcf: null, reported: null, sbc: 0, sbcQuarters: 0 };
  }
  const reported = window.reduce((a, r) => a + (r.free_cash_flow as number), 0);
  let sbc = 0;
  let sbcQuarters = 0;
  for (const r of window) {
    const v = r.stock_based_comp;
    if (isNum(v)) {
      sbc += Math.abs(v);
      sbcQuarters++;
    }
  }
  if (sbcQuarters > 0 && sbcQuarters < 4) sbc = (sbc * 4) / sbcQuarters;
  return { fcf: reported - sbc, reported, sbc, sbcQuarters };
}

export interface DcfValuation {
  perShare: number;
  pvFlows: number;
  /** Terminal value after the cap. */
  terminalValue: number;
  pvTerminal: number;
  finalYearFcf: number;
  /** Uncapped TV / final-year FCF. */
  impliedTerminalMultiple: number;
  terminalCapped: boolean;
}

/**
 * Full DCF valuation (see dcfPerShare). Returns null on unusable inputs,
 * including discount − terminal growth < 3 pp.
 */
export function dcfValuation(params: {
  fcf0: number;
  growthEarly: number;
  waccRate: number;
  netDebt: number;
  shares: number;
  terminalGrowth?: number;
  /** Years the early rate is held; default EARLY_YEARS. Rows stored before 2026-10 used 5. */
  earlyYears?: number;
}): DcfValuation | null {
  const { fcf0, growthEarly, waccRate, shares } = params;
  const tg = params.terminalGrowth ?? TERMINAL_GROWTH;
  const early = params.earlyYears ?? EARLY_YEARS;
  if (!isNum(fcf0) || fcf0 <= 0) return null;
  if (!isNum(shares) || shares <= 0) return null;
  if (!isNum(waccRate) || waccRate - tg < MIN_SPREAD - 1e-9) return null;

  let fcf = fcf0;
  let pvSum = 0;
  for (let n = 1; n <= PROJECTION_YEARS; n++) {
    const g = growthForYear(n, growthEarly, tg, early);
    fcf = fcf * (1 + g);
    pvSum += fcf / Math.pow(1 + waccRate, n);
  }
  const rawTv = (fcf * (1 + tg)) / (waccRate - tg);
  const impliedTerminalMultiple = rawTv / fcf;
  const terminalCapped = impliedTerminalMultiple > MAX_TERMINAL_MULTIPLE;
  const terminalValue = terminalCapped ? fcf * MAX_TERMINAL_MULTIPLE : rawTv;
  const pvTerminal = terminalValue / Math.pow(1 + waccRate, PROJECTION_YEARS);
  const equity = pvSum + pvTerminal - params.netDebt;
  return {
    perShare: equity / shares,
    pvFlows: pvSum,
    terminalValue,
    pvTerminal,
    finalYearFcf: fcf,
    impliedTerminalMultiple,
    terminalCapped,
  };
}

/**
 * Growth in projection year n: `growthEarly` for the first `earlyYears`, then
 * a linear fade that lands on the terminal rate in year 10. Shared with
 * dcf-projection.ts.
 */
export function growthForYear(n: number, growthEarly: number, tg: number, earlyYears: number = EARLY_YEARS): number {
  if (n <= earlyYears) return growthEarly;
  const fade = PROJECTION_YEARS - earlyYears;
  return growthEarly + (tg - growthEarly) * ((n - earlyYears) / fade);
}

/**
 * Intrinsic per-share value. Years 1-3 grow at `growthEarly`; years 4-10
 * fade linearly to TERMINAL_GROWTH. Terminal value capped at 25× year-10
 * FCF. `netDebt` is subtracted as given — the DCF methods pass 0 (see
 * header). Returns null on unusable inputs. Exported for tests.
 */
export function dcfPerShare(params: {
  fcf0: number;
  growthEarly: number;
  waccRate: number;
  netDebt: number;
  shares: number;
  terminalGrowth?: number;
  earlyYears?: number;
}): number | null {
  return dcfValuation(params)?.perShare ?? null;
}

/**
 * Build a plausibility sample of annual growth rates (decimals): historical
 * TTM revenue YoY points + analyst forward EPS/revenue growth + long-term
 * consensus. Shared by forward scenarios and reverse plausibility band.
 * Exported for tests.
 */
export function buildGrowthSample(inputs: ComputeInputs): number[] {
  const sample: number[] = [];

  // Historical YoY revenue growth: quarter i vs quarter i+4 (most-recent-first).
  const q = inputs.quarters;
  for (let i = 0; i + 4 < q.length; i++) {
    const cur = q[i].revenue;
    const prior = q[i + 4].revenue;
    if (isNum(cur) && isNum(prior) && prior > 0) {
      sample.push(cur / prior - 1);
    }
  }

  const a = inputs.analyst;
  for (const pct of [
    a?.forward_eps_growth_pct,
    a?.forward_revenue_growth_pct,
    a?.long_term_growth_pct,
  ]) {
    if (isNum(pct)) sample.push(pct / 100);
  }

  return sample.filter((g) => Number.isFinite(g)).map(clampGrowth);
}

function fcfPositiveCount(inputs: ComputeInputs): number {
  return inputs.quarters
    .slice(0, 8)
    .filter((q) => isNum(q.free_cash_flow) && (q.free_cash_flow as number) > 0)
    .length;
}

function dcfConfidence(inputs: ComputeInputs): Confidence {
  let missing = 0;
  if (fcfPositiveCount(inputs) < 6) missing++;
  if (!isNum(inputs.live?.beta)) missing++;
  if (!inputs.analyst || !isNum(inputs.analyst.forward_eps_growth_pct)) missing++;
  if (missing === 0) return "high";
  if (missing === 1) return "medium";
  return "low";
}

// ─── dcf_forward ─────────────────────────────────────────────────────

export function dcfForward(inputs: ComputeInputs): MethodResult {
  const f = fcfAfterSbc(inputs);
  const fcf0 = f.fcf;
  const shares = inputs.shares;
  const nd = netDebt(inputs);
  const cash = cashOnHand(inputs);

  if (!isNum(fcf0) || fcf0 <= 0) {
    return {
      low: null,
      mid: null,
      high: null,
      confidence: "low",
      inputs: { ttm_fcf: isNum(fcf0) ? round2(fcf0) : null, ttm_fcf_reported: isNum(f.reported) ? round2(f.reported) : null, ttm_sbc: round2(f.sbc) },
      notes: "TTM free cash flow after stock-based pay is non-positive — forward DCF not meaningful.",
    };
  }
  if (!isNum(shares) || shares <= 0) {
    return {
      low: null,
      mid: null,
      high: null,
      confidence: "low",
      inputs: { ttm_fcf: round2(fcf0) },
      notes: "Share count unavailable — cannot derive per-share value.",
    };
  }

  const sample = buildGrowthSample(inputs);
  const base = percentile(sample, 0.5) ?? 0.08;
  const bear = percentile(sample, 0.25) ?? base - 0.04;
  const bull = percentile(sample, 0.75) ?? base + 0.04;

  const waccBase = wacc(inputs, 0);
  const waccBear = wacc(inputs, 0.015); // +1.5%
  const waccBull = wacc(inputs, -0.01); // −1.0%

  // Cash is added to equity value: passed as a negative net debt.
  const vLow = dcfValuation({ fcf0, growthEarly: clampGrowth(bear), waccRate: waccBear, netDebt: -cash, shares });
  const vMid = dcfValuation({ fcf0, growthEarly: clampGrowth(base), waccRate: waccBase, netDebt: -cash, shares });
  const vHigh = dcfValuation({ fcf0, growthEarly: clampGrowth(bull), waccRate: waccBull, netDebt: -cash, shares });
  const low = vLow?.perShare ?? null;
  const mid = vMid?.perShare ?? null;
  const high = vHigh?.perShare ?? null;
  const capped = [vLow, vMid, vHigh].some((v) => v?.terminalCapped);

  const auditInputs = {
    // FCF after stock-based compensation (what the model discounts).
    ttm_fcf: round2(fcf0),
    ttm_fcf_reported: isNum(f.reported) ? round2(f.reported) : null,
    ttm_sbc: round2(f.sbc),
    sbc_quarters: f.sbcQuarters,
    shares: Math.round(shares),
    // Debt is not subtracted (levered FCF at cost of equity already pays for it); cash IS added.
    // Stored as a negative net debt so the drill-in's "equity = EV − net debt" step adds it.
    net_debt: round2(-cash),
    net_debt_subtracted: true,
    cash_added: round2(cash),
    early_years: EARLY_YEARS,
    balance_sheet_net_debt: round2(nd),
    wacc_base: round2(waccBase),
    beta: inputs.live?.beta ?? DEFAULT_BETA,
    beta_used: effectiveBeta(inputs.live?.beta),
    terminal_capped: capped,
    implied_terminal_multiple: vMid ? round2(vMid.impliedTerminalMultiple) : null,
    growth_bear: round2(clampGrowth(bear)),
    growth_base: round2(clampGrowth(base)),
    growth_bull: round2(clampGrowth(bull)),
    terminal_growth: TERMINAL_GROWTH,
  };

  if (!isNum(mid)) {
    return {
      low: null,
      mid: null,
      high: null,
      confidence: "low",
      inputs: auditInputs,
      notes: "DCF produced no finite value (check WACC vs terminal growth).",
    };
  }

  const vals = [low, mid, high].filter(isNum) as number[];
  return {
    low: isNum(low) ? round2(Math.min(...vals)) : null,
    mid: round2(mid),
    high: isNum(high) ? round2(Math.max(...vals)) : null,
    confidence: dcfConfidence(inputs),
    inputs: auditInputs,
    notes: capped ? terminalCapNote() : null,
  };
}

function terminalCapNote(): string {
  return `Terminal value capped at ${MAX_TERMINAL_MULTIPLE}× final-year free cash flow.`;
}

// ─── dcf_reverse ─────────────────────────────────────────────────────

/**
 * Bisection solve: find the early-years growth rate that makes the DCF
 * per-share equal the current price. Returns null if no crossing in range.
 * Exported for tests.
 */
export function solveImpliedGrowth(params: {
  targetPrice: number;
  fcf0: number;
  waccRate: number;
  netDebt: number;
  shares: number;
}): number | null {
  const { targetPrice } = params;
  const valueAt = (g: number) =>
    dcfPerShare({
      fcf0: params.fcf0,
      growthEarly: g,
      waccRate: params.waccRate,
      netDebt: params.netDebt,
      shares: params.shares,
    });

  let lo = -0.2;
  let hi = 0.5;
  const vLo = valueAt(lo);
  const vHi = valueAt(hi);
  if (!isNum(vLo) || !isNum(vHi)) return null;
  // DCF value is monotonic increasing in growth; require the target to be
  // bracketed.
  if (targetPrice < vLo || targetPrice > vHi) return null;

  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const v = valueAt(mid);
    if (!isNum(v)) return null;
    if (Math.abs(v - targetPrice) < 0.01) return mid;
    if (v < targetPrice) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export function dcfReverse(inputs: ComputeInputs): MethodResult {
  const fcf0 = fcfAfterSbc(inputs).fcf;
  const cash = cashOnHand(inputs);
  const shares = inputs.shares;
  const nd = netDebt(inputs);
  const price = inputs.currentPrice;
  const waccRate = wacc(inputs, 0);

  if (!isNum(fcf0) || fcf0 <= 0 || !isNum(shares) || shares <= 0) {
    return {
      low: null,
      mid: null,
      high: null,
      confidence: "low",
      inputs: { ttm_fcf: isNum(fcf0) ? round2(fcf0) : null },
      notes: "Non-positive FCF or missing shares — reverse DCF not meaningful.",
    };
  }

  const impliedGrowth = solveImpliedGrowth({
    targetPrice: price,
    fcf0,
    waccRate,
    netDebt: -cash,
    shares,
  });

  const sample = buildGrowthSample(inputs);
  const p25 = percentile(sample, 0.25);
  const p50 = percentile(sample, 0.5);
  const p75 = percentile(sample, 0.75);

  const auditInputs = {
    ttm_fcf: round2(fcf0),
    shares: Math.round(shares),
    net_debt: round2(-cash),
    net_debt_subtracted: true,
    cash_added: round2(cash),
    early_years: EARLY_YEARS,
    balance_sheet_net_debt: round2(nd),
    wacc: round2(waccRate),
    implied_growth_rate: isNum(impliedGrowth) ? round2(impliedGrowth) : null,
    plausibility_p25: p25 != null ? round2(p25) : null,
    plausibility_p50: p50 != null ? round2(p50) : null,
    plausibility_p75: p75 != null ? round2(p75) : null,
  };

  if (p25 == null || p50 == null || p75 == null) {
    return {
      low: null,
      mid: null,
      high: null,
      confidence: "low",
      inputs: auditInputs,
      notes: "No growth history/estimates to build a plausibility band.",
    };
  }

  const vLow = dcfValuation({ fcf0, growthEarly: clampGrowth(p25), waccRate, netDebt: -cash, shares });
  const vMid = dcfValuation({ fcf0, growthEarly: clampGrowth(p50), waccRate, netDebt: -cash, shares });
  const vHigh = dcfValuation({ fcf0, growthEarly: clampGrowth(p75), waccRate, netDebt: -cash, shares });
  const low = vLow?.perShare ?? null;
  const mid = vMid?.perShare ?? null;
  const high = vHigh?.perShare ?? null;
  const capped = [vLow, vMid, vHigh].some((v) => v?.terminalCapped);

  const baseNote = isNum(impliedGrowth)
    ? `Market is pricing ~${round2(impliedGrowth * 100)}% growth; plausibility band ${round2(
        p25 * 100,
      )}%–${round2(p75 * 100)}%.`
    : "Implied growth outside the solvable range (market pricing extreme).";
  const note = capped ? `${baseNote} ${terminalCapNote()}` : baseNote;

  if (!isNum(mid)) {
    return {
      low: null,
      mid: null,
      high: null,
      confidence: "low",
      inputs: { ...auditInputs, terminal_capped: capped },
      notes: note,
    };
  }

  const vals = [low, mid, high].filter(isNum) as number[];
  return {
    low: isNum(low) ? round2(Math.min(...vals)) : null,
    mid: round2(mid),
    high: isNum(high) ? round2(Math.max(...vals)) : null,
    confidence: dcfConfidence(inputs),
    inputs: { ...auditInputs, terminal_capped: capped },
    notes: note,
  };
}
