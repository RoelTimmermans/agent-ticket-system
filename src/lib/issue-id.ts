/**
 * Issue-nummers: `TKT-<n>`, doorlopend en uniek. Het nummer is het blijvende
 * adres van een issue (branchnamen, PR-titels en docs verwijzen ernaar), dus
 * er is precies één canonieke schrijfwijze en één plek die haar leest.
 *
 * Ander voorvoegsel? Pas `PREFIX` hieronder aan en vervang `TKT-` in de
 * voorbeeldteksten en tests (zie README, "Eigen voorvoegsel").
 */

const PREFIX = "TKT";
const ISSUE_ID = new RegExp(`^${PREFIX}-(\\d+)$`, "i");

export function formatIssueId(n: number): string {
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new RangeError(`Ongeldig issuenummer: ${n}`);
  }
  return `${PREFIX}-${n}`;
}

/**
 * Leest `TKT-512` (ook `tkt-512`, zoals in branchnamen) naar `512`.
 * Geeft `null` voor alles wat geen issue-id is; een ongeldige id is een
 * antwoord, geen uitzondering, zodat een aanroeper "niet gevonden" kan tonen.
 */
export function parseIssueId(input: string): number | null {
  const match = ISSUE_ID.exec(input.trim());
  if (!match || match[1] === undefined) return null;
  const n = Number(match[1]);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}
