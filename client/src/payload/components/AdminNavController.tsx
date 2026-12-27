"use client";

import type { ReactNode } from "react";
import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { useNav, useWindowInfo } from "@payloadcms/ui";

/**
 * Payload keeps its Nav drawer state in client context. Keep the native Nav
 * open on desktop, while preserving the normal hamburger/drawer behavior on
 * narrow screens. Above 1440px Payload itself restores the saved state.
 */
export default function AdminNavController({ children }: { children: ReactNode }) {
  const { setNavOpen } = useNav();
  const { breakpoints: { l: upTo1440, m: upTo1024, s: upTo768 } } = useWindowInfo();
  const section = useSearchParams().get("resource");
  useEffect(() => {
    if (!upTo1440) return;
    // NavProvider closes the nav at these widths in an effect that runs after this one.
    const timer = window.setTimeout(() => setNavOpen(window.matchMedia("(min-width: 1024px)").matches));
    return () => window.clearTimeout(timer);
  }, [upTo1440, upTo1024, setNavOpen]);
  // On a phone the nav covers the page. Payload closes it when the path changes, but the
  // sections of the data manager share one path.
  useEffect(() => {
    if (upTo768) setNavOpen(false);
  }, [section, upTo768, setNavOpen]);

  return <>{children}</>;
}
