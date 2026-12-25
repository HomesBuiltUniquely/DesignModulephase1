/** Sidebar icons for Finance / Operations module links (stroke matches brand primary). */

const strokeProps = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  className: "h-5.5 w-5.5",
  "aria-hidden": true,
};

export function ModuleNavIcon({ href }: { href: string }) {
  switch (href) {
    case "/finance":
      return (
        <svg {...strokeProps}>
          <path d="M12 3v18" />
          <path d="M17 7H9.5a3 3 0 0 0 0 6H14a3 3 0 0 1 0 6H7" />
        </svg>
      );
    case "/finance/refunds":
      return (
        <svg {...strokeProps}>
          <path d="M3 10h10a4 4 0 0 1 0 8H7" />
          <path d="M7 14 3 10 7 6" />
        </svg>
      );
    case "/finance/sales-closure":
      return (
        <svg {...strokeProps}>
          <path d="M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" />
          <path d="M16 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" />
          <path d="M3 19a5 5 0 0 1 10 0" />
          <path d="M14 19a4 4 0 0 1 7 0" />
        </svg>
      );
    case "/finance/40":
      return (
        <svg {...strokeProps}>
          <rect x="4" y="4" width="16" height="16" rx="3" />
          <path d="M8 12h8" />
          <path d="M12 8v8" />
          <path d="M8.5 8.5h.01M15.5 15.5h.01" />
        </svg>
      );
    case "/mmt-manager/d1-requests":
      return (
        <svg {...strokeProps}>
          <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" />
          <rect x="9" y="3" width="6" height="4" rx="1" />
          <path d="M9 12h6M9 16h4" />
        </svg>
      );
    case "/mmt":
      return (
        <svg {...strokeProps}>
          <path d="M12 16V4m0 0 4 4m-4-4-4 4" />
          <path d="M4 17v1a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1" />
          <path d="M8 11h8" />
        </svg>
      );
    case "/d2-uploads":
      return (
        <svg {...strokeProps}>
          <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
          <path d="M7 11l5-5 5 5" />
          <path d="M12 6v10" />
          <path d="M8 21h8" />
        </svg>
      );
    case "/project-managers":
      return (
        <svg {...strokeProps}>
          <path d="M16 11a4 4 0 1 0-8 0" />
          <path d="M12 14c-4 0-6 2-6 4v1h12v-1c0-2-2-4-6-4Z" />
          <path d="M19 8v6M22 11h-6" />
        </svg>
      );
    case "/tdm/register":
    case "/dqc-manager/register":
    case "/mmt-manager/register":
      return (
        <svg {...strokeProps}>
          <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z" />
          <path d="M5 20a7 7 0 0 1 14 0" />
          <path d="M19 8v6M22 11h-6" />
        </svg>
      );
    case "/admin/manage-users":
      return (
        <svg {...strokeProps}>
          <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z" />
          <path d="M4 20a8 8 0 0 1 16 0" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      );
    case "/admin/create-tdm":
      return (
        <svg {...strokeProps}>
          <path d="M12 5v14M5 12h14" />
          <circle cx="12" cy="12" r="9" />
        </svg>
      );
    default:
      return (
        <svg {...strokeProps}>
          <path d="M9 12h6M9 16h6M7 4h10a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" />
        </svg>
      );
  }
}