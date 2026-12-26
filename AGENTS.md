# ticket-system: regels voor agents

Eigen issuetracker. Houd dit bestand klein: alleen wat misging of kostbaar is als het wordt
overgeslagen.

## Next.js is hier niet de Next.js die je kent

Next 16: middleware heet `proxy.ts`, `cookies()`/`headers()`/`searchParams` zijn
async. Lees de relevante gids in `node_modules/next/dist/docs/` vóór je code
schrijft, en let op deprecation-meldingen.

## Geheimen

- Geen sleutels, tokens of wachtwoorden in code, commits, PR-tekst of chat.
  Alleen variabelenamen (`.env.example`); de eigenaar vult de waarden in.
- Een service-role-sleutel is nergens voor nodig.

## Supabase

- Er is één project voor de tracker. Raak nooit een ander project aan, ook niet lezend.
- Geef bij elke Supabase-call het project-id expliciet mee en lees de projectnaam
  terug vóór je een migratie toepast.
- Elke tabel: RLS aan, expliciete policies én grants, alleen voor ingelogde
  gebruikers op de allowlist met AAL2 (TOTP-MFA). `anon` krijgt niets.
- Migraties staan in `supabase/migrations` en gaan alleen via de Supabase-MCP of
  CLI naar dat ene project.
- De Supabase-MCP kan een aanroep 60 seconden laten hangen en dan verlopen zodra de tekst
  `drop table` erin voorkomt, ook binnen een string of commentaar (de tool wacht op een
  bevestiging). Een time-out zonder databasefout is dus geen databaseprobleem: vermijd die
  tekst, of draai zo'n migratie via de CLI. Hetzelfde kan gelden voor een kale
  `delete from ...` als top-level statement en voor het droppen van een functie; binnen een
  `do $$ begin delete from ...; end $$` gaat een delete wel door. Geef een functie met een
  nieuwe handtekening dus een nieuwe naam (`save_issue_v2`) in plaats van de oude te
  vervangen, en ruim de oude later op via de CLI. `tests/supabase/migrations.test.ts` bewaakt
  dat geen migratie zo'n opdracht bevat.
- Een OAuth-token van Supabase is altijd `aal1` en draagt een `client_id`-claim. Laat
  zo'n token nooit binnen op aal alleen: `is_active_member()` stuurt het langs een grant
  op een handmatige, vertrouwelijke client met als enige redirect exact een rij uit
  `app_private.oauth_trusted_redirects` (nooit een patroon). `tests/supabase/migrations.test.ts` en
  `supabase/tests/oauth_grants.sql` bewaken dat.

## Auth en Server Actions

- Elke Server Action begint met `requireMember()` (of `requireUser()`), of draagt bewust
  `// @pre-auth: <reden>`. Een action is een POST die ook buiten de UI om kan worden
  aangeroepen en de proxy beschermt hem niet; `tests/app/serverfuncties.test.ts` faalt
  op een action zonder een van beide. Pagina's onder `src/app/(app)/` roepen
  `requireMember()` zelf aan: een layout rendert bij navigatie niet opnieuw.
- Een code uit de URL (`?fout=...`) valideer je met `Object.hasOwn`, niet met `in`:
  `"constructor" in obj` is waar.
- In deze Next-versie heet de herstelfunctie van `error.tsx` `unstable_retry`, niet `reset`.
- Een fixture van een Supabase-antwoord heeft de echte vorm, uit de bron, niet de handigste.
  De QR-code bij MFA begint met `<?xml` en een commentaarregel en is ±250 kB
  (`tests/helpers/supabase-qr.ts`); een test met een kale `<svg` liet de afwijzing van de
  echte code door tot in productie. Wat een geslaagde koppeling afbreekt op een detail van de
  weergave is een fout: toon de sleutel, meld niet "mislukt".

## Git

- Merge met een merge-commit (`--merge`), nooit squash of rebase, als je host dat vereist
  (bijvoorbeeld wanneer deploys alleen starten voor commits van een teamlid).
- PR-titel draagt het ticketnummer (`TKT-123: ...`).

## Tests

Draai gericht: `npx vitest run <pad>` en `npx eslint <gewijzigde bestanden>`.
CI doet typecheck + lint + tests op pull requests; er is geen nightly.
