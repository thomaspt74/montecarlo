import { BRAND, DESTRUCTIVE, WARNING, usd } from "./format";

const AXIS = "#6f8198";
const MONO = "JetBrains Mono, ui-monospace, Menlo, monospace";

function niceTicks(lo: number, hi: number, count = 5): number[] {
  const span = hi - lo;
  if (!(span > 0)) return [lo];
  const raw = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(v);
  return out;
}

/** Five years of daily closes as a line. */
export function PriceChart({ history }: { history: { d: string; close: number }[] }) {
  if (history.length < 2) return <p className="muted text-sm">No price history.</p>;
  const W = 1160, H = 220, L = 52, R = 12, T = 10, B = 24;
  const lo = Math.min(...history.map((p) => p.close));
  const hi = Math.max(...history.map((p) => p.close));
  const pad = (hi - lo) * 0.06 || 1;
  const y0 = Math.max(0, lo - pad), y1 = hi + pad;
  const X = (i: number) => L + (i / (history.length - 1)) * (W - L - R);
  const Y = (v: number) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  const step = Math.max(1, Math.floor(history.length / 600));
  const idx = history.map((_, i) => i).filter((i) => i % step === 0 || i === history.length - 1);
  const path = idx.map((i, k) => `${k ? "L" : "M"}${X(i).toFixed(1)},${Y(history[i]!.close).toFixed(1)}`).join("");
  const years = [...new Set(history.map((p) => p.d.slice(0, 4)))].slice(1);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="Share price, last five years">
      {niceTicks(y0, y1, 4).map((v) => (
        <g key={v}>
          <line x1={L} x2={W - R} y1={Y(v)} y2={Y(v)} stroke="hsl(215 30% 20%)" />
          <text x={L - 6} y={Y(v) + 4} fill={AXIS} fontSize="11" fontFamily={MONO} textAnchor="end">${v.toFixed(v < 10 ? 1 : 0)}</text>
        </g>
      ))}
      {years.map((yr) => {
        const i = history.findIndex((p) => p.d.startsWith(yr));
        return <text key={yr} x={X(i)} y={H - 6} fill={AXIS} fontSize="11" fontFamily={MONO}>{yr}</text>;
      })}
      <path d={path} fill="none" stroke={BRAND} strokeWidth="1.6" />
    </svg>
  );
}

export interface Marker {
  value: number;
  label: string;
  color: string;
}

/** Distribution of simulated prices with labelled marks. Bars below `spot` are red. */
export function Histogram({ bins, markers, spot }: { bins: { lo: number; hi: number; count: number }[]; markers: Marker[]; spot: number | null }) {
  if (!bins.length) return null;
  const W = 1160, H = 150, T = 34, B = 22;
  const lo = bins[0]!.lo, hi = bins[bins.length - 1]!.hi;
  const max = Math.max(...bins.map((b) => b.count), 1);
  const X = (v: number) => ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * W;
  // Stagger labels on two rows so neighbours do not overlap.
  const sorted = [...markers].filter((m) => Number.isFinite(m.value)).sort((a, b) => a.value - b.value);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="Distribution of simulated two-year prices">
      {bins.map((b, i) => {
        const h = (b.count / max) * (H - T - B);
        const red = spot != null && (b.lo + b.hi) / 2 < spot;
        return <rect key={i} x={X(b.lo) + 1} y={H - B - h} width={Math.max(1, X(b.hi) - X(b.lo) - 2)} height={h} rx="2" fill={red ? DESTRUCTIVE : BRAND} opacity="0.6" />;
      })}
      {sorted.map((m, k) => {
        const x = X(m.value);
        const row = k % 2;
        const right = x > W - 150;
        return (
          <g key={m.label}>
            <line x1={x} x2={x} y1={row ? 18 : 4} y2={H - B} stroke={m.color} strokeDasharray="3 3" />
            <text x={right ? x - 5 : x + 5} y={row ? 28 : 13} fill={m.color} fontSize="11" fontFamily={MONO} textAnchor={right ? "end" : "start"}>
              {m.label} {usd(m.value, 0)}
            </text>
          </g>
        );
      })}
      {niceTicks(lo, hi, 6).map((v) => (
        <text key={v} x={X(v)} y={H - 6} fill={AXIS} fontSize="11" fontFamily={MONO} textAnchor="middle">${v.toFixed(0)}</text>
      ))}
    </svg>
  );
}

export interface FanDatum {
  month: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

/**
 * Month-by-month price bands: 10th–90th (light), 25th–75th (darker), median line, today's price.
 * Only the target is labelled at the end: the 10th / 90th figures are on the chart below it, from one simulation.
 */
export function FanChart({ fan, spot, target }: { fan: FanDatum[]; spot: number; target: number }) {
  const W = 1160, H = 300, L = 56, R = 86, T = 12, B = 26;
  const lo = Math.min(...fan.map((f) => f.p10), spot);
  const hi = Math.max(...fan.map((f) => f.p90), spot);
  const pad = (hi - lo) * 0.05;
  const y0 = Math.max(0, lo - pad), y1 = hi + pad;
  const last = fan[fan.length - 1]!;
  const X = (m: number) => L + (m / last.month) * (W - L - R);
  const Y = (v: number) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  const band = (a: keyof FanDatum, b: keyof FanDatum) =>
    fan.map((f, i) => `${i ? "L" : "M"}${X(f.month)},${Y(f[b])}`).join("") +
    [...fan].reverse().map((f) => `L${X(f.month)},${Y(f[a])}`).join("") + "Z";
  const line = fan.map((f, i) => `${i ? "L" : "M"}${X(f.month)},${Y(f.p50)}`).join("");
  const end = (v: number, label: string, color: string) => (
    <text x={X(last.month) + 6} y={Y(v) + 4} fill={color} fontSize="11" fontFamily={MONO}>{label} {usd(v, 0)}</text>
  );
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="Simulated price range, month by month, over two years">
      {niceTicks(y0, y1, 5).map((v) => (
        <g key={v}>
          <line x1={L} x2={W - R} y1={Y(v)} y2={Y(v)} stroke="hsl(215 30% 20%)" />
          <text x={L - 6} y={Y(v) + 4} fill={AXIS} fontSize="11" fontFamily={MONO} textAnchor="end">${v.toFixed(0)}</text>
        </g>
      ))}
      {[0, 6, 12, 18, 24].filter((m) => m <= last.month).map((m) => (
        <text key={m} x={X(m)} y={H - 6} fill={AXIS} fontSize="11" fontFamily={MONO} textAnchor="middle">{m === 0 ? "today" : `${m} mo`}</text>
      ))}
      <path d={band("p10", "p90")} fill={BRAND} opacity="0.14" />
      <path d={band("p25", "p75")} fill={BRAND} opacity="0.22" />
      <path d={line} fill="none" stroke={BRAND} strokeWidth="2" />
      <line x1={L} x2={W - R} y1={Y(spot)} y2={Y(spot)} stroke={WARNING} strokeDasharray="4 4" />
      <text x={L + 6} y={Y(spot) - 5} fill={WARNING} fontSize="11" fontFamily={MONO}>today {usd(spot, 0)}</text>
      {end(target, "target", BRAND)}
    </svg>
  );
}
