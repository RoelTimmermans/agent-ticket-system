import type { SupabaseClient } from "@supabase/supabase-js";
import { formatIssueId, parseIssueId } from "@/lib/issue-id";
import { OPEN_STATUSES, PRIORITY_LABEL, type IssueStatus } from "@/lib/issues/constants";
import { isIsoDay } from "@/lib/issues/dates";
import { epicProgress, getIssue, type IssueDetail } from "@/lib/issues/queries";
import type { RelationKind } from "@/lib/issues/relations";
import { COMMENT_MAX, TITLE_MAX, WAITING_ON_MAX, isUuid } from "@/lib/issues/validation";
import { SHA_PATTERN, shortSha, type ReleaseRepo, type ReleaseStatus } from "@/lib/releases/constants";
import { listReleases, type ReleaseView } from "@/lib/releases/queries";
import type { Database } from "@/lib/supabase/database.types";
import { applyPatch, type PatchOp } from "./patch";

// De MCP-tools als gewone functies: een Supabase-client met het token van de gebruiker
// erin (RLS bepaalt wat die mag) en gecontroleerde invoer. Ze geven een resultaat terug
// of gooien een ToolError met een melding voor de aanroeper; nooit stil.

export type TrackerClient = SupabaseClient<Database>;

/** Een fout voor de aanroeper. `code` gaat naar het log (nooit de melding: die kan inhoud bevatten). */
export class ToolError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = "ToolError";
  }
}

export interface ToolOutcome<T> {
  /** Het issue waar het om ging, voor het log. */
  issue: number | null;
  result: T;
}

export interface ToolContext {
  /** De origin van de app, voor links naar issues. */
  origin: string;
  /** Het account van het token: "me" bij assignee en het filter op eigenaar. */
  userId: string;
  /** Vandaag in Amsterdam (YYYY-MM-DD): "opvolgen vandaag". */
  today: string;
}

/** `TKT-12`, `tkt-12` of `12`. */
export function parseIssueRef(input: string): number {
  const trimmed = input.trim();
  const number = /^\d+$/.test(trimmed) ? Number(trimmed) : parseIssueId(trimmed);
  if (number === null || !Number.isSafeInteger(number) || number < 1) {
    throw new ToolError(`"${input.slice(0, 40)}" is geen issuenummer; gebruik bijvoorbeeld TKT-12.`, "invoer");
  }
  return number;
}

const notFound = (number: number) =>
  new ToolError(`${formatIssueId(number)} bestaat niet, of dit account mag het niet zien.`, "niet_gevonden");

function present(issue: IssueDetail, ctx: ToolContext) {
  return {
    id: formatIssueId(issue.number),
    url: `${ctx.origin}/issues/${issue.number}`,
    title: issue.title,
    status: issue.status,
    priority: issue.priority,
    priorityLabel: PRIORITY_LABEL[issue.priority] ?? String(issue.priority),
    labels: issue.labels.map((l) => l.name),
    createdBy: issue.creatorName,
    assignee: issue.assigneeName,
    waitingOn: issue.waitingOn,
    followUpOn: issue.followUpOn,
    parent: issue.parent
      ? { id: formatIssueId(issue.parent.number), title: issue.parent.title, status: issue.parent.status }
      : null,
    children: issue.children.map((c) => ({ id: formatIssueId(c.number), title: c.title, status: c.status })),
    progress: issue.children.length > 0 ? epicProgress(issue.children) : null,
    releases: issue.releases.map((r) => ({
      id: r.id,
      repo: r.repo,
      candidateSha: r.candidateSha,
      status: r.status,
      url: `${ctx.origin}/releases#release-${r.id}`,
    })),
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    completedAt: issue.completedAt,
    canceledAt: issue.canceledAt,
    description: issue.description,
    relations: issue.relations.map((r) => ({
      type: r.kind,
      issue: formatIssueId(r.other),
      title: r.otherTitle,
      status: r.otherStatus,
    })),
    comments: issue.comments.map((c) => ({
      id: c.id,
      author: c.authorName,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      body: c.body,
    })),
  };
}

export type PresentedIssue = ReturnType<typeof present>;

async function readIssue(db: TrackerClient, number: number): Promise<IssueDetail> {
  const issue = await getIssue(db, number);
  if (!issue) throw notFound(number);
  return issue;
}

// get_issue -------------------------------------------------------------------------

export async function getIssueTool(
  db: TrackerClient,
  input: { id: string },
  ctx: ToolContext,
): Promise<ToolOutcome<PresentedIssue>> {
  const number = parseIssueRef(input.id);
  return { issue: number, result: present(await readIssue(db, number), ctx) };
}

