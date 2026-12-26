import { parseIssueId } from "@/lib/issue-id";
import { STATUSES, type IssueStatus } from "./constants";
import { isIsoDay } from "./dates";
import { RELATION_KINDS, type RelationKind } from "./relations";

// Invoer van formulieren, gecontroleerd vóór er iets naar de database gaat. De database
// heeft dezelfde grenzen als check-constraints (supabase/migrations); hier staan ze
// ook, zodat een gebruiker een duidelijke melding krijgt in plaats van een databasefout.

export const TITLE_MAX = 500;
export const DESCRIPTION_MAX = 500_000;
export const COMMENT_MAX = 100_000;
export const WAITING_ON_MAX = 200;

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: FormError };

/** Korte codes in de URL (`?fout=titel`); de tekst staat in FORM_ERRORS. Nooit databasetekst. */
export type FormError =
  | "titel"
  | "beschrijving"
  | "status"
  | "prioriteit"
  | "label"
  | "opmerking"
  | "relatie"
  | "zelf"
  | "dubbel"
  | "wacht"
  | "datum"
  | "eigenaar"
  | "parent"
  | "cyclus"
  | "release"
  | "opslaan";

export const FORM_ERRORS: Record<FormError, string> = {
  titel: `De titel is verplicht en mag niet langer zijn dan ${TITLE_MAX} tekens.`,
  beschrijving: `De beschrijving is te lang (maximaal ${DESCRIPTION_MAX} tekens).`,
  status: "Kies een geldige status.",
  prioriteit: "Kies een prioriteit van 0 tot en met 4.",
  label: "Een van de gekozen labels bestaat niet.",
  opmerking: `Een opmerking is verplicht en mag niet langer zijn dan ${COMMENT_MAX} tekens.`,
  relatie: "Geef een bestaand issuenummer op, bijvoorbeeld TKT-12 of 12.",
  zelf: "Een issue kan niet aan zichzelf gekoppeld worden.",
  dubbel: "Deze koppeling bestaat al.",
  wacht: `Status Wacht vraagt waarop er gewacht wordt (hooguit ${WAITING_ON_MAX} tekens) en een opvolgdatum.`,
  datum: "Geef een geldige opvolgdatum op (jjjj-mm-dd).",
  eigenaar: "Kies een lid van het team, of niemand.",
  parent: "Geef een bestaand issuenummer op als hoofdticket, bijvoorbeeld TKT-12, of laat het leeg.",
  cyclus: "Een issue kan niet onder zichzelf of onder een eigen sub-ticket hangen.",
  release: "Die release bestaat niet (meer), of is niet geverifieerd.",
  opslaan: "Opslaan is niet gelukt. Probeer het opnieuw.",
};

export const isFormError = (value: unknown): value is FormError =>
  typeof value === "string" && Object.hasOwn(FORM_ERRORS, value);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: string) => UUID.test(value);

const text = (form: FormData, key: string) => {
  const value = form.get(key);
  return typeof value === "string" ? value : "";
};

export interface IssueInput {
  title: string;
  description: string;
  status: IssueStatus;
  priority: number;
  /** Alleen bij status waiting; anders null (de database maakt ze dan ook leeg). */
  waiting_on: string | null;
  follow_up_on: string | null;
  labelIds: string[];
}

export interface WaitingFields {
  waiting_on: string;
  follow_up_on: string;
}

/** waiting_on en follow_up_on uit een formulier; beide zijn verplicht bij status waiting. */
export function parseWaitingFields(form: FormData): Parsed<WaitingFields> {
  const waitingOn = text(form, "waiting_on").trim();
  if (waitingOn.length < 1 || waitingOn.length > WAITING_ON_MAX) return { ok: false, error: "wacht" };
  const followUpOn = text(form, "follow_up_on").trim();
  if (followUpOn === "") return { ok: false, error: "wacht" };
  if (!isIsoDay(followUpOn)) return { ok: false, error: "datum" };
  return { ok: true, value: { waiting_on: waitingOn, follow_up_on: followUpOn } };
}

