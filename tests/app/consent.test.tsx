import { AuthApiError } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CLAUDE_REDIRECT_URI } from "@/lib/oauth/config";
import { fakeSupabase, form, redirectMock, redirectOf } from "../helpers/next-mocks";

// Antwoorden in de vorm van Supabase Auth (internal/api/oauthserver/authorize.go en handlers.go):
// details met client {id, name} (uri/logo_uri mogen ontbreken), of alleen {redirect_url}.
const USER = "3f1d2c4b-5a69-4788-9a0b-1c2d3e4f5a6b";
const CLIENT = "9a8b7c6d-5e4f-4a2b-8c0d-9e8f7a6b5c4d";
const OTHER_CLIENT = "11111111-1111-4111-8111-111111111111";
const AUTH_ID = "aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY";
const CODE_URL = `${CLAUDE_REDIRECT_URI}?code=c0de&state=st4te`;
const DENY_URL = `${CLAUDE_REDIRECT_URI}?error=access_denied&error_description=User+denied+access&state=st4te`;
const CHATGPT_REDIRECT = "https://chatgpt.com/connector/oauth/example_chatgpt_id";
const CODEX_REDIRECT = "http://127.0.0.1:33418/callback/example_codex_id";
// Wat de trigger in de grant vastlegt: de redirect van de client.
const STORED = (redirect_uris = CLAUDE_REDIRECT_URI) => ({ "oauth_grants:select": [{ data: { redirect_uris } }] });

const details = (overrides: Record<string, unknown> = {}) => ({
  data: {
    authorization_id: AUTH_ID,
    redirect_uri: CLAUDE_REDIRECT_URI,
    client: { id: CLIENT, name: "Claude connector" },
    user: { id: USER, email: "bob@example.test" },
    scope: "",
    ...overrides,
  },
  error: null,
});

const oauth = {
  getAuthorizationDetails: vi.fn(),
  approveAuthorization: vi.fn(),
  denyAuthorization: vi.fn(),
  listGrants: vi.fn(),
  revokeGrant: vi.fn(),
};
let db = fakeSupabase();
const order: string[] = [];
const requireMember = vi.fn();

vi.mock("next/navigation", () => ({ redirect: redirectMock }));
vi.mock("@/lib/auth/session", () => ({ requireMember }));

const { approveConsent, denyConsent, resetConsent } = await import("@/app/oauth/consent/actions");
const { default: ConsentPage } = await import("@/app/oauth/consent/page");

function resetDb(responses: Parameters<typeof fakeSupabase>[0] = {}) {
  db = fakeSupabase(responses);
  const from = db.client.from;
  db.client.from = ((table: string) => {
    order.push(`from:${table}`);
    return from(table);
  }) as typeof from;
}

