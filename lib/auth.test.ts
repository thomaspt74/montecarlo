import { describe, expect, it } from "vitest";

import { checkLogin, checkLoginDetail, cleanSetting, FailedLogins, LOCK_WINDOW_MS, MAX_FAILED_LOGINS, sameText } from "./auth";

describe("cleanSetting", () => {
  it("drops spaces, Windows line endings and one pair of surrounding quotes", () => {
    expect(cleanSetting("  s3cret \r")).toBe("s3cret");
    expect(cleanSetting('"s3cret"')).toBe("s3cret");
    expect(cleanSetting("'s3cret'")).toBe("s3cret");
    expect(cleanSetting("\"s3cret'")).toBe("\"s3cret'");
    expect(cleanSetting("a\"b\"c")).toBe("a\"b\"c");
    expect(cleanSetting(undefined)).toBe("");
  });
});

const basic = (u: string, p: string) => `Basic ${btoa(`${u}:${p}`)}`;

describe("checkLogin", () => {
  it("accepts only the exact user id and password", () => {
    expect(checkLogin(basic("thomas", "s3cret:with:colons"), "thomas", "s3cret:with:colons")).toBe("ok");
    expect(checkLogin(basic("thomas", "wrong"), "thomas", "s3cret")).toBe("wrong");
    expect(checkLogin(basic("someone", "s3cret"), "thomas", "s3cret")).toBe("wrong");
    expect(checkLogin(basic("Thomas", "s3cret"), "thomas", "s3cret")).toBe("wrong");
  });

  it("asks for a login when none was sent, and rejects a garbled one", () => {
    expect(checkLogin(null, "thomas", "s3cret")).toBe("missing");
    expect(checkLogin("Bearer abc", "thomas", "s3cret")).toBe("missing");
    expect(checkLogin("Basic %%%", "thomas", "s3cret")).toBe("wrong");
    expect(checkLogin(`Basic ${btoa("nocolon")}`, "thomas", "s3cret")).toBe("wrong");
  });

  it("accepts passwords with non-English letters (browsers send them as UTF-8)", () => {
    const utf8Basic = (u: string, p: string) => `Basic ${Buffer.from(`${u}:${p}`, "utf8").toString("base64")}`;
    expect(checkLogin(utf8Basic("thomas", "Pässwörd£2026€"), "thomas", "Pässwörd£2026€")).toBe("ok");
    expect(checkLogin(utf8Basic("thomas", "Passwörd"), "thomas", "Passwurd")).toBe("wrong");
  });

  it("ignores stray spaces around the typed user id", () => {
    expect(checkLogin(basic("thomas ", "s3cret"), "thomas", "s3cret")).toBe("ok");
  });

  it("says which part was wrong, without the values", () => {
    expect(checkLoginDetail(basic("someone", "s3cret"), "thomas", "s3cret")).toEqual({
      result: "wrong",
      userMatched: false,
      passwordLengthMatched: true,
    });
    expect(checkLoginDetail(basic("thomas", "short"), "thomas", "s3cret!!")).toEqual({
      result: "wrong",
      userMatched: true,
      passwordLengthMatched: false,
    });
  });

  it("compares text of different lengths safely", () => {
    expect(sameText("abc", "abc")).toBe(true);
    expect(sameText("abc", "abcd")).toBe(false);
    expect(sameText("", "a")).toBe(false);
  });
});

describe("FailedLogins", () => {
  it("locks an address after too many wrong attempts and lets it back in after the window", () => {
    const f = new FailedLogins();
    for (let i = 0; i < MAX_FAILED_LOGINS - 1; i++) f.fail("1.2.3.4", 1000 + i);
    expect(f.locked("1.2.3.4", 2000)).toBe(false);
    f.fail("1.2.3.4", 2000);
    expect(f.locked("1.2.3.4", 2001)).toBe(true);
    expect(f.locked("5.6.7.8", 2001)).toBe(false);
    expect(f.locked("1.2.3.4", 2000 + LOCK_WINDOW_MS + 1)).toBe(false);
  });

  it("forgets the count after a correct login", () => {
    const f = new FailedLogins();
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) f.fail("1.2.3.4", 1000);
    f.clear("1.2.3.4");
    expect(f.locked("1.2.3.4", 1001)).toBe(false);
  });
});
