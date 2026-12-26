-- Fase 2: de Claude-connector (OAuth) zonder dat MFA ophoudt te gelden.
--
-- Het probleem. Supabase geeft via OAuth altijd een token met aal = aal1 uit: de
-- code-uitwisseling maakt een nieuwe sessie met als enige methode
-- oauth_provider/authorization_code, en alleen TOTP/telefoon/WebAuthn tellen als
-- aal2 (supabase/auth: handleAuthorizationCodeGrant, Session.CalculateAALAndAMR).
-- De goedkeur-API van Supabase controleert zelf geen aal. Een token van de
-- connector zegt dus niets over MFA.
--
-- De oplossing. De aal2-stap verhuist naar het moment van toestemming:
-- /oauth/consent werkt alleen voor een lid met een aal2-sessie en legt dan een
-- grant (gebruiker, client) vast. Een clienttoken komt alleen binnen als die grant
-- bestaat EN de client nog steeds is wat er goedgekeurd werd: handmatig
-- geregistreerd, vertrouwelijk (met geheim), en met als enige redirect die van
-- Claude. Waarom die eisen:
--   * Vertrouwelijk: bij een publieke client kan wie alleen het wachtwoord heeft
--     zelf een autorisatie starten, via de API goedkeuren, de code uit de redirect
--     lezen en inwisselen (geen geheim nodig). Met een geheim dat alleen Claude
--     heeft is zo'n code waardeloos.
--   * Handmatig: een dynamisch geregistreerde client kan iedereen aanmaken, met een
--     eigen geheim. Staat dynamische registratie ooit per ongeluk weer aan, dan
--     telt zo'n client hier toch niet.
--   * Exact de Claude-redirect: GoTrue toetst de redirect exact tegen de
--     geregistreerde lijst (authorize.go, isValidRedirectURI); met één vaste
--     redirect kan een code nergens anders heen.
-- De tokens blijven eerlijk aal1; de waarheid staat in de database. Een grant
-- weghalen trekt de toegang direct in, ook voor een token dat nog niet verlopen is.
--
-- Wat blijft: wie het wachtwoord én het clientgeheim heeft, kan zonder TOTP een
-- token maken. Het geheim staat alleen in de connector van Claude; bij twijfel
-- roteren in het dashboard (Authentication > OAuth Apps).
--
-- Afhankelijkheid: dit leest auth.oauth_clients, een tabel van Supabase Auth.
-- Verandert die van vorm, dan geeft deze controle een fout en komt niemand via de
-- connector binnen (dicht, niet open). De browser-UI hangt er niet van af.
--
-- Alleen toepassen op het eigen tracker-project, nooit op een ander project.

create table public.oauth_grants (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  client_id uuid not null,
  -- Overgenomen uit auth.oauth_clients door de trigger hieronder, nooit door de
  -- gebruiker: zo staat vast wat er op het moment van goedkeuren werd vertrouwd.
  client_name text,
  redirect_uris text not null,
  created_at timestamptz not null default now(),
  unique (user_id, client_id)
);

comment on table public.oauth_grants is
  'Toestemming van een lid (met aal2) voor een OAuth-client. Zonder rij hier krijgt een token van die client niets.';

-- Zie de vorige migraties: de default privileges geven TRUNCATE e.d. weg.
revoke all on table public.oauth_grants from public, anon, authenticated, service_role;

-- Een client die we vertrouwen. Eén plek, gebruikt bij het leggen van een grant én
-- bij elke controle daarna, zodat die twee niet uit elkaar kunnen lopen.
create function app_private.oauth_client_trusted(p_client_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from auth.oauth_clients c
     where c.id = p_client_id
       and c.deleted_at is null
       and c.registration_type = 'manual'
       and c.client_type = 'confidential'
       and c.token_endpoint_auth_method in ('client_secret_basic', 'client_secret_post')
       and c.redirect_uris = 'https://claude.ai/api/mcp/auth_callback'
  );
$$;

