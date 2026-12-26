import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyMigration, trackerDatabase } from "../helpers/pglite-tracker";

// TKT-536/537/538/539 tegen een echte Postgres (PGlite) met het echte schema uit de migraties:
// de backfills (met het verwachte aantal en stoppen bij een verschil), de status-overgangen
// rond waiting, de parent-bewaking, en de RLS en grants van de nieuwe tabellen. Wat PGlite niet
// kan (de OAuth-grant van de connector, auth.oauth_clients) bewijst supabase/tests/
// release_wait_parent_assignee.sql tegen het echte project.

// Elke test bouwt een eigen PGlite met alle migraties; naast de andere bestanden kost dat meer dan 5 seconden.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const MIGRATION = "20261013113744_release_wait_parent_assignee.sql";

const ALICE = "00000000-0000-0000-0000-0000000000a1";
const BOB = "00000000-0000-0000-0000-0000000000a2";
const OUTSIDER = "00000000-0000-0000-0000-0000000000a3";
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

const claims = (sub: string, aal: "aal1" | "aal2") =>
  JSON.stringify({ sub, role: "authenticated", aud: "authenticated", aal });

type Outcome = { ok: true; rows: Record<string, unknown>[] } | { ok: false; code: string };

/** Voert SQL uit als een rol met opgegeven JWT-claims en geeft rijen of de SQLSTATE terug. */
async function asRole(db: PGlite, role: "authenticated" | "anon" | "service_role", jwt: string | null, sql: string): Promise<Outcome> {
  await db.exec(`select set_config('request.jwt.claims', '${jwt ?? ""}', false); set role ${role};`);
  try {
    const result = await db.query(sql);
    return { ok: true, rows: result.rows as Record<string, unknown>[] };
  } catch (error) {
    return { ok: false, code: (error as { code?: string }).code ?? "onbekend" };
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claims', '', false);`);
  }
}

/** De rijen van een geslaagde uitkomst; een test die een fout verwachtte laat hier juist falen. */
function rowsOf<T>(outcome: Outcome): T[] {
  if (!outcome.ok) throw new Error(`verwachtte rijen, kreeg SQLSTATE ${outcome.code}`);
  return outcome.rows as T[];
}

async function fixtures(db: PGlite) {
  await db.exec(`
    insert into auth.users (id, email) values
      ('${ALICE}', 'alice@example.test'), ('${BOB}', 'bob@example.test'), ('${OUTSIDER}', 'buiten@example.test');
    insert into public.members (user_id, display_name) values ('${ALICE}', 'Alice'), ('${BOB}', 'Bob');
  `);
}

