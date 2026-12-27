export function adminLoginPath(returnTo: string): string {
  return `/admin/login?redirect=${encodeURIComponent(returnTo)}`;
}

/** Where to go after sign-in: the requested page when it belongs to the panel, otherwise the main page. */
export function adminLoginTarget(search: string): string {
  const requested = new URLSearchParams(search).get("redirect");
  if (!requested) return "/admin";
  const base = "https://panel.invalid";
  try {
    const url = new URL(requested, base);
    const inPanel = url.origin === base && /^\/admin(\/|$)/.test(url.pathname);
    // The sign-in and sign-out pages would send the administrator round in a circle.
    if (!inPanel || /^\/admin\/log(in|out)/.test(url.pathname)) return "/admin";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/admin";
  }
}
