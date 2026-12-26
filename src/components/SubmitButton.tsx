"use client";

import { useFormStatus } from "react-dom";

/** Verzendknop die tijdens het verzoek uit staat en "Bezig…" toont, zodat een dubbele klik geen dubbel issue maakt. */
export function SubmitButton({ children, className = "btn btn-primary" }: { children: React.ReactNode; className?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={className} disabled={pending} aria-disabled={pending}>
      {pending ? "Bezig…" : children}
    </button>
  );
}
