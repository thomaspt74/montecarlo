/**
 * Monte Carlo for the two-year outlook (operator, 2026-10-07). PURE.
 *
 * Price in two years = EPS in two years × the P/E the market pays then. Instead of three hand-built cases, draw
 * many two-year paths and read bear / base / bull off the distribution of prices:
 *
 *   EPS₁   = consensus EPS one year out × exp(ε₁)            ε₁ ~ N(0, EPS_ONE_YEAR_SIGMA)   — estimate error
 *   G      = consensus year-two growth + σ_g · z_g            clamped to −20 % … +80 %
 *   EPS₂   = EPS₁ × (1 + G)
 *   P/E₂   = base multiple × exp(σ_m · z_m)                   clamped to 5 … 150×
 *   corr(z_g, z_m) = GROWTH_MULTIPLE_CORRELATION                — faster growth tends to earn a higher multiple
 *   price  = EPS₂ × P/E₂
 *
 * The medians of every shock are zero, so the median path is "consensus EPS at the base multiple" — the old base
 * case — and the spread comes from how uncertain growth and the multiple are for this stock:
 *   σ_g so that the 10th / 90th percentile of growth match the old bear / bull growth (half the rate's size, at
 *       least 5 points, or the spread of past revenue growth);
 *   σ_m from the multiple range the old cases used (bear … bull multiple = the 25th … 75th percentile of the
 *       stock's own 5-year P/E, or of its peers), read as an interquartile range; kept within 8 % … 40 %.
 *
 * Bear / Base / Bull are the 10th / 50th / 90th percentile prices. Each one's growth and P/E are those of the
 * paths around that percentile, so EPS × P/E = price on every row. Seeded, so the same inputs give the same output.
 */

import { gaussian, mulberry32 } from "@/lib/monte-carlo/simulate";

export const OUTLOOK_PATHS = 20_000;
export const OUTLOOK_SEED = 20261007;
/** One-year-ahead consensus EPS error (log scale): typical absolute miss of a year-ahead estimate is ~8–12 %. */
export const EPS_ONE_YEAR_SIGMA = 0.1;
/** Correlation between the growth draw and the multiple draw. */
export const GROWTH_MULTIPLE_CORRELATION = 0.3;
/** z of the 90th / 75th percentile of a normal. */
const Z90 = 1.2815515655446004;
const Z75 = 0.6744897501960817;
const MULT_SIGMA_MIN = 0.08;
const MULT_SIGMA_MAX = 0.4;
const HIST_BINS = 30;

export interface OutlookSimInput {
  /** Consensus EPS one year from today, on the GAAP basis of the multiples. > 0. */
  eps1: number;
  /** Consensus year-two growth (fraction). */
  growth: number;
  /** Std-dev of year-two growth (fraction). */
  growthSigma: number;
  /** Median multiple in two years. */
  baseMultiple: number;
  /** Std-dev of ln(multiple). */
  multipleSigma: number;
  growthFloor: number;
  growthCeil: number;
  minMultiple: number;
  maxMultiple: number;
  currentPrice: number | null;
  paths?: number;
  seed?: number;
}

export interface SimulatedCase {
  price: number;
  /** Typical path at this percentile: growth (fraction), EPS in two years, P/E. EPS × P/E = price. */
  growth: number;
  eps2y: number;
  multiple: number;
}

export interface OutlookSimulation {
  method: "monte_carlo";
  paths: number;
  seed: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
  /** Share of paths ending below today's price (0–1). Null without a price. */
  probLoss: number | null;
  /** Share of paths returning at least 10 % a year (0–1). Null without a price. */
  probTenPctYear: number | null;
  epsSigma: number;
  growthSigmaPct: number;
  multipleSigma: number;
  correlation: number;
  /** Share of the variance of ln(price) that comes from the multiple (0–1). */
  multipleShareOfVariance: number;
  bins: { lo: number; hi: number; count: number }[];
  bear: SimulatedCase;
  base: SimulatedCase;
  bull: SimulatedCase;
}

/** σ of year-two growth so its 10th / 90th percentile land on the old bear / bull growth. */
export function growthSigmaFor(g: number, revenueSpreadPct: number): number {
  const spread = Math.max(Math.abs(g) * 0.5, 0.05, (Number.isFinite(revenueSpreadPct) ? revenueSpreadPct : 0) / 100);
  return spread / Z90;
}

/** σ of ln(multiple) from a low / high multiple read as the 25th / 75th percentile (an interquartile range). */
export function multipleSigmaFor(lowMultiple: number, highMultiple: number): number {
  if (!(lowMultiple > 0) || !(highMultiple > 0) || highMultiple <= lowMultiple) return MULT_SIGMA_MIN;
  return clamp(Math.log(highMultiple / lowMultiple) / (2 * Z75), MULT_SIGMA_MIN, MULT_SIGMA_MAX);
}

