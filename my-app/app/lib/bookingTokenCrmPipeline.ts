import {
  type BookingDateFilter,
  type DateFilterableDeal,
  type DealsFilter,
  type ListingTab,
  type TeamRosterUser,
  bookingDateFilterApiParams,
  dealsFilterApiParams,
  filterDealsByDateFilter,
  normalizeBookingDateMode,
} from "./bookingTokenFilters";

export type DealsFilterState = DealsFilter & {
  teamAssigneeScopes: string[];
  salesManagerName: string;
  salesExecutiveName: string;
};

export const EMPTY_DEALS_FILTER_STATE: DealsFilterState = {
  salesManagerId: null,
  salesExecutiveId: null,
  pendingCancellationsOnly: false,
  bufferDealsOnly: false,
  teamAssigneeScopes: [],
  salesManagerName: "",
  salesExecutiveName: "",
};

export type BookingTokenDealRow = DateFilterableDeal & {
  id: string;
  listingType?: string;
  bookingStatus?: string;
  assignee?: string;
  assign?: string;
  dealValue?: number;
  dealValueAmount?: number;
  tokenAmount?: number;
  bookingAmount?: number;
  quoteAmount?: number;
  tokenStatus?: string;
  paymentKind?: string;
  totalAmountReceived?: number;
  preBookingAmount?: number;
  bufferApplied?: boolean;
  bookingApprovalMode?: string;
  cancellationApprovalStatus?: string;
  [key: string]: unknown;
};

const BULK_FETCH_SIZE = 500;
export const CRM_TABLE_PAGE_SIZE = 10;

export function listingTypeQueryForTab(tab: ListingTab): string | undefined {
  return tab === "all" ? undefined : tab;
}

export function isCancelledBookingStatus(status: unknown): boolean {
  const s = String(status ?? "")
    .trim()
    .toLowerCase();
  return s === "cancelled" || s === "canceled" || s === "pending_cancellation";
}

/** CRM `resolveListingType` — table tabs use this, not raw `listingType` alone. */
export function resolveListingType(deal: BookingTokenDealRow): ListingTab | "cancel" {
  const lt = String(deal.listingType ?? "")
    .trim()
    .toLowerCase();
  const bookingSt = String(deal.bookingStatus ?? "")
    .trim()
    .toLowerCase();
  if (lt === "cancel" || isCancelledBookingStatus(deal.bookingStatus)) return "cancel";
  if (bookingSt === "confirmed") return "booking";
  return "token";
}

export function filterDealsByTab<T extends BookingTokenDealRow>(rows: T[], tab: ListingTab): T[] {
  return rows.filter((deal) => {
    const resolved = resolveListingType(deal);
    switch (tab) {
      case "all":
        return resolved !== "cancel";
      case "booking":
        return resolved === "booking";
      case "token":
        return resolved === "token";
      case "cancel":
        return resolved === "cancel";
      default:
        return true;
    }
  });
}

/** CRM `filterDealsForKpi` (`I`) — uses resolved type like `bookingTokenDealToDealRow`. */
export function filterDealsForKpi<T extends BookingTokenDealRow>(rows: T[], tab: ListingTab): T[] {
  return rows.filter((deal) => {
    const resolved = resolveListingType(deal);
    switch (tab) {
      case "all":
        return resolved !== "cancel";
      case "booking":
        return resolved === "booking";
      case "token":
        return resolved === "token";
      case "cancel":
        return resolved === "cancel";
      default:
        return true;
    }
  });
}

function pickAmount(...values: unknown[]): number {
  for (const v of values) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

/** CRM `resolveBookingTokenProjectAmount` / `P()` */
export function resolveProjectAmount(deal: BookingTokenDealRow): number {
  const lt = resolveListingType(deal);
  const fallback = pickAmount(deal.dealValueAmount, deal.dealValue, deal.quoteAmount);
  if (lt === "booking") return pickAmount(deal.bookingAmount, fallback);
  if (lt === "token") return pickAmount(deal.tokenAmount, fallback);
  return pickAmount(deal.bookingAmount, deal.tokenAmount, fallback);
}

function assigneeScopeForExecutive(executive: TeamRosterUser & { assigneeAliases?: string[] }): string[] {
  if (Array.isArray(executive.assigneeAliases) && executive.assigneeAliases.length) {
    return executive.assigneeAliases.map((a) => String(a).trim()).filter(Boolean);
  }
  const name = executive.name.trim();
  if (!name) return [];
  const lower = name.toLowerCase();
  const parts = lower.split(/\s+/).filter(Boolean);
  const set = new Set<string>([lower, name]);
  if (parts[0]) set.add(parts[0]);
  if (parts.length > 1) set.add(parts[parts.length - 1]);
  return [...set];
}

export function normalizeDealsFilterOnApply(
  draft: DealsFilter,
  roster: { managers: TeamRosterUser[]; executives: TeamRosterUser[] } | null,
): DealsFilterState {
  if (!roster) {
    return {
      ...draft,
      teamAssigneeScopes: [],
      salesManagerName: "",
      salesExecutiveName: "",
    };
  }

  const executive = draft.salesExecutiveId
    ? roster.executives.find((e) => e.id === draft.salesExecutiveId) ?? null
    : null;
  const manager =
    draft.salesManagerId != null
      ? roster.managers.find((m) => m.id === draft.salesManagerId) ?? null
      : null;

  let teamAssigneeScopes: string[] = [];
  let salesExecutiveName = "";
  if (executive) {
    teamAssigneeScopes = assigneeScopeForExecutive(executive);
    salesExecutiveName = executive.name;
  }

  return {
    salesManagerId: draft.salesManagerId,
    salesExecutiveId: draft.salesExecutiveId,
    pendingCancellationsOnly: draft.pendingCancellationsOnly,
    bufferDealsOnly: draft.bufferDealsOnly,
    teamAssigneeScopes,
    salesManagerName: manager?.name ?? "",
    salesExecutiveName,
  };
}

export function dealsFilterToApiParams(filter: DealsFilterState): Record<string, string> {
  const params: Record<string, string> = {};
  if (filter.salesExecutiveName.trim()) {
    params.assignee = filter.salesExecutiveName.trim();
  } else if (filter.salesManagerId != null && filter.salesManagerId > 0) {
    params.salesManagerId = String(filter.salesManagerId);
  }
  if (filter.pendingCancellationsOnly) params.cancellationStatus = "PENDING";
  return params;
}

function assigneeMatchesScope(assignRaw: unknown, scopes: string[]): boolean {
  const scopesNorm = scopes.map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!scopesNorm.length) return true;
  const assign = String(assignRaw ?? "")
    .trim()
    .toLowerCase();
  if (!assign || assign === "—") return false;
  if (scopesNorm.includes(assign)) return true;
  for (const scope of scopesNorm) {
    if (assign.includes(scope) || scope.includes(assign)) return true;
  }
  return false;
}

