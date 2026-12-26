-- Release, wacht, parent en eigenaar in het datamodel. Eén migratie.
--
-- 536  status `merged` + tabellen `releases` en `release_issues`
-- 537  status `waiting` met `waiting_on` en `follow_up_on`
-- 538  `issues.parent_number` (hoofd- en sub-tickets), backfill uit import_meta
-- 539  `issues.assignee_id` (eigenaar), backfill uit import_meta voor open tickets
--
-- Alleen toepassen op het eigen tracker-project, nooit op een ander project.
--
-- Volgorde en waarom.
--   * Een nieuwe waarde van een bestaande enum is binnen dezelfde transactie nog niet
--     bruikbaar (55P04). Daarom verwijst niets in deze migratie naar 'waiting' of
--     'merged' als enumwaarde: constraints, de trigger en search_issues vergelijken
--     `status::text`. De waarden zelf zijn bruikbaar zodra de migratie is vastgelegd.
--   * save_issue en search_issues krijgen extra parameters. Dat kan niet onder dezelfde
--     naam: een nieuwe handtekening naast de oude geeft PostgREST een dubbelzinnige
--     overload (PGRST203), en de oude verwijderen vraagt een verwijder-opdracht voor een functie,
--     waarop de Supabase-MCP wacht op een bevestiging die in een autonome sessie niemand geeft
--     (AGENTS.md). Daarom zijn het nieuwe functies, save_issue_v2 en search_issues_v2;
--     de oude blijven ongemoeid en werken zoals voorheen. Nieuw argument = standaard
--     "niet wijzigen". Opruimen van de oude is een aparte, bewuste stap via de CLI.
--   * De backfills staan achteraan, na de kolommen en de bewaking. Elke backfill noemt
--     eerst het verwachte aantal (uit dezelfde bron), schrijft, telt het werkelijke
--     aantal en stopt bij een verschil: dan draait de hele migratie terug.
--
-- Rechten en RLS van de nieuwe tabellen volgen de bestaande regel: alleen een lid
-- (app_private.is_active_member(): aal2-sessie, of een clienttoken met grant, de
-- connector) komt erin; anon krijgt niets, ook geen grant.

-- 1. Statussen ----------------------------------------------------------------------

-- Volgorde: backlog, todo, in_progress, waiting, merged, done, canceled.
-- Done betekent vanaf nu "live en geverifieerd"; merged is "op main, nog niet live".
alter type public.issue_status add value if not exists 'waiting' after 'in_progress';
alter type public.issue_status add value if not exists 'merged' before 'done';

-- 2. Leden: e-mailadres -------------------------------------------------------------

-- De MCP-tool wijst een ticket toe op naam of e-mail van een lid. auth.users is niet
-- leesbaar voor leden, dus het adres staat ook hier. Alleen de eigenaar vult het
-- (zoals de rest van members); bestaande leden worden hieronder overgenomen.
alter table public.members
  add column email text
  check (email is null or (email = lower(email) and length(email) <= 320 and position('@' in email) > 1));
create unique index members_email_key on public.members (email) where email is not null;
comment on column public.members.email is
  'Kleine letters. Alleen om een eigenaar op e-mail te kunnen kiezen (MCP) en geïmporteerde assignees te koppelen; de login loopt via auth.users.';

update public.members m
   set email = lower(u.email)
  from auth.users u
 where u.id = m.user_id and u.email is not null;

-- 3. Issues: wacht, parent, eigenaar ----------------------------------------------

alter table public.issues
  add column waiting_on text
    check (waiting_on is null or length(btrim(waiting_on)) between 1 and 200),
  add column follow_up_on date,
  add column parent_number bigint references public.issues (number) on delete set null,
  add column assignee_id uuid references public.members (user_id) on delete set null;

-- Bij status waiting zijn beide velden verplicht, anders zijn ze leeg. De trigger
-- hieronder maakt ze leeg zodra de status iets anders wordt, nog vóór deze controle.
alter table public.issues
  add constraint issues_waiting_fields check (
    (status::text = 'waiting' and waiting_on is not null and follow_up_on is not null)
    or (status::text <> 'waiting' and waiting_on is null and follow_up_on is null)
  ),
  add constraint issues_parent_not_self check (parent_number is null or parent_number <> number);

