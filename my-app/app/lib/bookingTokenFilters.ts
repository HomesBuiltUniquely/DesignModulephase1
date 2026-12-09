export type BookingDatePreset =
  | "currentMonth"
  | "3months"
  | "6months"
  | "1year"
  | "previousMonth"
  | "custom"
  | "all";

export type BookingDateMode = "recognition" | "punch" | "all";

export type BookingDateFilter = {
  preset: BookingDatePreset;
  customFrom: string;
  customTo: string;
  dateMode: BookingDateMode;
};

export type DealsFilter = {
  salesManagerId: number | null;
  salesExecutiveId: number | null;
  pendingCancellationsOnly: boolean;
  bufferDealsOnly: boolean;
};

export const DEFAULT_BOOKING_DATE_FILTER: BookingDateFilter = {
  preset: "currentMonth",
  customFrom: "",
  customTo: "",
  /** CRM booking-token page default: This month + “All” date basis. */
  dateMode: "all",
};

export const EMPTY_DEALS_FILTER: DealsFilter = {
  salesManagerId: null,
  salesExecutiveId: null,
  pendingCancellationsOnly: false,
  bufferDealsOnly: false,
};

export const BOOKING_DATE_PRESETS: {
  id: BookingDatePreset;
  label: string;
  hint: string;
}[] = [
  { id: "currentMonth", label: "This month", hint: "Current calendar month (auto-resets)" },
  { id: "3months", label: "Last 3 months", hint: "Rolling 90 days" },
  { id: "6months", label: "Last 6 months", hint: "Rolling 6 months" },
  { id: "1year", label: "Last 1 year", hint: "Rolling 12 months" },
  { id: "previousMonth", label: "Previous month", hint: "Full prior calendar month" },
  { id: "custom", label: "Custom range", hint: "Pick start & end dates" },
];

export const BOOKING_DATE_MODE_OPTIONS: {
  id: BookingDateMode;
  label: string;
  hint: string;
}[] = [
  { id: "recognition", label: "Booking", hint: "Token taken / booking done / recognition day" },
  { id: "punch", label: "Punch", hint: "When the deal was saved in CRM" },
  { id: "all", label: "All", hint: "In range if booking date or punch date hits the window" },
];

function startOfDay(d: Date): Date {
  const t = new Date(d);
  t.setHours(0, 0, 0, 0);
  return t;
}

function endOfDay(d: Date): Date {
  const t = new Date(d);
  t.setHours(23, 59, 59, 999);
  return t;
}

function toIso(d: Date): string {
  return d.toISOString();
}

function parseYmd(ymd: string, end: boolean): Date {
  const [y, m, day] = ymd.split("-").map(Number);
  return end ? endOfDay(new Date(y, m - 1, day)) : startOfDay(new Date(y, m - 1, day));
}

function localMonthRange(from = new Date()): { from: string; to: string } {
  const y = from.getFullYear();
  const m = from.getMonth();
  const pad = (n: number) => String(n).padStart(2, "0");
  const last = new Date(y, m + 1, 0).getDate();
  return { from: `${y}-${pad(m + 1)}-01`, to: `${y}-${pad(m + 1)}-${pad(last)}` };
}

