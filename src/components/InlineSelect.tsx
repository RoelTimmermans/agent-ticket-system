"use client";

import { useRef } from "react";

/**
 * Eén veld dat zichzelf opslaat zodra je kiest (prioriteit, eigenaar op de detailpagina, de
 * status van een release). Het is een gewoon formulier met een Server Action; zonder
 * JavaScript staat er een knop. `number` is het issue; een ander object (een release) geeft
 * zijn id mee via `idField`.
 */
export function InlineSelect({
  action,
  number,
  idField,
  name,
  value,
  label,
  options,
}: {
  action: (formData: FormData) => Promise<void>;
  number?: number;
  idField?: { name: string; value: string };
  name: string;
  value: string;
  label: string;
  options: { value: string; label: string }[];
}) {
  const form = useRef<HTMLFormElement>(null);
  return (
    <form action={action} ref={form} className="inline-select">
      {number !== undefined && <input type="hidden" name="number" value={number} />}
      {idField && <input type="hidden" name={idField.name} value={idField.value} />}
      <select name={name} defaultValue={value} aria-label={label} onChange={() => form.current?.requestSubmit()}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <noscript>
        <button type="submit" className="btn">
          Opslaan
        </button>
      </noscript>
    </form>
  );
}