-- Een lid in een gewone browsersessie met TOTP: geen OAuth-client in het token.
-- Dit is wat is_active_member() tot nu toe was, plus de eis dat het geen
-- clienttoken is. Alleen dit mag grants leggen, zien en intrekken.
create function app_private.is_session_member() returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt() ->> 'client_id'), '') = ''
     and coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2'
     and exists (
       select 1 from public.members m where m.user_id = (select auth.uid())
     );
$$;

-- Een clienttoken met een geldige grant: lid, grant voor precies deze client, de
-- client is nog vertrouwd, en zijn redirects zijn nog die van het goedkeuren.
create function app_private.has_oauth_grant() returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
           select 1 from public.members m where m.user_id = (select auth.uid())
         )
     and exists (
           select 1
             from public.oauth_grants g
             join auth.oauth_clients c on c.id = g.client_id
            where g.user_id = (select auth.uid())
              -- Als tekst vergeleken: een claim die geen uuid is, geeft dan geen
              -- castfout maar gewoon geen rij.
              and g.client_id::text = (select auth.jwt() ->> 'client_id')
              and g.redirect_uris = c.redirect_uris
              and app_private.oauth_client_trusted(g.client_id)
         );
$$;

-- De poortwachter van alle policies. Een token mét client_id gaat altijd via de
-- grant, ook als er ooit aal2 in zou staan; een token zonder client_id via TOTP.
create or replace function app_private.is_active_member() returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
           when coalesce((select auth.jwt() ->> 'client_id'), '') = ''
             then app_private.is_session_member()
           else app_private.has_oauth_grant()
         end;
$$;

-- Een grant leggen: alleen een lid met een aal2-browsersessie, en alleen voor een
-- vertrouwde client. De trigger vult gebruiker, naam en redirects zelf in.
create function app_private.oauth_grants_before_insert() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
  v_redirects text;
begin
  if not app_private.is_session_member() then
    raise exception 'oauth_grants: alleen een lid met een aal2-sessie kan toestemming geven'
      using errcode = '42501';
  end if;

  if not app_private.oauth_client_trusted(new.client_id) then
    raise exception 'oauth_grants: deze client is niet handmatig, niet vertrouwelijk of heeft niet exact de Claude-redirect'
      using errcode = '42501';
  end if;

  select c.client_name, c.redirect_uris
    into v_name, v_redirects
    from auth.oauth_clients c
   where c.id = new.client_id;

  new.user_id := (select auth.uid());
  new.client_name := v_name;
  new.redirect_uris := v_redirects;
  new.created_at := now();
  return new;
end;
$$;

create trigger oauth_grants_before_insert
  before insert on public.oauth_grants
  for each row execute function app_private.oauth_grants_before_insert();

-- Rechten op de functies. is_active_member() behoudt zijn EXECUTE (create or
-- replace laat de ACL staan). is_session_member() staat in de policies van
-- oauth_grants en heeft dus ook EXECUTE nodig; de rest wordt alleen aangeroepen
-- vanuit SECURITY DEFINER-functies en krijgt niets.
revoke all on function app_private.oauth_client_trusted(uuid) from public;
revoke all on function app_private.is_session_member() from public;
revoke all on function app_private.has_oauth_grant() from public;
revoke all on function app_private.oauth_grants_before_insert() from public;
grant execute on function app_private.is_session_member() to authenticated;

alter table public.oauth_grants enable row level security;

-- Zien en intrekken: elk lid met een aal2-sessie (ook de grant van een ander).
-- Een clienttoken ziet zijn eigen grant niet en kan er niets mee.
create policy oauth_grants_select on public.oauth_grants
  for select to authenticated
  using ((select app_private.is_session_member()));

create policy oauth_grants_insert on public.oauth_grants
  for insert to authenticated
  with check (
    (select app_private.is_session_member())
    and user_id = (select auth.uid())
  );

create policy oauth_grants_delete on public.oauth_grants
  for delete to authenticated
  using ((select app_private.is_session_member()));

-- Geen update: een grant wijzig je niet, je trekt hem in en legt een nieuwe.
grant select, delete on public.oauth_grants to authenticated;
grant insert (client_id) on public.oauth_grants to authenticated;
