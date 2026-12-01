/**
 * Risk view: month-by-month price paths over the forecast horizon. PURE.
 *
 * Each path is a lognormal walk from today's price whose median ends on the
 * 2-year target (same centring as the range simulation), with the stock's
 * own annual volatility:
 *
 *   S_t = spot × exp(μ·t + σ·W_t),  μ = ln(target / spot) / years
 *
 * From the paths: the fan (percentile price each month), the chance of
 * ending below today / down 30 % / down 50 %, the chance of being down 30 %
 * at any month along the way, and the typical worst peak-to-trough drop.
 * Seeded, so the same inputs give the same output.
 */
import { percentile } from "@/lib/fair-value/math";
import { gaussian, mulberry32 } from "@/lib/monte-carlo/simulate";

export const RISK_PATHS = 5_000;
export const RISK_SEED = 20261130;
export const STEPS_PER_YEAR = 12;

export interface RiskInput {
  spot: number;
  target: number;
  /** Annual volatility as a fraction (0.40 = 40 %). */
  vol: number;
  years?: number;
  n?: number;
  seed?: number;
}

export interface FanPoint {
  /** Months from today (0 = today). */
  month: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

export interface RiskResult {
  paths: number;
  years: number;
  vol: number;
  fan: FanPoint[];
  /** Share of paths ending below today's price (0–1). */
  probBelowToday: number;
  /** Share of paths ending 30 % or more below today's price. */
  probDown30: number;
  /** Share of paths ending 50 % or more below today's price. */
  probDown50: number;
  /** Share of paths that are 30 % or more below today's price at some month-end along the way. */
  probEverDown30: number;
  /** Share of paths ending at or above the target. */
  probAtOrAboveTarget: number;
  /** Median of each path's largest peak-to-trough drop (0–1, month-end prices). */
  medianMaxDrawdown: number;
  /** One path in ten has a largest drop at least this deep (0–1). */
  severeMaxDrawdown: number;
}

const money = (n: number) => Math.round(n * 100) / 100;

export function simulateRisk(input: RiskInput): RiskResult {
  const { spot, target, vol } = input;
  const years = input.years ?? 2;
  const n = input.n ?? RISK_PATHS;
  if (!(spot > 0) || !(target > 0) || !(vol > 0) || !(years > 0) || n < 2) throw new Error("risk_bad_input");
  const steps = Math.round(years * STEPS_PER_YEAR);
  const dt = years / steps;
  const mu = Math.log(target / spot) / years;
  const rand = mulberry32(input.seed ?? RISK_SEED);

  const byStep: number[][] = Array.from({ length: steps + 1 }, () => new Array<number>(n));
  const drawdowns = new Array<number>(n);
  let below = 0, down30 = 0, down50 = 0, ever30 = 0, atTarget = 0;
  for (let i = 0; i < n; i++) {
    let logS = Math.log(spot);
    let peak = spot;
    let worst = 0;
    let touched30 = false;
    byStep[0]![i] = spot;
    for (let s = 1; s <= steps; s++) {
      logS += mu * dt + vol * Math.sqrt(dt) * gaussian(rand);
      const price = Math.exp(logS);
      byStep[s]![i] = price;
      if (price > peak) peak = price;
      const dd = 1 - price / peak;
      if (dd > worst) worst = dd;
      if (price <= spot * 0.7) touched30 = true;
    }
    const end = byStep[steps]![i]!;
    if (end < spot) below++;
    if (end <= spot * 0.7) down30++;
    if (end <= spot * 0.5) down50++;
    if (touched30) ever30++;
    if (end >= target) atTarget++;
    drawdowns[i] = worst;
  }

  const fan: FanPoint[] = byStep.map((prices, s) => ({
    month: Math.round((s * 12) / STEPS_PER_YEAR),
    p10: money(percentile(prices, 0.1) ?? spot),
    p25: money(percentile(prices, 0.25) ?? spot),
    p50: money(percentile(prices, 0.5) ?? spot),
    p75: money(percentile(prices, 0.75) ?? spot),
    p90: money(percentile(prices, 0.9) ?? spot),
  }));

  return {
    paths: n,
    years,
    vol,
    fan,
    probBelowToday: below / n,
    probDown30: down30 / n,
    probDown50: down50 / n,
    probEverDown30: ever30 / n,
    probAtOrAboveTarget: atTarget / n,
    medianMaxDrawdown: percentile(drawdowns, 0.5) ?? 0,
    severeMaxDrawdown: percentile(drawdowns, 0.9) ?? 0,
  };
}