export function simulateOutlook(input: OutlookSimInput): OutlookSimulation {
  const n = Math.max(1000, input.paths ?? OUTLOOK_PATHS);
  const seed = input.seed ?? OUTLOOK_SEED;
  const rand = mulberry32(seed);
  const rho = GROWTH_MULTIPLE_CORRELATION;
  const rhoC = Math.sqrt(1 - rho * rho);
  const lnBase = Math.log(input.baseMultiple);

  const price = new Float64Array(n);
  const growth = new Float64Array(n);
  const mult = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const e1 = gaussian(rand) * EPS_ONE_YEAR_SIGMA;
    const zg = gaussian(rand);
    const zm = rho * zg + rhoC * gaussian(rand);
    const g = clamp(input.growth + input.growthSigma * zg, input.growthFloor, input.growthCeil);
    const m = clamp(Math.exp(lnBase + input.multipleSigma * zm), input.minMultiple, input.maxMultiple);
    const eps2 = input.eps1 * Math.exp(e1) * (1 + g);
    growth[i] = g;
    mult[i] = m;
    price[i] = eps2 * m;
  }

  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => price[a]! - price[b]!);
  const at = (p: number) => price[order[Math.min(n - 1, Math.max(0, Math.round(p * (n - 1))))]!]!;
  /** Typical path at a percentile: median growth and multiple of the 2 % of paths around it. */
  const caseAt = (p: number): SimulatedCase => {
    const mid = Math.round(p * (n - 1));
    const half = Math.max(5, Math.round(n * 0.01));
    const lo = Math.max(0, mid - half);
    const hi = Math.min(n - 1, mid + half);
    const gs: number[] = [];
    const ms: number[] = [];
    for (let k = lo; k <= hi; k++) {
      gs.push(growth[order[k]!]!);
      ms.push(mult[order[k]!]!);
    }
    const px = at(p);
    const m = median(ms);
    return { price: round2(px), growth: median(gs), eps2y: round2(px / m), multiple: round1(m) };
  };

  const cur = input.currentPrice != null && input.currentPrice > 0 ? input.currentPrice : null;
  let below = 0;
  let tenPct = 0;
  if (cur != null) {
    const hurdle = cur * 1.1 * 1.1;
    for (let i = 0; i < n; i++) {
      if (price[i]! < cur) below++;
      if (price[i]! >= hurdle) tenPct++;
    }
  }

  // Variance of ln(price) split between the EPS side and the multiple side (shares the covariance equally).
  const lnEpsVar = EPS_ONE_YEAR_SIGMA ** 2 + (input.growthSigma / Math.max(0.2, 1 + input.growth)) ** 2;
  const lnMVar = input.multipleSigma ** 2;
  const cov = rho * (input.growthSigma / Math.max(0.2, 1 + input.growth)) * input.multipleSigma;
  const total = lnEpsVar + lnMVar + 2 * cov;
  const multipleShareOfVariance = total > 0 ? clamp((lnMVar + cov) / total, 0, 1) : 0;

  return {
    method: "monte_carlo",
    paths: n,
    seed,
    p10: round2(at(0.1)),
    p25: round2(at(0.25)),
    p50: round2(at(0.5)),
    p75: round2(at(0.75)),
    p90: round2(at(0.9)),
    probLoss: cur != null ? round3(below / n) : null,
    probTenPctYear: cur != null ? round3(tenPct / n) : null,
    epsSigma: EPS_ONE_YEAR_SIGMA,
    growthSigmaPct: round1(input.growthSigma * 100),
    multipleSigma: round3(input.multipleSigma),
    correlation: rho,
    multipleShareOfVariance: round2(multipleShareOfVariance),
    bins: histogram(price, order, n),
    bear: caseAt(0.1),
    base: caseAt(0.5),
    bull: caseAt(0.9),
  };
}

function histogram(price: Float64Array, order: number[], n: number): { lo: number; hi: number; count: number }[] {
  const lo = price[order[Math.floor(0.01 * (n - 1))]!]!;
  const hi = price[order[Math.ceil(0.99 * (n - 1))]!]!;
  if (!(hi > lo)) return [{ lo: round2(lo), hi: round2(hi), count: n }];
  const w = (hi - lo) / HIST_BINS;
  const bins = Array.from({ length: HIST_BINS }, (_, i) => ({ lo: round2(lo + i * w), hi: round2(lo + (i + 1) * w), count: 0 }));
  for (let i = 0; i < n; i++) {
    const p = price[i]!;
    if (p < lo || p > hi) continue;
    bins[Math.min(HIST_BINS - 1, Math.floor((p - lo) / w))]!.count++;
  }
  return bins;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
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
function round3(v: number): number {
  return Math.round(v * 1000) / 1000 + 0;
}
