import type { RelationType } from "./constants";

// Een relatie staat als één gerichte rij: `from` blokkeert `to`, `from` is een duplicaat van
// `to`, of `from` hoort bij `to` (related, kleinste nummer eerst). "Geblokkeerd door" is geen
// eigen type maar dezelfde rij van de andere kant bekeken.

export const RELATION_KINDS = ["blocks", "blocked_by", "related", "duplicate_of", "duplicated_by"] as const;
export type RelationKind = (typeof RELATION_KINDS)[number];

export const RELATION_KIND_LABEL: Record<RelationKind, string> = {
  blocks: "blokkeert",
  blocked_by: "wordt geblokkeerd door",
  related: "is gerelateerd aan",
  duplicate_of: "is een duplicaat van",
  duplicated_by: "heeft als duplicaat",
};

export interface RelationRow {
  from_issue: number;
  to_issue: number;
  type: RelationType;
}

/** De rij die opgeslagen moet worden voor "dit issue <kind> andere issue". */
export function relationRowFor(kind: RelationKind, current: number, other: number): RelationRow {
  switch (kind) {
    case "blocks":
      return { from_issue: current, to_issue: other, type: "blocks" };
    case "blocked_by":
      return { from_issue: other, to_issue: current, type: "blocks" };
    case "duplicate_of":
      return { from_issue: current, to_issue: other, type: "duplicate" };
    case "duplicated_by":
      return { from_issue: other, to_issue: current, type: "duplicate" };
    case "related":
      return { from_issue: Math.min(current, other), to_issue: Math.max(current, other), type: "related" };
  }
}

/** Hoe een bestaande rij leest vanaf `current`: welk werkwoord, en welk issue aan de andere kant. */
export function describeRelation(row: RelationRow, current: number): { kind: RelationKind; other: number } {
  const outgoing = row.from_issue === current;
  const other = outgoing ? row.to_issue : row.from_issue;
  switch (row.type) {
    case "blocks":
      return { kind: outgoing ? "blocks" : "blocked_by", other };
    case "duplicate":
      return { kind: outgoing ? "duplicate_of" : "duplicated_by", other };
    case "related":
      return { kind: "related", other };
  }
}
