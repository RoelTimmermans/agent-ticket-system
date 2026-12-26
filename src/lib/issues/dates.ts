// Opvolgdata zijn kalenderdagen (YYYY-MM-DD), geen tijdstippen. "Vandaag" is de dag in
// Amsterdam, niet die van de server (Vercel draait in UTC): om 00:30 Nederlandse tijd is het
// in UTC nog gisteren, en een opvolgdatum van vandaag zou dan te laat verschijnen.

const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" });
const DAY_LABEL = new Intl.DateTimeFormat("nl-NL", { dateStyle: "medium", timeZone: "UTC" });

/** Vandaag in Amsterdam als YYYY-MM-DD. */
export function todayInAmsterdam(now: Date = new Date()): string {
  return DAY.format(now);
}

/** Een echte kalenderdag in de vorm YYYY-MM-DD (geen 2026-02-30). */
export function isIsoDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Is de opvolgdatum voorbij (strikt vóór vandaag)? Vandaag zelf is "te doen", niet "verlopen". */
export function isOverdue(followUpOn: string | null, today: string): boolean {
  return followUpOn !== null && followUpOn < today;
}

/** Moet er vandaag of eerder gekeken worden? */
export function isDue(followUpOn: string | null, today: string): boolean {
  return followUpOn !== null && followUpOn <= today;
}

export function formatDay(day: string | null | undefined): string {
  return day && isIsoDay(day) ? DAY_LABEL.format(new Date(`${day}T00:00:00Z`)) : "–";
}
