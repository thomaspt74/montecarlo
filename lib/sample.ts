/**
 * Built-in sample company (symbol DEMO). Invented numbers, generated the
 * same way every time, so the tool can be tried and tested without a data
 * provider call. PURE.
 */
import { gaussian, mulberry32 } from "@/lib/monte-carlo/simulate";

import type { Snapshot, SnapshotQuarter } from "./snapshot";

export const SAMPLE_SYMBOL = "DEMO";
/** The sample is frozen at this date so it shows the same numbers every day. */
export const SAMPLE_AS_OF = new Date("2026-11-30T15:00:00Z");

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Last calendar quarter-end at least 40 days before `now`. */
function lastReportedQuarterEnd(now: Date): Date {
  const cutoff = new Date(now.getTime() - 40 * 86_400_000);
  const y = cutoff.getUTCFullYear();
  const ends = [new Date(Date.UTC(y - 1, 11, 31)), new Date(Date.UTC(y, 2, 31)), new Date(Date.UTC(y, 5, 30)), new Date(Date.UTC(y, 8, 30)), new Date(Date.UTC(y, 11, 31))];
  return ends.filter((e) => e <= cutoff).at(-1)!;
}

function quarterEndBefore(end: Date, quartersBack: number): Date {
  const m = end.getUTCMonth() - 3 * quartersBack;
  // day 0 of the following month = last day of the target month
  return new Date(Date.UTC(end.getUTCFullYear(), m + 1, 0));
}

export function sampleSnapshot(now: Date = SAMPLE_AS_OF): Snapshot {
  const shares = 350e6;
  const latestEnd = lastReportedQuarterEnd(now);
  const quarters: SnapshotQuarter[] = [];
  for (let i = 0; i < 16; i++) {
    // i = 0 newest. Revenue grows ~5 % a quarter (~22 % a year) with a mild seasonal wobble; margins widen slowly.
    const revenue = (2.24e9 / Math.pow(1.051, i)) * (1 + 0.025 * Math.sin(i * 1.3));
    const netMargin = 0.195 - 0.002 * i;
    const net = revenue * netMargin;
    const end = quarterEndBefore(latestEnd, i);
    quarters.push({
      period_end: iso(end),
      revenue: Math.round(revenue),
      gross_profit: Math.round(revenue * (0.598 - 0.003 * i)),
      operating_income: Math.round(revenue * (netMargin + 0.047)),
      net_income: Math.round(net),
      eps_diluted: Math.round((net / shares) * 100) / 100,
      free_cash_flow: Math.round(net * 0.92),
      operating_cash_flow: Math.round(net * 1.12),
      capex: Math.round(net * 0.2),
      total_debt: i < 2 ? 1.15e9 : 1.2e9,
      total_equity: Math.round(9.1e9 - 0.3e9 * i),
      cash: Math.round(2.62e9 - 0.17e9 * i),
      depreciation_amortization: Math.round(revenue * 0.027),
      shares_diluted: shares,
      stock_based_comp: Math.round(revenue * 0.018),
      filing_date: iso(new Date(end.getTime() + 35 * 86_400_000)),
      is_fiscal_year_end: end.getUTCMonth() === 11,
    });
  }

  // Five years of daily closes: price follows the earnings trend (about 25 % a year) with a seeded,
  // mean-reverting wobble of roughly 2 % a day, and ends at $100.
  const rand = mulberry32(7);
  const raw: { d: string; t: number; x: number }[] = [];
  let x = 0;
  const start = new Date(now.getTime() - 5 * 365.25 * 86_400_000);
  for (let t = new Date(start); t <= now; t = new Date(t.getTime() + 86_400_000)) {
    const dow = t.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    x = 0.995 * x + 0.02 * gaussian(rand);
    raw.push({ d: iso(t), t: t.getTime(), x });
  }
  const lastX = raw.at(-1)!.x;
  const priceHistory = raw.map((p) => {
    const yearsAgo = (now.getTime() - p.t) / (365.25 * 86_400_000);
    return { d: p.d, close: Math.round(100 * Math.exp(-0.25 * yearsAgo + p.x - lastX) * 100) / 100 };
  });

  const fy = (yearsAhead: number) => `${latestEnd.getUTCFullYear() + yearsAhead}-12-31`;
  const fyNow = now.getUTCMonth() === 11 && now.getUTCDate() === 31 ? 1 : 0;
  return {
    symbol: SAMPLE_SYMBOL,
    name: "Demo Semiconductor Corp (sample data)",
    pulledAt: now.toISOString(),
    asOf: iso(now),
    sample: true,
    live: { market_cap: shares * 100, sector: "Technology", industry: "Semiconductors", beta: 1.25, reported_currency: "USD" },
    fx: 1,
    quarters,
    analyst: {
      forward_eps: 5.65,
      forward_revenue: 10.4e9,
      forward_eps_growth_pct: 19,
      forward_revenue_growth_pct: 18,
      long_term_growth_pct: 18,
      analyst_target_high: 150,
      analyst_target_low: 85,
      analyst_target_mean: 118,
      analyst_count: 24,
      fetched_at: now.toISOString(),
    },
    epsByFy: [
      { date: fy(fyNow), eps: 4.75 },
      { date: fy(fyNow + 1), eps: 5.65 },
      { date: fy(fyNow + 2), eps: 6.7 },
      { date: fy(fyNow + 3), eps: 7.8 },
    ],
    adjustedTtmEps: 4.7,
    nextEarningsDate: null,
    priceHistory,
    currentPrice: priceHistory.at(-1)!.close,
    riskFreeRate: 0.0425,
    peers: [
      { symbol: "PEER1", market_cap: 210e9, pe: 27.5, ps: 8.1, pb: 6.2, ev_ebitda: 19.4, revenue_growth_pct: null },
      { symbol: "PEER2", market_cap: 120e9, pe: 24.1, ps: 6.4, pb: 5.1, ev_ebitda: 17.2, revenue_growth_pct: null },
      { symbol: "PEER3", market_cap: 64e9, pe: 21.3, ps: 5.2, pb: 4.4, ev_ebitda: 15.1, revenue_growth_pct: null },
      { symbol: "PEER4", market_cap: 41e9, pe: 19.8, ps: 4.6, pb: 3.9, ev_ebitda: 14.0, revenue_growth_pct: null },
      { symbol: "PEER5", market_cap: 28e9, pe: 17.2, ps: 3.8, pb: 3.1, ev_ebitda: 12.3, revenue_growth_pct: null },
      { symbol: "PEER6", market_cap: 15e9, pe: 30.4, ps: 7.0, pb: 5.6, ev_ebitda: 20.8, revenue_growth_pct: null },
    ],
    errors: [],
    warnings: [],
    unsupported: null,
  };
}
