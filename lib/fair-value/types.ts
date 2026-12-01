/**
 * Fair Value Analysis — shared types for the compute engine.
 * See docs/design/fair-value-analysis.md §6-8.
 */

export const FAIR_VALUE_METHODS = [
  "analyst_range",
  "dcf_forward",
  "dcf_reverse",
  "pe_vs_peers",
  "ev_ebitda_vs_peers",
  "ps_vs_peers",
  "pb_vs_peers",
  "peg",
  "fcf_yield",
  "historical_pe_band",
] as const;

export type FairValueMethod = (typeof FAIR_VALUE_METHODS)[number];

export type Confidence = "high" | "medium" | "low";

/** What each method returns. `low/mid/high` are null when inapplicable. */
export interface MethodResult {
  low: number | null;
  mid: number | null;
  high: number | null;
  confidence: Confidence;
  /** Method-specific inputs for audit + drill-in UI. Serialized to JSONB. */
  inputs: Record<string, unknown>;
  notes: string | null;
}

/**
 * Key under MethodResult.inputs (and the stored inputs JSONB) holding the
 * plain-English reason a method produced no value. Set by
 * buildFairValueRows for every row whose mid is null, so the UI can show
 * why a method was not used without a schema change.
 */
export const EXCLUDED_REASON_KEY = "excluded_reason";

/** One quarter of historical fundamentals (subset the methods consume). */
export interface QuarterFundamentals {
  period_end: string;
  revenue: number | null;
  operating_income: number | null;
  net_income: number | null;
  eps_diluted: number | null;
  free_cash_flow: number | null;
  total_debt: number | null;
  total_equity: number | null;
  cash: number | null;
  depreciation_amortization: number | null;
  /** Weighted-average diluted shares (split-adjusted on read). Optional for fixtures. */
  shares_diluted?: number | null;
  /** Stock-based compensation for the quarter (positive). Deducted from FCF in the DCF and FCF yield. Optional. */
  stock_based_comp?: number | null;
  /**
   * Date the figures became public (10-Q/10-K filing or accepted date).
   * Optional: not loaded yet. When missing, methods that pair fundamentals
   * with historical prices assume a publication lag (see
   * historical-pe-band.ts::publicationDate).
   */
  filing_date?: string | null;
  /** True when this quarter closes the fiscal year (10-K). Optional. */
  is_fiscal_year_end?: boolean | null;
}

export interface LiveFundamentals {
  market_cap: number | null;
  sector: string | null;
  industry: string | null;
  beta: number | null;
  /** Statement reporting currency (USD/TWD/EUR/…). Non-USD is converted onto the USD tape when FX is on file. */
  reported_currency: string | null;
}

export interface AnalystInputs {
  forward_eps: number | null;
  forward_revenue: number | null;
  forward_eps_growth_pct: number | null;
  forward_revenue_growth_pct: number | null;
  long_term_growth_pct: number | null;
  analyst_target_high: number | null;
  analyst_target_low: number | null;
  analyst_target_mean: number | null;
  analyst_count: number | null;
  /** When the target consensus was fetched (ISO). Optional; used for staleness. */
  fetched_at?: string | null;
}

/**
 * A peer used by the multiples methods. Multiples are computed directly
 * from market cap + TTM fundamentals (the live P/E-family columns are
 * unpopulated in the current ingest), so a peer carries the raw ratios we
 * derive plus a TTM revenue-growth number for the reverse-DCF plausibility
 * band.
 */
export interface PeerMetric {
  symbol: string;
  market_cap: number;
  pe: number | null; // market_cap / TTM net income
  ps: number | null; // market_cap / TTM revenue
  pb: number | null; // market_cap / total equity
  ev_ebitda: number | null; // (market_cap + net debt) / TTM EBITDA
  revenue_growth_pct: number | null; // TTM revenue YoY
}

/** Everything a method needs. Loaded once per symbol, shared by all methods. */
export interface ComputeInputs {
  symbol: string;
  /** Quarterly fundamentals, sorted MOST RECENT FIRST. */
  quarters: QuarterFundamentals[];
  live: LiveFundamentals | null;
  analyst: AnalystInputs | null;
  /** Daily closes, sorted OLDEST FIRST. */
  priceHistory: { d: string; close: number }[];
  /** Latest close — the current_price snapshot (design §11.1). */
  currentPrice: number;
  /** Decimal risk-free rate (e.g. 0.0427). */
  riskFreeRate: number;
  /** Industry peers (excludes the symbol itself). */
  peers: PeerMetric[];
  /** Where the peers came from: FMP industry peers, or same-industry names on the watchlist (fallback). */
  peerSource?: "fmp_peers" | "watchlist_industry";
  /**
   * Shares used for per-share values: the latest quarter's weighted diluted
   * shares (split-adjusted), else market_cap / currentPrice. Null when
   * neither is available. `sharesBasis` says which.
   */
  shares: number | null;
  sharesBasis?: "diluted" | "market_cap";
}

/** The shape written to trading.fair_value_estimates. */
export interface FairValueRow {
  symbol: string;
  method: FairValueMethod;
  fair_low: number | null;
  fair_mid: number | null;
  fair_high: number | null;
  current_price: number;
  discount_pct_to_mid: number | null;
  confidence: Confidence;
  inputs: Record<string, unknown>;
  notes: string | null;
}

/** A single method: pure function of the shared inputs. */
export type MethodFn = (inputs: ComputeInputs) => MethodResult;
