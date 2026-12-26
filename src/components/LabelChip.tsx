import type { LabelRef } from "@/lib/issues/queries";

/** Een label als kleine chip. De kleur van het label is alleen het bolletje; de tekst blijft leesbaar in elk thema. */
export function LabelChip({ label }: { label: LabelRef }) {
  return (
    <span className="chip">
      <span className="chip-dot" style={label.color ? { background: label.color } : undefined} aria-hidden="true" />
      {label.name}
    </span>
  );
}
