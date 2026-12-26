-- Toegangstest voor de Claude-connector: grants en clienttokens.
--
-- Draai dit tegen het project ticket-system (<project-ref>), via de
-- Supabase-MCP (execute_sql) of `supabase db query`, net als access.sql. Het zet
-- eigen fixtures neer (ook testclients in auth.oauth_clients), imiteert tokens met
-- echte JWT-claims en laat NIETS achter: het eindigt met een exception, waardoor
-- alles terugdraait. Uitslag in de melding: ALL_OK of SOME_FAILED.
--
-- Een "clienttoken" is wat Supabase via OAuth uitgeeft: aal = aal1 en een claim
-- client_id (supabase/auth, tokens.AccessTokenClaims). Een "sessie" is de gewone
-- browserlogin zonder client_id.
--
-- Wat het bewijst: een token met alleen het wachtwoord (aal1, client_id) zonder
-- grant ziet niets; met grant precies wat een lid mag; ingetrokken grant = direct
-- niets; een andere client_id, een andere gebruiker of een client die niet meer
-- handmatig, vertrouwelijk en met exact de Claude-redirect is, ziet niets; en
-- grants zijn alleen vanuit een aal2-sessie te leggen, te zien en in te trekken.
-- Voor ChatGPT en Codex (20261025103232_oauth_trusted_redirects.sql): hetzelfde voor
-- hun clients (de test voegt zelf voorbeeld-redirects toe, zoals de eigenaar dat doet), alleen met een redirect die exact in app_private.oauth_trusted_redirects
-- staat; een rij daaruit weghalen sluit die koppeling direct.
-- Voor Antigravity:
-- hetzelfde, met de redirect https://antigravity.google/oauth-callback.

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

-- Claims zoals Supabase ze zet: een sessie (geen client_id) en een clienttoken.
create function pg_temp.sessie(p_uid uuid, p_aal text) returns jsonb
language sql as $$
  select jsonb_build_object('sub', p_uid, 'role', 'authenticated', 'aud', 'authenticated', 'aal', p_aal,
                            'amr', jsonb_build_array(jsonb_build_object('method', 'password', 'timestamp', 1)));
$$;

create function pg_temp.client(p_uid uuid, p_client uuid, p_aal text default 'aal1') returns jsonb
language sql as $$
  select jsonb_build_object('sub', p_uid, 'role', 'authenticated', 'aud', 'authenticated', 'aal', p_aal,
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

-- Fixtures. a1 en a2 zijn leden, a3 niet.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'member-a@test.invalid'),
  ('00000000-0000-0000-0000-0000000000a2', 'member-b@test.invalid'),
  ('00000000-0000-0000-0000-0000000000a3', 'outsider@test.invalid');
insert into public.members (user_id, display_name) values
  ('00000000-0000-0000-0000-0000000000a1', 'Lid A'),
  ('00000000-0000-0000-0000-0000000000a2', 'Lid B');
insert into public.issues (number, title) values (900001, 'fixture een');

-- Voorbeeld-redirects voor ChatGPT en Codex, zoals de eigenaar ze na het aanmaken van de
-- clients zelf in de lijst zet (de migraties bevatten alleen Claude en Antigravity).
insert into app_private.oauth_trusted_redirects (redirect_uri, label) values
  ('https://chatgpt.com/connector/oauth/example_chatgpt_id', 'ChatGPT: voorbeeld'),
  ('http://127.0.0.1:33418/callback/example_codex_id', 'Codex (lokaal, poort 33418)');

-- Testclients, in de vorm van auth.oauth_clients (supabase/auth models.OAuthServerClient).
-- c1: zoals de echte Claude-client. c2: net zo vertrouwd, maar zonder grant.
-- c3..c7: telkens één eigenschap anders. c8: vertrouwd met client_secret_post.
-- c9: zoals de ChatGPT-client, c10: zoals een Codex-client (loopback), beide met een
-- redirect uit de lijst. cb: een ChatGPT-callback die niet in de lijst staat.
-- c11: zoals de Antigravity-client. cc: een Antigravity-pad dat er alleen op lijkt.
insert into auth.oauth_clients
  (id, client_name, registration_type, client_type, token_endpoint_auth_method, redirect_uris, grant_types, created_at, updated_at, deleted_at)
