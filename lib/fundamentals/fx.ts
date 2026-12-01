/**
 * Put statement figures (EPS, revenue, …) on the USD tape.
 * Price history and analyst 12-month targets are already USD for US-listed names.
 * usd_per_unit = dollars for one unit of the statement currency (EUR ≈ 1.16, TWD ≈ 0.031).
 */

export type FxTable = Map<string, number>;

const USD_ALIASES = new Set(["USD", "USDT", "USDC"]);

export function normCcy(currency: string | null | undefined): string | null {
  const c = (currency ?? "").trim().toUpperCase();
  return c || null;
}

export function usdPerUnit(currency: string | null | undefined, rates: FxTable): number | null {
  const c = normCcy(currency);
  if (!c) return null;
  if (USD_ALIASES.has(c)) return 1;
  const r = rates.get(c);
  return r != null && Number.isFinite(r) && r > 0 ? r : null;
}

/** True when we can price this filer in USD (known USD, or we have an FX rate). */
export function canValueInUsd(currency: string | null | undefined, rates: FxTable): boolean {
  return usdPerUnit(currency, rates) != null;
}

export function toUsd(
  amount: number | null | undefined,
  currency: string | null | undefined,
  rates: FxTable,
): number | null {
  if (amount == null || !Number.isFinite(amount)) return null;
  const fx = usdPerUnit(currency, rates);
  if (fx == null) return null;
  return amount * fx;
}

export function scaleAmount(amount: number | null | undefined, fx: number): number | null {
  if (amount == null || !Number.isFinite(amount)) return null;
  return amount * fx;
}

const MONEY_KEYS = [
  "revenue",
  "gross_profit",
  "operating_income",
  "net_income",
  "eps_diluted",
  "free_cash_flow",
  "operating_cash_flow",
  "capex",
  "total_debt",
  "total_equity",
  "cash",
  "depreciation_amortization",
  "stock_based_comp",
] as const;

/** Scale statement money fields. Leaves share counts and dates alone. */
export function scaleStatementMoney<T>(row: T, fx: number): T {
  if (fx === 1) return row;
  const next = JSON.parse(JSON.stringify(row)) as Record<string, unknown>;
  for (const key of MONEY_KEYS) {
    const v = next[key];
    if (typeof v === "number" && Number.isFinite(v)) next[key] = v * fx;
  }
  return next as T;
}

const ANNUAL_MONEY = [
  "lastFyRevenue",
  "lastFyEps",
  "lastFyEpsGaap",
  "y1Revenue",
  "y2Revenue",
  "y1Eps",
  "y2Eps",
  "streetY1Eps",
  "streetY2Eps",
  "streetY1Rev",
  "streetY2Rev",
  "guideY1Eps",
  "guideY2Eps",
] as const;

/** Scale Forward Paths annuals EPS/revenue. Street 12-month PT stays USD. */
export function scaleAnnualsMoney<T>(annuals: T, fx: number): T {
  if (fx === 1) return annuals;
  const next = JSON.parse(JSON.stringify(annuals)) as Record<string, unknown>;
  for (const key of ANNUAL_MONEY) {
    const v = next[key];
    if (typeof v === "number" && Number.isFinite(v)) next[key] = v * fx;
  }
  return next as T;
}

export function invertUsdBase(unitsPerUsd: number): number | null {
  if (!(unitsPerUsd > 0) || !Number.isFinite(unitsPerUsd)) return null;
  return 1 / unitsPerUsd;
}