// list_labels -----------------------------------------------------------------------

export async function listLabelsTool(db: TrackerClient) {
  const { data, error } = await db.from("labels").select("name, color, description").order("name");
  if (error) throw databaseError("Labels ophalen", error);
  return { issue: null, result: { labels: data } };
}

// Leden ------------------------------------------------------------------------------

interface Member {
  user_id: string;
  display_name: string;
  email: string | null;
}

async function loadMembers(db: TrackerClient): Promise<Member[]> {
  const { data, error } = await db.from("members").select("user_id, display_name, email").order("display_name");
  if (error) throw databaseError("Leden ophalen", error);
  return data;
}

/** "me", een e-mailadres of een weergavenaam (hoofdletterongevoelig) naar een lid. */
function resolveMember(members: Member[], ref: string, ctx: ToolContext): Member {
  const wanted = ref.trim().toLowerCase();
  const found =
    wanted === "me"
      ? members.filter((m) => m.user_id === ctx.userId)
      : members.filter((m) => m.email?.toLowerCase() === wanted || m.display_name.trim().toLowerCase() === wanted);
  if (found.length === 1) return found[0]!;
  const names = members.map((m) => JSON.stringify(m.display_name)).join(", ");
  throw new ToolError(
    found.length === 0
      ? `Onbekend lid ${JSON.stringify(ref.slice(0, 80))}. Gebruik de naam of het e-mailadres van een lid (${names}), of "me".`
      : `${JSON.stringify(ref.slice(0, 80))} past op meerdere leden; gebruik het e-mailadres.`,
    "lid_onbekend",
  );
}

// list_issues -----------------------------------------------------------------------

export interface ListIssuesInput {
  status?: IssueStatus | "open";
  label?: string;
  priority?: number;
  query?: string;
  /** "me", "none" (niemand), of de naam of het e-mailadres van een lid. */
  assignee?: string;
  /** De sub-tickets van dit hoofdticket. */
  parent?: string;
  /** true: wachtende issues waarvan de opvolgdatum vandaag of eerder is. */
  follow_up_due?: boolean;
  limit?: number;
  cursor?: string;
}

interface Cursor {
  updatedAt: string;
  number: number;
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify([cursor.updatedAt, cursor.number])).toString("base64url");
}

export function decodeCursor(raw: string): Cursor {
  try {
    const value: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === "string" &&
      ISO_TIMESTAMP.test(value[0]) &&
      Number.isSafeInteger(value[1]) &&
      value[1] >= 1
    ) {
      return { updatedAt: value[0], number: value[1] };
    }
  } catch {
    // valt hieronder
  }
  throw new ToolError("De cursor is ongeldig; gebruik de nextCursor uit het vorige antwoord.", "invoer");
}

async function labelsByName(db: TrackerClient): Promise<Map<string, { id: string; name: string }>> {
  const { data, error } = await db.from("labels").select("id, name");
  if (error) throw databaseError("Labels ophalen", error);
  return new Map(data.map((l) => [l.name.toLowerCase(), l]));
}

function resolveLabels(byName: Map<string, { id: string; name: string }>, names: readonly string[]) {
  const unknown = names.filter((n) => !byName.has(n.trim().toLowerCase()));
  if (unknown.length > 0) {
    throw new ToolError(
      `Onbekende labels: ${unknown.map((n) => JSON.stringify(n)).join(", ")}. Gebruik list_labels voor de bestaande namen.`,
      "label_onbekend",
    );
  }
  return names.map((n) => byName.get(n.trim().toLowerCase())!);
}

