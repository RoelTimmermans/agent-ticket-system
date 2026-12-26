import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import type { AuthState } from "@/lib/auth/access";
import type { Database } from "./database.types";
import { supabaseEnv } from "./env";
import { fetchWithTimeout } from "./timeout";

/**
 * Ververst de sessie op elk verzoek en geeft terug wat de proxy moet weten:
 * ingelogd of niet, en met welk assurance-niveau (aal1 = wachtwoord, aal2 = ook TOTP).
 *
 * `getClaims()` controleert het token (met de JWKS bij asymmetrische sleutels, anders
 * via de Auth-server). Het moet vóór het antwoord worden aangeroepen: een verversing
 * die pas daarna klaar is kan de cookies niet meer schrijven.
 */
export async function updateSession(
  request: NextRequest,
): Promise<{ response: NextResponse; state: AuthState }> {
  let response = NextResponse.next({ request });
  const { url, publishableKey } = supabaseEnv();

  const supabase = createServerClient<Database>(url, publishableKey, {
    global: { fetch: fetchWithTimeout },
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (cookiesToSet, headers) => {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
        // Antwoorden met sessie-cookies mogen nooit door een CDN worden gecachet.
        for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
      },
    },
  });

  const { data, error } = await supabase.auth.getClaims();
  const claims = error ? null : data?.claims;
  const state: AuthState = claims
    ? { signedIn: true, aal: claims.aal === "aal2" ? "aal2" : "aal1" }
    : { signedIn: false };

  return { response, state };
}
