import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";

/**
 * Tokens en sleutels in de vorm die Supabase Auth werkelijk levert, opgebouwd uit de bron
 * (supabase/auth internal/tokens/service.go, AccessTokenClaims) en uit de JWKS van
 * een Supabase-project, niet uit wat handig was om te mocken:
 *
 * - header: { alg: "ES256", kid: <uuid>, typ: "JWT" };
 * - claims: iss, sub, aud ("authenticated"), exp, iat, email, phone, app_metadata,
 *   user_metadata, role, aal, amr, session_id, is_anonymous, en bij OAuth client_id en scope;
 * - een OAuth-token heeft altijd aal1 en amr oauth_provider/authorization_code
 *   (handleAuthorizationCodeGrant maakt een nieuwe sessie zonder MFA-stap).
 */

export const ISSUER = "https://exampleref.supabase.co/auth/v1";

/** Voorbeeld van een publieke sleutel in de vorm die Supabase in zijn JWKS publiceert (willekeurig gegenereerd, hoort bij geen enkel project). */
export const SAMPLE_PROJECT_JWKS = {
  keys: [
    {
      alg: "ES256",
      crv: "P-256",
      ext: true,
      key_ops: ["verify"],
      kid: "d22fef34-e3b9-4cfe-aed9-e3e05246e082",
      kty: "EC",
      use: "sig",
      x: "GIaLLwGlQgs40fkoWF4V1Hj1it6h33ILeKT0S9lprR0",
      y: "gn71ui_GKq6VQ3xLsju_yVGnEWbddEGmkYYtdukvKbE",
    },
  ],
};

export const USER_ID = "3f1d2c4b-5a69-4788-9a0b-1c2d3e4f5a6b";
export const CLIENT_ID = "9a8b7c6d-5e4f-4a2b-8c0d-9e8f7a6b5c4d";
export const SESSION_ID = "0b1c2d3e-4f5a-4b6c-8d7e-8f9a0b1c2d3e";

export interface TestKeys {
  kid: string;
  privateKey: CryptoKey;
  /** In de vorm van de JWKS van Supabase. */
  jwks: { keys: JWK[] };
}

export async function testKeys(kid = "11111111-2222-4333-8444-555555555555"): Promise<TestKeys> {
  const { publicKey, privateKey } = await generateKeyPair("ES256", { extractable: true });
  const { kty, crv, x, y } = await exportJWK(publicKey);
  return {
    kid,
    privateKey,
    jwks: { keys: [{ alg: "ES256", crv, ext: true, key_ops: ["verify"], kid, kty, use: "sig", x, y }] },
  };
}

const now = () => Math.floor(Date.now() / 1000);

/** Een token zoals Supabase het via OAuth (de connector) uitgeeft. */
export function oauthClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: ISSUER,
    sub: USER_ID,
    aud: "authenticated",
    exp: now() + 3600,
    iat: now(),
    email: "bob@example.test",
    phone: "",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: { email_verified: true },
    role: "authenticated",
    aal: "aal1",
    amr: [{ method: "oauth_provider/authorization_code", timestamp: now() }],
    session_id: SESSION_ID,
    is_anonymous: false,
    client_id: CLIENT_ID,
    ...overrides,
  };
}

/** Een gewone browsersessie met TOTP: geen client_id. */
export function sessionClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const { client_id: _client, ...rest } = oauthClaims({
    aal: "aal2",
    amr: [
      { method: "totp", timestamp: now() },
      { method: "password", timestamp: now() - 30 },
    ],
    ...overrides,
  });
  void _client;
  return rest;
}

export async function sign(keys: TestKeys, claims: Record<string, unknown>, kid = keys.kid): Promise<string> {
  return new SignJWT(claims).setProtectedHeader({ alg: "ES256", kid, typ: "JWT" }).sign(keys.privateKey);
}
