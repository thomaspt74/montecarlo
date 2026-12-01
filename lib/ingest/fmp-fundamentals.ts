/**
 * Financial Modeling Prep (FMP) fundamentals ingest.
 *
 * Weekly (via /api/ingest/fundamentals + n8n IngestFundamentals cron)
 * or on-demand (via a watchlist add). Populates:
 *
 *   - trading.symbol_fundamentals       (quarterly historical, append)
 *   - trading.symbol_fundamentals_live  (weekly point-in-time, upsert)
 *
 * Uses the /stable/ API (post-Aug-2025 replacement for the retired
 * /api/v3/ paths). Symbol passed as query param, NOT path segment.
 *
 * Endpoints:
 *   - /stable/cash-flow-statement?symbol=X&period=quarter
 *   - /stable/income-statement?symbol=X&period=quarter
 *   - /stable/balance-sheet-statement?symbol=X&period=quarter
 *   - /stable/profile?symbol=X
 *   - /stable/analyst-estimates?symbol=X&period=annual
 *   - /stable/price-target-consensus?symbol=X
 *   - /stable/price-target-summary?symbol=X
 *   - /stable/historical-price-eod/light?symbol=X&from=…&to=…
 *   - /stable/earnings?symbol=X          (adjusted EPS actuals → adjusted_eps_ttm)
 *   - /stable/splits?symbol=X            (→ trading.stock_splits)
 *   - /stable/insider-trading/search?symbol=X
 *
 * Every call goes through lib/ingest/fmp-client.ts `fmpFetch` (shared
 * FMP_CALLS_PER_MIN sliding-window limiter + 429/5xx retry).
 *
 * Rate limits (FMP Starter $15/mo): 300 calls/minute, 25,000/day.
 * Each symbol = up to 8 endpoints = 8 credits. Weekly sweep of 25
 * symbols = 200 credits total. Trivial vs the limit. (The historical-
 * price fetch is a 5-year backfill only on first run; incremental
 * one-week pulls thereafter.)
 *
 * Fail-soft: any endpoint error for a single symbol is logged; the
 * other endpoints for the same symbol still run. Missing data results
 * in NULLs in the DB — downstream predicates handle that.
 *
 * Idempotent: symbol_fundamentals upserts on (symbol, period_end).
 * Re-running the same week is a no-op unless a restatement changed a
 * historical value.
 *
 * ─── History ─────────────────────────────────────────────────────
 * 2026-08-13: First shipped against TwelveData Grow plan; the three
 * fundamentals endpoints we needed (/cash_flow, /income_statement,
 * /statistics) 403'd because they're locked behind TwelveData Pro
 * ($229/mo). Switched to FMP Starter ($15/mo) which is purpose-built
 * for fundamentals. Same day: hit FMP's legacy-endpoint deprecation
 * (v3 retired Aug 31 2025 for new subscribers) and moved to /stable/.
 *
 * 2026-08-21: FAIR VALUE ANALYSIS Phase 0 (docs/design/fair-value-
 * analysis.md). Added the balance-sheet fetcher (cash + total_debt +
 * total_equity — the last two existed as columns since mig 127 but
 * were never populated), D&A parsing from the cash-flow endpoint, beta
 * from /profile, plus two new endpoints: /analyst-estimates (forward
 * consensus) and /historical-price-eod/light (5-year daily close).
 */


import type { StockSplit } from "@/lib/fundamentals/split-adjust";

import { FMP_BASE_URL, fmpFetch } from "./fmp-client";

const FMP_ENDPOINT = FMP_BASE_URL;

// 8 quarters = 2 years of quarterly data. Covers:
//   ✓ 4-quarter positive-FCF gate (INTRINSIC LEAPS §2 filter)
//   ✓ YoY revenue comparison (q0 vs q4)
//   ✓ Consecutive YoY-decline detection (needs 6+ quarters)
//   ✓ Enough history to spot restatements
// Free tier caps `limit` at 5 (throws "Error Message" above);
// Starter tier unlocks higher depths, so 8 is the sweet spot.
// 16 since 2026-09-18 (scorecard: 3-year revenue CAGR + 2-year dilution
// trend need 12–16 quarters). Same endpoints, one larger page.
const DEFAULT_HISTORICAL_QUARTERS = 16;
const PER_SYMBOL_DELAY_MS = 250;       // ~4 symbols/sec — well under FMP's 300/min

// historical-price-eod backfill window on first ingest for a symbol.
// historical_pe_band wants 5y of daily closes; incremental runs after
// that only pull the gap since the last stored date.
const PRICE_HISTORY_BACKFILL_YEARS = 5;

// ─── Types ───────────────────────────────────────────────────────────

export type FundamentalsSource = "fmp";

export interface QuarterlyFundamentalsRow {
  symbol: string;
  period_end: string;              // ISO YYYY-MM-DD
  period_type: "quarter" | "annual";
  revenue: number | null;
  gross_profit: number | null;
  operating_income: number | null;
  net_income: number | null;
  eps_diluted: number | null;
  operating_cash_flow: number | null;
  capex: number | null;
  free_cash_flow: number | null;
  total_debt: number | null;
  total_equity: number | null;
  cash: number | null;
  depreciation_amortization: number | null;
  /** Weighted-average diluted shares (FMP weightedAverageShsOutDil), mig 157. */
  shares_diluted: number | null;
  source: FundamentalsSource;
}

