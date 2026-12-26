-- Test voor TKT-536/537/538/539: releases, wachten, parent en eigenaar, tegen het echte
-- project (rollen, grants, RLS, triggers en de connector-grant, wat PGlite niet kan).
--
-- Draai dit tegen het project ticket-system (<project-ref>), NA de migratie
-- release_wait_parent_assignee, via de Supabase-MCP (execute_sql) of `supabase db query`,
-- net als de andere bestanden hier. Het zet eigen fixtures neer en laat NIETS achter: het
-- eindigt met een exception, waardoor alles terugdraait (de issueteller zet het zelf terug).
-- Uitslag in de melding: ALL_OK of SOME_FAILED.
--
-- Wat het bewijst: een lid (aal2) en een connector met grant kunnen releases en hun tickets
-- lezen en vastleggen, en niets meer (geen verwijderen, geen repo of SHA wijzigen, niemand
-- anders als maker); anon, een buitenstaander, alleen het wachtwoord, een andere client en een
-- ingetrokken grant krijgen niets; waiting vraagt twee velden en leegmaken gebeurt vanzelf;
-- een parent maakt geen cyclus; een eigenaar is een lid; en de catalogus draagt geen
-- verrassende rechten.

create temp table t_results (name text primary key, ok boolean not null, detail text);

create temp table t_seq as
  select pg_get_serial_sequence('public.issues', 'number') as seq,
         (select last_value from public.issues_number_seq) as last_value,
         (select is_called from public.issues_number_seq) as is_called;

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

-- a1 is lid met grant voor c1; a2 is lid zonder grant; a3 is geen lid.
create temp table t_who (name text primary key, claims jsonb not null);

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'member-a@test.invalid'),
  ('00000000-0000-0000-0000-0000000000a2', 'member-b@test.invalid'),
  ('00000000-0000-0000-0000-0000000000a3', 'outsider@test.invalid');
insert into public.members (user_id, display_name, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'Lid A', 'member-a@test.invalid'),
  ('00000000-0000-0000-0000-0000000000a2', 'Lid B', 'member-b@test.invalid');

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
  ('lid_zonder_grant', pg_temp.client('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000c1')),
  ('wachtwoord',       pg_temp.sessie('00000000-0000-0000-0000-0000000000a1', 'aal1')),
  ('buitenstaander',   pg_temp.sessie('00000000-0000-0000-0000-0000000000a3', 'aal2'));

create function pg_temp.als(p_who text) returns jsonb
language sql as $$ select claims from t_who where name = p_who $$;

select pg_temp.expect('fixture_grant_voor_connector',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$insert into public.oauth_grants (client_id) values ('00000000-0000-0000-0000-0000000000c1')$q$), 'ok:1');

insert into public.issues (number, title, status) values
  (900101, 'rwpa epic', 'in_progress'),
  (900102, 'rwpa sub', 'merged'),
  (900103, 'rwpa sub twee', 'in_progress'),
  (900104, 'rwpa klaar', 'done');

-- 1. Releases: wie erbij mag.
select pg_temp.expect('release_aanmaken_door_lid',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select (public.save_release(p_repo => 'app-repo', p_candidate_sha => 'cdbb6305ec8f197a7520929109bf193d17d44c30',
        p_status => 'wacht_op_gate', p_gate => 'rwpa gate', p_issues_set => '{900102,900103,900104}')) is not null$q$), 'true');
select pg_temp.expect('release_door_connector_met_grant',
  pg_temp.run_with('authenticated', pg_temp.als('connector'),
    $q$select public.save_release(p_repo => 'ticket-system', p_candidate_sha => 'cdbb6305ec8f197a7520929109bf193d17d44c30')$q$), 'ok:1');
select pg_temp.expect('release_lezen_lid',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select count(*) from public.releases where gate = 'rwpa gate'$q$), '1');
select pg_temp.expect('release_lezen_connector',
  pg_temp.query_with('authenticated', pg_temp.als('connector'),
    $q$select count(*) from public.release_issues where issue_number in (900102, 900103, 900104)$q$), '3');
select pg_temp.expect('created_by_is_de_aanroeper',
  (select (created_by = '00000000-0000-0000-0000-0000000000a1')::text from public.releases where gate = 'rwpa gate'), 'true');

select pg_temp.expect('release_niets_voor_' || w.name,
  pg_temp.query_with('authenticated', w.claims, $q$select count(*) from public.releases$q$), '0')
