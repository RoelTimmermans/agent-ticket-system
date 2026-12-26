-- Test voor public.save_issue en public.search_issues.
--
-- Draai dit tegen het project ticket-system (<project-ref>), via de
-- Supabase-MCP (execute_sql) of `supabase db query`, net als access.sql en
-- oauth_grants.sql. Het zet eigen fixtures neer en laat NIETS achter: het eindigt met
-- een exception, waardoor alles terugdraait (de issueteller zet het zelf terug). Uitslag
-- in de melding: ALL_OK of SOME_FAILED.
--
-- Wat het bewijst: de functies laten precies door wat RLS al doorliet (lid met aal2,
-- clienttoken met grant), en niets voor anon, een buitenstaander, alleen het
-- wachtwoord, een andere client of een ingetrokken grant; een fout in welke stap dan ook
-- laat niets achter; een verouderde updated_at wordt geweigerd; labels en relaties
-- doen wat de MCP-tool belooft; zoeken is letterlijk (geen jokertekens) en de cursor
-- pagineert zonder gaten of dubbelen.

create temp table t_results (name text primary key, ok boolean not null, detail text);

create temp table t_seq as
  select pg_get_serial_sequence('public.issues', 'number') as seq,
         (select last_value from public.issues_number_seq) as last_value,
         (select is_called from public.issues_number_seq) as is_called;

-- Voert een statement uit als 'authenticated' (of anon) met precies deze claims.
create function pg_temp.run_with(p_role text, p_claims jsonb, p_sql text)
returns text
language plpgsql
as $$
declare
  v_count bigint;
  v_outcome text;
begin
  perform set_config('request.jwt.claims', coalesce(p_claims::text, ''), true);
  execute format('set local role %I', p_role);
  begin
    execute p_sql;
    get diagnostics v_count = row_count;
    v_outcome := 'ok:' || v_count;
  exception when others then
    v_outcome := 'err:' || sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_outcome;
end;
$$;

-- Idem, maar geeft de eerste kolom van de eerste rij terug (of err:<sqlstate>).
create function pg_temp.query_with(p_role text, p_claims jsonb, p_sql text)
returns text
language plpgsql
as $$
declare
  v_result text;
begin
  perform set_config('request.jwt.claims', coalesce(p_claims::text, ''), true);
  execute format('set local role %I', p_role);
  begin
    execute p_sql into v_result;
  exception when others then
    v_result := 'err:' || sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_result;
end;
$$;

create function pg_temp.sessie(p_uid uuid, p_aal text) returns jsonb
language sql as $$
  select jsonb_build_object('sub', p_uid, 'role', 'authenticated', 'aud', 'authenticated', 'aal', p_aal,
                            'amr', jsonb_build_array(jsonb_build_object('method', 'password', 'timestamp', 1)));
$$;

create function pg_temp.client(p_uid uuid, p_client uuid) returns jsonb
language sql as $$
  select jsonb_build_object('sub', p_uid, 'role', 'authenticated', 'aud', 'authenticated', 'aal', 'aal1',
                            'amr', jsonb_build_array(jsonb_build_object('method', 'oauth_provider/authorization_code', 'timestamp', 1)),
                            'client_id', p_client::text, 'scope', '');
$$;

create function pg_temp.expect(p_name text, p_actual text, p_expected text)
returns void
language sql
as $$
  insert into t_results (name, ok, detail)
  values (
    p_name,
    p_actual is not distinct from p_expected,
    case when p_actual is not distinct from p_expected then null
         else 'verwacht ' || coalesce(p_expected, 'NULL') || ', kreeg ' || coalesce(p_actual, 'NULL') end
  );
$$;

-- Wie wat is. a1 is lid met grant voor c1; a2 is lid zonder grant; a3 is geen lid.
create temp table t_who (name text primary key, claims jsonb not null);

-- Fixtures.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'member-a@test.invalid'),
  ('00000000-0000-0000-0000-0000000000a2', 'member-b@test.invalid'),
  ('00000000-0000-0000-0000-0000000000a3', 'outsider@test.invalid');
insert into public.members (user_id, display_name) values
  ('00000000-0000-0000-0000-0000000000a1', 'Lid A'),
  ('00000000-0000-0000-0000-0000000000a2', 'Lid B');

insert into auth.oauth_clients
  (id, client_name, registration_type, client_type, token_endpoint_auth_method, redirect_uris, grant_types, created_at, updated_at, deleted_at)
