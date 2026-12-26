import { describe, expect, it } from "vitest";
import { formatDay, isDue, isIsoDay, isOverdue, todayInAmsterdam } from "@/lib/issues/dates";
import { epicProgress } from "@/lib/issues/queries";

describe("todayInAmsterdam", () => {
  it("is de dag in Amsterdam, niet die van de server (UTC)", () => {
    // 22:30 UTC op 12 oktober is 00:30 op 13 oktober in Amsterdam (zomertijd, UTC+2).
    expect(todayInAmsterdam(new Date("2026-10-12T22:30:00Z"))).toBe("2026-10-13");
    expect(todayInAmsterdam(new Date("2026-10-12T21:59:00Z"))).toBe("2026-10-12");
    // Wintertijd: UTC+1.
    expect(todayInAmsterdam(new Date("2026-12-31T23:30:00Z"))).toBe("2027-01-01");
    expect(todayInAmsterdam(new Date("2026-12-31T22:59:00Z"))).toBe("2026-12-31");
  });
});

describe("isIsoDay", () => {
  it("accepteert alleen een echte kalenderdag in de vorm jjjj-mm-dd", () => {
    for (const day of ["2026-10-13", "2028-02-29", "2026-12-31"]) expect(isIsoDay(day), day).toBe(true);
    for (const day of ["2026-02-30", "2027-02-29", "2026-13-01", "2026-00-10", "13-10-2026", "2026-10-1", "2026-10-13T00:00", " 2026-10-13", ""]) {
      expect(isIsoDay(day), day).toBe(false);
    }
  });
});

describe("opvolgen", () => {
  it("verlopen is strikt vóór vandaag; vandaag zelf is te doen maar niet verlopen", () => {
    expect(isOverdue("2026-10-12", "2026-10-13")).toBe(true);
    expect(isOverdue("2026-10-13", "2026-10-13")).toBe(false);
    expect(isOverdue("2026-10-14", "2026-10-13")).toBe(false);
    expect(isOverdue(null, "2026-10-13")).toBe(false);
  });

  it("te volgen is vandaag of eerder", () => {
    expect(isDue("2026-10-13", "2026-10-13")).toBe(true);
    expect(isDue("2026-10-01", "2026-10-13")).toBe(true);
    expect(isDue("2026-10-14", "2026-10-13")).toBe(false);
    expect(isDue(null, "2026-10-13")).toBe(false);
  });

  it("formatDay toont een dag, en een streepje bij niets of onzin", () => {
    expect(formatDay("2026-10-20")).toBe("20 okt 2026");
    expect(formatDay(null)).toBe("–");
    expect(formatDay("morgen")).toBe("–");
  });
});

describe("epicProgress", () => {
  it("telt done en canceled als afgerond, de rest niet", () => {
    const child = (number: number, status: Parameters<typeof epicProgress>[0][number]["status"]) => ({ number, title: "x", status });
    expect(epicProgress([])).toEqual({ finished: 0, total: 0 });
    expect(
      epicProgress([child(1, "done"), child(2, "canceled"), child(3, "merged"), child(4, "waiting"), child(5, "in_progress"), child(6, "todo"), child(7, "backlog")]),
    ).toEqual({ finished: 2, total: 7 });
  });
});
