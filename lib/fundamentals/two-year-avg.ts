/**
 * Two-year consensus quote.
 *
 * The stored target is the PERT value of the two-year outlook
 * (bull + 4*base + bear) / 6. The discounted (plan) price is T × (1 − d)
 * with a volatility-aware d = clamp(0.5 × σ_annual, 10 %, 40 %), falling
 * back to CONSENSUS_DISCOUNT (25 %) when no vol is known. The "scenario
 * spread" is target ± (bull − bear) / 6 — a PERT spread of the three
 * scenarios, NOT a statistical 1σ band (stored in the band_low/high columns).
 * Money is rounded to integer cents.
 */

export type CasePrices = {
  bull: number | null;
  base: number | null;
  bear: number | null;
};

export type TwoYearComponent = {
  set: "street" | "grid";
  case: "bull" | "base" | "bear";
  price: number;
};

/** Fallback haircut on the consensus target when no volatility is known. */
export const CONSENSUS_DISCOUNT = 0.25;

export const DISCOUNT_VOL_MULTIPLIER = 0.5;
export const DISCOUNT_MIN = 0.1;
export const DISCOUNT_MAX = 0.4;

/**
 * Volatility-aware plan-price discount: clamp(0.5 × σ_annual, 10 %, 40 %).
 * No usable σ → CONSENSUS_DISCOUNT.
 */
export function volAwareDiscount(sigmaAnnual: number | null | undefined): number {
  if (sigmaAnnual == null || !Number.isFinite(sigmaAnnual) || sigmaAnnual <= 0) return CONSENSUS_DISCOUNT;
  return Math.min(DISCOUNT_MAX, Math.max(DISCOUNT_MIN, DISCOUNT_VOL_MULTIPLIER * sigmaAnnual));
}

export type ConsensusQuote = {
  target: number;
  discountPrice: number;
  /** Discount rate applied (0.25 = 25 %). */
  discountRate: number;
  /** Low end of the scenario spread: T − (bull − bear) / 6. */
  bandLow: number;
  /** High end of the scenario spread: T + (bull − bear) / 6. */
  bandHigh: number;
};

export type TwoYearAvg = {
  price: number | null;
  discountPrice: number | null;
  /** Discount rate behind discountPrice; absent on legacy rows. */
  discountRate?: number | null;
  bandLow: number | null;
  bandHigh: number | null;
  n: number;
  bullAvg: number | null;
  bearAvg: number | null;
  components: TwoYearComponent[];
  error: "need_2_prices" | "no_paths" | null;
};

function finitePositive(n: number | null | undefined): n is number {
  return typeof n === "number" && Number.isFinite(n) && n > 0;
}

function meanCents(values: number[]): number | null {
  if (values.length === 0) return null;
  const cents = values.map((v) => Math.round(v * 100));
  const sum = cents.reduce((a, b) => a + b, 0);
  return Math.round(sum / cents.length) / 100;
}

/**
 * PERT expected value. Base is the mode (weight 4); bull and bear are the tails.
 * T = (bull + 4 * base + bear) / 6, rounded to the nearest cent.
 */
export function pertTarget(prices: CasePrices | null | undefined): number | null {
  if (!prices) return null;
  const { bull, base, bear } = prices;
  if (!finitePositive(bull) || !finitePositive(base) || !finitePositive(bear)) return null;
  const sum = Math.round(bull * 100) + 4 * Math.round(base * 100) + Math.round(bear * 100);
  return Math.round(sum / 6) / 100;
}

/**
 * Consensus quote from one bull/base/bear set.
 * Target is the PERT value. The scenario spread is target ± (bull − bear) / 6.
 * The discounted price is target × (1 − volAwareDiscount(sigmaAnnual)).
 */
export function consensusQuote(
  prices: CasePrices | null | undefined,
  opts?: { sigmaAnnual?: number | null },
): ConsensusQuote | null {
  const target = pertTarget(prices);
  if (target == null || !prices) return null;
  const { bull, bear } = prices;
  if (!finitePositive(bull) || !finitePositive(bear)) return null;
  const targetCents = Math.round(target * 100);
  const sigmaCents = Math.round((Math.round(bull * 100) - Math.round(bear * 100)) / 6);
  const discountRate = volAwareDiscount(opts?.sigmaAnnual);
  return {
    target,
    discountPrice: Math.round(targetCents * (1 - discountRate)) / 100,
    discountRate,
    bandLow: (targetCents - sigmaCents) / 100,
    bandHigh: (targetCents + sigmaCents) / 100,
  };
}

export function blendTwoYearPrices(sets: {
  street?: CasePrices | null;
  grid?: CasePrices | null;
}): TwoYearAvg {
  const empty: TwoYearAvg = {
    price: null,
    discountPrice: null,
    bandLow: null,
    bandHigh: null,
    n: 0,
    bullAvg: null,
    bearAvg: null,
    components: [],
    error: "no_paths",
  };
  if (sets.street == null && sets.grid == null) return empty;

  const components: TwoYearComponent[] = [];
  const push = (set: "street" | "grid", prices: CasePrices | null | undefined) => {
    if (!prices) return;
    for (const caseName of ["bull", "base", "bear"] as const) {
      const price = prices[caseName];
      if (finitePositive(price)) components.push({ set, case: caseName, price });
    }
  };
  push("street", sets.street);
  push("grid", sets.grid);

  if (components.length < 2) {
    return {
      price: null,
      discountPrice: null,
      bandLow: null,
      bandHigh: null,
      n: components.length,
      bullAvg: null,
      bearAvg: null,
      components,
      error: "need_2_prices",
    };
  }

  const bulls = components.filter((c) => c.case === "bull").map((c) => c.price);
  const bears = components.filter((c) => c.case === "bear").map((c) => c.price);
  return {
    price: meanCents(components.map((c) => c.price)),
    discountPrice: null,
    bandLow: null,
    bandHigh: null,
    n: components.length,
    bullAvg: meanCents(bulls),
    bearAvg: meanCents(bears),
    components,
    error: null,
  };
}

/**
 * PURE. Decide what a consensus write may do with the live pointer.
 * - The latest outlook attempt failed after the stored one → error, keep old T.
 * - No price → error, keep old T.
 * - Otherwise write T with the OUTLOOK's as-of.
 */
export function consensusWritePlan(
  blend: TwoYearAvg,
  meta: { at: string | null; failedReason: string | null },
): { kind: "write"; asOf: string | null } | { kind: "keep"; error: string } {
  if (meta.failedReason) return { kind: "keep", error: `outlook_failed: ${meta.failedReason}` };
  if (blend.error != null || blend.price == null) return { kind: "keep", error: blend.error ?? "no_paths" };
  return { kind: "write", asOf: meta.at };
}
