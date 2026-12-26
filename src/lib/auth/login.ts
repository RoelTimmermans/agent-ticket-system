/**
 * Foutcodes van de inlogpagina (`/login?fout=…`) en de vertaling van een Auth-fout
 * ernaartoe. Puur, zodat het onderscheid tussen "afgekeurd" en "niet bereikbaar" te
 * testen is: een Auth-server die niet antwoordt mag nooit lezen als "wachtwoord onjuist".
 */

export type LoginError = "invullen" | "ongeldig" | "teveel" | "tijdelijk";

export const LOGIN_ERRORS: Record<LoginError, string> = {
  invullen: "Vul je e-mailadres en wachtwoord in.",
  // Bewust één tekst voor "onbekend account" en "fout wachtwoord": geen account-enumeratie.
  ongeldig: "Inloggen is niet gelukt. Controleer je e-mailadres en wachtwoord.",
  teveel: "Te veel pogingen. Wacht even en probeer het dan opnieuw.",
  tijdelijk: "De inlogdienst reageert niet. Probeer het over een minuut opnieuw.",
};

export const isLoginError = (value: unknown): value is LoginError =>
  typeof value === "string" && Object.hasOwn(LOGIN_ERRORS, value);

export const EMAIL_MAX = 320;
export const PASSWORD_MAX = 1024;

export function parseCredentials(
  email: unknown,
  password: unknown,
): { ok: true; email: string; password: string } | { ok: false; error: "invullen" | "ongeldig" } {
  if (typeof email !== "string" || typeof password !== "string") return { ok: false, error: "invullen" };
  const trimmed = email.trim();
  if (trimmed === "" || password === "") return { ok: false, error: "invullen" };
  if (trimmed.length > EMAIL_MAX || password.length > PASSWORD_MAX) return { ok: false, error: "ongeldig" };
  return { ok: true, email: trimmed, password };
}

/**
 * Wat een falende Auth-aanroep (inloggen of een TOTP-code controleren) betekent voor
 * de gebruiker: afgekeurd, te vaak geprobeerd, of de dienst die niet antwoordt.
 */
export function classifyAuthError(error: { status?: number | undefined }): "afgekeurd" | "teveel" | "tijdelijk" {
  const status = error.status;
  if (status === 429) return "teveel";
  // 4xx (behalve 429): de server heeft de combinatie of code geweigerd.
  if (typeof status === "number" && status >= 400 && status < 500) return "afgekeurd";
  // Geen status (netwerkfout, time-out) of 5xx: de dienst is het probleem, niet de invoer.
  return "tijdelijk";
}
