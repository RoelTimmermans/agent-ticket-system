import { safeNext } from "@/lib/auth/access";
import { isLoginError, LOGIN_ERRORS } from "@/lib/auth/login";
import { signIn } from "./actions";

export const metadata = { title: "Inloggen · ticket-system" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const fout = first(params.fout);
  const next = safeNext(first(params.next));

  return (
    <>
      <h1>Inloggen</h1>
      <p className="muted">
        Alleen voor gebruikers op de lijst en de gekoppelde connectors. Na het wachtwoord volgt een code uit je authenticator-app.
      </p>
      {isLoginError(fout) && (
        <p className="error" role="alert">
          {LOGIN_ERRORS[fout]}
        </p>
      )}
      <form action={signIn} className="stack">
        <input type="hidden" name="next" value={next} />
        <label>
          E-mailadres
          <input type="email" name="email" autoComplete="username" required maxLength={320} autoFocus />
        </label>
        <label>
          Wachtwoord
          <input type="password" name="password" autoComplete="current-password" required maxLength={1024} />
        </label>
        <div>
          <button type="submit" className="primary">
            Inloggen
          </button>
        </div>
      </form>
    </>
  );
}
