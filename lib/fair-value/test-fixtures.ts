/**
 * Test fixtures for the fair-value methods. Not a test file itself.
 */

import type {
  AnalystInputs,
  ComputeInputs,
  LiveFundamentals,
  PeerMetric,
  QuarterFundamentals,
} from "./types";

export function makeQuarter(
  period_end: string,
  overrides: Partial<QuarterFundamentals> = {},
): QuarterFundamentals {
  return {
    period_end,
    revenue: null,
    operating_income: null,
    net_income: null,
    eps_diluted: null,
    free_cash_flow: null,
    total_debt: null,
    total_equity: null,
    cash: null,
    depreciation_amortization: null,
    ...overrides,
  };
}

export function makeLive(overrides: Partial<LiveFundamentals> = {}): LiveFundamentals {
  return {
    market_cap: 100_000_000_000,
    sector: "Technology",
    industry: "Semiconductors",
    beta: 1.2,
    reported_currency: "USD",
    ...overrides,
  };
}

export function makeAnalyst(overrides: Partial<AnalystInputs> = {}): AnalystInputs {
  return {
    forward_eps: null,
    forward_revenue: null,
    forward_eps_growth_pct: null,
    forward_revenue_growth_pct: null,
    long_term_growth_pct: null,
    analyst_target_high: null,
    analyst_target_low: null,
    analyst_target_mean: null,
    analyst_count: null,
    ...overrides,
  };
}

export function makePeer(
  symbol: string,
  overrides: Partial<PeerMetric> = {},
): PeerMetric {
  return {
    symbol,
    market_cap: 50_000_000_000,
    pe: null,
    ps: null,
    pb: null,
    ev_ebitda: null,
    revenue_growth_pct: null,
    ...overrides,
  };
}

export function makeInputs(overrides: Partial<ComputeInputs> = {}): ComputeInputs {
  return {
    symbol: "TEST",
    quarters: [],
    live: makeLive(),
    analyst: makeAnalyst(),
    priceHistory: [],
    currentPrice: 100,
    riskFreeRate: 0.04,
    peers: [],
    shares: 1_000_000_000,
    ...overrides,
  };
}

/** Quarter end i quarters before 2026-06-30 (i = 0 → 2026-06-30, 1 → 2026-03-31, …): consecutive quarters. */
export function quarterEnd(i: number): string {
  return new Date(Date.UTC(2026, 6 - 3 * i, 0)).toISOString().slice(0, 10);
}
