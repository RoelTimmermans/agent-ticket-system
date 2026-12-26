"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { filterHref, isFiltered, parseFilters, UNASSIGNED, type ListFilters, type StatusFilter } from "@/lib/issues/filters";
import { PRIORITIES, PRIORITY_LABEL, STATUS_LABEL, STATUSES } from "@/lib/issues/constants";
import { formatIssueId } from "@/lib/issue-id";
import type { LabelRef, MemberRef } from "@/lib/issues/queries";

/**
 * Filters op status, prioriteit, label, eigenaar en hoofdticket (parent), plus "door mij
 * aangemaakt". De keuze staat meteen in de URL (te delen, terug te vinden); `filterHref` is de
 * enige plek die die URL bouwt. Zonder JavaScript werkt het als GET-formulier met een
 * Filter-knop. "Mijn issues" (aan mij toegewezen) en "Opvolgen vandaag" staan in de zijbalk
 * en blijven als verborgen veld meegaan.
 */
export function FilterBar({ filters, labels, members }: { filters: ListFilters; labels: LabelRef[]; members: MemberRef[] }) {
  const router = useRouter();
  const go = (patch: Partial<ListFilters>) => router.push(filterHref(filters, { ...patch, page: 1 }));
  const dirty = isFiltered(filters);

  return (
    <form action="/" method="get" className="filterbar" aria-label="Filters">
      {filters.mine && <input type="hidden" name="mine" value="1" />}
      {filters.due && <input type="hidden" name="due" value="1" />}
      {filters.q !== "" && <input type="hidden" name="q" value={filters.q} />}
      <label>
        <span>Status</span>
        <select
          name="status"
          value={filters.status}
          onChange={(event) => go({ status: event.target.value as StatusFilter })}
        >
          <option value="open">Open</option>
          <option value="all">Alle</option>
          {STATUSES.map((status) => (
            <option key={status} value={status}>
              {STATUS_LABEL[status]}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Prioriteit</span>
        <select
          name="priority"
          value={filters.priority === null ? "" : String(filters.priority)}
          onChange={(event) => go({ priority: event.target.value === "" ? null : Number(event.target.value) })}
        >
          <option value="">Alle</option>
          {PRIORITIES.map((priority) => (
            <option key={priority} value={priority}>
              {PRIORITY_LABEL[priority]}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Label</span>
        <select
          name="label"
          value={filters.label ?? ""}
          onChange={(event) => go({ label: event.target.value === "" ? null : event.target.value })}
        >
          <option value="">Alle</option>
          {labels.map((label) => (
            <option key={label.id} value={label.id}>
              {label.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Eigenaar</span>
        <select
          name="assignee"
          value={filters.assignee ?? ""}
          onChange={(event) => go({ assignee: event.target.value === "" ? null : event.target.value })}
        >
          <option value="">Iedereen</option>
          <option value={UNASSIGNED}>Niemand</option>
          {members.map((member) => (
            <option key={member.user_id} value={member.user_id}>
              {member.display_name}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Hoofdticket</span>
        <input
          name="parent"
          defaultValue={filters.parent === null ? "" : formatIssueId(filters.parent)}
          key={filters.parent ?? "geen"}
          placeholder="TKT-12"
          size={8}
          maxLength={20}
          autoComplete="off"
          spellCheck={false}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            go({ parent: parseParentInput(event.currentTarget.value) });
          }}
          onBlur={(event) => {
            const parent = parseParentInput(event.currentTarget.value);
            if (parent !== filters.parent) go({ parent });
          }}
        />
      </label>
      <label className="choice filter-check">
        <input type="checkbox" name="created" value="1" checked={filters.created} onChange={(event) => go({ created: event.target.checked })} />
        <span>Door mij aangemaakt</span>
      </label>
      <noscript>
        <button type="submit" className="btn">
          Filter
        </button>
      </noscript>
      {dirty && (
        <Link href="/" className="btn btn-quiet">
          Wis filters
        </Link>
      )}
    </form>
  );
}

/** Het veld "Hoofdticket": leeg of een ongeldig nummer is geen filter. */
function parseParentInput(raw: string): number | null {
  return parseFilters({ parent: raw }).parent;
}
