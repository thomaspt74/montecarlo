import { describe, expect, it } from "vitest";

import {
  cleanRatio,
  adjustPricesForSplits,
  detectSplitsFromShares,
  splitFactorBetween,
  mergeSplits,
  splitAdjust,
  type StockSplit,
} from "./split-adjust";

// NVDA as-reported around the 10:1 split effective 2024-06-10. Newest first,
// the order the read paths use.
const NVDA_RAW = [
  { period_end: "2024-10-27", eps_diluted: 0.78, shares_diluted: 24.774e9, revenue: 35.08e9 },
  { period_end: "2024-07-28", eps_diluted: 0.67, shares_diluted: 24.848e9, revenue: 30.04e9 },
  { period_end: "2024-04-28", eps_diluted: 5.98, shares_diluted: 2.489e9, revenue: 26.04e9 },
  { period_end: "2024-01-28", eps_diluted: 4.93, shares_diluted: 2.49e9, revenue: 22.1e9 },
  { period_end: "2023-10-29", eps_diluted: 3.71, shares_diluted: 2.494e9, revenue: 18.12e9 },
];
const NVDA_SPLIT: StockSplit = { date: "2024-06-10", numerator: 10, denominator: 1, source: "fmp" };

describe("splitAdjust — NVDA 10:1 (June 2024)", () => {
  it("restates pre-split EPS and shares onto the post-split basis", () => {
    const out = splitAdjust(NVDA_RAW, [NVDA_SPLIT]);
    expect(out.map((q) => q.period_end)).toEqual(NVDA_RAW.map((q) => q.period_end));
    expect(out[0]!.eps_diluted).toBe(0.78);
    expect(out[1]!.eps_diluted).toBe(0.67);
    expect(out[2]!.eps_diluted).toBeCloseTo(0.598, 6);
    expect(out[3]!.eps_diluted).toBeCloseTo(0.493, 6);
    expect(out[4]!.eps_diluted).toBeCloseTo(0.371, 6);
    expect(out[2]!.shares_diluted).toBeCloseTo(24.89e9, -6);
    expect(out[2]!.revenue).toBe(26.04e9); // non-per-share untouched
    // TTM EPS across the split is now sane (≈2.54, not 12.36)
    const ttm = out.slice(0, 4).reduce((s, q) => s + (q.eps_diluted ?? 0), 0);
    expect(ttm).toBeCloseTo(2.541, 3);
  });

  it("does not mutate stored rows", () => {
    splitAdjust(NVDA_RAW, [NVDA_SPLIT]);
    expect(NVDA_RAW[2]!.eps_diluted).toBe(5.98);
  });

  it("does not double-adjust when FMP already restated the history", () => {
    const restated = NVDA_RAW.map((q) =>
      q.period_end < "2024-06-10"
        ? { ...q, eps_diluted: q.eps_diluted / 10, shares_diluted: q.shares_diluted * 10 }
        : q,
    );
    const out = splitAdjust(restated, [NVDA_SPLIT]);
    expect(out[2]!.eps_diluted).toBeCloseTo(0.598, 6);
    expect(out[4]!.eps_diluted).toBeCloseTo(0.371, 6);
  });

  it("detects the split from the share jump when no split is listed", () => {
    const detected = detectSplitsFromShares(NVDA_RAW);
    expect(detected).toEqual([
      { date: "2024-07-28", numerator: 10, denominator: 1, source: "detected" },
    ]);
    const out = splitAdjust(NVDA_RAW, []);
    expect(out[2]!.eps_diluted).toBeCloseTo(0.598, 6);
  });

  it("listed split and detected jump are not applied twice", () => {
    const merged = mergeSplits([NVDA_SPLIT], detectSplitsFromShares(NVDA_RAW));
    expect(merged).toHaveLength(1);
    const out = splitAdjust(NVDA_RAW, [NVDA_SPLIT]);
    expect(out[4]!.eps_diluted).toBeCloseTo(0.371, 6);
  });

  it("without share counts a listed split is applied only when assumeUnadjusted", () => {
    const noShares = NVDA_RAW.map((q) => ({ ...q, shares_diluted: null }));
    expect(splitAdjust(noShares, [NVDA_SPLIT])[2]!.eps_diluted).toBe(5.98);
    expect(splitAdjust(noShares, [NVDA_SPLIT], { assumeUnadjusted: true })[2]!.eps_diluted).toBeCloseTo(0.598, 6);
  });

  it("rows missing shares follow their decided neighbours", () => {
    const partial = NVDA_RAW.map((q, i) => (i === 3 ? { ...q, shares_diluted: null } : q));
    expect(splitAdjust(partial, [NVDA_SPLIT])[3]!.eps_diluted).toBeCloseTo(0.493, 6);
  });
});