comment on column public.issues.waiting_on is 'Waarop dit wacht (bijv. "Supabase support"). Verplicht bij status waiting, anders leeg.';
comment on column public.issues.follow_up_on is 'Datum waarop weer gekeken moet worden. Verplicht bij status waiting, anders leeg.';
comment on column public.issues.parent_number is 'Hoofdticket (epic). Geen cycli (trigger issues_parent_check); de UI toont één niveau.';
comment on column public.issues.assignee_id is 'Eigenaar: een lid. Wie het uitvoert (Code, Claude) staat als label "door: ...", niet hier.';

create index issues_parent_number_idx on public.issues (parent_number) where parent_number is not null;
create index issues_assignee_id_idx on public.issues (assignee_id) where assignee_id is not null;
create index issues_follow_up_on_idx on public.issues (follow_up_on) where follow_up_on is not null;

-- Tijdstempels en het leegmaken van de wachtvelden. Zelfde gedrag als voorheen, plus:
-- een status anders dan waiting laat waiting_on en follow_up_on altijd leeg (zowel bij
-- een nieuwe rij als bij een wijziging), ook als de aanroeper ze meestuurt.
create or replace function app_private.touch_issue() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status::text <> 'waiting' then
    new.waiting_on := null;
    new.follow_up_on := null;
  end if;

  if tg_op = 'INSERT' then
    if new.status = 'done' and new.completed_at is null then
      new.completed_at := now();
    end if;
    if new.status = 'canceled' and new.canceled_at is null then
      new.canceled_at := now();
    end if;
    return new;
  end if;

  if new.status is distinct from old.status then
    if new.completed_at is not distinct from old.completed_at then
      new.completed_at := case when new.status = 'done' then now() else null end;
    end if;
    if new.canceled_at is not distinct from old.canceled_at then
      new.canceled_at := case when new.status = 'canceled' then now() else null end;
    end if;
  end if;

  if new.updated_at is not distinct from old.updated_at
     and (to_jsonb(new) - 'updated_at') is distinct from (to_jsonb(old) - 'updated_at') then
    new.updated_at := now();
  end if;

  return new;
end;
$$;

-- Geen cycli: een issue mag niet onder zichzelf of onder een eigen sub-ticket hangen.
-- Dieper dan één niveau mag de database wel (een bronsysteem kan het hebben: geïmporteerde
-- tickets zijn sub-sub-tickets); de UI toont één niveau.
create function app_private.check_issue_parent() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.parent_number is not null and exists (
    with recursive up (number, parent_number, depth) as (
      select i.number, i.parent_number, 1
        from public.issues i
       where i.number = new.parent_number
      union all
      select i.number, i.parent_number, u.depth + 1
        from public.issues i
        join up u on i.number = u.parent_number
       where u.depth < 100
    )
    select 1 from up where up.number = new.number
  ) then
    raise exception 'issue % kan niet onder zichzelf of onder een eigen sub-ticket hangen', new.number
      using errcode = '22023';
  end if;
  return new;
end;
$$;

create trigger issues_parent_check
  before update of parent_number on public.issues
  for each row
  when (new.parent_number is distinct from old.parent_number)
  execute function app_private.check_issue_parent();

revoke all on function app_private.check_issue_parent() from public;

-- Kolomrechten: de nieuwe velden mag een lid zetten, net als titel en status.
grant insert (waiting_on, follow_up_on, parent_number, assignee_id) on public.issues to authenticated;
grant update (waiting_on, follow_up_on, parent_number, assignee_id) on public.issues to authenticated;

-- 4. Releases -----------------------------------------------------------------------

create type public.release_status as enum (
  'kandidaat', 'wacht_op_gate', 'gepromoveerd', 'geverifieerd', 'vervangen'
);

