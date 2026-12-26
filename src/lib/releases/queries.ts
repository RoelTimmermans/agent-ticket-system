import type { IssueStatus } from "@/lib/issues/constants";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import type { ReleaseStatus } from "./constants";

// Alle queries lopen met de sessie of het token van de gebruiker, dus RLS bepaalt wat
// terugkomt. De client is generiek (de pagina's gebruiken de servercliënt, de MCP-tools de
// connectorclient).

type Client = SupabaseClient<Database>;

export interface ReleaseIssue {
  number: number;
  title: string;
  status: IssueStatus;
}

export interface ReleaseView {
  id: string;
  repo: string;
  candidateSha: string;
  status: ReleaseStatus;
  gate: string;
  liveSha: string | null;
  notes: string;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
  promotedAt: string | null;
  verifiedAt: string | null;
  issues: ReleaseIssue[];
}

function fail(what: string, error: { code?: string; message: string }): never {
  console.error(`[releases] ${what} mislukt`, { code: error.code, message: error.message });
  throw new Error(`${what} is mislukt.`);
}

export interface ReleaseFilter {
  status?: ReleaseStatus;
  repo?: string;
  /** Alleen releases waar dit ticket in zit. */
  issue?: number;
}

/** Alle releases, nieuwste eerst, elk met zijn tickets (op nummer). */
export async function listReleases(supabase: Client, filter: ReleaseFilter = {}): Promise<ReleaseView[]> {
  let only: string[] | null = null;
  if (filter.issue !== undefined) {
    const { data, error } = await supabase.from("release_issues").select("release_id").eq("issue_number", filter.issue);
    if (error) fail("Releases van een ticket ophalen", error);
    only = data.map((row) => row.release_id);
    if (only.length === 0) return [];
  }

  let query = supabase
    .from("releases")
    .select(
      "id, repo, candidate_sha, status, gate, live_sha, notes, created_by, created_at, updated_at, promoted_at, verified_at, release_issues(issue_number)",
    );
  if (filter.status) query = query.eq("status", filter.status);
  if (filter.repo) query = query.eq("repo", filter.repo);
  if (only) query = query.in("id", only);

  const [releases, members] = await Promise.all([
    query.order("created_at", { ascending: false }).order("id", { ascending: false }),
    supabase.from("members").select("user_id, display_name"),
  ]);
  if (releases.error) fail("Releases ophalen", releases.error);
  if (members.error) fail("Leden ophalen", members.error);

  const numbers = [...new Set(releases.data.flatMap((r) => r.release_issues.map((link) => link.issue_number)))];
  const issues = new Map<number, ReleaseIssue>();
  if (numbers.length > 0) {
    const { data, error } = await supabase.from("issues").select("number, title, status").in("number", numbers);
    if (error) fail("Tickets van releases ophalen", error);
    for (const row of data) issues.set(row.number, row);
  }

  const memberName = new Map(members.data.map((m) => [m.user_id, m.display_name]));
  return releases.data.map((r) => ({
    id: r.id,
    repo: r.repo,
    candidateSha: r.candidate_sha,
    status: r.status,
    gate: r.gate,
    liveSha: r.live_sha,
    notes: r.notes,
    createdByName: r.created_by ? (memberName.get(r.created_by) ?? null) : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    promotedAt: r.promoted_at,
    verifiedAt: r.verified_at,
    // Een ticket dat de gebruiker niet mag zien valt weg; de koppeling zelf blijft bestaan.
    issues: r.release_issues
      .map((link) => issues.get(link.issue_number))
      .filter((issue): issue is ReleaseIssue => issue !== undefined)
      .sort((a, b) => a.number - b.number),
  }));
}
