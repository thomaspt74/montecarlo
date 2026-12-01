import { afterEach, describe, expect, it, vi } from "vitest";

import { fairValue, defaultInputs, runForecast } from "./analyze";
import { LIVE_QUARTERS, pullSnapshot } from "./pull";
import { adjustedEpsUsd } from "./snapshot";

/** A fake data provider: answers each endpoint with the field names the live one uses. */
function fakeProvider(opts: { currency?: string; failPeers?: boolean; split?: boolean; earningsInUsd?: boolean } = {}) {
  const NOW = new Date("2026-11-30T15:00:00Z");
  const qEnd = (i: number) => new Date(Date.UTC(2026, 8 - 3 * i + 1, 0)).toISOString().slice(0, 10); // 2026-09-30, 06-30, …
  const quarters = Array.from({ length: 16 }, (_, i) => i);
  const income = quarters.map((i) => ({
    date: qEnd(i),
    period: ["Q3", "Q2", "Q1", "Q4"][i % 4],
    reportedCurrency: opts.currency ?? "USD",
    filingDate: qEnd(i),
    revenue: 1000 - 20 * i,
    grossProfit: 600 - 12 * i,
    operatingIncome: 250 - 5 * i,
    netIncome: 200 - 4 * i,
    epsDiluted: (200 - 4 * i) / 100,
    weightedAverageShsOutDil: 100,
  }));
  const cash = quarters.map((i) => ({ date: qEnd(i), operatingCashFlow: 230 - 4 * i, capitalExpenditure: -40, freeCashFlow: 190 - 4 * i, depreciationAndAmortization: 30, stockBasedCompensation: 10 }));
  const balance = quarters.map((i) => ({ date: qEnd(i), cashAndCashEquivalents: 900, totalDebt: 300, totalStockholdersEquity: 2000 }));
  const prices: { date: string; price: number }[] = [];
  for (let t = Date.parse("2021-12-01"), k = 0; t <= NOW.getTime(); t += 86_400_000) {
    const d = new Date(t);
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    k++;
    const base = 100 + 80 * (k / 1300) + 4 * Math.sin(k / 9);
    // An unadjusted 2:1 split on 2025-06-02: closes before it are quoted at twice the level.
    prices.push({ date: d.toISOString().slice(0, 10), price: opts.split && d.toISOString().slice(0, 10) < "2025-06-02" ? base * 2 : base });
  }
  const byPath: Record<string, (q: URLSearchParams) => unknown> = {
    "/income-statement": () => income,
    "/cash-flow-statement": () => cash,
    "/balance-sheet-statement": () => balance,
    "/profile": () => [{ symbol: "TEST", companyName: "Test Corp", marketCap: 18_000, sector: "Technology", industry: "Software", beta: 1.1 }],
    "/analyst-estimates": () => [
      { date: "2026-12-31", epsAvg: 8.4, revenueAvg: 4100, numAnalystsEps: 20 },
      { date: "2027-12-31", epsAvg: 9.6, revenueAvg: 4600, numAnalystsEps: 18 },
      { date: "2028-12-31", epsAvg: 10.9, revenueAvg: 5100, numAnalystsEps: 12 },
    ],
    "/price-target-consensus": () => [{ targetHigh: 240, targetLow: 150, targetConsensus: 200, targetMedian: 198 }],
    "/price-target-summary": () => [{ lastYearCount: 30, lastYearAvgPriceTarget: 195, allTimeCount: 60 }],
    "/historical-price-eod/light": () => prices,
    "/earnings": () => [
      { date: "2027-01-28", epsActual: null },
      { date: "2026-10-28", epsActual: 2.1 / (opts.earningsInUsd ? 32 : 1) },
      { date: "2026-07-28", epsActual: 2.05 / (opts.earningsInUsd ? 32 : 1) },
      { date: "2026-04-28", epsActual: 2.0 / (opts.earningsInUsd ? 32 : 1) },
      { date: "2026-01-28", epsActual: 1.95 / (opts.earningsInUsd ? 32 : 1) },
    ],
    "/splits": () => (opts.split ? [{ date: "2025-06-02", numerator: 2, denominator: 1 }] : []),
    "/stock-peers": () => {
      if (opts.failPeers) throw new Error("boom");
      return ["P1", "P2", "P3", "P4"].map((symbol, i) => ({ symbol, mktCap: 1000 * (4 - i) }));
    },
    "/ratios-ttm": (q) => [{ priceToEarningsRatioTTM: 20 + Number(q.get("symbol")!.slice(1)) * 2, priceToSalesRatioTTM: 5, priceToBookRatioTTM: 4, enterpriseValueMultipleTTM: 15 }],
  };
  const calls: string[] = [];
  const limits: Record<string, string | null> = {};
  const fetchImpl = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === "fred.stlouisfed.org") return new Response("observation_date,DTB3\n2026-11-27,4.10\n");
    if (url.hostname === "open.er-api.com") return Response.json({ result: "success", rates: { TWD: 32, EUR: 0.9 } });
    const path = url.pathname.replace("/stable", "");
    calls.push(path);
    limits[path] = url.searchParams.get("limit");
    expect(url.searchParams.get("apikey")).toBe("KEY");
    const handler = byPath[path];
    if (!handler) return new Response("not found", { status: 404 });
    try {
      return Response.json(handler(url.searchParams));
    } catch {
      return new Response("fail", { status: 403 });
    }
  });
  return { NOW, fetchImpl, calls, limits };
}