create table public.releases (
  id uuid primary key default gen_random_uuid(),
  repo text not null check (repo ~ '^[A-Za-z0-9._-]{1,100}$'),
  candidate_sha text not null check (candidate_sha ~ '^[0-9a-f]{40}$'),
  status public.release_status not null default 'kandidaat',
  gate text not null default '' check (length(gate) <= 2000),
  live_sha text check (live_sha is null or live_sha ~ '^[0-9a-f]{40}$'),
  notes text not null default '' check (length(notes) <= 100000),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  promoted_at timestamptz,
  verified_at timestamptz,
  constraint releases_repo_sha_key unique (repo, candidate_sha),
  constraint releases_gate_when_waiting check (status <> 'wacht_op_gate' or length(btrim(gate)) > 0)
);
comment on table public.releases is
  'Een kandidaat-release van een repo (een commit die de release-route krijgt; merged is niet live). Het kandidaat-SHA staat vast; wat live staat is live_sha.';
comment on column public.releases.gate is 'Waarop de release wacht, vrije tekst. Verplicht bij status wacht_op_gate.';
comment on column public.releases.live_sha is 'Wat na promotie daadwerkelijk live bleek (build-marker); leeg zolang niet gepromoveerd.';
comment on column public.releases.promoted_at is 'Gezet door een trigger bij de eerste keer gepromoveerd of geverifieerd.';
comment on column public.releases.verified_at is 'Gezet door een trigger bij de eerste keer geverifieerd.';

create index releases_status_idx on public.releases (status);
create index releases_created_at_idx on public.releases (created_at desc);
create index releases_created_by_idx on public.releases (created_by);

create table public.release_issues (
  release_id uuid not null references public.releases (id) on delete cascade,
  issue_number bigint not null references public.issues (number) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (release_id, issue_number)
);
create index release_issues_issue_number_idx on public.release_issues (issue_number);

create function app_private.touch_release() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    if new.status in ('gepromoveerd', 'geverifieerd') and new.promoted_at is null then
      new.promoted_at := now();
    end if;
    if new.status = 'geverifieerd' and new.verified_at is null then
      new.verified_at := now();
    end if;
  end if;

  if tg_op = 'UPDATE'
     and new.updated_at is not distinct from old.updated_at
     and (to_jsonb(new) - 'updated_at') is distinct from (to_jsonb(old) - 'updated_at') then
    new.updated_at := now();
  end if;
  return new;
end;
$$;

create trigger releases_touch
  before insert or update on public.releases
  for each row execute function app_private.touch_release();

revoke all on function app_private.touch_release() from public;

-- Zie 20261008164941: de default privileges geven TRUNCATE e.d. weg; eerst alles in.
revoke all on table public.releases, public.release_issues
from public, anon, authenticated, service_role;

alter table public.releases enable row level security;
alter table public.release_issues enable row level security;

-- releases: geen delete (een vervangen kandidaat krijgt status vervangen). Repo en
-- kandidaat-SHA staan vast; een typefout corrigeer je als service_role.
create policy releases_select on public.releases
  for select to authenticated
  using ((select app_private.is_active_member()));

create policy releases_insert on public.releases
  for insert to authenticated
  with check (
    (select app_private.is_active_member())
    and created_by = (select auth.uid())
  );

create policy releases_update on public.releases
  for update to authenticated
  using ((select app_private.is_active_member()))
  with check ((select app_private.is_active_member()));

create policy release_issues_select on public.release_issues
  for select to authenticated
  using ((select app_private.is_active_member()));

create policy release_issues_insert on public.release_issues
  for insert to authenticated
  with check ((select app_private.is_active_member()));

create policy release_issues_delete on public.release_issues
  for delete to authenticated
  using ((select app_private.is_active_member()));

grant select on public.releases to authenticated;
grant insert (repo, candidate_sha, status, gate, live_sha, notes) on public.releases to authenticated;
grant update (status, gate, live_sha, notes) on public.releases to authenticated;

grant select, insert, delete on public.release_issues to authenticated;

