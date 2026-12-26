import { describe, expect, it } from "vitest";
import { CONSENT_NOTICES, consentUrl, isConsentNotice, orphanedConsents, parseAuthorizationId } from "@/lib/oauth/consent";

describe("parseAuthorizationId", () => {
  it("accepteert wat Supabase maakt: 32 alfanumerieke tekens", () => {
    expect(parseAuthorizationId("aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY")).toBe("aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY");
  });

  it("weigert wat in een API-pad schade kan doen of gewoon niet klopt", () => {
    for (const raw of ["", "kort", "../../admin/users", "abc/def/ghi/jkl/mno/pqr/stu/vwx", "a".repeat(65), "aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1x%2F", null, 5]) {
      expect(parseAuthorizationId(raw), String(raw)).toBeNull();
    }
  });
});

describe("orphanedConsents", () => {
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";

  it("niets verweesd als elke toestemming bij Supabase een grant heeft", () => {
    expect(orphanedConsents([A], [A])).toEqual([]);
    expect(orphanedConsents([], [])).toEqual([]);
    expect(orphanedConsents([A], [A, B])).toEqual([]);
  });

  it("noemt de toestemmingen zonder grant (ingetrokken), elk één keer", () => {
    expect(orphanedConsents([A, B, B], [A])).toEqual([B]);
    expect(orphanedConsents([A], [])).toEqual([A]);
  });
});

describe("meldingen", () => {
  it("kent alleen de eigen codes", () => {
    for (const code of Object.keys(CONSENT_NOTICES)) expect(isConsentNotice(code)).toBe(true);
    expect(isConsentNotice("constructor")).toBe(false);
    expect(isConsentNotice(undefined)).toBe(false);
  });

  it("bouwt de URL met de melding en eventueel de aanvraag", () => {
    expect(consentUrl("geweigerd")).toBe("/oauth/consent?melding=geweigerd");
    expect(consentUrl("client", "abc")).toBe("/oauth/consent?melding=client&authorization_id=abc");
  });
});
