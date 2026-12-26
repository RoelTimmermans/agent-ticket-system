import { redirect } from "next/navigation";
import { requireMember } from "@/lib/auth/session";
import {
  CONSENT_NOTICES,
  isConsentNotice,
  orphanedConsents,
  parseAuthorizationId,
  type ConsentNotice,
} from "@/lib/oauth/consent";
import { isRedirectTo, isTrustableRedirectUri } from "@/lib/oauth/config";
import { approveConsent, denyConsent, resetConsent } from "./actions";

export const metadata = { title: "Toegang geven · ticket-system" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

function Notice({ notice, children }: { notice: ConsentNotice; children?: React.ReactNode }) {
  const error = notice !== "geweigerd" && notice !== "opnieuw";
  return (
    <>
      <h1>Toegang voor een AI-koppeling</h1>
      <p className={error ? "error" : "notice"} role={error ? "alert" : undefined}>
        {CONSENT_NOTICES[notice]}
      </p>
      {children}
    </>
  );
}

/**
 * De autorisatiepagina van de OAuth-server (Supabase stuurt hierheen met een
 * authorization_id). Alleen voor een lid met een aal2-sessie: requireMember() stuurt
 * anders naar /login, /mfa of /geen-toegang, en de proxy bewaart de terugweg.
 */
export default async function ConsentPage({ searchParams }: { searchParams: SearchParams }) {
  const { supabase, userId, email } = await requireMember();
  const params = await searchParams;
  const melding = first(params.melding);
  const id = parseAuthorizationId(first(params.authorization_id));

  if (!id) return <Notice notice={isConsentNotice(melding) ? melding : "autorisatie"} />;

  const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(id);
  if (error || !data) {
    if (error) console.error("[consent] details ophalen mislukt", { status: error.status, code: error.code });
    return <Notice notice={isConsentNotice(melding) ? melding : "autorisatie"} />;
  }

  // Eerder toestemming gegeven: Supabase heeft al goedgekeurd en geeft alleen de redirect.
  // Dat gaat alleen door als onze grant nog bestaat; een ingetrokken grant komt zo niet terug.
  if ("redirect_url" in data) {
    const [{ data: consents, error: listError }, { data: grants, error: grantsError }] = await Promise.all([
      supabase.auth.oauth.listGrants(),
      supabase.from("oauth_grants").select("client_id, redirect_uris").eq("user_id", userId),
    ]);
    if (listError || grantsError || !consents || !grants) return <Notice notice="opslaan" />;

    const orphans = orphanedConsents(
      consents.map((c) => c.client.id),
      grants.map((g) => g.client_id),
    );
    // En alleen naar de redirect van een van zijn grants: wat de database vertrouwde.
    const known = grants.some((g) => isRedirectTo(data.redirect_url, g.redirect_uris));
    if (orphans.length === 0 && known) redirect(data.redirect_url);

    return (
      <Notice notice="ingetrokken">
        <form action={resetConsent}>
          <button type="submit" className="primary">
            Oude toestemming wissen
          </button>
        </form>
      </Notice>
    );
  }

  if (data.user.id !== userId) return <Notice notice="autorisatie" />;

  const clientName = data.client.name || "Een onbekende toepassing";
  // Voorfilter op de vorm; of de client echt vertrouwd is, beslist de database bij Toestaan.
  const redirectOk = isTrustableRedirectUri(data.redirect_uri);
  const scopes = data.scope.split(" ").filter(Boolean);

  return (
    <>
      <h1>Toegang geven aan {clientName}?</h1>
      {isConsentNotice(melding) && (
        <p className="error" role="alert">
          {CONSENT_NOTICES[melding]}
        </p>
      )}
      <p>
        <strong>{clientName}</strong> vraagt toegang tot de tracker namens <strong>{email ?? "jou"}</strong>. Met
        toegang kan het issues lezen, aanmaken en wijzigen en opmerkingen plaatsen, op jouw naam.
      </p>
      <table>
        <tbody>
          <tr>
            <th>Toepassing</th>
            <td>
              {clientName} <span className="muted">({data.client.id})</span>
            </td>
          </tr>
          <tr>
            <th>Stuurt terug naar</th>
            <td>{data.redirect_uri}</td>
          </tr>
          {scopes.length > 0 && (
            <tr>
              <th>Gevraagde rechten</th>
              <td>{scopes.join(", ")}</td>
            </tr>
          )}
        </tbody>
      </table>
      {!redirectOk && (
        <p className="error" role="alert">
          Deze aanvraag stuurt terug naar een adres dat nooit vertrouwd kan worden. Toestaan kan niet.
        </p>
      )}
      <div className="row" style={{ marginTop: "1rem" }}>
        {redirectOk && (
          <form action={approveConsent}>
            <input type="hidden" name="authorization_id" value={id} />
            <button type="submit" className="primary">
              Toestaan
            </button>
          </form>
        )}
        <form action={denyConsent}>
          <input type="hidden" name="authorization_id" value={id} />
          <button type="submit">Weigeren</button>
        </form>
      </div>
      <p className="muted">
        Toegang intrekken kan elk lid; daarna ziet de koppeling meteen niets meer.
      </p>
    </>
  );
}
