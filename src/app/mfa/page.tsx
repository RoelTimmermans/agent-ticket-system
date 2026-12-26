import { redirect } from "next/navigation";
import { safeNext } from "@/lib/auth/access";
import { requireUser } from "@/lib/auth/session";
import { CodeForm } from "./CodeForm";
import { Enroll } from "./Enroll";

export const metadata = { title: "Tweede stap · ticket-system" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function MfaPage({ searchParams }: { searchParams: SearchParams }) {
  const session = await requireUser();
  const next = safeNext(first((await searchParams).next));
  if (session.aal === "aal2") redirect(next);

  const { data: factors, error } = await session.supabase.auth.mfa.listFactors();
  if (error) throw new Error("De MFA-instellingen konden niet worden opgehaald.");
  const enrolled = factors.totp.length > 0;

  return (
    <>
      <h1>{enrolled ? "Tweede stap" : "Authenticator instellen"}</h1>
      <p className="muted">Ingelogd als {session.email ?? "onbekend"}.</p>
      {enrolled ? <CodeForm next={next} /> : <Enroll next={next} />}
      <form action="/auth/signout" method="post" style={{ marginTop: "2rem" }}>
        <button type="submit" className="link">
          Uitloggen
        </button>
      </form>
    </>
  );
}
