-- Fase 2: twee functies voor de MCP-tools, save_issue en search_issues.
--
-- Alleen toepassen op het eigen tracker-project, nooit op een ander project.
--
-- Waarom in de database. save_issue wijzigt in één keer de velden, de labels en de
-- relaties van een issue. Via losse REST-aanroepen laat een fout halverwege (een
-- relatie naar een issue dat niet bestaat, een time-out) een half opgeslagen wijziging
-- achter. Een functieaanroep is één transactie: één mislukte stap is niets opgeslagen.
-- search_issues zoekt letterlijk in titel en beschrijving; via een REST-filter zou de
-- zoektekst door twee lagen escaping moeten (de or-syntax van PostgREST en LIKE), en
-- een vergeten teken verandert dan de query.
--
-- Wat er NIET verandert aan de toegang. Beide functies zijn SECURITY INVOKER: ze
-- draaien met de rechten en de RLS van de aanroeper. Ze kunnen dus niets wat dezelfde
-- aanroeper niet ook rechtstreeks via de REST-API kan: alleen de kolommen title,
-- description, status en priority zijn te schrijven (kolomrechten), en elke rij gaat
-- langs dezelfde policies met app_private.is_active_member(). Geen nieuwe policy,
-- geen nieuwe poortwachter, geen SECURITY DEFINER. anon krijgt geen EXECUTE.

-- Eén wijziging van één issue, of een nieuw issue als p_number leeg is.
--
-- Velden: null laat het veld ongemoeid (bij een nieuw issue: de standaardwaarde; een
-- titel is dan verplicht). p_expected_updated_at: als gezet, gaat de wijziging alleen
-- door als het issue sindsdien niet veranderd is (40001 anders). De MCP-laag zet dit
-- bij een beschrijvingspatch, die op een eerder gelezen tekst is gebaseerd.
--
-- Labels (uuid's): p_labels_set vervangt de hele set; p_labels_add en
-- p_labels_remove voegen toe of halen weg. Toevoegen wat er al is en weghalen wat er
-- niet is, is geen fout.
--
-- Relaties: jsonb-array van {"kind": ..., "issue": <nummer>} vanuit dit issue gezien.
-- kind is blocks, blocked_by, related, duplicate_of of duplicated_by; de opgeslagen
-- rij is dezelfde als in de UI (src/lib/issues/relations.ts, relationRowFor). Een
-- bestaande relatie toevoegen of een afwezige weghalen is geen fout.
--
-- Foutcodes: P0002 issue niet gevonden (of niet zichtbaar), 40001 intussen gewijzigd,
-- 22023 ongeldige invoer, en verder die van de database zelf (23503 issue of label
-- bestaat niet, 23514 relatie met zichzelf, 42501 geen recht).
create function public.save_issue(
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
  p_relations_remove jsonb default null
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
  if p_number is null then
    if p_title is null then
      raise exception 'een nieuw issue heeft een titel nodig' using errcode = '22023';
    end if;
    if p_expected_updated_at is not null then
      raise exception 'p_expected_updated_at hoort bij een bestaand issue' using errcode = '22023';
    end if;
    insert into public.issues (title, description, status, priority)
    values (p_title, coalesce(p_description, ''), coalesce(p_status, 'backlog'), coalesce(p_priority, 0))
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

    if p_title is not null or p_description is not null or p_status is not null or p_priority is not null then
      update public.issues i set
        title = coalesce(p_title, i.title),
        description = coalesce(p_description, i.description),
        status = coalesce(p_status, i.status),
        priority = coalesce(p_priority, i.priority)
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

-- Zoeken voor list_issues. p_query is letterlijke tekst (geen jokertekens),
-- hoofdletterongevoelig, in titel of beschrijving. Sortering: laatst gewijzigd eerst,
-- daarna nummer; de cursor is de laatste (updated_at, number) van de vorige pagina.
-- Geeft hooguit 101 rijen (de MCP-laag vraagt er één meer dan ze toont).
create function public.search_issues(
  p_query text default null,
  p_statuses public.issue_status[] default null,
  p_priority smallint default null,
  p_label_id uuid default null,
  p_after_updated_at timestamptz default null,
  p_after_number bigint default null,
  p_limit integer default 50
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
    and (p_after_updated_at is null or p_after_number is null
         or (i.updated_at, i.number) < (p_after_updated_at, p_after_number))
  order by i.updated_at desc, i.number desc
  limit least(greatest(coalesce(p_limit, 50), 1), 101);
$$;

-- Nieuwe functies krijgen standaard EXECUTE voor PUBLIC, en de default privileges van
-- Supabase geven anon en service_role er ook een. Alles intrekken, dan alleen
-- authenticated (de RLS in de functie bepaalt wat die ziet).
revoke all on function public.save_issue(
  bigint, text, text, public.issue_status, smallint, timestamptz, uuid[], uuid[], uuid[], jsonb, jsonb
) from public, anon, authenticated, service_role;
revoke all on function public.search_issues(
  text, public.issue_status[], smallint, uuid, timestamptz, bigint, integer
) from public, anon, authenticated, service_role;

grant execute on function public.save_issue(
  bigint, text, text, public.issue_status, smallint, timestamptz, uuid[], uuid[], uuid[], jsonb, jsonb
) to authenticated;
grant execute on function public.search_issues(
  text, public.issue_status[], smallint, uuid, timestamptz, bigint, integer
) to authenticated;