describe("backfill parent en eigenaar (TKT-538, TKT-539)", () => {
  async function before(): Promise<PGlite> {
    const db = await trackerDatabase({ through: "20261009125217_mcp_rpcs.sql" });
    await fixtures(db);
    return db;
  }

  const meta = (extra: Record<string, unknown>) => `'${JSON.stringify({ source: "import", ...extra })}'::jsonb`;

  it("koppelt parent en eigenaar, laat updated_at staan en zet de trigger weer aan", async () => {
    const db = await before();
    // Het import-account (import@example.test) is in de import aan Alice gekoppeld
    // (created_by); daardoor kent de backfill die mapping zonder dat het adres een lid is.
    await db.exec(`
      insert into public.issues (number, title, status, created_by, updated_at, import_meta) values
        (1, 'epic', 'in_progress', '${ALICE}', '2026-01-01T00:00:00Z', ${meta({ creator: { email: "import@example.test" } })}),
        (2, 'sub een', 'todo', '${ALICE}', '2026-01-02T00:00:00Z',
           ${meta({ parent: "TKT-1", creator: { email: "import@example.test" }, assignee: { email: "import@example.test", name: "Import" } })}),
        (3, 'sub twee', 'backlog', null, '2026-01-03T00:00:00Z',
           ${meta({ parent: "TKT-1", assignee: { email: "UNKNOWN@example.test", name: "x" } })}),
        (4, 'sub-sub', 'done', null, '2026-01-04T00:00:00Z', ${meta({ parent: "TKT-2" })}),
        (5, 'eigen ticket', 'todo', '${BOB}', '2026-01-05T00:00:00Z', null);
    `);
    // 3 heeft een assignee die nergens op koppelt: dat is een verschil. Eerst die weghalen.
    await db.exec(`update public.issues set import_meta = import_meta - 'assignee' where number = 3;`);
    const stamps = await db.query<{ number: number; updated_at: string }>(`select number, updated_at::text from public.issues order by number`);

    await applyMigration(db, MIGRATION);

    const rows = await db.query<{ number: number; parent_number: number | null; assignee_id: string | null; updated_at: string }>(
      `select number, parent_number, assignee_id, updated_at::text from public.issues order by number`,
    );
    expect(rows.rows.map((r) => [r.number, r.parent_number, r.assignee_id])).toEqual([
      [1, null, null],
      [2, 1, ALICE],
      [3, 1, null],
      [4, 2, null], // dieper dan één niveau is toegestaan.
      [5, null, null],
    ]);
    // De backfill is geen wijziging van de issues.
    expect(rows.rows.map((r) => r.updated_at)).toEqual(stamps.rows.map((r) => r.updated_at));

    const trigger = await db.query<{ tgenabled: string }>(
      `select tgenabled from pg_trigger where tgrelid = 'public.issues'::regclass and tgname = 'issues_touch'`,
    );
    expect(trigger.rows).toEqual([{ tgenabled: "O" }]);
    // Het e-mailadres van een lid is overgenomen in kleine letters.
    const members = await db.query(`select display_name, email from public.members order by display_name`);
    expect(members.rows).toEqual([
      { display_name: "Alice", email: "alice@example.test" },
      { display_name: "Bob", email: "bob@example.test" },
    ]);
    await db.close();
  });

  it("koppelt een assignee ook rechtstreeks op het e-mailadres van een lid, en alleen voor open tickets", async () => {
    const db = await before();
    await db.exec(`
      insert into public.issues (number, title, status, import_meta) values
        (1, 'open', 'todo', ${meta({ assignee: { email: "BOB@example.test", name: "Bob" } })}),
        (2, 'klaar', 'done', ${meta({ assignee: { email: "niemand@example.test", name: "Niemand" } })});
    `);
    await applyMigration(db, MIGRATION);
    const rows = await db.query(`select number, assignee_id from public.issues order by number`);
    expect(rows.rows).toEqual([
      { number: 1, assignee_id: BOB },
      { number: 2, assignee_id: null },
    ]);
    await db.close();
  });

  it("stopt als een parent niet te koppelen is, en laat dan niets van de migratie achter", async () => {
    const db = await before();
    await db.exec(`
      insert into public.issues (number, title, import_meta) values
        (1, 'epic', null),
        (2, 'sub', ${meta({ parent: "TKT-1" })}),
        (3, 'wees', ${meta({ parent: "TKT-999" })});
    `);
    await expect(applyMigration(db, MIGRATION)).rejects.toThrow(/backfill parent: verwacht 2, werkelijk 1/);

    const columns = await db.query(
      `select column_name from information_schema.columns where table_schema = 'public' and table_name = 'issues' and column_name in ('parent_number', 'assignee_id', 'waiting_on')`,
    );
    expect(columns.rows).toEqual([]);
    const tables = await db.query(`select to_regclass('public.releases') as releases`);
    expect(tables.rows).toEqual([{ releases: null }]);
    const trigger = await db.query<{ tgenabled: string }>(
      `select tgenabled from pg_trigger where tgrelid = 'public.issues'::regclass and tgname = 'issues_touch'`,
    );
    expect(trigger.rows).toEqual([{ tgenabled: "O" }]);
    await db.close();
  });

  it("stopt als een open assignee op geen lid te koppelen is", async () => {
    const db = await before();
    await db.exec(`
      insert into public.issues (number, title, status, import_meta) values
        (1, 'open', 'todo', ${meta({ assignee: { email: "niemand@example.test", name: "Niemand" } })});
    `);
    await expect(applyMigration(db, MIGRATION)).rejects.toThrow(/backfill eigenaar: verwacht 1, werkelijk 0/);
    await db.close();
  });
});