export async function listIssuesTool(db: TrackerClient, input: ListIssuesInput, ctx: ToolContext) {
  const limit = input.limit ?? 50;
  const members = await loadMembers(db);
  const memberName = new Map(members.map((m) => [m.user_id, m.display_name]));
  const unassigned = input.assignee?.trim().toLowerCase() === "none";
  const assignee =
    input.assignee !== undefined && !unassigned ? resolveMember(members, input.assignee, ctx).user_id : undefined;
  const parent = input.parent === undefined ? undefined : parseIssueRef(input.parent);
  const statuses = input.status === "open" ? [...OPEN_STATUSES] : input.status ? [input.status] : undefined;
  const labelId = input.label ? resolveLabels(await labelsByName(db), [input.label])[0]!.id : undefined;
  const after = input.cursor ? decodeCursor(input.cursor) : undefined;
  const query = input.query?.trim() || undefined;

  const { data, error } = await db
    .rpc("search_issues_v2", {
      p_query: query,
      p_statuses: statuses,
      p_priority: input.priority,
      p_label_id: labelId,
      p_after_updated_at: after?.updatedAt,
      p_after_number: after?.number,
      p_limit: limit + 1,
      p_parent: parent,
      p_assignee: assignee,
      p_unassigned: unassigned || undefined,
      p_follow_up_due: input.follow_up_due ? ctx.today : undefined,
    })
    .select(
      "number, title, status, priority, updated_at, assignee_id, parent_number, waiting_on, follow_up_on, issue_labels(labels(name))",
    )
    .order("updated_at", { ascending: false })
    .order("number", { ascending: false });
  if (error) throw databaseError("Issues zoeken", error);

  const page = data.slice(0, limit);
  const last = page[page.length - 1];
  return {
    issue: null,
    result: {
      issues: page.map((row) => ({
        id: formatIssueId(row.number),
        title: row.title,
        status: row.status,
        priority: row.priority,
        labels: row.issue_labels.flatMap((link) => (link.labels ? [link.labels.name] : [])),
        assignee: row.assignee_id ? (memberName.get(row.assignee_id) ?? null) : null,
        parent: row.parent_number ? formatIssueId(row.parent_number) : null,
        waitingOn: row.waiting_on,
        followUpOn: row.follow_up_on,
        updatedAt: row.updated_at,
      })),
      nextCursor: data.length > limit && last ? encodeCursor({ updatedAt: last.updated_at, number: last.number }) : null,
    },
  };
}

// save_comment ----------------------------------------------------------------------

export async function saveCommentTool(db: TrackerClient, input: { issue: string; body: string }) {
  const number = parseIssueRef(input.issue);
  if (input.body.trim().length === 0) throw new ToolError("Een opmerking mag niet leeg zijn.", "invoer");
  if (input.body.length > COMMENT_MAX) {
    throw new ToolError(`Een opmerking mag hooguit ${COMMENT_MAX} tekens zijn.`, "invoer");
  }

  // De auteur komt uit het token (kolomstandaard auth.uid()); hij kan niet worden meegestuurd.
  const { data, error } = await db
    .from("comments")
    .insert({ issue_number: number, body: input.body })
    .select("id, created_at")
    .single();
  if (error) {
    if (error.code === "23503") throw notFound(number);
    throw databaseError("Opmerking plaatsen", error);
  }
  return { issue: number, result: { id: data.id, issue: formatIssueId(number), createdAt: data.created_at } };
}

// save_issue ------------------------------------------------------------------------

export interface RelationInput {
  type: RelationKind;
  issue: string;
}

export interface SaveIssueInput {
  id?: string;
  title?: string;
  description?: string;
  description_patch?: PatchOp[];
  status?: IssueStatus;
  priority?: number;
  /** Waarop gewacht wordt; hoort bij status waiting. */
  waiting_on?: string;
  /** Opvolgdatum (YYYY-MM-DD); hoort bij status waiting. */
  follow_up_on?: string;
  /** Hoofdticket; null of "" haalt het weg. */
  parent?: string | null;
  /** Eigenaar: naam of e-mailadres van een lid, of "me"; null of "" haalt hem weg. */
  assignee?: string | null;
  labels?: { set?: string[]; add?: string[]; remove?: string[] };
  relations?: { add?: RelationInput[]; remove?: RelationInput[] };
}

const MAX_ATTEMPTS = 3;

