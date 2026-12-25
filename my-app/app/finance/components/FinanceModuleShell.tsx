"use client";

import Link from "next/link";
import "./finance-ui.css";

type ShellProps = {
  children: React.ReactNode;
  /** Override default layout max width (see --finance-layout-max in finance-ui.css) */
  maxWidthClass?: string;
};

export function FinanceModuleShell({ children, maxWidthClass }: ShellProps) {
  return (
    <div className="finance-module">
      <div className={`finance-module-inner${maxWidthClass ? ` ${maxWidthClass}` : ""}`}>
        <div className="finance-card">{children}</div>
      </div>
    </div>
  );
}

export function FinanceAccessDenied({ title }: { title: string }) {
  return (
    <FinanceModuleShell>
      <h1 className="finance-title">{title}</h1>
      <p className="finance-lead">You don&apos;t have access to this page.</p>
    </FinanceModuleShell>
  );
}

/** Same evening card shell as Finance (Operations workflow routes) */
export const OperationsModuleShell = FinanceModuleShell;
export const OperationsAccessDenied = FinanceAccessDenied;

export type FinanceQuickNavItem = {
  href: string;
  label: string;
  variant?: "outline" | "primary";
};

type HeaderProps = {
  title: string;
  description?: string;
  onRefresh: () => void;
  loading?: boolean;
  quickNav?: FinanceQuickNavItem[];
};

export function FinancePageHeader({
  title,
  description,
  onRefresh,
  loading = false,
  quickNav,
}: HeaderProps) {
  return (
    <div className="finance-header">
      <div className="finance-header-copy">
        <h1 className="finance-title">{title}</h1>
        {description ? <p className="finance-lead">{description}</p> : null}
      </div>
      {quickNav && quickNav.length > 0 ? (
        <div className="finance-header-actions">
          {quickNav.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={`finance-btn ${
                item.variant === "primary" ? "finance-btn-primary" : "finance-btn-outline"
              }`}
            >
              {item.label}
            </Link>
          ))}
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="finance-btn finance-btn-outline"
          >
            {loading ? "Loading…" : "Refresh"}
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="finance-btn finance-btn-outline shrink-0"
        >
          {loading ? "Loading…" : "Refresh"}
        </button>
      )}
    </div>
  );
}

/** Cross-links for 10% / 40% / Sales Closure / Refunds queues (Evening reference header). */
export const FINANCE_QUEUE_QUICK_NAV: FinanceQuickNavItem[] = [
  { href: "/finance/sales-closure", label: "Sales Closure", variant: "outline" },
  { href: "/finance/refunds", label: "Refunds", variant: "primary" },
  { href: "/finance/40", label: "40% Payment", variant: "outline" },
];

export function financeQueueTabClass(
  active: boolean,
  variant: "pending" | "history" | "easebuzz",
): string {
  if (!active) return "finance-queue-tab";
  if (variant === "pending") return "finance-queue-tab finance-queue-tab-pending";
  if (variant === "easebuzz") return "finance-queue-tab finance-queue-tab-easebuzz";
  return "finance-queue-tab finance-queue-tab-history";
}