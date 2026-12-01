import type { Snapshot, SnapshotQuarter } from "@/lib/snapshot";

import { PriceChart } from "./charts";
import { compactNum, compactUsd, DESTRUCTIVE } from "./format";

const QUARTERS_SHOWN = 8;

export function FundamentalsTab({ snapshot }: { snapshot: Snapshot }) {
  const q = snapshot.quarters;
  const cols = q.slice(0, QUARTERS_SHOWN).reverse();
  const ttm = (pick: (x: SnapshotQuarter) => number | null) =>
    q.length >= 4 && q.slice(0, 4).every((x) => pick(x) != null) ? q.slice(0, 4).reduce((s, x) => s + (pick(x) ?? 0), 0) : null;
  const cap = snapshot.live.market_cap;
  const ni = ttm((x) => x.net_income);
  const rev = ttm((x) => x.revenue);
  const equity = q.find((x) => x.total_equity != null)?.total_equity ?? null;
  const ratio = (d: number | null) => (cap != null && d != null && d > 0 ? (cap / d).toFixed(1) : "—");
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        <Chip label="Market cap" value={compactUsd(cap)} />
        <Chip label="Trailing P/E" value={ratio(ni)} />
        <Chip label="P/S (last 12 months)" value={ratio(rev)} />
        <Chip label="P/B" value={ratio(equity)} />
      </div>

      <section className="card-solid rounded-xl p-4">
        <div className="lbl">Quarterly financials{snapshot.fx !== 1 ? ` · converted to US dollars from ${snapshot.live.reported_currency}` : ""}</div>
        {cols.length === 0 ? (
          <p className="muted mt-3 text-sm italic">No financial statements came back for {snapshot.symbol}.</p>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="lbl border-b border-[hsl(215_30%_22%)]">
                  <th className="px-3 py-2 text-left">Metric</th>
                  {cols.map((c) => (
                    <th key={c.period_end} className="num whitespace-nowrap px-3 py-2 text-right">{c.period_end.slice(0, 7)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <Row label="Revenue" cols={cols} pick={(x) => x.revenue} money />
                <Row label="Gross margin %" cols={cols} pick={(x) => (x.revenue && x.gross_profit != null && x.revenue > 0 ? (x.gross_profit / x.revenue) * 100 : null)} digits={1} />
                <Row label="Operating income" cols={cols} pick={(x) => x.operating_income} money />
                <Row label="Net income" cols={cols} pick={(x) => x.net_income} money />
                <Row label="EPS (diluted)" cols={cols} pick={(x) => x.eps_diluted} digits={2} />
                <Row label="Free cash flow" cols={cols} pick={(x) => x.free_cash_flow} money />
                <Row label="Capex" cols={cols} pick={(x) => (x.capex == null ? null : Math.abs(x.capex))} money />
                <Row label="Diluted shares" cols={cols} pick={(x) => x.shares_diluted ?? null} count />
                <Row label="Total debt" cols={cols} pick={(x) => x.total_debt} money />
                <Row label="Cash" cols={cols} pick={(x) => x.cash} money />
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card-solid rounded-xl p-4">
        <div className="lbl">Share price · last five years</div>
        <div className="mt-2">
          <PriceChart history={snapshot.priceHistory} />
        </div>
      </section>
    </div>
  );
}

function Chip({ label, value }: { label: string; value: string }) {
  return (
    <div className="card-solid rounded-xl p-3">
      <div className="lbl">{label}</div>
      <div className="num mt-1 text-base">{value}</div>
    </div>
  );
}

function Row({
  label,
  cols,
  pick,
  money,
  count,
  digits = 2,
}: {
  label: string;
  cols: SnapshotQuarter[];
  pick: (q: SnapshotQuarter) => number | null;
  money?: boolean;
  count?: boolean;
  digits?: number;
}) {
  return (
    <tr className="border-b border-[hsl(215_30%_18%)] last:border-0">
      <td className="px-3 py-2 text-[#b7c4d6]">{label}</td>
      {cols.map((c) => {
        const v = pick(c);
        return (
          <td key={c.period_end} className="num whitespace-nowrap px-3 py-2 text-right" style={v != null && v < 0 ? { color: DESTRUCTIVE } : undefined}>
            {v == null ? <span className="muted">—</span> : money ? compactUsd(v) : count ? compactNum(v) : v.toFixed(digits)}
          </td>
        );
      })}
    </tr>
  );
}