export async function saveIssueTool(
  db: TrackerClient,
  input: SaveIssueInput,
  ctx: ToolContext,
): Promise<ToolOutcome<{ issue: PresentedIssue | null; notes: string[] }>> {
  const number = input.id === undefined ? null : parseIssueRef(input.id);
  checkShape(input, number);

  const title = input.title?.trim();
  const labels = input.labels;
  const byName = labels ? await labelsByName(db) : null;
  const labelIds = (names?: string[]) => (names && byName ? resolveLabels(byName, names).map((l) => l.id) : undefined);
  const labelsSet = labelIds(labels?.set);
  const labelsAdd = labelIds(labels?.add);
  const labelsRemove = labelIds(labels?.remove);

  const relationsAdd = await resolveRelations(db, number, input.relations?.add);
  const relationsRemove = await resolveRelations(db, number, input.relations?.remove);

  const clearParent = input.parent === null || input.parent?.trim() === "";
  const parent = typeof input.parent === "string" && !clearParent ? await resolveParent(db, number, input.parent) : undefined;
  const clearAssignee = input.assignee === null || input.assignee?.trim() === "";
  const assignee =
    typeof input.assignee === "string" && !clearAssignee
      ? resolveMember(await loadMembers(db), input.assignee, ctx).user_id
      : undefined;

  for (let attempt = 1; ; attempt += 1) {
    const notes: string[] = [];
    let description = input.description;
    let expectedUpdatedAt: string | undefined;

    if (number !== null) {
      const current = await readIssue(db, number);
      notes.push(...labelNotes(current, labels), ...relationNotes(current, relationsAdd, relationsRemove));
      checkWaiting(input, current);
      if (current.status === "waiting" && input.status !== undefined && input.status !== "waiting") {
        notes.push("waiting_on en follow_up_on zijn geleegd: ze horen alleen bij status waiting.");
      }
      if (input.description_patch) {
        const patched = applyPatch(current.description, input.description_patch);
        if (!patched.ok) throw new ToolError(`${patched.error} Er is niets opgeslagen.`, "patch");
        description = patched.text;
        expectedUpdatedAt = current.updatedAt;
      }
    }

    if (number === null) checkWaiting(input, null);

    const { data, error } = await db.rpc("save_issue_v2", {
      p_number: number ?? undefined,
      p_title: title,
      p_description: description,
      p_status: input.status,
      p_priority: input.priority,
      p_expected_updated_at: expectedUpdatedAt,
      p_labels_set: labelsSet,
      p_labels_add: labelsAdd,
      p_labels_remove: labelsRemove,
      p_relations_add: relationsAdd?.map(({ type, number: issue }) => ({ kind: type, issue })),
      p_relations_remove: relationsRemove?.map(({ type, number: issue }) => ({ kind: type, issue })),
      p_waiting_on: input.waiting_on?.trim(),
      p_follow_up_on: input.follow_up_on,
      p_parent: parent,
      p_clear_parent: clearParent || undefined,
      p_assignee: assignee,
      p_clear_assignee: clearAssignee || undefined,
    });

    if (error?.code === "40001" && attempt < MAX_ATTEMPTS) continue;
    if (error) throw saveError(error, number);

    const saved = data;
    try {
      const issue = await getIssue(db, saved);
      if (!issue) throw new Error("niet teruggevonden");
      return { issue: saved, result: { issue: present(issue, ctx), notes } };
    } catch {
      notes.push(`Opgeslagen als ${formatIssueId(saved)}, maar teruglezen mislukte; gebruik get_issue.`);
      return { issue: saved, result: { issue: null, notes } };
    }
  }
}

/**
 * Status waiting vraagt waiting_on én follow_up_on (uit de aanroep, of al aanwezig bij een issue
 * dat al wacht); die twee horen alleen bij waiting. De database dwingt dat ook af (de
 * constraint issues_waiting_fields en de trigger die ze leegmaakt), maar hier krijgt de
 * aanroeper de reden in plaats van een databasecode.
 */
function checkWaiting(input: SaveIssueInput, current: IssueDetail | null) {
  const status = input.status ?? current?.status ?? "backlog";
  const given = input.waiting_on !== undefined || input.follow_up_on !== undefined;
  if (status !== "waiting") {
    if (given) {
      throw new ToolError(
        `waiting_on en follow_up_on horen bij status waiting; deze status wordt ${status}. Zet de status op waiting of laat ze weg.`,
        "wachten",
      );
    }
    return;
  }
  const waitingOn = input.waiting_on ?? (current?.status === "waiting" ? current.waitingOn : null);
  const followUpOn = input.follow_up_on ?? (current?.status === "waiting" ? current.followUpOn : null);
  if (!waitingOn || !followUpOn) {
    throw new ToolError(
      "Status waiting vraagt waiting_on (waarop gewacht wordt) en follow_up_on (opvolgdatum, YYYY-MM-DD). Er is niets opgeslagen.",
      "wachten",
    );
  }
}

async function resolveParent(db: TrackerClient, self: number | null, ref: string): Promise<number> {
  const parent = parseIssueRef(ref);
  if (self !== null && parent === self) {
    throw new ToolError(`${formatIssueId(self)} kan niet zijn eigen hoofdticket zijn.`, "invoer");
  }
  const { data, error } = await db.from("issues").select("number").eq("number", parent).maybeSingle();
  if (error) throw databaseError("Hoofdticket ophalen", error);
  if (!data) throw notFound(parent);
  return parent;
}

