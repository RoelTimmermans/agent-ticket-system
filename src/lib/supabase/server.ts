import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import type { Database } from "./database.types";
import { supabaseEnv } from "./env";
import { fetchWithTimeout } from "./timeout";

/**
 * Een Supabase-client voor Server Components, Server Actions en route handlers.
 * Hij draagt de sessie van de ingelogde gebruiker, dus RLS geldt altijd: wat de
 * gebruiker niet mag zien, komt hier ook niet terug. Maak er per verzoek een.
 */
export async function createClient() {
  const cookieStore = await cookies();
  const { url, publishableKey } = supabaseEnv();

  return createServerClient<Database>(url, publishableKey, {
    global: { fetch: fetchWithTimeout },
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (cookiesToSet) => {
        try {
          for (const { name, value, options } of cookiesToSet) cookieStore.set(name, value, options);
        } catch {
          // Vanuit een Server Component mogen cookies niet worden gezet. Dat is
          // goed: de proxy ververst de sessie al bij elk verzoek.
        }
      },
    },
  });
}

export type ServerSupabase = Awaited<ReturnType<typeof createClient>>;
