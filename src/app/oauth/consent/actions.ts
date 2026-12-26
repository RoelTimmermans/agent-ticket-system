"use server";

import { redirect } from "next/navigation";
import { requireMember } from "@/lib/auth/session";
import { consentUrl, orphanedConsents, parseAuthorizationId } from "@/lib/oauth/consent";
import { CLAUDE_REDIRECT_URI, isRedirectTo, isTrustableRedirectUri } from "@/lib/oauth/config";
import type { Database } from "@/lib/supabase/database.types";
import type { ServerSupabase } from "@/lib/supabase/server";

// Toestemming voor een connector (Claude, ChatGPT, Codex). Alleen een lid met een
// aal2-sessie komt hier (requireMember). De grant in public.oauth_grants is wat de
// connector straks binnenlaat; de database controleert bij het leggen zelf dat de client
// vertrouwd is (trigger: handmatig, vertrouwelijk, redirect uit oauth_trusted_redirects).

const idOf = (formData: FormData) => parseAuthorizationId(formData.get("authorization_id"));

/** De redirects die deze gebruiker al vertrouwde (zijn grants), plus die van Claude. */
async function knownRedirects(supabase: ServerSupabase, userId: string): Promise<string[]> {
  const { data } = await supabase.from("oauth_grants").select("redirect_uris").eq("user_id", userId);
  return [CLAUDE_REDIRECT_URI, ...(data ?? []).map((g) => g.redirect_uris)];
}

export async function approveConsent(formData: FormData): Promise<void> {
  const { supabase, userId } = await requireMember();
  const id = idOf(formData);
  if (!id) redirect(consentUrl("autorisatie"));

  // Opnieuw ophalen op de server: de client komt van Supabase, niet uit het formulier.
  const { data: details, error } = await supabase.auth.oauth.getAuthorizationDetails(id);
  if (error || !details || !("authorization_id" in details)) {
    console.error("[consent] details ophalen mislukt", { status: error?.status, code: error?.code });
    redirect(consentUrl("autorisatie"));
  }
  if (details.user.id !== userId || !isTrustableRedirectUri(details.redirect_uri)) {
    await supabase.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: true });
    redirect(consentUrl("client"));
  }

  // Eerst de grant: zonder grant geeft een token van deze client niets. Alleen client_id:
  // gebruiker, naam en redirects vult de trigger in, en meegeven mag niet (kolomrechten).
  // De gegenereerde types weten dat niet, vandaar de cast.
  const grant = { client_id: details.client.id } as Database["public"]["Tables"]["oauth_grants"]["Insert"];
  const { error: grantError } = await supabase.from("oauth_grants").insert(grant);
  const grantIsNew = !grantError;
  if (grantError && grantError.code !== "23505") {
    console.error("[consent] grant weigerd", { code: grantError.code });
    await supabase.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: true });
    redirect(consentUrl("client"));
  }

  // De trigger nam de redirect over van de client zoals die werd vertrouwd. De aanvraag
  // moet precies daarheen; anders (of als de grant niet te lezen is) geen code.
  const { data: stored, error: readError } = await supabase
    .from("oauth_grants")
    .select("redirect_uris")
    .eq("client_id", details.client.id)
    .eq("user_id", userId)
    .maybeSingle();
  if (readError || !stored || stored.redirect_uris !== details.redirect_uri) {
    console.error("[consent] grant past niet bij de aanvraag", { code: readError?.code });
    if (grantIsNew) await supabase.from("oauth_grants").delete().eq("client_id", details.client.id).eq("user_id", userId);
    await supabase.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: true });
    redirect(consentUrl("client"));
  }

  const { data: approved, error: approveError } = await supabase.auth.oauth.approveAuthorization(id, {
    skipBrowserRedirect: true,
  });
  if (approveError || !approved || !isRedirectTo(approved.redirect_url, details.redirect_uri)) {
    console.error("[consent] goedkeuren mislukt", { status: approveError?.status, code: approveError?.code });
    // Geen code uitgegeven, dan ook geen nieuwe grant laten staan.
    if (grantIsNew) await supabase.from("oauth_grants").delete().eq("client_id", details.client.id).eq("user_id", userId);
    redirect(consentUrl("opslaan"));
  }

  redirect(approved.redirect_url);
}

export async function denyConsent(formData: FormData): Promise<void> {
  const { supabase, userId } = await requireMember();
  const id = idOf(formData);
  if (!id) redirect(consentUrl("geweigerd"));

  const { data, error } = await supabase.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: true });
  if (error) console.error("[consent] weigeren mislukt", { status: error.status, code: error.code });
  // De connector krijgt access_denied, maar alleen op een redirect die al vertrouwd was
  // (Claude, of een eerdere grant van deze gebruiker); anders blijven we hier.
  if (!error && data) {
    const known = await knownRedirects(supabase, userId);
    if (known.some((uri) => isRedirectTo(data.redirect_url, uri))) redirect(data.redirect_url);
  }
  redirect(consentUrl("geweigerd"));
}

/**
 * Wist bij Supabase de toestemming van deze gebruiker voor clients waarvoor wij geen
 * grant meer hebben, zodat een volgende koppeling weer langs deze pagina komt.
 */
export async function resetConsent(): Promise<void> {
  const { supabase, userId } = await requireMember();

  const [{ data: consents, error: listError }, { data: grants, error: grantsError }] = await Promise.all([
    supabase.auth.oauth.listGrants(),
    supabase.from("oauth_grants").select("client_id").eq("user_id", userId),
  ]);
  if (listError || grantsError || !consents || !grants) {
    console.error("[consent] toestemmingen ophalen mislukt", { status: listError?.status, code: grantsError?.code });
    redirect(consentUrl("opslaan"));
  }

  for (const clientId of orphanedConsents(consents.map((c) => c.client.id), grants.map((g) => g.client_id))) {
    const { error } = await supabase.auth.oauth.revokeGrant({ clientId });
    if (error) {
      console.error("[consent] toestemming wissen mislukt", { status: error.status, code: error.code });
      redirect(consentUrl("opslaan"));
    }
  }
  redirect(consentUrl("opnieuw"));
}
