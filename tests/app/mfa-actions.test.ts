import { AuthApiError } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { form, redirectMock, redirectOf } from "../helpers/next-mocks";
import { AUTH_JS_PREFIX, qrCodeAsDeliveredByAuthJs } from "../helpers/supabase-qr";

const listFactors = vi.fn();
const enroll = vi.fn();
const unenroll = vi.fn();
const challengeAndVerify = vi.fn();
let aal: "aal1" | "aal2" = "aal1";

vi.mock("next/navigation", () => ({ redirect: redirectMock }));
vi.mock("@/lib/auth/session", () => ({
  requireUser: async () => ({
    supabase: { auth: { mfa: { listFactors, enroll, unenroll, challengeAndVerify } } },
    userId: "u1",
    email: "alice@example.test",
    aal,
  }),
}));

const { startEnrollment, verifyCode } = await import("@/app/mfa/actions");

const FACTOR = "44444444-4444-4444-8444-444444444444";
const totp = (status: "verified" | "unverified") => ({
  id: FACTOR,
  factor_type: "totp",
  status,
  friendly_name: "Authenticator",
  created_at: "2026-10-08T00:00:00Z",
  updated_at: "2026-10-08T00:00:00Z",
});
// `listFactors` geeft `all` (alle) en `totp` (alleen de gekoppelde).
const factors = (...list: ReturnType<typeof totp>[]) => ({
  data: { all: list, totp: list.filter((f) => f.status === "verified") },
  error: null,
});

beforeEach(() => {
  aal = "aal1";
  for (const mock of [listFactors, enroll, unenroll, challengeAndVerify]) mock.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("startEnrollment", () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';

  it("koppelt een nieuwe factor en geeft QR en geheim terug", async () => {
    listFactors.mockResolvedValue(factors());
    enroll.mockResolvedValue({
      data: { id: FACTOR, type: "totp", totp: { qr_code: `data:image/svg+xml;utf-8,${svg}`, secret: "ABCD", uri: "otpauth://x" } },
      error: null,
    });
    const state = await startEnrollment();
    expect(state).toMatchObject({ step: "scan", secret: "ABCD" });
    expect(state.step === "scan" && state.qr).toMatch(/^data:image\/svg\+xml/);
    expect(enroll).toHaveBeenCalledWith({ factorType: "totp", friendlyName: "Authenticator", issuer: "Tracker" });
  });

  it("koppelt met de QR-code in de ECHTE vorm van Supabase (XML-declaratie en commentaar vóór <svg)", async () => {
    // Zo komt `data.totp.qr_code` uit supabase-js: zie tests/helpers/supabase-qr.ts.
    listFactors.mockResolvedValue(factors());
    enroll.mockResolvedValue({
      data: {
        id: FACTOR,
        type: "totp",
        totp: { qr_code: qrCodeAsDeliveredByAuthJs(), secret: "JBSWY3DPEHPK3PXP", uri: "otpauth://totp/x" },
      },
      error: null,
    });
    const state = await startEnrollment();
    expect(state).toMatchObject({ step: "scan", secret: "JBSWY3DPEHPK3PXP" });
    expect(state.step === "scan" && state.qr).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
  });

  it("ruimt een eerdere, nooit afgeronde poging op", async () => {
    listFactors.mockResolvedValue(factors(totp("unverified")));
    unenroll.mockResolvedValue({ data: { id: FACTOR }, error: null });
    enroll.mockResolvedValue({
      data: { id: FACTOR, type: "totp", totp: { qr_code: svg, secret: "ABCD", uri: "otpauth://x" } },
      error: null,
    });
    await startEnrollment();
    expect(unenroll).toHaveBeenCalledWith({ factorId: FACTOR });
  });

  it("voegt NOOIT een tweede factor toe naast een gekoppelde (dat zou MFA omzeilen)", async () => {
    listFactors.mockResolvedValue(factors(totp("verified")));
    expect(await startEnrollment()).toEqual({ step: "error", error: "gekoppeld" });
    expect(enroll).not.toHaveBeenCalled();
    expect(unenroll).not.toHaveBeenCalled();
  });

  it("stuurt een gebruiker die al aal2 is naar de lijst", async () => {
    aal = "aal2";
    expect(await redirectOf(() => startEnrollment())).toBe("/");
    expect(listFactors).not.toHaveBeenCalled();
  });

  it("meldt een dienst die niet antwoordt", async () => {
    listFactors.mockResolvedValue({ data: null, error: new AuthApiError("down", 503, undefined) });
    expect(await startEnrollment()).toEqual({ step: "error", error: "tijdelijk" });
  });

  it("toont de sleutel óók als de QR-code niet te herkennen is: de koppeling is dan al geslaagd", async () => {
    listFactors.mockResolvedValue(factors());
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const qr_code of ["data:text/html,<script>", "", "niet-een-svg", undefined]) {
      enroll.mockResolvedValue({
        data: { id: FACTOR, type: "totp", totp: { qr_code, secret: "JBSWY3DPEHPK3PXP", uri: "otpauth://x" } },
        error: null,
      });
      // Geen foutscherm: de gebruiker kan met de sleutel verder, en er is geen "opnieuw" meer.
      expect(await startEnrollment()).toEqual({ step: "scan", qr: null, secret: "JBSWY3DPEHPK3PXP" });
    }
    // De vorm is gelogd, het geheim niet.
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).toContain("QR-code niet herkend");
    expect(logged).not.toContain("JBSWY3DPEHPK3PXP");
  });

  it("logt van een onherkenbare QR het begin van het document, niet alleen de prefix van supabase-js", async () => {
    listFactors.mockResolvedValue(factors());
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    enroll.mockResolvedValue({
      data: {
        id: FACTOR,
        type: "totp",
        totp: { qr_code: `${AUTH_JS_PREFIX}<html>nieuwe vorm ${"x".repeat(500)}`, secret: "JBSWY3DPEHPK3PXP", uri: "x" },
      },
      error: null,
    });
    log.mockClear();
    await startEnrollment();
    expect(log).toHaveBeenCalledTimes(1);
    const [, details] = log.mock.calls[0] as [string, { length: number; head: string }];
    expect(details.head).toContain("<html>nieuwe vorm");
    expect(details.head).not.toContain("data:image");
    // Begrensd: een kop, geen document.
    expect(details.head.length).toBeLessThanOrEqual(45);
    expect(details.length).toBeGreaterThan(500);
  });

  it("meldt een mislukte koppeling zelf wél als mislukt", async () => {
    listFactors.mockResolvedValue(factors());
    enroll.mockResolvedValue({ data: null, error: new AuthApiError("conflict", 422, "mfa_factor_name_conflict") });
    expect(await startEnrollment()).toEqual({ step: "error", error: "opnieuw" });
  });
});

