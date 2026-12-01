/**
 * Multiples methods — pe_vs_peers, ev_ebitda_vs_peers, ps_vs_peers,
 * pb_vs_peers. Design §6.4-6.7.
 *
 * Each: take the peer set's multiple → p25/p50/p75 → own metric × each
 * percentile → fair low/mid/high. Peer multiples are precomputed on the
 * PeerMetric objects (from market cap + raw TTM fundamentals, since the
 * live P/E-family columns are unpopulated in the current ingest).
 *
 * Peer hygiene (2026-10): non-positive multiples are dropped, then extreme
 * ones — more than 3× the median or less than a third of it, and with 10+
 * peers anything outside the 10th–90th percentile. At least 3 peers must
 * survive or the method is excluded. Mid = median of the cleaned set,
 * low/high = its p25/p75. The peer count (and how many were dropped) is in
 * the notes and inputs.
 */

import { isNum, latestQuarterValue, median, percentile, round2, sumTTM } from "../math";
import type {
  ComputeInputs,
  Confidence,
  MethodResult,
  PeerMetric,
} from "../types";

type PeerMultipleKey = "pe" | "ps" | "pb" | "ev_ebitda";

export const MIN_PEERS = 3;
const EXTREME_MEDIAN_FACTOR = 3;
const PCT_TRIM_MIN_PEERS = 10;

/**
 * Drop non-positive and extreme peer multiples (see header). Returns the
 * kept {symbol, multiple} pairs and how many positive values were dropped.
 * Exported for tests.
 */
export function cleanPeerMultiples(
  values: { symbol: string; multiple: number | null }[],
): { kept: { symbol: string; multiple: number }[]; droppedExtreme: number } {
  const positive = values.filter(
    (v): v is { symbol: string; multiple: number } => isNum(v.multiple) && v.multiple > 0,
  );
  const med = median(positive.map((v) => v.multiple));
  if (med == null) return { kept: [], droppedExtreme: 0 };
  let kept = positive.filter(
    (v) => v.multiple <= med * EXTREME_MEDIAN_FACTOR && v.multiple >= med / EXTREME_MEDIAN_FACTOR,
  );
  if (positive.length >= PCT_TRIM_MIN_PEERS) {
    const xs = positive.map((v) => v.multiple);
    const p10 = percentile(xs, 0.1)!;
    const p90 = percentile(xs, 0.9)!;
    kept = kept.filter((v) => v.multiple >= p10 && v.multiple <= p90);
  }
  return { kept, droppedExtreme: positive.length - kept.length };
}

function peerConfidence(count: number): Confidence {
  // 8, not 10: FMP returns at most 8 peers, so 10 made "high" unreachable for FMP-sourced peer sets.
  if (count >= 8) return "high";
  if (count >= 5) return "medium";
  return "low";
}

/**
 * Shared engine: given the peer multiple to use and the own per-share fair
 * value as a function of that multiple, produce the range.
 */
function computeMultiple(
  inputs: ComputeInputs,
  key: PeerMultipleKey,
  fairFromMultiple: (multiple: number) => number | null,
  ownMetricForInputs: Record<string, unknown>,
): MethodResult {
  const { kept, droppedExtreme } = cleanPeerMultiples(
    inputs.peers.map((p: PeerMetric) => ({ symbol: p.symbol, multiple: p[key] })),
  );
  const multiples = kept.map((k) => k.multiple);

  const peerCount = multiples.length;
  const p25 = percentile(multiples, 0.25);
  const p50 = percentile(multiples, 0.5);
  const p75 = percentile(multiples, 0.75);

  const baseInputs = {
    ...ownMetricForInputs,
    peer_source: inputs.peerSource ?? "watchlist_industry",
    peer_count: peerCount,
    peer_symbols: kept.map((k) => k.symbol),
    peers_dropped_extreme: droppedExtreme,
    peer_p25: p25 != null ? round2(p25) : null,
    peer_p50: p50 != null ? round2(p50) : null,
    peer_p75: p75 != null ? round2(p75) : null,
  };
  const peerNote = `Based on ${peerCount} ${inputs.peerSource === "fmp_peers" ? "industry" : "watchlist"} peer${peerCount === 1 ? "" : "s"}${
    droppedExtreme > 0 ? ` (${droppedExtreme} extreme multiple${droppedExtreme === 1 ? "" : "s"} dropped)` : ""
  }.`;

  if (peerCount === 0 || p25 == null || p50 == null || p75 == null) {
    return {
      low: null,
      mid: null,
      high: null,
      confidence: "low",
      inputs: baseInputs,
      notes: "No comparable peers with this multiple in the industry.",
    };
  }
  if (peerCount < MIN_PEERS) {
    return {
      low: null,
      mid: null,
      high: null,
      confidence: "low",
      inputs: baseInputs,
      notes: `Only ${peerCount} usable peer${peerCount === 1 ? "" : "s"} (need at least ${MIN_PEERS}) — method not used.`,
    };
  }

  const low = fairFromMultiple(p25);
  const mid = fairFromMultiple(p50);
  const high = fairFromMultiple(p75);

  if (!isNum(mid)) {
    return {
      low: null,
      mid: null,
      high: null,
      confidence: peerConfidence(peerCount),
      inputs: baseInputs,
      notes: "Own metric unavailable (missing fundamentals or share count).",
    };
  }

  const vals = [low, mid, high].filter(isNum) as number[];
  return {
    low: isNum(low) ? round2(Math.min(...vals)) : null,
    mid: round2(mid),
    high: isNum(high) ? round2(Math.max(...vals)) : null,
    confidence: peerConfidence(peerCount),
    inputs: baseInputs,
    notes:
      peerCount < 5 ? `${peerNote} Thin peer set — treat this method with caution.` : peerNote,
  };
}