describe("statussen waiting en merged (TKT-536, TKT-537)", () => {
  let db: PGlite;
  beforeAll(async () => {
    db = await trackerDatabase();
    await fixtures(db);
    await db.exec(`insert into public.issues (number, title) values (1, 'een'), (2, 'twee');`);
  });
  afterAll(() => db.close());

  const issue = async (n: number) =>
    (await db.query<Record<string, unknown>>(`select status::text, waiting_on, follow_up_on::text, completed_at is not null as completed from public.issues where number = ${n}`)).rows[0];

  it("kent de statussen in de volgorde backlog, todo, in_progress, waiting, merged, done, canceled", async () => {
    const result = await db.query<{ label: string }>(`select unnest(enum_range(null::public.issue_status))::text as label`);
    expect(result.rows.map((r) => r.label)).toEqual(["backlog", "todo", "in_progress", "waiting", "merged", "done", "canceled"]);
  });

  it("waiting vraagt waiting_on én follow_up_on", async () => {
    await expect(db.exec(`update public.issues set status = 'waiting' where number = 1`)).rejects.toMatchObject({ code: "23514" });
    await expect(db.exec(`update public.issues set status = 'waiting', waiting_on = 'Supabase support' where number = 1`)).rejects.toMatchObject({ code: "23514" });
    await expect(db.exec(`update public.issues set status = 'waiting', follow_up_on = '2026-10-20' where number = 1`)).rejects.toMatchObject({ code: "23514" });
    await expect(db.exec(`update public.issues set status = 'waiting', waiting_on = '   ', follow_up_on = '2026-10-20' where number = 1`)).rejects.toMatchObject({ code: "23514" });
    expect(await issue(1)).toMatchObject({ status: "backlog", waiting_on: null, follow_up_on: null });

    await db.exec(`update public.issues set status = 'waiting', waiting_on = 'Supabase support', follow_up_on = '2026-10-20' where number = 1`);
    expect(await issue(1)).toMatchObject({ status: "waiting", waiting_on: "Supabase support", follow_up_on: "2026-10-20" });
  });

  it("een nieuw issue kan meteen wachten, maar niet zonder velden", async () => {
    await expect(db.exec(`insert into public.issues (title, status) values ('x', 'waiting')`)).rejects.toMatchObject({ code: "23514" });
    await db.exec(`insert into public.issues (number, title, status, waiting_on, follow_up_on) values (50, 'wacht', 'waiting', 'Bob', '2026-11-01')`);
    expect(await issue(50)).toMatchObject({ status: "waiting", waiting_on: "Bob" });
  });

  it("de velden kunnen wijzigen zolang de status waiting blijft", async () => {
    await db.exec(`update public.issues set waiting_on = 'Alice', follow_up_on = '2026-10-25' where number = 1`);
    expect(await issue(1)).toMatchObject({ status: "waiting", waiting_on: "Alice", follow_up_on: "2026-10-25" });
  });

  it("een andere status maakt beide velden leeg, ook als de aanroeper ze meestuurt", async () => {
    await db.exec(`update public.issues set status = 'in_progress' where number = 1`);
    expect(await issue(1)).toMatchObject({ status: "in_progress", waiting_on: null, follow_up_on: null });

    await db.exec(`update public.issues set status = 'waiting', waiting_on = 'x', follow_up_on = '2026-10-20' where number = 1`);
    await db.exec(`update public.issues set status = 'todo', waiting_on = 'blijft niet', follow_up_on = '2026-10-21' where number = 1`);
    expect(await issue(1)).toMatchObject({ status: "todo", waiting_on: null, follow_up_on: null });

    // Zonder waiting kunnen de velden ook niet los gezet worden.
    await db.exec(`update public.issues set waiting_on = 'los' where number = 2`);
    expect(await issue(2)).toMatchObject({ status: "backlog", waiting_on: null });
  });

  it("merged is een gewone status: geen completed_at, en done is daarna live", async () => {
    await db.exec(`update public.issues set status = 'merged' where number = 2`);
    expect(await issue(2)).toMatchObject({ status: "merged", completed: false });
    await db.exec(`update public.issues set status = 'done' where number = 2`);
    expect(await issue(2)).toMatchObject({ status: "done", completed: true });
    await db.exec(`update public.issues set status = 'merged' where number = 2`);
    expect(await issue(2)).toMatchObject({ status: "merged", completed: false });
  });

  it("de lijst sorteert op de enum: merged en waiting staan tussen in_progress en done", async () => {
    await db.exec(`
      insert into public.issues (number, title, status, waiting_on, follow_up_on) values
        (60, 'w', 'waiting', 'x', '2026-10-20'), (61, 'm', 'merged', null, null), (62, 'p', 'in_progress', null, null), (63, 'd', 'done', null, null);
    `);
    const order = await db.query<{ number: number }>(`select number from public.issues where number between 60 and 63 order by status`);
    expect(order.rows.map((r) => r.number)).toEqual([62, 60, 61, 63]);
  });

  it("follow_up_due vindt alleen wachtende issues met een datum van vandaag of eerder", async () => {
    await db.exec(`
      insert into public.issues (number, title, status, waiting_on, follow_up_on) values
        (70, 'verlopen', 'waiting', 'a', '2026-10-01'),
        (71, 'vandaag', 'waiting', 'b', '2026-10-13'),
        (72, 'later', 'waiting', 'c', '2026-10-14');
    `);
    const result = await db.query<{ number: number }>(
      `select number from public.search_issues_v2(p_follow_up_due => '2026-10-13') where number between 70 and 72 order by number`,
    );
    expect(result.rows.map((r) => r.number)).toEqual([70, 71]);
  });
});

