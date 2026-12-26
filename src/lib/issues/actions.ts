"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireMember } from "@/lib/auth/session";
import type { ServerSupabase } from "@/lib/supabase/server";
import { relationRowFor } from "./relations";
import {
  isUuid,
  parseAssigneeForm,
  parseCommentForm,
  parseIssueForm,
  parseIssueParam,
  parseLabelsForm,
  parseParentForm,
  parsePriorityForm,
  parseRelationForm,
  parseStatusForm,
  type FormError,
} from "./validation";

// Een Server Action is een POST die ook buiten de UI om kan worden aangeroepen. Daarom
// begint elke actie met requireMember() en valideert hij zijn invoer zelf; RLS in de
// database is de laatste verdediging. De gebruiker krijgt alleen een korte foutcode
// terug, nooit tekst van de database.

function backTo(path: string, error: FormError, hash = ""): never {
  redirect(`${path}?fout=${error}${hash}`);
}

function databaseError(what: string, error: { code?: string; message: string }): FormError {
  console.error(`[actie] ${what} mislukt`, { code: error.code, message: error.message });
  if (error.code === "23505") return "dubbel";
  if (error.code === "23503") return "relatie";
  // De cyclus-trigger (issues_parent_check) en de wachtcontrole (issues_waiting_fields).
  if (error.code === "22023") return "cyclus";
  if (error.code === "23514") return "wacht";
  return "opslaan";
}

const issueNumberOf = (formData: FormData): number => {
  const raw = formData.get("number");
  const number = typeof raw === "string" ? parseIssueParam(raw) : null;
  if (number === null) redirect("/");
  return number;
};

/** Brengt de labels van een issue naar precies `labelIds`; geeft een foutcode of niets terug. */
async function syncLabels(supabase: ServerSupabase, number: number, labelIds: string[]): Promise<FormError | null> {
  const { data: current, error: readError } = await supabase
    .from("issue_labels")
    .select("label_id")
    .eq("issue_number", number);
  if (readError) return databaseError("Labels lezen", readError);

  const have = new Set(current.map((row) => row.label_id));
  const want = new Set(labelIds);
  const remove = [...have].filter((id) => !want.has(id));
  const add = [...want].filter((id) => !have.has(id));

  if (remove.length > 0) {
    const { error: removeError } = await supabase
      .from("issue_labels")
      .delete()
      .eq("issue_number", number)
      .in("label_id", remove);
    if (removeError) return databaseError("Labels loskoppelen", removeError);
  }
  if (add.length > 0) {
    const { error: addError } = await supabase
      .from("issue_labels")
      .insert(add.map((label_id) => ({ issue_number: number, label_id })));
    if (addError) return databaseError("Labels koppelen", addError);
  }
  return null;
}

export async function createIssue(formData: FormData): Promise<void> {
  const { supabase } = await requireMember();

  const parsed = parseIssueForm(formData);
  if (!parsed.ok) backTo("/issues/new", parsed.error);
  const { labelIds, ...fields } = parsed.value;

  const { data, error } = await supabase.from("issues").insert(fields).select("number").single();
  if (error) backTo("/issues/new", databaseError("Issue aanmaken", error));

  if (labelIds.length > 0) {
    const { error: labelError } = await supabase
      .from("issue_labels")
      .insert(labelIds.map((label_id) => ({ issue_number: data.number, label_id })));
    // Het issue bestaat al; de gebruiker kan de labels op de bewerkpagina opnieuw kiezen.
    if (labelError) backTo(`/issues/${data.number}/edit`, databaseError("Labels koppelen", labelError));
  }

  revalidatePath("/", "layout");
  redirect(`/issues/${data.number}`);
}

export async function updateIssue(formData: FormData): Promise<void> {
  const { supabase } = await requireMember();
  const number = issueNumberOf(formData);
  const editPath = `/issues/${number}/edit`;

  const parsed = parseIssueForm(formData);
  if (!parsed.ok) backTo(editPath, parsed.error);
  const { labelIds, ...fields } = parsed.value;

  const { data: updated, error } = await supabase.from("issues").update(fields).eq("number", number).select("number");
  if (error) backTo(editPath, databaseError("Issue bijwerken", error));
  if (updated.length === 0) redirect("/");

  const failed = await syncLabels(supabase, number, labelIds);
  if (failed) backTo(editPath, failed);

  revalidatePath("/", "layout");
  redirect(`/issues/${number}`);
}

// De drie inline wijzigingen op de detailpagina (zijpaneel). Elk is één veld, zodat een
// verouderde pagina niet de titel of beschrijving van een ander terugzet.

export async function updateStatus(formData: FormData): Promise<void> {
  const { supabase } = await requireMember();
  const number = issueNumberOf(formData);

  const parsed = parseStatusForm(formData);
  if (!parsed.ok) backTo(`/issues/${number}`, parsed.error);

  // Bij een andere status dan waiting zijn beide velden null; de trigger maakt ze dan ook leeg.
  const { data: updated, error } = await supabase
    .from("issues")
    .update(parsed.value)
    .eq("number", number)
    .select("number");
  if (error) backTo(`/issues/${number}`, databaseError("Status wijzigen", error));
  if (updated.length === 0) redirect("/");

  revalidatePath("/", "layout");
  redirect(`/issues/${number}`);
}

