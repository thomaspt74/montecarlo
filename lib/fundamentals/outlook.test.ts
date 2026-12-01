import { describe, expect, it } from "vitest";

import { alignEpsBasis, EPS_BASIS_MISMATCH_FLAG } from "./eps-basis";
import { computeTwoYearOutlook, growthSpread, impliedCagr, scenarioGrowth, type OutlookInput } from "./outlook";

const BASE: OutlookInput = {
  currentPrice: 100,
  forwardEps: 5,
  forwardEpsGrowthPct: 25,
  longTermGrowthPct: 20,
  peTrailing: 22,
  ownPe: { p25: 18, p50: 22, p75: 28 },
  peerPe: { p25: 15, p50: 20, p75: 26 },
  revenueGrowthPoints: [10, 14, 18, 22, 26, 30, 24, 20],
  analyst12m: { low: 90, mean: 120, high: 150, count: 30 },
  analyst2y: { low: 110, high: 180 },
};

describe("computeTwoYearOutlook", () => {
  it("simulates bear / base / bull (P10 / P50 / P90) from consensus EPS, growth and the own P/E band", () => {
    const o = computeTwoYearOutlook(BASE);
    expect(o.ok).toBe(true);
    if (!o.ok) return;
    expect(o.growthSource).toBe("long_term");
    expect(o.multipleSource).toBe("own_history");
    expect(o.multiples).toEqual({ bear: 18, base: 22, bull: 28 });
    const [bear, base, bull] = o.scenarios;
    // median path ≈ consensus: 5 × 1.20 = 6 EPS × 22 = 132
    expect(base!.price).toBeGreaterThan(132 * 0.95);
    expect(base!.price).toBeLessThan(132 * 1.05);
    expect(base!.multiple).toBeGreaterThan(20);
    expect(base!.multiple).toBeLessThan(24);
    expect(base!.impliedCagrPct).toBeCloseTo((Math.sqrt(base!.price / 100) - 1) * 100, 0);
    // every row is EPS × P/E = price
    for (const sc of o.scenarios) expect(sc.eps2y * sc.multiple).toBeCloseTo(sc.price, -1);
    expect(bear!.price).toBeLessThan(base!.price);
    expect(bull!.price).toBeGreaterThan(base!.price);
    expect(bear!.multiple).toBeLessThan(base!.multiple);
    expect(bull!.multiple).toBeGreaterThan(base!.multiple);
    // the stored distribution
    const sim = o.simulation!;
    expect(sim.method).toBe("monte_carlo");
    expect(sim.paths).toBe(20_000);
    expect(sim.p10).toBe(bear!.price);
    expect(sim.p50).toBe(base!.price);
    expect(sim.p90).toBe(bull!.price);
    expect(sim.p25).toBeLessThan(sim.p50);
    expect(sim.p75).toBeGreaterThan(sim.p50);
    expect(sim.probLoss).toBeGreaterThan(0);
    expect(sim.probLoss).toBeLessThan(0.5);
    expect(sim.bins.reduce((a, b) => a + b.count, 0)).toBeGreaterThan(19_000);
    // sensitivity: per P/E turn = base EPS; per 5 growth points = 5 × 0.05 × 22 = 5.5
    expect(o.sensitivity.perPeTurn).toBe(6);
    expect(o.sensitivity.perFiveGrowthPoints).toBe(5.5);
    expect(o.sensitivity.multipleShareOfSpread).toBeGreaterThan(0.5);
  });

  it("N/A without a positive next-year EPS", () => {
    expect(computeTwoYearOutlook({ ...BASE, forwardEps: null }).ok).toBe(false);
    expect(computeTwoYearOutlook({ ...BASE, forwardEps: -1 }).ok).toBe(false);
  });

  it("falls back: next-FY growth, then flat; peers, then trailing P/E, then defaults", () => {
    const a = computeTwoYearOutlook({ ...BASE, longTermGrowthPct: null });
    expect(a.ok && a.growthSource).toBe("next_fy");
    const b = computeTwoYearOutlook({ ...BASE, longTermGrowthPct: null, forwardEpsGrowthPct: null });
    expect(b.ok && b.growthSource).toBe("assumed_flat");
    expect(b.ok && Math.abs(b.scenarios[1]!.eps2y / 5 - 1)).toBeLessThan(0.05);
    const c = computeTwoYearOutlook({ ...BASE, ownPe: null });
    expect(c.ok && c.multipleSource).toBe("peers");
    expect(c.ok && c.multiples!.base).toBe(20);
    const d = computeTwoYearOutlook({ ...BASE, ownPe: null, peerPe: null, peTrailing: 60, currentPrice: 250 }); // 50× forward: not distorted
    expect(d.ok && d.multipleSource).toBe("trailing_pe");
    expect(d.ok && d.multiples!.base).toBe(40); // clamped to 40 for a last-resort base
    // a trailing P/E more than 2× the forward one (60× vs 20×) falls back to the forward P/E
    const d2 = computeTwoYearOutlook({ ...BASE, ownPe: null, peerPe: null, peTrailing: 60 });
    expect(d2.ok && d2.baseAnchor).toBe("forward_pe");
    expect(d2.ok && d2.multiples!.base).toBe(20);
    // no trailing P/E, band or peers: today's forward P/E (100 / 5 = 20×) when there is a price …
    const f = computeTwoYearOutlook({ ...BASE, ownPe: null, peerPe: null, peTrailing: null, currentPrice: 150 });
    expect(f.ok && f.baseAnchor).toBe("forward_pe");
    expect(f.ok && f.multiples!.base).toBe(30);
    // … and the default only with no price at all
    const e = computeTwoYearOutlook({ ...BASE, ownPe: null, peerPe: null, peTrailing: null, currentPrice: null });
    expect(e.ok && e.multipleSource).toBe("default");
  });

  it("a premium stock's bear multiple drops to the peer median when its own band sits above every peer", () => {
    const o = computeTwoYearOutlook({ ...BASE, ownPe: { p25: 40, p50: 50, p75: 60 }, peerPe: { p25: 15, p50: 20, p75: 26 } });
    expect(o.ok && o.multiples!.bear).toBe(20);
    expect(o.ok && o.multiples!.base).toBe(40); // today's 22× P/E anchored at the band floor
  });

  it("growth is clamped to −20 %…+80 % and multiples to 5…150×", () => {
    const o = computeTwoYearOutlook({ ...BASE, longTermGrowthPct: 250, ownPe: { p25: 90, p50: 120, p75: 200 }, peerPe: null, peTrailing: 120 });
    expect(o.ok && o.consensusGrowthPct).toBe(80);
    expect(o.ok && o.multiples!.bull).toBe(150);
    expect(o.ok && Math.max(...o.scenarios.map((x) => x.multiple))).toBeLessThanOrEqual(150);
    expect(o.ok && Math.max(...o.scenarios.map((x) => x.growthPct))).toBeLessThanOrEqual(80);
  });

  it("base multiple anchors on today's trailing P/E held inside the own band (NVDA: median 51 vs 28 today → 39, the band floor)", () => {
    const o = computeTwoYearOutlook({ ...BASE, ownPe: { p25: 39, p50: 51, p75: 61 }, peTrailing: 28 });
    expect(o.ok && o.multiples!.base).toBe(39);
    const hi = computeTwoYearOutlook({ ...BASE, ownPe: { p25: 39, p50: 51, p75: 61 }, peTrailing: 45, currentPrice: 225 });
    expect(hi.ok && hi.multiples!.base).toBe(45);
    expect(hi.ok && hi.baseAnchor).toBe("trailing_pe");
  });

  it("an own band that is distorted (median > 3× peers, or > 150×) is discarded for peers (SMTC: 202–254× from impairment years)", () => {
    const o = computeTwoYearOutlook({ ...BASE, ownPe: { p25: 202, p50: 234, p75: 254 }, peerPe: { p25: 21.7, p50: 44.5, p75: 78 }, peTrailing: 123 });
    expect(o.ok && o.multipleSource).toBe("peers");
    expect(o.ok && o.ownBandDiscarded).toBe(true);
    expect(o.ok && o.multiples!.base).toBe(44.5);
    expect(o.ok && o.assumptions.join(" ")).toMatch(/discarded as distorted/);
  });

  it("flags a base case that is a re-rating bet: base multiple > 2× today's forward P/E (NVDA-style) or < ½ of it (TSLA-style)", () => {
    const up = computeTwoYearOutlook({ ...BASE, currentPrice: 222, forwardEps: 15.7, ownPe: { p25: 39, p50: 51, p75: 61 }, peTrailing: 28 });
    expect(up.ok && up.forwardPeToday).toBeCloseTo(14.1, 0);
    expect(up.ok && up.caution).toMatch(/re-rating UP/);
    const down = computeTwoYearOutlook({ ...BASE, currentPrice: 364, forwardEps: 2.27, ownPe: null, peerPe: null, peTrailing: 337 });
    expect(down.ok && down.multipleSource).toBe("trailing_pe");
    expect(down.ok && down.caution).toMatch(/compression bet/);
    const fine = computeTwoYearOutlook(BASE); // 100 / 5 = 20× forward vs 22× base
    expect(fine.ok && fine.caution).toBeNull();
  });

  it("helpers: spread caps at 20 points and defaults to 10 with few points; CAGR needs a price", () => {
    expect(growthSpread([1, 2, 3])).toBe(10);
    expect(growthSpread([0, 100, 0, 100, 0, 100])).toBe(20);
    expect(impliedCagr(null, 120)).toBeNull();
    expect(impliedCagr(100, 121)).toBe(10);
  });

  it("bear ≤ base ≤ bull growth and price for negative, zero and positive growth", () => {
    for (const lt of [-30, -15, -8, -1, 0, 1, 5, 20, 60, 90]) {
      const o = computeTwoYearOutlook({ ...BASE, longTermGrowthPct: lt });
      expect(o.ok).toBe(true);
      if (!o.ok) continue;
      const [bear, base, bull] = o.scenarios;
      expect(bear!.growthPct).toBeLessThanOrEqual(base!.growthPct);
      expect(base!.growthPct).toBeLessThanOrEqual(bull!.growthPct);
      expect(bear!.price).toBeLessThanOrEqual(base!.price);
      expect(base!.price).toBeLessThanOrEqual(bull!.price);
    }
  });

  it("negative growth: bear is worse than base (old g/2 made bear −5 % beat base −10 %)", () => {
    const o = computeTwoYearOutlook({ ...BASE, longTermGrowthPct: -10 });
    expect(o.ok && o.scenarios[0]!.growthPct).toBeLessThan(-10);
    expect(o.ok && Math.abs(o.scenarios[1]!.growthPct - -10)).toBeLessThan(2);
    expect(o.ok && o.scenarios[0]!.price).toBeLessThan(o.ok ? o.scenarios[1]!.price : 0);
  });

  it("a trailing P/E distorted by one-offs (> 2× forward) is replaced by the forward P/E for the base (SMTC 2026-10)", () => {
    // SMTC: price 198.83, EPS one year out 3.62 (54.9× forward), trailing 127.9×, own band 49.7–94.5×.
    const smtc: OutlookInput = {
      ...BASE, currentPrice: 198.83, forwardEps: 3.62, longTermGrowthPct: 45.2, peTrailing: 127.9,
      ownPe: { p25: 49.7, p50: 70, p75: 94.5 }, peerPe: { p25: 25, p50: 35, p75: 50 },
    };
    const o = computeTwoYearOutlook(smtc);
    expect(o.ok).toBe(true);
    if (!o.ok) return;
    expect(o.baseAnchor).toBe("forward_pe");
    expect(o.multiples!.base).toBeCloseTo(54.9, 1); // was 94.5 (128× held inside the band)
    const base = o.scenarios[1]!;
    expect(base.price).toBeLessThan(330); // was $497 (+58 %/yr)
    expect(base.impliedCagrPct!).toBeLessThan(30);
    expect(o.assumptions.join(" ")).toMatch(/more than twice the forward P\/E/);
    // the old rule, for contrast: same inputs with an undistorted trailing P/E keep the trailing anchor
    const plain = computeTwoYearOutlook({ ...smtc, peTrailing: 60 });
    expect(plain.ok && plain.baseAnchor).toBe("trailing_pe");
    expect(plain.ok && plain.multiples!.base).toBe(60);
  });

  it("anchors the base multiple on the 3-month average price, so a short drop does not drag the target down", () => {
    // Own band 18–40×; trailing P/E is computed by the caller from the same anchor price.
    const band = { ...BASE, ownPe: { p25: 18, p50: 26, p75: 40 } };
    // today: price fell 20 % (100 → 80); 3-month average still 100; TTM EPS 4 → trailing 25× on the average
    const anchored = computeTwoYearOutlook({ ...band, currentPrice: 80, anchorPrice: 100, peTrailing: 25 });
    const today = computeTwoYearOutlook({ ...band, currentPrice: 80, peTrailing: 20 });
    expect(anchored.ok && anchored.multiples!.base).toBe(25);
    expect(today.ok && today.multiples!.base).toBe(20);
    // returns are still measured from today's price, and the P/E shown "today" is on today's price
    expect(anchored.ok && anchored.forwardPeToday).toBeCloseTo(16, 0);
    expect(anchored.ok && anchored.scenarios[1]!.impliedCagrPct!).toBeGreaterThan(today.ok ? today.scenarios[1]!.impliedCagrPct! : 0);
    expect(anchored.ok && anchored.assumptions.join(" ")).toMatch(/3-month average price/);
  });

  it("is deterministic: the same inputs give the same prices", () => {
    const a = computeTwoYearOutlook(BASE);
    const b = computeTwoYearOutlook(BASE);
    expect(a.ok && b.ok && a.scenarios.map((x) => x.price)).toEqual(b.ok ? b.scenarios.map((x) => x.price) : null);
  });

  it("scenarioGrowth: spread = max(|g|/2, 5 points), floored at −20 %", () => {
    expect(scenarioGrowth(0, 0)).toEqual({ gBear: -0.05, gBull: 0.05 });
    const neg = scenarioGrowth(-0.1, 0);
    expect(neg.gBear).toBeCloseTo(-0.15, 10);
    expect(neg.gBull).toBeCloseTo(-0.05, 10);
    expect(scenarioGrowth(-0.2, 0).gBear).toBeCloseTo(-0.2, 10);
    const pos = scenarioGrowth(0.2, 15);
    expect(pos.gBear).toBeCloseTo(0.1, 10);
    expect(pos.gBull).toBeCloseTo(0.35, 10);
  });

  it("no P/E band, peers, trailing P/E or price: default multiple is flagged and confidence is low", () => {
    const o = computeTwoYearOutlook({ ...BASE, ownPe: null, peerPe: null, peTrailing: null, currentPrice: null });
    expect(o.ok && o.multipleSource).toBe("default");
    expect(o.ok && o.confidence).toBe("low");
    expect(o.ok && o.flags!.join(" ")).toMatch(/20× default/);
    const ok = computeTwoYearOutlook(BASE);
    expect(ok.ok && ok.confidence).toBe("normal");
  });

  it("aligns adjusted forward EPS to the GAAP multiple when both TTM figures are known", () => {
    const o = computeTwoYearOutlook({ ...BASE, gaapTtmEps: 3, adjustedTtmEps: 4 });
    expect(o.ok && o.epsBasis).toBe("aligned");
    expect(o.ok && o.forwardEps).toBe(3.75); // 5 × 0.75
    expect(o.ok && o.rawForwardEps).toBe(5);
    expect(o.ok && Math.abs(o.scenarios[1]!.price / (3.75 * 1.2 * 22) - 1)).toBeLessThan(0.05);
    expect(o.ok && (o.flags ?? []).includes(EPS_BASIS_MISMATCH_FLAG)).toBe(false);
    const flagged = computeTwoYearOutlook({ ...BASE, gaapTtmEps: 3 });
    expect(flagged.ok && flagged.epsBasis).toBe("adjusted");
    expect(flagged.ok && flagged.flags).toContain(EPS_BASIS_MISMATCH_FLAG);
  });
});

