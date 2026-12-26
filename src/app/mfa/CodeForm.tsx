"use client";

import { useActionState } from "react";
import { MFA_ERRORS } from "@/lib/auth/mfa";
import { verifyCode, type VerifyState } from "./actions";

export function CodeForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState<VerifyState, FormData>(verifyCode, {});

  return (
    <form action={action} className="stack">
      <input type="hidden" name="next" value={next} />
      {state.error && (
        <p className="error" role="alert">
          {MFA_ERRORS[state.error]}
        </p>
      )}
      <label>
        Code uit je authenticator-app
        <input
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]*"
          maxLength={8}
          required
          autoFocus
        />
      </label>
      <div>
        <button type="submit" className="primary" disabled={pending}>
          {pending ? "Controleren…" : "Bevestigen"}
        </button>
      </div>
    </form>
  );
}
