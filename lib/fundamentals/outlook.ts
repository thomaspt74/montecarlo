/**
 * Two-year price outlook from fundamentals (operator "GO", 2026-09-18).
 *
 * PURE. Price in two years ≈ earnings two years out × the multiple the
 * market pays then. Fundamentals forecast the first factor tolerably; the
 * second is where most of the error lives — so the output is a bear / base
 * / bull RANGE with the two factors separated and a sensitivity readout,
 * never a point. Descriptive only: what current consensus implies and how
 * fragile it is. Entry timing stays with the Level-Touch screen.
 *
 * Since 2026-10-07 the range is a Monte Carlo (outlook-simulation.ts): 20,000 two-year paths of EPS × P/E, and
 * bear / base / bull are the 10th / 50th / 90th percentile prices. The inputs below set the centre and the spread.
 * The base multiple starts from today's FORWARD P/E when the trailing P/E is distorted (more than 2× the forward
 * one, or no positive trailing earnings): SMTC 2026-10 had a trailing P/E of 128 from write-down and one-off years,
 * which held as the base multiple turned recovered earnings into a +58 %/yr "base case".
 * The P/E the base starts from is on the 3-month average price (anchorPrice) when the caller has it, so a short
 * drop or spike does not move the target with it.
 *
 * Inputs are things the fair-value engine already stores: next-FY
 * consensus EPS and growth, the stock's own 5-year P/E percentiles
 * (historical_pe_band), peer P/E percentiles (pe_vs_peers), the spread of
 * past revenue growth, and the analyst 12-month / 2-year targets.
 */

import { alignEpsBasis, EPS_BASIS_MISMATCH_FLAG, EPS_BASIS_RATIO_MIN, type EpsBasis } from "./eps-basis";
import { growthSigmaFor, multipleSigmaFor, simulateOutlook, type OutlookSimulation } from "./outlook-simulation";

export interface OutlookInput {
  currentPrice: number | null;
  /** Next-FY consensus EPS (≈ one year out). */
  forwardEps: number | null;
  /** Next FY vs current FY, %. */
  forwardEpsGrowthPct: number | null;
  /** Consensus multi-year EPS CAGR, %. Preferred over the one-year figure. */
  longTermGrowthPct: number | null;
  /** Trailing P/E, for a last-resort base multiple. */
  peTrailing: number | null;
  /** Own 5-year P/E percentiles (historical_pe_band inputs). */
  ownPe: { p25: number; p50: number; p75: number } | null;
  /** Peer P/E percentiles (pe_vs_peers inputs). */
  peerPe: { p25: number; p50: number; p75: number } | null;
  /** Same-quarter revenue YoY growth points, %, any order. Spread → bull growth. */
  revenueGrowthPoints: number[];
  analyst12m: { low: number | null; mean: number | null; high: number | null; count: number | null };
  analyst2y: { low: number | null; high: number | null } | null;
  /** GAAP (diluted) TTM EPS. With adjustedTtmEps, scales forward EPS onto the GAAP basis of the multiples. */
  gaapTtmEps?: number | null;
  /** Adjusted (non-GAAP) TTM EPS, same basis as consensus forward EPS. */
  adjustedTtmEps?: number | null;
  /**
   * Consensus EPS per fiscal year (end date + EPS, adjusted basis), from symbol_analyst_estimates.eps_by_fy.
   * When present, EPS one and two years out are read off these dates (2026-10 accuracy review) instead of
   * "next-FY EPS × (1 + growth)", which landed 2.2–3 years out depending on the fiscal calendar.
   */
  epsPath?: { date: string; eps: number | null }[] | null;
  /** Today (YYYY-MM-DD) for epsPath. Required with it. */
  asOf?: string | null;
  /**
   * Price the base multiple is anchored on: the 3-month (63-session) average close (operator 2026-10-07), so the
   * 2-year target does not follow every short-term move. peTrailing should be computed from the same price.
   * Returns are still measured from currentPrice. Absent → currentPrice.
   */
  anchorPrice?: number | null;
}

const YEAR_MS = 365.25 * 86_400_000;

