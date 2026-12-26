/** Korte codes in de URL van /instellingen; de tekst staat hier, nooit tekst van Supabase. */
export type SettingsNotice = "ingetrokken" | "onbekend" | "opslaan";

export const SETTINGS_NOTICES: Record<SettingsNotice, { text: string; error: boolean }> = {
  ingetrokken: {
    text: "De koppeling is ingetrokken. De toegang is meteen dicht; opnieuw koppelen kan vanuit Claude.",
    error: false,
  },
  onbekend: { text: "Deze koppeling bestaat niet (meer). De lijst hieronder is bijgewerkt.", error: true },
  opslaan: { text: "Intrekken is niet gelukt. Probeer het opnieuw.", error: true },
};

export const isSettingsNotice = (value: unknown): value is SettingsNotice =>
  typeof value === "string" && Object.hasOwn(SETTINGS_NOTICES, value);
