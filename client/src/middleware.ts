import { NextResponse, type NextRequest } from "next/server";
import { SUPPORTED_LOCALES } from "@/i18n/locales";

const PUBLIC_FILE = /\.(.*)$/;

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 20;
const RATE_MAP_SWEEP_SIZE = 1_000;
const rateMap = new Map<string, { count: number; resetAt: number }>();

const PAYLOAD_API_PREFIXES = [
  "/api/admin-users",
  "/api/site-media",
  "/api/site-settings",
  "/api/site-links",
  "/api/site-texts",
  "/api/blog-posts",
  "/api/pages",
  "/api/page-blocks",
  "/api/events",
  "/api/payload-",
  "/api/graphql",
] as const;

function checkRateLimit(key: string): boolean {
  const now = Date.now();
  if (rateMap.size > RATE_MAP_SWEEP_SIZE) {
    for (const [stored, { resetAt }] of rateMap) if (now > resetAt) rateMap.delete(stored);
  }
  const entry = rateMap.get(key);
  if (!entry || now > entry.resetAt) {
    rateMap.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (entry.count >= RATE_LIMIT_MAX) return false;
  entry.count += 1;
  return true;
}

/** Only the last forwarded entry comes from the proxy, see lib/backendClientIp.ts. */
function clientIp(request: { headers: Headers }): string {
  return (
    request.headers.get("x-real-ip")
    ?? request.headers.get("x-forwarded-for")?.split(",").at(-1)
    ?? ""
  ).trim();
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    result = ((result << 8) | octet) >>> 0;
  }
  return result >>> 0;
}

function ipMatches(client: string, rule: string): boolean {
  if (!client || !rule) return false;
  if (!rule.includes("/")) return client === rule;
  const [network, bitsRaw] = rule.split("/");
  const bits = Number(bitsRaw);
  const clientInt = ipv4ToInt(client);
  const networkInt = ipv4ToInt(network ?? "");
  if (clientInt == null || networkInt == null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (clientInt & mask) === (networkInt & mask);
}

/** Also called by requireAdmin: admin route handlers do not rely on the matcher alone. */
export function adminIpAllowed(request: { headers: Headers }): boolean {
  const allowedIps = (process.env.ADMIN_ALLOWED_IPS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (allowedIps.length === 0) return process.env.NODE_ENV !== "production";
  const ip = clientIp(request);
  return allowedIps.some((entry) => ipMatches(ip, entry));
}

function isPayloadApi(pathname: string): boolean {
  return PAYLOAD_API_PREFIXES.some(
    (prefix) => pathname === prefix
      || pathname.startsWith(`${prefix}/`)
      || (prefix.endsWith("-") && pathname.startsWith(prefix)),
  );
}

function isLocale(segment: string | undefined): boolean {
  return SUPPORTED_LOCALES.includes(segment as (typeof SUPPORTED_LOCALES)[number]);
}

/**
 * The path that finally answers: one page has several spellings (language prefix,
 * percent-encoding, repeated slashes) and the rules below must see them as one.
 */
function servedPathname(pathname: string): string {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // Next itself refuses a malformed address.
  }
  const segments = decoded.toLowerCase().split(/[\\/]+/).filter(Boolean);
  while (isLocale(segments[0])) segments.shift();
  return `/${segments.join("/")}`;
}

function isAdminSecuritySurface(pathname: string): boolean {
  return pathname === "/admin"
    || pathname === "/admin-login"
    || pathname.startsWith("/admin/")
    || pathname.startsWith("/api/admin/")
    || isPayloadApi(pathname);
}

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const servedPath = servedPathname(pathname);
  const requestHeaders = new Headers(request.headers);

  // Admin UI and Payload/admin APIs are protected by the production IP allowlist.
  // 2FA is intentionally not part of BELTRIP Admin authentication.
  if (isAdminSecuritySurface(servedPath) && !adminIpAllowed(request)) {
    return new NextResponse(
      process.env.NODE_ENV === "production" && !(process.env.ADMIN_ALLOWED_IPS ?? "").trim()
        ? "Admin access is disabled until ADMIN_ALLOWED_IPS is configured"
        : "Forbidden",
      { status: 403 },
    );
  }

  // Both spend the quota of an outside provider.
  const metered = /^\/api\/(ai|transport)(?:\/|$)/.exec(servedPath)?.[1];
  if (metered && !checkRateLimit(`${metered}:${clientIp(request) || "anonymous"}`)) {
    return new NextResponse(
      JSON.stringify({ error: `Too many ${metered === "ai" ? "AI" : metered} requests. Try again in a minute.` }),
      { status: 429, headers: { "Content-Type": "application/json" } },
    );
  }

  // Render the login screen outside Payload's RootPage. This avoids a server-side
  // admin-view bootstrap failure from preventing authentication itself. The
  // Payload login API remains authoritative and still uses the same admin-users
  // collection, cookies and IP allowlist.
  if (pathname === "/admin/login") {
    const url = request.nextUrl.clone();
    url.pathname = "/admin-login";
    requestHeaders.set("x-vandrouka-admin-login-rewrite", "1");
    return NextResponse.rewrite(url, { request: { headers: requestHeaders } });
  }

  if (
    pathname.startsWith("/api") ||
    pathname.startsWith("/_next") ||
    pathname === "/favicon.ico" ||
    pathname === "/robots.txt" ||
    pathname === "/sitemap.xml" ||
    PUBLIC_FILE.test(pathname)
  ) {
    return NextResponse.next();
  }

  // NB: /dashboard is intentionally NOT gated here. The route builder must be
  // usable by guests without registration. Authentication is enforced
  // client-side (DashboardShell auto-creates a guest session) and per-action
  // (AuthRequiredModal) for protected features. Sensitive data remains behind
  // backend JWT authorization.

  const firstSegment = pathname.split("/").filter(Boolean)[0];

  if (isLocale(firstSegment)) {
    requestHeaders.set("x-vandrouka-locale", firstSegment);
    const url = request.nextUrl.clone();
    url.pathname = pathname.replace(new RegExp(`^/${firstSegment}(?=/|$)`), "") || "/";

    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
      url.protocol = "http:";
    }
    const response = NextResponse.rewrite(url, { request: { headers: requestHeaders } });
    // Only opening a page remembers its language. The router also requests pages in
    // the background; a late answer for the previous language must not undo the
    // choice that the visitor has just made.
    const destination = request.headers.get("sec-fetch-dest");
    if (!destination || destination === "document") {
      response.cookies.set("vandrouka.language", firstSegment, {
        path: "/",
        sameSite: "lax",
        maxAge: 60 * 60 * 24 * 365,
      });
    }
    return response;
  }

  const forwardedLocale = request.headers.get("x-vandrouka-locale");
  requestHeaders.set(
    "x-vandrouka-locale",
    SUPPORTED_LOCALES.includes(forwardedLocale as (typeof SUPPORTED_LOCALES)[number])
      ? forwardedLocale!
      : request.cookies.get("vandrouka.language")?.value ?? "ru",
  );
  return NextResponse.next({ request: { headers: requestHeaders } });
}

// A request that passes through middleware is buffered in memory and cut at
// 10 MB, whoever sent it. The two upload routes take larger files, so they skip
// it; requireAdmin applies the IP allowlist to them.
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|api/admin/content/media-upload$|api/admin/content/catalog/[^/]+/photo$).*)"],
};
