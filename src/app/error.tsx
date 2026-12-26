"use client";

import { AuthShell } from "@/components/AuthShell";

export default function ErrorPage({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  // Geen error.message: dat kan details van de database bevatten. De digest is genoeg om
  // de fout in de serverlogs terug te vinden.
  return (
    <AuthShell>
      <h1>Er ging iets mis</h1>
      <p>De pagina kon niet worden geladen. Probeer het opnieuw; blijft het fout, meld dan de code hieronder.</p>
      {error.digest && <p className="muted">Code: {error.digest}</p>}
      <button type="button" className="btn" onClick={() => unstable_retry()}>
        Opnieuw proberen
      </button>
    </AuthShell>
  );
}
