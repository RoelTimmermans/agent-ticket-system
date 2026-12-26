# Agent Ticket System

Een open-source **Personal / AI Agent Ticket System**: Next.js + Supabase, met verplichte TOTP-MFA, een allowlist van leden en
een MCP-server (`/mcp`) zodat AI-assistenten (Claude, ChatGPT, Codex, Antigravity) tickets
kunnen lezen en bijwerken, op naam van de gebruiker die de koppeling toestond.

Gebouwd door [Roel Timmermans](https://www.roeltimmermans.com) | MIT-licentie.

Issues dragen het nummer `TKT-<n>`, doorlopend en nooit hergebruikt.

## Stack

- Next.js 16 (App Router, `proxy.ts` in plaats van middleware), TypeScript strict, vitest, eslint
- Supabase (Postgres, Auth, RLS) in een eigen project; alleen de publishable key in de app
- Vercel (of een andere Node-host): productie publiek bereikbaar (nodig voor de connectors),
  previews achter inlog

De UI en de meldingen zijn in het Nederlands. Teksten staan in de componenten en in
`src/lib/**/validation.ts`, `src/lib/auth/mfa.ts` en `src/lib/mcp/`.

## Snel starten

1. **Supabase-project** aanmaken. Noteer de project-URL en de *publishable* key.
2. **Migraties** toepassen, in volgorde, op dat ene project (`supabase/migrations`), via de
   Supabase CLI (`supabase db push`) of de SQL editor.
3. **Supabase instellen** (dashboard):
   - Authentication > Sign In / Providers: nieuwe sign-ups **uit** (zet dit aan voordat er
     accounts zijn; `scripts/check-anon-access.mjs` controleert het).
   - Authentication > OAuth Server aan, Authorization Path `/oauth/consent`, en onder URL
     Configuration de Site URL op je productie-adres (alleen nodig voor de connectors).
4. **Accounts**: Authentication > Users > Add user, een account per persoon (en eventueel
   een apart account voor een connector).
5. **Allowlist vullen** (SQL editor, met de echte e-mailadressen):

   ```sql
   insert into public.members (user_id, display_name, email)
   select u.id, v.display_name, lower(v.email) from (values
     ('<e-mail 1>', '<naam 1>'),
     ('<e-mail 2>', '<naam 2>')
   ) as v(email, display_name)
   join auth.users u on u.email = v.email;
   ```

6. **TOTP inschrijven**: log meteen na het aanmaken met elk account in en stel de
   authenticator in (`/mfa`). Tot die stap is gezet ziet niemand iets: `aal2` is vereist.
   Kwijt je je authenticator? Er zijn geen herstelcodes: verwijder de factor in het dashboard
   (Authentication > Users > account > MFA) en schrijf een nieuwe in.
7. **Omgeving** (`.env.local` lokaal, projectvariabelen op de host): kopieer `.env.example` en
   vul `NEXT_PUBLIC_SUPABASE_URL` en `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in.
8. `npm ci && npm run dev`, of deployen.

## Eigen voorvoegsel

Het voorvoegsel `TKT` staat in `src/lib/issue-id.ts` (`PREFIX`). Wil je een ander, pas het daar
aan en vervang `TKT-` in de voorbeeldteksten (`grep -rl "TKT-" src tests supabase`). In de
database is het voorvoegsel niet vastgezet.

## Geheimen

Geen sleutels, tokens of wachtwoorden in code, commits of chat. Variabelenamen staan in
`.env.example`; de waarden zet de eigenaar zelf in de host en in `.env.local`. Er is nergens
een service-role-sleutel nodig.

## Database en toegang

Wie erin mag: een account op de allowlist `public.members` dat met TOTP-MFA is ingelogd
(JWT-claim `aal2`). Elke policy loopt via `app_private.is_active_member()`; `anon` krijgt niets,
ook geen grant. Gebruikers kunnen `number`, `created_by`, `author_id` en de tijdstempels nooit
zelf zetten (kolomrechten); wat via de MCP binnenkomt staat op naam van het account waarmee de
connector is gekoppeld.

Datamodel in het kort:

- **Statussen**: backlog, todo, in_progress, waiting ("Wacht", met verplichte `waiting_on` en
  `follow_up_on`), merged (op main, nog niet live), done (live en geverifieerd), canceled.
- **`issues.parent_number`** (hoofdticket, een database-bewaking tegen cycli) en
  **`issues.assignee_id`** (eigenaar, een lid).
- **Releases** (`releases`, `release_issues`): een kandidaat-commit van een repo met zijn tickets
  en de gate waarop hij wacht; status kandidaat, wacht_op_gate, gepromoveerd, geverifieerd,
  vervangen. Geen delete; een vervangen kandidaat krijgt status `vervangen`.
- Elke tabel: RLS aan, expliciete policies en grants, `anon` niets.

De migraties bevatten een eenmalige backfill uit `import_meta` voor wie issues uit een ander
systeem importeert. Op een lege database doet die niets.

## Connectors (OAuth)

Supabase geeft via OAuth altijd een token met `aal1` uit. De aal2-stap zit daarom bij de
toestemming: `/oauth/consent` werkt alleen voor een lid met een aal2-sessie en legt dan een rij
in `public.oauth_grants` (gebruiker, client). Een token met een `client_id`-claim komt alleen
binnen als:

- er een grant is voor precies die gebruiker en die client;
- de client in `auth.oauth_clients` bestaat, handmatig is geregistreerd, vertrouwelijk is
  (`client_secret_basic` of `client_secret_post`) en als enige redirect exact een adres uit
  `app_private.oauth_trusted_redirects` heeft;
- de redirects in de grant gelijk zijn aan die van de client nu;
- de gebruiker nog op de allowlist staat.

Dynamische clientregistratie staat uit: elke client maak je zelf aan onder Authentication >
OAuth Apps, als vertrouwelijke client. Zet bij Claude de **Token Endpoint Auth Method** op
`client_secret_post`. Client-id en -geheim gaan alleen in de connector zelf, nooit in chat, code
of commit.

Een redirect toevoegen of weghalen (SQL editor, door de eigenaar; nooit via de API):

```sql
insert into app_private.oauth_trusted_redirects (redirect_uri, label) values ('<redirect>', '<naam>');
-- intrekken, in een do-blok (zie AGENTS.md):
do $$ begin delete from app_private.oauth_trusted_redirects where redirect_uri = '<redirect>'; end $$;
```

De migraties zetten Claude (`https://claude.ai/api/mcp/auth_callback`) en Antigravity
(`https://antigravity.google/oauth-callback`) in de lijst. Voor ChatGPT en Codex hangt de
callback af van jouw app en MCP-URL:

- **ChatGPT** (Developer Mode): maak in Supabase een client aan, voeg in ChatGPT onder
  Settings > Apps een app toe met `https://<jouw-domein>/mcp` en een eigen OAuth-client, kijk
  welke callback ChatGPT toont (`https://chatgpt.com/connector/oauth/<id>`), en zet die bij de
  Supabase-client én in de lijst.
- **Codex** (CLI/IDE, lokaal): de redirect is `http://127.0.0.1:<poort>/callback/<id>`, waarbij
  `<id>` de eerste 9 bytes van SHA-256 over de MCP-URL is, base64url:
  `printf %s 'https://<jouw-domein>/mcp' | openssl dgst -sha256 -binary | head -c 9 | base64 | tr '+/' '-_' | tr -d '='`.
  Zet client-id en -geheim in je eigen `~/.codex/config.toml` (rechten `600`, nooit in een repo).
- **Antigravity**: client met alleen de redirect uit de lijst; id en geheim in de lokale
  MCP-config van Antigravity.

Routes: `/.well-known/oauth-protected-resource/mcp` (RFC 9728), `/oauth/consent`, `/mcp`.
`/.well-known/oauth-authorization-server` geeft bewust een `404` met JSON: deze host is geen
autorisatieserver, dat is Supabase.

## De MCP-server (`/mcp`)

Per verzoek, in deze volgorde (`src/lib/mcp/route.ts`):

1. **Token**: JWKS van het project (handtekening, issuer, audience, vervaldatum, rol, `client_id`).
   Zonder of met een onbruikbaar token `401` met `WWW-Authenticate`.
2. **Limiet**: 120 verzoeken per minuut per OAuth-sessie, daarna `429` met `Retry-After`.
3. **Toegang**: de database beantwoordt of dit account lid is en een geldige grant heeft.
4. **Tools**: elke tool praat met Supabase met het token van de gebruiker en de publishable key,
   dus RLS geldt. Nergens een sleutel met meer rechten.

Tools (`src/lib/mcp/server.ts`, `tools.ts`): `get_issue`, `list_issues`, `save_issue` (nieuw of
wijziging, labels, relaties, beschrijving of `description_patch`, wacht-velden, hoofdticket,
eigenaar; één transactie), `save_comment`, `list_labels`, `list_releases`, `get_release`,
`save_release`. Fouten zijn tekst voor de aanroeper, nooit stil. Het log bevat per tool alleen
`{tool, issue, outcome}`, nooit titels, beschrijvingen of opmerkingen.

## De UI

- `/login`: e-mail en wachtwoord; een fout wachtwoord en een onbekend account geven dezelfde
  melding. `/mfa`: authenticator instellen, daarna elke login de zescijferige code.
- Drie lagen dwingen toegang af: de proxy (snelle doorverwijzing, geen beveiliging),
  `requireMember()` in elke pagina en Server Action, en RLS in de database.
- Lijst met filters (status, prioriteit, label, eigenaar, hoofdticket, zoeken; alles in de URL),
  detailpagina met direct te wijzigen velden, releasepagina, `/instellingen` met de gekoppelde
  OAuth-apps en een knop om in te trekken.
- Sneltoetsen: `c` nieuw issue, `/` zoeken, `Esc` sluit.
- Geen verwijderen van issues: een issue vervalt via status Canceled.
- Markdown toont geen ruwe HTML en laadt geen afbeeldingen.
- Thema (kleuren, lettertype) staat bovenin `src/app/globals.css` en in `src/app/layout.tsx`.

## Tests

- `npm test`: Vitest, inclusief statische bewaking van de migraties en tests tegen een echte
  Postgres in-memory (PGlite) met het echte schema.
- `npm run typecheck` en `npm run lint`; CI doet alle drie op pull requests.
- `supabase/tests/*.sql`: tests tegen een echt Supabase-project via de SQL editor, de
  Supabase-MCP of de CLI; ze zetten eigen fixtures neer en rollen alles terug
  (`ALL_OK` of `SOME_FAILED`).
- `node scripts/check-anon-access.mjs` (met `NEXT_PUBLIC_SUPABASE_URL` en
  `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`): controleert via de echte Data API dat `anon` niets
  kan.

`npm audit --omit=dev` is schoon. `npm audit` meldt een keten die alleen bij het linten draait
(`eslint-config-next` > `fast-glob` > `micromatch` > `braces`); niet met `--force` "oplossen".
