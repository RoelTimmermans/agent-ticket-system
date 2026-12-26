import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import { authorizationServer } from "@/lib/oauth/config";
import { isUuid } from "@/lib/issues/validation";

/**
 * Controle van een bearer-token voor /mcp. Supabase tekent met een asymmetrische sleutel
 * (ES256, zie de JWKS van het project); we controleren handtekening, issuer, audience en
 * verloop met de publieke sleutel, zonder geheim en zonder sleutel met meer rechten.
 *
 * Wat hier NIET wordt geëist: aal2. Een OAuth-token van Supabase is altijd aal1; of het
 * iets mag, beslist de database (grant op een vertrouwde client, zie
 * supabase/migrations/20261009103948_oauth_grants.sql). Wel geëist: een client_id. Een
 * gewone browsersessie is geen connectortoken en hoort niet op /mcp.
 */

export interface ConnectorToken {
  raw: string;
  userId: string;
  clientId: string;
  sessionId: string | null;
  expiresAt: number;
}

export type TokenCheck =
  | { ok: true; token: ConnectorToken }
  | { ok: false; reason: "ontbreekt" | "ongeldig" | "geen_client" };

/** De waarde uit `Authorization: Bearer <token>`, of null. */
export function bearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer\s+([A-Za-z0-9._~+/=-]+)\s*$/i.exec(header);
  return match ? match[1]! : null;
}

let jwks: JWTVerifyGetKey | null = null;

/** De publieke sleutels van Supabase Auth, met cache en een harde grens op het ophalen. */
export function supabaseJwks(): JWTVerifyGetKey {
  jwks ??= createRemoteJWKSet(new URL(`${authorizationServer()}/.well-known/jwks.json`), {
    timeoutDuration: 5_000,
    cooldownDuration: 30_000,
    cacheMaxAge: 10 * 60_000,
  });
  return jwks;
}

const text = (payload: JWTPayload, key: string) => (typeof payload[key] === "string" ? (payload[key] as string) : null);

export async function verifyConnectorToken(
  raw: string | null,
  options: { keys: JWTVerifyGetKey; issuer: string },
): Promise<TokenCheck> {
  if (!raw) return { ok: false, reason: "ontbreekt" };

  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(raw, options.keys, {
      issuer: options.issuer,
      audience: "authenticated",
      algorithms: ["ES256", "RS256"],
      requiredClaims: ["sub", "exp", "iat"],
      clockTolerance: 5,
    }));
  } catch {
    // Verlopen, verkeerd getekend, verkeerde issuer of audience: voor de aanroeper allemaal "ongeldig".
    return { ok: false, reason: "ongeldig" };
  }

  const userId = payload.sub ?? "";
  if (!isUuid(userId) || text(payload, "role") !== "authenticated" || payload.is_anonymous === true) {
    return { ok: false, reason: "ongeldig" };
  }

  const clientId = text(payload, "client_id");
  if (!clientId || !isUuid(clientId)) return { ok: false, reason: "geen_client" };

  return {
    ok: true,
    token: {
      raw,
      userId,
      clientId,
      sessionId: text(payload, "session_id"),
      expiresAt: payload.exp!,
    },
  };
}