values
  ('00000000-0000-0000-0000-0000000000c1', 'Test Claude', 'manual', 'confidential', 'client_secret_basic',
   'https://claude.ai/api/mcp/auth_callback', 'authorization_code,refresh_token', now(), now(), null),
  ('00000000-0000-0000-0000-0000000000c2', 'Andere vertrouwde', 'manual', 'confidential', 'client_secret_basic',
   'https://claude.ai/api/mcp/auth_callback', 'authorization_code,refresh_token', now(), now(), null),
  ('00000000-0000-0000-0000-0000000000c3', 'Publiek', 'manual', 'public', 'none',
   'https://claude.ai/api/mcp/auth_callback', 'authorization_code,refresh_token', now(), now(), null),
  ('00000000-0000-0000-0000-0000000000c4', 'Dynamisch', 'dynamic', 'confidential', 'client_secret_basic',
   'https://claude.ai/api/mcp/auth_callback', 'authorization_code,refresh_token', now(), now(), null),
  ('00000000-0000-0000-0000-0000000000c5', 'Extra redirect', 'manual', 'confidential', 'client_secret_basic',
   'https://claude.ai/api/mcp/auth_callback,https://evil.example/cb', 'authorization_code,refresh_token', now(), now(), null),
  ('00000000-0000-0000-0000-0000000000c6', 'Verwijderd', 'manual', 'confidential', 'client_secret_basic',
   'https://claude.ai/api/mcp/auth_callback', 'authorization_code,refresh_token', now(), now(), now()),
  ('00000000-0000-0000-0000-0000000000c7', 'Andere redirect', 'manual', 'confidential', 'client_secret_basic',
   'https://evil.example/cb', 'authorization_code,refresh_token', now(), now(), null),
  ('00000000-0000-0000-0000-0000000000c8', 'Vertrouwd post', 'manual', 'confidential', 'client_secret_post',
   'https://claude.ai/api/mcp/auth_callback', 'authorization_code,refresh_token', now(), now(), null),
  ('00000000-0000-0000-0000-0000000000c9', 'Test ChatGPT', 'manual', 'confidential', 'client_secret_post',
   'https://chatgpt.com/connector/oauth/example_chatgpt_id', 'authorization_code,refresh_token', now(), now(), null),
  ('00000000-0000-0000-0000-000000000c10', 'Test Codex', 'manual', 'confidential', 'client_secret_basic',
   'http://127.0.0.1:33418/callback/example_codex_id', 'authorization_code,refresh_token', now(), now(), null),
  ('00000000-0000-0000-0000-0000000000cb', 'ChatGPT onbekende callback', 'manual', 'confidential', 'client_secret_post',
   'https://chatgpt.com/connector/oauth/onbekend', 'authorization_code,refresh_token', now(), now(), null),
  ('00000000-0000-0000-0000-000000000c11', 'Test Antigravity', 'manual', 'confidential', 'client_secret_basic',
   'https://antigravity.google/oauth-callback', 'authorization_code,refresh_token', now(), now(), null),
  ('00000000-0000-0000-0000-0000000000cc', 'Antigravity ander pad', 'manual', 'confidential', 'client_secret_basic',
   'https://antigravity.google/oauth-callback/extra', 'authorization_code,refresh_token', now(), now(), null);

-- 1. Gewone sessies werken als vanouds.
select pg_temp.expect('sessie_aal2_lid_ziet_issues',
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a1', 'aal2'), 'select 1 from public.issues'),
  'ok:' || (select count(*) from public.issues));
select pg_temp.expect('sessie_aal1_lid_ziet_niets',
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a1', 'aal1'), 'select 1 from public.issues'), 'ok:0');

-- 2. Alleen het wachtwoord: een clienttoken zonder grant ziet en schrijft niets.
select pg_temp.expect('clienttoken_zonder_grant_ziet_geen_issues',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1'),
    'select 1 from public.issues'), 'ok:0');
select pg_temp.expect('clienttoken_zonder_grant_ziet_geen_members',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1'),
    'select 1 from public.members'), 'ok:0');