function checkShape(input: SaveIssueInput, number: number | null) {
  if (input.waiting_on !== undefined && (input.waiting_on.trim().length === 0 || input.waiting_on.trim().length > WAITING_ON_MAX)) {
    throw new ToolError(`waiting_on is verplicht bij waiting en hooguit ${WAITING_ON_MAX} tekens.`, "invoer");
  }
  if (input.follow_up_on !== undefined && !isIsoDay(input.follow_up_on)) {
    throw new ToolError("follow_up_on is een datum in de vorm YYYY-MM-DD, bijvoorbeeld 2026-10-20.", "invoer");
  }
  if (input.title !== undefined && (input.title.trim().length === 0 || input.title.trim().length > TITLE_MAX)) {
    throw new ToolError(`Een titel is verplicht en hooguit ${TITLE_MAX} tekens.`, "invoer");
  }
  if (input.description !== undefined && input.description_patch !== undefined) {
    throw new ToolError("Gebruik description (vervangen) of description_patch, niet allebei.", "invoer");
  }
  if (input.labels?.set && (input.labels.add || input.labels.remove)) {
    throw new ToolError("Gebruik labels.set (vervangen) of labels.add/remove, niet allebei.", "invoer");
  }
  if (number === null) {
    if (input.title === undefined) throw new ToolError("Een nieuw issue heeft een titel nodig.", "invoer");
    if (input.description_patch) {
      throw new ToolError("description_patch werkt alleen op een bestaand issue; gebruik description.", "invoer");
    }
    if (input.labels?.remove || input.relations?.remove) {
      throw new ToolError("Een nieuw issue heeft nog niets om weg te halen.", "invoer");
    }
    return;
  }
  const changes = [
    input.title,
    input.description,
    input.description_patch,
    input.status,
    input.priority,
    input.waiting_on,
    input.follow_up_on,
    input.parent,
    input.assignee,
    input.labels?.set,
    input.labels?.add,
    input.labels?.remove,
    input.relations?.add,
    input.relations?.remove,
  ];
  if (changes.every((c) => c === undefined)) {
    throw new ToolError(`Geen wijziging opgegeven voor ${formatIssueId(number)}.`, "invoer");
  }
}

interface ResolvedRelation {
  type: RelationKind;
  number: number;
}

async function resolveRelations(
  db: TrackerClient,
  self: number | null,
  relations: RelationInput[] | undefined,
): Promise<ResolvedRelation[] | undefined> {
  if (!relations) return undefined;
  const resolved = relations.map((r) => ({ type: r.type, number: parseIssueRef(r.issue) }));
  if (self !== null && resolved.some((r) => r.number === self)) {
    throw new ToolError(`${formatIssueId(self)} kan geen relatie met zichzelf hebben.`, "invoer");
  }
  const wanted = [...new Set(resolved.map((r) => r.number))];
  if (wanted.length === 0) return resolved;

  const { data, error } = await db.from("issues").select("number").in("number", wanted);
  if (error) throw databaseError("Gekoppelde issues ophalen", error);
  const present = new Set(data.map((row) => row.number));
  const missing = wanted.filter((n) => !present.has(n));
  if (missing.length > 0) {
    throw new ToolError(
      `Bestaat niet (of niet zichtbaar): ${missing.map(formatIssueId).join(", ")}. Er is niets opgeslagen.`,
      "relatie_onbekend",
    );
  }
  return resolved;
}

function labelNotes(current: IssueDetail, labels: SaveIssueInput["labels"]): string[] {
  const have = new Set(current.labels.map((l) => l.name.toLowerCase()));
  return [
    ...(labels?.add ?? []).filter((n) => have.has(n.trim().toLowerCase())).map((n) => `Label "${n}" stond er al op.`),
    ...(labels?.remove ?? []).filter((n) => !have.has(n.trim().toLowerCase())).map((n) => `Label "${n}" stond er niet op.`),
  ];
}

function relationNotes(
  current: IssueDetail,
  add: ResolvedRelation[] | undefined,
  remove: ResolvedRelation[] | undefined,
): string[] {
  const has = (r: ResolvedRelation) => current.relations.some((c) => c.kind === r.type && c.other === r.number);
  const label = (r: ResolvedRelation) => `${r.type} ${formatIssueId(r.number)}`;
  return [
    ...(add ?? []).filter(has).map((r) => `Relatie "${label(r)}" bestond al.`),
    ...(remove ?? []).filter((r) => !has(r)).map((r) => `Relatie "${label(r)}" bestond niet.`),
  ];
}

// Fouten ----------------------------------------------------------------------------

