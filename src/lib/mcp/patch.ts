import { DESCRIPTION_MAX } from "@/lib/issues/validation";

/**
 * Een beschrijvingspatch: dezelfde operaties als veelgebruikte tracker-tools. De operaties lopen in
 * volgorde over de tekst zoals die na de vorige operatie is; elk zoekstuk (find, anchor)
 * moet daarin precies één keer voorkomen. Faalt er één, dan is het resultaat een fout en
 * wordt er niets opgeslagen: de aanroeper slaat alleen een geslaagde patch op.
 *
 * append en prepend voegen de tekst letterlijk toe, zonder witregel ertussen.
 */
export type PatchOp =
  | { op: "replace"; find: string; replace: string }
  | { op: "insert_before"; anchor: string; text: string }
  | { op: "insert_after"; anchor: string; text: string }
  | { op: "append"; text: string }
  | { op: "prepend"; text: string };

export type PatchResult = { ok: true; text: string } | { ok: false; error: string };

/** Alle beginposities van needle in haystack, ook overlappende ("aa" staat twee keer in "aaa"). */
function positions(haystack: string, needle: string): number[] {
  const found: number[] = [];
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) found.push(at);
  return found;
}

const excerpt = (s: string) => JSON.stringify(s.length > 60 ? `${s.slice(0, 57)}...` : s);

export function applyPatch(original: string, ops: readonly PatchOp[]): PatchResult {
  if (ops.length === 0) return { ok: false, error: "De patch bevat geen operaties." };

  let text = original;
  for (const [i, op] of ops.entries()) {
    const where = `Operatie ${i + 1} (${op.op})`;

    if (op.op === "append") {
      text += op.text;
      continue;
    }
    if (op.op === "prepend") {
      text = op.text + text;
      continue;
    }

    const needle = op.op === "replace" ? op.find : op.anchor;
    const label = op.op === "replace" ? "find" : "anchor";
    if (needle.length === 0) return { ok: false, error: `${where}: ${label} is leeg.` };

    const found = positions(text, needle);
    if (found.length === 0) {
      return { ok: false, error: `${where}: ${label} ${excerpt(needle)} komt niet voor in de beschrijving.` };
    }
    if (found.length > 1) {
      return {
        ok: false,
        error: `${where}: ${label} ${excerpt(needle)} komt ${found.length} keer voor; maak het langer zodat het precies één keer voorkomt.`,
      };
    }

    const at = found[0]!;
    if (op.op === "replace") text = text.slice(0, at) + op.replace + text.slice(at + needle.length);
    else if (op.op === "insert_before") text = text.slice(0, at) + op.text + text.slice(at);
    else text = text.slice(0, at + needle.length) + op.text + text.slice(at + needle.length);
  }

  if (text.length > DESCRIPTION_MAX) {
    return { ok: false, error: `Na de patch is de beschrijving te lang (${text.length} tekens, maximaal ${DESCRIPTION_MAX}).` };
  }
  return { ok: true, text };
}
