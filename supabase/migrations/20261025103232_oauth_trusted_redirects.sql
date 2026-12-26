-- Meer dan één vertrouwde redirect op dezelfde connector-poort (Claude, en daarna wat de eigenaar toevoegt).
--
-- Tot nu toe vertrouwde app_private.oauth_client_trusted() alleen een client met als
-- enige redirect exact 'https://claude.ai/api/mcp/auth_callback'. Andere connectors (ChatGPT, Codex)
-- verbinden op precies dezelfde manier (OAuth met een handmatig geregistreerde,
-- vertrouwelijke client, toestemming met aal2 op /oauth/consent, grant per gebruiker
-- en client), maar sturen de code naar een eigen redirect. Daarom: een lijst van
-- vertrouwde redirects die alleen de eigenaar beheert, en de redirect van de client
-- moet daar exact (als tekst) één van zijn. Verder verandert er niets: handmatig,
-- vertrouwelijk, met geheim, niet verwijderd, één redirect, en een grant per lid.
--
-- Waarom een lijst en geen patroon: met een patroon (bijv. elke callback onder
-- chatgpt.com/connector/oauth/) zou een redirect vertrouwd worden die niemand heeft
-- bekeken. Met de lijst moet elke redirect eerst bewust worden toegevoegd; een rij
-- weghalen sluit die koppeling direct af, ook voor tokens die nog niet verlopen zijn.
--
-- De redirects:
--   * Claude (claude.ai en Claude Code via de claude.ai-connector): ongewijzigd.
--   * Antigravity komt in een volgende migratie.
--   * ChatGPT en Codex: de callback hangt af van jouw eigen app of MCP-URL en staat
--     dus niet in deze migratie. Voeg hem toe nadat je de client in Supabase hebt
--     aangemaakt (zie README, "ChatGPT en Codex"). Voorbeelden van de vorm:
--       https://chatgpt.com/connector/oauth/<id-van-jouw-app>
--       http://127.0.0.1:<poort>/callback/<id-afgeleid-van-jouw-MCP-URL>
--
-- Een redirect toevoegen of intrekken doet de eigenaar in de SQL editor, nooit via
-- de API (app_private is niet blootgesteld en de tabel heeft voor niemand rechten):
--   insert into app_private.oauth_trusted_redirects (redirect_uri, label) values ('...', '...');
--
-- Alleen toepassen op het eigen tracker-project, nooit op een ander project.

create table app_private.oauth_trusted_redirects (
  redirect_uri text primary key,
  label text not null check (length(btrim(label)) between 1 and 80),
  created_at timestamptz not null default now(),
  -- Eén adres, zonder query, fragment, gebruikersnaam of komma (auth.oauth_clients
  -- bewaart meerdere redirects met komma's ertussen; zo'n lijst kan nooit gelijk zijn
  -- aan één rij hier). https, of http alleen naar de eigen machine met vaste poort.
  constraint oauth_trusted_redirects_shape check (
    redirect_uri ~ '^https://[a-z0-9.-]+(/[A-Za-z0-9._~/-]*)?$'
    or redirect_uri ~ '^http://(127\.0\.0\.1|localhost):[0-9]{1,5}/[A-Za-z0-9._~/-]*$'
  )
);

comment on table app_private.oauth_trusted_redirects is
  'Redirects waarvan een handmatige, vertrouwelijke OAuth-client toegang kan krijgen. Alleen de eigenaar beheert dit.';

-- Niemand via de API, ook niet als app_private ooit per ongeluk zou worden blootgesteld.
revoke all on table app_private.oauth_trusted_redirects from public, anon, authenticated, service_role;
alter table app_private.oauth_trusted_redirects enable row level security;

insert into app_private.oauth_trusted_redirects (redirect_uri, label) values
  ('https://claude.ai/api/mcp/auth_callback', 'Claude (claude.ai en Claude Code)');

-- Zelfde handtekening, zelfde eisen; alleen de redirect komt nu uit de lijst. Exacte
-- gelijkheid, geen patroon: de check hierboven bewaakt alleen de vorm van een rij.
-- Blijft SECURITY DEFINER (leest auth.oauth_clients en de lijst) en houdt zijn ACL.
create or replace function app_private.oauth_client_trusted(p_client_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from auth.oauth_clients c
      join app_private.oauth_trusted_redirects t
        on t.redirect_uri = c.redirect_uris
     where c.id = p_client_id
       and c.deleted_at is null
       and c.registration_type = 'manual'
       and c.client_type = 'confidential'
       and c.token_endpoint_auth_method in ('client_secret_basic', 'client_secret_post')
  );
$$;

revoke all on function app_private.oauth_client_trusted(uuid) from public;
