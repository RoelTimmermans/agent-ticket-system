import { describe, expect, it, vi } from "vitest";
import { parseFilters } from "@/lib/issues/filters";
import { listIssues, SEARCH_CAP } from "@/lib/issues/queries";
import type { ServerSupabase } from "@/lib/supabase/server";

// Een querybuilder die vastlegt wat de lijst vraagt en per tabel een voorbereid antwoord geeft,
// in de vorm van PostgREST ({ data, error, count }).

type Step = [string, ...unknown[]];

function fake(answers: { rpc?: unknown; issue_labels?: unknown; issues?: { data?: unknown; count?: number; error?: { code: string; message: string } } }) {
  const steps: Record<string, Step[]> = { issues: [], issue_labels: [], rpc: [] };
  const chain = (table: "issues" | "issue_labels") => {
    const self: Record<string, unknown> = {};
    for (const method of ["select", "eq", "in", "is", "lte", "order", "range"]) {
      self[method] = (...args: unknown[]) => (steps[table]!.push([method, ...args]), self);
    }
    self.then = (resolve: (value: unknown) => unknown) => {
      const answer = table === "issues" ? answers.issues : { data: answers.issue_labels };
      return Promise.resolve({ data: null, error: null, count: null, ...answer }).then(resolve);
    };
    return self;
  };
  const client = {
    from: (table: "issues" | "issue_labels") => chain(table),
    rpc: (name: string, args: unknown) => {
      steps.rpc!.push([name, args]);
      return Promise.resolve({ data: answers.rpc ?? [], error: null });
    },
  };
  return { client: client as unknown as ServerSupabase, steps };
}

const row = (number: number, status = "todo") => ({
  number,
  title: `Issue ${number}`,
  status,
  priority: 0,
  updated_at: "2026-10-13T10:00:00+00:00",
  assignee_id: null,
  waiting_on: null,
  follow_up_on: null,
  issue_labels: [{ labels: { id: "l1", name: "Bug", color: null } }, { labels: null }],
});