select pg_temp.expect('clienttoken_zonder_grant_schrijft_niet',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1'),
    $q$insert into public.issues (title) values ('via client zonder grant')$q$), 'err:42501');
select pg_temp.expect('clienttoken_met_aal2_claim_zonder_grant_ziet_niets',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'aal2'),
    'select 1 from public.issues'), 'ok:0');

-- 3. Grants leggen: alleen een lid met een aal2-sessie, alleen voor een vertrouwde client.
select pg_temp.expect('sessie_aal1_legt_geen_grant',
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a1', 'aal1'),
    $q$insert into public.oauth_grants (client_id) values ('00000000-0000-0000-0000-0000000000c1')$q$), 'err:42501');
select pg_temp.expect('clienttoken_legt_geen_grant',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1'),
    $q$insert into public.oauth_grants (client_id) values ('00000000-0000-0000-0000-0000000000c1')$q$), 'err:42501');
select pg_temp.expect('clienttoken_met_aal2_claim_legt_geen_grant',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'aal2'),
    $q$insert into public.oauth_grants (client_id) values ('00000000-0000-0000-0000-0000000000c1')$q$), 'err:42501');
select pg_temp.expect('buitenstaander_legt_geen_grant',
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a3', 'aal2'),
    $q$insert into public.oauth_grants (client_id) values ('00000000-0000-0000-0000-0000000000c1')$q$), 'err:42501');
select pg_temp.expect('anon_legt_geen_grant',
  pg_temp.run_with('anon', null,
    $q$insert into public.oauth_grants (client_id) values ('00000000-0000-0000-0000-0000000000c1')$q$), 'err:42501');

select pg_temp.expect('geen_grant_voor_' || naam,
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a1', 'aal2'),
    format('insert into public.oauth_grants (client_id) values (%L)', id)), 'err:42501')
from (values
  ('publieke_client', '00000000-0000-0000-0000-0000000000c3'),
  ('dynamische_client', '00000000-0000-0000-0000-0000000000c4'),
  ('client_met_extra_redirect', '00000000-0000-0000-0000-0000000000c5'),
  ('verwijderde_client', '00000000-0000-0000-0000-0000000000c6'),
  ('client_met_andere_redirect', '00000000-0000-0000-0000-0000000000c7'),
  ('chatgpt_callback_niet_in_de_lijst', '00000000-0000-0000-0000-0000000000cb'),
  ('antigravity_pad_niet_in_de_lijst', '00000000-0000-0000-0000-0000000000cc'),
  ('onbekende_client', '00000000-0000-0000-0000-0000000000cf')
) as v(naam, id);

select pg_temp.expect('lid_kiest_geen_gebruiker_voor_grant',
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a1', 'aal2'),
    $q$insert into public.oauth_grants (client_id, user_id) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000a2')$q$), 'err:42501');
select pg_temp.expect('lid_zet_geen_eigen_redirects',
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a1', 'aal2'),
    $q$insert into public.oauth_grants (client_id, redirect_uris) values ('00000000-0000-0000-0000-0000000000c1', 'https://claude.ai/api/mcp/auth_callback')$q$), 'err:42501');

select pg_temp.expect('lid_aal2_legt_grant',
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a1', 'aal2'),
    $q$insert into public.oauth_grants (client_id) values ('00000000-0000-0000-0000-0000000000c1')$q$), 'ok:1');
select pg_temp.expect('grant_draagt_gebruiker_naam_en_redirects_uit_de_database',
  (select (user_id = '00000000-0000-0000-0000-0000000000a1'
           and client_name = 'Test Claude'
           and redirect_uris = 'https://claude.ai/api/mcp/auth_callback')::text
     from public.oauth_grants where client_id = '00000000-0000-0000-0000-0000000000c1'), 'true');
select pg_temp.expect('dubbele_grant_kan_niet',
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a1', 'aal2'),
    $q$insert into public.oauth_grants (client_id) values ('00000000-0000-0000-0000-0000000000c1')$q$), 'err:23505');
