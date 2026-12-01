/**
 * Earnings-basis alignment. PURE.
 *
 * Forward (consensus) EPS is on an ADJUSTED basis (non-GAAP); the P/E
 * multiples we apply (own 5-year band, peer percentiles, trailing P/E) are
 * built on GAAP TTM EPS. Multiplying one by the other overstates the price
 * by the adjusted/GAAP gap. When both TTM figures are known and positive we
 * scale forward EPS by gaap/adjusted (clamped 0.5…1.0) so EPS and multiple
 * share a basis; otherwise forward EPS is used as-is and flagged.
 */

export type EpsBasis = "gaap" | "adjusted" | "aligned";

export interface EpsBasisInput {
  gaapTtmEps?: number | null;
  adjustedTtmEps?: number | null;
  forwardEps: number;
}

export interface EpsBasisResult {
  eps: number;
  basis: EpsBasis;
  /** gaapTtm / adjustedTtm, clamped 0.5…1.0; null when not aligned. */
  ratio: number | null;
}

export const EPS_BASIS_RATIO_MIN = 0.5;
export const EPS_BASIS_RATIO_MAX = 1.0;

export const EPS_BASIS_MISMATCH_FLAG = "forward EPS adjusted, multiple GAAP";

export function alignEpsBasis({ gaapTtmEps, adjustedTtmEps, forwardEps }: EpsBasisInput): EpsBasisResult {
  if (
    gaapTtmEps != null &&
    adjustedTtmEps != null &&
    Number.isFinite(gaapTtmEps) &&
    Number.isFinite(adjustedTtmEps) &&
    gaapTtmEps > 0 &&
    adjustedTtmEps > 0
  ) {
    const ratio = Math.min(EPS_BASIS_RATIO_MAX, Math.max(EPS_BASIS_RATIO_MIN, gaapTtmEps / adjustedTtmEps));
    return { eps: forwardEps * ratio, basis: "aligned", ratio };
  }
  return { eps: forwardEps, basis: "adjusted", ratio: null };
}
