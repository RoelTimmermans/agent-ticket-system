"use client";

import { useRef, useState } from "react";
import type { IssueStatus } from "@/lib/issues/constants";
import { WAITING_ON_MAX } from "@/lib/issues/validation";
import { SubmitButton } from "./SubmitButton";

/**
 * De status op de detailpagina. Elke status slaat zichzelf op zodra je kiest, behalve Wacht:
 * die vraagt eerst waarop er gewacht wordt en wanneer er weer gekeken moet worden (beide
 * verplicht, zie issues_waiting_fields). Is het issue al wachtend, dan staan die twee velden
 * er ingevuld en kun je ze wijzigen. Zonder JavaScript staan de velden altijd en is er een knop.
 */
export function StatusControl({
  action,
  number,
  value,
  waitingOn,
  followUpOn,
  options,
}: {
  action: (formData: FormData) => Promise<void>;
  number: number;
  value: IssueStatus;
  waitingOn: string | null;
  followUpOn: string | null;
  options: { value: IssueStatus; label: string }[];
}) {
  const form = useRef<HTMLFormElement>(null);
  const [status, setStatus] = useState<IssueStatus>(value);

  const fields = (
    <div className="wait-fields">
      <label>
        Wacht op
        <input name="waiting_on" defaultValue={waitingOn ?? ""} required maxLength={WAITING_ON_MAX} placeholder="Supabase support" autoComplete="off" />
      </label>
      <label>
        Opvolgen op
        <input name="follow_up_on" type="date" defaultValue={followUpOn ?? ""} required />
      </label>
    </div>
  );

  return (
    <form action={action} ref={form} className="status-control inline-select">
      <input type="hidden" name="number" value={number} />
      <select
        name="status"
        value={status}
        aria-label="Status"
        onChange={(event) => {
          const next = event.target.value as IssueStatus;
          setStatus(next);
          // Wacht vraagt eerst de twee velden; elke andere status slaat meteen op.
          if (next !== "waiting") form.current?.requestSubmit();
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {status === "waiting" && (
        <>
          {fields}
          <SubmitButton className="btn btn-primary btn-small">Wacht opslaan</SubmitButton>
        </>
      )}
      <noscript>
        {status !== "waiting" && fields}
        <button type="submit" className="btn">
          Opslaan
        </button>
      </noscript>
    </form>
  );
}
