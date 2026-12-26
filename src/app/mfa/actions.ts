"use server";

import { redirect } from "next/navigation";
import { safeNext } from "@/lib/auth/access";
import { classifyAuthError } from "@/lib/auth/login";
import { parseTotpCode, qrSource, type MfaError } from "@/lib/auth/mfa";
import { requireUser } from "@/lib/auth/session";

export type EnrollState =
  | { step: "idle" }
  | { step: "scan"; qr: string | null; secret: string }
  | { step: "error"; error: MfaError };

export type VerifyState = { error?: MfaError };

const nextOf = (formData: FormData) => {
  const raw = formData.get("next");
  return safeNext(typeof raw === "string" ? raw : null);
};

/**
 * Begint het koppelen van een authenticator-app. Alleen voor wie nog géén gekoppelde
 * TOTP-factor heeft: wie die wel heeft kan niet ongemerkt een tweede toevoegen (dat zou
 * MFA omzeilen voor wie het wachtwoord kent). Een factor kwijt? Dan haalt een beheerder
 * hem weg in het Supabase-dashboard (zie README).
 */
export async function startEnrollment(): Promise<EnrollState> {
  const { supabase, aal } = await requireUser();
  if (aal === "aal2") redirect("/");

  const { data: factors, error } = await supabase.auth.mfa.listFactors();
  if (error) {
    console.error("[mfa] factoren ophalen mislukt", { status: error.status, code: error.code });
    return { step: "error", error: "tijdelijk" };
  }
  if (factors.totp.length > 0) return { step: "error", error: "gekoppeld" };

  // Een eerdere, nooit afgeronde poging blijft als ongeverifieerde factor staan en
  // blokkeert een nieuwe met dezelfde naam. Opruimen mag: er is niets mee beveiligd.
  for (const factor of factors.all) {
    if (factor.factor_type === "totp" && factor.status === "unverified") {
      await supabase.auth.mfa.unenroll({ factorId: factor.id });
    }
  }

  const { data, error: enrollError } = await supabase.auth.mfa.enroll({
    factorType: "totp",
    friendlyName: "Authenticator",
    issuer: "Tracker",
  });
  if (enrollError) {
    console.error("[mfa] koppelen starten mislukt", { status: enrollError.status, code: enrollError.code });
    return { step: "error", error: "opnieuw" };
  }

  // De factor staat op dit punt al bij Supabase: de koppeling is geslaagd. Een QR-code die we
  // niet herkennen mag die niet alsnog laten mislukken; de sleutel hieronder is genoeg om
  // handmatig in te voeren (en de enige ingang die niet van de vorm van een SVG afhangt).
  const qr = qrSource(data.totp.qr_code);
  if (!qr) {
    // Alleen de vorm, nooit de inhoud: de eerste tekens van een SVG zijn de kop (`<?xml`,
    // commentaar, `<svg width=..`), vóór enig blok van de code zelf.
    const raw = typeof data.totp.qr_code === "string" ? data.totp.qr_code : "";
    // Zonder de `data:...,`-prefix van supabase-js: die zegt niets, het document erachter wel.
    const document = raw.startsWith("data:") ? raw.slice(raw.indexOf(",") + 1) : raw;
    console.error("[mfa] QR-code niet herkend, sleutel wordt getoond", {
      length: raw.length,
      head: JSON.stringify(document.slice(0, 40)),
    });
  }
  // Het geheim en de QR-code gaan alleen terug naar deze ene browser; nooit loggen.
  return { step: "scan", qr, secret: data.totp.secret };
}

/**
 * Controleert een TOTP-code, zowel bij het koppelen (de nog ongeverifieerde factor) als
 * bij elke volgende inlog (de gekoppelde factor). Bij succes is de sessie aal2.
 */
export async function verifyCode(_state: VerifyState, formData: FormData): Promise<VerifyState> {
  const { supabase } = await requireUser();
  const next = nextOf(formData);

  const code = parseTotpCode(formData.get("code"));
  if (!code) return { error: "code" };

  const { data: factors, error } = await supabase.auth.mfa.listFactors();
  if (error) {
    console.error("[mfa] factoren ophalen mislukt", { status: error.status, code: error.code });
    return { error: "tijdelijk" };
  }

  // De factor komt van de server, niet uit het formulier: er is geen id om te vervalsen.
  const factor =
    factors.totp[0] ?? factors.all.find((f) => f.factor_type === "totp" && f.status === "unverified");
  if (!factor) redirect("/mfa");

  const { error: verifyError } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
  if (verifyError) {
    console.error("[mfa] code controleren mislukt", { status: verifyError.status, code: verifyError.code });
    const kind = classifyAuthError(verifyError);
    return { error: kind === "afgekeurd" ? "code" : kind };
  }

  redirect(next);
}
