import type { BookingTokenDealRow } from "./bookingTokenCrmPipeline";
import type { ListingTab } from "./bookingTokenFilters";

/** CRM `w(e.bookingStatus)` — only maps known booking statuses. */
export type CrmBookingDisplayStatus =
  | "confirmed"
  | "cancelled"
  | "pending_cancellation"
  | "in_progress";

export function normalizeCrmBookingStatus(status: unknown): CrmBookingDisplayStatus {
  const t = String(status ?? "")
    .trim()
    .toLowerCase();
  if (t === "confirmed") return "confirmed";
  if (t === "cancelled" || t === "canceled") return "cancelled";
  if (t === "pending_cancellation") return "pending_cancellation";
  return "in_progress";
}

/** CRM `bookingTokenDealToDealRow` tokenStatus normalization. */
export type CrmTokenDisplayStatus = "pending" | "issued" | "minting";

export function normalizeCrmTokenStatus(
  deal: Pick<BookingTokenDealRow, "tokenStatus" | "paymentKind">,
): CrmTokenDisplayStatus {
  const c = String(deal.tokenStatus ?? "")
    .trim()
    .toLowerCase();
  const paymentKind = String(deal.paymentKind ?? "").toUpperCase();
  if (c === "pending") return "pending";
  if (c === "issued" || c === "not_applicable") return "issued";
  if (c === "minting") return "minting";
  if (paymentKind === "TOKEN") return "pending";
  return "issued";
}

export function normalizeFinanceReviewStatus(status: unknown): string {
  const t = String(status ?? "NOT_READY")
    .trim()
    .toUpperCase();
  if (t === "PENDING") return "PENDING";
  if (t === "APPROVED") return "APPROVED";
  if (t === "REJECTED") return "REJECTED";
  return "NOT_READY";
}

/** CRM `shouldShowFinanceReview` */
export function shouldShowFinanceReview(status: string, remainingAmount: number): boolean {
  const remaining = Number(remainingAmount) || 0;
  return (!(remaining > 0) || status !== "NOT_READY") && (status !== "NOT_READY" || remaining <= 0);
}

export function financeReviewLabel(status: string): string {
  switch (status) {
    case "PENDING":
      return "Pending";
    case "APPROVED":
      return "Approved";
    case "REJECTED":
      return "Rejected";
    default:
      return "—";
  }
}

export function financeReviewBadgeClass(status: string): string {
  switch (status) {
    case "PENDING":
      return "bg-amber-100 text-amber-800 border-amber-200";
    case "APPROVED":
      return "bg-emerald-100 text-emerald-800 border-emerald-200";
    case "REJECTED":
      return "bg-red-100 text-red-800 border-red-200";
    default:
      return "bg-slate-100 text-slate-600 border-slate-200";
  }
}

export type CustomerDealBadge = "Cancel" | "Booking" | "Done";

export function customerDealBadge(
  deal: Pick<BookingTokenDealRow, "listingType"> & { fromBookingDone?: boolean },
): CustomerDealBadge | null {
  const lt = String(deal.listingType ?? "")
    .trim()
    .toLowerCase();
  if (lt === "cancel") return "Cancel";
  if (lt === "booking") return "Booking";
  if (deal.fromBookingDone) return "Done";
  return null;
}

export function listingTabLabel(tab: ListingTab): string {
  switch (tab) {
    case "token":
      return "Token";
    case "booking":
      return "Booking";
    case "cancel":
      return "Cancel";
    default:
      return "All";
  }
}