values
  ('00000000-0000-0000-0000-0000000000c1', 'Test Claude', 'manual', 'confidential', 'client_secret_basic',
   'https://claude.ai/api/mcp/auth_callback', 'authorization_code,refresh_token', now(), now(), null),
  ('00000000-0000-0000-0000-0000000000c2', 'Andere vertrouwde', 'manual', 'confidential', 'client_secret_basic',
   'https://claude.ai/api/mcp/auth_callback', 'authorization_code,refresh_token', now(), now(), null);

insert into t_who values
  ('lid',              pg_temp.sessie('00000000-0000-0000-0000-0000000000a1', 'aal2')),
  ('connector',        pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1')),
  ('andere_client',    pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c2')),
  ('ander_lid_zonder_grant', pg_temp.client('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000c1')),
  ('wachtwoord',       pg_temp.sessie('00000000-0000-0000-0000-0000000000a1', 'aal1')),
  ('buitenstaander',   pg_temp.sessie('00000000-0000-0000-0000-0000000000a3', 'aal2'));

create function pg_temp.als(p_who text) returns jsonb
language sql as $$ select claims from t_who where name = p_who $$;

select pg_temp.expect('fixture_grant_voor_connector',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$insert into public.oauth_grants (client_id) values ('00000000-0000-0000-0000-0000000000c1')$q$), 'ok:1');

-- updated_at expliciet, zodat sortering en de controle op updated_at iets te toetsen
-- hebben (binnen één transactie is now() overal gelijk). In de toekomst, zodat de
-- fixtures bovenaan staan: zoeken geeft hooguit één pagina en de echte issues zijn nieuwer
-- dan elke datum in het verleden.
insert into public.issues (number, title, description, priority, updated_at) values
  (900001, 'qx7mcp Alfa', 'eerste beschrijving', 2, '2099-01-03T00:00:00Z'),
  (900002, 'Beta', 'bevat QX7MCP en 100% _letterlijk_ (haakjes), komma', 3, '2099-01-02T00:00:00Z'),
  (900003, 'qx7mcp gamma', '', 3, '2099-01-02T00:00:00Z');
insert into public.labels (id, name) values
  ('00000000-0000-0000-0000-0000000000e1', 'testlabel mcp-rpcs een'),
  ('00000000-0000-0000-0000-0000000000e2', 'testlabel mcp-rpcs twee');
insert into public.issue_labels (issue_number, label_id) values (900003, '00000000-0000-0000-0000-0000000000e1');

-- 1. Zoeken.
select pg_temp.expect('zoeken_hoofdletterongevoelig_in_titel_en_beschrijving',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select count(*) from public.search_issues(p_query => 'QX7mcp') where number between 900001 and 900003$q$), '3');
select pg_temp.expect('zoeken_procent_is_letterlijk',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select count(*) from public.search_issues(p_query => '%') where number between 900001 and 900003$q$), '1');
select pg_temp.expect('zoeken_underscore_is_letterlijk',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select count(*) from public.search_issues(p_query => '_') where number between 900001 and 900003$q$), '1');
select pg_temp.expect('zoeken_haakjes_en_komma_zijn_letterlijk',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select count(*) from public.search_issues(p_query => '(haakjes), komma') where number between 900001 and 900003$q$), '1');
select pg_temp.expect('zoeken_volgorde_laatst_gewijzigd_dan_nummer',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select string_agg(s.number::text, ',' order by s.ordinality) from public.search_issues(p_query => 'qx7mcp') with ordinality as s$q$),
  '900001,900003,900002');
select pg_temp.expect('zoeken_eerste_pagina',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select string_agg(s.number::text, ',' order by s.ordinality) from public.search_issues(p_query => 'qx7mcp', p_limit => 2) with ordinality as s$q$),
  '900001,900003');
select pg_temp.expect('zoeken_volgende_pagina_na_cursor',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select string_agg(s.number::text, ',' order by s.ordinality) from public.search_issues(p_query => 'qx7mcp', p_limit => 2,
         p_after_updated_at => '2099-01-02T00:00:00Z', p_after_number => 900003) with ordinality as s$q$),
  '900002');
