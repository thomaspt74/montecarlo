/**
 * Site login: one fixed user id and password (APP_USER / APP_PASSWORD in the
 * server's .env). Every page and API call needs it; the browser shows its
 * own sign-in box.
 *
 * - Production with no login configured: the site stays closed (503), so it
 *   can never be put on the internet open by accident.
 * - Development (npm run dev) with no login configured: open.
 * - Ten wrong attempts from one address inside 15 minutes lock that address out.
 */
import { NextResponse, type NextRequest } from "next/server";

import { checkLoginDetail, cleanSetting, FailedLogins } from "@/lib/auth";

const failed = new FailedLogins();

const ask = () =>
  new NextResponse("Sign in required.", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="Two-Year Forecast", charset="UTF-8"' } });

export function middleware(req: NextRequest) {
  const user = cleanSetting(process.env.APP_USER);
  const password = cleanSetting(process.env.APP_PASSWORD);
  if (!user || !password) {
    if (process.env.NODE_ENV !== "production") return NextResponse.next();
    return new NextResponse("Login is not set up. Set APP_USER and APP_PASSWORD in the server's .env file and restart.", { status: 503 });
  }

  const address = (req.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  if (failed.locked(address)) {
    return new NextResponse("Too many wrong sign-in attempts. Try again in 15 minutes.", { status: 429, headers: { "Retry-After": "900" } });
  }
  const check = checkLoginDetail(req.headers.get("authorization"), user, password);
  if (check.result === "ok") {
    failed.clear(address);
    return NextResponse.next();
  }
  if (check.result === "wrong") {
    failed.fail(address);
    // Shows in `docker logs montecarlo`. Says which part was wrong, never the values.
    console.warn(
      `[login] wrong sign-in from ${address}: user id ${check.userMatched ? "matched" : "did NOT match"}, ` +
        `password ${check.passwordLengthMatched ? "has the right length but differs" : "has a different length than the one in .env"}`,
    );
  }
  return ask();
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