select pg_temp.expect('grant_voor_vertrouwde_client_met_client_secret_post',
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a2', 'aal2'),
    $q$insert into public.oauth_grants (client_id) values ('00000000-0000-0000-0000-0000000000c8')$q$), 'ok:1');

-- 4. Met grant: precies wat een lid mag.
select pg_temp.expect('clienttoken_met_grant_ziet_issues',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1'),
    'select 1 from public.issues'),
  'ok:' || (select count(*) from public.issues));
select pg_temp.expect('clienttoken_met_grant_maakt_issue',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1'),
    $q$insert into public.issues (title) values ('via de connector')$q$), 'ok:1');
select pg_temp.expect('issue_van_connector_staat_op_naam_van_het_account',
  (select (created_by = '00000000-0000-0000-0000-0000000000a1')::text from public.issues where title = 'via de connector'), 'true');
select pg_temp.expect('clienttoken_met_grant_plaatst_opmerking',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1'),
    $q$insert into public.comments (issue_number, body) values (900001, 'via de connector')$q$), 'ok:1');
select pg_temp.expect('clienttoken_met_grant_zet_issue_op_done',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1'),
    $q$update public.issues set status = 'done' where number = 900001$q$), 'ok:1');
select pg_temp.expect('clienttoken_met_grant_ziet_grants_niet',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1'),
    'select 1 from public.oauth_grants'), 'ok:0');
select pg_temp.expect('clienttoken_met_grant_trekt_niets_in',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1'),
    'delete from public.oauth_grants'), 'ok:0');
select pg_temp.expect('clienttoken_met_grant_voegt_geen_member_toe',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1'),
    $q$insert into public.members (user_id, display_name) values ('00000000-0000-0000-0000-0000000000a3', 'x')$q$), 'err:42501');
select pg_temp.expect('clienttoken_met_grant_via_client_secret_post',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000c8'),
    'select 1 from public.issues'),
  'ok:' || (select count(*) from public.issues));

-- 5. Een andere client_id of een andere gebruiker: niets.
select pg_temp.expect('clienttoken_andere_client_ziet_niets',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c2'),
    'select 1 from public.issues'), 'ok:0');
select pg_temp.expect('clienttoken_andere_gebruiker_zelfde_client_ziet_niets',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000c1'),
    'select 1 from public.issues'), 'ok:0');
select pg_temp.expect('clienttoken_buitenstaander_ziet_niets',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000c1'),
    'select 1 from public.issues'), 'ok:0');
select pg_temp.expect('clienttoken_met_onzin_client_id_ziet_niets',
  pg_temp.run_with('authenticated',
    pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1') || '{"client_id": "geen-uuid"}',
    'select 1 from public.issues'), 'ok:0');

-- 6. De client verandert na het goedkeuren: elke afwijking sluit de deur, terugzetten opent hem.
create function pg_temp.ziet_c1() returns text language sql as $$
  select pg_temp.run_with('authenticated',
    pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1'),
    'select 1 from public.issues');
$$;

update auth.oauth_clients set redirect_uris = redirect_uris || ',https://evil.example/cb' where id = '00000000-0000-0000-0000-0000000000c1';
select pg_temp.expect('extra_redirect_achteraf_sluit_af', pg_temp.ziet_c1(), 'ok:0');
update auth.oauth_clients set redirect_uris = 'https://claude.ai/api/mcp/auth_callback' where id = '00000000-0000-0000-0000-0000000000c1';

update auth.oauth_clients set client_type = 'public', token_endpoint_auth_method = 'none' where id = '00000000-0000-0000-0000-0000000000c1';
select pg_temp.expect('publiek_achteraf_sluit_af', pg_temp.ziet_c1(), 'ok:0');
update auth.oauth_clients set client_type = 'confidential', token_endpoint_auth_method = 'client_secret_basic' where id = '00000000-0000-0000-0000-0000000000c1';

update auth.oauth_clients set registration_type = 'dynamic' where id = '00000000-0000-0000-0000-0000000000c1';
select pg_temp.expect('dynamisch_achteraf_sluit_af', pg_temp.ziet_c1(), 'ok:0');
update auth.oauth_clients set registration_type = 'manual' where id = '00000000-0000-0000-0000-0000000000c1';

