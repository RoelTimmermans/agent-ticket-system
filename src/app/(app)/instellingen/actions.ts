"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireMember } from "@/lib/auth/session";
import { isUuid } from "@/lib/issues/validation";
import type { SettingsNotice } from "@/lib/oauth/grants";

function back(notice: SettingsNotice): never {
  redirect(`/instellingen?melding=${notice}`);
}

/**
 * Trekt een OAuth-koppeling (grant) in. Dit is alleen een knop voor de bestaande DELETE:
 * de policy `oauth_grants_delete` staat het toe voor elk lid met een aal2-browsersessie,
 * en zonder grant krijgt een token van die client meteen niets meer (zie de migratie
 * 20261009103948_oauth_grants.sql). Er verandert niets aan RLS of rechten.
 */
export async function revokeGrant(formData: FormData): Promise<void> {
  const { supabase } = await requireMember();
  const id = formData.get("id");
  if (typeof id !== "string" || !isUuid(id)) back("onbekend");

  const { data, error } = await supabase.from("oauth_grants").delete().eq("id", id).select("id");
  if (error) {
    console.error("[instellingen] koppeling intrekken mislukt", { code: error.code });
    back("opslaan");
  }
  // Niets verwijderd: de rij bestond niet (meer), of RLS liet haar niet zien.
  if (!data || data.length === 0) back("onbekend");

  revalidatePath("/instellingen");
  back("ingetrokken");
}