from t_who w where w.name in ('andere_client', 'lid_zonder_grant', 'wachtwoord', 'buitenstaander');
select pg_temp.expect('release_koppelingen_niets_voor_' || w.name,
  pg_temp.query_with('authenticated', w.claims, $q$select count(*) from public.release_issues$q$), '0')
from t_who w where w.name in ('andere_client', 'lid_zonder_grant', 'wachtwoord', 'buitenstaander');
select pg_temp.expect('release_aanmaken_geweigerd_voor_' || w.name,
  pg_temp.run_with('authenticated', w.claims,
    $q$select public.save_release(p_repo => 'app-repo', p_candidate_sha => 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')$q$), 'err:42501')
from t_who w where w.name in ('andere_client', 'lid_zonder_grant', 'wachtwoord', 'buitenstaander');

select pg_temp.expect('release_anon_select', pg_temp.run_with('anon', null, $q$select 1 from public.releases$q$), 'err:42501');
select pg_temp.expect('release_issues_anon_select', pg_temp.run_with('anon', null, $q$select 1 from public.release_issues$q$), 'err:42501');
select pg_temp.expect('save_release_niet_voor_anon',
  pg_temp.run_with('anon', null, $q$select public.save_release(p_repo => 'app-repo', p_candidate_sha => 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')$q$), 'err:42501');
select pg_temp.expect('close_release_issues_niet_voor_anon',
  pg_temp.run_with('anon', null, $q$select public.close_release_issues('00000000-0000-0000-0000-0000000000ee')$q$), 'err:42501');

-- 2. Releases: wat een lid niet mag.
select pg_temp.expect('release_verwijderen_geweigerd',
  pg_temp.run_with('authenticated', pg_temp.als('lid'), $q$delete from public.releases$q$), 'err:42501');
select pg_temp.expect('release_candidate_sha_vast',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$update public.releases set candidate_sha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'$q$), 'err:42501');
select pg_temp.expect('release_repo_vast',
  pg_temp.run_with('authenticated', pg_temp.als('lid'), $q$update public.releases set repo = 'ticket-system'$q$), 'err:42501');
select pg_temp.expect('release_created_by_niet_te_zetten',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$insert into public.releases (repo, candidate_sha, created_by) values ('app-repo', 'dddddddddddddddddddddddddddddddddddddddd', '00000000-0000-0000-0000-0000000000a2')$q$), 'err:42501');
select pg_temp.expect('release_status_wijzigen_door_lid',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$update public.releases set status = 'gepromoveerd' where gate = 'rwpa gate'$q$), 'ok:1');
select pg_temp.expect('release_promoted_at_door_trigger',
  (select (promoted_at is not null and verified_at is null)::text from public.releases where gate = 'rwpa gate'), 'true');
select pg_temp.expect('release_dubbel_geweigerd',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$select public.save_release(p_repo => 'app-repo', p_candidate_sha => 'cdbb6305ec8f197a7520929109bf193d17d44c30')$q$), 'err:23505');
select pg_temp.expect('release_sha_vorm',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$select public.save_release(p_repo => 'app-repo', p_candidate_sha => 'cdbb630')$q$), 'err:23514');
select pg_temp.expect('release_gate_verplicht_bij_wachten',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$select public.save_release(p_repo => 'app-repo', p_candidate_sha => 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', p_status => 'wacht_op_gate')$q$), 'err:23514');
select pg_temp.expect('release_onbekend_ticket_laat_niets_achter',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$select public.save_release(p_repo => 'app-repo', p_candidate_sha => 'ffffffffffffffffffffffffffffffffffffffff', p_issues_set => '{900102,999999999}')$q$), 'err:23503');
select pg_temp.expect('release_na_fout_niet_aangemaakt',
  (select count(*) from public.releases where candidate_sha = 'ffffffffffffffffffffffffffffffffffffffff')::text, '0');

-- 3. close_release_issues: alleen bij geverifieerd, alleen de nog niet afgeronde.
select pg_temp.expect('sluiten_geweigerd_zolang_niet_geverifieerd',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$select public.close_release_issues(id) from public.releases where gate = 'rwpa gate'$q$), 'err:22023');
select pg_temp.expect('release_geverifieerd',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$update public.releases set status = 'geverifieerd', live_sha = 'cdbb6305ec8f197a7520929109bf193d17d44c30' where gate = 'rwpa gate'$q$), 'ok:1');
select pg_temp.expect('geverifieerd_zet_verified_at',
  (select (verified_at is not null)::text from public.releases where gate = 'rwpa gate'), 'true');
select pg_temp.expect('sluiten_door_connector_geeft_de_nummers',
  pg_temp.query_with('authenticated', pg_temp.als('connector'),
    $q$select public.close_release_issues(id)::text from public.releases where gate = 'rwpa gate'$q$), '{900102,900103}');
select pg_temp.expect('na_sluiten_staan_ze_op_done',
  (select string_agg(number::text || ':' || status::text, ',' order by number) from public.issues where number between 900102 and 900104),
  '900102:done,900103:done,900104:done');

-- 4. Wachten.
select pg_temp.expect('wachten_zonder_velden_geweigerd',
  pg_temp.run_with('authenticated', pg_temp.als('lid'), $q$update public.issues set status = 'waiting' where number = 900101$q$), 'err:23514');
select pg_temp.expect('wachten_met_velden',
  pg_temp.run_with('authenticated', pg_temp.als('connector'),
    $q$update public.issues set status = 'waiting', waiting_on = 'Supabase support', follow_up_on = '2026-10-10' where number = 900101$q$), 'ok:1');
select pg_temp.expect('opvolgen_vandaag_via_search_issues_v2',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select count(*) from public.search_issues_v2(p_follow_up_due => '2026-10-13') where number = 900101$q$), '1');
select pg_temp.expect('opvolgen_nog_niet_als_datum_later_is',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select count(*) from public.search_issues_v2(p_follow_up_due => '2026-10-09') where number = 900101$q$), '0');
select pg_temp.expect('andere_status_maakt_velden_leeg',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$update public.issues set status = 'in_progress', waiting_on = 'blijft niet' where number = 900101$q$), 'ok:1');
select pg_temp.expect('velden_leeg_na_wachten',
  (select (waiting_on is null and follow_up_on is null)::text from public.issues where number = 900101), 'true');