export interface InsiderTradeRow {
  symbol: string;
  transaction_date: string;   // ISO
  filing_date: string | null; // ISO
  reporting_name: string;
  transaction_type: string;   // FMP code, e.g. "S-Sale", "P-Purchase"
  kind: "buy" | "sell" | "other";
  shares: number | null;
  price: number | null;
  value_usd: number | null;
}

export interface LiveFundamentalsRow {
  symbol: string;
  market_cap: number | null;
  shares_outstanding: number | null;
  forward_pe: number | null;
  trailing_pe: number | null;
  price_to_sales: number | null;
  price_to_book: number | null;
  dividend_yield_pct: number | null;
  beta: number | null;
  reported_currency: string | null;
  sector: string | null;
  industry: string | null;
  /**
   * Trailing-4-quarter ADJUSTED (non-GAAP, "Street") diluted EPS, summed
   * from FMP /stable/earnings epsActual (migration _new/A_adjusted_eps_ttm).
   * Pairs with the GAAP TTM (sum of the last 4 symbol_fundamentals.eps_diluted)
   * to align forward (adjusted) EPS onto a GAAP basis — see
   * lib/fundamentals/eps-basis.ts.
   */
  adjusted_eps_ttm: number | null;
  /** Announcement date of the newest quarter in adjusted_eps_ttm. */
  adjusted_eps_ttm_asof: string | null;
  source: FundamentalsSource;
}

export interface AnalystEstimatesRow {
  symbol: string;
  forward_eps: number | null;
  forward_revenue: number | null;
  forward_eps_growth_pct: number | null;
  forward_revenue_growth_pct: number | null;
  long_term_growth_pct: number | null;
  analyst_target_high: number | null;
  analyst_target_low: number | null;
  analyst_target_mean: number | null;
  analyst_count: number | null;
  target_avg_1m: number | null;
  target_avg_3m: number | null;
  target_avg_1y: number | null;
  target_count_1m: number | null;
  target_count_3m: number | null;
  target_count_1y: number | null;
  source: FundamentalsSource;
  /** Fiscal-year end that forward_eps refers to (2026-10: lets the analyst tape tell a revision from a year rollover). */
  forward_period_end?: string | null;
  /** Analysts behind the forward EPS estimate (FMP numAnalystsEps). */
  eps_analyst_count?: number | null;
  /** Every future fiscal-year EPS estimate: the 2-year target reads EPS at today + 2 years from this. */
  eps_by_fy?: { period_end: string; eps: number | null; analysts: number | null }[];
}

/** 12-month analyst price-target range, merged into AnalystEstimatesRow. */
export interface AnalystPriceTargets {
  high: number | null;
  low: number | null;
  mean: number | null;
  count: number | null;
  /** Average of the targets ISSUED in the last month / quarter / year (mig 158) — the tape's direction. */
  avg1m?: number | null;
  avg3m?: number | null;
  avg1y?: number | null;
  count1m?: number | null;
  count3m?: number | null;
  count1y?: number | null;
}

export interface PriceHistoryPoint {
  d: string; // ISO YYYY-MM-DD
  close: number;
}

export interface IngestFundamentalsResult {
  symbol: string;
  ok: boolean;
  quarters_written: number;
  live_written: boolean;
  analyst_written: boolean;
  price_rows_written: number;
  /** Insider transactions upserted (mig 157). -1 when the endpoint is not available on the plan. */
  insider_rows_written: number;
  /** Stock splits upserted into trading.stock_splits. -1 when the endpoint failed / is unavailable. */
  split_rows_written?: number;
  /** FMP industry peers stored (-1 = feed unavailable). */
  peer_rows_written?: number;
  /** Problems with optional feeds (adjusted EPS). Logged, but they don't make `ok` false. */
  warnings?: string[];
  errors: string[];
}

export interface IngestFundamentalsOptions {
  apiKey: string;
  fetchImpl?: typeof globalThis.fetch;
  /** Number of quarters to backfill (default 8). */
  quartersDepth?: number;
  /**
   * "Today" reference for price-history backfill windows + analyst
   * forward-year selection. Injectable so tests are deterministic.
   * Defaults to the current date.
   */
  now?: Date;
}

// ─── Public entry: single-symbol ingest ──────────────────────────────


// ─── Public entry: batch ingest with pacing ──────────────────────────


// ─── FMP fetchers ────────────────────────────────────────────────────

export interface CashFlowItem {
  period_end: string;
  operating_cash_flow: number | null;
  capex: number | null;
  free_cash_flow: number | null;
  depreciation_amortization: number | null;
  /** Cash raised by selling new common stock in the quarter (gross, ≥ 0). Null when FMP doesn't say. */
  stock_issued?: number | null;
  /** Stock-based compensation expense in the quarter. */
  stock_based_comp?: number | null;
}

export interface IncomeItem {
  period_end: string;
  revenue: number | null;
  gross_profit: number | null;
  operating_income: number | null;
  net_income: number | null;
  eps_diluted: number | null;
  shares_diluted: number | null;
  reported_currency: string | null;
  /** SEC filing date (YYYY-MM-DD): when the numbers became public. */
  filing_date: string | null;
  /** Weighted-average BASIC shares. Unlike the diluted count it doesn't jump when a company turns profitable. */
  shares_basic?: number | null;
  /** FMP fiscal period: "Q1".."Q4" (Q4 = the 10-K quarter). */
  fiscal_period: string | null;
}