/** CRM `j()` — team assignee scopes + 9.9% buffer (client-only). */
export function applyDealsTeamAndBufferFilters<T extends BookingTokenDealRow>(
  rows: T[],
  filter: DealsFilterState,
): T[] {
  let out = rows;
  if (filter.teamAssigneeScopes.length > 0) {
    out = out.filter((row) =>
      assigneeMatchesScope(row.assignee ?? row.assign, filter.teamAssigneeScopes),
    );
  }
  if (filter.bufferDealsOnly) {
    out = out.filter(
      (row) => row.bufferApplied || String(row.bookingApprovalMode ?? "") === "BUFFER_9_9",
    );
  }
  return out;
}

/** CRM `N` then `S` on Hub deals. */
export function applyDateAndTabFilters<T extends BookingTokenDealRow>(
  rows: T[],
  dateFilter: BookingDateFilter,
  tab: ListingTab,
): T[] {
  return filterDealsByTab(filterDealsByDateFilter(rows, dateFilter), tab);
}

/** CRM bulk table path (`A` + `j`) when buffer or orphan team scopes. */
export function needsBulkTableFetch(
  filter: DealsFilterState,
  apiParams: Record<string, string>,
): boolean {
  return (
    filter.bufferDealsOnly ||
    (filter.teamAssigneeScopes.length > 0 && !apiParams.assignee && apiParams.salesManagerId == null)
  );
}

export type KpiMetrics = {
  totalBookingValue: number;
  bookedCount: number;
  tokenValue: number;
  tokenCount: number;
  pendingTokens: number;
  grossValue: number;
  dealCount: number;
};

/** CRM KPI cards (`C`) for non-cancel tabs. */
export function computeKpiMetrics(rows: BookingTokenDealRow[], tab: ListingTab): KpiMetrics {
  const scoped = filterDealsForKpi(rows, tab);

  if (tab === "cancel") {
    const cancelledValue = scoped.reduce((s, d) => s + pickAmount(d.dealValueAmount, d.dealValue), 0);
    return {
      totalBookingValue: 0,
      bookedCount: 0,
      tokenValue: 0,
      tokenCount: scoped.length,
      pendingTokens: scoped.filter(
        (d) => String(d.bookingStatus ?? "").toLowerCase() !== "confirmed",
      ).length,
      grossValue: cancelledValue,
      dealCount: scoped.length,
    };
  }

  const nonCancel = scoped.filter((d) => resolveListingType(d) !== "cancel");
  const bookingRows = nonCancel.filter((d) => resolveListingType(d) === "booking");
  const tokenRows = nonCancel.filter((d) => resolveListingType(d) === "token");

  const totalBookingValue = bookingRows.reduce((s, d) => s + resolveProjectAmount(d), 0);
  const tokenValue = tokenRows.reduce((s, d) => s + resolveProjectAmount(d), 0);
  const grossValue = totalBookingValue + tokenValue;

  return {
    totalBookingValue,
    bookedCount: bookingRows.length,
    tokenValue,
    tokenCount: tokenRows.length,
    pendingTokens: tokenRows.length,
    grossValue,
    dealCount: bookingRows.length + tokenRows.length,
  };
}

export function buildDealsQueryParams(input: {
  page: number;
  size: number;
  tab: ListingTab;
  search?: string;
  dateFilter: BookingDateFilter;
  dealsFilter: DealsFilterState;
}): URLSearchParams {
  const params = new URLSearchParams({
    page: String(input.page),
    size: String(input.size),
  });
  const listing = listingTypeQueryForTab(input.tab);
  if (listing) params.set("listingType", listing);
  if (input.search?.trim()) params.set("search", input.search.trim());
  for (const [k, v] of Object.entries(bookingDateFilterApiParams(input.dateFilter))) {
    params.set(k, v);
  }
  for (const [k, v] of Object.entries(dealsFilterToApiParams(input.dealsFilter))) {
    params.set(k, v);
  }
  return params;
}

export type ListingTabCounts = Record<ListingTab, number>;

/** Tab badge counts (CRM TOKEN 7 | BOOKING 10 | ALL 17) after date/deals filters, before tab. */
export function computeListingTabCounts(rows: BookingTokenDealRow[]): ListingTabCounts {
  const counts: ListingTabCounts = { all: 0, token: 0, booking: 0, cancel: 0 };
  for (const deal of rows) {
    const resolved = resolveListingType(deal);
    if (resolved === "cancel") counts.cancel += 1;
    else counts.all += 1;
    counts[resolved] += 1;
  }
  return counts;
}

export { BULK_FETCH_SIZE, filterDealsByDateFilter };