update auth.oauth_clients set deleted_at = now() where id = '00000000-0000-0000-0000-0000000000c1';
select pg_temp.expect('client_verwijderd_sluit_af', pg_temp.ziet_c1(), 'ok:0');
update auth.oauth_clients set deleted_at = null where id = '00000000-0000-0000-0000-0000000000c1';

update public.oauth_grants set redirect_uris = 'https://claude.ai/api/mcp/auth_callback/' where client_id = '00000000-0000-0000-0000-0000000000c1';
select pg_temp.expect('grant_met_andere_redirects_dan_de_client_sluit_af', pg_temp.ziet_c1(), 'ok:0');
update public.oauth_grants set redirect_uris = 'https://claude.ai/api/mcp/auth_callback' where client_id = '00000000-0000-0000-0000-0000000000c1';

select pg_temp.expect('na_terugzetten_weer_toegang', pg_temp.ziet_c1(), 'ok:' || (select count(*) from public.issues));

-- 7. Van de allowlist af: ook met grant niets.
update public.members set user_id = '00000000-0000-0000-0000-0000000000a3' where user_id = '00000000-0000-0000-0000-0000000000a1';
select pg_temp.expect('geen_lid_meer_sluit_af', pg_temp.ziet_c1(), 'ok:0');
update public.members set user_id = '00000000-0000-0000-0000-0000000000a1' where user_id = '00000000-0000-0000-0000-0000000000a3';

-- 7b. ChatGPT, Codex en Antigravity: dezelfde poort, eigen redirect uit de lijst.
select pg_temp.expect('lid_aal2_legt_grant_voor_' || naam,
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a2', 'aal2'),
    format('insert into public.oauth_grants (client_id) values (%L)', id)), 'ok:1')
from (values
  ('chatgpt', '00000000-0000-0000-0000-0000000000c9'),
  ('codex', '00000000-0000-0000-0000-000000000c10'),
  ('antigravity', '00000000-0000-0000-0000-000000000c11')
) as v(naam, id);
-- (cid, niet id: in de subquery zou id de kolom oauth_grants.id zijn.)
select pg_temp.expect('grant_' || naam || '_draagt_zijn_eigen_redirect',
  (select g.redirect_uris from public.oauth_grants g where g.client_id = v.cid::uuid), uri)
from (values
  ('chatgpt', '00000000-0000-0000-0000-0000000000c9', 'https://chatgpt.com/connector/oauth/example_chatgpt_id'),
  ('codex', '00000000-0000-0000-0000-000000000c10', 'http://127.0.0.1:33418/callback/example_codex_id'),
  ('antigravity', '00000000-0000-0000-0000-000000000c11', 'https://antigravity.google/oauth-callback')
) as v(naam, cid, uri);
select pg_temp.expect(naam || '_token_met_grant_leest_issues',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a2', id::uuid),
    'select 1 from public.issues'),
  'ok:' || (select count(*) from public.issues))
from (values
  ('chatgpt', '00000000-0000-0000-0000-0000000000c9'),
  ('codex', '00000000-0000-0000-0000-000000000c10'),
  ('antigravity', '00000000-0000-0000-0000-000000000c11')
) as v(naam, id);
select pg_temp.expect(naam || '_token_met_grant_plaatst_opmerking',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a2', id::uuid),
    format('insert into public.comments (issue_number, body) values (900001, %L)', 'via ' || naam)), 'ok:1')
from (values
  ('chatgpt', '00000000-0000-0000-0000-0000000000c9'),
  ('codex', '00000000-0000-0000-0000-000000000c10'),
  ('antigravity', '00000000-0000-0000-0000-000000000c11')
) as v(naam, id);
select pg_temp.expect('opmerking_van_' || naam || '_staat_op_naam_van_het_lid',
  (select (author_id = '00000000-0000-0000-0000-0000000000a2')::text from public.comments where body = 'via ' || naam), 'true')
from (values ('chatgpt'), ('codex'), ('antigravity')) as v(naam);
select pg_temp.expect('chatgpt_token_van_ander_lid_zonder_grant_ziet_niets',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c9'),
    'select 1 from public.issues'), 'ok:0');
