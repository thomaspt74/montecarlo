/**
 * dcf-projection.ts — reconstructs the year-by-year DCF working behind a
 * stored `dcf_forward` estimate, purely from its `inputs` JSONB, so the
 * "full working" UI can show exactly how the per-share value was derived.
 *
 * This is DELIBERATELY the same math as
 * lib/fair-value/methods/dcf.ts::dcfPerShare (which is re-used directly for
 * the per-share figure), so the number rendered here is byte-identical to
 * the `fair_mid`/`fair_low`/`fair_high` already stored in
 * trading.fair_value_estimates and folded into the weighted aggregate.
 * Showing a different number in the drill-in than the DB holds would be a
 * correctness bug — the detail view exists to *explain* the stored value,
 * not to recompute a competing one.
 *
 * ── Formula (per §6.2 of docs/design/fair-value-analysis.md) ──────────
 *   Years 1-E:  FCF_n = FCF_{n-1} × (1 + growthEarly), E = inputs.early_years
 *               (3 since the 2026-10 review; rows without it used 5)
 *   Years E+1-10: growth fades LINEARLY from growthEarly to terminalGrowth:
 *               g_n = growthEarly + (tg − growthEarly) × ((n − E) / (10 − E))
 *               (year 10 lands exactly on tg) — dcf.ts::growthForYear
 *   PV of flows   = Σ_{n=1..10} FCF_n / (1 + wacc)^n
 *   Terminal val  = FCF_10 × (1 + tg) / (wacc − tg)
 *   PV terminal   = TerminalVal / (1 + wacc)^10
 *   Enterprise    = PV flows + PV terminal
 *   Equity        = Enterprise − netDebt   (netDebt < 0 ⇒ net cash added)
 *   Per-share     = Equity / shares
 *
 * ── Discount rate: recomputed, not the stored rounded `wacc_base` ──────
 * The engine discounts with the full-precision rate from
 * dcf.ts::discountRate (beta floored at 0.6, missing → 1.0; rate floored at
 * 8 % and at terminal growth + 3 pp) but stores only round2() of it. When
 * the risk-free rate is supplied, the projection recomputes the rate with
 * that same shared function so the numbers match to the cent; otherwise it
 * falls back to the rounded `wacc_base` (approximate).
 *
 * Scenario rates use the same deltas as the engine: bear +1.5 pp, bull
 * −1.0 pp, each re-floored.
 *
 * ── Net debt ────────────────────────────────────────────────────────────
 * Rows written since the 2026-10 accuracy review carry `net_debt` = −cash
 * and `net_debt_subtracted: true`: debt is not subtracted (levered FCF at
 * cost of equity already pays for it) but cash and short-term investments
 * are added. `ttm_fcf` is free cash flow after stock-based compensation.
 * Rows from the earlier fix carry `net_debt: 0` / `net_debt_subtracted:
 * false`; `balanceSheetAdjusted` tells the UI whether to draw the step. The terminal value is capped
 * at 25× final-year FCF exactly as in dcf.ts::dcfValuation.
 */

import {
  dcfValuation,
  discountRate,
  growthForYear,
  MIN_DISCOUNT_RATE,
  MIN_SPREAD,
} from "./methods/dcf";
import { round2 } from "./math";

const PROJECTION_YEARS = 10;
/** Rows stored before `early_years` existed held the early rate 5 years. */
const LEGACY_EARLY_YEARS = 5;
const DEFAULT_TERMINAL_GROWTH = 0.025;

/** One projected year in the 10-year explicit forecast. */
export interface DcfYearRow {
  year: number;
  /** Growth rate applied to reach this year's FCF (decimal, e.g. 0.4). */
  growth: number;
  /** Projected free cash flow for the year (absolute dollars). */
  fcf: number;
  /** 1 / (1 + wacc)^year. */
  discountFactor: number;
  /** fcf × discountFactor. */
  presentValue: number;
}

/** A bear/base/bull run — one column of the scenario table. */
export interface DcfScenario {
  label: "Low (bear)" | "Mid (base)" | "High (bull)";
  /** Early-years (Y1-5) growth rate for this scenario (decimal). */
  growth: number;
  /** Discount rate for this scenario (decimal). */
  wacc: number;
  /** PV of the 10 explicit years. */
  pvFlows: number;
  /** PV of the terminal (Gordon) value. */
  pvTerminal: number;
  /** pvTerminal / (pvFlows + pvTerminal) × 100. */
  terminalPct: number;
  /** Intrinsic per-share value, or null if the scenario is unsolvable. */
  perShare: number | null;
}