select pg_temp.expect('zoeken_limiet_minstens_1',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select count(*) from public.search_issues(p_query => 'qx7mcp', p_limit => 0)$q$), '1');
select pg_temp.expect('zoeken_limiet_hooguit_101',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select (count(*) <= 101)::text from public.search_issues(p_limit => 100000)$q$), 'true');
select pg_temp.expect('zoeken_op_status',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select count(*) from public.search_issues(p_query => 'qx7mcp', p_statuses => '{backlog}') where number between 900001 and 900003$q$), '3');
select pg_temp.expect('zoeken_op_andere_status',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select count(*) from public.search_issues(p_query => 'qx7mcp', p_statuses => '{done,canceled}')$q$), '0');
select pg_temp.expect('zoeken_op_prioriteit',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select string_agg(number::text, ',' order by number) from public.search_issues(p_query => 'qx7mcp', p_priority => 3::smallint)$q$),
  '900002,900003');
select pg_temp.expect('zoeken_op_label',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select string_agg(number::text, ',') from public.search_issues(p_label_id => '00000000-0000-0000-0000-0000000000e1')$q$),
  '900003');
select pg_temp.expect('zoeken_connector_met_grant',
  pg_temp.query_with('authenticated', pg_temp.als('connector'),
    $q$select count(*) from public.search_issues(p_query => 'qx7mcp')$q$), '3');

select pg_temp.expect('zoeken_niets_voor_' || w.name,
  pg_temp.query_with('authenticated', w.claims, $q$select count(*) from public.search_issues()$q$), '0')
from t_who w where w.name in ('andere_client', 'ander_lid_zonder_grant', 'wachtwoord', 'buitenstaander');
select pg_temp.expect('zoeken_niet_voor_anon',
  pg_temp.run_with('anon', null, $q$select 1 from public.search_issues()$q$), 'err:42501');

-- 2. Aanmaken.
select pg_temp.expect('aanmaken_door_lid',
  pg_temp.run_with('authenticated', pg_temp.als('lid'), $q$select public.save_issue(p_title => 'qx7mcp nieuw via lid')$q$), 'ok:1');
select pg_temp.expect('aanmaken_standaardwaarden_en_auteur',
  (select (created_by = '00000000-0000-0000-0000-0000000000a1' and status = 'backlog' and priority = 0
           and description = '')::text
     from public.issues where title = 'qx7mcp nieuw via lid'), 'true');
select pg_temp.expect('aanmaken_door_connector_met_alles',
  pg_temp.run_with('authenticated', pg_temp.als('connector'), $q$select public.save_issue(
      p_title => 'qx7mcp nieuw via connector', p_description => 'tekst', p_status => 'todo', p_priority => 2::smallint,
      p_labels_add => array['00000000-0000-0000-0000-0000000000e1'::uuid, '00000000-0000-0000-0000-0000000000e1'::uuid],
      p_relations_add => '[{"kind": "blocked_by", "issue": 900001}]')$q$), 'ok:1');
select pg_temp.expect('aanmaken_connector_velden_label_relatie',
  (select (i.created_by = '00000000-0000-0000-0000-0000000000a1' and i.status = 'todo' and i.priority = 2
           and i.description = 'tekst'
           and (select count(*) from public.issue_labels il where il.issue_number = i.number) = 1
           and exists (select 1 from public.relations r where r.from_issue = 900001 and r.to_issue = i.number and r.type = 'blocks'))::text
     from public.issues i where i.title = 'qx7mcp nieuw via connector'), 'true');
select pg_temp.expect('aanmaken_zonder_titel',
  pg_temp.run_with('authenticated', pg_temp.als('lid'), $q$select public.save_issue()$q$), 'err:22023');
select pg_temp.expect('aanmaken_met_verwachte_updated_at',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$select public.save_issue(p_title => 'x', p_expected_updated_at => now())$q$), 'err:22023');

select pg_temp.expect('aanmaken_niet_voor_' || w.name,
  pg_temp.run_with('authenticated', w.claims, $q$select public.save_issue(p_title => 'qx7mcp mag niet')$q$), 'err:42501')
from t_who w where w.name in ('andere_client', 'ander_lid_zonder_grant', 'wachtwoord', 'buitenstaander');
select pg_temp.expect('aanmaken_niet_voor_anon',
  pg_temp.run_with('anon', null, $q$select public.save_issue(p_title => 'qx7mcp mag niet')$q$), 'err:42501');
select pg_temp.expect('niets_aangemaakt_door_wie_niet_mag',
  (select count(*)::text from public.issues where title = 'qx7mcp mag niet'), '0');

