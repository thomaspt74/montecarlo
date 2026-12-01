/**
 * One fixed login for the whole site. PURE helpers (the middleware calls them).
 *
 * The user id and password are read from the server's settings (APP_USER,
 * APP_PASSWORD), not written in the source code, so they never land in the
 * GitHub repo. In production the site refuses to open until both are set.
 */

export type LoginCheck = "ok" | "missing" | "wrong";

/** Compare two strings without stopping at the first difference. */
export function sameText(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

/** Check an Authorization header ("Basic base64(user:password)") against the configured login. */
export function checkLogin(header: string | null | undefined, user: string, password: string): LoginCheck {
  if (!header || !header.startsWith("Basic ")) return "missing";
  let decoded: string;
  try {
    decoded = atob(header.slice(6).trim());
  } catch {
    return "wrong";
  }
  const at = decoded.indexOf(":");
  if (at < 0) return "wrong";
  const okUser = sameText(decoded.slice(0, at), user);
  const okPass = sameText(decoded.slice(at + 1), password);
  return okUser && okPass ? "ok" : "wrong";
}

export const MAX_FAILED_LOGINS = 10;
export const LOCK_WINDOW_MS = 15 * 60 * 1000;

/** Counts wrong logins per address; after MAX_FAILED_LOGINS inside the window, that address is locked out until it passes. */
export class FailedLogins {
  private readonly hits = new Map<string, number[]>();

  private recent(key: string, now: number): number[] {
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < LOCK_WINDOW_MS);
    if (list.length) this.hits.set(key, list);
    else this.hits.delete(key);
    return list;
  }

  locked(key: string, now: number = Date.now()): boolean {
    return this.recent(key, now).length >= MAX_FAILED_LOGINS;
  }

  fail(key: string, now: number = Date.now()): void {
    const list = this.recent(key, now);
    list.push(now);
    this.hits.set(key, list);
    // Keep the table small if many addresses probe the site.
    if (this.hits.size > 5000) this.hits.delete(this.hits.keys().next().value as string);
  }

  clear(key: string): void {
    this.hits.delete(key);
  }
}
