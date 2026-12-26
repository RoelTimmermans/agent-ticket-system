import { AuthApiError, AuthRetryableFetchError } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { form, redirectMock, redirectOf } from "../helpers/next-mocks";

// De fouten zijn de echte klassen van supabase-js, zodat de vorm klopt met wat Auth teruggeeft.
const signInWithPassword = vi.fn();
vi.mock("next/navigation", () => ({ redirect: redirectMock }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { signInWithPassword } }),
}));

const { signIn } = await import("@/app/login/actions");

beforeEach(() => {
  signInWithPassword.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const credentials = { email: "alice@example.test", password: "geheim-wachtwoord" };

describe("signIn", () => {
  it("stuurt na een geslaagd wachtwoord naar de MFA-stap, met de terugkeerplek", async () => {
    signInWithPassword.mockResolvedValue({ data: {}, error: null });
    expect(await redirectOf(() => signIn(form({ ...credentials, next: "/issues/12" })))).toBe(
      "/mfa?next=%2Fissues%2F12",
    );
    expect(await redirectOf(() => signIn(form(credentials)))).toBe("/mfa");
    expect(signInWithPassword).toHaveBeenCalledWith(credentials);
  });

  it("neemt een onveilige next niet over (open redirect)", async () => {
    signInWithPassword.mockResolvedValue({ data: {}, error: null });
    for (const next of ["https://evil.example", "//evil.example", "/\\evil.example", "/login", "/mfa?next=/x"]) {
      expect(await redirectOf(() => signIn(form({ ...credentials, next })))).toBe("/mfa");
    }
  });

  it("geeft bij een geweigerd wachtwoord één neutrale fout", async () => {
    signInWithPassword.mockResolvedValue({
      data: {},
      error: new AuthApiError("Invalid login credentials", 400, "invalid_credentials"),
    });
    expect(await redirectOf(() => signIn(form(credentials)))).toBe("/login?fout=ongeldig");
  });

  it("meldt een Auth-server die niet antwoordt als storing, niet als fout wachtwoord", async () => {
    signInWithPassword.mockResolvedValue({ data: {}, error: new AuthRetryableFetchError("fetch failed", 0) });
    expect(await redirectOf(() => signIn(form(credentials)))).toBe("/login?fout=tijdelijk");

    signInWithPassword.mockResolvedValue({ data: {}, error: new AuthApiError("down", 503, undefined) });
    expect(await redirectOf(() => signIn(form(credentials)))).toBe("/login?fout=tijdelijk");
  });

  it("onderscheidt te veel pogingen", async () => {
    signInWithPassword.mockResolvedValue({
      data: {},
      error: new AuthApiError("rate limit", 429, "over_request_rate_limit"),
    });
    expect(await redirectOf(() => signIn(form(credentials)))).toBe("/login?fout=teveel");
  });

  it("houdt de terugkeerplek vast bij een fout", async () => {
    signInWithPassword.mockResolvedValue({
      data: {},
      error: new AuthApiError("Invalid login credentials", 400, "invalid_credentials"),
    });
    expect(await redirectOf(() => signIn(form({ ...credentials, next: "/issues/3" })))).toBe(
      "/login?fout=ongeldig&next=%2Fissues%2F3",
    );
  });

  it("belt Auth niet met lege velden", async () => {
    expect(await redirectOf(() => signIn(form({ email: "", password: "" })))).toBe("/login?fout=invullen");
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it("logt nooit het e-mailadres of het wachtwoord", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    signInWithPassword.mockResolvedValue({
      data: {},
      error: new AuthApiError("Invalid login credentials", 400, "invalid_credentials"),
    });
    await redirectOf(() => signIn(form(credentials)));
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).not.toContain(credentials.email);
    expect(logged).not.toContain(credentials.password);
  });
});
