import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(__dirname, "../..");

/** Alle bestanden onder `dir` (relatief aan de repo-root) met een van de extensies. */
export function sourceFiles(dir: string, extensions = [".ts", ".tsx"]): string[] {
  const out: string[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (extensions.some((ext) => entry.name.endsWith(ext))) out.push(full);
    }
  };
  walk(path.join(ROOT, dir));
  return out.sort();
}

export const read = (file: string) => readFileSync(file, "utf8");
export const rel = (file: string) => path.relative(ROOT, file);

/** Het lichaam van `export async function <name>`: van de eerste `{` na de handtekening tot de bijbehorende `}`. */
export function exportedAsyncFunctions(source: string): Array<{ name: string; body: string }> {
  const found: Array<{ name: string; body: string }> = [];
  const pattern = /export\s+async\s+function\s+([A-Za-z0-9_]+)\s*\(/g;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    // Eerst de parameters overslaan (kunnen zelf `{ }` bevatten)...
    let i = match.index + match[0].length;
    for (let depth = 1; i < source.length && depth > 0; i++) {
      if (source[i] === "(") depth++;
      else if (source[i] === ")") depth--;
    }
    // ...dan het resultaattype (`Promise<{ ok: boolean }>` bevat ook accolades) tot de `{` van het lichaam.
    let open = i;
    for (let angle = 0; open < source.length; open++) {
      if (source[open] === "<") angle++;
      else if (source[open] === ">") angle--;
      else if (source[open] === "{" && angle === 0) break;
    }
    let depth = 0;
    let end = open;
    for (; end < source.length; end++) {
      if (source[end] === "{") depth++;
      else if (source[end] === "}" && --depth === 0) break;
    }
    found.push({ name: match[1]!, body: source.slice(open, end + 1) });
  }
  return found;
}