export function normalizeBookingDateMode(raw: string | undefined): BookingDateMode {
  const t = (raw ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (t === "punch" || t === "created" || t === "created_at" || t === "submitted") return "punch";
  if (t === "all" || t === "both" || t === "merge" || t === "any") return "all";
  return "recognition";
}

export function resolveBookingDateRange(filter: BookingDateFilter): {
  submittedFrom?: string;
  submittedTo?: string;
} {
  if (filter.preset === "all") return {};
  const now = new Date();
  if (filter.preset === "currentMonth") {
    const { from, to } = localMonthRange(now);
    return { submittedFrom: toIso(parseYmd(from, false)), submittedTo: toIso(parseYmd(to, true)) };
  }
  if (filter.preset === "3months") {
    const from = startOfDay(now);
    from.setMonth(from.getMonth() - 3);
    return { submittedFrom: toIso(from), submittedTo: toIso(endOfDay(now)) };
  }
  if (filter.preset === "6months") {
    const from = startOfDay(now);
    from.setMonth(from.getMonth() - 6);
    return { submittedFrom: toIso(from), submittedTo: toIso(endOfDay(now)) };
  }
  if (filter.preset === "1year") {
    const from = startOfDay(now);
    from.setFullYear(from.getFullYear() - 1);
    return { submittedFrom: toIso(from), submittedTo: toIso(endOfDay(now)) };
  }
  if (filter.preset === "previousMonth") {
    const from = startOfDay(new Date(now.getFullYear(), now.getMonth() - 1, 1));
    const to = endOfDay(new Date(now.getFullYear(), now.getMonth(), 0));
    return { submittedFrom: toIso(from), submittedTo: toIso(to) };
  }
  if (filter.preset === "custom") {
    const fromStr = filter.customFrom.trim();
    const toStr = filter.customTo.trim();
    if (!fromStr && !toStr) return {};
    const out: { submittedFrom?: string; submittedTo?: string } = {};
    if (fromStr) out.submittedFrom = toIso(parseYmd(fromStr, false));
    if (toStr) out.submittedTo = toIso(parseYmd(toStr, true));
    if (out.submittedFrom && out.submittedTo && new Date(out.submittedFrom) > new Date(out.submittedTo)) {
      return { submittedFrom: out.submittedTo, submittedTo: out.submittedFrom };
    }
    return out;
  }
  return {};
}

export function bookingDateFilterApiParams(filter: BookingDateFilter): Record<string, string> {
  const dateMode = normalizeBookingDateMode(filter.dateMode);
  if (filter.preset === "all") return { dateMode };

  if (filter.preset === "currentMonth" || filter.preset === "custom") {
    const range = resolveBookingDateRange(filter);
    const params: Record<string, string> = { dateMode };
    if (range.submittedFrom) params.submittedFrom = range.submittedFrom;
    if (range.submittedTo) params.submittedTo = range.submittedTo;
    return params;
  }

  const dateRangeMap: Partial<Record<BookingDatePreset, string>> = {
    previousMonth: "previous_month",
    "3months": "3m",
    "6months": "6m",
    "1year": "1y",
  };
  const dateRange = dateRangeMap[filter.preset];
  return dateRange ? { dateRange, dateMode } : { dateMode };
}

export type TeamRosterUser = { id: number; name: string; managerId?: number | null };

export function dealsFilterApiParams(
  filter: DealsFilter,
  roster: { executives: TeamRosterUser[] } | null,
): Record<string, string> {
  const params: Record<string, string> = {};
  if (filter.salesExecutiveId && roster) {
    const ex = roster.executives.find((e) => e.id === filter.salesExecutiveId);
    if (ex?.name?.trim()) params.assignee = ex.name.trim();
  } else if (filter.salesManagerId != null && filter.salesManagerId > 0) {
    params.salesManagerId = String(filter.salesManagerId);
  }
  if (filter.pendingCancellationsOnly) params.cancellationStatus = "PENDING";
  return params;
}

export function needsLargeDealFetch(filter: DealsFilter): boolean {
  return Boolean(filter.salesManagerId || filter.bufferDealsOnly);
}

export function needsClientPagination(dateFilter: BookingDateFilter, dealsFilter: DealsFilter): boolean {
  return (
    needsLargeDealFetch(dealsFilter) || dateFilter.preset === "currentMonth" || dateFilter.preset === "custom"
  );
}

export type DateFilterableDeal = {
  createdAt?: string;
  submittedAt?: string;
  bookingDate?: string;
  tokenRecognitionDate?: string;
  bookingRecognitionDate?: string;
  bookingDoneDate?: string;
  tokenTakenDate?: string;
  tokenPaidDate?: string;
  tenPercentPaidDate?: string;
};

/** CRM `p()` — calendar dates use local midnight, not UTC `Z`. */
function dealTimestamp(value: unknown): number | null {
  if (value == null || value === "") return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return parseYmd(raw, false).getTime();
  }
  const t = new Date(raw).getTime();
  return Number.isNaN(t) ? null : t;
}

function punchTimestamp(deal: DateFilterableDeal): number | null {
  return dealTimestamp(deal.createdAt) ?? dealTimestamp(deal.submittedAt);
}

function recognitionTimestamp(deal: DateFilterableDeal): number | null {
  return (
    dealTimestamp(deal.tokenRecognitionDate) ??
    dealTimestamp(deal.bookingRecognitionDate) ??
    dealTimestamp(deal.bookingDoneDate) ??
    dealTimestamp(deal.tenPercentPaidDate) ??
    dealTimestamp(deal.tokenTakenDate) ??
    dealTimestamp(deal.tokenPaidDate) ??
    dealTimestamp(deal.bookingDate) ??
    dealTimestamp(deal.createdAt) ??
    dealTimestamp(deal.submittedAt)
  );
}

