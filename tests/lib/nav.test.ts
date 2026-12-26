import { describe, expect, it } from "vitest";
import { activeNav, NAV_ITEMS } from "@/lib/nav";
import { parseFilters } from "@/lib/issues/filters";

const LABEL = "11111111-1111-4111-8111-111111111111";

describe("de zijbalk", () => {
  it("heeft Issues, Mijn issues, Opvolgen vandaag, Backlog, Done, Releases en Instellingen, in die volgorde", () => {
    expect(NAV_ITEMS.map((item) => item.label)).toEqual([
      "Issues",
      "Mijn issues",
      "Opvolgen vandaag",
      "Backlog",
      "Done",
      "Releases",
      "Instellingen",
    ]);
  });

  it("wijst met zijn links naar weergaven die parseFilters zelf als die weergave leest", () => {
    const byId = Object.fromEntries(NAV_ITEMS.map((item) => [item.id, item.href]));
    const params = (href: string) => Object.fromEntries(new URL(href, "http://x").searchParams);

    expect(parseFilters(params(byId.mine!))).toMatchObject({ mine: true, created: false, status: "open" });
    expect(parseFilters(params(byId.followup!))).toMatchObject({ due: true, mine: false, status: "open" });
    expect(parseFilters(params(byId.backlog!))).toMatchObject({ mine: false, status: "backlog" });
    expect(parseFilters(params(byId.done!))).toMatchObject({ mine: false, status: "done" });
  });

  it("markeert elke link zelf als actief op zijn eigen adres", () => {
    for (const item of NAV_ITEMS) {
      const url = new URL(item.href, "http://x");
      expect(activeNav(url.pathname, Object.fromEntries(url.searchParams))).toBe(item.id);
    }
  });
});

describe("activeNav", () => {
  it("laat een los issue en de bewerkpagina onder Issues vallen", () => {
    expect(activeNav("/issues/12", {})).toBe("issues");
    expect(activeNav("/issues/12/edit", {})).toBe("issues");
    expect(activeNav("/issues/new", {})).toBe("issues");
  });

  it("kent Releases en Opvolgen vandaag, maar alleen als zuivere weergave", () => {
    expect(activeNav("/releases", {})).toBe("releases");
    expect(activeNav("/", { due: "1" })).toBe("followup");
    expect(activeNav("/", { due: "1", assignee: "none" })).toBe("issues");
    expect(activeNav("/", { due: "1", mine: "1" })).toBe("issues");
    expect(activeNav("/", { mine: "1", created: "1" })).toBe("issues");
    expect(activeNav("/", { parent: "248" })).toBe("issues");
    expect(activeNav("/", { status: "done", due: "1" })).toBe("issues");
  });

  it("telt een weergave met een extra filter of zoekterm als Issues", () => {
    expect(activeNav("/", { mine: "1", priority: "1" })).toBe("issues");
    expect(activeNav("/", { status: "done", label: LABEL })).toBe("issues");
    expect(activeNav("/", { status: "backlog", q: "oauth" })).toBe("issues");
    expect(activeNav("/", { status: "all" })).toBe("issues");
  });

  it("kent geen actieve regel voor een onbekend pad", () => {
    expect(activeNav("/ergens-anders", {})).toBeNull();
  });
});
