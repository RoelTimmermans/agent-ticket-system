import { createClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerSupabase } from "@/lib/supabase/server";
import { createFakePostgrest } from "../helpers/fake-postgrest";
import { CLIENT_ID, USER_ID, oauthClaims, sign, testKeys } from "../helpers/supabase-jwt";

// De pagina's van TKT-536 t/m 539 echt gerenderd (Server Components, naar HTML), met data uit
// de nagemaakte PostgREST. Geen browser: dit bewijst dat de pagina's met de nieuwe velden
// renderen en de juiste dingen tonen (voortgang, voorstel, verlopen opvolgdatum), niet hoe ze
// eruitzien.

const ALICE = "5b4a3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d";
const SHA = "cdbb6305ec8f197a7520929109bf193d17d44c30";
const SHA_B = "b".repeat(40);

let supabase: ServerSupabase;
const requireMember = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
  notFound: () => {
    throw new Error("notFound");
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ requireMember }));

let keys: Awaited<ReturnType<typeof testKeys>>;
beforeAll(async () => {
  keys = await testKeys();
});

async function seed(extra: Parameters<typeof createFakePostgrest>[0] = {}) {
  const fake = createFakePostgrest({
    members: [
      { user_id: USER_ID, display_name: "Claude (connector)", email: "bob@example.test" },
      { user_id: ALICE, display_name: "Alice", email: "alice@example.test" },
    ],
    grants: [[USER_ID, CLIENT_ID]],
    ...extra,
  });
  const token = await sign(keys, oauthClaims());
  supabase = createClient("https://exampleref.supabase.co", "sb_publishable_test", {
    accessToken: async () => token,
    global: { fetch: fake.fetch },
  }) as unknown as ServerSupabase;
  requireMember.mockReset().mockImplementation(async () => ({ supabase, userId: USER_ID, displayName: "Claude (connector)" }));
  return fake;
}

