/**
 * method-meta.ts — plain-English descriptions of each fair-value method and
 * a glossary, for the detailed "full working" view on
 * /fundamentals/[symbol].
 *
 * Audience: a retail investor, not an analyst. NO internal jargon (no data-
 * vendor names, no DB table names). Sources are described generically:
 *   - "company financial statements" (income statement / balance sheet / cash flow)
 *   - "analyst consensus (Wall Street)"
 *   - "daily share prices"
 *   - "market-data feed"
 */

import type { FairValueMethod } from "./types";

export interface MethodMeta {
  /** Short human label (matches the results-table label). */
  label: string;
  /** One or two sentences: what the method is and what it answers. */
  whatItIs: string;
  /** The calculation in words / a compact expression. */
  formula: string;
  /** Where the numbers come from, in plain language. */
  source: string;
}

export const METHOD_META: Record<FairValueMethod, MethodMeta> = {
  analyst_range: {
    label: "Analyst targets",
    whatItIs:
      "The 12-month price targets published by professional analysts who cover the stock. It's the market's own crowd-sourced opinion of where the price is headed.",
    formula:
      "Low = lowest analyst target · Mid = average target · High = highest target.",
    source: "Analyst consensus (Wall Street).",
  },
  dcf_forward: {
    label: "DCF (forward)",
    whatItIs:
      "A discounted-cash-flow model: it projects the company's free cash flow forward for ten years, then discounts every future dollar back to today's value. The result is what the business is intrinsically worth based on the cash it can generate.",
    formula:
      "Take this year's free cash flow minus stock-based pay, grow it for 10 years (the early rate for years 1-3, fading to a 2.5% long-run rate by year 10), discount each year back to today, add a terminal value for everything beyond year 10, add the company's cash, then divide by the number of diluted shares. Debt is not subtracted because the cash flow is already after interest. Low/mid/high come from bearish/base/bullish growth-and-discount assumptions. Not used for banks and insurers.",
    source:
      "Company financial statements (free cash flow, stock-based pay, cash) plus analyst growth estimates.",
  },
  dcf_reverse: {
    label: "DCF (reverse)",
    whatItIs:
      "The discounted-cash-flow model run backwards. Instead of assuming a growth rate, it asks: what growth rate does today's share price already imply? Then it checks whether that implied growth is realistic.",
    formula:
      "Solve for the growth rate that makes the model's value equal the current price (the 'priced-in' growth). Then value the company at a plausible low/typical/high growth rate to get the low/mid/high range. Shown for the priced-in growth; it is not part of the blended fair value because it uses the same cash flows as the forward DCF.",
    source:
      "Company financial statements plus the stock's current price and its history of growth.",
  },
  pe_vs_peers: {
    label: "P/E vs peers",
    whatItIs:
      "Compares the stock's price-to-earnings ratio against similar companies in the same industry. If peers trade at 20x earnings and this company earns the same per share, a fair price is roughly 20x its earnings.",
    formula:
      "Fair price = the company's earnings per share × the peer group's price-to-earnings ratio (low/typical/high across peers).",
    source:
      "Company financial statements (earnings) and a market-data feed (peer valuations).",
  },
  ev_ebitda_vs_peers: {
    label: "EV/EBITDA vs peers",
    whatItIs:
      "Compares the company's enterprise value relative to its operating profit (EBITDA) against peers. EV/EBITDA is capital-structure-neutral, so it's useful when companies carry different amounts of debt.",
    formula:
      "Apply the peer group's EV-to-EBITDA multiple to this company's EBITDA to get enterprise value, adjust for net debt, then divide by shares (low/typical/high across peers).",
    source:
      "Company financial statements (operating profit, depreciation, debt) and a market-data feed (peer valuations).",
  },
  ps_vs_peers: {
    label: "P/S vs peers",
    whatItIs:
      "Compares the stock's price-to-sales ratio against peers. Useful for companies with thin or negative earnings, where price-to-earnings breaks down but revenue is still meaningful.",
    formula:
      "Fair price = the company's revenue per share × the peer group's price-to-sales ratio (low/typical/high across peers).",
    source:
      "Company financial statements (revenue) and a market-data feed (peer valuations).",
  },
  pb_vs_peers: {
    label: "P/B vs peers",
    whatItIs:
      "Compares the stock's price-to-book ratio (price relative to net assets on the balance sheet) against peers. Used only for banks, insurers, other financials and utilities; for other companies book value mostly reflects buybacks and goodwill.",
    formula:
      "Fair price = the company's book value per share × the peer group's price-to-book ratio (low/typical/high across peers).",
    source:
      "Company financial statements (shareholder equity) and a market-data feed (peer valuations).",
  },
  peg: {
    label: "PEG",
    whatItIs:
      "The Peter Lynch rule of thumb: a fairly-priced growth stock should have a price-to-earnings ratio roughly equal to its earnings-growth rate (a PEG of about 1). It links the multiple you pay to how fast the company is growing.",
    formula:
      "Fair price-to-earnings ratio = the forward growth rate, capped at 30. Fair price = forward earnings per share × that ratio (× 0.8 for the cheap end, × 1.5 for the rich end). Not used when trailing earnings are negative (turnarounds) or growth is below 8% (slow growers), where the rule breaks down.",
    source:
      "Analyst consensus (forward earnings and growth).",
  },
  fcf_yield: {
    label: "FCF yield",
    whatItIs:
      "Treats the stock like a bond: the free cash flow it produces is the 'coupon', and the question is what yield an investor should demand above safe Treasuries. A higher required yield means a lower fair price.",
    formula:
      "Fair value = (free cash flow minus stock-based pay) ÷ (Treasury yield + a required equity premium), plus cash, divided by shares. A larger premium gives the low end, a smaller premium the high end. It assumes no growth, so it understates growing companies and counts for little in the blend.",
    source:
      "Company financial statements (free cash flow, stock-based pay, cash) and the current 10-year Treasury yield.",
  },
  historical_pe_band: {
    label: "Historical P/E band",
    whatItIs:
      "Uses the stock's own five-year trading history as the yardstick instead of peers. It asks what price-to-earnings ratio this specific company has typically commanded, and applies that to today's earnings.",
    formula:
      "Fair price = current earnings per share × the stock's own historical price-to-earnings ratio (low/typical/high over up to five years). Days when the ratio was above 100 (depressed earnings) are left out.",
    source:
      "Daily share prices (five years) and company financial statements (earnings).",
  },
};