describe("listIssues", () => {
  it("sorteert open aflopend op status (In Progress eerst) en elke andere weergave oplopend", async () => {
    const open = fake({ issues: { data: [], count: 0 } });
    await listIssues(open.client, parseFilters({}), "u1");
    expect(open.steps.issues!.filter(([m]) => m === "order")).toEqual([
      ["order", "status", { ascending: false }],
      ["order", "updated_at", { ascending: false }],
      ["order", "number", { ascending: false }],
    ]);

    const all = fake({ issues: { data: [], count: 0 } });
    await listIssues(all.client, parseFilters({ status: "all" }), "u1");
    expect(all.steps.issues!.find(([m, c]) => m === "order" && c === "status")).toEqual(["order", "status", { ascending: true }]);
  });

  it("filtert 'open' op alle niet afgeronde statussen (ook wachtend en gemerged) en zonder filters op niets anders", async () => {
    const { client, steps } = fake({ issues: { data: [], count: 0 } });
    await listIssues(client, parseFilters({}), "u1");
    expect(steps.issues!.filter(([m]) => m === "in")).toEqual([
      ["in", "status", ["backlog", "todo", "in_progress", "waiting", "merged"]],
    ]);
    expect(steps.issues!.some(([m]) => m === "eq")).toBe(false);
    expect(steps.rpc).toEqual([]);
  });

  it("'Mijn issues' filtert op de eigenaar: aan de ingelogde gebruiker toegewezen", async () => {
    const { client, steps } = fake({ issues: { data: [], count: 0 } });
    await listIssues(client, parseFilters({ mine: "1" }), "user-42");
    expect(steps.issues!.filter(([m, c]) => m === "eq" && c === "assignee_id")).toEqual([["eq", "assignee_id", "user-42"]]);
    expect(steps.issues!.some(([m, c]) => m === "eq" && c === "created_by")).toBe(false);
  });

  it("'Door mij aangemaakt' filtert op created_by, los van de eigenaar", async () => {
    const { client, steps } = fake({ issues: { data: [], count: 0 } });
    await listIssues(client, parseFilters({ created: "1" }), "user-42");
    expect(steps.issues!.filter(([m, c]) => m === "eq" && c === "created_by")).toEqual([["eq", "created_by", "user-42"]]);
    expect(steps.issues!.some(([m, c]) => m === "eq" && c === "assignee_id")).toBe(false);
  });

  it("filtert op een eigenaar, op niemand en op een hoofdticket", async () => {
    const member = "22222222-2222-4222-8222-222222222222";
    const byMember = fake({ issues: { data: [], count: 0 } });
    await listIssues(byMember.client, parseFilters({ assignee: member }), "u1");
    expect(byMember.steps.issues).toContainEqual(["eq", "assignee_id", member]);

    const nobody = fake({ issues: { data: [], count: 0 } });
    await listIssues(nobody.client, parseFilters({ assignee: "none" }), "u1");
    expect(nobody.steps.issues).toContainEqual(["is", "assignee_id", null]);

    const children = fake({ issues: { data: [], count: 0 } });
    await listIssues(children.client, parseFilters({ parent: "TKT-248" }), "u1");
    expect(children.steps.issues).toContainEqual(["eq", "parent_number", 248]);
  });

  it("'Opvolgen vandaag': wachtend en een opvolgdatum van vandaag of eerder, vandaag in Amsterdam", async () => {
    const { client, steps } = fake({ issues: { data: [], count: 0 } });
    await listIssues(client, parseFilters({ due: "1" }), "u1", "2026-10-13");
    expect(steps.issues).toContainEqual(["eq", "status", "waiting"]);
    expect(steps.issues).toContainEqual(["lte", "follow_up_on", "2026-10-13"]);
  });

  it("zoekt via search_issues met dezelfde filters en gebruikt de nummers als selectie", async () => {
    const { client, steps } = fake({ rpc: [{ number: 7 }, { number: 3 }], issues: { data: [row(7)], count: 1 } });
    const result = await listIssues(client, parseFilters({ q: "oauth", status: "todo", priority: "2" }), "u1");

    expect(steps.rpc).toEqual([
      ["search_issues", { p_query: "oauth", p_statuses: ["todo"], p_priority: 2, p_label_id: undefined, p_limit: SEARCH_CAP + 1 }],
    ]);
    expect(steps.issues!).toContainEqual(["in", "number", [7, 3]]);
    expect(result).toMatchObject({ total: 1, truncated: false });
  });

  it("zoekt in alle statussen bij status=all en meldt een afgekapte treflijst", async () => {
    const many = Array.from({ length: SEARCH_CAP + 1 }, (_, i) => ({ number: i + 1 }));
    const { client, steps } = fake({ rpc: many, issues: { data: [], count: SEARCH_CAP } });
    const result = await listIssues(client, parseFilters({ q: "x", status: "all" }), "u1");

    expect(steps.rpc![0]![1]).toMatchObject({ p_statuses: undefined });
    const selection = steps.issues!.find(([m, c]) => m === "in" && c === "number")?.[2] as number[];
    expect(selection).toHaveLength(SEARCH_CAP);
    expect(result.truncated).toBe(true);
  });

  it("geeft bij nul treffers een lege lijst zonder de issues te bevragen", async () => {
    const { client, steps } = fake({ rpc: [] });
    expect(await listIssues(client, parseFilters({ q: "bestaat niet" }), "u1")).toEqual({ issues: [], total: 0, truncated: false });
    expect(steps.issues).toEqual([]);
  });

  it("geeft een lege lijst voor een label zonder issues en voor een pagina voorbij het einde", async () => {
    const label = "11111111-1111-4111-8111-111111111111";
    expect(await listIssues(fake({ issue_labels: [] }).client, parseFilters({ label }), "u1")).toMatchObject({ issues: [], total: 0 });

    const beyond = fake({ issues: { error: { code: "PGRST103", message: "range" } } });
    expect(await listIssues(beyond.client, parseFilters({ page: "99" }), "u1")).toMatchObject({ issues: [], total: 0 });
  });

  it("vertaalt de rijen: labels uit de ingebedde koppeling, een koppeling zonder label valt weg", async () => {
    const { client } = fake({ issues: { data: [row(5, "in_progress")], count: 1 } });
    const { issues } = await listIssues(client, parseFilters({}), "u1");
    expect(issues).toEqual([
      {
        number: 5,
        title: "Issue 5",
        status: "in_progress",
        priority: 0,
        updated_at: "2026-10-13T10:00:00+00:00",
        assignee_id: null,
        waiting_on: null,
        follow_up_on: null,
        labels: [{ id: "l1", name: "Bug", color: null }],
      },
    ]);
  });

  it("maakt van een databasefout een gewone Error zonder databasetekst", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = fake({ issues: { error: { code: "42501", message: 'permission denied for table "issues"' } } });
    await expect(listIssues(client, parseFilters({}), "u1")).rejects.toThrow("Issues ophalen is mislukt.");
  });
});
