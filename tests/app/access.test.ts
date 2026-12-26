import { describe, expect, it } from "vitest";
import { decideAccess, safeNext, type AuthState, isPublicPath } from "@/lib/auth/access";

const OUT: AuthState = { signedIn: false };
const AAL1: AuthState = { signedIn: true, aal: "aal1" };
const AAL2: AuthState = { signedIn: true, aal: "aal2" };

describe("safeNext (open redirect)", () => {
  it.each([
    ["/issues/512", "/issues/512"],
    ["/?status=done", "/?status=done"],
    ["/issues/512?x=1#reacties", "/issues/512?x=1#reacties"],
  ])("laat %s door", (raw, expected) => {
    expect(safeNext(raw)).toBe(expected);
  });

  it.each([
    [null],
    [undefined],
    [""],
    ["issues/512"],
    ["https://evil.example/pad"],
    ["//evil.example/pad"],
    ["/\\evil.example"],
    ["/ok\\..\\evil"],
    ["javascript:alert(1)"],
    ["/pad\nSet-Cookie: x=1"],
    ["/pad\u0000"],
    ["/login"],
    ["/login?next=/"],
    ["/mfa"],
    ["/auth/signout"],
    ["/geen-toegang"],
  ])("maakt %j tot /", (raw) => {
    expect(safeNext(raw as string | null | undefined)).toBe("/");
  });
});

describe("decideAccess: niet ingelogd", () => {
  it("laat alleen de inlogpagina en uitloggen toe", () => {
    expect(decideAccess("/login", "", OUT)).toEqual({ action: "allow" });
    expect(decideAccess("/auth/signout", "", OUT)).toEqual({ action: "allow" });
  });

  it("stuurt al het andere naar de inlogpagina en onthoudt waar de gebruiker heen wilde", () => {
    expect(decideAccess("/", "", OUT)).toEqual({ action: "redirect", to: "/login" });
    expect(decideAccess("/issues/512", "", OUT)).toEqual({ action: "redirect", to: "/login?next=%2Fissues%2F512" });
    expect(decideAccess("/", "?status=done", OUT)).toEqual({
      action: "redirect",
      to: `/login?next=${encodeURIComponent("/?status=done")}`,
    });
    expect(decideAccess("/mfa", "", OUT)).toEqual({ action: "redirect", to: "/login" });
  });

  it("negeert een afsluitende slash", () => {
    expect(decideAccess("/login/", "", OUT)).toEqual({ action: "allow" });
  });
});

describe("decideAccess: wachtwoord zonder MFA (aal1)", () => {
  it("laat alleen de MFA-stap en uitloggen toe", () => {
    expect(decideAccess("/mfa", "", AAL1)).toEqual({ action: "allow" });
    expect(decideAccess("/auth/signout", "", AAL1)).toEqual({ action: "allow" });
  });

  it.each(["/", "/issues/512", "/issues/new", "/issues/512/edit", "/geen-toegang", "/welke/pagina/ook"])(
    "stuurt %s naar de MFA-stap",
    (path) => {
      const decision = decideAccess(path, "", AAL1);
      expect(decision.action).toBe("redirect");
      expect((decision as { to: string }).to.startsWith("/mfa")).toBe(true);
    },
  );

  it("onthoudt de gewenste pagina", () => {
    expect(decideAccess("/issues/512", "", AAL1)).toEqual({ action: "redirect", to: "/mfa?next=%2Fissues%2F512" });
  });

  it("stuurt de inlogpagina door naar MFA en neemt een veilige next mee", () => {
    expect(decideAccess("/login", "?next=%2Fissues%2F5", AAL1)).toEqual({ action: "redirect", to: "/mfa?next=%2Fissues%2F5" });
    expect(decideAccess("/login", "?next=https%3A%2F%2Fevil.example", AAL1)).toEqual({ action: "redirect", to: "/mfa" });
  });
});

