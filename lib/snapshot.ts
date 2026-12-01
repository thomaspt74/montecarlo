/**
 * Snapshot: everything pulled for one symbol, already on the USD tape and
 * the latest share basis. JSON-serializable: the server builds it, the
 * browser runs every calculation from it. PURE (no fetch here).
 */
import type { AnalystInputs, LiveFundamentals, PeerMetric, QuarterFundamentals } from "@/lib/fair-value/types";
import { reportedCurrencyStatus } from "@/lib/fundamentals/currency";
import { scaleAmount, scaleStatementMoney, usdPerUnit, type FxTable } from "@/lib/fundamentals/fx";
import { mergeNearDuplicateQuarters } from "@/lib/fundamentals/quarters";
import { adjustPricesForSplits, splitAdjust } from "@/lib/fundamentals/split-adjust";
import { mergeQuarterly, latestReportedCurrency, snapToIncomeDate, type RawPull } from "@/lib/ingest/fmp-fundamentals";

/** A quarter with the extra fields the Financials table shows. */
export interface SnapshotQuarter extends QuarterFundamentals {
  gross_profit: number | null;
  capex: number | null;
  operating_cash_flow: number | null;
}

export interface Snapshot {
  symbol: string;
  name: string | null;
  /** ISO timestamp of the pull. */
  pulledAt: string;
  /** Today (YYYY-MM-DD) as of the pull: the date the 2-year horizon is measured from. */
  asOf: string;
  /** True for the built-in sample company (no data provider call). */
  sample?: boolean;
  live: LiveFundamentals;
  /** USD per unit of the statement currency (1 for USD reporters). */
  fx: number;
  /** Newest first, USD, split-adjusted. */
  quarters: SnapshotQuarter[];
  analyst: AnalystInputs | null;
  /** Consensus EPS per fiscal year (adjusted basis, USD). */
  epsByFy: { date: string; eps: number | null }[] | null;
  /** Analyst-adjusted trailing-twelve-month EPS (USD). */
  adjustedTtmEps: number | null;
  nextEarningsDate: string | null;
  /** Daily closes, oldest first. */
  priceHistory: { d: string; close: number }[];
  currentPrice: number | null;
  /** Decimal risk-free rate. */
  riskFreeRate: number;
  peers: PeerMetric[];
  /** Feeds that failed and matter. */
  errors: string[];
  /** Optional feeds that failed. */
  warnings: string[];
  /** Set when no USD valuation is possible (unknown currency, no FX rate, no price). */
  unsupported: string | null;
}

export interface SnapshotExtras {
  peers: PeerMetric[];
  riskFreeRate: number;
  fxRates: FxTable;
  now: Date;
}

/**
 * Analyst-adjusted trailing EPS in US dollars. The earnings feed does not say its currency: for some foreign
 * companies listed in the US (TSM, for one) it already reports US dollars per US share while the statements are
 * in the home currency. Of the two readings (as sent, or converted like the statements) take the one nearer the
 * reported EPS, which is already in dollars; adjusted and reported EPS differ by far less than an exchange rate.
 * With no reported EPS to compare against, convert like the statements. PURE, exported for tests.
 */
/** Sum of the latest four quarters' diluted EPS (already in dollars); null unless all four are there. */
function reportedTtmEps(quarters: SnapshotQuarter[]): number | null {
  const last4 = quarters.slice(0, 4).map((q) => q.eps_diluted);
  return last4.length === 4 && last4.every((v) => v != null && Number.isFinite(v)) ? last4.reduce<number>((a, v) => a + (v as number), 0) : null;
}

export function adjustedEpsUsd(raw: number | null | undefined, fx: number, reportedTtmUsd: number | null): number | null {
  const converted = scaleAmount(raw ?? null, fx);
  if (raw == null || !Number.isFinite(raw) || raw <= 0 || fx === 1) return converted;
  if (reportedTtmUsd == null || !(reportedTtmUsd > 0) || converted == null || !(converted > 0)) return converted;
  const off = (v: number) => Math.abs(Math.log(v / reportedTtmUsd));
  return off(raw) < off(converted) ? raw : converted;
}