export interface BalanceItem {
  period_end: string;
  cash: number | null;
  total_debt: number | null;
  total_equity: number | null;
}

export interface FmpProfile {
  symbol?: string;
  marketCap?: number;
  price?: number;
  sector?: string;
  industry?: string;
  beta?: number;
  exchange?: string;
  companyName?: string;
}

async function fetchCashFlow(
  symbol: string,
  opts: IngestFundamentalsOptions,
): Promise<CashFlowItem[]> {
  const url = buildUrl("/cash-flow-statement", {
    symbol,
    period: "quarter",
    limit: String(opts.quartersDepth ?? DEFAULT_HISTORICAL_QUARTERS),
    apikey: opts.apiKey,
  });
  const json = await fetchJson(url, opts);
  if (!Array.isArray(json)) return [];
  return json.map(mapCashFlowItem).filter((r) => Boolean(r.period_end));
}

async function fetchIncomeStatement(
  symbol: string,
  opts: IngestFundamentalsOptions,
): Promise<IncomeItem[]> {
  const url = buildUrl("/income-statement", {
    symbol,
    period: "quarter",
    limit: String(opts.quartersDepth ?? DEFAULT_HISTORICAL_QUARTERS),
    apikey: opts.apiKey,
  });
  const json = await fetchJson(url, opts);
  if (!Array.isArray(json)) return [];
  return json.map(mapIncomeItem).filter((r) => Boolean(r.period_end));
}

async function fetchProfile(
  symbol: string,
  opts: IngestFundamentalsOptions,
): Promise<FmpProfile | null> {
  const url = buildUrl("/profile", { symbol, apikey: opts.apiKey });
  const json = await fetchJson(url, opts);
  // Profile returns array of one entry; unwrap.
  if (Array.isArray(json) && json.length > 0) return json[0] as FmpProfile;
  return null;
}

async function fetchBalanceSheet(
  symbol: string,
  opts: IngestFundamentalsOptions,
): Promise<BalanceItem[]> {
  const url = buildUrl("/balance-sheet-statement", {
    symbol,
    period: "quarter",
    limit: String(opts.quartersDepth ?? DEFAULT_HISTORICAL_QUARTERS),
    apikey: opts.apiKey,
  });
  const json = await fetchJson(url, opts);
  if (!Array.isArray(json)) return [];
  return json.map(mapBalanceItem).filter((r) => Boolean(r.period_end));
}

async function fetchAnalystEstimates(
  symbol: string,
  opts: IngestFundamentalsOptions,
): Promise<AnalystEstimatesRow | null> {
  // Forward EPS/revenue estimates + price-target consensus + count run in
  // parallel; any one failing degrades to nulls rather than losing the row.
  const [estimates, targets] = await Promise.all([
    fetchJson(
      buildUrl("/analyst-estimates", {
        symbol,
        period: "annual",
        apikey: opts.apiKey,
      }),
      opts,
    ).catch(() => [] as unknown),
    fetchPriceTargets(symbol, opts).catch(() => null),
  ]);
  const estimatesArr = Array.isArray(estimates) ? estimates : [];
  return mapAnalystEstimates(symbol, estimatesArr, opts.now ?? new Date(), targets);
}

/**
 * 12-month analyst price-target range + analyst count. FMP splits these
 * across two endpoints: /price-target-consensus (high/low/consensus/median)
 * and /price-target-summary (per-period analyst counts). We take the
 * broadest available count (all-time), falling back to last-quarter.
 */
async function fetchPriceTargets(
  symbol: string,
  opts: IngestFundamentalsOptions,
): Promise<AnalystPriceTargets> {
  const [consensus, summary] = await Promise.all([
    fetchJson(
      buildUrl("/price-target-consensus", { symbol, apikey: opts.apiKey }),
      opts,
    ).catch(() => null),
    fetchJson(
      buildUrl("/price-target-summary", { symbol, apikey: opts.apiKey }),
      opts,
    ).catch(() => null),
  ]);
  return mapPriceTargets(consensus, summary);
}

async function fetchHistoricalPriceEod(
  symbol: string,
  from: string,
  opts: IngestFundamentalsOptions,
): Promise<PriceHistoryPoint[]> {
  const url = buildUrl("/historical-price-eod/light", {
    symbol,
    from,
    to: isoDate(opts.now ?? new Date()),
    apikey: opts.apiKey,
  });
  const json = await fetchJson(url, opts);
  if (!Array.isArray(json)) return [];
  return json.map(mapPricePoint).filter((p): p is PriceHistoryPoint => p !== null);
}

export interface AdjustedEpsTtm {
  eps: number;
  /** Announcement date of the newest quarter in the sum. */
  asof: string;
}

/**
 * Adjusted (non-GAAP / "Street") TTM EPS from /stable/earnings — the
 * per-quarter reported `epsActual` is the same basis as the analyst
 * consensus (`epsAvg`), unlike the statements' GAAP epsDiluted.
 */
