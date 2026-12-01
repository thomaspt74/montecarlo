/**
 * POST /api/pull  { symbol }  →  { ok: true, snapshot } | { ok: false, error }
 *
 * Pulls one symbol live from the data provider. Nothing is stored. The key
 * stays on the server. Symbol DEMO returns the built-in sample company and
 * makes no provider call.
 */
import { NextResponse } from "next/server";

import { pullSnapshot } from "@/lib/pull";
import { SAMPLE_SYMBOL, sampleSnapshot } from "@/lib/sample";

export const dynamic = "force-dynamic";

const SYMBOL_RE = /^[A-Z0-9][A-Z0-9.\-]{0,9}$/;

export async function POST(req: Request) {
  let symbol = "";
  try {
    const body = (await req.json()) as { symbol?: unknown };
    symbol = typeof body.symbol === "string" ? body.symbol.trim().toUpperCase() : "";
  } catch {
    // fall through to the validation message
  }
  if (!SYMBOL_RE.test(symbol)) {
    return NextResponse.json({ ok: false, error: "Enter a stock symbol, for example NVDA." }, { status: 400 });
  }
  if (symbol === SAMPLE_SYMBOL) return NextResponse.json({ ok: true, snapshot: sampleSnapshot() });

  const apiKey = process.env.FMP_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json(
      { ok: false, error: "The data provider key (FMP_API_KEY) is not set on the server. Symbol DEMO works without it." },
      { status: 500 },
    );
  }
  try {
    const snapshot = await pullSnapshot(symbol, apiKey);
    if (snapshot.quarters.length === 0 && snapshot.priceHistory.length === 0) {
      const why = snapshot.errors[0] ? ` (${snapshot.errors[0]})` : "";
      return NextResponse.json({ ok: false, error: `Nothing came back for ${symbol}. Check the symbol${why}.` }, { status: 404 });
    }
    return NextResponse.json({ ok: true, snapshot });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Pull failed." }, { status: 502 });
  }
}
