import { describe, expect, it } from "vitest";

import { normalizeVol, simulateTerminalPrices } from "./simulate";

describe("simulateTerminalPrices", () => {
  it("centers P50 on the consensus target", () => {
    const out = simulateTerminalPrices({
      spot: 200,
      target: 5277,
      vol: 0.4,
      years: 2,
      n: 8000,
      seed: 7,
    });
    expect(out.p50).toBeGreaterThan(5000);
    expect(out.p50).toBeLessThan(5600);
    expect(out.p10).toBeLessThan(out.p50);
    expect(out.p90).toBeGreaterThan(out.p50);
    expect(out.bins.length).toBe(40);
    expect(out.bins.reduce((sum, bin) => sum + bin.count, 0)).toBeGreaterThan(7000);
  });

  it("widens the wings when vol rises", () => {
    const tight = simulateTerminalPrices({ spot: 100, target: 150, vol: 0.2, n: 6000, seed: 3 });
    const wide = simulateTerminalPrices({ spot: 100, target: 150, vol: 0.6, n: 6000, seed: 3 });
    expect(wide.p90 - wide.p10).toBeGreaterThan(tight.p90 - tight.p10);
  });
});

describe("normalizeVol", () => {
  it("accepts a fraction or a percent", () => {
    expect(normalizeVol(0.32)).toBeCloseTo(0.32);
    expect(normalizeVol(32)).toBeCloseTo(0.32);
    expect(normalizeVol(0)).toBeNull();
    expect(normalizeVol(null)).toBeNull();
  });
});