grant select, insert, update, delete on public.releases, public.release_issues to service_role;

-- 5. Functies voor de MCP-tools -----------------------------------------------------

-- save_issue_v2: save_issue zoals voorheen (zie 20261009125217), plus: waiting_on en follow_up_on,
-- parent en assignee. null laat een veld ongemoeid; parent en assignee halen je weg
-- met de bijbehorende p_clear_*. De wachtvelden maakt de trigger leeg als de status
-- iets anders dan waiting wordt.
create function public.save_issue_v2(
  p_number bigint default null,
  p_title text default null,
  p_description text default null,
  p_status public.issue_status default null,
  p_priority smallint default null,
  p_expected_updated_at timestamptz default null,
  p_labels_set uuid[] default null,
  p_labels_add uuid[] default null,
  p_labels_remove uuid[] default null,
  p_relations_add jsonb default null,
  p_relations_remove jsonb default null,
  p_waiting_on text default null,
  p_follow_up_on date default null,
  p_parent bigint default null,
  p_clear_parent boolean default false,
  p_assignee uuid default null,
  p_clear_assignee boolean default false
) returns bigint
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_number bigint;
  v_rel jsonb;
  v_kind text;
  v_other bigint;
  v_from bigint;
  v_to bigint;
  v_type public.relation_type;
  v_adding boolean;
begin
  if (p_clear_parent and p_parent is not null) or (p_clear_assignee and p_assignee is not null) then
    raise exception 'geef een waarde of wis hem, niet allebei' using errcode = '22023';
  end if;

  if p_number is null then
    if p_title is null then
      raise exception 'een nieuw issue heeft een titel nodig' using errcode = '22023';
    end if;
    if p_expected_updated_at is not null then
      raise exception 'p_expected_updated_at hoort bij een bestaand issue' using errcode = '22023';
    end if;
    insert into public.issues (
      title, description, status, priority, waiting_on, follow_up_on, parent_number, assignee_id
    )
    values (
      p_title, coalesce(p_description, ''), coalesce(p_status, 'backlog'), coalesce(p_priority, 0),
      p_waiting_on, p_follow_up_on, p_parent, p_assignee
    )
    returning number into v_number;
  else
    v_number := p_number;
    -- Vergrendelen, zodat de controle op updated_at en de wijziging één moment zijn.
    -- RLS geldt: wie het issue niet mag zien, vindt het niet.
    perform 1 from public.issues i where i.number = v_number for update;
    if not found then
      raise exception 'issue % niet gevonden', v_number using errcode = 'P0002';
    end if;

    if p_expected_updated_at is not null then
      perform 1 from public.issues i where i.number = v_number and i.updated_at = p_expected_updated_at;
      if not found then
        raise exception 'issue % is intussen gewijzigd', v_number using errcode = '40001';
      end if;
    end if;

    if p_title is not null or p_description is not null or p_status is not null or p_priority is not null
       or p_waiting_on is not null or p_follow_up_on is not null
       or p_parent is not null or p_clear_parent
       or p_assignee is not null or p_clear_assignee then
      update public.issues i set
        title = coalesce(p_title, i.title),
        description = coalesce(p_description, i.description),
        status = coalesce(p_status, i.status),
        priority = coalesce(p_priority, i.priority),
        waiting_on = coalesce(p_waiting_on, i.waiting_on),
        follow_up_on = coalesce(p_follow_up_on, i.follow_up_on),
        parent_number = case when p_clear_parent then null else coalesce(p_parent, i.parent_number) end,
        assignee_id = case when p_clear_assignee then null else coalesce(p_assignee, i.assignee_id) end
      where i.number = v_number;
    end if;
  end if;

  if p_labels_set is not null then
    delete from public.issue_labels il
      where il.issue_number = v_number and il.label_id <> all (p_labels_set);
  end if;
  if p_labels_remove is not null then
    delete from public.issue_labels il
      where il.issue_number = v_number and il.label_id = any (p_labels_remove);
  end if;
  insert into public.issue_labels (issue_number, label_id)
    select distinct v_number, l.id
    from unnest(coalesce(p_labels_set, '{}') || coalesce(p_labels_add, '{}')) as l(id)
    where not exists (
      select 1 from public.issue_labels il where il.issue_number = v_number and il.label_id = l.id
    );

  if p_relations_add is not null and jsonb_typeof(p_relations_add) <> 'array'
     or p_relations_remove is not null and jsonb_typeof(p_relations_remove) <> 'array' then
    raise exception 'relaties horen in een array' using errcode = '22023';
  end if;

  for v_rel, v_adding in
    select e.value, false from jsonb_array_elements(coalesce(p_relations_remove, '[]')) as e
    union all
    select e.value, true from jsonb_array_elements(coalesce(p_relations_add, '[]')) as e
  loop
    v_kind := v_rel ->> 'kind';
    if jsonb_typeof(v_rel -> 'issue') is distinct from 'number' then
      raise exception 'relatie zonder issuenummer' using errcode = '22023';
    end if;
    v_other := (v_rel ->> 'issue')::bigint;

    case v_kind
      when 'blocks' then v_from := v_number; v_to := v_other; v_type := 'blocks';
      when 'blocked_by' then v_from := v_other; v_to := v_number; v_type := 'blocks';
      when 'duplicate_of' then v_from := v_number; v_to := v_other; v_type := 'duplicate';
      when 'duplicated_by' then v_from := v_other; v_to := v_number; v_type := 'duplicate';
      when 'related' then v_from := least(v_number, v_other); v_to := greatest(v_number, v_other); v_type := 'related';
      else raise exception 'onbekend relatietype %', coalesce(v_kind, 'NULL') using errcode = '22023';
    end case;

    if v_adding then
      -- related is symmetrisch: een geïmporteerde rij kan ook (groot, klein) zijn.
      if not exists (
        select 1 from public.relations r
        where r.type = v_type
          and ((r.from_issue = v_from and r.to_issue = v_to)
               or (v_type = 'related' and r.from_issue = v_to and r.to_issue = v_from))
      ) then
        insert into public.relations (from_issue, to_issue, type) values (v_from, v_to, v_type);
      end if;
    else
      delete from public.relations r
        where r.type = v_type
          and ((r.from_issue = v_from and r.to_issue = v_to)
               or (v_type = 'related' and r.from_issue = v_to and r.to_issue = v_from));
    end if;
  end loop;

  return v_number;
