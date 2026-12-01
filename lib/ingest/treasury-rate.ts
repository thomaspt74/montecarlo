/**
 * Fetch the current 3-month Treasury bill rate from FRED's public CSV.
 *
 * Used by `getRiskFreeRate()` so the Black-Scholes pricer in the Risk
 * Panel uses a live r, matching what listed-options pricing engines
 * (and Robinhood's Simulated Returns) consume. Without this we were
 * hardcoded at 4.5% — a 25-bp gap from the actual mid-2026 rate, which
 * showed up as a per-share BS drift on long-dated LEAPS positions.
 *
 * Source: FRED series DTB3 — "3-Month Treasury Bill: Secondary Market
 * Rate, Daily." Public CSV, no auth, no API key. Updated every U.S.
 * business day around 4 PM ET.
 *
 * Output: decimal rate (e.g., 4.27% → 0.0427). Returns null on any
 * failure — caller falls back to the calibrated DEFAULT_RISK_FREE_RATE
 * so the pricing path always returns a usable number.
 */

const FRED_CSV_URL = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DTB3";

const FETCH_TIMEOUT_MS = 4_000;

export async function fetchCurrentTreasuryRate(): Promise<number | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    const res = await fetch(FRED_CSV_URL, {
      headers: { "User-Agent": "OptionJournal/1.0 (+optionjournal.app)" },
      signal: controller.signal,
      cache: "no-store",
    });
    if (!res.ok) return null;

    const text = await res.text();
    return parseLatestRate(text);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Parse FRED's CSV format and return the most recent non-blank rate.
 * Exported for tests.
 *
 * FRED uses "." for missing/holiday rows. Walk lines bottom-up so the
 * freshest non-missing reading wins.
 */
export function parseLatestRate(csv: string): number | null {
  const lines = csv.split(/\r?\n/);
  // Skip the header row (lines[0] = "DATE,DTB3").
  for (let i = lines.length - 1; i >= 1; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    const parts = line.split(",");
    if (parts.length !== 2) continue;
    const raw = parts[1];
    if (!raw || raw === ".") continue;
    const pct = parseFloat(raw);
    if (Number.isNaN(pct)) continue;
    // FRED reports rate in PERCENT. Sanity-cap at 20% to reject
    // garbage (in normal markets DTB3 sits between 0% and 7%).
    if (pct < 0 || pct > 20) continue;
    return pct / 100;
  }
  return null;
}