/**
 * Consensus EPS at a date, read off the fiscal-year estimates: linear between the two fiscal years that bracket
 * it; before the first, between today's adjusted TTM EPS (when known) and the first; past the last, the last
 * year compounded at the last year-over-year rate (kept within −20 %…+30 %). Null when an estimate it needs is
 * not positive, or when it would extrapolate from a single year. PURE, exported for tests.
 */
export function epsAtDate(
  path: { date: string; eps: number | null }[],
  target: string,
  asOf: string,
  adjustedTtmEps: number | null | undefined,
): number | null {
  const pts = path
    .filter((p) => p.date && p.eps != null && Number.isFinite(p.eps))
    .map((p) => ({ t: Date.parse(p.date), eps: p.eps as number }))
    .filter((p) => Number.isFinite(p.t))
    .sort((a, b) => a.t - b.t);
  const T = Date.parse(target);
  if (!pts.length || !Number.isFinite(T)) return null;
  const lerp = (a: { t: number; eps: number }, b: { t: number; eps: number }) =>
    a.eps + (b.eps - a.eps) * ((T - a.t) / (b.t - a.t));
  if (T <= pts[0]!.t) {
    const now = Date.parse(asOf);
    if (adjustedTtmEps != null && adjustedTtmEps > 0 && Number.isFinite(now) && now < pts[0]!.t && T >= now) {
      const v = lerp({ t: now, eps: adjustedTtmEps }, pts[0]!);
      return v > 0 ? v : null;
    }
    return pts[0]!.eps > 0 ? pts[0]!.eps : null;
  }
  for (let i = 0; i + 1 < pts.length; i++) {
    if (T >= pts[i]!.t && T <= pts[i + 1]!.t) {
      const v = lerp(pts[i]!, pts[i + 1]!);
      return pts[i]!.eps > 0 && pts[i + 1]!.eps > 0 && v > 0 ? v : null;
    }
  }
  if (pts.length < 2) return null;
  const last = pts[pts.length - 1]!;
  const prev = pts[pts.length - 2]!;
  if (last.eps <= 0 || prev.eps <= 0) return null;
  const yrs = (last.t - prev.t) / YEAR_MS;
  const g = clamp(Math.pow(last.eps / prev.eps, 1 / Math.max(yrs, 0.5)) - 1, -0.2, 0.3);
  return last.eps * Math.pow(1 + g, (T - last.t) / YEAR_MS);
}

function addYears(ymd: string, years: number): string {
  const t = Date.parse(ymd);
  return new Date(t + years * YEAR_MS).toISOString().slice(0, 10);
}

export interface OutlookScenario {
  key: "bear" | "base" | "bull";
  label: string;
  growthPct: number;
  eps2y: number;
  multiple: number;
  price: number;
  /** Implied annualised return from the current price, %. Null without a price. */
  impliedCagrPct: number | null;
}

export interface TwoYearOutlook {
  ok: true;
  currentPrice: number | null;
  forwardEps: number;
  consensusGrowthPct: number;
  growthSource: "fiscal_years" | "long_term" | "next_fy" | "assumed_flat";
  growthSpreadPct: number;
  multipleSource: "own_history" | "peers" | "trailing_pe" | "default";
  /** Set when the own band was discarded as distorted (SMTC 2026-09-18: 202–254× from impairment years). */
  ownBandDiscarded: boolean;
  scenarios: OutlookScenario[];
  sensitivity: {
    /** $ change in the base 2-year price per 1 turn of P/E. */
    perPeTurn: number;
    /** $ change in the base 2-year price per +5 growth points. */
    perFiveGrowthPoints: number;
    /** Share of the bear→bull spread explained by the multiple (0–1). */
    multipleShareOfSpread: number | null;
  };
  analyst12m: OutlookInput["analyst12m"];
  analyst2y: OutlookInput["analyst2y"];
  assumptions: string[];
  /** Price ÷ next-year EPS today — the multiple the market pays right now. */
  forwardPeToday: number | null;
  /** Set when the base multiple is > 2× away from today's forward P/E: the base case is a re-rating bet, not a status quo. */
  caution: string | null;
  /**
   * "low" when the multiple is the 15/20/25× default (no P/E band, peers or
   * trailing P/E on file). Optional: rows stored before 2026-10 lack it.
   */
  confidence?: "normal" | "low";
  /** Plain-language data-quality flags (default multiple, EPS basis mismatch). */
  flags?: string[];
  /**
   * Which P/E today's base multiple starts from: the trailing P/E, or the forward P/E when the trailing one is
   * distorted (> 2× forward, or no positive trailing EPS). Absent on rows stored before 2026-10-07.
   */
  baseAnchor?: "trailing_pe" | "forward_pe" | "band_median" | "peer_median" | "default";
  /**
   * The multiples that set the simulation: base = the median P/E in two years; bear / bull = the 25th / 75th
   * percentile multiples whose range sets its spread. Absent on rows stored before 2026-10-07.
   */
  multiples?: { bear: number; base: number; bull: number };
  /** Monte Carlo behind bear / base / bull. Absent on rows stored before 2026-10-07 (three fixed cases then). */
  simulation?: Omit<OutlookSimulation, "bear" | "base" | "bull">;
  /** Consensus forward EPS as received, before basis alignment. */
  rawForwardEps?: number;
  epsBasis?: EpsBasis;
  epsBasisRatio?: number | null;
}