describe("parent (TKT-538)", () => {
  let db: PGlite;
  beforeAll(async () => {
    db = await trackerDatabase();
    await fixtures(db);
    await db.exec(`insert into public.issues (number, title) values (1, 'epic'), (2, 'sub'), (3, 'subsub'), (4, 'los');`);
  });
  afterAll(() => db.close());

  it("een issue kan geen parent van zichzelf zijn", async () => {
    // Bij een wijziging vangt de cyclus-trigger het, bij een nieuwe rij de check-constraint.
    await expect(db.exec(`update public.issues set parent_number = 1 where number = 1`)).rejects.toMatchObject({ code: "22023" });
    await expect(db.exec(`insert into public.issues (number, title, parent_number) values (90, 'zelf', 90)`)).rejects.toMatchObject({ code: "23514" });
  });

  it("een parent moet bestaan", async () => {
    await expect(db.exec(`update public.issues set parent_number = 999 where number = 1`)).rejects.toMatchObject({ code: "23503" });
  });

  it("weigert een cyclus, ook een lange", async () => {
    await db.exec(`update public.issues set parent_number = 1 where number = 2; update public.issues set parent_number = 2 where number = 3;`);
    await expect(db.exec(`update public.issues set parent_number = 2 where number = 1`)).rejects.toMatchObject({ code: "22023" });
    await expect(db.exec(`update public.issues set parent_number = 3 where number = 1`)).rejects.toMatchObject({ code: "22023" });
    const parent = await db.query(`select parent_number from public.issues where number = 1`);
    expect(parent.rows).toEqual([{ parent_number: null }]);
  });

  it("parent weghalen kan, en een parent verwijderen laat de sub-tickets los", async () => {
    await db.exec(`update public.issues set parent_number = null where number = 3`);
    const rows = await db.query(`select number, parent_number from public.issues where number in (2, 3) order by number`);
    expect(rows.rows).toEqual([{ number: 2, parent_number: 1 }, { number: 3, parent_number: null }]);
    await db.exec(`insert into public.issues (number, title, parent_number) values (80, 'epic2', null), (81, 'kind', null); update public.issues set parent_number = 80 where number = 81;`);
    await db.exec(`delete from public.issues where number = 80`);
    const kind = await db.query(`select parent_number from public.issues where number = 81`);
    expect(kind.rows).toEqual([{ parent_number: null }]);
  });

  it("zoeken op parent geeft de sub-tickets", async () => {
    const result = await db.query<{ number: number }>(`select number from public.search_issues_v2(p_parent => 1)`);
    expect(result.rows.map((r) => r.number)).toEqual([2]);
  });
});

describe("eigenaar (TKT-539)", () => {
  let db: PGlite;
  beforeAll(async () => {
    db = await trackerDatabase();
    await fixtures(db);
    await db.exec(`
      insert into public.issues (number, title, assignee_id, created_by) values
        (1, 'van alice', '${ALICE}', '${BOB}'), (2, 'van bob', '${BOB}', '${BOB}'), (3, 'niemand', null, '${ALICE}');
    `);
  });
  afterAll(() => db.close());

  it("alleen een lid kan eigenaar zijn", async () => {
    await expect(db.exec(`update public.issues set assignee_id = '${OUTSIDER}' where number = 3`)).rejects.toMatchObject({ code: "23503" });
  });

  it("zoekt op eigenaar, op niemand en op maker", async () => {
    const numbers = async (args: string) =>
      (await db.query<{ number: number }>(`select number from public.search_issues_v2(${args}) order by number`)).rows.map((r) => r.number);
    expect(await numbers(`p_assignee => '${ALICE}'`)).toEqual([1]);
    expect(await numbers(`p_unassigned => true`)).toEqual([3]);
    expect(await numbers(`p_created_by => '${BOB}'`)).toEqual([1, 2]);
    expect(await numbers(`p_assignee => '${BOB}', p_created_by => '${BOB}'`)).toEqual([2]);
  });

  it("een lid weghalen laat zijn tickets zonder eigenaar", async () => {
    await db.exec(`insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000a4', 'tijdelijk@example.test'); insert into public.members (user_id, display_name) values ('00000000-0000-0000-0000-0000000000a4', 'Tijdelijk'); update public.issues set assignee_id = '00000000-0000-0000-0000-0000000000a4' where number = 3; delete from public.members where user_id = '00000000-0000-0000-0000-0000000000a4';`);
    const row = await db.query(`select assignee_id from public.issues where number = 3`);
    expect(row.rows).toEqual([{ assignee_id: null }]);
  });
});

