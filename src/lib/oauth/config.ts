import { supabaseEnv } from "@/lib/supabase/env";

// De vaste punten van de OAuth-koppelingen (Claude, ChatGPT, Codex). Eén plek, zodat de
// metadata, de consent-pagina en de MCP-server niet ieder hun eigen idee hebben.

/**
 * De redirect van Claude. Welke redirects vertrouwd zijn, staat in de database
 * (app_private.oauth_trusted_redirects); deze staat er ook in.
 */
export const CLAUDE_REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";

/**
 * Of een redirect-URI de vorm heeft die de database kan vertrouwen (dezelfde check als
 * oauth_trusted_redirects_shape): https zonder query, fragment of gebruikersnaam, of
 * http naar de eigen machine met een vaste poort (Codex). Of hij echt vertrouwd is,
 * beslist de database bij het leggen van de grant; dit is alleen een voorfilter.
 */
export function isTrustableRedirectUri(raw: unknown): raw is string {
  return (
    typeof raw === "string" &&
    (/^https:\/\/[a-z0-9.-]+(\/[A-Za-z0-9._~/-]*)?$/.test(raw) ||
      /^http:\/\/(127\.0\.0\.1|localhost):[0-9]{1,5}\/[A-Za-z0-9._~/-]*$/.test(raw))
  );
}

export const MCP_PATH = "/mcp";
export const PRM_PATH = "/.well-known/oauth-protected-resource";

/** De autorisatieserver: Supabase Auth van dit project (zoals de issuer in de tokens). */
export function authorizationServer(): string {
  return `${supabaseEnv().url.replace(/\/+$/, "")}/auth/v1`;
}

/**
 * De origin waaronder deze app wordt aangesproken (productie of een preview). Achter
 * Vercel staat die in x-forwarded-host/-proto; zonder die headers de URL van het verzoek.
 * Een vervalste Host-header levert alleen de aanvrager zelf een verkeerd document op.
 */
export function publicOrigin(headers: Headers, fallback: string): string {
  const host = headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const proto = headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  if (host && /^[a-z0-9.-]+(:\d+)?$/i.test(host) && (proto === "https" || proto === "http")) {
    return `${proto}://${host}`;
  }
  return new URL(fallback).origin;
}

/** RFC 9728: welke autorisatieserver tokens voor deze MCP-server uitgeeft. */
export function protectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}${MCP_PATH}`,
    authorization_servers: [authorizationServer()],
    bearer_methods_supported: ["header"],
    resource_name: "Tracker",
  };
}

/** Waar een 401 van /mcp naar verwijst (het padspecifieke document uit RFC 9728). */
export function resourceMetadataUrl(origin: string): string {
  return `${origin}${PRM_PATH}${MCP_PATH}`;
}

/**
 * Of een redirect_url van Supabase (met code of fout) echt naar `expected` gaat: exact
 * die redirect, alleen met een query erachter. We sturen een browser nergens anders
 * heen, ook niet als Supabase dat ooit zou teruggeven.
 */
export function isRedirectTo(raw: unknown, expected: string): raw is string {
  if (typeof raw !== "string" || !isTrustableRedirectUri(expected)) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    `${url.origin}${url.pathname}` === expected &&
    url.username === "" &&
    url.password === "" &&
    url.hash === ""
  );
}
