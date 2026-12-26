#!/usr/bin/env node
// Bewijst via de echte Data API (PostgREST) dat anon niets kan lezen of schrijven.
// Aanvulling op supabase/tests/access.sql, dat dezelfde vraag op databaseniveau
// beantwoordt: hier gaat het door de HTTP-laag, met de publishable key die ook
// in de browser staat.
//
//   NEXT_PUBLIC_SUPABASE_URL=... NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=... \
//     node scripts/check-anon-access.mjs
//
// Geen service-role-sleutel nodig of toegestaan.
//
// Afsluitcodes: 0 alles dicht, 1 er staat iets open, 2 ontbrekende invoer,
// 3 het project was niet bereikbaar en de uitslag zegt dus niets.
//
// Waarom die laatste bestaat: een egress-proxy of firewall die elk verzoek met
// een 403 beantwoordt laat "anon wordt geweigerd" vanzelf waar zijn. Daarom
// slaagt een weigering alleen als de body een PostgREST-foutcode draagt, en
// begint het script met een verzoek dat WEL moet slagen.

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

if (!url || !key) {
  console.error(
    "Zet NEXT_PUBLIC_SUPABASE_URL en NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.",
  );
  process.exit(2);
}

const TABLES = [
  "members",
  "issues",
  "labels",
  "issue_labels",
  "relations",
  "comments",
  "oauth_grants",
];

async function request(path, init = {}) {
  let res;
  try {
    res = await fetch(`${url}${path}`, {
      ...init,
      headers: {
        apikey: key,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    return { status: 0, body: null, raw: String(error?.cause?.message ?? error) };
  }
  const raw = await res.text();
  let body = null;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    body = null;
  }
  return { status: res.status, body, raw };
}

const failures = [];
let checks = 0;

function check(name, ok, detail) {
  checks += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` -- ${detail}`}`);
  if (!ok) failures.push(name);
}

// 1. Controle: een verzoek dat altijd moet slagen. Slaagt het niet, dan hebben
//    we het project nooit gesproken en is elke "geweigerd" hieronder waardeloos.
const control = await request("/auth/v1/settings");
if (control.status !== 200 || typeof control.body?.disable_signup !== "boolean") {
  console.error(
    `Controleverzoek /auth/v1/settings mislukte (status ${control.status}: ${control.raw.slice(0, 160)}).\n` +
      "Het project is niet bereikbaar vanaf hier, dus deze uitslag zegt niets. " +
      "Draai het script vanaf een machine die het project wel kan bereiken.",
  );
  process.exit(3);
}
console.log("ok   project bereikbaar (controleverzoek geslaagd)");

check(
  "sign-ups staan uit (Authentication > Sign In / Providers)",
  control.body.disable_signup === true,
  "disable_signup is false: iedereen kan een account aanmaken",
);

// 2. Een weigering telt alleen als PostgREST zelf haar uitspreekt: 42501
//    (geen recht) of PGRST20x (niet in de schemacache, voor anon dus onzichtbaar).
const POSTGREST_DENIAL = (code) =>
  code === "42501" || code === "PGRST202" || code === "PGRST205";

const denied = (r) =>
  [401, 403, 404].includes(r.status) && POSTGREST_DENIAL(r.body?.code);

const describe = (r) => `status ${r.status}: ${r.raw.slice(0, 160)}`;

for (const t of TABLES) {
  const r = await request(`/rest/v1/${t}?select=*&limit=1`);
  check(`anon leest ${t}`, denied(r), describe(r));
}

// De schrijfprobes zijn zo gekozen dat ze niets kunnen beschadigen, ook als de
// rechten ooit wel open stonden: een lege titel faalt op de check-constraint
// (400 in plaats van een weigering, en dus een FAIL hier) in plaats van een rij en
// een nummer te verbruiken, en de filters raken geen enkele rij.
const insert = await request("/rest/v1/issues", {
  method: "POST",
  body: JSON.stringify({ title: "" }),
});
check("anon maakt een issue aan", denied(insert), describe(insert));

const update = await request("/rest/v1/issues?number=eq.-1", {
  method: "PATCH",
  body: JSON.stringify({ title: "anon-test" }),
});
check("anon wijzigt issues", denied(update), describe(update));

const del = await request("/rest/v1/issues?number=eq.-1", { method: "DELETE" });
check("anon verwijdert issues", denied(del), describe(del));

// De platformfunctie die in de migraties wordt dichtgezet, de poortwachter zelf, en de twee
// functies van de MCP-tools: geen ervan mag voor anon via /rpc/ bereikbaar zijn. De
// probes beschadigen niets, ook niet als de rechten ooit open stonden: save_issue
// zonder titel faalt (22023, een 400 en dus een FAIL hier) en search_issues leest alleen.
for (const fn of ["rls_auto_enable", "is_active_member", "save_issue", "search_issues"]) {
  const r = await request(`/rest/v1/rpc/${fn}`, { method: "POST", body: "{}" });
  check(`anon roept rpc/${fn} aan`, denied(r), describe(r));
}

// Het schema mag niet verraden welke tabellen er zijn. Niet elke PostgREST-versie
// serveert het OpenAPI-document aan anon; een weigering is ook goed.
const root = await request("/rest/v1/");
const listed =
  root.status === 200 && root.body && typeof root.body === "object"
    ? Object.keys(root.body.definitions ?? {}).filter((k) => TABLES.includes(k))
    : [];
check(
  "OpenAPI-document noemt onze tabellen niet",
  listed.length === 0,
  `noemt: ${listed.join(", ")}`,
);

console.log(`\n${checks - failures.length}/${checks} geslaagd`);
process.exit(failures.length === 0 ? 0 : 1);