describe("verifyCode", () => {
  it("controleert de code tegen de gekoppelde factor en gaat naar next", async () => {
    listFactors.mockResolvedValue(factors(totp("verified")));
    challengeAndVerify.mockResolvedValue({ data: {}, error: null });
    expect(await redirectOf(() => verifyCode({}, form({ code: "123 456", next: "/issues/9" })))).toBe("/issues/9");
    expect(challengeAndVerify).toHaveBeenCalledWith({ factorId: FACTOR, code: "123456" });
  });

  it("rondt het koppelen af met de nog ongeverifieerde factor", async () => {
    listFactors.mockResolvedValue(factors(totp("unverified")));
    challengeAndVerify.mockResolvedValue({ data: {}, error: null });
    expect(await redirectOf(() => verifyCode({}, form({ code: "123456" })))).toBe("/");
    expect(challengeAndVerify).toHaveBeenCalledWith({ factorId: FACTOR, code: "123456" });
  });

  it("neemt de factor niet uit het formulier", async () => {
    listFactors.mockResolvedValue(factors(totp("verified")));
    challengeAndVerify.mockResolvedValue({ data: {}, error: null });
    await redirectOf(() => verifyCode({}, form({ code: "123456", factorId: "55555555-5555-4555-8555-555555555555" })));
    expect(challengeAndVerify).toHaveBeenCalledWith({ factorId: FACTOR, code: "123456" });
  });

  it("weigert een kapotte code zonder Auth te bellen", async () => {
    expect(await verifyCode({}, form({ code: "12ab56" }))).toEqual({ error: "code" });
    expect(listFactors).not.toHaveBeenCalled();
  });

  it("meldt een foute code als code, een storing als storing", async () => {
    listFactors.mockResolvedValue(factors(totp("verified")));
    challengeAndVerify.mockResolvedValue({
      data: null,
      error: new AuthApiError("Invalid TOTP code entered", 422, "mfa_verification_failed"),
    });
    expect(await verifyCode({}, form({ code: "123456" }))).toEqual({ error: "code" });

    challengeAndVerify.mockResolvedValue({ data: null, error: new AuthApiError("down", 502, undefined) });
    expect(await verifyCode({}, form({ code: "123456" }))).toEqual({ error: "tijdelijk" });

    challengeAndVerify.mockResolvedValue({ data: null, error: new AuthApiError("slow down", 429, "over_request_rate_limit") });
    expect(await verifyCode({}, form({ code: "123456" }))).toEqual({ error: "teveel" });
  });

  it("stuurt terug naar /mfa als er helemaal geen factor is", async () => {
    listFactors.mockResolvedValue(factors());
    expect(await redirectOf(() => verifyCode({}, form({ code: "123456" })))).toBe("/mfa");
    expect(challengeAndVerify).not.toHaveBeenCalled();
  });

  it("valt bij een onbereikbare dienst NIET door: geen redirect naar next", async () => {
    listFactors.mockResolvedValue({ data: null, error: new AuthApiError("down", 503, undefined) });
    expect(await verifyCode({}, form({ code: "123456", next: "/issues/9" }))).toEqual({ error: "tijdelijk" });
  });

  it("neemt een onveilige next niet over", async () => {
    listFactors.mockResolvedValue(factors(totp("verified")));
    challengeAndVerify.mockResolvedValue({ data: {}, error: null });
    expect(await redirectOf(() => verifyCode({}, form({ code: "123456", next: "https://evil.example" })))).toBe("/");
  });
});