/** Full reconstruction of the base case plus the three scenario columns. */
export interface DcfProjection {
  // ── shared inputs (echoed for the UI) ──
  ttmFcf: number;
  shares: number;
  netDebt: number;
  /** −netDebt: positive when the company holds net cash. */
  netCash: number;
  terminalGrowth: number;

  // ── base case (growth_base + wacc_base) ──
  growth: number;
  wacc: number;
  rows: DcfYearRow[];
  pvOfFlows: number;
  /** Undiscounted terminal (Gordon) value. */
  terminalValue: number;
  pvTerminal: number;
  /** pvTerminal / enterpriseValue × 100. */
  terminalPct: number;
  enterpriseValue: number;
  equityValue: number;
  /** Base-case intrinsic per-share value (matches stored fair_mid). */
  perShare: number | null;
  /** True when the base-case terminal value hit the 25× FCF cap. */
  terminalCapped: boolean;
  /**
   * False when the model did not subtract balance-sheet net debt (rows
   * computed since the 2026-10 fix). Older rows subtract `netDebt`.
   */
  balanceSheetAdjusted: boolean;
  /** Balance-sheet net debt for display, even when not subtracted. */
  balanceSheetNetDebt: number | null;
  /**
   * Gross cash and short-term investments added to equity (rows since the 2026-10 accuracy review, which store it
   * as `cash_added` and a negative `net_debt`). Null on older rows: the UI then shows the net-debt step.
   */
  cashAdded: number | null;

  // ── the three columns ──
  scenarios: DcfScenario[];
}

