import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Statische bewaking van supabase/migrations, in CI. Het is geen vervanging voor
// supabase/tests/access.sql (dat draait tegen een echte database en bewijst het
// gedrag); het vangt de vergissing af vóór ze in een migratie belandt: een nieuwe
// tabel zonder RLS of policy, een grant aan anon, een SECURITY DEFINER-functie in
// een schema dat de API blootstelt, of een policy die de MFA-poort omzeilt. Sinds
// fase 2 ook: een clienttoken (OAuth, altijd aal1) dat langs iets anders dan een
// grant op een vertrouwde client binnenkomt.

const DIR = path.resolve(__dirname, "../../supabase/migrations");

const files = readdirSync(DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort();

const stripComments = (text: string) => text.replace(/--[^\n]*/g, "");

const migrations = files.map((file) => ({
  file,
  sql: stripComments(readFileSync(path.join(DIR, file), "utf8")),
}));
const all = migrations.map((m) => m.sql).join("\n");

const tables = [...all.matchAll(/create\s+table\s+public\.(\w+)/gi)].map((m) => m[1] as string);

describe("supabase/migrations", () => {
  it("heeft migraties", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it("heet <14 cijfers>_<naam>.sql met unieke versies, zoals de ledger ze stempelt", () => {
    for (const f of files) expect(f).toMatch(/^\d{14}_[a-z0-9_]+\.sql$/);
    const versions = files.map((f) => f.slice(0, 14));
    expect(new Set(versions).size).toBe(versions.length);
  });

  it("zet RLS aan op elke tabel die ze in public maken", () => {
    expect(tables.length).toBeGreaterThan(0);
    for (const t of tables) {
      expect(all, `RLS ontbreekt op public.${t}`).toMatch(
        new RegExp(`alter\\s+table\\s+public\\.${t}\\s+enable\\s+row\\s+level\\s+security`, "i"),
      );
    }
  });

  it("geeft elke tabel minstens één policy", () => {
    for (const t of tables) {
      expect(all, `policy ontbreekt op public.${t}`).toMatch(
        new RegExp(`create\\s+policy\\s+\\w+\\s+on\\s+public\\.${t}\\b`, "i"),
      );
    }
  });

  it("doet geen grant aan anon of public", () => {
    expect(all).not.toMatch(/\bgrant\b[^;]*\bto\b[^;]*\b(anon|public)\b/i);
  });

  it("geeft geen enkele policy aan anon", () => {
    expect(all).not.toMatch(/create\s+policy[^;]*\bto\b[^;]*\banon\b/i);
  });

  it("laat elke policy via een poortwachter lopen (allowlist plus aal2 of grant)", () => {
    const policies = all.split(";").filter((s) => /create\s+policy\b/i.test(s));
    expect(policies.length).toBeGreaterThan(0);
    for (const p of policies) {
      expect(p, `policy zonder poortwachter: ${p.trim().slice(0, 80)}`).toMatch(
        /app_private\.(is_active_member|is_session_member)\(\)/,
      );
    }
  });

  it("laat grants alleen via een aal2-browsersessie lopen, nooit via een clienttoken", () => {
    // is_active_member() laat ook een clienttoken met grant door; dat mag nooit
    // genoeg zijn om grants te leggen, te zien of in te trekken.
    const policies = all
      .split(";")
      .filter((s) => /create\s+policy\s+\w+\s+on\s+public\.oauth_grants\b/i.test(s));
    expect(policies.length).toBe(3);
    for (const p of policies) {
      expect(p).toMatch(/app_private\.is_session_member\(\)/);
      expect(p).not.toMatch(/is_active_member/);
    }
    expect(all).not.toMatch(/create\s+policy\s+\w+\s+on\s+public\.oauth_grants\s+for\s+update/i);
    expect(all).not.toMatch(/grant\s+[^;]*\bupdate\b[^;]*\bon\s+public\.oauth_grants\b/i);
  });

  it("vertrouwt alleen een handmatige, vertrouwelijke client met exact een redirect uit de lijst van de eigenaar", () => {
    // De laatste definitie telt (create or replace in een latere migratie).
    const defs = [...all.matchAll(/create\s+(?:or\s+replace\s+)?function\s+app_private\.oauth_client_trusted\b[\s\S]*?\$\$([\s\S]*?)\$\$/gi)];
    expect(defs.length).toBeGreaterThan(0);
    const body = defs[defs.length - 1]![1]!;
    expect(body).toMatch(/registration_type\s*=\s*'manual'/);
    expect(body).toMatch(/client_type\s*=\s*'confidential'/);
    expect(body).toMatch(/token_endpoint_auth_method\s+in\s*\(\s*'client_secret_basic'\s*,\s*'client_secret_post'\s*\)/);
    // Exacte gelijkheid met een rij uit app_private.oauth_trusted_redirects, geen patroon.
    expect(body).toMatch(/join\s+app_private\.oauth_trusted_redirects\s+t\s+on\s+t\.redirect_uri\s*=\s*c\.redirect_uris\b/);
    expect(body).toMatch(/deleted_at\s+is\s+null/);
    expect(body).not.toMatch(/\blike\b|~|similar\s+to/i);
  });

  it("houdt de lijst met vertrouwde redirects buiten de API en met Claude erin", () => {
    // In app_private (niet blootgesteld), voor niemand een recht, alleen te vullen door de eigenaar.
    expect(all).toMatch(/create\s+table\s+app_private\.oauth_trusted_redirects\b/i);
    expect(all).toMatch(
      /revoke\s+all\s+on\s+table\s+app_private\.oauth_trusted_redirects\s+from\s+public\s*,\s*anon\s*,\s*authenticated\s*,\s*service_role/i,
    );
    expect(all).toMatch(/alter\s+table\s+app_private\.oauth_trusted_redirects\s+enable\s+row\s+level\s+security/i);
    expect(all).not.toMatch(/grant\s+[^;]*\bon\s+(?:table\s+)?app_private\.oauth_trusted_redirects\b/i);
    expect(all).not.toMatch(/create\s+policy\s+\w+\s+on\s+app_private\.oauth_trusted_redirects\b/i);
    // Claude blijft ongewijzigd werken: zijn redirect staat erin.
    expect(all).toMatch(/insert\s+into\s+app_private\.oauth_trusted_redirects[\s\S]*?'https:\/\/claude\.ai\/api\/mcp\/auth_callback'/i);
  });

  it("zet in de lijst alleen exacte adressen in de vorm die de check toelaat, elk één keer", () => {
    // Elke rij die een migratie toevoegt: één adres (geen patroon, geen lijst), in de vorm
    // van oauth_trusted_redirects_shape. Een dubbele rij zou de migratie laten falen.
    const inserts = [...all.matchAll(/insert\s+into\s+app_private\.oauth_trusted_redirects\s*\([^)]*\)\s*values([\s\S]*?);/gi)];
    expect(inserts.length).toBeGreaterThan(0);
    const uris = inserts.flatMap((m) => [...m[1]!.matchAll(/\(\s*'([^']*)'\s*,\s*'[^']*'\s*\)/g)].map((r) => r[1]!));
    expect(uris).toEqual(
      expect.arrayContaining([
        "https://claude.ai/api/mcp/auth_callback",
        "https://antigravity.google/oauth-callback",
      ]),
    );
    expect(new Set(uris).size).toBe(uris.length);
    for (const uri of uris) {
      expect(
        /^https:\/\/[a-z0-9.-]+(\/[A-Za-z0-9._~/-]*)?$/.test(uri) ||
          /^http:\/\/(127\.0\.0\.1|localhost):[0-9]{1,5}\/[A-Za-z0-9._~/-]*$/.test(uri),
        uri,
      ).toBe(true);
    }
  });

  it("voegt Antigravity toe als één rij in een eigen migratie, zonder de poort te raken (TKT-777)", () => {
    // Zoals Codex: alleen een redirect erbij, exact het adres dat Antigravity zelf in de
    // autorisatie-aanvraag zette. Geen nieuwe functie, geen recht, niets weg.
    const own = migrations.filter((m) => /_oauth_trusted_redirect_antigravity\.sql$/.test(m.file));
    expect(own).toHaveLength(1);
    const sql = own[0]!.sql.trim();
    expect(sql).toMatch(
      /^insert\s+into\s+app_private\.oauth_trusted_redirects\s*\(\s*redirect_uri\s*,\s*label\s*\)\s*values\s*\(\s*'https:\/\/antigravity\.google\/oauth-callback'\s*,\s*'Antigravity'\s*\)\s*;$/i,
    );
    const raw = readFileSync(path.join(DIR, own[0]!.file), "utf8");
    expect(raw).not.toMatch(/\bdrop\b/i);
    // Het adres staat maar in één migratie: geen tweede, afwijkende rij voor Antigravity.
    expect([...all.matchAll(/'https:\/\/antigravity\.google\/oauth-callback'/g)]).toHaveLength(1);
  });

  it("stuurt een token met client_id altijd langs de grant, nooit langs aal2", () => {
    const defs = [...all.matchAll(/create\s+(?:or\s+replace\s+)?function\s+app_private\.is_active_member\b[\s\S]*?\$\$([\s\S]*?)\$\$/gi)];
    const body = defs[defs.length - 1]![1]!;
    expect(body).toMatch(/client_id/);
    expect(body).toMatch(/app_private\.is_session_member\(\)/);
    expect(body).toMatch(/app_private\.has_oauth_grant\(\)/);
    expect(body).not.toMatch(/'aal2'/);
  });

  it("geeft elke functie in public SECURITY INVOKER, geen EXECUTE voor anon, alleen voor authenticated", () => {
    // Een functie in public is via /rest/v1/rpc/ aanroepbaar. Als invoker kan ze niets
    // wat de aanroeper niet al via de tabellen mag (kolomrechten en RLS gelden), maar
    // dan moet de standaard-EXECUTE voor PUBLIC en anon wel expliciet weg.
    const names = [...all.matchAll(/create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)\s*\(/gi)].map((m) => m[1]!);
    expect(names).toEqual(
      expect.arrayContaining(["save_issue", "search_issues", "save_issue_v2", "search_issues_v2", "save_release", "close_release_issues"]),
    );
    const blocks = all.split(/(?=create\s+(?:or\s+replace\s+)?function\b)/i).slice(1);
    for (const name of names) {
      const block = blocks.find((b) => new RegExp(`^create\\s+(?:or\\s+replace\\s+)?function\\s+public\\.${name}\\s*\\(`, "i").test(b))!;
      expect(block, `${name} zonder expliciete security invoker`).toMatch(/\bsecurity\s+invoker\b/i);
      expect(block, `${name} zonder vaste search_path`).toMatch(/set\s+search_path\s*=\s*''/i);
      expect(all, `EXECUTE op ${name} niet ingetrokken voor public en anon`).toMatch(
        new RegExp(`revoke\\s+all\\s+on\\s+function\\s+public\\.${name}\\s*\\([^;]*\\)\\s*from\\s+public\\s*,\\s*anon\\b`, "i"),
      );
      const grants = [...all.matchAll(new RegExp(`grant\\s+execute\\s+on\\s+function\\s+public\\.${name}\\s*\\([^;]*\\)\\s*to\\s+([^;]+);`, "gi"))];
      expect(grants.map((g) => g[1]!.trim())).toEqual(["authenticated"]);
    }
  });

  it("laat in de nieuwe tabellen alleen kolomrechten toe waar een lid iets niet zelf mag zetten", () => {
    // releases: repo en kandidaat-SHA staan vast, created_by en de tijdstempels komen uit
    // default en trigger. issues: dezelfde kolomgrenzen als voorheen, plus de nieuwe velden.
    expect(all).toMatch(/grant\s+update\s*\(status,\s*gate,\s*live_sha,\s*notes\)\s+on\s+public\.releases\s+to\s+authenticated/i);
    expect(all).not.toMatch(/grant\s+(?:all|update)\s+on\s+public\.(?:releases|release_issues)\s+to\s+authenticated/i);
    expect(all).not.toMatch(/grant\s+[^;]*\btruncate\b[^;]*\bto\b/i);
  });

  it("noemt in geen enkele migratie de tekst die de Supabase-MCP laat hangen", () => {
    // AGENTS.md § Supabase: een aanroep met 'drop table' erin (ook in commentaar of een
    // string) wacht 60 seconden op een bevestiging die niemand geeft, en een kale
    // top-level 'delete from' ook. Binnen een $$-blok (functie, do) is delete from veilig.
    for (const file of files) {
      const raw = readFileSync(path.join(DIR, file), "utf8");
      expect(raw, `${file} bevat "drop table"`).not.toMatch(/drop\s+table/i);
      const outsideBlocks = raw.replace(/\$\$[\s\S]*?\$\$/g, "");
      expect(outsideBlocks, `${file} heeft een top-level "delete from"`).not.toMatch(/^\s*delete\s+from\b/im);
      // Gemeten op 13-10-2026: ook een drop van een functie laat de aanroep hangen (de tool
      // wacht op een bevestiging). Een functie krijgt dus een nieuwe naam in plaats van een
      // nieuwe handtekening onder de oude naam.
      expect(raw, `${file} bevat een drop-opdracht`).not.toMatch(/\bdrop\s+(function|type|index|trigger|policy|schema|view|extension|column|constraint)\b/i);
    }
  });

  it("zet SECURITY DEFINER alleen in app_private", () => {
    const blocks = all.split(/(?=create\s+(?:or\s+replace\s+)?function\b)/i).slice(1);
    for (const block of blocks) {
      const name = /function\s+([\w.]+)/i.exec(block)?.[1] ?? "?";
      if (/security\s+definer/i.test(block)) {
        expect(name, `SECURITY DEFINER buiten app_private: ${name}`).toMatch(/^app_private\./);
      }
    }
  });
});
