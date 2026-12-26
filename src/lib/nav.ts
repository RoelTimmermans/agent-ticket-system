import { filterHref, parseFilters } from "@/lib/issues/filters";

// De zijbalk. "Mijn issues" (aan mij toegewezen), "Opvolgen vandaag", "Backlog" en "Done" zijn
// gewone lijstfilters in de URL; "Releases" is een eigen pagina; de
// actieve regel wordt uit pad en query afgeleid, zodat er geen tweede bron van waarheid is.

export type NavId = "issues" | "mine" | "followup" | "backlog" | "done" | "releases" | "settings";

export interface NavItem {
  id: NavId;
  label: string;
  href: string;
}

const base = parseFilters({});

export const NAV_ITEMS: readonly NavItem[] = [
  { id: "issues", label: "Issues", href: "/" },
  { id: "mine", label: "Mijn issues", href: filterHref(base, { mine: true }) },
  { id: "followup", label: "Opvolgen vandaag", href: filterHref(base, { due: true }) },
  { id: "backlog", label: "Backlog", href: filterHref(base, { status: "backlog" }) },
  { id: "done", label: "Done", href: filterHref(base, { status: "done" }) },
  { id: "releases", label: "Releases", href: "/releases" },
  { id: "settings", label: "Instellingen", href: "/instellingen" },
];

type Params = Record<string, string | string[] | undefined>;

/** Welke regel van de zijbalk hoort bij deze pagina; `null` als geen (bijv. een los issue krijgt "issues"). */
export function activeNav(pathname: string, params: Params): NavId | null {
  if (pathname.startsWith("/instellingen")) return "settings";
  if (pathname.startsWith("/releases")) return "releases";
  if (pathname.startsWith("/issues")) return "issues";
  if (pathname !== "/") return null;

  const filters = parseFilters(params);
  // Alleen een zuivere weergave telt: met een extra filter of zoekterm is het "Issues".
  const clean =
    filters.q === "" &&
    filters.priority === null &&
    filters.label === null &&
    !filters.created &&
    filters.assignee === null &&
    filters.parent === null;
  const plain = clean && !filters.mine && !filters.due;
  if (clean && filters.mine && !filters.due && filters.status === "open") return "mine";
  if (clean && filters.due && !filters.mine && filters.status === "open") return "followup";
  if (plain && filters.status === "backlog") return "backlog";
  if (plain && filters.status === "done") return "done";
  return "issues";
}
