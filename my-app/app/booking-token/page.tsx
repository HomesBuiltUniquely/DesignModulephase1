"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useAuth } from "../auth/AuthContext";
import BookingTokenView, { canShowBookingTokenNav } from "../Components/BookingTokenView";
import { redirectToLoginPage } from "../lib/externalLoginUrl";

export default function BookingTokenPage() {
  const router = useRouter();
  const { user, loading } = useAuth();

  useEffect(() => {
    if (loading) return;
    if (!user) {
      redirectToLoginPage();
      return;
    }
    if (!canShowBookingTokenNav(user.role)) router.replace("/");
  }, [user, loading, router]);

  if (loading || !user) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <p className="text-sm text-[var(--foreground)]/60">Loading…</p>
      </div>
    );
  }

  if (!canShowBookingTokenNav(user.role)) return null;

  return <BookingTokenView />;
}