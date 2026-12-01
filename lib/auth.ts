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

/**
 * Clean a value read from the .env file: drop surrounding spaces, a stray
 * Windows line ending, and one pair of matching quotes around the whole value
 * (`APP_PASSWORD="abc"` means abc, as people expect).
 */
export function cleanSetting(value: string | undefined): string {
  let v = (value ?? "").trim();
  if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v.at(-1) === v[0]) v = v.slice(1, -1);
  return v;
}

/** Base64 → text, read as UTF-8 (browsers send non-English letters such as é or £ that way). Null when garbled. */
function decodeBase64Utf8(b64: string): string | null {
  try {
    const binary = atob(b64);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export interface LoginDetail {
  result: LoginCheck;
  /** For the server log on a wrong attempt: which part did not match (never the values themselves). */
  userMatched?: boolean;
  passwordLengthMatched?: boolean;
}

/** Check an Authorization header ("Basic base64(user:password)") against the configured login, with the reason. */
export function checkLoginDetail(header: string | null | undefined, user: string, password: string): LoginDetail {
  if (!header || !header.startsWith("Basic ")) return { result: "missing" };
  const decoded = decodeBase64Utf8(header.slice(6).trim());
  if (decoded == null) return { result: "wrong" };
  const at = decoded.indexOf(":");
  if (at < 0) return { result: "wrong" };
  const typedUser = decoded.slice(0, at).trim();
  const typedPass = decoded.slice(at + 1);
  const okUser = sameText(typedUser, user);
  const okPass = sameText(typedPass, password);
  if (okUser && okPass) return { result: "ok" };
  return { result: "wrong", userMatched: okUser, passwordLengthMatched: typedPass.length === password.length };
}

/** Check an Authorization header ("Basic base64(user:password)") against the configured login. */
export function checkLogin(header: string | null | undefined, user: string, password: string): LoginCheck {
  return checkLoginDetail(header, user, password).result;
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