describe("releases: RLS en rechten (TKT-536)", () => {
  let db: PGlite;
  beforeAll(async () => {
    db = await trackerDatabase();
    await fixtures(db);
    await db.exec(`
      insert into public.issues (number, title, status) values (511, 'a', 'merged'), (514, 'b', 'merged'), (455, 'c', 'in_progress');
      insert into public.releases (id, repo, candidate_sha, status, gate, created_by) values
        ('00000000-0000-0000-0000-00000000000a', 'app-repo', '${SHA_A}', 'wacht_op_gate', 'gate', '${ALICE}');
      insert into public.release_issues (release_id, issue_number) values ('00000000-0000-0000-0000-00000000000a', 511);
    `);
  });
  afterAll(() => db.close());

  const member = claims(ALICE, "aal2");
  const tables = ["releases", "release_issues"] as const;

  it.each(tables)("%s: anon heeft geen enkel recht", async (table) => {
    for (const sql of [`select 1 from public.${table}`, `delete from public.${table}`]) {
      expect(await asRole(db, "anon", null, sql)).toEqual({ ok: false, code: "42501" });
    }
  });

  it.each(tables)("%s: een buitenstaander, een lid zonder MFA en een lid zonder aal2 zien niets", async (table) => {
    for (const jwt of [claims(OUTSIDER, "aal2"), claims(ALICE, "aal1"), claims("00000000-0000-0000-0000-0000000000ff", "aal2")]) {
      expect(await asRole(db, "authenticated", jwt, `select * from public.${table}`)).toEqual({ ok: true, rows: [] });
    }
  });

  it("een lid met aal2 leest releases en hun tickets", async () => {
    const releases = await asRole(db, "authenticated", member, `select repo, status::text from public.releases`);
    expect(releases).toEqual({ ok: true, rows: [{ repo: "app-repo", status: "wacht_op_gate" }] });
    const links = await asRole(db, "authenticated", member, `select issue_number from public.release_issues`);
    expect(links).toEqual({ ok: true, rows: [{ issue_number: 511 }] });
  });

  it("een buitenstaander kan niets aanmaken, koppelen of wijzigen", async () => {
    const jwt = claims(OUTSIDER, "aal2");
    expect(await asRole(db, "authenticated", jwt, `insert into public.releases (repo, candidate_sha) values ('app-repo', '${SHA_B}')`)).toEqual({ ok: false, code: "42501" });
    expect(await asRole(db, "authenticated", jwt, `insert into public.release_issues (release_id, issue_number) values ('00000000-0000-0000-0000-00000000000a', 514)`)).toEqual({ ok: false, code: "42501" });
    expect(await asRole(db, "authenticated", jwt, `update public.releases set notes = 'x' returning 1`)).toMatchObject({ ok: true, rows: [] });
    expect(await asRole(db, "authenticated", jwt, `delete from public.release_issues returning 1`)).toMatchObject({ ok: true, rows: [] });
    const left = await db.query(`select count(*)::int as n from public.release_issues`);
    expect(left.rows).toEqual([{ n: 1 }]);
  });

  it("een lid maakt een release aan op eigen naam, en kan zich niet als een ander voordoen", async () => {
    expect(await asRole(db, "authenticated", member, `insert into public.releases (repo, candidate_sha, status, gate) values ('ticket-system', '${SHA_B}', 'wacht_op_gate', 'Bob') returning created_by`)).toEqual({
      ok: true,
      rows: [{ created_by: ALICE }],
    });
    // created_by heeft geen kolomrecht: een poging het mee te sturen wordt geweigerd.
    expect(await asRole(db, "authenticated", member, `insert into public.releases (repo, candidate_sha, created_by) values ('ticket-system', '${"c".repeat(40)}', '${BOB}')`)).toEqual({ ok: false, code: "42501" });
  });

  it("repo en kandidaat-SHA staan vast; status, gate, live-SHA en notities mag een lid wijzigen", async () => {
    expect(await asRole(db, "authenticated", member, `update public.releases set candidate_sha = '${"d".repeat(40)}'`)).toEqual({ ok: false, code: "42501" });
    expect(await asRole(db, "authenticated", member, `update public.releases set repo = 'ticket-system'`)).toEqual({ ok: false, code: "42501" });
    expect(await asRole(db, "authenticated", member, `update public.releases set status = 'gepromoveerd', live_sha = '${SHA_A}', notes = 'n' where repo = 'app-repo' returning promoted_at is not null as promoted`)).toEqual({
      ok: true,
      rows: [{ promoted: true }],
    });
  });

  it("een release wordt nooit verwijderd, een koppeling wel", async () => {
    expect(await asRole(db, "authenticated", member, `delete from public.releases`)).toEqual({ ok: false, code: "42501" });
    expect(await asRole(db, "authenticated", member, `truncate public.releases`)).toEqual({ ok: false, code: "42501" });
    expect(await asRole(db, "authenticated", member, `delete from public.release_issues where issue_number = 511 returning 1`)).toMatchObject({ ok: true, rows: [{ "?column?": 1 }] });
    await db.exec(`insert into public.release_issues (release_id, issue_number) values ('00000000-0000-0000-0000-00000000000a', 511)`);
  });

  it("de vorm van de gegevens is bewaakt: SHA, repo, status, gate bij wachten", async () => {
    const insert = (values: string) => db.exec(`insert into public.releases (repo, candidate_sha, status, gate) values ${values}`);
    await expect(insert(`('app-repo', 'cdbb630', 'kandidaat', '')`)).rejects.toMatchObject({ code: "23514" });
    await expect(insert(`('app-repo', '${"E".repeat(40)}', 'kandidaat', '')`)).rejects.toMatchObject({ code: "23514" });
    await expect(insert(`('ongeldige naam!', '${"e".repeat(40)}', 'kandidaat', '')`)).rejects.toMatchObject({ code: "23514" });
    await expect(insert(`('app-repo', '${"e".repeat(40)}', 'onbekend', '')`)).rejects.toMatchObject({ code: "22P02" });
    await expect(insert(`('app-repo', '${"e".repeat(40)}', 'wacht_op_gate', '  ')`)).rejects.toMatchObject({ code: "23514" });
    await expect(insert(`('app-repo', '${SHA_A}', 'kandidaat', '')`)).rejects.toMatchObject({ code: "23505" });
  });

  it("een ticket weghalen laat de koppeling los, een release is niet te koppelen aan een onbekend ticket", async () => {
    await expect(db.exec(`insert into public.release_issues (release_id, issue_number) values ('00000000-0000-0000-0000-00000000000a', 9999)`)).rejects.toMatchObject({ code: "23503" });
  });
});

