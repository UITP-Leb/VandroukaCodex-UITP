"use client";

import { useEffect } from "react";
import { SessionProvider } from "next-auth/react";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { QueryProvider } from "@/components/QueryProvider";
import { Toaster } from "@/lib/toast";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { refreshRates } from "@/lib/currencyRates";
import "../i18n/config";

export function Providers({ children }: { children: React.ReactNode }) {
  // Фоновый прогрев кэша курсов валют. Не блокирует рендер: UI сразу
  // использует fallback/кэш из localStorage, а при успехе обновится.
  useEffect(() => {
    refreshRates().catch(() => {
      /* noop — refreshRates уже откатывается на fallback */
    });
  }, []);

  return (
    // authStore restores the session. Another request from here would bring the
    // cookies of the previous session after a sign-in or a sign-out.
    <SessionProvider session={null}>
      <QueryProvider>
        <ThemeProvider>
          <ErrorBoundary>
            {children}
          </ErrorBoundary>
          <Toaster />
        </ThemeProvider>
      </QueryProvider>
    </SessionProvider>
  );
}