async function fetchEarningsFeed(
  symbol: string,
  opts: IngestFundamentalsOptions,
): Promise<{ adjusted: AdjustedEpsTtm | null; nextEarningsDate: string | null }> {
  const json = await fetchJson(buildUrl("/earnings", { symbol, limit: "12", apikey: opts.apiKey }), opts);
  const rows = Array.isArray(json) ? json : [];
  const now = opts.now ?? new Date();
  return { adjusted: computeAdjustedEpsTtm(rows, now), nextEarningsDate: computeNextEarningsDate(rows, now) };
}

/**
 * Next scheduled earnings date from /stable/earnings: the earliest row dated today or later (New York date) with
 * no epsActual yet. Null when none. Exported for tests.
 */
export function computeNextEarningsDate(raw: unknown[], now: Date): string | null {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now);
  const upcoming = raw
    .map((item) => {
      const r = (item ?? {}) as Record<string, unknown>;
      return { date: normalizePeriodEnd(pickIn(r, ["date"])), eps: num(pickIn(r, ["epsActual"])) };
    })
    .filter((r): r is { date: string; eps: null } => Boolean(r.date) && r.date >= today && r.eps == null)
    .map((r) => r.date)
    .sort();
  return upcoming[0] ?? null;
}

/**
 * Sum the four newest REPORTED quarters' epsActual (announcement date on or
 * before `now`). Null when fewer than 4 are available or they span more
 * than ~15 months (a gap means a missing quarter). Exported for tests.
 */
export function computeAdjustedEpsTtm(raw: unknown[], now: Date): AdjustedEpsTtm | null {
  const today = isoDate(now);
  const seen = new Set<string>();
  const reported = raw
    .map((item) => {
      const r = (item ?? {}) as Record<string, unknown>;
      return {
        date: normalizePeriodEnd(pickIn(r, ["date"])),
        eps: num(pickIn(r, ["epsActual", "eps", "actualEarningResult"])),
      };
    })
    .filter((r): r is { date: string; eps: number } => Boolean(r.date) && r.date <= today && r.eps != null)
    .sort((a, b) => b.date.localeCompare(a.date))
    .filter((r) => (seen.has(r.date) ? false : (seen.add(r.date), true)));
  if (reported.length < 4) return null;
  const last4 = reported.slice(0, 4);
  const spanDays = (Date.parse(last4[0]!.date) - Date.parse(last4[3]!.date)) / 86_400_000;
  if (!(spanDays <= 460)) return null;
  const sum = last4.reduce((s, r) => s + r.eps, 0);
  return { eps: Math.round(sum * 10_000) / 10_000, asof: last4[0]!.date };
}

// ─── Row mappers ─────────────────────────────────────────────────────

function mapCashFlowItem(raw: unknown): CashFlowItem {
  const r = raw as Record<string, unknown>;
  // FMP /stable/ returns BOTH short (operatingCashFlow, freeCashFlow) and
  // long (netCashProvidedByOperatingActivities) forms. Prefer the short
  // forms — cleaner + explicit — but fall back if a symbol only has the
  // long variant.
  return {
    period_end: normalizePeriodEnd(pickIn(r, ["date"])),
    operating_cash_flow: num(
      pickIn(r, ["operatingCashFlow", "netCashProvidedByOperatingActivities"]),
    ),
    capex: num(
      pickIn(r, ["capitalExpenditure", "investmentsInPropertyPlantAndEquipment"]),
    ),
    free_cash_flow: num(pickIn(r, ["freeCashFlow"])),
    stock_issued: absOrNull(num(pickIn(r, ["commonStockIssuance", "commonStockIssued", "issuanceOfCommonStock"]))),
    stock_based_comp: absOrNull(num(pickIn(r, ["stockBasedCompensation"]))),
    depreciation_amortization: num(
      pickIn(r, ["depreciationAndAmortization", "depreciationAmortization"]),
    ),
  };
}

export function mapBalanceItem(raw: unknown): BalanceItem {
  const r = raw as Record<string, unknown>;
  return {
    period_end: normalizePeriodEnd(pickIn(r, ["date"])),
    // Prefer cash + short-term investments (the DCF-relevant "dry powder"
    // that nets against debt); fall back to bare cash & equivalents.
    cash: num(
      pickIn(r, ["cashAndShortTermInvestments", "cashAndCashEquivalents"]),
    ),
    total_debt: num(pickIn(r, ["totalDebt"])),
    total_equity: num(
      pickIn(r, ["totalStockholdersEquity", "totalEquity"]),
    ),
  };
}

export function mapPricePoint(raw: unknown): PriceHistoryPoint | null {
  const r = raw as Record<string, unknown>;
  const d = normalizePeriodEnd(pickIn(r, ["date"]));
  // /light returns `price`; the full endpoint returns `close`/`adjClose`.
  const close = num(pickIn(r, ["adjClose", "close", "price"]));
  if (!d || close == null) return null;
  return { d, close };
}

/**
 * Parse the two FMP price-target endpoints into a single target range.
 * Both endpoints return either a bare object or a one-element array; we
 * unwrap either shape. Count = targets published in the LAST YEAR (2026-10:
 * was the all-time tally, which counted analysts long gone and inflated the
 * "at least 3 analysts" gate), falling back to last quarter, then all-time.
 * Exported for tests.
 */