-- 3. Atomair: een fout na een geslaagde stap laat niets achter.
select pg_temp.expect('fout_in_relatie_na_nieuw_issue',
  pg_temp.run_with('authenticated', pg_temp.als('lid'), $q$select public.save_issue(
      p_title => 'qx7mcp half issue', p_relations_add => '[{"kind": "blocks", "issue": 999999999}]')$q$), 'err:23503');
select pg_temp.expect('half_issue_bestaat_niet',
  (select count(*)::text from public.issues where title = 'qx7mcp half issue'), '0');
select pg_temp.expect('fout_in_relatie_na_titel_en_label',
  pg_temp.run_with('authenticated', pg_temp.als('connector'), $q$select public.save_issue(
      p_number => 900001, p_title => 'mag niet blijven', p_status => 'done',
      p_labels_add => array['00000000-0000-0000-0000-0000000000e2'::uuid],
      p_relations_add => '[{"kind": "related", "issue": 900002}, {"kind": "blocks", "issue": 999999999}]')$q$), 'err:23503');
select pg_temp.expect('na_fout_titel_status_labels_relaties_ongewijzigd',
  (select (i.title = 'qx7mcp Alfa' and i.status = 'backlog' and i.completed_at is null
           and not exists (select 1 from public.issue_labels il where il.issue_number = 900001)
           and not exists (select 1 from public.relations r where r.type = 'related' and 900001 in (r.from_issue, r.to_issue)))::text
     from public.issues i where i.number = 900001), 'true');
select pg_temp.expect('fout_onbekend_label_rolt_titel_terug',
  pg_temp.run_with('authenticated', pg_temp.als('lid'), $q$select public.save_issue(
      p_number => 900001, p_title => 'mag niet blijven',
      p_labels_add => array['00000000-0000-0000-0000-0000000000ef'::uuid])$q$), 'err:23503');
select pg_temp.expect('fout_relatie_met_zichzelf',
  pg_temp.run_with('authenticated', pg_temp.als('lid'), $q$select public.save_issue(
      p_number => 900001, p_title => 'mag niet blijven', p_relations_add => '[{"kind": "blocks", "issue": 900001}]')$q$), 'err:23514');
select pg_temp.expect('fout_onbekend_relatietype',
  pg_temp.run_with('authenticated', pg_temp.als('lid'), $q$select public.save_issue(
      p_number => 900001, p_title => 'mag niet blijven', p_relations_add => '[{"kind": "parent", "issue": 900002}]')$q$), 'err:22023');
select pg_temp.expect('fout_relatie_zonder_nummer',
  pg_temp.run_with('authenticated', pg_temp.als('lid'), $q$select public.save_issue(
      p_number => 900001, p_title => 'mag niet blijven', p_relations_add => '[{"kind": "blocks", "issue": "TKT-900002"}]')$q$), 'err:22023');
select pg_temp.expect('fout_relaties_geen_array',
  pg_temp.run_with('authenticated', pg_temp.als('lid'), $q$select public.save_issue(
      p_number => 900001, p_title => 'mag niet blijven', p_relations_remove => '{"kind": "blocks", "issue": 900002}')$q$), 'err:22023');
select pg_temp.expect('titel_na_alle_fouten_ongewijzigd',
  (select title from public.issues where number = 900001), 'qx7mcp Alfa');

-- 4. Controle op updated_at (de beschrijvingspatch).
select pg_temp.expect('verouderde_updated_at_geweigerd',
  pg_temp.run_with('authenticated', pg_temp.als('connector'), $q$select public.save_issue(
      p_number => 900002, p_description => 'overschreven', p_expected_updated_at => '2099-01-01T00:00:00Z')$q$), 'err:40001');
select pg_temp.expect('na_weigering_beschrijving_ongewijzigd',
  (select (description like 'bevat QX7MCP%')::text from public.issues where number = 900002), 'true');
select pg_temp.expect('actuele_updated_at_geaccepteerd',
  pg_temp.run_with('authenticated', pg_temp.als('connector'), $q$select public.save_issue(
      p_number => 900002, p_description => 'gepatcht', p_expected_updated_at => '2099-01-02T00:00:00Z')$q$), 'ok:1');
select pg_temp.expect('beschrijving_gepatcht_en_rest_ongemoeid',
  (select (description = 'gepatcht' and title = 'Beta' and priority = 3 and status = 'backlog')::text
     from public.issues where number = 900002), 'true');