select pg_temp.expect('grant_op_chatgpt_opent_codex_niet',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000c10'),
    'select 1 from public.issues'), 'ok:0');
select pg_temp.expect('antigravity_token_van_ander_lid_zonder_grant_ziet_niets',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000c11'),
    'select 1 from public.issues'), 'ok:0');

-- Antigravity: een ander pad bij de client achteraf sluit af; terug opent weer.
update auth.oauth_clients set redirect_uris = 'https://antigravity.google/oauth-callback/extra' where id = '00000000-0000-0000-0000-000000000c11';
select pg_temp.expect('antigravity_ander_pad_achteraf_sluit_af',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-000000000c11'),
    'select 1 from public.issues'), 'ok:0');
update auth.oauth_clients set redirect_uris = 'https://antigravity.google/oauth-callback' where id = '00000000-0000-0000-0000-000000000c11';
select pg_temp.expect('antigravity_redirect_terug_opent_weer',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-000000000c11'),
    'select 1 from public.issues'),
  'ok:' || (select count(*) from public.issues));

-- Andere redirect bij de client achteraf (ook een andere ChatGPT-callback): dicht.
update auth.oauth_clients set redirect_uris = 'https://chatgpt.com/connector/oauth/onbekend' where id = '00000000-0000-0000-0000-0000000000c9';
select pg_temp.expect('chatgpt_andere_callback_achteraf_sluit_af',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000c9'),
    'select 1 from public.issues'), 'ok:0');
update auth.oauth_clients set redirect_uris = 'https://chatgpt.com/connector/oauth/example_chatgpt_id' where id = '00000000-0000-0000-0000-0000000000c9';

-- De eigenaar haalt de redirect uit de lijst: die koppeling is direct dicht, de rest niet.
-- (Binnen een do-blok: zie AGENTS.md over de Supabase-MCP en een kale delete.)
do $$ begin
  delete from app_private.oauth_trusted_redirects where redirect_uri = 'https://chatgpt.com/connector/oauth/example_chatgpt_id';
end $$;
select pg_temp.expect('redirect_uit_de_lijst_sluit_chatgpt_af',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000c9'),
    'select 1 from public.issues'), 'ok:0');
select pg_temp.expect('redirect_uit_de_lijst_laat_codex_open',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-000000000c10'),
    'select 1 from public.issues'),
  'ok:' || (select count(*) from public.issues));
select pg_temp.expect('redirect_uit_de_lijst_laat_antigravity_open',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-000000000c11'),
    'select 1 from public.issues'),
  'ok:' || (select count(*) from public.issues));
insert into app_private.oauth_trusted_redirects (redirect_uri, label)
  values ('https://chatgpt.com/connector/oauth/example_chatgpt_id', 'ChatGPT: voorbeeld');
select pg_temp.expect('redirect_terug_in_de_lijst_opent_chatgpt',
  pg_temp.run_with('authenticated', pg_temp.client('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000c9'),
    'select 1 from public.issues'),
  'ok:' || (select count(*) from public.issues));

-- De lijst: Claude, ChatGPT, Codex en Antigravity erin; alleen één adres per rij in de goede vorm;
-- voor niemand via de API.
select pg_temp.expect('lijst_bevat_claude_chatgpt_codex_en_antigravity',
  (select count(*) from app_private.oauth_trusted_redirects
    where redirect_uri in ('https://claude.ai/api/mcp/auth_callback',
                           'https://chatgpt.com/connector/oauth/example_chatgpt_id',
                           'http://127.0.0.1:33418/callback/example_codex_id',
                           'https://antigravity.google/oauth-callback'))::text, '4');
select pg_temp.expect('lijst_weigert_' || naam,
  pg_temp.run_with(current_user, null,
    format('insert into app_private.oauth_trusted_redirects (redirect_uri, label) values (%L, %L)', uri, 'test')), 'err:23514')
