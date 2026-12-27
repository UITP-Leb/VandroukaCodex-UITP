import type { Metadata } from "next";
import type { ReactNode } from "react";
import { SITE_URL } from "@/lib/seo";

// The preview image lies beside this file, so its address is resolved here for every page.
export const metadata: Metadata = { metadataBase: new URL(SITE_URL) };

// Root layout is intentionally minimal.
// Each route group has its own layout with <html>/<body>:
//   (app)/layout.tsx    — main application
//   (payload)/layout.tsx — Payload CMS admin
export default function RootLayout({ children }: { children: ReactNode }) {
  return children;
}