-- 5. Bijwerken: velden, labels, relaties.
select pg_temp.expect('connector_zet_status_done',
  pg_temp.run_with('authenticated', pg_temp.als('connector'),
    $q$select public.save_issue(p_number => 900001, p_status => 'done')$q$), 'ok:1');
select pg_temp.expect('done_zet_completed_at_en_laat_titel',
  (select (status = 'done' and completed_at is not null and title = 'qx7mcp Alfa' and priority = 2)::text
     from public.issues where number = 900001), 'true');

select pg_temp.expect('bijwerken_niet_voor_' || w.name,
  pg_temp.run_with('authenticated', w.claims, $q$select public.save_issue(p_number => 900003, p_status => 'canceled')$q$), 'err:P0002')
from t_who w where w.name in ('andere_client', 'ander_lid_zonder_grant', 'wachtwoord', 'buitenstaander');
select pg_temp.expect('bijwerken_onbekend_issue',
  pg_temp.run_with('authenticated', pg_temp.als('lid'), $q$select public.save_issue(p_number => 999999999, p_status => 'done')$q$), 'err:P0002');

create function pg_temp.labels_van(p_number bigint) returns text
language sql as $$
  select coalesce(string_agg(l.name, ',' order by l.name), '')
  from public.issue_labels il join public.labels l on l.id = il.label_id
  where il.issue_number = p_number
$$;

select pg_temp.expect('labels_zetten',
  pg_temp.run_with('authenticated', pg_temp.als('connector'), $q$select public.save_issue(p_number => 900002,
      p_labels_set => array['00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e2']::uuid[])$q$), 'ok:1');
select pg_temp.expect('labels_na_zetten', pg_temp.labels_van(900002), 'testlabel mcp-rpcs een,testlabel mcp-rpcs twee');
select pg_temp.expect('labels_weghalen',
  pg_temp.run_with('authenticated', pg_temp.als('connector'), $q$select public.save_issue(p_number => 900002,
      p_labels_remove => array['00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000ef']::uuid[])$q$), 'ok:1');
select pg_temp.expect('labels_na_weghalen', pg_temp.labels_van(900002), 'testlabel mcp-rpcs twee');
select pg_temp.expect('labels_toevoegen_dubbel_en_bestaand',
  pg_temp.run_with('authenticated', pg_temp.als('connector'), $q$select public.save_issue(p_number => 900002,
      p_labels_add => array['00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e1',
                            '00000000-0000-0000-0000-0000000000e2']::uuid[])$q$), 'ok:1');
select pg_temp.expect('labels_na_toevoegen', pg_temp.labels_van(900002), 'testlabel mcp-rpcs een,testlabel mcp-rpcs twee');
select pg_temp.expect('labels_leeg_zetten',
  pg_temp.run_with('authenticated', pg_temp.als('connector'),
    $q$select public.save_issue(p_number => 900002, p_labels_set => '{}'::uuid[])$q$), 'ok:1');
select pg_temp.expect('labels_na_leeg_zetten', pg_temp.labels_van(900002), '');

create function pg_temp.relaties() returns text
language sql as $$
  select coalesce(string_agg(r.from_issue || ' ' || r.type || ' ' || r.to_issue, ',' order by r.from_issue, r.to_issue, r.type), '')
  from public.relations r
  where r.from_issue between 900001 and 900003 and r.to_issue between 900001 and 900003
$$;