interface DbError {
  code?: string;
  message: string;
}

/** Leesfout: geen databasetekst naar buiten, wel de code naar het log. */
function databaseError(what: string, error: DbError): ToolError {
  if (!error.code) return new ToolError(`${what} mislukt: de database antwoordde niet. Probeer het opnieuw.`, "db_geen_antwoord");
  return new ToolError(`${what} mislukt (databasefout ${error.code}).`, `db_${error.code}`);
}

function saveError(error: DbError, number: number | null): ToolError {
  const nothing = "Er is niets opgeslagen.";
  switch (error.code) {
    case "P0002":
      if (number !== null) return notFound(number);
      break;
    case "40001":
      return new ToolError(`Het issue werd steeds tegelijk door iemand anders gewijzigd. ${nothing} Probeer het opnieuw.`, "conflict");
    case "23503":
      return new ToolError(`Een gekoppeld issue, label, hoofdticket of lid bestaat niet (meer). ${nothing}`, "db_23503");
    case "23514":
      return new ToolError(
        `Een waarde past niet (te lang, leeg, een relatie met zichzelf, of waiting zonder waiting_on en follow_up_on). ${nothing}`,
        "db_23514",
      );
    case "22023":
      // Eigen meldingen van public.save_issue, zonder inhoud.
      return new ToolError(`${error.message}. ${nothing}`, "db_22023");
    case "42501":
      return new ToolError(`Dit account mag dit niet wijzigen. ${nothing}`, "db_42501");
    case undefined:
    case "":
      return new ToolError(
        "De database antwoordde niet; het is onbekend of de wijziging is opgeslagen. Controleer met get_issue.",
        "db_geen_antwoord",
      );
  }
  return new ToolError(`Opslaan mislukt (databasefout ${error.code}). ${nothing}`, `db_${error.code}`);
}

// Releases ------------------------------------------------------------------

function presentRelease(release: ReleaseView, ctx: ToolContext) {
  return {
    id: release.id,
    url: `${ctx.origin}/releases#release-${release.id}`,
    repo: release.repo,
    candidateSha: release.candidateSha,
    shortSha: shortSha(release.candidateSha),
    status: release.status,
    gate: release.gate,
    liveSha: release.liveSha,
    notes: release.notes,
    createdBy: release.createdByName,
    createdAt: release.createdAt,
    updatedAt: release.updatedAt,
    promotedAt: release.promotedAt,
    verifiedAt: release.verifiedAt,
    issues: release.issues.map((i) => ({ id: formatIssueId(i.number), title: i.title, status: i.status })),
  };
}

export type PresentedRelease = ReturnType<typeof presentRelease>;

export interface ListReleasesInput {
  status?: ReleaseStatus;
  repo?: ReleaseRepo;
  /** Alleen releases waar dit ticket in zit. */
  issue?: string;
}

export async function listReleasesTool(db: TrackerClient, input: ListReleasesInput, ctx: ToolContext) {
  const releases = await readReleases(db, {
    status: input.status,
    repo: input.repo,
    issue: input.issue === undefined ? undefined : parseIssueRef(input.issue),
  });
  return { issue: null, result: { releases: releases.map((r) => presentRelease(r, ctx)) } };
}

async function readReleases(db: TrackerClient, filter: Parameters<typeof listReleases>[1] = {}): Promise<ReleaseView[]> {
  try {
    return await listReleases(db, filter);
  } catch {
    // De querylaag logt de details; de aanroeper krijgt een nette melding.
    throw new ToolError("Releases ophalen mislukt: de database antwoordde niet goed. Probeer het opnieuw.", "db_releases");
  }
}

/** Een release op id (uuid) of op kandidaat-SHA (vanaf 7 tekens, eventueel met repo). */
async function findRelease(
  db: TrackerClient,
  input: { id?: string; sha?: string; repo?: ReleaseRepo },
): Promise<ReleaseView> {
  if (input.id === undefined && input.sha === undefined) {
    throw new ToolError("Geef een release op met id of met sha (en eventueel repo).", "invoer");
  }
  const all = await readReleases(db);
  let found: ReleaseView[];
  if (input.id !== undefined) {
    if (!isUuid(input.id)) throw new ToolError("id is het uuid van een release, zoals list_releases het geeft.", "invoer");
    found = all.filter((r) => r.id === input.id);
  } else {
    const sha = input.sha!.trim().toLowerCase();
    if (!/^[0-9a-f]{7,40}$/.test(sha)) {
      throw new ToolError("sha is de kandidaat-SHA of een begin ervan, minstens 7 hexadecimale tekens.", "invoer");
    }
    found = all.filter((r) => r.candidateSha.startsWith(sha) && (input.repo === undefined || r.repo === input.repo));
    if (found.length > 1) {
      throw new ToolError(`"${sha}" past op ${found.length} releases (${found.map((r) => r.repo).join(", ")}); geef repo of meer tekens.`, "invoer");
    }
  }
  if (found.length === 0) {
    throw new ToolError("Die release bestaat niet, of dit account mag hem niet zien.", "niet_gevonden");
  }
  return found[0]!;
}

