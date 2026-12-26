-- Antigravity (Google) als connector op dezelfde poort.
--
-- Precies zoals de andere connectors (20261025103232_oauth_trusted_redirects.sql): een
-- handmatige, vertrouwelijke client per toepassing, toestemming met aal2 op
-- /oauth/consent, een grant per lid en client. Het enige nieuwe is de redirect, en die
-- moet exact in de lijst staan. Alleen een rij erbij; de functie en de rechten blijven.
--
-- De autorisatie-aanvraag die Antigravity zelf opent bij "Authenticate" bevat
-- redirect_uri=https://antigravity.google/oauth-callback (met PKCE S256 en
-- resource=<jouw-url>/mcp). De client in Supabase (Authentication > OAuth Apps) maakt de
-- eigenaar aan met alleen die redirect; id en geheim staan alleen in de lokale config
-- van Antigravity.
--
-- Exact adres, geen patroon. Intrekken: de rij weghalen (zie README, in een do-blok).
--
-- Alleen toepassen op het eigen tracker-project, nooit op een ander project.

insert into app_private.oauth_trusted_redirects (redirect_uri, label) values
  ('https://antigravity.google/oauth-callback', 'Antigravity');