function num(v: unknown): number | null {
  if (v == null) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

interface ScenarioMath {
  rows: DcfYearRow[];
  pvOfFlows: number;
  terminalValue: number;
  pvTerminal: number;
  terminalPct: number;
  enterpriseValue: number;
  equityValue: number;
  perShare: number | null;
  terminalCapped: boolean;
}

/**
 * Run one scenario. Mirrors dcfPerShare's loop so the per-share figure it
 * exposes on `perShare` matches the stored estimate exactly; the per-share
 * itself is delegated to dcfPerShare to guarantee that.
 */
function runScenario(
  fcf0: number,
  growthEarly: number,
  wacc: number,
  tg: number,
  netDebt: number,
  shares: number,
  earlyYears: number,
): ScenarioMath {
  const rows: DcfYearRow[] = [];
  let fcf = fcf0;
  let pvOfFlows = 0;
  for (let n = 1; n <= PROJECTION_YEARS; n++) {
    const g = growthForYear(n, growthEarly, tg, earlyYears);
    fcf = fcf * (1 + g);
    const discountFactor = 1 / Math.pow(1 + wacc, n);
    const presentValue = fcf * discountFactor;
    pvOfFlows += presentValue;
    rows.push({
      year: n,
      growth: g,
      fcf: Math.round(fcf),
      discountFactor: Math.round(discountFactor * 1e6) / 1e6,
      presentValue: Math.round(presentValue),
    });
  }

  // Delegate terminal value + the headline per-share to the production
  // function so this view can never drift from the stored fair value.
  const v = dcfValuation({
    fcf0,
    growthEarly,
    waccRate: wacc,
    netDebt,
    shares,
    terminalGrowth: tg,
    earlyYears,
  });
  const terminalValue = v?.terminalValue ?? 0;
  const pvTerminal = v?.pvTerminal ?? 0;
  const enterpriseValue = pvOfFlows + pvTerminal;
  const equityValue = enterpriseValue - netDebt;
  const terminalPct =
    enterpriseValue > 0 ? (pvTerminal / enterpriseValue) * 100 : 0;
  const perShare = v?.perShare ?? null;

  return {
    rows,
    pvOfFlows: Math.round(pvOfFlows),
    terminalValue: Math.round(terminalValue),
    pvTerminal: Math.round(pvTerminal),
    terminalPct: Math.round(terminalPct * 10) / 10,
    enterpriseValue: Math.round(enterpriseValue),
    equityValue: Math.round(equityValue),
    perShare: perShare == null ? null : round2(perShare),
    terminalCapped: v?.terminalCapped ?? false,
  };
}

/**
 * Reconstruct the DCF working from a stored `dcf_forward` inputs object.
 * Returns null when a required input is missing or non-positive.
 */
export function projectDcf(
  inputs: Record<string, unknown>,
  opts: { riskFreeRate?: number | null; equityRiskPremium?: number } = {},
): DcfProjection | null {
  const fcf0 = num(inputs.ttm_fcf);
  const shares = num(inputs.shares);
  const growthBase = num(inputs.growth_base);

  // Required: without these the projection is meaningless.
  if (fcf0 == null || fcf0 <= 0) return null;
  if (shares == null || shares <= 0) return null;
  if (growthBase == null) return null;

  const tg = num(inputs.terminal_growth) ?? DEFAULT_TERMINAL_GROWTH;

  // Recompute the UNROUNDED base rate with the engine's own function so the
  // projection reproduces the stored fair value (the stored `wacc_base` is
  // rounded). Fall back to the rounded `wacc_base` when rf is missing.
  // (opts.equityRiskPremium is accepted for API compatibility; the engine's
  // 5 % ERP is always used.)
  const beta = num(inputs.beta);
  const rf = opts.riskFreeRate ?? null;
  const recompute = rf != null;
  let waccBase: number | null;
  const floor = Math.max(MIN_DISCOUNT_RATE, tg + MIN_SPREAD);
  if (recompute) {
    waccBase = discountRate(rf, beta, 0, tg);
  } else {
    const stored = num(inputs.wacc_base);
    // Rows from before the floor existed may hold a lower rate; apply the
    // engine's floor so the projection matches what it computes today.
    waccBase = stored == null || stored <= 0 ? null : Math.max(stored, floor);
  }
  if (waccBase == null || waccBase <= 0) return null;
  if (waccBase - tg < MIN_SPREAD - 1e-9) return null; // engine refuses this too

  const netDebt = num(inputs.net_debt) ?? 0;
  const earlyYears = num(inputs.early_years) ?? LEGACY_EARLY_YEARS;
  const growthBear = num(inputs.growth_bear) ?? growthBase;
  const growthBull = num(inputs.growth_bull) ?? growthBase;

  // Scenario WACCs — recomputed from wacc_base exactly as the compute engine
  // does (dcf.ts wacc() deltas + the terminal-growth floor).
  const waccBear = recompute ? discountRate(rf, beta, 0.015, tg) : Math.max(waccBase + 0.015, floor);
  const waccBull = recompute ? discountRate(rf, beta, -0.01, tg) : Math.max(waccBase - 0.01, floor);

  const base = runScenario(fcf0, growthBase, waccBase, tg, netDebt, shares, earlyYears);

  const scenarios: DcfScenario[] = [
    (() => {
      const s = runScenario(fcf0, growthBear, waccBear, tg, netDebt, shares, earlyYears);
      return {
        label: "Low (bear)" as const,
        growth: growthBear,
        wacc: round2(waccBear * 1000) / 1000,
        pvFlows: s.pvOfFlows,
        pvTerminal: s.pvTerminal,
        terminalPct: s.terminalPct,
        perShare: s.perShare,
      };
    })(),
    {
      label: "Mid (base)" as const,
      growth: growthBase,
      wacc: waccBase,
      pvFlows: base.pvOfFlows,
      pvTerminal: base.pvTerminal,
      terminalPct: base.terminalPct,
      perShare: base.perShare,
    },
    (() => {
      const s = runScenario(fcf0, growthBull, waccBull, tg, netDebt, shares, earlyYears);
      return {
        label: "High (bull)" as const,
        growth: growthBull,
        wacc: Math.round(waccBull * 1000) / 1000,
        pvFlows: s.pvOfFlows,
        pvTerminal: s.pvTerminal,
        terminalPct: s.terminalPct,
        perShare: s.perShare,
      };
    })(),
  ];

  return {
    ttmFcf: fcf0,
    shares,
    netDebt,
    netCash: -netDebt,
    terminalGrowth: tg,
    growth: growthBase,
    wacc: waccBase,
    rows: base.rows,
    pvOfFlows: base.pvOfFlows,
    terminalValue: base.terminalValue,
    pvTerminal: base.pvTerminal,
    terminalPct: base.terminalPct,
    enterpriseValue: base.enterpriseValue,
    equityValue: base.equityValue,
    perShare: base.perShare,
    terminalCapped: base.terminalCapped,
    balanceSheetAdjusted: inputs.net_debt_subtracted !== false,
    balanceSheetNetDebt: num(inputs.balance_sheet_net_debt) ?? netDebt,
    cashAdded: num(inputs.cash_added),
    scenarios,
  };
}
