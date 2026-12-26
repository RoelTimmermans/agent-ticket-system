import { isUuid } from "@/lib/issues/validation";
import { RELEASE_STATUSES, type ReleaseStatus } from "./constants";

// Invoer van de formulieren op de releasepagina. De foutcodes zijn die van de issueformulieren
// (`FormError` in lib/issues/validation.ts), zodat één foutmelding-bron blijft bestaan.

const text = (form: FormData, key: string) => {
  const value = form.get(key);
  return typeof value === "string" ? value : "";
};

export type ReleaseParsed<T> = { ok: true; value: T } | { ok: false; error: "release" | "status" };

export function parseReleaseId(form: FormData): ReleaseParsed<string> {
  const id = text(form, "release");
  return isUuid(id) ? { ok: true, value: id } : { ok: false, error: "release" };
}

export function parseReleaseStatusForm(form: FormData): ReleaseParsed<{ id: string; status: ReleaseStatus }> {
  const id = parseReleaseId(form);
  if (!id.ok) return id;
  const status = text(form, "status");
  if (!(RELEASE_STATUSES as readonly string[]).includes(status)) return { ok: false, error: "status" };
  return { ok: true, value: { id: id.value, status: status as ReleaseStatus } };
}
