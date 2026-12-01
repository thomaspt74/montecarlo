import { describe, expect, it } from "vitest";

import { defaultInputs, fairValue, inputFacts, realizedVol, runForecast, threeMonthAverage, toComputeInputs, MIN_PEERS } from "./analyze";
import { sampleSnapshot } from "./sample";

const NOW = new Date("2026-11-30T15:00:00Z");
const snap = () => sampleSnapshot(NOW);

describe("fairValue", () => {
  it("runs all ten methods and blends the usable ones", () => {
    const fv = fairValue(snap())!;
    expect(fv.rows).toHaveLength(10);
    expect(fv.aggregate.mid).toBeGreaterThan(0);
    expect(fv.aggregate.low!).toBeLessThanOrEqual(fv.aggregate.mid!);
    expect(fv.aggregate.high!).toBeGreaterThanOrEqual(fv.aggregate.mid!);
    // P/B is for financials and utilities only; the reverse DCF is shown but not blended.
    expect(fv.rows.find((r) => r.method === "pb_vs_peers")!.fair_mid).toBeNull();
    expect(fv.aggregate.contributing).toBe(fv.rows.filter((r) => r.fair_mid != null && r.method !== "dcf_reverse").length);
  });

  it("gives the peer methods no peers when fewer than the minimum came back", () => {
    const s = snap();
    s.peers = s.peers.slice(0, MIN_PEERS - 1);
    expect(toComputeInputs(s)!.peers).toEqual([]);
    expect(fairValue(s)!.rows.find((r) => r.method === "pe_vs_peers")!.fair_mid).toBeNull();
  });

  it("is not calculated when the snapshot cannot be valued in US dollars", () => {
    const s = snap();
    s.unsupported = "No exchange rate for TWD.";
    expect(fairValue(s)).toBeNull();
    const f = runForecast(s, null, defaultInputs(s, null));
    expect(f.outlook.ok).toBe(false);
    expect(f.quote).toBeNull();
  });
});

describe("defaultInputs", () => {
  it("reads EPS one and two years out and both P/E ranges", () => {
    const s = snap();
    const inp = defaultInputs(s, fairValue(s));
    expect(inp.eps1).toBeGreaterThan(0);
    expect(inp.eps2!).toBeGreaterThan(inp.eps1!);
    expect(inp.ownPe!.p25).toBeLessThanOrEqual(inp.ownPe!.p50);
    expect(inp.peerPe!.p50).toBeLessThanOrEqual(inp.peerPe!.p75);
    expect(inp.anchorPrice).toBeCloseTo(threeMonthAverage(s)!, 2);
    const facts = inputFacts(s, inp);
    expect(facts.fromFiscalYears).toBe(true);
    expect(facts.revenueGrowthPoints).toHaveLength(8);
  });

  it("falls back to next-year EPS and the growth rate without fiscal-year estimates", () => {
    const s = snap();
    s.epsByFy = null;
    const inp = defaultInputs(s, fairValue(s));
    expect(inp.eps1).toBe(5.65);
    expect(inp.eps2).toBeCloseTo(5.65 * 1.18, 3);
    expect(inputFacts(s, inp).fromFiscalYears).toBe(false);
  });
});

describe("runForecast", () => {
  it("gives bear < base < bull, a target of (bear + 4 × base + bull) ÷ 6, and a range centred on it", () => {
    const s = snap();
    const fv = fairValue(s);
    const f = runForecast(s, fv, defaultInputs(s, fv));
    if (!f.outlook.ok) throw new Error(f.outlook.reason);
    const [bear, base, bull] = f.outlook.scenarios.map((x) => x.price);
    expect(bear!).toBeLessThan(base!);
    expect(base!).toBeLessThan(bull!);
    expect(f.quote!.target).toBeCloseTo((bear! + 4 * base! + bull!) / 6, 1);
    expect(f.range!.p50 / f.quote!.target).toBeCloseTo(1, 1);
    expect(f.range!.p10).toBeLessThan(f.quote!.target);
    expect(f.volSource).toBe("realized");
    expect(f.vol).toBeCloseTo(realizedVol(s)!, 10);
    expect(f.edited).toBe(false);
    expect(f.risk!.fan).toHaveLength(25);
  });

  it("is repeatable: same inputs, same numbers", () => {
    const s = snap();
    const fv = fairValue(s);
    const a = runForecast(s, fv, defaultInputs(s, fv));
    const b = runForecast(s, fv, defaultInputs(s, fv));
    expect(a.quote).toEqual(b.quote);
    expect(a.risk).toEqual(b.risk);
  });

  it("moves the target up when the two-year EPS is raised, and marks the result as edited", () => {
    const s = snap();
    const fv = fairValue(s);
    const inp = defaultInputs(s, fv);
    const before = runForecast(s, fv, inp);
    const after = runForecast(s, fv, { ...inp, eps2: inp.eps2! * 1.2 });
    expect(after.edited).toBe(true);
    expect(after.quote!.target).toBeGreaterThan(before.quote!.target);
  });

  it("gives the same answer from the two typed EPS values as from the fiscal-year estimates they were read from", () => {
    const s = snap();
    const fv = fairValue(s);
    const inp = defaultInputs(s, fv);
    const fromEstimates = runForecast(s, fv, inp);
    // Same numbers, but forced down the typed (two-point) route by dropping the fiscal-year path.
    const typed = runForecast({ ...s, epsByFy: null, analyst: { ...s.analyst!, forward_eps: inp.eps1 } }, fv, inp);
    expect(typed.quote!.target / fromEstimates.quote!.target).toBeCloseTo(1, 2);
  });

  it("uses peers, then today's P/E, when a P/E range is cleared", () => {
    const s = snap();
    const fv = fairValue(s);
    const inp = defaultInputs(s, fv);
    const noOwn = runForecast(s, fv, { ...inp, ownPe: null });
    const neither = runForecast(s, fv, { ...inp, ownPe: null, peerPe: null });
    if (!noOwn.outlook.ok || !neither.outlook.ok) throw new Error("expected an outlook");
    expect(noOwn.outlook.multipleSource).toBe("peers");
    expect(neither.outlook.multipleSource).toBe("trailing_pe");
  });

  it("reports why there is no forecast when earnings estimates are missing", () => {
    const s = snap();
    s.epsByFy = null;
    s.analyst = { ...s.analyst!, forward_eps: null };
    const fv = fairValue(s);
    const f = runForecast(s, fv, defaultInputs(s, fv));
    expect(f.outlook.ok).toBe(false);
    expect(f.risk).toBeNull();
  });

  it("falls back to the default volatility with too little price history", () => {
    const s = snap();
    s.priceHistory = s.priceHistory.slice(-10);
    const fv = fairValue(s);
    const f = runForecast(s, fv, defaultInputs(s, fv));
    expect(f.volSource).toBe("default");
    expect(f.vol).toBe(0.4);
  });
});
