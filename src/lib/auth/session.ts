import { redirect } from "next/navigation";
import { cache } from "react";
import { createClient, type ServerSupabase } from "@/lib/supabase/server";

// Elke pagina en elke Server Action roept `requireMember()` (of `requireUser()` voor de
// stappen vóór het lid-zijn) zelf aan. Dat staat los van de proxy: een Server Action is
// een POST die ook rechtstreeks kan worden aangeroepen, en RLS is de laatste verdediging.
// tests/app/serverfuncties.test.ts bewaakt dat geen Server Action die aanroep vergeet.

export interface SessionUser {
  supabase: ServerSupabase;
  userId: string;
  email: string | null;
  aal: "aal1" | "aal2";
}

export interface Member extends SessionUser {
  displayName: string;
}

/** Ingelogd, op welk niveau dan ook. Zonder sessie: naar de inlogpagina. */
export const requireUser = cache(async (): Promise<SessionUser> => {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  const claims = error ? null : data?.claims;
  if (!claims?.sub) redirect("/login");

  return {
    supabase,
    userId: claims.sub,
    email: typeof claims.email === "string" ? claims.email : null,
    aal: claims.aal === "aal2" ? "aal2" : "aal1",
  };
});

/**
 * Ingelogd met TOTP (aal2) én op de allowlist. Wie wel is ingelogd maar nog geen MFA
 * heeft gedaan gaat naar de MFA-stap; wie niet op de lijst staat naar /geen-toegang.
 */
export const requireMember = cache(async (): Promise<Member> => {
  const session = await requireUser();
  if (session.aal !== "aal2") redirect("/mfa");

  const { data: member, error } = await session.supabase
    .from("members")
    .select("display_name")
    .eq("user_id", session.userId)
    .maybeSingle();

  if (error) throw new Error("Het lidmaatschap kon niet worden gecontroleerd.");
  if (!member) redirect("/geen-toegang");

  return { ...session, displayName: member.display_name };
});
