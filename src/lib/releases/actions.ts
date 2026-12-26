"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireMember } from "@/lib/auth/session";
import type { FormError } from "@/lib/issues/validation";
import { parseReleaseId, parseReleaseStatusForm } from "./validation";

// Zelfde regels als lib/issues/actions.ts: elke actie begint met requireMember(), valideert
// zijn invoer zelf en geeft de gebruiker alleen een korte foutcode terug. RLS is de laatste
// verdediging.

function backTo(error: FormError, hash = ""): never {
  redirect(`/releases?fout=${error}${hash}`);
}

export async function updateReleaseStatus(formData: FormData): Promise<void> {
  const { supabase } = await requireMember();

  const parsed = parseReleaseStatusForm(formData);
  if (!parsed.ok) backTo(parsed.error);

  const { data: updated, error } = await supabase
    .from("releases")
    .update({ status: parsed.value.status })
    .eq("id", parsed.value.id)
    .select("id");
  if (error) {
    console.error("[actie] Release-status wijzigen mislukt", { code: error.code, message: error.message });
    backTo("opslaan", `#release-${parsed.value.id}`);
  }
  if (updated.length === 0) backTo("release");

  revalidatePath("/", "layout");
  redirect(`/releases#release-${parsed.value.id}`);
}

/**
 * Het voorstel bij een geverifieerde release: zet de nog niet afgeronde tickets op done. Alleen
 * op uitdrukkelijke klik (een bevestiging in de browser), nooit automatisch bij het
 * verifiëren; de database weigert het bovendien voor een release die niet geverifieerd is.
 */
export async function closeReleaseIssues(formData: FormData): Promise<void> {
  const { supabase } = await requireMember();

  const parsed = parseReleaseId(formData);
  if (!parsed.ok) backTo(parsed.error);

  const { error } = await supabase.rpc("close_release_issues", { p_release_id: parsed.value });
  if (error) {
    console.error("[actie] Release-tickets sluiten mislukt", { code: error.code, message: error.message });
    backTo(error.code === "22023" || error.code === "P0002" ? "release" : "opslaan", `#release-${parsed.value}`);
  }

  revalidatePath("/", "layout");
  redirect(`/releases#release-${parsed.value}`);
}
