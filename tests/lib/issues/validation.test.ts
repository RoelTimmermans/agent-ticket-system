import { describe, expect, it } from "vitest";
import {
  COMMENT_MAX,
  DESCRIPTION_MAX,
  FORM_ERRORS,
  TITLE_MAX,
  isFormError,
  isUuid,
  parseAssigneeForm,
  parseCommentForm,
  parseIssueForm,
  parseIssueParam,
  parseIssueRef,
  parseParentForm,
  parseRelationForm,
  parseStatusForm,
  parseWaitingFields,
} from "@/lib/issues/validation";

const LABEL_A = "11111111-1111-4111-8111-111111111111";
const LABEL_B = "22222222-2222-4222-8222-222222222222";

function form(entries: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    for (const v of Array.isArray(value) ? value : [value]) data.append(key, v);
  }
  return data;
}

const valid = { title: "Een titel", description: "tekst", status: "todo", priority: "2" };

describe("parseIssueForm", () => {
  it("accepteert een geldig formulier en trimt de titel", () => {
    const result = parseIssueForm(form({ ...valid, title: "  Een titel  ", label: [LABEL_A, LABEL_B] }));
    expect(result).toEqual({
      ok: true,
      value: {
        title: "Een titel",
        description: "tekst",
        status: "todo",
        priority: 2,
        waiting_on: null,
        follow_up_on: null,
        labelIds: [LABEL_A, LABEL_B],
      },
    });
  });

  it("maakt van Windows-regeleinden gewone", () => {
    const result = parseIssueForm(form({ ...valid, description: "a\r\nb" }));
    expect(result.ok && result.value.description).toBe("a\nb");
  });

  it("weigert een lege of te lange titel", () => {
    expect(parseIssueForm(form({ ...valid, title: "   " }))).toEqual({ ok: false, error: "titel" });
    expect(parseIssueForm(form({ ...valid, title: "x".repeat(TITLE_MAX + 1) }))).toEqual({ ok: false, error: "titel" });
    expect(parseIssueForm(form({ ...valid, title: "x".repeat(TITLE_MAX) })).ok).toBe(true);
  });

  it("weigert een te lange beschrijving", () => {
    expect(parseIssueForm(form({ ...valid, description: "x".repeat(DESCRIPTION_MAX + 1) }))).toEqual({
      ok: false,
      error: "beschrijving",
    });
  });

  it("weigert een onbekende status, ook als hij op een JavaScript-eigenschap lijkt", () => {
    for (const status of ["", "gesloten", "Done", "constructor", "__proto__"]) {
      expect(parseIssueForm(form({ ...valid, status }))).toEqual({ ok: false, error: "status" });
    }
  });

  it("accepteert alle vijf de statussen", () => {
    for (const status of ["backlog", "todo", "in_progress", "done", "canceled"]) {
      expect(parseIssueForm(form({ ...valid, status })).ok).toBe(true);
    }
  });

  it("accepteert alleen prioriteit 0 t/m 4 als geheel getal", () => {
    for (const priority of ["0", "1", "2", "3", "4"]) expect(parseIssueForm(form({ ...valid, priority })).ok).toBe(true);
    for (const priority of ["", "5", "-1", "1.5", "1e0", " 1", "01", "abc"]) {
      expect(parseIssueForm(form({ ...valid, priority }))).toEqual({ ok: false, error: "prioriteit" });
    }
  });

  it("weigert een label dat geen uuid is en ontdubbelt labels", () => {
    expect(parseIssueForm(form({ ...valid, label: ["niet-een-uuid"] }))).toEqual({ ok: false, error: "label" });
    const result = parseIssueForm(form({ ...valid, label: [LABEL_A, LABEL_A] }));
    expect(result.ok && result.value.labelIds).toEqual([LABEL_A]);
  });

  it("negeert een bestand dat als veld is meegestuurd", () => {
    const data = form(valid);
    data.set("title", new File(["x"], "x.txt"));
    expect(parseIssueForm(data)).toEqual({ ok: false, error: "titel" });
  });
});

