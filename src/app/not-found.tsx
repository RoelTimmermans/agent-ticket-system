import Link from "next/link";
import { AuthShell } from "@/components/AuthShell";

export default function NotFound() {
  return (
    <AuthShell>
      <h1>Niet gevonden</h1>
      <p>Deze pagina bestaat niet.</p>
      <Link href="/">Naar alle issues</Link>
    </AuthShell>
  );
}
