import { describe, expect, it } from "vitest";

import { computeAggregate, weightedMedian, type AggregateInputRow } from "./aggregate";

const NOW = new Date("2026-08-21T12:00:00Z");
const fresh = "2026-08-20T12:00:00Z";

function row(overrides: Partial<AggregateInputRow>): AggregateInputRow {
  return {
    method: "m",
    fair_low: 90,
    fair_mid: 100,
    fair_high: 110,
    confidence: "medium",
    computed_at: fresh,
    ...overrides,
  };
}

describe("weightedMedian", () => {
  it("takes the value where the running weight passes half", () => {
    expect(weightedMedian([])).toBeNull();
    expect(weightedMedian([{ v: 5, w: 1 }])).toBe(5);
    expect(weightedMedian([{ v: 1, w: 1 }, { v: 2, w: 1 }, { v: 3, w: 1 }])).toBe(2);
    expect(weightedMedian([{ v: 100, w: 1 }, { v: 200, w: 3 }])).toBe(200);
    // exactly half → average of the two neighbours
    expect(weightedMedian([{ v: 100, w: 2 }, { v: 200, w: 2 }])).toBe(150);
  });
});

describe("computeAggregate", () => {
  it("is a confidence-weighted median of the mids", () => {
    const rows = [
      row({ fair_mid: 200, confidence: "high" }), // weight 3
      row({ fair_mid: 100, confidence: "low" }), // weight 1
    ];
    const agg = computeAggregate(rows, 150, NOW);
    expect(agg.mid).toBe(200);
    expect(agg.contributing).toBe(2);
  });

  it("one extreme method no longer takes over (the review's worked example)", () => {
    const rows = [
      row({ method: "analyst_range", fair_mid: 110 }),
      row({ method: "dcf_forward", fair_mid: 120, confidence: "high" }),
      row({ method: "dcf_reverse", fair_mid: 120, confidence: "high" }),
      row({ method: "pe_vs_peers", fair_mid: 100 }),
      row({ method: "ev_ebitda_vs_peers", fair_mid: 95 }),
      row({ method: "ps_vs_peers", fair_mid: 90, confidence: "low" }),
      row({ method: "pb_vs_peers", fair_mid: 60, confidence: "low" }),
      row({ method: "fcf_yield", fair_mid: 40, confidence: "high" }),
      row({ method: "historical_pe_band", fair_mid: 105 }),
      row({ method: "peg", fair_mid: 600 }),
    ];
    const withPeg = computeAggregate(rows, 100, NOW).mid!;
    const without = computeAggregate(rows.filter((r) => r.method !== "peg"), 100, NOW).mid!;
    expect(withPeg).toBe(105);
    expect(without).toBe(100);
  });

  it("computes discount vs current price (+ve = undervalued)", () => {
    const agg = computeAggregate([row({ fair_mid: 120 })], 100, NOW);
    expect(agg.discountPct).toBe(20);
  });

  it("excludes rows with null mid", () => {
    const rows = [row({ fair_mid: null }), row({ fair_mid: 100, confidence: "high" })];
    const agg = computeAggregate(rows, 100, NOW);
    expect(agg.mid).toBe(100);
    expect(agg.contributing).toBe(1);
  });

  it("excludes stale rows (>8 days old)", () => {
    const rows = [
      row({ fair_mid: 100, computed_at: "2026-08-01T00:00:00Z" }),
      row({ fair_mid: 200, computed_at: fresh }),
    ];
    const agg = computeAggregate(rows, 100, NOW);
    expect(agg.mid).toBe(200);
    expect(agg.contributing).toBe(1);
  });

  it("an analyst target counts with weight 1 in either direction", () => {
    const down = computeAggregate(
      [row({ method: "pe_vs_peers", fair_mid: 100 }), row({ method: "analyst_range", fair_mid: 80, confidence: "high" })],
      100,
      NOW,
    );
    expect(down.mid).toBe(100); // weight 2 vs 1
    expect(computeAggregate([row({ method: "analyst_range", fair_mid: 80 })], 100, NOW).mid).toBe(80);
  });

  it("does not blend the reverse DCF", () => {
    const agg = computeAggregate(
      [row({ method: "dcf_forward", fair_mid: 200, confidence: "high" }), row({ method: "dcf_reverse", fair_mid: 200, confidence: "high" })],
      100,
      NOW,
    );
    expect(agg.contributing).toBe(1);
    expect(agg.excluded?.[0]?.method).toBe("dcf_reverse");
  });

  it("caps the FCF-yield weight at 1", () => {
    const agg = computeAggregate(
      [row({ method: "fcf_yield", fair_mid: 40, confidence: "high" }), row({ method: "pe_vs_peers", fair_mid: 100, confidence: "medium" })],
      100,
      NOW,
    );
    expect(agg.mid).toBe(100);
  });

  it("orders low ≤ mid ≤ high", () => {
    const agg = computeAggregate([row({ fair_low: null, fair_mid: 50, fair_high: null }), row({ fair_low: 120, fair_mid: 130, fair_high: 140, confidence: "low" })], 100, NOW);
    expect(agg.low!).toBeLessThanOrEqual(agg.mid!);
    expect(agg.high!).toBeGreaterThanOrEqual(agg.mid!);
  });

  it("lists excluded rows with a reason", () => {
    const agg = computeAggregate(
      [
        row({ method: "peg", fair_mid: null }),
        row({ method: "pe_vs_peers", fair_mid: 120, computed_at: "2026-08-01T00:00:00Z" }),
        row({ method: "fcf_yield", fair_mid: 100 }),
      ],
      100,
      NOW,
    );
    expect(agg.excluded).toEqual([
      { method: "peg", reason: "Method produced no value." },
      { method: "pe_vs_peers", reason: "Estimate older than 8 days." },
    ]);
  });

  it("returns all-null when nothing is usable", () => {
    const agg = computeAggregate([row({ fair_mid: null })], 100, NOW);
    expect(agg.mid).toBeNull();
    expect(agg.discountPct).toBeNull();
    expect(agg.contributing).toBe(0);
  });
});
