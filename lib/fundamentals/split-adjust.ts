/**
 * Stock-split re-adjustment of stored per-share history. Pure.
 *
 * Stored quarterly rows (trading.symbol_fundamentals) keep whatever FMP
 * returned when they were ingested. A row from before a split can still be
 * on the pre-split basis (NVDA Apr-2024 EPS 5.98 vs 0.67 after the 10:1),
 * which breaks P/E bands, TTM EPS and per-share growth across the split.
 * We do NOT rewrite stored rows; callers apply `splitAdjust` when reading
 * history for valuation.
 *
 * Splits come from FMP /stable/splits (trading.stock_splits) plus a fallback
 * detector: diluted shares jumping by a clean ratio between consecutive
 * quarters.
 *
 * Double-adjust guard: FMP sometimes restates earlier periods itself. For
 * each split, a pre-split quarter is only adjusted when its share count is
 * closer to the post-split count AFTER multiplying by the ratio than
 * before (i.e. it is evidently still on the old basis). Quarters with no
 * share count follow the nearest decided neighbour; with no evidence at
 * all a listed split is applied only when `assumeUnadjusted` is set.
 */

export interface StockSplit {
  /** Effective date, ISO YYYY-MM-DD. */
  date: string;
  /** New shares per `denominator` old shares (NVDA 10:1 → 10 / 1). */
  numerator: number;
  denominator: number;
  source?: "fmp" | "detected";
}

export interface PerShareQuarter {
  period_end: string;
  eps_diluted?: number | null;
  shares_diluted?: number | null;
}

/** Clean split ratios the fallback detector recognises (and their inverses). */
export const CLEAN_SPLIT_RATIOS = [2, 3, 4, 5, 8, 10, 15, 20] as const;
const DETECT_TOLERANCE = 0.03; // ±3% around a clean ratio
/** Detected split needs EPS to move by roughly the inverse ratio: (EPS after / EPS before) × ratio in this band. */
const EPS_EVIDENCE_MIN = 0.6;
const EPS_EVIDENCE_MAX = 1.6;

function ratioOf(s: StockSplit): number | null {
  const r = s.numerator / s.denominator;
  return Number.isFinite(r) && r > 0 && r !== 1 ? r : null;
}

function finitePos(n: number | null | undefined): n is number {
  return n != null && Number.isFinite(n) && n > 0;
}

/** Nearest clean ratio (k or 1/k) to `x`, or null when none is within tolerance. */
export function cleanRatio(x: number): number | null {
  if (!finitePos(x)) return null;
  for (const k of CLEAN_SPLIT_RATIOS) {
    if (Math.abs(x / k - 1) <= DETECT_TOLERANCE) return k;
    if (Math.abs(x * k - 1) <= DETECT_TOLERANCE) return 1 / k;
  }
  return null;
}

/**
 * Fallback split detector: consecutive quarters (by period_end) whose
 * diluted share count jumps by a clean ratio. The split is dated at the
 * later quarter's period_end (it took effect inside that quarter).
 */
export function detectSplitsFromShares(quarters: PerShareQuarter[]): StockSplit[] {
  const asc = quarters
    .filter((q) => finitePos(q.shares_diluted))
    .slice()
    .sort((a, b) => a.period_end.localeCompare(b.period_end));
  const out: StockSplit[] = [];
  for (let i = 1; i < asc.length; i++) {
    const r = cleanRatio(asc[i]!.shares_diluted! / asc[i - 1]!.shares_diluted!);
    if (r == null) continue;
    // A share issuance (all-stock merger, big offering) can also double the count. A split moves EPS by the
    // inverse ratio in the same quarter; an issuance doesn't. Without that EPS evidence, don't call it a split.
    const e0 = asc[i - 1]!.eps_diluted, e1 = asc[i]!.eps_diluted;
    if (e0 == null || e1 == null || !Number.isFinite(e0) || !Number.isFinite(e1) || e0 === 0 || Math.sign(e0) !== Math.sign(e1)) continue;
    const epsMove = Math.abs(e1 / e0) * r; // ≈ 1 for a real split (|EPS| moved by the inverse ratio; losses too), allowing for a quarter's change
    if (epsMove < EPS_EVIDENCE_MIN || epsMove > EPS_EVIDENCE_MAX) continue;
    out.push(
      r > 1
        ? { date: asc[i]!.period_end, numerator: r, denominator: 1, source: "detected" }
        : { date: asc[i]!.period_end, numerator: 1, denominator: Math.round(1 / r), source: "detected" },
    );
  }
  return out;
}

function daysBetween(a: string, b: string): number {
  return Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
}

