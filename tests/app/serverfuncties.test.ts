import { describe, expect, it } from "vitest";
import { exportedAsyncFunctions, read, rel, sourceFiles } from "../helpers/source";

// Een Server Action is een POST-endpoint dat ook buiten de UI om kan worden aangeroepen,
// en Next slaat de proxy over als de matcher dat pad uitsluit. Daarom controleert elke
// actie zijn aanroeper zelf. Deze test zorgt dat een nieuwe actie dat niet kan vergeten:
// geen requireMember()/requireUser() en geen bewust `@pre-auth`-merkteken = rood.

const files = sourceFiles("src");
const serverFiles = files.filter((file) => /^\s*(["'])use server\1/.test(read(file)));

describe("Server Actions", () => {
  it("er zijn er (anders test deze test niets)", () => {
    expect(serverFiles.map(rel)).toEqual(
      expect.arrayContaining(["src/lib/issues/actions.ts", "src/app/login/actions.ts", "src/app/mfa/actions.ts"]),
    );
  });

  for (const file of serverFiles) {
    const source = read(file);
    const functions = exportedAsyncFunctions(source);

    it(`${rel(file)}: exporteert alleen async functies`, () => {
      // Next weigert elke andere export uit een "use server"-bestand; types mogen wel.
      const other = [...source.matchAll(/^export\s+(?!async\s+function|type\s|interface\s)(\w+)/gm)].map((m) => m[0]);
      expect(other).toEqual([]);
      expect(functions.length).toBeGreaterThan(0);
    });

    for (const { name, body } of functions) {
      it(`${rel(file)}: ${name}() controleert de aanroeper`, () => {
        const guarded = /\brequire(Member|User)\(\)/.test(body);
        const preAuth = /\/\/\s*@pre-auth:\s*\S/.test(body);
        expect(guarded || preAuth).toBe(true);
      });

      it(`${rel(file)}: ${name}() controleert hem vóór het eerste databasegebruik`, () => {
        const guard = body.search(/\brequire(Member|User)\(\)|@pre-auth/);
        const firstUse = body.search(/\.from\(|\.auth\./);
        if (firstUse !== -1) expect(guard).toBeGreaterThanOrEqual(0);
        if (firstUse !== -1 && guard !== -1) expect(guard).toBeLessThan(firstUse);
      });
    }
  }
});

describe("pagina's achter de poort", () => {
  // Een layout wordt bij navigatie niet opnieuw gerenderd en is dus geen poort.
  const pages = files.filter((file) => /src\/app\/\(app\)\/.*page\.tsx$/.test(file));

  it("er zijn er", () => {
    expect(pages.length).toBeGreaterThanOrEqual(4);
  });

  for (const file of pages) {
    it(`${rel(file)} roept requireMember() zelf aan`, () => {
      expect(read(file)).toMatch(/\brequireMember\(\)/);
    });
  }
});

describe("de hulpfunctie voor deze test", () => {
  it("vindt het lichaam van een functie met een object in de parameters", () => {
    const [fn] = exportedAsyncFunctions(
      'export async function a({ x }: { x: number }) {\n  if (x) { return 1; }\n  await requireMember();\n}\nexport async function b() { return 2; }',
    );
    expect(fn?.name).toBe("a");
    expect(fn?.body).toContain("requireMember()");
    expect(fn?.body).not.toContain("return 2");
  });

  it("slaat een resultaattype met accolades over", () => {
    const [fn] = exportedAsyncFunctions(
      "export async function c(): Promise<{ ok: boolean }> { await requireUser(); return { ok: true }; }",
    );
    expect(fn?.body.startsWith("{ await requireUser()")).toBe(true);
  });

  it("ziet een actie zonder controle als ongecontroleerd", () => {
    const [fn] = exportedAsyncFunctions("export async function nope(formData: FormData) { await db.from('x'); }");
    expect(/\brequire(Member|User)\(\)/.test(fn!.body)).toBe(false);
  });
});
