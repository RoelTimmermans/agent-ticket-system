import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase, form, redirectMock, redirectOf } from "../helpers/next-mocks";

const LABEL_A = "11111111-1111-4111-8111-111111111111";
const LABEL_B = "22222222-2222-4222-8222-222222222222";
const ROW_ID = "33333333-3333-4333-8333-333333333333";

let supabase = fakeSupabase();
const requireMember = vi.fn();
const revalidatePath = vi.fn();

vi.mock("next/navigation", () => ({ redirect: redirectMock }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/auth/session", () => ({ requireMember }));

const {
  addComment,
  addRelation,
  createIssue,
  deleteComment,
  removeRelation,
  updateAssignee,
  updateIssue,
  updateLabels,
  updateParent,
  updatePriority,
  updateStatus,
} = await import(
  "@/lib/issues/actions"
);

beforeEach(() => {
  supabase = fakeSupabase();
  requireMember.mockReset().mockImplementation(async () => ({ supabase: supabase.client, userId: "u1" }));
  revalidatePath.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const issueFields = { title: "Titel", description: "uitleg", status: "todo", priority: "2" };

describe("elke actie begint met requireMember", () => {
  it("en raakt de database niet aan als die een redirect gooit", async () => {
    requireMember.mockRejectedValue(new Error("redirect /login"));
    const data = form({ ...issueFields, number: "1", body: "x", kind: "blocks", other: "2", id: ROW_ID });
    for (const action of [
      createIssue,
      updateIssue,
      updateStatus,
      updateAssignee,
      updateParent,
      updatePriority,
      updateLabels,
      addComment,
      deleteComment,
      addRelation,
      removeRelation,
    ]) {
      await expect(action(data)).rejects.toThrow("redirect /login");
    }
    expect(supabase.calls).toEqual([]);
  });
});

describe("createIssue", () => {
  it("schrijft alleen de toegestane kolommen en laat de database de auteur zetten", async () => {
    supabase = fakeSupabase({ "issues:insert": [{ data: { number: 41 } }] });
    const url = await redirectOf(() => createIssue(form({ ...issueFields, label: [LABEL_A, LABEL_B] })));

    expect(url).toBe("/issues/41");
    const [insertIssue, insertLabels] = supabase.calls;
    expect(insertIssue?.payload).toEqual({
      title: "Titel",
      description: "uitleg",
      status: "todo",
      priority: 2,
      waiting_on: null,
      follow_up_on: null,
    });
    expect(insertLabels).toMatchObject({
      table: "issue_labels",
      payload: [
        { issue_number: 41, label_id: LABEL_A },
        { issue_number: 41, label_id: LABEL_B },
      ],
    });
    expect(revalidatePath).toHaveBeenCalled();
  });

  it("stuurt bij ongeldige invoer terug naar het formulier zonder de database aan te raken", async () => {
    const url = await redirectOf(() => createIssue(form({ ...issueFields, title: " " })));
    expect(url).toBe("/issues/new?fout=titel");
    expect(supabase.calls).toEqual([]);
  });

  it("toont bij een databasefout een korte code en nooit de databasetekst", async () => {
    supabase = fakeSupabase({
      "issues:insert": [{ error: { code: "42501", message: 'new row violates row-level security policy for table "issues"' } }],
    });
    const url = await redirectOf(() => createIssue(form(issueFields)));
    expect(url).toBe("/issues/new?fout=opslaan");
    expect(url).not.toMatch(/policy|row-level/);
  });

  it("verwijst bij mislukte labels naar de bewerkpagina van het al bestaande issue", async () => {
    supabase = fakeSupabase({
      "issues:insert": [{ data: { number: 8 } }],
      "issue_labels:insert": [{ error: { code: "23503", message: "fk" } }],
    });
    const url = await redirectOf(() => createIssue(form({ ...issueFields, label: LABEL_A })));
    expect(url).toBe("/issues/8/edit?fout=relatie");
  });
});

describe("updateIssue", () => {
  it("werkt de velden bij en past alleen het verschil in labels toe", async () => {
    supabase = fakeSupabase({
      "issues:update": [{ data: [{ number: 5 }] }],
      "issue_labels:select": [{ data: [{ label_id: LABEL_A }] }],
    });
    const url = await redirectOf(() => updateIssue(form({ ...issueFields, number: "5", label: [LABEL_B] })));

    expect(url).toBe("/issues/5");
    const update = supabase.calls.find((c) => c.op === "update");
    expect(update?.payload).toEqual({
      title: "Titel",
      description: "uitleg",
      status: "todo",
      priority: 2,
      waiting_on: null,
      follow_up_on: null,
    });
    expect(update?.filters).toEqual([["number", "eq", 5]]);

    const removal = supabase.calls.find((c) => c.table === "issue_labels" && c.op === "delete");
    expect(removal?.filters).toEqual([
      ["issue_number", "eq", 5],
      ["label_id", "in", [LABEL_A]],
    ]);
    const addition = supabase.calls.find((c) => c.table === "issue_labels" && c.op === "insert");
    expect(addition?.payload).toEqual([{ issue_number: 5, label_id: LABEL_B }]);
  });

  it("doet niets met labels die al kloppen", async () => {
    supabase = fakeSupabase({
      "issues:update": [{ data: [{ number: 5 }] }],
      "issue_labels:select": [{ data: [{ label_id: LABEL_A }] }],
    });
    await redirectOf(() => updateIssue(form({ ...issueFields, number: "5", label: [LABEL_A] })));
    expect(supabase.calls.filter((c) => c.table === "issue_labels").map((c) => c.op)).toEqual(["select"]);
  });

  it("stuurt een onbestaand issue terug naar de lijst", async () => {
    supabase = fakeSupabase({ "issues:update": [{ data: [] }] });
    expect(await redirectOf(() => updateIssue(form({ ...issueFields, number: "999" })))).toBe("/");
  });

  it("neemt geen nummer uit een kapot veld", async () => {
    for (const number of ["", "abc", "0", "-3", "1; drop"]) {
      expect(await redirectOf(() => updateIssue(form({ ...issueFields, number })))).toBe("/");
    }
    expect(supabase.calls).toEqual([]);
  });
});

describe("de inline wijzigingen op de detailpagina", () => {
  it("updateStatus zet alleen de status en laat de database de datums afleiden", async () => {
    supabase = fakeSupabase({ "issues:update": [{ data: [{ number: 5 }] }] });
    const url = await redirectOf(() => updateStatus(form({ number: "5", status: "done", title: "genegeerd" })));

    expect(url).toBe("/issues/5");
    expect(supabase.calls).toHaveLength(1);
    expect(supabase.calls[0]).toMatchObject({
      table: "issues",
      op: "update",
      payload: { status: "done", waiting_on: null, follow_up_on: null },
    });
    expect(supabase.calls[0]?.filters).toEqual([["number", "eq", 5]]);
    expect(revalidatePath).toHaveBeenCalled();
  });

  it("updateStatus zet waiting alleen met waarop en een opvolgdatum, en stuurt ze dan mee", async () => {
    supabase = fakeSupabase({ "issues:update": [{ data: [{ number: 5 }] }] });
    const url = await redirectOf(() =>
      updateStatus(form({ number: "5", status: "waiting", waiting_on: " Supabase support ", follow_up_on: "2026-10-20" })),
    );
    expect(url).toBe("/issues/5");
    expect(supabase.calls[0]?.payload).toEqual({ status: "waiting", waiting_on: "Supabase support", follow_up_on: "2026-10-20" });

    supabase = fakeSupabase();
    expect(await redirectOf(() => updateStatus(form({ number: "5", status: "waiting" })))).toBe("/issues/5?fout=wacht");
    expect(
      await redirectOf(() => updateStatus(form({ number: "5", status: "waiting", waiting_on: "x", follow_up_on: "2026-02-30" }))),
    ).toBe("/issues/5?fout=datum");
    expect(supabase.calls).toEqual([]);
  });

  it("updateStatus maakt de wachtvelden leeg bij een andere status, ook als het formulier ze meestuurt", async () => {
    supabase = fakeSupabase({ "issues:update": [{ data: [{ number: 5 }] }] });
    await redirectOf(() => updateStatus(form({ number: "5", status: "merged", waiting_on: "x", follow_up_on: "2026-10-20" })));
    expect(supabase.calls[0]?.payload).toEqual({ status: "merged", waiting_on: null, follow_up_on: null });
  });

  it("updateStatus vertaalt de wachtcontrole van de database naar een foutcode", async () => {
    supabase = fakeSupabase({ "issues:update": [{ error: { code: "23514", message: "issues_waiting_fields" } }] });
    expect(await redirectOf(() => updateStatus(form({ number: "5", status: "todo" })))).toBe("/issues/5?fout=wacht");
  });

  it("updateStatus weigert een onbekende status vóór de database", async () => {
    for (const status of ["", "klaar", "constructor", "DONE"]) {
      expect(await redirectOf(() => updateStatus(form({ number: "5", status })))).toBe("/issues/5?fout=status");
    }
    expect(supabase.calls).toEqual([]);
  });

  it("updateStatus stuurt een onbestaand issue naar de lijst en meldt een databasefout als code", async () => {
    supabase = fakeSupabase({ "issues:update": [{ data: [] }] });
    expect(await redirectOf(() => updateStatus(form({ number: "999", status: "todo" })))).toBe("/");

    supabase = fakeSupabase({ "issues:update": [{ error: { code: "42501", message: "new row violates row-level security" } }] });
    const url = await redirectOf(() => updateStatus(form({ number: "5", status: "todo" })));
    expect(url).toBe("/issues/5?fout=opslaan");
  });

  it("updatePriority zet alleen de prioriteit, als getal van 0 tot en met 4", async () => {
    supabase = fakeSupabase({ "issues:update": [{ data: [{ number: 5 }] }] });
    expect(await redirectOf(() => updatePriority(form({ number: "5", priority: "1" })))).toBe("/issues/5");
    expect(supabase.calls[0]?.payload).toEqual({ priority: 1 });

    supabase = fakeSupabase();
    for (const priority of ["5", "-1", "1.5", "", "x", "01"]) {
      expect(await redirectOf(() => updatePriority(form({ number: "5", priority })))).toBe("/issues/5?fout=prioriteit");
    }
    expect(supabase.calls).toEqual([]);
  });

  it("updateLabels past alleen het verschil toe en laat de rest van het issue ongemoeid", async () => {
    supabase = fakeSupabase({ "issue_labels:select": [{ data: [{ label_id: LABEL_A }] }] });
    const url = await redirectOf(() => updateLabels(form({ number: "5", label: [LABEL_B] })));

    expect(url).toBe("/issues/5");
    expect(supabase.calls.some((c) => c.table === "issues")).toBe(false);
    expect(supabase.calls.find((c) => c.op === "delete")?.filters).toEqual([
      ["issue_number", "eq", 5],
      ["label_id", "in", [LABEL_A]],
    ]);
    expect(supabase.calls.find((c) => c.op === "insert")?.payload).toEqual([{ issue_number: 5, label_id: LABEL_B }]);
  });

  it("updateLabels zonder gekozen labels haalt ze allemaal weg", async () => {
    supabase = fakeSupabase({ "issue_labels:select": [{ data: [{ label_id: LABEL_A }, { label_id: LABEL_B }] }] });
    await redirectOf(() => updateLabels(form({ number: "5" })));
    expect(supabase.calls.find((c) => c.op === "delete")?.filters).toEqual([
      ["issue_number", "eq", 5],
      ["label_id", "in", [LABEL_A, LABEL_B]],
    ]);
  });

  it("updateLabels weigert een label dat geen uuid is en noemt een onbestaand label een label", async () => {
    expect(await redirectOf(() => updateLabels(form({ number: "5", label: "geen-uuid" })))).toBe("/issues/5?fout=label");
    expect(supabase.calls).toEqual([]);

    supabase = fakeSupabase({
      "issue_labels:select": [{ data: [] }],
      "issue_labels:insert": [{ error: { code: "23503", message: "fk" } }],
    });
    expect(await redirectOf(() => updateLabels(form({ number: "5", label: LABEL_A })))).toBe("/issues/5?fout=label");
  });

  it("updateAssignee zet een lid of niemand, en weigert wat geen uuid is vóór de database", async () => {
    supabase = fakeSupabase({ "issues:update": [{ data: [{ number: 5 }] }] });
    expect(await redirectOf(() => updateAssignee(form({ number: "5", assignee: LABEL_A })))).toBe("/issues/5");
    expect(supabase.calls[0]).toMatchObject({ table: "issues", op: "update", payload: { assignee_id: LABEL_A } });
    expect(supabase.calls[0]?.filters).toEqual([["number", "eq", 5]]);

    supabase = fakeSupabase({ "issues:update": [{ data: [{ number: 5 }] }] });
    await redirectOf(() => updateAssignee(form({ number: "5", assignee: "" })));
    expect(supabase.calls[0]?.payload).toEqual({ assignee_id: null });

    supabase = fakeSupabase();
    expect(await redirectOf(() => updateAssignee(form({ number: "5", assignee: "Alice" })))).toBe("/issues/5?fout=eigenaar");
    expect(supabase.calls).toEqual([]);
  });

  it("updateAssignee noemt een user_id dat geen lid is een eigenaar, niet een relatie", async () => {
    supabase = fakeSupabase({ "issues:update": [{ error: { code: "23503", message: "issues_assignee_id_fkey" } }] });
    expect(await redirectOf(() => updateAssignee(form({ number: "5", assignee: LABEL_A })))).toBe("/issues/5?fout=eigenaar");
  });

  it("updateParent zet TKT-12 of 12, wist bij leeg, en weigert het issue zelf en onzin vóór de database", async () => {
    supabase = fakeSupabase({ "issues:update": [{ data: [{ number: 5 }] }] });
    expect(await redirectOf(() => updateParent(form({ number: "5", parent: "TKT-248" })))).toBe("/issues/5");
    expect(supabase.calls[0]?.payload).toEqual({ parent_number: 248 });

    supabase = fakeSupabase({ "issues:update": [{ data: [{ number: 5 }] }] });
    await redirectOf(() => updateParent(form({ number: "5", parent: "" })));
    expect(supabase.calls[0]?.payload).toEqual({ parent_number: null });

    supabase = fakeSupabase();
    expect(await redirectOf(() => updateParent(form({ number: "5", parent: "TKT-5" })))).toBe("/issues/5?fout=cyclus#hoofdticket");
    expect(await redirectOf(() => updateParent(form({ number: "5", parent: "abc" })))).toBe("/issues/5?fout=parent#hoofdticket");
    expect(supabase.calls).toEqual([]);
  });

  it("updateParent vertaalt de cyclus-trigger en een onbestaand hoofdticket naar een foutcode", async () => {
    supabase = fakeSupabase({ "issues:update": [{ error: { code: "22023", message: "issue 5 kan niet onder zichzelf" } }] });
    expect(await redirectOf(() => updateParent(form({ number: "5", parent: "9" })))).toBe("/issues/5?fout=cyclus#hoofdticket");

    supabase = fakeSupabase({ "issues:update": [{ error: { code: "23503", message: "issues_parent_number_fkey" } }] });
    expect(await redirectOf(() => updateParent(form({ number: "5", parent: "9999" })))).toBe("/issues/5?fout=parent#hoofdticket");
  });

  it("neemt geen nummer uit een kapot veld", async () => {
    for (const action of [updateStatus, updateAssignee, updateParent, updatePriority, updateLabels]) {
      expect(await redirectOf(() => action(form({ number: "abc", status: "done", priority: "1" })))).toBe("/");
    }
    expect(supabase.calls).toEqual([]);
  });
});

describe("addComment / deleteComment", () => {
  it("plaatst alleen nummer en tekst; de auteur komt uit de sessie in de database", async () => {
    const url = await redirectOf(() => addComment(form({ number: "7", body: "hoi", author_id: "iemand-anders" })));
    expect(url).toBe("/issues/7#opmerkingen");
    expect(supabase.calls[0]?.payload).toEqual({ issue_number: 7, body: "hoi" });
  });

  it("weigert een lege opmerking met een anker naar het formulier", async () => {
    expect(await redirectOf(() => addComment(form({ number: "7", body: "  " })))).toBe(
      "/issues/7?fout=opmerking#nieuwe-opmerking",
    );
    expect(supabase.calls).toEqual([]);
  });

  it("verwijdert op id en weigert een id dat geen uuid is", async () => {
    expect(await redirectOf(() => deleteComment(form({ number: "7", id: ROW_ID })))).toBe("/issues/7#opmerkingen");
    expect(supabase.calls[0]).toMatchObject({ table: "comments", op: "delete", filters: [["id", "eq", ROW_ID]] });

    supabase = fakeSupabase();
    expect(await redirectOf(() => deleteComment(form({ number: "7", id: "1 or 1=1" })))).toBe("/issues/7");
    expect(supabase.calls).toEqual([]);
  });
});

describe("addRelation / removeRelation", () => {
  it("legt de rij in de juiste richting vast", async () => {
    await redirectOf(() => addRelation(form({ number: "4", kind: "blocked_by", other: "TKT-2" })));
    expect(supabase.calls[0]?.payload).toEqual({ from_issue: 2, to_issue: 4, type: "blocks" });
  });

  it("meldt een bestaande koppeling en een onbestaand issue met een eigen code", async () => {
    supabase = fakeSupabase({ "relations:insert": [{ error: { code: "23505", message: "duplicate key" } }] });
    expect(await redirectOf(() => addRelation(form({ number: "4", kind: "related", other: "9" })))).toBe(
      "/issues/4?fout=dubbel#relaties",
    );

    supabase = fakeSupabase({ "relations:insert": [{ error: { code: "23503", message: "fk" } }] });
    expect(await redirectOf(() => addRelation(form({ number: "4", kind: "related", other: "9999" })))).toBe(
      "/issues/4?fout=relatie#relaties",
    );
  });

  it("weigert een koppeling aan zichzelf vóór de database", async () => {
    expect(await redirectOf(() => addRelation(form({ number: "4", kind: "related", other: "4" })))).toBe(
      "/issues/4?fout=zelf#relaties",
    );
    expect(supabase.calls).toEqual([]);
  });

  it("verwijdert een relatie op id", async () => {
    expect(await redirectOf(() => removeRelation(form({ number: "4", id: ROW_ID })))).toBe("/issues/4#relaties");
    expect(supabase.calls[0]).toMatchObject({ table: "relations", op: "delete", filters: [["id", "eq", ROW_ID]] });
  });
});
