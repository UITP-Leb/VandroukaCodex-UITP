"use client";

import { useEffect, useLayoutEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuthStore } from "@/store/authStore";
import { useSubscriptionStore } from "@/store/subscriptionStore";
import { useTripsStore } from "@/store/tripsStore";
import { stripLocaleFromPath } from "@/i18n/locales";
import { currentPath } from "@/lib/postAuthRedirect";
import { Loader } from "@/components/ui";
import { AppShellNext } from "./AppShellNext";
import { ProfileGate } from "./ProfileGate";
import { Providers } from "./Providers";

export function DashboardShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const rawPathname = (pathname || "/").replace(/\/$/, "") || "/";
  const normalizedPathname = stripLocaleFromPath(rawPathname).replace(/\/$/, "") || "/";
  const personalDashboardPrefixes = [
    "/dashboard/trips",
    "/dashboard/trip",
    "/dashboard/news",
    "/dashboard/friends",
    "/dashboard/assistant",
    "/dashboard/profile",
  ];
  const matchesPersonalDashboard = (value: string) =>
    value === "/dashboard" ||
    personalDashboardPrefixes.some((prefix) => value === prefix || value.startsWith(`${prefix}/`));
  const isPersonalDashboard = matchesPersonalDashboard(normalizedPathname);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const isGuest = useAuthStore((s) => s.isGuest);
  const isHydrated = useAuthStore((s) => s.isHydrated);
  const checkSessionExpiry = useAuthStore((s) => s.checkSessionExpiry);
  const initializeAuth = useAuthStore((s) => s.initializeAuth);
  const loginAsDevUser = useAuthStore((s) => s.loginAsDevUser);
  const fetchTrips = useTripsStore((s) => s.fetchTrips);
  const userId = useAuthStore((s) => s.user?.id);
  const loadSubscription = useSubscriptionStore((s) => s.loadSubscription);
  const resetSubscription = useSubscriptionStore((s) => s.reset);

  useLayoutEffect(() => {
    checkSessionExpiry();
    void initializeAuth();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    if (!isHydrated) return;
    const normalized = stripLocaleFromPath(pathname || "/").replace(/\/$/, "") || "/";
    const isRegisterRoute = normalized === "/register" || normalized.startsWith("/register/");
    if (process.env.NODE_ENV === "development") {
      if (!isAuthenticated && !isRegisterRoute) {
        void loginAsDevUser();
      }
      return;
    }
    if (!isAuthenticated && !isRegisterRoute && normalized.startsWith("/dashboard")) {
      // A link from a letter or a friend must survive the sign-in; a person who
      // signed out, or came to the start page, simply starts again.
      const startPage = ["/dashboard", "/dashboard/trips"].includes(normalized) && !window.location.search;
      const comeBack = !startPage && !useAuthStore.getState().signedOut;
      router.replace(comeBack ? `/auth?redirect=${encodeURIComponent(currentPath())}` : "/auth");
    }
  }, [isHydrated, isAuthenticated, isGuest, loginAsDevUser, pathname, router]);

  useEffect(() => {
    if (!isHydrated || !isAuthenticated || isGuest) return;
    void fetchTrips();
  }, [isHydrated, isAuthenticated, isGuest, fetchTrips]);

  // The other pages get the plan from AppShellNext, a trip asks for its own access.
  const showsPlan = isPersonalDashboard && !normalizedPathname.startsWith("/dashboard/trip/");
  useEffect(() => {
    if (!isHydrated || !showsPlan) return;
    if (!isAuthenticated || isGuest) {
      resetSubscription();
      return;
    }
    void loadSubscription().catch(() => undefined);
  }, [isHydrated, showsPlan, isAuthenticated, isGuest, userId, loadSubscription, resetSubscription]);

  if (!isHydrated) {
    return <Loader fullPage />;
  }

  if (isPersonalDashboard) {
    return (
      <Providers>
        <ProfileGate>{children}</ProfileGate>
      </Providers>
    );
  }

  return (
    <Providers>
      <ProfileGate>
        <AppShellNext>{children}</AppShellNext>
      </ProfileGate>
    </Providers>
  );
}
