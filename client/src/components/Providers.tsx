"use client";

import { useEffect } from "react";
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
    // authStore restores the session. The provider of Auth.js would ask for it again after every
    // sign-in and sign-out and bring the cookies of the previous session.
    <QueryProvider>
      <ThemeProvider>
        <ErrorBoundary>
          {children}
        </ErrorBoundary>
        <Toaster />
      </ThemeProvider>
    </QueryProvider>
  );
}
