/**
 * Shared FMP HTTP client. Every call to financialmodelingprep.com goes
 * through `fmpFetch` so the whole process respects one rate budget.
 *
 *   - Sliding-window limiter: at most FMP_CALLS_PER_MIN calls (default
 *     250, FMP Starter allows 300) in any rolling 60s window. In-process
 *     (module-level) — a second Node process has its own window.
 *   - Retry on 429 / 5xx / network error: 3 retries with 2s, 4s, 8s
 *     backoff. A Retry-After header (seconds or HTTP date) wins over the
 *     backoff step (capped at 60s).
 *
 * The final non-OK Response is returned (not thrown) so callers keep their
 * existing `if (!resp.ok) throw …` handling.
 */

export const FMP_BASE_URL = "https://financialmodelingprep.com/stable";

const DEFAULT_CALLS_PER_MIN = 250;
const WINDOW_MS = 60_000;
const BACKOFF_MS = [2_000, 4_000, 8_000];
const MAX_RETRY_AFTER_MS = 60_000;

export type Sleep = (ms: number) => Promise<void>;

const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class SlidingWindowLimiter {
  private stamps: number[] = [];

  constructor(
    readonly limit: number,
    readonly windowMs: number = WINDOW_MS,
    private readonly now: () => number = Date.now,
    private readonly sleep: Sleep = realSleep,
  ) {}

  /** Resolves once a call slot is free; records the call. */
  async acquire(): Promise<void> {
    for (;;) {
      const t = this.now();
      while (this.stamps.length > 0 && this.stamps[0]! <= t - this.windowMs) this.stamps.shift();
      if (this.stamps.length < this.limit) {
        this.stamps.push(t);
        return;
      }
      const wait = this.stamps[0]! + this.windowMs - t;
      await this.sleep(Math.max(1, wait));
    }
  }

  /** Calls recorded in the current window (for tests / diagnostics). */
  inWindow(): number {
    const t = this.now();
    return this.stamps.filter((s) => s > t - this.windowMs).length;
  }
}

export function callsPerMinuteFromEnv(): number {
  const raw = typeof process !== "undefined" ? process.env.FMP_CALLS_PER_MIN : undefined;
  const n = raw != null ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_CALLS_PER_MIN;
}

let sharedLimiter: SlidingWindowLimiter | null = null;

/** The process-wide limiter (created on first use from FMP_CALLS_PER_MIN). */
export function getFmpLimiter(): SlidingWindowLimiter {
  if (!sharedLimiter) sharedLimiter = new SlidingWindowLimiter(callsPerMinuteFromEnv());
  return sharedLimiter;
}

/** Test hook: drop the shared limiter so the next call re-reads the env. */
export function resetFmpLimiterForTests(): void {
  sharedLimiter = null;
}

/** Parse Retry-After (delta-seconds or HTTP date) → ms, or null. */
export function parseRetryAfter(value: string | null | undefined, nowMs: number = Date.now()): number | null {
  if (!value) return null;
  const v = value.trim();
  if (/^\d+(\.\d+)?$/.test(v)) return Math.min(MAX_RETRY_AFTER_MS, Math.round(Number(v) * 1000));
  const at = Date.parse(v);
  if (!Number.isFinite(at)) return null;
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, at - nowMs));
}

function retryable(status: number): boolean {
  return status === 429 || status >= 500;
}

export interface FmpFetchOptions {
  fetchImpl?: typeof globalThis.fetch;
  limiter?: SlidingWindowLimiter;
  sleep?: Sleep;
}

/**
 * Rate-limited, retrying fetch for FMP URLs. Returns the last Response;
 * re-throws the last network error if every attempt threw.
 */
export async function fmpFetch(url: string, opts: FmpFetchOptions = {}): Promise<Response> {
  const f = opts.fetchImpl ?? globalThis.fetch;
  const limiter = opts.limiter ?? getFmpLimiter();
  const sleep = opts.sleep ?? realSleep;

  for (let attempt = 0; ; attempt++) {
    await limiter.acquire();
    let resp: Response | null = null;
    let err: unknown = null;
    try {
      resp = await f(url);
    } catch (e) {
      err = e;
    }
    const last = attempt >= BACKOFF_MS.length;
    if (resp && !retryable(resp.status)) return resp;
    if (last) {
      if (resp) return resp;
      throw err;
    }
    const retryAfter = resp ? parseRetryAfter(resp.headers?.get?.("retry-after")) : null;
    await sleep(retryAfter ?? BACKOFF_MS[attempt]!);
  }
}

/** Build a /stable/ URL with query params. */
export function fmpUrl(path: string, params: Record<string, string>): string {
  const url = new URL(`${FMP_BASE_URL}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}