end;
$$;

-- search_issues_v2: search_issues zoals voorheen, plus filters op parent, eigenaar (of juist niemand),
-- maker en opvolgen: p_follow_up_due = alle wachtende issues waarvan de opvolgdatum
-- die dag is of eerder. p_parent selecteert de sub-tickets van dat hoofdticket.
create function public.search_issues_v2(
  p_query text default null,
  p_statuses public.issue_status[] default null,
  p_priority smallint default null,
  p_label_id uuid default null,
  p_after_updated_at timestamptz default null,
  p_after_number bigint default null,
  p_limit integer default 50,
  p_parent bigint default null,
  p_assignee uuid default null,
  p_unassigned boolean default false,
  p_created_by uuid default null,
  p_follow_up_due date default null
) returns setof public.issues
language sql
stable
security invoker
set search_path = ''
as $$
  select i.*
  from public.issues i
  where (p_query is null
         or strpos(lower(i.title), lower(p_query)) > 0
         or strpos(lower(i.description), lower(p_query)) > 0)
    and (p_statuses is null or i.status = any (p_statuses))
    and (p_priority is null or i.priority = p_priority)
    and (p_label_id is null or exists (
          select 1 from public.issue_labels il where il.issue_number = i.number and il.label_id = p_label_id))
    and (p_parent is null or i.parent_number = p_parent)
    and (p_assignee is null or i.assignee_id = p_assignee)
    and (not coalesce(p_unassigned, false) or i.assignee_id is null)
    and (p_created_by is null or i.created_by = p_created_by)
    and (p_follow_up_due is null or (i.status::text = 'waiting' and i.follow_up_on <= p_follow_up_due))
    and (p_after_updated_at is null or p_after_number is null
         or (i.updated_at, i.number) < (p_after_updated_at, p_after_number))
  order by i.updated_at desc, i.number desc
  limit least(greatest(coalesce(p_limit, 50), 1), 101);
