-- Toegangstest voor de tracker.
--
-- Draai dit tegen het project ticket-system (<project-ref>), via de
-- Supabase-MCP (execute_sql) of `supabase db query`. Het script zet eigen
-- fixtures neer, imiteert de rollen met echte JWT-claims en laat NIETS achter:
-- het eindigt bewust met een exception, waardoor alles terugdraait. De uitslag
-- staat in de foutmelding. Bericht begint met ALL_OK = alle checks geslaagd,
-- met SOME_FAILED = kijk naar de regels die met FAIL beginnen.
--
-- Crasht het script halverwege (bijvoorbeeld door een syntaxisfout), dan is de
-- nummerteller niet hersteld; de import zet de teller sowieso opnieuw.
--
-- Wat het bewijst: anon kan niets; een account buiten de allowlist ziet niets;
-- een lid zonder MFA (aal1) ziet niets; een lid met MFA (aal2) kan precies wat
-- het mag en niet meer; en de catalogus draagt geen verrassende rechten.

create temp table t_results (name text primary key, ok boolean not null, detail text);

-- nextval draait niet terug met de transactie. Zonder dit laat elke testrun
-- gaten in de TKT-nummers achter; de teller wordt aan het eind hersteld.
create temp table t_seq as
  select pg_get_serial_sequence('public.issues', 'number') as seq,
         (select last_value from public.issues_number_seq) as last_value,
         (select is_called from public.issues_number_seq) as is_called;

-- Voert een statement uit als een rol met opgegeven JWT-claims en geeft terug
-- wat er gebeurde: 'ok:<aantal rijen>' of 'err:<sqlstate>'.
create function pg_temp.run_as(p_role text, p_uid uuid, p_aal text, p_sql text)
returns text
language plpgsql
as $$
declare
  v_count bigint;
  v_outcome text;
begin
  perform set_config(
    'request.jwt.claims',
    case when p_uid is null then ''
         else json_build_object('sub', p_uid, 'role', p_role, 'aal', p_aal)::text end,
    true
  );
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

-- Fixtures (als postgres): twee leden, één buitenstaander, twee issues.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'member-a@test.invalid'),
  ('00000000-0000-0000-0000-0000000000a2', 'member-b@test.invalid'),
  ('00000000-0000-0000-0000-0000000000a3', 'outsider@test.invalid');
insert into public.members (user_id, display_name) values
  ('00000000-0000-0000-0000-0000000000a1', 'Lid A'),
  ('00000000-0000-0000-0000-0000000000a2', 'Lid B');
insert into public.issues (number, title) values (900001, 'fixture een'), (900002, 'fixture twee');

-- anon: niets, nergens.
select pg_temp.expect('anon_select_' || t,
  pg_temp.run_as('anon', null, null, 'select 1 from public.' || t), 'err:42501')
from unnest(array['members', 'issues', 'labels', 'issue_labels', 'relations', 'comments', 'oauth_grants']) as t;

select pg_temp.expect('anon_insert_issue',
  pg_temp.run_as('anon', null, null, $q$insert into public.issues (title) values ('x')$q$), 'err:42501');
select pg_temp.expect('anon_geen_toegang_tot_app_private',
  pg_temp.run_as('anon', null, null, 'select app_private.is_active_member()'), 'err:42501');
select pg_temp.expect('anon_kan_rls_auto_enable_niet_aanroepen',
  pg_temp.run_as('anon', null, null, 'select public.rls_auto_enable()'), 'err:42501');
