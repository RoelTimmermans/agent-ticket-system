import type { ReleaseStatus } from "@/lib/releases/constants";
import type { ServerSupabase } from "@/lib/supabase/server";
import { FINISHED_STATUSES, type IssueStatus, type RelationType } from "./constants";
import { todayInAmsterdam } from "./dates";
import { pageRange, statusesFor, UNASSIGNED, type ListFilters } from "./filters";
import { describeRelation, type RelationKind } from "./relations";

// Alle queries lopen met de sessie van de gebruiker, dus RLS bepaalt wat terugkomt.
// Een databasefout wordt hier een gewone Error (het foutscherm toont geen details).

function fail(what: string, error: { code?: string; message: string }): never {
  console.error(`[queries] ${what} mislukt`, { code: error.code, message: error.message });
  throw new Error(`${what} is mislukt.`);
}

export interface LabelRef {
  id: string;
  name: string;
  color: string | null;
}

export interface ListedIssue {
  number: number;
  title: string;
  status: IssueStatus;
  priority: number;
  updated_at: string;
  assignee_id: string | null;
  waiting_on: string | null;
  follow_up_on: string | null;
  labels: LabelRef[];
}

export interface MemberRef {
  user_id: string;
  display_name: string;
}

export async function listLabels(supabase: ServerSupabase): Promise<LabelRef[]> {
  const { data, error } = await supabase.from("labels").select("id, name, color").order("name");
  if (error) fail("Labels ophalen", error);
  return data;
}

/** De leden, voor het kiezen van een eigenaar en voor de namen in de lijst. */
export async function listMembers(supabase: ServerSupabase): Promise<MemberRef[]> {
  const { data, error } = await supabase.from("members").select("user_id, display_name").order("display_name");
  if (error) fail("Leden ophalen", error);
  return data;
}

/** Hoeveel wachtende issues hebben een opvolgdatum van vandaag of eerder ("Opvolgen vandaag")? */
export async function countFollowUpDue(supabase: ServerSupabase, today: string = todayInAmsterdam()): Promise<number> {
  const { count, error } = await supabase
    .from("issues")
    .select("number", { count: "exact", head: true })
    .eq("status", "waiting")
    .lte("follow_up_on", today);
  if (error) fail("Opvolgen tellen", error);
  return count ?? 0;
}

/** Zoeken geeft hooguit zoveel treffers (`public.search_issues` kapt zelf af op 101). */
export const SEARCH_CAP = 100;

export interface IssueList {
  issues: ListedIssue[];
  total: number;
  /** Er waren meer treffers dan SEARCH_CAP; de lijst toont de recentste. */
  truncated: boolean;
}

const EMPTY_LIST: IssueList = { issues: [], total: 0, truncated: false };

/**
 * De lijst voor de startpagina. `userId` is nodig voor "Mijn issues" (aan mij toegewezen) en
 * "Door mij aangemaakt"; `today` voor "Opvolgen vandaag" (standaard de dag in Amsterdam).
 * Gesorteerd op status zodat de groepen aaneensluiten, ook over pagina's: voor "open" aflopend
 * (In Progress, Todo, Backlog), anders oplopend (de volgorde van de enum); binnen een status
 * laatst gewijzigd eerst. De pagina groepeert in de volgorde waarin de rijen binnenkomen.
 */