-- 5. Parent.
select pg_temp.expect('parent_zetten',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$update public.issues set parent_number = 900101 where number in (900102, 900103)$q$), 'ok:2');
select pg_temp.expect('parent_cyclus_geweigerd',
  pg_temp.run_with('authenticated', pg_temp.als('lid'), $q$update public.issues set parent_number = 900102 where number = 900101$q$), 'err:22023');
select pg_temp.expect('parent_zichzelf_geweigerd',
  pg_temp.run_with('authenticated', pg_temp.als('lid'), $q$update public.issues set parent_number = 900101 where number = 900101$q$), 'err:22023');
select pg_temp.expect('parent_bestaat_niet',
  pg_temp.run_with('authenticated', pg_temp.als('lid'), $q$update public.issues set parent_number = 999999999 where number = 900104$q$), 'err:23503');
select pg_temp.expect('zoeken_op_parent',
  pg_temp.query_with('authenticated', pg_temp.als('connector'),
    $q$select string_agg(number::text, ',' order by number) from public.search_issues_v2(p_parent => 900101)$q$), '900102,900103');

-- 6. Eigenaar.
select pg_temp.expect('eigenaar_lid',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$update public.issues set assignee_id = '00000000-0000-0000-0000-0000000000a2' where number = 900102$q$), 'ok:1');
select pg_temp.expect('eigenaar_geen_lid_geweigerd',
  pg_temp.run_with('authenticated', pg_temp.als('lid'),
    $q$update public.issues set assignee_id = '00000000-0000-0000-0000-0000000000a3' where number = 900103$q$), 'err:23503');
select pg_temp.expect('zoeken_op_eigenaar',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select string_agg(number::text, ',' order by number) from public.search_issues_v2(p_assignee => '00000000-0000-0000-0000-0000000000a2')$q$), '900102');
select pg_temp.expect('zoeken_zonder_eigenaar',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select count(*) from public.search_issues_v2(p_unassigned => true) where number between 900101 and 900104$q$), '3');
select pg_temp.expect('members_email_leesbaar_voor_lid',
  pg_temp.query_with('authenticated', pg_temp.als('lid'),
    $q$select email from public.members where user_id = '00000000-0000-0000-0000-0000000000a2'$q$), 'member-b@test.invalid');
select pg_temp.expect('members_email_niet_te_wijzigen',
  pg_temp.run_with('authenticated', pg_temp.als('lid'), $q$update public.members set email = 'x@test.invalid'$q$), 'err:42501');
select pg_temp.expect('nieuwe_issuevelden_niet_voor_een_buitenstaander',
  pg_temp.run_with('authenticated', pg_temp.als('buitenstaander'),
    $q$update public.issues set assignee_id = '00000000-0000-0000-0000-0000000000a1' where number = 900103$q$), 'ok:0');

