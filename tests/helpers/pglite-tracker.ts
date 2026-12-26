import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

// Een echte Postgres (PGlite, in-process) met het echte tracker-schema, voor tests waar het
// gedrag in SQL zit: triggers (`app_private.touch_issue`), `on conflict`, tijdelijke tabellen.
//
// Wat hier uit Supabase nagemaakt is, en niets meer: de rollen anon/authenticated/
// service_role, `auth.users` (id, email), `auth.uid()` en `auth.jwt()`. Het schema zelf
// komt uit de migraties, zodat een wijziging daar ook hier doorkomt.

const MIGRATIONS = path.resolve(__dirname, "../../supabase/migrations");

// Het datamodel, de poortwachter, de MCP-functies en de release-/wacht-/parent-/eigenaarmigratie.
// De rest (oauth_grants, de RLS-hook) leest tabellen van Supabase Auth die hier niet bestaan;
// hun gedrag bewijzen supabase/tests/*.sql tegen een echt Supabase-project.
export const MIGRATIONS_USED = [
  "20261008163631_tracker_schema.sql",
  "20261008164941_tracker_rls_and_grants.sql",
  "20261009125217_mcp_rpcs.sql",
  "20261013113744_release_wait_parent_assignee.sql",
] as const;

const SUPABASE_STUBS = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text);
create function auth.jwt() returns jsonb language sql stable
  as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
-- Zoals de echte: de losse claim, anders de sub uit de JWT-claims.
create function auth.uid() returns uuid language sql stable
  as $$ select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), auth.jwt() ->> 'sub')::uuid $$;
-- Zoals op Supabase: de API-rollen mogen auth.uid() en auth.jwt() aanroepen (policies en
-- kolomstandaarden doen dat als de aanroeper).
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid(), auth.jwt() to anon, authenticated, service_role;
`;

/** Eén migratiebestand uitvoeren (als één transactie, zoals de MCP het ook doet). */
export async function applyMigration(db: PGlite, file: string): Promise<void> {
  await db.exec(readFileSync(path.join(MIGRATIONS, file), "utf8"));
}

/**
 * `through`: laatste migratie die wordt toegepast (standaard allemaal). Een test van de
 * backfill zet de database op de toestand vóór de migratie, vult hem en past die dan zelf toe.
 */
export async function trackerDatabase(options: { through?: (typeof MIGRATIONS_USED)[number] } = {}): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(SUPABASE_STUBS);
  const last = options.through ? MIGRATIONS_USED.indexOf(options.through) : MIGRATIONS_USED.length - 1;
  for (const file of MIGRATIONS_USED.slice(0, last + 1)) await applyMigration(db, file);
  return db;
}