export async function listIssues(
  supabase: ServerSupabase,
  filters: ListFilters,
  userId: string,
  today: string = todayInAmsterdam(),
): Promise<IssueList> {
  const statuses = statusesFor(filters.status);

  // Zoeken gaat via public.search_issues (letterlijk, hoofdletterongevoelig; geen jokertekens
  // zoals bij een REST-filter), met dezelfde status-, prioriteit- en labelfilters. De
  // nummers die terugkomen worden hieronder de selectie voor de lijst zelf.
  let numbersFromSearch: number[] | null = null;
  let truncated = false;
  if (filters.q !== "") {
    const { data, error } = await supabase.rpc("search_issues", {
      p_query: filters.q,
      p_statuses: statuses ? [...statuses] : undefined,
      p_priority: filters.priority ?? undefined,
      p_label_id: filters.label ?? undefined,
      p_limit: SEARCH_CAP + 1,
    });
    if (error) fail("Zoeken", error);
    truncated = data.length > SEARCH_CAP;
    numbersFromSearch = data.slice(0, SEARCH_CAP).map((row) => row.number);
    if (numbersFromSearch.length === 0) return EMPTY_LIST;
  }

  // Filteren op label kan niet via de ingebedde labels zonder die lijst zelf te beperken
  // tot het gekozen label; daarom eerst de nummers, dan de issues.
  let numbersWithLabel: number[] | null = null;
  if (filters.label) {
    const { data, error } = await supabase.from("issue_labels").select("issue_number").eq("label_id", filters.label);
    if (error) fail("Issues met dit label ophalen", error);
    numbersWithLabel = data.map((row) => row.issue_number);
    if (numbersWithLabel.length === 0) return EMPTY_LIST;
  }

  let query = supabase
    .from("issues")
    .select(
      "number, title, status, priority, updated_at, assignee_id, waiting_on, follow_up_on, issue_labels(labels(id, name, color))",
      { count: "exact" },
    );

  if (statuses) query = query.in("status", [...statuses]);
  if (filters.priority !== null) query = query.eq("priority", filters.priority);
  if (numbersWithLabel) query = query.in("number", numbersWithLabel);
  if (numbersFromSearch) query = query.in("number", numbersFromSearch);
  if (filters.mine) query = query.eq("assignee_id", userId);
  if (filters.created) query = query.eq("created_by", userId);
  if (filters.assignee === UNASSIGNED) query = query.is("assignee_id", null);
  else if (filters.assignee !== null) query = query.eq("assignee_id", filters.assignee);
  if (filters.parent !== null) query = query.eq("parent_number", filters.parent);
  if (filters.due) query = query.eq("status", "waiting").lte("follow_up_on", today);

  const { from, to } = pageRange(filters.page);
  const { data, error, count } = await query
    .order("status", { ascending: filters.status !== "open" })
    .order("updated_at", { ascending: false })
    .order("number", { ascending: false })
    .range(from, to);
  // Een pagina voorbij het einde (een oude of getypte URL) is een lege lijst, geen storing.
  if (error?.code === "PGRST103") return EMPTY_LIST;
  if (error) fail("Issues ophalen", error);

  return {
    total: count ?? 0,
    truncated,
    issues: data.map((row) => ({
      number: row.number,
      title: row.title,
      status: row.status,
      priority: row.priority,
      updated_at: row.updated_at,
      assignee_id: row.assignee_id,
      waiting_on: row.waiting_on,
      follow_up_on: row.follow_up_on,
      labels: row.issue_labels.flatMap((link) => (link.labels ? [link.labels] : [])),
    })),
  };
}

export interface RelationView {
  id: string;
  kind: RelationKind;
  other: number;
  otherTitle: string | null;
  otherStatus: IssueStatus | null;
}

export interface CommentView {
  id: string;
  body: string;
  authorId: string | null;
  authorName: string;
  createdAt: string;
  updatedAt: string;
}

export interface IssueRef {
  number: number;
  title: string;
  status: IssueStatus;
}

export interface ReleaseRef {
  id: string;
  repo: string;
  candidateSha: string;
  status: ReleaseStatus;
}

export interface IssueDetail {
  number: number;
  title: string;
  description: string;
  status: IssueStatus;
  priority: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  canceledAt: string | null;
  creatorName: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  waitingOn: string | null;
  followUpOn: string | null;
  parent: IssueRef | null;
  /** De directe sub-tickets, op nummer. Voor een epic ook de voortgang (zie `epicProgress`). */
  children: IssueRef[];
  /** De releases waar dit ticket in zit, nieuwste eerst. */
  releases: ReleaseRef[];
  labels: LabelRef[];
  relations: RelationView[];
  comments: CommentView[];
}

/** Voortgang van een epic: afgerond (done of canceled) tegenover het totaal van de directe sub-tickets. */
export function epicProgress(children: readonly IssueRef[]): { finished: number; total: number } {
  return { finished: children.filter((c) => FINISHED_STATUSES.includes(c.status)).length, total: children.length };
}

