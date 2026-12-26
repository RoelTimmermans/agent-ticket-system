import { AuthApiError, AuthRetryableFetchError } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  classifyAuthError,
  isLoginError,
  LOGIN_ERRORS,
  parseCredentials,
  PASSWORD_MAX,
} from "@/lib/auth/login";

describe("classifyAuthError", () => {
  // De fouten zijn de echte klassen van supabase-js, niet een nagemaakte vorm.
  it("een geweigerde combinatie is afgekeurd", () => {
    expect(classifyAuthError(new AuthApiError("Invalid login credentials", 400, "invalid_credentials"))).toBe(
      "afgekeurd",
    );
    expect(classifyAuthError(new AuthApiError("Invalid TOTP code entered", 422, "mfa_verification_failed"))).toBe(
      "afgekeurd",
    );
  });

  it("te veel pogingen is te veel, niet afgekeurd", () => {
    expect(classifyAuthError(new AuthApiError("rate limit", 429, "over_request_rate_limit"))).toBe("teveel");
  });

  it("een dienst die niet antwoordt is NIET een afgekeurd wachtwoord", () => {
    expect(classifyAuthError(new AuthRetryableFetchError("fetch failed", 0))).toBe("tijdelijk");
    expect(classifyAuthError(new AuthApiError("down", 503, undefined))).toBe("tijdelijk");
    expect(classifyAuthError(new AuthApiError("boom", 500, undefined))).toBe("tijdelijk");
    expect(classifyAuthError({})).toBe("tijdelijk");
  });
});

describe("parseCredentials", () => {
  it("trimt het e-mailadres maar laat het wachtwoord ongemoeid", () => {
    expect(parseCredentials("  a@b.nl ", "  spaties mogen  ")).toEqual({
      ok: true,
      email: "a@b.nl",
      password: "  spaties mogen  ",
    });
  });

  it("weigert lege of niet-tekstuele invoer", () => {
    expect(parseCredentials("", "x")).toEqual({ ok: false, error: "invullen" });
    expect(parseCredentials("a@b.nl", "")).toEqual({ ok: false, error: "invullen" });
    expect(parseCredentials(null, "x")).toEqual({ ok: false, error: "invullen" });
    expect(parseCredentials("a@b.nl", new File(["x"], "x"))).toEqual({ ok: false, error: "invullen" });
  });

  it("weigert absurd lange invoer zonder de server te belasten", () => {
    expect(parseCredentials("a@b.nl", "x".repeat(PASSWORD_MAX + 1))).toEqual({ ok: false, error: "ongeldig" });
  });
});

describe("isLoginError", () => {
  it("kent alleen de eigen codes", () => {
    for (const code of Object.keys(LOGIN_ERRORS)) expect(isLoginError(code)).toBe(true);
    expect(isLoginError("constructor")).toBe(false);
    expect(isLoginError(undefined)).toBe(false);
  });

  it("de teksten verklappen niet of het account bestaat", () => {
    expect(LOGIN_ERRORS.ongeldig).not.toMatch(/bestaat|onbekend|niet gevonden/i);
  });
});
