import type { NextRequest } from "next/server";
import { LANGUAGE_COOKIE_KEY, isSupportedLocale } from "@/i18n/locales";
import { clientIpHeaders } from "@/lib/backendClientIp";

/**
 * Server-only. What Express has to know about the person behind a BFF request:
 * the signed address for its limits and the interface language for letters and
 * messages. Node's fetch would send "accept-language: *" by itself.
 */
export function visitorHeaders(req: NextRequest): Record<string, string> {
  const chosen = req.cookies.get(LANGUAGE_COOKIE_KEY)?.value;
  const language = isSupportedLocale(chosen) ? chosen : req.headers.get("accept-language");
  return { ...clientIpHeaders(req), ...(language ? { "Accept-Language": language } : {}) };
}
