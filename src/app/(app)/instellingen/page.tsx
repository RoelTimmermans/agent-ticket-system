import { ConfirmButton } from "@/components/ConfirmButton";
import { requireMember } from "@/lib/auth/session";
import { formatDateTime } from "@/lib/issues/format";
import { isSettingsNotice, SETTINGS_NOTICES } from "@/lib/oauth/grants";
import { revokeGrant } from "./actions";

export const metadata = { title: "Instellingen · ticket-system" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function SettingsPage({ searchParams }: { searchParams: SearchParams }) {
  const { supabase, userId, email, displayName } = await requireMember();
  const melding = first((await searchParams).melding);

  const [factors, grants, members] = await Promise.all([
    supabase.auth.mfa.listFactors(),
    supabase.from("oauth_grants").select("id, user_id, client_id, client_name, created_at").order("created_at"),
    supabase.from("members").select("user_id, display_name"),
  ]);
  const memberName = new Map((members.data ?? []).map((m) => [m.user_id, m.display_name]));
  if (factors.error) console.error("[instellingen] factoren ophalen mislukt", { code: factors.error.code });
  if (grants.error) console.error("[instellingen] koppelingen ophalen mislukt", { code: grants.error.code });

  return (
    <>
      <div className="page-head">
        <h1>Instellingen</h1>
      </div>

      {isSettingsNotice(melding) && (
        <p
          className={SETTINGS_NOTICES[melding].error ? "error" : "notice"}
          role={SETTINGS_NOTICES[melding].error ? "alert" : "status"}
        >
          {SETTINGS_NOTICES[melding].text}
        </p>
      )}

      <section aria-labelledby="account" className="card-section">
        <h2 id="account">Account</h2>
        <dl className="facts">
          <div>
            <dt>Naam</dt>
            <dd>{displayName}</dd>
          </div>
          <div>
            <dt>E-mailadres</dt>
            <dd>{email ?? <span className="muted">–</span>}</dd>
          </div>
          <div>
            <dt>Authenticator (TOTP)</dt>
            <dd>
              {factors.error ? (
                <span className="muted">Niet te bepalen</span>
              ) : factors.data.totp.length > 0 ? (
                "Gekoppeld: ja"
              ) : (
                "Gekoppeld: nee"
              )}
            </dd>
          </div>
        </dl>
      </section>

      <section aria-labelledby="koppelingen" className="card-section">
        <h2 id="koppelingen">Gekoppelde apps</h2>
        <p className="muted">
          Apps die namens een lid bij de tracker mogen, zoals de Claude-connector. Intrekken sluit de toegang
          meteen, ook voor een token dat nog niet is verlopen.
        </p>
        {grants.error ? (
          <p className="error" role="alert">
            De koppelingen konden niet worden opgehaald. Probeer het opnieuw.
          </p>
        ) : grants.data.length === 0 ? (
          <p className="empty-inline">Er zijn geen gekoppelde apps.</p>
        ) : (
          <ul className="grants">
            {grants.data.map((grant) => (
              <li key={grant.id}>
                <div>
                  <p className="grant-name">{grant.client_name ?? "Onbekende toepassing"}</p>
                  <p className="muted small">
                    Namens {memberName.get(grant.user_id) ?? "onbekend"}
                    {grant.user_id === userId && " (jij)"} · gekoppeld op{" "}
                    <time dateTime={grant.created_at}>{formatDateTime(grant.created_at)}</time>
                  </p>
                  <p className="muted small mono">{grant.client_id}</p>
                </div>
                <form action={revokeGrant}>
                  <input type="hidden" name="id" value={grant.id} />
                  <ConfirmButton
                    className="btn btn-danger"
                    message={`Koppeling van ${grant.client_name ?? "deze app"} intrekken? De toegang gaat meteen dicht.`}
                  >
                    Koppeling intrekken
                  </ConfirmButton>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