describe("alignEpsBasis", () => {
  it("scales by clamp(gaap/adjusted, 0.5, 1.0) when both TTM > 0", () => {
    expect(alignEpsBasis({ gaapTtmEps: 3, adjustedTtmEps: 4, forwardEps: 8 })).toEqual({ eps: 6, basis: "aligned", ratio: 0.75 });
    expect(alignEpsBasis({ gaapTtmEps: 1, adjustedTtmEps: 4, forwardEps: 8 })).toEqual({ eps: 4, basis: "aligned", ratio: 0.5 });
    expect(alignEpsBasis({ gaapTtmEps: 5, adjustedTtmEps: 4, forwardEps: 8 })).toEqual({ eps: 8, basis: "aligned", ratio: 1 });
  });
  it("falls back to adjusted with no ratio when either TTM is missing or ≤ 0", () => {
    expect(alignEpsBasis({ forwardEps: 8 })).toEqual({ eps: 8, basis: "adjusted", ratio: null });
    expect(alignEpsBasis({ gaapTtmEps: -1, adjustedTtmEps: 4, forwardEps: 8 })).toEqual({ eps: 8, basis: "adjusted", ratio: null });
    expect(alignEpsBasis({ gaapTtmEps: 3, adjustedTtmEps: null, forwardEps: 8 })).toEqual({ eps: 8, basis: "adjusted", ratio: null });
  });
});
