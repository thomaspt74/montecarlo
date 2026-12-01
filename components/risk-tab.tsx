import type { Forecast } from "@/lib/analyze";
import type { Snapshot } from "@/lib/snapshot";

import { FanChart, Histogram } from "./charts";
import { BRAND, DESTRUCTIVE, SUCCESS, WARNING, share, usd } from "./format";

export function RiskTab({ snapshot, forecast, stale, onGoToForecast }: { snapshot: Snapshot; forecast: Forecast | null; stale: boolean; onGoToForecast: () => void }) {
  const risk = forecast?.risk ?? null;
  const range = forecast?.range ?? null;
  const price = snapshot.currentPrice;
  if (!forecast || !risk || !range || !forecast.quote || price == null) {
    return (
      <div className="card-solid rounded-xl p-8 text-center">
        <p className="text-sm">The risk view is built around the 2-year target.</p>
        <button type="button" className="btn btn-teal mt-3" onClick={onGoToForecast}>
          Go to 2-year forecast and calculate
        </button>
      </div>
    );
  }
  const target = forecast.quote.target;
  return (
    <div className="space-y-4" style={stale ? { opacity: 0.55 } : undefined}>
      {stale ? (
        <div className="text-xs" style={{ color: WARNING }}>
          The forecast inputs changed since this was calculated. Recalculate on the 2-year forecast tab.
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-5">
        <Tile label="Ends below today's price" value={share(risk.probBelowToday)} color={DESTRUCTIVE} />
        <Tile label="Ends down 30% or more" value={share(risk.probDown30)} color={DESTRUCTIVE} />
        <Tile label="Ends down 50% or more" value={share(risk.probDown50, 1)} color={DESTRUCTIVE} />
        <Tile label="Down 30% at some point" value={share(risk.probEverDown30)} color={WARNING} />
        <Tile label="Typical worst drop on the way" value={share(risk.medianMaxDrawdown)} hint={`1 path in 10: ${share(risk.severeMaxDrawdown)} or worse`} />
      </div>

      <section className="card-solid rounded-xl p-4">
        <div className="lbl">Price range, month by month</div>
        <div className="mt-2">
          <FanChart fan={risk.fan} spot={price} target={target} />
        </div>
        <p className="muted mt-2 text-xs">
          Line: the middle path, ending on the target of <span className="num" style={{ color: BRAND }}>{usd(target)}</span>. Darker band: half of all paths. Lighter band: eight in ten.
        </p>
      </section>

      <section className="card-solid rounded-xl p-4">
        <div className="lbl">Where the price ends in two years</div>
        <div className="mt-2">
          <Histogram
            bins={range.bins}
            spot={price}
            markers={[
              { value: price, label: "today", color: WARNING },
              { value: range.p10, label: "10th", color: DESTRUCTIVE },
              { value: range.p50, label: "target", color: BRAND },
              { value: range.p90, label: "90th", color: SUCCESS },
            ]}
          />
        </div>
      </section>

      <p className="muted text-[11px] leading-relaxed">
        These numbers come from the stock&apos;s own price swings: {share(risk.vol)} a year
        {forecast.volSource === "realized" ? ", measured over the last year of daily closes" : " (a default; too little price history to measure)"}. {risk.paths.toLocaleString()} paths start at
        today&apos;s price and are centred on the 2-year target, so the middle always ends on it; the spread is a model, not extra targets. This is a different lens
        from the earnings × P/E simulation on the 2-year forecast tab, so its chance of loss is usually higher. &quot;At some point&quot; and the worst drop use month-end prices.
      </p>
    </div>
  );
}

function Tile({ label, value, color, hint }: { label: string; value: string; color?: string; hint?: string }) {
  return (
    <div className="card-solid rounded-xl p-3.5">
      <div className="lbl">{label}</div>
      <div className="num mt-1 text-[22px]" style={color ? { color } : undefined}>{value}</div>
      {hint ? <div className="muted num mt-0.5 text-[11px]">{hint}</div> : null}
    </div>
  );
}
