/** De eigenaar als cirkeltje met een beginletter in de lijst; een leeg gestippeld cirkeltje als er niemand is. */
export function Assignee({ name }: { name: string | null }) {
  if (name === null) {
    return <span className="r-assignee r-assignee-none" role="img" aria-label="Niemand toegewezen" title="Niemand toegewezen" />;
  }
  return (
    <span className="r-assignee" role="img" aria-label={`Eigenaar: ${name}`} title={name}>
      {(name.trim().charAt(0) || "?").toUpperCase()}
    </span>
  );
}
