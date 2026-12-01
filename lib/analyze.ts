/**
 * From a Snapshot to every number on screen. PURE: runs in the browser.
 *
 *   fairValue()      ten valuation methods + the blended low / mid / high (worth today)
 *   defaultInputs()  the six forecast inputs as pulled (the editable panel)
 *   runForecast()    two-year outlook (Bear / Base / Bull), the 2-year target,
 *                    the range around it, and the risk view
 *
 * The calculations are OptionJournal's own modules, unchanged; this file
 * only assembles their inputs from the snapshot instead of from a database
 * (it mirrors lib/fair-value/compute.ts + inputs.ts and
 * lib/fundamentals/outlook-service.ts there).
 */
import { computeAggregate, type FairValueAggregate } from "@/lib/fair-value/aggregate";
import { isNum, round2 } from "@/lib/fair-value/math";
import { METHOD_REGISTRY } from "@/lib/fair-value/methods";
import {
  EXCLUDED_REASON_KEY,
  FAIR_VALUE_METHODS,
  type ComputeInputs,
  type FairValueRow,
} from "@/lib/fair-value/types";
import { computeTwoYearOutlook, epsAtDate, type OutlookUnavailable, type TwoYearOutlook } from "@/lib/fundamentals/outlook";
import { methodNotApplicable, sectorClass } from "@/lib/fundamentals/sector";
import { consensusQuote, type ConsensusQuote } from "@/lib/fundamentals/two-year-avg";
import { DEFAULT_VOL, normalizeVol, simulateTerminalPrices, type MonteCarloResult } from "@/lib/monte-carlo/simulate";

import { simulateRisk, type RiskResult } from "./risk";
import type { Snapshot } from "./snapshot";

// ─── Fair value ──────────────────────────────────────────────────────

export interface FairValueResult {
  rows: FairValueRow[];
  aggregate: FairValueAggregate;
  inputs: ComputeInputs;
}

/** Minimum peers with data before the peer methods are given them (same as OptionJournal). */
export const MIN_PEERS = 3;

export function toComputeInputs(s: Snapshot): ComputeInputs | null {
  const price = s.currentPrice;
  if (!isNum(price) || price <= 0) return null;
  const diluted = s.quarters[0]?.shares_diluted;
  const fromCap = isNum(s.live.market_cap) && s.live.market_cap > 0 ? s.live.market_cap / price : null;
  const useDiluted = isNum(diluted) && diluted > 0;
  return {
    symbol: s.symbol,
    quarters: s.quarters,
    live: s.live,
    analyst: s.analyst,
    priceHistory: s.priceHistory,
    currentPrice: price,
    riskFreeRate: s.riskFreeRate,
    peers: s.peers.length >= MIN_PEERS ? s.peers : [],
    peerSource: "fmp_peers",
    shares: useDiluted ? (diluted as number) : fromCap,
    sharesBasis: useDiluted ? "diluted" : "market_cap",
  };
}

/** The ten method rows. Same loop as OptionJournal's buildFairValueRows. */
export function buildFairValueRows(inputs: ComputeInputs): FairValueRow[] {
  const price = inputs.currentPrice;
  const cls = sectorClass(inputs.live?.sector, inputs.live?.industry, inputs.symbol);
  return FAIR_VALUE_METHODS.map((method) => {
    const notApplicable = methodNotApplicable(method, cls);
    let result;
    try {
      result = notApplicable
        ? { low: null, mid: null, high: null, confidence: "low" as const, inputs: { sector_class: cls }, notes: notApplicable }
        : METHOD_REGISTRY[method](inputs);
    } catch (err) {
      result = {
        low: null,
        mid: null,
        high: null,
        confidence: "low" as const,
        inputs: { error: err instanceof Error ? err.message : String(err) },
        notes: "Method computation failed.",
      };
    }
    return {
      symbol: inputs.symbol,
      method,
      fair_low: result.low,
      fair_mid: result.mid,
      fair_high: result.high,
      current_price: round2(price),
      discount_pct_to_mid: result.mid != null && price > 0 ? round2(((result.mid - price) / price) * 100) : null,
      confidence: result.confidence,
      inputs:
        result.mid == null
          ? { ...result.inputs, [EXCLUDED_REASON_KEY]: result.notes ?? "Method not applicable to this company." }
          : result.inputs,
      notes: result.notes,
    };
  });
}