export interface GlossaryTerm {
  term: string;
  def: string;
}

export const GLOSSARY: GlossaryTerm[] = [
  {
    term: "Fair value",
    def: "An estimate of what a stock is actually worth, independent of its current market price. We show a range, never a single number.",
  },
  {
    term: "TTM",
    def: "Trailing twelve months — the most recent four quarters added together, so the figure reflects a full year up to today.",
  },
  {
    term: "Free cash flow (FCF)",
    def: "The cash a business generates after paying for the investments needed to keep running. It's the money genuinely available to owners.",
  },
  {
    term: "DCF",
    def: "Discounted cash flow — a model that adds up all the cash a company is expected to produce in the future, discounting later years because a dollar today is worth more than a dollar tomorrow.",
  },
  {
    term: "WACC / discount rate",
    def: "The annual rate used to shrink future cash back to today's value. A higher rate means future cash is worth less now, which lowers the estimated value.",
  },
  {
    term: "Terminal value",
    def: "The estimated worth of all the cash flows beyond the explicit forecast (after year 10), assuming the company settles into a slow, steady growth rate.",
  },
  {
    term: "Net cash / net debt",
    def: "Cash and investments minus total debt. Net cash (a surplus) is added to the business value; net debt (a shortfall) is subtracted.",
  },
  {
    term: "EPS",
    def: "Earnings per share — the company's net profit divided by the number of shares outstanding.",
  },
  {
    term: "EBITDA",
    def: "Earnings before interest, taxes, depreciation, and amortization — a rough proxy for a company's core operating profitability.",
  },
  {
    term: "P/E, P/S, P/B",
    def: "Price relative to earnings (P/E), to sales/revenue (P/S), and to book value / net assets (P/B). Common ways to compare how expensive stocks are.",
  },
  {
    term: "EV/EBITDA",
    def: "Enterprise value divided by EBITDA. Because enterprise value includes debt, it lets you compare companies with different debt loads on an even footing.",
  },
  {
    term: "PEG",
    def: "The price-to-earnings ratio divided by the earnings-growth rate. A PEG near 1 is often considered fairly priced for a growing company.",
  },
  {
    term: "Percentile",
    def: "Where a value sits within a group. The 25th percentile is the low end, the 50th (median) is the middle, and the 75th is the high end.",
  },
  {
    term: "Confidence weight",
    def: "How much each method counts toward the blended answer, based on how much reliable data backs it: high counts 3×, medium 2×, low 1×.",
  },
];
