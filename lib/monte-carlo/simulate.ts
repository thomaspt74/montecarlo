import { percentile } from "@/lib/fair-value/math";
import { HORIZON_YEARS } from "@/lib/forward-paths/policy";

export const DEFAULT_VOL = 0.4;
export const DEFAULT_YEARS = HORIZON_YEARS;
export const DEFAULT_N = 20_000;
export const DEFAULT_BINS = 40;

export type MonteCarloBin = { lo: number; hi: number; count: number };

export interface MonteCarloInput {
  /** Today's spot. Used for implied CAGR; the distribution is centered on target. */
  spot: number;
  /** P50. Same number as the consensus 2-year PERT target. */
  target: number;
  /** Annualized volatility as a fraction (0.40 = 40%). */
  vol: number;
  years?: number;
  n?: number;
  seed?: number;
  bins?: number;
}

export interface MonteCarloResult {
  spot: number;
  target: number;
  vol: number;
  years: number;
  n: number;
  seed: number;
  p10: number;
  p50: number;
  p90: number;
  impliedCagr: number | null;
  bins: MonteCarloBin[];
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussian(rand: () => number): number {
  const u = Math.max(rand(), 1e-12);
  const v = Math.max(rand(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function money(n: number): number {
  return Math.round(n * 100) / 100;
}

function histogram(prices: number[], binCount: number): MonteCarloBin[] {
  const lo = percentile(prices, 0.01);
  const hi = percentile(prices, 0.99);
  if (lo == null || hi == null || hi <= lo) {
    const mid = prices[0] ?? 0;
    return [{ lo: money(mid), hi: money(mid), count: prices.length }];
  }
  const width = (hi - lo) / binCount;
  const bins: MonteCarloBin[] = Array.from({ length: binCount }, (_, i) => ({
    lo: money(lo + i * width),
    hi: money(lo + (i + 1) * width),
    count: 0,
  }));
  for (const price of prices) {
    if (price < lo || price > hi) continue;
    const idx = Math.min(binCount - 1, Math.max(0, Math.floor((price - lo) / width)));
    bins[idx]!.count += 1;
  }
  return bins;
}

/**
 * Year-ahead lognormal prices centered so P50 equals `target`.
 * S_T = target × exp(vol × √years × Z), Z ~ N(0,1).
 */
export function simulateTerminalPrices(input: MonteCarloInput): MonteCarloResult {
  const spot = input.spot;
  const target = input.target;
  const vol = input.vol;
  const years = input.years ?? DEFAULT_YEARS;
  const n = input.n ?? DEFAULT_N;
  const seed = input.seed ?? 1;
  const binCount = input.bins ?? DEFAULT_BINS;
  if (!(spot > 0) || !(target > 0) || !(vol > 0) || !(years > 0) || n < 2) {
    throw new Error("monte_carlo_bad_input");
  }

  const rand = mulberry32(seed);
  const sigmaT = vol * Math.sqrt(years);
  const prices = new Array<number>(n);
  for (let i = 0; i < n; i += 1) {
    prices[i] = target * Math.exp(sigmaT * gaussian(rand));
  }

  const p10 = money(percentile(prices, 0.1) ?? target);
  const p50 = money(percentile(prices, 0.5) ?? target);
  const p90 = money(percentile(prices, 0.9) ?? target);
  const impliedCagr = spot > 0 ? (target / spot) ** (1 / years) - 1 : null;

  return {
    spot: money(spot),
    target: money(target),
    vol,
    years,
    n,
    seed,
    p10,
    p50,
    p90,
    impliedCagr,
    bins: histogram(prices, binCount),
  };
}

export function normalizeVol(raw: number | null | undefined): number | null {
  if (raw == null || !Number.isFinite(raw) || raw <= 0) return null;
  const frac = raw > 2 ? raw / 100 : raw;
  if (frac < 0.05 || frac > 2) return null;
  return frac;
}
