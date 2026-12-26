import { createLocalJWKSet, importJWK, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { bearerToken, verifyConnectorToken } from "@/lib/mcp/token";
import {
  CLIENT_ID,
  ISSUER,
  oauthClaims,
  SAMPLE_PROJECT_JWKS,
  sessionClaims,
  SESSION_ID,
  sign,
  testKeys,
  USER_ID,
  type TestKeys,
} from "../../helpers/supabase-jwt";

let keys: TestKeys;
let verify: (raw: string | null) => ReturnType<typeof verifyConnectorToken>;

beforeAll(async () => {
  keys = await testKeys();
  const local = createLocalJWKSet(keys.jwks);
  verify = (raw) => verifyConnectorToken(raw, { keys: local, issuer: ISSUER });
});

describe("verifyConnectorToken", () => {
  it("accepteert een OAuth-token zoals Supabase het uitgeeft, met aal1", async () => {
    const result = await verify(await sign(keys, oauthClaims()));
    expect(result).toMatchObject({
      ok: true,
      token: { userId: USER_ID, clientId: CLIENT_ID, sessionId: SESSION_ID },
    });
  });

  it("accepteert aud als lijst (zo mag een JWT het ook schrijven)", async () => {
    expect((await verify(await sign(keys, oauthClaims({ aud: ["authenticated"] })))).ok).toBe(true);
  });

  it("weigert een gewone browsersessie: dat is geen connectortoken", async () => {
    expect(await verify(await sign(keys, sessionClaims()))).toEqual({ ok: false, reason: "geen_client" });
  });

  it("weigert zonder token", async () => {
    expect(await verify(null)).toEqual({ ok: false, reason: "ontbreekt" });
  });

  it("weigert een verlopen token", async () => {
    const claims = oauthClaims({ exp: Math.floor(Date.now() / 1000) - 60, iat: Math.floor(Date.now() / 1000) - 3700 });
    expect(await verify(await sign(keys, claims))).toEqual({ ok: false, reason: "ongeldig" });
  });

  it("weigert een token van een ander Supabase-project (issuer)", async () => {
    const claims = oauthClaims({ iss: "https://ander-project.supabase.co/auth/v1" });
    expect(await verify(await sign(keys, claims))).toEqual({ ok: false, reason: "ongeldig" });
  });

  it("weigert een andere audience", async () => {
    expect(await verify(await sign(keys, oauthClaims({ aud: "anon" })))).toEqual({ ok: false, reason: "ongeldig" });
  });

  it("weigert een token getekend met een andere sleutel onder dezelfde kid", async () => {
    const other = await testKeys(keys.kid);
    expect(await verify(await sign(other, oauthClaims()))).toEqual({ ok: false, reason: "ongeldig" });
  });

  it("weigert HS256 en alg none", async () => {
    const hs = await new SignJWT(oauthClaims())
      .setProtectedHeader({ alg: "HS256", kid: keys.kid, typ: "JWT" })
      .sign(new TextEncoder().encode("een-gedeeld-geheim-van-minstens-32-tekens!!"));
    expect(await verify(hs)).toEqual({ ok: false, reason: "ongeldig" });

    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const none = `${enc({ alg: "none", typ: "JWT" })}.${enc(oauthClaims())}.`;
    expect(await verify(none)).toEqual({ ok: false, reason: "ongeldig" });
  });

  it("weigert HS256 ook als er ooit een symmetrische sleutel in de JWKS zou staan", async () => {
    const secret = new TextEncoder().encode("een-gedeeld-geheim-van-minstens-32-tekens!!");
    const kid = "22222222-3333-4444-8555-666666666666";
    const withOct = createLocalJWKSet({
      keys: [...keys.jwks.keys, { kty: "oct", k: Buffer.from(secret).toString("base64url"), alg: "HS256", kid }],
    });
    const hs = await new SignJWT(oauthClaims()).setProtectedHeader({ alg: "HS256", kid, typ: "JWT" }).sign(secret);
    expect(await verifyConnectorToken(hs, { keys: withOct, issuer: ISSUER })).toEqual({ ok: false, reason: "ongeldig" });
  });

  it("weigert een aangepaste payload met de oude handtekening", async () => {
    const [h, , s] = (await sign(keys, oauthClaims())).split(".");
    const forged = Buffer.from(JSON.stringify(oauthClaims({ sub: "00000000-0000-4000-8000-000000000001" }))).toString("base64url");
    expect(await verify(`${h}.${forged}.${s}`)).toEqual({ ok: false, reason: "ongeldig" });
  });

  it("weigert anon, anoniem of een sub die geen uuid is", async () => {
    for (const overrides of [{ role: "anon" }, { is_anonymous: true }, { sub: "niet-een-uuid" }]) {
      expect(await verify(await sign(keys, oauthClaims(overrides)))).toEqual({ ok: false, reason: "ongeldig" });
    }
  });

  it("weigert een client_id die geen uuid is", async () => {
    expect(await verify(await sign(keys, oauthClaims({ client_id: "claude" })))).toEqual({
      ok: false,
      reason: "geen_client",
    });
  });
});

describe("een JWKS in de vorm van Supabase", () => {
  it("is een ES256-sleutel die jose kan importeren (de vorm klopt met de fixture)", async () => {
    const [key] = SAMPLE_PROJECT_JWKS.keys;
    expect(key).toMatchObject({ alg: "ES256", crv: "P-256", kty: "EC", use: "sig" });
    await expect(importJWK(key!, "ES256")).resolves.toBeDefined();
    const fixtureShape = Object.keys((await testKeys()).jwks.keys[0]!).sort();
    expect(Object.keys(key!).sort()).toEqual(fixtureShape);
  });
});

describe("bearerToken", () => {
  it("leest alleen een Bearer-header met een tokenachtige waarde", () => {
    expect(bearerToken("Bearer abc.def.ghi")).toBe("abc.def.ghi");
    expect(bearerToken("bearer abc.def.ghi")).toBe("abc.def.ghi");
    for (const header of [null, "", "Basic abc", "Bearer", "Bearer ", "Bearer a b", "Bearer <script>"]) {
      expect(bearerToken(header)).toBeNull();
    }
  });
});
