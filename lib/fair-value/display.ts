/**
 * Fair Value Analysis — presentation helpers (pure, testable). Keeps the
 * §9 color bands, method labels, and per-method highlight strings out of
 * the JSX so vitest can cover them.
 */

import { EXCLUDED_REASON_KEY, type Confidence, type FairValueMethod } from "./types";

/**
 * Premium of the current price over fair mid, as a percentage:
 *   (price - mid) / mid × 100.
 * Positive → trading ABOVE fair (overvalued); negative → BELOW (undervalued).
 * This is the UI-facing framing ("trading 12% above fair value"), the sign
 * inverse of the stored discount_pct_to_mid (which is undervaluation-positive).
 */
/**
 * The former premium-to-fair helpers (premiumToFairPct / valuationTone /
 * valuationLabel / toneColor) were removed 2026-09-18: "vs Fair" was an
 * entry-timing read and that decision belongs to the Level-Touch screen.
 */

const METHOD_LABELS: Record<FairValueMethod, string> = {
  analyst_range: "Analyst targets",
  dcf_forward: "DCF (forward)",
  dcf_reverse: "DCF (reverse)",
  pe_vs_peers: "P/E vs peers",
  ev_ebitda_vs_peers: "EV/EBITDA vs peers",
  ps_vs_peers: "P/S vs peers",
  pb_vs_peers: "P/B vs peers",
  peg: "PEG",
  fcf_yield: "FCF yield",
  historical_pe_band: "Historical P/E band",
};

export function methodLabel(method: FairValueMethod): string {
  return METHOD_LABELS[method] ?? method;
}

/** ● high, ◐ medium, ○ low. */
export function confidenceGlyph(confidence: Confidence): string {
  return confidence === "high" ? "●" : confidence === "medium" ? "◐" : "○";
}

function n(v: unknown): number | null {
  const x = typeof v === "number" ? v : Number(v);
  return Number.isFinite(x) ? x : null;
}

/**
 * A one-line highlight per method for the collapsed row (the "(13 analysts)"
 * / "implied g=18%" annotation in the §9 mock). Reads the method's own
 * inputs JSONB.
 */
export function methodHighlight(
  method: FairValueMethod,
  inputs: Record<string, unknown>,
): string | null {
  switch (method) {
    case "analyst_range": {
      const c = n(inputs.analyst_count);
      // Since the 2026-10 review this is price targets issued in the last year (was all-time), so it dropped once.
      return c != null ? `${c} target${c === 1 ? "" : "s"} (1y)` : null;
    }
    case "dcf_reverse": {
      const g = n(inputs.implied_growth_rate);
      return g != null ? `implied g = ${(g * 100).toFixed(0)}%` : null;
    }
    case "dcf_forward": {
      const w = n(inputs.wacc_base);
      return w != null ? `WACC ${(w * 100).toFixed(1)}%` : null;
    }
    case "pe_vs_peers":
    case "ev_ebitda_vs_peers":
    case "ps_vs_peers":
    case "pb_vs_peers": {
      const c = n(inputs.peer_count);
      return c != null ? `${c} peer${c === 1 ? "" : "s"}` : null;
    }
    case "peg": {
      const pe = n(inputs.fair_pe_at_peg_1);
      return pe != null ? `fair P/E ${pe.toFixed(0)}` : null;
    }
    case "fcf_yield": {
      const y = n(inputs.fcf_yield_pct);
      return y != null ? `FCF yld ${y.toFixed(1)}%` : null;
    }
    case "historical_pe_band": {
      const yrs = n(inputs.years_covered);
      return yrs != null ? `${yrs.toFixed(1)}yr history` : null;
    }
    default:
      return null;
  }
}

/**
 * Why a method row was left out of the fair-value blend, or null when it
 * contributes. Reads inputs.excluded_reason (written by buildFairValueRows),
 * falling back to the row notes for rows stored before that key existed.
 */
export function excludedReason(row: {
  fair_mid: number | null;
  inputs: Record<string, unknown> | null;
  notes: string | null;
}): string | null {
  if (row.fair_mid != null && Number.isFinite(Number(row.fair_mid))) return null;
  const r = row.inputs?.[EXCLUDED_REASON_KEY];
  if (typeof r === "string" && r.trim()) return r;
  return row.notes ?? "Method not applicable to this company.";
}
