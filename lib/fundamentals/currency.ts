/**
 * Statement-currency rule shared by fair value, the scorecard metrics, the pitch, the 2-year target and the
 * yield rank (2026-10 fundamentals accuracy review). PURE.
 *
 * Prices and market caps are USD; statements are in the reporting currency. Only a currency KNOWN to be USD lets
 * statement amounts be set against a price. Null/blank (a failed profile fetch, a legacy row) is "unknown" and is
 * treated like a foreign reporter everywhere, so a TWD filer is never read as dollars.
 */
export type ReportedCurrencyStatus = "usd" | "foreign" | "unknown";

/** Classify a stored statement currency. Null/blank is UNKNOWN, never USD. Trims and upper-cases. */
export function reportedCurrencyStatus(currency: string | null | undefined): ReportedCurrencyStatus {
  const c = (currency ?? "").trim().toUpperCase();
  if (c === "") return "unknown";
  return c === "USD" ? "usd" : "foreign";
}

export const isUsdReporter = (currency: string | null | undefined): boolean => reportedCurrencyStatus(currency) === "usd";
