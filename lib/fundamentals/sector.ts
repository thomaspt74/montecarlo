/**
 * Sector classes for valuation and scoring (2026-10 fundamentals accuracy review).
 *
 * FMP's profile gives `sector` ("Financial Services", "Real Estate", "Utilities", …) and `industry`
 * ("Banks - Regional", "REIT - Industrial", "Insurance - Life", …). Several methods and scorecard rows are
 * meaningless for some of these businesses:
 *  - banks / insurers / other financials: free cash flow, EBITDA and "debt" are not operating concepts
 *    (deposits and float are the business), gross margin reads ~100 %;
 *  - REITs: GAAP earnings are depressed by real-estate depreciation, they fund growth by issuing equity;
 *  - utilities: regulated, permanently levered — net debt / FCF of 6–10× is normal.
 */

export type SectorClass = "bank" | "insurance" | "financial" | "reit" | "utility" | "other";

/**
 * Financial Services companies whose earnings are fees on a network or a data product, not a spread on a balance
 * sheet: FMP files Visa, Mastercard and PayPal under "Financial - Credit Services" next to the card lenders, so they
 * are named here. They value like any other business (FCF, EBITDA, sales all mean something).
 */
const FEE_BUSINESS_SYMBOLS = new Set([
  "V", "MA", "PYPL", "FI", "FIS", "GPN", "FOUR", "TOST", "AFRM", "XYZ", "SQ", "WEX", "FLT", "CPAY", "JKHY", "BR",
]);

/**
 * Which valuation family a company belongs to. Only balance-sheet lenders and risk carriers are "bank" /
 * "insurance" / "financial": banks, insurers, mortgage and consumer lenders, brokers and investment banks,
 * financial conglomerates. Exchanges and data vendors (SPGI, MCO, CME, ICE, MSCI), asset managers (BX, KKR, BLK)
 * and payment networks (V, MA, PYPL) are "other" — they are fee businesses with real free cash flow.
 */
export function sectorClass(
  sector: string | null | undefined,
  industry: string | null | undefined,
  symbol?: string | null,
): SectorClass {
  const s = (sector ?? "").toLowerCase();
  const i = (industry ?? "").toLowerCase();
  if (i.includes("reit") || (s.includes("real estate") && !i.includes("services") && !i.includes("development"))) return "reit";
  if (s.includes("financial")) {
    if (i.includes("bank") && !i.includes("investment")) return "bank";
    if (i.includes("insurance")) return "insurance";
    if (symbol && FEE_BUSINESS_SYMBOLS.has(symbol.trim().toUpperCase())) return "other";
    if (
      i.includes("data") ||
      i.includes("exchange") ||
      i.includes("asset management") ||
      i.includes("shell compan") ||
      i.includes("financial - transaction") ||
      i.includes("information")
    ) {
      return "other";
    }
    // Credit services, mortgages, capital markets / brokers, investment banking, conglomerates, and anything
    // unrecognised in the sector: treat as a balance-sheet business.
    return "financial";
  }
  if (s.includes("utilit")) return "utility";
  return "other";
}

export const isFinancialClass = (c: SectorClass) => c === "bank" || c === "insurance" || c === "financial";

export const SECTOR_LABEL: Record<SectorClass, string> = {
  bank: "banks",
  insurance: "insurers",
  financial: "financial companies",
  reit: "REITs",
  utility: "utilities",
  other: "this company",
};

/**
 * Fair-value methods that do not apply to a sector class, with the reason shown in the UI.
 *  - financials: only book value, earnings and analyst targets mean anything;
 *  - REITs: earnings-based methods understate them (depreciation); cash-flow and asset methods stay;
 *  - everyone except financials and utilities: price-to-book is a buyback/goodwill artefact.
 */
export function methodNotApplicable(method: string, c: SectorClass): string | null {
  if (isFinancialClass(c)) {
    if (["dcf_forward", "dcf_reverse", "fcf_yield", "ev_ebitda_vs_peers", "ps_vs_peers"].includes(method)) {
      return `Not used for ${SECTOR_LABEL[c]}: free cash flow, EBITDA and sales do not measure their earnings power.`;
    }
    return null;
  }
  if (c === "reit") {
    if (["pe_vs_peers", "peg", "historical_pe_band", "pb_vs_peers"].includes(method)) {
      return "Not used for REITs: depreciation makes GAAP earnings and book value understate them.";
    }
    return null;
  }
  if (method === "pb_vs_peers" && c !== "utility") {
    return "Price-to-book is only used for financials and utilities; for other companies book value mostly reflects buybacks and goodwill.";
  }
  return null;
}
