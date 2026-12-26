/** De kaart voor de pagina's buiten de app-schil: inloggen, tweede stap, geen toegang, toestemming. */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <main className="auth">
      <p className="wordmark" translate="no">ticket-system</p>
      <div className="card">{children}</div>
    </main>
  );
}