afterEach(() => vi.unstubAllGlobals());

describe("pullSnapshot", () => {
  it("turns the provider's answers into a snapshot the calculations can use", async () => {
    const fake = fakeProvider();
    vi.stubGlobal("fetch", fake.fetchImpl);
    const s = await pullSnapshot("test", "KEY", fake.NOW);

    expect(s.symbol).toBe("TEST");
    expect(s.name).toBe("Test Corp");
    expect(s.unsupported).toBeNull();
    expect(s.errors).toEqual([]);
    expect(s.quarters).toHaveLength(16);
    // Asks for 24 quarters per statement so the own-P/E history can reach 5 years without a database.
    for (const feed of ["/income-statement", "/cash-flow-statement", "/balance-sheet-statement"]) expect(fake.limits[feed]).toBe(String(LIVE_QUARTERS));
    expect(s.quarters[0]).toMatchObject({ period_end: "2026-09-30", revenue: 1000, gross_profit: 600, eps_diluted: 2, free_cash_flow: 190, cash: 900, total_debt: 300, stock_based_comp: 10, shares_diluted: 100 });
    expect(s.quarters.find((q) => q.period_end === "2025-12-31")!.is_fiscal_year_end).toBe(true);
    expect(s.currentPrice).toBeGreaterThan(0);
    expect(s.priceHistory[0]!.d < s.priceHistory.at(-1)!.d).toBe(true);
    expect(s.riskFreeRate).toBeCloseTo(0.041, 4);
    expect(s.peers.map((p) => p.symbol)).toEqual(["P1", "P2", "P3", "P4"]);
    expect(s.analyst).toMatchObject({ analyst_target_low: 150, analyst_target_mean: 200, analyst_target_high: 240 });
    expect(s.epsByFy!.map((p) => p.eps)).toEqual([8.4, 9.6, 10.9]);
    expect(s.adjustedTtmEps).toBeCloseTo(8.1, 4);
    expect(s.nextEarningsDate).toBe("2027-01-28");
    // one peer-list call + one ratios call per peer + the nine company feeds
    expect(fake.calls.filter((c) => c === "/ratios-ttm")).toHaveLength(4);

    const fv = fairValue(s)!;
    expect(fv.aggregate.mid).toBeGreaterThan(0);
    const f = runForecast(s, fv, defaultInputs(s, fv));
    expect(f.outlook.ok).toBe(true);
    expect(f.quote!.target).toBeGreaterThan(0);
  });

  it("converts a foreign reporter's statements and estimates to US dollars, not its prices", async () => {
    const fake = fakeProvider({ currency: "TWD" });
    vi.stubGlobal("fetch", fake.fetchImpl);
    const s = await pullSnapshot("TEST", "KEY", fake.NOW);
    expect(s.unsupported).toBeNull();
    expect(s.fx).toBeCloseTo(1 / 32, 6);
    expect(s.quarters[0]!.revenue).toBeCloseTo(1000 / 32, 4);
    expect(s.quarters[0]!.eps_diluted).toBeCloseTo(2 / 32, 6);
    expect(s.quarters[0]!.shares_diluted).toBe(100);
    expect(s.epsByFy![0]!.eps).toBeCloseTo(8.4 / 32, 6);
    expect(s.analyst!.analyst_target_mean).toBe(200);
    // Earnings feed in the same currency as the statements: converted like them.
    expect(s.adjustedTtmEps).toBeCloseTo(8.1 / 32, 6);
  });

  it("does not convert analyst-adjusted EPS twice when the earnings feed already sends US dollars (TSM)", async () => {
    const fake = fakeProvider({ currency: "TWD", earningsInUsd: true });
    vi.stubGlobal("fetch", fake.fetchImpl);
    const s = await pullSnapshot("TEST", "KEY", fake.NOW);
    expect(s.adjustedTtmEps).toBeCloseTo(8.1 / 32, 3);
  });

  it("marks the symbol unsupported when there is no exchange rate for its currency", async () => {
    const fake = fakeProvider({ currency: "XYZ" });
    vi.stubGlobal("fetch", fake.fetchImpl);
    const s = await pullSnapshot("TEST", "KEY", fake.NOW);
    expect(s.unsupported).toMatch(/XYZ/);
    expect(fairValue(s)).toBeNull();
  });

  it("puts prices from before a split on today's share basis", async () => {
    const fake = fakeProvider({ split: true });
    vi.stubGlobal("fetch", fake.fetchImpl);
    const s = await pullSnapshot("TEST", "KEY", fake.NOW);
    const before = s.priceHistory.filter((p) => p.d < "2025-06-02").at(-1)!.close;
    const after = s.priceHistory.find((p) => p.d >= "2025-06-02")!.close;
    expect(before / after).toBeCloseTo(1, 1);
  });

  it("still returns a snapshot, with a warning, when the peer list fails", async () => {
    const fake = fakeProvider({ failPeers: true });
    vi.stubGlobal("fetch", fake.fetchImpl);
    const s = await pullSnapshot("TEST", "KEY", fake.NOW);
    expect(s.peers).toEqual([]);
    expect(s.warnings.some((w) => w.startsWith("stock-peers"))).toBe(true);
    const fv = fairValue(s)!;
    expect(fv.rows.find((r) => r.method === "pe_vs_peers")!.fair_mid).toBeNull();
    expect(fv.aggregate.mid).toBeGreaterThan(0);
  });
});

describe("adjustedEpsUsd", () => {
  it("keeps whichever reading lands near the reported EPS in dollars", () => {
    expect(adjustedEpsUsd(15, 1 / 32, 14.94)).toBe(15); // already dollars
    expect(adjustedEpsUsd(480, 1 / 32, 14.94)).toBeCloseTo(15, 6); // home currency → converted
    expect(adjustedEpsUsd(480, 1 / 32, null)).toBeCloseTo(15, 6); // nothing to compare: convert like the statements
    expect(adjustedEpsUsd(5, 1, 4.9)).toBe(5); // US reporter: untouched
    expect(adjustedEpsUsd(null, 1 / 32, 14.94)).toBeNull();
  });
});
