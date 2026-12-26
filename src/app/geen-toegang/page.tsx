import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/session";

export const metadata = { title: "Geen toegang · ticket-system" };

export default async function GeenToegangPage() {
  const { supabase, userId, email, aal } = await requireUser();
  if (aal !== "aal2") redirect("/mfa");

  // Wie wél op de lijst staat hoort hier niet te zijn.
  const { data: member } = await supabase.from("members").select("user_id").eq("user_id", userId).maybeSingle();
  if (member) redirect("/");

  return (
    <>
      <h1>Geen toegang</h1>
      <p>
        Je bent ingelogd als {email ?? "onbekend"}, maar dit account staat niet op de lijst met gebruikers van de
        tracker. Vraag een beheerder om het toe te voegen.
      </p>
      <form action="/auth/signout" method="post">
        <button type="submit">Uitloggen</button>
      </form>
    </>
  );
}