export interface OutlookUnavailable {
  ok: false;
  reason: string;
}

const MIN_MULT = 5;
const MAX_MULT = 150;
/** Own P/E history is unusable when its median sits this far above peers (or above MAX_MULT): depressed-earnings years, not a valuation. */
const DISTORTION_VS_PEERS = 3;
const GROWTH_FLOOR = -0.2;
const GROWTH_CEIL = 0.8;
const SPREAD_CAP_PCT = 20;
const SPREAD_DEFAULT_PCT = 10;
/** Trailing P/E above this multiple of the forward P/E is distorted (one-offs in the trailing year). Same 2× as the PEG row. */
const TRAILING_DISTORTION_VS_FORWARD = 2;

export function computeTwoYearOutlook(input: OutlookInput): TwoYearOutlook | OutlookUnavailable {
  // EPS one and two years from today off the fiscal-year estimates, when they are on file.
  let pathEps1: number | null = null;
  let pathEps2: number | null = null;
  if (input.epsPath && input.epsPath.length > 0 && input.asOf) {
    pathEps1 = epsAtDate(input.epsPath, addYears(input.asOf, 1), input.asOf, input.adjustedTtmEps);
    pathEps2 = epsAtDate(input.epsPath, addYears(input.asOf, 2), input.asOf, input.adjustedTtmEps);
  }
  const usePath = pathEps1 != null && pathEps2 != null && pathEps1 > 0 && pathEps2 > 0;
  const rawEps1 = usePath ? pathEps1 : input.forwardEps;
  if (rawEps1 == null || !Number.isFinite(rawEps1) || rawEps1 <= 0) {
    return { ok: false, reason: "no positive next-year consensus EPS on file — a P/E-based outlook needs one" };
  }
  // Forward EPS is adjusted; every multiple below is GAAP-based. Align when we can.
  const basis = alignEpsBasis({
    gaapTtmEps: input.gaapTtmEps,
    adjustedTtmEps: input.adjustedTtmEps,
    forwardEps: rawEps1,
  });
  const eps1 = basis.eps;
  const flags: string[] = [];
  if (basis.basis !== "aligned") flags.push(EPS_BASIS_MISMATCH_FLAG);
  if (
    input.gaapTtmEps != null && input.adjustedTtmEps != null && input.gaapTtmEps > 0 && input.adjustedTtmEps > 0 &&
    input.gaapTtmEps / input.adjustedTtmEps < EPS_BASIS_RATIO_MIN
  ) {
    flags.push("GAAP earnings are less than half of adjusted earnings (often a one-off write-down): the target may be understated until it rolls off");
  }

  // growth
  let growthSource: TwoYearOutlook["growthSource"];
  let gPct: number;
  if (usePath) {
    gPct = ((pathEps2 as number) / (pathEps1 as number) - 1) * 100;
    growthSource = "fiscal_years";
  } else if (input.longTermGrowthPct != null && Number.isFinite(input.longTermGrowthPct)) {
    gPct = input.longTermGrowthPct;
    growthSource = "long_term";
  } else if (input.forwardEpsGrowthPct != null && Number.isFinite(input.forwardEpsGrowthPct)) {
    gPct = input.forwardEpsGrowthPct;
    growthSource = "next_fy";
  } else {
    gPct = 0;
    growthSource = "assumed_flat";
  }
  const g = clamp(gPct / 100, GROWTH_FLOOR, GROWTH_CEIL);
  const spreadPct = growthSpread(input.revenueGrowthPoints);

  // multiples
  let base: number, bear: number, bull: number;
  let multipleSource: TwoYearOutlook["multipleSource"];
  // Own history is discarded when it cannot be a valuation: a median more
  // than 3× the peer median (or above MAX_MULT) is earnings depressed by
  // write-downs or a turnaround, not a multiple the market will pay again.
  const ownDistorted =
    !!input.ownPe &&
    (input.ownPe.p50 > MAX_MULT || (!!input.peerPe && input.ownPe.p50 > DISTORTION_VS_PEERS * input.peerPe.p50));
  const ownPe = input.ownPe && !ownDistorted ? input.ownPe : null;
  // Today's multiple: the trailing P/E, unless it is distorted — no positive trailing EPS, or more than 2× the
  // forward P/E (one-off losses or write-downs in the trailing year) — then the forward P/E (2026-10-07, SMTC).
  const anchorPx =
    input.anchorPrice != null && input.anchorPrice > 0 ? input.anchorPrice : input.currentPrice != null && input.currentPrice > 0 ? input.currentPrice : null;
  const anchored3m = input.anchorPrice != null && input.anchorPrice > 0;
  const fwdPe = anchorPx != null ? anchorPx / eps1 : null;
  const trailing = input.peTrailing != null && input.peTrailing > 0 ? input.peTrailing : null;
  const trailingDistorted = trailing != null && fwdPe != null && trailing > TRAILING_DISTORTION_VS_FORWARD * fwdPe;
  const pe = trailing != null && !trailingDistorted ? trailing : fwdPe;
  let baseAnchor: NonNullable<TwoYearOutlook["baseAnchor"]> =
    pe == null ? "band_median" : pe === trailing ? "trailing_pe" : "forward_pe";
  if (ownPe) {
    // Base = what the market pays TODAY, kept inside the historical band
    // (NVDA 2026-09-18: 5-year median 51× vs 28× today — the median alone
    // would triple the outlook). Bear/bull = the band's 25th/75th.
    base = pe != null ? clamp(pe, ownPe.p25, ownPe.p75) : ownPe.p50;
    bear = ownPe.p25;
    bull = ownPe.p75;
    multipleSource = "own_history";
    // A stock whose whole band sits above its peers gets the peer median as
    // its bear case: history is not a floor when the premium is the bet.
    if (input.peerPe && ownPe.p25 > input.peerPe.p75) bear = Math.min(bear, input.peerPe.p50);
  } else if (input.peerPe) {
    base = input.peerPe.p50;
    bear = input.peerPe.p25;
    bull = input.peerPe.p75;
    multipleSource = "peers";
    baseAnchor = "peer_median";
  } else if (pe != null) {
    // Last resort: today's P/E (trailing, or forward when the trailing one is distorted) squeezed into an
    // 8–40× band, ±25 %.
    base = clamp(pe, 8, 40);
    bear = base * 0.75;
    bull = base * 1.25;
    multipleSource = "trailing_pe";
  } else {
    base = 20;
    bear = 15;
    bull = 25;
    multipleSource = "default";
    baseAnchor = "default";
  }
  bear = clamp(Math.min(bear, base), MIN_MULT, MAX_MULT);
  base = clamp(base, MIN_MULT, MAX_MULT);
  bull = clamp(Math.max(bull, base), MIN_MULT, MAX_MULT);

  // Monte Carlo around the centre (consensus EPS at the base multiple): bear / base / bull = P10 / P50 / P90.
  const growthSigma = growthSigmaFor(g, spreadPct);
  const multipleSigma = multipleSigmaFor(bear, bull);
  const sim = simulateOutlook({
    eps1,
    growth: g,
    growthSigma,
    baseMultiple: base,
    multipleSigma,
    growthFloor: GROWTH_FLOOR,
    growthCeil: GROWTH_CEIL,
    minMultiple: MIN_MULT,
    maxMultiple: MAX_MULT,
    currentPrice: input.currentPrice,
  });
  const fromSim = (key: OutlookScenario["key"], label: string, c: typeof sim.base): OutlookScenario => ({
    key,
    label,
    growthPct: round1(c.growth * 100),
    eps2y: c.eps2y,
    multiple: c.multiple,
    price: c.price,
    impliedCagrPct: impliedCagr(input.currentPrice, c.price),
  });
  const scenarios = [fromSim("bear", "Bear", sim.bear), fromSim("base", "Base", sim.base), fromSim("bull", "Bull", sim.bull)];

  const epsBase = eps1 * (1 + g);
  const perPeTurn = round2(epsBase);
  const perFiveGrowthPoints = round2(eps1 * 0.05 * base);
  const multipleShareOfSpread = sim.multipleShareOfVariance;
  const { bear: _b, base: _m, bull: _u, ...simulation } = sim;
  void _b; void _m; void _u;
  const pctTxt = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)} %`);

  const assumptions = [
    growthSource === "fiscal_years"
      ? `Consensus EPS one year from today is $${eps1.toFixed(2)} and two years from today grows ${round1(g * 100)} % on that, both read off the fiscal-year estimates by date (so the target is two years out whatever the company's fiscal calendar).`
      : `Next-year consensus EPS $${eps1.toFixed(2)} is the starting point; year two compounds it at ${
          growthSource === "long_term" ? "the consensus long-term growth rate" : growthSource === "next_fy" ? "the next-FY growth rate (no long-term consensus on file)" : "0 % (no consensus growth on file)"
        } of ${round1(g * 100)} %.`,
    `Monte Carlo, ${sim.paths.toLocaleString("en-US")} two-year paths: EPS one year out within ±${Math.round(sim.epsSigma * 100)} % of consensus (one standard deviation), year-two growth ${round1(g * 100)} % ± ${sim.growthSigmaPct} points, the P/E in two years ±${Math.round(sim.multipleSigma * 100)} % around ${round1(base)}×, growth and P/E moving together (correlation ${sim.correlation}). Bear / Base / Bull are the 10th / 50th / 90th percentile prices; each row's growth and P/E are those of the typical path there.`,
    ...(input.currentPrice != null
      ? [`${pctTxt(sim.probLoss)} of paths end below today's price; ${pctTxt(sim.probTenPctYear)} return at least 10 % a year.`]
      : []),
    ...(basis.basis === "aligned"
      ? [`Forward EPS $${rawEps1.toFixed(2)} (adjusted) scaled by GAAP/adjusted TTM ${basis.ratio!.toFixed(2)} to $${eps1.toFixed(2)} so it matches the GAAP-based multiples.`]
      : []),
    `Multiples come from ${
      multipleSource === "own_history"
        ? `the stock's own 5-year P/E band: base = the ${baseAnchor === "forward_pe" ? "forward" : "trailing"} P/E${anchored3m ? " on the 3-month average price" : " today"} held inside the band, the spread from its 25th / 75th percentile`
        : multipleSource === "peers"
          ? `peer P/E percentiles${ownDistorted ? " — the stock's own P/E history is discarded as distorted (earnings depressed by write-downs or a turnaround)" : " (no own history yet)"}`
          : multipleSource === "trailing_pe"
            ? `the ${baseAnchor === "forward_pe" ? "forward" : "trailing"} P/E${anchored3m ? " on the 3-month average price" : " today"} squeezed into an 8–40× band (${round1(base)}×), ±25 % — no usable history or peers${ownDistorted ? "; the stock's own P/E history is discarded as distorted" : ""}`
            : "a default 15 / 20 / 25× — no P/E band, peers, trailing P/E or price on file, so the multiple is a placeholder and confidence is low"
    }.`,
    ...(trailingDistorted
      ? [`Today's trailing P/E (${round1(trailing!)}×) is more than twice the forward P/E (${round1(fwdPe!)}×) — one-off losses, write-downs or gains in the trailing year — so the base multiple starts from the forward P/E.`]
      : []),
    "Descriptive arithmetic on current consensus, not a validated forecast: estimates get revised and multiples move.",
  ];

  const forwardPeToday = input.currentPrice != null && input.currentPrice > 0 ? round1(input.currentPrice / eps1) : null;
  let caution: string | null = null;
  if (forwardPeToday != null && forwardPeToday > 0) {
    if (base > 2 * forwardPeToday) {
      caution = `Today the market pays ${forwardPeToday.toFixed(0)}× next-year earnings; the base case assumes ${round1(base).toFixed(0)}×. That is a re-rating UP bet, or the EPS estimates are too high — treat the base as an upper bound.`;
    } else if (forwardPeToday > 2 * base) {
      caution = `Today the market pays ${forwardPeToday.toFixed(0)}× next-year earnings; the base case assumes ${round1(base).toFixed(0)}×. That is a compression bet — the market currently prices far more growth than consensus EPS shows.`;
    }
  }

  let confidence: "normal" | "low" = "normal";
  if (multipleSource === "default") {
    confidence = "low";
    flags.push("multiple is the 20× default (no P/E band, peers, trailing P/E or price on file)");
  }

  return {
    ok: true,
    currentPrice: input.currentPrice,
    forwardEps: round2(eps1),
    consensusGrowthPct: round1(g * 100),
    growthSource,
    growthSpreadPct: round1(spreadPct),
    multipleSource,
    ownBandDiscarded: ownDistorted,
    scenarios,
    sensitivity: { perPeTurn, perFiveGrowthPoints, multipleShareOfSpread },
    analyst12m: input.analyst12m,
    analyst2y: input.analyst2y,
    assumptions,
    forwardPeToday,
    caution,
    confidence,
    flags,
    rawForwardEps: round2(rawEps1),
    epsBasis: basis.basis,
    epsBasisRatio: basis.ratio != null ? round2(basis.ratio) : null,
    baseAnchor,
    multiples: { bear: round1(bear), base: round1(base), bull: round1(bull) },
    simulation,
  };
}

