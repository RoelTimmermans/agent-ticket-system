import { PRIORITY_LABEL, STATUS_LABEL, type IssueStatus } from "@/lib/issues/constants";

// Kleine SVG-pictogrammen in currentColor. Elk pictogram draagt zijn betekenis ook als
// tekst (role="img" met aria-label), want kleur of vorm alleen is geen informatie.

type IconProps = { size?: number; className?: string };

export function StatusIcon({ status, size = 16, className }: IconProps & { status: IssueStatus }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 16 16",
    role: "img" as const,
    "aria-label": STATUS_LABEL[status],
    className: `icon st-${status} ${className ?? ""}`.trim(),
  };
  switch (status) {
    case "backlog":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="2.2 2.2" />
        </svg>
      );
    case "todo":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      );
    case "in_progress":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M8 4a4 4 0 0 1 0 8z" fill="currentColor" />
        </svg>
      );
    case "waiting":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M6.4 5.6v4.8M9.6 5.6v4.8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case "merged":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M5 8h5.2M8.4 5.6 10.8 8l-2.4 2.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "done":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="7" fill="currentColor" />
          <path d="m5 8.2 2.2 2.2L11 6.2" fill="none" stroke="var(--on-status)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "canceled":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="m5.8 5.8 4.4 4.4m0-4.4-4.4 4.4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
  }
}

export function PriorityIcon({ priority, size = 16, className }: IconProps & { priority: number }) {
  const label = `Prioriteit: ${PRIORITY_LABEL[priority] ?? priority}`;
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 16 16",
    role: "img" as const,
    "aria-label": label,
    className: `icon pr-${priority} ${className ?? ""}`.trim(),
  };
  if (priority === 1) {
    return (
      <svg {...common}>
        <rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="currentColor" />
        <path d="M8 4.5v4.2M8 10.6v.9" fill="none" stroke="var(--on-urgent)" strokeWidth="1.7" strokeLinecap="round" />
      </svg>
    );
  }
  if (priority === 0) {
    return (
      <svg {...common}>
        <path d="M2.5 8h2.6M6.7 8h2.6M10.9 8h2.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  // 2 hoog = 3 balken, 3 gemiddeld = 2, 4 laag = 1; de rest als contour.
  const filled = priority === 2 ? 3 : priority === 3 ? 2 : 1;
  return (
    <svg {...common}>
      {[0, 1, 2].map((i) => (
        <rect
          key={i}
          x={2 + i * 4.3}
          y={10 - i * 3}
          width="3"
          height={4 + i * 3}
          rx="0.8"
          fill="currentColor"
          opacity={i < filled ? 1 : 0.28}
        />
      ))}
    </svg>
  );
}

export function Chevron({ className }: { className?: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" className={`icon ${className ?? ""}`.trim()}>
      <path d="m6 3.5 4.5 4.5L6 12.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const nav = { width: 18, height: 18, viewBox: "0 0 20 20", "aria-hidden": true as const, className: "icon" };

export function NavIcon({
  id,
}: {
  id: "issues" | "mine" | "followup" | "backlog" | "done" | "releases" | "settings" | "search" | "plus" | "menu" | "logout" | "close";
}) {
  const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  switch (id) {
    case "issues":
      return (
        <svg {...nav}>
          <path d="M3.5 5.5h13M3.5 10h13M3.5 14.5h8" {...stroke} />
        </svg>
      );
    case "mine":
      return (
        <svg {...nav}>
          <circle cx="10" cy="7" r="3" {...stroke} />
          <path d="M4 16.5c.8-3 3.2-4.5 6-4.5s5.2 1.5 6 4.5" {...stroke} />
        </svg>
      );
    case "followup":
      return (
        <svg {...nav}>
          <circle cx="10" cy="10" r="6.5" {...stroke} />
          <path d="M10 6.5V10l2.4 1.6" {...stroke} />
        </svg>
      );
    case "releases":
      return (
        <svg {...nav}>
          <path d="M10 3.5 16 6.8v6.4L10 16.5 4 13.2V6.8z" {...stroke} />
          <path d="M4.3 7 10 10.2 15.7 7M10 10.2v6" {...stroke} />
        </svg>
      );
    case "backlog":
      return (
        <svg {...nav}>
          <circle cx="10" cy="10" r="6.2" {...stroke} strokeDasharray="2.6 2.6" />
        </svg>
      );
    case "done":
      return (
        <svg {...nav}>
          <circle cx="10" cy="10" r="6.5" {...stroke} />
          <path d="m7.2 10.2 2 2 3.6-4" {...stroke} />
        </svg>
      );
    case "settings":
      return (
        <svg {...nav}>
          <path d="M4 6.5h8M15 6.5h1M4 13.5h1M8 13.5h8" {...stroke} />
          <circle cx="13.5" cy="6.5" r="1.7" {...stroke} />
          <circle cx="6.5" cy="13.5" r="1.7" {...stroke} />
        </svg>
      );
    case "search":
      return (
        <svg {...nav}>
          <circle cx="9" cy="9" r="5" {...stroke} />
          <path d="m13 13 3.5 3.5" {...stroke} />
        </svg>
      );
    case "plus":
      return (
        <svg {...nav}>
          <path d="M10 4.5v11M4.5 10h11" {...stroke} />
        </svg>
      );
    case "menu":
      return (
        <svg {...nav}>
          <path d="M3.5 6h13M3.5 10h13M3.5 14h13" {...stroke} />
        </svg>
      );
    case "logout":
      return (
        <svg {...nav}>
          <path d="M8 4.5H5.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1H8M12 7l3 3-3 3M15 10H8.5" {...stroke} />
        </svg>
      );
    case "close":
      return (
        <svg {...nav}>
          <path d="m5.5 5.5 9 9m0-9-9 9" {...stroke} />
        </svg>
      );
  }
}
