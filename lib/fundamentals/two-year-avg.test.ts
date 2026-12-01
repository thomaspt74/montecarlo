import { describe, expect, it } from "vitest";
import { blendTwoYearPrices, consensusQuote, CONSENSUS_DISCOUNT, pertTarget, volAwareDiscount } from "./two-year-avg";

describe("pertTarget", () => {
  it("prices the two-year outlook as (bull + 4*base + bear) / 6", () => {
    expect(pertTarget({ bull: 674.61, base: 367.16, bear: 157.59 })).toBe(383.47);
  });

  it("returns null unless bull, base, and bear are all positive", () => {
    expect(pertTarget({ bull: 674.61, base: 367.16, bear: null })).toBeNull();
    expect(pertTarget(null)).toBeNull();
  });
});

describe("consensusQuote", () => {
  it("without vol: discounts the outlook target 25% and spreads it by (bull − bear) / 6", () => {
    expect(consensusQuote({ bull: 674.61, base: 367.16, bear: 157.59 })).toEqual({
      target: 383.47,
      discountPrice: 287.6,
      discountRate: 0.25,
      bandLow: 297.3,
      bandHigh: 469.64,
    });
  });

  it("returns null when a leg is missing", () => {
    expect(consensusQuote({ bull: 674.61, base: 367.16, bear: null })).toBeNull();
  });

  it("volatility-aware discount: clamp(0.5 × σ, 10 %, 40 %); fallback 25 % with no vol", () => {
    expect(volAwareDiscount(null)).toBe(CONSENSUS_DISCOUNT);
    expect(volAwareDiscount(0)).toBe(CONSENSUS_DISCOUNT);
    expect(volAwareDiscount(0.1)).toBe(0.1); // 5 % → floor
    expect(volAwareDiscount(0.5)).toBeCloseTo(0.25, 10);
    expect(volAwareDiscount(0.6)).toBeCloseTo(0.3, 10);
    expect(volAwareDiscount(1.2)).toBe(0.4); // 60 % → cap
    const q = consensusQuote({ bull: 120, base: 100, bear: 80 }, { sigmaAnnual: 0.6 });
    expect(q?.target).toBe(100);
    expect(q?.discountRate).toBeCloseTo(0.3, 10);
    expect(q?.discountPrice).toBe(70);
  });
});

describe("blendTwoYearPrices", () => {
  it("averages every finite bull, base, and bear price in cents", () => {
    const blend = blendTwoYearPrices({
      street: { bull: 120, base: 100, bear: 80 },
      grid: { bull: 130, base: 110, bear: 90 },
    });
    expect(blend.error).toBeNull();
    expect(blend.n).toBe(6);
    expect(blend.price).toBe(105);
    expect(blend.bullAvg).toBe(125);
    expect(blend.bearAvg).toBe(85);
  });

  it("averages the three Our 2-year prices shown on Forward Paths", () => {
    const blend = blendTwoYearPrices({
      street: { bull: 446.4, base: 261, bear: 96 },
    });
    expect(blend.n).toBe(3);
    expect(blend.price).toBe(267.8);
    expect(blend.components.map((c) => c.price)).toEqual([446.4, 261, 96]);
  });

  it("uses three prices when only one set exists", () => {
    const blend = blendTwoYearPrices({
      street: { bull: 30.1, base: 20.2, bear: 10.3 },
      grid: null,
    });
    expect(blend.n).toBe(3);
    expect(blend.price).toBe(20.2);
  });

  it("drops non-finite, zero, and negative prices", () => {
    const blend = blendTwoYearPrices({
      street: { bull: 40, base: Number.NaN, bear: 0 },
      grid: { bull: 50, base: null, bear: -5 },
    });
    expect(blend.error).toBeNull();
    expect(blend.n).toBe(2);
    expect(blend.price).toBe(45);
    expect(blend.components.map((c) => c.price).sort((a, b) => a - b)).toEqual([40, 50]);
  });

  it("returns no_paths when neither set was produced", () => {
    const blend = blendTwoYearPrices({ street: null, grid: null });
    expect(blend.error).toBe("no_paths");
    expect(blend.price).toBeNull();
    expect(blend.n).toBe(0);
  });

  it("returns need_2_prices when a set exists but fewer than two prices are finite", () => {
    const blend = blendTwoYearPrices({
      street: { bull: 10, base: null, bear: null },
      grid: { bull: null, base: null, bear: null },
    });
    expect(blend.error).toBe("need_2_prices");
    expect(blend.price).toBeNull();
  });
});
