/**
 * Pure hulpmiddelen voor /oauth/consent. Geen Next en geen Supabase, zodat de regels
 * volledig te testen zijn.
 */

/** Supabase maakt de authorization_id met crypto.SecureAlphanumeric(32). Strikt toetsen: hij gaat in een API-pad. */
export function parseAuthorizationId(raw: unknown): string | null {
  return typeof raw === "string" && /^[A-Za-z0-9]{20,64}$/.test(raw) ? raw : null;
}

/** Korte codes in de URL; de tekst staat hier, nooit tekst van Supabase. */
export type ConsentNotice = "autorisatie" | "client" | "opslaan" | "geweigerd" | "ingetrokken" | "opnieuw";

export const CONSENT_NOTICES: Record<ConsentNotice, string> = {
  autorisatie: "Deze koppelaanvraag bestaat niet (meer) of is verlopen. Begin opnieuw vanuit Claude.",
  client:
    "Deze toepassing is niet toegestaan. Alleen een handmatig geregistreerde koppeling (Claude, ChatGPT of Codex) met een vooraf goedgekeurde redirect kan toegang krijgen.",
  opslaan: "Toestaan is niet gelukt. Begin opnieuw vanuit Claude.",
  geweigerd: "Je hebt de toegang geweigerd. Je kunt dit venster sluiten.",
  ingetrokken:
    "De toegang voor deze koppeling was ingetrokken, maar Supabase herinnerde zich de oude toestemming nog. Wis die hieronder en koppel daarna opnieuw vanuit Claude.",
  opnieuw: "De oude toestemming is gewist. Ga terug naar Claude en koppel opnieuw; je krijgt dan deze pagina weer te zien.",
};

export const isConsentNotice = (value: unknown): value is ConsentNotice =>
  typeof value === "string" && Object.hasOwn(CONSENT_NOTICES, value);

export function consentUrl(notice: ConsentNotice, authorizationId?: string | null): string {
  const query = new URLSearchParams({ melding: notice });
  if (authorizationId) query.set("authorization_id", authorizationId);
  return `/oauth/consent?${query}`;
}

/**
 * Supabase keurt een aanvraag zelf goed als de gebruiker die client eerder toestemming
 * gaf. Dat mag alleen doorgaan als onze grant voor die client er nog is; anders is hij
 * ingetrokken en zou Supabase hem stil weer openzetten. Geeft de clients terug waarvan
 * Supabase nog een toestemming heeft maar wij geen grant (leeg = in orde).
 */
export function orphanedConsents(supabaseConsentClientIds: string[], grantClientIds: string[]): string[] {
  const granted = new Set(grantClientIds);
  return [...new Set(supabaseConsentClientIds)].filter((id) => !granted.has(id));
}