$$;

-- Eén wijziging van één release, of een nieuwe als p_id leeg is. null laat een veld
-- ongemoeid. Repo en kandidaat-SHA horen bij het aanmaken en zijn daarna vast. De
-- tickets: p_issues_set vervangt de hele set, add/remove voegen toe of halen weg.
-- Foutcodes als bij save_issue: P0002 niet gevonden, 40001 intussen gewijzigd, 22023
-- ongeldige invoer, en die van de database zelf (23505 deze kandidaat bestaat al,
-- 23503 een ticket bestaat niet, 23514 een waarde past niet, 42501 geen recht).
create function public.save_release(
  p_id uuid default null,
  p_repo text default null,
  p_candidate_sha text default null,
  p_status public.release_status default null,
  p_gate text default null,
  p_live_sha text default null,
  p_notes text default null,
  p_issues_set bigint[] default null,
  p_issues_add bigint[] default null,
  p_issues_remove bigint[] default null,
  p_expected_updated_at timestamptz default null
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_id is null then
    if p_repo is null or p_candidate_sha is null then
      raise exception 'een nieuwe release heeft een repo en een kandidaat-SHA nodig' using errcode = '22023';
    end if;
    if p_expected_updated_at is not null then
      raise exception 'p_expected_updated_at hoort bij een bestaande release' using errcode = '22023';
    end if;
    insert into public.releases (repo, candidate_sha, status, gate, live_sha, notes)
    values (
      p_repo, lower(p_candidate_sha), coalesce(p_status, 'kandidaat'), coalesce(p_gate, ''),
      p_live_sha, coalesce(p_notes, '')
    )
    returning id into v_id;
  else
    v_id := p_id;
    perform 1 from public.releases r where r.id = v_id for update;
    if not found then
      raise exception 'release % niet gevonden', v_id using errcode = 'P0002';
    end if;

    if p_expected_updated_at is not null then
      perform 1 from public.releases r where r.id = v_id and r.updated_at = p_expected_updated_at;
      if not found then
        raise exception 'release % is intussen gewijzigd', v_id using errcode = '40001';
      end if;
    end if;

    if p_repo is not null or p_candidate_sha is not null then
      perform 1 from public.releases r
        where r.id = v_id
          and (p_repo is null or r.repo = p_repo)
          and (p_candidate_sha is null or r.candidate_sha = lower(p_candidate_sha));
      if not found then
        raise exception 'repo en kandidaat-SHA van een bestaande release zijn niet te wijzigen' using errcode = '22023';
      end if;
    end if;

    if p_status is not null or p_gate is not null or p_live_sha is not null or p_notes is not null then
      update public.releases r set
        status = coalesce(p_status, r.status),
        gate = coalesce(p_gate, r.gate),
        live_sha = coalesce(p_live_sha, r.live_sha),
        notes = coalesce(p_notes, r.notes)
      where r.id = v_id;
    end if;
  end if;

  if p_issues_set is not null then
    delete from public.release_issues ri
      where ri.release_id = v_id and ri.issue_number <> all (p_issues_set);
  end if;
  if p_issues_remove is not null then
    delete from public.release_issues ri
      where ri.release_id = v_id and ri.issue_number = any (p_issues_remove);
  end if;
  insert into public.release_issues (release_id, issue_number)
    select distinct v_id, n.issue
    from unnest(coalesce(p_issues_set, '{}') || coalesce(p_issues_add, '{}')) as n(issue)
    where not exists (
      select 1 from public.release_issues ri where ri.release_id = v_id and ri.issue_number = n.issue
    );

  return v_id;
end;
$$;

-- Het voorstel bij een geverifieerde release: zet de gekoppelde tickets die nog niet
-- afgerond zijn op done. Alleen op uitdrukkelijke aanroep (knop of MCP), en alleen als
-- de release de status geverifieerd heeft. Geeft de nummers terug die veranderd zijn.
create function public.close_release_issues(p_release_id uuid) returns bigint[]
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_status text;
  v_closed bigint[];
begin
  select r.status::text into v_status from public.releases r where r.id = p_release_id;
  if not found then
    raise exception 'release % niet gevonden', p_release_id using errcode = 'P0002';
  end if;
  if v_status <> 'geverifieerd' then
    raise exception 'alleen een geverifieerde release sluit zijn tickets' using errcode = '22023';
  end if;

  with changed as (
    update public.issues i set status = 'done'
      from public.release_issues ri
     where ri.release_id = p_release_id
       and ri.issue_number = i.number
       and i.status::text not in ('done', 'canceled')
    returning i.number
  )
  select coalesce(array_agg(c.number order by c.number), '{}') into v_closed from changed c;

  return v_closed;
end;
$$;

-- Nieuwe functies krijgen standaard EXECUTE voor PUBLIC, en de default privileges van
-- Supabase geven anon en service_role er ook een. Alles intrekken, dan alleen
-- authenticated (de RLS in de functie bepaalt wat die ziet).
revoke all on function public.save_issue_v2(
  bigint, text, text, public.issue_status, smallint, timestamptz, uuid[], uuid[], uuid[], jsonb, jsonb,
  text, date, bigint, boolean, uuid, boolean
) from public, anon, authenticated, service_role;
revoke all on function public.search_issues_v2(
  text, public.issue_status[], smallint, uuid, timestamptz, bigint, integer,
  bigint, uuid, boolean, uuid, date
) from public, anon, authenticated, service_role;
revoke all on function public.save_release(
  uuid, text, text, public.release_status, text, text, text, bigint[], bigint[], bigint[], timestamptz
) from public, anon, authenticated, service_role;
revoke all on function public.close_release_issues(uuid) from public, anon, authenticated, service_role;

grant execute on function public.save_issue_v2(
  bigint, text, text, public.issue_status, smallint, timestamptz, uuid[], uuid[], uuid[], jsonb, jsonb,
  text, date, bigint, boolean, uuid, boolean
) to authenticated;
grant execute on function public.search_issues_v2(
  text, public.issue_status[], smallint, uuid, timestamptz, bigint, integer,
  bigint, uuid, boolean, uuid, date
) to authenticated;
grant execute on function public.save_release(
  uuid, text, text, public.release_status, text, text, text, bigint[], bigint[], bigint[], timestamptz
) to authenticated;
grant execute on function public.close_release_issues(uuid) to authenticated;

-- 6. Backfills uit import_meta ------------------------------------------------------

-- De trigger issues_touch zou updated_at van elk teruggeschreven issue op nu zetten;
-- dat is hier geen wijziging van het issue maar afgeleide data, en updated_at is de
-- versie uit het bronsysteem (de import) en de sortering van de lijst. Daarom tijdelijk uit,
-- binnen deze transactie; het slot aan het eind controleert dat hij weer aan staat.
alter table public.issues disable trigger issues_touch;

do $$
declare
  v_expected bigint;
  v_actual bigint;
begin
  -- Parent. Verwacht: elk issue dat in het bronsysteem een parent had (import_meta.parent).
  -- Werkelijk: de rijen die daadwerkelijk een bestaand, ander issue als parent kregen.
  -- Een parent die niet (meer) bestaat, geen <voorvoegsel>-<nummer> is of het issue zelf is,
  -- geeft dus een verschil en stopt de migratie.
  select count(*) into v_expected
    from public.issues i
   where i.import_meta ->> 'parent' is not null;

  with resolved as (
    select i.number, substr(i.import_meta ->> 'parent', position('-' in i.import_meta ->> 'parent') + 1)::bigint as parent_number
      from public.issues i
     where i.import_meta ->> 'parent' ~ '^[A-Za-z]+-[0-9]{1,15}$'
  )
  update public.issues t
     set parent_number = r.parent_number
    from resolved r
   where t.number = r.number
     and r.parent_number <> r.number
     and exists (select 1 from public.issues p where p.number = r.parent_number);
  get diagnostics v_actual = row_count;

  raise notice 'backfill parent: verwacht %, werkelijk %', v_expected, v_actual;
  if v_actual <> v_expected then
    raise exception 'backfill parent: verwacht %, werkelijk %; niets is vastgelegd', v_expected, v_actual
      using errcode = 'P0001';
  end if;

  -- Eigenaar, alleen voor open tickets. Verwacht: elk open issue (backlog, todo,
  -- in_progress) met een assignee in import_meta. Werkelijk: de rijen die een lid
  -- als eigenaar kregen. Een geïmporteerd adres koppelt op twee manieren, in deze volgorde:
  --   1. het is het e-mailadres van een lid;
  --   2. dezelfde mapping als de import: het adres van de maker in het bronsysteem hoort bij
  --      het account dat de import als maker (created_by) van die issues vastlegde,
  --      alleen als dat ondubbelzinnig één account is (--user-map).
  -- Een assignee die op geen van beide koppelt geeft een verschil en stopt de migratie.
  select count(*) into v_expected
    from public.issues i
   where i.status::text in ('backlog', 'todo', 'in_progress')
     and jsonb_typeof(i.import_meta -> 'assignee') = 'object';

  with creator_map as (
    select lower(i.import_meta -> 'creator' ->> 'email') as external_email, i.created_by as user_id
      from public.issues i
     where i.created_by is not null
       and i.import_meta -> 'creator' ->> 'email' is not null
     group by 1, 2
  ), unambiguous as (
    select c.external_email, (array_agg(c.user_id))[1] as user_id
      from creator_map c
     group by c.external_email
    having count(*) = 1
  ), resolved as (
    select i.number, coalesce(direct.user_id, mapped.user_id) as user_id
      from public.issues i
      left join public.members direct
        on direct.email = lower(i.import_meta -> 'assignee' ->> 'email')
      left join unambiguous u
        on u.external_email = lower(i.import_meta -> 'assignee' ->> 'email')
      left join public.members mapped
        on mapped.user_id = u.user_id
     where i.status::text in ('backlog', 'todo', 'in_progress')
       and jsonb_typeof(i.import_meta -> 'assignee') = 'object'
  )
  update public.issues t
     set assignee_id = r.user_id
    from resolved r
   where t.number = r.number and r.user_id is not null;
  get diagnostics v_actual = row_count;

  raise notice 'backfill eigenaar: verwacht %, werkelijk %', v_expected, v_actual;
  if v_actual <> v_expected then
    raise exception 'backfill eigenaar: verwacht %, werkelijk %; niets is vastgelegd', v_expected, v_actual
      using errcode = 'P0001';
  end if;

  -- De trigger controleert een cyclus per rij tegen de toestand vóór de opdracht; een
  -- cyclus binnen één opdracht ziet hij niet. Daarom hier achteraf over alles.
  if exists (
    with recursive walk (start_number, current_number, depth) as (
      select i.number, i.parent_number, 1
        from public.issues i
       where i.parent_number is not null
      union all
      select w.start_number, i.parent_number, w.depth + 1
        from walk w
        join public.issues i on i.number = w.current_number
       where i.parent_number is not null and w.depth < 100
    )
    select 1 from walk where current_number = start_number
  ) then
    raise exception 'backfill parent: er zit een cyclus in de gegevens; niets is vastgelegd'
      using errcode = 'P0001';
  end if;
end
$$;

alter table public.issues enable trigger issues_touch;

do $$
begin
  if (select t.tgenabled from pg_trigger t
       where t.tgrelid = 'public.issues'::regclass and t.tgname = 'issues_touch') is distinct from 'O' then
    raise exception 'issues_touch staat niet aan; niets is vastgelegd' using errcode = 'P0001';
  end if;
end
$$;
