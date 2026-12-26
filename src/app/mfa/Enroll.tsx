"use client";

import { useActionState } from "react";
import { MFA_ERRORS } from "@/lib/auth/mfa";
import { CodeForm } from "./CodeForm";
import { startEnrollment, type EnrollState } from "./actions";

export function Enroll({ next }: { next: string }) {
  const [state, action, pending] = useActionState<EnrollState, FormData>(startEnrollment, { step: "idle" });

  if (state.step === "scan") {
    return (
      <>
        <ol>
          <li>Open een authenticator-app (bijvoorbeeld 1Password, Google Authenticator of Authy).</li>
          <li>
            {state.qr
              ? "Scan de QR-code, of voer de sleutel hieronder handmatig in."
              : "Voer de sleutel hieronder handmatig in (tijdgebonden, zes cijfers)."}
          </li>
          <li>Typ de zescijferige code die de app nu toont.</li>
        </ol>
        {state.qr ? (
          // eslint-disable-next-line @next/next/no-img-element -- een data-URI van Supabase, niets om te optimaliseren
          <img className="qr" src={state.qr} alt="QR-code voor je authenticator-app" />
        ) : (
          <p className="notice">De QR-code kon niet worden getoond. Met de sleutel werkt het even goed.</p>
        )}
        <p>
          {state.qr ? "Lukt scannen niet? Sleutel:" : "Sleutel:"} <span className="secret">{state.secret}</span>
        </p>
        <CodeForm next={next} />
      </>
    );
  }

  return (
    <form action={action} className="stack">
      {state.step === "error" && (
        <p className="error" role="alert">
          {MFA_ERRORS[state.error]}
        </p>
      )}
      <p>Deze tracker vraagt naast je wachtwoord een code uit een authenticator-app. Stel die nu eenmalig in.</p>
      <div>
        <button type="submit" className="primary" disabled={pending}>
          {pending ? "Bezig…" : "Authenticator instellen"}
        </button>
      </div>
    </form>
  );
}
