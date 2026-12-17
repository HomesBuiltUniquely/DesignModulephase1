"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../auth/AuthContext";
import { buildAuthHeaders, getApiBase } from "../lib/apiBase";
import {
  BOOKING_DATE_MODE_OPTIONS,
  BOOKING_DATE_PRESETS,
  DEFAULT_BOOKING_DATE_FILTER,
  type BookingDateFilter,
  type DealsFilter,
  type ListingTab,
  type TeamRosterUser,
  dateFilterSummary,
  dealsFilterActive,
  filterDealsByDateFilter,
  isBookingDateFilterApplied,
} from "../lib/bookingTokenFilters";
import {
  BULK_FETCH_SIZE,
  CRM_TABLE_PAGE_SIZE,
  EMPTY_DEALS_FILTER_STATE,
  type BookingTokenDealRow,
  type DealsFilterState,
  type ListingTabCounts,
  applyDateAndTabFilters,
  applyDealsTeamAndBufferFilters,
  buildDealsQueryParams,
  computeKpiMetrics,
  computeListingTabCounts,
  dealsFilterToApiParams,
  needsBulkTableFetch,
  normalizeDealsFilterOnApply,
} from "../lib/bookingTokenCrmPipeline";
import {
  customerDealBadge,
  financeReviewBadgeClass,
  financeReviewLabel,
  listingTabLabel,
  normalizeCrmBookingStatus,
  normalizeCrmTokenStatus,
  normalizeFinanceReviewStatus,
  shouldShowFinanceReview,
} from "../lib/bookingTokenDisplayLabels";

export function canShowBookingTokenNav(role: string | null | undefined) {
  const normalized = (role || "").toLowerCase();
  return normalized === "admin" || normalized === "territorial_design_manager";
}

type BookingTokenDeal = BookingTokenDealRow & {
  leadIdentifier?: string;
  customerName?: string;
  customerPhone?: string;
  designerName?: string;
  totalAmountReceived?: number;
  tenPercentAmount?: number;
  remainingAmount?: number;
  tokenStatus?: string;
  financeReviewStatus?: string;
  paymentKind?: string;
  fromBookingDone?: boolean;
};

type DealsResponse = {
  page?: number;
  size?: number;
  totalElements?: number;
  totalPages?: number;
  deals?: BookingTokenDeal[];
};

function dealsFilterSummaryFromState(filter: DealsFilterState): string {
  const parts: string[] = [];
  if (filter.salesExecutiveName) parts.push(filter.salesExecutiveName);
  else if (filter.salesManagerName) parts.push(`Team: ${filter.salesManagerName}`);
  if (filter.pendingCancellationsOnly) parts.push("Pending cancel");
  if (filter.bufferDealsOnly) parts.push("9.9% buffer");
  return parts.length ? parts.join(" · ") : "All deals";
}

function localCalendarMonthKey(from = new Date()): string {
  const y = from.getFullYear();
  const m = String(from.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function formatInrCompact(value: number): string {
  const n = Number(value) || 0;
  if (n >= 1e7) return `₹${(n / 1e7).toFixed(2)}Cr`;
  if (n >= 1e5) return `₹${(n / 1e5).toFixed(2)}L`;
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
}

function formatInr(value: number): string {
  return `₹${(Number(value) || 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
}

function CustomerDealBadge({ badge }: { badge: "Cancel" | "Booking" | "Done" }) {
  const classes =
    badge === "Cancel"
      ? "border-red-200 bg-red-50 text-red-700"
      : badge === "Booking"
        ? "border-blue-200 bg-blue-50 text-blue-700"
        : "border-emerald-200 bg-emerald-50 text-emerald-700";
  return (
    <span
      className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[8px] font-bold uppercase tracking-wide ${classes}`}
    >
      {badge}
    </span>
  );
}