export async function getIssue(supabase: ServerSupabase, number: number): Promise<IssueDetail | null> {
  const [issueResult, relationsResult, commentsResult, membersResult, childrenResult, releasesResult] = await Promise.all([
    supabase
      .from("issues")
      .select(
        "number, title, description, status, priority, created_by, created_at, updated_at, completed_at, canceled_at, assignee_id, waiting_on, follow_up_on, parent_number, issue_labels(labels(id, name, color))",
      )
      .eq("number", number)
      .maybeSingle(),
    // `number` is hier al gevalideerd als geheel getal, dus veilig in de filter.
    supabase.from("relations").select("id, from_issue, to_issue, type").or(`from_issue.eq.${number},to_issue.eq.${number}`),
    supabase
      .from("comments")
      .select("id, body, author_id, author_name, created_at, updated_at")
      .eq("issue_number", number)
      .order("created_at")
      .order("id"),
    supabase.from("members").select("user_id, display_name"),
    supabase.from("issues").select("number, title, status").eq("parent_number", number).order("number"),
    supabase
      .from("release_issues")
      .select("releases(id, repo, candidate_sha, status, created_at)")
      .eq("issue_number", number),
  ]);

  if (issueResult.error) fail("Issue ophalen", issueResult.error);
  if (relationsResult.error) fail("Relaties ophalen", relationsResult.error);
  if (commentsResult.error) fail("Opmerkingen ophalen", commentsResult.error);
  if (membersResult.error) fail("Leden ophalen", membersResult.error);
  if (childrenResult.error) fail("Sub-tickets ophalen", childrenResult.error);
  if (releasesResult.error) fail("Releases ophalen", releasesResult.error);

  const issue = issueResult.data;
  if (!issue) return null;

  const memberName = new Map(membersResult.data.map((m) => [m.user_id, m.display_name]));

  let parent: IssueRef | null = null;
  if (issue.parent_number !== null) {
    const { data, error } = await supabase
      .from("issues")
      .select("number, title, status")
      .eq("number", issue.parent_number)
      .maybeSingle();
    if (error) fail("Hoofdticket ophalen", error);
    parent = data;
  }

  const relationRows = relationsResult.data as { id: string; from_issue: number; to_issue: number; type: RelationType }[];
  const otherNumbers = [...new Set(relationRows.map((r) => describeRelation(r, number).other))];
  const others = new Map<number, { title: string; status: IssueStatus }>();
  if (otherNumbers.length > 0) {
    const { data, error } = await supabase.from("issues").select("number, title, status").in("number", otherNumbers);
    if (error) fail("Gekoppelde issues ophalen", error);
    for (const row of data) others.set(row.number, { title: row.title, status: row.status });
  }

  return {
    number: issue.number,
    title: issue.title,
    description: issue.description,
    status: issue.status,
    priority: issue.priority,
    createdAt: issue.created_at,
    updatedAt: issue.updated_at,
    completedAt: issue.completed_at,
    canceledAt: issue.canceled_at,
    creatorName: issue.created_by ? (memberName.get(issue.created_by) ?? null) : null,
    assigneeId: issue.assignee_id,
    assigneeName: issue.assignee_id ? (memberName.get(issue.assignee_id) ?? null) : null,
    waitingOn: issue.waiting_on,
    followUpOn: issue.follow_up_on,
    parent,
    children: childrenResult.data,
    releases: releasesResult.data
      .flatMap((link) => (link.releases ? [link.releases] : []))
      .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
      .map((r) => ({ id: r.id, repo: r.repo, candidateSha: r.candidate_sha, status: r.status })),
    labels: issue.issue_labels.flatMap((link) => (link.labels ? [link.labels] : [])),
    relations: relationRows
      .map((row) => {
        const { kind, other } = describeRelation(row, number);
        return {
          id: row.id,
          kind,
          other,
          otherTitle: others.get(other)?.title ?? null,
          otherStatus: others.get(other)?.status ?? null,
        };
      })
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.other - b.other),
    comments: commentsResult.data.map((row) => ({
      id: row.id,
      body: row.body,
      authorId: row.author_id,
      // Een importeerde opmerking heeft geen account maar wel een naam.
      authorName: (row.author_id ? memberName.get(row.author_id) : null) ?? row.author_name ?? "Onbekend",
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  };
}
