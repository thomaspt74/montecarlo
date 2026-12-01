import { describe, expect, it } from "vitest";

import { latestQuarterValue, median, percentile, round2, sumTTM } from "./math";
import { makeQuarter } from "./test-fixtures";

describe("sumTTM", () => {
  it("sums the most-recent 4 quarters (most-recent-first order)", () => {
    const q = [
      makeQuarter("2026-06-30", { eps_diluted: 1.0 }),
      makeQuarter("2026-03-31", { eps_diluted: 0.9 }),
      makeQuarter("2025-12-31", { eps_diluted: 0.8 }),
      makeQuarter("2025-09-30", { eps_diluted: 0.7 }),
      makeQuarter("2025-06-30", { eps_diluted: 0.6 }),
    ];
    expect(sumTTM(q, "eps_diluted")).toBeCloseTo(3.4, 6);
  });

  it("returns null when fewer than 4 non-null values exist", () => {
    const q = [
      makeQuarter("2026-06-30", { eps_diluted: 1.0 }),
      makeQuarter("2026-03-31", { eps_diluted: null }),
      makeQuarter("2025-12-31", { eps_diluted: 0.8 }),
    ];
    expect(sumTTM(q, "eps_diluted")).toBeNull();
  });

  it("skips null values and takes the next available", () => {
    const q = [
      makeQuarter("2026-06-30", { revenue: 100 }),
      makeQuarter("2026-03-31", { revenue: null }),
      makeQuarter("2025-12-31", { revenue: 90 }),
      makeQuarter("2025-09-30", { revenue: 80 }),
      makeQuarter("2025-06-30", { revenue: 70 }),
    ];
    // takes 100, 90, 80, 70 = 340
    expect(sumTTM(q, "revenue")).toBe(340);
  });
});

describe("latestQuarterValue", () => {
  it("returns the first non-null value", () => {
    const q = [
      makeQuarter("2026-06-30", { total_equity: null }),
      makeQuarter("2026-03-31", { total_equity: 500 }),
    ];
    expect(latestQuarterValue(q, "total_equity")).toBe(500);
  });
});

describe("percentile", () => {
  it("linearly interpolates like numpy default", () => {
    // [10,20,30,40] p25 = 17.5, p50 = 25, p75 = 32.5
    expect(percentile([40, 10, 30, 20], 0.25)).toBeCloseTo(17.5, 6);
    expect(percentile([40, 10, 30, 20], 0.5)).toBeCloseTo(25, 6);
    expect(percentile([40, 10, 30, 20], 0.75)).toBeCloseTo(32.5, 6);
  });

  it("handles single-element and empty arrays", () => {
    expect(percentile([42], 0.25)).toBe(42);
    expect(percentile([], 0.5)).toBeNull();
  });

  it("median is p50", () => {
    expect(median([1, 2, 3])).toBe(2);
  });
});

describe("round2", () => {
  it("rounds to two decimals", () => {
    expect(round2(1.23456)).toBe(1.23);
    expect(round2(1.005)).toBeCloseTo(1.0, 1);
  });
});
