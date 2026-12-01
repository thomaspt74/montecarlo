"use client";

import { useState } from "react";

import { inputFacts, sameInputs, type FairValueResult, type Forecast, type ForecastInputs, type PeRange } from "@/lib/analyze";
import type { Snapshot } from "@/lib/snapshot";

import { Histogram } from "./charts";
import { BRAND, DESTRUCTIVE, SUCCESS, WARNING, share, signedPct, usd } from "./format";

export function ForecastTab({
  snapshot,
  fair,
  inputs,
  pulled,
  onChange,
  onCalculate,
  forecast,
  stale,
}: {
  snapshot: Snapshot;
  fair: FairValueResult | null;
  inputs: ForecastInputs;
  pulled: ForecastInputs;
  onChange: (next: ForecastInputs) => void;
  onCalculate: () => void;
  forecast: Forecast | null;
  stale: boolean;
}) {
  // Bumped on reset so the text boxes re-read the pulled values.
  const [resetKey, setResetKey] = useState(0);
  const facts = inputFacts(snapshot, inputs);
  const edited = !sameInputs(inputs, pulled);
  const growth = facts.revenueGrowthPoints;
  const set = (patch: Partial<ForecastInputs>) => onChange({ ...inputs, ...patch });

  return (
    <div className="space-y-4">
      <section className="card-solid rounded-xl p-4" key={`${snapshot.symbol}-${snapshot.pulledAt}-${resetKey}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="lbl">
            Forecast inputs <span className="font-normal normal-case tracking-normal">· change any box to test your own view</span>
          </div>
          {edited ? (
            <button
              type="button"
              className="text-xs underline"
              style={{ color: WARNING }}
              onClick={() => {
                onChange(pulled);
                setResetKey((k) => k + 1);
              }}
            >
              Reset to pulled values
            </button>
          ) : null}
        </div>
        <div className="mt-2 grid grid-cols-1 gap-x-8 md:grid-cols-2">
          <InputRow label="Earnings per share in 1 year" source={facts.fromFiscalYears ? "Analyst consensus, read off the fiscal-year estimates" : "Analyst consensus, next fiscal year"}>
            <NumField value={inputs.eps1} pulled={pulled.eps1} onCommit={(v) => set({ eps1: v })} prefix="$" label="Earnings per share in 1 year" />
          </InputRow>
          <InputRow label="Earnings per share in 2 years" source={`Implied growth ${facts.growthPct == null ? "—" : signedPct(facts.growthPct)} a year`}>
            <NumField value={inputs.eps2} pulled={pulled.eps2} onCommit={(v) => set({ eps2: v })} prefix="$" label="Earnings per share in 2 years" />
          </InputRow>
          <InputRow label="Own P/E, last 5 years" source="Low · typical · high (25th, 50th, 75th percentile)">
            <RangeField value={inputs.ownPe} pulled={pulled.ownPe} onCommit={(v) => set({ ownPe: v })} label="Own P/E" />
          </InputRow>
          <InputRow label="Peer P/E" source={`Low · typical · high across ${facts.peerCount} peer${facts.peerCount === 1 ? "" : "s"}`}>
            <RangeField value={inputs.peerPe} pulled={pulled.peerPe} onCommit={(v) => set({ peerPe: v })} label="Peer P/E" />
          </InputRow>
          <InputRow label="3-month average price" source="Last 63 trading days; steadies the starting P/E">
            <NumField value={inputs.anchorPrice} pulled={pulled.anchorPrice} onCommit={(v) => set({ anchorPrice: v })} prefix="$" label="3-month average price" />
          </InputRow>
          <InputRow label="Revenue growth spread" source={`Last ${growth.length} year-over-year readings; sets how wide growth can vary`}>
            <span className="num text-sm">
              {growth.length ? `${signedPct(Math.min(...growth), 0)} to ${signedPct(Math.max(...growth), 0)}` : "—"}
            </span>
          </InputRow>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button type="button" className="btn btn-teal" onClick={onCalculate} disabled={!!snapshot.unsupported}>
            Calculate 2-year
          </button>
          <span className="muted text-xs">
            20,000 simulated two-year paths of earnings × P/E, from {usd(facts.currentPrice)} today
            {facts.gaapTtmEps != null ? ` · reported EPS last 12 months ${usd(facts.gaapTtmEps)}` : ""}
            {facts.adjustedTtmEps != null ? ` · analyst-adjusted ${usd(facts.adjustedTtmEps)}` : ""}
          </span>
        </div>
      </section>

      {forecast ? <Results snapshot={snapshot} fair={fair} forecast={forecast} stale={stale} /> : null}
    </div>
  );
}

function Results({ snapshot, fair, forecast, stale }: { snapshot: Snapshot; fair: FairValueResult | null; forecast: Forecast; stale: boolean }) {
  const o = forecast.outlook;
  if (!o.ok) {
    return (
      <div className="card-solid rounded-xl p-4 text-sm" style={{ color: WARNING }}>
        No forecast: {o.reason}.
      </div>
    );
  }
  const price = snapshot.currentPrice;
  const sc = (k: "bear" | "base" | "bull") => o.scenarios.find((s) => s.key === k)!;
  const bear = sc("bear"), base = sc("base"), bull = sc("bull");
  const q = forecast.quote;
  const upside = q && price ? (q.target / price - 1) * 100 : null;
  const a = snapshot.analyst;
  const notes = [...(o.flags ?? []), ...(o.caution ? [o.caution] : [])];
  return (
    <section className="space-y-4" style={stale ? { opacity: 0.55 } : undefined}>
      {stale ? (
        <div className="text-xs" style={{ color: WARNING }}>
          The inputs changed since this was calculated. Press Calculate 2-year to refresh.
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
        <div className="card-glow rounded-xl p-4">
          <div className="lbl">2-year target{forecast.edited ? " · your inputs" : ""}</div>
          <div className="num mt-1 text-[28px]" style={{ color: BRAND }}>{usd(q?.target)}</div>
          <div className="num text-xs" style={{ color: upside != null && upside < 0 ? DESTRUCTIVE : SUCCESS }}>{signedPct(upside)} vs now</div>
        </div>
        <Case label="Bear · 10th percentile" price={bear.price} cagr={bear.impliedCagrPct} color={DESTRUCTIVE} />
        <Case label="Base · median" price={base.price} cagr={base.impliedCagrPct} />
        <Case label="Bull · 90th percentile" price={bull.price} cagr={bull.impliedCagrPct} color={SUCCESS} />
      </div>

      {notes.length ? (
        <ul className="space-y-0.5 text-xs" style={{ color: WARNING }}>
          {notes.map((n) => (
            <li key={n}>⚑ {n}</li>
          ))}
        </ul>
      ) : null}

      {o.simulation ? (
        <div className="card-solid rounded-xl p-4">
          <div className="lbl">Simulated prices in two years</div>
          <div className="mt-2">
            <Histogram
              bins={o.simulation.bins}
              spot={price}
              markers={[
                ...(price != null ? [{ value: price, label: "today", color: WARNING }] : []),
                { value: bear.price, label: "bear", color: DESTRUCTIVE },
                { value: base.price, label: "base", color: "#e6edf5" },
                { value: bull.price, label: "bull", color: SUCCESS },
              ]}
            />
          </div>
          <p className="muted mt-2 text-xs leading-relaxed">
            Chance of ending below today&apos;s price: <b className="num text-[#e6edf5]">{share(o.simulation.probLoss)}</b> · chance of at least 10% a year:{" "}
            <b className="num text-[#e6edf5]">{share(o.simulation.probTenPctYear)}</b> · each 1 turn of P/E moves the base price by{" "}
            <b className="num text-[#e6edf5]">{usd(o.sensitivity.perPeTurn)}</b>
            {o.sensitivity.multipleShareOfSpread != null ? (
              <>
                {" "}· the P/E explains <b className="num text-[#e6edf5]">{share(o.sensitivity.multipleShareOfSpread)}</b> of the uncertainty, earnings the rest
              </>
            ) : null}
            .
          </p>
        </div>
      ) : null}

      <div className="card-solid overflow-x-auto rounded-xl p-4">
        <div className="lbl">How each case is built</div>
        <table className="mt-2 w-full text-sm">
          <thead>
            <tr className="lbl border-b border-[hsl(215_30%_22%)] text-left">
              <th className="px-2 py-2">Case</th>
              <th className="px-2 py-2 text-right">Earnings growth</th>
              <th className="px-2 py-2 text-right">EPS in 2 years</th>
              <th className="px-2 py-2 text-right">P/E paid then</th>
              <th className="px-2 py-2 text-right">Price</th>
              <th className="px-2 py-2 text-right">Return a year</th>
            </tr>
          </thead>
          <tbody>
            {[bear, base, bull].map((s) => (
              <tr key={s.key} className="border-b border-[hsl(215_30%_18%)] last:border-0">
                <td className="px-2 py-2">{s.label}</td>
                <td className="num px-2 py-2 text-right">{signedPct(s.growthPct)}</td>
                <td className="num px-2 py-2 text-right">{usd(s.eps2y)}</td>
                <td className="num px-2 py-2 text-right">{s.multiple.toFixed(1)}×</td>
                <td className="num px-2 py-2 text-right">{usd(s.price)}</td>
                <td className="num px-2 py-2 text-right" style={{ color: s.impliedCagrPct != null && s.impliedCagrPct < 0 ? DESTRUCTIVE : SUCCESS }}>{signedPct(s.impliedCagrPct)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted mt-2 text-xs">
          Target = (bear + 4 × base + bull) ÷ 6. EPS here is on the reported basis of the P/E{o.epsBasisRatio != null && o.epsBasisRatio < 1 ? ` (analyst estimates × ${o.epsBasisRatio.toFixed(2)})` : ""}.
          {q ? <> Plan price, a buying level {Number((q.discountRate * 100).toFixed(1))}% under the target: <span className="num text-[#e6edf5]">{usd(q.discountPrice)}</span>.</> : null}
        </p>
      </div>

      <div className="card-solid overflow-x-auto rounded-xl p-4">
        <div className="lbl">All prices, side by side</div>
        <table className="mt-2 w-full text-sm">
          <thead>
            <tr className="lbl border-b border-[hsl(215_30%_22%)] text-left">
              <th className="px-2 py-2">Source</th>
              <th className="px-2 py-2">Horizon</th>
              <th className="px-2 py-2 text-right">Low / bear</th>
              <th className="px-2 py-2 text-right">Mid / base</th>
              <th className="px-2 py-2 text-right">High / bull</th>
              <th className="px-2 py-2">What it is</th>
            </tr>
          </thead>
          <tbody>
            <Source name="Analysts" horizon="1 year" low={a?.analyst_target_low} mid={a?.analyst_target_mean} high={a?.analyst_target_high} what={`Published price targets${a?.analyst_count ? ` (${a.analyst_count})` : ""}`} />
            <Source name="Outlook" horizon="2 years" low={bear.price} mid={base.price} high={bull.price} what="Earnings × P/E, simulated" />
            <Source name="2-year target" horizon="2 years" low={q?.bandLow} mid={q?.target} high={q?.bandHigh} what="Weighted average of the three cases; low and high are the target ± (bull − bear) ÷ 6" lead />
            <Source name="Range" horizon="2 years" low={forecast.range?.p10} mid={forecast.quote?.target ?? forecast.range?.p50} high={forecast.range?.p90} what={`Around the target, from the stock's ${share(forecast.vol)} yearly volatility`} />
            <Source name="Fair value" horizon="Today" low={fair?.aggregate.low} mid={fair?.aggregate.mid} high={fair?.aggregate.high} what="Blend of valuation methods; worth now, not a forecast" />
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Case({ label, price, cagr, color }: { label: string; price: number; cagr: number | null; color?: string }) {
  return (
    <div className="card-solid rounded-xl p-4">
      <div className="lbl">{label}</div>
      <div className="num mt-1 text-[24px]" style={color ? { color } : undefined}>{usd(price)}</div>
      <div className="num muted text-xs">{signedPct(cagr)} / yr</div>
    </div>
  );
}

function Source({ name, horizon, low, mid, high, what, lead }: { name: string; horizon: string; low?: number | null; mid?: number | null; high?: number | null; what: string; lead?: boolean }) {
  return (
    <tr className="border-b border-[hsl(215_30%_18%)] last:border-0">
      <td className="px-2 py-2" style={lead ? { color: BRAND, fontWeight: 600 } : undefined}>{name}</td>
      <td className="muted px-2 py-2 text-xs">{horizon}</td>
      <td className="num px-2 py-2 text-right">{usd(low)}</td>
      <td className="num px-2 py-2 text-right" style={lead ? { color: BRAND } : undefined}>{usd(mid)}</td>
      <td className="num px-2 py-2 text-right">{usd(high)}</td>
      <td className="muted px-2 py-2 text-xs">{what}</td>
    </tr>
  );
}

function InputRow({ label, source, children }: { label: string; source: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-[hsl(215_30%_18%)] py-2.5">
      <div>
        <div className="text-sm">{label}</div>
        <div className="text-[11px] text-[#6f8198]">{source}</div>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

const parse = (s: string): number | null => {
  const n = Number(s.replace(/[$,\s]/g, ""));
  return s.trim() !== "" && Number.isFinite(n) && n > 0 ? n : null;
};
const show = (n: number | null | undefined) => (n == null ? "" : String(Math.round(n * 100) / 100));

function NumField({ value, pulled, onCommit, prefix, label }: { value: number | null; pulled: number | null; onCommit: (v: number | null) => void; prefix?: string; label: string }) {
  const [text, setText] = useState(show(value));
  return (
    <span className="num inline-flex items-center gap-1 text-sm">
      {prefix ? <span className="muted">{prefix}</span> : null}
      <input
        className={`field num w-24 text-right text-sm ${value !== pulled ? "changed" : ""}`}
        inputMode="decimal"
        aria-label={label}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onCommit(parse(e.target.value));
        }}
      />
    </span>
  );
}

function RangeField({ value, pulled, onCommit, label }: { value: PeRange | null; pulled: PeRange | null; onCommit: (v: PeRange | null) => void; label: string }) {
  const [t, setT] = useState<[string, string, string]>([show(value?.p25), show(value?.p50), show(value?.p75)]);
  const changed = JSON.stringify(value) !== JSON.stringify(pulled);
  const names = ["low", "typical", "high"];
  return (
    <span className="inline-flex items-center gap-1">
      {t.map((s, i) => (
        <input
          key={i}
          className={`field num w-[68px] text-right text-sm ${changed ? "changed" : ""}`}
          inputMode="decimal"
          aria-label={`${label} ${names[i]}`}
          placeholder="—"
          value={s}
          onChange={(e) => {
            const next = [...t] as [string, string, string];
            next[i] = e.target.value;
            setT(next);
            const [a, b, c] = next.map(parse);
            // All three, in order, or the range is not used.
            onCommit(a != null && b != null && c != null && a <= b && b <= c ? { p25: a, p50: b, p75: c } : null);
          }}
        />
      ))}
    </span>
  );
}