export function fairValue(s: Snapshot): FairValueResult | null {
  if (s.unsupported) return null;
  const inputs = toComputeInputs(s);
  if (!inputs) return null;
  const rows = buildFairValueRows(inputs);
  const at = new Date(s.pulledAt);
  const aggregate = computeAggregate(
    rows.map((r) => ({ method: r.method, fair_low: r.fair_low, fair_mid: r.fair_mid, fair_high: r.fair_high, confidence: r.confidence, computed_at: at })),
    inputs.currentPrice,
    at,
  );
  return { rows, aggregate, inputs };
}

// ─── Forecast inputs ─────────────────────────────────────────────────

export interface PeRange {
  p25: number;
  p50: number;
  p75: number;
}

/** The inputs a person can change before pressing Calculate. */
export interface ForecastInputs {
  /** Consensus EPS one year from today (analyst-adjusted basis). */
  eps1: number | null;
  /** Consensus EPS two years from today. */
  eps2: number | null;
  /** The stock's own P/E over up to five years: low / typical / high. */
  ownPe: PeRange | null;
  /** Peer P/E: low / typical / high. */
  peerPe: PeRange | null;
  /** Three-month (63-session) average close. */
  anchorPrice: number | null;
}

/** Read-only facts shown next to the inputs. */
export interface InputFacts {
  currentPrice: number | null;
  /** eps2 / eps1 − 1, %. */
  growthPct: number | null;
  /** Year-over-year revenue growth of the last quarters, %, newest first. */
  revenueGrowthPoints: number[];
  /** Reported (GAAP) trailing-twelve-month EPS. */
  gaapTtmEps: number | null;
  adjustedTtmEps: number | null;
  peerCount: number;
  /** True when EPS came off the per-fiscal-year estimates (else next-year EPS and a growth rate). */
  fromFiscalYears: boolean;
}

const YEAR_MS = 365.25 * 86_400_000;
const addYears = (ymd: string, years: number) => new Date(Date.parse(ymd) + years * YEAR_MS).toISOString().slice(0, 10);

