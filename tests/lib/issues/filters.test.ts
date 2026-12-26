import { describe, expect, it } from "vitest";
import { filterHref, isFiltered, pageRange, PAGE_SIZE, parseFilters, statusesFor, UNASSIGNED } from "@/lib/issues/filters";

const LABEL = "11111111-1111-4111-8111-111111111111";
const MEMBER = "22222222-2222-4222-8222-222222222222";

/** Alle velden van een filter op de standaard, behalve wat een test zelf zet. */
const defaults = {
  status: "open",
  priority: null,
  label: null,
  q: "",
  mine: false,
  created: false,
  assignee: null,
  parent: null,
  due: false,
  page: 1,
} as const;

describe("zoekterm en mijn issues", () => {
  it("leest q getrimd en begrensd, en mine alleen bij 1", () => {
    expect(parseFilters({ q: "  oauth  " }).q).toBe("oauth");
    expect(parseFilters({ q: "x".repeat(500) }).q).toHaveLength(200);
    expect(parseFilters({ mine: "1" }).mine).toBe(true);
    expect(parseFilters({ mine: "true" }).mine).toBe(false);
  });

  it("neemt bij een herhaalde q de eerste", () => {
    expect(parseFilters({ q: ["a", "b"] }).q).toBe("a");
  });

  it("zet q en mine in de URL en laat ze weg als ze leeg zijn", () => {
    const base = parseFilters({});
    expect(filterHref(base, { q: "a&b=c", mine: true })).toBe("/?q=a%26b%3Dc&mine=1");
    expect(filterHref({ ...base, q: "x", mine: true }, { q: "", mine: false })).toBe("/");
  });
});

describe("parseFilters", () => {
  it("valt zonder parameters terug op open, geen prioriteit, geen label, pagina 1", () => {
    expect(parseFilters({})).toEqual(defaults);
  });

  it("leest geldige waarden", () => {
    expect(parseFilters({ status: "done", priority: "2", label: LABEL, page: "3" })).toEqual({
      ...defaults,
      status: "done",
      priority: 2,
      label: LABEL,
      page: 3,
    });
    expect(parseFilters({ status: "all" }).status).toBe("all");
  });

  it("laat kapotte waarden vallen op de standaard", () => {
    expect(
      parseFilters({ status: "kapot", priority: "9", label: "geen-uuid", page: "-2", mine: "ja", assignee: "iemand", parent: "abc", due: "ja" }),
    ).toEqual(defaults);
    expect(parseFilters({ page: "1.5" }).page).toBe(1);
    expect(parseFilters({ page: "abc" }).page).toBe(1);
  });

  it("begrenst de pagina en neemt bij herhaalde parameters de eerste", () => {
    expect(parseFilters({ page: "99999999" }).page).toBe(10_000);
    expect(parseFilters({ status: ["todo", "done"] }).status).toBe("todo");
  });

  it("neemt geen eigenschapsnamen van Object als status", () => {
    expect(parseFilters({ status: "constructor" }).status).toBe("open");
  });
});

describe("statusesFor", () => {
  it("open is alles wat niet done of canceled is, dus ook wachtend en gemerged; alle is geen beperking", () => {
    expect(statusesFor("open")).toEqual(["backlog", "todo", "in_progress", "waiting", "merged"]);
    expect(statusesFor("all")).toBeNull();
    expect(statusesFor("done")).toEqual(["done"]);
  });
});

describe("pageRange", () => {
  it("geeft een aaneensluitend bereik per pagina", () => {
    expect(pageRange(1)).toEqual({ from: 0, to: PAGE_SIZE - 1 });
    expect(pageRange(2)).toEqual({ from: PAGE_SIZE, to: 2 * PAGE_SIZE - 1 });
  });
});

describe("filterHref", () => {
  const base = parseFilters({});

  it("laat standaardwaarden weg", () => {
    expect(filterHref(base, {})).toBe("/");
  });

  it("zet alleen afwijkende waarden in de URL en zet de pagina terug als die 1 is", () => {
    expect(filterHref(base, { status: "all", priority: 1, label: LABEL, page: 2 })).toBe(
      `/?status=all&priority=1&label=${LABEL}&page=2`,
    );
    expect(filterHref({ ...base, page: 4 }, { page: 1 })).toBe("/");
  });

  it("doet een rondgang: wat filterHref schrijft leest parseFilters terug", () => {
    const filters = {
      status: "in_progress" as const,
      priority: 3,
      label: LABEL,
      q: "TKT-5 & co",
      mine: true,
      created: true,
      assignee: MEMBER,
      parent: 248,
      due: true,
      page: 5,
    };
    const url = new URL(filterHref(filters, {}), "http://x");
    expect(parseFilters(Object.fromEntries(url.searchParams))).toEqual(filters);
  });
});

describe("eigenaar, hoofdticket, aangemaakt en opvolgen (TKT-537, 538, 539)", () => {
  it("leest assignee als lid of als niemand, en laat een ander woord vallen", () => {
    expect(parseFilters({ assignee: MEMBER }).assignee).toBe(MEMBER);
    expect(parseFilters({ assignee: UNASSIGNED }).assignee).toBe(UNASSIGNED);
    expect(parseFilters({ assignee: "alice" }).assignee).toBeNull();
    expect(parseFilters({ assignee: "constructor" }).assignee).toBeNull();
  });

  it("leest parent als TKT-12 of 12, en niets bij onzin of een leeg veld", () => {
    expect(parseFilters({ parent: "TKT-248" }).parent).toBe(248);
    expect(parseFilters({ parent: "248" }).parent).toBe(248);
    expect(parseFilters({ parent: " tkt-248 " }).parent).toBe(248);
    expect(parseFilters({ parent: "" }).parent).toBeNull();
    expect(parseFilters({ parent: "0" }).parent).toBeNull();
    expect(parseFilters({ parent: "TKT-x" }).parent).toBeNull();
  });

  it("mine (aan mij toegewezen) en created (door mij aangemaakt) zijn twee verschillende filters", () => {
    expect(parseFilters({ mine: "1" })).toMatchObject({ mine: true, created: false });
    expect(parseFilters({ created: "1" })).toMatchObject({ mine: false, created: true });
    const base = parseFilters({});
    expect(filterHref(base, { created: true })).toBe("/?created=1");
    expect(filterHref(base, { mine: true })).toBe("/?mine=1");
    expect(filterHref(base, { due: true })).toBe("/?due=1");
    expect(filterHref(base, { parent: 248, assignee: UNASSIGNED })).toBe("/?assignee=none&parent=248");
  });

  it("isFiltered ziet elk filter dat de standaardweergave verandert", () => {
    const base = parseFilters({});
    expect(isFiltered(base)).toBe(false);
    expect(isFiltered({ ...base, page: 3 })).toBe(false);
    for (const patch of [
      { status: "done" as const },
      { priority: 1 },
      { label: LABEL },
      { q: "x" },
      { mine: true },
      { created: true },
      { assignee: MEMBER },
      { parent: 5 },
      { due: true },
    ]) {
      expect(isFiltered({ ...base, ...patch }), JSON.stringify(patch)).toBe(true);
    }
  });
});