describe("split detection", () => {
  it("recognises clean ratios and inverses only", () => {
    expect(cleanRatio(10.02)).toBe(10);
    expect(cleanRatio(2)).toBe(2);
    expect(cleanRatio(0.1)).toBeCloseTo(0.1);
    expect(cleanRatio(1.4)).toBeNull();
    expect(cleanRatio(6)).toBeNull();
    expect(cleanRatio(1.02)).toBeNull();
  });

  it("detects a 1:10 reverse split and restates EPS upward", () => {
    const q = [
      { period_end: "2025-03-31", eps_diluted: -0.05, shares_diluted: 500e6 },
      { period_end: "2025-06-30", eps_diluted: -0.6, shares_diluted: 50e6 },
    ];
    expect(detectSplitsFromShares(q)).toEqual([
      { date: "2025-06-30", numerator: 1, denominator: 10, source: "detected" },
    ]);
    const out = splitAdjust(q, []);
    expect(out[0]!.eps_diluted).toBeCloseTo(-0.5, 6);
    expect(out[0]!.shares_diluted).toBeCloseTo(50e6, 0);
  });

  it("ordinary dilution is not a split", () => {
    const q = [
      { period_end: "2025-03-31", eps_diluted: 1, shares_diluted: 100e6 },
      { period_end: "2025-06-30", eps_diluted: 1, shares_diluted: 112e6 },
    ];
    expect(detectSplitsFromShares(q)).toEqual([]);
    expect(splitAdjust(q, [])).toEqual(q);
  });
});

describe("split detection needs EPS evidence", () => {
  it("does not treat an all-stock merger that doubles the share count as a split", () => {
    const q = [
      { period_end: "2025-03-31", eps_diluted: 1.0, shares_diluted: 100e6 },
      { period_end: "2025-06-30", eps_diluted: 0.95, shares_diluted: 200e6 },
    ];
    expect(detectSplitsFromShares(q)).toEqual([]);
    expect(splitAdjust(q, [])).toEqual(q);
  });
  it("still detects a 2:1 split when EPS halves", () => {
    const q = [
      { period_end: "2025-03-31", eps_diluted: 1.0, shares_diluted: 100e6 },
      { period_end: "2025-06-30", eps_diluted: 0.55, shares_diluted: 200e6 },
    ];
    expect(detectSplitsFromShares(q)).toHaveLength(1);
  });
});

describe("price basis", () => {
  const split = { date: "2024-06-10", numerator: 10, denominator: 1 };
  it("divides pre-split closes when the stored series jumps at the split", () => {
    const h = [{ d: "2024-06-06", close: 1200 }, { d: "2024-06-07", close: 1210 }, { d: "2024-06-10", close: 121.8 }];
    expect(adjustPricesForSplits(h, [split]).map((x) => x.close)).toEqual([120, 121, 121.8]);
  });
  it("leaves an already-adjusted (smooth) series alone", () => {
    const h = [{ d: "2024-06-07", close: 121 }, { d: "2024-06-10", close: 121.8 }];
    expect(adjustPricesForSplits(h, [split])).toEqual(h);
  });
  it("factors splits between two dates", () => {
    expect(splitFactorBetween([split], "2024-01-01", "2025-01-01")).toBe(10);
    expect(splitFactorBetween([split], "2024-06-10", "2025-01-01")).toBe(1);
    expect(splitFactorBetween([{ date: "2025-03-01", numerator: 1, denominator: 10 }], "2025-01-01", "2026-01-01")).toBeCloseTo(0.1);
  });
});