select pg_temp.expect('authenticated_kan_rls_auto_enable_niet_aanroepen',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2', 'select public.rls_auto_enable()'), 'err:42501');

-- Ook een ingelogd lid met MFA kan de poortwachter niet rechtstreeks aanroepen:
-- het schema is dicht, alleen de policies gebruiken de functie.
select pg_temp.expect('lid_aal2_kan_app_private_niet_rechtstreeks_aanroepen',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2', 'select app_private.is_active_member()'), 'err:42501');

-- Buitenstaander met MFA: ingelogd, maar niet op de allowlist.
select pg_temp.expect('buitenstaander_ziet_geen_issues',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a3', 'aal2', 'select 1 from public.issues'), 'ok:0');
select pg_temp.expect('buitenstaander_ziet_geen_members',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a3', 'aal2', 'select 1 from public.members'), 'ok:0');
select pg_temp.expect('buitenstaander_kan_niet_schrijven',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a3', 'aal2',
    $q$insert into public.issues (title) values ('x')$q$), 'err:42501');

-- Lid zonder MFA (aal1): wachtwoord alleen is niet genoeg.
select pg_temp.expect('lid_aal1_ziet_geen_issues',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal1', 'select 1 from public.issues'), 'ok:0');
select pg_temp.expect('lid_aal1_kan_niet_schrijven',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal1',
    $q$insert into public.issues (title) values ('x')$q$), 'err:42501');
select pg_temp.expect('lid_zonder_aal_claim_ziet_niets',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', null, 'select 1 from public.issues'), 'ok:0');

-- Lid met MFA (aal2): lezen.
-- Verwachting is het werkelijke aantal rijen, zodat de test ook klopt zodra
-- er echte leden en geïmporteerde issues in staan.
select pg_temp.expect('lid_aal2_ziet_alle_issues',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2', 'select 1 from public.issues'),
  'ok:' || (select count(*) from public.issues));
select pg_temp.expect('lid_aal2_ziet_alle_members',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2', 'select 1 from public.members'),
  'ok:' || (select count(*) from public.members));

-- Lid met MFA: issues aanmaken en wijzigen, binnen de kolomrechten.
select pg_temp.expect('lid_aal2_maakt_issue_aan',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$insert into public.issues (title, description, priority) values ('nieuw', '# markdown', 2)$q$), 'ok:1');
select pg_temp.expect('nieuw_issue_krijgt_nummer_uit_identity_en_maker',
  (select (number < 900000 and created_by = '00000000-0000-0000-0000-0000000000a1')::text
     from public.issues where title = 'nieuw'), 'true');
select pg_temp.expect('lid_kiest_geen_eigen_nummer',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$insert into public.issues (number, title) values (5, 'x')$q$), 'err:42501');
select pg_temp.expect('lid_zet_geen_created_by',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$insert into public.issues (title, created_by) values ('x', '00000000-0000-0000-0000-0000000000a2')$q$), 'err:42501');
select pg_temp.expect('lid_wijzigt_titel',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$update public.issues set title = 'gewijzigd' where number = 900001$q$), 'ok:1');
select pg_temp.expect('lid_wijzigt_nummer_niet',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$update public.issues set number = 1 where number = 900001$q$), 'err:42501');
select pg_temp.expect('lid_zet_completed_at_niet_zelf',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$update public.issues set completed_at = now() where number = 900001$q$), 'err:42501');
select pg_temp.expect('lid_verwijdert_geen_issue',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$delete from public.issues where number = 900001$q$), 'err:42501');

-- Tijdstempels volgen de status. Elke stap is twee statements: de wijziging en
-- daarna het gevolg. Een statement ziet zijn eigen snapshot en dus niet wat
-- run_as er middenin wijzigt; in één statement zou het gevolg onzichtbaar zijn.
select pg_temp.expect('status_done_wordt_toegepast',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$update public.issues set status = 'done' where number = 900001$q$), 'ok:1');
select pg_temp.expect('status_done_zet_completed_at',
  (select (completed_at is not null and canceled_at is null)::text from public.issues where number = 900001), 'true');
select pg_temp.expect('status_todo_wordt_toegepast',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$update public.issues set status = 'todo' where number = 900001$q$), 'ok:1');
select pg_temp.expect('terug_naar_todo_wist_completed_at',
  (select (completed_at is null and canceled_at is null)::text from public.issues where number = 900001), 'true');
select pg_temp.expect('status_canceled_wordt_toegepast',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$update public.issues set status = 'canceled' where number = 900001$q$), 'ok:1');
select pg_temp.expect('status_canceled_zet_canceled_at',
  (select (canceled_at is not null and completed_at is null)::text from public.issues where number = 900001), 'true');

-- updated_at schuift bij een echte wijziging en blijft staan bij een no-op.
update public.issues set updated_at = timestamptz '2000-01-01' where number = 900002;
select pg_temp.expect('noop_update_wordt_toegepast',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$update public.issues set title = title where number = 900002$q$), 'ok:1');
select pg_temp.expect('noop_update_laat_updated_at_staan',
  (select (updated_at = timestamptz '2000-01-01')::text from public.issues where number = 900002), 'true');
select pg_temp.expect('echte_wijziging_wordt_toegepast',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$update public.issues set title = 'andere titel' where number = 900002$q$), 'ok:1');
select pg_temp.expect('echte_wijziging_schuift_updated_at',
  (select (updated_at > timestamptz '2000-01-01')::text from public.issues where number = 900002), 'true');

-- Opmerkingen: alleen als jezelf, alleen eigen opmerkingen wijzigen of wissen.
select pg_temp.expect('lid_plaatst_opmerking',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$insert into public.comments (issue_number, body) values (900001, 'eerste')$q$), 'ok:1');
select pg_temp.expect('opmerking_krijgt_auteur_uit_jwt',
  (select (author_id = '00000000-0000-0000-0000-0000000000a1')::text from public.comments where body = 'eerste'), 'true');