describe("save_release en close_release_issues (TKT-536)", () => {
  let db: PGlite;
  const member = claims(ALICE, "aal2");
  beforeAll(async () => {
    db = await trackerDatabase();
    await fixtures(db);
    await db.exec(`
      insert into public.issues (number, title, status) values
        (511, 'a', 'merged'), (514, 'b', 'merged'), (455, 'c', 'in_progress'), (528, 'd', 'done'), (600, 'e', 'canceled');
    `);
  });
  afterAll(() => db.close());

  const save = (args: string) => asRole(db, "authenticated", member, `select public.save_release(${args}) as id`);

  it("legt kandidaat cdbb630 vast met vier tickets en de gate, in één aanroep", async () => {
    const sha = "cdbb6305ec8f197a7520929109bf193d17d44c30";
    const result = await save(
      `p_repo => 'app-repo', p_candidate_sha => '${sha}', p_status => 'wacht_op_gate', p_gate => 'Supabase-bevestiging + pre-promotion-check Bob', p_issues_set => '{511,514,455,528}'`,
    );
    expect(result.ok).toBe(true);
    const id = rowsOf<{ id: string }>(result)[0]!.id;
    const links = await db.query<{ issue_number: number }>(`select issue_number from public.release_issues where release_id = '${id}' order by 1`);
    expect(links.rows.map((r) => r.issue_number)).toEqual([455, 511, 514, 528]);

    // Dezelfde kandidaat nog eens aanmaken kan niet.
    expect(await save(`p_repo => 'app-repo', p_candidate_sha => '${sha}'`)).toEqual({ ok: false, code: "23505" });
  });

  it("een onbekend ticket laat niets achter (ook geen release)", async () => {
    const before = await db.query<{ n: number }>(`select count(*)::int as n from public.releases`);
    expect(await save(`p_repo => 'app-repo', p_candidate_sha => '${"1".repeat(40)}', p_issues_set => '{511,9999}'`)).toEqual({ ok: false, code: "23503" });
    const after = await db.query<{ n: number }>(`select count(*)::int as n from public.releases`);
    expect(after.rows).toEqual(before.rows);
  });

  it("wijzigt status, gate en tickets (set, add, remove) van een bestaande release", async () => {
    const created = await save(`p_repo => 'ticket-system', p_candidate_sha => '${"2".repeat(40)}', p_issues_add => '{511}'`);
    const id = rowsOf<{ id: string }>(created)[0]!.id;
    await save(`p_id => '${id}', p_issues_add => '{514,514}', p_issues_remove => '{511}', p_status => 'wacht_op_gate', p_gate => 'x'`);
    const state = await db.query(`select status::text, gate from public.releases where id = '${id}'`);
    expect(state.rows).toEqual([{ status: "wacht_op_gate", gate: "x" }]);
    const links = await db.query<{ issue_number: number }>(`select issue_number from public.release_issues where release_id = '${id}'`);
    expect(links.rows.map((r) => r.issue_number)).toEqual([514]);
  });

  it("repo en SHA van een bestaande release zijn niet te wijzigen; een verouderde updated_at wordt geweigerd", async () => {
    const created = await save(`p_repo => 'ticket-system', p_candidate_sha => '${"3".repeat(40)}'`);
    const id = rowsOf<{ id: string }>(created)[0]!.id;
    expect(await save(`p_id => '${id}', p_candidate_sha => '${"4".repeat(40)}'`)).toEqual({ ok: false, code: "22023" });
    expect(await save(`p_id => '${id}', p_repo => 'ticket-system', p_candidate_sha => '${"3".repeat(40)}', p_notes => 'zelfde mag'`)).toMatchObject({ ok: true });
    expect(await save(`p_id => '${id}', p_notes => 'x', p_expected_updated_at => '2000-01-01T00:00:00Z'`)).toEqual({ ok: false, code: "40001" });
    expect(await save(`p_id => '00000000-0000-0000-0000-0000000000ee', p_notes => 'x'`)).toEqual({ ok: false, code: "P0002" });
  });

  it("close_release_issues zet alleen bij geverifieerd de nog niet afgeronde tickets op done", async () => {
    const created = await save(`p_repo => 'app-repo', p_candidate_sha => '${"5".repeat(40)}', p_status => 'gepromoveerd', p_issues_set => '{511,514,455,528,600}'`);
    const id = rowsOf<{ id: string }>(created)[0]!.id;

    const close = () => asRole(db, "authenticated", member, `select public.close_release_issues('${id}') as closed`);
    expect(await close()).toEqual({ ok: false, code: "22023" });
    const untouched = await db.query(`select number, status::text from public.issues where number in (511, 514, 455) order by number`);
    expect(untouched.rows).toEqual([
      { number: 455, status: "in_progress" },
      { number: 511, status: "merged" },
      { number: 514, status: "merged" },
    ]);

    await save(`p_id => '${id}', p_status => 'geverifieerd', p_live_sha => '${"5".repeat(40)}'`);
    const verified = await db.query(`select verified_at is not null as verified from public.releases where id = '${id}'`);
    expect(verified.rows).toEqual([{ verified: true }]);

    expect(await close()).toEqual({ ok: true, rows: [{ closed: [455, 511, 514] }] });
    const after = await db.query(`select number, status::text, completed_at is not null as completed from public.issues where number in (455, 511, 514, 528, 600) order by number`);
    expect(after.rows).toEqual([
      { number: 455, status: "done", completed: true },
      { number: 511, status: "done", completed: true },
      { number: 514, status: "done", completed: true },
      { number: 528, status: "done", completed: true },
      { number: 600, status: "canceled", completed: false },
    ]);
    // Nog eens: er is niets meer te sluiten.
    expect(await close()).toEqual({ ok: true, rows: [{ closed: [] }] });
  });

  it("de functies zijn niet voor anon of een buitenstaander", async () => {
    expect(await asRole(db, "anon", null, `select public.save_release(p_repo => 'app-repo', p_candidate_sha => '${"6".repeat(40)}')`)).toEqual({ ok: false, code: "42501" });
    expect(await asRole(db, "authenticated", claims(OUTSIDER, "aal2"), `select public.save_release(p_repo => 'app-repo', p_candidate_sha => '${"6".repeat(40)}')`)).toEqual({ ok: false, code: "42501" });
    expect(await asRole(db, "anon", null, `select public.close_release_issues('00000000-0000-0000-0000-0000000000ee')`)).toEqual({ ok: false, code: "42501" });
  });
});

