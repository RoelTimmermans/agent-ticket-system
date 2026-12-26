import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "@/components/Markdown";

const html = (md: string) => renderToStaticMarkup(<Markdown>{md}</Markdown>);

describe("Markdown", () => {
  it("rendert gewone Markdown en GFM (tabel, takenlijst, doorhalen)", () => {
    const out = html("# Kop\n\n**vet** en ~~weg~~\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] klaar");
    expect(out).toContain("<h1>Kop</h1>");
    expect(out).toContain("<strong>vet</strong>");
    expect(out).toContain("<del>weg</del>");
    expect(out).toContain("<table>");
    expect(out).toContain('type="checkbox"');
  });

  it("laat ruwe HTML niet door: het blijft zichtbare, geëscapete tekst", () => {
    const out = html('<script>alert(1)</script>\n\n<img src="https://evil.example/x.png" onerror="alert(1)">\n\n<b>vet</b>');
    // Er blijven alleen de eigen wrapper en alinea's over; geen enkele andere echte tag
    // of attribuut. (Het woord `onerror` mag wel voorkomen: als geëscapete tekst.)
    const tags = out.match(/<[^>]*>/g) ?? [];
    expect(tags.every((tag) => /^<\/?(div|p)( class="markdown")?>$/.test(tag))).toBe(true);
    // ...maar de tekst zelf is er nog, zodat een beschrijving met `<b>` leesbaar blijft.
    expect(out).toContain("&lt;script&gt;");
  });

  it("weigert javascript:-links", () => {
    const out = html("[klik](javascript:alert(1))");
    expect(out).not.toMatch(/href="javascript:/i);
  });

  it("maakt van een afbeelding een link, zodat er niets vanzelf wordt geladen", () => {
    const out = html("![diagram](https://tracker.example/pixel.png)");
    expect(out).not.toContain("<img");
    expect(out).toContain('href="https://tracker.example/pixel.png"');
    expect(out).toContain("[afbeelding: diagram]");
  });

  it("opent links in een nieuw tabblad zonder opener of referrer", () => {
    const out = html("[x](https://example.com)");
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer nofollow"');
  });
});
