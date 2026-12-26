import type { RelationKind } from "@/lib/issues/relations";

// Een nagemaakte PostgREST (de Data API van Supabase) als fetch-functie, voor de tests
// van de MCP-tools. Hij spreekt hetzelfde protocol als de echte, in de vorm die
// postgrest-js stuurt en verwacht:
//   - select=a,b,rel(sub(c)) met ingebedde relaties; filters col=eq.x, col=in.(…), or=(…);
//     order=col.asc|desc,…; limit;
//   - Accept: application/vnd.pgrst.object+json (single) geeft een object of 406 PGRST116;
//   - Prefer: return=representation bij een insert;
//   - rpc: POST /rpc/<naam> met de argumenten als JSON-body; een scalair resultaat komt als
//     kale JSON-waarde, een setof als array;
//   - fouten als {code, details, hint, message} met de HTTP-status die PostgREST bij die
//     SQLSTATE geeft (42501 → 403, 23503 → 409, P0… en 40… → 500, overige → 400).
//
// Toegang volgt app_private.is_active_member(): een token met client_id ziet alleen iets
// als de gebruiker lid is én een grant heeft voor precies die client; zonder client_id
// alleen met aal2. Dat de echte database dat zo doet, bewijzen supabase/tests/*.sql; hier
// gaat het erom dat de tools het token van de gebruiker meesturen en wat ze met een leeg
// of geweigerd antwoord doen. De semantiek van save_issue_v2, save_release en
// close_release_issues volgt de SQL-functies (supabase/migrations); wat de database zelf
// afdwingt (de wachtcontrole, de cyclus-trigger, de vorm van een SHA) staat hier ook, zodat
// de tools tegen dezelfde foutcodes worden beproefd.

export interface FakeIssue {
  number: number;
  title: string;
  description: string;
  status: string;
  priority: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  canceled_at: string | null;
  assignee_id: string | null;
  waiting_on: string | null;
  follow_up_on: string | null;
  parent_number: number | null;
}

export interface FakeRelease {
  id: string;
  repo: string;
  candidate_sha: string;
  status: string;
  gate: string;
  live_sha: string | null;
  notes: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  promoted_at: string | null;
  verified_at: string | null;
}

interface State {
  members: { user_id: string; display_name: string; email?: string | null }[];
  releases: FakeRelease[];
  release_issues: { release_id: string; issue_number: number }[];
  grants: Set<string>;
  issues: FakeIssue[];
  labels: { id: string; name: string; color: string | null; description: string | null }[];
  issue_labels: { issue_number: number; label_id: string }[];
  relations: { id: string; from_issue: number; to_issue: number; type: "blocks" | "related" | "duplicate" }[];
  comments: {
    id: string;
    issue_number: number;
    author_id: string | null;
    author_name: string | null;
    body: string;
    created_at: string;
    updated_at: string;
  }[];
  nextNumber: number;
}

export interface RecordedRequest {
  method: string;
  path: string;
  search: string;
  authorization: string | null;
  apikey: string | null;
  body: unknown;
}

class PgError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const statusFor = (code: string) =>
  code === "42501" ? 403 : code === "23503" || code === "23505" ? 409 : /^(P0|40)/.test(code) && code !== "P0001" ? 500 : 400;

function claimsOf(authorization: string | null): Record<string, unknown> | null {
  const raw = authorization?.replace(/^Bearer\s+/i, "");
  const payload = raw?.split(".")[1];
  if (!payload) return null;
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

// select=a, b, rel(c, sub(d)) → boom
type Selection = { name: string; children: Selection[] | null };
function parseSelect(raw: string): Selection[] {
  const items: Selection[] = [];
  let depth = 0;
  let start = 0;
  const push = (part: string) => {
    const p = part.trim();
    if (!p) return;
    const open = p.indexOf("(");
    items.push(
      open === -1 ? { name: p, children: null } : { name: p.slice(0, open).trim(), children: parseSelect(p.slice(open + 1, -1)) },
    );
  };
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "(") depth++;
    else if (raw[i] === ")") depth--;
    else if (raw[i] === "," && depth === 0) {
      push(raw.slice(start, i));
      start = i + 1;
    }
  }
  push(raw.slice(start));
  return items;
}