/** Minimum gap between base growth and bear / bull growth, as a fraction. */
const MIN_SCENARIO_SPREAD = 0.05;

/**
 * Bear / bull growth around base growth g (fractions). Before 2026-10-07 these were the bear / bull cases; the
 * Monte Carlo now sets its growth spread so the 10th / 90th percentile match them (growthSigmaFor). Bear ≤ base ≤ bull for
 * every g, including negative g (the old `g / 2` made bear BETTER than base
 * when g < 0). Spread = max(|g| × 0.5, 5 points); bull uses the larger of
 * that and the historical revenue-growth spread.
 */
export function scenarioGrowth(g: number, revenueSpreadPct: number): { gBear: number; gBull: number } {
  const spread = Math.max(Math.abs(g) * 0.5, MIN_SCENARIO_SPREAD);
  const bullSpread = Math.max(spread, (Number.isFinite(revenueSpreadPct) ? revenueSpreadPct : 0) / 100);
  const gBear = Math.min(g, Math.max(g - spread, GROWTH_FLOOR));
  const gBull = Math.max(g, clamp(g + bullSpread, GROWTH_FLOOR, GROWTH_CEIL));
  return { gBear, gBull };
}

/** Standard deviation of the growth points in pct-points, capped; default when too few. */
export function growthSpread(points: number[]): number {
  const xs = points.filter((v) => Number.isFinite(v));
  if (xs.length < 4) return SPREAD_DEFAULT_PCT;
  const mean = xs.reduce((s, v) => s + v, 0) / xs.length;
  const varr = xs.reduce((s, v) => s + (v - mean) ** 2, 0) / (xs.length - 1);
  return Math.min(SPREAD_CAP_PCT, Math.sqrt(varr));
}

export function impliedCagr(current: number | null, future: number): number | null {
  if (current == null || current <= 0 || future <= 0) return null;
  return round1((Math.pow(future / current, 1 / 2) - 1) * 100);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
function round1(v: number): number {
  return Math.round(v * 10) / 10 + 0;
}
function round2(v: number): number {
  return Math.round(v * 100) / 100 + 0;
}