export function parseIssueForm(form: FormData): Parsed<IssueInput> {
  const title = text(form, "title").trim();
  if (title.length < 1 || title.length > TITLE_MAX) return { ok: false, error: "titel" };

  // Windows-regeleinden van een browser-textarea worden \n, zodat niets onnodig verschilt.
  const description = text(form, "description").replace(/\r\n/g, "\n");
  if (description.length > DESCRIPTION_MAX) return { ok: false, error: "beschrijving" };

  const status = text(form, "status");
  if (!(STATUSES as readonly string[]).includes(status)) return { ok: false, error: "status" };

  const priorityRaw = text(form, "priority");
  const priority = Number(priorityRaw);
  if (!/^[0-4]$/.test(priorityRaw) || !Number.isInteger(priority)) return { ok: false, error: "prioriteit" };

  const labelIds = [...new Set(form.getAll("label").filter((v): v is string => typeof v === "string"))];
  if (!labelIds.every(isUuid)) return { ok: false, error: "label" };

  // Wachten stel je op de detailpagina in; het formulier bewaart het alleen als het al zo staat.
  let waiting: WaitingFields | null = null;
  if (status === "waiting") {
    const parsedWaiting = parseWaitingFields(form);
    if (!parsedWaiting.ok) return parsedWaiting;
    waiting = parsedWaiting.value;
  }

  return {
    ok: true,
    value: {
      title,
      description,
      status: status as IssueStatus,
      priority,
      waiting_on: waiting?.waiting_on ?? null,
      follow_up_on: waiting?.follow_up_on ?? null,
      labelIds,
    },
  };
}

export interface StatusChange {
  status: IssueStatus;
  /** Alleen bij waiting; anders null. */
  waiting_on: string | null;
  follow_up_on: string | null;
}

export function parseStatusForm(form: FormData): Parsed<StatusChange> {
  const status = text(form, "status");
  if (!(STATUSES as readonly string[]).includes(status)) return { ok: false, error: "status" };
  if (status !== "waiting") return { ok: true, value: { status: status as IssueStatus, waiting_on: null, follow_up_on: null } };
  const waiting = parseWaitingFields(form);
  if (!waiting.ok) return waiting;
  return { ok: true, value: { status: "waiting", ...waiting.value } };
}

/** De eigenaar: leeg = niemand, anders het user_id van een lid (de database controleert of het een lid is). */
export function parseAssigneeForm(form: FormData): Parsed<string | null> {
  const value = text(form, "assignee").trim();
  if (value === "") return { ok: true, value: null };
  return isUuid(value) ? { ok: true, value } : { ok: false, error: "eigenaar" };
}

/** Het hoofdticket: leeg = geen, anders TKT-12 of 12 (niet het issue zelf). */
export function parseParentForm(form: FormData, current: number): Parsed<number | null> {
  const raw = text(form, "parent").trim();
  if (raw === "") return { ok: true, value: null };
  const parent = parseIssueRef(raw);
  if (parent === null) return { ok: false, error: "parent" };
  if (parent === current) return { ok: false, error: "cyclus" };
  return { ok: true, value: parent };
}

export function parsePriorityForm(form: FormData): Parsed<number> {
  const raw = text(form, "priority");
  return /^[0-4]$/.test(raw) ? { ok: true, value: Number(raw) } : { ok: false, error: "prioriteit" };
}

export function parseLabelsForm(form: FormData): Parsed<string[]> {
  const labelIds = [...new Set(form.getAll("label").filter((v): v is string => typeof v === "string"))];
  return labelIds.every(isUuid) ? { ok: true, value: labelIds } : { ok: false, error: "label" };
}

export function parseCommentForm(form: FormData): Parsed<string> {
  const body = text(form, "body").replace(/\r\n/g, "\n");
  if (body.trim() === "" || body.length > COMMENT_MAX) return { ok: false, error: "opmerking" };
  return { ok: true, value: body };
}

/** `TKT-12` of `12`; alleen een positief geheel getal. */
export function parseIssueRef(raw: string): number | null {
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    return Number.isSafeInteger(n) && n >= 1 ? n : null;
  }
  return parseIssueId(trimmed);
}

/** Het nummer uit een URL-segment: alleen cijfers, geen "TKT-" en geen voorloopnullen-trucs. */
export function parseIssueParam(raw: string): number | null {
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

export interface RelationInput {
  kind: RelationKind;
  other: number;
}

export function parseRelationForm(form: FormData, current: number): Parsed<RelationInput> {
  const kind = text(form, "kind");
  if (!(RELATION_KINDS as readonly string[]).includes(kind)) return { ok: false, error: "relatie" };
  const other = parseIssueRef(text(form, "other"));
  if (other === null) return { ok: false, error: "relatie" };
  if (other === current) return { ok: false, error: "zelf" };
  return { ok: true, value: { kind: kind as RelationKind, other } };
}