let clock = Date.UTC(2026, 9, 9, 12, 0, 0);
/** Tijdstempels zoals PostgREST ze geeft: microseconden en +00:00. */
const timestamp = () => {
  clock += 1_234;
  return new Date(clock).toISOString().replace("Z", "123+00:00");
};

export function createFakePostgrest(seed: {
  members?: State["members"];
  grants?: [string, string][];
  issues?: Partial<FakeIssue>[];
  releases?: Partial<FakeRelease>[];
  release_issues?: State["release_issues"];
  labels?: Partial<State["labels"][number]>[];
  issue_labels?: State["issue_labels"];
  relations?: Omit<State["relations"][number], "id">[];
  comments?: Partial<State["comments"][number]>[];
}) {
  let ids = 0;
  const uuid = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`;

  let state: State = {
    members: seed.members ?? [],
    releases: (seed.releases ?? []).map((r) => {
      const at = timestamp();
      return {
        id: r.id ?? uuid(),
        repo: r.repo ?? "app-repo",
        candidate_sha: r.candidate_sha ?? "a".repeat(40),
        status: r.status ?? "kandidaat",
        gate: r.gate ?? "",
        live_sha: r.live_sha ?? null,
        notes: r.notes ?? "",
        created_by: r.created_by ?? null,
        created_at: r.created_at ?? at,
        updated_at: r.updated_at ?? at,
        promoted_at: r.promoted_at ?? null,
        verified_at: r.verified_at ?? null,
      };
    }),
    release_issues: seed.release_issues ?? [],
    grants: new Set((seed.grants ?? []).map(([u, c]) => `${u}:${c}`)),
    issues: (seed.issues ?? []).map((i) => {
      const at = timestamp();
      return {
        number: i.number!,
        title: i.title ?? `Issue ${i.number}`,
        description: i.description ?? "",
        status: i.status ?? "backlog",
        priority: i.priority ?? 0,
        created_by: i.created_by ?? null,
        created_at: i.created_at ?? at,
        updated_at: i.updated_at ?? at,
        completed_at: i.completed_at ?? null,
        canceled_at: i.canceled_at ?? null,
        assignee_id: i.assignee_id ?? null,
        waiting_on: i.waiting_on ?? null,
        follow_up_on: i.follow_up_on ?? null,
        parent_number: i.parent_number ?? null,
      };
    }),
    labels: (seed.labels ?? []).map((l) => ({
      id: l.id ?? uuid(),
      name: l.name!,
      color: l.color ?? null,
      description: l.description ?? null,
    })),
    issue_labels: seed.issue_labels ?? [],
    relations: (seed.relations ?? []).map((r) => ({ ...r, id: uuid() })),
    comments: (seed.comments ?? []).map((c) => {
      const at = timestamp();
      return {
        id: c.id ?? uuid(),
        issue_number: c.issue_number!,
        author_id: c.author_id ?? null,
        author_name: c.author_name ?? null,
        body: c.body!,
        created_at: c.created_at ?? at,
        updated_at: c.updated_at ?? at,
      };
    }),
    nextNumber: Math.max(0, ...(seed.issues ?? []).map((i) => i.number!)) + 1,
  };

  const requests: RecordedRequest[] = [];
  let beforeRpc: ((name: string) => void) | null = null;

  const isActive = (claims: Record<string, unknown> | null) => {
    if (!claims || claims.role !== "authenticated" || typeof claims.sub !== "string") return false;
    const member = state.members.some((m) => m.user_id === claims.sub);
    const client = typeof claims.client_id === "string" && claims.client_id !== "" ? claims.client_id : null;
    return client ? member && state.grants.has(`${claims.sub}:${client}`) : member && claims.aal === "aal2";
  };

  function project(table: string, row: Record<string, unknown>, selection: Selection[]): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const s of selection) {
      if (s.name === "*") Object.assign(out, row);
      else if (!s.children) out[s.name] = row[s.name];
      else if (table === "issues" && s.name === "issue_labels") {
        out.issue_labels = state.issue_labels
          .filter((il) => il.issue_number === row.number)
          .map((il) => project("issue_labels", il, s.children!));
      } else if (table === "releases" && s.name === "release_issues") {
        out.release_issues = state.release_issues
          .filter((ri) => ri.release_id === row.id)
          .map((ri) => project("release_issues", ri, s.children!));
      } else if (table === "release_issues" && s.name === "releases") {
        const release = state.releases.find((r) => r.id === row.release_id);
        out.releases = release ? project("releases", release as unknown as Record<string, unknown>, s.children) : null;
      } else if (table === "issue_labels" && s.name === "labels") {
        const label = state.labels.find((l) => l.id === row.label_id);
        out.labels = label ? project("labels", label, s.children) : null;
      } else throw new Error(`fake-postgrest: onbekende embed ${table}.${s.name}`);
    }
    return out;
  }

  function filterRows<T extends Record<string, unknown>>(rows: T[], params: URLSearchParams): T[] {
    let result = rows;
    for (const [key, value] of params) {
      if (["select", "order", "limit", "offset"].includes(key)) continue;
      if (key === "or") {
        const parts = value.slice(1, -1).split(",").map((p) => p.split("."));
        result = result.filter((r) => parts.some(([col, op, v]) => op === "eq" && String(r[col!]) === v));
        continue;
      }
      const dot = value.indexOf(".");
      const op = value.slice(0, dot);
      const operand = value.slice(dot + 1);
      if (op === "eq") result = result.filter((r) => String(r[key]) === operand);
      else if (op === "is") result = result.filter((r) => (operand === "null" ? r[key] === null : String(r[key]) === operand));
      else if (op === "lte") result = result.filter((r) => r[key] !== null && (r[key] as string | number) <= operand);
      else if (op === "in") {
        const set = new Set(operand.slice(1, -1).split(",").map((s) => s.replace(/^"|"$/g, "")));
        result = result.filter((r) => set.has(String(r[key])));
      } else throw new Error(`fake-postgrest: onbekende filter ${key}=${value}`);
    }
    const order = params.get("order");
    if (order) {
      const keys = order.split(",").map((o) => o.split("."));
      result = [...result].sort((a, b) => {
        for (const [col, dir] of keys) {
          const x = a[col!] as string | number;
          const y = b[col!] as string | number;
          if (x < y) return dir === "desc" ? 1 : -1;
          if (x > y) return dir === "desc" ? -1 : 1;
        }
        return 0;
      });
    }
    const limit = params.get("limit");
    return limit ? result.slice(0, Number(limit)) : result;
  }

  function rowsOf(table: string): Record<string, unknown>[] {
    switch (table) {
      case "members":
        return state.members;
      case "issues":
        return state.issues as unknown as Record<string, unknown>[];
      case "labels":
        return state.labels;
      case "issue_labels":
        return state.issue_labels;
      case "relations":
        return state.relations;
      case "comments":
        return state.comments;
      case "releases":
        return state.releases as unknown as Record<string, unknown>[];
      case "release_issues":
        return state.release_issues;
      default:
        throw new PgError("PGRST205", `Could not find the table 'public.${table}' in the schema cache`);
    }
  }

  function saveIssue(args: Record<string, unknown>, claims: Record<string, unknown>): number {
    const draft: State = structuredClone(state);
    const active = isActive(claims);
    let number: number;
    if ((args.p_clear_parent && args.p_parent !== undefined) || (args.p_clear_assignee && args.p_assignee !== undefined)) {
      throw new PgError("22023", "geef een waarde of wis hem, niet allebei");
    }

    if (args.p_number === undefined || args.p_number === null) {
      if (typeof args.p_title !== "string") throw new PgError("22023", "een nieuw issue heeft een titel nodig");
      if (!active) throw new PgError("42501", 'new row violates row-level security policy for table "issues"');
      number = draft.nextNumber++;
      const at = timestamp();
      const status = (args.p_status as string) ?? "backlog";
      draft.issues.push({
        number,
        title: args.p_title,
        description: (args.p_description as string) ?? "",
        status,
        priority: (args.p_priority as number) ?? 0,
        created_by: claims.sub as string,
        created_at: at,
        updated_at: at,
        completed_at: status === "done" ? at : null,
        canceled_at: status === "canceled" ? at : null,
        assignee_id: (args.p_assignee as string | undefined) ?? null,
        waiting_on: (args.p_waiting_on as string | undefined) ?? null,
        follow_up_on: (args.p_follow_up_on as string | undefined) ?? null,
        parent_number: (args.p_parent as number | undefined) ?? null,
      });
    } else {
      number = args.p_number as number;
      const issue = active ? draft.issues.find((i) => i.number === number) : undefined;
      if (!issue) throw new PgError("P0002", `issue ${number} niet gevonden`);
      if (args.p_expected_updated_at !== undefined && args.p_expected_updated_at !== issue.updated_at) {
        throw new PgError("40001", `issue ${number} is intussen gewijzigd`);
      }
      const before = JSON.stringify(issue);
      if (args.p_title !== undefined) issue.title = args.p_title as string;
      if (args.p_description !== undefined) issue.description = args.p_description as string;
      if (args.p_priority !== undefined) issue.priority = args.p_priority as number;
      if (args.p_status !== undefined && args.p_status !== issue.status) {
        issue.status = args.p_status as string;
        issue.completed_at = issue.status === "done" ? timestamp() : null;
        issue.canceled_at = issue.status === "canceled" ? timestamp() : null;
      }
      if (args.p_waiting_on !== undefined) issue.waiting_on = args.p_waiting_on as string;
      if (args.p_follow_up_on !== undefined) issue.follow_up_on = args.p_follow_up_on as string;
      if (args.p_clear_parent) issue.parent_number = null;
      else if (args.p_parent !== undefined) issue.parent_number = args.p_parent as number;
      if (args.p_clear_assignee) issue.assignee_id = null;
      else if (args.p_assignee !== undefined) issue.assignee_id = args.p_assignee as string;
      if (JSON.stringify(issue) !== before) issue.updated_at = timestamp();
    }

    // De trigger en de constraints van public.issues, in de volgorde van de database.
    const saved = draft.issues.find((i) => i.number === number)!;
    if (saved.status !== "waiting") {
      saved.waiting_on = null;
      saved.follow_up_on = null;
    }
    if (saved.status === "waiting" && (!saved.waiting_on || !saved.follow_up_on)) {
      throw new PgError("23514", 'new row for relation "issues" violates check constraint "issues_waiting_fields"');
    }
    if (saved.parent_number === saved.number) {
      throw new PgError("23514", 'new row for relation "issues" violates check constraint "issues_parent_not_self"');
    }
    if (saved.parent_number !== null) {
      if (!draft.issues.some((i) => i.number === saved.parent_number)) {
        throw new PgError("23503", 'insert or update on table "issues" violates foreign key constraint "issues_parent_number_fkey"');
      }
      for (let up = draft.issues.find((i) => i.number === saved.parent_number); up; up = draft.issues.find((i) => i.number === up!.parent_number)) {
        if (up.number === saved.number) {
          throw new PgError("22023", `issue ${saved.number} kan niet onder zichzelf of onder een eigen sub-ticket hangen`);
        }
      }
    }
    if (saved.assignee_id !== null && !draft.members.some((m) => m.user_id === saved.assignee_id)) {
      throw new PgError("23503", 'insert or update on table "issues" violates foreign key constraint "issues_assignee_id_fkey"');
    }

    const labelIds = (key: string) => (args[key] as string[] | undefined) ?? null;
    const set = labelIds("p_labels_set");
    const remove = labelIds("p_labels_remove");
    const add = labelIds("p_labels_add");
    if (set) draft.issue_labels = draft.issue_labels.filter((il) => il.issue_number !== number || set.includes(il.label_id));
    if (remove) draft.issue_labels = draft.issue_labels.filter((il) => il.issue_number !== number || !remove.includes(il.label_id));
    for (const id of new Set([...(set ?? []), ...(add ?? [])])) {
      if (!draft.labels.some((l) => l.id === id)) throw new PgError("23503", 'insert or update on table "issue_labels" violates foreign key constraint');
      if (!draft.issue_labels.some((il) => il.issue_number === number && il.label_id === id)) {
        draft.issue_labels.push({ issue_number: number, label_id: id });
      }
    }

    const rowFor = (kind: RelationKind, other: number) => {
      switch (kind) {
        case "blocks":
          return { from_issue: number, to_issue: other, type: "blocks" as const };
        case "blocked_by":
          return { from_issue: other, to_issue: number, type: "blocks" as const };
        case "duplicate_of":
          return { from_issue: number, to_issue: other, type: "duplicate" as const };
        case "duplicated_by":
          return { from_issue: other, to_issue: number, type: "duplicate" as const };
        case "related":
          return { from_issue: Math.min(number, other), to_issue: Math.max(number, other), type: "related" as const };
        default:
          throw new PgError("22023", `onbekend relatietype ${String(kind)}`);
      }
    };
    const same = (r: State["relations"][number], w: ReturnType<typeof rowFor>) =>
      r.type === w.type &&
      ((r.from_issue === w.from_issue && r.to_issue === w.to_issue) ||
        (w.type === "related" && r.from_issue === w.to_issue && r.to_issue === w.from_issue));
    for (const rel of (args.p_relations_remove as { kind: RelationKind; issue: number }[] | undefined) ?? []) {
      const want = rowFor(rel.kind, rel.issue);
      draft.relations = draft.relations.filter((r) => !same(r, want));
    }
    for (const rel of (args.p_relations_add as { kind: RelationKind; issue: number }[] | undefined) ?? []) {
      const want = rowFor(rel.kind, rel.issue);
      if (want.from_issue === want.to_issue) throw new PgError("23514", 'new row violates check constraint "relations_no_self"');
      if (!draft.issues.some((i) => i.number === rel.issue)) {
        throw new PgError("23503", 'insert or update on table "relations" violates foreign key constraint');
      }
      if (!draft.relations.some((r) => same(r, want))) draft.relations.push({ ...want, id: uuid() });
    }

    state = draft; // één transactie: pas hier wordt alles zichtbaar
    return number;
  }

  function searchIssues(args: Record<string, unknown>, claims: Record<string, unknown> | null) {
    if (!isActive(claims)) return [];
    const q = typeof args.p_query === "string" ? args.p_query.toLowerCase() : null;
    const statuses = args.p_statuses as string[] | undefined;
    const after = args.p_after_updated_at as string | undefined;
    const afterNumber = args.p_after_number as number | undefined;
    return state.issues
      .filter((i) => !q || i.title.toLowerCase().includes(q) || i.description.toLowerCase().includes(q))
      .filter((i) => !statuses || statuses.includes(i.status))
      .filter((i) => args.p_priority === undefined || i.priority === args.p_priority)
      .filter(
        (i) =>
          args.p_label_id === undefined ||
          state.issue_labels.some((il) => il.issue_number === i.number && il.label_id === args.p_label_id),
      )
      .filter((i) => args.p_parent === undefined || i.parent_number === args.p_parent)
      .filter((i) => args.p_assignee === undefined || i.assignee_id === args.p_assignee)
      .filter((i) => !args.p_unassigned || i.assignee_id === null)
      .filter((i) => args.p_created_by === undefined || i.created_by === args.p_created_by)
      .filter(
        (i) =>
          args.p_follow_up_due === undefined ||
          (i.status === "waiting" && i.follow_up_on !== null && i.follow_up_on <= (args.p_follow_up_due as string)),
      )
      .filter((i) => !after || afterNumber === undefined || i.updated_at < after || (i.updated_at === after && i.number < afterNumber))
      .sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : b.number - a.number))
      .slice(0, Math.min(Math.max((args.p_limit as number) ?? 50, 1), 101));
  }

  function saveRelease(args: Record<string, unknown>, claims: Record<string, unknown>): string {
    const draft: State = structuredClone(state);
    const active = isActive(claims);
    let release: FakeRelease;

    if (args.p_id === undefined || args.p_id === null) {
      if (typeof args.p_repo !== "string" || typeof args.p_candidate_sha !== "string") {
        throw new PgError("22023", "een nieuwe release heeft een repo en een kandidaat-SHA nodig");
      }
      if (args.p_expected_updated_at !== undefined) throw new PgError("22023", "p_expected_updated_at hoort bij een bestaande release");
      if (!active) throw new PgError("42501", 'new row violates row-level security policy for table "releases"');
      const at = timestamp();
      release = {
        id: uuid(),
        repo: args.p_repo,
        candidate_sha: args.p_candidate_sha.toLowerCase(),
        status: (args.p_status as string) ?? "kandidaat",
        gate: (args.p_gate as string) ?? "",
        live_sha: (args.p_live_sha as string) ?? null,
        notes: (args.p_notes as string) ?? "",
        created_by: claims.sub as string,
        created_at: at,
        updated_at: at,
        promoted_at: null,
        verified_at: null,
      };
      draft.releases.push(release);
    } else {
      const found = active ? draft.releases.find((r) => r.id === args.p_id) : undefined;
      if (!found) throw new PgError("P0002", `release ${String(args.p_id)} niet gevonden`);
      release = found;
      if (args.p_expected_updated_at !== undefined && args.p_expected_updated_at !== release.updated_at) {
        throw new PgError("40001", `release ${release.id} is intussen gewijzigd`);
      }
      if (
        (args.p_repo !== undefined && args.p_repo !== release.repo) ||
        (args.p_candidate_sha !== undefined && String(args.p_candidate_sha).toLowerCase() !== release.candidate_sha)
      ) {
        throw new PgError("22023", "repo en kandidaat-SHA van een bestaande release zijn niet te wijzigen");
      }
      const before = JSON.stringify(release);
      if (args.p_status !== undefined) release.status = args.p_status as string;
      if (args.p_gate !== undefined) release.gate = args.p_gate as string;
      if (args.p_live_sha !== undefined) release.live_sha = args.p_live_sha as string;
      if (args.p_notes !== undefined) release.notes = args.p_notes as string;
      if (JSON.stringify(release) !== before) release.updated_at = timestamp();
    }

    // Trigger releases_touch en de constraints van public.releases.
    if ((release.status === "gepromoveerd" || release.status === "geverifieerd") && release.promoted_at === null) release.promoted_at = timestamp();
    if (release.status === "geverifieerd" && release.verified_at === null) release.verified_at = timestamp();
    if (!["app-repo", "ticket-system"].includes(release.repo)) throw new PgError("23514", 'violates check constraint "releases_repo_check"');
    if (!/^[0-9a-f]{40}$/.test(release.candidate_sha)) throw new PgError("23514", 'violates check constraint "releases_candidate_sha_check"');
    if (release.live_sha !== null && !/^[0-9a-f]{40}$/.test(release.live_sha)) throw new PgError("23514", 'violates check constraint "releases_live_sha_check"');
    if (release.status === "wacht_op_gate" && release.gate.trim() === "") throw new PgError("23514", 'violates check constraint "releases_gate_when_waiting"');
    if (draft.releases.some((r) => r !== release && r.repo === release.repo && r.candidate_sha === release.candidate_sha)) {
      throw new PgError("23505", 'duplicate key value violates unique constraint "releases_repo_sha_key"');
    }

    const set = (args.p_issues_set as number[] | undefined) ?? null;
    const add = (args.p_issues_add as number[] | undefined) ?? null;
    const remove = (args.p_issues_remove as number[] | undefined) ?? null;
    if (set) draft.release_issues = draft.release_issues.filter((ri) => ri.release_id !== release.id || set.includes(ri.issue_number));
    if (remove) draft.release_issues = draft.release_issues.filter((ri) => ri.release_id !== release.id || !remove.includes(ri.issue_number));
    for (const issue of new Set([...(set ?? []), ...(add ?? [])])) {
      if (!draft.issues.some((i) => i.number === issue)) {
        throw new PgError("23503", 'insert or update on table "release_issues" violates foreign key constraint');
      }
      if (!draft.release_issues.some((ri) => ri.release_id === release.id && ri.issue_number === issue)) {
        draft.release_issues.push({ release_id: release.id, issue_number: issue });
      }
    }

    state = draft;
    return release.id;
  }

  function closeReleaseIssues(args: Record<string, unknown>, claims: Record<string, unknown>): number[] {
    const release = isActive(claims) ? state.releases.find((r) => r.id === args.p_release_id) : undefined;
    if (!release) throw new PgError("P0002", `release ${String(args.p_release_id)} niet gevonden`);
    if (release.status !== "geverifieerd") throw new PgError("22023", "alleen een geverifieerde release sluit zijn tickets");
    const closed: number[] = [];
    for (const link of state.release_issues.filter((ri) => ri.release_id === release.id)) {
      const issue = state.issues.find((i) => i.number === link.issue_number);
      if (issue && issue.status !== "done" && issue.status !== "canceled") {
        issue.status = "done";
        issue.completed_at = timestamp();
        issue.waiting_on = null;
        issue.follow_up_on = null;
        issue.updated_at = timestamp();
        closed.push(issue.number);
      }
    }
    return closed.sort((a, b) => a - b);
  }

  function reply(status: number, body: unknown, headers: Record<string, string> = {}) {
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
    });
  }

  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const text = request.method === "GET" || request.method === "HEAD" ? "" : await request.text();
    const body = text ? JSON.parse(text) : undefined;
    requests.push({
      method: request.method,
      path: url.pathname,
      search: url.search,
      authorization: request.headers.get("authorization"),
      apikey: request.headers.get("apikey"),
      body,
    });

    const claims = claimsOf(request.headers.get("authorization"));
    const active = isActive(claims);
    const wantsObject = (request.headers.get("accept") ?? "").includes("vnd.pgrst.object+json");
    const selection = parseSelect(url.searchParams.get("select") ?? "*");

    try {
      if (!url.pathname.startsWith("/rest/v1/")) return reply(404, { message: "not found" });
      const resource = url.pathname.slice("/rest/v1/".length);

      if (resource.startsWith("rpc/")) {
        const name = resource.slice(4);
        beforeRpc?.(name);
        if (name === "save_issue" || name === "save_issue_v2") {
          if (!claims) throw new PgError("42501", `permission denied for function ${name}`);
          return reply(200, saveIssue(body ?? {}, claims));
        }
        if (name === "save_release") {
          if (!claims) throw new PgError("42501", "permission denied for function save_release");
          return reply(200, saveRelease(body ?? {}, claims));
        }
        if (name === "close_release_issues") {
          if (!claims) throw new PgError("42501", "permission denied for function close_release_issues");
          return reply(200, closeReleaseIssues(body ?? {}, claims));
        }
        if (name === "search_issues" || name === "search_issues_v2") {
          if (!claims) throw new PgError("42501", `permission denied for function ${name}`);
          const rows = filterRows(searchIssues(body ?? {}, claims) as unknown as Record<string, unknown>[], url.searchParams);
          return reply(200, rows.map((r) => project("issues", r, selection)));
        }
        throw new PgError("PGRST202", `Could not find the function public.${name}`);
      }

      if (request.method === "GET") {
        const rows = active ? filterRows(rowsOf(resource), url.searchParams) : [];
        const projected = rows.map((r) => project(resource, r, selection));
        if (wantsObject) {
          if (projected.length !== 1) {
            return reply(406, {
              code: "PGRST116",
              details: `The result contains ${projected.length} rows`,
              hint: null,
              message: "JSON object requested, multiple (or no) rows returned",
            });
          }
          return reply(200, projected[0]);
        }
        return reply(200, projected);
      }

      if (request.method === "POST" && resource === "comments") {
        if (!active) throw new PgError("42501", 'new row violates row-level security policy for table "comments"');
        if (!state.issues.some((i) => i.number === body.issue_number)) {
          throw new PgError("23503", 'insert or update on table "comments" violates foreign key constraint');
        }
        const at = timestamp();
        const row = {
          id: uuid(),
          issue_number: body.issue_number,
          author_id: claims!.sub as string,
          author_name: null,
          body: body.body,
          created_at: at,
          updated_at: at,
        };
        state.comments.push(row);
        const out = project("comments", row, selection);
        return reply(201, wantsObject ? out : [out]);
      }

      throw new Error(`fake-postgrest: niet nagemaakt: ${request.method} ${url.pathname}`);
    } catch (error) {
      if (error instanceof PgError) {
        return reply(statusFor(error.code), { code: error.code, details: null, hint: null, message: error.message });
      }
      throw error;
    }
  };

  return {
    fetch: fetchImpl as typeof fetch,
    requests,
    get state() {
      return state;
    },
    /** Laat iets gebeuren vlak vóór een rpc, bijvoorbeeld een wijziging door iemand anders. */
    onBeforeRpc(fn: ((name: string) => void) | null) {
      beforeRpc = fn;
    },
    touch(number: number) {
      const issue = state.issues.find((i) => i.number === number)!;
      issue.description += " (door iemand anders)";
      issue.updated_at = timestamp();
    },
  };
}