describe("parseCommentForm", () => {
  it("accepteert tekst en weigert leeg of te lang", () => {
    expect(parseCommentForm(form({ body: "hoi" }))).toEqual({ ok: true, value: "hoi" });
    expect(parseCommentForm(form({ body: " \n " }))).toEqual({ ok: false, error: "opmerking" });
    expect(parseCommentForm(form({}))).toEqual({ ok: false, error: "opmerking" });
    expect(parseCommentForm(form({ body: "x".repeat(COMMENT_MAX + 1) }))).toEqual({ ok: false, error: "opmerking" });
  });
});

describe("parseIssueRef / parseIssueParam", () => {
  it("leest TKT-12 en 12", () => {
    expect(parseIssueRef("TKT-12")).toBe(12);
    expect(parseIssueRef(" 12 ")).toBe(12);
    expect(parseIssueRef("tkt-7")).toBe(7);
  });

  it("weigert nul, negatief, onzin en onveilig grote getallen", () => {
    for (const raw of ["", "0", "-1", "TKT-0", "TKT-", "12abc", "1.5", "99999999999999999999"]) {
      expect(parseIssueRef(raw)).toBeNull();
    }
  });

  it("neemt uit een URL alleen kale cijfers zonder voorloopnul", () => {
    expect(parseIssueParam("12")).toBe(12);
    for (const raw of ["", "0", "012", "TKT-12", "12 ", "1e3", "-4", "99999999999999999999"]) {
      expect(parseIssueParam(raw)).toBeNull();
    }
  });
});

describe("parseRelationForm", () => {
  it("accepteert een bekende soort met een ander issue", () => {
    expect(parseRelationForm(form({ kind: "blocks", other: "TKT-5" }), 3)).toEqual({
      ok: true,
      value: { kind: "blocks", other: 5 },
    });
  });

  it("weigert een koppeling aan zichzelf", () => {
    expect(parseRelationForm(form({ kind: "related", other: "3" }), 3)).toEqual({ ok: false, error: "zelf" });
  });

  it("weigert een onbekende soort of een onleesbaar issue", () => {
    expect(parseRelationForm(form({ kind: "duplicate", other: "5" }), 3)).toEqual({ ok: false, error: "relatie" });
    expect(parseRelationForm(form({ kind: "blocks", other: "iets" }), 3)).toEqual({ ok: false, error: "relatie" });
  });
});

describe("hulpfuncties", () => {
  it("isUuid", () => {
    expect(isUuid(LABEL_A)).toBe(true);
    expect(isUuid("1111")).toBe(false);
    expect(isUuid(`${LABEL_A}x`)).toBe(false);
  });

  it("isFormError kent elke code en niets anders", () => {
    for (const code of Object.keys(FORM_ERRORS)) expect(isFormError(code)).toBe(true);
    for (const value of ["", "constructor", "toString", "__proto__", 3, null, undefined]) {
      expect(isFormError(value)).toBe(false);
    }
  });
});

