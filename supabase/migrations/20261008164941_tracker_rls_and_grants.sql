-- Fase 1: toegang tot de tracker.
--
-- Regel: alleen een account op de allowlist (public.members) dat met TOTP-MFA
-- is ingelogd (JWT-claim aal = aal2) komt erin. Wie niet meetelt krijgt geen
-- rij en geen foutmelding die iets verraadt; anon krijgt niets, ook geen grant.
--
-- Alleen toepassen op het eigen tracker-project, nooit op een ander project.

-- Waarom ook de grants hier staan: de default privileges van dit project geven
-- anon, authenticated en service_role op nieuwe tabellen van postgres standaard
-- TRUNCATE, REFERENCES, TRIGGER en MAINTAIN, maar geen SELECT/INSERT/UPDATE/
-- DELETE. TRUNCATE omzeilt RLS. Daarom trekt deze migratie eerst alles in en
-- geeft daarna per tabel precies wat nodig is.
revoke all on table
  public.members, public.issues, public.labels,
  public.issue_labels, public.relations, public.comments
from public, anon, authenticated, service_role;

-- De poortwachter. SECURITY DEFINER omdat een policy op public.members die zelf
-- members leest anders in zichzelf terugloopt. Staat in app_private, krijgt geen
-- schema-USAGE voor anon/authenticated, en een policy controleert alleen
-- EXECUTE op de functie, niet USAGE op het schema.
create function app_private.is_active_member() returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2'
     and exists (
       select 1 from public.members m where m.user_id = (select auth.uid())
     );
$$;

revoke all on function app_private.is_active_member() from public;
grant execute on function app_private.is_active_member() to authenticated;

-- RLS aan op elke tabel (staat projectbreed ook automatisch aan; expliciet
-- omdat een migratie niet van die instelling mag afhangen).
alter table public.members enable row level security;
alter table public.issues enable row level security;
alter table public.labels enable row level security;
alter table public.issue_labels enable row level security;
alter table public.relations enable row level security;
alter table public.comments enable row level security;

-- members: lezen, nooit schrijven via de API.
create policy members_select on public.members
  for select to authenticated
  using ((select app_private.is_active_member()));

-- issues: geen delete (een issue vervalt via status canceled).
create policy issues_select on public.issues
  for select to authenticated
  using ((select app_private.is_active_member()));

create policy issues_insert on public.issues
  for insert to authenticated
  with check (
    (select app_private.is_active_member())
    and created_by = (select auth.uid())
  );

create policy issues_update on public.issues
  for update to authenticated
  using ((select app_private.is_active_member()))
  with check ((select app_private.is_active_member()));

-- labels
create policy labels_select on public.labels
  for select to authenticated
  using ((select app_private.is_active_member()));

create policy labels_insert on public.labels
  for insert to authenticated
  with check ((select app_private.is_active_member()));

create policy labels_update on public.labels
  for update to authenticated
  using ((select app_private.is_active_member()))
  with check ((select app_private.is_active_member()));

create policy labels_delete on public.labels
  for delete to authenticated
  using ((select app_private.is_active_member()));

-- issue_labels
create policy issue_labels_select on public.issue_labels
  for select to authenticated
  using ((select app_private.is_active_member()));

create policy issue_labels_insert on public.issue_labels
  for insert to authenticated
  with check ((select app_private.is_active_member()));

create policy issue_labels_delete on public.issue_labels
  for delete to authenticated
  using ((select app_private.is_active_member()));

-- relations
create policy relations_select on public.relations
  for select to authenticated
  using ((select app_private.is_active_member()));

create policy relations_insert on public.relations
  for insert to authenticated
  with check ((select app_private.is_active_member()));

create policy relations_delete on public.relations
  for delete to authenticated
  using ((select app_private.is_active_member()));

-- comments: iedereen leest, schrijven en wijzigen alleen als jezelf.
create policy comments_select on public.comments
  for select to authenticated
  using ((select app_private.is_active_member()));

create policy comments_insert on public.comments
  for insert to authenticated
  with check (
    (select app_private.is_active_member())
    and author_id = (select auth.uid())
  );

create policy comments_update on public.comments
  for update to authenticated
  using (
    (select app_private.is_active_member())
    and author_id = (select auth.uid())
  )
  with check (
    (select app_private.is_active_member())
    and author_id = (select auth.uid())
  );

create policy comments_delete on public.comments
  for delete to authenticated
  using (
    (select app_private.is_active_member())
    and author_id = (select auth.uid())
  );

-- Grants. Kolomrechten houden vast wat een gebruiker nooit mag zetten:
-- number, created_by/author_id (komen uit de default auth.uid()), de
-- tijdstempels en alles wat bij de import hoort.
grant select on public.members to authenticated;

grant select on public.issues to authenticated;
grant insert (title, description, status, priority) on public.issues to authenticated;
grant update (title, description, status, priority) on public.issues to authenticated;

grant select, delete on public.labels to authenticated;
grant insert (name, color, description) on public.labels to authenticated;
grant update (name, color, description) on public.labels to authenticated;

grant select, insert, delete on public.issue_labels to authenticated;

grant select, delete on public.relations to authenticated;
grant insert (from_issue, to_issue, type) on public.relations to authenticated;

grant select, delete on public.comments to authenticated;
grant insert (issue_number, body) on public.comments to authenticated;
grant update (body) on public.comments to authenticated;

-- service_role (importscript en tests): data lezen en schrijven, geen TRUNCATE.
-- Het omzeilt RLS, dus de sleutel staat alleen in .env.local.
grant select, insert, update, delete on
  public.members, public.issues, public.labels,
  public.issue_labels, public.relations, public.comments
to service_role;
