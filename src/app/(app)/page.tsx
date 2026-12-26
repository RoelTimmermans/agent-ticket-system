import Link from "next/link";
import { Chevron, PriorityIcon, StatusIcon } from "@/components/icons";
import { Assignee } from "@/components/Assignee";
import { FilterBar } from "@/components/FilterBar";
import { LabelChip } from "@/components/LabelChip";
import { requireMember } from "@/lib/auth/session";
import { filterHref, isFiltered, PAGE_SIZE, parseFilters, type ListFilters } from "@/lib/issues/filters";
import { SEARCH_CAP, listIssues, listLabels, listMembers, type ListedIssue } from "@/lib/issues/queries";
import { STATUS_LABEL, type IssueStatus } from "@/lib/issues/constants";
import { isOverdue, todayInAmsterdam, formatDay } from "@/lib/issues/dates";
import { formatDate } from "@/lib/issues/format";
import { formatIssueId } from "@/lib/issue-id";

export const metadata = { title: "Issues · ticket-system" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function heading(filters: ListFilters): string {
  if (filters.q !== "") return "Zoeken";
  if (filters.parent !== null) return `Sub-tickets van ${formatIssueId(filters.parent)}`;
  if (filters.due) return "Opvolgen";
  if (filters.mine) return "Mijn issues";
  if (filters.created) return "Door mij aangemaakt";
  if (filters.status === "backlog") return "Backlog";
  if (filters.status === "done") return "Done";
  return "Issues";
}

/** Groepen in de volgorde waarin de rijen binnenkomen; de query sorteert op status. */
function groupByStatus(issues: ListedIssue[]): { status: IssueStatus; issues: ListedIssue[] }[] {
  const groups: { status: IssueStatus; issues: ListedIssue[] }[] = [];
  for (const issue of issues) {
    const last = groups.at(-1);
    if (last?.status === issue.status) last.issues.push(issue);
    else groups.push({ status: issue.status, issues: [issue] });
  }
  return groups;
}

export default async function IssuesPage({ searchParams }: { searchParams: SearchParams }) {
  const { supabase, userId } = await requireMember();
  const filters = parseFilters(await searchParams);
  const today = todayInAmsterdam();
  const [labels, members, { issues, total, truncated }] = await Promise.all([
    listLabels(supabase),
    listMembers(supabase),
    listIssues(supabase, filters, userId, today),
  ]);
  const memberName = new Map(members.map((m) => [m.user_id, m.display_name]));

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const groups = groupByStatus(issues);
  const filtered = isFiltered(filters);

  return (
    <>
      <div className="page-head">
        <h1>{heading(filters)}</h1>
        <p className="muted" aria-live="polite">
          {total} {total === 1 ? "issue" : "issues"}
          {filters.q !== "" && <> voor “{filters.q}”</>}
          {pages > 1 && ` · pagina ${filters.page} van ${pages}`}
        </p>
      </div>

      <FilterBar filters={filters} labels={labels} members={members} />

      {truncated && (
        <p className="notice" role="status">
          Meer dan {SEARCH_CAP} treffers; dit zijn de recentste {SEARCH_CAP}. Zoek preciezer om de rest te zien.
        </p>
      )}

      {issues.length === 0 ? (
        <section className="empty">
          {filtered ? (
            <>
              <h2>Geen issues gevonden</h2>
              <p className="muted">
                Er is niets dat bij {filters.q !== "" ? "deze zoekopdracht en " : ""}deze filters past.
                {filters.page > 1 && " Deze pagina ligt voorbij het einde van de lijst."}
              </p>
              <Link href={filters.page > 1 ? filterHref(filters, { page: 1 }) : "/"} className="btn">
                {filters.page > 1 ? "Naar de eerste pagina" : "Wis filters"}
              </Link>
            </>
          ) : (
            <>
              <h2>Nog geen open issues</h2>
              <p className="muted">Maak het eerste issue aan, of kijk bij Done.</p>
              <Link href="/issues/new" className="btn btn-primary">
                Nieuw issue
              </Link>
            </>
          )}
        </section>
      ) : (
        <div className="groups">
          {groups.map((group) => (
            <details key={group.status} className="group" open>
              <summary>
                <Chevron className="group-chevron" />
                <StatusIcon status={group.status} />
                <span className="group-name">{STATUS_LABEL[group.status]}</span>
                {/* Over meerdere pagina's is een telling per pagina misleidend; dan blijft hij weg. */}
                {pages === 1 && <span className="count">{group.issues.length}</span>}
              </summary>
              <ul className="issues">
                {group.issues.map((issue) => (
                  <li key={issue.number}>
                    <Link href={`/issues/${issue.number}`} className="issue-row">
                      <PriorityIcon priority={issue.priority} className="r-priority" />
                      <span className="r-id num" translate="no">{formatIssueId(issue.number)}</span>
                      <StatusIcon status={issue.status} className="r-status" />
                      <span className="r-title">{issue.title}</span>
                      {/* Altijd aanwezig: de kolommen van de rij zijn positioneel. */}
                      <span className="r-labels">
                        {issue.status === "waiting" && issue.follow_up_on && (
                          <span className={isOverdue(issue.follow_up_on, today) ? "wait-note overdue" : "wait-note"}>
                            wacht op {issue.waiting_on} · opvolgen {formatDay(issue.follow_up_on)}
                          </span>
                        )}
                        {issue.labels.map((label) => (
                          <LabelChip key={label.id} label={label} />
                        ))}
                      </span>
                      <Assignee name={issue.assignee_id ? (memberName.get(issue.assignee_id) ?? null) : null} />
                      <time className="r-updated num" dateTime={issue.updated_at}>
                        {formatDate(issue.updated_at)}
                      </time>
                    </Link>
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </div>
      )}

      {pages > 1 && (
        <nav className="pager" aria-label="Paginering">
          {filters.page > 1 ? (
            <Link href={filterHref(filters, { page: filters.page - 1 })} className="btn">
              ← Vorige
            </Link>
          ) : (
            <span />
          )}
          {filters.page < pages && (
            <Link href={filterHref(filters, { page: filters.page + 1 })} className="btn">
              Volgende →
            </Link>
          )}
        </nav>
      )}
    </>
  );
}
