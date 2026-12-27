const SENSITIVE_KEY = /(?:pass(?:word)?|token|secret|authorization|cookie|email|phone|message|chat|content|address|payment|card|billing|reset|code)/i;
const SENSITIVE_QUERY_KEY = /(?:token|code|access_token|refresh_token|session|password|email|payment|invite|request)/i;
/** Pages opened from a letter, from a shared link or by an identity provider. What follows the name in the path may be secret too. */
const SECRET_PAGE = /(\/(?:reset-password|verify-email|auth\/callback|shared-trip))(?:\/.*)?$/;

/** A parameter is secret by its name, or because it carries the address of such a page (`redirect=`). */
function isSecretParameter([key, value]: [string, string]): boolean {
  return SENSITIVE_QUERY_KEY.test(key) || (/^(?:\/|https?:)/i.test(value) && addressHoldsSecret(value));
}
/** The analytics library reads the page address on its own, so it must not start on such a page. */
export function addressHoldsSecret(href: string): boolean {
  try {
    const url = new URL(href, window.location.origin);
    return SECRET_PAGE.test(url.pathname) || [...url.searchParams].some(isSecretParameter);
  } catch { return true; }
}
export function safePathname(input: string): string {
  try { return new URL(input, window.location.origin).pathname || "/"; } catch { return "/"; }
}
export function safeUrl(input: unknown): unknown {
  // The library writes "$direct" when there is no address.
  if (typeof input !== "string" || input.startsWith("$")) return input;
  try {
    const url = new URL(input, window.location.origin);
    for (const parameter of [...url.searchParams]) if (isSecretParameter(parameter)) url.searchParams.delete(parameter[0]);
    url.pathname = url.pathname.replace(SECRET_PAGE, "$1");
    url.hash = "";
    return url.toString();
  } catch { return input; }
}
export function sanitizeAnalyticsProperties(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).flatMap(([key, raw]) => {
    if (SENSITIVE_KEY.test(key)) return [];
    if (/url|referrer/.test(key)) return [[key, safeUrl(raw)]];
    if (Array.isArray(raw)) return [[key, raw.slice(0, 20)]];
    if (raw && typeof raw === "object") return [[key, sanitizeAnalyticsProperties(raw as Record<string, unknown>)]];
    return [[key, raw]];
  }));
}
export function firstTouchSource(): string | undefined {
  if (typeof window === "undefined") return undefined;
  try { return new URL(window.location.href).searchParams.get("utm_source") ?? undefined; } catch { return undefined; }
}