/** CRM `dealMatchesDateModeWindow` (module 56399). */
export function dealMatchesDateModeWindow(
  deal: DateFilterableDeal,
  dateMode: BookingDateMode | string,
  fromMs: number,
  toMs: number,
): boolean {
  const inWindow = (ts: number | null) => ts != null && ts >= fromMs && ts <= toMs;
  const mode = normalizeBookingDateMode(String(dateMode));
  if (mode === "all") {
    return inWindow(recognitionTimestamp(deal)) || inWindow(punchTimestamp(deal));
  }
  if (mode === "punch") return inWindow(punchTimestamp(deal));
  return inWindow(recognitionTimestamp(deal));
}

/** Same second pass as CRM (`N`) after the Hub API returns rows. */
export function filterDealsByDateFilter<T extends DateFilterableDeal>(
  rows: T[],
  filter: BookingDateFilter,
): T[] {
  const range = resolveBookingDateRange(filter);
  if (!range.submittedFrom && !range.submittedTo) return rows;

  const fromMs = range.submittedFrom ? new Date(range.submittedFrom).getTime() : Number.NEGATIVE_INFINITY;
  const toMs = range.submittedTo ? new Date(range.submittedTo).getTime() : Number.POSITIVE_INFINITY;

  return rows.filter((deal) => dealMatchesDateModeWindow(deal, filter.dateMode, fromMs, toMs));
}

export type ListingTab = "all" | "token" | "booking" | "cancel";

export function filterBufferDealsOnly<T extends { bufferApplied?: boolean; bookingApprovalMode?: string }>(
  rows: T[],
  enabled: boolean,
): T[] {
  if (!enabled) return rows;
  return rows.filter((t) => t.bufferApplied || String(t.bookingApprovalMode || "") === "BUFFER_9_9");
}

/** CRM `isBookingDateFilterActive` — preset changed away from default month window. */
export function isBookingDateFilterActive(filter: BookingDateFilter): boolean {
  if (filter.preset === "currentMonth") return false;
  if (filter.preset === "all") return true;
  if (filter.preset !== "custom") return true;
  return Boolean(filter.customFrom.trim() || filter.customTo.trim());
}

/** Design: preset, custom dates, or date basis changed from CRM default (this month + All). */
export function isBookingDateFilterApplied(filter: BookingDateFilter): boolean {
  if (isBookingDateFilterActive(filter)) return true;
  return (
    normalizeBookingDateMode(filter.dateMode) !==
    normalizeBookingDateMode(DEFAULT_BOOKING_DATE_FILTER.dateMode)
  );
}

export function dateFilterSummary(filter: BookingDateFilter): string {
  const mode = normalizeBookingDateMode(filter.dateMode);
  const modeLabel = mode === "punch" ? "Punch date" : mode === "all" ? "All dates" : "Booking date";
  if (filter.preset === "all") return `All time · ${modeLabel}`;
  const preset = BOOKING_DATE_PRESETS.find((p) => p.id === filter.preset);
  if (filter.preset === "currentMonth") {
    const label = new Date().toLocaleDateString("en-IN", { month: "long", year: "numeric" });
    return `This month · ${label} · ${modeLabel}`;
  }
  if (preset) return `${preset.label} · ${modeLabel}`;
  return modeLabel;
}

export function dealsFilterSummary(
  filter: DealsFilter,
  roster: { managers: TeamRosterUser[]; executives: TeamRosterUser[] } | null,
): string {
  const parts: string[] = [];
  if (filter.salesExecutiveId && roster) {
    const ex = roster.executives.find((e) => e.id === filter.salesExecutiveId);
    if (ex?.name) parts.push(ex.name);
  } else if (filter.salesManagerId && roster) {
    const mgr = roster.managers.find((m) => m.id === filter.salesManagerId);
    if (mgr?.name) parts.push(`Team: ${mgr.name}`);
  }
  if (filter.pendingCancellationsOnly) parts.push("Pending cancel");
  if (filter.bufferDealsOnly) parts.push("9.9% buffer");
  return parts.length ? parts.join(" · ") : "All deals";
}

export function dealsFilterActive(filter: DealsFilter): boolean {
  return (
    filter.salesManagerId != null ||
    filter.salesExecutiveId != null ||
    filter.pendingCancellationsOnly ||
    filter.bufferDealsOnly
  );
}