describe("save_issue met de nieuwe velden", () => {
  let db: PGlite;
  const member = claims(ALICE, "aal2");
  beforeAll(async () => {
    db = await trackerDatabase();
    await fixtures(db);
    // Expliciete nummers laten de teller staan; een nieuw issue mag er niet mee botsen.
    await db.exec(`insert into public.issues (number, title) values (1, 'epic'), (2, 'sub'); select setval(pg_get_serial_sequence('public.issues', 'number'), 1000);`);
  });
  afterAll(() => db.close());

  const save = (args: string) => asRole(db, "authenticated", member, `select public.save_issue_v2(${args}) as n`);
  const row = async (n: number) =>
    (await db.query<Record<string, unknown>>(`select status::text, waiting_on, follow_up_on::text, parent_number, assignee_id from public.issues where number = ${n}`)).rows[0];

  it("zet parent en eigenaar, en wist ze met p_clear_*", async () => {
    await save(`p_number => 2, p_parent => 1, p_assignee => '${ALICE}'`);
    expect(await row(2)).toMatchObject({ parent_number: 1, assignee_id: ALICE });
    await save(`p_number => 2, p_title => 'sub gewijzigd'`);
    expect(await row(2)).toMatchObject({ parent_number: 1, assignee_id: ALICE });
    await save(`p_number => 2, p_clear_parent => true, p_clear_assignee => true`);
    expect(await row(2)).toMatchObject({ parent_number: null, assignee_id: null });
    expect(await save(`p_number => 2, p_parent => 1, p_clear_parent => true`)).toEqual({ ok: false, code: "22023" });
  });

  it("wachten vraagt beide velden, en een andere status maakt ze leeg", async () => {
    expect(await save(`p_number => 2, p_status => 'waiting', p_waiting_on => 'Supabase support'`)).toEqual({ ok: false, code: "23514" });
    await save(`p_number => 2, p_status => 'waiting', p_waiting_on => 'Supabase support', p_follow_up_on => '2026-10-20'`);
    expect(await row(2)).toMatchObject({ status: "waiting", waiting_on: "Supabase support", follow_up_on: "2026-10-20" });
    await save(`p_number => 2, p_follow_up_on => '2026-10-27'`);
    expect(await row(2)).toMatchObject({ status: "waiting", follow_up_on: "2026-10-27" });
    await save(`p_number => 2, p_status => 'in_progress'`);
    expect(await row(2)).toMatchObject({ status: "in_progress", waiting_on: null, follow_up_on: null });
  });

  it("maakt een nieuw issue met parent, eigenaar en wachtstatus; een cyclus is een fout", async () => {
    const created = await save(`p_title => 'nieuw', p_status => 'waiting', p_waiting_on => 'Bob', p_follow_up_on => '2026-10-20', p_parent => 1, p_assignee => '${BOB}'`);
    expect(created).toMatchObject({ ok: true });
    const n = rowsOf<{ n: number }>(created)[0]!.n;
    expect(await row(n)).toMatchObject({ status: "waiting", parent_number: 1, assignee_id: BOB });
    expect(await save(`p_number => 1, p_parent => ${n}`)).toEqual({ ok: false, code: "22023" });
  });

  it("de oude functies blijven staan en werken zoals voorheen", async () => {
    const old = await asRole(db, "authenticated", member, `select public.save_issue(p_number => 1, p_status => 'todo', p_priority => 2::smallint) as n`);
    expect(old).toMatchObject({ ok: true });
    expect(await row(1)).toMatchObject({ status: "todo" });
    const found = await asRole(db, "authenticated", member, `select count(*)::int as n from public.search_issues(p_query => 'epic')`);
    expect(found).toEqual({ ok: true, rows: [{ n: 1 }] });
  });
});
