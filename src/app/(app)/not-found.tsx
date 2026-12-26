import Link from "next/link";

// Een issue dat niet bestaat of dat je niet mag zien: binnen de schil, met de zijbalk.
export default function NotFound() {
  return (
    <section className="empty">
      <h1>Niet gevonden</h1>
      <p className="muted">Dit issue of deze pagina bestaat niet (of je hebt er geen toegang toe).</p>
      <Link href="/" className="btn">
        Naar alle issues
      </Link>
    </section>
  );
}
