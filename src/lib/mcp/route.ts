import { createHash } from "node:crypto";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { createClient } from "@supabase/supabase-js";
import type { JWTVerifyGetKey } from "jose";
import { createMcpHandler } from "mcp-handler";
import { authorizationServer, publicOrigin, resourceMetadataUrl } from "@/lib/oauth/config";
import type { Database } from "@/lib/supabase/database.types";
import { supabaseEnv } from "@/lib/supabase/env";
import { fetchWithTimeout } from "@/lib/supabase/timeout";
import { createRateLimiter, type RateLimiter } from "./rate-limit";
import { registerTools, type ToolDeps } from "./server";
import { bearerToken, supabaseJwks, verifyConnectorToken, type ConnectorToken } from "./token";
import type { TrackerClient } from "./tools";

// De HTTP-kant van /mcp. Volgorde per verzoek:
//   1. token controleren (JWKS van het project; issuer, audience, verloop, client_id);
//   2. limiet per OAuth-sessie;
//   3. toegang: is dit account lid én heeft het een geldige grant voor deze client? Dat
//      vraagt de database zelf (members is alleen zichtbaar via is_active_member()).
//      Zo niet, dan 401: een ingetrokken grant of een niet-lid krijgt meteen niets, en
//      Claude start de koppeling opnieuw (die dan bij /oauth/consent stopt als het
//      account er niet bij hoort);
//   4. de MCP-server, waarvan elke tool weer met het token van de gebruiker werkt (RLS).
// Nergens een sleutel met meer rechten dan de publishable key.

export const RATE_LIMIT = { limit: 120, windowMs: 60_000 };

const INSTRUCTIONS = [
  "Issuetracker. Issues heten TKT-<nummer>.",
  "Statussen: backlog, todo, in_progress, waiting (wacht op iets buiten ons, met waiting_on en follow_up_on), merged (op main, nog niet live), done (live en geverifieerd), canceled. Prioriteit: 0 geen, 1 urgent, 2 hoog, 3 gemiddeld, 4 laag.",
  "Een issue verwijderen kan niet; zet het op canceled.",
  "Een release is een kandidaat-commit van een repo met zijn tickets en de gate waarop hij wacht (list_releases, get_release, save_release).",
].join(" ");

/** Een Supabase-client die als de gebruiker van dit token praat. */
export function connectorClient(token: string, fetchImpl: typeof fetch = fetchWithTimeout): TrackerClient {
  const { url, publishableKey } = supabaseEnv();
  return createClient<Database>(url, publishableKey, {
    accessToken: async () => token,
    global: { fetch: fetchImpl },
  });
}

type Refusal = "ontbreekt" | "ongeldig" | "geen_client" | "geen_toegang";

// RFC 6750: zonder token geen foutcode, alleen de uitnodiging; met een onbruikbaar token
// invalid_token. De omschrijving moet ASCII zonder aanhalingstekens zijn.
const DESCRIPTIONS: Record<Exclude<Refusal, "ontbreekt">, string> = {
  ongeldig: "Token is invalid or expired",
  geen_client: "Not a connector token (no client_id)",
  geen_toegang: "Access revoked or account not allowed",
};

export function unauthorized(metadataUrl: string, reason: Refusal): Response {
  const challenge =
    reason === "ontbreekt"
      ? `Bearer resource_metadata="${metadataUrl}"`
      : `Bearer error="invalid_token", error_description="${DESCRIPTIONS[reason]}", resource_metadata="${metadataUrl}"`;
  const body =
    reason === "ontbreekt"
      ? { error: "unauthorized", error_description: "Authorization required" }
      : { error: "invalid_token", error_description: DESCRIPTIONS[reason] };
  return Response.json(body, {
    status: 401,
    headers: { "WWW-Authenticate": challenge, "Cache-Control": "no-store" },
  });
}

/** De sleutel voor de limiet: de OAuth-sessie, zodat een ververst token dezelfde teller houdt. */
export function rateKey(token: ConnectorToken): string {
  return `${token.userId}:${token.sessionId ?? createHash("sha256").update(token.raw).digest("hex")}`;
}

export interface McpRouteDeps {
  keys?: () => JWTVerifyGetKey;
  issuer?: () => string;
  limiter?: RateLimiter;
  /** fetch voor de Supabase-client (tests); standaard met een harde time-out. */
  fetch?: typeof fetch;
  log?: (entry: Record<string, string | number | null>) => void;
  toolLog?: ToolDeps["log"];
  /** Vandaag in Amsterdam (YYYY-MM-DD) voor "opvolgen vandaag"; alleen te overschrijven in tests. */
  today?: ToolDeps["today"];
}

const defaultLog = (entry: Record<string, string | number | null>) => console.info("[mcp]", JSON.stringify(entry));

export function createMcpRoute(deps: McpRouteDeps = {}): (request: Request) => Promise<Response> {
  const limiter = deps.limiter ?? createRateLimiter(RATE_LIMIT);
  const log = deps.log ?? defaultLog;
  const connect = (raw: string) => connectorClient(raw, deps.fetch);

  const mcp = createMcpHandler(
    (server) =>
      registerTools(server, {
        connect: (auth) => connect(auth.token),
        origin: (auth) => (typeof auth.extra?.origin === "string" ? auth.extra.origin : ""),
        log: deps.toolLog,
        today: deps.today,
      }),
    { serverInfo: { name: "ticket-system", version: "1.0.0" }, instructions: INSTRUCTIONS },
  );

  return async (request) => {
    const origin = publicOrigin(request.headers, request.url);
    const metadataUrl = resourceMetadataUrl(origin);

    const check = await verifyConnectorToken(bearerToken(request.headers.get("authorization")), {
      keys: deps.keys?.() ?? supabaseJwks(),
      issuer: deps.issuer?.() ?? authorizationServer(),
    });
    if (!check.ok) {
      log({ http: 401, reason: check.reason });
      return unauthorized(metadataUrl, check.reason);
    }
    const token = check.token;

    const limit = limiter.check(rateKey(token));
    if (!limit.ok) {
      log({ http: 429, reason: "limiet" });
      return Response.json(
        { error: "rate_limited", error_description: `Te veel verzoeken; probeer het over ${limit.retryAfterSeconds} s opnieuw.` },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds), "Cache-Control": "no-store" } },
      );
    }

    const { data: member, error } = await connect(token.raw)
      .from("members")
      .select("user_id")
      .eq("user_id", token.userId)
      .maybeSingle();
    if (error) {
      log({ http: 503, reason: `db_${error.code || "geen_antwoord"}` });
      return Response.json(
        { error: "temporarily_unavailable", error_description: "De database antwoordde niet; probeer het opnieuw." },
        { status: 503, headers: { "Retry-After": "5", "Cache-Control": "no-store" } },
      );
    }
    if (!member) {
      log({ http: 401, reason: "geen_toegang" });
      return unauthorized(metadataUrl, "geen_toegang");
    }

    const auth: AuthInfo = {
      token: token.raw,
      clientId: token.clientId,
      scopes: [],
      expiresAt: token.expiresAt,
      extra: { userId: token.userId, origin },
    };
    request.auth = auth;
    return mcp(request);
  };
}