export function mapPriceTargets(
  consensus: unknown,
  summary: unknown,
): AnalystPriceTargets {
  const c = unwrapOne(consensus);
  const s = unwrapOne(summary);
  const count =
    intOrNull(pickIn(s, ["lastYearCount", "lastYear"])) ??
    intOrNull(pickIn(s, ["lastQuarterCount", "lastQuarter"])) ??
    intOrNull(pickIn(s, ["allTime", "allTimeCount", "totalAnalysts"])) ??
    intOrNull(pickIn(s, ["lastMonthCount", "lastMonth"]));
  return {
    high: num(pickIn(c, ["targetHigh"])),
    low: num(pickIn(c, ["targetLow"])),
    mean: num(pickIn(c, ["targetConsensus", "targetMedian"])),
    count,
    avg1m: num(pickIn(s, ["lastMonthAvgPriceTarget"])),
    avg3m: num(pickIn(s, ["lastQuarterAvgPriceTarget"])),
    avg1y: num(pickIn(s, ["lastYearAvgPriceTarget"])),
    count1m: intOrNull(pickIn(s, ["lastMonthCount", "lastMonth"])),
    count3m: intOrNull(pickIn(s, ["lastQuarterCount", "lastQuarter"])),
    count1y: intOrNull(pickIn(s, ["lastYearCount", "lastYear"])),
  };
}

/**
 * Reduce FMP's annual analyst-estimate array + price-target consensus into
 * a single analyst row. FMP returns one estimate entry per fiscal year
 * (past + several future); we take the two nearest future fiscal years as
 * "current FY" and "next FY":
 *   - forward_eps / forward_revenue  = next-FY consensus
 *   - *_growth_pct                   = (nextFY - currentFY) / |currentFY|
 *   - long_term_growth_pct           = EPS CAGR from the current FY to FY+2 (2026-10: was every future year,
 *                                      down to FY+5 estimates from 1–2 analysts, with years miscounted when one
 *                                      was missing), timed by the fiscal-year dates
 * Price targets (high/low/mean/count) are passed through from the
 * price-target endpoints. Returns null only when BOTH the estimate array
 * has no future entries AND no price-target data is present.
 * Exported for tests.
 */
export function mapAnalystEstimates(
  symbol: string,
  raw: unknown[],
  now: Date,
  targets?: AnalystPriceTargets | null,
): AnalystEstimatesRow | null {
  const today = isoDate(now);
  const future = raw
    .map((item) => {
      const r = item as Record<string, unknown>;
      return {
        date: normalizePeriodEnd(pickIn(r, ["date"])),
        eps: num(pickIn(r, ["epsAvg", "estimatedEpsAvg"])),
        revenue: num(pickIn(r, ["revenueAvg", "estimatedRevenueAvg"])),
        analysts: intOrNull(pickIn(r, ["numAnalystsEps", "numberAnalystsEstimatedEps"])),
      };
    })
    .filter((r) => r.date && r.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date));

  const t: AnalystPriceTargets = targets ?? {
    high: null,
    low: null,
    mean: null,
    count: null,
  };
  const hasTargets =
    t.high != null || t.low != null || t.mean != null || t.count != null;

  // Nothing usable from either source → no row.
  if (future.length === 0 && !hasTargets) return null;

  const currentFY = future[0] ?? null;
  const nextFY = future[1] ?? null;
  const forwardSrc = nextFY ?? currentFY;

  return {
    symbol: symbol.trim().toUpperCase(),
    forward_eps: forwardSrc?.eps ?? null,
    forward_revenue: forwardSrc?.revenue ?? null,
    forward_eps_growth_pct:
      currentFY && nextFY ? growthPct(currentFY.eps, nextFY.eps) : null,
    forward_revenue_growth_pct:
      currentFY && nextFY ? growthPct(currentFY.revenue, nextFY.revenue) : null,
    long_term_growth_pct: epsCagrByDate(future.slice(0, 3)),
    analyst_target_high: t.high,
    analyst_target_low: t.low,
    analyst_target_mean: t.mean,
    analyst_count: t.count,
    target_avg_1m: t.avg1m ?? null,
    target_avg_3m: t.avg3m ?? null,
    target_avg_1y: t.avg1y ?? null,
    target_count_1m: t.count1m ?? null,
    target_count_3m: t.count3m ?? null,
    target_count_1y: t.count1y ?? null,
    source: "fmp",
    forward_period_end: forwardSrc?.date ?? null,
    eps_analyst_count: forwardSrc?.analysts ?? null,
    eps_by_fy: future.map((f) => ({ period_end: f.date, eps: f.eps, analysts: f.analysts })),
  };
}

function mapIncomeItem(raw: unknown): IncomeItem {
  const r = raw as Record<string, unknown>;
  return {
    period_end: normalizePeriodEnd(pickIn(r, ["date"])),
    revenue: num(pickIn(r, ["revenue"])),
    gross_profit: num(pickIn(r, ["grossProfit"])),
    operating_income: num(pickIn(r, ["operatingIncome"])),
    net_income: num(pickIn(r, ["netIncome"])),
    // FMP /stable/ uses camelCase-D (epsDiluted); old v3 was lowercase
    // (epsdiluted). Accept both for backward-compat if we ever ingest
    // legacy dumps.
    eps_diluted: num(pickIn(r, ["epsDiluted", "epsdiluted"])),
    shares_diluted: num(pickIn(r, ["weightedAverageShsOutDil", "weightedaverageshsoutdil"])),
    // Reporting currency of the statement (USD/TWD/EUR/…). Foreign filers
    // report non-USD; fair-value excludes them (statements aren't FX-normalized).
    reported_currency: strOrNull(pickIn(r, ["reportedCurrency"])),
    filing_date: isoDayOrNull(pickIn(r, ["filingDate", "fillingDate", "acceptedDate"])),
    shares_basic: num(pickIn(r, ["weightedAverageShsOut", "weightedaverageshsout"])),
    fiscal_period: strOrNull(pickIn(r, ["period"])),
  };
}

