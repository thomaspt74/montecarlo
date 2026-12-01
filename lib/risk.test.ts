import { describe, expect, it } from "vitest";

import { simulateRisk } from "./risk";

describe("simulateRisk", () => {
  const r = simulateRisk({ spot: 100, target: 150, vol: 0.35 });

  it("starts every path at today's price and centres the end on the target", () => {
    expect(r.fan[0]).toEqual({ month: 0, p10: 100, p25: 100, p50: 100, p75: 100, p90: 100 });
    expect(r.fan.at(-1)!.month).toBe(24);
    expect(r.fan.at(-1)!.p50 / 150).toBeCloseTo(1, 1);
    expect(r.probAtOrAboveTarget).toBeCloseTo(0.5, 1);
  });

  it("keeps the bands ordered and widening", () => {
    for (const f of r.fan) {
      expect(f.p10).toBeLessThanOrEqual(f.p25);
      expect(f.p25).toBeLessThanOrEqual(f.p50);
      expect(f.p50).toBeLessThanOrEqual(f.p75);
      expect(f.p75).toBeLessThanOrEqual(f.p90);
    }
    expect(r.fan[24]!.p90 - r.fan[24]!.p10).toBeGreaterThan(r.fan[6]!.p90 - r.fan[6]!.p10);
  });

  it("orders the loss chances: below today ≥ down 30 % ≥ down 50 %, and touching −30 % ≥ ending there", () => {
    expect(r.probBelowToday).toBeGreaterThanOrEqual(r.probDown30);
    expect(r.probDown30).toBeGreaterThanOrEqual(r.probDown50);
    expect(r.probEverDown30).toBeGreaterThanOrEqual(r.probDown30);
    expect(r.severeMaxDrawdown).toBeGreaterThanOrEqual(r.medianMaxDrawdown);
  });

  it("matches the textbook chance of ending below today", () => {
    // P(S_T < spot) = Φ(−ln(target/spot) / (σ√T)) = Φ(−0.405 / 0.495) ≈ 0.206
    expect(r.probBelowToday).toBeCloseTo(0.206, 1);
  });

  it("shows more risk with more volatility, and is repeatable", () => {
    const wild = simulateRisk({ spot: 100, target: 150, vol: 0.7 });
    expect(wild.probBelowToday).toBeGreaterThan(r.probBelowToday);
    expect(wild.medianMaxDrawdown).toBeGreaterThan(r.medianMaxDrawdown);
    expect(simulateRisk({ spot: 100, target: 150, vol: 0.35 })).toEqual(r);
  });

  it("rejects unusable inputs", () => {
    expect(() => simulateRisk({ spot: 0, target: 150, vol: 0.35 })).toThrow();
    expect(() => simulateRisk({ spot: 100, target: 150, vol: 0 })).toThrow();
  });
});