const html = async (element: Promise<React.ReactElement>) => renderToStaticMarkup(await element);

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("/releases", () => {
  it("toont per release repo, korte SHA, status, gate en tickets, en bij geverifieerd het voorstel met een bevestigingsknop", async () => {
    await seed({
      issues: [
        { number: 511, title: "Eerste ticket", status: "merged" },
        { number: 514, title: "Tweede ticket", status: "done" },
        { number: 455, title: "Derde ticket", status: "in_progress" },
      ],
      releases: [
        { id: "00000000-0000-4000-8000-0000000000a1", repo: "app-repo", candidate_sha: SHA, status: "wacht_op_gate", gate: "Supabase-bevestiging + Bob" },
        { id: "00000000-0000-4000-8000-0000000000a2", repo: "ticket-system", candidate_sha: SHA_B, status: "geverifieerd", live_sha: SHA_B, verified_at: "2026-10-13T12:00:00+00:00" },
      ],
      release_issues: [
        { release_id: "00000000-0000-4000-8000-0000000000a1", issue_number: 511 },
        { release_id: "00000000-0000-4000-8000-0000000000a1", issue_number: 514 },
        { release_id: "00000000-0000-4000-8000-0000000000a2", issue_number: 455 },
        { release_id: "00000000-0000-4000-8000-0000000000a2", issue_number: 514 },
      ],
    });
    const { default: ReleasesPage } = await import("@/app/(app)/releases/page");
    const markup = await html(ReleasesPage({ searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);

    expect(markup).toContain("<h1>Releases</h1>");
    expect(markup).toContain("cdbb630");
    expect(markup).toContain(SHA);
    expect(markup).toContain("Wacht op gate");
    expect(markup).toContain("Supabase-bevestiging + Bob");
    expect(markup).toContain("TKT-511");
    expect(markup).toContain("Tweede ticket");
    expect(markup).toContain("Gemerged");
    expect(markup).toContain("Geverifieerd");
    // Alleen de geverifieerde release met een niet afgerond ticket krijgt het voorstel.
    expect(markup.match(/release-propose/g)).toHaveLength(1);
    expect(markup).toContain("Zet 1 op Done");
    expect(markup).toContain("TKT-455");
    expect(markup).toContain('name="release" value="00000000-0000-4000-8000-0000000000a2"');
  });

  it("zonder niet afgeronde tickets geen voorstel, en zonder releases een lege staat", async () => {
    await seed({
      issues: [{ number: 514, title: "Klaar", status: "done" }],
      releases: [{ id: "00000000-0000-4000-8000-0000000000a2", repo: "app-repo", candidate_sha: SHA, status: "geverifieerd" }],
      release_issues: [{ release_id: "00000000-0000-4000-8000-0000000000a2", issue_number: 514 }],
    });
    const { default: ReleasesPage } = await import("@/app/(app)/releases/page");
    expect(await html(ReleasesPage({ searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>)).not.toContain("release-propose");

    await seed();
    const empty = await html(ReleasesPage({ searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);
    expect(empty).toContain("Nog geen releases");
  });

  it("toont een foutcode uit de URL als tekst", async () => {
    await seed();
    const { default: ReleasesPage } = await import("@/app/(app)/releases/page");
    const markup = await html(ReleasesPage({ searchParams: Promise.resolve({ fout: "release" }) }) as Promise<React.ReactElement>);
    expect(markup).toContain("Die release bestaat niet");
    const unknown = await html(ReleasesPage({ searchParams: Promise.resolve({ fout: "constructor" }) }) as Promise<React.ReactElement>);
    expect(unknown).not.toContain('role="alert"');
  });
});

describe("/issues/[number]", () => {
  const epic = () =>
    seed({
      issues: [
        { number: 248, title: "Epic", status: "in_progress" },
        { number: 511, title: "Sub een", status: "merged", parent_number: 248, assignee_id: ALICE },
        { number: 514, title: "Sub twee", status: "done", parent_number: 248 },
        { number: 455, title: "Sub drie", status: "canceled", parent_number: 248 },
        { number: 456, title: "Sub vier", status: "todo", parent_number: 248 },
        { number: 700, title: "Los ticket", status: "todo" },
        { number: 600, title: "Wacht verlopen", status: "waiting", waiting_on: "Supabase support", follow_up_on: "2020-01-01" },
        { number: 601, title: "Wacht later", status: "waiting", waiting_on: "Bob", follow_up_on: "2999-01-01" },
      ],
      releases: [{ id: "00000000-0000-4000-8000-0000000000a1", repo: "app-repo", candidate_sha: SHA, status: "wacht_op_gate", gate: "g" }],
      release_issues: [{ release_id: "00000000-0000-4000-8000-0000000000a1", issue_number: 511 }],
    });

  const render = async (number: string, search: Record<string, string> = {}) => {
    const { default: IssuePage } = await import("@/app/(app)/issues/[number]/page");
    return html(IssuePage({ params: Promise.resolve({ number }), searchParams: Promise.resolve(search) }) as Promise<React.ReactElement>);
  };

  it("een epic toont zijn sub-tickets met voortgang (done en canceled tellen mee)", async () => {
    await epic();
    const markup = await render("248");
    expect(markup).toContain("Sub-tickets (2/4)");
    expect(markup).toContain('role="progressbar"');
    expect(markup).toContain('aria-valuenow="2"');
    expect(markup).toContain('aria-valuemax="4"');
    expect(markup).toContain("width:50%");
    for (const title of ["Sub een", "Sub twee", "Sub drie", "Sub vier"]) expect(markup).toContain(title);
    expect(markup).toContain("Geen hoofdticket");
  });

  it("een sub-ticket toont een link naar zijn hoofdticket, zijn eigenaar en zijn release", async () => {
    await epic();
    const markup = await render("511");
    expect(markup).toContain('href="/issues/248"');
    expect(markup).toContain("Epic");
    expect(markup).toMatch(/<option value="5b4a3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d" selected="">Alice<\/option>/);
    expect(markup).toContain('href="/releases#release-00000000-0000-4000-8000-0000000000a1"');
    expect(markup).toContain("cdbb630");
    expect(markup).not.toContain("Sub-tickets (");
  });

  it("een wachtend issue toont waarop en wanneer, en markeert een verlopen datum", async () => {
    await epic();
    const overdue = await render("600");
    expect(overdue).toContain('value="Supabase support"');
    expect(overdue).toContain('value="2020-01-01"');
    expect(overdue).toContain("de opvolgdatum is voorbij");
    const later = await render("601");
    expect(later).toContain('value="Bob"');
    expect(later).not.toContain("de opvolgdatum is voorbij");
  });

  it("een issue zonder eigenaar, hoofdticket en release zegt dat", async () => {
    await epic();
    const markup = await render("700");
    expect(markup).toContain("Geen hoofdticket");
    expect(markup).toContain("In geen release");
    expect(markup).toMatch(/<option value="" selected="">Niemand<\/option>/);
  });

  it("foutcodes horen bij hun eigen formulier", async () => {
    await epic();
    expect(await render("700", { fout: "cyclus" })).toContain("Een issue kan niet onder zichzelf");
    expect(await render("700", { fout: "wacht" })).toContain("Status Wacht vraagt waarop er gewacht wordt");
  });
});

describe("/ (de lijst)", () => {
  it("toont wachtende issues met reden en datum (verlopen gemarkeerd), de eigenaar en de groepen Gemerged en Wacht", async () => {
    await seed({
      issues: [
        { number: 600, title: "Wacht verlopen", status: "waiting", waiting_on: "Supabase support", follow_up_on: "2020-01-01" },
        { number: 601, title: "Wacht later", status: "waiting", waiting_on: "Bob", follow_up_on: "2999-01-01" },
        { number: 511, title: "Gemerged ticket", status: "merged", assignee_id: ALICE },
        { number: 456, title: "Zonder eigenaar", status: "todo" },
      ],
    });
    const { default: IssuesPage } = await import("@/app/(app)/page");
    const markup = await html(IssuesPage({ searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);
    expect(markup).toContain("Gemerged");
    expect(markup).toContain("Wacht");
    expect(markup).toContain("wacht op Supabase support");
    expect(markup).toContain("wait-note overdue");
    expect(markup.match(/wait-note overdue/g)).toHaveLength(1);
    expect(markup).toContain('aria-label="Eigenaar: Alice"');
    expect(markup).toContain('aria-label="Niemand toegewezen"');
  });

  it("het hoofdticket-filter geeft de kop 'Sub-tickets van TKT-248'", async () => {
    await seed({ issues: [{ number: 248, title: "Epic" }, { number: 511, title: "Sub", parent_number: 248 }] });
    const { default: IssuesPage } = await import("@/app/(app)/page");
    const markup = await html(IssuesPage({ searchParams: Promise.resolve({ parent: "TKT-248", status: "all" }) }) as Promise<React.ReactElement>);
    expect(markup).toContain("Sub-tickets van TKT-248");
    expect(markup).toContain("Sub");
    expect(markup).not.toContain(">Epic<");
  });
});