/** Listed splits plus detected ones that no listed split already explains. */
export function mergeSplits(listed: StockSplit[], detected: StockSplit[]): StockSplit[] {
  const out = listed.filter((s) => ratioOf(s) != null);
  for (const d of detected) {
    const rd = ratioOf(d);
    const explained = out.some((s) => {
      const rs = ratioOf(s);
      return rs != null && rd != null && Math.abs(rs / rd - 1) < 0.05 && daysBetween(s.date, d.date) <= 200;
    });
    if (!explained) out.push(d);
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export interface SplitAdjustOptions {
  /** Detect splits from share jumps too (default true). */
  detect?: boolean;
  /** Adjust pre-split rows that carry no share count at all (default false). */
  assumeUnadjusted?: boolean;
}

/**
 * Return copies of `quarters` (same order) with eps_diluted / shares_diluted
 * restated onto the latest share basis. Other fields are untouched. Input
 * rows are never mutated.
 */
export function splitAdjust<T extends PerShareQuarter>(
  quarters: T[],
  splits: StockSplit[],
  opts: SplitAdjustOptions = {},
): T[] {
  const work = quarters.map((q) => ({ ...q }));
  const all = mergeSplits(splits, opts.detect === false ? [] : detectSplitsFromShares(quarters));
  if (all.length === 0) return work;

  // Index rows ascending by period_end without reordering the output.
  const order = work
    .map((q, i) => ({ i, end: q.period_end }))
    .sort((a, b) => a.end.localeCompare(b.end))
    .map((x) => x.i);

  // Newest split first, so the reference rows are already on the latest basis.
  for (const split of [...all].sort((a, b) => b.date.localeCompare(a.date))) {
    const r = ratioOf(split);
    if (r == null) continue;
    const pre = order.filter((i) => work[i]!.period_end < split.date);
    if (pre.length === 0) continue;
    const refIdx = order.find((i) => work[i]!.period_end >= split.date && finitePos(work[i]!.shares_diluted));
    const ref = refIdx != null ? (work[refIdx]!.shares_diluted as number) : null;

    // Decide per pre-split row from share evidence.
    const decision = new Map<number, boolean>();
    for (const i of pre) {
      const s = work[i]!.shares_diluted;
      if (ref == null || !finitePos(s)) continue;
      const asIs = Math.abs(Math.log(ref / s));
      const adjusted = Math.abs(Math.log(ref / (s * r)));
      decision.set(i, adjusted < asIs);
    }
    for (let k = 0; k < pre.length; k++) {
      const i = pre[k]!;
      let apply = decision.get(i);
      if (apply == null) {
        // nearest decided neighbour among pre-split rows
        for (let d = 1; d < pre.length && apply == null; d++) {
          apply = decision.get(pre[k + d] as number) ?? decision.get(pre[k - d] as number);
        }
      }
      if (apply == null) apply = split.source === "detected" ? true : Boolean(opts.assumeUnadjusted);
      if (!apply) continue;
      const q = work[i]!;
      if (q.eps_diluted != null && Number.isFinite(q.eps_diluted)) q.eps_diluted = q.eps_diluted / r;
      if (q.shares_diluted != null && Number.isFinite(q.shares_diluted)) q.shares_diluted = q.shares_diluted * r;
    }
  }
  return work;
}

// ─── Prices ──────────────────────────────────────────────────────────

/** Split ratio as new shares per old share (10:1 → 10, 1:10 reverse → 0.1). */
export function splitRatio(s: StockSplit): number | null {
  return ratioOf(s);
}

/**
 * Put stored daily closes on one (latest) basis. trading.symbol_price_history is appended incrementally, so closes
 * stored before a split can still be on the old basis while later ones are post-split. For each split we look for the
 * jump: last close before the split ÷ first close on/after it ≈ ratio (±30 %). If the jump is there, earlier closes are
 * divided by the ratio; if the series is smooth across the split, it was already adjusted and is left alone.
 * Input ascending by date; returns copies, same order.
 */
export function adjustPricesForSplits<T extends { d: string; close: number }>(history: T[], splits: StockSplit[]): T[] {
  const out = history.map((h) => ({ ...h }));
  for (const s of [...splits].sort((a, b) => b.date.localeCompare(a.date))) {
    const r = ratioOf(s);
    if (r == null) continue;
    const k = out.findIndex((h) => h.d >= s.date);
    if (k <= 0) continue; // split before the first close, or after the last one
    const jump = out[k - 1]!.close / out[k]!.close;
    if (!(jump > 0) || Math.abs(jump / r - 1) > 0.3) continue;
    for (let i = 0; i < k; i++) out[i]!.close = out[i]!.close / r;
  }
  return out;
}

/**
 * Product of split ratios with from < date ≤ to (ISO dates). Multiply a price quoted on `from`'s basis by this to put
 * it on `to`'s basis.
 */
export function splitFactorBetween(splits: StockSplit[], from: string, to: string): number {
  let f = 1;
  for (const s of splits) {
    const r = ratioOf(s);
    if (r != null && s.date > from && s.date <= to) f *= r;
  }
  return f;
}