function absOrNull(v: number | null): number | null {
  return v == null ? null : Math.abs(v);
}


/** "2026-07-30 16:05:12" / "2026-07-30" → "2026-07-30"; anything else → null. */
export function isoDayOrNull(v: unknown): string | null {
  const m = typeof v === "string" ? /^(\d{4}-\d{2}-\d{2})/.exec(v.trim()) : null;
  return m ? m[1]! : null;
}


/** Map a statement date to the income statement's date for the same quarter (within 10 days), else itself. Exported for tests. */
export function snapToIncomeDate(income: { period_end: string }[]): (d: string) => string {
  const incomeEnds = income.map((i) => i.period_end).filter(Boolean);
  return (d: string) => {
    if (!d || incomeEnds.includes(d)) return d;
    const t = Date.parse(d);
    let best: string | null = null;
    let bestGap = Infinity;
    for (const e of incomeEnds) {
      const gap = Math.abs(Date.parse(e) - t) / 86_400_000;
      if (gap <= 10 && gap < bestGap) {
        best = e;
        bestGap = gap;
      }
    }
    return best ?? d;
  };
}

export function mergeQuarterly(
  symbol: string,
  cash: CashFlowItem[],
  income: IncomeItem[],
  balance: BalanceItem[],
): QuarterlyFundamentalsRow[] {
  // Snap cash-flow / balance-sheet dates to the income statement's date when they are within 10 days (2026-10:
  // a few days' difference split one quarter into two half-empty rows and shifted every year-ago comparison).
  const snap = snapToIncomeDate(income);
  const cashByEnd = new Map(cash.map((c) => [snap(c.period_end), c]));
  const incomeByEnd = new Map(income.map((i) => [i.period_end, i]));
  const balanceByEnd = new Map(balance.map((b) => [snap(b.period_end), b]));
  const allEnds = new Set<string>([
    ...cashByEnd.keys(),
    ...incomeByEnd.keys(),
    ...balanceByEnd.keys(),
  ]);

  return Array.from(allEnds)
    .sort() // ISO date sort — ascending
    .map((period_end) => {
      const c = cashByEnd.get(period_end);
      const i = incomeByEnd.get(period_end);
      const b = balanceByEnd.get(period_end);
      return {
        symbol,
        period_end,
        period_type: "quarter" as const,
        revenue: i?.revenue ?? null,
        gross_profit: i?.gross_profit ?? null,
        operating_income: i?.operating_income ?? null,
        net_income: i?.net_income ?? null,
        eps_diluted: i?.eps_diluted ?? null,
        shares_diluted: i?.shares_diluted ?? null,
        operating_cash_flow: c?.operating_cash_flow ?? null,
        capex: c?.capex ?? null,
        free_cash_flow: c?.free_cash_flow ?? null,
        depreciation_amortization: c?.depreciation_amortization ?? null,
        total_debt: b?.total_debt ?? null,
        total_equity: b?.total_equity ?? null,
        cash: b?.cash ?? null,
        source: "fmp" as const,
      };
    });
}

/**
 * Assemble the live-row write. Returns null when there is nothing to write
 * (profile, currency and adjusted EPS all missing). Exported for tests.
 */
export function buildLiveRow(
  symbol: string,
  profile: FmpProfile | null,
  reportedCurrency: string | null,
  adjusted: AdjustedEpsTtm | null,
): LiveFundamentalsRow | null {
  if (!profile && !reportedCurrency && !adjusted) return null;
  const base = profileToLive(symbol, profile) ?? emptyLive(symbol);
  base.reported_currency = reportedCurrency;
  base.adjusted_eps_ttm = adjusted?.eps ?? null;
  base.adjusted_eps_ttm_asof = adjusted?.asof ?? null;
  return base;
}

function emptyLive(symbol: string): LiveFundamentalsRow {
  return {
    symbol,
    market_cap: null,
    shares_outstanding: null,
    forward_pe: null,
    trailing_pe: null,
    price_to_sales: null,
    price_to_book: null,
    dividend_yield_pct: null,
    beta: null,
    reported_currency: null,
    sector: null,
    industry: null,
    adjusted_eps_ttm: null,
    adjusted_eps_ttm_asof: null,
    source: "fmp",
  };
}

function profileToLive(
  symbol: string,
  profile: FmpProfile | null,
): LiveFundamentalsRow | null {
  if (!profile) return null;
  return {
    symbol,
    market_cap: num(profile.marketCap),
    // shares outstanding not on /profile in the stable API; the
    // /shares-float or /key-metrics-ttm endpoints have it. Skipping
    // in Phase 0 to keep to 3 endpoints per symbol.
    shares_outstanding: null,
    // /profile doesn't expose P/E; /key-metrics-ttm does. Skipping too.
    forward_pe: null,
    trailing_pe: null,
    price_to_sales: null,
    price_to_book: null,
    dividend_yield_pct: null,
    beta: num(profile.beta),
    // Filled from the statements after this call (see caller). Profile
    // currency is the ADR's trading currency, not the reporting currency.
    reported_currency: null,
    sector: strOrNullKeepCase(profile.sector),
    industry: strOrNullKeepCase(profile.industry),
    adjusted_eps_ttm: null,
    adjusted_eps_ttm_asof: null,
    source: "fmp",
  };
}