function pos(o: Record<string, unknown>, k: string): number | null {
  const v = o[k];
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

function range(o: Record<string, unknown> | undefined, keys: [string, string, string]): PeRange | null {
  if (!o) return null;
  const p25 = pos(o, keys[0]);
  const p50 = pos(o, keys[1]);
  const p75 = pos(o, keys[2]);
  return p25 != null && p50 != null && p75 != null ? { p25, p50, p75 } : null;
}

/** A method's stored inputs, only when the method itself produced a value (same rule as OptionJournal). */
function usedInputs(fair: FairValueResult | null, method: string): Record<string, unknown> | undefined {
  const row = fair?.rows.find((r) => r.method === method);
  return row && row.fair_mid != null ? row.inputs : undefined;
}

function pctChange(now: number | null | undefined, prev: number | null | undefined): number | null {
  if (now == null || prev == null || !Number.isFinite(now) || !Number.isFinite(prev) || prev <= 0) return null;
  return (now / prev - 1) * 100;
}

export function revenueGrowthPoints(s: Snapshot): number[] {
  const q = s.quarters;
  const out: number[] = [];
  for (let i = 0; i + 4 < q.length && i < 8; i++) {
    const v = pctChange(q[i]!.revenue, q[i + 4]!.revenue);
    if (v != null) out.push(v);
  }
  return out;
}

export function gaapTtmEps(s: Snapshot): number | null {
  const q = s.quarters;
  return q.length >= 4 && q.slice(0, 4).every((x) => x.eps_diluted != null)
    ? q.slice(0, 4).reduce((sum, x) => sum + (x.eps_diluted ?? 0), 0)
    : null;
}

/** Average of the last 63 closes; null with fewer than 40 (same rule as OptionJournal). */
export function threeMonthAverage(s: Snapshot): number | null {
  const last = s.priceHistory.slice(-63);
  if (last.length < 40) return null;
  return last.reduce((a, r) => a + r.close, 0) / last.length;
}

export function defaultInputs(s: Snapshot, fair: FairValueResult | null): ForecastInputs {
  let eps1: number | null = null;
  let eps2: number | null = null;
  if (s.epsByFy?.length) {
    eps1 = epsAtDate(s.epsByFy, addYears(s.asOf, 1), s.asOf, s.adjustedTtmEps);
    eps2 = epsAtDate(s.epsByFy, addYears(s.asOf, 2), s.asOf, s.adjustedTtmEps);
  }
  if (!(eps1 != null && eps2 != null && eps1 > 0 && eps2 > 0)) {
    // No usable fiscal-year path: next-year EPS grown at the consensus rate (the model's own fallback order).
    eps1 = s.analyst?.forward_eps ?? null;
    const g = s.analyst?.long_term_growth_pct ?? s.analyst?.forward_eps_growth_pct ?? 0;
    eps2 = eps1 != null && eps1 > 0 ? eps1 * (1 + Math.min(0.8, Math.max(-0.2, g / 100))) : null;
  }
  return {
    eps1: eps1 != null ? round4(eps1) : null,
    eps2: eps2 != null ? round4(eps2) : null,
    ownPe: range(usedInputs(fair, "historical_pe_band"), ["pe_p25", "pe_p50", "pe_p75"]),
    peerPe: range(usedInputs(fair, "pe_vs_peers"), ["peer_p25", "peer_p50", "peer_p75"]),
    anchorPrice: roundOrNull(threeMonthAverage(s)),
  };
}

export function inputFacts(s: Snapshot, inputs: ForecastInputs): InputFacts {
  const fy =
    !!s.epsByFy?.length &&
    epsAtDate(s.epsByFy, addYears(s.asOf, 1), s.asOf, s.adjustedTtmEps) != null &&
    epsAtDate(s.epsByFy, addYears(s.asOf, 2), s.asOf, s.adjustedTtmEps) != null;
  return {
    currentPrice: s.currentPrice,
    growthPct: inputs.eps1 != null && inputs.eps2 != null && inputs.eps1 > 0 ? (inputs.eps2 / inputs.eps1 - 1) * 100 : null,
    revenueGrowthPoints: revenueGrowthPoints(s),
    gaapTtmEps: gaapTtmEps(s),
    adjustedTtmEps: s.adjustedTtmEps,
    peerCount: s.peers.filter((p) => p.pe != null && p.pe > 0).length,
    fromFiscalYears: fy,
  };
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
const roundOrNull = (n: number | null) => (n == null ? null : round2(n));

export function sameInputs(a: ForecastInputs, b: ForecastInputs): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// ─── Forecast ────────────────────────────────────────────────────────

export type VolSource = "realized" | "default";

/** Annual realized volatility from the last 253 closes (same formula as OptionJournal); null with too few. */
export function realizedVol(s: Snapshot): number | null {
  const closes = s.priceHistory.slice(-253).map((p) => p.close).filter((c) => c > 0);
  if (closes.length < 21) return null;
  const logs: number[] = [];
  for (let i = 1; i < closes.length; i++) logs.push(Math.log(closes[i]! / closes[i - 1]!));
  const mean = logs.reduce((a, v) => a + v, 0) / logs.length;
  const variance = logs.reduce((a, v) => a + (v - mean) ** 2, 0) / (logs.length - 1);
  return normalizeVol(Math.sqrt(Math.max(variance, 0)) * Math.sqrt(252));
}

export interface Forecast {
  outlook: TwoYearOutlook | OutlookUnavailable;
  /** The 2-year target: (bear + 4 × base + bull) ÷ 6, with the plan price and scenario spread. Null without an outlook. */
  quote: ConsensusQuote | null;
  vol: number;
  volSource: VolSource;
  /** Range around the target from the stock's own volatility (P50 = target). */
  range: MonteCarloResult | null;
  risk: RiskResult | null;
  /** True when the inputs differ from what was pulled. */
  edited: boolean;
}

export function runForecast(s: Snapshot, fair: FairValueResult | null, inputs: ForecastInputs): Forecast {
  const pulled = defaultInputs(s, fair);
  const edited = !sameInputs(pulled, inputs);
  const rv = realizedVol(s);
  const vol = rv ?? DEFAULT_VOL;
  const volSource: VolSource = rv != null ? "realized" : "default";

  if (s.unsupported) {
    return { outlook: { ok: false, reason: s.unsupported }, quote: null, vol, volSource, range: null, risk: null, edited };
  }

  const epsEdited = inputs.eps1 !== pulled.eps1 || inputs.eps2 !== pulled.eps2;
  // Unedited EPS: hand the model the fiscal-year estimates exactly as OptionJournal does. Edited (or no fiscal-year
  // path): two points at exactly +1 and +2 years, which the model reads back as eps1 and eps2.
  const facts = inputFacts(s, inputs);
  const twoPoint =
    inputs.eps1 != null && inputs.eps2 != null && inputs.eps1 > 0 && inputs.eps2 > 0
      ? [
          { date: addYears(s.asOf, 1), eps: inputs.eps1 },
          { date: addYears(s.asOf, 2), eps: inputs.eps2 },
        ]
      : null;
  const epsPath = !epsEdited && facts.fromFiscalYears ? s.epsByFy : twoPoint;

  const ttm = gaapTtmEps(s);
  const price = s.currentPrice;
  const anchor = inputs.anchorPrice != null && inputs.anchorPrice > 0 ? inputs.anchorPrice : price;
  const a = s.analyst;
  const outlook = computeTwoYearOutlook({
    currentPrice: price,
    forwardEps: a?.forward_eps ?? null,
    forwardEpsGrowthPct: a?.forward_eps_growth_pct ?? null,
    longTermGrowthPct: a?.long_term_growth_pct ?? null,
    peTrailing: anchor != null && ttm != null && ttm > 0 ? anchor / ttm : null,
    ownPe: inputs.ownPe,
    peerPe: inputs.peerPe,
    revenueGrowthPoints: facts.revenueGrowthPoints,
    analyst12m: {
      low: a?.analyst_target_low ?? null,
      mean: a?.analyst_target_mean ?? null,
      high: a?.analyst_target_high ?? null,
      count: a?.analyst_count ?? null,
    },
    analyst2y: null,
    gaapTtmEps: ttm,
    adjustedTtmEps: s.adjustedTtmEps,
    epsPath,
    asOf: s.asOf,
    anchorPrice: inputs.anchorPrice,
  });
  if (!outlook.ok) return { outlook, quote: null, vol, volSource, range: null, risk: null, edited };

  const p = (k: "bear" | "base" | "bull") => outlook.scenarios.find((x) => x.key === k)?.price ?? null;
  const quote = consensusQuote({ bear: p("bear"), base: p("base"), bull: p("bull") }, { sigmaAnnual: rv });
  let range: MonteCarloResult | null = null;
  let risk: RiskResult | null = null;
  if (quote && price != null && price > 0) {
    range = simulateTerminalPrices({ spot: price, target: quote.target, vol });
    risk = simulateRisk({ spot: price, target: quote.target, vol });
  }
  return { outlook, quote, vol, volSource, range, risk, edited };
}
