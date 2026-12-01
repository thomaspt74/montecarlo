"use client";

import { useMemo, useState } from "react";

import { defaultInputs, fairValue, runForecast, sameInputs, type Forecast, type ForecastInputs } from "@/lib/analyze";
import type { Snapshot } from "@/lib/snapshot";

import { FairValueTab } from "./fair-value-tab";
import { ForecastTab } from "./forecast-tab";
import { usd, WARNING } from "./format";
import { FundamentalsTab } from "./fundamentals-tab";
import { RiskTab } from "./risk-tab";

type TabKey = "fundamentals" | "fair-value" | "forecast" | "risk";
const TABS: { key: TabKey; label: string }[] = [
  { key: "fundamentals", label: "Fundamentals" },
  { key: "fair-value", label: "Fair value" },
  { key: "forecast", label: "2-year forecast" },
  { key: "risk", label: "Risk" },
];

export function Console() {
  const [symbol, setSymbol] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [inputs, setInputs] = useState<ForecastInputs | null>(null);
  const [forecast, setForecast] = useState<{ result: Forecast; inputs: ForecastInputs } | null>(null);
  const [tab, setTab] = useState<TabKey>("fundamentals");

  const fair = useMemo(() => (snapshot ? fairValue(snapshot) : null), [snapshot]);
  const pulled = useMemo(() => (snapshot ? defaultInputs(snapshot, fair) : null), [snapshot, fair]);

  async function pull(sym: string) {
    const s = sym.trim().toUpperCase();
    if (!s || busy) return;
    setBusy(true);
    setError(null);
    try {
      const resp = await fetch("/api/pull", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ symbol: s }) });
      const json = (await resp.json()) as { ok: boolean; snapshot?: Snapshot; error?: string };
      if (!json.ok || !json.snapshot) {
        setError(json.error ?? "Pull failed.");
        return;
      }
      const snap = json.snapshot;
      setSnapshot(snap);
      setInputs(defaultInputs(snap, fairValue(snap)));
      setForecast(null);
      setSymbol(snap.symbol);
      setTab("fundamentals");
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  function calculate() {
    if (!snapshot || !inputs) return;
    setForecast({ result: runForecast(snapshot, fair, inputs), inputs });
  }

  const stale = !!forecast && !!inputs && !sameInputs(forecast.inputs, inputs);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Two-Year Forecast</h1>
          <p className="muted mt-1 text-[13px]">Pull a company&apos;s fundamentals, value it today, and simulate where the price could be in two years.</p>
        </div>
        {snapshot?.sample ? (
          <span className="rounded-md border px-2 py-1 text-[11px]" style={{ color: WARNING, borderColor: "hsl(45 96% 64% / 0.4)" }}>
            Sample company · invented numbers
          </span>
        ) : null}
      </div>

      <form
        className="card-solid flex flex-wrap items-center gap-2.5 rounded-xl p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void pull(symbol);
        }}
      >
        <input
          className="field num w-36 !py-2 text-sm uppercase"
          placeholder="Symbol"
          aria-label="Stock symbol"
          value={symbol}
          onChange={(e) => setSymbol(e.target.value.toUpperCase())}
          maxLength={10}
        />
        <button type="submit" className="btn btn-teal" disabled={busy || !symbol.trim()}>
          {busy ? "Pulling…" : "Pull fundamentals"}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => void pull("DEMO")}>
          Try the sample
        </button>
        {snapshot ? (
          <span className="muted ml-1 text-xs">
            {snapshot.name ?? snapshot.symbol}
            {snapshot.live.industry ? ` · ${snapshot.live.industry}` : ""} · now <span className="num text-[#e6edf5]">{usd(snapshot.currentPrice)}</span> ·{" "}
            {snapshot.sample ? `sample frozen at ${snapshot.asOf}` : `pulled ${new Date(snapshot.pulledAt).toLocaleString()}`}
          </span>
        ) : (
          <span className="muted ml-1 text-xs">US-listed stocks. Each pull is live; nothing is saved.</span>
        )}
      </form>

      {error ? (
        <div className="card-solid rounded-xl p-3 text-sm" style={{ color: "hsl(0 91% 75%)" }}>
          {error}
        </div>
      ) : null}

      {snapshot ? (
        <>
          {snapshot.unsupported ? (
            <div className="card-solid rounded-xl p-3 text-sm" style={{ color: WARNING }}>
              {snapshot.unsupported} Fair value and the forecast are not available for this symbol.
            </div>
          ) : null}
          {snapshot.errors.length + snapshot.warnings.length > 0 ? (
            <details className="card-solid rounded-xl p-3 text-xs" style={{ color: WARNING }}>
              <summary className="cursor-pointer">
                {snapshot.errors.length + snapshot.warnings.length} data feed{snapshot.errors.length + snapshot.warnings.length === 1 ? "" : "s"} did not come back. Some numbers may be missing.
              </summary>
              <ul className="muted mt-2 space-y-0.5">
                {[...snapshot.errors, ...snapshot.warnings].map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </details>
          ) : null}

          <div className="flex flex-wrap gap-1 border-b border-[hsl(215_30%_22%)]" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => setTab(t.key)}
                className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
                  tab === t.key ? "border-[hsl(171_77%_64%)] text-[#e6edf5]" : "border-transparent text-[#8fa1b8] hover:text-[#e6edf5]"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div role="tabpanel">
            {tab === "fundamentals" && <FundamentalsTab snapshot={snapshot} />}
            {tab === "fair-value" && <FairValueTab snapshot={snapshot} fair={fair} />}
            {tab === "forecast" && inputs && pulled && (
              <ForecastTab
                snapshot={snapshot}
                fair={fair}
                inputs={inputs}
                pulled={pulled}
                onChange={setInputs}
                onCalculate={calculate}
                forecast={forecast?.result ?? null}
                stale={stale}
              />
            )}
            {tab === "risk" && <RiskTab snapshot={snapshot} forecast={forecast?.result ?? null} stale={stale} onGoToForecast={() => setTab("forecast")} />}
          </div>
        </>
      ) : (
        <div className="card-solid rounded-xl p-8 text-center">
          <p className="text-sm">Enter a symbol and press Pull fundamentals.</p>
          <p className="muted mt-1 text-xs">No data provider key yet? Press Try the sample to see every screen with an invented company.</p>
        </div>
      )}

      <p className="muted text-[11px]">Educational estimates, not investment advice. Every figure is a range, never a promise.</p>
    </div>
  );
}