export async function getReleaseTool(
  db: TrackerClient,
  input: { id?: string; sha?: string; repo?: ReleaseRepo },
  ctx: ToolContext,
) {
  return { issue: null, result: presentRelease(await findRelease(db, input), ctx) };
}

export interface SaveReleaseInput {
  id?: string;
  repo?: ReleaseRepo;
  /** De volledige kandidaat-SHA (40 tekens); bij een bestaande release alleen om hem te vinden. */
  candidate_sha?: string;
  status?: ReleaseStatus;
  gate?: string;
  live_sha?: string;
  notes?: string;
  issues?: { set?: string[]; add?: string[]; remove?: string[] };
  /** Bevestiging: zet de nog niet afgeronde tickets van een geverifieerde release op done. */
  close_issues?: boolean;
}

export interface SaveReleaseResult {
  release: PresentedRelease | null;
  notes: string[];
  /** De tickets die close_issues op done zette. */
  closed?: string[];
  /** Het voorstel bij een geverifieerde release met nog niet afgeronde tickets; er is niets gewijzigd. */
  proposal?: { message: string; issues: string[] };
}

export async function saveReleaseTool(
  db: TrackerClient,
  input: SaveReleaseInput,
  ctx: ToolContext,
): Promise<ToolOutcome<SaveReleaseResult>> {
  const notes: string[] = [];
  const sha = input.candidate_sha?.trim().toLowerCase();
  if (sha !== undefined && !SHA_PATTERN.test(sha)) {
    throw new ToolError("candidate_sha is de volledige commit-SHA: 40 hexadecimale tekens.", "invoer");
  }
  const liveSha = input.live_sha?.trim().toLowerCase();
  if (liveSha !== undefined && !SHA_PATTERN.test(liveSha)) {
    throw new ToolError("live_sha is de volledige commit-SHA die live bleek: 40 hexadecimale tekens.", "invoer");
  }
  if (input.id !== undefined && !isUuid(input.id)) {
    throw new ToolError("id is het uuid van een release, zoals list_releases het geeft.", "invoer");
  }
  if (input.issues?.set && (input.issues.add || input.issues.remove)) {
    throw new ToolError("Gebruik issues.set (vervangen) of issues.add/remove, niet allebei.", "invoer");
  }

  // Bestaat de release al (op id, of op repo + kandidaat-SHA)? Dan wordt het een wijziging, zodat
  // dezelfde aanroep nog eens doen geen dubbele release en geen fout geeft.
  let existing: ReleaseView | undefined;
  if (input.id !== undefined) {
    existing = await findRelease(db, { id: input.id });
  } else {
    if (input.repo === undefined || sha === undefined) {
      throw new ToolError("Een nieuwe release heeft repo en candidate_sha nodig (of geef het id van een bestaande).", "invoer");
    }
    existing = (await readReleases(db, { repo: input.repo })).find((r) => r.candidateSha === sha);
    if (existing) notes.push("Deze kandidaat bestond al; de release is gewijzigd in plaats van opnieuw aangemaakt.");
  }
  if (existing && ((input.repo && input.repo !== existing.repo) || (sha && sha !== existing.candidateSha))) {
    throw new ToolError("repo en candidate_sha van een bestaande release zijn niet te wijzigen. Er is niets opgeslagen.", "invoer");
  }

  const status = input.status ?? existing?.status ?? "kandidaat";
  const gate = input.gate ?? existing?.gate ?? "";
  if (status === "wacht_op_gate" && gate.trim() === "") {
    throw new ToolError("Status wacht_op_gate vraagt een gate: waarop wacht de release? Er is niets opgeslagen.", "invoer");
  }
  if (input.close_issues && status !== "geverifieerd") {
    throw new ToolError(
      "close_issues kan alleen bij status geverifieerd: pas dan zijn de tickets live. Er is niets opgeslagen.",
      "invoer",
    );
  }

  const resolveIssues = async (refs: string[] | undefined) =>
    refs === undefined ? undefined : await existingIssueNumbers(db, refs.map(parseIssueRef));
  const issuesSet = await resolveIssues(input.issues?.set);
  const issuesAdd = await resolveIssues(input.issues?.add);
  const issuesRemove = await resolveIssues(input.issues?.remove);

  const { data: id, error } = await db.rpc("save_release", {
    p_id: existing?.id,
    p_repo: existing ? undefined : input.repo,
    p_candidate_sha: existing ? undefined : sha,
    p_status: input.status,
    p_gate: input.gate,
    p_live_sha: liveSha,
    p_notes: input.notes,
    p_issues_set: issuesSet,
    p_issues_add: issuesAdd,
    p_issues_remove: issuesRemove,
  });
  if (error) throw releaseError(error);

  let closed: string[] | undefined;
  if (input.close_issues) {
    const { data, error: closeError } = await db.rpc("close_release_issues", { p_release_id: id });
    if (closeError) {
      throw new ToolError(
        `De release is opgeslagen, maar de tickets op done zetten mislukte (databasefout ${closeError.code || "onbekend"}). Probeer save_release nog eens met close_issues.`,
        `db_${closeError.code || "geen_antwoord"}`,
      );
    }
    closed = data.map(formatIssueId);
  }

  const saved = await readReleases(db).then((all) => all.find((r) => r.id === id));
  if (!saved) {
    notes.push(`Opgeslagen als release ${id}, maar teruglezen mislukte; gebruik get_release.`);
    return { issue: null, result: { release: null, notes, closed } };
  }

  // Het voorstel bij geverifieerd: nooit automatisch, alleen op uitdrukkelijk verzoek (close_issues).
  const open = saved.issues.filter((i) => i.status !== "done" && i.status !== "canceled");
  const proposal =
    saved.status === "geverifieerd" && open.length > 0
      ? {
          message: `${open.length} ${open.length === 1 ? "ticket staat" : "tickets staan"} nog niet op done: ${open.map((i) => formatIssueId(i.number)).join(", ")}. Dit is een voorstel; er is niets gewijzigd. Bevestig met save_release {"id": "${saved.id}", "close_issues": true}, of op de releasepagina.`,
          issues: open.map((i) => formatIssueId(i.number)),
        }
      : undefined;

  return { issue: null, result: { release: presentRelease(saved, ctx), notes, closed, proposal } };
}

