import { describe, expect, it } from "vitest";
import { describeRelation, relationRowFor, RELATION_KINDS } from "@/lib/issues/relations";

describe("relationRowFor", () => {
  it("blocks en blocked_by zijn dezelfde rij van twee kanten", () => {
    expect(relationRowFor("blocks", 1, 2)).toEqual({ from_issue: 1, to_issue: 2, type: "blocks" });
    expect(relationRowFor("blocked_by", 2, 1)).toEqual({ from_issue: 1, to_issue: 2, type: "blocks" });
  });

  it("duplicate_of en duplicated_by idem", () => {
    expect(relationRowFor("duplicate_of", 5, 3)).toEqual({ from_issue: 5, to_issue: 3, type: "duplicate" });
    expect(relationRowFor("duplicated_by", 3, 5)).toEqual({ from_issue: 5, to_issue: 3, type: "duplicate" });
  });

  it("related heeft het kleinste nummer eerst, vanuit beide kanten", () => {
    expect(relationRowFor("related", 9, 4)).toEqual({ from_issue: 4, to_issue: 9, type: "related" });
    expect(relationRowFor("related", 4, 9)).toEqual({ from_issue: 4, to_issue: 9, type: "related" });
  });
});

describe("describeRelation", () => {
  it("leest een rij vanaf beide kanten", () => {
    const row = { from_issue: 1, to_issue: 2, type: "blocks" as const };
    expect(describeRelation(row, 1)).toEqual({ kind: "blocks", other: 2 });
    expect(describeRelation(row, 2)).toEqual({ kind: "blocked_by", other: 1 });
  });

  it("is het omgekeerde van relationRowFor voor elke soort", () => {
    for (const kind of RELATION_KINDS) {
      const row = relationRowFor(kind, 7, 3);
      const back = describeRelation(row, 7);
      expect(back.other).toBe(3);
      // related is symmetrisch en komt altijd als `related` terug.
      expect(back.kind).toBe(kind);
    }
  });
});
