import { describe, expect, it } from "vitest";
import { read, rel, ROOT, sourceFiles } from "../helpers/source";
import path from "node:path";

// De app draait in de browser én op Vercel met alleen de publishable key; RLS bepaalt wat
// die mag. Een service-role-sleutel of een databasewachtwoord hoort in src/ nergens, en
// de enige variabelen die de app leest zijn de twee publieke.

const src = sourceFiles("src");

describe("geheimen in src/", () => {
  it("er is geen verwijzing naar een service-role-sleutel, of DB-URL", () => {
    const banned = /service[_-]?role|SERVICE_ROLE|SUPABASE_DB_URL|sb_secret_/i;
    const hits = src.filter((file) => banned.test(read(file))).map(rel);
    expect(hits).toEqual([]);
  });

  it("de app leest alleen de twee publieke Supabase-variabelen uit de omgeving", () => {
    const allowed = new Set(["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"]);
    const used = new Set<string>();
    for (const file of src) {
      for (const match of read(file).matchAll(/process\.env\.([A-Z0-9_]+)/g)) used.add(match[1]!);
    }
    expect([...used].filter((name) => !allowed.has(name))).toEqual([]);
    expect([...used].sort()).toEqual([...allowed].sort());
  });

  it("geen NEXT_PUBLIC_-variabele die op een geheim lijkt", () => {
    const names = new Set<string>();
    for (const file of [...src, path.join(ROOT, ".env.example")]) {
      for (const match of read(file).matchAll(/NEXT_PUBLIC_[A-Z0-9_]+/g)) names.add(match[0]);
    }
    // PUBLISHABLE_KEY is bedoeld voor de browser; alles anders met KEY/SECRET/SERVICE/PASSWORD niet.
    const suspicious = [...names].filter((n) => /SECRET|SERVICE|PASSWORD|TOKEN|(?<!PUBLISHABLE_)KEY/.test(n));
    expect(suspicious).toEqual([]);
  });
});

describe(".env.example", () => {
  const lines = read(path.join(ROOT, ".env.example")).split("\n");

  it("bevat alleen namen, geen waarden", () => {
    const assignments = lines.filter((line) => /^[A-Z0-9_]+=/.test(line));
    expect(assignments.length).toBeGreaterThan(0);
    for (const line of assignments) expect(line).toMatch(/^[A-Z0-9_]+=$/);
  });

  it("noemt de service-role-sleutel niet als iets dat bestaat", () => {
    expect(lines.filter((line) => /^[A-Z0-9_]*SERVICE_ROLE[A-Z0-9_]*=/.test(line))).toEqual([]);
  });
});
