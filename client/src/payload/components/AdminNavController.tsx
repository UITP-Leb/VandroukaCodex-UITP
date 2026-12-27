"use client";

import type { ReactNode } from "react";
import { useEffect } from "react";
import { useNav, useWindowInfo } from "@payloadcms/ui";

/**
 * Payload keeps its Nav drawer state in client context. Keep the native Nav
 * open on desktop, while preserving the normal hamburger/drawer behavior on
 * narrow screens. Above 1440px Payload itself restores the saved state.
 */
export default function AdminNavController({ children }: { children: ReactNode }) {
  const { setNavOpen } = useNav();
  const { breakpoints: { l: upTo1440, m: upTo1024 } } = useWindowInfo();
  useEffect(() => {
    if (!upTo1440) return;
    // NavProvider closes the nav at these widths in an effect that runs after this one.
    const timer = window.setTimeout(() => setNavOpen(window.matchMedia("(min-width: 1024px)").matches));
    return () => window.clearTimeout(timer);
  }, [upTo1440, upTo1024, setNavOpen]);

  return <>{children}</>;
}