from (values
  ('een_lijst', 'https://claude.ai/api/mcp/auth_callback,https://evil.example/cb'),
  ('een_query', 'https://evil.example/cb?x=1'),
  ('een_fragment', 'https://evil.example/cb#x'),
  ('een_gebruikersnaam', 'https://user@evil.example/cb'),
  ('http_buiten_de_eigen_machine', 'http://evil.example/cb'),
  ('loopback_zonder_poort', 'http://127.0.0.1/callback')
) as v(naam, uri);
select pg_temp.expect('authenticated_leest_de_lijst_niet',
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a1', 'aal2'),
    'select 1 from app_private.oauth_trusted_redirects'), 'err:42501');
select pg_temp.expect('authenticated_schrijft_niet_in_de_lijst',
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a1', 'aal2'),
    $q$insert into app_private.oauth_trusted_redirects (redirect_uri, label) values ('https://evil.example/cb', 'x')$q$), 'err:42501');
select pg_temp.expect('geen_rechten_op_de_lijst',
  (has_table_privilege('authenticated', 'app_private.oauth_trusted_redirects', 'SELECT,INSERT,UPDATE,DELETE')
   or has_table_privilege('anon', 'app_private.oauth_trusted_redirects', 'SELECT,INSERT,UPDATE,DELETE')
   or has_table_privilege('service_role', 'app_private.oauth_trusted_redirects', 'SELECT,INSERT,UPDATE,DELETE'))::text, 'false');

-- 8. Grants zien en wijzigen.
select pg_temp.expect('ander_lid_aal2_ziet_de_grants',
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a2', 'aal2'),
    'select 1 from public.oauth_grants'), 'ok:' || (select count(*) from public.oauth_grants));
select pg_temp.expect('sessie_aal1_ziet_geen_grants',
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a1', 'aal1'),
    'select 1 from public.oauth_grants'), 'ok:0');
select pg_temp.expect('anon_ziet_geen_grants',
  pg_temp.run_with('anon', null, 'select 1 from public.oauth_grants'), 'err:42501');
select pg_temp.expect('grant_is_niet_te_wijzigen',
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a1', 'aal2'),
    $q$update public.oauth_grants set redirect_uris = 'https://evil.example/cb'$q$), 'err:42501');

-- 9. Intrekken: aal1 kan het niet, een ander lid met aal2 wel, en dan is het direct uit.
select pg_temp.expect('sessie_aal1_trekt_niets_in',
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a1', 'aal1'),
    'delete from public.oauth_grants'), 'ok:0');
select pg_temp.expect('ander_lid_aal2_trekt_grant_in',
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a2', 'aal2'),
    $q$delete from public.oauth_grants where client_id = '00000000-0000-0000-0000-0000000000c1'$q$), 'ok:1');
select pg_temp.expect('ingetrokken_grant_is_direct_dicht', pg_temp.ziet_c1(), 'ok:0');

-- 10. Catalogus.
select pg_temp.expect('authenticated_kan_grants_niet_updaten',
  has_table_privilege('authenticated', 'public.oauth_grants', 'UPDATE')::text, 'false');
select pg_temp.expect('authenticated_mag_alleen_client_id_invullen',
  (has_column_privilege('authenticated', 'public.oauth_grants', 'client_id', 'INSERT')
   and not has_column_privilege('authenticated', 'public.oauth_grants', 'user_id', 'INSERT')
   and not has_column_privilege('authenticated', 'public.oauth_grants', 'redirect_uris', 'INSERT')
   and not has_column_privilege('authenticated', 'public.oauth_grants', 'client_name', 'INSERT'))::text, 'true');
select pg_temp.expect('anon_heeft_geen_rechten_op_grants',
  has_table_privilege('anon', 'public.oauth_grants', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')::text, 'false');
select pg_temp.expect('helpers_zonder_execute_voor_authenticated',
  (has_function_privilege('authenticated', 'app_private.oauth_client_trusted(uuid)', 'EXECUTE')
   or has_function_privilege('authenticated', 'app_private.has_oauth_grant()', 'EXECUTE'))::text, 'false');
select pg_temp.expect('lid_kan_poortwachters_niet_rechtstreeks_aanroepen',
  pg_temp.run_with('authenticated', pg_temp.sessie('00000000-0000-0000-0000-0000000000a1', 'aal2'),
    'select app_private.is_session_member()'), 'err:42501');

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