export function buildSnapshot(symbol: string, raw: RawPull, extras: SnapshotExtras): Snapshot {
  const upper = symbol.trim().toUpperCase();
  const currency = latestReportedCurrency(raw.income);
  const status = reportedCurrencyStatus(currency);
  const fx = usdPerUnit(currency, extras.fxRates);
  let unsupported: string | null = null;
  if (status === "unknown") unsupported = "The statement currency could not be read, so amounts cannot be set against the US-dollar price.";
  else if (fx == null) unsupported = `No exchange rate for ${String(currency).toUpperCase()}, so statement amounts cannot be converted to US dollars.`;
  const scale = fx ?? 1;

  // Same merge as OptionJournal's ingest, then the per-quarter facts it stores in separate columns.
  const snap = snapToIncomeDate(raw.income);
  const incomeBy = new Map(raw.income.map((i) => [i.period_end, i]));
  const cashBy = new Map(raw.cash.map((c) => [snap(c.period_end), c]));
  const merged: SnapshotQuarter[] = mergeQuarterly(upper, raw.cash, raw.income, raw.balance)
    .map((q) => {
      const i = incomeBy.get(q.period_end);
      const c = cashBy.get(q.period_end);
      return {
        period_end: q.period_end,
        revenue: q.revenue,
        gross_profit: q.gross_profit,
        operating_income: q.operating_income,
        net_income: q.net_income,
        eps_diluted: q.eps_diluted,
        free_cash_flow: q.free_cash_flow,
        operating_cash_flow: q.operating_cash_flow,
        capex: q.capex,
        total_debt: q.total_debt,
        total_equity: q.total_equity,
        cash: q.cash,
        depreciation_amortization: q.depreciation_amortization,
        shares_diluted: q.shares_diluted,
        stock_based_comp: c?.stock_based_comp ?? null,
        filing_date: i?.filing_date ?? null,
        is_fiscal_year_end: i?.fiscal_period ? i.fiscal_period.toUpperCase() === "Q4" : null,
      };
    })
    .sort((a, b) => b.period_end.localeCompare(a.period_end));
  const quarters = splitAdjust(mergeNearDuplicateQuarters(merged), raw.splits).map((q) => scaleStatementMoney(q, scale));

  const prices = [...raw.prices].filter((p) => Number.isFinite(p.close) && p.close > 0).sort((a, b) => a.d.localeCompare(b.d));
  const priceHistory = raw.splits.length ? adjustPricesForSplits(prices, raw.splits) : prices;
  const currentPrice = priceHistory.at(-1)?.close ?? null;
  if (!unsupported && !(currentPrice != null && currentPrice > 0)) unsupported = "No share price came back for this symbol.";

  const a = raw.analyst;
  const analyst: AnalystInputs | null = a
    ? {
        forward_eps: scaleAmount(a.forward_eps, scale),
        forward_revenue: scaleAmount(a.forward_revenue, scale),
        forward_eps_growth_pct: a.forward_eps_growth_pct,
        forward_revenue_growth_pct: a.forward_revenue_growth_pct,
        long_term_growth_pct: a.long_term_growth_pct,
        analyst_target_high: a.analyst_target_high,
        analyst_target_low: a.analyst_target_low,
        analyst_target_mean: a.analyst_target_mean,
        analyst_count: a.analyst_count,
        fetched_at: extras.now.toISOString(),
      }
    : null;
  const epsByFy = a?.eps_by_fy?.length ? a.eps_by_fy.map((p) => ({ date: p.period_end.slice(0, 10), eps: scaleAmount(p.eps, scale) })) : null;

  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    symbol: upper,
    name: typeof raw.profile?.companyName === "string" ? raw.profile.companyName : null,
    pulledAt: extras.now.toISOString(),
    asOf: extras.now.toISOString().slice(0, 10),
    live: {
      market_cap: num(raw.profile?.marketCap),
      sector: raw.profile?.sector ?? null,
      industry: raw.profile?.industry ?? null,
      beta: num(raw.profile?.beta),
      reported_currency: currency,
    },
    fx: scale,
    quarters,
    analyst,
    epsByFy,
    adjustedTtmEps: adjustedEpsUsd(raw.adjustedTtm?.eps, scale, reportedTtmEps(quarters)),
    nextEarningsDate: raw.nextEarningsDate,
    priceHistory,
    currentPrice,
    riskFreeRate: extras.riskFreeRate,
    peers: extras.peers,
    errors: raw.errors,
    warnings: raw.warnings,
    unsupported,
  };
}