-- 7. Oude functies blijven werken.
select pg_temp.expect('oude_save_issue_werkt_nog',
  pg_temp.run_with('authenticated', pg_temp.als('lid'), $q$select public.save_issue(p_number => 900104, p_priority => 2::smallint)$q$), 'ok:1');
select pg_temp.expect('oude_search_issues_werkt_nog',
  pg_temp.query_with('authenticated', pg_temp.als('lid'), $q$select count(*) from public.search_issues(p_query => 'rwpa')$q$), '4');

-- 8. Catalogus.
select pg_temp.expect('nieuwe_tabellen_rls_aan',
  (select string_agg(relname || '=' || relrowsecurity::text, ',' order by relname)
     from pg_class where relnamespace = 'public'::regnamespace and relname in ('releases', 'release_issues')),
  'release_issues=true,releases=true');
select pg_temp.expect('nieuwe_tabellen_policies',
  (select string_agg(tablename || ':' || policyname || ':' || cmd, ',' order by tablename, policyname)
     from pg_policies where schemaname = 'public' and tablename in ('releases', 'release_issues')),
  'release_issues:release_issues_delete:DELETE,release_issues:release_issues_insert:INSERT,release_issues:release_issues_select:SELECT,'
  'releases:releases_insert:INSERT,releases:releases_select:SELECT,releases:releases_update:UPDATE');
select pg_temp.expect('anon_heeft_niets_op_de_nieuwe_tabellen',
  (select count(*)::text from information_schema.role_table_grants
    where table_schema = 'public' and table_name in ('releases', 'release_issues') and grantee in ('anon', 'PUBLIC')), '0');
select pg_temp.expect('authenticated_heeft_geen_truncate_references_trigger_maintain_op_de_nieuwe_tabellen',
  (select count(*)::text from information_schema.role_table_grants
    where table_schema = 'public' and table_name in ('releases', 'release_issues') and grantee = 'authenticated'
      and privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN')), '0');
select pg_temp.expect('service_role_heeft_geen_truncate_maintain_op_de_nieuwe_tabellen',
  (select count(*)::text from information_schema.role_table_grants
    where table_schema = 'public' and table_name in ('releases', 'release_issues') and grantee = 'service_role'
      and privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN')), '0');
select pg_temp.expect('geen_security_definer_in_public',
  (select coalesce(bool_or(prosecdef), false)::text from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname in ('save_issue', 'search_issues', 'save_issue_v2', 'search_issues_v2', 'save_release', 'close_release_issues')), 'false');
select pg_temp.expect('search_path_leeg',
  (select bool_and(proconfig @> array['search_path=""'])::text from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname in ('save_issue', 'search_issues', 'save_issue_v2', 'search_issues_v2', 'save_release', 'close_release_issues')), 'true');
select pg_temp.expect('execute_alleen_voor_authenticated',
  (select string_agg(p.proname || ':' || r.rolname || '=' ||
            has_function_privilege(r.rolname, p.oid, 'EXECUTE')::text, ',' order by p.proname, r.rolname)
     from pg_proc p cross join (values ('anon'), ('authenticated'), ('service_role')) as r(rolname)
    where p.pronamespace = 'public'::regnamespace and p.proname in ('save_issue_v2', 'search_issues_v2', 'save_release', 'close_release_issues')),
  'close_release_issues:anon=false,close_release_issues:authenticated=true,close_release_issues:service_role=false,'
  'save_issue_v2:anon=false,save_issue_v2:authenticated=true,save_issue_v2:service_role=false,'
  'save_release:anon=false,save_release:authenticated=true,save_release:service_role=false,'
  'search_issues_v2:anon=false,search_issues_v2:authenticated=true,search_issues_v2:service_role=false');
select pg_temp.expect('public_heeft_geen_execute',
  (select coalesce(bool_or(acl::text like '=%'), false)::text
     from pg_proc p, unnest(coalesce(p.proacl, '{}')) as acl
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('save_issue_v2', 'search_issues_v2', 'save_release', 'close_release_issues')), 'false');
select pg_temp.expect('triggers_aan',
  (select string_agg(tgname || '=' || tgenabled::text, ',' order by tgname) from pg_trigger
    where not tgisinternal and tgname in ('issues_touch', 'issues_parent_check', 'releases_touch')),
  'issues_parent_check=O,issues_touch=O,releases_touch=O');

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