/** Reporting currency from the latest-period income item (by period_end). */
export function latestReportedCurrency(items: IncomeItem[]): string | null {
  let best: IncomeItem | null = null;
  for (const it of items) {
    if (!it.reported_currency) continue;
    if (!best || it.period_end > best.period_end) best = it;
  }
  return best?.reported_currency ?? null;
}

// ─── DB writes ───────────────────────────────────────────────────────








function backfillStartDate(opts: IngestFundamentalsOptions): string {
  const now = opts.now ?? new Date();
  const start = new Date(now);
  start.setFullYear(start.getFullYear() - PRICE_HISTORY_BACKFILL_YEARS);
  return isoDate(start);
}

// ─── Insider trades (mig 157) ────────────────────────────────────────

const INSIDER_LOOKBACK_DAYS = 180;

/** Pages of 100 filings fetched at most (heavy filers post hundreds of Form 4 rows in 180 days). */
const INSIDER_MAX_PAGES = 5;


/**
 * Exported for tests. Open-market purchases (code P) → buy, sales (S) → sell, everything else (awards, exercises,
 * gifts) → other. A row with no code and an "A" (acquired) flag is NOT counted as a buy (2026-10): grants and award
 * vesting arrive that way. No code with "D" (disposed) still counts as a sale.
 */
export function mapInsiderTrade(symbol: string, raw: unknown): InsiderTradeRow | null {
  const r = raw as Record<string, unknown>;
  const txDate = normalizePeriodEnd(pickIn(r, ["transactionDate"]));
  if (!txDate) return null;
  const type = strOrNull(pickIn(r, ["transactionType"])) ?? "";
  const acqDisp = strOrNull(pickIn(r, ["acquisitionOrDisposition", "acquistionOrDisposition"]));
  const code = type.trim().toUpperCase();
  let kind: InsiderTradeRow["kind"] = "other";
  if (code.startsWith("P")) kind = "buy";
  else if (code.startsWith("S")) kind = "sell";
  else if (code === "" && acqDisp === "D") kind = "sell";
  const shares = num(pickIn(r, ["securitiesTransacted"]));
  const price = num(pickIn(r, ["price"]));
  const value = shares != null && price != null ? shares * price : null;
  return {
    symbol: symbol.trim().toUpperCase(),
    transaction_date: txDate,
    filing_date: normalizePeriodEnd(pickIn(r, ["filingDate"])) || null,
    reporting_name: strOrNull(pickIn(r, ["reportingName"])) ?? "",
    transaction_type: type,
    kind,
    shares,
    price,
    value_usd: value,
  };
}


// ─── Stock splits (migrations/_new/A_stock_splits.sql) ───────────────

async function fetchSplits(symbol: string, opts: IngestFundamentalsOptions): Promise<StockSplit[]> {
  const json = await fetchJson(buildUrl("/splits", { symbol, apikey: opts.apiKey }), opts);
  return mapSplits(Array.isArray(json) ? json : []);
}

/** FMP /stable/splits rows → StockSplit (drops 1:1 / malformed). Exported for tests. */
export function mapSplits(raw: unknown[]): StockSplit[] {
  const out: StockSplit[] = [];
  for (const item of raw) {
    const r = (item ?? {}) as Record<string, unknown>;
    const date = normalizePeriodEnd(pickIn(r, ["date"]));
    const numerator = num(pickIn(r, ["numerator"]));
    const denominator = num(pickIn(r, ["denominator"]));
    if (!date || numerator == null || denominator == null) continue;
    if (!(numerator > 0) || !(denominator > 0) || numerator === denominator) continue;
    out.push({ date, numerator, denominator, source: "fmp" });
  }
  return out;
}


// ─── Analyst consensus history (mig 157) ─────────────────────────────


// ─── HTTP helper ─────────────────────────────────────────────────────