describe("wachten (TKT-537)", () => {
  const waiting = { waiting_on: "  Supabase support ", follow_up_on: "2026-10-20" };

  it("parseWaitingFields vraagt beide velden, getrimd, en een echte datum", () => {
    expect(parseWaitingFields(form(waiting))).toEqual({
      ok: true,
      value: { waiting_on: "Supabase support", follow_up_on: "2026-10-20" },
    });
    expect(parseWaitingFields(form({ ...waiting, waiting_on: "   " }))).toEqual({ ok: false, error: "wacht" });
    expect(parseWaitingFields(form({ ...waiting, waiting_on: "x".repeat(201) }))).toEqual({ ok: false, error: "wacht" });
    expect(parseWaitingFields(form({ ...waiting, follow_up_on: "" }))).toEqual({ ok: false, error: "wacht" });
    expect(parseWaitingFields(form({ waiting_on: "x" }))).toEqual({ ok: false, error: "wacht" });
    for (const follow_up_on of ["20-10-2026", "2026-02-30", "2026-13-01", "morgen", "2026-10-2"]) {
      expect(parseWaitingFields(form({ ...waiting, follow_up_on })), follow_up_on).toEqual({ ok: false, error: "datum" });
    }
  });

  it("parseStatusForm: waiting vraagt de twee velden, elke andere status stuurt ze als null mee", () => {
    expect(parseStatusForm(form({ status: "waiting", ...waiting }))).toEqual({
      ok: true,
      value: { status: "waiting", waiting_on: "Supabase support", follow_up_on: "2026-10-20" },
    });
    expect(parseStatusForm(form({ status: "waiting" }))).toEqual({ ok: false, error: "wacht" });
    // Een formulier dat de velden bij een andere status meestuurt, wist ze: de status wint.
    expect(parseStatusForm(form({ status: "in_progress", ...waiting }))).toEqual({
      ok: true,
      value: { status: "in_progress", waiting_on: null, follow_up_on: null },
    });
    expect(parseStatusForm(form({ status: "merged" }))).toEqual({
      ok: true,
      value: { status: "merged", waiting_on: null, follow_up_on: null },
    });
    expect(parseStatusForm(form({ status: "constructor" }))).toEqual({ ok: false, error: "status" });
  });

  it("parseIssueForm bewaart de wachtvelden van een wachtend issue en weigert wachten zonder", () => {
    expect(parseIssueForm(form({ ...valid, status: "waiting", ...waiting }))).toMatchObject({
      ok: true,
      value: { status: "waiting", waiting_on: "Supabase support", follow_up_on: "2026-10-20" },
    });
    expect(parseIssueForm(form({ ...valid, status: "waiting" }))).toEqual({ ok: false, error: "wacht" });
    expect(parseIssueForm(form({ ...valid, status: "merged" }))).toMatchObject({ ok: true, value: { status: "merged", waiting_on: null } });
  });
});

describe("eigenaar en hoofdticket (TKT-538, 539)", () => {
  it("parseAssigneeForm: leeg is niemand, een uuid is een lid, de rest is een fout", () => {
    expect(parseAssigneeForm(form({ assignee: "" }))).toEqual({ ok: true, value: null });
    expect(parseAssigneeForm(form({}))).toEqual({ ok: true, value: null });
    expect(parseAssigneeForm(form({ assignee: LABEL_A }))).toEqual({ ok: true, value: LABEL_A });
    expect(parseAssigneeForm(form({ assignee: "Alice" }))).toEqual({ ok: false, error: "eigenaar" });
  });

  it("parseParentForm: leeg wist, TKT-12 en 12 zetten, onzin en het issue zelf niet", () => {
    expect(parseParentForm(form({ parent: "" }), 5)).toEqual({ ok: true, value: null });
    expect(parseParentForm(form({ parent: "TKT-248" }), 5)).toEqual({ ok: true, value: 248 });
    expect(parseParentForm(form({ parent: " 248 " }), 5)).toEqual({ ok: true, value: 248 });
    expect(parseParentForm(form({ parent: "abc" }), 5)).toEqual({ ok: false, error: "parent" });
    expect(parseParentForm(form({ parent: "0" }), 5)).toEqual({ ok: false, error: "parent" });
    expect(parseParentForm(form({ parent: "TKT-5" }), 5)).toEqual({ ok: false, error: "cyclus" });
  });

  it("kent de nieuwe foutcodes met een tekst", () => {
    for (const code of ["wacht", "datum", "eigenaar", "parent", "cyclus", "release"]) {
      expect(isFormError(code), code).toBe(true);
      expect(FORM_ERRORS[code as keyof typeof FORM_ERRORS].length).toBeGreaterThan(10);
    }
  });
});
