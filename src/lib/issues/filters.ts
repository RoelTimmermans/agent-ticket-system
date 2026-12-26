import { OPEN_STATUSES, STATUSES, type IssueStatus } from "./constants";
import { isUuid, parseIssueRef } from "./validation";

export const PAGE_SIZE = 50;
const MAX_PAGE = 10_000;

export type StatusFilter = "open" | "all" | IssueStatus;

export const QUERY_MAX = 200;

/** Het filter op eigenaar: niemand (nog niet toegewezen) of een lid. */
export const UNASSIGNED = "none";

export interface ListFilters {
  status: StatusFilter;
  priority: number | null;
  label: string | null;
  /** Letterlijke zoektekst voor titel en beschrijving (`public.search_issues`); leeg = niet zoeken. */
  q: string;
  /** "Mijn issues": aan mij toegewezen. Eerder betekende dit "door mij aangemaakt". */
  mine: boolean;
  /** "Door mij aangemaakt", het oude "Mijn issues". */
  created: boolean;
  /** Eigenaar: het user_id van een lid, of `UNASSIGNED`. */
  assignee: string | null;
  /** De sub-tickets van dit hoofdticket. */
  parent: number | null;
  /** Wachtende issues waarvan de opvolgdatum vandaag of eerder is ("Opvolgen vandaag"). */
  due: boolean;
  page: number;
}

type Params = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/** Leest de filters uit de URL. Onbekende of kapotte waarden vallen terug op de standaard. */
export function parseFilters(params: Params): ListFilters {
  const status = first(params.status);
  const priority = first(params.priority);
  const label = first(params.label);
  const assignee = first(params.assignee);
  const parent = first(params.parent);
  const q = first(params.q)?.trim().slice(0, QUERY_MAX) ?? "";
  const page = Number(first(params.page));

  return {
    status:
      status === "all" || (STATUSES as readonly string[]).includes(status ?? "")
        ? (status as StatusFilter)
        : "open",
    priority: priority !== undefined && /^[0-4]$/.test(priority) ? Number(priority) : null,
    label: label !== undefined && isUuid(label) ? label : null,
    q,
    mine: first(params.mine) === "1",
    created: first(params.created) === "1",
    assignee: assignee === UNASSIGNED || (assignee !== undefined && isUuid(assignee)) ? assignee : null,
    parent: parent !== undefined && parent.trim() !== "" ? parseIssueRef(parent) : null,
    due: first(params.due) === "1",
    page: Number.isInteger(page) && page >= 1 ? Math.min(page, MAX_PAGE) : 1,
  };
}

/** Is er een filter gekozen dat de standaardweergave (alle open issues) verandert? */
export function isFiltered(filters: ListFilters): boolean {
  return (
    filters.status !== "open" ||
    filters.priority !== null ||
    filters.label !== null ||
    filters.q !== "" ||
    filters.mine ||
    filters.created ||
    filters.assignee !== null ||
    filters.parent !== null ||
    filters.due
  );
}

/** Welke statussen een filter toelaat; `null` betekent alle. */
export function statusesFor(status: StatusFilter): readonly IssueStatus[] | null {
  if (status === "all") return null;
  if (status === "open") return OPEN_STATUSES;
  return [status];
}

export function pageRange(page: number): { from: number; to: number } {
  const from = (page - 1) * PAGE_SIZE;
  return { from, to: from + PAGE_SIZE - 1 };
}

/** De URL voor dezelfde lijst met een andere filterkeuze. Standaardwaarden blijven weg. */
export function filterHref(current: ListFilters, patch: Partial<ListFilters>): string {
  const next = { ...current, ...patch };
  const query = new URLSearchParams();
  if (next.status !== "open") query.set("status", next.status);
  if (next.priority !== null) query.set("priority", String(next.priority));
  if (next.label !== null) query.set("label", next.label);
  if (next.q !== "") query.set("q", next.q);
  if (next.mine) query.set("mine", "1");
  if (next.created) query.set("created", "1");
  if (next.assignee !== null) query.set("assignee", next.assignee);
  if (next.parent !== null) query.set("parent", String(next.parent));
  if (next.due) query.set("due", "1");
  if (next.page > 1) query.set("page", String(next.page));
  const text = query.toString();
  return text ? `/?${text}` : "/";
}
