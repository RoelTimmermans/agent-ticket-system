"use server";

import { redirect } from "next/navigation";
import { safeNext } from "@/lib/auth/access";
import { classifyAuthError, parseCredentials, type LoginError } from "@/lib/auth/login";
import { createClient } from "@/lib/supabase/server";

function loginUrl(error: LoginError, next: string): string {
  const query = new URLSearchParams({ fout: error });
  if (next !== "/") query.set("next", next);
  return `/login?${query}`;
}

export async function signIn(formData: FormData): Promise<void> {
  // @pre-auth: dit is de stap vóór er een sessie bestaat; er is nog geen gebruiker om te controleren.
  const rawNext = formData.get("next");
  const next = safeNext(typeof rawNext === "string" ? rawNext : null);

  const credentials = parseCredentials(formData.get("email"), formData.get("password"));
  if (!credentials.ok) redirect(loginUrl(credentials.error, next));

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({
    email: credentials.email,
    password: credentials.password,
  });

  if (error) {
    // Alleen status en code: nooit het e-mailadres of het wachtwoord in een log.
    console.error("[login] inloggen mislukt", { status: error.status, code: error.code });
    const kind = classifyAuthError(error);
    redirect(loginUrl(kind === "afgekeurd" ? "ongeldig" : kind, next));
  }

  // Wachtwoord alleen geeft aal1; de proxy en requireMember sturen door naar de MFA-stap.
  redirect(next === "/" ? "/mfa" : `/mfa?next=${encodeURIComponent(next)}`);
}
