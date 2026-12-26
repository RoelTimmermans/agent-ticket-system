/**
 * Elke aanroep naar Supabase op het pad van een verzoek heeft een harde grens. De
 * globale `fetch` heeft er geen, dus een Auth-server die niet antwoordt zou de hele
 * pagina (en in de proxy: élke pagina) laten hangen tot Vercel de functie afkapt.
 *
 * Een timeout is een fout, geen afgekeurde inlog: zie `classifyAuthError`.
 * In de proxy valt hij dicht: zonder antwoord geldt de gebruiker als niet ingelogd.
 */
export const SUPABASE_TIMEOUT_MS = 8_000;

export function withTimeout(ms: number): typeof fetch {
  return (input, init) => {
    const limit = AbortSignal.timeout(ms);
    const signal = init?.signal ? AbortSignal.any([init.signal, limit]) : limit;
    return fetch(input, { ...init, signal });
  };
}

export const fetchWithTimeout = withTimeout(SUPABASE_TIMEOUT_MS);