beforeEach(() => {
  order.length = 0;
  resetDb();
  for (const fn of Object.values(oauth)) fn.mockReset();
  oauth.approveAuthorization.mockImplementation(async () => (order.push("approve"), { data: { redirect_url: CODE_URL }, error: null }));
  oauth.denyAuthorization.mockImplementation(async () => (order.push("deny"), { data: { redirect_url: DENY_URL }, error: null }));
  requireMember.mockReset().mockImplementation(async () => ({
    supabase: { ...db.client, auth: { oauth } },
    userId: USER,
    email: "bob@example.test",
  }));
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("approveConsent", () => {
  it("legt eerst de grant (alleen client_id) en keurt dan goed, en stuurt naar Claude", async () => {
    resetDb(STORED());
    oauth.getAuthorizationDetails.mockResolvedValue(details());
    expect(await redirectOf(() => approveConsent(form({ authorization_id: AUTH_ID })))).toBe(CODE_URL);
    expect(db.calls[0]).toMatchObject({ table: "oauth_grants", op: "insert", payload: { client_id: CLIENT } });
    expect(Object.keys(db.calls[0]!.payload as object)).toEqual(["client_id"]);
    expect(db.calls[1]).toMatchObject({ table: "oauth_grants", op: "select", filters: [["client_id", "eq", CLIENT], ["user_id", "eq", USER]] });
    expect(order).toEqual(["from:oauth_grants", "from:oauth_grants", "approve"]);
    expect(oauth.approveAuthorization).toHaveBeenCalledWith(AUTH_ID, { skipBrowserRedirect: true });
  });

  it("neemt de client van Supabase, niet uit het formulier", async () => {
    oauth.getAuthorizationDetails.mockResolvedValue(details());
    await redirectOf(() => approveConsent(form({ authorization_id: AUTH_ID, client_id: OTHER_CLIENT })));
    expect(db.calls[0]?.payload).toEqual({ client_id: CLIENT });
  });

  it("gaat door als de grant al bestaat (23505), en laat hem dan ook staan bij een fout", async () => {
    resetDb({ "oauth_grants:insert": [{ error: { code: "23505", message: "duplicate key" } }], ...STORED() });
    oauth.getAuthorizationDetails.mockResolvedValue(details());
    expect(await redirectOf(() => approveConsent(form({ authorization_id: AUTH_ID })))).toBe(CODE_URL);

    resetDb({ "oauth_grants:insert": [{ error: { code: "23505", message: "duplicate key" } }], ...STORED() });
    oauth.approveAuthorization.mockResolvedValue({ data: null, error: new AuthApiError("boom", 500, undefined) });
    expect(await redirectOf(() => approveConsent(form({ authorization_id: AUTH_ID })))).toBe("/oauth/consent?melding=opslaan");
    expect(db.calls.filter((c) => c.op === "delete")).toEqual([]);
  });

  it("weigert een client die de database niet vertrouwt, en keurt dan niets goed", async () => {
    resetDb({ "oauth_grants:insert": [{ error: { code: "42501", message: "oauth_grants: deze client is niet ..." } }] });
    oauth.getAuthorizationDetails.mockResolvedValue(details());
    expect(await redirectOf(() => approveConsent(form({ authorization_id: AUTH_ID })))).toBe("/oauth/consent?melding=client");
    expect(oauth.approveAuthorization).not.toHaveBeenCalled();
    expect(oauth.denyAuthorization).toHaveBeenCalledWith(AUTH_ID, { skipBrowserRedirect: true });
  });

  it("weigert een aanvraag met een andere redirect of voor een ander account, zonder grant", async () => {
    for (const overrides of [
      { redirect_uri: "http://evil.example/cb" },
      { redirect_uri: `${CLAUDE_REDIRECT_URI},https://evil.example/cb` },
      { user: { id: "00000000-0000-4000-8000-000000000009", email: "x@y.z" } },
    ]) {
      resetDb();
      oauth.getAuthorizationDetails.mockResolvedValue(details(overrides));
      expect(await redirectOf(() => approveConsent(form({ authorization_id: AUTH_ID })))).toBe("/oauth/consent?melding=client");
      expect(db.calls).toEqual([]);
      expect(oauth.approveAuthorization).not.toHaveBeenCalled();
    }
  });

  it("verwijdert een nieuwe grant weer als goedkeuren mislukt of niet naar Claude wijst", async () => {
    resetDb(STORED());
    oauth.getAuthorizationDetails.mockResolvedValue(details());
    oauth.approveAuthorization.mockResolvedValue({ data: null, error: new AuthApiError("not found", 404, "oauth_authorization_not_found") });
    expect(await redirectOf(() => approveConsent(form({ authorization_id: AUTH_ID })))).toBe("/oauth/consent?melding=opslaan");
    expect(db.calls.at(-1)).toMatchObject({ table: "oauth_grants", op: "delete", filters: [["client_id", "eq", CLIENT], ["user_id", "eq", USER]] });

    resetDb(STORED());
    oauth.approveAuthorization.mockResolvedValue({ data: { redirect_url: "https://evil.example/?code=x" }, error: null });
    expect(await redirectOf(() => approveConsent(form({ authorization_id: AUTH_ID })))).toBe("/oauth/consent?melding=opslaan");
  });

  it("werkt voor ChatGPT en Codex op dezelfde manier: de code gaat alleen naar hun eigen redirect", async () => {
    for (const uri of [CHATGPT_REDIRECT, CODEX_REDIRECT]) {
      resetDb(STORED(uri));
      oauth.getAuthorizationDetails.mockResolvedValue(details({ redirect_uri: uri, client: { id: CLIENT, name: "Koppeling" } }));
      oauth.approveAuthorization.mockResolvedValue({ data: { redirect_url: `${uri}?code=c0de&state=st4te` }, error: null });
      expect(await redirectOf(() => approveConsent(form({ authorization_id: AUTH_ID }))), uri).toBe(`${uri}?code=c0de&state=st4te`);

      resetDb(STORED(uri));
      oauth.approveAuthorization.mockResolvedValue({ data: { redirect_url: `${CLAUDE_REDIRECT_URI}?code=c0de` }, error: null });
      expect(await redirectOf(() => approveConsent(form({ authorization_id: AUTH_ID }))), uri).toBe("/oauth/consent?melding=opslaan");
    }
  });

  it("geeft geen code als de vertrouwde redirect in de grant niet die van de aanvraag is", async () => {
    // Bijvoorbeeld een bestaande grant van toen de client nog een andere redirect had.
    for (const responses of [STORED(CHATGPT_REDIRECT), { "oauth_grants:select": [{ data: null }] }]) {
      resetDb(responses);
      oauth.getAuthorizationDetails.mockResolvedValue(details());
      expect(await redirectOf(() => approveConsent(form({ authorization_id: AUTH_ID })))).toBe("/oauth/consent?melding=client");
      expect(oauth.approveAuthorization).not.toHaveBeenCalled();
      expect(oauth.denyAuthorization).toHaveBeenCalledWith(AUTH_ID, { skipBrowserRedirect: true });
      expect(db.calls.at(-1)).toMatchObject({ table: "oauth_grants", op: "delete", filters: [["client_id", "eq", CLIENT], ["user_id", "eq", USER]] });
    }
  });

  it("stopt bij een ongeldige of verlopen aanvraag", async () => {
    expect(await redirectOf(() => approveConsent(form({ authorization_id: "../x" })))).toBe("/oauth/consent?melding=autorisatie");
    expect(oauth.getAuthorizationDetails).not.toHaveBeenCalled();

    oauth.getAuthorizationDetails.mockResolvedValue({ data: null, error: new AuthApiError("authorization not found", 404, "oauth_authorization_not_found") });
    expect(await redirectOf(() => approveConsent(form({ authorization_id: AUTH_ID })))).toBe("/oauth/consent?melding=autorisatie");
    expect(db.calls).toEqual([]);
  });

  it("doet niets zonder lid met aal2 (requireMember gooit)", async () => {
    requireMember.mockRejectedValue(new Error("redirect /mfa"));
    await expect(approveConsent(form({ authorization_id: AUTH_ID }))).rejects.toThrow("redirect /mfa");
    expect(oauth.getAuthorizationDetails).not.toHaveBeenCalled();
    expect(db.calls).toEqual([]);
  });
});

describe("denyConsent", () => {
  it("weigert bij Supabase en stuurt Claude de fout", async () => {
    expect(await redirectOf(() => denyConsent(form({ authorization_id: AUTH_ID })))).toBe(DENY_URL);
    expect(oauth.denyAuthorization).toHaveBeenCalledWith(AUTH_ID, { skipBrowserRedirect: true });
  });

  it("stuurt ChatGPT of Codex de fout alleen als de gebruiker die redirect al vertrouwde (grant)", async () => {
    const deny = `${CHATGPT_REDIRECT}?error=access_denied&state=st4te`;
    oauth.denyAuthorization.mockResolvedValue({ data: { redirect_url: deny }, error: null });
    // Een lijst van grants, zoals .select() zonder single() teruggeeft.
    resetDb({ "oauth_grants:select": [{ data: [{ redirect_uris: CHATGPT_REDIRECT }] }] });
    expect(await redirectOf(() => denyConsent(form({ authorization_id: AUTH_ID })))).toBe(deny);
    resetDb({ "oauth_grants:select": [{ data: [] }] });
    expect(await redirectOf(() => denyConsent(form({ authorization_id: AUTH_ID })))).toBe("/oauth/consent?melding=geweigerd");
  });

  it("blijft hier als de redirect niet naar Claude gaat of het weigeren mislukt", async () => {
    oauth.denyAuthorization.mockResolvedValue({ data: { redirect_url: "https://evil.example/?error=x" }, error: null });
    expect(await redirectOf(() => denyConsent(form({ authorization_id: AUTH_ID })))).toBe("/oauth/consent?melding=geweigerd");
    oauth.denyAuthorization.mockResolvedValue({ data: null, error: new AuthApiError("boom", 500, undefined) });
    expect(await redirectOf(() => denyConsent(form({ authorization_id: AUTH_ID })))).toBe("/oauth/consent?melding=geweigerd");
  });
});

describe("resetConsent", () => {
  it("wist bij Supabase alleen de toestemmingen zonder grant", async () => {
    resetDb({ "oauth_grants:select": [{ data: [{ client_id: CLIENT }] }] });
    oauth.listGrants.mockResolvedValue({
      data: [
        { client: { id: CLIENT, name: "Claude connector" }, scopes: [], granted_at: "2026-10-09T10:00:00Z" },
        { client: { id: OTHER_CLIENT }, scopes: [], granted_at: "2026-10-09T10:00:00Z" },
      ],
      error: null,
    });
    oauth.revokeGrant.mockResolvedValue({ data: {}, error: null });
    expect(await redirectOf(() => resetConsent())).toBe("/oauth/consent?melding=opnieuw");
    expect(oauth.revokeGrant).toHaveBeenCalledTimes(1);
    expect(oauth.revokeGrant).toHaveBeenCalledWith({ clientId: OTHER_CLIENT });
  });

  it("meldt een fout bij ophalen of wissen", async () => {
    oauth.listGrants.mockResolvedValue({ data: null, error: new AuthApiError("boom", 500, undefined) });
    expect(await redirectOf(() => resetConsent())).toBe("/oauth/consent?melding=opslaan");
  });
});

describe("de consent-pagina", () => {
  const page = (authorization_id: string) => ConsentPage({ searchParams: Promise.resolve({ authorization_id }) });

  it("toont client, account en redirect, met toestaan en weigeren", async () => {
    oauth.getAuthorizationDetails.mockResolvedValue(details());
    const html = renderToStaticMarkup(await page(AUTH_ID));
    expect(html).toContain("Claude connector");
    expect(html).toContain(CLIENT);
    expect(html).toContain("bob@example.test");
    expect(html).toContain(CLAUDE_REDIRECT_URI);
    expect(html).toContain("Toestaan");
    expect(html).toContain("Weigeren");
  });

  it("biedt geen toestaan aan als de redirect nooit vertrouwd kan worden", async () => {
    for (const redirect_uri of ["http://evil.example/cb", `${CLAUDE_REDIRECT_URI},https://evil.example/cb`, `${CLAUDE_REDIRECT_URI}?x=1`]) {
      oauth.getAuthorizationDetails.mockResolvedValue(details({ redirect_uri }));
      const html = renderToStaticMarkup(await page(AUTH_ID));
      expect(html, redirect_uri).not.toContain("Toestaan</button>");
      expect(html).toContain("Weigeren");
    }
  });

  it("biedt toestaan aan voor ChatGPT en Codex; de database beslist bij het leggen van de grant", async () => {
    for (const redirect_uri of [CHATGPT_REDIRECT, CODEX_REDIRECT]) {
      oauth.getAuthorizationDetails.mockResolvedValue(details({ redirect_uri }));
      const html = renderToStaticMarkup(await page(AUTH_ID));
      expect(html, redirect_uri).toContain("Toestaan</button>");
      expect(html).toContain(redirect_uri);
    }
  });

  it("eerder goedgekeurd en de grant bestaat nog: door naar Claude", async () => {
    resetDb({ "oauth_grants:select": [{ data: [{ client_id: CLIENT, redirect_uris: CLAUDE_REDIRECT_URI }] }] });
    oauth.getAuthorizationDetails.mockResolvedValue({ data: { redirect_url: CODE_URL }, error: null });
    oauth.listGrants.mockResolvedValue({ data: [{ client: { id: CLIENT }, scopes: [], granted_at: "x" }], error: null });
    expect(await redirectOf(() => page(AUTH_ID))).toBe(CODE_URL);
  });

  it("eerder goedgekeurd maar de grant is ingetrokken: de code gaat NIET naar Claude", async () => {
    resetDb({ "oauth_grants:select": [{ data: [] }] });
    oauth.getAuthorizationDetails.mockResolvedValue({ data: { redirect_url: CODE_URL }, error: null });
    oauth.listGrants.mockResolvedValue({ data: [{ client: { id: CLIENT }, scopes: [], granted_at: "x" }], error: null });
    const result = await redirectOf(async () => {
      const html = renderToStaticMarkup(await page(AUTH_ID));
      expect(html).toContain("Oude toestemming wissen");
      expect(html).not.toContain("c0de");
    });
    expect(result).toBeNull();
  });

  it("eerder goedgekeurd en de grant van ChatGPT bestaat nog: door naar ChatGPT, niet naar een andere redirect", async () => {
    const code = `${CHATGPT_REDIRECT}?code=c0de&state=st4te`;
    oauth.listGrants.mockResolvedValue({ data: [{ client: { id: CLIENT }, scopes: [], granted_at: "x" }], error: null });
    resetDb({ "oauth_grants:select": [{ data: [{ client_id: CLIENT, redirect_uris: CHATGPT_REDIRECT }] }] });
    oauth.getAuthorizationDetails.mockResolvedValue({ data: { redirect_url: code }, error: null });
    expect(await redirectOf(() => page(AUTH_ID))).toBe(code);

    resetDb({ "oauth_grants:select": [{ data: [{ client_id: CLIENT, redirect_uris: CHATGPT_REDIRECT }] }] });
    oauth.getAuthorizationDetails.mockResolvedValue({ data: { redirect_url: CODE_URL }, error: null });
    expect(await redirectOf(async () => renderToStaticMarkup(await page(AUTH_ID)))).toBeNull();
  });

  it("eerder goedgekeurd maar de redirect gaat niet naar Claude: niet doorsturen", async () => {
    resetDb({ "oauth_grants:select": [{ data: [{ client_id: CLIENT, redirect_uris: CLAUDE_REDIRECT_URI }] }] });
    oauth.getAuthorizationDetails.mockResolvedValue({ data: { redirect_url: "https://evil.example/?code=c0de" }, error: null });
    oauth.listGrants.mockResolvedValue({ data: [{ client: { id: CLIENT }, scopes: [], granted_at: "x" }], error: null });
    expect(await redirectOf(async () => renderToStaticMarkup(await page(AUTH_ID)))).toBeNull();
  });

  it("toont een melding bij een ontbrekende of onbekende aanvraag", async () => {
    expect(renderToStaticMarkup(await page(""))).toContain("bestaat niet (meer)");
    oauth.getAuthorizationDetails.mockResolvedValue({ data: null, error: new AuthApiError("authorization not found", 404, "x") });
    expect(renderToStaticMarkup(await page(AUTH_ID))).toContain("bestaat niet (meer)");
  });
});
