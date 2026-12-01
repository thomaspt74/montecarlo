/**
 * Industry peers from FMP, fetched live (no database).
 *
 *   /stable/stock-peers?symbol=X  → peer list with market cap
 *   /stable/ratios-ttm?symbol=P   → P/E, P/S, P/B, EV/EBITDA (TTM, GAAP) for the largest PEER_FETCH_LIMIT peers
 *
 * Parsers are the same as OptionJournal's lib/ingest/fmp-peers.ts. Costs 1 + up to PEER_FETCH_LIMIT calls.
 */
import type { PeerMetric } from "@/lib/fair-value/types";

import { FMP_BASE_URL, fmpFetch } from "./fmp-client";

export const PEER_FETCH_LIMIT = 8;

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : v == null || v === "" ? NaN : Number(v);
  return Number.isFinite(n) ? n : null;
};
const first = (o: Record<string, unknown>, keys: string[]): number | null => {
  for (const k of keys) {
    const v = num(o[k]);
    if (v != null) return v;
  }
  return null;
};

/** PURE. Peer list → [{peer, market_cap}], self removed, de-duplicated, largest first. */
export function parsePeers(symbol: string, json: unknown): { peer: string; market_cap: number | null }[] {
  if (!Array.isArray(json)) return [];
  const seen = new Set<string>([symbol.toUpperCase()]);
  const out: { peer: string; market_cap: number | null }[] = [];
  for (const raw of json) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    if (Array.isArray(o.peersList)) {
      for (const p of o.peersList) {
        const s = String(p).trim().toUpperCase();
        if (s && !seen.has(s)) { seen.add(s); out.push({ peer: s, market_cap: null }); }
      }
      continue;
    }
    const s = typeof o.symbol === "string" ? o.symbol.trim().toUpperCase() : "";
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push({ peer: s, market_cap: first(o, ["mktCap", "marketCap"]) });
  }
  return out.sort((a, b) => (b.market_cap ?? -1) - (a.market_cap ?? -1));
}

/** PURE. ratios-ttm response → multiples. Non-positive values are kept here; the method drops them. */
export function parseRatiosTtm(json: unknown): { pe: number | null; ps: number | null; pb: number | null; ev_ebitda: number | null } | null {
  const o = Array.isArray(json) ? json[0] : json;
  if (!o || typeof o !== "object") return null;
  const r = o as Record<string, unknown>;
  const row = {
    pe: first(r, ["priceToEarningsRatioTTM", "priceEarningsRatioTTM", "peRatioTTM"]),
    ps: first(r, ["priceToSalesRatioTTM", "priceSalesRatioTTM"]),
    pb: first(r, ["priceToBookRatioTTM", "priceBookValueRatioTTM", "pbRatioTTM"]),
    ev_ebitda: first(r, ["enterpriseValueMultipleTTM", "evToEBITDATTM", "enterpriseValueOverEBITDATTM"]),
  };
  return row.pe == null && row.ps == null && row.pb == null && row.ev_ebitda == null ? null : row;
}

async function getJson(path: string, params: Record<string, string>, fetchImpl?: typeof fetch): Promise<unknown> {
  const url = new URL(`${FMP_BASE_URL}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const resp = await fmpFetch(url.toString(), { fetchImpl });
  if (!resp.ok) throw new Error(`FMP HTTP ${resp.status} for ${path}`);
  const json = (await resp.json()) as unknown;
  if (json && typeof json === "object" && !Array.isArray(json) && "Error Message" in json) {
    throw new Error(`FMP error: ${String((json as Record<string, unknown>)["Error Message"])}`);
  }
  return json;
}

/** Peer multiples for one symbol. Throws only when the peer-list call fails; a single peer failing is skipped. */
export async function fetchPeerMetrics(symbol: string, opts: { apiKey: string; fetchImpl?: typeof fetch }): Promise<PeerMetric[]> {
  const upper = symbol.trim().toUpperCase();
  const peers = parsePeers(upper, await getJson("/stock-peers", { symbol: upper, apikey: opts.apiKey }, opts.fetchImpl)).slice(
    0,
    PEER_FETCH_LIMIT,
  );
  const rows = await Promise.all(
    peers.map(async (p): Promise<PeerMetric | null> => {
      try {
        const m = parseRatiosTtm(await getJson("/ratios-ttm", { symbol: p.peer, apikey: opts.apiKey }, opts.fetchImpl));
        return m ? { symbol: p.peer, market_cap: p.market_cap ?? 0, ...m, revenue_growth_pct: null } : null;
      } catch {
        return null;
      }
    }),
  );
  return rows.filter((r): r is PeerMetric => r != null).sort((a, b) => b.market_cap - a.market_cap);
}