/** Net debt from the latest quarter: total_debt - cash (missing → 0). */
function netDebt(inputs: ComputeInputs): number {
  const debt = latestQuarterValue(inputs.quarters, "total_debt") ?? 0;
  const cash = latestQuarterValue(inputs.quarters, "cash") ?? 0;
  return debt - cash;
}

// ─── pe_vs_peers ─────────────────────────────────────────────────────

export function peVsPeers(inputs: ComputeInputs): MethodResult {
  const ttmEps = sumTTM(inputs.quarters, "eps_diluted");
  return computeMultiple(
    inputs,
    "pe",
    (pe) => (isNum(ttmEps) && ttmEps > 0 ? ttmEps * pe : null),
    { own_ttm_eps: isNum(ttmEps) ? round2(ttmEps) : null },
  );
}

// ─── ps_vs_peers ─────────────────────────────────────────────────────

export function psVsPeers(inputs: ComputeInputs): MethodResult {
  const ttmRevenue = sumTTM(inputs.quarters, "revenue");
  const shares = inputs.shares;
  const revPerShare =
    isNum(ttmRevenue) && isNum(shares) && shares > 0 ? ttmRevenue / shares : null;
  return computeMultiple(
    inputs,
    "ps",
    (ps) => (isNum(revPerShare) && revPerShare > 0 ? revPerShare * ps : null),
    {
      own_ttm_revenue: isNum(ttmRevenue) ? round2(ttmRevenue) : null,
      own_revenue_per_share: isNum(revPerShare) ? round2(revPerShare) : null,
    },
  );
}

// ─── pb_vs_peers ─────────────────────────────────────────────────────

export function pbVsPeers(inputs: ComputeInputs): MethodResult {
  const equity = latestQuarterValue(inputs.quarters, "total_equity");
  const shares = inputs.shares;
  const bvps =
    isNum(equity) && isNum(shares) && shares > 0 ? equity / shares : null;
  return computeMultiple(
    inputs,
    "pb",
    (pb) => (isNum(bvps) && bvps > 0 ? bvps * pb : null),
    { own_book_value_per_share: isNum(bvps) ? round2(bvps) : null },
  );
}

// ─── ev_ebitda_vs_peers ──────────────────────────────────────────────

export function evEbitdaVsPeers(inputs: ComputeInputs): MethodResult {
  const ttmOpInc = sumTTM(inputs.quarters, "operating_income");
  const ttmDA = sumTTM(inputs.quarters, "depreciation_amortization");
  const ttmEbitda =
    isNum(ttmOpInc) && isNum(ttmDA) ? ttmOpInc + ttmDA : null;
  const shares = inputs.shares;
  const nd = netDebt(inputs);

  // fair EV = TTM EBITDA × peer EV/EBITDA; equity = EV − net debt;
  // per-share = equity / shares.
  const fairFromMultiple = (mult: number): number | null => {
    if (!isNum(ttmEbitda) || ttmEbitda <= 0) return null;
    if (!isNum(shares) || shares <= 0) return null;
    const ev = ttmEbitda * mult;
    return (ev - nd) / shares;
  };

  return computeMultiple(inputs, "ev_ebitda", fairFromMultiple, {
    own_ttm_ebitda: isNum(ttmEbitda) ? round2(ttmEbitda) : null,
    net_debt: round2(nd),
  });
}