select pg_temp.expect('relaties_leggen_alle_soorten',
  pg_temp.run_with('authenticated', pg_temp.als('connector'), $q$select public.save_issue(p_number => 900002, p_relations_add => '[
      {"kind": "blocks", "issue": 900003},
      {"kind": "blocked_by", "issue": 900001},
      {"kind": "related", "issue": 900001},
      {"kind": "duplicate_of", "issue": 900003},
      {"kind": "duplicated_by", "issue": 900001}]')$q$), 'ok:1');
select pg_temp.expect('relaties_opgeslagen_zoals_de_ui',
  pg_temp.relaties(),
  '900001 blocks 900002,900001 related 900002,900001 duplicate 900002,900002 blocks 900003,900002 duplicate 900003');
select pg_temp.expect('relaties_bestaande_nog_eens_leggen',
  pg_temp.run_with('authenticated', pg_temp.als('lid'), $q$select public.save_issue(p_number => 900001, p_relations_add => '[
      {"kind": "related", "issue": 900002}, {"kind": "blocks", "issue": 900002}]')$q$), 'ok:1');
select pg_temp.expect('relaties_geen_dubbelen',
  pg_temp.relaties(),
  '900001 blocks 900002,900001 related 900002,900001 duplicate 900002,900002 blocks 900003,900002 duplicate 900003');

-- Een geïmporteerde related-rij kan (groot, klein) zijn; toevoegen en weghalen herkennen hem.
insert into public.relations (from_issue, to_issue, type) values (900003, 900001, 'related');
select pg_temp.expect('related_omgekeerd_geimporteerd_nog_eens_leggen',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$select public.save_issue(p_number => 900001, p_relations_add => '[{"kind": "related", "issue": 900003}]')$q$), 'ok:1');
select pg_temp.expect('related_omgekeerd_weghalen',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$select public.save_issue(p_number => 900001, p_relations_remove => '[{"kind": "related", "issue": 900003}]')$q$), 'ok:1');
select pg_temp.expect('relaties_weghalen',
  pg_temp.run_with('authenticated', pg_temp.als('connector'), $q$select public.save_issue(p_number => 900002, p_relations_remove => '[
      {"kind": "blocked_by", "issue": 900001},
      {"kind": "duplicated_by", "issue": 900001},
      {"kind": "related", "issue": 900003}]')$q$), 'ok:1');
select pg_temp.expect('relaties_na_weghalen',
  pg_temp.relaties(), '900001 related 900002,900002 blocks 900003,900002 duplicate 900003');

-- 6. Ingetrokken grant: direct niets meer.
select pg_temp.expect('grant_intrekken',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$delete from public.oauth_grants where client_id = '00000000-0000-0000-0000-0000000000c1'$q$), 'ok:1');
select pg_temp.expect('na_intrekken_zoeken_leeg',
  pg_temp.query_with('authenticated', pg_temp.als('connector'), $q$select count(*) from public.search_issues()$q$), '0');
select pg_temp.expect('na_intrekken_bijwerken_geweigerd',
  pg_temp.run_with('authenticated', pg_temp.als('connector'),
    $q$select public.save_issue(p_number => 900003, p_status => 'canceled')$q$), 'err:P0002');
select pg_temp.expect('na_intrekken_aanmaken_geweigerd',
  pg_temp.run_with('authenticated', pg_temp.als('connector'), $q$select public.save_issue(p_title => 'qx7mcp mag niet')$q$), 'err:42501');

-- 7. Catalogus.
select pg_temp.expect('geen_security_definer',
  (select bool_or(prosecdef)::text from pg_proc
    where pronamespace = 'public'::regnamespace and proname in ('save_issue', 'search_issues')), 'false');
select pg_temp.expect('search_path_leeg',
  (select bool_and(proconfig @> array['search_path=""'])::text from pg_proc
    where pronamespace = 'public'::regnamespace and proname in ('save_issue', 'search_issues')), 'true');
select pg_temp.expect('execute_alleen_voor_authenticated',
  (select string_agg(p.proname || ':' || r.rolname || '=' ||
            has_function_privilege(r.rolname, p.oid, 'EXECUTE')::text, ',' order by p.proname, r.rolname)
     from pg_proc p cross join (values ('anon'), ('authenticated'), ('service_role')) as r(rolname)
    where p.pronamespace = 'public'::regnamespace and p.proname in ('save_issue', 'search_issues')),
  'save_issue:anon=false,save_issue:authenticated=true,save_issue:service_role=false,'
  'search_issues:anon=false,search_issues:authenticated=true,search_issues:service_role=false');
select pg_temp.expect('public_heeft_geen_execute',
  (select bool_or(acl::text like '=%')::text
     from pg_proc p, unnest(coalesce(p.proacl, '{}')) as acl
    where p.pronamespace = 'public'::regnamespace and p.proname in ('save_issue', 'search_issues')), 'false');

do $$
declare
  v_report text;
  v_failed bigint;
  v_seq text;
  v_last bigint;
  v_called boolean;
begin
  select seq, last_value, is_called into v_seq, v_last, v_called from t_seq;
  perform setval(v_seq::regclass, v_last, v_called);

  select count(*) into v_failed from t_results where not ok;
  select string_agg(
           case when ok then 'ok   ' else 'FAIL ' end || name || coalesce(' -- ' || detail, ''),
           E'\n' order by ok, name)
    into v_report from t_results;
  raise exception E'%: % checks, % mislukt\n%',
    case when v_failed = 0 then 'ALL_OK' else 'SOME_FAILED' end,
    (select count(*) from t_results), v_failed, v_report;
end
$$;