select pg_temp.expect('lid_kan_niet_als_ander_posten',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$insert into public.comments (issue_number, body, author_id) values (900001, 'vals', '00000000-0000-0000-0000-0000000000a2')$q$), 'err:42501');
select pg_temp.expect('ander_lid_wijzigt_opmerking_niet',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a2', 'aal2',
    $q$update public.comments set body = 'gekaapt' where body = 'eerste'$q$), 'ok:0');
select pg_temp.expect('ander_lid_wist_opmerking_niet',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a2', 'aal2',
    $q$delete from public.comments where body = 'eerste'$q$), 'ok:0');
select pg_temp.expect('auteur_wijzigt_eigen_opmerking',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$update public.comments set body = 'bewerkt' where body = 'eerste'$q$), 'ok:1');
select pg_temp.expect('auteur_wist_eigen_opmerking',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$delete from public.comments where body = 'bewerkt'$q$), 'ok:1');

-- De allowlist is niet via de API te wijzigen.
select pg_temp.expect('lid_voegt_geen_member_toe',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$insert into public.members (user_id, display_name) values ('00000000-0000-0000-0000-0000000000a3', 'binnengeslopen')$q$), 'err:42501');
select pg_temp.expect('lid_wijzigt_members_niet',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$update public.members set display_name = 'x'$q$), 'err:42501');
select pg_temp.expect('lid_wist_members_niet',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$delete from public.members$q$), 'err:42501');

-- Labels en relaties. De labelnaam is eigen aan de test: sinds de import staan er
-- echte labels (zoals "model: Sonnet 4.6") en een botsing zou de test laten falen.
select pg_temp.expect('lid_maakt_label',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$insert into public.labels (name, color) values ('testlabel access-sql', '#aabbcc')$q$), 'ok:1');
select pg_temp.expect('labelnaam_is_hoofdletterongevoelig_uniek',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$insert into public.labels (name) values ('TESTLABEL Access-SQL')$q$), 'err:23505');
select pg_temp.expect('label_kleur_moet_hex_zijn',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$insert into public.labels (name, color) values ('kleur', 'rood')$q$), 'err:23514');
select pg_temp.expect('lid_hangt_label_aan_issue',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$insert into public.issue_labels (issue_number, label_id) select 900001, id from public.labels where name = 'testlabel access-sql'$q$), 'ok:1');
select pg_temp.expect('relatie_met_zichzelf_kan_niet',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$insert into public.relations (from_issue, to_issue, type) values (900001, 900001, 'blocks')$q$), 'err:23514');
select pg_temp.expect('lid_legt_blocks_relatie',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$insert into public.relations (from_issue, to_issue, type) values (900001, 900002, 'blocks')$q$), 'ok:1');
select pg_temp.expect('related_eerste_keer',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$insert into public.relations (from_issue, to_issue, type) values (900001, 900002, 'related')$q$), 'ok:1');
select pg_temp.expect('related_omgekeerd_is_dezelfde_relatie',
  pg_temp.run_as('authenticated', '00000000-0000-0000-0000-0000000000a1', 'aal2',
    $q$insert into public.relations (from_issue, to_issue, type) values (900002, 900001, 'related')$q$), 'err:23505');

-- Catalogus: geen verrassende rechten, nu of voor toekomstige tabellen.
select pg_temp.expect('anon_heeft_op_geen_enkele_tabel_rechten',
  (select count(*)::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
      and has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')), '0');
select pg_temp.expect('authenticated_heeft_geen_truncate_references_trigger_maintain',
  (select count(*)::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
      and has_table_privilege('authenticated', c.oid, 'TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')), '0');
select pg_temp.expect('service_role_heeft_geen_truncate_maintain',
  (select count(*)::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
      and has_table_privilege('service_role', c.oid, 'TRUNCATE,MAINTAIN')), '0');
select pg_temp.expect('elke_publieke_tabel_heeft_rls',
  (select count(*)::text from pg_tables where schemaname = 'public' and not rowsecurity), '0');
select pg_temp.expect('app_private_heeft_geen_usage_voor_anon_en_authenticated',
  (select (has_schema_privilege('anon', 'app_private', 'USAGE')
        or has_schema_privilege('authenticated', 'app_private', 'USAGE'))::text), 'false');
select pg_temp.expect('geen_security_definer_in_public_die_anon_of_authenticated_mag_uitvoeren',
  (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
      and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE'))), '0');
-- Functies die bij een extensie horen (deptype 'e') zijn niet van dit project.
select pg_temp.expect('anon_kan_geen_eigen_functie_in_public_uitvoeren',
  (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'EXECUTE')
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')), '0');

-- Uitslag in de foutmelding; de exception draait alles terug.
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
