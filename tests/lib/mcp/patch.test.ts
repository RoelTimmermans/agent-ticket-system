import { describe, expect, it } from "vitest";
import { applyPatch } from "@/lib/mcp/patch";

const DOC = "# Doel\n\nEen tracker.\n\n## Stappen\n\n- stap 1\n- stap 2\n";

describe("applyPatch", () => {
  it("vervangt een uniek stuk", () => {
    expect(applyPatch(DOC, [{ op: "replace", find: "Een tracker.", replace: "Onze eigen tracker." }])).toEqual({
      ok: true,
      text: DOC.replace("Een tracker.", "Onze eigen tracker."),
    });
  });

  it("voegt in voor en na een anker, en achteraan en vooraan, letterlijk", () => {
    const result = applyPatch(DOC, [
      { op: "insert_after", anchor: "- stap 2\n", text: "- stap 3\n" },
      { op: "insert_before", anchor: "## Stappen", text: "## Context\n\nTKT-512.\n\n" },
      { op: "append", text: "Klaar." },
      { op: "prepend", text: "> concept\n" },
    ]);
    expect(result).toEqual({
      ok: true,
      text: "> concept\n# Doel\n\nEen tracker.\n\n## Context\n\nTKT-512.\n\n## Stappen\n\n- stap 1\n- stap 2\n- stap 3\nKlaar.",
    });
  });

  it("past de operaties in volgorde toe, op de tekst na de vorige", () => {
    const result = applyPatch("a b", [
      { op: "replace", find: "a", replace: "c" },
      { op: "replace", find: "c b", replace: "klaar" },
    ]);
    expect(result).toEqual({ ok: true, text: "klaar" });
  });

  it("weigert een anker dat vaker voorkomt en zegt welke operatie en hoe vaak", () => {
    const result = applyPatch(DOC, [
      { op: "append", text: "x" },
      { op: "insert_after", anchor: "- stap", text: "!" },
    ]);
    expect(result).toEqual({
      ok: false,
      error: 'Operatie 2 (insert_after): anchor "- stap" komt 2 keer voor; maak het langer zodat het precies één keer voorkomt.',
    });
  });

  it("telt overlappende voorkomens mee: 'aa' staat twee keer in 'aaa'", () => {
    expect(applyPatch("aaa", [{ op: "replace", find: "aa", replace: "b" }])).toMatchObject({ ok: false });
  });

  it("weigert een stuk dat niet voorkomt, en een leeg stuk", () => {
    expect(applyPatch(DOC, [{ op: "replace", find: "bestaat niet", replace: "" }])).toEqual({
      ok: false,
      error: 'Operatie 1 (replace): find "bestaat niet" komt niet voor in de beschrijving.',
    });
    expect(applyPatch(DOC, [{ op: "insert_before", anchor: "", text: "x" }])).toEqual({
      ok: false,
      error: "Operatie 1 (insert_before): anchor is leeg.",
    });
  });

  it("geeft bij een fout geen deelresultaat, ook niet als eerdere operaties slaagden", () => {
    const result = applyPatch(DOC, [
      { op: "replace", find: "Een tracker.", replace: "X" },
      { op: "replace", find: "bestaat niet", replace: "Y" },
    ]);
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty("text");
  });

  it("weigert een lege patch en een te lange uitkomst", () => {
    expect(applyPatch(DOC, [])).toEqual({ ok: false, error: "De patch bevat geen operaties." });
    expect(applyPatch("", [{ op: "append", text: "x".repeat(500_001) }])).toMatchObject({ ok: false });
  });

  it("kort een lang anker in de melding in", () => {
    const anchor = "z".repeat(100);
    const result = applyPatch("", [{ op: "insert_after", anchor, text: "" }]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain(`"${"z".repeat(57)}..."`);
  });
});