async function existingIssueNumbers(db: TrackerClient, wanted: number[]): Promise<number[]> {
  const unique = [...new Set(wanted)];
  if (unique.length === 0) return unique;
  const { data, error } = await db.from("issues").select("number").in("number", unique);
  if (error) throw databaseError("Gekoppelde issues ophalen", error);
  const present = new Set(data.map((row) => row.number));
  const missing = unique.filter((n) => !present.has(n));
  if (missing.length > 0) {
    throw new ToolError(
      `Bestaat niet (of niet zichtbaar): ${missing.map(formatIssueId).join(", ")}. Er is niets opgeslagen.`,
      "relatie_onbekend",
    );
  }
  return unique;
}

function releaseError(error: DbError): ToolError {
  const nothing = "Er is niets opgeslagen.";
  switch (error.code) {
    case "P0002":
      return new ToolError("Die release bestaat niet, of dit account mag hem niet zien.", "niet_gevonden");
    case "40001":
      return new ToolError(`De release is intussen gewijzigd. ${nothing} Probeer het opnieuw.`, "conflict");
    case "23505":
      return new ToolError(`Deze kandidaat bestaat al voor deze repo. ${nothing}`, "db_23505");
    case "23503":
      return new ToolError(`Een gekoppeld ticket bestaat niet (meer). ${nothing}`, "db_23503");
    case "23514":
      return new ToolError(
        `Een waarde past niet (SHA's zijn 40 hexadecimale tekens, repo is een naam van 1 tot 100 tekens (letters, cijfers, . - _), wacht_op_gate vraagt een gate). ${nothing}`,
        "db_23514",
      );
    case "22023":
      return new ToolError(`${error.message}. ${nothing}`, "db_22023");
    case "42501":
      return new ToolError(`Dit account mag dit niet wijzigen. ${nothing}`, "db_42501");
    case undefined:
    case "":
      return new ToolError(
        "De database antwoordde niet; het is onbekend of de wijziging is opgeslagen. Controleer met get_release.",
        "db_geen_antwoord",
      );
  }
  return new ToolError(`Opslaan mislukt (databasefout ${error.code}). ${nothing}`, `db_${error.code}`);
}