function buildUrl(path: string, params: Record<string, string>): string {
  const url = new URL(`${FMP_ENDPOINT}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

async function fetchJson(
  url: string,
  opts: IngestFundamentalsOptions,
): Promise<unknown> {
  // Rate-limited + retried (429/5xx) via the shared FMP client.
  const resp = await fmpFetch(url, { fetchImpl: opts.fetchImpl });
  if (!resp.ok) {
    throw new Error(`FMP HTTP ${resp.status} for ${redactKey(url)}`);
  }
  const json = (await resp.json()) as unknown;
  // FMP returns `{"Error Message": "..."}` (object, not array) for
  // rate-limit / tier / auth errors. Detect + surface — hitting a
  // "Legacy Endpoint" or "Special Endpoint" message needs to fail
  // loudly, not silently return an empty array.
  if (
    json &&
    typeof json === "object" &&
    !Array.isArray(json) &&
    "Error Message" in json
  ) {
    const msg = (json as { "Error Message"?: unknown })["Error Message"];
    throw new Error(`FMP error: ${String(msg)}`);
  }
  return json;
}

// ─── Small utilities ─────────────────────────────────────────────────

function redactKey(url: string): string {
  return url.replace(/apikey=[^&]*/i, "apikey=***");
}

function pickIn(obj: Record<string, unknown>, keys: string[]): unknown {
  for (const k of keys) {
    if (k in obj && obj[k] != null) return obj[k];
  }
  return undefined;
}

function num(v: unknown): number | null {
  if (v == null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function intOrNull(v: unknown): number | null {
  const n = num(v);
  return n == null ? null : Math.round(n);
}

function strOrNullKeepCase(v: unknown): string | null {
  if (typeof v === "string" && v.trim() !== "") return v.trim();
  return null;
}

function strOrNull(v: unknown): string | null {
  if (typeof v === "string" && v.trim() !== "") return v.trim().toUpperCase();
  return null;
}

/**
 * FMP endpoints inconsistently return either a bare object or a one-element
 * array. Normalize both to a plain record for field-picking.
 */
function unwrapOne(v: unknown): Record<string, unknown> {
  if (Array.isArray(v)) return (v[0] as Record<string, unknown>) ?? {};
  if (v && typeof v === "object") return v as Record<string, unknown>;
  return {};
}

function normalizePeriodEnd(v: unknown): string {
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return "";
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Year-over-year growth as a percentage: (next - current) / |current| × 100.
 * NULL if either input is missing or the base is zero (undefined growth).
 * Uses the absolute base so a swing from a negative to a less-negative
 * value doesn't invert sign.
 */
function growthPct(current: number | null, next: number | null): number | null {
  if (current == null || next == null || current === 0) return null;
  return round2(((next - current) / Math.abs(current)) * 100);
}

/**
 * Compound annual EPS growth across the future-estimate series, as a
 * percentage. NULL unless the first and last values are both positive
 * (CAGR is undefined across a sign change) and there are ≥ 2 points.
 */
function epsCagrPct(eps: (number | null)[]): number | null {
  const series = eps.filter((e): e is number => e != null);
  if (series.length < 2) return null;
  const first = series[0];
  const last = series[series.length - 1];
  if (first <= 0 || last <= 0) return null;
  const years = series.length - 1;
  return round2((Math.pow(last / first, 1 / years) - 1) * 100);
}
void epsCagrPct;

/**
 * EPS CAGR between the first and last estimates that carry EPS, with the
 * years measured from their fiscal-year END DATES (a missing middle year no
 * longer shortens the span). Null across a sign change or with < 2 points.
 * Exported for tests.
 */
export function epsCagrByDate(points: { date: string; eps: number | null }[]): number | null {
  const pts = points.filter((p) => p.date && p.eps != null && Number.isFinite(p.eps));
  if (pts.length < 2) return null;
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  if ((first.eps as number) <= 0 || (last.eps as number) <= 0) return null;
  const years = (Date.parse(last.date) - Date.parse(first.date)) / (365.25 * 86_400_000);
  if (!(years > 0.5)) return null;
  return round2((Math.pow((last.eps as number) / (first.eps as number), 1 / years) - 1) * 100);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// ─── Standalone pull (no database) ───────────────────────────────────

export interface RawPull {
  cash: CashFlowItem[];
  income: IncomeItem[];
  balance: BalanceItem[];
  profile: FmpProfile | null;
  analyst: AnalystEstimatesRow | null;
  prices: PriceHistoryPoint[];
  adjustedTtm: AdjustedEpsTtm | null;
  nextEarningsDate: string | null;
  splits: StockSplit[];
  /** Feeds that failed and matter (statements, profile, estimates, prices). */
  errors: string[];
  /** Optional feeds that failed (adjusted EPS, splits). */
  warnings: string[];
}

/** Fetch every feed for one symbol in parallel. Never throws: failures land in errors / warnings. */
export async function pullRaw(symbol: string, opts: IngestFundamentalsOptions): Promise<RawPull> {
  const upper = symbol.trim().toUpperCase();
  const errors: string[] = [];
  const warnings: string[] = [];
  const fail = <T,>(name: string, fallback: T, list = errors) => (err: unknown): T => {
    list.push(`${name}: ${errMessage(err)}`);
    return fallback;
  };
  const [cash, income, balance, profile, analyst, prices, earnings, splits] = await Promise.all([
    fetchCashFlow(upper, opts).catch(fail("cash-flow-statement", [] as CashFlowItem[])),
    fetchIncomeStatement(upper, opts).catch(fail("income-statement", [] as IncomeItem[])),
    fetchBalanceSheet(upper, opts).catch(fail("balance-sheet-statement", [] as BalanceItem[])),
    fetchProfile(upper, opts).catch(fail("profile", null)),
    fetchAnalystEstimates(upper, opts).catch(fail("analyst-estimates", null)),
    fetchHistoricalPriceEod(upper, backfillStartDate(opts), opts).catch(fail("historical-price-eod", [] as PriceHistoryPoint[])),
    fetchEarningsFeed(upper, opts).catch(fail("earnings", null, warnings)),
    fetchSplits(upper, opts).catch(fail("splits", [] as StockSplit[], warnings)),
  ]);
  return {
    cash,
    income,
    balance,
    profile,
    analyst,
    prices,
    adjustedTtm: earnings?.adjusted ?? null,
    nextEarningsDate: earnings?.nextEarningsDate ?? null,
    splits,
    errors,
    warnings,
  };
}