describe("decideAccess: volledig ingelogd (aal2)", () => {
  it("laat alles toe behalve de inlog- en MFA-pagina", () => {
    for (const path of ["/", "/issues/512", "/issues/new", "/geen-toegang", "/auth/signout"]) {
      expect(decideAccess(path, "", AAL2)).toEqual({ action: "allow" });
    }
  });

  it("stuurt inloggen en MFA door naar de gewenste pagina, nooit naar een andere site", () => {
    expect(decideAccess("/login", "", AAL2)).toEqual({ action: "redirect", to: "/" });
    expect(decideAccess("/mfa", "?next=%2Fissues%2F9", AAL2)).toEqual({ action: "redirect", to: "/issues/9" });
    expect(decideAccess("/mfa", "?next=%2F%2Fevil.example", AAL2)).toEqual({ action: "redirect", to: "/" });
    expect(decideAccess("/mfa", "?next=https%3A%2F%2Fevil.example", AAL2)).toEqual({ action: "redirect", to: "/" });
  });
});

describe("decideAccess: elke redirect eindigt", () => {
  const states: AuthState[] = [OUT, AAL1, AAL2];
  const paths = ["/", "/login", "/mfa", "/auth/signout", "/issues/1", "/issues/new", "/geen-toegang", "/x/y"];
  const searches = ["", "?next=%2Fissues%2F1", "?next=%2Flogin", "?next=%2F%2Fevil", "?status=done"];

  it("het doel van een redirect wordt zelf toegestaan, voor elke combinatie (geen lussen)", () => {
    for (const state of states) {
      for (const path of paths) {
        for (const search of searches) {
          const decision = decideAccess(path, search, state);
          if (decision.action !== "redirect") continue;
          const target = new URL(decision.to, "https://tracker.test");
          expect(target.origin, `${JSON.stringify(state)} ${path}${search}`).toBe("https://tracker.test");
          const again = decideAccess(target.pathname, target.search, state);
          expect(again, `${JSON.stringify(state)} ${path}${search} -> ${decision.to}`).toEqual({ action: "allow" });
        }
      }
    }
  });
});

describe("decideAccess: publieke paden voor de connector", () => {
  const states: AuthState[] = [OUT, AAL1, AAL2];

  it("laat /mcp en de OAuth-metadata door in elke toestand: zij controleren zelf", () => {
    for (const state of states) {
      for (const path of [
        "/mcp",
        "/mcp/",
        "/.well-known/oauth-protected-resource",
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-authorization-server",
        "/.well-known/oauth-authorization-server/mcp",
      ]) {
        expect(decideAccess(path, "", state), `${JSON.stringify(state)} ${path}`).toEqual({ action: "allow" });
        expect(isPublicPath(path)).toBe(true);
      }
    }
  });

  it("maakt niets anders publiek dat er alleen op lijkt", () => {
    for (const path of [
      "/mcpx",
      "/mcp-admin",
      "/.well-known/openid-configuration",
      "/.well-known",
      "/.well-known/oauth-authorization-serverx",
      "/oauth/consent",
      "/x/mcp",
    ]) {
      expect(isPublicPath(path), path).toBe(false);
      expect(decideAccess(path, "", OUT), path).toMatchObject({ action: "redirect" });
    }
  });

  it("de consent-pagina vraagt eerst inloggen en MFA, en onthoudt de aanvraag", () => {
    const search = "?authorization_id=abcdefghijklmnopqrstuvwxyz012345";
    expect(decideAccess("/oauth/consent", search, OUT)).toEqual({
      action: "redirect",
      to: `/login?next=${encodeURIComponent(`/oauth/consent${search}`)}`,
    });
    expect(decideAccess("/oauth/consent", search, AAL1)).toEqual({
      action: "redirect",
      to: `/mfa?next=${encodeURIComponent(`/oauth/consent${search}`)}`,
    });
    expect(decideAccess("/oauth/consent", search, AAL2)).toEqual({ action: "allow" });
  });
});