function TokenStatusCell({ deal }: { deal: BookingTokenDeal }) {
  const status = normalizeCrmTokenStatus(deal);
  if (status === "issued") {
    return (
      <span className="inline-flex items-center gap-0.5 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[9px] font-bold uppercase text-emerald-700">
        <span className="text-emerald-600">✓</span> Issued
      </span>
    );
  }
  if (status === "pending") {
    return (
      <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[9px] font-bold uppercase text-amber-700">
        Token
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-0.5 rounded-full border border-orange-200 bg-orange-50 px-2 py-0.5 text-[9px] font-bold uppercase text-orange-700">
      <span className="inline-block h-2 w-2 animate-spin rounded-full border border-orange-300 border-t-orange-600" />
      Minting
    </span>
  );
}

function BookingStatusCell({ deal }: { deal: BookingTokenDeal }) {
  const status = normalizeCrmBookingStatus(deal.bookingStatus);
  if (status === "cancelled") {
    return <span className="text-[10px] font-bold uppercase text-red-600">Cancelled</span>;
  }
  if (status === "pending_cancellation") {
    return <span className="text-[10px] font-bold uppercase text-amber-700">Pending cancel</span>;
  }
  if (status === "confirmed") {
    return <span className="text-[10px] font-bold uppercase text-emerald-600">Confirmed</span>;
  }
  return <span className="text-[10px] font-bold uppercase text-orange-600">In Progress</span>;
}

function FinanceStatusCell({ deal }: { deal: BookingTokenDeal }) {
  const remaining = Number(deal.remainingAmount) || 0;
  const normalized = normalizeFinanceReviewStatus(deal.financeReviewStatus);
  if (!shouldShowFinanceReview(normalized, remaining)) {
    return <span className="text-[10px] text-[var(--foreground)]/45">—</span>;
  }
  const label = financeReviewLabel(normalized);
  return (
    <span
      className={`inline-flex max-w-full items-center rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase ${financeReviewBadgeClass(normalized)}`}
    >
      {label}
    </span>
  );
}

function ToolbarButton({
  active,
  applied,
  onClick,
  children,
}: {
  active?: boolean;
  applied?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  const highlighted = active || applied;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={highlighted}
      className={`inline-flex max-w-[220px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide transition-colors ${
        highlighted
          ? "bg-[var(--brand-primary)] text-white shadow-sm ring-2 ring-[var(--brand-primary)]/35"
          : "border border-[var(--border-color)] bg-[var(--card-bg)] text-[var(--foreground)]/75 hover:bg-[var(--hover-bg)]"
      }`}
    >
      {children}
    </button>
  );
}

export default function BookingTokenView() {
  const { sessionId } = useAuth();
  const apiBase = getApiBase();
  const [listingTab, setListingTab] = useState<ListingTab>("all");
  const [dateFilter, setDateFilter] = useState<BookingDateFilter>(DEFAULT_BOOKING_DATE_FILTER);
  const [dealsFilter, setDealsFilter] = useState<DealsFilterState>(EMPTY_DEALS_FILTER_STATE);
  const [dateDraft, setDateDraft] = useState<BookingDateFilter>(DEFAULT_BOOKING_DATE_FILTER);
  const [dealsDraft, setDealsDraft] = useState<DealsFilter>(EMPTY_DEALS_FILTER_STATE);
  const [kpiMetrics, setKpiMetrics] = useState(() => computeKpiMetrics([], "all"));
  const [tabCounts, setTabCounts] = useState<ListingTabCounts>({
    all: 0,
    token: 0,
    booking: 0,
    cancel: 0,
  });
  const [dateOpen, setDateOpen] = useState(false);
  const [dealsOpen, setDealsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [searchDebounced, setSearchDebounced] = useState("");
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rawDeals, setRawDeals] = useState<BookingTokenDeal[]>([]);
  const [serverPaged, setServerPaged] = useState(true);
  const [totalPages, setTotalPages] = useState(1);
  const [totalElements, setTotalElements] = useState(0);
  const [roster, setRoster] = useState<{
    managers: TeamRosterUser[];
    executives: TeamRosterUser[];
  } | null>(null);
  const [rosterLoading, setRosterLoading] = useState(false);
  const dateRef = useRef<HTMLDivElement>(null);
  const dealsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setSearchDebounced(search.trim()), 350);
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    setPage(0);
  }, [listingTab, searchDebounced, dateFilter, dealsFilter]);

  useEffect(() => {
    let monthKey = localCalendarMonthKey();
    const tick = () => {
      const next = localCalendarMonthKey();
      if (next === monthKey) return;
      monthKey = next;
      setDateFilter((prev) =>
        prev.preset === "currentMonth" ? { ...DEFAULT_BOOKING_DATE_FILTER } : prev,
      );
    };
    window.addEventListener("focus", tick);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") tick();
    });
    const timer = window.setInterval(tick, 60_000);
    return () => {
      window.removeEventListener("focus", tick);
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!dateOpen) setDateDraft(dateFilter);
  }, [dateOpen, dateFilter]);

  useEffect(() => {
    if (!dealsOpen) setDealsDraft(dealsFilter);
  }, [dealsOpen, dealsFilter]);

  useEffect(() => {
    if (!dealsOpen || !sessionId) return;
    let cancelled = false;
    setRosterLoading(true);
    void (async () => {
      try {
        const res = await fetch(`${apiBase}/api/crm/booking-token/view/team-roster`, {
          headers: buildAuthHeaders(sessionId),
          credentials: "include",
        });
        const body = await res.json().catch(() => ({}));
        if (!cancelled && res.ok) {
          setRoster({
            managers: Array.isArray(body.managers) ? body.managers : [],
            executives: Array.isArray(body.executives) ? body.executives : [],
          });
        }
      } finally {
        if (!cancelled) setRosterLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apiBase, dealsOpen, sessionId]);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (dateOpen && dateRef.current && !dateRef.current.contains(e.target as Node)) setDateOpen(false);
      if (dealsOpen && dealsRef.current && !dealsRef.current.contains(e.target as Node)) setDealsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDateOpen(false);
        setDealsOpen(false);
      }
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [dateOpen, dealsOpen]);

  const fetchDeals = useCallback(
    async (query: URLSearchParams) => {
      const res = await fetch(`${apiBase}/api/crm/booking-token/view/deals?${query}`, {
        headers: buildAuthHeaders(sessionId!),
        credentials: "include",
      });
      const body = (await res.json().catch(() => ({}))) as DealsResponse & { message?: string };
      if (!res.ok) {
        throw new Error(typeof body?.message === "string" ? body.message : "Failed to load deals");
      }
      return body;
    },
    [apiBase, sessionId],
  );

  const load = useCallback(async () => {
    if (!sessionId) return;
    setLoading(true);
    setError(null);
    try {
      const apiParams = dealsFilterToApiParams(dealsFilter);
      const bulkTable = needsBulkTableFetch(dealsFilter, apiParams);

      const kpiQuery = buildDealsQueryParams({
        page: 0,
        size: BULK_FETCH_SIZE,
        tab: listingTab,
        search: searchDebounced,
        dateFilter,
        dealsFilter,
      });

      const tableQuery = buildDealsQueryParams({
        page: bulkTable ? 0 : page,
        size: bulkTable ? BULK_FETCH_SIZE : CRM_TABLE_PAGE_SIZE,
        tab: listingTab,
        search: searchDebounced,
        dateFilter,
        dealsFilter,
      });

      const countsQuery = buildDealsQueryParams({
        page: 0,
        size: BULK_FETCH_SIZE,
        tab: "all",
        search: searchDebounced,
        dateFilter,
        dealsFilter,
      });

      const [kpiBody, countsBody, tableBody] = await Promise.all([
        fetchDeals(kpiQuery),
        fetchDeals(countsQuery),
        fetchDeals(tableQuery),
      ]);

      const processRowsForTab = (deals: BookingTokenDeal[], tab: ListingTab) =>
        applyDealsTeamAndBufferFilters(
          applyDateAndTabFilters(deals, dateFilter, tab),
          dealsFilter,
        );

      const processRowsBeforeTab = (deals: BookingTokenDeal[]) =>
        applyDealsTeamAndBufferFilters(filterDealsByDateFilter(deals, dateFilter), dealsFilter);

      const kpiRows = processRowsForTab((kpiBody.deals ?? []) as BookingTokenDeal[], listingTab);
      setKpiMetrics(computeKpiMetrics(kpiRows, listingTab));
      setTabCounts(computeListingTabCounts(processRowsBeforeTab((countsBody.deals ?? []) as BookingTokenDeal[])));

      let tableRows = processRowsForTab((tableBody.deals ?? []) as BookingTokenDeal[], listingTab);
      if (bulkTable) {
        setServerPaged(false);
        setRawDeals(tableRows);
        setTotalElements(tableRows.length);
        setTotalPages(Math.max(1, Math.ceil(tableRows.length / CRM_TABLE_PAGE_SIZE)));
      } else {
        setServerPaged(true);
        setRawDeals(tableRows);
        setTotalPages(Math.max(1, Number(tableBody.totalPages) || 1));
        setTotalElements(Number(tableBody.totalElements) || tableRows.length);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load Booking & Token");
      setRawDeals([]);
      setKpiMetrics(computeKpiMetrics([], listingTab));
    } finally {
      setLoading(false);
    }
  }, [
    apiBase,
    sessionId,
    page,
    listingTab,
    searchDebounced,
    dateFilter,
    dealsFilter,
    fetchDeals,
  ]);

  useEffect(() => {
    void load();
  }, [load]);

  const pagedDeals = useMemo(() => {
    if (serverPaged) return rawDeals;
    const start = page * CRM_TABLE_PAGE_SIZE;
    return rawDeals.slice(start, start + CRM_TABLE_PAGE_SIZE);
  }, [rawDeals, page, serverPaged]);

  const effectiveTotalPages = serverPaged
    ? totalPages
    : Math.max(1, Math.ceil(rawDeals.length / CRM_TABLE_PAGE_SIZE));

  const effectiveTotalElements = serverPaged ? totalElements : rawDeals.length;

  const executivesForManager = useMemo(() => {
    if (!roster) return [];
    if (!dealsDraft.salesManagerId) return roster.executives;
    return roster.executives.filter((e) => e.managerId === dealsDraft.salesManagerId);
  }, [roster, dealsDraft.salesManagerId]);

  const listingBtn = (key: ListingTab) => {
    const count = tabCounts[key];
    const label = listingTabLabel(key);
    return (
      <ToolbarButton active={listingTab === key} onClick={() => setListingTab(key)}>
        {label}
        {count > 0 ? <span className="opacity-90">{count}</span> : null}
      </ToolbarButton>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--background)]">
      <div className="border-b border-[var(--border-color)] bg-[var(--card-bg)] px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-extrabold uppercase tracking-wide text-[var(--foreground)]">
              Booking &amp; Token Management
            </h1>
            <p className="text-xs text-[var(--foreground)]/50">{dateFilterSummary(dateFilter)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {listingBtn("token")}
            {listingBtn("booking")}
            {listingBtn("all")}
            {listingBtn("cancel")}
            <div ref={dateRef} className="relative">
              <ToolbarButton
                active={dateOpen}
                applied={isBookingDateFilterApplied(dateFilter)}
                onClick={() => setDateOpen((v) => !v)}
              >
                <span aria-hidden>▾</span>
                <span>Filter</span>
                {isBookingDateFilterApplied(dateFilter) ? (
                  <span className="max-w-[130px] truncate text-[9px] font-semibold normal-case tracking-normal opacity-90">
                    {dateFilterSummary(dateFilter)}
                  </span>
                ) : null}
              </ToolbarButton>
              {dateOpen ? (
                <div className="absolute right-0 z-50 mt-2 w-[min(340px,calc(100vw-2rem))] rounded-xl border border-[var(--border-color)] bg-[var(--card-bg)] p-3 shadow-lg">
                  <p className="mb-2 text-[10px] font-bold uppercase tracking-wide text-[var(--foreground)]/45">Date basis</p>
                  <div className="mb-3 inline-flex rounded-full border border-[var(--border-color)] bg-[var(--hover-bg)] p-0.5">
                    {BOOKING_DATE_MODE_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        title={opt.hint}
                        onClick={() => setDateDraft((d) => ({ ...d, dateMode: opt.id }))}
                        className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${
                          dateDraft.dateMode === opt.id
                            ? "bg-[var(--foreground)] text-[var(--card-bg)]"
                            : "text-[var(--foreground)]/55"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {BOOKING_DATE_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() =>
                          setDateDraft((d) => ({
                            ...d,
                            preset: preset.id,
                            ...(preset.id === "custom" ? {} : { customFrom: "", customTo: "" }),
                          }))
                        }
                        className={`rounded-lg border px-2 py-2 text-left ${
                          dateDraft.preset === preset.id
                            ? "border-[var(--brand-primary)] bg-[var(--brand-primary)]/10"
                            : "border-[var(--border-color)]"
                        }`}
                      >
                        <p className="text-xs font-bold">{preset.label}</p>
                        <p className="text-[10px] text-[var(--foreground)]/50">{preset.hint}</p>
                      </button>
                    ))}
                  </div>
                  {dateDraft.preset === "custom" ? (
                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <label className="text-[10px] font-semibold uppercase text-[var(--foreground)]/45">
                        From
                        <input
                          type="date"
                          value={dateDraft.customFrom}
                          onChange={(e) => setDateDraft((d) => ({ ...d, customFrom: e.target.value }))}
                          className="mt-1 w-full rounded-md border border-[var(--border-color)] px-2 py-1.5 text-sm"
                        />
                      </label>
                      <label className="text-[10px] font-semibold uppercase text-[var(--foreground)]/45">
                        To
                        <input
                          type="date"
                          value={dateDraft.customTo}
                          onChange={(e) => setDateDraft((d) => ({ ...d, customTo: e.target.value }))}
                          className="mt-1 w-full rounded-md border border-[var(--border-color)] px-2 py-1.5 text-sm"
                        />
                      </label>
                    </div>
                  ) : null}
                  <div className="mt-3 flex justify-between gap-2 border-t border-[var(--border-color)] pt-3">
                    <button
                      type="button"
                      className="text-xs font-semibold text-[var(--foreground)]/55"
                      onClick={() => {
                        setDateDraft(DEFAULT_BOOKING_DATE_FILTER);
                        setDateFilter(DEFAULT_BOOKING_DATE_FILTER);
                        setDateOpen(false);
                      }}
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      className="rounded-full bg-[var(--brand-primary)] px-4 py-1.5 text-xs font-semibold text-white"
                      onClick={() => {
                        setDateFilter({ ...dateDraft, dateMode: dateDraft.dateMode });
                        setDateOpen(false);
                      }}
                    >
                      Apply filter
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
            <div ref={dealsRef} className="relative">
              <ToolbarButton
                active={dealsOpen}
                applied={dealsFilterActive(dealsFilter)}
                onClick={() => setDealsOpen((v) => !v)}
              >
                <span aria-hidden>▾</span>
                <span>Deals</span>
                {dealsFilterActive(dealsFilter) ? (
                  <span className="max-w-[130px] truncate text-[9px] font-semibold normal-case tracking-normal opacity-90">
                    {dealsFilterSummaryFromState(dealsFilter)}
                  </span>
                ) : null}
              </ToolbarButton>
              {dealsOpen ? (
                <div className="absolute right-0 z-50 mt-2 w-[min(300px,calc(100vw-2rem))] rounded-xl border border-[var(--border-color)] bg-[var(--card-bg)] p-3 shadow-lg">
                  <p className="mb-2 text-[10px] font-bold uppercase tracking-wide text-[var(--foreground)]/45">Filters</p>
                  {rosterLoading ? <p className="text-xs text-[var(--foreground)]/45">Loading team…</p> : null}
                  <label className="mb-2 block text-[10px] font-semibold uppercase text-[var(--foreground)]/45">
                    Manager
                    <select
                      value={dealsDraft.salesManagerId ?? ""}
                      onChange={(e) => {
                        const id = Number(e.target.value) || null;
                        setDealsDraft((d) => ({ ...d, salesManagerId: id, salesExecutiveId: null }));
                      }}
                      className="mt-1 w-full rounded-lg border border-[var(--border-color)] px-2 py-2 text-sm"
                      disabled={rosterLoading}
                    >
                      <option value="">All managers</option>
                      {roster?.managers.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="mb-3 block text-[10px] font-semibold uppercase text-[var(--foreground)]/45">
                    Executive
                    <select
                      value={dealsDraft.salesExecutiveId ?? ""}
                      onChange={(e) =>
                        setDealsDraft((d) => ({ ...d, salesExecutiveId: Number(e.target.value) || null }))
                      }
                      className="mt-1 w-full rounded-lg border border-[var(--border-color)] px-2 py-2 text-sm"
                      disabled={rosterLoading}
                    >
                      <option value="">
                        {dealsDraft.salesManagerId ? "All executives" : "Select manager first"}
                      </option>
                      {executivesForManager.map((ex) => (
                        <option key={ex.id} value={ex.id}>
                          {ex.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="mb-2 flex cursor-pointer items-center justify-between rounded-lg bg-[var(--hover-bg)] px-3 py-2">
                    <span>
                      <span className="block text-xs font-semibold">9.9% buffer only</span>
                      <span className="text-[10px] text-[var(--foreground)]/45">Below exact 10% target</span>
                    </span>
                    <input
                      type="checkbox"
                      checked={dealsDraft.bufferDealsOnly}
                      onChange={(e) => setDealsDraft((d) => ({ ...d, bufferDealsOnly: e.target.checked }))}
                    />
                  </label>
                  <label className="mb-3 flex cursor-pointer items-center justify-between rounded-lg bg-[var(--hover-bg)] px-3 py-2">
                    <span>
                      <span className="block text-xs font-semibold">Pending cancellations</span>
                      <span className="text-[10px] text-[var(--foreground)]/45">Awaiting approval</span>
                    </span>
                    <input
                      type="checkbox"
                      checked={dealsDraft.pendingCancellationsOnly}
                      onChange={(e) => setDealsDraft((d) => ({ ...d, pendingCancellationsOnly: e.target.checked }))}
                    />
                  </label>
                  <div className="flex justify-between gap-2 border-t border-[var(--border-color)] pt-3">
                    <button
                      type="button"
                      className="text-xs font-semibold text-[var(--foreground)]/55"
                      onClick={() => {
                        setDealsDraft(EMPTY_DEALS_FILTER_STATE);
                        setDealsFilter(EMPTY_DEALS_FILTER_STATE);
                        setDealsOpen(false);
                      }}
                    >
                      Reset
                    </button>
                    <button
                      type="button"
                      className="rounded-full bg-[var(--brand-primary)] px-4 py-1.5 text-xs font-semibold text-white"
                      onClick={() => {
                        setDealsFilter(normalizeDealsFilterOnApply(dealsDraft, roster));
                        setDealsOpen(false);
                      }}
                    >
                      Apply
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-auto p-4">
        {error ? (
          <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>
        ) : null}

        <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {[
            {
              label: listingTab === "cancel" ? "Cancelled value" : "Total Booking Value",
              value: formatInrCompact(
                listingTab === "cancel" ? kpiMetrics.grossValue : kpiMetrics.totalBookingValue,
              ),
              sub: listingTab === "cancel" ? "deal value" : `${kpiMetrics.bookedCount} booked`,
            },
            {
              label: "Token Value",
              value: formatInrCompact(kpiMetrics.tokenValue),
              sub: `${kpiMetrics.tokenCount} token${kpiMetrics.tokenCount === 1 ? "" : "s"}`,
            },
            {
              label: listingTab === "cancel" ? "Token stage" : "Pending Tokens",
              value: String(kpiMetrics.pendingTokens),
              sub: listingTab === "cancel" ? "before booking" : "partial 10%",
            },
            {
              label: listingTab === "cancel" ? "Cancelled deals" : "Gross Booking Value",
              value:
                listingTab === "cancel"
                  ? String(kpiMetrics.dealCount)
                  : formatInrCompact(kpiMetrics.grossValue),
              sub: `${kpiMetrics.dealCount} deal${kpiMetrics.dealCount === 1 ? "" : "s"}`,
            },
          ].map((card) => (
            <div
              key={card.label}
              className="rounded-xl border border-[var(--border-color)] bg-[var(--card-bg)] p-4 shadow-sm"
            >
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--foreground)]/50">{card.label}</p>
              <p className="mt-1 text-2xl font-bold text-[var(--foreground)]">{card.value}</p>
              <p className="mt-1 text-xs text-[var(--foreground)]/45">{card.sub}</p>
            </div>
          ))}
        </div>

        <div className="mb-3">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name or phone…"
            className="w-full max-w-md rounded-lg border border-[var(--border-color)] bg-[var(--card-bg)] px-3 py-2 text-sm"
          />
        </div>

        <div className="overflow-hidden rounded-xl border border-[var(--border-color)] bg-[var(--card-bg)] shadow-sm">
          {loading ? (
            <div className="px-4 py-12 text-center text-sm text-[var(--foreground)]/50">Loading…</div>
          ) : pagedDeals.length === 0 ? (
            <div className="px-4 py-12 text-center text-sm text-[var(--foreground)]/50">No deals match this filter.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full text-left text-sm">
                <thead className="border-b border-[var(--border-color)] bg-[var(--hover-bg)]/60 text-[11px] font-bold uppercase tracking-wide text-[var(--foreground)]/55">
                  <tr>
                    <th className="px-3 py-3">No.</th>
                    <th className="px-3 py-3">Customer</th>
                    <th className="px-3 py-3">Assign</th>
                    <th className="px-3 py-3 text-right">Deal Value</th>
                    <th className="px-3 py-3 text-right">Received</th>
                    <th className="px-3 py-3 text-right">10% Target</th>
                    <th className="px-3 py-3 text-right">Remaining</th>
                    <th className="px-3 py-3">Token</th>
                    <th className="px-3 py-3">Booking</th>
                    <th className="px-3 py-3">Finance</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedDeals.map((deal, idx) => {
                    const assignee = deal.assignee || deal.assign || "—";
                    const rowNo = page * CRM_TABLE_PAGE_SIZE + idx + 1;
                    const badge = customerDealBadge(deal);
                    return (
                      <tr key={deal.id} className="border-b border-[var(--border-color)]/80 hover:bg-[var(--hover-bg)]/40">
                        <td className="px-3 py-3 text-[var(--foreground)]/55">{rowNo}</td>
                        <td className="px-3 py-3">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate font-semibold text-[var(--foreground)]">
                              {deal.customerName || "—"}
                            </span>
                            {badge ? <CustomerDealBadge badge={badge} /> : null}
                          </div>
                          <div className="text-xs text-[var(--foreground)]/45">
                            {deal.leadIdentifier || ""}
                            {deal.customerPhone ? ` · ${deal.customerPhone}` : ""}
                          </div>
                        </td>
                        <td className="px-3 py-3">{assignee}</td>
                        <td className="px-3 py-3 text-right font-medium">{formatInr(deal.dealValue || 0)}</td>
                        <td className="px-3 py-3 text-right">{formatInr(deal.totalAmountReceived || 0)}</td>
                        <td className="px-3 py-3 text-right">{formatInr(deal.tenPercentAmount || 0)}</td>
                        <td className="px-3 py-3 text-right">{formatInr(deal.remainingAmount || 0)}</td>
                        <td className="px-3 py-3">
                          <TokenStatusCell deal={deal} />
                        </td>
                        <td className="px-3 py-3">
                          <BookingStatusCell deal={deal} />
                        </td>
                        <td className="px-3 py-3">
                          <FinanceStatusCell deal={deal} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--foreground)]/50">
            Showing{" "}
            {effectiveTotalElements === 0
              ? "0"
              : `${page * CRM_TABLE_PAGE_SIZE + 1}–${Math.min(effectiveTotalElements, (page + 1) * CRM_TABLE_PAGE_SIZE)}`}{" "}
            of {effectiveTotalElements}
          </p>
          <div className="flex items-center gap-3">
            <span className="text-[10px] font-bold uppercase tracking-wide text-[var(--foreground)]/45">
              Rows {CRM_TABLE_PAGE_SIZE}
            </span>
            <button
              type="button"
              disabled={page <= 0 || loading}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="rounded-lg border border-[var(--border-color)] px-3 py-1.5 text-[10px] font-bold uppercase tracking-wide disabled:opacity-40"
            >
              Previous
            </button>
            <span className="text-[var(--foreground)]/55">
              Page {page + 1} of {effectiveTotalPages}
            </span>
            <button
              type="button"
              disabled={page + 1 >= effectiveTotalPages || loading}
              onClick={() => setPage((p) => p + 1)}
              className="rounded-lg border border-[var(--border-color)] px-3 py-1.5 text-[10px] font-bold uppercase tracking-wide disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}