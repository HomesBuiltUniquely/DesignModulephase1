export type DesignErpNavLink = { href: string; label: string };

export type DesignSidebarMode = "design" | "finance" | "operations_workflow";

/** Role-based Finance module links (admin + finance only). */
export function getFinanceNavLinks(role: string): DesignErpNavLink[] {
  const normalized = role.toLowerCase();
  if (normalized !== "finance" && normalized !== "admin") return [];
  return [
    { href: "/finance", label: "10% Payment" },
    { href: "/finance/refunds", label: "Refunds" },
    { href: "/finance/sales-closure", label: "Sales Closure" },
    { href: "/finance/40", label: "40% Payment" },
  ];
}

/** Queue/workflow Operations links — app switcher + module sidebar. */
export function getOperationsWorkflowLinks(role: string): DesignErpNavLink[] {
  const normalized = role.toLowerCase();
  return [
    ...(normalized === "mmt_manager" || normalized === "admin"
      ? [{ href: "/mmt-manager/d1-requests", label: "D1 Requests" }]
      : []),
    ...(normalized === "mmt_manager" || normalized === "mmt_executive"
      ? [{ href: "/mmt", label: "D1 Uploads" }]
      : []),
    ...(normalized === "senior_project_manager" ||
    normalized === "project_manager" ||
    normalized === "admin" ||
    normalized === "operation_manager"
      ? [{ href: "/d2-uploads", label: "D2 Uploads" }]
      : []),
    ...(normalized === "operation_manager"
      ? [
          { href: "/mmt", label: "D1 Uploads" },
          { href: "/project-managers", label: "Project Managers" },
        ]
      : []),
  ];
}

/** Registration Operations links — main Design sidebar only (not app switcher). */
export function getOperationsRegistrationLinks(role: string): DesignErpNavLink[] {
  const normalized = role.toLowerCase();
  return [
    ...(normalized === "territorial_design_manager" || normalized === "deputy_general_manager"
      ? [{ href: "/tdm/register", label: "Register DM / Designer" }]
      : []),
    ...(normalized === "territorial_design_manager"
      ? [{ href: "/admin/manage-users", label: "Manage Design Roles" }]
      : []),
    ...(normalized === "deputy_general_manager"
      ? [{ href: "/admin/create-tdm", label: "Create TDM" }]
      : []),
    ...(normalized === "dqc_manager"
      ? [{ href: "/dqc-manager/register", label: "Register DQE" }]
      : []),
    ...(normalized === "mmt_manager"
      ? [{ href: "/mmt-manager/register", label: "Register MMT Executive" }]
      : []),
  ];
}

/** @deprecated Prefer getOperationsWorkflowLinks + getOperationsRegistrationLinks */
export function getOperationsNavLinks(role: string): DesignErpNavLink[] {
  return [...getOperationsRegistrationLinks(role), ...getOperationsWorkflowLinks(role)];
}

export function getFinanceDefaultHref(): string {
  return "/finance";
}

const OPS_DEFAULT_PREFERENCE = [
  "/mmt-manager/d1-requests",
  "/mmt",
  "/d2-uploads",
] as const;

export function getOperationsWorkflowDefaultHref(links: DesignErpNavLink[]): string {
  if (links.length === 0) return "/";
  for (const preferred of OPS_DEFAULT_PREFERENCE) {
    if (links.some((item) => item.href === preferred)) return preferred;
  }
  return links[0].href;
}

export function pathMatchesNavLink(pathname: string, href: string): boolean {
  const path = pathname.replace(/\/$/, "") || "/";
  const link = href.replace(/\/$/, "") || "/";
  if (path === link) return true;
  // `/finance` is the 10% queue route only — not a parent of `/finance/refunds`, etc.
  if (link === "/finance") return false;
  if (!link.endsWith("/") && path.startsWith(`${link}/`)) return true;
  return false;
}

export function isFinanceModulePath(pathname: string): boolean {
  return pathname === "/finance" || pathname.startsWith("/finance/");
}

export function isOperationsWorkflowPath(pathname: string, workflowLinks: DesignErpNavLink[]): boolean {
  return workflowLinks.some((item) => pathMatchesNavLink(pathname, item.href));
}

export function resolveSidebarMode(
  pathname: string,
  financeLinks: DesignErpNavLink[],
  workflowLinks: DesignErpNavLink[],
): DesignSidebarMode {
  if (financeLinks.length > 0 && isFinanceModulePath(pathname)) return "finance";
  if (workflowLinks.length > 0 && isOperationsWorkflowPath(pathname, workflowLinks)) {
    return "operations_workflow";
  }
  return "design";
}

/** Resolve operations workflow page title for header breadcrumbs. */
export function resolveOperationsHeaderPage(
  pathname: string,
  workflowLinks: DesignErpNavLink[],
): string | null {
  const match = workflowLinks.find((item) => pathMatchesNavLink(pathname, item.href));
  return match?.label ?? null;
}