export async function updateAssignee(formData: FormData): Promise<void> {
  const { supabase } = await requireMember();
  const number = issueNumberOf(formData);

  const parsed = parseAssigneeForm(formData);
  if (!parsed.ok) backTo(`/issues/${number}`, parsed.error);

  const { data: updated, error } = await supabase
    .from("issues")
    .update({ assignee_id: parsed.value })
    .eq("number", number)
    .select("number");
  // Een user_id dat geen lid is, is hier "eigenaar", niet "relatie".
  if (error) {
    const failed = databaseError("Eigenaar wijzigen", error);
    backTo(`/issues/${number}`, failed === "relatie" ? "eigenaar" : failed);
  }
  if (updated.length === 0) redirect("/");

  revalidatePath("/", "layout");
  redirect(`/issues/${number}`);
}

export async function updateParent(formData: FormData): Promise<void> {
  const { supabase } = await requireMember();
  const number = issueNumberOf(formData);

  const parsed = parseParentForm(formData, number);
  if (!parsed.ok) backTo(`/issues/${number}`, parsed.error, "#hoofdticket");

  const { data: updated, error } = await supabase
    .from("issues")
    .update({ parent_number: parsed.value })
    .eq("number", number)
    .select("number");
  // Een hoofdticket dat niet bestaat is hier "parent", niet "relatie".
  if (error) {
    const failed = databaseError("Hoofdticket wijzigen", error);
    backTo(`/issues/${number}`, failed === "relatie" ? "parent" : failed, "#hoofdticket");
  }
  if (updated.length === 0) redirect("/");

  revalidatePath("/", "layout");
  redirect(`/issues/${number}`);
}

export async function updatePriority(formData: FormData): Promise<void> {
  const { supabase } = await requireMember();
  const number = issueNumberOf(formData);

  const parsed = parsePriorityForm(formData);
  if (!parsed.ok) backTo(`/issues/${number}`, parsed.error);

  const { data: updated, error } = await supabase
    .from("issues")
    .update({ priority: parsed.value })
    .eq("number", number)
    .select("number");
  if (error) backTo(`/issues/${number}`, databaseError("Prioriteit wijzigen", error));
  if (updated.length === 0) redirect("/");

  revalidatePath("/", "layout");
  redirect(`/issues/${number}`);
}

export async function updateLabels(formData: FormData): Promise<void> {
  const { supabase } = await requireMember();
  const number = issueNumberOf(formData);

  const parsed = parseLabelsForm(formData);
  if (!parsed.ok) backTo(`/issues/${number}`, parsed.error);

  const failed = await syncLabels(supabase, number, parsed.value);
  // Een label dat niet (meer) bestaat is hier "label", niet "relatie" zoals bij een issuenummer.
  if (failed) backTo(`/issues/${number}`, failed === "relatie" ? "label" : failed);

  revalidatePath("/", "layout");
  redirect(`/issues/${number}`);
}

export async function addComment(formData: FormData): Promise<void> {
  const { supabase } = await requireMember();
  const number = issueNumberOf(formData);

  const parsed = parseCommentForm(formData);
  if (!parsed.ok) backTo(`/issues/${number}`, parsed.error, "#nieuwe-opmerking");

  // De auteur komt uit de sessie (kolomstandaard auth.uid()); hij kan niet worden meegestuurd.
  const { error } = await supabase.from("comments").insert({ issue_number: number, body: parsed.value });
  if (error) backTo(`/issues/${number}`, databaseError("Opmerking plaatsen", error), "#nieuwe-opmerking");

  revalidatePath("/", "layout");
  redirect(`/issues/${number}#opmerkingen`);
}

export async function deleteComment(formData: FormData): Promise<void> {
  const { supabase } = await requireMember();
  const number = issueNumberOf(formData);
  const id = formData.get("id");
  if (typeof id !== "string" || !isUuid(id)) redirect(`/issues/${number}`);

  // RLS laat alleen de eigen opmerkingen toe; van een ander verwijdert dit niets.
  const { error } = await supabase.from("comments").delete().eq("id", id);
  if (error) backTo(`/issues/${number}`, databaseError("Opmerking verwijderen", error), "#opmerkingen");

  revalidatePath("/", "layout");
  redirect(`/issues/${number}#opmerkingen`);
}

export async function addRelation(formData: FormData): Promise<void> {
  const { supabase } = await requireMember();
  const number = issueNumberOf(formData);

  const parsed = parseRelationForm(formData, number);
  if (!parsed.ok) backTo(`/issues/${number}`, parsed.error, "#relaties");

  const row = relationRowFor(parsed.value.kind, number, parsed.value.other);
  const { error } = await supabase.from("relations").insert(row);
  if (error) backTo(`/issues/${number}`, databaseError("Relatie leggen", error), "#relaties");

  revalidatePath("/", "layout");
  redirect(`/issues/${number}#relaties`);
}

export async function removeRelation(formData: FormData): Promise<void> {
  const { supabase } = await requireMember();
  const number = issueNumberOf(formData);
  const id = formData.get("id");
  if (typeof id !== "string" || !isUuid(id)) redirect(`/issues/${number}`);

  const { error } = await supabase.from("relations").delete().eq("id", id);
  if (error) backTo(`/issues/${number}`, databaseError("Relatie verwijderen", error), "#relaties");

  revalidatePath("/", "layout");
  redirect(`/issues/${number}#relaties`);
}
