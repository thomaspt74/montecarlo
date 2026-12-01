/**
 * Server-only: pull one symbol live from the data provider (FMP) and return
 * a Snapshot. Nothing is stored.
 */
import { normCcy, invertUsdBase, type FxTable } from "@/lib/fundamentals/fx";
import { fetchPeerMetrics } from "@/lib/ingest/fmp-peers";
import { latestReportedCurrency, pullRaw } from "@/lib/ingest/fmp-fundamentals";
import { fetchCurrentTreasuryRate } from "@/lib/ingest/treasury-rate";
import type { PeerMetric } from "@/lib/fair-value/types";

import { buildSnapshot, type Snapshot } from "./snapshot";

/** Used when the Treasury feed is unreachable. Same fallback as OptionJournal. */
export const DEFAULT_RISK_FREE_RATE = 0.0425;

const ER_API = "https://open.er-api.com/v6/latest/USD";

/**
 * Quarters asked for per statement. OptionJournal asks for 16 but keeps older
 * quarters in its database, so its P/E history grows to 5 years; with no
 * database this tool asks for 24 at once (5 years of trailing-12-month P/E
 * needs 20 + 3 quarters). Same number of provider calls.
 */
export const LIVE_QUARTERS = 24;

let rateCache: { rate: number; at: number } | null = null;

async function riskFreeRate(): Promise<{ rate: number; live: boolean }> {
  const env = process.env.RISK_FREE_RATE;
  if (env) {
    const parsed = parseFloat(env);
    if (!Number.isNaN(parsed) && parsed >= 0 && parsed <= 0.2) return { rate: parsed, live: true };
  }
  if (rateCache && Date.now() - rateCache.at < 24 * 3600 * 1000) return { rate: rateCache.rate, live: true };
  const fetched = await fetchCurrentTreasuryRate().catch(() => null);
  if (fetched != null) {
    rateCache = { rate: fetched, at: Date.now() };
    return { rate: fetched, live: true };
  }
  return { rate: DEFAULT_RISK_FREE_RATE, live: false };
}

/** USD per unit of one foreign currency, from the free open.er-api.com table. Empty when unreachable. */
async function fxFor(currency: string | null): Promise<FxTable> {
  const out: FxTable = new Map();
  const c = normCcy(currency);
  if (!c || c === "USD") return out;
  try {
    const resp = await fetch(ER_API, { signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (!resp.ok) return out;
    const json = (await resp.json()) as { result?: string; rates?: Record<string, unknown> };
    if (json.result !== "success" || !json.rates) return out;
    const inv = invertUsdBase(Number(json.rates[c]));
    if (inv != null) out.set(c, inv);
  } catch {
    // leave the currency off the table: the snapshot is then marked unsupported
  }
  return out;
}

export async function pullSnapshot(symbol: string, apiKey: string, now: Date = new Date()): Promise<Snapshot> {
  const upper = symbol.trim().toUpperCase();
  const peerWarnings: string[] = [];
  const [raw, peers, rf] = await Promise.all([
    pullRaw(upper, { apiKey, now, quartersDepth: LIVE_QUARTERS }),
    fetchPeerMetrics(upper, { apiKey }).catch((err): PeerMetric[] => {
      peerWarnings.push(`stock-peers: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }),
    riskFreeRate(),
  ]);
  const fxRates = await fxFor(latestReportedCurrency(raw.income));
  const snapshot = buildSnapshot(upper, raw, { peers, riskFreeRate: rf.rate, fxRates, now });
  snapshot.warnings.push(...peerWarnings);
  if (!rf.live) snapshot.warnings.push(`risk-free rate: Treasury feed unreachable, using ${(DEFAULT_RISK_FREE_RATE * 100).toFixed(2)}%`);
  return snapshot;
}
