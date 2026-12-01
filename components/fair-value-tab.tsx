import type { FairValueResult } from "@/lib/analyze";
import { rowWeight, NOT_BLENDED } from "@/lib/fair-value/aggregate";
import { excludedReason, methodHighlight } from "@/lib/fair-value/display";
import { METHOD_META } from "@/lib/fair-value/method-meta";
import type { Snapshot } from "@/lib/snapshot";

import { BRAND, signedPct, tone, usd } from "./format";

const CONFIDENCE = { high: "High", medium: "Medium", low: "Low" } as const;

export function FairValueTab({ snapshot, fair }: { snapshot: Snapshot; fair: FairValueResult | null }) {
  if (!fair) {
    return <div className="card-solid rounded-xl p-6 text-center text-sm muted">{snapshot.unsupported ?? "Fair value could not be calculated for this symbol."}</div>;
  }
  const a = fair.aggregate;
  const price = fair.inputs.currentPrice;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
        <div className="card-glow rounded-xl p-4">
          <div className="lbl">Fair value today</div>
          <div className="num mt-1 text-[26px]" style={{ color: BRAND }}>{usd(a.mid)}</div>
          <div className="num text-xs" style={{ color: tone(a.discountPct) }}>
            {a.discountPct == null ? "—" : `${signedPct(a.discountPct)} vs price ${usd(price)}`}
          </div>
        </div>
        <Stat label="Low" value={usd(a.low)} />
        <Stat label="High" value={usd(a.high)} />
        <Stat label="Methods used" value={`${a.contributing} of ${fair.rows.length}`} />
      </div>

      <section className="card-solid overflow-x-auto rounded-xl p-4">
        <div className="lbl">By method</div>
        <table className="mt-2 w-full text-sm">
          <thead>
            <tr className="lbl border-b border-[hsl(215_30%_22%)] text-left">
              <th className="px-2 py-2">Method</th>
              <th className="px-2 py-2 text-right">Low</th>
              <th className="px-2 py-2 text-right">Mid</th>
              <th className="px-2 py-2 text-right">High</th>
              <th className="px-2 py-2 text-right">Vs price</th>
              <th className="px-2 py-2">Confidence</th>
              <th className="px-2 py-2 text-right">Weight</th>
            </tr>
          </thead>
          <tbody>
            {fair.rows.map((r) => {
              const meta = METHOD_META[r.method];
              const why = excludedReason(r);
              const notBlended = NOT_BLENDED[r.method];
              const hint = methodHighlight(r.method, r.inputs);
              return (
                <tr key={r.method} className="border-b border-[hsl(215_30%_18%)] align-top last:border-0">
                  <td className="px-2 py-2">
                    <details>
                      <summary className="cursor-pointer">
                        {meta.label}
                        {hint ? <span className="muted ml-2 text-xs">{hint}</span> : null}
                      </summary>
                      <p className="muted mt-1.5 max-w-xl text-xs leading-relaxed">{meta.whatItIs}</p>
                      <p className="muted mt-1 max-w-xl text-xs leading-relaxed">{meta.formula}</p>
                      <p className="muted mt-1 max-w-xl text-xs">Source: {meta.source}</p>
                    </details>
                    {why ? <p className="mt-1 max-w-xl text-xs" style={{ color: "hsl(45 96% 64%)" }}>Not used: {why}</p> : null}
                  </td>
                  <td className="num px-2 py-2 text-right">{usd(r.fair_low)}</td>
                  <td className="num px-2 py-2 text-right">{usd(r.fair_mid)}</td>
                  <td className="num px-2 py-2 text-right">{usd(r.fair_high)}</td>
                  <td className="num px-2 py-2 text-right" style={{ color: tone(r.discount_pct_to_mid) }}>{signedPct(r.discount_pct_to_mid)}</td>
                  <td className="px-2 py-2 text-xs">{r.fair_mid == null ? <span className="muted">—</span> : CONFIDENCE[r.confidence]}</td>
                  <td className="num px-2 py-2 text-right text-xs">
                    {r.fair_mid == null ? <span className="muted">—</span> : notBlended ? <span className="muted">shown only</span> : `${rowWeight({ ...r, computed_at: snapshot.pulledAt })}×`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <p className="muted text-[11px] leading-relaxed">
        What the business is worth today, not where the price will be. Up to ten methods, blended as a confidence-weighted median (high 3×, medium 2×, low 1×;
        analyst targets and free-cash-flow yield 1×; the reverse DCF is shown but not blended), so one outlying method cannot move the result much. Methods that do
        not fit the company&apos;s sector are left out. Peer methods need at least three peers with data ({snapshot.peers.length} came back). Risk-free rate used:{" "}
        {(snapshot.riskFreeRate * 100).toFixed(2)}%.
      </p>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="card-solid rounded-xl p-4">
      <div className="lbl">{label}</div>
      <div className="num mt-1 text-[22px]">{value}</div>
    </div>
  );
}
